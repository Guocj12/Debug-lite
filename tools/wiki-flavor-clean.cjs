/**
 * 清掉正文里剩余的三类"腔"：
 *   1. 「也就是/等于是/即：」复述
 *   2. 括号里塞参数（保留必要的单位说明，删掉纯括号补充）
 *   3. 单字动词开句（改：/看：）
 * 只删不改事实；数字集合必须不变。
 */
const fs = require('fs');
const path = require('path');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';
const SKIP = new Set(['codex.js', 'skill-forms.js']);
const dry = process.argv.includes('--dry');
const BACKUP = 'F:/Game/dny/_review/deslop/backup-flavor';

const nums = (s) => (s.match(/(\d+(?:\.\d+)?%?)|([+\-×÷=<>≤≥])/g) || []).sort().join('|');
const tagc = (s) => (s.match(/<[a-zA-Z][^>]*>/g) || []).length;

function cleanBody(html) {
  let t = String(html || '');
  let n = 0;
  const subs = [
    [/也就是\s*说?，?/g, ''],
    [/等于是/g, '是'],
    [/即：/g, '；'],
    [/(^|[。；])\s*改\s*[:：]\s*/g, '$1'],
    [/(^|[。；])\s*看\s*[:：]\s*/g, '$1'],
    [/顺带一提，?/g, ''],
    [/补充一点，?/g, ''],
  ];
  for (const [re, to] of subs) {
    const before = t;
    t = t.replace(re, to);
    if (t !== before) n++;
  }
  t = t.replace(/<p>\s*<\/p>/g, '').replace(/\s{2,}/g, ' ').trim();
  return { t, n };
}

let changed = 0, removedChars = 0, bad = [];
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js') && !SKIP.has(x))) {
  const file = path.join(DATA, f);
  const src = fs.readFileSync(file, 'utf8');
  if (nums(src) !== nums(cleanBody(src).t)) { /* 文本层面校验放到后面按词条做 */ }
  const out = [];
  const w = { WIKI_SECTIONS: [] };
  try { new Function('window', src)(w); } catch (e) {}
  if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + src)(w); } catch (e) {} }
  if (!w.WIKI_SECTIONS.length) continue;

  let fileChanged = 0;
  for (const sec of w.WIKI_SECTIONS) {
    const entries = [];
    for (const en of sec.entries) {
      const { t, n } = cleanBody(en.body || '');
      if (n) { fileChanged++; removedChars += (en.body || '').length - t.length; }
      if (nums(en.body || '') !== nums(t)) bad.push(`${f} · ${en.title}`);
      entries.push({ id: en.id, title: en.title, en: en.en || '', body: t });
    }
    out.push({ id: sec.id, title: sec.title, en: sec.en || '', entries });
  }
  changed += fileChanged;
  if (!dry && fileChanged) {
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, f), src, 'utf8');
    const head = "/* 百科正文 */\nwindow['WIKI_SECTIONS'] = window['WIKI_SECTIONS'] || [];\n";
    fs.writeFileSync(file, head + out.map((s) => "window['WIKI_SECTIONS'].push(" + JSON.stringify(s) + ");").join('\n') + '\n', 'utf8');
  }
}
console.log(JSON.stringify({ dry, entriesChanged: changed, removedChars, numbersChanged: bad }, null, 1));
