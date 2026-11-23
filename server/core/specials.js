'use strict';
/* server/core/specials.js —— 概率类 special 的**唯一叠加口径**（2026-11-23 机制改造）
 *
 * 背景：dodgeChance / lifesteal 原本在 `items.applyAffixes`、`skills.addSpecial`、
 *   `skills.applyExclusive`、`engine.dealDamage` 四处各自「累加 + cap 1」。叠 3 条同额词条
 *   得到 3v（第三条收益与第一条完全相同），且三处封顶口径稍有出入就会「面板 ≠ 实战」。
 *
 * 现在的口径（本次只改 dodgeChance / lifesteal）：
 *   · dodgeChance、lifesteal —— **乘法叠加**：combined = 1 − Π(1 − v_i)
 *       每一条词条贡献独立、结果永不超 1、边际递减（第 3 条的同额增量 = v·(1−v)²）。
 *   · critChance —— 保持既有语义：Σv，再按 affix-registry.caps.probability 封顶（默认 1）。
 *   · thorns / critMul / lowHpAtk —— 保持既有语义：Σv，不封顶。
 *
 * 为什么是「分组合并」而不是「把技能词条也塞进面板」：
 *   面板值 P = 1 − Π(1 − p_i) 已经是角色词条的合并结果；技能侧 S = 1 − Π(1 − s_j)。
 *   引擎最终用 1 − (1−P)(1−S) = 1 − Π(1 − 全部贡献)，与「所有词条一起乘」逐值等价，
 *   所以三层（items / skills / engine）可以各自合并、彼此无需知道对方展开后的明细。
 *
 * 数值漂移防护：`combine` 对缺省/0 值直接返回另一侧（不做 1−(1−x) 往返），
 *   保证「只有面板值、没有技能值」时引擎读到的值与面板值**逐位相同**（断言脚本依赖这一点）。
 */
const PROBABILITY_CAP = require('../data/affix-registry.json').caps.probability;

// 乘法叠加字段（新增同类概率词条时只改这一处）
const MULTIPLICATIVE_FIELDS = new Set(['dodgeChance', 'lifesteal']);
// 加法 + 封顶字段（保持既有语义；cap 值取注册表 caps.probability）
const CAPPED_FIELDS = new Set(['critChance']);

function clamp01(x) {
  if (!Number.isFinite(x)) return 0;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x;
}

function isMultiplicative(field) {
  return MULTIPLICATIVE_FIELDS.has(field);
}

// 两条同字段贡献的合并（a/b 任一缺省 → 返回另一侧；乘法字段单值先夹到 [0,1]）
function combine(field, a, b) {
  const hasA = typeof a === 'number' && Number.isFinite(a);
  const hasB = typeof b === 'number' && Number.isFinite(b);
  if (isMultiplicative(field)) {
    if (!hasA && !hasB) return 0;
    if (!hasB) return clamp01(a);
    if (!hasA) return clamp01(b);
    // 0 是乘法单位元：直接返回另一侧，避免 1−(1−x) 的浮点往返（面板/引擎逐位一致）
    if (a === 0) return clamp01(b);
    if (b === 0) return clamp01(a);
    return clamp01(1 - (1 - clamp01(a)) * (1 - clamp01(b)));
  }
  const sum = (hasA ? a : 0) + (hasB ? b : 0);
  if (CAPPED_FIELDS.has(field)) return Math.min(PROBABILITY_CAP, sum);
  return sum;
}

// 往聚合表里追加一条贡献（items.applyAffixes / skills.addSpecial / skills.applyExclusive 共用）
//   `capped`：该词条在注册表里声明了 cap:'probability'（只有 critChance 会走到这条分支；
//   dodgeChance/lifesteal 已先进入乘法分支，cap 字段只是语义标注，不再参与运算）。
function accumulate(map, field, value, capped) {
  const v = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (isMultiplicative(field)) {
    map[field] = combine(field, map[field], v);
    return map[field];
  }
  const cap = capped ? PROBABILITY_CAP : Infinity;
  map[field] = Math.min(cap, (map[field] || 0) + v);
  return map[field];
}

// 两组 special 的合并（引擎：面板 special + 本条技能 payload.specials）
//   逐字段按同一口径合并；只出现在一侧的字段原样带出（乘法字段仍夹 [0,1]）。
function mergeSpecials(a, b) {
  const out = {};
  for (const [field, value] of Object.entries(a || {})) {
    if (typeof value === 'number' && Number.isFinite(value)) out[field] = value;
  }
  for (const [field, value] of Object.entries(b || {})) {
    if (!(typeof value === 'number' && Number.isFinite(value))) continue;
    out[field] = combine(field, out[field], value);
  }
  return out;
}

// 同一字段多条贡献的合并（断言脚本/调用方只拿到原始 v 列表时用）
function combineAll(field, values) {
  let acc = 0;
  for (const v of values || []) acc = combine(field, acc, v);
  return acc;
}

module.exports = {
  PROBABILITY_CAP,
  MULTIPLICATIVE_FIELDS,
  CAPPED_FIELDS,
  isMultiplicative,
  combine,
  accumulate,
  mergeSpecials,
  combineAll,
};
