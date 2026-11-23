/**
 * 删除正文里的"栏目名"式小标题与行内标签（按词条逐个校验数字，不整文件比对）。
 * 删：<h3>辟谣</h3> <h3>算例</h3> <h3>算一个例子</h3> <h3>举例</h3> <h3>示例</h3>
 *     行内「算例：」「辟谣：」
 */
const fs = require('fs');
const path = require('path');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';
const SKIP = new Set(['codex.js', 'skill-forms.js']);
const dry = process.argv.includes('--dry');
const BACKUP = 'F:/Game/dny/_review/deslop/backup-h3';

const nums = (s) => (s.match(/(\d+(?:\.\d+)?%?)|([+\-×÷=<>≤≥])/g) || []).sort().join('|');
const LABELS = ['辟一条谣', '辟谣', '算一个例子', '小算例', '算例', '举个例子', '举例', '示例'];
const INLINE = ['算例：', '算一个例子：', '辟一条谣：', '辟谣：', '举例：'];

function clean(body) {
  let t = String(body || '');
  let n = 0;
  for (const L of LABELS) {
    const re = new RegExp('<h3[^>]*>\\s*' + L + '\\s*</h3>', 'g');
    const b = t; t = t.replace(re, '');
    if (t !== b) n++;
  }
  for (const w of INLINE) if (t.includes(w)) { t = t.split(w).join(''); n++; }
  return { t: t.replace(/\s{2,}/g, ' ').trim(), n };
}

let st = { entries: 0, labels: 0, rollback: [] };
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js') && !SKIP.has(x))) {
  const file = path.join(DATA, f);
  const src = fs.readFileSync(file, 'utf8');
  const w = { WIKI_SECTIONS: [] };
  try { new Function('window', src)(w); } catch (e) {}
  if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + src)(w); } catch (e) {} }
  if (!w.WIKI_SECTIONS.length) continue;

  const out = [];
  let touched = 0;
  for (const sec of w.WIKI_SECTIONS) {
    const entries = [];
    for (const en of sec.entries) {
      const orig = String(en.body || '');
      const { t, n } = clean(orig);
      let body = t;
      if (nums(orig) !== nums(body)) { body = orig; st.rollback.push(f + ' · ' + en.title); }
      else if (n) { st.labels += n; st.entries++; }
      if (body !== orig) touched++;
      entries.push({ id: en.id, title: en.title, en: en.en || '', body });
    }
    out.push({ id: sec.id, title: sec.title, en: sec.en || '', entries });
  }
  if (!dry && touched) {
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, f), src, 'utf8');
    const head = "/* 百科正文 */\nwindow['WIKI_SECTIONS'] = window['WIKI_SECTIONS'] || [];\n";
    fs.writeFileSync(file, head + out.map((s) => "window['WIKI_SECTIONS'].push(" + JSON.stringify(s) + ");").join('\n') + '\n', 'utf8');
  }
}
console.log(JSON.stringify({ dry, ...st }, null, 1));
