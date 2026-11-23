'use strict';
/* 把重写稿写回 public/wiki/data/{ai,modes,faq}.js，并逐条做数字/禁用词/字数校验。
   用法：node apply.cjs [--write] */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATA = path.join(ROOT, 'public', 'wiki', 'data');
const WRITE = process.argv.includes('--write');

const FILES = [
  { file: 'ai.js', mod: ['./new-ai.cjs', './fix-ai.cjs'] },
  { file: 'modes.js', mod: ['./new-modes.cjs', './fix-modes.cjs'] },
  { file: 'faq.js', mod: ['./new-faq.cjs', './fix-faq.cjs'] },
];

const BAN_RES = [
  /[你您]/,
  /注意|记得|务必|建议/,
  /也就是说|换句话说|相当于/,
  /(?<![立随])即(?![便刻将使])/,
  /别(?=[把再用指找想对拿写看按让以只])/,
  /请(?=[在按先看用把将])/,
  /不是[^。！？]{0,24}而是/,
  /——|！|？/,
  /算例|辟谣|举例|示例|界面长什么样|什么时候该用|参数含义|干什么|常见错法|最佳实践|应该/,
  /这里|这条|本文|下面|如上/,
];
const banHitsOf = (text) => BAN_RES.filter((re) => re.test(text)).map((re) => String(re));

const stripTags = (h) => String(h).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const cjk = (s) => (String(s).match(/[\u4e00-\u9fff]/g) || []).length;
const numsOf = (h) => (stripTags(h).match(/\d+(?:\.\d+)?%?/g) || []);
const demosOf = (h) => String(h).match(/<div data-demo[\s\S]*?<\/div>/g) || [];

function loadSection(file) {
  const p = path.join(DATA, file);
  const src = fs.readFileSync(p, 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: p });
  return { src, p, sec: sandbox.window.WIKI_SECTIONS[0] };
}

function tableOf(body) {
  const m = String(body).match(/<table[\s\S]*?<\/table>/);
  return m ? m[0] : '';
}

const report = [];
let fail = 0;

for (const spec of FILES) {
  const { src, p, sec } = loadSection(spec.file);
  const patch = spec.mod.reduce((acc, m) => Object.assign(acc, require(path.join(__dirname, m))), {});
  const ids = sec.entries.map((e) => e.id);
  const missing = ids.filter((id) => !patch[id]);
  const extra = Object.keys(patch).filter((id) => !ids.includes(id));
  if (missing.length) { console.log(`!! ${spec.file} 缺重写：${missing.join(',')}`); fail++; }
  if (extra.length) { console.log(`!! ${spec.file} 多出 id：${extra.join(',')}`); fail++; }

  const out = [];
  let cjkBefore = 0, cjkAfter = 0;
  for (const e of sec.entries) {
    let nb = patch[e.id];
    if (nb === undefined) { out.push(e); continue; }
    if (nb.includes('{{TBL}}')) {
      let tbl = tableOf(e.body);
      if (e.id === 'tier-unlocks') tbl = tbl.replace(/（累计 ([\d ]+\/[\d ]+ 块)）/g, '<br>累计 $1');
      nb = nb.replace('{{TBL}}', tbl);
    }
    const a = numsOf(e.body), b = numsOf(nb);
    const sa = [...a].sort().join(','), sb = [...b].sort().join(',');
    const sameNums = sa === sb;
    const banHits = banHitsOf(stripTags(nb));
    const demoSame = JSON.stringify(demosOf(e.body)) === JSON.stringify(demosOf(nb));
    const d0 = cjk(stripTags(e.body)), d1 = cjk(stripTags(nb));
    const drop = d0 ? (d0 - d1) / d0 : 0;
    cjkBefore += d0; cjkAfter += d1;
    const ok = sameNums && !banHits.length && demoSame && drop >= 0.15;
    if (!ok) fail++;
    out.push({ id: e.id, title: e.title, en: e.en, body: nb, _audit: { d0, d1, drop, sameNums, banHits, demoSame } });
    report.push({ file: spec.file, id: e.id, title: e.title, d0, d1, drop, sameNums, banHits, demoSame, a, b });
    if (!ok) {
      console.log(`✗ ${spec.file}/${e.id} drop=${(drop * 100).toFixed(1)}% nums=${sameNums} ban=${banHits.join(',')}`);
      if (!sameNums) {
        const cnt = (arr) => arr.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
        const ca = cnt(a), cb = cnt(b);
        const keys = [...new Set([...Object.keys(ca), ...Object.keys(cb)])].sort();
        const diff = keys.filter((k) => (ca[k] || 0) !== (cb[k] || 0))
          .map((k) => `${k}: ${ca[k] || 0}→${cb[k] || 0}`);
        console.log(`   数字差异 ${diff.join(' | ')}`);
      }
    }
  }

  console.log(`${spec.file}: ${ids.length} 条 字数 ${cjkBefore} → ${cjkAfter} (${((1 - cjkAfter / cjkBefore) * 100).toFixed(1)}%)`);

  if (WRITE && !missing.length) {
    const head = src.slice(0, src.indexOf("push(") + "push(".length);
    const tail = ');\n';
    const newSec = { id: sec.id, title: sec.title, en: sec.en, entries: out.map(({ _audit, ...e }) => e) };
    fs.writeFileSync(p, head + JSON.stringify(newSec) + tail, 'utf8');
    console.log(`  written ${path.relative(ROOT, p)}`);
  }
}

fs.mkdirSync(path.join(__dirname, 'dump'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dump', 'audit.json'), JSON.stringify(report, null, 2));
console.log(fail ? `\n未通过条目数：${fail}` : '\n全部条目通过校验');
process.exitCode = fail ? 1 : 0;
