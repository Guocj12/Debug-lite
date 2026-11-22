/* =====================================================================
   tier-stats-export.mjs —— 导出「每名玩家的战绩计数」给段位排行榜用
   ---------------------------------------------------------------------
   背景（2026-11-21）：锦标赛入口页要显示「胜率 / 胜-负-平」，而
   `GET /api/v1/leaderboard` 的行只有 {rank, publicId, nickname, points, tier,
   tierUpdatedAt}（server/store/index-file.js board()），没有胜负计数。
   服务端要带这三个字段必须改 store/index-file.js + 重启服务；本仓库当前
   的运行实例不允许重启，所以这里把档案里的权威计数（archive.rating.*）
   导出一张只读快照，供 public/ui/tournament.js 按 publicId join。

   用法：node tools/tier-stats-export.mjs [--data <runtimeDir>] [--out <file>]
        默认 --data <repo>/runtime --out <repo>/public/ui/tier-stats.json

   字段（最小集）：
     { generatedAt, seq?, players: { "<publicId>": { w, l, d, g, tier, nick } } }
   ===================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const dataDir = path.resolve(arg('--data', path.join(ROOT, 'runtime')));
const outFile = path.resolve(arg('--out', path.join(ROOT, 'public', 'ui', 'tier-stats.json')));

function walk(dir, out) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else if (e.isFile() && e.name.endsWith('.json')) out.push(abs);
  }
  return out;
}

const playersDir = path.join(dataDir, 'players');
const files = walk(playersDir, []);
const players = {};
let skipped = 0;

for (const file of files) {
  let a = null;
  try { a = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { skipped += 1; continue; }
  const publicId = a && a.publicId;
  const rating = (a && a.rating) || null;
  if (!publicId || !rating) { skipped += 1; continue; }
  const w = Number.isInteger(rating.wins) ? rating.wins : 0;
  const l = Number.isInteger(rating.losses) ? rating.losses : 0;
  const d = Number.isInteger(rating.draws) ? rating.draws : 0;
  const g = Number.isInteger(rating.games) ? rating.games : (w + l + d);
  players[publicId] = {
    w, l, d, g,
    tier: (a.progress && a.progress.tier) || null,
    nick: a.nickname || null,
  };
}

const payload = { generatedAt: Date.now(), source: 'runtime/players/**/*.json · archive.rating', players };
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(payload), 'utf8');

const byTier = {};
Object.values(players).forEach((p) => { byTier[p.tier || '?'] = (byTier[p.tier || '?'] || 0) + 1; });
const withGames = Object.values(players).filter((p) => p.g > 0).length;
console.log(`已导出 ${Object.keys(players).length} 名玩家（有战绩 ${withGames} 名，跳过 ${skipped} 个文件）`);
console.log('分段位：', JSON.stringify(byTier));
console.log('输出：', outFile, fs.statSync(outFile).size + ' B');
