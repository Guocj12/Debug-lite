/**
 * 百科文案总审：把你提过的每一条问题都变成一条检查项。
 *   node tools/wiki-audit.cjs
 * 输出：分项计数 + 命中位置（取前 3 个例子）
 */
const fs = require('fs');
const path = require('path');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';
const UI = ['F:/Game/Debug-lite/public/ui/wiki-demos.js', 'F:/Game/Debug-lite/public/ui/wiki.js'];
const IMGSPEC = 'F:/Game/dny/_review/wiki/_intro/spec.mjs';
const SKIP = new Set(['codex.js', 'skill-forms.js']);

const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const CHECKS = [
  ['破折号', /——/g],
  ['不是…而是', /不是[^。！？]{0,24}而是|并非[^。！？]{0,24}而是/g],
  ['也就是说/换句话说', /也就是说|换句话说|即：|相当于/g],
  ['第二人称(你/您)', /你|您/g],
  ['祈使/教导(注意/记得/务必/建议)', /注意[：:，]|请记得|务必|建议你|建议使用|应该写|最好|别忘了/g],
  ['栏目名小标题(干什么/为什么/怎么改/界面长什么样)', /<h3[^>]*>\s*(干什么|为什么|怎么改|界面长什么样|参数含义|什么时候该用|常见错法|算例|辟谣|举例|示例)\s*<\/h3>/g],
  ['自指(这里/这条/本文/下面/如上)', /这里|这条|本文|下面|如上|本节/g],
  ['出处说明(真截图/已暂停/演示)', /真截图|已暂停|真界面截图|截图：/g],
  ['示例标签(算例/辟谣/举一个例子)', /算例|辟谣|算一个例子|举一个例子|举个例子/g],
  ['夸张修饰(非常/极为/极其/大幅/轻松)', /非常|极为|极其|大幅|轻松|强力|超强/g],
  ['感叹/反问', /！|[？?]\s*(?:呢|吗)/g],
  ['括号补充', /（[^）]{0,30}）/g],
  ['「」标注堆叠', /「[^」]{1,12}」/g],
];

let total = {};
const rows = [];
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js') && !SKIP.has(x))) {
  const code = fs.readFileSync(path.join(DATA, f), 'utf8');
  const w = { WIKI_SECTIONS: [] };
  try { new Function('window', code)(w); } catch (e) {}
  if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + code)(w); } catch (e) {} }
  const per = {};
  let chars = 0;
  for (const s of w.WIKI_SECTIONS || []) for (const en of s.entries || []) {
    const raw = String(en.body || '');
    chars += plain(raw).length;
    for (const [label, re] of CHECKS) {
      const m = raw.match(new RegExp(re.source, 'g'));
      if (m && m.length) {
        per[label] = (per[label] || 0) + m.length;
        total[label] = (total[label] || 0) + m.length;
        if (!per[label + '_eg']) per[label + '_eg'] = f + ' · ' + en.title + ' → ' + plain(m[0]).slice(0, 30);
      }
    }
  }
  rows.push({ file: f, chars, per });
}

console.log('=== 正文检查 ===');
for (const [label] of CHECKS) {
  const n = total[label] || 0;
  const eg = rows.map((r) => r.per[label + '_eg']).filter(Boolean)[0] || '';
  console.log(String(n).padStart(5), label.padEnd(30), n ? eg : '');
}
const chars = rows.reduce((a, r) => a + r.chars, 0);
console.log('正文总字数', chars);

/* UI 里残留的注脚 */
console.log('\n=== 界面文案检查 ===');
const uiPats = [
  ['算给你看', /只算给你看/g],
  ['读数同步', /读数同步/g],
  ['算这一下', /算这一下/g],
  ['常量行(defK)', /defK|ATK 19 · 倍率/g],
  ['演示标题带说明(·)', /'[^']*·[^']*'/g],
];
for (const f of UI) {
  const t = fs.readFileSync(f, 'utf8');
  for (const [label, re] of uiPats) {
    const m = t.match(new RegExp(re.source, 'g'));
    if (m && m.length) console.log(String(m.length).padStart(5), label.padEnd(20), path.basename(f), '例:', m[0].slice(0, 40));
  }
}

/* 配图脚本里的出处文案 */
if (fs.existsSync(IMGSPEC)) {
  const t = fs.readFileSync(IMGSPEC, 'utf8');
  const m = t.match(/真截图|已暂停|三张图都是|真界面截图/g);
  console.log('\n=== 配图脚本 ===', m ? m.length + ' 处出处文案' : '干净');
}
