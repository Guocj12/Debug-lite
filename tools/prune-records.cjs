'use strict';
/* tools/prune-records.cjs —— 一次性迁移：对战记录保留 50 条 + 清空 400 套 bench 账号历史战绩
 *
 * 背景（2026-11-24 需求）：
 *   · 每账号最多保留 50 条对战记录（`server/store/archive.js` 的 `defaultRecentLimit` 已改为 50；
 *     "插入即裁剪"由 pushRecent 保证）。
 *   · 存量档案可能仍有 100 条 → 本脚本按 `at` 倒序保留最新 50 条（同 at 按 seq 大的优先），
 *     再按 seq 升序写回（维持 `record.recent` 的既有不变量：seq 递增、recent[0] = 窗口下界）。
 *   · 400 套 bench 账号（登录名匹配 `[gbpoc]\d+w\d+b\d+`；昵称已改成 player+数字）清空历史战绩：
 *       - `record.recent = []`
 *       - `record.unread = {attack:0, defense:0, fromSeq:max(原 fromSeq, appliedSeq)}`
 *       - `record.stats` 全部归零（攻/防 胜平负）
 *       - `rating.games/wins/losses/draws/streak` 归零，**保留 points / peakPoints**（榜单与种子档位不变）
 *       - `record.historyResetSeq = appliedSeq`：把"已应用水位"以内、但 recent 已清空的战绩标记为
 *         **主动丢弃**，否则重启恢复会按 journal 把历史战绩重新补回来（archive.isRecordApplied）。
 *       - **favorites 不清**（收藏是永久快照，与 recent 独立）。
 *
 * 用法：
 *   node tools/prune-records.cjs            # 执行迁移（先备份，再写盘）
 *   node tools/prune-records.cjs --dry-run  # 只统计，不备份不写盘
 *
 * 幂等：第二次运行所有判据都已满足 → 0 改动、不产生新备份目录。
 * 备份：runtime/backup-records-<ISO 时间戳>/players/<shard>/<file>.json（只备份将被改写的档案）。
 * 只处理 `runtime/players/<shard>/pl_<hex>.json`；`.corrupt-*` 隔离副本一律不碰。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME_DIR = path.join(ROOT, 'runtime');
const PLAYERS_DIR = path.join(RUNTIME_DIR, 'players');
const BENCH_RE = /^[gbpoc]\d+w\d+b\d+$/;
// 2026-11-25：bench 账号昵称已改成 player+数字 → 稳定判据用登录名（旧昵称正则保留兼容）
function isBenchArchive(doc) {
  const uname = doc && doc.auth && typeof doc.auth.username === 'string' ? doc.auth.username : '';
  return BENCH_RE.test(uname) || BENCH_RE.test(String((doc && doc.nickname) || ''));
}
const RECENT_LIMIT = 50;
const DRY_RUN = process.argv.includes('--dry-run');

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function listArchives() {
  const out = [];
  for (const ent of fs.readdirSync(PLAYERS_DIR, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const shardDir = path.join(PLAYERS_DIR, ent.name);
    for (const name of fs.readdirSync(shardDir)) {
      // 只迁移权威档案；`pl_*.json.corrupt-*` 是恢复过程留下的隔离副本，不碰。
      if (!/^pl_[0-9a-f]+\.json$/.test(name)) continue;
      out.push({ shard: ent.name, name, file: path.join(shardDir, name) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

function atOf(entry) {
  return entry && Number.isInteger(entry.at) ? entry.at : 0;
}

function seqOf(entry) {
  return entry && Number.isInteger(entry.seq) ? entry.seq : 0;
}

// 按 at 倒序保留最新 limit 条，再按 seq 升序还原（archive.pushRecent 的不变量）
function pruneRecent(recent, limit) {
  const kept = recent.slice().sort((a, b) => (atOf(b) - atOf(a)) || (seqOf(b) - seqOf(a))).slice(0, limit);
  kept.sort((a, b) => (seqOf(a) - seqOf(b)) || (atOf(a) - atOf(b)));
  return kept;
}

function isZeroStats(stats) {
  if (!stats || typeof stats !== 'object') return true;
  for (const bucket of ['attack', 'defense']) {
    const b = stats[bucket];
    if (!b || typeof b !== 'object') continue;
    if (b.wins !== 0 || b.losses !== 0 || b.draws !== 0) return false;
  }
  return true;
}

function emptyStats() {
  return {
    attack: { wins: 0, losses: 0, draws: 0 },
    defense: { wins: 0, losses: 0, draws: 0 },
  };
}

const stats = {
  mode: DRY_RUN ? 'dry-run（未写盘）' : 'apply',
  files: 0,
  parseErrors: 0,
  benchAccounts: 0,
  clearedAccounts: 0,
  clearedRecords: 0,
  prunedAccounts: 0,
  prunedDropped: 0,
  favoritesFiles: 0,
  favoritesTotal: 0,
  bytesBefore: 0,
  bytesAfter: 0,
  filesChanged: 0,
  backups: 0,
  errors: [],
};

const backupDir = path.join(RUNTIME_DIR, `backup-records-${stamp()}`);
let backupReady = false;

for (const entry of listArchives()) {
  stats.files += 1;
  let before = 0;
  try {
    before = fs.statSync(entry.file).size;
  } catch (err) {
    // 读不到就不处理（下一轮/人工处理）
    stats.errors.push({ file: entry.file, message: `stat: ${err.message}` });
    continue;
  }
  stats.bytesBefore += before;

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(entry.file, 'utf8'));
  } catch (err) {
    stats.parseErrors += 1;
    stats.errors.push({ file: entry.file, message: `parse: ${err.message}` });
    stats.bytesAfter += before;
    continue;
  }

  const rec = doc.record && typeof doc.record === 'object' ? doc.record : (doc.record = {});
  const recent = Array.isArray(rec.recent) ? rec.recent : (rec.recent = []);
  const bench = isBenchArchive(doc);
  if (bench) stats.benchAccounts += 1;
  let changed = false;

  // 新字段：收藏数组（老档案缺省 → 读取端按 [] 处理；迁移顺手补齐，便于统计与后续写入）
  if (!Array.isArray(rec.favorites)) {
    rec.favorites = [];
    changed = true;
  }

  if (bench) {
    if (recent.length > 0) {
      stats.clearedAccounts += 1;
      stats.clearedRecords += recent.length;
      rec.recent = [];
      changed = true;
    }
    const appliedSeq = Number.isInteger(rec.appliedSeq) && rec.appliedSeq >= 0 ? rec.appliedSeq : 0;
    const unread = rec.unread && typeof rec.unread === 'object' ? rec.unread : (rec.unread = {});
    const prevFrom = Number.isInteger(unread.fromSeq) && unread.fromSeq >= 0 ? unread.fromSeq : 0;
    const nextFrom = Math.max(prevFrom, appliedSeq);
    if (unread.attack !== 0 || unread.defense !== 0 || unread.fromSeq !== nextFrom) {
      unread.attack = 0;
      unread.defense = 0;
      unread.fromSeq = nextFrom;
      changed = true;
    }
    if (!isZeroStats(rec.stats)) {
      rec.stats = emptyStats();
      changed = true;
    }
    const rating = doc.rating && typeof doc.rating === 'object' ? doc.rating : null;
    if (rating) {
      if (rating.games !== 0) { rating.games = 0; changed = true; }
      if (rating.wins !== 0) { rating.wins = 0; changed = true; }
      if (rating.losses !== 0) { rating.losses = 0; changed = true; }
      if (rating.draws !== 0) { rating.draws = 0; changed = true; }
      if (rating.streak !== 0) { rating.streak = 0; changed = true; }
    }
    // 历史清空墓碑：seq ≤ appliedSeq 的 battle.recorded 视为已处理（不再由 journal 补回）
    if (rec.historyResetSeq !== appliedSeq) {
      rec.historyResetSeq = appliedSeq;
      changed = true;
    }
  } else if (recent.length > RECENT_LIMIT) {
    stats.prunedAccounts += 1;
    stats.prunedDropped += recent.length - RECENT_LIMIT;
    rec.recent = pruneRecent(recent, RECENT_LIMIT);
    changed = true;
  }

  for (const fav of Array.isArray(rec.favorites) ? rec.favorites : []) {
    if (fav && typeof fav.battleId === 'string' && fav.battleId !== '') stats.favoritesTotal += 1;
  }
  if (Array.isArray(rec.favorites) && rec.favorites.length > 0) stats.favoritesFiles += 1;

  if (!changed) {
    stats.bytesAfter += before;
    continue;
  }
  stats.filesChanged += 1;

  const text = `${JSON.stringify(doc)}\n`;
  const after = Buffer.byteLength(text);
  if (DRY_RUN) {
    stats.bytesAfter += after;
    continue;
  }

  // 先备份（保留分片目录结构），再原子替换（写临时文件 → rename）
  const backupFile = path.join(backupDir, 'players', entry.shard, entry.name);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.copyFileSync(entry.file, backupFile);
  stats.backups += 1;
  backupReady = true;

  const tmp = `${entry.file}.prune-tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, entry.file);
  stats.bytesAfter += after;
}

const report = {
  ...stats,
  backupDir: DRY_RUN || !backupReady ? null : backupDir,
  recentLimit: RECENT_LIMIT,
  note: 'bench 账号：保留 points/peakPoints，清空 recent/unread/stats 与 rating 场次计数；favorites 不清',
};
console.log(JSON.stringify(report, null, 2));

if (stats.parseErrors > 0 || stats.errors.length > 0) {
  console.error(`\n[FAIL] 有 ${stats.parseErrors + stats.errors.length} 个档案读取/解析失败，见 errors`);
  process.exitCode = 1;
} else if (stats.clearedRecords > 0 || stats.prunedDropped > 0) {
  console.log(`\n[OK] 清空 ${stats.clearedAccounts} 个 bench 账号 / ${stats.clearedRecords} 条战绩；`
    + `裁剪 ${stats.prunedAccounts} 个账号 / ${stats.prunedDropped} 条；剩余收藏 ${stats.favoritesTotal} 条。`);
} else {
  console.log('\n[OK] 已是最新状态：0 改动（幂等）。');
}
