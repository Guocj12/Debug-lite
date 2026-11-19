'use strict';
/* server/ailab/standard.js —— AI 试验环境（ailab）的"标准物品"生成层（L6）
 *
 * 用户口径（2026-11-19）：
 *   · AI 账号解锁**全部物品**，全部为**绿色品质（common）标准属性（数值不浮动）**；
 *   · 物品由**正式生成路径**产出（core/items.generateRoleItem / generateSkillItem / generatePlugin），
 *     不手写物品对象 —— 否则字段形状会与正式环境漂移；
 *   · uid 由模板/插件 id 派生（`lab_role_*` / `lab_skill_*` / `lab_plugin_*`），**跨进程/跨重启稳定**，
 *     便于"同一个 uid 在所有 AI 账号里指的是同一件东西"，也便于回放（帧不落盘，靠 seed+loadout 重算）。
 *
 * "数值不浮动"的实现：注入一个**标准 rng**（STANDARD_RNG）——
 *   · 系数区间（如 common statRange [0.80, 1.05]）→ 恒取 1.00 ⇒ 五维/倍率/冷却 = 模板基准值 × 1.00；
 *   · 整数区间（插槽数 roleSlotRange/skillSlotRange、角色插件点数 pluginPointsRange）→ 恒取上限
 *     （绿品质角色 = 2 槽 / 3 点；绿技能 = 1 专属槽 + 1 通用槽）；
 *   · int() → 下限（类型修饰的随机低属性/专家 spread 洗牌位置确定）；
 *   · pick() → 池首项（生成时我们用 poolOverride 单元素池，故这里恒等于"这件插件"）。
 * 于是每个账号拿到的 63 件插件 / 4 个技能 / 11 个角色**逐值相同**，且与正式生成器同源。
 *
 * 说明（真实数据，不造假）：`server/data/role-templates.json` 当前是 **11** 个角色模板（不是 8）；
 *   本模块按数据表全量生成，manifest/catalog 会如实报 11。技能模板 4 条（4 种类型），插件 63 件。
 */
const itemsMod = require('../core/items.js');
const blueprintMod = require('../ai/blueprint.js');
const astMod = require('../ai/ast.js');

const ROLE_TEMPLATES = require('../data/role-templates.json').roleTemplates;
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const PLUGINS = require('../data/plugins.json').plugins;
const AI_NODE_CATALOG = require('../data/ai-node-catalog.json').nodes;
const BATTLE_CFG = require('../data/battle-config.json');
const QUALITIES = require('../data/qualities.json');

// 品质：青（mythic）—— 用户 2026-11-19 纠正口径（"全部青品质，保证槽位与点数充足"）
//   青品质：roleSlotRange [4,6] → 取上限 6 槽；pluginPointsRange [10,15] → 取上限 15 点；
//           skillSlotRange [3,4] → 1 专属 + 4 通用槽；statRange [1.60,2.00] → 标准系数取 1.60。
const QUALITY = 'mythic';
// 段位：无段位（用户口径）。显式取最高段位只为兼容"门控被打开"的配置
//   （unlock.json gating.enabled=true 时 validateUnlock/tier 判定才会参与；默认 false ⇒ 与段位无关）。
const TIER = 'mythic';

/* ---------- 标准 rng（确定性 + 数值不浮动） ----------
 * 2026-11-19 修正：早期版本用一个**常量** rng（所有 float 返回同一值），导致角色 6 个插槽
 * 被权重掷骰全部落成同一类型（special），配装自由度退化为 1 类插件。现改为
 * **每件物品一个由 id 派生的固定种子**（sha256 → seed）：
 *   · 同一件物品在任何账号/任何进程里逐值相同（"数值不浮动"= 不随账号随机）；
 *   · 权重类掷骰（插槽类型、类型修饰的随机低属性）在物品之间不同（有正常分布）。
 * 固定口径：
 *   · 系数区间（如青品质 statRange [1.60,2.00]）→ 恒取**区间下限**（1.60，该品质的标准值）；
 *   · 整数区间且 hi>1（插槽数 / 插件点数）→ 恒取**上限**（槽位与点数充足）；
 *   · [0,1] 权重掷骰 → 由该物品的派生流决定（确定性）。
 */
const rngMod = require('../core/rng.js');
const crypto = require('node:crypto');

function seedOf(key) {
  const hex = crypto.createHash('sha256').update(`ailab|${key}`, 'utf8').digest('hex').slice(0, 8);
  return (parseInt(hex, 16) % 0x7ffffffe) + 1;
}

function standardRng(key) {
  const base = rngMod.createRng(seedOf(key || 'default'));
  return {
    float(lo, hi) {
      const low = lo === undefined ? 0 : Number(lo);
      const high = hi === undefined ? 1 : Number(hi);
      if (low === 0 && high === 1) return base.float(0, 1); // 权重/概率掷骰
      if (Number.isInteger(low) && Number.isInteger(high) && high > 1) return high; // 数量类 → 上限
      return low; // 其它（系数区间）→ 下限（标准值）
    },
    int(lo, hi) {
      const low = lo === undefined ? 0 : Number(lo);
      const high = hi === undefined ? 0 : Number(hi);
      if (!(high > low)) return low;
      return base.int(low, high);
    },
    pick: (pool) => (Array.isArray(pool) && pool.length > 0 ? pool[base.int(0, pool.length - 1)] : undefined),
    chance: (p) => base.chance(p),
    state: () => base.state(),
  };
}

/* ---------- 标准仓库（全量物品，未装配） ---------- */
// 注意：core/items 的 uid 由模块级计数器分配（`item_<n>`），不参与内容级比较；
//   这里统一改写为派生 uid，使"同一件物品"在所有账号/所有进程里恒定。
function withUid(item, uid) {
  const out = Object.assign({}, item, { uid });
  out.slots = (Array.isArray(item.slots) ? item.slots : []).map((s) => ({ type: s.type, pluginUid: null }));
  return out;
}

function roleItemOf(templateId) {
  const tpl = ROLE_TEMPLATES.find((r) => r.id === templateId);
  const rng = standardRng(`role|${templateId}`);
  const it = withUid(itemsMod.generateRoleItem(templateId, QUALITY, rng), `lab_role_${templateId}`);
  // 槽位与点数取**该品质上限**（用户口径：保证槽位与点数充足）——
  //   插槽类型仍由 rollSlots 的权重掷骰决定（同一物品恒定、物品之间不同）。
  const q = QUALITIES.qualities.find((x) => x.id === QUALITY);
  const slots = itemsMod.rollSlots('role', QUALITY, tpl, rng, q.roleSlotRange[1]);
  it.slotCount = slots.length;
  it.slots = slots.map((s) => ({ type: s.type, pluginUid: null }));
  it.pluginPoints = q.pluginPointsRange[1];
  return it;
}

function skillItemOf(templateId) {
  const tpl = SKILL_TEMPLATES.find((s) => s.id === templateId);
  const rng = standardRng(`skill|${templateId}`);
  const it = withUid(itemsMod.generateSkillItem(templateId, QUALITY, rng), `lab_skill_${templateId}`);
  const q = QUALITIES.qualities.find((x) => x.id === QUALITY);
  const slots = itemsMod.rollSlots('skill', QUALITY, tpl, rng, q.skillSlotRange[1]);
  it.slotCount = slots.length;
  it.slots = slots.map((s) => ({ type: s.type, pluginUid: null }));
  return it;
}

function pluginItemOf(def) {
  const it = itemsMod.generatePlugin(def.kind, QUALITY, standardRng(`plugin|${def.id}`), [def]);
  return Object.assign({}, it, { uid: `lab_plugin_${def.id}`, equipped: false });
}

// 全量仓库（每次返回全新对象；调用方可随意装配/改坏）
function standardWarehouse() {
  const wh = itemsMod.emptyWarehouse();
  for (const t of ROLE_TEMPLATES) wh.buckets.role.push(roleItemOf(t.id));
  for (const t of SKILL_TEMPLATES) wh.buckets.skill.push(skillItemOf(t.id));
  for (const p of PLUGINS) {
    const it = pluginItemOf(p);
    (p.kind === 'rolePlugin' ? wh.buckets.rolePlugin : wh.buckets.skillPlugin).push(it);
  }
  // 积木节点：用户口径"AI 节点不限量" —— 这里仍列全部节点（每节点 999 份）作为**展示用**清单；
  //   执行层不校验节点库存（ast 的节点门控只受 unlock.json gating.enabled 影响，默认关闭）。
  for (const n of AI_NODE_CATALOG) {
    wh.buckets.aiNode.push({
      uid: `lab_node_${n.id}`, kind: 'aiNode', nodeId: n.id, name: n.name,
      category: n.category, quality: n.quality, count: 999,
    });
  }
  return wh;
}

/* ---------- 索引（供 catalog / 装配使用） ---------- */
function itemIndex() {
  const roles = ROLE_TEMPLATES.map((t) => roleItemOf(t.id));
  const skills = SKILL_TEMPLATES.map((t) => skillItemOf(t.id));
  const plugins = PLUGINS.map((p) => pluginItemOf(p));
  return { roles, skills, plugins };
}

/* ---------- 默认 AI：无限循环【等待】 ----------
 * 程序正文由**正式积木编译器**产出（blueprint.compileBlueprint），保证
 * 「program」与「program.ui」逐字节同源，不会出现"给的树编译不出给的 AST"。
 */
const DEFAULT_BLUEPRINT = Object.freeze({
  type: 'blueprint',
  version: 1,
  body: [
    {
      uid: 'bp_wait_loop',
      node: 'f_forever',
      inputs: [{ uid: 'bp_wait_action', node: 'a_wait', inputs: [], params: {} }],
      params: {},
    },
  ],
});

function defaultBlueprint() {
  return JSON.parse(JSON.stringify(DEFAULT_BLUEPRINT));
}

function defaultProgram() {
  const r = blueprintMod.compileBlueprint(defaultBlueprint());
  if (!r.ok) {
    throw new Error(`ailab 默认 AI 蓝图编译失败：${JSON.stringify(r.errors)}`);
  }
  return r.program;
}

/* ---------- 装配（写配装时用；与正式 items.assemble 同源） ---------- */
// 按"插件类 → 第一个类型匹配的空槽"自动装配（与 server/starter.js 的策略一致）。
//   slotMatches：万能槽 `any` 接受五维任一插件；专属插件还受 forTypes 绑定。
function slotMatchesKind(pluginSlot, slotType) {
  return itemsMod.slotMatches(pluginSlot, slotType);
}

function findWarehouseItem(wh, uid) {
  for (const list of Object.values((wh && wh.buckets) || {})) {
    if (!Array.isArray(list)) continue;
    const it = list.find((x) => x && x.uid === uid);
    if (it) return it;
  }
  return null;
}

/* ---------- 配装默认值（青品质 / 标准属性 / 无插件） ----------
 * 用户 2026-11-19 纠正：3 个试验账号的 **skill1 必须打散**（近战 / 平射 / 定点 各一个），
 * 其余技能/角色/插件完全自选、随时可换。故默认配装接受 primarySkill 参数。
 */
const PRIMARY_ROTATION = Object.freeze(['skill_melee', 'skill_straight', 'skill_vertical']);

function defaultSkillOrder(primarySkill) {
  const rest = ['skill_melee', 'skill_straight', 'skill_vertical'].filter((x) => x !== primarySkill);
  return [primarySkill, ...rest];
}

function defaultLoadout(primarySkill) {
  const primary = 'skill_melee' === primarySkill || 'skill_straight' === primarySkill || 'skill_vertical' === primarySkill
    ? primarySkill : 'skill_melee';
  const order = defaultSkillOrder(primary);
  return {
    role: roleItemOf('role_bal'),
    skills: order.map(skillItemOf),
    ai: defaultProgram(),
    aiId: 'lab_default_wait',
    primarySkill: primary,
  };
}

module.exports = {
  QUALITY,
  TIER,
  BATTLE_CFG,
  PRIMARY_ROTATION,
  standardRng,
  standardWarehouse,
  itemIndex,
  roleItemOf,
  skillItemOf,
  pluginItemOf,
  defaultBlueprint,
  defaultProgram,
  defaultLoadout,
  defaultSkillOrder,
  findWarehouseItem,
  slotMatchesKind,
  astMod,
  blueprintMod,
  itemsMod,
};
