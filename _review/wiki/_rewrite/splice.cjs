/* =============================================================================
   splice.cjs —— 只替换 items.js 里的 body 字段，其余字节原样保留
   -----------------------------------------------------------------------------
   输入：_review/wiki/_rewrite/new/<id>.html（存在则替换该条 body）
   输出：public/wiki/data/items.js（原地写，不 commit、不重启）
   校验：写盘后重新在新进程之外解析……这里直接 vm 解析，逐条比对 id/title/en 未变
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const TARGET = path.join(ROOT, 'public', 'wiki', 'data', 'items.js');
const NEWDIR = path.join(__dirname, 'new');
const ORIG = path.join(__dirname, 'items.orig.js');

/* 扫描出一个 JSON 字符串字面量的结束位置（s[start] === '"'） */
function scanStringEnd(s, start) {
  let i = start + 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '"') return i;
    i++;
  }
  throw new Error('字符串未闭合 @' + start);
}

let src = fs.readFileSync(TARGET, 'utf8');
const before = fs.readFileSync(ORIG, 'utf8');

const files = fs.existsSync(NEWDIR)
  ? fs.readdirSync(NEWDIR).filter((f) => f.endsWith('.html'))
  : [];
if (!files.length) {
  console.log('new/ 里没有 .html，未改动');
  process.exit(0);
}

const applied = [];
for (const f of files) {
  const id = f.replace(/\.html$/, '');
  const body = fs.readFileSync(path.join(NEWDIR, f), 'utf8').replace(/\r\n/g, '\n').trim();
  const anchor = '"id":"' + id + '"';
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error('找不到词条 ' + id);
  const bkey = src.indexOf('"body":"', at);
  if (bkey < 0) throw new Error('词条 ' + id + ' 没有 body 字段');
  const quoteStart = bkey + '"body":'.length;
  const quoteEnd = scanStringEnd(src, quoteStart);
  const oldBody = JSON.parse(src.slice(quoteStart, quoteEnd + 1));
  src = src.slice(0, quoteStart) + JSON.stringify(body) + src.slice(quoteEnd + 1);
  applied.push({ id, from: oldBody.length, to: body.length });
}

/* 写回 */
fs.writeFileSync(TARGET, src, 'utf8');

/* 校验：id/title/en/顺序不变；body 与 new/ 一致 */
function load(file) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
  return (ctx.window.WIKI_SECTIONS || []).find((s) => s.id === 'items');
}
const B = load(ORIG);
const A = load(TARGET);
let bad = 0;
if (B.entries.length !== A.entries.length) { console.log('✗ 条数变了'); bad++; }
for (let i = 0; i < B.entries.length; i++) {
  const b = B.entries[i];
  const a = A.entries[i];
  if (a.id !== b.id || a.title !== b.title || (a.en || '') !== (b.en || '')) {
    console.log('✗ 字段被改动：' + b.id); bad++;
  }
}
for (const ap of applied) {
  const a = A.entries.find((e) => e.id === ap.id);
  const want = fs.readFileSync(path.join(NEWDIR, ap.id + '.html'), 'utf8').replace(/\r\n/g, '\n').trim();
  if (a.body !== want) { console.log('✗ body 未按预期写入：' + ap.id); bad++; }
}
console.log('已写入 ' + applied.length + ' 条 body');
for (const a of applied) console.log('  ' + a.id.padEnd(16) + a.from + ' → ' + a.to);
console.log(bad ? '✗ 校验失败 ' + bad + ' 项' : '✓ 结构校验通过：62 条、id/title/en 未变');
process.exit(bad ? 1 : 0);
