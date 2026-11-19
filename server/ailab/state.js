'use strict';
/* server/ailab/state.js —— AI 试验环境的**独立存档**（L6；与正式档案/战绩完全隔离）
 *
 * 隔离口径（用户要求"数据隔离"）：
 *   · 本文件只写 `<repo>/runtime/ailab/state.json`（runtime/ 已在 .gitignore；可用 DL_AI_LAB_DIR 覆盖）；
 *   · **不碰** 账号档案的战绩/积分/掉落/排位池：不调用 quickmatch / ranked / account 的任何写路径；
 *   · 账号本体仍是**正式账号**（Bearer 鉴权复用 auth 体系），这里只额外记 `ailab: true` 标记与试验数据。
 *
 * 存档内容（用户口径"frames 不落盘"）：
 *   accounts[publicId] = { publicId, playerId, username, ailab:true, loadout, ai, aiHistory[], stats }
 *   rounds[roundId]    = { id, createdAt, seed, durationMs, pool[], matches[] }   ← 只有索引
 *   matches[matchId]   = { id, roundId, a, b, seed, winner, ticks, sides:{a:{loadout,program,programHash}, b:{…}} }
 *     —— 存 **seed + 双方 loadout + 程序**（+hash），不存任何帧；`/frames`、`/events`、`counterfactual`
 *        每次都用同一引擎同 seed 重放（确定性）。
 */
const path = require('node:path');
const fsatomic = require('../store/fsatomic.js');
const astMod = require('../ai/ast.js');
const standard = require('./standard.js');

const STATE_VERSION = 1;
const MAX_ROUNDS = 20;   // 只保留最近 20 轮（更早的轮次与对局索引一起回收，避免存档无限增长）
const MAX_AI_HISTORY = 10;

function repoRoot() {
  return path.join(__dirname, '..', '..');
}

function resolveDir(explicit) {
  if (typeof explicit === 'string' && explicit !== '') return path.resolve(explicit);
  const env = process.env.DL_AI_LAB_DIR;
  if (typeof env === 'string' && env !== '') return path.resolve(env);
  return path.join(repoRoot(), 'runtime', 'ailab');
}

function hashOf(obj) {
  try {
    return astMod.programHash(obj);
  } catch (e) {
    return null;
  }
}

function nowIso(now) {
  const n = typeof now === 'function' ? now() : (typeof now === 'number' ? now : Date.now());
  return new Date(n).toISOString();
}

function createState(options) {
  const opts = options || {};
  const logger = opts.logger || null;
  const dir = resolveDir(opts.dir);
  const file = path.join(dir, 'state.json');
  let db = null;

  function emptyDb() {
    return {
      version: STATE_VERSION, createdAt: nowIso(opts.now), updatedAt: nowIso(opts.now),
      accounts: {}, rounds: {}, matches: {}, pool: [],
    };
  }

  function load() {
    if (db) return db;
    const raw = fsatomic.readJsonSync(file, null);
    if (!raw || typeof raw !== 'object' || raw.version !== STATE_VERSION) {
      db = emptyDb();
      return db;
    }
    db = {
      version: STATE_VERSION,
      createdAt: raw.createdAt || nowIso(opts.now),
      updatedAt: raw.updatedAt || nowIso(opts.now),
      accounts: raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {},
      rounds: raw.rounds && typeof raw.rounds === 'object' ? raw.rounds : {},
      matches: raw.matches && typeof raw.matches === 'object' ? raw.matches : {},
      pool: Array.isArray(raw.pool) ? raw.pool.filter((x) => typeof x === 'string') : [],
    };
    return db;
  }

  function save() {
    const d = load();
    d.updatedAt = nowIso(opts.now);
    fsatomic.writeJsonAtomicSync(file, d, { pretty: false });
    if (logger && typeof logger.info === 'function') {
      logger.debug('ailab', 'ailab.state.save', `ailab 存档已写（accounts=${Object.keys(d.accounts).length}）`, {
        op: 'ailab.save', accounts: Object.keys(d.accounts).length, rounds: Object.keys(d.rounds).length, file,
      });
    }
    return d;
  }

  /* ---------- 账号 ---------- */
  // 首次出现即"开户"：默认配装 + 默认 AI（loop{wait}）+ 全量物品仓库（仓库本身按需重建，不落盘）
  function ensureAccount(input) {
    const d = load();
    const publicId = input && input.publicId;
    if (typeof publicId !== 'string' || publicId === '') return null;
    let acc = d.accounts[publicId];
    if (!acc) {
      const loadout = standard.defaultLoadout();
      const program = loadout.ai;
      acc = {
        publicId,
        playerId: input.playerId || null,
        username: input.username || null,
        ailab: true,
        createdAt: nowIso(opts.now),
        updatedAt: nowIso(opts.now),
        loadout,
        ai: {
          name: '默认（无限循环等待）',
          program,
          ui: standard.defaultBlueprint(),
          programHash: hashOf(program),
          version: astMod.CURRENT_VERSION,
          updatedAt: nowIso(opts.now),
        },
        aiHistory: [],
        stats: { rounds: 0, wins: 0, losses: 0, draws: 0 },
      };
      d.accounts[publicId] = acc;
      save();
    } else {
      // 身份变化（改名/重新登录）时同步元数据，不动试验数据
      let dirty = false;
      if (input.playerId && acc.playerId !== input.playerId) { acc.playerId = input.playerId; dirty = true; }
      if (input.username && acc.username !== input.username) { acc.username = input.username; dirty = true; }
      if (acc.ailab !== true) { acc.ailab = true; dirty = true; }
      if (dirty) save();
    }
    return acc;
  }

  function accountOf(publicId) {
    const d = load();
    return d.accounts[publicId] || null;
  }

  function listAccounts() {
    const d = load();
    const inPool = new Set(d.pool);
    const all = Object.values(d.accounts).filter((a) => a && a.ailab === true);
    const list = inPool.size > 0 ? all.filter((a) => inPool.has(a.publicId)) : all;
    return list.sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : (x.publicId < y.publicId ? -1 : 1)));
  }

  // 池：seed 脚本用它"清空旧池 + 重建为指定的 N 个账号"（用户口径：账号可随时清空重建）
  //   replace=true → 先清空（并把不在新池里的 ailab 账号从本存档中删除，正式账号本体不受影响）
  function setPool(publicIds, replace) {
    const d = load();
    const next = (Array.isArray(publicIds) ? publicIds : []).filter((x) => typeof x === 'string' && x !== '');
    if (replace) {
      const keep = new Set(next);
      for (const pid of Object.keys(d.accounts)) {
        if (!keep.has(pid)) delete d.accounts[pid];
      }
      d.pool = [];
    }
    for (const pid of next) if (!d.pool.includes(pid)) d.pool.push(pid);
    save();
    return d.pool.slice();
  }

  function poolOf() {
    return load().pool.slice();
  }

  // 重置为默认（用户口径：账号可随时清空重建）
  function resetAccount(publicId) {
    const acc = accountOf(publicId);
    if (!acc) return null;
    const loadout = standard.defaultLoadout();
    const program = loadout.ai;
    acc.loadout = loadout;
    acc.ai = {
      name: '默认（无限循环等待）',
      program,
      ui: standard.defaultBlueprint(),
      programHash: hashOf(program),
      version: astMod.CURRENT_VERSION,
      updatedAt: nowIso(opts.now),
    };
    acc.aiHistory = [];
    acc.stats = { rounds: 0, wins: 0, losses: 0, draws: 0 };
    acc.updatedAt = nowIso(opts.now);
    save();
    return acc;
  }

  function saveLoadout(publicId, loadout) {
    const acc = accountOf(publicId);
    if (!acc) return null;
    acc.loadout = loadout;
    acc.updatedAt = nowIso(opts.now);
    save();
    return acc;
  }

  function saveAi(publicId, ai) {
    const acc = accountOf(publicId);
    if (!acc) return null;
    const prev = acc.ai ? acc.ai.programHash : null;
    if (prev && prev !== ai.programHash) {
      acc.aiHistory = [{
        programHash: prev,
        replacedAt: nowIso(opts.now),
        program: acc.ai.program,
        ui: acc.ai.ui || null,
      }].concat(acc.aiHistory || []).slice(0, MAX_AI_HISTORY);
    }
    acc.ai = ai;
    acc.updatedAt = nowIso(opts.now);
    save();
    return acc;
  }

  function bumpStats(publicId, result) {
    const acc = accountOf(publicId);
    if (!acc) return;
    acc.stats = acc.stats || { rounds: 0, wins: 0, losses: 0, draws: 0 };
    acc.stats.rounds += 1;
    if (result === 'win') acc.stats.wins += 1;
    else if (result === 'loss') acc.stats.losses += 1;
    else acc.stats.draws += 1;
  }

  /* ---------- 轮次 / 对局 ---------- */
  function nextSeq(prefix) {
    const d = load();
    let n = 1;
    while (d.rounds[`${prefix}${n}`]) n += 1;
    return n;
  }

  function pruneOldRounds() {
    const d = load();
    const ids = Object.keys(d.rounds).sort((x, y) => {
      const rx = d.rounds[x]; const ry = d.rounds[y];
      return (rx.createdAt < ry.createdAt ? -1 : rx.createdAt > ry.createdAt ? 1 : 0);
    });
    while (ids.length > MAX_ROUNDS) {
      const drop = ids.shift();
      delete d.rounds[drop];
      for (const [mid, m] of Object.entries(d.matches)) {
        if (m && m.roundId === drop) delete d.matches[mid];
      }
    }
  }

  function putRound(round) {
    const d = load();
    d.rounds[round.id] = round;
    pruneOldRounds();
    save();
    return round;
  }

  function putMatch(match) {
    const d = load();
    d.matches[match.id] = match;
    return match;
  }

  function roundOf(id) {
    return load().rounds[id] || null;
  }

  function matchOf(id) {
    return load().matches[id] || null;
  }

  function listRounds(limit) {
    const d = load();
    const out = Object.values(d.rounds).sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1));
    return typeof limit === 'number' && limit > 0 ? out.slice(0, limit) : out;
  }

  return {
    dir, file,
    load, save,
    ensureAccount, accountOf, listAccounts, resetAccount, saveLoadout, saveAi, bumpStats,
    setPool, poolOf,
    nextSeq, putRound, putMatch, roundOf, matchOf, listRounds,
    hashOf, nowIso: () => nowIso(opts.now),
    _reset: () => { db = emptyDb(); save(); },
  };
}

module.exports = { createState, resolveDir, STATE_VERSION, hashOf };
