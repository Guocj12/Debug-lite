/**
 * 段位门控数据一致性自检（tools/verify-tiers.cjs）
 *
 * 为什么需要：段位门控的权威来源是**每件物品/积木自己的 unlockTier**；
 * unlock.json 只是可读快照。之前出现过两类问题，都会让门控悄悄失效：
 *   ① 某张表漏写 unlockTier → 被当作"任何段位都可用"（默认归绿），绿段池变宽；
 *   ② unlock.json 的清单没有跟着物品改动重算 → 文档与实际不一致。
 * 本脚本把这两类问题变成可执行的断言。
 *
 * 用法：node tools/verify-tiers.cjs    （退出码 0 = 全部通过）
 */
const path = require('path');
const D = path.join(__dirname, '..', 'server', 'data');
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];

const P = require(path.join(D, 'plugins.json')).plugins;
const R = require(path.join(D, 'role-templates.json')).roleTemplates;
const S = require(path.join(D, 'skill-templates.json')).skillTemplates;
const C = require(path.join(D, 'ai-node-catalog.json')).nodes;
const U = require(path.join(D, 'unlock.json'));

const fails = [];
const notes = [];

function checkTiered(name, list, idKey) {
  const missing = list.filter((x) => !x.unlockTier);
  const bad = list.filter((x) => x.unlockTier && !TIERS.includes(x.unlockTier));
  if (missing.length) fails.push(`${name}: ${missing.length} 项缺 unlockTier（${missing.slice(0, 5).map((x) => x[idKey]).join(',')}）`);
  if (bad.length) fails.push(`${name}: ${bad.length} 项 unlockTier 非法（${bad.slice(0, 5).map((x) => x[idKey] + '=' + x.unlockTier).join(',')}）`);
  const dist = {};
  for (const x of list) dist[x.unlockTier || '(missing)'] = (dist[x.unlockTier || '(missing)'] || 0) + 1;
  notes.push(`${name}: ${list.length} 项 ${JSON.stringify(dist)}`);
}

checkTiered('插件', P, 'id');
checkTiered('角色模板', R, 'id');
checkTiered('技能模板', S, 'id');
checkTiered('积木节点', C, 'id');

// 积木：unlockTier 必须与 quality 一致（两处写法不一致会让不同脚本得出不同结论）
const mismatch = C.filter((x) => x.unlockTier !== x.quality);
if (mismatch.length) fails.push(`积木节点: ${mismatch.length} 项 unlockTier ≠ quality`);

// unlock.json 快照必须与各表现算一致
const pick = (list, tier, key) => list.filter((x) => (x.unlockTier || 'common') === tier).map((x) => x[key]).sort();
for (const row of U.unlocks) {
  const cmp = [
    ['plugins', pick(P, row.tier, 'id'), (row.plugins || []).slice().sort()],
    ['roleTemplates', pick(R, row.tier, 'id'), (row.roleTemplates || []).slice().sort()],
    ['skills', pick(S, row.tier, 'id'), (row.skills || []).slice().sort()],
    ['aiNodes', pick(C, row.tier, 'id'), (row.aiNodes || []).slice().sort()],
  ];
  for (const [key, actual, listed] of cmp) {
    const same = actual.length === listed.length && actual.every((v, i) => v === listed[i]);
    if (!same) fails.push(`unlock.json[${row.tier}].${key}: 快照 ${listed.length} 项 ≠ 实际 ${actual.length} 项`);
  }
}

const unlock = require(path.join(__dirname, '..', 'server', 'core', 'unlock.js'));
if (!unlock.gatingEnabled) fails.push('unlock.json gating.enabled = false（段位门控整体关闭，等于不生效）');

const ladder = TIERS.map((t) => `${t}: 积木 ${unlock.availableBlocks(t).length} / 插件 ${unlock.filterByTier(P, t).length} / 角色 ${unlock.filterByTier(R, t).length}`);

console.log('=== 段位门控自检 ===');
for (const n of notes) console.log(' ', n);
console.log('=== 可用内容阶梯 ===');
for (const l of ladder) console.log(' ', l);
if (fails.length) {
  console.log('\n[FAIL]');
  for (const f of fails) console.log('  -', f);
  process.exit(1);
}
console.log('\n[OK] 全部通过');
