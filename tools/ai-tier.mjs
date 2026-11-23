#!/usr/bin/env node
/**
 * 段位工具：查合法物品池 / 校验出战配置是否越段位。
 *
 * 用法：
 *   node tools/ai-tier.mjs pool  --account NAME --password PASS [--json out.json]
 *   node tools/ai-tier.mjs check --account NAME --password PASS
 *
 * 判定口径与服务端一致：物品的 unlockTier 段位序 ≤ 账号段位 才允许装配
 * （账号段位见 archive.progress.tier，默认 common）。
 * 门控关闭时（unlock.json gating.enabled=false）所有物品都合法。
 */
import fs from 'node:fs';

const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const BASE = arg('base', process.env.DL_BASE_URL || 'http://127.0.0.1:3000');
const account = arg('account');
const password = arg('password');
const mode = process.argv[2];

if (!account || !password || !['pool', 'check'].includes(mode)) {
  console.error('用法: node tools/ai-tier.mjs <pool|check> --account NAME --password PASS [--json out.json]');
  process.exit(2);
}

async function login() {
  const r = await fetch(BASE + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account, password }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error('登录失败: ' + JSON.stringify(j.error || j));
  return { token: j.data.token, tier: j.data.player && j.data.player.tier };
}

async function get(path, token) {
  const r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + token } });
  return r.json();
}

function rank(t) { return TIERS.indexOf(t); }
function legal(itemTier, accountTier) {
  const a = rank(itemTier), b = rank(accountTier);
  if (a === -1) return true; // 无 unlockTier = 不门控
  if (b === -1) return false;
  return a <= b;
}

(async () => {
  const { token, tier } = await login();
  const wh = await get('/api/v1/me/warehouse', token);
  if (!wh.ok) { console.error('读仓库失败', JSON.stringify(wh.error || {})); process.exit(1); }
  const all = [];
  for (const [bucket, arr] of Object.entries(wh.data.buckets || {})) {
    for (const it of arr) all.push({ bucket, ...it });
  }

  if (mode === 'pool') {
    const ok = all.filter((x) => legal(x.unlockTier, tier));
    const byKind = {};
    for (const x of ok) byKind[x.kind] = (byKind[x.kind] || 0) + 1;
    const uniq = (mapFn) => [...new Set(ok.map(mapFn).filter((v) => typeof v === 'string' && v))].sort();
    const out = {
      account, tier,
      total: all.length,
      legal: ok.length,
      byKind,
      roles: uniq((x) => (x.kind === 'role' ? `${x.templateId}/${x.quality}` : null)),
      skills: uniq((x) => (x.kind === 'skill' ? `${x.templateId}/${x.quality}` : null)),
      plugins: uniq((x) => (x.id ? `${x.id}/${x.quality}/t${x.tier}` : null)),
    };
    console.log(`账号 ${account}  段位=${tier}`);
    console.log(`仓库 ${all.length} 件，其中合法 ${ok.length} 件`);
    console.log('分类:', JSON.stringify(byKind));
    console.log('合法角色:', out.roles.join(', ') || '(无)');
    console.log('合法技能:', out.skills.join(', ') || '(无)');
    console.log('合法插件:', out.plugins.join(', ') || '(无)');
    const jf = arg('json');
    if (jf) fs.writeFileSync(jf, JSON.stringify(out, null, 1), 'utf8');
    return;
  }

  // check
  const cfg = await get('/api/v1/me/configs', token);
  if (!cfg.ok) { console.error('读配置失败', JSON.stringify(cfg.error || {})); process.exit(1); }
  const idx = new Map(all.map((x) => [x.uid, x]));
  let bad = 0, checked = 0;
  for (const slot of cfg.data.slots || []) {
    const lo = slot.loadout || {};
    const refs = [];
    if (lo.role) refs.push({ where: 'role', uid: lo.role.uid });
    (lo.skills || []).forEach((s, i) => { if (s && s.uid) refs.push({ where: `skill${i + 1}`, uid: s.uid }); });
    const rows = [];
    for (const ref of refs) {
      const it = idx.get(ref.uid);
      if (!it) { rows.push(`${ref.where}: 仓库缺件`); bad++; continue; }
      checked++;
      if (!legal(it.unlockTier, tier)) { rows.push(`${ref.where}: ${it.id || it.templateId} 需 ${it.unlockTier}（越段位）`); bad++; }
      for (const s of it.slots || []) {
        if (!s.pluginUid) continue;
        const p = idx.get(s.pluginUid);
        if (!p) { rows.push(`${ref.where}/槽: 插件缺件`); bad++; continue; }
        checked++;
        if (!legal(p.unlockTier, tier)) { rows.push(`${ref.where}/${s.type}: ${p.id} 需 ${p.unlockTier}（越段位）`); bad++; }
      }
    }
    console.log(`[${slot.slotId}] 检查 ${refs.length} 个主件 → ${rows.length ? rows.join(' | ') : '全部合法'}`);
  }
  console.log(bad === 0 ? `✅ 段位=${tier}，${checked} 个引用全部合法` : `❌ ${bad} 处越段位/缺件`);
  process.exitCode = bad === 0 ? 0 : 1;   // 用 exitCode 自然退出，避免 Windows 上 libuv 断言
})().catch((e) => { console.error(e.message || e); process.exit(1); });
