/* 装配 + 断言：把 new/*.js 的正文套回 doc，保留 id/title/en、表格与演示块位置 */
'use strict';
const fs = require('fs');
const path = require('path');
const HERE = __dirname;

function loadDoc(file) {
  const raw = fs.readFileSync(path.join(HERE, 'orig', file), 'utf8');
  const window = {};
  new Function('window', raw)(window);
  return { raw, section: window.WIKI_SECTIONS[0] };
}

function textOf(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
function nums(html) {
  const m = textOf(html).match(/\d+(?:\.\d+)?/g);
  return m ? m.slice().sort() : [];
}
function count(arr) {
  const m = new Map();
  for (const x of arr) m.set(x, (m.get(x) || 0) + 1);
  return m;
}
function textLen(html) { return textOf(html).replace(/\s/g, '').length; }

const BANNED = [
  ['你', /你/], ['您', /您/],
  ['注意', /注意/], ['记得', /记得/], ['务必', /务必/], ['建议', /建议/],
  ['也就是说', /也就是说/], ['换句话说', /换句话说/], ['相当于', /相当于/],
  ['即', /即/],
  ['算例', /算例/], ['辟谣', /辟谣/], ['举例', /举例/], ['示例', /示例/],
  ['本文', /本文/], ['下面', /下面/], ['如上', /如上/], ['这里', /这里/], ['这条', /这条/],
  ['怎么用', /怎么用/], ['常见错法', /常见错法/], ['打不过', /打不过/],
  ['参数含义', /参数含义/], ['干什么', /干什么/], ['界面长什么样', /界面长什么样/],
  ['什么时候该用', /什么时候该用/],
  ['不是…而是', /不是[^。]{0,24}而是/], ['而是', /而是/], ['不是', /不是/],
  ['破折号', /—/], ['感叹号', /！/], ['问号', /？/],
  ['教你', /教|教你|应当|必须|切记/],
  ['引号套用', /「[^」]{0,20}」：/]
];

function badParen(html) {
  const t = textOf(html);
  const out = [];
  const re = /（([^）]{1,40})）/g;
  let m;
  while ((m = re.exec(t))) {
    const c = m[1];
    if (!/[\u4e00-\u9fa5]/.test(c)) continue;              // 纯数字/单位
    if (/^[0-9.]+\s*(格|点|帧|px|%|次|条|枚|发|层)$/.test(c)) continue;
    if (/[+\-−×÷=<>]/.test(c) && c.length <= 12) continue;   // 公式分组
    out.push(m[0]);
  }
  return out;
}

const patches = {};
for (const f of fs.readdirSync(path.join(HERE, 'new'))) {
  if (!f.endsWith('.js')) continue;
  Object.assign(patches, require(path.join(HERE, 'new', f)));
}

const report = { entries: [], totals: {}, problems: [] };

for (const file of ['combat.js', 'skills.js']) {
  const { section } = loadDoc(file);
  const outEntries = [];
  let lenBefore = 0, lenAfter = 0, numsBefore = 0, numsAfter = 0;

  for (const e of section.entries) {
    const patch = patches[e.id];
    let body = e.body;
    if (patch) {
      const tables = e.body.match(/<table[\s\S]*?<\/table>/g) || [];
      const demos = e.body.match(/<div data-demo[\s\S]*?<\/div>/g) || [];
      body = patch
        .replace(/\[\[D(\d+)\]\]/g, (m, i) => demos[+i] || '')
        .replace('[[T]]', tables[0] || '')
        .replace('[[T1]]', tables[1] || '')
        .replace('[[D]]', demos.join(''));
      if (patch.includes('[[T]]') && !tables.length) report.problems.push(e.id + ' 声明了表格但原文没有');
      if (patch.includes('[[D]]') && !demos.length) report.problems.push(e.id + ' 声明了演示块但原文没有');
    }
    const demosBefore = (e.body.match(/<div data-demo[^>]*>/g) || []).join('|');
    const demosAfter = (body.match(/<div data-demo[^>]*>/g) || []).join('|');
    if (demosBefore !== demosAfter) report.problems.push(e.id + ' 演示块不一致: ' + demosBefore + ' => ' + demosAfter);

    const nb = nums(e.body), na = nums(body);
    const cb = count(nb), ca = count(na);
    const missing = [], extra = [];
    for (const [k, v] of cb) { const d = v - (ca.get(k) || 0); if (d > 0) missing.push(k + '×' + d); }
    for (const [k, v] of ca) { const d = v - (cb.get(k) || 0); if (d > 0) extra.push(k + '×' + d); }

    const txt = textOf(body.replace(/<table[\s\S]*?<\/table>/g, ' '));
    const hits = [];
    for (const [name, re] of BANNED) if (re.test(txt)) hits.push(name);
    const parens = badParen(body);

    if (patch) {
      if (missing.length) report.problems.push(e.id + ' 缺数字: ' + missing.join(' '));
      if (extra.length) report.problems.push(e.id + ' 多数字: ' + extra.join(' '));
      if (hits.length) report.problems.push(e.id + ' 禁用词: ' + hits.join(','));
      if (parens.length) report.problems.push(e.id + ' 括号: ' + parens.join(' '));
    }

    lenBefore += textLen(e.body); lenAfter += textLen(body);
    numsBefore += nb.length; numsAfter += na.length;
    report.entries.push({
      sec: section.id, id: e.id, title: e.title, patched: !!patch,
      lenBefore: textLen(e.body), lenAfter: textLen(body),
      numsBefore: nb.length, numsAfter: na.length,
      hits, missing, extra
    });
    outEntries.push({ id: e.id, title: e.title, en: e.en || '', body });
  }

  report.totals[section.id] = { lenBefore, lenAfter, numsBefore, numsAfter };
  fs.writeFileSync(path.join(HERE, 'out-' + file), buildFile(section, outEntries), 'utf8');
}

function buildFile(section, entries) {
  const head = "/* 百科正文：第三人称说明文，一栏一义，数值与公式保持原值 */\n" +
    "window['WIKI_SECTIONS'] = window['WIKI_SECTIONS'] || [];\n";
  const payload = { id: section.id, title: section.title, en: section.en || '', entries };
  return head + "window['WIKI_SECTIONS'].push(" + JSON.stringify(payload) + ");\n";
}

fs.writeFileSync(path.join(HERE, 'check-report.json'), JSON.stringify(report, null, 1), 'utf8');

for (const [k, v] of Object.entries(report.totals)) {
  console.log(`${k}: 字数 ${v.lenBefore} → ${v.lenAfter} (${((v.lenAfter / v.lenBefore - 1) * 100).toFixed(1)}%)  数字 ${v.numsBefore} → ${v.numsAfter}`);
}
const patched = report.entries.filter((x) => x.patched);
console.log('已重写 ' + patched.length + ' 条');
if (report.problems.length) {
  console.log('\n问题 ' + report.problems.length + ' 条：');
  for (const p of report.problems) console.log('  - ' + p);
} else {
  console.log('无断言问题');
}
