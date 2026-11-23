'use strict';
/* =====================================================================
   check-ai-modes-faq.cjs —— 百科「AI 编辑 / 模式与段位 / 常见误解与排错」重写验收
   ---------------------------------------------------------------------
   比对对象：_review/wiki/_rewrite/baseline/*.js（重写前快照）与 public/wiki/data/*.js（当前）。
   断言项：
     1 数字多重集合逐条一致（数字、百分比、公式系数不得变动）
     2 禁用词 0 命中（第二人称、祈使、栏目名、破折号、感叹反问、即/也就是说/相当于）
     3 每条词条中文字数下降 ≥ 15%（整节同样）
     4 <div data-demo> 演示块逐条一致
     5 DSL 构造器名称与 server/ai/dsl.js 对照，全部仍有承载词条
   用法：node check-ai-modes-faq.cjs        失败退出码 1
   ===================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATA = path.join(ROOT, 'public', 'wiki', 'data');
const BASE = path.join(__dirname, 'baseline');
const FILES = ['ai.js', 'modes.js', 'faq.js'];
const DROP_MIN = 0.15;

const BAN = [
  { name: '第二人称', re: /[你您]/ },
  { name: '祈使/教学口吻', re: /注意|记得|务必|建议/ },
  { name: '模糊连接词', re: /也就是说|换句话说|相当于/ },
  { name: '即字说明', re: /(?<![立随])即(?![便刻将使])/ },
  { name: '别字祈使', re: /别(?=[把再用指找想对拿写看按让以只])/ },
  { name: '请字祈使', re: /请(?=[在按先看用把将])/ },
  { name: '不是X而是Y', re: /不是[^。！？]{0,24}而是/ },
  { name: '破折号/感叹/反问', re: /——|！|？/ },
  { name: '栏目名', re: /算例|辟谣|举例|示例|界面长什么样|什么时候该用|参数含义|干什么|常见错法|最佳实践|应该/ },
  { name: '自我指涉', re: /这里|这条|本文|下面|如上/ },
];

/* DSL 构造器 → 百科里的中文承载词（server/ai/dsl.js 的 16 块 + 表达式/条件糖） */
const DSL_TERMS = {
  program: '战术程序', seq: '顺序块', loop: '无限循环', loopN: '固定次数循环',
  loopUntil: '带条件循环', break_: '跳出', if_: '条件块',
  'act.move': '移动', 'act.dodge': '闪避', 'act.skill': '放技能', 'act.turn': '转向',
  'act.defend': '防御', 'act.wait': '等待', skill: '默认战斗块',
  'cond.hpOf': '血量比较', 'cond.facingFoe': '面朝敌人', 'cond.facingAway': '背对敌人',
  'cond.gap': '距离比较', 'cond.skillReady': '技能就绪', 'cond.canCast': '可施放',
  'cond.random': '概率', and: '且', or: '或', not: '非',
};

const stripTags = (h) => String(h)
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const cjk = (s) => (String(s).match(/[\u4e00-\u9fff]/g) || []).length;
const numsOf = (h) => stripTags(h).match(/\d+(?:\.\d+)?%?/g) || [];
const demosOf = (h) => String(h).match(/<div data-demo[\s\S]*?<\/div>/g) || [];
const multisetEqual = (a, b) => [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

function load(dir, file) {
  const p = path.join(dir, file);
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(p, 'utf8'), sandbox, { filename: p });
  return sandbox.window.WIKI_SECTIONS[0];
}

let failures = 0;
const rows = [];

for (const file of FILES) {
  const before = load(BASE, file);
  const after = load(DATA, file);
  const tag = file.replace('.js', '');

  if (before.id !== after.id || before.title !== after.title) {
    console.log(`✗ ${file} 大类 id/title 变动`); failures++;
  }
  if (before.entries.length !== after.entries.length) {
    console.log(`✗ ${file} 条数 ${before.entries.length} → ${after.entries.length}`); failures++;
  }

  let sumBefore = 0, sumAfter = 0;
  after.entries.forEach((e, i) => {
    const o = before.entries[i];
    if (!o || o.id !== e.id || o.title !== e.title) {
      console.log(`✗ ${file} 第 ${i + 1} 条 id/title 变动：${o && o.id} → ${e.id}`);
      failures++;
      return;
    }
    const d0 = cjk(stripTags(o.body));
    const d1 = cjk(stripTags(e.body));
    const drop = d0 ? (d0 - d1) / d0 : 0;
    const sameNums = multisetEqual(numsOf(o.body), numsOf(e.body));
    const text = stripTags(e.body);
    const bans = BAN.filter((b) => b.re.test(text)).map((b) => b.name);
    const sameDemo = JSON.stringify(demosOf(o.body)) === JSON.stringify(demosOf(e.body));
    const ok = sameNums && !bans.length && sameDemo && drop >= DROP_MIN;
    if (!ok) {
      failures++;
      console.log(`✗ ${file}/${e.id} 数字=${sameNums} 禁用词=${bans.join('/') || '无'} 演示=${sameDemo} 降幅=${(drop * 100).toFixed(1)}%`);
    }
    sumBefore += d0; sumAfter += d1;
    rows.push({ file: tag, id: e.id, title: e.title, before: d0, after: d1, drop: Number((drop * 100).toFixed(1)), sameNums, bans, sameDemo });
  });

  const fileDrop = (sumBefore - sumAfter) / sumBefore;
  if (fileDrop < DROP_MIN) { failures++; console.log(`✗ ${file} 整节降幅不足：${(fileDrop * 100).toFixed(1)}%`); }
  console.log(`${tag}: ${after.entries.length} 条，中文 ${sumBefore} → ${sumAfter}，降幅 ${(fileDrop * 100).toFixed(1)}%`);
}

/* ---------------- DSL 构造器对照 server/ai/dsl.js ---------------- */
const dsl = require(path.join(ROOT, 'server', 'ai', 'dsl.js'));
const exported = Object.keys(dsl).filter((k) => k !== 'spec');
const specNames = dsl.spec.map((s) => String(s[0]));
const aiText = load(DATA, 'ai.js').entries.map((e) => stripTags(e.body)).join(' ');
const aiTextBefore = load(BASE, 'ai.js').entries.map((e) => stripTags(e.body)).join(' ');

const latinAfter = exported.filter((n) => aiText.includes(n)).length;
const latinBefore = exported.filter((n) => aiTextBefore.includes(n)).length;
if (latinAfter !== latinBefore) { failures++; console.log(`✗ DSL 拉丁名出现数变动 ${latinBefore} → ${latinAfter}`); }

const uncovered = [];
let newlyCovered = 0;
for (const name of Object.keys(DSL_TERMS)) {
  const term = DSL_TERMS[name];
  const inAfter = aiText.includes(term);
  const inBefore = aiTextBefore.includes(term);
  if (!inAfter) uncovered.push(`${name}→${term}`);
  if (!inBefore && inAfter) newlyCovered++;
}
if (uncovered.length) { failures++; console.log(`✗ DSL 承载词缺失：${uncovered.join(', ')}`); }
console.log(`DSL: 导出 ${exported.length} 个构造器，spec 签名 ${specNames.length} 条；中文承载词 ${Object.keys(DSL_TERMS).length - uncovered.length}/${Object.keys(DSL_TERMS).length} 命中（重写新增覆盖 ${newlyCovered} 个），拉丁名出现数 ${latinBefore} → ${latinAfter}`);

const totalBefore = rows.reduce((s, r) => s + r.before, 0);
const totalAfter = rows.reduce((s, r) => s + r.after, 0);
console.log(`合计：${rows.length} 条，中文 ${totalBefore} → ${totalAfter}，降幅 ${(((totalBefore - totalAfter) / totalBefore) * 100).toFixed(1)}%`);
console.log(failures ? `未通过项：${failures}` : '全部断言通过');

fs.writeFileSync(path.join(__dirname, 'dump', 'result.json'), JSON.stringify({ rows, failures, totalBefore, totalAfter }, null, 2));
process.exitCode = failures ? 1 : 0;
