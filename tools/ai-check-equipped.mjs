#!/usr/bin/env node
'use strict';
/* tools/ai-check-equipped.mjs —— 装备一致性检查（可选 --fix）
 *
 * 判定：遍历每个账号**配置文件正文**里引用的角色/技能物品，看它们每个槽位引用的插件物品
 *   `equipped` 是否 === true。不一致 = 槽里有 pluginUid，但插件没被标记为"已装配"
 *   （典型成因：服务重启把 warehouse.assemble 的写入丢了，但配置 PUT 还在）。
 *   这种号在 `loadout` / `deploy` 时会被服务端挡下：409 loadout_invalid「插件未装配: <uid>」。
 *
 * 用法：
 *   node tools/ai-check-equipped.mjs A1-b5 A2-b1 B1-b2              # 只检查
 *   node tools/ai-check-equipped.mjs --file runs/eq-list.txt        # 从文件读账号清单（一行一个，# 注释）
 *   node tools/ai-check-equipped.mjs A1-b5 --fix                    # 检查 + 修（只动不一致的槽）
 *   node tools/ai-check-equipped.mjs A1-b5 --fix --pause 6000       # 账号之间歇 6s（避 10 次/分钟/IP 限速）
 *   node tools/ai-check-equipped.mjs A1-b5 --json runs/eq.json      # 结果写 JSON
 *
 * 密码：按账号前缀推导 —— `A1-b5` → `Build_A1_2026`（与全池发装口径一致），也可用 --password 统一覆盖。
 * --fix 只做「同一槽位 disassemble → assemble 同一个 pluginUid」：
 *   不改配置文件正文（不发 PUT /me/configs）、不改 AI 程序、不新增/删除任何物品。
 *
 * 退出码：0 = 全部一致（或 --fix 后全部修好）；1 = 仍有不一致；2 = 参数/网络错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { api, login, health } from './lib/http.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROLE_NAMES = Object.fromEntries(require(path.join(ROOT, 'server/data/role-templates.json')).roleTemplates.map((r) => [r.id, r.name]));
const SKILL_NAMES = Object.fromEntries(require(path.join(ROOT, 'server/data/skill-templates.json')).skillTemplates.map((s) => [s.id, s.name]));
const PLUG_NAMES = Object.fromEntries((require(path.join(ROOT, 'server/data/plugins.json')).plugins || []).map((p) => [p.id, p.name]));

const VALUED = ['base', 'file', 'password', 'pause', 'json', 'login-retries'];
const USAGE = `用法: node tools/ai-check-equipped.mjs <账号...> [--fix] [选项]

选项:
  --file FILE        账号清单文件（一行一个，# 开头为注释）；与位置参数可混用
  --fix              修：对每个不一致的槽位 disassemble → assemble 同一个 pluginUid（只动不一致的槽）
  --password PASS    统一密码（缺省按前缀推导 Build_<前缀>_2026）
  --pause MS         账号之间的间隔毫秒（缺省 6000；登录限速 10 次/分钟/IP）
  --base URL         服务地址（缺省 http://127.0.0.1:3000，或环境变量 DL_BASE_URL）
  --login-retries N  命中限速时的重试次数（缺省 2，每次等 25s）
  --json FILE        把结果写 JSON
  --help             本帮助`;

function parseArgs(argv) {
  const out = { _: [], fix: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (VALUED.includes(k)) {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`--${k} 需要一个值`);
      out[k] = v; i += 1;
    } else out[k] = true;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function passwordOf(acct, override) {
  if (override) return override;
  const prefix = String(acct).split('-')[0];
  return `Build_${prefix}_2026`;
}

function labelOf(item) {
  const t = item.templateId || '?';
  const name = item.kind === 'role' ? (ROLE_NAMES[t] || t) : (SKILL_NAMES[t] || t);
  return `${name}(${t})`;
}

async function withRateRetry(label, fn, retries) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try { return await fn(); } catch (e) {
      last = e;
      const rate = e && (e.status === 429 || e.code === 'too_many_attempts' || e.code === 'rate_limited');
      if (!rate || attempt === retries) throw e;
      process.stdout.write(`   ${label} 被限速 → 等 25s 重试（${attempt + 1}/${retries}）\n`);
      await sleep(25000);
    }
  }
  throw last;
}

/** 登录 + 取仓库与所有配置槽，返回 {byUid, refs, slots} */
async function inspect(base, acct, password, retries) {
  const session = await withRateRetry(`登录 ${acct}`, () => login(base, acct, password), retries);
  const whData = await api(base, 'GET', '/api/v1/me/warehouse', { token: session.token });
  const wh = whData.warehouse && whData.warehouse.buckets ? whData.warehouse : whData;
  const byUid = new Map();
  const dup = [];
  for (const k of Object.keys(wh.buckets || {})) {
    for (const it of wh.buckets[k] || []) {
      if (!it || !it.uid) continue;
      if (byUid.has(it.uid)) dup.push(it.uid);
      else byUid.set(it.uid, it); // 同名重复时保留先出现的（findItem 语义）
    }
  }
  const cfgs = await api(base, 'GET', '/api/v1/me/configs', { token: session.token });
  const slots = Array.isArray(cfgs.slots) ? cfgs.slots : [];
  // 每个槽的正文引用了哪些物品（去重：同一物品可能被多个槽引用）
  const items = new Map();
  for (const s of slots) {
    const ld = s && s.loadout;
    if (!ld) continue;
    const list = [ld.role, ...(Array.isArray(ld.skills) ? ld.skills : [])].filter(Boolean);
    for (const it of list) if (it.uid && !items.has(it.uid)) items.set(it.uid, it);
  }
  // 不一致清单
  const problems = [];
  for (const [uid, ref] of items) {
    const live = byUid.get(uid) || null;
    const slotsOfRef = Array.isArray(ref.slots) ? ref.slots : [];
    const slotsOfLive = live && Array.isArray(live.slots) ? live.slots : [];
    const n = Math.max(slotsOfRef.length, slotsOfLive.length);
    for (let i = 0; i < n; i += 1) {
      const r = slotsOfRef[i] || {};
      const l = slotsOfLive[i] || {};
      const pluginUid = r.pluginUid || l.pluginUid || null;
      if (!pluginUid) continue;
      const p = byUid.get(pluginUid) || null;
      let problem = null;
      if (!live) problem = 'item_missing';
      else if (!p) problem = 'plugin_missing';
      else if (p.equipped !== true) problem = 'not_equipped';
      if (problem) {
        problems.push({
          slotId: null, targetUid: uid, item: labelOf(ref.kind ? ref : (live || ref)), itemKind: (live || ref).kind,
          slotIndex: i, slotType: r.type || l.type || null, pluginUid,
          plugin: p ? `${p.id}${PLUG_NAMES[p.id] ? `(${PLUG_NAMES[p.id]})` : ''}` : '(仓库找不到)',
          pluginId: p ? p.id : null, problem,
        });
      }
    }
  }
  // 完整性（与服务端 show 同口径：角色 + 3 技能 + aiId）
  const activeSlotId = cfgs.activeSlotId === undefined ? null : cfgs.activeSlotId;
  const slotInfo = slots.map((s) => {
    const ld = s.loadout || null;
    const skillsOk = !!(ld && Array.isArray(ld.skills) && ld.skills.length === 3 && ld.skills.every(Boolean));
    return {
      slotId: s.slotId, active: s.slotId === activeSlotId,
      complete: !!(ld && ld.role && skillsOk && ld.ai && ld.aiId),
      aiId: ld ? ld.aiId || null : null,
    };
  });
  return { session, byUid, items, problems, slotInfo, dup };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return 0; }
  let accounts = args._.slice();
  if (args.file) {
    const txt = fs.readFileSync(path.resolve(String(args.file)), 'utf8');
    accounts = accounts.concat(txt.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')));
  }
  accounts = [...new Set(accounts)];
  if (!accounts.length) { console.log(USAGE); return 2; }

  const base = String(args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000');
  const pause = Number.parseInt(args.pause === undefined ? '6000' : String(args.pause), 10) || 0;
  const retries = Math.max(0, Number.parseInt(args['login-retries'] === undefined ? '2' : String(args['login-retries']), 10) || 0);
  const h = await health(base);
  console.log(`服务 ${base} status=${h.status}${h.up ? '' : `（${h.detail || '不可用'}）`}`);
  if (!h.up) return 2;
  console.log(`账号 ${accounts.length} 个：${accounts.join(' ')}`);
  console.log(`模式 ${args.fix ? '检查 + 修复（只动不一致的槽）' : '只检查'}\n`);

  const results = [];
  for (let k = 0; k < accounts.length; k += 1) {
    const acct = accounts[k];
    if (k > 0 && pause > 0) await sleep(pause);
    let r;
    try {
      r = await inspect(base, acct, passwordOf(acct, args.password), retries);
    } catch (e) {
      console.log(`== ${acct}  ✗ 登录/读取失败: ${e && e.message ? e.message : e}`);
      results.push({ account: acct, error: String(e && e.message ? e.message : e), problems: [], fixed: [], before: null, after: null });
      continue;
    }
    const before = r.problems.length;
    const dupNote = r.dup.length ? `  !! 仓库出现重复 uid ${r.dup.length} 个` : '';
    console.log(`== ${acct}  不一致 ${before} 个${dupNote}`);
    for (const p of r.problems) {
      console.log(`   - ${p.item}[${p.slotIndex}] ${p.slotType}=${p.plugin} ${p.pluginUid}  (${p.problem})`);
    }

    let fixed = [];
    if (args.fix && before > 0) {
      for (const p of r.problems) {
        if (p.problem === 'item_missing' || p.problem === 'plugin_missing') {
          console.log(`   ! ${p.item}[${p.slotIndex}] 属于"物品/插件不在仓库"，不是装配标记问题 → 跳过（需人工）`);
          continue;
        }
        try {
          await api(base, 'POST', '/api/v1/me/warehouse/disassemble', { token: r.session.token, body: { targetUid: p.targetUid, slotIndex: p.slotIndex } });
        } catch (e) {
          console.log(`   · ${p.item}[${p.slotIndex}] disassemble 返回 ${e.status || ''} ${e.code || ''}（继续尝试装配）`);
        }
        try {
          await api(base, 'POST', '/api/v1/me/warehouse/assemble', { token: r.session.token, body: { targetUid: p.targetUid, slotIndex: p.slotIndex, pluginUid: p.pluginUid } });
          fixed.push({ targetUid: p.targetUid, slotIndex: p.slotIndex, pluginUid: p.pluginUid, plugin: p.plugin });
          console.log(`   ✓ 重装 ${p.item}[${p.slotIndex}] = ${p.plugin}`);
        } catch (e) {
          console.log(`   ✗ ${p.item}[${p.slotIndex}] 装配失败 ${e.status || ''} ${e.code || ''} ${e.message || ''}`);
        }
      }
      // 修完回读
      try {
        r = await inspect(base, acct, passwordOf(acct, args.password), retries);
      } catch (e) {
        console.log(`   ! 回读失败: ${e && e.message ? e.message : e}`);
      }
    }

    const after = r.problems ? r.problems.length : null;
    const slotTxt = (r.slotInfo || []).map((s) => `${s.slotId}${s.active ? '(出战)' : ''} complete=${s.complete}${s.aiId ? ` aiId=${s.aiId}` : ''}`).join(' | ');
    console.log(`   → 修复后不一致 ${after}；配置 ${slotTxt}`);
    if (args.fix && after > 0) for (const p of r.problems) console.log(`   - 仍不一致 ${p.item}[${p.slotIndex}] ${p.plugin} (${p.problem})`);
    results.push({
      account: acct, before, after, fixed,
      problems: r.problems || [],
      slots: r.slotInfo || [],
      complete: (r.slotInfo || []).some((s) => s.active && s.complete) || (r.slotInfo || []).every((s) => s.complete),
    });
    console.log('');
  }

  const dirtyBefore = results.filter((x) => x.before > 0).length;
  const dirtyAfter = results.filter((x) => (x.after === null ? x.before : x.after) > 0).length;
  const totalSlots = results.reduce((a, x) => a + (x.before || 0), 0);
  const totalFixed = results.reduce((a, x) => a + ((x.fixed || []).length), 0);
  console.log('==== 汇总');
  console.log(`修复前：不一致 ${dirtyBefore}/${results.length} 套，共 ${totalSlots} 个槽位`);
  console.log(`修复后：不一致 ${dirtyAfter}/${results.length} 套${args.fix ? `（本次重装 ${totalFixed} 个槽位）` : ''}`);
  for (const x of results) console.log(`  ${x.account.padEnd(8)} 前 ${String(x.before).padStart(2)} → 后 ${String(x.after === null ? x.before : x.after).padStart(2)}  complete=${x.complete}`);
  if (args.json) {
    const abs = path.resolve(String(args.json));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${JSON.stringify({ base, generatedAt: new Date().toISOString(), fixed: args.fix === true, results }, null, 1)}\n`, 'utf8');
    console.log(`JSON ${abs}`);
  }
  return dirtyAfter > 0 ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((e) => {
  process.stderr.write(`[ai-check-equipped] ${e && e.message ? e.message : e}\n`);
  process.exitCode = 2;
});
