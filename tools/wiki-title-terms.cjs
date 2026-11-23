const fs = require('fs');
const DATA = 'F:/Game/Debug-lite/public/wiki/data';

/* 1) 入门十二条标题改成名词短语 */
const TITLES = [
  ['这是什么样的游戏', '玩法'],
  ['进来先做什么', '主界面'],
  ['一局怎么打', '对局流程'],
  ['战斗画面上有什么', '战斗界面'],
  ['怎么算赢', '胜负判定'],
  ['配置是什么', '出战配置'],
  ['AI 是什么', '战术程序'],
  ['东西从哪来', '仓库与插件'],
  ['打不过怎么办', '低伤害与失利'],
  ['术语小抄', '术语'],
  ['接下来读什么', '索引'],
];
let f1 = `${DATA}/intro.js`;
let t1 = fs.readFileSync(f1, 'utf8');
let n1 = 0;
for (const [a, b] of TITLES) {
  const re = new RegExp("title: ?'" + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'", 'g');
  const before = t1;
  t1 = t1.replace(re, "title: '" + b + "'");
  if (t1 !== before) n1++;
}
fs.writeFileSync(f1, t1, 'utf8');
console.log('intro 标题改', n1, '条');

/* 2) HP/MP/SP 与中文名的空格和括号 */
const fixes = [
  ['HP （生命值）', 'HP（生命值）'],
  ['MP （法力）', 'MP（法力）'],
  ['SP （体力）', 'SP（体力）'],
];
let n2 = 0;
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js'))) {
  const p = `${DATA}/${f}`;
  let t = fs.readFileSync(p, 'utf8');
  const before = t;
  for (const [a, b] of fixes) t = t.split(a).join(b);
  if (t !== before) { fs.writeFileSync(p, t, 'utf8'); n2++; }
}
console.log('空格修正文件数', n2);

/* 3) 正文里 MP/SP 与中文名混用：句子里优先中文名 */
const PROSE = [
  ['消耗 MP ', '消耗法力'],
  ['消耗 SP ', '消耗体力'],
  ['MP 上限 ', '法力上限 '],
  ['SP 上限 ', '体力上限 '],
  ['MP 见底', '法力见底'],
  ['SP 见底', '体力见底'],
  ['回 MP', '回法力'],
  ['回 SP', '回体力'],
];
let n3 = 0;
for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.js'))) {
  const p = `${DATA}/${f}`;
  let t = fs.readFileSync(p, 'utf8');
  const before = t;
  for (const [a, b] of PROSE) t = t.split(a).join(b);
  if (t !== before) { fs.writeFileSync(p, t, 'utf8'); n3++; }
}
console.log('术语统一文件数', n3);
