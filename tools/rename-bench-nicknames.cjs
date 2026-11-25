'use strict';
/* tools/rename-bench-nicknames.cjs —— 一次性数据修复：把 400 个注入测试账号的昵称改成 `player`+6 位数字
 *
 * 背景（2026-11-25 需求）：
 *   · 400 个 bench 账号（登录名形如 `g1w2b1` / `p4w1b4`）当前的 nickname 与登录名同形，
 *     一眼就能看出是测试号；用户要求它们看起来像普通玩家。
 *   · 只改 `nickname`；**登录名（auth.username）不变**（玩家/脚本仍用原用户名登录）。
 *
 * 口径：
 *   · 新昵称 = `player` + 6 位数字（000000..999999，与 publicId 同形）；
 *   · **全局唯一**：不与任何账号已有 nickname 重复，也不与任何 publicId 的数字部分重复
 *     （publicId 形如 `player338505`，撞数字会让人分不清昵称与 id）；
 *   · 幂等：nickname 已经是 `^player\d{6}$` 的账号一律跳过（第二次运行 0 改动、不产生新备份）；
 *   · `index.json` 的 players 索引同步更新 nickname（排行榜/登录响应都读它）；
 *     `record.recent` 里已存的历史对手昵称**不改**（历史记录，用户明确口径）；
 *   · 不改任何档案的其它字段（尤其不动 400 套 loadout / 仓库 / 积分）。
 *
 * 用法：
 *   node tools/rename-bench-nicknames.cjs                     # 迁移正式 runtime
 *   node tools/rename-bench-nicknames.cjs --dry-run           # 只打印方案，不备份不写盘
 *   node tools/rename-bench-nicknames.cjs --data-dir <路径>   # 迁移指定数据目录（隔离副本 / 线上包）
 *
 * 备份：<dataDir>/backup-nicknames-<YYYYMMDD-HHMMSS>/
 *         players/<shard>/<file>.json（只备份将被改写的档案）+ index.json
 * 自检：写盘前逐档案跑 store 的 `validateArchive`；写盘后复核"400 条新昵称格式/唯一性/与 publicId 无碰撞"。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const archiveMod = require(path.join(ROOT, 'server', 'store', 'archive.js'));
const fsatomic = require(path.join(ROOT, 'server', 'store', 'fsatomic.js'));
const serviceConfig = require(path.join(ROOT, 'server', 'data', 'service-config.json'));

const ARGV = process.argv.slice(2);
const DRY_RUN = ARGV.includes('--dry-run');

function argValue(name) {
  const i = ARGV.indexOf(name);
  if (i >= 0 && typeof ARGV[i + 1] === 'string' && !ARGV[i + 1].startsWith('--')) return ARGV[i + 1];
  const pref = `${name}=`;
  const hit = ARGV.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : null;
}

const DATA_DIR = path.resolve(argValue('--data-dir') || path.join(ROOT, 'runtime'));
const PLAYERS_DIR = path.join(DATA_DIR, 'players');
const INDEX_FILE = path.join(DATA_DIR, 'index.json');

/* bench 账号的稳定判据 = **登录名**（昵称马上会被改成 player+数字，不能再按昵称认） */
const BENCH_USERNAME_RE = /^[gbpoc]\d+w\d+b\d+$/i;
const PLAYER_NICK_RE = /^player\d{6}$/;
const PUBLIC_ID_RE = /^player(\d{6})$/;

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listArchives() {
  const out = [];
  if (!fs.existsSync(PLAYERS_DIR)) return out;
  for (const ent of fs.readdirSync(PLAYERS_DIR, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const shard = path.join(PLAYERS_DIR, ent.name);
    for (const name of fs.readdirSync(shard)) {
      if (!/^pl_[0-9a-f]+\.json$/.test(name)) continue; // .corrupt-* 隔离副本不碰
      out.push({ shard: ent.name, name, file: path.join(shard, name) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

// ---------- 1) 读取全部档案，收集避让集合 ----------
const archives = [];
const publicIdNumbers = new Set();
const usedNicknames = new Set();
let parseErrors = 0;
for (const entry of listArchives()) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(entry.file, 'utf8'));
  } catch (err) {
    parseErrors += 1;
    console.error(`[skip] 解析失败 ${entry.shard}/${entry.name}: ${err.message}`);
    continue;
  }
  archives.push({ ...entry, doc });
  const m = PUBLIC_ID_RE.exec(String(doc.publicId || ''));
  if (m) publicIdNumbers.add(Number(m[1]));
  if (typeof doc.nickname === 'string' && doc.nickname !== '') usedNicknames.add(doc.nickname);
}

// ---------- 2) 规划新昵称 ----------
const preExistingNicknames = new Set(usedNicknames); // 生成前快照（自检"不撞已有昵称"用）
function unusedNumber() {
  for (let i = 0; i < 1000000; i += 1) {
    const n = crypto.randomInt(0, 1000000);
    if (publicIdNumbers.has(n)) continue;
    const name = `player${String(n).padStart(6, '0')}`;
    if (usedNicknames.has(name)) continue;
    return name;
  }
  throw new Error('可用数字空间耗尽（理论不可能）');
}

const renames = [];
let benchAccounts = 0;
let skippedAlready = 0;
let skippedNonBench = 0;

for (const a of archives) {
  const doc = a.doc;
  const username = doc.auth && typeof doc.auth.username === 'string' ? doc.auth.username : '';
  if (!BENCH_USERNAME_RE.test(username)) { skippedNonBench += 1; continue; }
  benchAccounts += 1;
  const oldNick = typeof doc.nickname === 'string' ? doc.nickname : '';
  if (PLAYER_NICK_RE.test(oldNick)) { skippedAlready += 1; continue; }
  const next = unusedNumber();
  usedNicknames.add(next);
  renames.push({ ...a, username, oldNickname: oldNick, nickname: next });
}

const backupDir = path.join(DATA_DIR, `backup-nicknames-${stamp()}`);
const stats = {
  dataDir: DATA_DIR,
  mode: DRY_RUN ? 'dry-run（未写盘）' : 'apply',
  filesScanned: archives.length,
  parseErrors,
  benchAccounts,
  renamed: renames.length,
  applied: 0,
  skippedAlready,
  skippedNonBench,
  backups: 0,
  backupDir: null,
  indexUpdated: 0,
  validateFailures: 0,
  validateErrors: [],
  uniquenessConflicts: [],
  publicIdConflicts: [],
};

// ---------- 3) 备份 → 写档案 → 同步索引 ----------
let index = null;
try {
  index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
} catch (err) {
  if (fs.existsSync(INDEX_FILE)) console.error(`[warn] index.json 解析失败，将跳过索引同步: ${err.message}`);
  index = null;
}

for (const r of renames) {
  r.doc.nickname = r.nickname;
  const check = archiveMod.validateArchive(r.doc, { config: serviceConfig });
  if (!check.ok) {
    stats.validateFailures += 1;
    stats.validateErrors.push({
      file: `${r.shard}/${r.name}`,
      errors: check.errors.slice(0, 5).map((e) => `${e.code}: ${e.message}`),
    });
    r.skip = true;
    continue;
  }
  if (DRY_RUN) continue;

  const backupFile = path.join(backupDir, 'players', r.shard, r.name);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.copyFileSync(r.file, backupFile);
  stats.backups += 1;
  fs.writeFileSync(r.file, JSON.stringify(r.doc));
  r.mtime = fs.statSync(r.file).mtimeMs;
}

if (!DRY_RUN && renames.some((r) => !r.skip)) {
  stats.backupDir = backupDir;
  if (index && fs.existsSync(INDEX_FILE)) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(INDEX_FILE, path.join(backupDir, 'index.json'));
  }
}

if (!DRY_RUN && index && index.players && typeof index.players === 'object') {  const byFile = new Map(renames.filter((r) => !r.skip).map((r) => [r.doc.playerId, r]));
  for (const a of archives) {
    const pid = a.doc.playerId;
    const entry = index.players[pid];
    if (!entry) continue;
    let touched = false;
    const r = byFile.get(pid);
    if (r && entry.nickname !== r.nickname) { entry.nickname = r.nickname; touched = true; }
    // 幂等复跑时也修正索引漂移（档案是昵称真源）：例如迁移后仍有进程用旧内存写回 index.json
    if (!r && a.doc.nickname !== undefined && entry.nickname !== a.doc.nickname) {
      entry.nickname = a.doc.nickname;
      touched = true;
    }
    // 2026-11-25：索引补 `username`（bench 账号识别改用登录名；见 index-file.entryOf）
    const uname = a.doc.auth && typeof a.doc.auth.username === 'string' ? a.doc.auth.username : null;
    if (uname !== null && entry.username !== uname) { entry.username = uname; touched = true; }
    if (r && r.mtime) { entry.archiveMtime = r.mtime; touched = true; }
    if (touched) stats.indexUpdated += 1;
  }
  if (stats.indexUpdated > 0) {
    fsatomic.writeJsonAtomicSync(INDEX_FILE, index, { pretty: true });
  }
}

// ---------- 4) 输出清单 + 自检 ----------
stats.applied = renames.filter((r) => !r.skip).length;
for (const r of renames) {
  console.log(`${r.skip ? '[skip] ' : ''}${r.username}\t${r.oldNickname || '(空)'} -> ${r.nickname}`);
}

// 写后复核（只针对**本次生成**的昵称）：不撞生成前的已有昵称 / 相互唯一 / 不与 publicId 数字碰撞
const planned = new Set();
for (const r of renames) {
  if (preExistingNicknames.has(r.nickname)) stats.uniquenessConflicts.push({ nickname: r.nickname, reason: 'pre_existing' });
  if (planned.has(r.nickname)) stats.uniquenessConflicts.push({ nickname: r.nickname, reason: 'duplicate_planned' });
  planned.add(r.nickname);
  const m = PUBLIC_ID_RE.exec(r.nickname);
  if (m && publicIdNumbers.has(Number(m[1]))) stats.publicIdConflicts.push({ playerId: r.doc.playerId, nickname: r.nickname });
}

console.log(JSON.stringify(stats, null, 2));

const problems = stats.validateFailures + stats.parseErrors + stats.uniquenessConflicts.length + stats.publicIdConflicts.length;
if (problems > 0) {
  console.error(`\n[FAIL] validateArchive 失败 ${stats.validateFailures} / 解析失败 ${stats.parseErrors} / 昵称重复 ${stats.uniquenessConflicts.length} / 与 publicId 撞号 ${stats.publicIdConflicts.length}`);
  process.exitCode = 1;
} else if (renames.length === 0) {
  console.log(`\n[OK] 无需迁移：${benchAccounts} 个 bench 账号的昵称都已是 player+6 位数字（幂等）。`);
} else if (DRY_RUN) {
  console.log(`\n[OK] dry-run：将改 ${stats.applied} / ${benchAccounts} 个 bench 账号（未写盘）。`);
} else {
  console.log(`\n[OK] 已改 ${stats.applied} / ${benchAccounts} 个 bench 账号昵称；索引更新 ${stats.indexUpdated} 条；`
    + '登录名未变；validateArchive 全部通过；新昵称唯一且未与 publicId 撞号。');
}
