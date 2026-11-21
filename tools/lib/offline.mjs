'use strict';
/* tools/lib/offline.mjs —— 进程内离线对战 + 逐 tick 诊断（ai-bench 的核心）
 *
 * **纯离线**：直接 require server 的引擎/驱动器（server/core/engine.js + server/runner.js +
 *   server/battle.js 的 buildPlayer），不经过 3000 端口、不落盘、不记账。
 * **与真实对局同源**：
 *   · 玩家构建 = battle.buildPlayer（与 /battle、ranked.battleOne 同一实现：面板聚合 + 技能实例）
 *   · 每 tick 驱动器 = runner.makeAiDriver（p1 直通 / p2 镜像快照 + 反镜像动作，D-164）
 *   · 快照投影 = runner.projectSnapshot（D-107 白名单；p2 再走 runner.mirrorSnapshot）
 *   · 判定 = 引擎 judge（基地 > 角色；hardCapTick 到点仍是 timeout）
 *
 * 诊断口径（ai-bench 表格/JSON 的字段来源）：
 *   idleTicks        本 tick 的行动是 wait（或驱动器没产出行动）的帧数
 *   castsAttempted   驱动器产出的 `skill:<槽位>` 行动数（= "想放技能"的次数）
 *   castsSucceeded   引擎本 tick 真正提交为 cast/displacement 的帧数（扣资源 + 写 CD + 生成弹幕）
 *   outOfRangeCast   skill.reject 且 reason==='range' 的次数（距离大于射程；**只有 vertical 类技能
 *                    会在引擎里被射程拒掉**，见 server/core/skills.js canCast）
 *   受击/控制/死亡   逐条带到 tick + 原因（damages[] / effects[] / judge 的 verdict）
 *   决策链路         runtime 的 trace 条目（path = 节点路径，末条 action 的 path = 行动来源节点）
 */
import { cjs } from './cjs.mjs';

const engine = cjs('server/core/engine.js');
const runner = cjs('server/runner.js');
const battleMod = cjs('server/battle.js');
const runtimeMod = cjs('server/ai/runtime.js');
const fieldApi = cjs('server/core/field.js');
const { createLogger } = cjs('shared/log.js');
const BATTLE_CFG = cjs('server/data/battle-config.json');

const OVERTIME_KIND = 'overtime';
const BASE_KIND = 'base';

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function emptyStats() {
  return {
    ticks: 0,
    idleTicks: 0,
    noActionTicks: 0,
    castsAttempted: 0,
    castsSucceeded: 0,
    outOfRangeCast: 0,
    outOfRangeAmbiguous: 0,
    rejects: {},
    rejectList: [],
    invalidActions: [],
    dmgDealt: 0,
    dmgTaken: 0,
    roleDmgDealt: 0,
    roleDmgTaken: 0,
    baseDmgDealt: 0,
    baseDmgTaken: 0,
    overtimeDmgTaken: 0,
    hits: [],
    baseHitTicks: [],
    controls: [],
    deaths: [],
    actionCounts: {},
    hpLeft: 0,
    baseHpLeft: 0,
  };
}

/**
 * 跑一场离线对战。
 * @param {{p1:{label?,loadout,warehouse}, p2:{label?,loadout,warehouse}, tier?, seed, trace?}} opts
 * @returns {{ok:boolean, errors?:Array, seed, winner, phase, ticks, timeout, p1, p2, trace?}}
 */
export function runOfflineBattle(opts) {
  const o = opts || {};
  const tier = o.tier || 'common';
  const seed = o.seed;
  const wantTrace = o.trace === true;

  const b1 = battleMod.buildPlayer('p1', o.p1.loadout, o.p1.warehouse || null, tier);
  if (!b1.ok) return { ok: false, seed, side: 'p1', errors: b1.errors || [] };
  const b2 = battleMod.buildPlayer('p2', o.p2.loadout, o.p2.warehouse || null, tier);
  if (!b2.ok) {
    runtimeMod.destroyContext(b1.ctx);
    return { ok: false, seed, side: 'p2', errors: b2.errors || [] };
  }

  // 事件缓冲：只留"行动无效 / 技能被拒"两类（引擎其余记录对诊断无用，留着会撑爆内存）
  const keep = (r) => r && (r.event === 'action.invalid' || r.event === 'skill.reject');
  const events = [];
  const logger = createLogger({ level: 'all', ringSize: 40000, now: () => 0, onRecord: (r) => { if (keep(r)) events.push(r); } });

  const b = engine.createBattle(undefined, { seed, players: { p1: b1.player, p2: b2.player }, logger });

  const actions = new Map();   // `${owner}#${tick}` → 驱动器产出的行动名
  const traces = new Map();    // tick → { p1: [trace…], p2: [trace…] }
  const drive = (built) => {
    const step = runner.makeAiDriver(built);
    const owner = built.player.owner;
    return (state) => {
      const action = step(state);
      actions.set(`${owner}#${state.tick}`, typeof action === 'string' ? action : String(action));
      if (wantTrace) {
        const t = traces.get(state.tick) || {};
        t[owner] = runner.takeTrace(built.ctx);
        traces.set(state.tick, t);
      }
      return action;
    };
  };

  let res;
  try {
    res = b.runFull({ actions: { p1: drive(b1), p2: drive(b2) }, eventsBuf: events });
  } finally {
    runtimeMod.destroyContext(b1.ctx);
    runtimeMod.destroyContext(b2.ctx);
  }

  const diffs = Array.isArray(res.diffs) ? res.diffs : [];
  const verdict = b.state.verdict || null;
  const ticks = res.ticks;
  const timeout = !verdict;

  const stats = { p1: emptyStats(), p2: emptyStats() };
  const seenEffects = { p1: new Set(), p2: new Set() };
  const frameLog = wantTrace ? [] : null;

  // 事件按 tick 归组（技能被拒/行动无效的归属：见 attribute()）
  const eventsByTick = new Map();
  for (const r of events) {
    const t = r.tick === null || r.tick === undefined ? -1 : r.tick;
    if (!eventsByTick.has(t)) eventsByTick.set(t, []);
    eventsByTick.get(t).push(r);
  }

  // 归属：skill.reject 的记录里没有 owner（skills.js 只带 sid/slot），用"该 tick 谁发起了同一个
  // 槽位的 skill 行动"反查；两侧都发起同一槽位 → 记 ambiguous，不硬派给 self。
  const attribute = (r, tick) => {
    if (r.event === 'skill.reject') {
      const slot = r.data && r.data.slot ? String(r.data.slot) : null;
      if (!slot) return { owner: null, ambiguous: false };
      const cands = ['p1', 'p2'].filter((ow) => actions.get(`${ow}#${tick}`) === `skill:${slot}`);
      if (cands.length === 1) return { owner: cands[0], ambiguous: false };
      if (cands.length === 2) return { owner: null, ambiguous: true };
      return { owner: null, ambiguous: false };
    }
    // action.invalid：data.raw 与当 tick 驱动器产出比对
    const raw = r.data && r.data.raw !== undefined ? String(r.data.raw) : null;
    if (raw === null) return { owner: null, ambiguous: false };
    const cands = ['p1', 'p2'].filter((ow) => actions.get(`${ow}#${tick}`) === raw);
    if (cands.length === 1) return { owner: cands[0], ambiguous: false };
    return { owner: null, ambiguous: cands.length > 1 };
  };

  for (const d of diffs) {
    const tick = d.tick;
    const tickEvents = eventsByTick.get(tick) || [];
    const damages = Array.isArray(d.damages) ? d.damages : [];
    const perSide = { p1: { damageTaken: 0, deathKind: null }, p2: { damageTaken: 0, deathKind: null } };

    for (const side of ['p1', 'p2']) {
      const s = stats[side];
      const foe = side === 'p1' ? 'p2' : 'p1';
      const frame = (d.players && d.players[side]) || null;
      const act = actions.get(`${side}#${tick}`);
      s.ticks += 1;
      if (act === undefined || act === null) s.noActionTicks += 1;
      if (act === 'wait') s.idleTicks += 1;
      if (typeof act === 'string' && act.startsWith('skill:')) s.castsAttempted += 1;
      if (frame && frame.action && (frame.action.kind === 'cast' || frame.action.kind === 'displacement')) s.castsSucceeded += 1;
      s.actionCounts[act === undefined || act === null ? '(none)' : act] = (s.actionCounts[act === undefined || act === null ? '(none)' : act] || 0) + 1;
      if (frame) {
        s.hpLeft = num(frame.hp);
        s.baseHpLeft = num(d.bases && d.bases[side] && d.bases[side].hp);
      }
    }

    // 伤害归因
    for (const dm of damages) {
      const kind = dm.kind || 'unknown';
      const attacker = dm.attacker === undefined ? null : dm.attacker;
      const target = dm.target === undefined ? null : dm.target;
      const amount = num(dm.amount);
      if (attacker === 'p1' || attacker === 'p2') {
        const s = stats[attacker];
        if (kind !== OVERTIME_KIND) {
          s.dmgDealt += amount;
          if (kind === BASE_KIND) s.baseDmgDealt += amount; else s.roleDmgDealt += amount;
        }
      }
      if (target === 'p1' || target === 'p2') {
        const s = stats[target];
        const toBase = kind === BASE_KIND;
        if (kind === OVERTIME_KIND) {
          s.overtimeDmgTaken += amount;
        } else if (attacker !== target) {
          s.dmgTaken += amount;
          if (toBase) s.baseDmgTaken += amount; else s.roleDmgTaken += amount;
          perSide[target].damageTaken += amount;
          perSide[target].deathKind = kind;
          if (toBase) {
            if (!s.baseHitTicks.includes(tick)) s.baseHitTicks.push(tick);
          } else {
            s.hits.push({
              tick, amount, kind,
              attacker: attacker === null ? null : attacker,
              crit: dm.crit === true,
              critM: dm.critM === undefined ? null : dm.critM,
              backstab: dm.backstab === true,
              dodged: dm.dodged === true,
              atX: dm.atX === undefined ? null : dm.atX,
              srcUid: dm.srcUid === undefined ? null : dm.srcUid,
            });
          }
        }
      }
    }

    // 控制/持续效果（按 uid 去重）
    for (const side of ['p1', 'p2']) {
      const frame = (d.players && d.players[side]) || null;
      const effs = Array.isArray(frame && frame.effects) ? frame.effects : [];
      for (const e of effs) {
        const uid = e.uid === null || e.uid === undefined ? null : String(e.uid);
        if (uid !== null && seenEffects[side].has(uid)) continue;
        if (uid !== null) seenEffects[side].add(uid);
        const isControl = e.kind === 'control' || (typeof e.displacement === 'number' && e.displacement !== 0);
        if (!isControl) continue;
        stats[side].controls.push({
          tick, uid, kind: e.kind === undefined ? null : e.kind,
          stat: e.stat === undefined ? null : e.stat,
          displacement: e.displacement === undefined ? null : e.displacement,
          remaining: e.remaining === undefined ? null : e.remaining,
          controlledAction: (d.players && d.players[side] && d.players[side].action) ? d.players[side].action.kind : null,
        });
      }
    }

    // 事件归因（技能被拒 / 行动无效）
    for (const r of tickEvents) {
      const { owner, ambiguous } = attribute(r, tick);
      if (ambiguous && r.event === 'skill.reject') {
        stats.p1.outOfRangeAmbiguous += 1;
        stats.p2.outOfRangeAmbiguous += 1;
      }
      if (r.event === 'skill.reject') {
        const s = owner ? stats[owner] : null;
        const reason = (r.data && r.data.reason) || 'reject';
        if (s) {
          s.rejects[reason] = (s.rejects[reason] || 0) + 1;
          s.rejectList.push({
            tick, reason,
            slot: r.data && r.data.slot ? r.data.slot : null,
            sid: r.data && r.data.sid ? r.data.sid : null,
            fromCell: r.data && r.data.fromCell !== undefined ? r.data.fromCell : null,
            foeCell: r.data && r.data.foeCell !== undefined ? r.data.foeCell : null,
            range: r.data && r.data.range !== undefined ? r.data.range : null,
          });
          if (reason === 'range') s.outOfRangeCast += 1;
        }
      } else if (r.event === 'action.invalid') {
        const s = owner ? stats[owner] : null;
        const entry = {
          tick,
          reason: (r.data && r.data.reason) || 'invalid_action',
          raw: r.data && r.data.raw !== undefined ? r.data.raw : null,
          owner,
        };
        if (s) s.invalidActions.push(entry);
      }
    }

    // 死亡（角色/基地）
    for (const side of ['p1', 'p2']) {
      const s = stats[side];
      const hp = num(d.players && d.players[side] && d.players[side].hp);
      const baseHp = num(d.bases && d.bases[side] && d.bases[side].hp);
      if (hp <= 0 && !s.deaths.some((x) => x.target === 'role')) {
        s.deaths.push({ tick, target: 'role', cause: perSide[side].deathKind || 'unknown' });
      }
      if (baseHp <= 0 && !s.deaths.some((x) => x.target === 'base')) {
        s.deaths.push({ tick, target: 'base', cause: perSide[side].deathKind || 'unknown' });
      }
    }

    if (frameLog) {
      const actNode = (owner) => {
        const t = traces.get(tick) || {};
        const list = Array.isArray(t[owner]) ? t[owner] : [];
        let src = null;
        for (const e of list) if (e.nodeType === 'action') src = e;
        return {
          actionSource: src ? src.path : null,
          actionName: src ? (src.result === undefined ? null : src.result) : null,
          chain: list.map((e) => (e.nodeType === 'action' ? `action(${e.path})` : e.path)),
          steps: list.length,
        };
      };
      const snap = (side) => {
        const f = (d.players && d.players[side]) || {};
        return {
          x: f.toX === undefined ? null : f.toX,
          cell: typeof f.toX === 'number' ? fieldApi.cellOf(f.toX) : null,
          facing: f.facing === undefined ? null : f.facing,
          hp: f.hp === undefined ? null : f.hp,
          mp: f.mp === undefined ? null : f.mp,
          sp: f.sp === undefined ? null : f.sp,
          defending: f.defending === true,
          dodging: f.dodging === true,
          action: f.action || null,
          effects: f.effects || [],
        };
      };
      frameLog.push({
        tick,
        action: { p1: actions.get(`p1#${tick}`) || null, p2: actions.get(`p2#${tick}`) || null },
        players: { p1: snap('p1'), p2: snap('p2') },
        bases: d.bases || null,
        damages,
        decision: { p1: actNode('p1'), p2: actNode('p2') },
        verdict: d.verdict || null,
      });
    }
  }

  return {
    ok: true,
    seed,
    winner: verdict ? verdict.winner : 'none',
    phase: verdict ? verdict.phase : null,
    ticks,
    timeout,
    hardCapTick: BATTLE_CFG.hardCapTick,
    p1: stats.p1,
    p2: stats.p2,
    trace: frameLog || undefined,
  };
}

/** verdict → 表格里的短词（kill=角色阵亡 / base=基地被破 / timeout=到硬上限无判定 / draw） */
export function verdictToken(run) {
  if (!run) return 'n/a';
  if (run.winner === 'none' || run.timeout) return 'timeout';
  if (run.winner === 'draw') return 'draw';
  return run.phase === 'base' ? 'base' : run.phase === 'role' ? 'kill' : String(run.phase || 'unknown');
}

export { BATTLE_CFG };
