/**
 * 清掉百科里的"自我介绍腔"（保守版）：
 *   1. 只删「纯标签」段落：整段就是个标签（辟一条谣 / 算一个例子 / 算例 / 真截图 …，≤12 字）
 *   2. 长段落里若以标签开头，只去掉标签，保留后面内容
 *   3. 行内注脚（这里只算给你看 / 滑杆与读数同步 / 算这一下 / 已暂停）
 *   4. 「不是 X，而是 Y」：只有 X 里不含数字时才删 X，否则原样保留
 * 数字集合必须完全不变，否则该条回滚。
 */
const fs = require('fs');
const path = require('path');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';
const SKIP = new Set(['codex.js', 'skill-forms.js']);
const dry = process.argv.includes('--dry');
const BACKUP = 'F:/Game/dny/_review/deslop/backup-declaim';

const nums = (s) => (s.match(/(\d+(?:\.\d+)?%?)|([+\-×÷=<>≤≥])/g) || []).sort().join('|');
const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const LABELS = ['辟一条谣', '辟谣', '算一个例子', '算例', '举个例子', '举例', '小算例', '示例', '真截图', '演示', '注意', '提示'];
const CUT = ['这里只算给你看。', '这里只算给你看', '滑杆与读数同步', '算这一下', '（已暂停）', '已暂停', '·',];

function clean(body) {
  let t = String(body || '');
  let dropped = 0, cutted = 0, contrast = 0;

  /* 1) 整段是纯标签 → 删整段 */
  t = t.replace(/<p>([\s\S]*?)<\/p>/g, (m, inner) => {
    const txt = plain(inner).replace(/^[「『]|[」』]$/g, '').trim();
    if (txt && txt.length <= 12 && LABELS.includes(txt)) { dropped++; return ''; }
    /* 2) 以标签开头 → 去标签留内容 */
    for (const L of LABELS) {
      if (txt.startsWith(L) && txt.length > L.length) {
        const rest = inner.replace(new RegExp('^([\\s\\S]{0,40}?)' + L + '[：:，,]?'), '$1');
        if (rest !== inner) { dropped++; return '<p>' + rest + '</p>'; }
      }
    }
    return m;
  });

  /* 3) 行内注脚 */
  for (const c of CUT) {
    if (c === '·') continue;                      /* 「·」保留（是排版分隔符） */
    if (t.includes(c)) { t = t.split(c).join(''); cutted++; }
  }

  /* 4) 不是…而是：X 不含数字才删 */
  t = t.replace(/不是([^。！？]{0,24}?)，?而是([^。！？]{2,40})/g, (m, a, b) => {
    if (/\d/.test(a)) return m;
    contrast++; return b;
  });
  t = t.replace(/并非([^。！？]{0,24}?)，?而是([^。！？]{2,40})/g, (m, a, b) => {
    if (/\d/.test(a)) return m;
    contrast++; return b;
  });

  t = t.replace(/<p>\s*<\/p>/g, '').replace(/<li>\s*<\/li>/g, '').replace(/\s{2,}/g, ' ').trim();
  return { t, dropped, cutted, contrast };
}

let st = { entries: 0, dropped: 0, cutted: 0, contrast: 0, rollback: [] };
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
      const r = clean(orig);
      let body = r.t;
      if (nums(orig) !== nums(body)) { body = orig; st.rollback.push(f + ' · ' + en.title); }
      else { st.dropped += r.dropped; st.cutted += r.cutted; st.contrast += r.contrast; }
      if (body !== orig) { touched++; st.entries++; }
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
