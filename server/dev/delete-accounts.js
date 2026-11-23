'use strict';
/* server/dev/delete-accounts.js —— 开发用：按**精确用户名**删除测试账号（仅 `DL_DEV_ROSTER=1` 可用）
 *
 * HTTP：POST /api/v1/dev/delete-accounts（server/index.js 的 dev 路由，默认 404）
 *   body: { usernames:["btier1",…], dryRun?:true, reason?:string }
 *   → { dryRun, dataDir, requested, count, plan?, removed:[{username,playerId,publicId,tier,file,fileDeleted,
 *        tombstone,indexRemoved,loadArchiveNull}], files:[…], journal:{seqBefore,seqAfter,appended} }
 *
 * 安全边界（重要）：
 *   · **只删 body.usernames 里逐个列出的用户名**（大小写不敏感、精确匹配 archive.auth.usernameLower），
 *     不实现任何通配/正则/前缀匹配；用户名只允许 [A-Za-z0-9_.-]，含通配字符直接 400；
 *   · 先全量解析（dryRun 可只解析并打印 publicId / 档案路径）→ 只要有一个用户名不存在就 **404 且一个都不删**
 *     （避免"删一半"的意外）；
 *   · 实际删除走 `store.removeArchive(playerId)`（server/store/ledger.js `player.removed` 墓碑）：
 *       ① journal 追加墓碑 → ② 删该玩家的**单个** `players/<shard>/pl_*.json` 文件 →
 *       ③ 失效档案缓存 → ④ 摘掉派生索引条目 → ⑤ 记内存墓碑水位。
 *     重启恢复/索引重建时按 seq 重放 journal，末尾墓碑生效 → **不会复活**（D-134）。
 *   · 每个账号删除后调用 `options.releaseUsername(playerId)`（server/auth.js 注入）摘除进程内
 *     usernameIndex，否则同名注册会一直 409 到重启为止（本次缺陷）。
 *   · 绝不删除分片目录（同目录还有其它账号），也不碰快照/仓库/journal 段文件。
 *   · 删除后逐个断言：档案文件不存在、loadArchive() === null、索引无该 playerId；任一不满足 → 500 报告。
 */
const fs = require('node:fs');
const path = require('node:path');
const { nullLogger } = require('../../shared/log.js');
const archiveMod = require('../store/archive.js');

const MAX_ACCOUNTS = 64;
const DEFAULT_REASON = 'dev delete test accounts';
const USERNAME_RE = /^[A-Za-z0-9_.-]+$/;

// 与 dev/roster、dev/match、dev/grant-items 同一个开发闸门
function enabledIn(env) {
  const e = env || process.env;
  return String(e.DL_DEV_ROSTER || '') === '1';
}

// usernames → 去重后的小写名（保持入参顺序）；任何非法形状 → { error }
function parseNames(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'usernames 必须是非空字符串数组' };
  if (raw.length > MAX_ACCOUNTS) return { error: `一次最多删除 ${MAX_ACCOUNTS} 个账号（收到 ${raw.length}）` };
  const names = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { error: 'usernames 只能包含字符串' };
    const name = item.trim();
    if (name === '') return { error: 'usernames 不能包含空字符串' };
    // 删除范围钉死为字面用户名：拒绝任何可能被误读成"模式"的字符
    if (!USERNAME_RE.test(name)) return { error: `用户名 ${name} 含非法字符（只接受字面用户名 [A-Za-z0-9_.-]）` };
    const lower = name.toLowerCase();
    if (!names.includes(lower)) names.push(lower);
  }
  return { names };
}

async function findPlayerIdByUsername(store, lower) {
  for (const pid of store.listPlayerIds()) {
    const a = await store.loadArchive(pid);
    const got = a && a.auth && a.auth.usernameLower;
    if (typeof got === 'string' && got.toLowerCase() === lower) return pid;
  }
  return null;
}

// 解析目标：返回 { targets:[{…,file}], missing:[lower] }。只读，不写盘。
async function resolveTargets(store, names, resolvePlayerId) {
  const targets = [];
  const missing = [];
  for (const lower of names) {
    let playerId = typeof resolvePlayerId === 'function' ? resolvePlayerId(lower) : null;
    if (!playerId && typeof resolvePlayerId !== 'function') {
      playerId = await findPlayerIdByUsername(store, lower);
    }
    const archive = playerId ? await store.loadArchive(playerId) : null;
    const got = archive && archive.auth && archive.auth.usernameLower;
    // 双重校验：解析结果必须真的对应这个用户名（拒绝索引陈旧/张冠李戴）
    if (!archive || typeof got !== 'string' || got.toLowerCase() !== lower) {
      missing.push(lower);
      continue;
    }
    const file = path.join(store.dataDir, archiveMod.archiveRelPath(archive.playerId));
    targets.push({
      username: lower,
      playerId: archive.playerId,
      publicId: archive.publicId === undefined ? null : archive.publicId,
      nickname: archive.nickname === undefined ? null : archive.nickname,
      tier: archive.progress && archive.progress.tier ? archive.progress.tier : null,
      appliedSeq: archive.record && Number.isInteger(archive.record.appliedSeq) ? archive.record.appliedSeq : null,
      file,
      fileExisted: fs.existsSync(file),
    });
  }
  return { targets, missing };
}

/**
 * deleteAccounts({ store, logger?, env?, usernames, dryRun?, reason?, resolvePlayerId?, releaseUsername? })
 *   → { status, data?, code?, message?, details? }（与 admin.js 同形状，供 index.js respond() 使用）
 *   dryRun=true 只解析并回带 plan（publicId / 档案路径），不写任何文件。
 *   releaseUsername(playerId) 可选：删除成功后释放 auth 的用户名占用（server/index.js 注入）。
 */
async function deleteAccounts(options) {
  const o = options || {};
  const log = o.logger || nullLogger;
  const store = o.store;
  if (!enabledIn(o.env)) {
    return { status: 404, code: 'unknown_endpoint', message: '未知端点 POST /api/v1/dev/delete-accounts' };
  }
  if (!store || typeof store.removeArchive !== 'function' || typeof store.listPlayerIds !== 'function') {
    return { status: 503, code: 'store_unavailable', message: '存储层未开启或不支持 removeArchive（需要已装配的 store 适配器）' };
  }
  const parsed = parseNames(o.usernames);
  if (parsed.error) return { status: 400, code: 'bad_request', message: parsed.error };
  const { names } = parsed;

  const { targets, missing } = await resolveTargets(store, names, o.resolvePlayerId);
  if (missing.length > 0) {
    // 全有或全无：只要有一个对不上就一个都不删
    return {
      status: 404,
      code: 'username_not_found',
      message: `以下用户名不存在（本次未删除任何账号）：${missing.join(', ')}`,
      details: missing.map((name) => ({ path: 'usernames', code: 'username_not_found', message: name })),
    };
  }

  const plan = targets.map((t) => ({
    username: t.username, playerId: t.playerId, publicId: t.publicId,
    nickname: t.nickname, tier: t.tier, file: t.file, fileExisted: t.fileExisted,
  }));
  if (o.dryRun === true) {
    for (const t of targets) {
      log.info('store', 'store.read', `dev 待删账号 ${t.publicId}（${t.username}，player=${t.playerId}，tier=${t.tier}）→ ${t.file}`, {
        op: 'devDeleteAccounts', dryRun: true, username: t.username, playerId: t.playerId,
        publicId: t.publicId, tier: t.tier, file: t.file,
      });
    }
    return {
      status: 200,
      data: {
        dryRun: true, dataDir: store.dataDir, requested: names, count: targets.length, plan,
        removed: [], files: [], journal: null,
      },
    };
  }

  const seqBefore = typeof store.maxSeq === 'function' ? store.maxSeq() : null;
  const removed = [];
  const files = [];
  const bad = [];
  for (const t of targets) {
    log.warn('store', 'store.player.removed',
      `dev 删除账号 ${t.publicId}（${t.username}，player=${t.playerId}，tier=${t.tier}）→ ${t.file}`, {
        op: 'devDeleteAccounts', dryRun: false, username: t.username, playerId: t.playerId,
        publicId: t.publicId, tier: t.tier, file: t.file, appliedSeq: t.appliedSeq,
      });
    // 墓碑路径：append(player.removed) → apply（删文件 / 清缓存 / 摘索引 / 记水位）
    const tombstone = await store.removeArchive(t.playerId, { reason: o.reason || DEFAULT_REASON });
    // 关键：同步释放 auth 的进程内用户名索引，否则同进程内同名注册仍 409（需重启才恢复）
    const usernameReleased = typeof o.releaseUsername === 'function' ? await o.releaseUsername(t.playerId) : null;
    const fileDeleted = !fs.existsSync(t.file);
    const after = await store.loadArchive(t.playerId);
    const indexRemoved = store.index && typeof store.index.has === 'function' ? store.index.has(t.playerId) === false : null;
    const row = {
      username: t.username, playerId: t.playerId, publicId: t.publicId, nickname: t.nickname,
      tier: t.tier, file: t.file, fileDeleted, tombstone: tombstone === true,
      indexRemoved, loadArchiveNull: after === null, usernameReleased,
    };
    removed.push(row);
    files.push(t.file);
    if (row.tombstone !== true || row.fileDeleted !== true || row.loadArchiveNull !== true || row.indexRemoved === false) {
      bad.push(row);
    }
    log.warn('store', 'store.player.removed',
      `dev 删除完成 ${t.publicId}（${t.username}）：fileDeleted=${fileDeleted} tombstone=${row.tombstone} indexRemoved=${row.indexRemoved}`, {
        op: 'devDeleteAccounts', username: t.username, playerId: t.playerId, publicId: t.publicId,
        file: t.file, fileDeleted, tombstone: row.tombstone, indexRemoved: row.indexRemoved,
      });
  }
  const seqAfter = typeof store.maxSeq === 'function' ? store.maxSeq() : null;
  const journal = {
    seqBefore, seqAfter,
    appended: Number.isInteger(seqBefore) && Number.isInteger(seqAfter) ? seqAfter - seqBefore : null,
  };
  if (bad.length > 0) {
    return {
      status: 500,
      code: 'delete_verify_failed',
      message: `删除后校验失败 ${bad.length} 个（详见 details）`,
      details: bad.map((r) => ({ path: r.file, code: 'delete_verify_failed', message: `tombstone=${r.tombstone} fileDeleted=${r.fileDeleted} loadArchiveNull=${r.loadArchiveNull} indexRemoved=${r.indexRemoved}` })),
      data: { dryRun: false, dataDir: store.dataDir, requested: names, count: removed.length, removed, files, journal },
    };
  }
  return {
    status: 200,
    data: {
      dryRun: false, dataDir: store.dataDir, requested: names, count: removed.length,
      removed, files, journal,
    },
  };
}

module.exports = {
  MAX_ACCOUNTS,
  DEFAULT_REASON,
  enabledIn,
  parseNames,
  resolveTargets,
  deleteAccounts,
};
