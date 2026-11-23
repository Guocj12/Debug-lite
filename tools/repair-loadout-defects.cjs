#!/usr/bin/env node
'use strict';
/* tools/repair-loadout-defects.cjs —— 修复出战配置里的两类致命引用缺陷（只动有问题的槽）
 *
 * 背景（2026-11-23 全量校验的两条阻断项）：
 *   ① 同一插件被同一份配置的两个技能槽引用（T-PB-8）→ buildPanel ok=false；
 *   ② 配置引用的插件在仓库里 equipped=false（插件未装配）→ buildPanel ok=false。
 *   两者都会让该号的出战面板算不出来（/api/v1/panel、battle.buildPlayer 同样失败）。
 *
 * 修复口径（最小改动、不改设计意图）：
 *   · 重复引用：保留第一处，把重复的那一处换成**同族（同一 plugins.json id）、未使用、
 *     可装配**的另一件插件（装配后 equipped=true）；同族没有可用件时才卸掉该槽。
 *   · 插件未装配：在同一物品的同一槽位 disassemble → assemble 同一插件（只修装配标记）。
 *   · 只处理 activeSlotId；改完用 PUT /me/configs/:slotId 让服务端按仓库真值重写配置正文
 *     （resolveItems 以仓库为准，配置正文里的旧插槽字段会被覆盖）。
 *
 * 用法：
 *   node tools/repair-loadout-defects.cjs c1w2b1 c1w2b2 --password Bench_Mythic_2026
 *   node tools/repair-loadout-defects.cjs c1w2b1 --password PASS --check        # 只诊断，不写
 *   node tools/repair-loadout-defects.cjs ... --base http://127.0.0.1:3000 --json out.json --pause 6000
 *
 * 退出码：0 = 全部修好/本就合法；1 = 仍有缺陷或写失败；2 = 参数/网络错误。
 */
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];

function parseArgs(argv) {
  const out = { _: [], check: false };
  const valued = new Set(['base', 'password', 'json', 'pause']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (valued.has(k)) { out[k] = argv[i + 1]; i += 1; } else out[k] = true;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rank(t) { return TIERS.indexOf(t); }
function legal(itemTier, tier) {
  const a = rank(itemTier); const b = rank(tier);
  if (a === -1) return true;      // 无 unlockTier = 不门控
  if (b === -1) return false;
  return a <= b;
}

function slotMatches(pluginSlot, slotType) {
  if (pluginSlot === slotType) return true;
  return slotType === 'any' && ['atk', 'def', 'hp', 'sp', 'mp'].includes(pluginSlot);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const accounts = [...new Set(args._)];
  const base = String(args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000');
  const password = args.password === undefined ? '' : String(args.password);
  const pause = Number.parseInt(args.pause === undefined ? '6000' : String(args.pause), 10) || 0;
  if (!accounts.length || !password) {
    console.error('用法: node tools/repair-loadout-defects.cjs <账号...> --password PASS [--check] [--base URL] [--json FILE]');
    return 2;
  }

  const health = await fetchJson(base + '/api/v1/health');
  if (!health || !health.ok) { console.error(`服务不可用: ${base}`); return 2; }

  const results = [];
  for (let k = 0; k < accounts.length; k += 1) {
    if (k > 0 && pause > 0) await sleep(pause);
    const acct = accounts[k];
    try {
      results.push(await repairAccount(base, acct, password, args.check === true));
    } catch (e) {
      console.log(`== ${acct}  ✗ ${e && e.message ? e.message : e}`);
      results.push({ account: acct, error: String(e && e.message ? e.message : e) });
    }
    console.log('');
  }

  const bad = results.filter((r) => r.error || r.remaining > 0).length;
  console.log('==== 汇总');
  for (const r of results) {
    if (r.error) { console.log(`  ${r.account}  ✗ ${r.error}`); continue; }
    console.log(`  ${r.account}  修复 ${r.fixed.length} 处，剩余缺陷 ${r.remaining}  ${r.remaining === 0 ? '✅' : '❌'}`);
  }
  if (args.json) {
    const fs = require('node:fs');
    fs.writeFileSync(String(args.json), `${JSON.stringify({ base, checkedOnly: args.check === true, results }, null, 1)}\n`, 'utf8');
    console.log(`JSON ${args.json}`);
  }
  return bad === 0 ? 0 : 1;
}

async function fetchJson(url, init) {
  const r = await fetch(url, init);
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  if (!j) throw new Error(`${init && init.method ? init.method : 'GET'} ${url} → 非 JSON（HTTP ${r.status}）`);
  return j;
}

async function login(base, username, password) {
  const j = await fetchJson(base + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!j.ok) throw new Error(`登录失败: ${JSON.stringify(j.error || j).slice(0, 200)}`);
  return j.data.token;
}

async function repairAccount(base, acct, password, checkOnly) {
  const token = await login(base, acct, password);
  const H = { Authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const get = async (p) => {
    const j = await fetchJson(base + p, { headers: H });
    if (!j.ok) throw new Error(`${p} 失败: ${JSON.stringify(j.error || j).slice(0, 200)}`);
    return j.data;
  };
  const post = async (p, body) => {
    const j = await fetchJson(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) });
    if (!j.ok) throw new Error(`${p} 失败: ${JSON.stringify(j.error || {}).slice(0, 200)}`);
    return j.data;
  };

  const cfg = await get('/api/v1/me/configs');
  const slot = cfg.slots.find((s) => s.slotId === cfg.activeSlotId) || cfg.slots[0];
  if (!slot || !slot.loadout) throw new Error(`出战槽 ${slot && slot.slotId} 没有 loadout 正文`);
  const lo = slot.loadout;
  let me = {};
  try { me = await get('/api/v1/me'); } catch (e) { /* 只用于展示 */ }
  const tier = me.tier || 'mythic';
  console.log(`== ${acct}  publicId=${me.publicId || ''}  出战槽=${slot.slotId}  段位=${tier}`);

  let wh = await get('/api/v1/me/warehouse');
  let byUid = indexItems(wh.buckets);
  let refs = refsOf(lo, byUid);

  console.log('  角色/技能/插件引用：');
  for (const r of refs) {
    const p = byUid.get(r.pluginUid);
    console.log(`    ${r.where}: ${r.pluginUid} ${p ? `${p.id} q=${p.quality} t=${p.tier} equipped=${p.equipped === true}` : '(仓库缺件)'}`);
  }

  const fixed = [];
  const used = new Set(refs.map((r) => r.pluginUid));
  const seen = new Set();
  const dupes = [];
  for (const r of refs) {
    if (seen.has(r.pluginUid)) dupes.push(r); else seen.add(r.pluginUid);
  }

  for (const d of dupes) {
    const p = byUid.get(d.pluginUid);
    console.log(`  重复引用 → ${d.where} (${d.itemUid}[${d.slotIndex}]) 插件 ${d.pluginUid}`);
    const cand = p ? pickReplacement(byUid, p, d, used, tier) : null;
    if (checkOnly) {
      console.log(`    [check] 可换成 ${cand ? `${cand.uid}（${cand.id} t=${cand.tier}）` : '(同族无可用件 → 卸槽)'}`);
      fixed.push({ where: d.where, action: cand ? 'replace' : 'unload', candidate: cand ? cand.uid : null, dryRun: true });
      continue;
    }
    await post('/api/v1/me/warehouse/disassemble', { targetUid: d.itemUid, slotIndex: d.slotIndex });
    if (cand) {
      await post('/api/v1/me/warehouse/assemble', { targetUid: d.itemUid, slotIndex: d.slotIndex, pluginUid: cand.uid });
      used.add(cand.uid);
      console.log(`    ✓ 换成同族插件 ${cand.uid}（${cand.id} q=${cand.quality} t=${cand.tier} v=${JSON.stringify(cand.affixes || [])}）`);
      fixed.push({ where: d.where, action: 'replace', candidate: cand.uid, candidateId: cand.id });
    } else {
      console.log('    ✓ 已卸掉该槽（同族无可用件）');
      fixed.push({ where: d.where, action: 'unload' });
    }
    wh = await get('/api/v1/me/warehouse');
    byUid = indexItems(wh.buckets);
  }

  // 修完重复引用后，重复槽位上的旧插件 equipped 会变成 false（首个引用还在用同一件）→ 原地重装一次。
  if (!checkOnly && fixed.length > 0) {
    wh = await get('/api/v1/me/warehouse');
    byUid = indexItems(wh.buckets);
    refs = refsOf(lo, byUid);
    const restored = new Set();
    for (const r of refs) {
      const p = byUid.get(r.pluginUid);
      if (!p || p.equipped === true || restored.has(r.pluginUid)) continue;
      console.log(`  未装配（被重复引用连带）→ ${r.where} 重装 ${r.pluginUid}`);
      await post('/api/v1/me/warehouse/disassemble', { targetUid: r.itemUid, slotIndex: r.slotIndex });
      await post('/api/v1/me/warehouse/assemble', { targetUid: r.itemUid, slotIndex: r.slotIndex, pluginUid: r.pluginUid });
      restored.add(r.pluginUid);
      fixed.push({ where: r.where, action: 'reassemble', pluginUid: r.pluginUid });
    }
    wh = await get('/api/v1/me/warehouse');
    byUid = indexItems(wh.buckets);
    refs = refsOf(lo, byUid);
  }

  // 插件未装配：同一槽位 disassemble → assemble 同一插件。
  for (const r of refs) {
    const p = byUid.get(r.pluginUid);
    if (p && p.equipped === true) continue;
    console.log(`  插件未装配 → ${r.where} (${r.itemUid}[${r.slotIndex}]) ${r.pluginUid}`);
    if (checkOnly) { fixed.push({ where: r.where, action: 'reassemble', pluginUid: r.pluginUid, dryRun: true }); continue; }
    await post('/api/v1/me/warehouse/disassemble', { targetUid: r.itemUid, slotIndex: r.slotIndex });
    await post('/api/v1/me/warehouse/assemble', { targetUid: r.itemUid, slotIndex: r.slotIndex, pluginUid: r.pluginUid });
    fixed.push({ where: r.where, action: 'reassemble', pluginUid: r.pluginUid });
    wh = await get('/api/v1/me/warehouse');
    byUid = indexItems(wh.buckets);
  }

  if (!checkOnly && fixed.length > 0) {
    // 让服务端用仓库真值重写配置正文（resolveItems 以仓库为准，旧 slots 字段被覆盖）
    const cfg2 = await get('/api/v1/me/configs');
    const slot2 = cfg2.slots.find((s) => s.slotId === slot.slotId);
    const put = await fetchJson(base + '/api/v1/me/configs/' + encodeURIComponent(slot.slotId), {
      method: 'PUT', headers: H,
      body: JSON.stringify({ loadout: slot2.loadout, baseUpdatedAt: slot2.updatedAt }),
    });
    if (!put.ok) throw new Error(`写回配置失败: ${JSON.stringify(put.error || {}).slice(0, 300)}`);
    console.log('  配置正文已按仓库真值写回');
  }

  // 复核：以服务端当前仓库 + 配置为准，重新数一遍缺陷
  const cfgEnd = await get('/api/v1/me/configs');
  const slotEnd = cfgEnd.slots.find((s) => s.slotId === slot.slotId);
  const whEnd = await get('/api/v1/me/warehouse');
  const byEnd = indexItems(whEnd.buckets);
  const endRefs = refsOf(slotEnd.loadout, byEnd);
  const problems = [];
  const seenEnd = new Set();
  for (const r of endRefs) {
    if (seenEnd.has(r.pluginUid)) problems.push(`${r.where} 重复引用 ${r.pluginUid}`);
    seenEnd.add(r.pluginUid);
    const p = byEnd.get(r.pluginUid);
    if (!p) problems.push(`${r.where} 仓库缺件 ${r.pluginUid}`);
    else if (p.equipped !== true) problems.push(`${r.where} 未装配 ${r.pluginUid}`);
  }
  console.log(`  复核：缺陷 ${problems.length} 处${problems.length ? ` → ${problems.join('；')}` : ' ✅'}`);
  return { account: acct, slotId: slot.slotId, fixed, remaining: problems.length, problems, checkOnly };
}

function indexItems(buckets) {
  const byUid = new Map();
  for (const arr of Object.values(buckets || {})) {
    if (!Array.isArray(arr)) continue;
    for (const it of arr) if (it && it.uid && !byUid.has(it.uid)) byUid.set(it.uid, it);
  }
  return byUid;
}

function refsOf(loadout, byUid) {
  const refs = [];
  const member = (uid, label) => {
    const it = uid ? byUid.get(uid) : null;
    if (!it) return;
    for (let i = 0; i < (it.slots || []).length; i += 1) {
      const s = it.slots[i];
      if (s && s.pluginUid) refs.push({ where: `${label}.slots[${i}]`, itemUid: it.uid, slotIndex: i, type: s.type, pluginUid: s.pluginUid });
    }
  };
  if (loadout.role) member(loadout.role.uid, 'role');
  (loadout.skills || []).forEach((s, i) => { if (s) member(s.uid, `skills[${i}]`); });
  return refs;
}

// 同族（plugins.json id 相同）、未使用、槽型匹配、段位合法、且当前未被本配置引用的替代件。
function pickReplacement(byUid, broken, ref, used, tier) {
  const fam = broken.id;
  const cands = [];
  for (const it of byUid.values()) {
    if (it.uid === broken.uid || it.id !== fam) continue;
    if (it.kind !== broken.kind) continue;
    if (used.has(it.uid)) continue;
    if (it.equipped === true) continue;
    if (!slotMatches(it.slot, ref.type)) continue;
    if (!legal(it.unlockTier, tier)) continue;
    cands.push(it);
  }
  cands.sort((a, b) => (b.tier || 0) - (a.tier || 0) || String(a.uid).localeCompare(String(b.uid)));
  return cands[0] || null;
}

main().then((code) => { process.exitCode = code; }).catch((e) => {
  process.stderr.write(`[repair-loadout-defects] ${e && e.message ? e.message : e}\n`);
  process.exitCode = 2;
});
