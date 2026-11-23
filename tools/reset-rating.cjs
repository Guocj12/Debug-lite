#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { openStore } = require('../server/store/index.js');
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'runtime');
const APPLY = process.argv.includes('--apply');
const NAME_RE = /^[gbpoc]\d+w\d+b\d+$/;
(async () => {
  const store = await openStore({ dataDir: DATA_DIR, lock: false });
  const ids = store.listPlayerIds();
  const rows = [];
  for (const id of ids) {
    const a = await store.loadArchive(id);
    if (a && NAME_RE.test(a.nickname || '')) rows.push({ id, name: a.nickname, before: a.rating.points });
  }
  const maxBefore = rows.length ? Math.max(...rows.map((r) => r.before)) : 0;
  console.log('matched accounts: ' + rows.length);
  console.log('nonzero points: ' + rows.filter((r) => r.before > 0).length + ', max ' + maxBefore);
  if (!APPLY) { console.log('(dry-run; pass --apply to write)'); process.exit(0); }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(DATA_DIR, 'backup-rating-' + stamp);
  fs.mkdirSync(backup, { recursive: true });
  let changed = 0;
  for (const r of rows) {
    const src = path.join(DATA_DIR, 'players', r.id.slice(0, 2), r.id + '.json');
    if (fs.existsSync(src)) {
      const dst = path.join(backup, r.id.slice(0, 2));
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(src, path.join(dst, r.id + '.json'));
    }
    await store.updateArchive(r.id, (a) => {
      a.rating.points = 0; a.rating.peakPoints = 0; a.rating.streak = 0;
      a.rating.games = 0; a.rating.wins = 0; a.rating.losses = 0; a.rating.draws = 0;
      return a;
    });
    changed += 1;
  }
  console.log('reset ' + changed + ' accounts; backup at ' + backup);
  if (store.flushIndex) await store.flushIndex();
  process.exit(0);
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });