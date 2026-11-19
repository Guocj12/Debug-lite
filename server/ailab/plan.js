'use strict';
/* server/ailab/plan.js —— 装配规划的**唯一实现**（L6；export/import 共用）
 *
 * 存在理由（2026-11-19 实测缺陷，用户口径）：
 *   ailab3 导出失败 —— `loadout_invalid: 插件未装配: lab_plugin_sk_cd_down / sk_sp_down / sk_mp_down / sk_true`。
 *   根因是"装配规划只覆盖了角色 / 部分技能"：旧 export.js 的 autoplace 逐目标地拿"仓库里所有未装配插件"当
 *   候选，交给 server/ailab/placement.js 的**回溯 DFS**。那个 DFS 有节点上限（LIMIT=300000），候选数一大
 *   （角色 40 / 技能 23 件候选）就在找到完整解之前被截断 → `bestCount` 停在 0 → **一根插件都不装**，
 *   而且 `planPlacement` 把 `unplaced` 整个丢掉 ⇒ 静默。结果是"规划说成功、装配后槽位是空的"，
 *   或者"规划里装了、落档时没装上"，最后在档案真值上校验报"插件未装配"。
 *
 * 本模块的规矩（与 server/core/items.js 同源，绝不另立规则）：
 *   · **唯一裁决者**是 `items.assemble`（槽类型 / 专属 forTypes / 点数预算 / 空槽 / 唯一性都由它复核）；
 *     本模块只负责"按什么顺序去试"，不复制判定逻辑，因此不可能与正式装配规则漂移。
 *   · **全覆盖**：角色 1 个目标的全部槽 + 3 个技能各自的全部槽，逐槽规划（不是"角色 + 碰巧轮到的技能"）。
 *   · **绝不整体失败**：装不下的插件逐条进 `unplaced`（带原因码 + 人话），被剔除的引用进 `dropped`；
 *     规划结果永远是**自洽**的（槽里的引用 ↔ 插件 equipped 一一对应），因此不会产出非法配置。
 *   · **确定性**：同一份输入 → 逐字节相同的输出（候选排序、槽位选择、轮转全部固定），保证 bundle hash 稳定
 *     （幂等导入依赖它）。
 */
const itemsMod = require('../core/items.js');
const placement = require('./placement.js');

const TIER = 'mythic';

// 装配失败码 → 报告里的"原因类别"（人话解释在 reasonTextOf）
const REASON = Object.freeze({
  no_slot_type: 'no_slot_type',          // 槽类型不符
  slot_occupied: 'no_free_slot',         // 无空槽（该槽已被占）
  compatible_slots_taken: 'no_free_slot',// 无空槽（类型匹配的槽全被占）
  points_exceeded: 'points_exceeded',    // 点数不足
  plugin_equipped: 'plugin_equipped',    // 该插件已装在别处（同一插件只能占一个位置）
  tier_locked: 'tier_locked',            // 段位门控（默认关闭，不会出现）
  item_missing: 'unknown_plugin',        // 插件不在仓库
  target_missing: 'unknown_target',      // 目标物品不在仓库
  internal: 'internal',
});

function reasonTextOf(code, detail) {
  switch (code) {
    case 'no_slot_type': return `槽类型不符：${detail || '没有任何类型匹配的槽'}`;
    case 'no_free_slot': return `无空槽：${detail || '类型匹配的槽已被占用'}`;
    case 'points_exceeded': return `点数不足：${detail || '角色插件点数预算已用尽'}`;
    case 'plugin_equipped': return `该插件已装在别处：${detail || ''}`.trim();
    case 'tier_locked': return `段位门控拒绝：${detail || ''}`.trim();
    case 'unknown_plugin': return `插件不在仓库：${detail || ''}`.trim();
    case 'unknown_target': return `目标物品不在仓库：${detail || ''}`.trim();
    default: return detail || code;
  }
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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

function slotsOf(item) {
  return item && Array.isArray(item.slots) ? item.slots : [];
}

function slotTypesOf(item) {
  return slotsOf(item).map((s) => (s ? s.type : null));
}

function emptySlotIndexes(wh, target) {
  return slotsOf(target).map((s, i) => (s && s.pluginUid !== null && s.pluginUid !== undefined ? -1 : i)).filter((i) => i >= 0);
}

// 该插件在目标上的**类型匹配**空槽（用 placement.pluginFitsSlot：与 items.assemble 的 slotMatches 同源）
function compatibleFreeSlots(plugin, target, wh) {
  const out = [];
  const slots = slotsOf(target);
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    if (!s) continue;
    if (s.pluginUid !== null && s.pluginUid !== undefined) continue;
    if (placement.pluginFitsSlot(plugin, s.type, target)) out.push(i);
  }
  return out;
}

function targetLabelOf(target) {
  const id = (target && (target.templateId || target.uid)) || '?';
  if (!target) return '?';
  if (target.kind === 'role') return `角色 ${id}`;
  if (target.kind === 'skill') return `技能 ${id}`;
  return `物品 ${id}`;
}

// 插件"为什么装不上这个目标"的可读原因（只做解释，不做裁决）
function diagnose(wh, target, plugin) {
  if (!plugin) return { code: 'unknown_plugin', message: reasonTextOf('unknown_plugin') };
  if (plugin.equipped === true) {
    return { code: 'plugin_equipped', message: reasonTextOf('plugin_equipped', `${plugin.uid} 已在别的槽上`) };
  }
  const wantKind = target.kind === 'role' ? 'rolePlugin' : 'skillPlugin';
  if (plugin.kind !== wantKind) {
    return { code: 'no_slot_type', message: `类别不符：${placement.pluginIdOf(plugin)} 是 ${plugin.kind}，${targetLabelOf(target)} 只接受 ${wantKind}` };
  }
  const types = slotTypesOf(target);
  const fitsAny = types.some((t) => placement.pluginFitsSlot(plugin, t, target));
  if (!fitsAny) {
    const extra = plugin.slot === 'exclusive' ? `（forTypes=${JSON.stringify(plugin.forTypes || [])}）` : '';
    return {
      code: 'no_slot_type',
      message: reasonTextOf('no_slot_type', `插件 slot=${plugin.slot}${extra} 与 ${targetLabelOf(target)} 的槽 [${types.join('/')}] 全不匹配`),
    };
  }
  const free = compatibleFreeSlots(plugin, target, wh);
  if (free.length === 0) {
    return { code: 'no_free_slot', message: reasonTextOf('no_free_slot', `${targetLabelOf(target)} 类型匹配的槽已全部占用`) };
  }
  if (target.kind === 'role') {
    const budget = Number.isFinite(target.pluginPoints) ? target.pluginPoints : 0;
    let used = 0;
    for (const s of slotsOf(target)) {
      if (!s || !s.pluginUid) continue;
      const p = findIn(wh, s.pluginUid);
      if (p && Number.isFinite(p.pointCost)) used += p.pointCost;
    }
    const cost = Number.isFinite(plugin.pointCost) ? plugin.pointCost : 0;
    if (used + cost > budget) {
      return {
        code: 'points_exceeded',
        message: reasonTextOf('points_exceeded', `${placement.pluginIdOf(plugin)} 需 ${cost} 点，已用 ${used}/${budget}`),
      };
    }
  }
  return { code: 'internal', message: '有空槽但装配被拒（items.assemble 未给出可分类原因）' };
}

/* ------------------------------------------------------------------ *
 * 规划
 * ------------------------------------------------------------------ */
/**
 * @param {{
 *   warehouse: object,                    // 起始仓库（会被克隆，不改入参）
 *   targets: Array<{uid:string, kind:'role'|'skill', where?:string}>,
 *   pins?: Array<{targetUid:string, slotIndex:number, pluginUid:string, where?:string}>,
 *   autoplace?: boolean,                  // 默认 true：引脚之外的槽按算法补满
 *   tier?: string,
 * }} input
 */
function planAssembly(input) {
  const o = input || {};
  let wh = clone(o.warehouse);
  const tier = o.tier || TIER;
  const autoplace = o.autoplace !== false;
  const pins = Array.isArray(o.pins) ? o.pins : [];

  const placements = [];
  const unplaced = [];
  const dropped = [];
  const warnings = [];

  const targetOf = (uid) => findIn(wh, uid);
  const targets = (Array.isArray(o.targets) ? o.targets : []).map((t, i) => {
    const live = targetOf(t.uid);
    return {
      uid: t.uid, kind: t.kind, where: t.where || `${i}`, label: live ? targetLabelOf(live) : `?${t.uid}`,
      found: !!live,
    };
  });
  for (const t of targets) {
    if (!t.found) {
      warnings.push({ path: t.where, code: 'unknown_target', message: reasonTextOf('unknown_target', t.uid) });
    }
  }

  const tryPlace = (target, pluginUid, slotIndex, source, note) => {
    const desc = targets.find((t) => t.uid === (target && target.uid)) || { where: (target && target.uid) || '?' };
    const res = itemsMod.assemble(wh, { targetUid: target.uid, pluginUid, slotIndex, tier });
    if (!res.ok) return { ok: false, code: res.code || 'internal', message: res.message || '' };
    wh = res.warehouse;
    const live = targetOf(target.uid);
    const plugin = findIn(wh, pluginUid);
    placements.push({
      targetUid: target.uid, where: `${desc.where}.slots[${slotIndex}]`, slotIndex,
      slotType: live && slotsOf(live)[slotIndex] ? slotsOf(live)[slotIndex].type : null,
      pluginUid, pluginId: placement.pluginIdOf(plugin), pluginSlot: plugin ? plugin.slot : null,
      pointCost: plugin && Number.isFinite(plugin.pointCost) ? plugin.pointCost : 0,
      source, note: note === undefined ? null : note,
    });
    return { ok: true };
  };

  /* ---- 阶段 1：引脚（ailab loadout 里已经写死的引用，逐字节复刻） ---- */
  for (const pin of pins) {
    const target = targetOf(pin.targetUid);
    const uid = pin.pluginUid;
    if (typeof uid !== 'string' || uid === '') continue;
    const where = pin.where || `${pin.targetUid}.slots[${pin.slotIndex}]`;
    if (!target) {
      dropped.push({ where, targetUid: pin.targetUid, slotIndex: pin.slotIndex, pluginUid: uid, code: 'unknown_target', message: reasonTextOf('unknown_target', pin.targetUid) });
      continue;
    }
    const plugin = findIn(wh, uid);
    if (!plugin) {
      dropped.push({ where, targetUid: pin.targetUid, slotIndex: pin.slotIndex, pluginUid: uid, code: 'unknown_plugin', message: reasonTextOf('unknown_plugin', uid) });
      continue;
    }
    // ① 原槽直装
    const direct = tryPlace(target, uid, pin.slotIndex, 'ailab', null);
    if (direct.ok) continue;
    // ② 原槽装不上 → 在同目标的其它类型匹配空槽里补装配（"要么补装配"）
    const alt = compatibleFreeSlots(plugin, target, wh);
    let relocated = null;
    for (const si of alt) {
      const r = tryPlace(target, uid, si, 'ailab-relocated', direct.code);
      if (r.ok) { relocated = si; break; }
    }
    if (relocated !== null) continue;
    // ③ 都装不上 → 从 loadout 里剔除并记录（"要么剔除，绝不生成非法配置"）
    const diag = diagnose(wh, target, plugin);
    const code = diag.code === 'internal' ? (REASON[direct.code] || direct.code) : diag.code;
    dropped.push({
      where, targetUid: pin.targetUid, slotIndex: pin.slotIndex, pluginUid: uid,
      pluginId: placement.pluginIdOf(plugin), code,
      message: `${reasonTextOf(code, diag.code === 'internal' ? direct.message : '')}；原槽失败原因 ${direct.code}: ${direct.message}`,
    });
  }

  /* ---- 阶段 2：autoplace（把剩下的空槽按确定性顺序补满） ---- */
  const autoplacedByTarget = {};
  if (autoplace) {
    const candidatesOf = (target) => {
      const kind = target.kind === 'role' ? 'rolePlugin' : 'skillPlugin';
      const pool = (wh.buckets && Array.isArray(wh.buckets[kind]) ? wh.buckets[kind] : []);
      const list = pool.filter((p) => p && p.equipped !== true);
      if (target.kind === 'role') {
        // 角色：便宜的优先 → 同一预算下装进最多件（点数/uid 双键排序，确定性）
        list.sort((a, b) => {
          const ca = Number.isFinite(a.pointCost) ? a.pointCost : 0;
          const cb = Number.isFinite(b.pointCost) ? b.pointCost : 0;
          if (ca !== cb) return ca - cb;
          return String(a.uid) < String(b.uid) ? -1 : String(a.uid) > String(b.uid) ? 1 : 0;
        });
      } else {
        // 技能：专属槽优先（每个技能都要有自己的专属插件），其次通用；再按 uid
        const rank = (p) => (p.slot === 'exclusive' ? 0 : 1);
        list.sort((a, b) => {
          const ra = rank(a); const rb = rank(b);
          if (ra !== rb) return ra - rb;
          return String(a.uid) < String(b.uid) ? -1 : String(a.uid) > String(b.uid) ? 1 : 0;
        });
      }
      return list;
    };

    // 轮转：每轮给每个目标各一次机会 → 3 个技能公平分到插件（不会出现"skill1 吃光、skill3 空着"）
    let progress = true;
    let guard = 0;
    while (progress && guard < 64) {
      progress = false;
      guard += 1;
      for (const target of targets) {
        if (!target.found) continue;
        const live = targetOf(target.uid);
        if (emptySlotIndexes(wh, live).length === 0) continue;
        const cands = candidatesOf(live);
        for (const plugin of cands) {
          if (plugin.equipped === true) continue;
          const free = compatibleFreeSlots(plugin, live, wh);
          if (free.length === 0) continue;
          let done = false;
          for (const si of free) {
            const r = tryPlace(target, plugin.uid, si, 'autoplace', null);
            if (r.ok) {
              autoplacedByTarget[target.uid] = (autoplacedByTarget[target.uid] || 0) + 1;
              done = true;
              break;
            }
          }
          if (done) { progress = true; break; }
        }
      }
    }
  }

  /* ---- 阶段 3：未落位的插件逐条给原因 ---- */
  const placedUids = new Set(placements.map((p) => p.pluginUid));
  const requested = new Set();
  for (const pin of pins) if (typeof pin.pluginUid === 'string') requested.add(pin.pluginUid);
  for (const key of ['rolePlugin', 'skillPlugin']) {
    for (const p of (wh.buckets && Array.isArray(wh.buckets[key]) ? wh.buckets[key] : [])) {
      if (p && p.equipped !== true) requested.add(p.uid);
    }
  }
  for (const uid of requested) {
    if (placedUids.has(uid)) continue;
    const plugin = findIn(wh, uid);
    if (!plugin) continue;
    if (plugin.equipped === true) continue; // 已装在别处（同一插件唯一性）
    const kind = plugin.kind === 'rolePlugin' ? 'role' : 'skill';
    const own = targets.filter((t) => t.found && t.kind === kind);
    if (own.length === 0) {
      unplaced.push({
        pluginUid: uid, pluginId: placement.pluginIdOf(plugin), pluginSlot: plugin.slot,
        pointCost: Number.isFinite(plugin.pointCost) ? plugin.pointCost : 0,
        code: 'unknown_target', message: '本次配装没有该类目标物品（无角色或无技能）',
      });
      continue;
    }
    const diags = own.map((t) => ({ targetUid: t.uid, label: t.label, ...diagnose(wh, targetOf(t.uid), plugin) }));
    // 原因归类：只保留"最能解释"的那条（点数 > 无空槽 > 槽类型不符）
    const order = { points_exceeded: 0, no_free_slot: 1, no_slot_type: 2, plugin_equipped: 3, unknown_plugin: 4, internal: 5, tier_locked: 6 };
    diags.sort((a, b) => (order[a.code] === undefined ? 9 : order[a.code]) - (order[b.code] === undefined ? 9 : order[b.code]));
    const best = diags[0];
    unplaced.push({
      pluginUid: uid, pluginId: placement.pluginIdOf(plugin), pluginSlot: plugin.slot,
      pointCost: Number.isFinite(plugin.pointCost) ? plugin.pointCost : 0,
      code: best.code, message: best.message,
      byTarget: diags.map((d) => ({ targetUid: d.targetUid, label: d.label, code: d.code, message: d.message })),
    });
  }

  /* ---- 阶段 4：自洽性断言（槽引用 ↔ 插件 equipped 一一对应） ---- */
  const refCount = new Map();
  const inconsistent = [];
  for (const t of targets) {
    const live = targetOf(t.uid);
    if (!live) continue;
    slotsOf(live).forEach((s, i) => {
      const uid = s && typeof s.pluginUid === 'string' && s.pluginUid !== '' ? s.pluginUid : null;
      if (!uid) return;
      refCount.set(uid, (refCount.get(uid) || 0) + 1);
      const p = findIn(wh, uid);
      if (!p || p.equipped !== true) inconsistent.push({ where: `${t.where}.slots[${i}]`, uid, reason: !p ? 'plugin_missing' : 'plugin_not_equipped' });
    });
  }
  for (const [uid, n] of refCount) if (n > 1) inconsistent.push({ uid, reason: 'double_reference', count: n });
  if (inconsistent.length > 0) {
    // 防御性收尾：不该发生（items.assemble 是唯一写入口）；真发生就剔除引用，绝不产出非法配置
    wh = clone(wh);
    for (const t of targets) {
      const live = findIn(wh, t.uid);
      if (!live) continue;
      slotsOf(live).forEach((s, i) => {
        const uid = s && typeof s.pluginUid === 'string' ? s.pluginUid : '';
        if (!uid) return;
        const bad = inconsistent.some((x) => x.uid === uid);
        if (!bad) return;
        s.pluginUid = null;
        const p = findIn(wh, uid);
        if (p) p.equipped = false;
        dropped.push({ where: `${t.where}.slots[${i}]`, targetUid: t.uid, slotIndex: i, pluginUid: uid, code: 'inconsistent_ref', message: '规划自洽性检查剔除（槽引用与插件 equipped 不一致）' });
        for (let k = placements.length - 1; k >= 0; k -= 1) {
          if (placements[k].pluginUid === uid) placements.splice(k, 1);
        }
      });
    }
    warnings.push({ path: 'plan', code: 'inconsistent_refs', message: `规划自洽性剔除 ${inconsistent.length} 条引用` });
  }

  const slotsPlan = targets.map((t) => {
    const live = targetOf(t.uid);
    return {
      uid: t.uid, kind: t.kind, where: t.where, label: t.label,
      templateId: live ? live.templateId : null,
      pluginPoints: live && Number.isFinite(live.pluginPoints) ? live.pluginPoints : null,
      slots: live ? slotsOf(live).map((s, i) => ({ index: i, type: s ? s.type : null, pluginUid: (s && s.pluginUid) || null })) : [],
    };
  });

  const bySource = {};
  for (const p of placements) bySource[p.source] = (bySource[p.source] || 0) + 1;

  return {
    warehouse: wh,
    targets: slotsPlan,
    placements,
    unplaced,
    dropped,
    warnings,
    stats: {
      placements: placements.length,
      bySource,
      dropped: dropped.length,
      unplaced: unplaced.length,
      autoplacedByTarget: autoplacedByTarget,
      pointsUsed: slotsPlan.reduce((a, t) => {
        if (t.kind !== 'role') return a;
        return a + t.slots.reduce((b, s) => {
          if (!s.pluginUid) return b;
          const p = findIn(wh, s.pluginUid);
          return b + (p && Number.isFinite(p.pointCost) ? p.pointCost : 0);
        }, 0);
      }, 0),
      equipped: placements.length,
    },
  };
}

module.exports = { planAssembly, REASON, reasonTextOf, TIER, candidateReasonTextOf: reasonTextOf };
