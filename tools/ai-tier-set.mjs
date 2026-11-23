#!/usr/bin/env node
/**
 * 开发用：把账号段位改到目标值（AI 跑批按段位建号）。
 *
 * 用法：
 *   node tools/ai-tier-set.mjs --account g1w1b1 --tier rare
 *   node tools/ai-tier-set.mjs --account g1w1b1 --tier rare --base http://127.0.0.1:3000
 *
 * 依赖服务端 dev 端点 POST /api/v1/dev/set-tier（需 DL_DEV_ROSTER=1 或 DL_AI_PLAYER=1）。
 * 只改 archive.progress.tier，不动 peakTier/points。
 */
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] && !String(process.argv[i + 1]).startsWith('--') ? process.argv[i + 1] : def;
}

const base = arg('base', process.env.DL_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const account = arg('account');
const tier = arg('tier');

if (!account || !tier) {
  console.error('用法: node tools/ai-tier-set.mjs --account NAME --tier <common|rare|epic|legendary|mythic>');
  process.exit(2);
}
if (!TIERS.includes(tier)) {
  console.error(`非法段位 ${tier}（可选：${TIERS.join('/')}）`);
  process.exit(2);
}

(async () => {
  const r = await fetch(base + '/api/v1/dev/set-tier', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account, tier }),
  });
  const j = await r.json().catch(() => null);
  if (!j || !j.ok) {
    const e = (j && j.error) || {};
    console.error(`set-tier 失败 ${r.status} ${e.code || ''}: ${e.message || ''}`);
    process.exit(1);
  }
  console.log(`段位   ${account} → ${j.data.tier}（publicId ${j.data.publicId || '?'}）`);
})();
