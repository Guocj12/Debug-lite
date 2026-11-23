'use strict';
/* server/dev/grant.js —— 开发用「发装」实现（`POST /api/v1/dev/grant-items` 的唯一实现处）
 *
 * 用户口径（2026-11-21，已确认）：
 *   · AI 号的全部青色（mythic）物品**不限量**：可以同时装多个相同物品（不再撞 409 `item_in_use`）。
 *   · `all:true` = 把该品质的**全部**角色/技能/插件模板塞进该号仓库。
 *   · `copies:N` = 每个模板给 N 份（每份一个独立 uid → 才能"同时装多个相同物品"）。
 *   · `standard:true` = 数值取**模板标准值**，不随机浮动。
 *       实测结论：现有掉落**本来就浮动**（`core/items.generateRoleItem` 对 `qualities.statRange`
 *       取 `U(1.60, 2.00)`（mythic）乘到模板 baseStats 上；`generatePlugin` 把词条值乘同一个系数）。
 *       因此 `standard:true` 必须**改写**生成结果 → 见本文件 `standardizeItem`：
 *         角色：五维 = `baseStats`（不再乘类别修饰/品质系数），regen 取模板值；
 *         技能：`multiplier/cost/cooldown/bulletLevel` 及各类型 params 取模板基础值（k=1）；
 *         插件：`affixes[].params.v` 取词条注册表的标准值，档位 tier 按"系数 1.0"落段。
 *       结构类随机（插槽数/插槽类型/角色插件点数）**仍按确定性种子掷**：同一 uid 恒得同一份（不漂移）。
 *   · 幂等：uid 由 `(playerId, kind, templateId, quality, 序号)` 内容寻址（`gi_<16hex>`）→
 *     重复调用不会重复发同一份；`copies` 变大时只补差额。
 *
 * 2026-11-21 扩展二（用户口径二，**已按最新口径收窄**）：
 *   「变体多了确实麻烦。那就模板和技能直发最强的（槽最多点最多），插件都发（因为不同点数数值也不同）」
 *   `variants:'max'`（= `'all'` 别名，工具默认）——**不再发全笛卡尔积**：
 *     · 角色：每个 role 模板**只发 1 种结构** = `roleSlotRange` 上界 × `pluginPointsRange` 上界（品质最强）；
 *     · 技能：每个 skill 模板**只发 1 种结构** = `skillSlotRange` 上界（专属槽固定 1，见 qualities.skillExclusiveSlots）；
 *     · 插件：**全部发** —— 每个插件 × 每个 tier（不同 tier 的数值不同）× `copies` 份。
 *   `variants:'full'`（旧实现，保留备用）= 结构变体的完整笛卡尔积（角色 198 种 / 技能 8 种 / 插件各档）；
 *   `variants:'none'` = 每模板 N 份、结构按 seeds 掷（**与旧版逐字节一致**）。
 *
 * 2026-11-21 档位口径三（用户口径：『那几个特殊插件就别做挡位了，可以有些只有一档/二档/三档』）：
 *   · 插件条目可带可选字段 `tiers: [1]` / `[1,2]` / `[2,3]`（序号 1..品质档数）→ 本文件按它生成档位，
 *     不再"每个插件 × 全部 3 档"；缺省（无该字段）= 全部档位（普通插件行为不变）。
 *   · 再生类（rp_regen / 体力循环 rp_sp_regen / 法力循环 rp_mp_regen）在 plugins.json 里写 `tiers:[1]`
 *     → 每号只出 1 档（原来三档系数不同但回复值取整后都是 +1，等于没差异）。
 *   · `core/items.generatePlugin` 同步尊重该字段（随机掉落也只会落在允许档位）。
 *   · 计数不再用"每插件固定 3 档"：`summarizePlan` 按每个插件自己的允许档位数累加。
 *   结构参数**显式指定**（不靠 uid 种子掷）：`applyVariant` 在 `items.generate*` 产出后改写
 *     `slotCount`/`slots`/`pluginPoints`/`tier` + 词条值；插槽**类型**用 `items.rollSlots` 以
 *     `(模板, 变体签名, 品质)` 派生的确定性种子掷（同一变体恒得同一套槽型）。
 *   变体 uid = `gi_<16hex>` over `(playerId, 'variants', kind, templateId, quality, 变体签名, 序号)`
 *     → 与"每模板 N 份"的旧 uid 互不冲突，两种模式可共存且各自幂等。
 *   **桶容量**：`service-config.json` 的 `warehouse.maxPerBucket`（500，**按桶分别计**）为上限。
 *     实测（mythic，copies=2）：role 22 / skill 8 / rolePlugin 240 / skillPlugin 138 —— 四桶都远低于 500，
 *     因此**不需要**改上限（本文件也不改 service-config / 仓储层）。真超限（如 copies≥5）时先算余量，
 *     按计划顺序从尾部截断（计划是"份"在外层 → 天然表现为"先保第 1 份的全套插件"，角色/技能退化为各 1 份），
 *     并在响应里回带 `caps/skippedByBucket/skippedSample`。
 *
 * 存储口径：只走既有写路径 `store.grantBox`（journal `box.opened`：上限校验 + uid 分配 + apply 重放），
 *   以及 `store.accountPatch`（journal `account.patched`：打 `flags.aiPlayer` 标记，可重放/可审计）。
 */

const crypto = require('node:crypto');
const itemsMod = require('../core/items.js');
const rngMod = require('../core/rng.js');

const ROLE_TEMPLATES = require('../data/role-templates.json').roleTemplates;
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const PLUGIN_DEFS = require('../data/plugins.json').plugins;
const QUALITIES = require('../data/qualities.json').qualities;
const MECHANICS = require('../data/skill-mechanics.json');
const AFFIX_REGISTRY = require('../data/affix-registry.json');
const SERVICE_CONFIG = require('../data/service-config.json');

const FLAT_STATS = ['atk', 'def', 'hp', 'sp', 'mp'];
const QUALITY_BY_ID = Object.fromEntries(QUALITIES.map((q) => [q.id, q]));
const QUALITY_IDS = QUALITIES.map((q) => q.id);
const AFFIX_BY_ID = AFFIX_REGISTRY.affixes || {};
const DOMAIN_OF_KIND = AFFIX_REGISTRY._domainOfKind || {};
const STAT_PRECISION = MECHANICS.precision && Number.isInteger(MECHANICS.precision.stat) ? MECHANICS.precision.stat : 2;
const COPIES_MIN = 1;
const COPIES_MAX = 10; // 40 个角色插件 × 10 = 400 < 500（service-config warehouse.maxPerBucket）
const VARIANT_MODES = ['none', 'max', 'full'];
const BUCKET_ORDER = ['role', 'skill', 'rolePlugin', 'skillPlugin'];
const DEFAULT_MAX_PER_BUCKET = 500;

function hashHex(text, n) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, n);
}

function round2(x) {
  return Math.round(Number(x) * 100) / 100;
}

// 词条数值精度（= core/items 的 round2：实为 skill-mechanics.precision.stat 位，当前 3 位）
function roundStat(x) {
  const scale = Math.pow(10, STAT_PRECISION);
  return Math.round(Number(x) * scale) / scale;
}

// 系数恒为 1.0 时该品质落在第几档（= core/items.tierOfValue(1, quality)，仅用于 standard 的 tier）
function tierAtUnitCoeff(quality) {
  const q = QUALITY_BY_ID[quality];
  const tiers = (q && Array.isArray(q.tiers)) ? q.tiers : [];
  for (let i = 0; i < tiers.length; i += 1) if (1 <= tiers[i][1]) return i + 1;
  return tiers.length > 0 ? tiers.length : 1;
}

/* ---------------- 发放计划（模板 × 份数） ---------------- */

function planOf(copies) {
  const out = [];
  for (const t of ROLE_TEMPLATES) {
    for (let i = 0; i < copies; i += 1) out.push({ kind: 'role', templateId: t.id, def: t, index: i });
  }
  for (const t of SKILL_TEMPLATES) {
    for (let i = 0; i < copies; i += 1) out.push({ kind: 'skill', templateId: t.id, def: t, index: i });
  }
  for (const d of PLUGIN_DEFS) {
    for (let i = 0; i < copies; i += 1) out.push({ kind: d.kind, templateId: d.id, def: d, index: i });
  }
  return out;
}

function uidOf(playerId, plan, quality) {
  const key = [playerId, plan.kind, plan.templateId, quality, plan.index].join('|');
  return `gi_${hashHex(key, 16)}`;
}

/* ---------------- 变体：结构参数全部从数据现算 ---------------- */

// [lo,hi] 整数区间 → 逐值展开（区间非法 → RangeError，宁可报错也不静默少发）
function rangeInts(range, label) {
  if (!Array.isArray(range) || range.length !== 2
    || !Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] > range[1]) {
    throw new RangeError(`${label} 非法（应为 [lo,hi] 整数闭区间，收到 ${JSON.stringify(range)}）`);
  }
  const out = [];
  for (let v = range[0]; v <= range[1]; v += 1) out.push(v);
  return out;
}

function qualityOf(quality) {
  const q = QUALITY_BY_ID[quality];
  if (!q) throw new RangeError(`未知品质 ${quality}`);
  return q;
}

// 插槽数取值集合：角色 = roleSlotRange，技能 = skillSlotRange（技能另有固定 1 个专属槽）
function slotCountsOf(quality, kind) {
  const q = qualityOf(quality);
  const range = kind === 'skill' ? q.skillSlotRange : q.roleSlotRange;
  return rangeInts(range, `品质 ${quality} 的 ${kind} 插槽区间`);
}

// 角色模板插件点数取值集合：pluginPointsRange
function pluginPointsOf(quality) {
  return rangeInts(qualityOf(quality).pluginPointsRange, `品质 ${quality} 的 pluginPointsRange`);
}

// 档位取值集合：[{tier, lo, hi}]（lo/hi = 该档系数段的下/上界；standard 取 lo = 该档"标准系数"）
function tierStepsOf(quality) {
  const q = qualityOf(quality);
  const tiers = Array.isArray(q.tiers) ? q.tiers : [];
  return tiers.map((seg, i) => ({ tier: i + 1, lo: Number(seg[0]), hi: Number(seg[1]) }));
}

/**
 * 某插件**可用**的档位段（2026-11-21 用户口径：'那几个特殊插件就别做档位了，可以有些只有一档/二档/三档'）
 *   数据侧：plugins.json 条目可选字段 `tiers: [1]` / `[1,2]` / `[2,3]` …（序号 1..品质档数）
 *   缺省（无该字段 / 空数组 / 全非法）= 品质的全部档位（普通插件行为不变）
 *   非法序号（越界、非整数、重复）在此过滤掉，不静默改变普通插件行为
 */
function pluginTierStepsOf(def, steps) {
  const want = (def && Array.isArray(def.tiers)) ? def.tiers : null;
  if (!want) return steps;
  const picked = steps.filter((st) => want.some((t) => Number.isInteger(t) && t === st.tier));
  return picked.length ? picked : steps;
}

// 品质最强结构（用户口径二：模板/技能"直发最强的"）
function maxStructureOf(quality) {
  const roleSlots = slotCountsOf(quality, 'role');
  const rolePoints = pluginPointsOf(quality);
  const skillSlots = slotCountsOf(quality, 'skill');
  return {
    roleSlotCount: roleSlots[roleSlots.length - 1],
    rolePluginPoints: rolePoints[rolePoints.length - 1],
    skillSlotCount: skillSlots[skillSlots.length - 1],
  };
}

// 变体签名（进 uid，也用于派生"插槽类型"的确定性种子）
function variantSignatureOf(plan) {
  return plan.variant === undefined ? '-' : String(plan.variant);
}

/**
 * `variants:'max'` 计划（**工具默认 / 推荐**）：模板只发最强结构，插件全 tier
 *   copies 是**外层**：先发完第 1 份的全套，再发第 2 份……
 *   → 若桶容量不足而截断，天然表现为"保住第 1 份的全套插件，角色/技能退化为各 1 份"。
 */
function planMaxOf(copies, quality) {
  const max = maxStructureOf(quality);
  const steps = tierStepsOf(quality);
  const out = [];
  for (let i = 0; i < copies; i += 1) {
    for (const t of ROLE_TEMPLATES) {
      out.push({
        kind: 'role', templateId: t.id, def: t, index: i,
        slotCount: max.roleSlotCount, pluginPoints: max.rolePluginPoints,
        variant: `s${max.roleSlotCount}p${max.rolePluginPoints}`,
      });
    }
    for (const t of SKILL_TEMPLATES) {
      out.push({
        kind: 'skill', templateId: t.id, def: t, index: i,
        slotCount: max.skillSlotCount, variant: `s${max.skillSlotCount}`,
      });
    }
    for (const d of PLUGIN_DEFS) {
      for (const st of pluginTierStepsOf(d, steps)) {
        out.push({ kind: d.kind, templateId: d.id, def: d, index: i, tier: st.tier, variant: `t${st.tier}` });
      }
    }
  }
  return out;
}

/**
 * `variants:'full'` 计划（旧实现，保留备用）：结构变体的完整笛卡尔积
 *   角色：模板 × 每个 slotCount × 每个 pluginPoints；技能：模板 × 每个通用槽数；插件：每个插件 × 每个**允许的** tier
 */
function planFullOf(copies, quality) {
  const roleSlots = slotCountsOf(quality, 'role');
  const rolePoints = pluginPointsOf(quality);
  const skillSlots = slotCountsOf(quality, 'skill');
  const steps = tierStepsOf(quality);
  const out = [];
  for (let i = 0; i < copies; i += 1) {
    for (const t of ROLE_TEMPLATES) {
      for (const sc of roleSlots) {
        for (const pp of rolePoints) {
          out.push({
            kind: 'role', templateId: t.id, def: t, index: i,
            slotCount: sc, pluginPoints: pp, variant: `s${sc}p${pp}`,
          });
        }
      }
    }
    for (const t of SKILL_TEMPLATES) {
      for (const sc of skillSlots) {
        out.push({ kind: 'skill', templateId: t.id, def: t, index: i, slotCount: sc, variant: `s${sc}` });
      }
    }
    for (const d of PLUGIN_DEFS) {
      for (const st of pluginTierStepsOf(d, steps)) {
        out.push({ kind: d.kind, templateId: d.id, def: d, index: i, tier: st.tier, variant: `t${st.tier}` });
      }
    }
  }
  return out;
}

function planVariantOf(mode, copies, quality) {
  if (mode === 'full') return planFullOf(copies, quality);
  return planMaxOf(copies, quality);
}

function variantUidOf(playerId, plan, quality) {
  const key = [playerId, 'variants', plan.kind, plan.templateId, quality, variantSignatureOf(plan), plan.index].join('|');
  return `gi_${hashHex(key, 16)}`;
}

// 计划摘要（回带给 CLI：各类发多少件 / 总量 / 每桶件数）
function summarizePlan(mode, copies, quality) {
  const roleSlots = slotCountsOf(quality, 'role');
  const rolePoints = pluginPointsOf(quality);
  const skillSlots = slotCountsOf(quality, 'skill');
  const steps = tierStepsOf(quality);
  const max = maxStructureOf(quality);
  // 插件按**每插件自己的允许档位**计数（再生类只有 1 档 → 不再 ×3）
  const pluginKinds = {};
  for (const d of PLUGIN_DEFS) {
    const k = d.kind;
    const n = pluginTierStepsOf(d, steps).length;
    pluginKinds[k] = pluginKinds[k] || { templates: 0, variants: 0 };
    pluginKinds[k].templates += 1;
    pluginKinds[k].variants += n;
  }
  const rolePerCopy = mode === 'full' ? ROLE_TEMPLATES.length * roleSlots.length * rolePoints.length : ROLE_TEMPLATES.length;
  const skillPerCopy = mode === 'full' ? SKILL_TEMPLATES.length * skillSlots.length : SKILL_TEMPLATES.length;
  const pluginPerKind = Object.fromEntries(
    Object.keys(pluginKinds).map((k) => [k, pluginKinds[k].variants]),
  );
  const pluginPerCopy = Object.values(pluginPerKind).reduce((a, b) => a + b, 0);
  return {
    mode, copies,
    role: {
      templates: ROLE_TEMPLATES.length,
      slotCounts: mode === 'full' ? roleSlots : [max.roleSlotCount],
      pluginPoints: mode === 'full' ? rolePoints : [max.rolePluginPoints],
      variantsPerTemplate: mode === 'full' ? roleSlots.length * rolePoints.length : 1,
      variants: rolePerCopy,
      perCopy: rolePerCopy,
      total: rolePerCopy * copies,
    },
    skill: {
      templates: SKILL_TEMPLATES.length,
      slotCounts: mode === 'full' ? skillSlots : [max.skillSlotCount],
      exclusiveSlots: 1,
      variantsPerTemplate: mode === 'full' ? skillSlots.length : 1,
      variants: skillPerCopy,
      perCopy: skillPerCopy,
      total: skillPerCopy * copies,
    },
    plugin: {
      tiers: steps.map((s) => s.tier),
      tierList: Object.fromEntries(PLUGIN_DEFS.map((d) => [d.id, pluginTierStepsOf(d, steps).map((s) => s.tier)])),
      perKind: Object.fromEntries(Object.keys(pluginKinds).map((k) => [k, {
        templates: pluginKinds[k].templates,
        variants: pluginKinds[k].variants,
        perCopy: pluginKinds[k].variants,
        total: pluginKinds[k].variants * copies,
      }])),
      variants: pluginPerCopy,
      perCopy: pluginPerCopy,
      total: pluginPerCopy * copies,
    },
    total: (rolePerCopy + skillPerCopy + pluginPerCopy) * copies,
    byBucket: {
      role: rolePerCopy * copies,
      skill: skillPerCopy * copies,
      rolePlugin: (pluginPerKind.rolePlugin || 0) * copies,
      skillPlugin: (pluginPerKind.skillPlugin || 0) * copies,
    },
  };
}

/* ---------------- 标准值（不浮动） ---------------- */

// 技能标准参数：与 generateSkillItem 同一张表（skill-mechanics.json）逐字段取模板基础值（k = 1）
function standardSkillParams(t) {
  const mech = MECHANICS.types[t.type];
  if (!mech) throw new RangeError(`未登记技能类型 ${t.type}（skill-mechanics.json）`);
  const cost = {};
  for (const dim of MECHANICS.costDims) cost[dim] = t.baseCost[dim];
  const params = {
    multiplier: round2(t.baseMultiplier),
    cost,
    cooldown: Math.max(MECHANICS.bounds.minCooldown, t.cooldown),
    bulletLevel: t.bulletLevel,
  };
  for (const [field, mode] of Object.entries(mech.params)) {
    if (mode === 'pair') params[field] = [t[field][0], t[field][1]];
    else params[field] = t[field];
  }
  params.falloff = t.falloff;
  return params;
}

function standardizeItem(item, plan, quality) {
  // 2026-11-23 派生改造：标准件 = 系数 1 / 不套类型修饰。写入 stats/params/affixes 快照供旧读兼容，
  //   同时写 rolls/rollMod/roll，保证读取时按当前表派生出的值与这份标准值一致。
  if (plan.kind === 'role') {
    const base = plan.def.baseStats || {};
    for (const k of FLAT_STATS) item.stats[k] = Math.max(1, Math.round(Number(base[k]) || 0));
    item.rollMod = { type: 'standard' }; // 标准件不套类型修饰：modifiedBase = baseStats
    item.rolls = {};
    for (const k of FLAT_STATS) item.rolls[k] = 1;
    item.regen = {
      mp: plan.def.regen ? plan.def.regen.mp : 0,
      sp: plan.def.regen ? plan.def.regen.sp : 0,
    };
    return item;
  }
  if (plan.kind === 'skill') {
    item.params = standardSkillParams(plan.def);
    item.roll = 1; // k=1：multiplier=round3(base)、cooldown=base
    delete item.cooldownOverride;
    return item;
  }
  // 插件（rolePlugin / skillPlugin）：词条取注册表标准值（generatePlugin 里是 × 品质系数）
  //   `noRoll:true` 词条不随品质浮动 → 标准件与生成器都写定义值（v 不变）
  item.affixes = (plan.def.affixes || []).map((a) => {
    const out = { id: a.id, desc: a.desc, params: Object.assign({}, a.params) };
    if (a.noRoll === true) out.noRoll = true;
    return out;
  });
  item.tier = tierAtUnitCoeff(quality);
  item.roll = 1; // stat 类词条 = round3(base × 1)；int 类读取时保留快照值
  return item;
}

/* ---------------- 变体：把结构参数显式钉到实例上 ---------------- */

// 插槽类型种子：只由 (类型, 模板, 变体签名, 品质) 决定 → 同一变体跨账号同一套槽型
function slotSeedOf(plan, quality) {
  const key = ['variant-slots', plan.kind, plan.templateId, variantSignatureOf(plan), quality].join('|');
  return (parseInt(hashHex(key, 8), 16) % 0x7ffffffe) + 1;
}

// 插件词条：按给定系数 coeff 重算（照抄 generatePlugin 的规则：domain 不符跳过；roll=int 取整，其余留 precision.stat 位）
function pluginAffixesAt(def, kind, coeff) {
  const wantDomain = DOMAIN_OF_KIND[kind];
  const affixes = [];
  for (const a of def.affixes || []) {
    const reg = AFFIX_BY_ID[a.id];
    if (!reg) continue; // 未登记词条：generatePlugin 只 warn 并跳过 → 此处同样跳过（不落脏数据）
    if (wantDomain && reg.domain && reg.domain !== 'both' && reg.domain !== wantDomain) continue;
    const v = a.noRoll === true
      ? Number(a.params.v) // 固定词条：不乘 coeff（含变体件）
      : (reg.roll === 'int'
        ? Math.round(Number(a.params.v) * coeff)
        : roundStat(Number(a.params.v) * coeff));
    const out = { id: a.id, desc: a.desc, params: Object.assign({}, a.params, { v }) };
    if (a.noRoll === true) out.noRoll = true;
    affixes.push(out);
  }
  return affixes;
}

/**
 * 把"变体指定的结构"钉到已生成的实例上（不改 core/items：生成后再改写，保持既有随机消费顺序不变）
 *   角色：slotCount = 变体槽数；slots = 按确定性种子掷的槽型；pluginPoints = 变体点数
 *   技能：slotCount = 变体通用槽数；slots = 1 专属 + N 通用（rollSlots 的 skill 分支）
 *   插件：tier = 变体档位；affixes = 该档系数下的词条值（standard → 档位下界系数，不随机）
 */
function applyVariant(item, plan, quality, standard, rng) {
  if (plan.kind === 'role') {
    item.slotCount = plan.slotCount;
    item.slots = itemsMod.rollSlots('role', quality, plan.def, rngMod.createRng(slotSeedOf(plan, quality)), plan.slotCount);
    item.pluginPoints = plan.pluginPoints;
    return item;
  }
  if (plan.kind === 'skill') {
    item.slotCount = plan.slotCount;
    item.slots = itemsMod.rollSlots('skill', quality, plan.def, rng, plan.slotCount);
    return item;
  }
  const steps = tierStepsOf(quality);
  const step = steps[plan.tier - 1];
  if (!step) throw new RangeError(`档位 ${plan.tier} 不在品质 ${quality} 的 tiers 内`);
  // standard = 该档"标准系数"（档位下界）；非 standard = 该档内随机浮动（仍保证落在本档）
  const coeff = standard ? step.lo : step.lo + (step.hi - step.lo) * rng.float(0, 1);
  item.tier = plan.tier;
  item.affixes = pluginAffixesAt(plan.def, plan.kind, coeff);
  item.roll = coeff; // 结构变体钉 coeff 后，读取派生必须用同一个 coeff（否则会回到生成时的随机值）
  return item;
}

/* ---------------- 生成一件 ---------------- */

function makeItem(playerId, plan, quality, standard) {
  // 内容寻址的种子：同一 uid 恒得同一份结构（插槽数/插槽类型/点数）
  const seed = (parseInt(hashHex(`${playerId}|${plan.kind}|${plan.templateId}|${quality}|${plan.index}`, 8), 16)
    % 0x7ffffffe) + 1;
  const rng = rngMod.createRng(seed);
  let item;
  if (plan.kind === 'role') item = itemsMod.generateRoleItem(plan.def, quality, rng);
  else if (plan.kind === 'skill') item = itemsMod.generateSkillItem(plan.def, quality, rng);
  else item = itemsMod.generatePlugin(plan.kind, quality, rng, [plan.def]);
  item.uid = uidOf(playerId, plan, quality);
  if (standard) standardizeItem(item, plan, quality);
  return item;
}

// 变体件：种子含变体签名（不同变体的随机前缀不同），生成后把结构钉成变体指定值
function makeVariantItem(playerId, plan, quality, standard) {
  const seed = (parseInt(hashHex(
    `${playerId}|variants|${plan.kind}|${plan.templateId}|${quality}|${variantSignatureOf(plan)}|${plan.index}`, 8,
  ), 16) % 0x7ffffffe) + 1;
  const rng = rngMod.createRng(seed);
  let item;
  if (plan.kind === 'role') item = itemsMod.generateRoleItem(plan.def, quality, rng);
  else if (plan.kind === 'skill') item = itemsMod.generateSkillItem(plan.def, quality, rng);
  else item = itemsMod.generatePlugin(plan.kind, quality, rng, [plan.def]);
  item.uid = variantUidOf(playerId, plan, quality);
  if (standard) standardizeItem(item, plan, quality);
  applyVariant(item, plan, quality, standard, rng);
  return item;
}

/* ---------------- 主流程 ---------------- */

function bucketOfKind(kind) {
  if (kind === 'role' || kind === 'skill' || kind === 'rolePlugin' || kind === 'skillPlugin') return kind;
  return 'role';
}

// 桶上限：service-config.json 的 warehouse.maxPerBucket（与仓储层 warehouseMaxPerBucketOf 同源同值）
function maxPerBucketOf() {
  const v = SERVICE_CONFIG && SERVICE_CONFIG.warehouse && SERVICE_CONFIG.warehouse.maxPerBucket;
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_MAX_PER_BUCKET;
}

function bucketCounts(buckets) {
  const out = {};
  for (const key of BUCKET_ORDER) {
    out[key] = Array.isArray(buckets && buckets[key]) ? buckets[key].length : 0;
  }
  return out;
}

function variantModeOf(raw) {
  if (raw === undefined || raw === null || raw === false) return 'none';
  if (raw === true) return 'max';
  const s = String(raw).trim().toLowerCase();
  // `all` 是 2026-11-21 第一版口径的词；用户已收窄 → 现在与 `max` 同义（不再发全笛卡尔积）
  if (s === 'max' || s === 'all' || s === 'best' || s === 'strongest' || s === '1' || s === 'true') return 'max';
  if (s === 'full' || s === 'cartesian') return 'full';
  if (s === 'none' || s === '0' || s === 'false' || s === '') return 'none';
  const err = new Error(`未知 variants 取值 ${JSON.stringify(raw)}（可选：max / full / none）`);
  err.code = 'bad_request';
  throw err;
}

/**
 * 给一个账号发装。
 * @param {{store:object, playerId:string, quality?:string, copies?:number, standard?:boolean, markAi?:boolean,
 *   variants?:('max'|'all'|'full'|'none'|boolean)}} input
 * @returns {Promise<{granted:number, requested:number, skipped:number, copies:number, quality:string,
 *   standard:boolean, variants:string, plan:object, caps:object, byBucket:object, skippedByBucket:object,
 *   buckets:object, counts:object, before:object, aiMarked:boolean}>}
 */
async function grantItems(input) {
  const o = input || {};
  const store = o.store;
  if (!store || typeof store.grantBox !== 'function') {
    const err = new Error('grantItems 需要已装配的 store 适配器（store.grantBox 不可用）');
    err.code = 'store_unavailable';
    throw err;
  }
  const playerId = String(o.playerId || '');
  if (!playerId) throw Object.assign(new Error('需要 playerId'), { code: 'bad_request' });
  const quality = String(o.quality || 'mythic');
  if (!QUALITY_IDS.includes(quality)) {
    const err = new Error(`未知品质 ${quality}（可选：${QUALITY_IDS.join('/')}）`);
    err.code = 'bad_request';
    throw err;
  }
  const copies = Math.min(COPIES_MAX, Math.max(COPIES_MIN, Number.isInteger(o.copies) ? o.copies : 1));
  const standard = o.standard !== false; // 缺省 true：用户口径"标准数值不浮动"
  const variants = variantModeOf(o.variants);
  const plan = variants === 'none' ? planOf(copies) : planVariantOf(variants, copies, quality);
  const uidFn = variants === 'none' ? uidOf : variantUidOf;
  const planSummary = summarizePlan(variants, copies, quality);

  const archive = await store.loadArchive(playerId);
  if (!archive) {
    const err = new Error(`档案 ${playerId} 不存在`);
    err.code = 'store_not_found';
    throw err;
  }

  // ① 幂等：按 uid 判"已经发过没有" —— 已发过的模板+序号(或变体+序号) 一律跳过（不发重复份）
  const have = new Set();
  const buckets = (archive.warehouse && archive.warehouse.buckets) || {};
  for (const key of Object.keys(buckets)) {
    for (const it of Array.isArray(buckets[key]) ? buckets[key] : []) {
      if (it && typeof it.uid === 'string') have.add(it.uid);
    }
  }
  const wanted = [];
  for (const p of plan) {
    const uid = uidFn(playerId, p, quality);
    if (have.has(uid)) continue;
    wanted.push({ plan: p, uid });
  }

  const before = bucketCounts(buckets);

  // ② 打 AI 标记（幂等：已经是 true 时 apply 只返回 changed=false）
  let aiMarked = false;
  if (o.markAi !== false && typeof store.accountPatch === 'function') {
    const patched = await store.accountPatch({
      playerId, flags: { aiPlayer: true }, reason: 'dev-grant-items',
    });
    aiMarked = !!(patched && patched.flags && patched.flags.aiPlayer === true);
  }

  // ③ 桶容量闸门（按桶独立计；计划顺序 = 份在外层 → 尾部截断时先保第 1 份的全套）
  const cap = maxPerBucketOf();
  const room = {};
  for (const key of BUCKET_ORDER) room[key] = Math.max(0, cap - (before[key] || 0));
  const kept = [];
  const skippedByBucket = {};
  const skippedSample = [];
  for (const w of wanted) {
    const bucket = bucketOfKind(w.plan.kind);
    if ((room[bucket] || 0) > 0) {
      room[bucket] -= 1;
      kept.push(w);
    } else {
      skippedByBucket[bucket] = (skippedByBucket[bucket] || 0) + 1;
      if (skippedSample.length < 8) {
        skippedSample.push(`${w.plan.templateId}${w.plan.variant === undefined ? '' : `#${w.plan.variant}`}`);
      }
    }
  }
  const byBucket = {};
  for (const w of kept) {
    const bucket = bucketOfKind(w.plan.kind);
    byBucket[bucket] = (byBucket[bucket] || 0) + 1;
  }

  if (kept.length === 0) {
    return {
      granted: 0, requested: plan.length, skipped: plan.length, copies, quality, standard, variants,
      plan: planSummary, caps: { maxPerBucket: cap },
      byBucket: {}, skippedByBucket, skippedSample,
      buckets: Object.fromEntries(BUCKET_ORDER.map((k) => [k, 0])),
      counts: before, before, aiMarked,
    };
  }

  // ④ 生成 + 落库（grantBox：上限校验 / uid 分配 / journal `box.opened` / apply）
  const items = kept.map((w) => (variants === 'none'
    ? makeItem(playerId, w.plan, quality, standard)
    : makeVariantItem(playerId, w.plan, quality, standard)));
  const seed = (crypto.randomBytes(4).readUInt32BE(0) % 0x7ffffffe) + 1;
  const granted = await store.grantBox({
    playerId, seed, tier: quality, times: items.length, items,
  });

  const counts = granted.counts || {};
  const delta = {};
  for (const key of Object.keys(counts)) delta[key] = (counts[key] || 0) - (before[key] || 0);

  return {
    granted: items.length,
    requested: plan.length,
    skipped: plan.length - items.length,
    copies,
    quality,
    standard,
    variants,
    plan: planSummary,
    caps: { maxPerBucket: cap },
    byBucket,
    skippedByBucket,
    skippedSample,
    buckets: delta,
    counts,
    before,
    aiMarked,
    grantId: granted.grantId === undefined ? null : granted.grantId,
  };
}

module.exports = {
  COPIES_MIN,
  COPIES_MAX,
  VARIANT_MODES,
  QUALITY_IDS,
  planOf,
  planMaxOf,
  planFullOf,
  summarizePlan,
  maxStructureOf,
  slotCountsOf,
  pluginPointsOf,
  tierStepsOf,
  uidOf,
  variantUidOf,
  makeItem,
  makeVariantItem,
  applyVariant,
  standardizeItem,
  grantItems,
  bucketOfKind,
  maxPerBucketOf,
};
