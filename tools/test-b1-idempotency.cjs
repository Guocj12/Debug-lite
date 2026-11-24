#!/usr/bin/env node
'use strict';
/* tools/test-b1-idempotency.cjs —— B1 验收：journal 流式化 + battles 有界后的 battleId 幂等
 *
 * 证明三件事（在**临时数据副本**上；不碰正式 runtime）：
 *   1) 同一 battleId 连续提交两次 → 第二次 duplicate=true、applied=0、seq/积分/日志行数都不变。
 *   2) battles 内存索引有界（N=1 重启后 stats().journal.battles === 1，老记录已被挤出）。
 *   3) 被挤出后重复提交同一 battleId → **回查磁盘**（battleDiskLookups≥1）仍判 duplicate=true，
 *      积分/seq/日志行数仍不变（不重复结算）。
 *
 * 用法：
 *   node tools/test-b1-idempotency.cjs                        # 默认从 <repo>/runtime 复制到 runtime/_b1-test
 *   node tools/test-b1-idempotency.cjs --source <dir> --tmp <dir> --keep
 * 退出码 0 = 全部通过。
 */

const fs = require('node:fs');
const path = require('node:path');
const storeMod = require('../server/store/index.js');
const { nullLogger } = require('../shared/log.js');

const REPO = path.join(__dirname, '..');
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail === undefined ? null : detail });
  if (!cond) console.error(`FAIL ${name}${detail === undefined ? '' : ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--source') { out.source = argv[i + 1]; i += 1; } else if (argv[i] === '--tmp') { out.tmp = argv[i + 1]; i += 1; } else if (argv[i] === '--keep') out.keep = true;
  }
  return out;
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (err) { /* 忽略 */ }
}

function copyData(src, dst) {
  rmrf(dst);
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ['journal', 'players', 'snapshots']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dst, name), { recursive: true });
  }
  for (const name of ['index.json', 'sessions.json']) {
    const from = path.join(src, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dst, name));
  }
  const lock = path.join(dst, 'lock');
  if (fs.existsSync(lock)) rmrf(lock);
}

function journalBytes(dir) {
  let total = 0;
  const jdir = path.join(dir, 'journal');
  if (!fs.existsSync(jdir)) return 0;
  for (const f of fs.readdirSync(jdir)) {
    if (f.endsWith('.jsonl')) total += fs.statSync(path.join(jdir, f)).size;
  }
  return total;
}

async function pickPlayers(store) {
  const ids = store.index.playerIds();
  const picked = [];
  for (const id of ids) {
    const archive = await store.loadArchive(id);
    if (!archive || !archive.rating || archive.flags && archive.flags.isBot === true) continue;
    picked.push({ id, points: archive.rating.points });
    if (picked.length === 2) return picked;
  }
  return picked;
}

function battleInput(p1, p2, battleId) {
  return {
    battleId,
    mode: 'ranked',
    at: Date.now(),
    seed: 20261124,
    verdict: { winner: 'p1', reason: 'b1-idempotency-test', ticks: 120 },
    p1: { playerId: p1.id, pointsBefore: p1.points, pointsAfter: p1.points, result: 'win' },
    p2: { playerId: p2.id, pointsBefore: p2.points, pointsAfter: p2.points, result: 'loss' },
  };
}

async function pointsOf(store, playerId) {
  const a = await store.loadArchive(playerId);
  return a && a.rating ? a.rating.points : null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = path.resolve(args.source || path.join(REPO, 'runtime'));
  const tmp = path.resolve(args.tmp || path.join(REPO, 'runtime', '_b1-test'));
  console.log(`[b1] 复制数据副本：${source} → ${tmp}`);
  copyData(source, tmp);

  const battleId = `b_b1test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const silent = nullLogger;
  let store = null;
  try {
    store = storeMod.createStore({
      dataDir: tmp, logger: silent, lock: false,
      config: { journal: { battleIndexSize: 5000 } },
    });
    const t0 = Date.now();
    await store.open();
    console.log(`[b1] open #1 ${Date.now() - t0}ms，journal seq=${store.maxSeq()}，battles=${store.stats().journal.battles}`);

    const players = await pickPlayers(store);
    check('找到两个可结算的测试账号', players.length === 2, players.map((p) => p.id));

    const input = battleInput(players[0], players[1], battleId);
    const seqBefore = store.maxSeq();
    const bytesBefore = journalBytes(tmp);

    const r1 = await store.settleBattle(input);
    check('首次提交 duplicate=false', r1.duplicate === false, r1.duplicate);
    check('首次提交 applied≥1', r1.applied >= 1, r1.applied);
    const p1After1 = await pointsOf(store, players[0].id);
    const p2After1 = await pointsOf(store, players[1].id);
    const seqAfter1 = store.maxSeq();
    const bytesAfter1 = journalBytes(tmp);
    check('首次提交写入了 journal（seq 前进）', seqAfter1 === seqBefore + 1, { seqBefore, seqAfter1 });

    // ---- 验收 1：同一 battleId 连续提交两次 ----
    const r2 = await store.settleBattle(input);
    check('第二次提交 duplicate=true', r2.duplicate === true, r2.duplicate);
    check('第二次提交 applied=0', r2.applied === 0, r2.applied);
    check('第二次提交 seq 不变（未重复记账）', store.maxSeq() === seqAfter1, { before: seqAfter1, after: store.maxSeq() });
    check('第二次提交 journal 字节数不变', journalBytes(tmp) === bytesAfter1, { bytesAfter1, now: journalBytes(tmp) });
    check('第二次提交 p1 积分不变', (await pointsOf(store, players[0].id)) === p1After1, { p1After1 });
    check('第二次提交 p2 积分不变', (await pointsOf(store, players[1].id)) === p2After1, { p2After1 });
    const journalBytesAfterSecond = journalBytes(tmp);
    await store.close();
    store = null;

    // ---- 验收 2/3：N=1 重启 → 记录被挤出 → 磁盘回查仍幂等 ----
    store = storeMod.createStore({
      dataDir: tmp, logger: silent, lock: false,
      config: { journal: { battleIndexSize: 1 } },
    });
    await store.open();
    const jstats = store.stats().journal;
    console.log(`[b1] open #2（battleIndexSize=1），battles=${jstats.battles}，fingerprints=${jstats.battleFingerprints}`);
    check('battles 内存索引有界（N=1 → size≤1）', jstats.battles <= 1, jstats.battles);
    check('指纹集合仍覆盖全量 battleId', jstats.battleFingerprints > 1, jstats.battleFingerprints);

    // 让目标 battleId 真正被挤出：再结算一场**更新**的对局（N=1 → 只保留最新的那一条）
    const evictorId = `${battleId}_evictor`;
    const evictor = battleInput(players[0], players[1], evictorId);
    evictor.verdict = { winner: 'p2', reason: 'evictor', ticks: 90 };
    evictor.p1 = { ...evictor.p1, result: 'loss' };
    evictor.p2 = { ...evictor.p2, result: 'win' };
    const rEvict = await store.settleBattle(evictor);
    check('挤出用对局结算成功（非重复）', rEvict.duplicate === false, rEvict.duplicate);
    check('挤出后内存索引仍 ≤1', store.stats().journal.battles <= 1, store.stats().journal.battles);

    const seqBeforeR3 = store.maxSeq();
    const bytesBeforeR3 = journalBytes(tmp);
    const p1BeforeR3 = await pointsOf(store, players[0].id);
    const p2BeforeR3 = await pointsOf(store, players[1].id);
    const lookupsBefore = store.stats().journal.battleDiskLookups;
    const r3 = await store.settleBattle(input);
    const jstats3 = store.stats().journal;
    check('挤出后重复提交 duplicate=true', r3.duplicate === true, r3.duplicate);
    check('挤出后重复提交 applied=0', r3.applied === 0, r3.applied);
    check('挤出后重复提交触发磁盘回查', jstats3.battleDiskLookups > lookupsBefore,
      { before: lookupsBefore, after: jstats3.battleDiskLookups });
    check('挤出后重复提交 seq 不变', store.maxSeq() === seqBeforeR3, { expected: seqBeforeR3, actual: store.maxSeq() });
    check('挤出后重复提交 journal 字节数不变', journalBytes(tmp) === bytesBeforeR3,
      { expected: bytesBeforeR3, actual: journalBytes(tmp) });
    check('挤出后重复提交 p1 积分不变', (await pointsOf(store, players[0].id)) === p1BeforeR3, { p1BeforeR3 });
    check('挤出后重复提交 p2 积分不变', (await pointsOf(store, players[1].id)) === p2BeforeR3, { p2BeforeR3 });
    await store.close();
    store = null;
  } finally {
    if (store) { try { await store.close(); } catch (err) { /* 忽略 */ } }
    if (!args.keep) rmrf(tmp);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[b1] ${failed.length === 0 ? 'PASS' : 'FAIL'}：${results.length - failed.length}/${results.length} 项通过`);
  console.log(JSON.stringify({ battleId, checks: results }, null, 2));
  return failed.length === 0 ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('[b1] 测试异常：', err && err.stack || err);
  process.exit(1);
});
