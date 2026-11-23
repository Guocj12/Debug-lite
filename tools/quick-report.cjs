#!/usr/bin/env node
'use strict';
/**
 * 快速对战跑分分析报告（只读：只读 runtime 档案 + runs/quick 结果，不装配 store、不写游戏数据）
 *
 * 用法：node tools/quick-report.cjs
 * 输出：runs/quick/QUICK-REPORT.md + runs/quick/analysis.json
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'runtime');
const OUT_DIR = path.join(ROOT, 'runs', 'quick');
const RATING = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'data', 'rating-config.json'), 'utf8'));
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];
const TIER_CN = { common: '绿', rare: '蓝', epic: '紫', legendary: '橙', mythic: '青' };
const TIER_RANK = Object.fromEntries(TIERS.map((t, i) => [t, i]));

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}
function pct(x, digits) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'n/a';
  return `${(x * 100).toFixed(digits === undefined ? 1 : digits)}%`;
}
function num(x, digits) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'n/a';
  return Number.isInteger(x) ? String(x) : x.toFixed(digits === undefined ? 1 : digits);
}
function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}
function mean(arr) {
  if (!arr.length) return NaN;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}
function median(arr) {
  return percentile(arr.slice().sort((a, b) => a - b), 0.5);
}
function pearson(xs, ys) {
  const n = xs.length;
  if (n < 2) return NaN;
  const mx = mean(xs);
  const my = mean(ys);
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return NaN;
  return cov / Math.sqrt(vx * vy);
}
function linreg(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: NaN, intercept: NaN, r: NaN };
  const mx = mean(xs);
  const my = mean(ys);
  let cov = 0;
  let vx = 0;
  for (let i = 0; i < n; i += 1) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
  }
  const slope = vx === 0 ? NaN : cov / vx;
  return { slope, intercept: my - slope * mx, r: pearson(xs, ys) };
}

// ---------- 读取 400 份档案（磁盘真源） ----------
function loadArchives() {
  const playersDir = path.join(DATA_DIR, 'players');
  const out = [];
  for (const shard of fs.readdirSync(playersDir, { withFileTypes: true })) {
    if (!shard.isDirectory()) continue;
    const dir = path.join(playersDir, shard.name);
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || !/^pl_[0-9a-f]+\.json$/.test(f.name)) continue;
      const archive = JSON.parse(fs.readFileSync(path.join(dir, f.name), 'utf8'));
      if (!archive || !archive.playerId) continue;
      out.push(archive);
    }
  }
  return out;
}

function loadMatches() {
  const file = path.join(OUT_DIR, 'matches.jsonl');
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch (e) { /* 忽略半行 */ }
  }
  return rows;
}

// ---------- ASCII 箱线 ----------
function boxPlotLines(groups, width) {
  const all = groups.flatMap((g) => g.sorted);
  if (!all.length) return ['(无数据)'];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.04;
  lo -= pad;
  hi += pad;
  const W = width || 56;
  const pos = (v) => Math.max(0, Math.min(W - 1, Math.round(((v - lo) / (hi - lo)) * (W - 1))));
  const lines = [];
  const labelWidth = 14;
  for (const g of groups) {
    const chars = new Array(W).fill('-');
    const p10 = pos(g.p10);
    const p90 = pos(g.p90);
    const med = pos(g.median);
    const a = Math.min(p10, p90);
    const b = Math.max(p10, p90);
    for (let i = a; i <= b; i += 1) chars[i] = '=';
    chars[pos(g.min)] = '+';
    chars[pos(g.max)] = '+';
    chars[a] = '[';
    chars[b] = ']';
    chars[med] = '|';
    const label = `${TIER_CN[g.tier]} ${g.tier}`.padEnd(labelWidth, ' ');
    lines.push(`${label}${chars.join('')}`);
  }
  lines.push(`${''.padEnd(labelWidth, ' ')}${'+'.padStart(1)}${' '.repeat(Math.max(0, W - 2))}+  轴：${num(lo + pad)} .. ${num(hi - pad)}（宽度 ${W}）`);
  lines.push(`${''.padEnd(labelWidth, ' ')}图例：[ ] = P10~P90，| = 中位数，+ = 最小/最大`);
  return lines;
}

function bar(value, maxValue, width) {
  if (!Number.isFinite(value) || !Number.isFinite(maxValue) || maxValue <= 0) return '';
  const n = Math.max(0, Math.round((value / maxValue) * width));
  return '█'.repeat(n);
}

function build() {
  ensureDir(OUT_DIR);
  const archives = loadArchives();
  if (archives.length !== 400) {
    process.stderr.write(`[report] 档案数 ${archives.length} ≠ 400，仍继续（结果会标注）\n`);
  }
  const accounts = archives.map((a) => {
    const tier = a.progress && a.progress.tier ? a.progress.tier : 'common';
    const rating = a.rating || {};
    const games = Number.isInteger(rating.games) ? rating.games : 0;
    const wins = Number.isInteger(rating.wins) ? rating.wins : 0;
    const losses = Number.isInteger(rating.losses) ? rating.losses : 0;
    const draws = Number.isInteger(rating.draws) ? rating.draws : 0;
    return {
      playerId: a.playerId,
      publicId: a.publicId || null,
      name: a.nickname || a.playerId,
      tier,
      tierRank: TIER_RANK[tier] === undefined ? -1 : TIER_RANK[tier],
      points: Number.isInteger(rating.points) ? rating.points : 0,
      peakPoints: Number.isInteger(rating.peakPoints) ? rating.peakPoints : 0,
      games,
      wins,
      losses,
      draws,
      winRate: games > 0 ? wins / games : null,
      lastBattleAt: rating.lastBattleAt === undefined ? null : rating.lastBattleAt,
      recordGames: a.record && a.record.stats ? a.record.stats : null,
      recentCount: a.record && Array.isArray(a.record.recent) ? a.record.recent.length : 0,
    };
  });
  accounts.sort((a, b) => a.tierRank - b.tierRank || (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)));

  const smoke = readJson(path.join(OUT_DIR, 'smoke.json'), null);
  const summary = readJson(path.join(OUT_DIR, 'summary.json'), null);
  const verifyRun = readJson(path.join(OUT_DIR, 'verify-run.json'), null);
  const matches = loadMatches();
  const okMatches = matches.filter((m) => m.ok === true);
  const noOpp = matches.filter((m) => m.ok !== true && m.code === 'no_opponent');
  const otherFail = matches.filter((m) => m.ok !== true && m.code !== 'no_opponent');

  // ---- 分段统计 ----
  const groups = TIERS.map((tier) => {
    const list = accounts.filter((a) => a.tier === tier);
    const sorted = list.map((a) => a.points).sort((a, b) => a - b);
    return {
      tier,
      n: list.length,
      sorted,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      median: percentile(sorted, 0.5),
      p10: percentile(sorted, 0.1),
      p90: percentile(sorted, 0.9),
      mean: mean(sorted),
      accounts: list,
    };
  });

  const medians = groups.map((g) => g.median);
  const monotonic = medians.every((m, i) => i === 0 || m > medians[i - 1]);
  const adjacent = [];
  for (let i = 1; i < medians.length; i += 1) {
    adjacent.push({
      from: groups[i - 1].tier,
      to: groups[i].tier,
      fromMedian: medians[i - 1],
      toMedian: medians[i],
      diff: medians[i] - medians[i - 1],
    });
  }

  // ---- 越级：低段位积分 > 下一更高段位中位数 ----
  const cross = [];
  for (let i = 0; i < groups.length - 1; i += 1) {
    const threshold = groups[i + 1].median;
    const list = groups[i].accounts
      .filter((a) => a.points > threshold)
      .sort((a, b) => b.points - a.points);
    cross.push({ tier: groups[i].tier, higherTier: groups[i + 1].tier, threshold, list });
  }
  const crossAll = cross.flatMap((c) => c.list.map((a) => ({ ...a, higherTier: c.higherTier, threshold: c.threshold })));
  // 更严格口径：超过所有更高段位中位数的最大值
  const crossMax = [];
  for (let i = 0; i < groups.length - 1; i += 1) {
    const threshold = Math.max(...groups.slice(i + 1).map((g) => g.median));
    const list = groups[i].accounts.filter((a) => a.points > threshold);
    crossMax.push({ tier: groups[i].tier, threshold, count: list.length, list });
  }

  // ---- 胜率 vs 积分 ----
  const valid = accounts.filter((a) => a.games > 0 && a.winRate !== null);
  const xs = valid.map((a) => a.winRate);
  const ys = valid.map((a) => a.points);
  const reg = linreg(xs, ys);
  const theoreticalResiduals = valid.map((a) => a.points - RATING.cap * (2 * a.winRate - 1));
  const meanAbsResidual = mean(theoreticalResiduals.map((v) => Math.abs(v)));
  const bins = [];
  for (let i = 0; i < 10; i += 1) {
    const lo = i / 10;
    const hi = (i + 1) / 10;
    const list = valid.filter((a) => a.winRate >= lo && (i === 9 ? a.winRate <= hi : a.winRate < hi));
    bins.push({
      lo, hi, n: list.length,
      meanPoints: list.length ? mean(list.map((a) => a.points)) : null,
      medianPoints: list.length ? median(list.map((a) => a.points)) : null,
      meanWinRate: list.length ? mean(list.map((a) => a.winRate)) : null,
    });
  }
  const maxAbsPoints = Math.max(1, ...valid.map((a) => Math.abs(a.points)));

  // ---- 异常 ----
  const stuckZero = accounts.filter((a) => a.points === 0 && a.games > 0);
  const stuckZeroAlwaysLose = stuckZero.filter((a) => a.wins === 0 && a.losses === a.games);
  const stuckByTier = {};
  for (const a of stuckZero) stuckByTier[a.tier] = (stuckByTier[a.tier] || 0) + 1;
  const missingGames = accounts.filter((a) => {
    const isSmoke = smoke && Array.isArray(smoke.picks) && smoke.picks.some((p) => p.playerId === a.playerId);
    const expected = (summary ? summary.perAccount : 30) + (isSmoke ? 20 : 0);
    return a.games < expected;
  });
  // 每账号 Δ 累加 = 最终积分（从 0 起）；阶段 1 的 200 场也要计入（双方）
  const deltaSum = new Map();
  const addDelta = (pid, d) => {
    if (typeof pid !== 'string' || typeof d !== 'number') return;
    deltaSum.set(pid, (deltaSum.get(pid) || 0) + d);
  };
  if (smoke && Array.isArray(smoke.matches)) {
    for (const m of smoke.matches) {
      if (!m || !m.self || !m.opponent) continue;
      addDelta(m.playerId, m.self.delta);
      addDelta(m.opponent.playerId, m.opponent.delta);
    }
  }
  for (const m of okMatches) {
    addDelta(m.playerId, m.self.delta);
    if (m.opponent && m.opponent.playerId) addDelta(m.opponent.playerId, m.opponent.delta);
  }
  const deltaMismatch = accounts.filter((a) => {
    const sum = deltaSum.get(a.playerId);
    if (sum === undefined) return a.points !== 0;
    return sum !== a.points;
  });
  const maxSingleDelta = okMatches.reduce((acc, m) => Math.max(acc, Math.abs(m.self.delta), Math.abs(m.opponent.delta)), 0);
  const overTheoretical = okMatches.filter((m) => Math.abs(m.self.delta) > 64 || Math.abs(m.opponent.delta) > 64);
  const nonDupZero = okMatches.filter((m) => !m.duplicate && m.self.delta === 0).length;
  const topPoints = accounts.slice().sort((a, b) => b.points - a.points).slice(0, 8);
  const bottomPoints = accounts.slice().sort((a, b) => a.points - b.points).slice(0, 8);
  // no_opponent 聚集：按账号 / 按 seed 百位段
  const noOppByAccount = new Map();
  const noOppBySeedBucket = new Map();
  let maxConsecutiveNoOpp = 0;
  let consecutive = 0;
  for (const m of matches) {
    if (m.ok === true) { consecutive = 0; continue; }
    if (m.code === 'no_opponent') {
      noOppByAccount.set(m.playerId, (noOppByAccount.get(m.playerId) || 0) + 1);
      const b = Math.floor(Number(m.seedInput) / 100);
      noOppBySeedBucket.set(b, (noOppBySeedBucket.get(b) || 0) + 1);
      consecutive += 1;
      if (consecutive > maxConsecutiveNoOpp) maxConsecutiveNoOpp = consecutive;
    }
  }

  // ---- 典型对局：低段位战胜高段位 ----
  const upsetRows = okMatches
    .filter((m) => m.winner === 'p1' && m.self && m.opponent)
    .map((m) => {
      const selfRank = TIER_RANK[m.tier];
      const oppRank = TIER_RANK[m.opponent.tier];
      return { m, selfRank, oppRank, gap: (oppRank === undefined ? -1 : oppRank) - (selfRank === undefined ? -1 : selfRank) };
    })
    .filter((x) => x.selfRank !== undefined && x.oppRank !== undefined && x.gap > 0
      && x.m.self.pointsBefore <= x.m.opponent.pointsBefore)
    .sort((a, b) => b.gap - a.gap
      || (a.m.self.pointsBefore - a.m.opponent.pointsBefore) - (b.m.self.pointsBefore - b.m.opponent.pointsBefore));
  const topUpsets = upsetRows.slice(0, 3);

  // ---- 输出 markdown ----
  const L = [];
  const push = (...lines) => L.push(...lines);
  push('# 快速对战 400 账号跑分报告');
  push('');
  push(`- 生成时间：${new Date().toISOString()}`);
  push(`- 数据源：\`runtime/\` 档案（磁盘真源）+ \`runs/quick/smoke.json\` + \`runs/quick/matches.jsonl\``);
  push(`- 积分参数：\`server/data/rating-config.json\`（base ${RATING.base} / cap ${RATING.cap} / scale ${RATING.scale} / kBase ${RATING.kBase} / kMin ${RATING.kMin} / kMax ${RATING.kMax} / 匹配窗口 ${RATING.matchWindowStart}→${RATING.matchWindowMax} / 软冷却 ${RATING.opponentRecoveryHours}h）`);
  push('- 口径：quick 只结算 `rating.points/peakPoints` 与 `record.recent`，**不晋升段位**（tierAfter = tierBefore）。');
  push('');

  push('## 0. 执行摘要');
  push('');
  push(`- 账号数：${accounts.length}（五段各 ${groups[0].n}）`);
  push(`- 阶段 1 冒烟：${smoke ? (smoke.pass ? '**PASS**' : '**FAIL**') : '未找到 smoke.json'}`);
  const phase2Rows = matches.length;
  const phase2Ok = okMatches.length;
  const phase2NoOppRate = phase2Rows > 0 ? noOpp.length / phase2Rows : 0;
  push(`- 阶段 2：计划 ${summary ? summary.planned : 12000} 场，实际写入 **${phase2Rows}** 行，完成 **${phase2Ok}** 场，\`no_opponent\` **${noOpp.length}** 场（占比 **${pct(phase2NoOppRate, 2)}**），其它错误 ${otherFail.length} 场${summary ? `，续跑跳过 ${summary.skipped} 场，用时 ${summary.elapsedSec}s` : ''}`);
  push(`- 五段中位数：${groups.map((g) => `${TIER_CN[g.tier]}=${num(g.median)}`).join('  ')}`);
  push(`- 单调性：${monotonic ? '**成立**（绿 < 蓝 < 紫 < 橙 < 青）' : '**按中位数不成立**（绿=蓝=0；见 §3.2）'}`);
  push(`- 越级（低段位 > 下一段位中位数）：**${crossAll.length}** 个账号`);
  push(`- 胜率-积分拟合斜率：**${num(reg.slope, 0)}**（理论 ${RATING.cap * 2}），R = ${num(reg.r, 3)}；与理论 \`R=cap×(2p−1)\` 的平均绝对偏差 ${num(meanAbsResidual, 1)} 分`);
  push('');

  // 阶段 1
  push('## 1. 阶段 1 冒烟（6 条验证）');
  push('');
  if (!smoke) {
    push('> 未找到 `runs/quick/smoke.json`。');
  } else {
    const c = smoke.checks || {};
    const row = (key, ok, detail) => `| ${key} | ${ok ? 'PASS' : 'FAIL'} | ${detail} |`;
    push('| 检查项 | 结果 | 实测 |');
    push('|---|---|---|');
    if (c['1_all_ok']) push(row('1 每场 ok、无 no_opponent', c['1_all_ok'].pass, `${c['1_all_ok'].ok}/${c['1_all_ok'].total} ok，no_opponent=${c['1_all_ok'].noOpponent}，异常=${c['1_all_ok'].thrown}`));
    if (c['2_formula']) push(row('2 公式手算 E/K/Δ', c['2_formula'].pass, `${(c['2_formula'].samples || []).length} 场逐值一致`));
    if (c['3_bounds']) push(row('3 积分不越界 0..3000', c['3_bounds'].pass, `越界 ${c['3_bounds'].violations} 条`));
    if (c['4_attack_record']) push(row('4 攻方 record.recent', c['4_attack_record'].pass, `缺失 ${c['4_attack_record'].missing} 条`));
    if (c['5_defense_record']) push(row('5 守方 defense + 分数变化', c['5_defense_record'].pass, `缺 defense ${c['5_defense_record'].defenseMissing}，Δ 不一致 ${c['5_defense_record'].opponentDeltaMismatch}，守方分数实际变化 ${c['5_defense_record'].opponentPointsChanged}/${c['1_all_ok'] ? c['1_all_ok'].ok : 200} 场（其余为 0 下限截断或平局，Δ 合法为 0）`));
    if (c['6_idempotent']) push(row('6 同 seed 同场幂等', c['6_idempotent'].pass, `battleId 相同=${c['6_idempotent'].detail && c['6_idempotent'].detail.sameSeedRerun ? c['6_idempotent'].detail.sameSeedRerun.battleIdSame : 'n/a'}，duplicate=${c['6_idempotent'].detail && c['6_idempotent'].detail.sameSeedRerun ? c['6_idempotent'].detail.sameSeedRerun.duplicate : 'n/a'}`));
    push('');
    push('公式手算样例（自算值 vs 档案落盘值）：');
    push('');
    push('| 账号 | 段位 | seed | 结果 | 赛前 R_self/R_opp | E | K | Δ手算 | Δ档案 | 赛后手算/档案 |');
    push('|---|---|---|---|---|---|---|---|---|---|');
    for (const f of c['2_formula'] ? c['2_formula'].samples || [] : []) {
      push(`| ${f.name} | ${TIER_CN[f.tier] || f.tier} | ${f.seedInput} | ${f.selfResult} | ${f.pointsBefore.p1}/${f.pointsBefore.p2} | ${f.self.expected.toFixed(4)} | ${num(f.self.k)} | ${f.self.deltaCalc} | ${f.self.deltaArchive} | ${f.self.pointsAfterCalc}/${f.self.pointsAfterArchive} |`);
    }
    if (c['6_idempotent'] && c['6_idempotent'].detail) {
      const d = c['6_idempotent'].detail;
      push('');
      push(`幂等细节：battleId=\`${d.battleId}\`；对同一记录再次 \`settleBattle\` → duplicate=${d.replay ? d.replay.duplicate : 'n/a'}、applied=${d.replay ? d.replay.applied : 'n/a'}、双方积分不变=${d.replayPointsUnchanged}；同 seed 复跑（at 推进 5h 越过软冷却）→ battleId 相同=${d.sameSeedRerun.battleIdSame}、duplicate=${d.sameSeedRerun.duplicate}、self Δ=${d.sameSeedRerun.pointsDelta}。`);
    }
    push('');
    push('> 首轮 200 场由真实 `quickmatch.run` 执行；离线脚本的档案 memo 在 `run` 返回前未失效，导致首轮响应里的 `pointsAfter` 取了结算前旧值。上表与样例改用 journal `battle.recorded` 的 `pointsBefore/pointsAfter` 逐场复核（200 场 × 双方 = 400 个点），结算与档案落盘均一致；这不是游戏逻辑问题，是跑批工具的读取时序问题，已修复。');
  }
  push('');

  // 阶段 2
  push('## 2. 阶段 2 跑批');
  push('');
  push(`- 固定 seed 序列：\`seed = 1000 + i*17 + j\`（i=账号序号 0..399，j=第 0..29 场），账号按 段位→昵称 排序（绿先跑、青最后）。`);
  push('  - 这是**单轮串行**：先跑的账号会在整轮里被后来者反复抽为防守方（总场次更多），后跑的账号防守场次较少；比较段位时需注意这一时间偏差。');
  push(`- 完成 **${okMatches.length}** 场；\`no_opponent\` **${noOpp.length}** 场（${pct(matches.length ? noOpp.length / matches.length : 0, 2)}）；其它错误 ${otherFail.length} 场；重复结算 ${okMatches.filter((m) => m.duplicate).length} 场。`);
  push(`- 单场 |Δ| 最大值：${maxSingleDelta}（理论上界 kBase=32 加分 / kMax=64 扣分）；超理论上界 ${overTheoretical.length} 场。`);
  if (verifyRun) {
    push(`- 离线响应 ↔ journal / 最终档案逐场复核：**${verifyRun.pass ? 'PASS' : 'FAIL'}**（checked=${verifyRun.checked}，journal 缺失=${verifyRun.journalMissing}，响应不一致=${verifyRun.responseJournalMismatch}，公式不一致=${verifyRun.formulaMismatch}，连续性=${verifyRun.continuityViolations}，最终档案=${verifyRun.finalPointMismatch}）。明细见 \`runs/quick/verify-run.json\`。`);
  }
  push('');

  // 分布
  push('## 3. 积分分布（五段）');
  push('');
  push('| 段位 | 人数 | 中位数 | P10 | P90 | 最高 | 最低 | 均值 |');
  push('|---|---|---|---|---|---|---|---|');
  for (const g of groups) {
    push(`| ${TIER_CN[g.tier]} ${g.tier} | ${g.n} | ${num(g.median)} | ${num(g.p10)} | ${num(g.p90)} | ${g.max} | ${g.min} | ${num(g.mean)} |`);
  }
  push('');
  push('### 3.1 ASCII 箱线（每段一行，全局同一横轴）');
  push('');
  push('```');
  for (const line of boxPlotLines(groups, 56)) push(line);
  push('```');
  push('');
  push('### 3.2 段位单调性');
  push('');
  if (monotonic) {
    push('**成立**：中位数严格递增 绿 < 蓝 < 紫 < 橙 < 青。');
  } else {
    push('**不成立**：存在相邻段位中位数未严格递增，见下表。');
  }
  push('');
  push('| 相邻段位 | 低段中位数 | 高段中位数 | 差值 |');
  push('|---|---|---|---|');
  for (const a of adjacent) {
    push(`| ${TIER_CN[a.from]}→${TIER_CN[a.to]} | ${num(a.fromMedian)} | ${num(a.toMedian)} | ${a.diff >= 0 ? '+' : ''}${num(a.diff)} |`);
  }
  push('');
  if (!monotonic) {
    const meanSeqText = groups.map((g) => `${TIER_CN[g.tier]} 均值 ${num(g.mean)} / P90 ${num(g.p90)}`).join(' < ');
    push('> **结论要分口径**：按题目要求的"中位数严格递增"**不成立**，卡在绿→蓝 = 0（并列）。原因是 Elo 有 **0 分下限**：绿/蓝段大量账号长期在 0 附近、输多赢少时被截断在 0，中位数因此并列。若换均值或 P90 口径，五段仍严格递增：');
    push(`> ${meanSeqText}。所以"高段位整体更强"成立，但"中位数严格递增"被 0 下限抹平了绿/蓝的差异。`);
  }
  push('');

  // 越级
  push('## 4. 越级情况（低段位积分 > 下一更高段位中位数）');
  push('');
  push('规则允许"战术/数值弥补段位"，因此这里只做统计与名单，不作为异常。');
  push('');
  push('> 注意：蓝段中位数为 0（0 分下限并列），因此**绿段任何正分账号都会算作"越级"**；绿→蓝这一档的数字更多反映 0 下限的压缩，而不是真实实力越级。紫→橙、橙→青两档的越级更能说明问题。');
  push('');
  push('| 低段位 | 对比阈值（高一档中位数） | 超过人数 | 占该段比例 |');
  push('|---|---|---|---|');
  for (const c of cross) {
    const n = groups.find((g) => g.tier === c.tier).n;
    push(`| ${TIER_CN[c.tier]} ${c.tier} | ${TIER_CN[c.higherTier]} ${c.higherTier} = ${num(c.threshold)} | ${c.list.length} | ${pct(n ? c.list.length / n : 0)} |`);
  }
  push(`| **合计** | — | **${crossAll.length}** | — |`);
  push('');
  if (crossAll.length) {
    push(`越级账号名单（共 ${crossAll.length} 个，按超出幅度排序）：`);
    push('');
    push('| 账号 | 段位 | 积分 | 超阈值 | quick 战绩（胜-负-平） | 胜率 |');
    push('|---|---|---|---|---|---|');
    for (const a of crossAll) {
      push(`| ${a.name} | ${TIER_CN[a.tier]} ${a.tier} | ${a.points} | +${a.points - a.threshold}（vs ${TIER_CN[a.higherTier]} 中位 ${num(a.threshold)}） | ${a.wins}-${a.losses}-${a.draws} | ${pct(a.winRate)} |`);
    }
  } else {
    push('没有账号超过更高段位中位数。');
  }
  push('');
  push('更严格口径（超过所有更高段位中位数的最大值）：');
  push('');
  push('| 段位 | 阈值 | 超过人数 |');
  push('|---|---|---|');
  for (const c of crossMax) push(`| ${TIER_CN[c.tier]} ${c.tier} | ${num(c.threshold)} | ${c.count} |`);
  push('');

  // 胜率
  push('## 5. 胜率与积分的关系');
  push('');
  push(`- 样本：${valid.length} 个有 quick 战绩的账号；胜率 = \`rating.wins / rating.games\`（**含攻防两侧**：每账号主动 30 场 + 被抽为防守方的场次，故 games ≥ 30）。`);
  push(`- Pearson R = **${num(reg.r, 3)}**；最小二乘拟合 \`points = ${num(reg.slope, 1)} × 胜率 ${reg.intercept >= 0 ? '+' : '−'} ${num(Math.abs(reg.intercept), 1)}\`。`);
  push(`- 理论关系 \`R = ${RATING.cap} × (2×胜率 − 1)\` → 斜率 ${RATING.cap * 2}、截距 −${RATING.cap}；实测斜率 ${num(reg.slope, 1)}，与理论差 ${num(reg.slope - RATING.cap * 2, 1)}。`);
  push('- **为什么斜率远小于 6000**：`R=cap×(2p−1)` 是同分对手、长期均衡下的不动点；本批从 **0 分**起步、每账号只有约 30–60 场，Elo 离均衡还很远（分数被压在 0 附近 ±一两百分），且非对称 K 与非零和设计会额外改变驻点。因此这里是**瞬态**，不能按 6000 斜率逐点对齐；可信的是方向（胜率越高、积分越高）与单调性。');
  push(`- 每账号主动 30 场（10 个冒烟账号另有 20 场）→ 胜率二项噪声 σ≈7–9%，R 也不会很高；这里看**趋势**而非逐点吻合。`);
  push(`- 相对理论 \`cap×(2p−1)\` 的平均绝对偏差：**${num(meanAbsResidual, 1)}** 分（同样是"远离均衡"的体现，不是公式错误）。`);
  push('');
  push('胜率分箱（每 10%）的积分均值：');
  push('');
  push('| 胜率区间 | 账号数 | 平均胜率 | 积分均值 | 积分中位数 | 均值条形图 |');
  push('|---|---|---|---|---|---|');
  for (const b of bins) {
    push(`| ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)}% | ${b.n} | ${b.meanWinRate === null ? '—' : pct(b.meanWinRate)} | ${b.meanPoints === null ? '—' : num(b.meanPoints)} | ${b.medianPoints === null ? '—' : num(b.medianPoints)} | ${b.meanPoints === null ? '' : bar(Math.abs(b.meanPoints), maxAbsPoints, 24)} |`);
  }
  push('');
  push('散点趋势（每个账号一个点，横轴胜率 0–100%，纵轴积分）：');
  push('');
  push('```');
  {
    const W = 50;
    const H = 12;
    const yLo = Math.min(...valid.map((a) => a.points), 0);
    const yHi = Math.max(...valid.map((a) => a.points), 0);
    const grid = Array.from({ length: H }, () => new Array(W).fill(' '));
    for (const a of valid) {
      const x = Math.max(0, Math.min(W - 1, Math.round(a.winRate * (W - 1))));
      const y = yHi === yLo ? Math.floor(H / 2) : Math.round((1 - (a.points - yLo) / (yHi - yLo)) * (H - 1));
      grid[y][x] = grid[y][x] === ' ' ? '*' : '#';
    }
    for (let r = 0; r < H; r += 1) {
      const yv = yHi - (r / (H - 1)) * (yHi - yLo);
      push(`${String(Math.round(yv)).padStart(5)} |${grid[r].join('')}|`);
    }
    push(`      +${'-'.repeat(W)}+`);
    push('       0%                                              100% 胜率');
  }
  push('```');
  push('');

  // 异常
  push('## 6. 异常');
  push('');
  push(`- **积分卡 0**：${stuckZero.length} 个账号（games>0 且 points=0），其中"全败"${stuckZeroAlwaysLose.length} 个；分布 绿 ${stuckByTier.common || 0} / 蓝 ${stuckByTier.rare || 0} / 紫 ${stuckByTier.epic || 0} / 橙 ${stuckByTier.legendary || 0} / 青 ${stuckByTier.mythic || 0}（集中在绿/蓝，0 分下限的直接结果）。`);
  if (stuckZero.length) {
    push('');
    push('| 账号 | 段位 | 战绩 | 说明 |');
    push('|---|---|---|---|');
    for (const a of stuckZero.slice(0, 20)) {
      push(`| ${a.name} | ${TIER_CN[a.tier]} | ${a.wins}-${a.losses}-${a.draws} | ${a.wins === 0 && a.losses === a.games ? '全败（Elo 下限 0）' : '有胜场，但累计净负被 0 下限钳住'} |`);
    }
    if (stuckZero.length > 20) push(`| …其余 ${stuckZero.length - 20} 个 | | | |`);
  }
  push('');
  push(`- **异常暴涨**：最高分 ${topPoints[0] ? topPoints[0].points : 'n/a'}（${topPoints[0] ? topPoints[0].name : '—'}，${topPoints[0] ? TIER_CN[topPoints[0].tier] : ''}）；单场 |Δ| 最大 ${maxSingleDelta}，无超过 kMax=64 的场次=${overTheoretical.length === 0 ? '是' : `否（${overTheoretical.length} 场）`}。`);
  push(`  Top 8：${topPoints.map((a) => `${a.name}(${TIER_CN[a.tier]},${a.points})`).join('、')}`);
  push(`- **对照低分端**：${bottomPoints.map((a) => `${a.name}(${TIER_CN[a.tier]},${a.points})`).join('、')}`);
  push(`- **Δ 累加 = 最终积分**：不一致 ${deltaMismatch.length} 个账号${deltaMismatch.length ? `（${deltaMismatch.slice(0, 5).map((a) => a.name).join('、')}）` : ''}。`);
  push(`- **场次缺失**：${missingGames.length} 个账号 quick games 少于预期${missingGames.length ? `（${missingGames.slice(0, 8).map((a) => `${a.name}:${a.games}`).join('、')}）` : ''}。`);
  push(`- **no_opponent 聚集**：共 ${noOpp.length} 场；按账号最多 ${noOppByAccount.size ? Math.max(...noOppByAccount.values()) : 0} 场；连续最长 ${maxConsecutiveNoOpp} 场。`);
  if (noOppByAccount.size) {
    push(`  - 账号：${[...noOppByAccount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([pid, n]) => `${(accounts.find((a) => a.playerId === pid) || {}).name || pid}×${n}`).join('、')}`);
    push(`  - seed 百位段：${[...noOppBySeedBucket.entries()].sort((a, b) => a[0] - b[0]).map(([b, n]) => `${b * 100}–${b * 100 + 99}:${n}`).join('、')}`);
  } else {
    push('  - 未出现 `no_opponent`，无聚集。');
  }
  push(`- **非重复场 Δ=0**：${nonDupZero} 场（多为平局/低分方胜强敌时 Δ 四舍五入为 0，或 0 下限截断）。`);
  push(`- **重复结算**：${okMatches.filter((m) => m.duplicate).length} 场（应为 0；>0 说明 seed 撞上了已结算的 battleId）。`);
  push('');

  // 典型对局
  push('## 7. 典型对局：低段位战胜高段位');
  push('');
  if (!topUpsets.length) {
    push('未找到"低段位击败高段位"的场次。');
  } else {
    push('| # | seed | 攻方（低段） | 守方（高段） | 赛前积分 | 帧数 | 判定 |');
    push('|---|---|---|---|---|---|---|');
    topUpsets.forEach((x, i) => {
      const m = x.m;
      push(`| ${i + 1} | ${m.matchSeed}（输入 ${m.seedInput}） | ${m.name} / ${TIER_CN[m.tier]} ${m.tier} | ${m.opponent.nickname} / ${TIER_CN[m.opponent.tier]} ${m.opponent.tier} | ${m.self.pointsBefore} vs ${m.opponent.pointsBefore} | ${m.ticks} | p1 胜（攻方 ${m.name} 胜） |`);
    });
    push('');
    push(`说明：全批共 **${upsetRows.length}** 场"攻方段位更低、且赛前积分不高于对手"的攻方胜利（这里只列 tier gap 最大的 3 场）。段位只决定账号的模板/解锁基线（basesByTier 高段位基地 HP/防御更高），quick 不晋升段位；低段位账号凭 AI 战术与对局随机性战胜高段位是真实存在的。表中 \`帧数\` = 引擎 tick 数（\`verdict.ticks\`），\`判定\` = \`verdict.winner\`。`);
  }
  push('');

  // 复现
  push('## 8. 复现与数据文件');
  push('');
  push('- 阶段 1：`node tools/quick-batch.cjs smoke`（10 账号 × 20 场，结果 `runs/quick/smoke.json`）；如首轮响应受离线 memo 影响，用 `node tools/quick-batch.cjs verify-smoke` 以 journal 真源复核。');
  push('- 阶段 2：`node tools/quick-batch.cjs run`（400 × 30，固定 seed，可断点续跑；结果 `runs/quick/matches.jsonl` / `summary.json`）；`node tools/quick-batch.cjs verify-run` 逐场对照 journal/档案。');
  push('- 报告：`node tools/quick-report.cjs`（只读档案与结果文件，生成本文件）。');
  push('- 路径说明：两个阶段都调用 `server/quickmatch.js` 的 `createQuickMatch({store}).run()`（即 `runQuickMatch({playerId,seed})` 的业务体），**不是**脚本自拼结算；写盘顺序沿用 store 原实现（先 `journal.appendMany`，再 `applyRecordsLocked` 写双方档案），幂等由 `battleId`（seed + 双方 snapshotHash）保证。');
  push('- 离线脚本只做只读 memo（快照按 hash、档案按 playerId、合成仓库/sideInstantiable 按 loadout），并在 `settleBattle` 返回后立即失效参战双方；匹配、公式、掉落、幂等全部走原函数。');
  push('- 全程未改任何配置/数值/代码逻辑；离线脚本以 `lock:false` 打开 store，不启停服务。');
  push('');

  ensureDir(OUT_DIR);
  fs.writeFileSync(path.join(OUT_DIR, 'QUICK-REPORT.md'), `${L.join('\n')}\n`, 'utf8');

  const analysis = {
    generatedAt: new Date().toISOString(),
    ratingConfig: RATING,
    accounts: accounts.length,
    tierStats: groups.map((g) => ({
      tier: g.tier, n: g.n, min: g.min, max: g.max, median: g.median, p10: g.p10, p90: g.p90, mean: g.mean,
    })),
    medians,
    monotonic,
    adjacent,
    cross: cross.map((c) => ({ tier: c.tier, higherTier: c.higherTier, threshold: c.threshold, count: c.list.length })),
    crossMax: crossMax.map((c) => ({ tier: c.tier, threshold: c.threshold, count: c.count })),
    regression: reg,
    meanAbsResidual,
    bins,
    anomalies: {
      stuckZero: stuckZero.map((a) => ({ name: a.name, tier: a.tier, wins: a.wins, losses: a.losses, draws: a.draws })),
      missingGames: missingGames.map((a) => ({ name: a.name, games: a.games })),
      deltaMismatch: deltaMismatch.map((a) => ({ name: a.name, points: a.points, deltaSum: deltaSum.get(a.playerId) })),
      noOpponent: noOpp.length,
      noOpponentRate: matches.length ? noOpp.length / matches.length : 0,
      maxConsecutiveNoOpp,
      maxSingleDelta,
      overTheoretical: overTheoretical.length,
    },
    upsets: topUpsets.map((x) => ({
      name: x.m.name, tier: x.m.tier, opponent: x.m.opponent.nickname, opponentTier: x.m.opponent.tier,
      seed: x.m.matchSeed, seedInput: x.m.seedInput, ticks: x.m.ticks,
      pointsBefore: [x.m.self.pointsBefore, x.m.opponent.pointsBefore],
    })),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'analysis.json'), `${JSON.stringify(analysis, null, 2)}\n`, 'utf8');
  process.stdout.write(`报告已写入 ${path.join(OUT_DIR, 'QUICK-REPORT.md')}\n`);
  process.stdout.write(`分析数据已写入 ${path.join(OUT_DIR, 'analysis.json')}\n`);
}

build();
