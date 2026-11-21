#!/usr/bin/env node
/**
 * 归档一代 AI：把这一代玩家的配置、程序、对局结果、以及账号清单
 * 复制到 runs/generations/gen<N>/，保证每一代都能被完整复现与对比。
 *
 * 用法:
 *   node tools/ai-archive-gen.mjs --gen 1 --players N1,N2,N3,N4,N5,N6,N7,N8 \
 *        --results runs/round19_40x780x5.json [--note "第一代基线"]
 *
 * 产出:
 *   runs/generations/gen1/
 *     manifest.json        每套配置的账号/程序哈希/来源玩家/战绩
 *     loadouts/<player>.json
 *     programs/<player>-bN.js
 *     results.json         该代对局结果（复制）
 *     README.md            人类可读摘要
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const GEN_DIR = path.join(ROOT, 'runs', 'generations');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const gen = arg('gen');
const players = (arg('players', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const resultsFile = arg('results', '');
const note = arg('note', '');

if (!gen || !players.length) {
  console.error('用法: node tools/ai-archive-gen.mjs --gen N --players N1,N2,... [--results FILE] [--note TEXT]');
  process.exit(2);
}

const outDir = path.join(GEN_DIR, 'gen' + gen);
fs.mkdirSync(path.join(outDir, 'loadouts'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'programs'), { recursive: true });

const results = resultsFile && fs.existsSync(resultsFile)
  ? JSON.parse(fs.readFileSync(resultsFile, 'utf8'))
  : null;
const byBuild = new Map();
if (results && Array.isArray(results.buildsSummary)) {
  for (const b of results.buildsSummary) {
    byBuild.set(b.name, {
      W: b.W, L: b.L, D: b.D, winRate: b.winRate,
      avgTicks: b.avgTicks, programHash: b.programHash, publicId: b.publicId,
    });
  }
}

const manifest = {
  generation: Number(gen),
  note,
  createdAt: new Date().toISOString(),
  resultsFile: resultsFile || null,
  matches: results ? results.matches : null,
  builds: [],
};

for (const p of players) {
  const lo = path.join(ROOT, 'runs', p, '03-loadouts.json');
  if (fs.existsSync(lo)) fs.copyFileSync(lo, path.join(outDir, 'loadouts', p + '.json'));
  for (let i = 1; i <= 5; i++) {
    const prog = path.join(ROOT, 'programs', `${p}-b${i}.js`);
    const name = `${p}-b${i}`;
    if (fs.existsSync(prog)) fs.copyFileSync(prog, path.join(outDir, 'programs', `${p}-b${i}.js`));
    const rec = byBuild.get(name) || {};
    manifest.builds.push({
      build: name,
      player: p,
      account: name,
      password: `Build_${p}_2026`,
      program: fs.existsSync(prog) ? `programs/${p}-b${i}.js` : null,
      loadout: fs.existsSync(lo) ? `loadouts/${p}.json` : null,
      ...rec,
    });
  }
}

if (resultsFile && fs.existsSync(resultsFile)) {
  fs.copyFileSync(resultsFile, path.join(outDir, 'results.json'));
}

fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1), 'utf8');

// README：人类可读摘要
const lines = [];
lines.push(`# 第 ${gen} 代 AI 存档`);
lines.push('');
if (note) lines.push(`- 备注：${note}`);
lines.push(`- 归档时间：${manifest.createdAt}`);
lines.push(`- 玩家：${players.join(', ')}（每人 5 套，共 ${manifest.builds.length} 套）`);
if (manifest.matches) lines.push(`- 本代对局：${manifest.matches} 场`);
lines.push('');
lines.push('## 配置与战绩');
lines.push('');
lines.push('| 配置 | 账号 | 胜-负-平 | 胜率 | 平均帧 | 程序哈希 |');
lines.push('|---|---|---|---|---|---|');
const sorted = manifest.builds.slice().sort((a, b) => (b.winRate || 0) - (a.winRate || 0));
for (const b of sorted) {
  const rec = b.W === undefined ? '—' : `${b.W}-${b.L}-${b.D}`;
  const wr = b.winRate === undefined ? '—' : b.winRate.toFixed(1) + '%';
  const tk = b.avgTicks === undefined ? '—' : b.avgTicks.toFixed(1);
  lines.push(`| ${b.build} | ${b.account} | ${rec} | ${wr} | ${tk} | ${(b.programHash || '—').slice(0, 12)} |`);
}
lines.push('');
lines.push('## 复现方式');
lines.push('');
lines.push('```bash');
lines.push('# 1) 账号与配装（若账号已存在可跳过）');
lines.push('node tools/ai-build.mjs create --name ' + manifest.builds[0].account + ' --password ' + manifest.builds[0].password);
lines.push('# 2) 按 loadouts/ 下的快照还原配装（见各 player 的 03-loadouts.json）');
lines.push('# 3) 部署程序');
lines.push('node tools/ai-build.mjs deploy --name ' + manifest.builds[0].account + ' --password ' + manifest.builds[0].password + ' --program programs/' + manifest.builds[0].player + '-b1.js');
lines.push('```');
fs.writeFileSync(path.join(outDir, 'README.md'), lines.join('\n') + '\n', 'utf8');

console.log(`归档完成: ${outDir}`);
console.log(`  配置 ${manifest.builds.length} 套 · 程序/快照已复制 · manifest.json + README.md`);
if (manifest.matches) console.log(`  对局 ${manifest.matches} 场`);
