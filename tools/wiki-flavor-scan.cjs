/**
 * 扫「界面标注腔 / 单字动词 / 说明腔」——社区吐槽 dsv4.1 的几类具体毛病。
 *   node tools/wiki-flavor-scan.cjs
 */
const fs = require('fs');
const path = require('path');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';
const SKIP = new Set(['codex.js', 'skill-forms.js']);

const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const PATTERNS = [
  ['界面长什么样（给界面写注释）', /界面长什么样/g],
  ['尺寸/像素标注', /\d+\s*[×*x]\s*\d+\s*(px|像素)?|\d+\s*px/g],
  ['「点说明」式小节', /\d+\s*点(需要你知道|说明)|这几点|几点说明|顺带一提|另外补充|补充一点/g],
  ['单字动词开句（改/错/看/删/加/选/装）', /(^|[。；：\s])(改|错|看|删|加|选|装|写|点)\s*(：|:)/g],
  ['「等于/也就是」式复述', /也就是|等于是|即：|也就是说/g],
  ['「注意/记得」祈使', /注意[:：]|记得|务必|一定要/g],
  ['括号里塞参数', /（[^）]{0,6}\d+[^）]{0,6}）/g],
];

let grand = 0;
const rows = [];
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js') && !SKIP.has(x))) {
  const code = fs.readFileSync(path.join(DATA, f), 'utf8');
  const w = { WIKI_SECTIONS: [] };
  try { new Function('window', code)(w); } catch (e) {}
  if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + code)(w); } catch (e) {} }
  const per = {};
  let chars = 0;
  for (const s of w.WIKI_SECTIONS || []) for (const e of s.entries || []) {
    const t = plain(e.body);
    chars += t.length;
    for (const [label, re] of PATTERNS) {
      const n = (t.match(new RegExp(re.source, 'g')) || []).length;
      per[label] = (per[label] || 0) + n;
      grand += n;
    }
  }
  rows.push({ file: f, chars, per });
}
console.log('文件'.padEnd(16), '字数'.padEnd(8), PATTERNS.map(([l]) => l.slice(0, 8)).join('  '));
for (const r of rows) {
  console.log(r.file.padEnd(16), String(r.chars).padEnd(8), PATTERNS.map(([l]) => String(r.per[l] || 0).padEnd(8)).join('  '));
}
const totals = {};
for (const [l] of PATTERNS) totals[l] = rows.reduce((a, r) => a + (r.per[l] || 0), 0);
console.log('\n合计：');
for (const [l] of PATTERNS) console.log('  ' + l.padEnd(34), totals[l]);
