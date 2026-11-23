'use strict';
/* 抽取 ai.js / modes.js / faq.js 的条目结构，供重写与断言使用 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const FILES = ['ai.js', 'modes.js', 'faq.js'];

function load(file) {
  const p = path.join(ROOT, 'public', 'wiki', 'data', file);
  const src = fs.readFileSync(p, 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: p });
  return sandbox.window.WIKI_SECTIONS[0];
}

function stripTags(html) {
  return String(html)
    .replace(/<div data-demo[\s\S]*?<\/div>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function cjkCount(s) {
  return (String(s).match(/[\u4e00-\u9fff]/g) || []).length;
}

const out = {};
for (const f of FILES) {
  const sec = load(f);
  out[f] = {
    id: sec.id,
    title: sec.title,
    en: sec.en,
    entries: sec.entries.map((e) => ({
      id: e.id,
      title: e.title,
      en: e.en,
      keys: Object.keys(e),
      body: e.body,
      rawLen: String(e.body || '').length,
      textLen: stripTags(e.body || '').replace(/\s+/g, '').length,
      cjk: cjkCount(stripTags(e.body || '')),
      demos: (String(e.body || '').match(/<div data-demo[\s\S]*?<\/div>/g) || []).length,
      headings: [...String(e.body || '').matchAll(/<h3>([\s\S]*?)<\/h3>/g)].map((m) => m[1]),
    })),
  };
}

fs.mkdirSync(path.join(__dirname, 'dump'), { recursive: true });
for (const f of FILES) {
  fs.writeFileSync(path.join(__dirname, 'dump', f.replace('.js', '.json')), JSON.stringify(out[f], null, 2));
}

for (const f of FILES) {
  const s = out[f];
  const total = s.entries.reduce((a, e) => a + e.cjk, 0);
  console.log(`${f} section=${s.id} title=${s.title} entries=${s.entries.length} cjk=${total} demos=${s.entries.reduce((a, e) => a + e.demos, 0)}`);
  console.log('  keys=' + JSON.stringify(s.entries[0].keys));
  console.log('  ids: ' + s.entries.map((e) => e.id).join(', '));
  console.log('  headings: ' + JSON.stringify([...new Set(s.entries.flatMap((e) => e.headings))]));
}
