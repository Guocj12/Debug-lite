/* 只读盘点：runtime/players 档案 vs runtime/dev-roster.json 的 400 个 bench 账号。
 * 用来在测试前后确认「400 个 bench + 0 个测试号」。
 * 用法：node tools/e2e/inventory.cjs [--json]
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const PLAYERS = path.join(ROOT, 'runtime', 'players');
const ROSTER = path.join(ROOT, 'runtime', 'dev-roster.json');

function listArchives(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const shard of fs.readdirSync(dir)) {
    const sd = path.join(dir, shard);
    let st;
    try { st = fs.statSync(sd); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const f of fs.readdirSync(sd)) {
      if (!f.endsWith('.json')) continue;
      out.push(path.join(sd, f));
    }
  }
  return out;
}

function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const bench = new Map();
  for (const a of roster.accounts || []) bench.set(a.playerId, a);

  const files = listArchives(PLAYERS);
  const extras = [];
  const missing = new Set(bench.keys());
  let unreadable = 0;
  for (const file of files) {
    let j;
    try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { unreadable++; continue; }
    const pid = j.playerId;
    if (!pid || !bench.has(pid)) {
      extras.push({
        file,
        playerId: pid || null,
        username: (j.auth && j.auth.username) || null,
        nickname: j.nickname || null,
        publicId: j.publicId || null,
        tier: (j.progress && j.progress.tier) || null,
        createdAt: j.createdAt || null,
      });
    } else {
      missing.delete(pid);
    }
  }
  const result = {
    archiveFiles: files.length,
    unreadable,
    benchRoster: bench.size,
    benchFilesFound: bench.size - missing.size,
    missingBench: [...missing],
    nonBench: extras,
  };
  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    console.log(`archive files: ${result.archiveFiles}`);
    console.log(`bench roster : ${result.benchRoster}`);
    console.log(`bench found  : ${result.benchFilesFound}`);
    console.log(`non-bench    : ${extras.length}`);
    for (const e of extras) {
      console.log(`  - ${e.username || '(no username)'} / ${e.publicId || '?'} / ${e.nickname || '?'} / ${e.playerId || '?'} / ${e.file}`);
    }
  }
}

main();
