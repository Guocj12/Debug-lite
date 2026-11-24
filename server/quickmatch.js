'use strict';
/* server/quickmatch.js —— 快速对战：匹配 + 非对称 Elo + 双向结算（P7-3 / B32）
 * 契约：docs/interfaces.md §1 `server/quickmatch.js`（`runQuickMatch({playerId,seed})` / `match(points)` /
 *      `settle(record)`）+ §2 `POST /api/v1/quick/run` + §6 事件 `quick.match`(info) / `quick.settle`(info)；
 *      docs/systems/11-account-store.md §8（流程/匹配/公式/双向结算/反刷）；decisions.md D-133/D-136。
 *
 * 🚫 无占位 bot：匹配池**只能**由真实玩家档案构成（服务端 `index` + 快照库），无候选 → `no_opponent`；
 *    服务器**不接受**客户端自选对手（D-136）。调试 bot 只能由 `server/admin.js` 以真实档案注入注册表。
 *
 * 倾斜 Elo（2026-11-23，公式与数值全部来自 `rating-config.json`，本文件零数值字面量）：
 *   E_self = 1 / (1 + 10 ^ ((R_opp - R_self) / scale))
 *   t = clamp((balance - R) / balance, -1, 1)
 *   K_gain(R) = kBase * (1 + slope * t)     K_loss(R) = kBase * (1 - slope * t)
 *   胜 Δ = +round(K_gain * (1 - E))   负 Δ = -round(K_loss * E)   平 Δ = +round(drawFactor * kBase * (0.5 - E))
 *   连胜：胜 streak+1、负/平清零；bonus = min(streak * streakStep, streakMax)
 *   结果 = clamp(R + Δ + bonus, 0, cap)
 *   平衡点 R=balance（K_gain=K_loss=kBase）；低于平衡点赢多输少、高于则输多赢少。
 *   **有意非零和**：Δ_self + Δ_opp ≠ 0（系统存在分数汇，抑制通胀，属设计）。
 *
 * 匹配池（2026-11-24，方案乙）：
 *   ① **积分分桶**（`rating-config.json` 的 `bucketSize`，与 `matchWindow*` 同表同源）：窗口按 100→200→…→600
 *      逐级放大（语义不变），每级只遍历**积分窗口覆盖到的桶**（`store.index.playersInBucketRange`），
 *      不再遍历全量玩家；桶由索引 `upsert` 增量维护（积分变化 = 换桶，不做全量失效）。
 *   ② **有界 LRU**（`service-config.json` 的 `store.poolCacheMax`，默认 2000）：缓存"该候选能否当对手"的
 *      **判定结论**，超限淘汰最久未用；**不持有**整份档案/仓库对象（真实仓库 ~113KB/账号，留在缓存里会撞穿
 *      内存目标）。被抽中的候选在抽中时**当场重新解析**仓库并用同一个对象开打（判定与实例化同源）。
 *   ③ **候选不足才 no_opponent**：同一窗口内逐个抽签 + 逐个验证，直到有人可实例化；全部不可用才升窗，
 *      窗口用尽才 `409 no_opponent` —— 不会出现"明明有候选却 no_opponent"。
 */
const { nullLogger } = require('../shared/log.js');
const { createRng } = require('./core/rng.js');
const crypto = require('node:crypto');
const archiveMod = require('./store/archive.js');
const ledger = require('./store/ledger.js');
const ranked = require('./ranked.js');
const itemsMod = require('./core/items.js');
const { shortDigest } = require('./store/canonical.js');

const SEED_MAX = 0x7fffffff;
const MAX_LIMIT = 100;
/* 分桶粒度兜底（同值来源 = rating-config.json 的 bucketSize；表缺失时才用这里的常量） */
const DEFAULT_BUCKET_SIZE = 100;
/* 对手池判定缓存 LRU 容量兜底（同值来源 = service-config.json 的 store.poolCacheMax） */
const DEFAULT_POOL_CACHE_MAX = 2000;

/* ---------- Elo 原语（纯函数，供测试机器复算） ---------- */

// E_self（§8.3）
function expectedScore(selfPoints, opponentPoints, config) {
  return ledger.expectedScore(selfPoints, opponentPoints, config);
}

// 单方 Δ 与结果积分（§8.3：clamp(R + Δ, 0, cap)）
function ratingDelta(input) {
  return ledger.ratingDelta(input);
}

// 一场的双向结算（非零和：zeroSum 恒 false 属有意设计，D-133）
//   p1Streak/p2Streak = 赛前连胜计数（缺省 0），奖励写进各自 pointsAfter 并随记录落 journal。
function settle(input) {
  const o = input || {};
  return ledger.settleRating({
    p1Points: o.p1Points, p2Points: o.p2Points, winner: o.winner, config: o.config,
    p1Streak: o.p1Streak, p2Streak: o.p2Streak,
  });
}

// 单场 |Δ| 的真实理论上界（§8.5 突变告警的判据；**不是** kBase/2）：
//   加分上界 = K_gain(base) = kBase*(1+slope)（低分玩家赢满积分对手）；
//   扣分上界 = K_loss(cap) = kBase*(1+slope)（满积分玩家输 0 分对手）；
//   2026-11-23：再加连胜奖励封顶 streakMax（bonus 不计入 Elo Δ，但计入 pointsAfter）。
function maxSingleMatchDelta(config) {
  const cfg = (config && config.rating) || config || {};
  const cap = Number.isInteger(cfg.cap) ? cfg.cap : 0;
  const base = Number.isInteger(cfg.base) ? cfg.base : 0;
  return Math.max(ledger.gainFactor(base, cfg), ledger.lossFactor(cap, cfg)) + ledger.maxStreakBonus(cfg);
}

/* ---------- 匹配（§8.2，纯函数） ---------- */

function matchWindowConfig(config) {
  const cfg = config || {};
  return {
    start: Number.isInteger(cfg.matchWindowStart) ? cfg.matchWindowStart : 0,
    step: Number.isInteger(cfg.matchWindowStep) && cfg.matchWindowStep > 0 ? cfg.matchWindowStep : 0,
    max: Number.isInteger(cfg.matchWindowMax) ? cfg.matchWindowMax : 0,
    // D-168：`opponentRecoveryHours` = 软冷却"线性回满"小时数（取代 D-136 的 opponentCooldownHours 硬底线）
    recovery: Number.isInteger(cfg.opponentRecoveryHours) && cfg.opponentRecoveryHours > 0 ? cfg.opponentRecoveryHours : 0,
  };
}

// 候选筛选：|points_opp − points_self| ≤ window 且 非自己/未封禁/在池内/有可用快照（§8.2 步骤 1）
function matchCandidates(pool, selfPoints, window, isEligible) {
  const out = [];
  for (const candidate of pool || []) {
    if (!isEligible(candidate)) continue;
    if (Math.abs((candidate.points || 0) - selfPoints) > window) continue;
    out.push(candidate);
  }
  return out;
}

// D-168 软冷却：**不再有 strict/relaxed 双池、不再有 24h 硬底线**——任何候选都可被抽中，
//   只是"刚打过"的权重低、随时间线性回满。选择实现与排位同源：`ranked.pickByCooldownWeight`。

function findMatch(input) {
  const o = input || {};
  const cfg = matchWindowConfig(o.config);
  const at = Number.isInteger(o.at) ? o.at : 0;
  const rng = o.rng || createRng(Number.isInteger(o.seed) ? o.seed : 1).deriveStream(0, 'quick');
  const maxWindow = cfg.max > cfg.start ? cfg.max : cfg.start;
  for (let window = cfg.start; ; window += cfg.step) {
    const found = matchCandidates(o.pool, o.selfPoints, window, o.isEligible);
    if (found.length > 0) {
      // D-168 软冷却：按"距上次交手时间 / recoveryHours"加权轮盘抽签（同 seed 可复现）；
      //   全员权重为 0（池子极小、都刚打过）时取"最久未打"一组 —— **永不 no_opponent**（除非池空）。
      const pick = ranked.pickByCooldownWeight(found, o.foeArchive, at, cfg.recovery, rng);
      if (pick) {
        return {
          ok: true, window, recoveryHours: cfg.recovery, opponent: pick,
          candidateCount: found.length,
          weight: ranked.cooldownWeightOf(o.foeArchive, pick.playerId, at, cfg.recovery),
        };
      }
    }
    if (window >= maxWindow || cfg.step <= 0) break;
  }
  return { ok: false, window: maxWindow, recoveryHours: cfg.recovery, opponent: null, candidateCount: 0 };
}

/* ---------- 积分分桶（方案乙；纯函数，可单测） ---------- */

// 桶宽：唯一来源 = `rating-config.json` 的 `bucketSize`（缺省/非法时用同值兜底常量）
function bucketSizeOf(config) {
  const cfg = config || {};
  return Number.isInteger(cfg.bucketSize) && cfg.bucketSize > 0 ? cfg.bucketSize : DEFAULT_BUCKET_SIZE;
}

// 分桶扫描器：按窗口递进把"积分窗口覆盖到的桶"并入候选 id 列表。
//   · `index.playersInBucketRange` 返回**全局插入序**（与 `playerIds()` 同序）⇒ 抽签顺序与旧全量遍历一致，
//     同 seed 能抽到同一个对手（分桶只减少遍历量，不改变选择语义）。
//   · index 没有桶 API（测试/探针的最小 fakeStore）→ 退化为一次 `playerIds()` 全量（旧行为）。
//   · 桶是分数区间的**超集**：精确过滤仍由 `matchCandidates` 的 |Δpoints| ≤ window 完成。
function createBucketScan(input) {
  const o = input || {};
  const index = o.index;
  const selfPoints = Number.isFinite(o.selfPoints) ? o.selfPoints : 0;
  const bucketSize = Number.isInteger(o.bucketSize) && o.bucketSize > 0 ? o.bucketSize : DEFAULT_BUCKET_SIZE;
  const bucketed = !!(index && typeof index.playersInBucketRange === 'function');
  let ids = [];
  let fullScanned = false;
  let loBucket = null;
  let hiBucket = null;
  return {
    within(window) {
      if (!bucketed) {
        if (!fullScanned) {
          ids = index && typeof index.playerIds === 'function' ? index.playerIds() : [];
          fullScanned = true;
        }
        return ids;
      }
      const nextLo = Math.floor(Math.max(0, selfPoints - window) / bucketSize);
      const nextHi = Math.floor(Math.max(0, selfPoints + window) / bucketSize);
      if (loBucket === null || nextLo !== loBucket || nextHi !== hiBucket) {
        loBucket = nextLo;
        hiBucket = nextHi;
        ids = index.playersInBucketRange(loBucket, hiBucket);
      }
      return ids;
    },
    stats: () => ({
      bucketSize, bucketed, fullScan: !bucketed,
      buckets: loBucket === null ? 0 : hiBucket - loBucket + 1,
      loPoints: loBucket === null ? null : loBucket * bucketSize,
      hiPoints: hiBucket === null ? null : (hiBucket + 1) * bucketSize - 1,
      scanned: ids.length,
    }),
  };
}

// 索引条目 → 候选（只取匹配/抽签/回带需要的字段；**不含**档案/仓库正文）
function candidateOf(entry, playerId) {
  return {
    playerId,
    publicId: entry.publicId,
    nickname: entry.nickname,
    tier: entry.tier,
    points: entry.points,
    snapshotHash: entry.activeSnapshotHash,
    isBot: !!entry.isBot,
    // 判定缓存的键需要这两个字段（积分变化/档案写盘会换键）
    updatedAt: entry.updatedAt,
    banned: !!entry.banned,
    inPool: entry.inPool !== false,
  };
}

/* ---------- 工厂 ---------- */

/**
 * 装配摘要（2026-11-15）：把一方的出战配置解析成前端可直接画的形状。
 * 为什么需要：客户端只能拿到自己的 `/me/configs`，拿不到对手装备了什么；
 *   而战斗画面要按"角色模板 + 已装插件"画外观与插件叠加层。
 * 只回带**展示所需的最小集合**（模板 id / 品质 / 插件 id+名称+品质），不回带物品数值。
 */
function assemblyOf(loadout, warehouse) {
  if (!loadout) return null;
  const buckets = (warehouse && warehouse.buckets) || {};
  const findItem = (uid) => {
    if (!uid) return null;
    for (const key of Object.keys(buckets)) {
      const arr = buckets[key];
      if (!Array.isArray(arr)) continue;
      const hit = arr.find((x) => x && x.uid === uid);
      if (hit) return hit;
    }
    return null;
  };
  const pluginsOf = (item) => {
    const slots = item && Array.isArray(item.slots) ? item.slots : [];
    const out = [];
    slots.forEach((s) => {
      if (!s || !s.pluginUid) return;
      const p = findItem(s.pluginUid);
      if (!p) return;
      // 2026-11-15：补 `points`（点数消耗）与词条数值，前端画强度分档要用，
      //   此前只能靠 id 的 `_c1/_c2/_c3` 后缀猜。
      // 2026-11-23：词条数值走读取时派生（当前 plugins.json × roll），与面板/仓库同源。
      const resolved = itemsMod.resolvePlugin(p);
      out.push({
        id: p.id || null,
        name: p.name || null,
        quality: p.quality || null,
        slot: p.slot || s.type || null,
        points: typeof p.pointCost === 'number' ? p.pointCost : (Array.isArray(resolved.affixes) ? resolved.affixes.length : null),
        affixes: Array.isArray(resolved.affixes) ? resolved.affixes : [],
      });
    });
    return out;
  };
  const role = loadout.role || null;
  const rolePlugins = pluginsOf(role);
  const skills = (Array.isArray(loadout.skills) ? loadout.skills : []).map((s) => {
    const plugins = pluginsOf(s);
    const ex = plugins.find((p) => p.slot === 'exclusive') || null;
    return {
      templateId: (s && s.templateId) || null,
      quality: (s && s.quality) || null,
      name: (s && s.name) || null,
      exclusiveId: ex ? ex.id : null,
      plugins,
    };
  });
  return {
    role: role ? { templateId: role.templateId || null, quality: role.quality || null, name: role.name || null } : null,
    rolePlugins,
    skills,
  };
}

/**
 * createQuickMatch({ store, logger?, now?, config?, env?, runBattle? })
 *   store 必填（server/store 适配器，已 open）。
 * 返回方法（全部 async，返回 `{status, data}` 或 `{status, code, message, details?}`）：
 *   run({ playerId, seed? })       —— POST /api/v1/quick/run 的业务体（匹配 + 跑一场 + 双向 Elo 结算 + 落盘）
 *   findOpponent({ playerId })     —— 只做匹配（dry-run，不结算；P7-4 可用于预检）
 *   loadLeaderboard(query)         —— GET /api/v1/leaderboard 的数据源（`{scope,limit}`）
 */
function createQuickMatch(options) {
  const opts = options || {};
  const store = opts.store;
  if (!store || typeof store.loadArchive !== 'function' || typeof store.settleBattle !== 'function') {
    throw new TypeError('createQuickMatch 需要已装配的 store 适配器（server/store/index.js createStore/openStore）');
  }
  const log = opts.logger || nullLogger;
  const nowFn = typeof opts.now === 'function' ? opts.now
    : (typeof store.now === 'function' ? store.now : () => Date.now());
  const env = opts.env === undefined ? process.env : opts.env;
  const config = opts.config || store.ratingConfig || {};
  const debugBots = ranked.inspectDebugBots(env);
  // 缺陷 B：仓库镜像解析缝（缺省 = 无镜像）。装配了插件（槽内 pluginUid）的配置**必须**有仓库正文
  //   才能实例化；镜像不在本进程内时按 ranked 的已校验口径退化（见 ranked.syntheticVerifiedWarehouse）。
  const loadWarehouse = typeof opts.loadWarehouse === 'function' ? opts.loadWarehouse : null;

  /* ---------- 对手池判定缓存（2026-11-24 方案乙：有界 LRU，只存判定结论） ----------
   * 历史问题（保留说明，便于理解为什么推翻旧实现）：
   *   旧 `candidatePool()` 每场都遍历**全量玩家**，对每个候选做 loadArchive + loadWarehouse（内含又一次
   *   loadArchive + 快照深拷贝 + getWarehouse 视图 + warehouseResolves）+ sideInstantiable（= buildPlayer
   *   同源证明）—— 实测 ~21ms/人：400 人 8.5s、1000 人 21s，且全程同步 IO + CPU 占住单线程。
   *   旧"上限" POOL_CACHE_MAX=1000 是"扫完若 size>1000 就 clear()" → 超过 1000 人时每场全量重算；
   *   而缓存项里挂着**整份仓库对象**（真实数据 ~113KB/账号，400 人 ≈ 130MB heap）→ 2500 人会撞 1GB 堆。
   *
   * 现在：
   *   ① **分桶**：匹配只遍历积分窗口覆盖的桶（`index.playersInBucketRange`，桶宽 = `bucketSize`），
   *      并**按需判定**：同一窗口内按软冷却权重抽签 → 只对该候选做可用性证明 → 不可用则剔除再抽。
   *      因此单场判定次数与"池里有多少人"无关（典型 1 次），冷启动也不需要先建全量池。
   *   ② **有界 LRU**：容量 = `service-config.json` 的 `store.poolCacheMax`（默认 2000）；Map 插入序即
   *      使用序（命中重插到末尾），超限淘汰**最久未用**并计数（不再整体 clear）。
   *   ③ **只存结论**：`{key, at, ok, skip, degraded, tier, snapshotHash}` ≈ 0.2KB/项；**不持有**档案/仓库。
   *      被抽中的候选在抽中时**当场重新解析**仓库，并把这一个对象直接交给本场对战 ——
   *      "判定用的仓库"与"开打用的仓库"是同一个，不会出现判定/实例化口径漂移。
   *   ④ **失效**：键 = snapshotHash|tier|updatedAt|points|banned|inPool —— 索引侧任何影响判定的事实一变
   *      就换键（换配置→snapshotHash、升段→tier、积分变化→points、封禁/出池→banned/inPool、仓库写盘→
   *      updatedAt）；TTL（默认 30 分钟，`opts.poolCacheTtlMs` 可覆盖）只作兜底；`clearPoolCache()` 供
   *      测试/运维显式清空。
   *   ⑤ **增量**：积分/配置变化由 `index.upsert` 把玩家挪到新桶（`bucketStats().moves` 可观测），
   *      缓存项按键自然失效 —— 不做全量失效。
   */
  const POOL_CACHE_TTL_MS = Number.isInteger(opts.poolCacheTtlMs) && opts.poolCacheTtlMs > 0
    ? opts.poolCacheTtlMs : 30 * 60 * 1000;
  const POOL_CACHE_MAX = (() => {
    const fromStore = store.config && store.config.store ? store.config.store.poolCacheMax : undefined;
    for (const value of [opts.poolCacheMax, fromStore]) {
      if (Number.isInteger(value) && value > 0) return value;
    }
    return DEFAULT_POOL_CACHE_MAX;
  })();
  // 桶宽以**索引**为准（桶索引由 rating-config 的 bucketSize 建立；必须以同一粒度扫描，否则会漏桶）。
  //   索引没有桶 API（最小 fakeStore）时才回退到配置值 / 兜底常量。
  const BUCKET_SIZE = (() => {
    const fromIndex = store.index && typeof store.index.bucketSize === 'function' ? store.index.bucketSize() : null;
    if (Number.isInteger(fromIndex) && fromIndex > 0) return fromIndex;
    return bucketSizeOf(config);
  })();
  const poolCache = new Map(); // playerId → { key, at, ok, skip, degraded, tier, snapshotHash }（Map 序 = LRU 序）
  let poolCacheHits = 0;
  let poolCacheMisses = 0;
  let poolCacheEvictions = 0;

  function poolCacheKeyOf(entry) {
    // 兼容两种形状：索引条目用 `activeSnapshotHash`，候选对象用 `snapshotHash`（`candidateOf`）
    const snapshotHash = entry.activeSnapshotHash === undefined || entry.activeSnapshotHash === null
      ? (entry.snapshotHash === undefined || entry.snapshotHash === null ? '' : entry.snapshotHash)
      : entry.activeSnapshotHash;
    return [
      snapshotHash,
      entry.tier === undefined || entry.tier === null ? '' : entry.tier,
      Number.isInteger(entry.updatedAt) ? entry.updatedAt : 0,
      Number.isInteger(entry.points) ? entry.points : 0,
      entry.banned ? 1 : 0,
      entry.inPool ? 1 : 0,
    ].join('|');
  }

  // 命中即"最近使用"（Map 删除再插入 = O(1) 移到末尾）
  function poolCacheGet(playerId) {
    const entry = poolCache.get(playerId);
    if (!entry) return null;
    poolCache.delete(playerId);
    poolCache.set(playerId, entry);
    return entry;
  }

  // 写入 + 有界淘汰（超限淘汰最久未用，不再 `clear()`）
  function poolCacheSet(playerId, entry) {
    if (poolCache.has(playerId)) poolCache.delete(playerId);
    poolCache.set(playerId, entry);
    while (poolCache.size > POOL_CACHE_MAX) {
      const oldest = poolCache.keys().next().value;
      poolCache.delete(oldest);
      poolCacheEvictions += 1;
    }
  }

  function clearPoolCache() {
    poolCache.clear();
    poolCacheHits = 0;
    poolCacheMisses = 0;
    poolCacheEvictions = 0;
  }

  function indexSizeOf() {
    const index = store.index;
    try {
      if (index && typeof index.size === 'function') return index.size();
      if (index && typeof index.playerIds === 'function') return index.playerIds().length;
    } catch (err) { /* 索引不可用时只影响日志里的池大小 */ }
    return 0;
  }

  function bucketStatsOf() {
    const index = store.index;
    try {
      if (index && typeof index.bucketStats === 'function') return index.bucketStats();
    } catch (err) { /* 同上 */ }
    return { bucketSize: BUCKET_SIZE, buckets: 0, players: indexSizeOf(), maxPerBucket: 0, builds: 0, moves: 0 };
  }

  async function warehouseFor(playerId, archive, active, loadout) {
    if (!ranked.needsWarehouse(loadout)) return { warehouse: null, degraded: false };
    const real = loadWarehouse ? await loadWarehouse(playerId) : null;
    if (real) return { warehouse: real, degraded: false };
    if (ranked.isWarehouseVerified(archive, active)) {
      const synthetic = ranked.syntheticVerifiedWarehouse(loadout);
      if (synthetic) return { warehouse: synthetic, degraded: true };
    }
    return { warehouse: null, degraded: false };
  }

  /* 判定单个候选：能否作为对手（快照正文 + 仓库正文 + 可实例化证明，D1-residual 与实例化同源）。
   * 返回 { ok, warehouse, degraded, snapshot, skip }；`warehouse` 只在本场有效，**不进缓存**。
   * 缓存命中"可用"结论时跳过 buildPlayer 证明（键已含 snapshotHash/tier/updatedAt/points），
   * 但仓库正文仍当场解析（开打要用同一个对象）。 */
  async function judgeCandidate(candidate, judgeCtx) {
    const ctx = judgeCtx || {};
    const at = Number.isInteger(ctx.at) ? ctx.at : nowFn();
    const skipped = ctx.skipped || {};
    const playerId = candidate.playerId;
    const key = poolCacheKeyOf(candidate);
    const cached = poolCacheGet(playerId);
    const fresh = !!cached && cached.key === key && at - cached.at < POOL_CACHE_TTL_MS;
    if (fresh) poolCacheHits += 1;
    else poolCacheMisses += 1;
    if (fresh && !cached.ok) {
      const skip = cached.skip || 'unusable';
      if (skipped[skip] !== undefined) skipped[skip] += 1;
      return { ok: false, skip, cached: true };
    }
    const reject = (skip, extra) => {
      poolCacheSet(playerId, {
        key, at, ok: false, skip, degraded: false, tier: candidate.tier, snapshotHash: candidate.snapshotHash,
      });
      if (skipped[skip] !== undefined) skipped[skip] += 1;
      return Object.assign({ ok: false, skip, cached: false }, extra || {});
    };
    // ① 快照正文（内容寻址；每次按索引现值取，不复用旧正文）
    const snapshot = await ranked.loadSnapshotOf(store, candidate.snapshotHash);
    if (!ranked.isUsableSnapshot(snapshot)) return reject('unusable');
    // ② 仓库正文：带装配引用才需要（无引用者不受影响）
    let warehouse = null;
    let degraded = false;
    if (ranked.needsWarehouse(snapshot[ranked.RAW_SNAPSHOT_FIELD])) {
      const foeArchive = await store.loadArchive(playerId);
      const active = foeArchive ? archiveMod.activeSlot(foeArchive) : null;
      const w = await warehouseFor(playerId, foeArchive, active, snapshot[ranked.RAW_SNAPSHOT_FIELD]);
      if (!w.warehouse) return reject('noWarehouse');
      warehouse = w.warehouse;
      degraded = w.degraded === true;
      if (degraded && skipped.degraded !== undefined) skipped.degraded += 1;
      // ③ 与实例化同源的可用性证明（含"镜像存在但不覆盖引用"的残余态）；缓存已证过则跳过重证
      if (!(fresh && cached.ok)) {
        const usable = ranked.sideInstantiable(snapshot[ranked.RAW_SNAPSHOT_FIELD], warehouse, candidate.tier);
        if (!usable.ok) {
          log.warn('store', 'store.snapshot.missing', '候选对手快照无法实例化（抽池阶段已排除，不再拖到对局时 409）', {
            playerId: ctx.selfId || null, opponentPlayerId: playerId, code: 'not_instantiable', reason: 'pool_availability',
            errors: usable.errors.slice(0, 3),
          });
          return reject('notInstantiable');
        }
      }
    }
    poolCacheSet(playerId, {
      key, at, ok: true, degraded, tier: candidate.tier, snapshotHash: candidate.snapshotHash,
    });
    return { ok: true, warehouse, degraded, snapshot, cached: fresh };
  }

  // 窗口内的候选（索引级过滤）：未封禁 + 在池内 + |Δpoints| ≤ window + 非自己；顺序 = 全局插入序
  function candidatesInWindow(scan, window, selfId, selfPoints, skipIds, skipped) {
    const out = [];
    const index = store.index;
    for (const playerId of scan.within(window)) {
      if (playerId === selfId) continue;
      if (skipIds && skipIds.has(playerId)) continue;
      const entry = index.get(playerId);
      if (!entry) continue;
      if (entry.banned) { skipped.banned += 1; continue; }
      if (!entry.inPool) { skipped.outOfPool += 1; continue; }
      if (Math.abs((entry.points || 0) - selfPoints) > window) continue;
      out.push(candidateOf(entry, playerId));
    }
    return out;
  }

  /* 分桶匹配（主路径）：窗口 100→200→…→600 逐级放大（语义不变），每级只在"窗口覆盖的桶"里抽签，
   * 抽中即判定；全部不可用才升窗，窗口用尽才 no_opponent。 */
  async function matchInBuckets(input) {
    const o = input || {};
    const cfg = matchWindowConfig(config);
    const at = Number.isInteger(o.at) ? o.at : nowFn();
    const rng = o.rng || createRng(Number.isInteger(o.seed) ? o.seed : 1).deriveStream(0, 'quick');
    const maxWindow = cfg.max > cfg.start ? cfg.max : cfg.start;
    const selfPoints = Number.isFinite(o.selfPoints) ? o.selfPoints : 0;
    const scan = createBucketScan({ index: store.index, selfPoints, bucketSize: BUCKET_SIZE });
    const skipped = { unusable: 0, banned: 0, outOfPool: 0, noWarehouse: 0, degraded: 0, notInstantiable: 0, gone: 0 };
    const dead = new Set(); // 本场已判定不可用的候选（不跨窗口重复判定）
    const hitsBefore = poolCacheHits;
    const missesBefore = poolCacheMisses;
    let candidateCount = 0;
    for (let window = cfg.start; ; window += cfg.step) {
      const candidates = candidatesInWindow(scan, window, o.selfId, selfPoints, dead, skipped);
      candidateCount = candidates.length;
      const remaining = candidates.slice();
      while (remaining.length > 0) {
        // D-168 软冷却：按"距上次交手时间 / recoveryHours"加权轮盘抽签（同 seed 可复现）；
        //   全员权重为 0（池子极小、都刚打过）时取"最久未打"一组 —— 永不 no_opponent（除非池空）。
        const pick = ranked.pickByCooldownWeight(remaining, o.foeArchive, at, cfg.recovery, rng);
        if (!pick) break;
        const verdict = await judgeCandidate(pick, { at, skipped, selfId: o.selfId });
        if (verdict.ok) {
          return {
            ok: true,
            window,
            recoveryHours: cfg.recovery,
            opponent: Object.assign({}, pick, {
              warehouse: verdict.warehouse,
              degraded: verdict.degraded === true,
              snapshot: verdict.snapshot || null,
            }),
            candidateCount,
            weight: ranked.cooldownWeightOf(o.foeArchive, pick.playerId, at, cfg.recovery),
            skipped,
            cache: { hits: poolCacheHits - hitsBefore, misses: poolCacheMisses - missesBefore },
            scan: scan.stats(),
          };
        }
        dead.add(pick.playerId);
        const idx = remaining.indexOf(pick);
        if (idx >= 0) remaining.splice(idx, 1);
      }
      if (window >= maxWindow || cfg.step <= 0) break;
    }
    return {
      ok: false,
      window: maxWindow,
      recoveryHours: cfg.recovery,
      opponent: null,
      candidateCount,
      weight: 0,
      skipped,
      cache: { hits: poolCacheHits - hitsBefore, misses: poolCacheMisses - missesBefore },
      scan: scan.stats(),
    };
  }

  /* 诊断/运维用：一次性把**当前全量**玩家判定一遍（旧 `candidatePool` 的返回形状保持不变）。
   * ⚠️ 不在匹配路径上：线上匹配走 `matchInBuckets`（按窗口 + 按需判定）；本方法只给探针/排查用，
   *   5000 人时是分钟级，别在请求路径里调。 */
  async function candidatePool(selfId) {
    const ids = typeof store.index.playerIds === 'function' ? store.index.playerIds() : [];
    const pool = [];
    const skipped = { unusable: 0, banned: 0, outOfPool: 0, noWarehouse: 0, degraded: 0, notInstantiable: 0, gone: 0 };
    const at = nowFn();
    const hitsBefore = poolCacheHits;
    const missesBefore = poolCacheMisses;
    for (const playerId of ids) {
      if (playerId === selfId) continue;
      const entry = store.index.get(playerId);
      if (!entry) continue;
      if (entry.banned) { skipped.banned += 1; continue; }
      if (!entry.inPool) { skipped.outOfPool += 1; continue; }
      const candidate = candidateOf(entry, playerId);
      const verdict = await judgeCandidate(candidate, { at, skipped, selfId });
      if (!verdict.ok) continue;
      pool.push(Object.assign({}, candidate, { warehouse: verdict.warehouse, degraded: verdict.degraded === true }));
    }
    return {
      pool,
      skipped,
      poolSize: ids.length,
      cache: { hits: poolCacheHits - hitsBefore, misses: poolCacheMisses - missesBefore },
      scan: { bucketed: typeof store.index.playersInBucketRange === 'function', fullScan: true },
    };
  }

  async function requireArchive(playerId) {
    if (typeof playerId !== 'string' || playerId === '') return { error: { status: 400, code: 'bad_request', message: '需要 playerId（鉴权中间件注入，P7-4）' } };
    const archive = await store.loadArchive(playerId);
    if (!archive) return { error: { status: 404, code: 'store_not_found', message: `档案 ${playerId} 不存在` } };
    if (archive.flags && archive.flags.banned) return { error: { status: 403, code: 'banned', message: '账号已被封禁' } };
    const active = archiveMod.activeSlot(archive);
    if (!active || !active.snapshot || !active.snapshot.hash) {
      return { error: { status: 409, code: 'no_active_config', message: '出战配置缺失/快照缺失（不变量破损）' } };
    }
    const snapshot = await ranked.loadSnapshotOf(store, active.snapshot.hash);
    if (!ranked.isUsableSnapshot(snapshot)) {
      return { error: { status: 409, code: 'no_active_config', message: `出战快照正文缺失/不一致 ${active.snapshot.hash}（不变量破损）` } };
    }
    // 缺陷 B：装配引用 + 无仓库正文（且未校验过）→ 如实 409 loadout_invalid（details 含 missing_warehouse），
    //   而不是拖到 buildPlayer 后变成含混的 409 no_opponent。已校验者走退化路径仍可对局。
    const w = await warehouseFor(playerId, archive, active, snapshot[ranked.RAW_SNAPSHOT_FIELD]);
    if (!w.warehouse && ranked.needsWarehouse(snapshot[ranked.RAW_SNAPSHOT_FIELD])) {
      return {
        error: {
          status: 409,
          code: 'loadout_invalid',
          message: '出战快照不合法（装配引用需要仓库镜像）',
          details: [{
            where: 'warehouse', path: 'warehouse', code: 'missing_warehouse',
            message: '出战配置含装配引用，需要 warehouse 校验引用完整性（T-PB-9）',
          }],
        },
      };
    }
    // D1-residual：自身侧也要**证明可实例化**（与实例化同源）——镜像存在但不覆盖引用时，
    //   早失败（可解释的 409 loadout_invalid + 逐条明细），而不是匹配成功后才 409 no_opponent。
    if (ranked.needsWarehouse(snapshot[ranked.RAW_SNAPSHOT_FIELD])) {
      const usable = ranked.sideInstantiable(snapshot[ranked.RAW_SNAPSHOT_FIELD], w.warehouse, archive.progress.tier);
      if (!usable.ok) {
        return {
          error: {
            status: 409,
            code: 'loadout_invalid',
            message: '出战快照不合法（引用无法解析：仓库镜像不可用/不完整）',
            details: usable.errors,
          },
        };
      }
    }
    if (w.degraded) {
      log.warn('store', 'store.snapshot.missing',
        '出战配置含装配引用但仓库镜像不在本进程内（已校验过 → 基准面板退化对局，插件词条不生效）', {
          playerId, reason: 'warehouse_mirror_degraded', snapshotHash: active.snapshot.hash,
        });
    }
    return { archive, active, snapshot, warehouse: w.warehouse, warehouseDegraded: w.degraded };
  }

  async function findOpponent(input) {
    const o = input || {};
    const mine = await requireArchive(o.playerId);
    if (mine.error) return mine.error;
    const seed = o.seed === undefined || o.seed === null ? crypto.randomInt(1, SEED_MAX) : o.seed;
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1 || seed > SEED_MAX) {
      return { status: 400, code: 'bad_seed', message: `非法 seed ${seed}` };
    }
    const at = Number.isInteger(o.at) ? o.at : nowFn();
    // 方案乙：分桶 + 按需判定（不再先建全量池）。同 seed 同窗口 → 与旧实现抽到同一对手。
    const found = await matchInBuckets({
      selfId: o.playerId,
      selfPoints: mine.archive.rating.points,
      foeArchive: mine.archive,
      at,
      rng: createRng(seed).deriveStream(0, 'quick'),
    });
    const poolInfo = {
      poolSize: indexSizeOf(),
      skipped: found.skipped,
      cache: found.cache,
      scan: found.scan,
    };
    if (!found.ok) {
      log.info('ranked', 'quick.match', `无候选对手（窗口用尽 ≤ ${config.matchWindowMax}，池=${poolInfo.poolSize}）`, {
        playerId: o.playerId, points: mine.archive.rating.points, poolSize: poolInfo.poolSize,
        candidates: found.candidateCount, skipped: found.skipped, window: found.window, result: 'no_opponent',
        scan: found.scan,
      });
      return { status: 409, code: 'no_opponent', message: '匹配不到对手（候选不足/窗口用尽；本轮不注入 bot）' };
    }
    return { mine, seed, at, found, poolInfo };
  }

  // POST /api/v1/quick/run 的业务体
  async function run(input) {
    const o = input || {};
    const matched = await findOpponent(o);
    if (matched.status !== undefined) return matched;
    const { mine, seed, at, found, poolInfo } = matched;
    // 方案乙：抽中时已当场解析过快照正文，这里复用同一份（缺失时才回读）
    const foeSnapshot = found.opponent.snapshot
      ? found.opponent.snapshot
      : await ranked.loadSnapshotOf(store, found.opponent.snapshotHash);
    // 1) 战斗种子：优先用注入 battleSeed（测试/重放接缝），否则由匹配种子派生 → **确定性**（同 seed 同结果）
    const matchSeed = o.battleSeed === undefined || o.battleSeed === null
      ? createRng(seed).deriveStream(0, 'quick').int(1, 0x7fffffff)
      : o.battleSeed;
    const r = typeof opts.runBattle === 'function'
      ? opts.runBattle({
        p1: mine.snapshot.loadout, p2: foeSnapshot.loadout, tier: mine.archive.progress.tier, seed: matchSeed,
        // 2026-11-23：基地按各自档案段位取（对手段位来自排行榜索引 entry.tier）
        tierP1: mine.archive.progress.tier, tierP2: found.opponent.tier || mine.archive.progress.tier,
        warehouse: mine.warehouse === undefined ? null : mine.warehouse,
        p1Warehouse: mine.warehouse === undefined ? null : mine.warehouse,
        p2Warehouse: found.opponent.warehouse === undefined ? null : found.opponent.warehouse,
      })
      : ranked.battleOne(
        mine.snapshot.loadout, foeSnapshot.loadout,
        { p1: mine.warehouse, p2: found.opponent.warehouse },
        mine.archive.progress.tier, matchSeed,
        { p1: mine.archive.progress.tier, p2: found.opponent.tier || mine.archive.progress.tier },
      );
    if (r.invalid) {
      // D1-residual：抽池已用 `ranked.sideInstantiable` 排除不可实例化候选 → 此处**不应**再发生；
      //   真发生即口径再次漂移：保持对外错误码 `no_opponent`（契约兼容，interfaces §2/e2e 依赖）但
      //   回带 `details`（逐条 buildPanel 原因）+ 记 warn，使失败可解释、不再"含混"。
      log.warn('store', 'store.snapshot.missing', '对手/我方快照无法实例化 → 本场 invalid（不记账）', {
        playerId: o.playerId, opponentPlayerId: found.opponent.playerId, code: 'snapshot_invalid',
        reason: 'instantiation_diverged',
        errors: r.errors === undefined ? null : r.errors.slice(0, 3),
      });
      return {
        status: 409,
        code: 'no_opponent',
        message: '抽到的对手快照无法实例化（本场不成立）',
        details: (r.errors || []).slice(0, 5).map((e) => ({
          path: e.path === undefined ? e.where : e.path, where: e.where === undefined ? e.path : e.where,
          code: e.code, message: e.message, side: 'p1',
        })),
      };
    }
    const winner = r.winner === 'p1' ? 'p1' : r.winner === 'p2' ? 'p2' : 'draw';
    // 结算前取值：settleBattle 会按模式规整 pointsAfter/tierAfter，故先取一份供记录构造及公式复算使用
    const selfPointsBefore = mine.archive.rating.points;
    const opponentPointsBefore = found.opponent.points;
    // 2026-11-23：连胜奖励需要**双方赛前连胜**。自己来自已加载档案；对手档案在匹配池里只有索引项，
    //   这里补一次读取（store 有 LRU，离线跑批另有 memo），缺失/老档案按 0 处理。
    const foeArchive = await store.loadArchive(found.opponent.playerId);
    const selfStreakBefore = Number.isInteger(mine.archive.rating.streak) ? Math.max(0, mine.archive.rating.streak) : 0;
    const opponentStreakBefore = foeArchive && foeArchive.rating && Number.isInteger(foeArchive.rating.streak)
      ? Math.max(0, foeArchive.rating.streak) : 0;
    const elo = settle({
      p1Points: selfPointsBefore, p2Points: opponentPointsBefore, winner, config,
      p1Streak: selfStreakBefore, p2Streak: opponentStreakBefore,
    });
    // 幂等（D-134/§9.1）：同一场（同 seed + 同双方快照）→ 同 battleId，journal 内容寻址。
    // 已存在的记录**不重新构造**（否则重放写入的 pointsBefore 会取自当前档案而非原始值，破坏 journal 逐字节可复现），
    // 响应里的 Δ 一律取 **档案落盘值之差**（重复结算时为 0）。
    const battleId = ledger.battleIdOf({
      batchId: null, matchIndex: null, seed: matchSeed,
      p1SnapshotHash: mine.active.snapshot.hash, p2SnapshotHash: found.opponent.snapshotHash,
    });
    const existing = typeof store.findBattleRecord === 'function' ? await store.findBattleRecord(battleId) : null;
    // D-176：**战斗掉落的包**（只有主动匹配的对战掉落；防守方不掉）。
    //   计划由 matchSeed 派生 → 同一场（同 seed + 同双方快照 → 同 battleId）**始终得到同一批包**；
    //   幂等重放（existing）时照常回带，但**不重复发放**（掉落记录另由 grantId 环兜底，见 D-177）。
    const dropRng = createRng(matchSeed).deriveStream(1, 'quickdrop');
    const dropSpecs = itemsMod.rollBattlePackages(dropRng, {
      tier: mine.archive.progress.tier, result: winner === 'p1' ? 'win' : winner === 'p2' ? 'loss' : 'draw',
    });
    const drops = dropSpecs.map((spec, i) => itemsMod.generatePackage({
      ...spec,
      // uid 内容寻址：(playerId, battleId, 序号) → 跨重启稳定、天然免撞号、重放逐值一致
      uid: `pkg_${shortDigest([o.playerId, battleId, i].join('|'), 16)}`,
    }));
    if (!existing) {
      await store.settleBattle({
        type: 'battle.recorded',
        battleId,
        mode: 'quick',
        seed: matchSeed,
        at,
        p1: {
          playerId: o.playerId, publicId: mine.archive.publicId,
          nickname: mine.archive.nickname || null, role: 'attacker',
          snapshotHash: mine.active.snapshot.hash, configHash: mine.active.snapshot.configHash,
          pointsBefore: selfPointsBefore, pointsAfter: elo.p1.pointsAfter,
          // 2026-11-23：连胜状态随记录落 journal（重放可按 clamp(pointsBefore+Δ+bonus) 逐值复原）
          streakBefore: elo.p1.streakBefore, streakAfter: elo.p1.streakAfter, streakBonus: elo.p1.streakBonus,
          result: elo.p1.result, tierBefore: mine.archive.progress.tier, tierAfter: mine.archive.progress.tier,
        },
        p2: {
          playerId: found.opponent.playerId, publicId: found.opponent.publicId,
          nickname: (foeArchive && foeArchive.nickname) || found.opponent.nickname || null, role: 'defender',
          snapshotHash: found.opponent.snapshotHash, configHash: foeSnapshot.configHash,
          pointsBefore: opponentPointsBefore, pointsAfter: elo.p2.pointsAfter,
          streakBefore: elo.p2.streakBefore, streakAfter: elo.p2.streakAfter, streakBonus: elo.p2.streakBonus,
          result: elo.p2.result, tierBefore: found.opponent.tier, tierAfter: found.opponent.tier,
        },
        verdict: { winner, reason: null, ticks: r.ticks },
        versions: { engine: store.versions.engine, data: store.versions.data },
      });
      // D-176/D-177：发放掉落（**同一 if(!existing) 块内** → 幂等重放不重复发放）。
      //   grantId 内容寻址到 (playerId, battleId) → 即便并发导致本块被执行两次，archive 的 grantIds 环
      //   仍判定"已应用" → 不会重复入仓（响应/journal 可能多一条同内容记录，可审计、无副作用）。
      if (drops.length > 0) {
        try {
          const granted = await store.grantPackages({
            playerId: o.playerId, packages: drops, source: 'quick', battleId,
            grantId: ledger.packageGrantIdOf({ playerId: o.playerId, battleId, source: 'quick' }),
          });
          for (let i = 0; i < granted.packages.length && i < drops.length; i += 1) {
            drops[i] = granted.packages[i]; // 落档后 uid（若被重映射）→ "响应 = journal = 档案"
          }
          log.info('ranked', 'quick.droppackage', `战斗掉落 ${drops.length} 个包（${drops.map((d) => `${d.packageKind}·${d.quality}·${d.qualityPercent}%`).join(' / ')}）`, {
            playerId: o.playerId, battleId, count: drops.length,
            packages: drops.map((d) => ({ uid: d.uid, packageKind: d.packageKind, quality: d.quality, qualityPercent: d.qualityPercent })),
          });
        } catch (err) {
          // 掉落失败**不回滚对局**（战绩已落盘）：如实记 error，响应 drops 置空（仓库真源可复核）
          log.error('store', 'store.error', `战斗掉落发放失败（对局已结算，不掉包）：${err && err.message ? err.message : err}`, {
            playerId: o.playerId, battleId, count: drops.length, code: (err && err.code) || null,
          });
          drops.length = 0;
        }
      }
    }
    // 结算后再读双方档案：bot 的 rating 被冻结（§7.6），取**实际落盘值**回带，响应不得与档案不一致
    const peek = typeof store.peekNow === 'function' ? store.peekNow : nowFn;
    const selfAfter = await store.loadArchive(o.playerId);
    const opponentAfter = await store.loadArchive(found.opponent.playerId);
    const selfPointsAfter = selfAfter ? selfAfter.rating.points : elo.p1.pointsAfter;
    const opponentPointsAfter = opponentAfter ? opponentAfter.rating.points : elo.p2.pointsAfter;
    // Δ = 档案落盘值之差（重复结算时为 0）；首次结算时应与公式值一致（测试另有独立复算断言）
    const selfDelta = selfPointsAfter - selfPointsBefore;
    const opponentDelta = opponentPointsAfter - opponentPointsBefore;
    // 分数突变告警（§8.5：只记 warn，不阻断）——判据 = 单场真实理论上界（加分 ≤ kBase、扣分 ≤ kMax，P1-3）
    const maxDelta = maxSingleMatchDelta(config);
    if (Math.abs(selfDelta) > maxDelta || Math.abs(opponentDelta) > maxDelta) {
      log.warn('store', 'store.abuse.suspect', `积分突变超出单场理论上限（Δ1=${selfDelta} Δ2=${opponentDelta}）`, {
        playerId: o.playerId, opponentPlayerId: found.opponent.playerId, battleId,
        deltaP1: selfDelta, deltaP2: opponentDelta,
      });
    }
    log.info('ranked', 'quick.match', `快速对战匹配成功（窗口 ${found.window}，软冷却权重 ${Math.round((found.weight || 0) * 100)}%）`, {
      playerId: o.playerId, opponentPublicId: found.opponent.publicId, opponents: found.candidateCount,
      poolSize: poolInfo.poolSize, skipped: poolInfo.skipped, window: found.window,
      recoveryHours: found.recoveryHours, weight: found.weight, debug: debugBots.enabled,
      /* 抽池观测（方案乙）：scan 显示本次覆盖的桶区间/扫描人数，poolCache 显示判定复用情况 */
      poolCache: poolInfo.cache, scan: poolInfo.scan, at: peek(),
    });
    log.info('ranked', 'quick.settle',
      `quick 结算 ${winner}：${selfPointsBefore}→${selfPointsAfter}（${selfDelta >= 0 ? '+' : ''}${selfDelta}） vs ${opponentPointsBefore}→${opponentPointsAfter}（${opponentDelta >= 0 ? '+' : ''}${opponentDelta}）`,
      {
        battleId, winner, ticks: r.ticks, seed: matchSeed,
        p1: { playerId: o.playerId, pointsBefore: selfPointsBefore, pointsAfter: selfPointsAfter, delta: selfDelta },
        p2: {
          playerId: found.opponent.playerId, pointsBefore: opponentPointsBefore,
          pointsAfter: opponentPointsAfter, delta: opponentDelta, isBot: found.opponent.isBot,
        },
        zeroSum: selfDelta + opponentDelta === 0, nonZeroSumByDesign: true, duplicate: !!existing,
      });
    return {
      status: 200,
      data: {
        battleId,
        seed: matchSeed,
        winner, // D-169：统一绝对口径 p1/p2/draw（原为请求者视角 win/loss/draw）
        ticks: r.ticks,
        window: found.window,
        // D-168：`relaxed` 随 strict/relaxed 双池废止；改回带软冷却信息（权重与回满小时数）
        opponentWeight: found.weight,
        recoveryHours: found.recoveryHours,
        zeroSum: selfDelta + opponentDelta === 0,
        self: {
          playerId: o.playerId,
          // 2026-11-23：本人昵称随响应回带（此前只能在结算页再取一次 /me；缺了就会退化成 publicId）
          publicId: mine.archive.publicId || null,
          nickname: mine.archive.nickname || null,
          pointsBefore: selfPointsBefore,
          pointsAfter: selfPointsAfter,
          delta: selfDelta,
          winProbability: elo.p1.expected,
        },
        opponent: {
          playerId: found.opponent.playerId,
          publicId: found.opponent.publicId,
          nickname: found.opponent.nickname,
          tier: found.opponent.tier,
          isBot: found.opponent.isBot,
          pointsBefore: opponentPointsBefore,
          pointsAfter: opponentPointsAfter,
          delta: opponentDelta,
        },
        replayId: battleId,
        // 2026-11-15：双方装配摘要（前端画外观/插件叠加层要用；对手装配此前客户端拿不到）
        assembly: {
          p1: assemblyOf(mine.snapshot.loadout, mine.warehouse),
          p2: assemblyOf(foeSnapshot.loadout, found.opponent.warehouse),
        },
        // D-176：本场掉落的包（**字段恒在**：无掉落时为 `[]`，前端契约 FC-1 依赖"字段必定可解析"）。
        //   幂等重放时同一场得到同一批（由 matchSeed 确定性派生），但不重复发放。
        drops,
        // D-167：**内联全量战斗过程**（画面数据 + 双方 aiTrace；不含引擎日志 events）。
        //   幂等重放（同 seed + 同双方快照 → 已存在记录）时 `r` 仍是本次真实执行结果，故帧照常回带。
        frames: Array.isArray(r.frames) ? r.frames : null,
        duplicate: !!existing,
      },
    };
  }

  // GET /api/v1/leaderboard（§8.6 + D-171）
  //   · 积分榜（缺省 `order=points`）：points 降序 → peakPoints 降序 → updatedAt 升序
  //   · **段位榜**（`order=arrival`，D-171）：tier 由高到低 → 同段位 **tierUpdatedAt 升序**（先到者在前）
  //   · 分页：`offset`（≥0）+ `limit`（1..100）；响应回带 `total`/`hasMore`/`self`
  //   · `self` = 调用者在本榜本 scope 的名次（**可选** Bearer 才有；不含 playerId）
  async function loadLeaderboard(query) {
    const q = query || {};
    const limit = q.limit === undefined || q.limit === null ? 50 : q.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return { status: 400, code: 'bad_request', message: `limit 必须是 1..${MAX_LIMIT} 的整数` };
    }
    const offset = q.offset === undefined || q.offset === null ? 0 : q.offset;
    if (!Number.isInteger(offset) || offset < 0) {
      return { status: 400, code: 'bad_request', message: 'offset 必须是非负整数' };
    }
    const order = q.order === undefined || q.order === null || q.order === '' ? 'points' : String(q.order);
    if (order !== 'points' && order !== 'arrival') {
      return { status: 400, code: 'bad_request', message: 'order 必须是 points|arrival（points=积分榜；arrival=段位榜）' };
    }
    try {
      const page = store.index.board({
        scope: q.scope, order, offset, limit,
        playerId: typeof q.playerId === 'string' && q.playerId !== '' ? q.playerId : null,
      });
      return {
        status: 200,
        data: {
          scope: q.scope === undefined || q.scope === null || q.scope === '' ? 'global' : String(q.scope),
          order, offset, limit,
          total: page.total, hasMore: page.hasMore, rows: page.rows, self: page.self,
        },
      };
    } catch (err) {
      if (err && err.code === 'bad_scope') return { status: 400, code: 'bad_scope', message: err.message };
      throw err;
    }
  }

  /* ---------- 起服预热（2026-11-24，方案乙重写） ----------
   * 旧实现是"把全量候选逐一判定一遍填缓存"（400 人 10.9~14.6s，且是同步 IO/CPU，进程刚起那段时间
   *   整段占住单线程）。方案乙改成**按需判定**后这条路不再需要：单场匹配只判定抽中的那一两个候选
   *   （典型 ~1 次，20ms 级），冷启动不再有"第一场吃 10 秒"的悬崖。
   * 现在预热只做一件便宜的事：把**积分分桶索引**建好（纯内存 O(n)，无 IO），并输出池规模/桶分布，
   *   便于运维在启动日志里确认"池按积分分好了"。不匹配、不判定、不结算、不写盘。
   * 失败只记 warn（不影响正常匹配：首场仍会按需建桶）。 */
  let warmPoolRunning = false;
  async function warmPoolCache() {
    if (warmPoolRunning) return { skipped: 'running' };
    warmPoolRunning = true;
    const t0 = nowFn();
    try {
      const buckets = bucketStatsOf();
      const elapsedMs = nowFn() - t0;
      log.info('ranked', 'quick.pool.warm',
        `对手池分桶索引就绪（${elapsedMs}ms，${buckets.players} 玩家 / ${buckets.buckets} 桶，桶宽 ${buckets.bucketSize}，最大桶 ${buckets.maxPerBucket} 人）`,
        { poolSize: buckets.players, buckets, poolCacheMax: POOL_CACHE_MAX, elapsedMs });
      return { poolSize: buckets.players, cache: { hits: 0, misses: 0 }, buckets, elapsedMs };
    } catch (err) {
      log.warn('store', 'store.error',
        `对手池分桶索引预热失败（不影响正常匹配，首场会按需建桶）：${err && err.message ? err.message : err}`, {});
      return { error: err && err.message ? err.message : String(err) };
    } finally {
      warmPoolRunning = false;
    }
  }

  // 对结算后的"增量"做说明：`settleBattle` 写档案 → `index.upsert` 把双方挪到新积分桶
  //   （`bucketStats().moves` 可观测），缓存项按键（points/updatedAt）自然失效 —— 无需全量失效。
  return {
    store, config, run, findOpponent, loadLeaderboard, candidatePool,
    /* 方案乙：抽池（分桶 + 有界 LRU + 按需判定）。
       clear = 显式失效（测试/运维）；stats = 容量/命中/淘汰观测；warm = 起服后建分桶索引；bucket = 桶分布。 */
    clearPoolCache,
    poolCacheStats: () => ({
      size: poolCache.size, max: POOL_CACHE_MAX, hits: poolCacheHits, misses: poolCacheMisses,
      evictions: poolCacheEvictions, ttlMs: POOL_CACHE_TTL_MS,
    }),
    warmPoolCache,
    bucketStats: bucketStatsOf,
    bucketSize: BUCKET_SIZE,
    matchInBuckets,
  };
}

let defaultInstance = null;

// 进程级默认实例（惰性；CLI/HTTP 接线用）。未显式装配 store 时抛错 —— 不隐式创建数据目录。
function defaultQuickMatch(options) {
  if (!defaultInstance) defaultInstance = createQuickMatch(options);
  return defaultInstance;
}

module.exports = {
  createQuickMatch,
  assemblyOf,
  defaultQuickMatch,
  // 纯函数（测试机器复算 + P7-4 复用）
  expectedScore,
  ratingDelta,
  settle,
  findMatch,
  matchCandidates,
  matchWindowConfig,
  maxSingleMatchDelta,
  // 方案乙（分桶 + 按需判定）的纯函数/工厂：供测试与性能探针直接复用
  bucketSizeOf,
  createBucketScan,
  candidateOf,
  // 对外便捷入口：等价于 `const qm = createQuickMatch({store}); await qm.run({playerId, seed})`
  runQuickMatch: (options, input) => createQuickMatch(options).run(input),
  MAX_LIMIT,
  SEED_MAX,
  DEFAULT_BUCKET_SIZE,
  DEFAULT_POOL_CACHE_MAX,
};
