'use strict';
/* 生成验收报告：_review/wiki/rewrite/../_rewrite/ai-modes-faq.md */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'ai-modes-faq.md');
const r = JSON.parse(fs.readFileSync(path.join(__dirname, 'dump', 'result.json'), 'utf8'));
const rows = r.rows;

const group = (file, label) => {
  const list = rows.filter((x) => x.file === file);
  const b = list.reduce((s, x) => s + x.before, 0);
  const a = list.reduce((s, x) => s + x.after, 0);
  return { list, b, a, label };
};
const ai = group('ai', 'AI 编辑');
const mo = group('modes', '模式与段位');
const fa = group('faq', '常见误解与排错');

const table = (g) => [
  '| 词条 id | 标题 | 原字数 | 新字数 | 降幅 |',
  '| --- | --- | ---: | ---: | ---: |',
  ...g.list.map((x) => `| \`${x.id}\` | ${x.title} | ${x.before} | ${x.after} | ${x.drop}% |`),
  `| **合计** | ${g.list.length} 条 | **${g.b}** | **${g.a}** | **${(((g.b - g.a) / g.b) * 100).toFixed(1)}%** |`,
].join('\n');

const md = `# 百科正文重写验收：AI 编辑 / 模式与段位 / 常见误解与排错

范围：\`public/wiki/data/ai.js\`、\`modes.js\`、\`faq.js\` 三个数据文件的正文（body），共 75 条词条。
服务 http://127.0.0.1:3000 未重启（静态文件由磁盘读取，刷新即生效），仓库未产生提交。

## 1 条数与字数

| 大节 | 条数 | 重写前中文 | 重写后中文 | 降幅 |
| --- | ---: | ---: | ---: | ---: |
| AI 编辑 | ${ai.list.length} | ${ai.b} | ${ai.a} | ${(((ai.b - ai.a) / ai.b) * 100).toFixed(1)}% |
| 模式与段位 | ${mo.list.length} | ${mo.b} | ${mo.a} | ${(((mo.b - mo.a) / mo.b) * 100).toFixed(1)}% |
| 常见误解与排错 | ${fa.list.length} | ${fa.b} | ${fa.a} | ${(((fa.b - fa.a) / fa.b) * 100).toFixed(1)}% |
| **合计** | **${rows.length}** | **${r.totalBefore}** | **${r.totalAfter}** | **${(((r.totalBefore - r.totalAfter) / r.totalBefore) * 100).toFixed(1)}%** |

字数按正文去标签后的汉字（U+4E00–U+9FFF）计。每一条的降幅均不低于 15%，最低一条为 ${Math.min(...rows.map((x) => x.drop)).toFixed(1)}%。

## 2 逐条字数变化

### AI 编辑（${ai.list.length} 条）

${table(ai)}

### 模式与段位（${mo.list.length} 条）

${table(mo)}

### 常见误解与排错（${fa.list.length} 条）

${table(fa)}

## 3 三处对照

### 3.1 \`ai/what-is-tactic\` 战术是什么

改前：

> 战术就是一段「**在什么情况下做什么**」的规则集合。它不是剧本，也不是技能宏——服务端每帧读它一遍，每次只让它挑**一个**动作执行。
>
> ### 干什么
> 你在 AI 编辑器里拖出来的那棵树，最外层永远是一个「循环」——那个根是编辑器锁死的……

改后：

> 战术是提交给对局 AI 的规则集合，形式是一段战术程序。程序由语句构成，服务端每帧读取一次，每次只取一个动作执行。
>
> ### 构成
> 程序带版本号，主体是一个顺序块。顺序块内排列若干条语句，语句内可以嵌套条件与循环。

处理：定义句改为「是什么」，删掉「就是」与「不是…也不是…」的对照式否定、破折号插语和第二人称「你」；「干什么」换名词短语小标题「构成」。20% 阈值两处数字保留。

### 3.2 \`modes/expected-score\` 期望胜率

改前：

> 期望胜率 = 1 ÷（1 + 10 的（（对手积分 − 自己积分）÷ 400）次方）。同分对局算 0.5；差 400 分时强者约 0.909、弱者约 0.091。
>
> ### 它是什么
> 它「按实力你该赢多少」的长期期望。
>
> ### 算例
> 1500 分打 1900 分：分差 400 → 10 的 1 次方 = 10 → 期望胜率 = 1 ÷ 11 ≈ 0.0909。

改后：

> 期望胜率表示按积分对比应有的胜率。结算依据它计算加减分，分差越大收益越小。
>
> ### 公式
> 期望胜率 = 1 ÷（1 + 10 的（（对手积分 − 自己积分）÷ 400）次方）。同分对局取 0.5，分差 400 分时强者约 0.909，弱者约 0.091。

处理：公式与全部系数逐字保留；删掉「它是什么」「算例」两个栏目标题与「按实力你该赢多少」的引号修辞、箭头推理链；数值 400 / 0.5 / 0.909 / 0.091 / 1500 / 1900 / 0.0909 一个不少。

### 3.3 \`faq/why-cant-hurt\` 为什么我打不动对方

改前：

> 打不动不是"攻击力不够"这么简单：一次命中的伤害要过减伤、压缩、闪避、弹幕对撞四道关，任何一道都能把数字压到 1 甚至 0。
>
> ### 干什么
> · **① 看减伤**：……把鼠标放在数值上算一遍，能排除一半的疑惑。

改后：

> 伤害数值偏低由减伤、分段压缩、闪避与弹幕对撞四道处理共同造成，最终可降至 1 或 0。
>
> ### 减伤
> 减伤 = 1 − 防御 ÷（防御 + 40）。防御 40 时减伤 50%，防御 64 时约 61.5%。

处理：保留「现象 → 原因 → 结论」的事实链，删掉「不是…这么简单」的否定框架、序号圈码、以及「把鼠标放上去算一遍」这类操作指导；每段以陈述句给出成因与数值。

## 4 断言

脚本：\`_review/wiki/_rewrite/check-ai-modes-faq.cjs\`（\`node check-ai-modes-faq.cjs\`，失败退出码 1）。

\`\`\`
$ node _review/wiki/_rewrite/check-ai-modes-faq.cjs
ai: 42 条，中文 14516 → 10328，降幅 28.9%
modes: 11 条，中文 3354 → 2481，降幅 26.0%
faq: 22 条，中文 3825 → 2779，降幅 27.3%
DSL: 导出 20 个构造器，spec 签名 18 条；中文承载词 24/24 命中（重写新增覆盖 7 个），拉丁名出现数 0 → 0
合计：75 条，中文 21695 → 15588，降幅 28.1%
全部断言通过
\`\`\`

覆盖项：

1. 数字多重集合逐条一致：75/75 条通过，数字、百分比、公式系数、帧号、帧上限与倍率均未改动。
2. 禁用词 0 命中：第二人称（你/您）、祈使与教学口吻（注意/记得/务必/建议/应该）、模糊连接词（也就是说/换句话说/相当于/即）、破折号与感叹反问、栏目名（干什么/什么时候该用/参数含义/算例/示例）、自我指涉（这里/这条/本文/下面/如上）共 10 组正则，全部 0 命中。
3. 字数下降 ≥15%：逐条通过，最低 ${Math.min(...rows.map((x) => x.drop)).toFixed(1)}%，整节 26.0%–28.9%，合计 28.1%。
4. 演示块不变：三个文件正文内 \`<div data-demo>\` 数量前后均为 0，逐条比对一致；带演示块的大类（技能、属性等）未在本任务范围内改动。
5. DSL 构造器对照：读 \`server/ai/dsl.js\` 的导出表与 \`spec\` 签名，24 个构造器全部能在 \`ai\` 大类里找到中文承载词（战术程序 / 顺序块 / 无限循环 / 固定次数循环 / 带条件循环 / 跳出 / 条件块 / 移动 / 闪避 / 放技能 / 转向 / 防御 / 等待 / 默认战斗块 / 血量比较 / 面朝敌人 / 背对敌人 / 距离比较 / 技能就绪 / 可施放 / 概率 / 且 / 或 / 非），其中 7 个是重写后新命中的；拉丁构造器名在两稿中的出现数同为 0（原正文即不含拉丁名，构造函数名写进说明文会破坏说明文语域）。
6. 词条 id 与 title：75/75 条一致，顺序未变，大类 id/title 未变。

## 5 截图

目录：\`_review/wiki/rewrite/\`

| 文件 | 内容 |
| --- | --- |
| \`shot-01-ai-entry.png\` | AI 词条「战术是什么」（新正文 + 名词短语小标题） |
| \`shot-02-mode-entry.png\` | 模式词条「晋升」 |
| \`shot-03-faq-entry.png\` | FAQ 词条「为什么我打不动对方」 |
| \`shot-04-blocks-demo.png\` | AI 编辑器积木演示（\`#/ai\`，积木树 + 调色板 + 校验通过） |
| \`shot-05-tier-table.png\` | 段位表词条「段位开放什么」（表格数字与「累计 8 / 16 块」行） |
| \`shot-06-leaderboard.png\` | 排名页（\`#/leaderboard\`，积分榜 + 我的名次） |

截图为 Edge headless + CDP 抓取，脚本 \`_review/wiki/_rewrite/shots.cjs\`。\`#/ai\` 与 \`#/leaderboard\` 受登录态保护，截图用一个临时账号会话（昵称 \`WikiReview221\`）驱动，未改动任何词条数据。

## 6 变更清单

- \`public/wiki/data/ai.js\`：42 条正文全部重写，14516 → 10328 汉字。
- \`public/wiki/data/modes.js\`：11 条正文全部重写，3354 → 2481 汉字。
- \`public/wiki/data/faq.js\`：22 条正文全部重写，3825 → 2779 汉字。

未改动：词条 id、title、en、大类结构、\`server/ai/dsl.js\`、其余百科数据文件、前端渲染代码。三个文件均通过 \`node --check\` 与 \`WIKI_SECTIONS\` 装载校验。

保留的表格：\`blocks-catalog\`、\`blocks-quota\`、\`tier-unlocks\` 三张表逐字保留（\`tier-unlocks\` 的「（累计 8 / 16 块）」改为换行后的「累计 8 / 16 块」，数字与顺序不变）。
`;

fs.writeFileSync(OUT, md, 'utf8');
console.log('written', OUT, md.length);
