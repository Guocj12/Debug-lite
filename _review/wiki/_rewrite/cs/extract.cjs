/* 提取 combat.js / skills.js 的正文，落成可读 JSON + 统计（只读快照，不动原文） */
'use strict';
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const OUT = path.join(HERE, 'src');
fs.mkdirSync(OUT, { recursive: true });

function load(file) {
  const raw = fs.readFileSync(path.join(HERE, 'orig', file), 'utf8');
  const window = {};
  new Function('window', raw)(window);
  return { raw, sections: window.WIKI_SECTIONS };
}

function textOf(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
function nums(html) {
  const m = textOf(html).match(/\d+(?:\.\d+)?/g);
  return m ? m.slice().sort() : [];
}

for (const file of ['combat.js', 'skills.js']) {
  const { raw, sections } = load(file);
  const sec = sections[0];
  const rows = sec.entries.map((e) => ({
    id: e.id,
    title: e.title,
    en: e.en || '',
    textLen: textOf(e.body).replace(/\s/g, '').length,
    rawLen: e.body.length,
    numCount: nums(e.body).length,
    demos: (e.body.match(/<div data-demo[^>]*>/g) || []),
    body: e.body
  }));
  const doc = { id: sec.id, title: sec.title, en: sec.en || '', header: firstLines(raw), entries: rows };
  fs.writeFileSync(path.join(OUT, file.replace('.js', '.json')), JSON.stringify(doc, null, 2), 'utf8');
  // 纯文本版，便于逐条读
  fs.writeFileSync(
    path.join(OUT, file.replace('.js', '.txt')),
    rows.map((r) => '\n\n### ' + r.id + ' | ' + r.title + ' | text=' + r.textLen + ' nums=' + r.numCount + ' demos=' + r.demos.length + '\n' + textOf(r.body)).join(''),
    'utf8'
  );
  console.log(file, 'entries=' + rows.length,
    'textChars=' + rows.reduce((a, r) => a + r.textLen, 0),
    'rawChars=' + rows.reduce((a, r) => a + r.rawLen, 0),
    'nums=' + rows.reduce((a, r) => a + r.numCount, 0),
    'demos=' + rows.reduce((a, r) => a + r.demos.length, 0));
  console.log('  ' + rows.map((r) => r.id + '(' + r.textLen + '/' + r.numCount + ')').join(' '));
}

function firstLines(raw) {
  return raw.split('\n').slice(0, 3).join('\n');
}
