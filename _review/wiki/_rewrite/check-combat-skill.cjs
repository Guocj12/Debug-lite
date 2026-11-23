/**
 * check-combat-skill.cjs —— 战斗机制 / 技能与弹幕 正文重写断言
 *
 * 用法：node _review/wiki/_rewrite/check-combat-skill.cjs
 * 退出码 0 = 全部通过，1 = 有断言失败。
 *
 * 比对对象：
 *   原件  _review/wiki/_rewrite/orig-cs/{combat,skills}.js
 *   改后  public/wiki/data/{combat,skills}.js
 *
 * 断言：
 *   A. 词条数量、id、title 一一相同且顺序一致
 *   B. 每条正文的「数字多重集合」完全相同（不新增、不丢、不改值）
 *   C. 每题禁用词 0 命中：第二人称、祈使、折算口吻、栏目名、括号补充说明
 *   D. 可见文字字数下降 ≥ 15%（合并两类统计）
 *   E. 演示块 <div data-demo> 的数量与 data-id / data-demo 序列不变
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../../');
const LIVE = path.join(ROOT, 'public/wiki/data');
const ORIG = path.join(__dirname, 'orig-cs');
const FILES = ['combat.js', 'skills.js'];

function load(file, dir) {
  const raw = fs.readFileSync(path.join(dir, file), 'utf8');
  const window = {};
  new Function('window', raw)(window);
  return window.WIKI_SECTIONS[0];
}
function textOf(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
const visibleLen = (html) => textOf(html).replace(/\s/g, '').length;
function numMultiset(html) {
  const m = textOf(html).match(/\d+(?:\.\d+)?/g) || [];
  const c = new Map();
  for (const x of m) c.set(x, (c.get(x) || 0) + 1);
  return c;
}
const demos = (html) => html.match(/<div data-demo[^>]*>/g) || [];

/* 禁用词：第二人称、祈使、折算、栏目名、教学习惯语 */
const BANNED = [
  ['第二人称-你', /你/],
  ['第二人称-您', /您/],
  ['祈使-注意', /注意/],
  ['祈使-记得', /记得/],
  ['祈使-务必', /务必/],
  ['祈使-建议', /建议/],
  ['折算-也就是说', /也就是说/],
  ['折算-换句话说', /换句话说/],
  ['折算-相当于', /相当于/],
  ['折算-即', /即/],
  ['折算-不是而是', /不是[^。]{0,24}而是/],
  ['折算-不是', /不是/],
  ['栏目名-算例', /算例/],
  ['栏目名-辟谣', /辟谣/],
  ['栏目名-举例', /举例/],
  ['栏目名-示例', /示例/],
  ['栏目名-界面', /界面长什么样/],
  ['栏目名-时机', /什么时候该用/],
  ['栏目名-参数含义', /参数含义/],
  ['自我指涉-本文', /本文/],
  ['自我指涉-下面', /下面/],
  ['自我指涉-如上', /如上/],
  ['自我指涉-这里', /这里/],
  ['自我指涉-这条', /这条/],
  ['教学-怎么用', /怎么用/],
  ['教学-常见错法', /常见错法/],
  ['教学-打不过', /打不过/],
  ['教学-干什么', /干什么/],
  ['教学-必须/应当/切记', /必须|应当|切记|教/],
  ['标点-破折号', /—/],
  ['标点-感叹号', /！/],
  ['标点-问号', /？/],
  ['引号套用', /「[^」]{0,20}」：/]
];

/* 括号补充说明：单位与公式分组之外的中文括注 */
function badParens(html) {
  const t = textOf(html);
  const out = [];
  const re = /（([^）]{1,40})）/g;
  let m;
  while ((m = re.exec(t))) {
    const c = m[1];
    if (!/[\u4e00-\u9fa5]/.test(c)) continue;                 // 纯数字、纯符号
    if (/^[0-9.]+\s*(格|点|帧|px|%|次|条|枚|发|层)$/.test(c)) continue;  // 单位
    if (/[+\-−×÷=<>]/.test(c) && c.length <= 12) continue;    // 公式分组
    out.push(m[0]);
  }
  return out;
}

let fails = 0;
const rows = [];
let lenBefore = 0;
let lenAfter = 0;

for (const file of FILES) {
  const a = load(file, ORIG);
  const b = load(file, LIVE);

  if (a.id !== b.id) { console.log(`✗ ${file} 大类 id 改变: ${a.id} → ${b.id}`); fails++; }
  if (a.title !== b.title) { console.log(`✗ ${file} 大类标题改变`); fails++; }
  if (a.entries.length !== b.entries.length) {
    console.log(`✗ ${file} 词条数 ${a.entries.length} → ${b.entries.length}`);
    fails++;
  }
  const n = Math.min(a.entries.length, b.entries.length);
  for (let i = 0; i < n; i++) {
    const ea = a.entries[i], eb = b.entries[i];
    const tag = `${ea.id}`;
    if (ea.id !== eb.id) { console.log(`✗ ${tag} id 改变 → ${eb.id}`); fails++; }
    if (ea.title !== eb.title) { console.log(`✗ ${tag} 标题改变 ${ea.title} → ${eb.title}`); fails++; }

    const ma = numMultiset(ea.body), mb = numMultiset(eb.body);
    const keys = new Set([...ma.keys(), ...mb.keys()]);
    const diff = [];
    for (const k of keys) if ((ma.get(k) || 0) !== (mb.get(k) || 0)) diff.push(`${k}:${ma.get(k) || 0}→${mb.get(k) || 0}`);
    if (diff.length) { console.log(`✗ ${tag} 数字集合不一致 ${diff.join(' ')}`); fails++; }

    const da = demos(ea.body).join('|'), db = demos(eb.body).join('|');
    if (demos(ea.body).length !== demos(eb.body).length) {
      console.log(`✗ ${tag} 演示块数量 ${demos(ea.body).length} → ${demos(eb.body).length}`);
      fails++;
    } else if (da !== db) { console.log(`✗ ${tag} 演示块标识改变`); fails++; }

    const prose = eb.body.replace(/<table[\s\S]*?<\/table>/g, ' ');
    const txt = textOf(prose);
    const hits = BANNED.filter(([, re]) => re.test(txt)).map(([nm]) => nm);
    if (hits.length) { console.log(`✗ ${tag} 禁用词 ${hits.join(',')}`); fails++; }

    const par = badParens(eb.body);
    if (par.length) { console.log(`✗ ${tag} 括注残留 ${par.join(' ')}`); fails++; }

    const la = visibleLen(ea.body), lb = visibleLen(eb.body);
    lenBefore += la; lenAfter += lb;
    rows.push({ sec: b.id, id: ea.id, title: ea.title, before: la, after: lb, demos: demos(eb.body).length });
  }
}

const cut = 1 - lenAfter / lenBefore;
if (cut < 0.15) { console.log(`✗ 字数下降 ${(cut * 100).toFixed(2)}% < 15%`); fails++; }

const fs2 = fs;
const out = {
  时间: new Date().toISOString(),
  字数: { before: lenBefore, after: lenAfter, cut: +(cut * 100).toFixed(2) + '%' },
  词条: rows.length,
  演示块: rows.reduce((a, r) => a + r.demos, 0),
  结果: fails ? 'FAIL' : 'PASS',
  明细: rows
};
fs2.writeFileSync(path.join(__dirname, 'check-report.json'), JSON.stringify(out, null, 1), 'utf8');

for (const sec of ['combat', 'skill']) {
  const rs = rows.filter((r) => r.sec === sec);
  const b = rs.reduce((a, r) => a + r.before, 0), af = rs.reduce((a, r) => a + r.after, 0);
  console.log(`${sec}: ${rs.length} 条  ${b} → ${af} 字 (${((af / b - 1) * 100).toFixed(1)}%)`);
}
console.log(`合计: ${rows.length} 条  ${lenBefore} → ${lenAfter} 字，下降 ${(cut * 100).toFixed(2)}%`);
console.log(fails ? `断言失败 ${fails} 项` : '全部断言通过');
process.exit(fails ? 1 : 0);
