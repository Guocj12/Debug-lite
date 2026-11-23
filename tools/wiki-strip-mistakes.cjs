/**
 * wiki-strip-mistakes.cjs
 * 删掉百科里的「常见错法 / 错：/ 改：/ 反例 / 为什么 / 怎么改」这些说教段落。
 * 百科只做介绍，不做教程。
 *
 *   node tools/wiki-strip-mistakes.cjs --dry    先看会删多少
 *   node tools/wiki-strip-mistakes.cjs          真的删（备份到 _review/deslop/backup-strip/）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'public', 'wiki', 'data');
const BACKUP = path.resolve(ROOT, '..', 'dny', '_review', 'deslop', 'backup-strip');
/* 这几个是数据文件，不是散文，跳过 */
const SKIP = new Set(['codex.js', 'skill-forms.js']);

const dry = process.argv.includes('--dry');
const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/* 要整段删除的块（按 <p> 级别判断） */
const DROP_BLOCK = /^(常见错法|常见误区|错法|反例|错在哪|为什么|怎么改|错\s*[:：]|改\s*[:：])/;
/* 遇到这些标记：保留标记之前的文字，之后全删 */
const CUT_AT = [/常见错法/, /常见误区/, /反例[:：]/, /\s错\s*[:：]/, /\s改\s*[:：]/];

function stripBody(html) {
  if (!html) return { out: html, removed: 0 };
  let removed = 0;

  /* 1) 先按 <p>/<div> 块切，整块命中就删 */
  const parts = String(html).split(/(?=<p[ >])/i);
  const kept = [];
  for (const p of parts) {
    const t = plain(p);
    if (t && DROP_BLOCK.test(t)) { removed += t.length; continue; }
    kept.push(p);
  }
  let out = kept.join('');

  /* 2) 剩下的块里若还有「错 ：/改 ：」这类行内标记，截断到标记之前 */
  for (const re of CUT_AT) {
    const m = out.match(re);
    if (m && m.index > 40) {
      removed += out.length - m.index;
      out = out.slice(0, m.index);
      break;
    }
  }
  /* 3) 收尾清理：空的 <p></p>、成串空白 */
  out = out.replace(/<p>\s*<\/p>/g, '').replace(/\s{2,}/g, ' ').trim();
  return { out, removed };
}

function loadFile(file) {
  const code = fs.readFileSync(file, 'utf8');
  const w = { WIKI_SECTIONS: [] };
  try { new Function('window', code)(w); } catch (e) {}
  if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + code)(w); } catch (e) {} }
  return w.WIKI_SECTIONS;
}

let totalRemoved = 0, totalEntries = 0, emptied = [];
const report = [];

for (const name of fs.readdirSync(DATA).filter((f) => f.endsWith('.js') && !SKIP.has(f))) {
  const file = path.join(DATA, name);
  const before = fs.readFileSync(file, 'utf8');
  const sections = loadFile(file);
  if (!sections.length) { console.log(name, '解析失败，跳过'); continue; }

  const out = [];
  let fileRemoved = 0;
  for (const sec of sections) {
    const entries = [];
    for (const en of sec.entries) {
      totalEntries++;
      const { out: body, removed } = stripBody(en.body || '');
      fileRemoved += removed;
      if (removed > 0 && plain(body).length < 40) emptied.push(`${name} · ${en.title}`);
      entries.push({ id: en.id, title: en.title, en: en.en || '', body });
    }
    out.push({ id: sec.id, title: sec.title, en: sec.en || '', entries });
  }

  if (removed(this)) {} /* noop */
  report.push({ file: name, removedChars: fileRemoved });
  totalRemoved += fileRemoved;

  if (!dry && fileRemoved > 0) {
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, name), before, 'utf8');
    const js = "/* 百科正文：已删除「常见错法 / 错 / 改」类说教段落 */\n" +
      "window['WIKI_SECTIONS'] = window['WIKI_SECTIONS'] || [];\n" +
      "window['WIKI_SECTIONS'].push(" + JSON.stringify(out, null, 0) + ");\n";
    fs.writeFileSync(file, js, 'utf8');
  }
}
function removed() { return 0; }

console.log(JSON.stringify({ dry, totalEntries, totalRemovedChars: totalRemoved, perFile: report, emptied: emptied.slice(0, 10) }, null, 1));
