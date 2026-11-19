'use strict';
/* server/ailab/placement.js —— 配装的"意图化提交"支持层（L6；A/C/D 三条需求的公共内核）
 *
 * 背景（用户 2026-11-19 实测口径）：真实 LLM 给的是**插件列表**，而旧接口要求"每个插件落到类型匹配的槽"。
 * 模型不可能一次猜对槽位类型 → 24 次调用、3 个账号、2 轮全部卡在 loadout 校验，AI 程序连坐丢失。
 *
 * 本模块只做三件事，全部是**纯函数**（不落盘、不读环境、不改仓库入参）：
 *   1) autoPlace       —— 把"插件引用列表"贪心+回溯分配到合法空槽（槽类型匹配 + 技能专属插件 forTypes +
 *                         角色点数预算）；装不下的进 unplaced（带可读原因），**不影响其它部分**
 *   2) buildSlotReport —— 错误自愈用的"当前槽清单 + 每件候选插件的 slot + 哪些插件能进哪个槽"
 *   3) effectiveOf     —— 生效配装的可读投影（每个插件落在哪个槽、槽类型、点数占用）
 *
 * 槽位语义与 server/core/items.js 的 items.assemble 完全同源（本模块不另立规则）：
 *   · slotMatches(plugin.slot, slot.type)：相等，或 slot.type==='any' 且插件是五维之一（atk/def/hp/mp/sp）
 *   · 专属插件（slot==='exclusive'）装技能时，forTypes 必须含该技能模板的 type
 *   · 角色目标受 pluginPoints 预算约束；技能插件无消耗
 */
const itemsMod = require('../core/items.js');
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const SKILL_TPL_BY_ID = Object.fromEntries(SKILL_TEMPLATES.map((s) => [s.id, s]));
const TIER = 'mythic';

const FIVE_DIM = ['atk', 'def', 'hp', 'mp', 'sp'];

// 槽类型 → 接受哪些插件 slot（与 items.slotMatches 逐条对应，供 LLM 直接读）
const SLOT_ACCEPTS = Object.freeze({
  atk: ['atk'], def: ['def'], hp: ['hp'], mp: ['mp'], sp: ['sp'],
  special: ['special'], exclusive: ['exclusive'], general: ['general'],
  any: FIVE_DIM.slice(),
});

function pluginIdOf(item) {
  if (!item) return null;
  if (typeof item.id === 'string' && item.id !== '') return item.id;
  if (typeof item.templateId === 'string' && item.templateId !== '') return item.templateId;
  const uid = typeof item.uid === 'string' ? item.uid : '';
  return uid.startsWith('lab_plugin_') ? uid.slice('lab_plugin_'.length) : (uid || null);
}

function findIn(wh, uid) {
  if (typeof uid !== 'string' || uid === '') return null;
  const buckets = (wh && wh.buckets) || {};
  for (const list of Object.values(buckets)) {
    if (!Array.isArray(list)) continue;
    const it = list.find((x) => x && x.uid === uid);
    if (it) return it;
  }
  return null;
}

function targetLabel(item) {
  if (!item) return '?';
  const id = item.templateId || item.id || item.uid;
  return item.kind === 'role' ? `角色 ${id}` : item.kind === 'skill' ? `技能 ${id}` : `物品 ${id}`;
}

// 插件能否进"某个槽类型"（专属插件的 forTypes 绑定只在技能目标上生效）
function pluginFitsSlot(plugin, slotType, target) {
  if (!plugin || !slotType) return false;
  if (!itemsMod.slotMatches(plugin.slot, slotType)) return false;
  if (plugin.slot === 'exclusive' && target && target.kind === 'skill') {
    const tpl = SKILL_TPL_BY_ID[target.templateId];
    const types = (Array.isArray(plugin.forTypes) && plugin.forTypes.length > 0) ? plugin.forTypes : [];
    if (tpl && types.length > 0 && !types.includes(tpl.type)) return false;
  }
  return true;
}

function compatibleSlotIndexes(plugin, target, slotTypes) {
  const out = [];
  for (let i = 0; i < slotTypes.length; i += 1) {
    if (pluginFitsSlot(plugin, slotTypes[i], target)) out.push(i);
  }
  return out;
}

function slotViewOf(target, wh) {
  const slots = Array.isArray(target && target.slots) ? target.slots : [];
  return slots.map((s, i) => {
    const p = s && typeof s.pluginUid === 'string' && s.pluginUid !== '' ? findIn(wh, s.pluginUid) : null;
    return {
      index: i,
      type: s ? s.type : null,
      occupied: !!p,
      pluginUid: p ? p.uid : null,
      pluginId: p ? pluginIdOf(p) : null,
      pluginSlot: p ? p.slot : null,
      pointCost: p && Number.isFinite(p.pointCost) ? p.pointCost : 0,
    };
  });
}

/* ------------------------------------------------------------------ *
 * 1) autoPlace：插件引用列表 → 合法空槽（最大化落位数）
 * ------------------------------------------------------------------ */
/**
 * @param {{wh:object, target:object, refs:Array<string>, whereBase?:string,
 *          resolve:function(string):{item?:object, error?:string}, tier?:string}} o
 * @returns {{wh:object, placements:Array, unplaced:Array, slotTypes:Array<string>}}
 */
function autoPlace(o) {
  const input = o || {};
  let wh = input.wh;
  const targetUid = input.target && input.target.uid;
  const refs = Array.isArray(input.refs) ? input.refs : [];
  const whereBase = typeof input.whereBase === 'string' && input.whereBase !== '' ? input.whereBase : 'plugins';
  const resolve = typeof input.resolve === 'function' ? input.resolve : null;
  const tier = input.tier || TIER;
  const placements = [];
  const unplaced = [];
  const target0 = findIn(wh, targetUid);
  if (!target0) {
    for (let i = 0; i < refs.length; i += 1) {
      unplaced.push({ path: `${whereBase}[${i}]`, ref: refs[i], code: 'internal', message: `目标物品不在仓库: ${targetUid}` });
    }
    return { wh, placements, unplaced, slotTypes: [] };
  }
  const slotTypes = (Array.isArray(target0.slots) ? target0.slots : []).map((s) => (s ? s.type : null));
  const wantKind = target0.kind === 'role' ? 'rolePlugin' : 'skillPlugin';

  // ① 解析引用 → 候选槽位
  const resolved = [];
  const seen = new Set();
  for (let i = 0; i < refs.length; i += 1) {
    const where = `${whereBase}[${i}]`;
    const r = resolve ? resolve(refs[i]) : { error: `未提供解析器（引用 ${refs[i]}）` };
    if (!r || !r.item) {
      unplaced.push({ path: where, ref: refs[i] === undefined ? null : refs[i], code: 'unknown_item', message: (r && r.error) || '插件不存在' });
      continue;
    }
    const item = r.item;
    if (item.kind !== wantKind) {
      unplaced.push({
        path: where, ref: refs[i], pluginId: pluginIdOf(item), pluginSlot: item.slot, code: 'plugin_kind_mismatch',
        message: `${pluginIdOf(item)} 是 ${item.kind}（${item.slot}），不能装到${targetLabel(target0)}上；`
          + (target0.kind === 'role' ? '角色目标只接受 rolePlugin（atk/def/hp/mp/sp/special）' : '技能目标只接受 skillPlugin（general/exclusive）'),
        hint: '角色插件与技能插件分开给：rolePlugins 或统一放进 plugins（服务端按 kind 分流）',
      });
      continue;
    }
    if (seen.has(item.uid)) {
      unplaced.push({ path: where, ref: refs[i], pluginId: pluginIdOf(item), pluginSlot: item.slot, code: 'duplicate_plugin', message: `插件 ${pluginIdOf(item)} 被重复给出（同一件插件只能占一个槽）` });
      continue;
    }
    seen.add(item.uid);
    resolved.push({ where, ref: refs[i], item, cands: compatibleSlotIndexes(item, target0, slotTypes) });
  }

  // ② 回溯分配（规模极小：目标槽 ≤6，候选插件 ≤16）
  const n = resolved.length;
  const isRole = target0.kind === 'role';
  const budget = isRole ? (Number.isFinite(target0.pluginPoints) ? target0.pluginPoints : 0) : Infinity;
  const occupied0 = new Set();
  let usedPoints0 = 0;
  (Array.isArray(target0.slots) ? target0.slots : []).forEach((s, i) => {
    if (!s || !s.pluginUid) return;
    occupied0.add(i);
    const p = findIn(wh, s.pluginUid);
    if (p && Number.isFinite(p.pointCost)) usedPoints0 += p.pointCost;
  });
  const assign = new Array(n).fill(-1);
  const occupied = new Set(occupied0);
  let budgetLeft = budget - usedPoints0;
  let bestCount = -1;
  let bestAssign = new Array(n).fill(-1);
  let nodes = 0;
  const LIMIT = 300000;
  const dfs = (idx, count) => {
    nodes += 1;
    if (nodes > LIMIT) return;
    if (idx >= n) {
      if (count > bestCount) { bestCount = count; bestAssign = assign.slice(); }
      return;
    }
    // 先试"不装"，保证 count 的最大性
    assign[idx] = -1;
    dfs(idx + 1, count);
    if (nodes > LIMIT) return;
    for (const si of resolved[idx].cands) {
      if (occupied.has(si)) continue;
      const cost = Number.isFinite(resolved[idx].item.pointCost) ? resolved[idx].item.pointCost : 0;
      if (cost > budgetLeft) continue;
      occupied.add(si); budgetLeft -= cost; assign[idx] = si;
      dfs(idx + 1, count + 1);
      assign[idx] = -1; budgetLeft += cost; occupied.delete(si);
      if (nodes > LIMIT) return;
    }
  };
  dfs(0, 0);

  // ③ 真正装配（items.assemble 是唯一裁决者：类型/点数/唯一性/空槽都由它复核）
  const chosen = [];
  for (let i = 0; i < n; i += 1) if (bestAssign[i] >= 0) chosen.push(i);
  chosen.sort((a, b) => bestAssign[a] - bestAssign[b]);
  for (const i of chosen) {
    const si = bestAssign[i];
    const r = itemsMod.assemble(wh, { targetUid, pluginUid: resolved[i].item.uid, slotIndex: si, tier });
    if (!r.ok) {
      unplaced.push({ path: resolved[i].where, ref: resolved[i].ref, pluginId: pluginIdOf(resolved[i].item), pluginSlot: resolved[i].item.slot, code: r.code || 'assemble_failed', message: `${r.code}: ${r.message}` });
      continue;
    }
    wh = r.warehouse;
    placements.push({
      path: resolved[i].where, ref: resolved[i].ref,
      pluginId: pluginIdOf(resolved[i].item), pluginUid: resolved[i].item.uid, pluginSlot: resolved[i].item.slot,
      slotIndex: si, slotType: slotTypes[si],
      pointCost: Number.isFinite(resolved[i].item.pointCost) ? resolved[i].item.pointCost : 0,
    });
  }

  // ④ 未落位者的可读原因（模型据此自愈，而不是盲目重试）
  const taken = new Set(occupied0);
  for (const p of placements) taken.add(p.slotIndex);
  for (let i = 0; i < n; i += 1) {
    if (bestAssign[i] >= 0) continue;
    const it = resolved[i].item;
    const id = pluginIdOf(it);
    const freeCands = resolved[i].cands.filter((si) => !taken.has(si));
    let code;
    let message;
    if (resolved[i].cands.length === 0) {
      code = 'no_slot_type';
      message = `插件 ${id}（slot=${it.slot}${it.slot === 'exclusive' ? ` forTypes=${JSON.stringify(it.forTypes || [])}` : ''}）`
        + `在${targetLabel(target0)}的槽 [${slotTypes.join('/')}] 里没有任何类型匹配的槽；`
        + (isRole
          ? '角色插件只能进 atk/def/hp/mp/sp/special 槽（万能槽 any 也接受五维 atk/def/hp/mp/sp，但不接受 special）'
          : '技能插件只能进 exclusive 槽（且 forTypes 须含该技能类型）或 general 槽');
    } else if (freeCands.length === 0) {
      code = 'compatible_slots_taken';
      message = `插件 ${id}（slot=${it.slot}）能进的槽 ${JSON.stringify(resolved[i].cands)} 已被本轮其它插件占用，未分配（换别的插件或减少件数）`;
    } else {
      code = 'points_exceeded';
      message = `插件 ${id} 点数 ${Number.isFinite(it.pointCost) ? it.pointCost : 0} 使总点数超出${targetLabel(target0)}预算（总 ${budget}，已用 ${budget - budgetLeft}）`;
    }
    unplaced.push({
      path: resolved[i].where, ref: resolved[i].ref, pluginId: id, pluginSlot: it.slot,
      compatibleSlotIndexes: resolved[i].cands, freeCompatibleSlotIndexes: freeCands,
      slotTypes: slotTypes.slice(), code, message,
    });
  }
  return { wh, placements, unplaced, slotTypes };
}

/* ------------------------------------------------------------------ *
 * 2) buildSlotReport：错误自愈所需的完整上下文
 * ------------------------------------------------------------------ */
function buildSlotReport(wh, roleItem, skillItems) {
  const roleSlots = slotViewOf(roleItem, wh);
  const roleUsed = roleSlots.reduce((a, s) => a + s.pointCost, 0);
  const rolePlugins = (wh && wh.buckets && Array.isArray(wh.buckets.rolePlugin)) ? wh.buckets.rolePlugin : [];
  const skillPlugins = (wh && wh.buckets && Array.isArray(wh.buckets.skillPlugin)) ? wh.buckets.skillPlugin : [];

  const fitBySlot = [];
  const pushFits = (target, label, pathOf, slots, pool) => {
    for (const s of slots) {
      if (s.occupied) continue;
      const fits = pool.filter((p) => pluginFitsSlot(p, s.type, target)).map(pluginIdOf);
      fitBySlot.push({ target: label, path: pathOf, slotIndex: s.index, type: s.type, fits });
    }
  };
  if (roleItem) pushFits(roleItem, 'role', 'role', roleSlots, rolePlugins);
  const skills = (Array.isArray(skillItems) ? skillItems : []).map((sk, i) => {
    const view = { slot: `skill${i + 1}`, path: `skills[${i}]`, templateId: sk.templateId, type: (SKILL_TPL_BY_ID[sk.templateId] || {}).type || null, slots: slotViewOf(sk, wh) };
    pushFits(sk, `skill${i + 1}`, `skills[${i}]`, view.slots, skillPlugins);
    return view;
  });

  const pluginSlots = {};
  for (const p of rolePlugins.concat(skillPlugins)) pluginSlots[pluginIdOf(p)] = p.slot;
  const exclusiveForTypes = {};
  for (const p of skillPlugins) {
    if (p.slot === 'exclusive') exclusiveForTypes[pluginIdOf(p)] = Array.isArray(p.forTypes) ? p.forTypes : [];
  }

  return {
    hint: '推荐直接用 intent 模式提交：body = {"autoPlace": true, "roleId": "...", "skills": ["...","...","..."], "plugins": ["插件id", ...]}'
      + '（或 PUT /api/v1/ai-lab/loadout?auto=1）。服务端按槽类型自动分配，装不下的插件进 unplaced 且不影响其它部分落库。'
      + '想先试再提可用 POST /api/v1/ai-lab/loadout/preview（同一套校验，不落库）。',
    slotAccepts: SLOT_ACCEPTS,
    role: roleItem ? {
      templateId: roleItem.templateId, pluginPoints: roleItem.pluginPoints, pointsUsed: roleUsed,
      pointsLeft: (Number.isFinite(roleItem.pluginPoints) ? roleItem.pluginPoints : 0) - roleUsed,
      slots: roleSlots,
    } : null,
    skills,
    pluginSlots,
    exclusiveForTypes: Object.keys(exclusiveForTypes).length > 0 ? exclusiveForTypes : undefined,
    fitBySlot,
  };
}

/* ------------------------------------------------------------------ *
 * 3) effectiveOf：生效配装的投影（每个插件落在哪个槽 / 槽类型 / 点数占用）
 * ------------------------------------------------------------------ */
function effectiveOf(loadout, wh) {
  const describe = (item) => {
    if (!item) return null;
    const slots = slotViewOf(item, wh);
    const used = slots.reduce((a, s) => a + s.pointCost, 0);
    const out = { kind: item.kind, templateId: item.templateId || item.id || null, uid: item.uid, slots };
    if (item.kind === 'role') {
      out.pluginPoints = Number.isFinite(item.pluginPoints) ? item.pluginPoints : null;
      out.pointsUsed = used;
      out.pointsLeft = (Number.isFinite(item.pluginPoints) ? item.pluginPoints : 0) - used;
    }
    return out;
  };
  const role = describe(loadout && loadout.role);
  const skills = (Array.isArray(loadout && loadout.skills) ? loadout.skills : []).map((sk, i) => {
    const d = describe(sk);
    return d ? Object.assign({ slot: `skill${i + 1}` }, d) : { slot: `skill${i + 1}`, missing: true };
  });
  const countOf = (d) => (d ? (d.slots || []).filter((s) => s.occupied).length : 0);
  return {
    role,
    skills,
    totals: {
      pluginsPlaced: countOf(role) + skills.reduce((a, s) => a + countOf(s), 0),
      pointsUsed: role && Number.isFinite(role.pointsUsed) ? role.pointsUsed : 0,
    },
  };
}

module.exports = {
  TIER, FIVE_DIM, SLOT_ACCEPTS,
  pluginIdOf, findIn, targetLabel, pluginFitsSlot, compatibleSlotIndexes, slotViewOf,
  autoPlace, buildSlotReport, effectiveOf,
};
