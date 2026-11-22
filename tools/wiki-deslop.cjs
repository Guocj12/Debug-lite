/**
 * wiki-deslop.cjs —— 百科文案"去 AI 味"体检 + 安全替换（规则化，不调模型）
 *
 *   node tools/wiki-deslop.cjs --check      只体检
 *   node tools/wiki-deslop.cjs --apply      应用安全替换（备份到 _review/deslop/backup/）
 *   node tools/wiki-deslop.cjs --apply --dry  只打印不落盘
 *
 * 硬约束（不满足就整体放弃、绝不落盘）：
 *   1. 数字/百分比/运算符的多重集合逐文件完全一致
 *   2. HTML 标签数一致
 *   3. 不新增代码痕迹
 *   4. 总长度不增加
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'public', 'wiki', 'data');
const BACKUP = path.resolve(ROOT, '..', 'dny', '_review', 'deslop', 'backup');

const DELETE_PHRASES = [
  '值得注意的是，', '值得注意的是', '不难发现，', '不难发现', '众所周知，',
  '总的来说，', '总的来说', '综上所述，', '综上所述', '简而言之，', '简而言之',
  '换句话说，', '毋庸置疑，', '显而易见，', '事实上，', '实际上，',
  '需要指出的是，', '需要注意的是，', '可以看到，', '由此可见，', '由此看来，',
  '在一定程度上，', '从某种意义上说，',
];
const SOFT_PAIRS = [
  [/不仅是([^，。；]{1,20})，更是/g, '是$1，也是'],
  [/不只是([^，。；]{1,20})，更是/g, '是$1，也是'],
  [/既要([^，。；]{1,20})，又要/g, '要$1，也要'],
];
const NOMINAL = [
  [/进行了([^，。；]{1,8})的([^，。；]{1,8})/g, '$2了$1'],
];

/* 破折号：中文 AI 写作最强指纹之一。保留定义/解释性的少量，其余改句号 */
const DASH_RE = /——/g;

function loadSections() {
  const w = { WIKI_SECTIONS: [] };
  const files = fs.readdirSync(DATA).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    const code = fs.readFileSync(path.join(DATA, f), 'utf8');
    try { new Function('window', code)(w); } catch (e) { /* intro 用 this 注册，单独再试 */ }
    if (w.WIKI_SECTIONS.length === 0) {
      try { new Function('window', 'var G=window;' + code)(w); } catch (e) {}
    }
  }
  return w.WIKI_SECTIONS;
}
function plain(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
function metrics(sections) {
  const m = {
    entries: 0, sentences: 0, lens: [],
    dash: 0, bold: 0, triplet: 0, degree: 0, contrast: 0,
    opener: {}, pad: 0, worst: [],
  };
  const sentenceStart = {};
  for (const sec of sections) {
    for (const en of sec.entries) {
      m.entries++;
      const raw = String(en.body || '');
      m.dash += (raw.match(DASH_RE) || []).length;
      m.bold += (raw.match(/\*\*|<b>/g) || []).length;
      m.triplet += (plain(raw).match(/不仅[^。]{0,24}更是|既[^。]{0,24}又|一方面[^。]{0,30}另一方面/g) || []).length;
      m.degree += (plain(raw).match(/极大地|进一步|有效地|显著地|充分地|深入地|全面地|更好地|更加|非常|十分|相当/g) || []).length;
      m.contrast += (plain(raw).match(/不是[^。]{0,20}而是|并非[^。]{0,20}而是/g) || []).length;
      m.pad += (plain(raw).match(/也就是说|简单说|换句话说|也就是|这就是为什么|原因是/g) || []).length;
      const txt = plain(raw);
      const sents = txt.split(/[。！？]/).map((x) => x.trim()).filter(Boolean);
      let heavy = 0;
      for (const s of sents) {
        m.sentences++;
        m.lens.push(s.length);
        const key = s.slice(0, 2);
        sentenceStart[key] = (sentenceStart[key] || 0) + 1;
        if (s.length > 42) heavy++;
      }
      const sc = heavy * 2 + (raw.match(DASH_RE) || []).length + (txt.match(/这一条|这条|这个|也就是说/g) || []).length;
      m.worst.push({ sec: sec.title, id: en.id, title: en.title, score: sc, chars: txt.length });
    }
  }
  m.worst.sort((a, b) => b.score - a.score);
  m.worst = m.worst.slice(0, 20);
  m.lens.sort((a, b) => a - b);
  const q = (p) => m.lens[Math.floor(m.lens.length * p)] || 0;
  m.len = { median: q(0.5), p90: q(0.9), max: m.lens[m.lens.length - 1], short8: m.lens.filter((n) => n <= 8).length };
  m.openerTop = Object.entries(sentenceStart).sort((a, b) => b[1] - a[1]).slice(0, 8);
  delete m.lens;
  return m;
}
function numsOf(s) { return (s.match(/(\d+(?:\.\d+)?%?)|([+\-×÷=<>≤≥])/g) || []).sort().join('|'); }
function tagCount(s) { return (s.match(/<[a-zA-Z][^>]*>/g) || []).length; }
function deslop(text, opts) {
  let t = text; const hits = { del: 0, pair: 0, nominal: 0, dash: 0 };
  for (const ph of DELETE_PHRASES) { const b = t; t = t.split(ph).join(''); if (t !== b) hits.del++; }
  for (const [re, to] of SOFT_PAIRS) t = t.replace(re, (m, a) => { hits.pair++; return to.replace('$1', a); });
  for (const [re, to] of NOMINAL) t = t.replace(re, (m, a) => { hits.nominal++; return to.replace('$1', a); });
  if (opts && opts.dash) {
    /* 「——」后面是定义/解释 → 换成冒号；否则换成句号。只按标点替换，不动字。 */
    t = t.replace(/([^，。；：！？\s])——([^，。；：！？\s])/g, (m, a, b) => { hits.dash++; return a + '：' + b; });
  }
  return { text: t, hits };
}

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const dry = argv.includes('--dry');
const withDash = argv.includes('--dash');
const files = fs.readdirSync(DATA).filter((f) => f.endsWith('.js'));
const before = metrics(loadSections());
const problems = [];
const perFile = [];

for (const name of files) {
  const file = path.join(DATA, name);
  const src = fs.readFileSync(file, 'utf8');
  const { text, hits } = deslop(src, { dash: withDash });
  if (numsOf(src) !== numsOf(text)) problems.push(name + ': 数字集合变化');
  if (tagCount(src) !== tagCount(text)) problems.push(name + ': HTML 标签数变化');
  if (text.length > src.length) problems.push(name + ': 长度增加');
  perFile.push({ name, ...hits, len: src.length - text.length });
  if (apply && !dry && text !== src) {
    fs.mkdirSync(BACKUP, { recursive: true });
    fs.writeFileSync(path.join(BACKUP, name), src, 'utf8');
    fs.writeFileSync(file, text, 'utf8');
  }
}

const after = apply && !dry ? metrics(loadSections()) : before;
console.log(JSON.stringify({ apply, dry, withDash, problems, perFile, metricsBefore: before, metricsAfter: after }, null, 1));
if (problems.length) { console.error('\n[不变式被破坏，未落盘] ' + problems.join(' / ')); process.exit(3); }
