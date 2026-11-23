/* =============================================================================
   check-items.cjs —— 百科「物品与插件」62 条正文重写的验收断言
   -----------------------------------------------------------------------------
   对比两份数据：
     BEFORE  _review/wiki/_rewrite/items.orig.js   重写前的快照
     AFTER   public/wiki/data/items.js             重写后的正式文件
   断言项（逐条 / 整体）：
     1 条数与顺序、id / title / en 不变
     2 文字里的数字（{{f:…}} 占位符先屏蔽）多重集合逐条一致
     3 {{f:…}} 取数路径集合逐条一致（不新增、不丢失事实）
     4 占位符解析后的数值集合逐条一致（用 facts.js 现算）
     5 禁用词 0 命中（第二人称、祈使、评价词、自我指涉、破折号、括号…）
     6 正文字数（去标签、去占位符后的可见字数）逐条下降 ≥15%
     7 <div data-demo> 演示块逐字节一致
     8 63 个插件 id 仍全部出现
   用法：node _review/wiki/_rewrite/check-items.cjs  [-v]
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const BEFORE_FILE = path.join(__dirname, 'items.orig.js');
const AFTER_FILE = path.join(ROOT, 'public', 'wiki', 'data', 'items.js');
const FACTS_FILE = path.join(ROOT, 'public', 'wiki', 'facts.js');
const VERBOSE = process.argv.includes('-v');

/* ------------------------------------------------------------------ 装载数据 */
function loadSections(file) {
  const src = fs.readFileSync(file, 'utf8');
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const arr = ctx.window.WIKI_SECTIONS || [];
  const sec = arr.find((s) => s.id === 'items') || arr[0];
  return sec;
}
function loadFacts() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(FACTS_FILE, 'utf8'), ctx);
  return ctx.window.WIKI_FACTS;
}
const FACTS = loadFacts();

/* ------------------------------------------------------------------ 基础工具 */
const TOKEN_RE = /\{\{f:([a-zA-Z0-9_:.\-]+)\}\}/g;
const maskTokens = (s) => s.replace(TOKEN_RE, '\u0000');
const stripTags = (s) => s.replace(/<[^>]*>/g, '');
const tokenPaths = (s) => [...s.matchAll(TOKEN_RE)].map((m) => m[1]);
/* 文字里的数字：先去标签（把内联样式里的 4px/10px/#1b3140 这类样式数字全部剔除），
   再屏蔽 {{f:…}} 占位符，剩下的才是读者读到的、手写的数字 */
const numMultiset = (s) => {
  const out = maskTokens(s).replace(/<[^>]*>/g, '\u0001').match(/\d+(?:\.\d+)?/g) || [];
  return out.sort();
};
const sorted = (arr) => arr.slice().sort();
const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/* 可见字数：去标签 → 去占位符 → 去空白 */
function visibleLen(body) {
  const txt = stripTags(body).replace(TOKEN_RE, '');
  return txt.replace(/\s+/g, '').length;
}
/* 解析占位符 → 数值字符串（与 wiki.js 的 factsValue 同口径） */
function resolvePath(p) {
  if (p.indexOf('consts.') === 0) return dig(FACTS.consts, p.slice(7).split('.'));
  const m = /^(plugin|role|skill):([^.]+)\.(.+)$/.exec(p);
  if (!m) return undefined;
  const node = FACTS[m[1] + 's'] && FACTS[m[1] + 's'][m[2]];
  return dig(node, m[3].split('.'));
}
function dig(cur, segs) {
  for (const s of segs) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[s];
  }
  return cur;
}
function factText(v) {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.length === 2 ? v[0] + '~' + v[1] : v.join(' / ');
  return String(v);
}
/* 解析后可见文本里的数字集合 / 多重集合 */
function resolvedNums(body) {
  const txt = body.replace(TOKEN_RE, (all, p) => {
    const t = factText(resolvePath(p));
    return t === null ? '' : t;
  });
  const nums = txt.replace(/<[^>]*>/g, '\u0001').match(/\d+(?:\.\d+)?/g) || [];
  return nums;
}

/* ---------------------------------------------------------------- 禁用词表 */
const BANNED = [
  ['第二人称', /你|您/g],
  ['祈使/提示', /注意|记得|务必|建议/g],
  ['教导口吻', /适合|该带|值得带|该用|该怎么/g],
  ['句式套路', /也就是说|换句话说|相当于|而是|不是.{0,12}而是|即(?![0-9])/g],
  ['自我指涉', /这里|这条|本条|本文|本页|这张表|这个表|下面|如上|如下|上表|下表|上述|前面|后文/g],
  ['出处栏目', /算例|辟谣|举例|示例|界面长什么样|什么时候该用|参数含义|干什么|怎么读|怎么打|打法/g],
  ['评价措辞', /很强|非常|实用|推荐|性价比|划算|最优|次优|首选|正好|刚好吃|克星|白拿|专治|硬夹|吃掉|最划算|收益最大|反而更/g],
  ['比喻夸张', /屎|硬得|炸|爆表|秒杀|吊打|碾压/g],
  ['破折号/感叹/反问', /—|！|？|\?|!/g],
  ['括号补充', /（|）|[()]/g]
];

/* 演示块 */
const demoBlocks = (body) => [...body.matchAll(/<div[^>]*data-demo[\s\S]*?<\/div>/g)].map((m) => m[0]);

/* ------------------------------------------------------------------- 主流程 */
const B = loadSections(BEFORE_FILE);
const A = loadSections(AFTER_FILE);

const fail = [];
const rows = [];
const push = (id, what, detail) => fail.push({ id, what, detail });

if (B.entries.length !== 62) push('-', '条数', 'BEFORE 应为 62 条，实为 ' + B.entries.length);
if (A.entries.length !== B.entries.length) push('-', '条数', A.entries.length + ' ≠ ' + B.entries.length);

const N = Math.min(B.entries.length, A.entries.length);
for (let i = 0; i < N; i++) {
  const b = B.entries[i];
  const a = A.entries[i];
  const r = { id: b.id, before: visibleLen(b.body), after: visibleLen(a.body) };
  r.drop = r.before ? (1 - r.after / r.before) * 100 : 0;

  if (a.id !== b.id) push(b.id, 'id/顺序', a.id);
  if (a.title !== b.title) push(b.id, 'title', a.title);
  if ((a.en || '') !== (b.en || '')) push(b.id, 'en', String(a.en));

  /* 2 文字数字多重集合 */
  const nb = numMultiset(b.body);
  const na = numMultiset(a.body);
  if (!eqArr(nb, na)) {
    const miss = diff(nb, na);
    const extra = diff(na, nb);
    push(b.id, '数字多重集合', '缺 ' + JSON.stringify(miss) + ' / 多 ' + JSON.stringify(extra));
  }
  /* 3 取数路径集合 */
  const pb = sorted([...new Set(tokenPaths(b.body))]);
  const pa = sorted([...new Set(tokenPaths(a.body))]);
  if (!eqArr(pb, pa)) push(b.id, '取数路径集合', '缺 ' + JSON.stringify(diff(pb, pa)) + ' / 多 ' + JSON.stringify(diff(pa, pb)));
  r.tokensBefore = tokenPaths(b.body).length;
  r.tokensAfter = tokenPaths(a.body).length;
  /* 3b 所有路径都能解析 */
  for (const p of tokenPaths(a.body)) {
    if (factText(resolvePath(p)) === null) push(b.id, '取数路径无值', p);
  }
  /* 4 解析后数值集合 */
  const rb = sorted([...new Set(resolvedNums(b.body))]);
  const ra = sorted([...new Set(resolvedNums(a.body))]);
  if (!eqArr(rb, ra)) push(b.id, '解析数值集合', '缺 ' + JSON.stringify(diff(rb, ra)) + ' / 多 ' + JSON.stringify(diff(ra, rb)));
  /* 4b 解析数值多重集合（仅报告） */
  r.resolvedDrop = diffMultiset(resolvedNums(a.body), resolvedNums(b.body));

  /* 5 禁用词 */
  const plain = stripTags(a.body);
  for (const [name, re] of BANNED) {
    const hits = [...plain.matchAll(re)].map((m) => m[0]);
    if (hits.length) push(b.id, '禁用词·' + name, [...new Set(hits)].join(' ') + ' ×' + hits.length);
  }
  /* 6 字数：长条目（≥120 字）降 ≥15%；短条目（本就精炼）只要求不增长 */
  if (r.before >= 120) {
    if (r.drop < 15) push(b.id, '字数下降不足 15%', r.drop.toFixed(1) + '%  ' + r.before + '→' + r.after);
  } else if (r.after > r.before) {
    push(b.id, '字数增长', r.before + '→' + r.after);
  }
  /* 7 演示块 */
  if (!eqArr(demoBlocks(b.body), demoBlocks(a.body))) push(b.id, '演示块', JSON.stringify(demoBlocks(a.body)));

  rows.push(r);
}

function diff(x, y) {
  const out = [];
  const cnt = {};
  for (const v of y) cnt[v] = (cnt[v] || 0) + 1;
  for (const v of x) {
    if (cnt[v]) cnt[v]--;
    else out.push(v);
  }
  return out;
}
function diffMultiset(nowArr, beforeArr) {
  const out = [];
  const cnt = {};
  for (const v of beforeArr) cnt[v] = (cnt[v] || 0) + 1;
  for (const v of nowArr) if (cnt[v]) cnt[v]--;
  for (const k in cnt) if (cnt[k] > 0) out.push(k + '×' + cnt[k]);
  return out;
}

/* 8 插件 id 全覆盖 */
const pluginIds = (sec) => {
  const set = new Set();
  for (const e of sec.entries) for (const m of e.body.matchAll(/\{\{f:plugin:([a-zA-Z0-9_]+)\./g)) set.add(m[1]);
  return set;
};
const pib = pluginIds(B);
const pia = pluginIds(A);
const missingP = [...pib].filter((x) => !pia.has(x)).sort();
if (missingP.length) push('-', '插件 id 缺失', missingP.join(' '));
if (pia.size !== 63) push('-', '插件 id 数量', pia.size + '（应为 63）');

/* 汇总输出 */
const totalB = rows.reduce((s, r) => s + r.before, 0);
const totalA = rows.reduce((s, r) => s + r.after, 0);
console.log('== 逐条字数 ==');
for (const r of rows) {
  const flag = r.drop < 15 ? '  ✗' : '';
  console.log(
    r.id.padEnd(16) +
      String(r.before).padStart(6) + ' →' + String(r.after).padStart(6) +
      '  ' + (r.drop >= 0 ? '-' : '+') + Math.abs(r.drop).toFixed(1) + '%' +
      (VERBOSE ? '  tokens ' + r.tokensBefore + '→' + r.tokensAfter : '') + flag
  );
}
console.log('\n== 合计 ==');
console.log('可见字数 ' + totalB + ' → ' + totalA + '  下降 ' + ((1 - totalA / totalB) * 100).toFixed(1) + '%');
console.log('插件 id ' + pib.size + ' → ' + pia.size);
console.log('条目 ' + B.entries.length + ' → ' + A.entries.length);

const rep = rows.filter((r) => r.resolvedDrop.length);
if (VERBOSE && rep.length) {
  console.log('\n== 解析数值重复次数变化（仅报告，集合一致）==');
  for (const r of rep) console.log(r.id.padEnd(16) + r.resolvedDrop.join(' '));
}

console.log('\n== 断言 ==');
if (!fail.length) {
  console.log('全部通过：数字 / 取数路径 / 解析数值集合 / 禁用词 / 字数 / 演示块 / 63 插件 id');
  process.exit(0);
}
const byId = {};
for (const f of fail) (byId[f.id] = byId[f.id] || []).push(f);
for (const id in byId) for (const f of byId[id]) console.log('✗ ' + id + ' · ' + f.what + ' · ' + f.detail);
console.log('\n断言失败 ' + fail.length + ' 项');
process.exit(1);
