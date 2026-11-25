'use strict';
/* tools/merge-ainodes.cjs —— 一次性数据修复：把档案仓库里的 AI 节点堆叠按「同 nodeId 一条」合并
 *
 * 背景（2026-11-25 需求）：
 *   · `warehouse.buckets.aiNode` 的条目形如 `{uid, kind:'aiNode', nodeId, name, category, quality, count}`；
 *   · 旧 starter 会为同一 nodeId 生成多条（`node_starter_move_1` / `node_starter_move_2`），
 *     开包/战斗掉落的节点入仓时也可能各占一条 → 仓库里同一节点出现多行、编辑器的"拥有数"靠求和兜着。
 *   · 新口径（D-188）：**同 nodeId 只保留一条**，数量累加进 `count`；`aiNode` 桶不占 500 上限。
 *
 * 合并规则：
 *   · 分组键 = `nodeId`（不带品质）。理由：`ai-node-catalog.json` 的 16 个节点每个都有**唯一固定品质**，
 *     "nodeId + quality" 与 "nodeId" 完全等价；若历史数据里同 nodeId 出现不同品质，保留首条品质并按
 *     目录规范化（避免同一节点两行被编辑器重复计数）。
 *   · 保留首条的 `uid`；数量 = 组内 count 之和（缺失/非法 count 按 1）；名称/分类/品质按目录校正。
 *
 * 用法：
 *   node tools/merge-ainodes.cjs                     # 迁移正式 runtime（先备份，再写盘）
 *   node tools/merge-ainodes.cjs --dry-run           # 只统计，不备份不写盘
 *   node tools/merge-ainodes.cjs --data-dir <路径>   # 迁移指定数据目录（隔离副本/线上包）
 *
 * 幂等：已经是"一 nodeId 一条且品质已规范化"的档案 → 不改写、不产生新备份（第二次运行 0 改动）。
 * 备份：<dataDir>/backup-ainodes-<YYYYMMDD-HHMMSS>/players/<shard>/<file>.json（只备份将被改写的档案）。
 * 自检：写盘前逐档案校验"合并前后数量总和相等"；写盘后跑 store 的 `validateArchive`，任何失败都退出码 1。
 * 只处理 `players/<shard>/pl_<hex>.json`；`.corrupt-*` 隔离副本一律不碰。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const archiveMod = require(path.join(ROOT, 'server', 'store', 'archive.js'));
const serviceConfig = require(path.join(ROOT, 'server', 'data', 'service-config.json'));
const NODE_CATALOG = require(path.join(ROOT, 'server', 'data', 'ai-node-catalog.json')).nodes || [];
const NODE_BY_ID = new Map(NODE_CATALOG.map((n) => [n.id, n]));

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
      // 只迁移权威档案；`pl_*.json.corrupt-*` 是恢复过程留下的隔离副本，不碰。
      if (!/^pl_[0-9a-f]+\.json$/.test(name)) continue;
      out.push({ shard: ent.name, name, file: path.join(shard, name) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

// 目录规范化：nodeId 在目录里 → 名称/分类/品质一律取目录（单一数据源）；目录外的历史 nodeId 原样保留
function normalizeAgainstCatalog(stack) {
  const def = NODE_BY_ID.get(stack.nodeId);
  if (!def) return false;
  let changed = false;
  for (const key of ['name', 'category', 'quality']) {
    if (stack[key] !== def[key]) { stack[key] = def[key]; changed = true; }
  }
  return changed;
}

function sumCounts(list) {
  return list.reduce((a, x) => a + archiveMod.aiNodeCountOf(x), 0);
}

const stats = {
  dataDir: DATA_DIR,
  mode: DRY_RUN ? 'dry-run（未写盘）' : 'apply',
  backups: 0,
  backupDir: null,
  filesScanned: 0,
  filesWithAiNode: 0,
  filesChanged: 0,
  accountsChanged: 0,
  parseErrors: 0,
  entriesBefore: 0,
  entriesAfter: 0,
  entriesMerged: 0,
  quantitiesBefore: 0,
  quantitiesAfter: 0,
  countsFixed: 0,
  qualitiesNormalized: 0,
  validateFailures: 0,
  validateErrors: [],
  quantityMismatch: [],
  samples: [],
};

const backupDir = path.join(DATA_DIR, `backup-ainodes-${stamp()}`);

for (const entry of listArchives()) {
  stats.filesScanned += 1;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(entry.file, 'utf8'));
  } catch (err) {
    stats.parseErrors += 1;
    console.error(`[skip] 解析失败 ${entry.shard}/${entry.name}: ${err.message}`);
    continue;
  }
  const buckets = (doc && doc.warehouse && doc.warehouse.buckets) || {};
  const list = buckets.aiNode;
  if (!Array.isArray(list)) continue;
  stats.filesWithAiNode += 1;

  const before = list.length;
  const quantityBefore = sumCounts(list);
  stats.entriesBefore += before;
  stats.quantitiesBefore += quantityBefore;

  const res = archiveMod.mergeAiNodeStacks(list);
  let normalized = 0;
  for (const stack of res.list) {
    if (normalizeAgainstCatalog(stack)) normalized += 1;
  }
  const quantityAfter = sumCounts(res.list);
  const changed = res.after !== before || res.fixed > 0 || normalized > 0;
  if (!changed) {
    stats.entriesAfter += res.after;
    stats.quantitiesAfter += quantityAfter;
    continue;
  }

  // 自检：合并只允许改变"条目数/形态"，不允许改变节点总量
  if (quantityAfter !== quantityBefore) {
    stats.quantityMismatch.push({ file: `${entry.shard}/${entry.name}`, before: quantityBefore, after: quantityAfter });
    stats.entriesAfter += res.after;
    stats.quantitiesAfter += quantityAfter;
    continue;
  }

  stats.filesChanged += 1;
  stats.accountsChanged += 1;
  stats.entriesAfter += res.after;
  stats.quantitiesAfter += quantityAfter;
  stats.entriesMerged += before - res.after;
  stats.countsFixed += res.fixed;
  stats.qualitiesNormalized += normalized;
  if (stats.samples.length < 8) {
    stats.samples.push({
      file: `${entry.shard}/${entry.name}`,
      playerId: doc.playerId,
      username: doc.auth && doc.auth.username ? doc.auth.username : null,
      before, after: res.after,
      merged: before - res.after,
    });
  }

  doc.warehouse.buckets.aiNode = res.list;
  const check = archiveMod.validateArchive(doc, { config: serviceConfig });
  if (!check.ok) {
    stats.validateFailures += 1;
    stats.validateErrors.push({
      file: `${entry.shard}/${entry.name}`,
      errors: check.errors.slice(0, 5).map((e) => `${e.code}: ${e.message}`),
    });
    continue; // 绝不把未通过校验的档案写回
  }
  if (DRY_RUN) continue;

  const backupFile = path.join(backupDir, 'players', entry.shard, entry.name);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.copyFileSync(entry.file, backupFile);
  stats.backups += 1;
  fs.writeFileSync(entry.file, JSON.stringify(doc));
}

if (!DRY_RUN && stats.filesChanged > 0) stats.backupDir = backupDir;

console.log(JSON.stringify(stats, null, 2));

const problems = stats.quantityMismatch.length + stats.validateFailures + stats.parseErrors;
if (problems > 0) {
  console.error(`\n[FAIL] 数量不一致 ${stats.quantityMismatch.length} 个 / validateArchive 失败 ${stats.validateFailures} 个 / 解析失败 ${stats.parseErrors} 个`);
  process.exitCode = 1;
} else if (stats.filesChanged === 0) {
  console.log(`\n[OK] 无需迁移：${stats.filesWithAiNode} 个带 aiNode 的档案都已是「一 nodeId 一条」（幂等）。`);
} else {
  console.log(`\n[OK] 合并完成：${stats.entriesBefore} → ${stats.entriesAfter} 条（并掉 ${stats.entriesMerged} 条），`
    + `${stats.accountsChanged} 个账号；节点总量 ${stats.quantitiesBefore} 保持不变；validateArchive 全部通过。`);
}
