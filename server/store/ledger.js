'use strict';
/* server/store/ledger.js —— 积分/排位记账的存储原语（D-133 倾斜 Elo、D-132 攻守差异、D-135 回放引用）
 * 权威：docs/systems/11-account-store.md §8.3（公式与性质）、§8.4（双向结算/bot 例外）、§7.3（攻守差异）、
 *      §9.1（battleId 内容寻址）、§6.2（battle.recorded 记录格式）
 * 定位：本模块是**纯函数 + 记录构造器**；真正的落盘由 adapter 的 settleBattle()（append journal → apply 双方档案）
 *       完成。后续 B31/B32 的 ranked.js/quickmatch.js 只负责抽人与跑引擎，记账统一走这里，保证 json/sqlite 可替换。
 *
 * 积分公式（2026-11-23 改造，所有系数来自 rating-config.json；本文件不写任何公式数值字面量）：
 *   t      = clamp((balance - R) / balance, -1, 1)
 *   K_gain = kBase * (1 + slope * t)
 *   K_loss = kBase * (1 - slope * t)
 *   胜 Δ   = +round(K_gain * (1 - E));   负 Δ = -round(K_loss * E);   平 Δ 语义不变
 *   连胜   streakAfter = 胜 ? streakBefore + 1 : 0（平局/失败清零）
 *          bonus = min(streakAfter * streakStep, streakMax)
 *   结果   = clamp(R + Δ + bonus, 0, cap)
 *
 * 性质：R = balance 时 K_gain = K_loss = kBase（平衡点，同分对手一胜一负净变化 0）；
 *   R < balance 赢多输少，R > balance 输多赢少。三个特殊点（kBase=32, slope=0.5）：
 *   R=0 → K_gain 48 / K_loss 16；R=balance → 32 / 32；R=cap → 16 / 48。
 * 为什么不再需要 kMin/kMax：K_gain 的取值区间恰为 [kBase*(1-slope), kBase*(1+slope)]（R 从 cap 到 0），
 *   K_loss 为其镜像；上下界由 balance/slope 唯一决定，独立硬编码的 kMin/kMax 已被删除（D-133 修订）。
 */
const { StoreError } = require('./errors.js');
const { deepClone, shortDigest } = require('./canonical.js');
const { RECORD_VERSION, TIERS, isTier, nextTier } = require('./archive.js');
const { DEFAULT_RATING_CONFIG } = require('./config.js');

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

// rounding: "half_up"（§8.3；负数按绝对值四舍五入后回符号）
function roundHalfUp(value) {
  const abs = Math.abs(value);
  const rounded = Math.floor(abs + 0.5);
  return value < 0 ? -rounded : rounded;
}

function roundBy(value, rounding) {
  return rounding === 'half_up' || rounding === undefined ? roundHalfUp(value) : Math.round(value);
}

function ratingConfigOf(config) {
  return (config && config.rating) || config || {};
}

// 配置取值：缺省回落到 config.js 的 DEFAULT_RATING_CONFIG（**数值单一来源仍是 rating-config.json**；
//   这里只是给纯函数单测/旧调用方一个同值兜底，公式里不出现任何字面量）。
function cfgNum(cfg, key) {
  const value = cfg[key];
  return value === undefined ? DEFAULT_RATING_CONFIG[key] : value;
}

// E_self = 1 / (1 + 10 ^ ((R_opp - R_self) / scale))（§8.3）
function expectedScore(selfPoints, opponentPoints, config) {
  const cfg = ratingConfigOf(config);
  const scale = cfgNum(cfg, 'scale');
  return 1 / (1 + Math.pow(10, (opponentPoints - selfPoints) / scale));
}

// t = clamp((balance - R) / balance, -1, 1)：R 低于平衡点为正（赢多输少），高于平衡点为负（输多赢少）
function tiltOf(points, config) {
  const cfg = ratingConfigOf(config);
  const balance = cfgNum(cfg, 'balance');
  return clamp((balance - points) / balance, -1, 1);
}

// K_gain(R) = kBase * (1 + slope * t)（R=0 最大、R=cap 最小）
function gainFactor(points, config) {
  const cfg = ratingConfigOf(config);
  return cfgNum(cfg, 'kBase') * (1 + cfgNum(cfg, 'slope') * tiltOf(points, cfg));
}

// K_loss(R) = kBase * (1 - slope * t)（R=0 最小、R=cap 最大）
function lossFactor(points, config) {
  const cfg = ratingConfigOf(config);
  return cfgNum(cfg, 'kBase') * (1 - cfgNum(cfg, 'slope') * tiltOf(points, cfg));
}

// 连胜计数：非负整数；缺失/非法按 0（"读档时若缺失按 0 处理"）
function streakOf(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

// 本场结算后的连胜：胜利 +1，失败/平局清零
function nextStreakOf(streakBefore, result) {
  return result === 'win' ? streakOf(streakBefore) + 1 : 0;
}

// 连胜奖励：第 1 场 streakStep、第 2 场 2×streakStep …… 封顶 streakMax
function streakBonusOf(streakAfter, config) {
  const cfg = ratingConfigOf(config);
  return Math.min(streakOf(streakAfter) * cfgNum(cfg, 'streakStep'), cfgNum(cfg, 'streakMax'));
}

// 单场最大连胜奖励（积分突变告警上界用：kBase 极值 + 此值）
function maxStreakBonus(config) {
  return cfgNum(ratingConfigOf(config), 'streakMax');
}

// 单方 Δ（胜/负/平）+ 连胜奖励；结果为 clamp(R + Δ + bonus, 0, cap)（§8.3）
//   返回的 `delta` 仍是**纯 Elo Δ**（不含 bonus），`streakBonus` 单列 —— journal 写入后可按
//   `clamp(pointsBefore + eloDelta + streakBonus, 0, cap)` 逐值复算。
function ratingDelta(input) {
  const o = input || {};
  const cfg = ratingConfigOf(o.config);
  const cap = cfgNum(cfg, 'cap');
  const drawFactor = cfgNum(cfg, 'drawFactor');
  const rounding = cfg.rounding || 'half_up';
  const points = Number.isInteger(o.points) ? o.points : 0;
  const opponentPoints = Number.isInteger(o.opponentPoints) ? o.opponentPoints : 0;
  const streakBefore = streakOf(o.streak);
  const expected = expectedScore(points, opponentPoints, cfg);
  let delta;
  let k;
  let streakAfter;
  if (o.result === 'win') {
    k = gainFactor(points, cfg);
    delta = roundBy(k * (1 - expected), rounding);
    streakAfter = streakBefore + 1;
  } else if (o.result === 'loss') {
    k = lossFactor(points, cfg);
    delta = -roundBy(k * expected, rounding);
    streakAfter = 0;
  } else {
    k = cfgNum(cfg, 'kBase');
    delta = roundBy(drawFactor * k * (0.5 - expected), rounding);
    streakAfter = 0; // 平局不产生连胜，并把连胜清零
  }
  const streakBonus = streakBonusOf(streakAfter, cfg);
  return {
    delta: delta === 0 ? 0 : delta,
    expected,
    k,
    streakBefore,
    streakAfter,
    streakBonus,
    pointsAfter: clamp(points + delta + streakBonus, 0, cap),
  };
}

// 一场快速对战的双向结算（非零和，D-133：Δ_self + Δ_opp ≠ 0 属有意设计）
//   p1Streak/p2Streak = 赛前连胜计数（缺省 0）；双方各自带 bonus 落进 pointsAfter。
function settleRating(input) {
  const o = input || {};
  const winner = o.winner === 'p1' || o.winner === 'p2' ? o.winner : 'draw';
  const p1Result = winner === 'p1' ? 'win' : winner === 'p2' ? 'loss' : 'draw';
  const p2Result = winner === 'p2' ? 'win' : winner === 'p1' ? 'loss' : 'draw';
  const p1 = {
    result: p1Result,
    ...ratingDelta({
      points: o.p1Points, opponentPoints: o.p2Points, result: p1Result,
      streak: o.p1Streak, config: o.config,
    }),
  };
  const p2 = {
    result: p2Result,
    ...ratingDelta({
      points: o.p2Points, opponentPoints: o.p1Points, result: p2Result,
      streak: o.p2Streak, config: o.config,
    }),
  };
  return {
    winner,
    p1: { pointsBefore: o.p1Points, ...p1 },
    p2: { pointsBefore: o.p2Points, ...p2 },
    zeroSum: p1.delta + p2.delta === 0,
  };
}

// 段位晋升（D-122：批次 10 场、胜 > 6 晋升；最高段位不晋升）
function promoteAfterBatch(input) {
  const o = input || {};
  const cfg = ratingConfigOf(o.config);
  const threshold = cfg.promoteWins === undefined ? 6 : cfg.promoteWins;
  const tier = isTier(o.tier) ? o.tier : 'common';
  const wins = Number.isInteger(o.wins) ? o.wins : 0;
  const promoted = wins > threshold && nextTier(tier) !== null;
  return { promoted, tierBefore: tier, tierAfter: promoted ? nextTier(tier) : tier, wins, threshold };
}

// battleId = 'b_' + sha256(batchId|matchIndex|seed|p1.snapshotHash|p2.snapshotHash)[0..16]（§9.1，天然幂等）
function battleIdOf(input) {
  const o = input || {};
  const key = [o.batchId === undefined || o.batchId === null ? '' : o.batchId,
    o.matchIndex === undefined || o.matchIndex === null ? '' : o.matchIndex,
    o.seed === undefined || o.seed === null ? '' : o.seed,
    o.p1SnapshotHash || '', o.p2SnapshotHash || ''].join('|');
  return `b_${shortDigest(key, 16)}`;
}

function sideOf(input, defaultSide) {
  const o = input || {};
  const out = {
    playerId: o.playerId,
    publicId: o.publicId === undefined ? null : o.publicId,
    // 2026-11-23：昵称随 journal 记录落盘（战绩/防守/回放的展示名，publicId 字段语义不变）
    nickname: o.nickname === undefined ? null : o.nickname,
    side: o.side || defaultSide,
    role: o.role === 'defender' ? 'defender' : 'attacker',
    snapshotHash: o.snapshotHash === undefined ? null : o.snapshotHash,
    configHash: o.configHash === undefined ? null : o.configHash,
    pointsBefore: Number.isInteger(o.pointsBefore) ? o.pointsBefore : 0,
    pointsAfter: Number.isInteger(o.pointsAfter) ? o.pointsAfter : (Number.isInteger(o.pointsBefore) ? o.pointsBefore : 0),
    result: o.result === 'win' || o.result === 'loss' ? o.result : 'draw',
    tierBefore: isTier(o.tierBefore) ? o.tierBefore : 'common',
    tierAfter: isTier(o.tierAfter) ? o.tierAfter : (isTier(o.tierBefore) ? o.tierBefore : 'common'),
  };
  return out;
}

// battle.recorded 记录构造（§6.2；seq/at/v 由 journal 补；不含帧 —— D-135）
function buildBattleRecord(input) {
  const o = input || {};
  if (!o.p1 || !o.p1.playerId || !o.p2 || !o.p2.playerId) {
    throw new StoreError('bad_request', 'battle.recorded 需要双方 playerId');
  }
  const mode = o.mode === 'ranked' ? 'ranked' : 'quick';
  const p1 = sideOf({ side: 'p1', ...o.p1 }, 'p1');
  const p2 = sideOf({ side: 'p2', ...o.p2 }, 'p2');
  const verdict = {
    winner: o.verdict && (o.verdict.winner === 'p1' || o.verdict.winner === 'p2') ? o.verdict.winner : 'draw',
    reason: o.verdict && o.verdict.reason ? o.verdict.reason : null,
    ticks: o.verdict && Number.isInteger(o.verdict.ticks) ? o.verdict.ticks : null,
  };
  const versions = {
    engine: (o.versions && o.versions.engine) || '0.0.0',
    data: (o.versions && o.versions.data) || 'unknown',
    configHashP1: p1.configHash,
    configHashP2: p2.configHash,
  };
  return {
    type: 'battle.recorded',
    v: RECORD_VERSION,
    at: Number.isInteger(o.at) ? o.at : undefined,
    battleId: o.battleId || battleIdOf({
      batchId: o.batchId, matchIndex: o.matchIndex, seed: o.seed,
      p1SnapshotHash: p1.snapshotHash, p2SnapshotHash: p2.snapshotHash,
    }),
    mode,
    batchId: o.batchId === undefined ? null : o.batchId,
    matchIndex: o.matchIndex === undefined ? null : o.matchIndex,
    seed: Number.isInteger(o.seed) ? o.seed : null,
    p1,
    p2,
    verdict,
    versions,
    replay: o.replay === undefined
      ? { from: '1', to: verdict.ticks === null ? null : String(verdict.ticks), phase: 'idle' }
      : deepClone(o.replay),
  };
}

// 单玩家记录构造器（§6.2 表：账号/昵称/池/配置/排位/bot）
function buildAccountRecord(input) {
  const o = input || {};
  return {
    type: 'account.created', v: RECORD_VERSION, at: o.at,
    playerId: o.playerId, publicId: o.publicId, nickname: o.nickname,
    auth: deepClone(o.auth), createdAt: o.createdAt === undefined ? o.at : o.createdAt,
    tier: isTier(o.tier) ? o.tier : undefined,
    points: Number.isInteger(o.points) ? o.points : undefined,
    flags: o.flags ? deepClone(o.flags) : undefined,
    slot: o.slot ? deepClone(o.slot) : undefined,
    // D-159：注册即发 starter（服务端权威仓库 + 多槽 + 库内默认 AI）
    warehouse: o.warehouse ? deepClone(o.warehouse) : undefined,
    slots: Array.isArray(o.slots) ? deepClone(o.slots) : undefined,
    aiLibrary: Array.isArray(o.aiLibrary) ? deepClone(o.aiLibrary) : undefined,
  };
}

// D-159：开箱批次的幂等键（服务端**独占**随机性：seed 由服务端生成，客户端不传 →
//   grantId 天然唯一；仍内容寻址以便"同一条记录重复出现在 journal/检查点"时可判定）
function boxGrantIdOf(input) {
  const o = input || {};
  return `bx_${shortDigest([o.playerId || '', o.seed === undefined || o.seed === null ? '' : o.seed,
    o.tier || '', o.times === undefined || o.times === null ? '' : o.times].join('|'), 16)}`;
}

// box.opened：items 为本次开出的物品正文（有界：times ≤ 100、每桶上限 500）
function buildBoxRecord(input) {
  const o = input || {};
  const items = Array.isArray(o.items) ? deepClone(o.items) : [];
  const seed = Number.isInteger(o.seed) ? o.seed : null;
  return {
    type: 'box.opened', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    grantId: o.grantId || boxGrantIdOf({ playerId: o.playerId, seed, tier: o.tier, times: o.times }),
    seed, tier: o.tier === undefined ? null : o.tier,
    times: Number.isInteger(o.times) ? o.times : items.length,
    items,
  };
}

// D-176：战斗掉落的**幂等键** —— 内容寻址到 (playerId, battleId, source)，与 battleId 一样可重算：
//   同一场战斗重复调用（并发/重放）得到**同一个 grantId** → archive 的 grantIds 环判定"已应用" → 不重复发放。
//   这是"不能只靠 quickmatch 的 existing 判据"的兜底（见 docs/decisions.md D-177）。
function packageGrantIdOf(input) {
  const o = input || {};
  return `pk_${shortDigest([o.playerId || '', o.battleId || '', o.source || 'quick', o.index === undefined ? '' : o.index].join('|'), 16)}`;
}

// D-177：开包的幂等键 —— 内容寻址到 (playerId, 被消耗的包 uid 列表, seed)
function packageOpenGrantIdOf(input) {
  const o = input || {};
  const uids = Array.isArray(o.consume) ? o.consume.slice().sort() : [];
  return `po_${shortDigest([o.playerId || '', uids.join(','), o.seed === undefined || o.seed === null ? '' : o.seed].join('|'), 16)}`;
}

// D-176：package.granted —— 战斗掉落发放（packages 为包正文，有界：单场 ≤2 个）
function buildPackageGrantRecord(input) {
  const o = input || {};
  const packages = Array.isArray(o.packages) ? deepClone(o.packages) : [];
  return {
    type: 'package.granted', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    grantId: o.grantId || packageGrantIdOf({ playerId: o.playerId, battleId: o.battleId, source: o.source, index: o.index }),
    source: o.source === undefined ? 'quick' : o.source,
    battleId: o.battleId === undefined ? null : o.battleId,
    packages,
  };
}

// D-187：分解的幂等键 —— 内容寻址到 (playerId, **排序后**的 uid 集合)。
//   排序是承重的：`{uids:['b','a']}` 与 `{uids:['a','b']}` 必须是**同一个**操作（否则重放会二次删除）。
function dismantleGrantIdOf(input) {
  const o = input || {};
  const uids = Array.isArray(o.uids) ? o.uids.slice().sort() : [];
  return `dm_${shortDigest([o.playerId || '', uids.join(',')].join('|'), 16)}`;
}

// D-187：warehouse.dismantled —— 分解（删除仓库物品）。**无产出**（用户 2026-10-05 裁定：先只删除）。
//   记录只带 uid 列表（**不带物品正文**）：真源是"删掉这些 uid"，重放时找不到的 uid 只记 warn。
function buildDismantleRecord(input) {
  const o = input || {};
  const uids = Array.isArray(o.uids) ? o.uids.slice().sort() : [];
  return {
    type: 'warehouse.dismantled', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    dismantleId: o.dismantleId || dismantleGrantIdOf({ playerId: o.playerId, uids }),
    uids,
  };
}

// D-186：config.viewed —— 「主界面当前显示哪份配置」（**不是出战**，不触发完整性校验）。
function buildConfigViewedRecord(input) {
  const o = input || {};
  return {
    type: 'config.viewed', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    slotId: o.slotId,
  };
}

// D-177：package.opened —— 开包（consume = 被消耗的包 uid；items = 产出物品正文）
function buildPackageOpenRecord(input) {
  const o = input || {};
  const items = Array.isArray(o.items) ? deepClone(o.items) : [];
  const consume = Array.isArray(o.consume) ? o.consume.slice() : [];
  return {
    type: 'package.opened', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    grantId: o.grantId || packageOpenGrantIdOf({ playerId: o.playerId, consume, seed: o.seed }),
    seed: Number.isInteger(o.seed) ? o.seed : null,
    consume,
    items,
  };
}

// D-159：装配/拆卸（增量记录：只记"哪个物品的第几个槽装了哪个插件"）
function buildWarehouseRecord(input) {
  const o = input || {};
  return {
    type: o.op === 'disassemble' ? 'warehouse.disassemble' : 'warehouse.assemble',
    v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    targetUid: o.targetUid,
    slotIndex: Number.isInteger(o.slotIndex) ? o.slotIndex : 0,
    pluginUid: o.op === 'disassemble' ? null : (o.pluginUid === undefined ? null : o.pluginUid),
  };
}

// D-161：AI 库增删（program 正文随记录携带，有界：单条 AI 程序体积受 ast 校验上限约束）
// D-172：新增编辑保存（op:'update'）——`aiId` 不变、**部分更新**（只写显式给出的字段）、可带 `status`（草稿/正式）
function buildAiRecord(input) {
  const o = input || {};
  if (o.op === 'delete') {
    return { type: 'ai.deleted', v: RECORD_VERSION, at: o.at, playerId: o.playerId, aiId: o.aiId };
  }
  if (o.op === 'update') {
    const rec = { type: 'ai.updated', v: RECORD_VERSION, at: o.at, playerId: o.playerId, aiId: o.aiId };
    if (o.name !== undefined) rec.name = o.name;
    if (o.program !== undefined) rec.program = deepClone(o.program);
    if (o.status !== undefined) rec.status = o.status === 'draft' ? 'draft' : 'ready';
    // D-178：积木蓝图（玩家层源）+ 高亮映射 + 编译器版本（与 program 同进同出，保证回放/行为冻结）
    if (o.blueprint !== undefined) rec.blueprint = deepClone(o.blueprint);
    if (o.traceMap !== undefined) rec.traceMap = deepClone(o.traceMap);
    if (o.compilerVersion !== undefined) rec.compilerVersion = o.compilerVersion;
    return rec;
  }
  return {
    type: 'ai.created', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    aiId: o.aiId, name: o.name === undefined ? null : o.name, program: deepClone(o.program),
    status: o.status === 'draft' ? 'draft' : 'ready',
    blueprint: o.blueprint === undefined ? null : deepClone(o.blueprint),
    traceMap: o.traceMap === undefined ? null : deepClone(o.traceMap),
    compilerVersion: o.compilerVersion === undefined ? null : o.compilerVersion,
  };
}

function buildBotRecord(input) {
  const o = input || {};
  return {
    type: 'admin.bot.injected', v: RECORD_VERSION, at: o.at,
    playerId: o.playerId, publicId: o.publicId,
    nickname: o.nickname === undefined ? `bot:${o.botKey || (o.publicId || o.playerId)}` : o.nickname,
    botKey: o.botKey === undefined ? null : o.botKey,
    tier: isTier(o.tier) ? o.tier : 'common',
    points: Number.isInteger(o.points) ? o.points : 0,
    createdAt: o.createdAt === undefined ? o.at : o.createdAt,
    flags: { isBot: true, ...(o.flags || {}) },
    slot: o.slot ? deepClone(o.slot) : undefined,
  };
}

function buildPasswordRecord(input) {
  const o = input || {};
  return { type: 'account.password.changed', v: RECORD_VERSION, at: o.at, playerId: o.playerId, auth: deepClone(o.auth) };
}

function buildBanRecord(input) {
  const o = input || {};
  return {
    type: o.banned === false ? 'account.unbanned' : 'account.banned',
    v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    reason: o.reason === undefined ? null : o.reason,
  };
}

function buildNicknameRecord(input) {
  const o = input || {};
  return { type: 'player.nickname.changed', v: RECORD_VERSION, at: o.at, playerId: o.playerId, nickname: o.nickname };
}

function buildPoolRecord(input) {
  const o = input || {};
  return { type: 'player.pool.changed', v: RECORD_VERSION, at: o.at, playerId: o.playerId, inPool: o.inPool !== false };
}

// 墓碑记录（P7-3 追加，D-134 一致）：删除档案必须可重放 —— 只删文件会在"journal 全量重放"时复活账号，
//   故删除走 journal：append(player.removed) → apply（删档案文件 + 摘索引）；重放遇到墓碑不再重建。
function buildRemovedRecord(input) {
  const o = input || {};
  return {
    type: 'player.removed', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    reason: o.reason === undefined ? null : o.reason,
  };
}

// D-170：管理员直接改账号（段位/积分/入池）——写 journal 留痕（可重放、可审计），只写显式给出的字段。
function buildAccountPatchRecord(input) {
  const o = input || {};
  const rec = { type: 'account.patched', v: RECORD_VERSION, at: o.at, playerId: o.playerId };
  if (typeof o.tier === 'string') rec.tier = o.tier;
  if (Number.isInteger(o.points)) rec.points = o.points;
  // 2026-11-23：显式重置历史峰值与连胜（**仅供离线重置脚本/运维**；管理员 HTTP 接口不传这两个字段，
  //   因此"峰值只升不降"的既有语义对常规改档仍然成立）。两者都写 journal → 可重放。
  if (Number.isInteger(o.peakPoints)) rec.peakPoints = o.peakPoints;
  if (Number.isInteger(o.streak)) rec.streak = o.streak;
  if (typeof o.inPool === 'boolean') rec.inPool = o.inPool;
  // 2026-11-21：档案标记位（如 `{aiPlayer:true}`，AI 号不限量装备）——只合并显式给出的键
  if (o.flags && typeof o.flags === 'object' && !Array.isArray(o.flags)) rec.flags = deepClone(o.flags);
  if (o.reason !== undefined) rec.reason = o.reason === null ? null : String(o.reason);
  return rec;
}

function buildConfigRecord(input) {
  const o = input || {};
  return {
    type: 'player.config.saved', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    slotId: o.slotId, name: o.name === undefined ? undefined : o.name,
    snapshotHash: o.snapshotHash, configHash: o.configHash,
    create: o.create === true, activate: o.activate === true, deleted: o.deleted === true,
    isDefault: o.isDefault === true, warehouseVerified: o.warehouseVerified === true,
    versions: o.versions ? deepClone(o.versions) : undefined,
    // D-160：非出战槽允许不完整 —— 无快照时把 loadout 正文随记录携带（空/半成品配置，体积有界）
    loadout: o.loadout === undefined ? undefined : deepClone(o.loadout),
  };
}

function buildBatchRecord(input) {
  const o = input || {};
  return {
    type: 'ranked.batch', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    batchId: o.batchId, tier: isTier(o.tier) ? o.tier : 'common',
    seed: Number.isInteger(o.seed) ? o.seed : null,
    opponentCount: Number.isInteger(o.opponentCount) ? o.opponentCount : 0,
    // P1 缺口 3 配套：批次内 invalid 场数（不进 journal 的 battle.recorded）。
    // 不进 journal 就无法在"回放既有批次"时复原 → 落记录，使重发响应与首次逐值一致。
    // D-168：`relaxed` 随 strict/relaxed 双池废止（不再写入；旧记录里的该字段被读取方忽略）。
    invalids: Number.isInteger(o.invalids) ? o.invalids : 0,
  };
}

function buildPromoteRecord(input) {
  const o = input || {};
  return {
    type: 'ranked.promoted', v: RECORD_VERSION, at: o.at, playerId: o.playerId,
    batchId: o.batchId === undefined ? null : o.batchId,
    tierBefore: isTier(o.tierBefore) ? o.tierBefore : 'common',
    tierAfter: isTier(o.tierAfter) ? o.tierAfter : 'common',
  };
}

module.exports = {
  TIERS,
  clamp,
  roundHalfUp,
  roundBy,
  expectedScore,
  tiltOf,
  gainFactor,
  lossFactor,
  streakOf,
  nextStreakOf,
  streakBonusOf,
  maxStreakBonus,
  ratingDelta,
  settleRating,
  promoteAfterBatch,
  battleIdOf,
  buildAccountRecord,
  buildBotRecord,
  boxGrantIdOf,
  buildBoxRecord,
  packageGrantIdOf,
  packageOpenGrantIdOf,
  dismantleGrantIdOf,
  buildDismantleRecord,
  buildConfigViewedRecord,
  buildPackageGrantRecord,
  buildPackageOpenRecord,
  buildWarehouseRecord,
  buildAiRecord,
  buildPasswordRecord,
  buildBanRecord,
  buildNicknameRecord,
  buildPoolRecord,
  buildRemovedRecord,
  buildAccountPatchRecord,
  buildConfigRecord,
  buildBatchRecord,
  buildPromoteRecord,
  buildBattleRecord,
};
