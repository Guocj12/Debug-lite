/**
 * wiki-dsv41-check.cjs —— 针对 dsv4.1（DeepSeek V4.1 系）中文输出指纹的检测器
 *
 * 指纹来源：用户给的样句 + 社区反馈（"不是…而是"泛滥、"说教狂"、极短句堆叠）
 *   node tools/wiki-dsv41-check.cjs              体检
 *   node tools/wiki-dsv41-check.cjs --fix-dash   只把破折号改成冒号/句号
 *   node tools/wiki-dsv41-check.cjs --fix-pad    只删"姿态/铺垫"套话
 *   （两个 --fix 都会先跑不变式校验：数字、标签数、长度）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'public', 'wiki', 'data');
const BACKUP = path.resolve(ROOT, '..', 'dny', '_review', 'deslop', 'backup');

/* ---------- 指纹定义 ---------- */
const P = {
  破折号: /——/g,
  比较级定论: /[，、]\s*更(好|重|窄|准|快|稳|狠|轻|清楚|简单|值钱|重要)。/g,
  不是而是: /不是[^。！？]{0,24}而是|并非[^。！？]{0,24}而是/g,
  姿态句: /我认|我在。|我接着|说白了|说到底|本质上|坦白说|不得不说|不可否认/g,
  铺垫词: /值得一提的是|值得注意的是|换句话说|也就是说|简单说|重点是|关键在于|这就意味着/g,
  说教收尾: /这才是|这才是真正|真正重要的是|让我们|总之|由此可见|可以说/g,
  空转动词: /进行[^。]{0,6}(处理|优化|调整|确认)|加以[^。]{0,6}/g,
};
/* 无主判断句：以"这/那/它/这里"起头、逗号后只有 2~6 字的形容/比较词 */
const 无主判断 = /(?:^|[。！？])\s*(?:这|那|它|这里|这条|这个)[^，。！？]{0,12}，[^，。！？]{2,6}[。！？]/g;
/* 极短句连缀：连续两句都 ≤8 字 */
function shortRuns(plainText) {
  const sents = plainText.split(/[。！？]/).map((s) => s.trim()).filter(Boolean);
  let runs = 0, streak = 0;
  for (const s of sents) {
    if (s.length <= 8) { streak++; if (streak === 2) runs++; }
    else streak = 0;
  }
  return runs;
}
const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function loadSections() {
  const w = { WIKI_SECTIONS: [] };
  for (const f of fs.readdirSync(DATA).filter((f) => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(DATA, f), 'utf8');
    try { new Function('window', code)(w); } catch (e) {}
    if (!w.WIKI_SECTIONS.length) { try { new Function('window', 'var G=window;' + code)(w); } catch (e) {} }
  }
  return w.WIKI_SECTIONS;
}

function scan() {
  const secs = loadSections();
  const total = {};
  for (const k of Object.keys(P)) total[k] = 0;
  total['无主判断'] = 0; total['短句连缀'] = 0;
  const per = [];
  for (const sec of secs) for (const en of sec.entries) {
    const raw = String(en.body || ''), txt = plain(raw);
    const row = { sec: sec.title, id: en.id, title: en.title, hits: {}, score: 0 };
    for (const [k, re] of Object.entries(P)) {
      const n = (raw.match(new RegExp(re.source, 'g')) || []).length;
      if (n) { row.hits[k] = n; row.score += n; total[k] += n; }
    }
    const nm = (txt.match(无主判断) || []).length; if (nm) { row.hits['无主判断'] = nm; row.score += nm * 2; total['无主判断'] += nm; }
    const sr = shortRuns(txt); if (sr) { row.hits['短句连缀'] = sr; row.score += sr * 2; total['短句连缀'] += sr; }
    per.push(row);
  }
  per.sort((a, b) => b.score - a.score);
  return { entries: per.length, total, worst: per.slice(0, 15) };
}

/* ---------- 安全替换 ---------- */
const DASH_FIX = [[/([^，。；：！？\s])——([^，。；：！？\s])/g, '$1：$2']];
const PAD_FIX = [
  '值得一提的是，', '值得一提的是', '值得注意的是，', '值得注意的是',
  '换句话说，', '也就是说，', '简单说，', '说白了，', '说到底，',
  '坦白说，', '不得不说，', '不可否认，', '本质上，',
];
function numsOf(s) { return (s.match(/(\d+(?:\.\d+)?%?)|([+\-×÷=<>≤≥])/g) || []).sort().join('|'); }
function tagCount(s) { return (s.match(/<[a-zA-Z][^>]*>/g) || []).length; }

const argv = process.argv.slice(2);
const fixDash = argv.includes('--fix-dash');
const fixPad = argv.includes('--fix-pad');

if (!fixDash && !fixPad) {
  console.log(JSON.stringify(scan(), null, 1));
  process.exit(0);
}

const problems = [];
const done = [];
for (const f of fs.readdirSync(DATA).filter((f) => f.endsWith('.js'))) {
  const file = path.join(DATA, f);
  const src = fs.readFileSync(file, 'utf8');
  let t = src, nDash = 0, nPad = 0;
  if (fixDash) for (const [re, to] of DASH_FIX) t = t.replace(re, (m, a, b) => { nDash++; return to.replace('$1', a).replace('$2', b); });
  if (fixPad) for (const ph of PAD_FIX) { const b = t; t = t.split(ph).join(''); if (t !== b) nPad++; }
  if (numsOf(src) !== numsOf(t)) problems.push(f + ': 数字集合变化');
  if (tagCount(src) !== tagCount(t)) problems.push(f + ': 标签数变化');
  if (t.length > src.length) problems.push(f + ': 长度增加');
  if (t !== src) {
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, f + '.bak'), src, 'utf8');
    fs.writeFileSync(file, t, 'utf8');
    done.push({ file: f, dash: nDash, pad: nPad, delta: src.length - t.length });
  }
}
if (problems.length) { console.error('[不变式被破坏] ' + problems.join(' / ')); process.exit(3); }
console.log(JSON.stringify({ changed: done, after: scan().total }, null, 1));
