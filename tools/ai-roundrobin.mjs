'use strict';
/* tools/ai-roundrobin.mjs —— N 套「配置+AI」两两对战（10 套 = C(10,2) = 45 局）
 *
 *   node tools/ai-roundrobin.mjs --manifest runs/arena10.json --out runs/round1.json --trace-pairs 3
 *
 * 链路（全部走真 3000 端口，不模拟）：
 *   ① 读 --manifest（[{name, account, password}, …]）
 *   ② 每条**只登录一次**（POST /auth/login），token 进内存缓存 + 可选落盘复用
 *      —— 登录限速 10 次/分钟/IP（server/auth.js 的 failureLimiter：同一 IP 每分钟 >10 次尝试即拒），
 *         所以：① 绝不每场重登；② 命中限速会按 retryAfter 退避重试（--login-retries）；
 *         ③ --login-gap-ms 可在两次登录之间插 sleep（严格串行时用）。
 *   ③ 每个 build 读一次 GET /me/configs（slot1 的 loadout.ai）→ 程序哈希 + aiId
 *   ④ 对每一对 (i,j) i<j 只打一场：POST /api/v1/dev/match {a: publicIdA, b: publicIdB, seed}
 *      seed = seedBase + i*10 + j（默认 seedBase=1000 → 固定可复现）
 *   ⑤ 每场记录 a,b,winner,ticks,verdict,seed,replayId + 双方程序哈希
 *   ⑥ --trace-pairs N：额外把前 N 对的完整 frames 落盘到 --frames-dir（默认 runs/frames）
 *   ⑦ 汇总：每个 build 的 胜/负/平、平均帧数、对手强度分布（按对手整体胜率分 强/中/弱 三档）；
 *      全局统计（总局数 / verdict 分布 / 程序哈希去重数）
 *   ⑧ --resume：读已有 --out，已打过的 (i,j) 直接跳过并沿用旧记录（断点续跑）
 *
 * 注意：dev/match 的 a/b 用 **publicId**（不是昵称）——昵称可能重复，publicId 唯一。
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, login, health, probeDevMatch, ApiError } from './lib/http.mjs';
import { listConfigs, pickSlot } from './lib/deploy.mjs';
import { programHashOf } from './lib/ai-library.mjs';

const USAGE = `用法: node tools/ai-roundrobin.mjs --manifest FILE --out FILE [选项]

必填:
  --manifest FILE      账号清单 JSON：[{"name":"pA-b1","account":"pA-b1","password":"XXXX"}, …]
                       （也接受 {"builds":[…]}" 包装；name 缺省用 account；password 必填）
  --out FILE           结果 JSON 输出路径（--resume 时也作为断点来源）

选项:
  --batch              走**批量通道**（POST /api/v1/dev/batch）：一次装配、进程内循环，不登录/不落盘/不产帧；
                       780 场从「HTTP 每场一次 + 会话重拉」降到分钟级。不支持时自动报错退出（不会静默退化成慢路径）
  --seeds N            同 (a,b) 打 N 个种子（默认 1）。第 k 个种子 = seed-base + (i*10+j)*N + k
                       （N=1 时与旧版逐字相同）。输出里每场带 seed，并按 (a,b) 聚合出 pairs[]
  --trace-pairs N      额外落盘前 N 对的完整 frames（默认 0 = 不落；--batch 下需要 >0 才产帧）
  --frames-dir DIR     frames 输出目录（默认 runs/frames）
  --resume             断点续跑：--out 里已存在的场次跳过，不重打
  --seed-base N        seed 起点（默认 1000）
  --slot SLOT          读哪个配置槽的程序哈希（默认 slot1）
  --login-gap-ms N     两次登录之间的 sleep（默认 0；严格避开 10 次/分/IP 时可设 6500）
  --login-retries N    登录命中限速时重试次数（默认 3）
  --token-cache FILE   token 缓存文件（默认 runs/.ai-roundrobin-tokens.json；设 --no-token-cache 关闭）
  --base URL           服务地址（默认 http://127.0.0.1:3000）
  --quiet              只打汇总，不逐场打印
  --help               本帮助

输出（--out 的 JSON）:
  { tool, generatedAt, base, seedBase, seeds, mode, manifest, builds[], matches[], pairs[], summary, traceFiles[] }
  matches[i] = { i, j, a, b, winner, resultOfA('W'|'L'|'D'), ticks, verdict, seed, replayId,
                 hashA, hashB, aiIdA, aiIdB, players }
  pairs[i]   = { a, b, played, W, L, D, avgTicks, seeds[], ticks[] }   ← 同一对多局的聚合（--seeds 用）

示例:
  node tools/ai-roundrobin.mjs --manifest runs/arena10.json --out runs/round1.json
  node tools/ai-roundrobin.mjs --manifest runs/arena40.json --out runs/round12_40x190x5.json --batch --seeds 5
  node tools/ai-roundrobin.mjs --manifest runs/arena10.json --out runs/round1.json --resume --trace-pairs 3`;

/* ---------------- 参数 ---------------- */

const VALUED = ['manifest', 'out', 'trace-pairs', 'frames-dir', 'seed-base', 'slot', 'login-gap-ms', 'login-retries', 'token-cache', 'base', 'seeds'];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (VALUED.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      out[key] = v;
      i += 1;
    } else out[key] = true;
  }
  return out;
}

function log(s) { process.stdout.write(`${s === undefined ? '' : s}\n`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function absOf(spec) {
  return path.isAbsolute(spec) ? spec : path.resolve(process.cwd(), spec);
}

/* ---------------- 清单 ---------------- */

function readManifest(file) {
  const abs = absOf(file);
  if (!fs.existsSync(abs)) throw new Error(`清单不存在：${abs}`);
  const body = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const rows = Array.isArray(body) ? body : (Array.isArray(body && body.builds) ? body.builds : null);
  if (!rows) throw new Error(`清单 ${abs} 既不是数组，也没有 builds 数组`);
  if (rows.length === 0) throw new Error(`清单 ${abs} 是空的`);
  return rows.map((raw, idx) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const account = r.account || r.username || r.name;
    if (!account) throw new Error(`清单第 ${idx + 1} 项缺 account/username`);
    if (typeof r.password !== 'string' || r.password === '') throw new Error(`清单第 ${idx + 1} 项（${account}）缺 password`);
    return { index: idx, name: String(r.name || account), account: String(account), password: r.password };
  });
}

/* ---------------- token 缓存（跨进程复用，避免反复撞登录限速） ---------------- */

function loadTokenCache(file, base) {
  if (!file) return { base, accounts: {} };
  try {
    const body = JSON.parse(fs.readFileSync(absOf(file), 'utf8'));
    if (body && body.base === base && body.accounts && typeof body.accounts === 'object') return body;
  } catch (e) { /* 没有/坏了都当空缓存 */ }
  return { base, accounts: {} };
}

function saveTokenCache(file, cache) {
  if (!file) return;
  try {
    const abs = absOf(file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
  } catch (e) { /* 缓存写不进去不影响主流程 */ }
}

/* ---------------- 登录（限速感知） ---------------- */

function isRateLimited(e) {
  return e instanceof ApiError && (e.status === 429 || e.code === 'too_many_attempts' || e.code === 'rate_limited');
}

/**
 * 拿一个可用 token：先试缓存（GET /me/configs 验证）→ 不行再登录（限速则退避重试）。
 * @returns {Promise<{token, publicId, nickname, fromCache:boolean}>}
 */
async function sessionOf(base, build, opts) {
  const cached = opts.cache.accounts[build.account];
  if (cached && typeof cached.token === 'string') {
    try {
      const configs = await listConfigs(base, cached.token);
      return {
        token: cached.token,
        publicId: cached.publicId || null,
        nickname: cached.nickname || null,
        activeSlotId: configs.activeSlotId,
        fromCache: true,
      };
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 403)) {
        // 非鉴权错误（网络/服务抖动）→ 不要静默改用登录，直接抛出更利于定位
        if (isRateLimited(e)) throw e;
      }
      delete opts.cache.accounts[build.account];
    }
  }
  let lastErr = null;
  for (let attempt = 0; attempt <= opts.loginRetries; attempt += 1) {
    try {
      if (opts.loginGapMs > 0 && opts.loginCounter.count > 0) await sleep(opts.loginGapMs);
      opts.loginCounter.count += 1;
      const s = await login(base, build.account, build.password);
      opts.cache.accounts[build.account] = {
        token: s.token, publicId: s.publicId || null, nickname: s.nickname || null, at: Date.now(),
      };
      return { token: s.token, publicId: s.publicId || null, nickname: s.nickname || null, fromCache: false };
    } catch (e) {
      lastErr = e;
      if (!isRateLimited(e) || attempt === opts.loginRetries) throw e;
      const waitMs = 20000;
      log(`   登录限速（${build.account}）：${e.message} → 等 ${Math.round(waitMs / 1000)}s 重试（第 ${attempt + 1}/${opts.loginRetries} 次）`);
      await sleep(waitMs);
    }
  }
  throw lastErr || new Error(`登录失败：${build.account}`);
}

/* ---------------- 对局结果 ---------------- */

function verdictOf(frames, winner) {
  const last = Array.isArray(frames) && frames.length > 0 ? frames[frames.length - 1] : null;
  const v = last && last.diff ? last.diff.verdict : null;
  if (v && v.winner) {
    return { token: v.phase === 'base' ? 'base' : 'kill', winner: v.winner, phase: v.phase || null };
  }
  if (winner === 'draw') return { token: 'draw', winner: 'draw', phase: null };
  return { token: 'timeout', winner: winner === undefined ? null : winner, phase: null };
}

function resultOfA(winner) {
  if (winner === 'p1') return 'W';
  if (winner === 'p2') return 'L';
  return 'D';
}

/* 种子口径（单一真源）：N=1 时与旧版 seedBase + i*10 + j 逐字相同；N>1 时按块拉开，跨对子不撞车 */
function seedOf(seedBase, seeds, i, j, k) {
  return seedBase + (i * 10 + j) * seeds + k;
}

/* 同一对 (a,b) 的多局聚合（--seeds 的产出）：胜率误差从 ±16% 收到 ±7% 靠的就是它 */
function pairAggregates(matches) {
  const map = new Map();
  for (const m of matches) {
    const key = `${m.a}||${m.b}`;
    let p = map.get(key);
    if (!p) {
      p = { a: m.a, b: m.b, played: 0, W: 0, L: 0, D: 0, seeds: [], ticks: [] };
      map.set(key, p);
    }
    p.played += 1;
    if (m.resultOfA === 'W') p.W += 1; else if (m.resultOfA === 'L') p.L += 1; else p.D += 1;
    if (typeof m.seed === 'number') p.seeds.push(m.seed);
    if (typeof m.ticks === 'number') p.ticks.push(m.ticks);
  }
  return [...map.values()].map((p) => ({
    a: p.a, b: p.b, played: p.played, W: p.W, L: p.L, D: p.D,
    winRateA: p.played ? Math.round((p.W / p.played) * 1000) / 10 : null,
    avgTicks: p.ticks.length ? Math.round((p.ticks.reduce((s, v) => s + v, 0) / p.ticks.length) * 10) / 10 : null,
    seeds: p.seeds,
  }));
}

/* ---------------- 批量通道（--batch） ----------------
 * 只打一个 HTTP 请求：服务端一次装配全部账号（档案/快照/仓库），之后进程内循环跑引擎。
 * 不登录（服务端按昵称/publicId 直接解析档案）、不写 journal、不回传帧（只回 winner/ticks/verdict/replayId），
 * 回放只登记索引 → 点开某场时服务端按 seed 重算。
 */
async function runBatchFlow(ctx) {
  const { base, args, quiet, seeds, seedBase, outAbs, buildsIn, resume, tracePairs } = ctx;
  const t0 = Date.now();
  const builds = buildsIn.map((b) => ({ index: b.index, name: b.name, account: b.account }));
  const pairList = [];
  for (let i = 0; i < builds.length; i += 1) for (let j = i + 1; j < builds.length; j += 1) pairList.push([i, j]);

  // 续跑：按 (i:j) 已完成的场数判断该对子是否跑满
  const doneCount = new Map();
  let previous = null;
  if (resume && fs.existsSync(outAbs)) {
    try {
      previous = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
      for (const m of Array.isArray(previous.matches) ? previous.matches : []) {
        if (!Number.isInteger(m.i) || !Number.isInteger(m.j)) continue;
        const k = `${m.i}:${m.j}`;
        doneCount.set(k, (doneCount.get(k) || 0) + 1);
      }
    } catch (e) {
      log(`续跑   读不了 ${outAbs}（${e.message}）→ 本次全打`);
      previous = null;
      doneCount.clear();
    }
  }
  const pairsToRun = pairList.filter(([i, j]) => (doneCount.get(`${i}:${j}`) || 0) < seeds);
  log(`批量   通道 POST ${base}/api/v1/dev/batch  账号 ${builds.length} 对子 ${pairsToRun.length}/${pairList.length}`
    + `  每对 ${seeds} 个种子（共 ${pairsToRun.length * seeds} 场）`);

  const body = {
    builds: builds.map((b) => ({ name: b.name, key: b.account })),
    pairs: pairsToRun,
    seeds,
    seedBase,
    trace: tracePairs > 0,
  };
  const data = await api(base, 'POST', '/api/v1/dev/batch', { body });
  const netMs = Date.now() - t0;
  const rawMatches = Array.isArray(data.matches) ? data.matches : [];
  const failures = (Array.isArray(data.failures) ? data.failures : []).map((f) => ({
    i: f.i, j: f.j, a: f.a || (builds[f.i] && builds[f.i].name), b: f.b || (builds[f.j] && builds[f.j].name),
    seed: f.seed, code: f.code || 'error', message: f.message || '',
  }));
  const matches = rawMatches.map((m) => ({
    i: m.i, j: m.j,
    a: m.a, b: m.b,
    aPublicId: m.aPublicId, bPublicId: m.bPublicId,
    winner: m.winner === undefined ? null : m.winner,
    resultOfA: resultOfA(m.winner),
    ticks: m.ticks,
    verdict: m.verdict || { token: null, winner: m.winner, phase: null },
    seed: m.seed,
    replayId: m.replayId || null,
    hashA: m.hashA || null, hashB: m.hashB || null,
    aiIdA: m.aiIdA || null, aiIdB: m.aiIdB || null,
    players: m.players || null,
  }));
  // 与旧的 --resume 合并
  if (previous && Array.isArray(previous.matches)) {
    const have = new Set(matches.map((m) => `${m.i}:${m.j}:${m.seed}`));
    for (const m of previous.matches) {
      const k = `${m.i}:${m.j}:${m.seed === undefined ? '' : m.seed}`;
      if (have.has(k)) continue;
      matches.push(m);
    }
    matches.sort((x, y) => (x.i - y.i) || (x.j - y.j) || ((x.seed || 0) - (y.seed || 0)));
  }

  const serverBuilds = Array.isArray(data.builds) ? data.builds : [];
  for (let i = 0; i < builds.length; i += 1) {
    const sb = serverBuilds.find((x) => x.index === i) || {};
    Object.assign(builds[i], {
      publicId: sb.publicId || null, nickname: sb.account || null,
      aiId: sb.aiId || null, programHash: sb.programHash || null,
      slotId: args.slot === undefined ? 'slot1' : String(args.slot), slotName: null,
      roleTemplate: sb.roleTemplate || null,
      skillTemplates: [],
    });
  }
  const uniq = new Map();
  for (const m of rawMatches) for (const s of [['A', m], ['B', m]]) {
    const side = s[0] === 'A' ? { n: m.a, p: m.aPublicId, h: m.hashA, a: m.aiIdA } : { n: m.b, p: m.bPublicId, h: m.hashB, a: m.aiIdB };
    if (side.n) uniq.set(side.n, side);
  }

  const { rows, global } = summarize(builds, matches);
  const pairsAgg = pairAggregates(matches);
  const timing = Object.assign({}, data.timing || {}, { clientWallMs: Date.now() - t0, netMs });

  log('');
  log('build          W-L-D   胜率    平均帧  verdict(kill/base/draw/timeout)   对手强度 强·中·弱（战绩）');
  log('-'.repeat(108));
  for (const r of rows) {
    const vd = r.verdictDist;
    const vText = ['kill', 'base', 'draw', 'timeout'].map((k) => `${k} ${vd[k] || 0}`).join(' / ');
    const s = r.opponentStrength;
    const sText = `强 ${s.strong.W}-${s.strong.L}-${s.strong.D}  中 ${s.medium.W}-${s.medium.L}-${s.medium.D}  弱 ${s.weak.W}-${s.weak.L}-${s.weak.D}`;
    log(`${r.name.padEnd(14)} ${`${r.W}-${r.L}-${r.D}`.padEnd(8)} ${`${r.winRate}%`.padEnd(7)} ${String(r.avgTicks).padStart(6)}  ${vText.padEnd(33)} ${sText}`);
  }
  log('-'.repeat(108));
  log(`全局   ${global.matches} 场（builds=${global.builds}，每对 ${seeds} 个种子）  平均 ${global.avgTicks} 帧`
    + `  胜/负/平 合计 ${global.totalWins}/${global.totalLosses}/${global.totalDraws}`);
  log(`       verdict 分布 ${JSON.stringify(global.verdictDist)}`);
  log(`       不同程序哈希 ${global.distinctProgramHashes}/${global.builds}`);
  if (failures.length) log(`       失败 ${failures.length} 场：${[...new Set(failures.map((f) => f.code))].join(',')}`);
  log(`耗时   服务端总 ${timing.totalMs}ms（装配 ${timing.resolveMs}ms / 引擎 ${timing.runMs}ms / 单场 ${timing.perMatchMs}ms）`
    + `  客户端墙钟 ${timing.clientWallMs}ms`);
  log(`回放   索引 ${data.index ? JSON.stringify(data.index) : '-'}`);

  const payload = {
    tool: 'ai-roundrobin',
    version: 2,
    mode: 'batch',
    generatedAt: new Date().toISOString(),
    base,
    seedBase,
    seeds,
    slot: args.slot === undefined ? 'slot1' : String(args.slot),
    resume,
    manifest: absOf(String(args.manifest)),
    builds: builds.map((b) => ({
      index: b.index, name: b.name, account: b.account, publicId: b.publicId, nickname: b.nickname,
      slotId: b.slotId, slotName: b.slotName, aiId: b.aiId, programHash: b.programHash,
      roleTemplate: b.roleTemplate, skillTemplates: b.skillTemplates,
    })),
    buildsSummary: rows,
    matches,
    pairs: pairsAgg,
    failures,
    summary: global,
    timing,
    traceFiles: [],
  };
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  log(`JSON   ${outAbs}`);
  log(`       ${matches.length} 场 · pairs 聚合 ${pairsAgg.length} 行 · 本次新打 ${rawMatches.length} 场`);
  return global.matches === pairList.length * seeds ? 0 : 1;
}

/* ---------------- 统计 ---------------- */

const STRENGTH_BINS = [
  { key: 'strong', label: '强', min: 60 },
  { key: 'medium', label: '中', min: 34 },
  { key: 'weak', label: '弱', min: 0 },
];

function strengthOf(winRate) {
  for (const bin of STRENGTH_BINS) if (winRate >= bin.min) return bin;
  return STRENGTH_BINS[STRENGTH_BINS.length - 1];
}

function summarize(builds, matches) {
  const byName = new Map(builds.map((b) => [b.name, b]));
  const rec = new Map();
  for (const b of builds) {
    rec.set(b.name, {
      name: b.name, account: b.account, publicId: b.publicId, nickname: b.nickname,
      programHash: b.programHash, aiId: b.aiId, slotId: b.slotId,
      played: 0, W: 0, L: 0, D: 0, ticks: [],
      verdictDist: {}, losses: {}, vs: new Map(),
    });
  }
  const tally = (bucket, key) => { bucket[key] = (bucket[key] || 0) + 1; };
  for (const m of matches) {
    const A = rec.get(m.a);
    const B = rec.get(m.b);
    if (!A || !B) continue;
    for (const [self, foe, res] of [[A, B, m.resultOfA], [B, A, m.resultOfA === 'W' ? 'L' : (m.resultOfA === 'L' ? 'W' : 'D')]]) {
      self.played += 1;
      self.ticks.push(m.ticks || 0);
      if (res === 'W') self.W += 1; else if (res === 'L') self.L += 1; else self.D += 1;
      tally(self.verdictDist, m.verdict.token);
      if (res === 'L') tally(self.losses, `${m.verdict.token}${m.verdict.phase ? `/${m.verdict.phase}` : ''}`);
      const v = self.vs.get(foe.name) || { name: foe.name, W: 0, L: 0, D: 0, ticks: [] };
      if (res === 'W') v.W += 1; else if (res === 'L') v.L += 1; else v.D += 1;
      v.ticks.push(m.ticks || 0);
      self.vs.set(foe.name, v);
    }
  }
  const rows = [];
  for (const b of builds) {
    const r = rec.get(b.name);
    const winRate = r.played ? Math.round((r.W / r.played) * 1000) / 10 : 0;
    const avgTicks = r.ticks.length ? Math.round((r.ticks.reduce((s, v) => s + v, 0) / r.ticks.length) * 10) / 10 : 0;
    rows.push({
      name: r.name, account: r.account, publicId: r.publicId, nickname: r.nickname,
      programHash: r.programHash, aiId: r.aiId, slotId: r.slotId,
      played: r.played, W: r.W, L: r.L, D: r.D, winRate, avgTicks,
      verdictDist: r.verdictDist, losses: r.losses,
      vs: [...r.vs.values()].map((v) => ({
        name: v.name, W: v.W, L: v.L, D: v.D,
        avgTicks: v.ticks.length ? Math.round((v.ticks.reduce((s, x) => s + x, 0) / v.ticks.length) * 10) / 10 : 0,
      })),
    });
  }
  // 对手强度分布：先算每个 build 的整体胜率，再把自己 9 场的对手按对手胜率分档
  const winRateOf = new Map(rows.map((r) => [r.name, r.winRate]));
  for (const r of rows) {
    const buckets = {};
    for (const bin of STRENGTH_BINS) buckets[bin.key] = { label: bin.label, W: 0, L: 0, D: 0, opponents: [] };
    for (const v of r.vs) {
      const bin = strengthOf(winRateOf.get(v.name) === undefined ? 0 : winRateOf.get(v.name));
      buckets[bin.key].W += v.W;
      buckets[bin.key].L += v.L;
      buckets[bin.key].D += v.D;
      buckets[bin.key].opponents.push(`${v.name}(${winRateOf.get(v.name) === undefined ? '?' : winRateOf.get(v.name)}%)`);
    }
    r.opponentStrength = buckets;
  }
  const verdictDist = {};
  const globalLosses = {};
  let totalTicks = 0;
  for (const m of matches) {
    verdictDist[m.verdict.token] = (verdictDist[m.verdict.token] || 0) + 1;
    totalTicks += m.ticks || 0;
  }
  for (const r of rows) for (const k of Object.keys(r.losses)) globalLosses[k] = (globalLosses[k] || 0) + r.losses[k];
  const hashes = new Set(builds.map((b) => b.programHash).filter(Boolean));
  return {
    rows,
    global: {
      builds: builds.length,
      expectedPairs: (builds.length * (builds.length - 1)) / 2,
      matches: matches.length,
      verdictDist,
      avgTicks: matches.length ? Math.round((totalTicks / matches.length) * 10) / 10 : 0,
      lossVerdictDist: globalLosses,
      distinctProgramHashes: hashes.size,
      totalWins: rows.reduce((s, r) => s + r.W, 0),
      totalLosses: rows.reduce((s, r) => s + r.L, 0),
      totalDraws: rows.reduce((s, r) => s + r.D, 0),
    },
  };
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(USAGE); return 0; }
  if (!args.manifest || !args.out) { log('需要 --manifest 和 --out'); log(''); log(USAGE); return 2; }

  const base = args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000';
  const seedBase = Number.parseInt(args['seed-base'] === undefined ? '1000' : args['seed-base'], 10) || 1000;
  const seeds = Math.max(1, Number.parseInt(args.seeds === undefined ? '1' : String(args.seeds), 10) || 1);
  const tracePairs = Math.max(0, Number.parseInt(args['trace-pairs'] === undefined ? '0' : args['trace-pairs'], 10) || 0);
  const framesDir = absOf(args['frames-dir'] === undefined ? 'runs/frames' : String(args['frames-dir']));
  const slotSpec = args.slot === undefined ? 'slot1' : String(args.slot);
  const resume = args.resume === true;
  const quiet = args.quiet === true;
  const outAbs = absOf(String(args.out));
  const tokenCacheFile = args['no-token-cache'] === true
    ? null
    : (args['token-cache'] === undefined ? absOf('runs/.ai-roundrobin-tokens.json') : absOf(String(args['token-cache'])));

  const buildsIn = readManifest(String(args.manifest));
  log(`服务   ${base}`);
  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`       status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);
  const probe = await probeDevMatch(base);
  if (!probe.available) throw new Error(`dev/match 不可用（${probe.reason || '未知'}）：需要服务以 DL_DEV_ROSTER=1 启动`);
  log('       dev/match 可用（DL_DEV_ROSTER=1）');
  log(`清单   ${buildsIn.length} 条：${buildsIn.map((b) => b.name).join(' ')}`);
  if (seeds > 1) log(`多种子 每对 ${seeds} 个种子（seed-base ${seedBase}，第 k 个 = base + (i*10+j)*${seeds} + k）`);

  // --batch：批量通道（一次装配、进程内循环）。不做登录/逐场 HTTP，结果文件照旧写一份。
  if (args.batch === true) {
    return runBatchFlow({
      base, args, quiet, seeds, seedBase, outAbs, buildsIn, resume, tracePairs,
    });
  }

  // ① 每账号只登录一次（缓存复用）
  const cache = loadTokenCache(tokenCacheFile, base);
  const opts = {
    cache,
    loginRetries: Math.max(0, Number.parseInt(args['login-retries'] === undefined ? '3' : args['login-retries'], 10) || 0),
    loginGapMs: Math.max(0, Number.parseInt(args['login-gap-ms'] === undefined ? '0' : args['login-gap-ms'], 10) || 0),
    loginCounter: { count: 0 },
  };
  const builds = [];
  for (const b of buildsIn) {
    const s = await sessionOf(base, b, opts);
    const configs = await listConfigs(base, s.token);
    const slot = pickSlot(configs, slotSpec);
    const ld = slot.loadout && typeof slot.loadout === 'object' ? slot.loadout : null;
    if (!ld || !ld.ai) {
      throw new Error(`${b.name} 的 ${slot.slotId} 没有 AI 程序（先用 tools/ai-build.mjs deploy 部署一次）`);
    }
    const programHash = programHashOf(ld.ai);
    builds.push({
      index: b.index, name: b.name, account: b.account,
      publicId: s.publicId, nickname: s.nickname,
      token: s.token, fromCache: s.fromCache,
      slotId: slot.slotId, slotName: slot.name === undefined ? null : slot.name,
      aiId: ld.aiId || null, programHash,
      roleTemplate: ld.role ? ld.role.templateId : null,
      skillTemplates: Array.isArray(ld.skills) ? ld.skills.map((x) => x && x.templateId) : [],
    });
    log(`build  ${b.name.padEnd(12)} publicId=${String(s.publicId).padEnd(14)} aiId=${String(ld.aiId).padEnd(22)} hash=${programHash.slice(0, 12)}…`
      + `${s.fromCache ? '  (token 缓存)' : ''}`);
  }
  saveTokenCache(tokenCacheFile, cache);

  const dupId = builds.map((b) => b.publicId).filter((v, i, a) => a.indexOf(v) !== i);
  if (dupId.length) throw new Error(`manifest 里有重复账号（publicId 相同）：${[...new Set(dupId)].join(',')}`);
  const hashGroups = new Map();
  for (const b of builds) hashGroups.set(b.programHash, (hashGroups.get(b.programHash) || []).concat(b.name));
  const sameHash = [...hashGroups.entries()].filter(([, names]) => names.length > 1);
  for (const [hash, names] of sameHash) log(`注意   ${names.join(' / ')} 程序哈希相同（${hash.slice(0, 12)}…）：这几套配置打起来是同 AI 互搏`);

  // ② 断点续跑：读已有结果
  const pairList = [];
  for (let i = 0; i < builds.length; i += 1) for (let j = i + 1; j < builds.length; j += 1) pairList.push([i, j]);
  const done = new Map();
  let previous = null;
  if (resume && fs.existsSync(outAbs)) {
    try {
      previous = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
      for (const m of Array.isArray(previous.matches) ? previous.matches : []) {
        if (Number.isInteger(m.i) && Number.isInteger(m.j)) done.set(`${m.i}:${m.j}`, m);
      }
      log(`续跑   已有 ${done.size} 场（${outAbs}），本次只打剩下的 ${pairList.length - done.size} 场`);
    } catch (e) {
      log(`续跑   读不了 ${outAbs}（${e.message}）→ 本次全打`);
      previous = null;
      done.clear();
    }
  }

  // ③ 两两对战（× seeds 个种子）
  const matches = [];
  const failures = [];
  const traceFiles = [];
  let playedNow = 0;
  let ordinal = 0;
  const jobs = [];
  for (const [i, j] of pairList) for (let k = 0; k < seeds; k += 1) jobs.push({ i, j, k, seed: seedOf(seedBase, seeds, i, j, k) });
  for (const job of jobs) {
    const i = job.i, j = job.j, seed = job.seed;
    ordinal += 1;
    const key = seeds === 1 ? `${i}:${j}` : `${i}:${j}:${seed}`;
    const A = builds[i];
    const B = builds[j];
    if (done.has(key)) {
      matches.push(done.get(key));
      if (!quiet) log(`${String(ordinal).padStart(2)}  ${A.name} vs ${B.name}  seed=${seed}  跳过（已有 ${done.get(key).resultOfA}）`);
      continue;
    }
    try {
      const data = await api(base, 'POST', '/api/v1/dev/match', {
        body: { a: A.publicId, b: B.publicId, seed },
      });
      const frames = Array.isArray(data.frames) ? data.frames : [];
      const verdict = verdictOf(frames, data.winner);
      const players = data.players || null;
      const rec = {
        i, j,
        a: A.name, b: B.name,
        aPublicId: A.publicId, bPublicId: B.publicId,
        winner: data.winner === undefined ? null : data.winner,
        resultOfA: resultOfA(data.winner),
        ticks: data.ticks === undefined ? frames.length : data.ticks,
        verdict,
        seed: data.seed === undefined ? seed : data.seed,
        replayId: data.id || null,
        hashA: A.programHash, hashB: B.programHash,
        aiIdA: A.aiId, aiIdB: B.aiId,
        players,
      };
      if (players && players.p1 && players.p1.publicId && players.p1.publicId !== A.publicId) {
        rec.pairingWarning = `服务端 p1=${players.p1.publicId} 与请求 a=${A.publicId} 不一致`;
        log(`       ⚠ ${rec.pairingWarning}`);
      }
      matches.push(rec);
      playedNow += 1;
      if (!quiet) {
        log(`${String(ordinal).padStart(2)}  ${A.name.padEnd(12)} vs ${B.name.padEnd(12)} ${rec.resultOfA}`
          + `  ticks=${String(rec.ticks).padStart(3)}  verdict=${verdict.token}${verdict.phase ? `/${verdict.phase}` : ''}`
          + `  seed=${rec.seed}  replay=${rec.replayId || '-'}`);
      }
      // 前 N 对：把完整 frames 落盘
      if (ordinal <= tracePairs) {
        const file = path.join(framesDir, `pair-${i}-${j}-seed${rec.seed}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify({
          tool: 'ai-roundrobin-trace',
          generatedAt: new Date().toISOString(),
          pair: { i, j, a: A.name, b: B.name, aPublicId: A.publicId, bPublicId: B.publicId },
          battle: { seed: rec.seed, winner: rec.winner, ticks: rec.ticks, verdict: rec.verdict, replayId: rec.replayId },
          programs: { a: { aiId: A.aiId, hash: A.programHash }, b: { aiId: B.aiId, hash: B.programHash } },
          frames,
        }, null, 1)}\n`, 'utf8');
        traceFiles.push(file);
        if (!quiet) log(`      frames → ${file}（${frames.length} 帧）`);
      }
    } catch (e) {
      const code = e instanceof ApiError ? (e.code || String(e.status)) : (e.code || 'error');
      failures.push({
        i, j, a: A.name, b: B.name, seed, code,
        status: e.status || 0, message: e.message, details: e.details || [],
      });
      log(`    ${A.name} vs ${B.name}（seed=${seed}）失败 ${code}: ${e.message}`);
    }
  }

  // ④ 汇总
  matches.sort((x, y) => (x.i - y.i) || (x.j - y.j) || ((x.seed || 0) - (y.seed || 0)));
  const { rows, global } = summarize(builds, matches);
  const pairsAgg = pairAggregates(matches);

  log('');
  log('build          W-L-D   胜率    平均帧  verdict(kill/base/draw/timeout)   对手强度 强·中·弱（战绩）');
  log('-'.repeat(108));
  for (const r of rows) {
    const vd = r.verdictDist;
    const vText = ['kill', 'base', 'draw', 'timeout'].map((k) => `${k} ${vd[k] || 0}`).join(' / ');
    const s = r.opponentStrength;
    const sText = `强 ${s.strong.W}-${s.strong.L}-${s.strong.D}  中 ${s.medium.W}-${s.medium.L}-${s.medium.D}  弱 ${s.weak.W}-${s.weak.L}-${s.weak.D}`;
    log(`${r.name.padEnd(14)} ${`${r.W}-${r.L}-${r.D}`.padEnd(8)} ${`${r.winRate}%`.padEnd(7)} ${String(r.avgTicks).padStart(6)}  ${vText.padEnd(33)} ${sText}`);
  }
  log('-'.repeat(108));
  log(`全局   ${global.matches}/${global.expectedPairs} 场（builds=${global.builds}）  平均 ${global.avgTicks} 帧`
    + `  胜/负/平 合计 ${global.totalWins}/${global.totalLosses}/${global.totalDraws}`);
  log(`       verdict 分布 ${JSON.stringify(global.verdictDist)}`);
  log(`       败因分布   ${JSON.stringify(global.lossVerdictDist)}`);
  log(`       不同程序哈希 ${global.distinctProgramHashes}/${global.builds}${global.distinctProgramHashes === global.builds ? `（${global.builds} 套配置各不相同）` : '（有重复：同 AI 互搏）'}`);
  if (failures.length) log(`       失败请求 ${failures.length} 场：${[...new Set(failures.map((f) => f.code))].join(',')}`);
  if (traceFiles.length) log(`       frames 落盘 ${traceFiles.length} 份 → ${framesDir}`);

  const payload = {
    tool: 'ai-roundrobin',
    version: 2,
    mode: 'http',
    generatedAt: new Date().toISOString(),
    base,
    seedBase,
    seeds,
    slot: slotSpec,
    resume,
    manifest: absOf(String(args.manifest)),
    builds: builds.map((b) => ({
      index: b.index, name: b.name, account: b.account, publicId: b.publicId, nickname: b.nickname,
      slotId: b.slotId, slotName: b.slotName, aiId: b.aiId, programHash: b.programHash,
      roleTemplate: b.roleTemplate, skillTemplates: b.skillTemplates,
    })),
    buildsSummary: rows,
    matches,
    pairs: pairsAgg,
    failures,
    summary: global,
    traceFiles,
  };
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  log(`JSON   ${outAbs}`);
  if (previous && previous.generatedAt) log(`       （本次 = 续跑合并，原文件生成于 ${previous.generatedAt}）`);
  log(`       本次新打 ${playedNow} 场，合计 ${matches.length} 场 · pairs 聚合 ${pairsAgg.length} 行`);

  const allDone = matches.length === pairList.length * seeds;
  return allDone ? 0 : 1;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-roundrobin] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 8)) process.stderr.write(`  - ${d.where || d.path || ''} ${d.code || ''}: ${d.message || ''}\n`);
    }
    if (process.env.AI_ROUNDROBIN_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = e && e.exitCode ? e.exitCode : 1;
  });
