'use strict';
/* server/ailab/replay.js —— 一场对局的**执行 + 观测投影**（L6；帧不落盘，按需重放）
 *
 * 硬约束（用户口径）：
 *   · **不许 fork 引擎**：本文件只调用 server/battle.js buildPlayer（面板聚合）、server/runner.js
 *     makeAiDriver（p2 守方镜像）、server/core/engine.js createBattle/runFull —— 与排位/快速完全同一份代码；
 *   · **不写战绩/积分/掉落**：只调引擎，不碰 quickmatch/ranked/account 的写路径；
 *   · 确定性：同 seed + 同 loadout + 同程序 ⇒ 逐 tick 重放逐字节一致（随机流按 tick 派生）。
 *
 * 观测的两层：
 *   frames —— 原始帧（battle.toFrames 投影，与正式回放同形）
 *   events —— **只含事件**（不含逐帧坐标）：技能被拒（引擎 canCast 的真实 reason）、放空、弹幕结局、
 *             伤害（引擎 dealDamage 记账的 damages[]）、碰撞/撞基地、超时扣血、终局判定。
 *             每条的 `reason` 都取自引擎自己的判定/记账，本文件不做"事后推断"。
 */
const engineMod = require('../core/engine.js');
const battleMod = require('../battle.js');
const runner = require('../runner.js');
const itemsMod = require('../core/items.js');
const standard = require('./standard.js');
const { createLogger } = require('../../shared/log.js');

const SIDE_OF_OWNER = Object.freeze({ p1: 'a', p2: 'b' });
const OWNER_OF_SIDE = Object.freeze({ a: 'p1', b: 'p2' });

/* ---------- 仓库重建（只靠 loadout 里的装配引用；不需要落盘整仓） ---------- */
function warehouseForLoadout(loadout) {
  let wh = standard.standardWarehouse();
  const refs = [];
  const pushSlots = (item, kindLabel) => {
    if (!item || !Array.isArray(item.slots)) return;
    item.slots.forEach((s, i) => {
      if (s && typeof s.pluginUid === 'string' && s.pluginUid !== '') {
        refs.push({ targetUid: item.uid, slotIndex: i, pluginUid: s.pluginUid, where: `${kindLabel}.slots[${i}]` });
      }
    });
  };
  pushSlots(loadout && loadout.role, 'role');
  (Array.isArray(loadout && loadout.skills) ? loadout.skills : []).forEach((sk, i) => pushSlots(sk, `skills[${i}]`));
  // 确定性顺序（与玩家书写顺序无关）：按目标 uid + 槽位号
  refs.sort((x, y) => (x.targetUid < y.targetUid ? -1 : x.targetUid > y.targetUid ? 1 : x.slotIndex - y.slotIndex));
  for (const r of refs) {
    const res = itemsMod.assemble(wh, { targetUid: r.targetUid, pluginUid: r.pluginUid, slotIndex: r.slotIndex, tier: standard.TIER });
    if (res.ok) wh = res.warehouse;
  }
  return wh;
}

/* ---------- 一侧玩家 ---------- */
function buildSide(owner, side) {
  const loadout = Object.assign({}, side.loadout, { ai: side.program });
  const wh = warehouseForLoadout(loadout);
  const built = battleMod.buildPlayer(owner, loadout, wh, standard.TIER);
  if (!built.ok) return { ok: false, errors: built.errors };
  return { ok: true, built, warehouse: wh };
}

/* ---------- 事件归因（技能事件的 owner 不在引擎日志里 → 用本 tick 实际提交的动作反查） ---------- */
function skillTemplateAt(loadout, slotKey) {
  const m = /^skill(\d)$/.exec(String(slotKey || ''));
  if (!m) return null;
  const idx = Number(m[1]) - 1;
  const sk = loadout && Array.isArray(loadout.skills) ? loadout.skills[idx] : null;
  return sk ? (sk.templateId || null) : null;
}

// rec: 引擎记录 {event:'skill.reject'|'skill.cast', data:{sid, slot, reason}}
// submitted: {p1:{[tick]:action}, p2:{...}}；sides: {p1:{loadout}, p2:{...}}
function ownerOfSkillRecord(rec, tick, submitted, sides) {
  const data = rec.data || {};
  const slotKey = typeof data.slot === 'string' ? data.slot : null;
  const sid = data.sid === undefined ? null : data.sid;
  const cands = ['p1', 'p2'].filter((owner) => {
    const act = submitted[owner] ? submitted[owner][tick] : undefined;
    if (typeof act !== 'string' || !act.startsWith('skill:')) return false;
    if (slotKey !== null && act.slice(6) !== slotKey) return false;
    if (sid !== null) {
      const tpl = skillTemplateAt(sides[owner].loadout, slotKey || act.slice(6));
      if (tpl !== null && tpl !== sid) return false;
    }
    return true;
  });
  if (cands.length === 1) return { owner: cands[0], ambiguous: false };
  return { owner: cands.length === 0 ? null : null, ambiguous: cands.length > 1, candidates: cands };
}

// 引擎 canCast 的 reason 原值（'range'|'cooldown'|'resource'）——**直接透传，不翻译**（用户口径：
//   events.reason 必须来自引擎真实判定值）。另给 reasonCode 便于人读（out_of_range 等）。
const REASON_CODE = Object.freeze({
  range: 'out_of_range',
  cooldown: 'cooldown',
  resource: 'resource',
});

/* ---------- 主执行 ---------- */
/**
 * @param {{seed:number, a:object, b:object, force?:{side:'a'|'b', tick:number, action:string}}} input
 *   a/b = { publicId, loadout, program }
 * @returns {{ok:boolean, errors?:Array, winner?:string, phase?:string, ticks?:number,
 *            frames?:Array, events?:Array, programHashes?:object, submitted?:object}}
 */
function runMatch(input) {
  const { seed, a, b } = input;
  const force = input.force || null;
  const b1 = buildSide('p1', a);
  if (!b1.ok) return { ok: false, side: 'a', errors: b1.errors };
  const b2 = buildSide('p2', b);
  if (!b2.ok) return { ok: false, side: 'b', errors: b2.errors };

  // 整场事件缓冲（now 归零 ⇒ 同 seed 记录逐字节可复现；与 server/battle.js 同口径）
  const records = [];
  const logger = createLogger({ level: 'all', ringSize: 50000, now: () => 0, onRecord: (r) => records.push(r) });
  const eng = engineMod.createBattle(undefined, { seed, players: { p1: b1.built.player, p2: b2.built.player }, logger });

  const submitted = { p1: {}, p2: {} };
  const aiTrace = [];
  const driverOf = (built, owner) => {
    const step = runner.makeAiDriver(built);
    return (state) => {
      const tick = state.tick;
      const aiAction = step(state); // 始终执行（推进程序状态）→ 反事实只替换"本 tick 交给引擎的动作"
      const effective = force && OWNER_OF_SIDE[force.side] === owner && tick === force.tick ? force.action : aiAction;
      submitted[owner][tick] = effective;
      for (const e of runner.takeTrace(built.ctx)) aiTrace.push(Object.assign({ tick, owner }, e));
      return effective;
    };
  };

  // eventsBuf：让引擎把每条日志记录按 tick 切进 `diff.events`（与 /api/v1/battle 同源契约），
  //   本模块据此投影"引擎自己的判定"。**必须传**：不传则 diff.events 恒为空，技能被拒的原因就丢了。
  const res = eng.runFull({ actions: { aiTrace, p1: driverOf(b1.built, 'p1'), p2: driverOf(b2.built, 'p2') }, eventsBuf: records });
  const sides = { p1: { loadout: a.loadout, program: a.program }, p2: { loadout: b.loadout, program: b.program } };
  const events = projectEvents(res.diffs, submitted, sides);
  const frames = battleMod.toFrames(res.diffs);
  return {
    ok: true,
    seed,
    winner: res.winner || 'draw',
    phase: eng.state.verdict ? eng.state.verdict.phase : null,
    verdict: eng.state.verdict || null,
    ticks: res.ticks,
    events,
    frames,
    submitted,
    programHashes: { a: safeHash(a.program), b: safeHash(b.program) },
    loadoutHashes: { a: safeHash(a.loadout), b: safeHash(b.loadout) },
  };
}

function safeHash(obj) {
  const ast = require('../ai/ast.js');
  try {
    return ast.programHash(obj);
  } catch (e) {
    return null;
  }
}

/* ---------- 事件投影 ---------- */

function hpAfterOf(diff, dmg) {
  if (!diff) return null;
  if (dmg.kind === 'base' || dmg.overtime === 'base') {
    const base = diff.bases && diff.bases[dmg.target];
    return base ? base.hp : null;
  }
  const p = diff.players && diff.players[dmg.target];
  return p ? p.hp : null;
}

const DMG_TYPE = Object.freeze({
  bullet: 'hit',
  collision: 'collision_damage',
  base: 'base_hit',
  dot: 'dot',
  overtime: 'overtime',
  thorns: 'thorns',
});

function projectEvents(diffs, submitted, sides) {
  const out = [];
  for (const diff of diffs || []) {
    const t = diff.tick;
    const recs = Array.isArray(diff.events) ? diff.events : [];

    // ① 技能被拒 / 释放（引擎 canCast / skill.cast 的真实记录）
    for (const r of recs) {
      if (r.event !== 'skill.reject' && r.event !== 'skill.cast') continue;
      const who = ownerOfSkillRecord(r, t, submitted, sides);
      const side = who.owner ? SIDE_OF_OWNER[who.owner] : null;
      const data = r.data || {};
      if (r.event === 'skill.cast') {
        out.push({
          t, side, type: 'cast', skill: data.sid === undefined ? null : data.sid,
          slot: data.slot === undefined ? null : data.slot,
          cost: data.cost === undefined ? null : data.cost,
        });
        continue;
      }
      const engineReason = data.reason === undefined ? null : data.reason;
      const reasonCode = REASON_CODE[engineReason] || (engineReason === undefined ? 'rejected' : engineReason) || 'rejected';
      const detail = { fromCell: undefined };
      if (data.fromCell !== undefined) detail.fromCell = data.fromCell;
      if (data.foeCell !== undefined) detail.foeCell = data.foeCell;
      if (data.range !== undefined) detail.range = data.range;
      if (detail.fromCell !== undefined && detail.foeCell !== undefined) detail.gap = detail.foeCell - detail.fromCell;
      if (who.ambiguous) detail.ambiguous = who.candidates;
      out.push({
        t, side, type: 'cast_attempt', skill: data.sid === undefined ? null : data.sid,
        slot: data.slot === undefined ? null : data.slot,
        result: 'rejected',
        reason: engineReason || 'rejected',      // 引擎原值：range / cooldown / resource
        reasonCode,                               // 人读别名：out_of_range / cooldown / resource
        detail,
        note: engineReason === 'range'
          ? '射程门：定点技能只能打到"朝向侧 range 格内"的敌人；被拒时**不消耗资源、不写冷却、不发弹幕**'
          : engineReason === 'cooldown' ? '冷却未归零（冷却键=槽位）'
            : engineReason === 'resource' ? 'hp/mp/sp 不足' : null,
      });
    }

    // ② 非法动作（引擎 normalizeAction / 技能未装配的真实记录）
    for (const r of recs) {
      if (r.event !== 'action.invalid') continue;
      const data = r.data || {};
      let owner = data.owner === undefined ? null : data.owner;
      if (owner === null) {
        const raw = data.raw;
        owner = ['p1', 'p2'].find((o) => submitted[o] && submitted[o][t] === raw) || null;
      }
      out.push({
        t, side: owner ? SIDE_OF_OWNER[owner] : null, type: 'action_invalid',
        action: data.raw === undefined ? null : data.raw,
        reason: data.reason === undefined ? 'invalid_action' : data.reason,
      });
    }

    // ③ 弹幕（生成 → 当 tick 解算的结局；引擎 bulletsLifecycleOf 的记账：outcome=hit/collide/expire）
    for (const bl of (diff.bullets || [])) {
      if (bl.outcome === 'hit') continue; // 命中另有 hit 事件（带伤害），避免重复
      const isAoe = bl.srcType === 'melee' || bl.srcType === 'vertical' || bl.srcType === 'aoe';
      out.push({
        t, side: SIDE_OF_OWNER[bl.owner] || null, type: 'bullet',
        level: bl.level, srcType: bl.srcType,
        outcome: bl.outcome, endX: bl.endX,
        collideWith: bl.collideWith, collideWinner: bl.collideWinner,
        note: bl.outcome === 'expire'
          ? (isAoe ? '这一格的覆盖范围内没有敌人（范围类弹幕原地结算，不飞）' : '这发弹幕飞完全程但没有打中任何人（放空）')
          : bl.outcome === 'collide' ? '与敌方弹幕相撞：等级小的赢，同级双消' : null,
      });
    }

    // ④ 碰撞（角色相撞，双方退回原位）
    if (diff.collision) {
      out.push({ t, type: 'collision', contactX: diff.collision.contactX, note: '双方退回撞击前位置，并各受对方 atk×0.8' });
    }

    // ⑤ 伤害（引擎 _frameDamages 记账：弹幕/碰撞/基地/dot/超时）
    for (const d of (diff.damages || [])) {
      const type = DMG_TYPE[d.kind] || d.kind;
      out.push({
        t,
        side: d.attacker ? SIDE_OF_OWNER[d.attacker] : null,
        targetSide: d.target ? SIDE_OF_OWNER[d.target] : null,
        type,
        damage: d.amount,
        hpAfter: hpAfterOf(diff, d),
        dodged: d.dodged === true,
        crit: d.crit === true,
        backstab: d.backstab === true,
        critM: d.crit ? d.critM : undefined,
        backM: d.backstab ? d.backM : undefined,
        atX: d.atX === undefined ? null : d.atX,
        srcUid: d.srcUid === undefined ? null : d.srcUid,
        overtime: d.overtime === undefined ? undefined : d.overtime,
      });
    }

    // ⑥ 终局
    if (diff.verdict) {
      const v = diff.verdict;
      out.push({
        t, type: 'verdict',
        winner: v.winner === 'p1' ? 'a' : v.winner === 'p2' ? 'b' : 'draw',
        reason: v.phase === 'base' ? 'base_zero' : 'role_hp_zero',
        phase: v.phase,
      });
    }
  }
  // 到 hardCap 仍无判定 → 兜底 draw（与 runner/battle 的 winner||'draw' 同口径）
  if (out.length === 0 || !out.some((e) => e.type === 'verdict')) {
    const lastTick = (diffs || []).length ? diffs[diffs.length - 1].tick : 0;
    out.push({ t: lastTick, type: 'verdict', winner: 'draw', reason: 'hard_cap', phase: null });
  }
  // 事件顺序：按 tick（同 tick 内保持既有先后）——便于 LLM 顺序阅读
  out.sort((x, y) => (x.t - y.t));
  return out;
}

module.exports = { runMatch, warehouseForLoadout, buildSide, projectEvents, SIDE_OF_OWNER, OWNER_OF_SIDE };
