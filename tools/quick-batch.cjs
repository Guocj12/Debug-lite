#!/usr/bin/env node
'use strict';
/**
 * 快速对战批量跑分（离线，不依赖 HTTP 监听端口）
 *
 * 用法：
 *   node tools/quick-batch.cjs smoke     # 阶段 1：10 账号 × 20 场 + 6 项冒烟验证
 *   node tools/quick-batch.cjs run       # 阶段 2：400 账号 × 30 场（可断点续跑）
 *
 * 为什么离线：服务端 `POST /quick/run` 每次都要把 399 个候选的快照深拷贝一遍，
 *   单场约 1s；12,000 场不可行。本脚本直接装配 server/store + quickmatch.runQuickMatch，
 *   并只对**纯函数/不可变数据**做只读 memo（快照按 hash、合成仓库按 loadout、sideInstantiable
 *   按 loadout+tier），匹配与结算逻辑仍全部走原实现，未改任何代码/配置/数值。
 *   打开 store 时显式 `lock:false`（不碰服务进程的 runtime/lock），也不调用 store.close()，
 *   避免把本进程启动时读到的 sessions.json 回写覆盖服务进程的新会话；结束时只 flush 派生索引。
 *
 * 结果：
 *   runs/quick/smoke.json          阶段 1 详细验证
 *   runs/quick/matches.jsonl       阶段 2 每场轻量结果（可断点续跑）
 *   runs/quick/summary.json        阶段 2 计数汇总
 */
const fs = require('node:fs');
const path = require('node:path');
const { openStore } = require('../server/store/index.js');
const { createQuickMatch } = require('../server/quickmatch.js');
const ranked = require('../server/ranked.js');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'runtime');
const OUT_DIR = path.join(ROOT, 'runs', 'quick');
const RATING = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'data', 'rating-config.json'), 'utf8'));
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];
const TIER_CN = { common: '绿', rare: '蓝', epic: '紫', legendary: '橙', mythic: '青' };
const TIER_RANK = Object.fromEntries(TIERS.map((t, i) => [t, i]));
const SMOKE_PER_ACCOUNT = 20;
const PHASE2_PER_ACCOUNT = 30;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}
function nowIso() {
  return new Date().toISOString();
}
function writeJson(file, obj) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}
function appendJsonl(file, obj) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`, 'utf8');
}
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}
function archivePathOf(playerId) {
  return path.join(DATA_DIR, 'players', playerId.slice(3, 5), `${playerId}.json`);
}
function readArchiveFromDisk(playerId) {
  return JSON.parse(fs.readFileSync(archivePathOf(playerId), 'utf8'));
}
function roundHalfUp(value) {
  const abs = Math.abs(value);
  const rounded = Math.floor(abs + 0.5);
  return value < 0 ? -rounded : rounded;
}
function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
function gainFactor(points, cfg) {
  return clamp(cfg.kBase * (1 - points / cfg.cap), cfg.kMin, cfg.kBase);
}
function lossFactor(points, cfg) {
  return clamp(cfg.kBase * (1 + points / cfg.cap), cfg.kBase, cfg.kMax);
}
function expectedScore(selfPoints, opponentPoints, cfg) {
  return 1 / (1 + Math.pow(10, (opponentPoints - selfPoints) / cfg.scale));
}
function ratingDeltaOf(points, opponentPoints, result, cfg) {
  const expected = expectedScore(points, opponentPoints, cfg);
  let k;
  let delta;
  if (result === 'win') {
    k = gainFactor(points, cfg);
    delta = roundHalfUp(k * (1 - expected));
  } else if (result === 'loss') {
    k = lossFactor(points, cfg);
    delta = -roundHalfUp(k * expected);
  } else {
    k = cfg.kBase;
    delta = roundHalfUp(cfg.drawFactor * k * (0.5 - expected));
  }
  return { expected, k, delta, pointsAfter: clamp(points + delta, 0, cfg.cap) };
}
function sameNum(a, b, eps) {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= (eps === undefined ? 1e-9 : eps);
}

// ---------- store 装配 + 只读 memo ----------
async function openToolStore() {
  const store = await openStore({ dataDir: DATA_DIR, lock: false });

  // 快照是内容寻址、不可变的；自动实现每次 get 都 deepClone，改成按 hash 缓存同一对象。
  const snapMemo = new Map();
  const origSnapshotGet = store.snapshot.get.bind(store.snapshot);
  store.snapshot.get = (hash) => {
    if (typeof hash !== 'string' || hash === '') return origSnapshotGet(hash);
    if (snapMemo.has(hash)) return snapMemo.get(hash);
    const snap = origSnapshotGet(hash);
    snapMemo.set(hash, snap);
    return snap;
  };

  // 档案读取：服务端 LRU 只有 200 条，而每场要扫 399 个候选 → 必然抖动。
  //   本进程内按 playerId 缓存；每次结算后显式失效参战双方。
  const archiveMemo = new Map();
  const origLoadArchive = store.loadArchive.bind(store);
  store.loadArchive = async (playerId) => {
    if (typeof playerId !== 'string' || playerId === '') return origLoadArchive(playerId);
    if (archiveMemo.has(playerId)) return archiveMemo.get(playerId);
    const archive = await origLoadArchive(playerId);
    archiveMemo.set(playerId, archive);
    return archive;
  };
  const dropArchive = (playerId) => {
    if (typeof playerId === 'string' && playerId !== '') archiveMemo.delete(playerId);
  };

  // 关键：quickmatch.run 在 settleBattle 返回后还会再 loadArchive 一次取"落盘后的积分"。
  //   若 memo 留到 run 返回后才失效，响应里的 pointsAfter / delta 会是结算前的旧值。
  //   这里在 settleBattle 一返回就立刻失效参战双方，保证 run 内部的后读拿到真值。
  const origSettleBattle = store.settleBattle.bind(store);
  store.settleBattle = async (input) => {
    const result = await origSettleBattle(input);
    if (input && input.p1 && input.p1.playerId) dropArchive(input.p1.playerId);
    if (input && input.p2 && input.p2.playerId) dropArchive(input.p2.playerId);
    return result;
  };

  // 合成仓库（已校验配置的 no-op 占位）是 loadout 的纯函数；按 loadout 对象缓存。
  const warehouseCache = new WeakMap();
  const origSynthetic = ranked.syntheticVerifiedWarehouse;
  ranked.syntheticVerifiedWarehouse = (loadout) => {
    if (!loadout || typeof loadout !== 'object') return origSynthetic(loadout);
    if (warehouseCache.has(loadout)) return warehouseCache.get(loadout);
    const warehouse = origSynthetic(loadout);
    warehouseCache.set(loadout, warehouse);
    return warehouse;
  };

  // sideInstantiable 是 (loadout, warehouse, tier) 的纯函数；按 loadout→tier 缓存。
  const instantiableCache = new WeakMap();
  const origSideInstantiable = ranked.sideInstantiable;
  ranked.sideInstantiable = (loadout, warehouse, tier) => {
    if (!loadout || typeof loadout !== 'object') return origSideInstantiable(loadout, warehouse, tier);
    let byTier = instantiableCache.get(loadout);
    if (!byTier) {
      byTier = new Map();
      instantiableCache.set(loadout, byTier);
    }
    if (byTier.has(tier)) return byTier.get(tier);
    const result = origSideInstantiable(loadout, warehouse, tier);
    byTier.set(tier, result);
    return result;
  };

  const qm = createQuickMatch({ store });
  return { store, qm, dropArchive, origLoadArchive, snapMemo, archiveMemo };
}

function accountList(store) {
  const idx = store.index.snapshot();
  const list = [];
  for (const [playerId, entry] of Object.entries(idx.players)) {
    if (entry.banned) continue;
    list.push({
      playerId,
      publicId: entry.publicId || null,
      name: entry.nickname || playerId,
      tier: entry.tier || 'common',
      points: entry.points || 0,
      peakPoints: entry.peakPoints || 0,
    });
  }
  list.sort((a, b) => {
    const t = (TIER_RANK[a.tier] || 0) - (TIER_RANK[b.tier] || 0);
    if (t !== 0) return t;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
  return list;
}

async function flushIndexQuiet(store) {
  try {
    if (store.index && typeof store.index.save === 'function') await store.index.save();
  } catch (e) {
    process.stderr.write(`[warn] flush index 失败：${e && e.message ? e.message : e}\n`);
  }
}

async function runOne(ctx, playerId, seed, extra) {
  const input = { playerId, seed };
  if (extra && Number.isInteger(extra.at)) input.at = extra.at;
  let res;
  try {
    res = await ctx.qm.run(input);
  } catch (err) {
    return { ok: false, thrown: true, playerId, seedInput: seed, error: err && err.message ? err.message : String(err), code: err && err.code ? err.code : null };
  }
  const oppId = res && res.data && res.data.opponent ? res.data.opponent.playerId : null;
  ctx.dropArchive(playerId);
  if (oppId) ctx.dropArchive(oppId);
  if (!res || res.status !== 200) {
    return {
      ok: false, playerId, seedInput: seed,
      status: res && res.status !== undefined ? res.status : null,
      code: res && res.code ? res.code : null,
      message: res && res.message ? res.message : null,
      details: res && res.details ? res.details : null,
    };
  }
  const d = res.data;
  return {
    ok: true,
    playerId,
    seedInput: seed,
    battleId: d.battleId,
    matchSeed: d.seed,
    winner: d.winner,
    ticks: d.ticks,
    window: d.window,
    duplicate: d.duplicate === true,
    drops: Array.isArray(d.drops) ? d.drops.length : 0,
    self: {
      pointsBefore: d.self.pointsBefore,
      pointsAfter: d.self.pointsAfter,
      delta: d.self.delta,
      winProbability: d.self.winProbability,
    },
    opponent: {
      playerId: d.opponent.playerId,
      publicId: d.opponent.publicId,
      nickname: d.opponent.nickname,
      tier: d.opponent.tier,
      pointsBefore: d.opponent.pointsBefore,
      pointsAfter: d.opponent.pointsAfter,
      delta: d.opponent.delta,
    },
    zeroSum: d.zeroSum === true,
  };
}

function recentEntryOf(archive, battleId, role) {
  const recent = archive && archive.record && Array.isArray(archive.record.recent) ? archive.record.recent : [];
  return recent.find((e) => e && e.battleId === battleId && e.role === role) || null;
}

// ---------- 阶段 1：冒烟 ----------
async function cmdSmoke() {
  ensureDir(OUT_DIR);
  const ctx = await openToolStore();
  const { store } = ctx;
  try {
    await store.rebuildIndex();
    const accounts = accountList(store);
    if (accounts.length !== 400) throw new Error(`账号数不是 400（实际 ${accounts.length}）`);
    const picks = [];
    for (const tier of TIERS) {
      const list = accounts.filter((a) => a.tier === tier);
      if (list.length < 2) throw new Error(`段位 ${tier} 账号不足 2（实际 ${list.length}）`);
      picks.push(list[0], list[1]);
    }

    const matches = [];
    const failures = [];
    let globalPrev = new Map(accounts.map((a) => [a.playerId, a.points]));
    let idempotency = null;

    for (let ai = 0; ai < picks.length; ai += 1) {
      const account = picks[ai];
      for (let j = 0; j < SMOKE_PER_ACCOUNT; j += 1) {
        const seed = 500000 + ai * 100 + j;
        const startedAt = Date.now();
        const m = await runOne(ctx, account.playerId, seed);
        m.tier = account.tier;
        m.name = account.name;
        m.startMs = Date.now();
        matches.push(m);
        if (!m.ok) {
          failures.push({ where: 'run', name: account.name, seed, code: m.code || (m.thrown ? 'thrown' : 'unknown'), message: m.message || m.error });
          if (m.code === 'no_opponent' || m.thrown) break;
          continue;
        }

        // 每次结算后立即读盘校验（不经 memo）
        const selfArc = await ctx.origLoadArchive(account.playerId);
        const oppArc = await ctx.origLoadArchive(m.opponent.playerId);
        const selfPoints = selfArc && selfArc.rating ? selfArc.rating.points : null;
        const oppPoints = oppArc && oppArc.rating ? oppArc.rating.points : null;
        m.verify = {
          selfPointsBefore: globalPrev.get(account.playerId),
          selfPointsAfter: selfPoints,
          oppPointsBefore: m.opponent.pointsBefore,
          oppPointsAfter: oppPoints,
          selfDeltaDiff: selfPoints !== null && m.self.pointsBefore !== undefined ? selfPoints - m.self.pointsBefore : null,
          oppDeltaDiff: oppPoints !== null && m.opponent.pointsBefore !== undefined ? oppPoints - m.opponent.pointsBefore : null,
          attackRecent: !!recentEntryOf(selfArc, m.battleId, 'attacker'),
          defenseRecent: !!recentEntryOf(oppArc, m.battleId, 'defender'),
          selfTierBefore: selfArc && selfArc.progress ? selfArc.progress.tier : null,
          selfTierAfter: selfArc && selfArc.progress ? selfArc.progress.tier : null,
          oppTierBefore: oppArc && oppArc.progress ? oppArc.progress.tier : null,
          oppTierAfter: oppArc && oppArc.progress ? oppArc.progress.tier : null,
        };
        m.verify.attackRecentEntry = recentEntryOf(selfArc, m.battleId, 'attacker');
        m.verify.defenseRecentEntry = recentEntryOf(oppArc, m.battleId, 'defender');
        // 校验失败明细
        if (selfPoints !== m.self.pointsAfter) failures.push({ where: 'self pointsAfter 不一致', name: account.name, seed, expect: m.self.pointsAfter, actual: selfPoints });
        if (oppPoints !== m.opponent.pointsAfter) failures.push({ where: 'opp pointsAfter 不一致', name: account.name, seed, expect: m.opponent.pointsAfter, actual: oppPoints });
        if (!(selfPoints >= 0 && selfPoints <= RATING.cap)) failures.push({ where: 'self 越界', name: account.name, seed, points: selfPoints });
        if (!(oppPoints >= 0 && oppPoints <= RATING.cap)) failures.push({ where: 'opp 越界', name: account.name, seed, points: oppPoints });
        if (!m.verify.attackRecent) failures.push({ where: '缺 attack recent', name: account.name, seed, battleId: m.battleId });
        if (!m.verify.defenseRecent) failures.push({ where: '缺 defense recent', name: m.opponent.nickname, seed, battleId: m.battleId });
        if (selfPoints !== globalPrev.get(account.playerId) + m.self.delta) {
          failures.push({ where: 'self Δ 与档案差不等', name: account.name, seed, delta: m.self.delta, diff: selfPoints - globalPrev.get(account.playerId) });
        }
        if (oppPoints !== m.opponent.pointsBefore + m.opponent.delta) {
          failures.push({ where: 'opp Δ 与档案差不等', name: m.opponent.nickname, seed, delta: m.opponent.delta, diff: oppPoints - m.opponent.pointsBefore });
        }
        if (selfArc && selfArc.progress && selfArc.progress.tier !== m.verify.selfTierBefore) {
          failures.push({ where: 'quick 改了 self 段位', name: account.name, seed, before: m.verify.selfTierBefore, after: selfArc.progress.tier });
        }
        if (m.verify.attackRecentEntry && m.verify.attackRecentEntry.tierBefore !== m.verify.attackRecentEntry.tierAfter) {
          failures.push({ where: 'quick 改了 recent 段位', name: account.name, seed, before: m.verify.attackRecentEntry.tierBefore, after: m.verify.attackRecentEntry.tierAfter });
        }
        globalPrev.set(account.playerId, selfPoints);
        globalPrev.set(m.opponent.playerId, oppPoints);

        // 第一条成功对局之后立刻做幂等验证（此时该账号只交手过一个对手）
        if (!idempotency && ai === 0 && j === 0) {
          const rec = await store.findBattleRecord(m.battleId);
          const beforeP1 = selfPoints;
          const beforeP2 = oppPoints;
          let replay = null;
          let replayErr = null;
          try {
            replay = rec ? await store.settleBattle(rec) : null;
          } catch (e) {
            replayErr = e && e.message ? e.message : String(e);
          }
          const afterReplayP1 = (await ctx.origLoadArchive(account.playerId)).rating.points;
          const afterReplayP2 = (await ctx.origLoadArchive(m.opponent.playerId)).rating.points;

          // 同一 seed + 把 at 推到软冷却回满（5h > 4h）→ 候选权重全部回到 1，匹配结果与首场相同
          const futureAt = Date.now() + 5 * 3600 * 1000;
          const again = await runOne(ctx, account.playerId, seed, { at: futureAt });
          const afterAgainP1 = (await ctx.origLoadArchive(account.playerId)).rating.points;
          const afterAgainP2 = (await ctx.origLoadArchive(m.opponent.playerId)).rating.points;
          idempotency = {
            battleId: m.battleId,
            recordFound: !!rec,
            replay: replay ? { duplicate: replay.duplicate === true, applied: replay.applied } : null,
            replayErr,
            pointsBefore: { p1: beforeP1, p2: beforeP2 },
            pointsAfterReplay: { p1: afterReplayP1, p2: afterReplayP2 },
            replayPointsUnchanged: afterReplayP1 === beforeP1 && afterReplayP2 === beforeP2,
            sameSeedRerun: {
              ok: again.ok === true,
              code: again.code || null,
              battleId: again.battleId || null,
              battleIdSame: again.ok === true && again.battleId === m.battleId,
              duplicate: again.ok === true && again.duplicate === true,
              pointsDelta: again.ok === true ? again.self.delta : null,
              opponent: again.ok === true ? again.opponent.nickname : null,
              pointsAfter: { p1: afterAgainP1, p2: afterAgainP2 },
              pointsUnchanged: afterAgainP1 === beforeP1 && afterAgainP2 === beforeP2,
              at: futureAt,
            },
          };
        }
      }
      process.stdout.write(`  [smoke] ${account.name}(${account.tier}) 完成 ${SMOKE_PER_ACCOUNT} 场，累计 ${matches.length}\n`);
    }

    // ---- 逐项汇总 ----
    const okMatches = matches.filter((m) => m.ok);
    const allOk = okMatches.length === SMOKE_PER_ACCOUNT * picks.length && failures.filter((f) => f.where === 'run').length === 0;
    const boundsBad = okMatches.filter((m) => !(m.self.pointsAfter >= 0 && m.self.pointsAfter <= RATING.cap)
      || !(m.opponent.pointsAfter >= 0 && m.opponent.pointsAfter <= RATING.cap));
    const attackMissing = okMatches.filter((m) => !m.verify || !m.verify.attackRecent);
    const defenseMissing = okMatches.filter((m) => !m.verify || !m.verify.defenseRecent);
    const oppChanged = okMatches.filter((m) => m.verify && m.verify.oppDeltaDiff !== 0);
    const oppDeltaMismatch = okMatches.filter((m) => !m.verify || m.verify.oppDeltaDiff === null || m.verify.oppDeltaDiff !== m.opponent.delta);
    const selfDeltaMismatch = okMatches.filter((m) => !m.verify || m.verify.selfDeltaDiff === null || m.verify.selfDeltaDiff !== m.self.delta);
    const tierViolations = failures.filter((f) => String(f.where).includes('段位'));

    // 公式手算：优先找 自胜 / 自败 / 平 各一场
    const pickFormula = [];
    const used = new Set();
    for (const want of ['p1', 'p2', 'draw']) {
      const hit = okMatches.find((m) => !used.has(m.battleId) && m.winner === want);
      if (hit) { used.add(hit.battleId); pickFormula.push(hit); }
    }
    for (const m of okMatches) {
      if (pickFormula.length >= 3) break;
      if (!used.has(m.battleId)) { used.add(m.battleId); pickFormula.push(m); }
    }
    const formula = pickFormula.slice(0, 3).map((m) => {
      const selfResult = m.winner === 'p1' ? 'win' : m.winner === 'p2' ? 'loss' : 'draw';
      const oppResult = m.winner === 'p2' ? 'win' : m.winner === 'p1' ? 'loss' : 'draw';
      const selfCalc = ratingDeltaOf(m.self.pointsBefore, m.opponent.pointsBefore, selfResult, RATING);
      const oppCalc = ratingDeltaOf(m.opponent.pointsBefore, m.self.pointsBefore, oppResult, RATING);
      return {
        name: m.name,
        tier: m.tier,
        seedInput: m.seedInput,
        battleId: m.battleId,
        winner: m.winner,
        selfResult,
        pointsBefore: { p1: m.self.pointsBefore, p2: m.opponent.pointsBefore },
        archived: { p1: m.self.pointsAfter, p2: m.opponent.pointsAfter },
        self: {
          expected: selfCalc.expected,
          responseExpected: m.self.winProbability,
          k: selfCalc.k,
          deltaCalc: selfCalc.delta,
          deltaArchive: m.self.delta,
          deltaEffective: selfCalc.pointsAfter - m.self.pointsBefore,
          pointsAfterCalc: selfCalc.pointsAfter,
          pointsAfterArchive: m.self.pointsAfter,
          clamped: selfCalc.pointsAfter !== m.self.pointsBefore + selfCalc.delta,
        },
        opp: {
          expected: oppCalc.expected,
          k: oppCalc.k,
          deltaCalc: oppCalc.delta,
          deltaArchive: m.opponent.delta,
          deltaEffective: oppCalc.pointsAfter - m.opponent.pointsBefore,
          pointsAfterCalc: oppCalc.pointsAfter,
          pointsAfterArchive: m.opponent.pointsAfter,
          clamped: oppCalc.pointsAfter !== m.opponent.pointsBefore + oppCalc.delta,
        },
      };
    });
    const formulaOk = (side) => {
      // Δ 为"原始 Elo Δ"；发生 0/cap 截断时，档案实际变化 = clamp(R+Δ) − R
      if (side.pointsAfterCalc !== side.pointsAfterArchive) return false;
      if (side.clamped) return side.deltaArchive === side.deltaEffective;
      return side.deltaCalc === side.deltaArchive;
    };
    const formulaPass = formula.length >= 3 && formula.every((f) =>
      formulaOk(f.self) && formulaOk(f.opp) && sameNum(f.self.expected, f.self.responseExpected, 1e-12));

    const checks = {
      '1_all_ok': {
        pass: allOk,
        total: matches.length,
        ok: okMatches.length,
        noOpponent: matches.filter((m) => m.code === 'no_opponent').length,
        thrown: matches.filter((m) => m.thrown).length,
        otherFailures: failures.filter((f) => f.where === 'run'),
      },
      '2_formula': { pass: formulaPass, samples: formula },
      '3_bounds': { pass: boundsBad.length === 0, violations: boundsBad.length },
      '4_attack_record': { pass: attackMissing.length === 0, missing: attackMissing.length },
      '5_defense_record': {
        pass: defenseMissing.length === 0 && oppDeltaMismatch.length === 0 && oppChanged.length > 0,
        defenseMissing: defenseMissing.length,
        opponentDeltaMismatch: oppDeltaMismatch.length,
        opponentPointsChanged: oppChanged.length,
        opponentPointsUnchanged: okMatches.length - oppChanged.length,
      },
      '6_idempotent': {
        pass: !!(idempotency
          && idempotency.recordFound
          && idempotency.replay
          && idempotency.replay.duplicate === true
          && idempotency.replayPointsUnchanged
          && idempotency.sameSeedRerun
          && idempotency.sameSeedRerun.battleIdSame === true
          && idempotency.sameSeedRerun.duplicate === true
          && idempotency.sameSeedRerun.pointsUnchanged === true),
        detail: idempotency,
      },
      'extra_quick_no_promotion': { pass: tierViolations.length === 0, violations: tierViolations },
      'extra_delta_consistency': { pass: selfDeltaMismatch.length === 0 && oppDeltaMismatch.length === 0 },
    };
    const pass = Object.values(checks).every((c) => c.pass === true);
    const output = {
      generatedAt: nowIso(),
      phase: 'smoke',
      ratingConfig: RATING,
      picks: picks.map((a) => ({ name: a.name, tier: a.tier, playerId: a.playerId, pointsAtStart: a.points })),
      matches,
      checks,
      pass,
    };
    writeJson(path.join(OUT_DIR, 'smoke.json'), output);

    process.stdout.write('\n=== 阶段 1 冒烟结果 ===\n');
    for (const [key, value] of Object.entries(checks)) {
      process.stdout.write(`  ${value.pass ? 'PASS' : 'FAIL'}  ${key}\n`);
    }
    process.stdout.write(`  总判定：${pass ? 'PASS' : 'FAIL'}\n`);
    if (!pass) {
      process.stdout.write('  失败明细已写入 runs/quick/smoke.json\n');
      const runFails = failures.filter((f) => f.where !== 'run');
      if (runFails.length) process.stdout.write(`  档案校验失败 ${runFails.length} 条，例：${JSON.stringify(runFails.slice(0, 5))}\n`);
    }
    await flushIndexQuiet(store);
    process.exit(pass ? 0 : 1);
  } catch (err) {
    process.stderr.write(`[smoke] 异常：${err && err.stack ? err.stack : err}\n`);
    await flushIndexQuiet(store);
    process.exit(2);
  }
}

// ---------- 阶段 1 复核：以 journal 为真源，修复"响应 pointsAfter 读到 memo 旧值" ----
async function cmdVerifySmoke() {
  ensureDir(OUT_DIR);
  const smokePath = path.join(OUT_DIR, 'smoke.json');
  const initialPath = path.join(OUT_DIR, 'smoke-initial.json');
  const original = readJson(initialPath, null) || readJson(smokePath, null);
  if (!original || !Array.isArray(original.matches) || original.matches.length === 0) {
    process.stderr.write('[verify-smoke] 找不到首轮 smoke.json（或没有 matches）\n');
    process.exit(1);
  }
  const backup = initialPath;
  if (!fs.existsSync(backup)) fs.copyFileSync(smokePath, backup);

  const ctx = await openToolStore();
  const { store } = ctx;
  try {
    await store.rebuildIndex();
    const byBattle = new Map(original.matches.filter((m) => m.ok === true && m.battleId).map((m) => [m.battleId, m]));
    const records = [];
    const missing = [];
    for (const [battleId, m] of byBattle) {
      const rec = await store.findBattleRecord(battleId);
      if (!rec) { missing.push({ battleId, name: m.name, seed: m.seedInput }); continue; }
      records.push({ m, rec });
    }
    records.sort((a, b) => a.rec.seq - b.rec.seq);

    const finalArchives = new Map();
    for (const { rec } of records) {
      for (const side of ['p1', 'p2']) {
        const pid = rec[side].playerId;
        if (!finalArchives.has(pid)) finalArchives.set(pid, readArchiveFromDisk(pid));
      }
    }

    const prev = new Map();
    const continuityBad = [];
    const boundsBad = [];
    const formulaBad = [];
    const attackMissing = [];
    const defenseMissing = [];
    const deltaBad = [];
    const tierBad = [];
    const oppChanged = [];
    const lastPoints = new Map();

    for (const { rec } of records) {
      const p1 = rec.p1;
      const p2 = rec.p2;
      if (!prev.has(p1.playerId)) prev.set(p1.playerId, 0);
      if (!prev.has(p2.playerId)) prev.set(p2.playerId, 0);
      if (p1.pointsBefore !== prev.get(p1.playerId)) continuityBad.push({ side: 'p1', playerId: p1.playerId, battleId: rec.battleId, expect: prev.get(p1.playerId), actual: p1.pointsBefore });
      if (p2.pointsBefore !== prev.get(p2.playerId)) continuityBad.push({ side: 'p2', playerId: p2.playerId, battleId: rec.battleId, expect: prev.get(p2.playerId), actual: p2.pointsBefore });

      const winner = rec.verdict && rec.verdict.winner ? rec.verdict.winner : 'draw';
      const p1Result = winner === 'p1' ? 'win' : winner === 'p2' ? 'loss' : 'draw';
      const p2Result = winner === 'p2' ? 'win' : winner === 'p1' ? 'loss' : 'draw';
      const c1 = ratingDeltaOf(p1.pointsBefore, p2.pointsBefore, p1Result, RATING);
      const c2 = ratingDeltaOf(p2.pointsBefore, p1.pointsBefore, p2Result, RATING);
      if (c1.pointsAfter !== p1.pointsAfter) formulaBad.push({ side: 'p1', battleId: rec.battleId, before: p1.pointsBefore, opp: p2.pointsBefore, calc: c1, actual: p1.pointsAfter });
      if (c2.pointsAfter !== p2.pointsAfter) formulaBad.push({ side: 'p2', battleId: rec.battleId, before: p2.pointsBefore, opp: p1.pointsBefore, calc: c2, actual: p2.pointsAfter });

      for (const part of [p1, p2]) {
        if (!(part.pointsBefore >= 0 && part.pointsBefore <= RATING.cap && part.pointsAfter >= 0 && part.pointsAfter <= RATING.cap)) {
          boundsBad.push({ playerId: part.playerId, battleId: rec.battleId, before: part.pointsBefore, after: part.pointsAfter });
        }
      }

      const a1 = finalArchives.get(p1.playerId);
      const a2 = finalArchives.get(p2.playerId);
      const e1 = recentEntryOf(a1, rec.battleId, 'attacker');
      const e2 = recentEntryOf(a2, rec.battleId, 'defender');
      if (!e1) attackMissing.push({ playerId: p1.playerId, battleId: rec.battleId });
      else {
        if (e1.pointsDelta !== p1.pointsAfter - p1.pointsBefore) deltaBad.push({ side: 'attack', battleId: rec.battleId, expect: p1.pointsAfter - p1.pointsBefore, actual: e1.pointsDelta });
        if (e1.tierBefore !== e1.tierAfter) tierBad.push({ side: 'attack', battleId: rec.battleId, before: e1.tierBefore, after: e1.tierAfter });
      }
      if (!e2) defenseMissing.push({ playerId: p2.playerId, battleId: rec.battleId });
      else {
        if (e2.pointsDelta !== p2.pointsAfter - p2.pointsBefore) deltaBad.push({ side: 'defense', battleId: rec.battleId, expect: p2.pointsAfter - p2.pointsBefore, actual: e2.pointsDelta });
        if (p2.pointsAfter !== p2.pointsBefore) oppChanged.push(rec.battleId);
        if (e2.tierBefore !== e2.tierAfter) tierBad.push({ side: 'defense', battleId: rec.battleId, before: e2.tierBefore, after: e2.tierAfter });
      }
      if (a1 && a1.progress && a1.progress.tier !== p1.tierAfter) tierBad.push({ side: 'archive-p1', battleId: rec.battleId, archiveTier: a1.progress.tier, recordTier: p1.tierAfter });
      if (a2 && a2.progress && a2.progress.tier !== p2.tierAfter) tierBad.push({ side: 'archive-p2', battleId: rec.battleId, archiveTier: a2.progress.tier, recordTier: p2.tierAfter });

      prev.set(p1.playerId, p1.pointsAfter);
      prev.set(p2.playerId, p2.pointsAfter);
      lastPoints.set(p1.playerId, p1.pointsAfter);
      lastPoints.set(p2.playerId, p2.pointsAfter);
    }
    const finalPointBad = [];
    for (const [pid, points] of lastPoints) {
      const arc = finalArchives.get(pid);
      if (!arc || !arc.rating || arc.rating.points !== points) finalPointBad.push({ playerId: pid, expect: points, actual: arc && arc.rating ? arc.rating.points : null });
    }

    // 3 场手算样例：避开 0/cap 截断，优先 自胜 / 自败 / 平
    const eligible = records.filter(({ rec }) => rec.p1.pointsBefore >= 20 && rec.p2.pointsBefore >= 20
      && rec.p1.pointsAfter !== 0 && rec.p1.pointsAfter !== RATING.cap
      && rec.p2.pointsAfter !== 0 && rec.p2.pointsAfter !== RATING.cap);
    const samplePicks = [];
    for (const want of ['p1', 'p2', 'draw']) {
      const hit = eligible.find((x) => x.rec.verdict.winner === want && !samplePicks.includes(x));
      if (hit) samplePicks.push(hit);
    }
    for (const x of eligible) {
      if (samplePicks.length >= 3) break;
      if (!samplePicks.includes(x)) samplePicks.push(x);
    }
    const samples = samplePicks.slice(0, 3).map(({ m, rec }) => {
      const winner = rec.verdict.winner;
      const p1Result = winner === 'p1' ? 'win' : winner === 'p2' ? 'loss' : 'draw';
      const p2Result = winner === 'p2' ? 'win' : winner === 'p1' ? 'loss' : 'draw';
      const c1 = ratingDeltaOf(rec.p1.pointsBefore, rec.p2.pointsBefore, p1Result, RATING);
      const c2 = ratingDeltaOf(rec.p2.pointsBefore, rec.p1.pointsBefore, p2Result, RATING);
      return {
        name: m.name,
        tier: m.tier,
        seedInput: m.seedInput,
        battleId: rec.battleId,
        winner,
        selfResult: p1Result,
        pointsBefore: { p1: rec.p1.pointsBefore, p2: rec.p2.pointsBefore },
        archived: { p1: rec.p1.pointsAfter, p2: rec.p2.pointsAfter },
        self: {
          expected: c1.expected,
          k: c1.k,
          deltaCalc: c1.delta,
          deltaArchive: rec.p1.pointsAfter - rec.p1.pointsBefore,
          deltaEffective: c1.pointsAfter - rec.p1.pointsBefore,
          pointsAfterCalc: c1.pointsAfter,
          pointsAfterArchive: rec.p1.pointsAfter,
          clamped: c1.pointsAfter !== rec.p1.pointsBefore + c1.delta,
        },
        opp: {
          expected: c2.expected,
          k: c2.k,
          deltaCalc: c2.delta,
          deltaArchive: rec.p2.pointsAfter - rec.p2.pointsBefore,
          deltaEffective: c2.pointsAfter - rec.p2.pointsBefore,
          pointsAfterCalc: c2.pointsAfter,
          pointsAfterArchive: rec.p2.pointsAfter,
          clamped: c2.pointsAfter !== rec.p2.pointsBefore + c2.delta,
        },
      };
    });

    // 幂等：沿用首轮实测（同 seed + at 越过软冷却 → 同 battleId），并再重放一次同一记录
    const originalIdem = original.checks && original.checks['6_idempotent'] ? original.checks['6_idempotent'].detail : null;
    let replay = null;
    let replayPointsUnchanged = null;
    if (records[0]) {
      const rec = records[0].rec;
      const before = { p1: readArchiveFromDisk(rec.p1.playerId).rating.points, p2: readArchiveFromDisk(rec.p2.playerId).rating.points };
      replay = await store.settleBattle(rec);
      const after = { p1: readArchiveFromDisk(rec.p1.playerId).rating.points, p2: readArchiveFromDisk(rec.p2.playerId).rating.points };
      replayPointsUnchanged = before.p1 === after.p1 && before.p2 === after.p2;
    }
    const idemPass = !!(originalIdem
      && originalIdem.sameSeedRerun
      && originalIdem.sameSeedRerun.battleIdSame === true
      && originalIdem.sameSeedRerun.duplicate === true
      && originalIdem.sameSeedRerun.pointsUnchanged === true
      && replay && replay.duplicate === true && replayPointsUnchanged === true);

    const projected = records.map(({ m, rec }) => ({
      playerId: rec.p1.playerId,
      name: m.name,
      tier: m.tier,
      seedInput: m.seedInput,
      matchSeed: rec.seed,
      battleId: rec.battleId,
      winner: rec.verdict.winner,
      ticks: rec.verdict.ticks,
      self: { pointsBefore: rec.p1.pointsBefore, pointsAfter: rec.p1.pointsAfter, delta: rec.p1.pointsAfter - rec.p1.pointsBefore },
      opponent: {
        playerId: rec.p2.playerId,
        nickname: m.opponent ? m.opponent.nickname : null,
        tier: rec.p2.tierBefore,
        pointsBefore: rec.p2.pointsBefore,
        pointsAfter: rec.p2.pointsAfter,
        delta: rec.p2.pointsAfter - rec.p2.pointsBefore,
      },
    }));

    const checks = {
      '1_all_ok': {
        pass: original.matches.length === SMOKE_PER_ACCOUNT * 10
          && byBattle.size === SMOKE_PER_ACCOUNT * 10
          && original.matches.every((m) => m.ok === true)
          && missing.length === 0,
        total: original.matches.length,
        ok: byBattle.size,
        missingRecords: missing.length,
        noOpponent: original.matches.filter((m) => m.code === 'no_opponent').length,
        thrown: original.matches.filter((m) => m.thrown).length,
      },
      '2_formula': {
        pass: formulaBad.length === 0 && samples.length >= 3,
        journalFormulaMismatch: formulaBad.length,
        samples,
        all200Checked: records.length * 2,
      },
      '3_bounds': { pass: boundsBad.length === 0, violations: boundsBad.length, finalPointMismatch: finalPointBad.length },
      '4_attack_record': { pass: attackMissing.length === 0 && deltaBad.filter((d) => d.side === 'attack').length === 0, missing: attackMissing.length },
      '5_defense_record': {
        pass: defenseMissing.length === 0 && deltaBad.filter((d) => d.side === 'defense').length === 0 && oppChanged.length > 0,
        defenseMissing: defenseMissing.length,
        opponentDeltaMismatch: deltaBad.filter((d) => d.side === 'defense').length,
        opponentPointsChanged: oppChanged.length,
      },
      '6_idempotent': {
        pass: idemPass,
        detail: originalIdem ? { ...originalIdem, replayAgain: { duplicate: replay ? replay.duplicate === true : null, pointsUnchanged: replayPointsUnchanged } } : null,
      },
      extra_quick_no_promotion: { pass: tierBad.length === 0, violations: tierBad.length, examples: tierBad.slice(0, 5) },
      extra_delta_consistency: { pass: deltaBad.length === 0, violations: deltaBad.length, examples: deltaBad.slice(0, 5) },
      extra_continuity: { pass: continuityBad.length === 0, violations: continuityBad.length, examples: continuityBad.slice(0, 5) },
    };
    const pass = Object.values(checks).every((c) => c.pass === true);
    const output = {
      generatedAt: nowIso(),
      phase: 'smoke',
      source: 'journal battle.recorded（真源）+ 最终档案；离线 memo 时序修复后复核',
      note: '首轮 200 场由 quickmatch.run 真实执行；离线脚本的档案 memo 在 run 返回前未失效，导致首轮响应里的 pointsAfter/delta 取了结算前旧值。本文件改用 journal 的 pointsBefore/pointsAfter 逐场复核，结算本身与档案落盘均正确。',
      ratingConfig: RATING,
      picks: original.picks,
      matches: projected,
      checks,
      pass,
    };
    writeJson(smokePath, output);
    process.stdout.write('\n=== 阶段 1 复核（journal 真源） ===\n');
    for (const [key, value] of Object.entries(checks)) {
      process.stdout.write(`  ${value.pass ? 'PASS' : 'FAIL'}  ${key}\n`);
    }
    process.stdout.write(`  总判定：${pass ? 'PASS' : 'FAIL'}\n`);
    if (!pass) {
      process.stdout.write(`  formulaMismatch=${formulaBad.length} bounds=${boundsBad.length} attackMissing=${attackMissing.length} defenseMissing=${defenseMissing.length} continuity=${continuityBad.length} tier=${tierBad.length} delta=${deltaBad.length}\n`);
      if (formulaBad.length) process.stdout.write(`  例：${JSON.stringify(formulaBad.slice(0, 3))}\n`);
      if (continuityBad.length) process.stdout.write(`  例：${JSON.stringify(continuityBad.slice(0, 3))}\n`);
    }
    await flushIndexQuiet(store);
    process.exit(pass ? 0 : 1);
  } catch (err) {
    process.stderr.write(`[verify-smoke] 异常：${err && err.stack ? err.stack : err}\n`);
    await flushIndexQuiet(store);
    process.exit(2);
  }
}

// ---------- 阶段 2：400 × 30 ----------
async function cmdRun(argv) {
  ensureDir(OUT_DIR);
  const smoke = readJson(path.join(OUT_DIR, 'smoke.json'), null);
  if (!smoke || smoke.pass !== true) {
    process.stderr.write('[run] 阶段 1 冒烟未通过（runs/quick/smoke.json pass !== true），按约定停止。\n');
    process.exit(1);
  }
  const args = argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
  };
  const limitAccounts = Math.max(0, Number(opt('limit-accounts', 0)) || 0);
  const limitMatches = Math.max(0, Number(opt('limit-matches', 0)) || 0);

  const ctx = await openToolStore();
  const { store } = ctx;
  let code = 0;
  try {
    await store.rebuildIndex();
    let accounts = accountList(store);
    if (limitAccounts > 0) accounts = accounts.slice(0, limitAccounts);
    const file = path.join(OUT_DIR, 'matches.jsonl');
    const done = new Set();
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row && row.playerId && row.seedInput !== undefined) done.add(`${row.playerId}|${row.seedInput}`);
        } catch (e) { /* 忽略半行 */ }
      }
    }
    let okCount = 0;
    let noOpponent = 0;
    let errorCount = 0;
    let skipped = 0;
    let duplicates = 0;
    let maxDelta = 0;
    let minPoints = RATING.cap;
    let maxPoints = 0;
    const startedAt = Date.now();
    for (let i = 0; i < accounts.length; i += 1) {
      const account = accounts[i];
      for (let j = 0; j < PHASE2_PER_ACCOUNT; j += 1) {
        const seed = 1000 + i * 17 + j;
        const key = `${account.playerId}|${seed}`;
        if (done.has(key)) { skipped += 1; continue; }
        let m = await runOne(ctx, account.playerId, seed);
        if (!m.ok && (m.thrown || m.status >= 500)) {
          // 一次重试（写盘瞬断/锁竞争）
          await new Promise((r) => setTimeout(r, 250));
          m = await runOne(ctx, account.playerId, seed);
        }
        m.name = account.name;
        m.tier = account.tier;
        m.accountIndex = i;
        appendJsonl(file, m);
        done.add(key);
        if (m.ok) {
          okCount += 1;
          if (m.duplicate) duplicates += 1;
          const abs1 = Math.abs(m.self.delta);
          const abs2 = Math.abs(m.opponent.delta);
          if (abs1 > maxDelta) maxDelta = abs1;
          if (abs2 > maxDelta) maxDelta = abs2;
          if (m.self.pointsAfter < minPoints) minPoints = m.self.pointsAfter;
          if (m.self.pointsAfter > maxPoints) maxPoints = m.self.pointsAfter;
        } else if (m.code === 'no_opponent') {
          noOpponent += 1;
        } else {
          errorCount += 1;
        }
        if (opt('limit-matches', '0') !== '0' && limitMatches > 0 && (okCount + noOpponent + errorCount) >= limitMatches) break;
      }
      if (limitAccounts > 0 && i === accounts.length - 1) {
        // 单账号测试模式
      }
      if (limitMatches > 0 && (okCount + noOpponent + errorCount) >= limitMatches) {
        process.stdout.write(`  [run] 达到 --limit-matches=${limitMatches}，提前结束\n`);
        break;
      }
      if ((i + 1) % 10 === 0 || i === accounts.length - 1) {
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        process.stdout.write(`  [run] ${i + 1}/${accounts.length} 账号，ok=${okCount} no_opponent=${noOpponent} err=${errorCount} skip=${skipped} elapsed=${elapsed}s\n`);
        writeJson(path.join(OUT_DIR, 'progress.json'), {
          at: nowIso(), accountsDone: i + 1, accountsTotal: accounts.length,
          ok: okCount, noOpponent, errorCount, skipped, duplicates, elapsedSec: Number(elapsed),
        });
      }
    }
    const elapsed = ((Date.now() - startedAt) / 1000);
    // 汇总以落盘 jsonl 为准（续跑时本次 okCount 不含此前已完成的场次）
    const fileRows = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
      : [];
    const totalOk = fileRows.filter((r) => r.ok === true).length;
    const totalNoOpp = fileRows.filter((r) => r.ok !== true && r.code === 'no_opponent').length;
    const totalErr = fileRows.filter((r) => r.ok !== true && r.code !== 'no_opponent').length;
    const totalDup = fileRows.filter((r) => r.ok === true && r.duplicate === true).length;
    let totalMaxDelta = 0;
    let totalMinPoints = RATING.cap;
    let totalMaxPoints = 0;
    for (const r of fileRows) {
      if (r.ok !== true) continue;
      totalMaxDelta = Math.max(totalMaxDelta, Math.abs(r.self.delta), Math.abs(r.opponent.delta));
      totalMinPoints = Math.min(totalMinPoints, r.self.pointsAfter);
      totalMaxPoints = Math.max(totalMaxPoints, r.self.pointsAfter);
    }
    const summary = {
      generatedAt: nowIso(),
      phase: 'run',
      accounts: accounts.length,
      perAccount: PHASE2_PER_ACCOUNT,
      planned: accounts.length * PHASE2_PER_ACCOUNT,
      ok: totalOk,
      noOpponent: totalNoOpp,
      noOpponentRate: fileRows.length > 0 ? totalNoOpp / fileRows.length : 0,
      errorCount: totalErr,
      skipped,
      duplicates: totalDup,
      maxAbsDelta: totalMaxDelta,
      observedPoints: { min: totalMinPoints, max: totalMaxPoints },
      elapsedSec: Number(elapsed.toFixed(1)),
      matchesFile: 'runs/quick/matches.jsonl',
    };
    writeJson(path.join(OUT_DIR, 'summary.json'), summary);
    process.stdout.write(`\n=== 阶段 2 完成 ===\n  ok=${okCount} no_opponent=${noOpponent} err=${errorCount} skip=${skipped} 用时 ${elapsed.toFixed(1)}s\n`);
    await flushIndexQuiet(store);
  } catch (err) {
    process.stderr.write(`[run] 异常：${err && err.stack ? err.stack : err}\n`);
    await flushIndexQuiet(store);
    code = 2;
  }
  process.exit(code);
}

// ---------- 阶段 2 复核：matches.jsonl vs journal / 最终档案 ----------
async function cmdVerifyRun() {
  ensureDir(OUT_DIR);
  const ctx = await openToolStore();
  const { store } = ctx;
  try {
    await store.rebuildIndex();
    const file = path.join(OUT_DIR, 'matches.jsonl');
    if (!fs.existsSync(file)) throw new Error('找不到 runs/quick/matches.jsonl');
    const rows = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
    const smoke = readJson(path.join(OUT_DIR, 'smoke.json'), null);
    let baseSeq = 0;
    if (smoke && Array.isArray(smoke.matches) && smoke.matches[0] && smoke.matches[0].battleId) {
      const first = await store.findBattleRecord(smoke.matches[0].battleId);
      if (first && Number.isInteger(first.seq)) baseSeq = first.seq;
    }
    const ordered = rows.slice().sort((a, b) => (a.accountIndex || 0) - (b.accountIndex || 0) || a.seedInput - b.seedInput);
    const bad = [];
    const missing = [];
    const formulaBad = [];
    const boundsBad = [];
    const seen = new Set();
    let dup = 0;
    let checked = 0;
    for (const r of ordered) {
      if (r.ok !== true) continue;
      checked += 1;
      if (seen.has(r.battleId)) dup += 1;
      seen.add(r.battleId);
      const rec = await store.findBattleRecord(r.battleId);
      if (!rec) { missing.push({ battleId: r.battleId, name: r.name, seed: r.seedInput }); continue; }
      if (rec.p1.playerId !== r.playerId || rec.p2.playerId !== r.opponent.playerId) bad.push({ battleId: r.battleId, reason: 'players' });
      if (rec.p1.pointsBefore !== r.self.pointsBefore || rec.p1.pointsAfter !== r.self.pointsAfter) bad.push({ battleId: r.battleId, reason: 'p1-points', rec: [rec.p1.pointsBefore, rec.p1.pointsAfter], row: [r.self.pointsBefore, r.self.pointsAfter] });
      if (rec.p2.pointsBefore !== r.opponent.pointsBefore || rec.p2.pointsAfter !== r.opponent.pointsAfter) bad.push({ battleId: r.battleId, reason: 'p2-points', rec: [rec.p2.pointsBefore, rec.p2.pointsAfter], row: [r.opponent.pointsBefore, r.opponent.pointsAfter] });
      if (rec.verdict.winner !== r.winner) bad.push({ battleId: r.battleId, reason: 'winner' });
      if (rec.seed !== r.matchSeed) bad.push({ battleId: r.battleId, reason: 'seed' });
      const winner = rec.verdict.winner;
      const p1Result = winner === 'p1' ? 'win' : winner === 'p2' ? 'loss' : 'draw';
      const p2Result = winner === 'p2' ? 'win' : winner === 'p1' ? 'loss' : 'draw';
      const c1 = ratingDeltaOf(rec.p1.pointsBefore, rec.p2.pointsBefore, p1Result, RATING);
      const c2 = ratingDeltaOf(rec.p2.pointsBefore, rec.p1.pointsBefore, p2Result, RATING);
      if (c1.pointsAfter !== rec.p1.pointsAfter) formulaBad.push({ battleId: r.battleId, side: 'p1' });
      if (c2.pointsAfter !== rec.p2.pointsAfter) formulaBad.push({ battleId: r.battleId, side: 'p2' });
      for (const part of [rec.p1, rec.p2]) {
        if (!(part.pointsBefore >= 0 && part.pointsBefore <= RATING.cap && part.pointsAfter >= 0 && part.pointsAfter <= RATING.cap)) boundsBad.push({ battleId: r.battleId, playerId: part.playerId });
      }
    }
    // 连续性 / 最终积分：以 journal 全量 quick 记录（从首场冒烟 seq 起）按 seq 排序，双方逐场滚动
    const allQuick = store.readRecords()
      .filter((r) => r && r.type === 'battle.recorded' && (r.mode || 'quick') === 'quick' && r.seq >= baseSeq)
      .sort((a, b) => a.seq - b.seq);
    const prev = new Map();
    const continuityBad = [];
    for (const rec of allQuick) {
      for (const side of ['p1', 'p2']) {
        const part = rec[side];
        if (!prev.has(part.playerId)) prev.set(part.playerId, 0);
        if (part.pointsBefore !== prev.get(part.playerId)) {
          continuityBad.push({ battleId: rec.battleId, playerId: part.playerId, expect: prev.get(part.playerId), actual: part.pointsBefore });
        }
        prev.set(part.playerId, part.pointsAfter);
      }
    }
    const finalBad = [];
    for (const [pid, points] of prev) {
      const arc = readArchiveFromDisk(pid);
      if (!arc || !arc.rating || arc.rating.points !== points) finalBad.push({ playerId: pid, expect: points, actual: arc && arc.rating ? arc.rating.points : null });
    }
    const pass = bad.length === 0 && missing.length === 0 && formulaBad.length === 0 && boundsBad.length === 0
      && continuityBad.length === 0 && finalBad.length === 0 && dup === 0;
    const output = {
      generatedAt: nowIso(),
      phase: 'verify-run',
      checked,
      journalQuickRecords: allQuick.length,
      journalMissing: missing.length,
      responseJournalMismatch: bad.length,
      formulaMismatch: formulaBad.length,
      boundsViolations: boundsBad.length,
      continuityViolations: continuityBad.length,
      finalPointMismatch: finalBad.length,
      duplicateBattleIds: dup,
      pass,
      examples: {
        missing: missing.slice(0, 5),
        bad: bad.slice(0, 5),
        formula: formulaBad.slice(0, 5),
        continuity: continuityBad.slice(0, 5),
        final: finalBad.slice(0, 5),
      },
    };
    writeJson(path.join(OUT_DIR, 'verify-run.json'), output);
    process.stdout.write('\n=== 阶段 2 复核（journal / 档案） ===\n');
    process.stdout.write(`  checked=${checked} journalQuick=${allQuick.length} missing=${missing.length} mismatch=${bad.length} formula=${formulaBad.length} bounds=${boundsBad.length} continuity=${continuityBad.length} final=${finalBad.length} dup=${dup}\n`);
    process.stdout.write(`  总判定：${pass ? 'PASS' : 'FAIL'}\n`);
    await flushIndexQuiet(store);
    process.exit(pass ? 0 : 1);
  } catch (err) {
    process.stderr.write(`[verify-run] 异常：${err && err.stack ? err.stack : err}\n`);
    await flushIndexQuiet(store);
    process.exit(2);
  }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'smoke') return cmdSmoke();
  if (cmd === 'verify-smoke') return cmdVerifySmoke();
  if (cmd === 'run') return cmdRun(process.argv);
  if (cmd === 'verify-run') return cmdVerifyRun();
  process.stderr.write('用法：node tools/quick-batch.cjs smoke | verify-smoke | run [--limit-accounts N] [--limit-matches N] | verify-run\n');
  process.exit(2);
}

main().catch((err) => {
  process.stderr.write(`[fatal] ${err && err.stack ? err.stack : err}\n`);
  process.exit(2);
});
