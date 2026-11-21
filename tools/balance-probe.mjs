'use strict';
/* tools/balance-probe.mjs —— 从**真实回放帧**量平衡指标（第 18 轮验收用）
 *
 *   node tools/balance-probe.mjs --ids 40 --out runs/_probe-before.json
 *   node tools/balance-probe.mjs --ids 40 --out runs/_probe-after.json --base http://127.0.0.1:3000
 *
 * 口径（与用户口径一致）：
 *   · 帧数 = replay.ticks / frames.length
 *   · 单次伤害 = 遍历 frames[].diff.damages，排除 kind='overtime'、amount<=0（闪避/免疫）
 *     · max / 中位 / p90；>60 占比；>100 占比；暴击占命中比
 *   · 施法：frames[].diff.players.<side>.action.kind ∈ {cast, displacement} → 同侧相邻施法帧间隔（帧）
 *   · 资源见底：某帧某侧 mp===0 且 sp===0；长局 = ticks > 12
 *   · 平局：winner 为空 / 'draw' / phase='draw'
 *
 * 回放索引：runtime/replay-index/shard-*.jsonl，每行一个 {i: replayId, ts, ...}；
 *   取 ts 最新的 N 条，再 GET /api/v1/replay/<id> 拉帧（DL_DEV_ROSTER=1 时免登录）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/cjs.mjs';

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return def;
  return argv[i + 1] === undefined ? true : argv[i + 1];
}
const IDS = Number(arg('ids', 40));
const BASE = String(arg('base', process.env.DL_BASE_URL || 'http://127.0.0.1:3000'));
const OUT = arg('out', null);
const RESULTS = arg('results', null);   // 从批量结果里等距取样（避免「最近 id」只取到尾段 build）
const STRIDE = Number(arg('stride', 1));
const COSTS = arg('costs', null);       // { account: { skill1..3: {cost:{mp,sp}} } } -> 放不出任何技能
const COST_MAP = COSTS ? JSON.parse(fs.readFileSync(path.resolve(String(COSTS)), 'utf8')) : null;

const indexDir = path.join(ROOT, 'runtime', 'replay-index');

function readLatest(n) {
  const files = fs.existsSync(indexDir) ? fs.readdirSync(indexDir).filter((f) => /^shard-.*\.jsonl$/.test(f)) : [];
  const rows = [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(indexDir, f), 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r && r.i) rows.push(r);
      } catch { /* 跳过坏行 */ }
    }
  }
  rows.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return rows.slice(0, n);
}

const pct = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const k = (s.length - 1) * p;
  const lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
};
const median = (a) => pct(a, 0.5);

const rows = (() => {
  if (!RESULTS) return readLatest(IDS);
  const body = JSON.parse(fs.readFileSync(path.resolve(String(RESULTS)), 'utf8'));
  const ms = Array.isArray(body) ? body : (body.matches || []);
  const picked = [];
  for (let i = 0; i < ms.length && picked.length < IDS; i += Math.max(1, STRIDE)) {
    const m = ms[i];
    if (m && m.replayId) picked.push({ i: m.replayId, ts: Date.now() - (ms.length - i), ticks: m.ticks, seed: m.seed });
  }
  return picked;
})();
if (!rows.length) {
  console.error(`[probe] 无可用回放（${RESULTS || indexDir}）`);
  process.exit(2);
}
console.log(`[probe] ${RESULTS ? `等距取样 ${rows.length} 场（stride=${STRIDE}）` : `取最近 ${rows.length} 场`}`);

const battles = [];
const perSide = [];
for (const row of rows) {
  let body;
  try {
    const res = await fetch(`${BASE}/api/v1/replay/${encodeURIComponent(row.i)}`);
    body = await res.json();
    if (!res.ok || !body || body.ok !== true) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(`[probe] ${row.i} 拉取失败：${e.message}`);
    continue;
  }
  const rep = body.data;
  const frames = Array.isArray(rep.frames) ? rep.frames : [];
  const dmg = [];
  let casts = { p1: [], p2: [] };
  let depletedSides = new Set();
  let firstZero = { p1: null, p2: null };
  let maxHp = { p1: null, p2: null };
  let minMpSp = { p1: Infinity, p2: Infinity };
  let minMp = { p1: Infinity, p2: Infinity };
  let minSp = { p1: Infinity, p2: Infinity };
  let starved = { p1: 0, p2: 0 };
  const sideCosts = {
    p1: COST_MAP && rep.players && rep.players.p1 && COST_MAP[rep.players.p1.name] ? COST_MAP[rep.players.p1.name] : null,
    p2: COST_MAP && rep.players && rep.players.p2 && COST_MAP[rep.players.p2.name] ? COST_MAP[rep.players.p2.name] : null,
  };
  for (const f of frames) {
    const d = (f.diff && f.diff.damages) || [];
    for (const x of d) {
      if (x.kind === 'overtime') continue;
      if (!(x.amount > 0)) continue;
      dmg.push({ amount: x.amount, crit: x.crit === true, kind: x.kind });
    }
    for (const side of ['p1', 'p2']) {
      const pl = f.diff && f.diff.players && f.diff.players[side];
      if (!pl) continue;
      if (pl.maxHp) maxHp[side] = pl.maxHp;
      const act = pl.action;
      if (act && (act.kind === 'cast' || act.kind === 'displacement')) casts[side].push(f.diff.tick);
      const sum = (pl.mp || 0) + (pl.sp || 0);
      if (sum < minMpSp[side]) minMpSp[side] = sum;
      if (pl.mp < minMp[side]) minMp[side] = pl.mp;
      if (pl.sp < minSp[side]) minSp[side] = pl.sp;
      if (pl.mp === 0 && pl.sp === 0) depletedSides.add(side);
      // 「见底」的可操作口径：三格里**没有一格付得起**（mp/sp 任一不足 = 那一格放不出）
      const cm = sideCosts[side];
      if (cm) {
        const slots = ['skill1', 'skill2', 'skill3'].map((k) => cm[k]).filter((s) => s && s.cost);
        if (slots.length && !slots.some((s) => (pl.mp || 0) >= (s.cost.mp || 0) && (pl.sp || 0) >= (s.cost.sp || 0))) {
          starved[side] += 1;
        }
      }
      // 双资源对称性：该侧第一次有资源见底时，先见底的是哪一边（同帧双零记 both）
      if (!firstZero[side]) {
        const mp0 = pl.mp === 0, sp0 = pl.sp === 0;
        if (mp0 && sp0) firstZero[side] = 'both';
        else if (mp0) firstZero[side] = 'mp';
        else if (sp0) firstZero[side] = 'sp';
      }
    }
  }
  const intervals = [];
  for (const side of ['p1', 'p2']) {
    const t = casts[side];
    for (let i = 1; i < t.length; i += 1) intervals.push(t[i] - t[i - 1]);
    perSide.push({ side, casts: t.length, ticks: frames.length });
  }
  const isDraw = !rep.winner || rep.winner === 'draw' || rep.phase === 'draw';
  battles.push({
    id: row.i, ticks: frames.length, winner: rep.winner || null, draw: isDraw,
    damages: dmg, intervals, casts: { p1: casts.p1.length, p2: casts.p2.length },
    depleted: depletedSides.size > 0, depletedSides: [...depletedSides], firstZero, minMp, minSp, starved,
    minMpSp, maxHp, players: rep.players || null,
  });
}

const allDmg = battles.flatMap((b) => b.damages.map((x) => x.amount));
const noDotDmg = battles.flatMap((b) => b.damages.filter((x) => x.kind !== 'dot').map((x) => x.amount));
const allIntervals = battles.flatMap((b) => b.intervals);
const long = battles.filter((b) => b.ticks > 12);
const stats = {
  battles: battles.length,
  avgTicks: battles.reduce((s, b) => s + b.ticks, 0) / (battles.length || 1),
  medianTicks: median(battles.map((b) => b.ticks)),
  draws: battles.filter((b) => b.draw).length,
  drawRate: battles.filter((b) => b.draw).length / (battles.length || 1),
  damage: {
    n: allDmg.length,
    max: allDmg.length ? Math.max(...allDmg) : null,
    median: median(allDmg),
    p90: pct(allDmg, 0.9),
    over60: allDmg.filter((v) => v > 60).length / (allDmg.length || 1),
    over100: allDmg.filter((v) => v > 100).length / (allDmg.length || 1),
    critRate: battles.flatMap((b) => b.damages.filter((x) => x.crit).map(() => 1)).length / (allDmg.length || 1),
  },
  damageNoDot: {
    n: noDotDmg.length,
    max: noDotDmg.length ? Math.max(...noDotDmg) : null,
    median: median(noDotDmg),
    p90: pct(noDotDmg, 0.9),
    over60: noDotDmg.filter((v) => v > 60).length / (noDotDmg.length || 1),
    over100: noDotDmg.filter((v) => v > 100).length / (noDotDmg.length || 1),
  },
  cast: {
    total: battles.reduce((s, b) => s + b.casts.p1 + b.casts.p2, 0),
    perBattle: battles.length ? battles.reduce((s, b) => s + b.casts.p1 + b.casts.p2, 0) / battles.length : null,
    intervalMedian: median(allIntervals),
    intervalP25: pct(allIntervals, 0.25),
    intervalP75: pct(allIntervals, 0.75),
  },
  resource: {
    longBattles: long.length,
    longDepleted: long.filter((b) => b.depleted).length,
    longDepletedRate: long.length ? long.filter((b) => b.depleted).length / long.length : null,
    allDepletedRate: battles.filter((b) => b.depleted).length / (battles.length || 1),
    // 双资源对称性（长局、按「侧」计）：第一次见底的是 SP / MP / 同帧双零
    firstZeroLong: (() => {
      let sp = 0, mp = 0, both = 0, none = 0;
      for (const b of long) for (const side of ['p1', 'p2']) {
        const v = b.firstZero[side];
        if (v === 'sp') sp += 1; else if (v === 'mp') mp += 1; else if (v === 'both') both += 1; else none += 1;
      }
      return { spFirst: sp, mpFirst: mp, both, none };
    })(),
    // 资源余量分布（每侧全场最低 mp+sp）：中位 / ≤5 的侧数占比
    minMpSpMedian: median(battles.flatMap((b) => [b.minMpSp.p1, b.minMpSp.p2]).filter((x) => x !== Infinity)),
    minMpSpLowSides: (() => {
      const xs = battles.flatMap((b) => [b.minMpSp.p1, b.minMpSp.p2]).filter((x) => x !== Infinity);
      return xs.length ? xs.filter((v) => v <= 5).length / xs.length : null;
    })(),
    // 「放不出任何技能」= 三格全部付不起（mp/sp 任一不足），长局里出现过的场次占比
    starvedLong: long.filter((b) => b.starved.p1 > 0 || b.starved.p2 > 0).length,
    starvedLongRate: long.length ? long.filter((b) => b.starved.p1 > 0 || b.starved.p2 > 0).length / long.length : null,
    starvedSidesLong: (() => {
      const sides = [];
      for (const b of long) for (const side of ['p1', 'p2']) sides.push(b.starved[side]);
      return { n: sides.length, anyFrames: sides.filter((v) => v > 0).length, medianFrames: median(sides) };
    })(),
    lowSidesLong: (() => {
      const sides = [];
      for (const b of long) for (const side of ['p1', 'p2']) sides.push({ mp: b.minMp[side], sp: b.minSp[side] });
      return {
        n: sides.length,
        mpLow: sides.filter((x) => x.mp <= 5).length,
        spLow: sides.filter((x) => x.sp <= 5).length,
        bothLow: sides.filter((x) => x.mp <= 5 && x.sp <= 5).length,
        neither: sides.filter((x) => x.mp > 5 && x.sp > 5).length,
      };
    })(),
  },
  avgMaxHp: (() => {
    const xs = battles.flatMap((b) => [b.maxHp.p1, b.maxHp.p2]).filter((x) => typeof x === 'number');
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  })(),
};
const out = { generatedAt: new Date().toISOString(), base: BASE, indexIds: rows.map((r) => r.i), stats, battles };
if (OUT) fs.writeFileSync(path.resolve(ROOT, OUT), JSON.stringify(out, null, 1));
console.log(JSON.stringify(stats, null, 2));
console.log(`[probe] ${OUT ? `已写 ${OUT}` : '未写文件（--out 缺省）'}`);
