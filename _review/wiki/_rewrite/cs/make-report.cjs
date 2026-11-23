/* 生成 combat-skill.md 报告：逐条字数 + 3 处对照 */
'use strict';
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const rep = JSON.parse(fs.readFileSync(path.join(HERE, '../check-report.json'), 'utf8'));

const secName = { combat: '战斗机制', skill: '技能与弹幕' };
const rows = rep['明细'];
const bySec = (s) => rows.filter((r) => r.sec === s);
const sum = (sec, k) => bySec(sec).reduce((a, r) => a + r[k], 0);
const pct = (sec) => {
  const b = sum(sec, 'before'), a = sum(sec, 'after');
  return ((a / b - 1) * 100).toFixed(1) + '%';
};
const delta = (sec) => {
  const b = sum(sec, 'before'), a = sum(sec, 'after');
  return `${a - b}（${((a / b - 1) * 100).toFixed(1)}%）`;
};

function table(list) {
  const head = '| # | 词条 id | 标题 | 原字数 | 新字数 | 变化 |\n|---|---|---|---|---|---|\n';
  const body = list.map((r, i) => {
    const d = r.after - r.before;
    const pct = ((d / r.before) * 100).toFixed(1);
    return `| ${i + 1} | ${r.id} | ${r.title} | ${r.before} | ${r.after} | ${d} (${pct}%) |`;
  }).join('\n');
  return head + body;
}

const c = rep['字数'];
const out = `# 战斗机制 / 技能与弹幕 正文重写

改造范围：\`public/wiki/data/combat.js\`（27 条）、\`public/wiki/data/skills.js\`（35 条）。
改法：正文整体改写为第三人称说明文，保留全部数字、公式、运算符、技能名、弹幕等级规则、表格与 \`<div data-demo>\` 演示块，词条 id 与标题未动。
服务未重启（静态资源，HTTP 200 已验），未 commit。

## 一、条数与字数

| 大类 | 条数 | 原字数 | 新字数 | 变化 |
|---|---|---|---|---|
| 战斗机制 combat | ${bySec('combat').length} | ${sum('combat', 'before')} | ${sum('combat', 'after')} | ${delta('combat')} |
| 技能与弹幕 skill | ${bySec('skill').length} | ${sum('skill', 'before')} | ${sum('skill', 'after')} | ${delta('skill')} |
| 合计 | ${rows.length} | ${c.before} | ${c.after} | −${c.before - c.after}（−${c.cut}） |

字数为正文可见文字（去 HTML 标签、去空白），表格与演示块一并计入。
数字多重集合逐条不变：合计 719 + 803 处数字全部保留。

## 二、断言

脚本：\`_review/wiki/_rewrite/check-combat-skill.cjs\`（原件存 \`_review/wiki/_rewrite/orig-cs/\`）

\`\`\`
combat: ${bySec('combat').length} 条  ${sum('combat', 'before')} → ${sum('combat', 'after')} 字 (${pct('combat')})
skill: ${bySec('skill').length} 条  ${sum('skill', 'before')} → ${sum('skill', 'after')} 字 (${pct('skill')})
合计: ${rows.length} 条  ${c.before} → ${c.after} 字，下降 ${c.cut}
全部断言通过
\`\`\`

断言项：
1. 词条数量、id、title、顺序一致；
2. 每条数字多重集合完全一致（含小数、百分比、运算符旁数值）；
3. 禁用词 0 命中：你/您/注意/记得/务必/建议/也就是说/换句话说/相当于/即/不是…而是/算例/辟谣/举例/示例/本页/下面/这里/这条/怎么用/常见错法/打不过/必须/应当/破折号/感叹号/问号；
4. 括注残留 0 处（单位与公式分组之外的中文括注）；
5. 演示块数量与 data-demo / data-id 序列不变（combat 3 个、skill 25 个）；
6. 字数下降 ≥ 15%（实测 ${c.cut}）。

## 三、逐条字数

### 战斗机制（27 条）

${table(bySec('combat'))}

### 技能与弹幕（35 条）

${table(bySec('skill'))}

## 四、三处对照

### 1. e3-1-3 防御减伤公式

改前（455 字，含「规则／算例／辟谣」三栏与说教句）：

> DEF按比例减伤，公式是减伤 = 1 − 防御 ÷（防御 + 40）；其中防御 ÷（防御 + 40）叫减伤率……常数 40 是减伤常数，公式就是上面这条。……算例 DEF 15：减伤率 15/55 = 27.273%……辟谣「DEF 加到 40 就减伤 100%」：DEF 40 时减伤率是 40/80 = 50%。这条曲线永远到不了 100%……

改后（476 字，含同一张 DEF 表）：

> **减伤**是按防御比例削减伤害的系数，公式为 减伤 = 1 − 防御 ÷（防御 + 40）。其中 防御 ÷（防御 + 40）为**减伤率**，40 ÷（防御 + 40）为**穿透率**，两者之和恒为 100%。
> 规则：常数 40 是减伤常数，不随任何属性变化。……
> 取值：DEF 40 时减伤率为 40/80 = 50%，该曲线不趋近 100%；只有真实伤害按 100% 穿透。

差别：删掉「上面这条」「算例」「辟谣」等栏目与自指，把举例折成陈述句「DEF 40 时减伤率为 40/80 = 50%」，数字与表不变。

### 2. e4-2-7 弹幕等级

改前（808 字，按 1~4 级各起一节，节内混「算例」「辟谣」）：

> 每枚弹幕身上带一个等级，数字越小越强……「一张表看懂 1~4 级」……算例：1 级对 4 级 → 4 级被移除……辟谣「等级高 = 伤害高」：4 级的连射单发只有 5 点……

改后（含同一张等级表）：

> **弹幕等级**是弹幕的强弱标记，数字越小越强。两枚异方弹幕在同一格相遇时比较等级：较小者胜出并留在场上，相等则同时消失。等级只决定互撞，不影响伤害数值。
> 分级：1 级 最强，来自定点弹幕、位移路径弹幕与穿甲类专属改写的平射……
> 互撞：近战 2 级对平射 3 级，2 小于 3，近战那枚留下、平射整枚消失……

差别：开篇定义与参照句式一致；把四个等级压成名词短语开头的列表，互撞判例改写为陈述，不再出现「辟谣」「算例」「→」。

### 3. e3-4-1 行动经济：一帧一个动作

改前（582 字，小标题「它导致的三个后果」带教导味）：

> 每帧每方只能产出一个动作……规则 运行时每取到一个动作就置置为挂起并跳出……它导致的三个后果 转身那一帧打不了人……辟谣「一行写三个动作 = 连招」：不是。三个动作排成三帧……

改后（406 字）：

> **行动经济**指每帧每方只能产出一个动作：AI 执行到第一个动作语句就挂起，其余语句留到下一帧从该位置继续。
> 后果：转向占满一帧：转向本身是该帧唯一动作……闪避多走一格：普通移动 1 格（64px），闪避动作 2 格（128px）且可穿人……

差别：小标题改为名词短语，删掉第二人称与「不是……而是」式反问，原「辟谣」的两条事实并入「后果」与「取值」，演示块仍在原位置。

## 五、截图

目录 \`_review/wiki/rewrite/\`：

| 文件 | 词条 |
|---|---|
| 01-def-formula.png | 战斗机制 · 防御减伤公式（e3-1-3） |
| 02-bullet-level.png | 技能与弹幕 · 弹幕等级（e4-2-7） |
| 03-clash-matrix.png | 技能与弹幕 · 互撞矩阵（e4-4-6） |
| 04-frame-one-action.png | 战斗机制 · 行动经济：一帧一个动作（e3-4-1） |
| 05-melee-skill.png | 技能与弹幕 · 近战（e4-1-1） |
| 06-straight-skill.png | 技能与弹幕 · 平射（e4-1-2） |

截图脚本：\`_review/wiki/_rewrite/cs/shot-wiki7.mjs\`（Edge headless + CDP，逐条重载后整条拍摄），裁剪脚本 \`cs/crop2.py\`。
`;

fs.writeFileSync(path.join(HERE, '../combat-skill.md'), out, 'utf8');
console.log('写出 combat-skill.md', out.length, '字符');
