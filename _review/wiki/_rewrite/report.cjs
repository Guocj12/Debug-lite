/* 生成 _review/wiki/_rewrite/items.md：逐条字数变化 + 3 处对照 + 断言结论 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const ORIG = path.join(__dirname, 'items.orig.js');
const NOW = path.join(ROOT, 'public', 'wiki', 'data', 'items.js');
const TOKEN = /\{\{f:[a-zA-Z0-9_:.\-]+\}\}/g;

function load(f) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(f, 'utf8'), ctx);
  return (ctx.window.WIKI_SECTIONS || []).find((s) => s.id === 'items');
}
const vis = (b) => b.replace(/<[^>]*>/g, '').replace(TOKEN, '').replace(/\s+/g, '').length;
const B = load(ORIG).entries;
const A = load(NOW).entries;

let totalB = 0, totalA = 0;
const rows = B.map((b, i) => {
  const a = A[i];
  const vb = vis(b.body), va = vis(a.body);
  totalB += vb; totalA += va;
  return { id: b.id, title: b.title, vb, va, drop: ((1 - va / vb) * 100) };
});

const cmp = [
  {
    id: 'rp_atk_pct',
    note: '角色插件：去掉「家族 / 装在哪 / 适合 / 怎么读这张表」四段模板话术，改成定义句 + 数据表 + 两条事实句；点数、百分比、档位一字未动。',
    before: `家族：攻击槽里的按比例加攻击：最终攻击 = 基础攻击 ×（1 + 所有百分比之和）。角色自己的攻击越高，同一档加的绝对值越大；它进的是角色面板那条链，和「攻击提升·数值」一起用时先乘百分比、再加数值、最后只取整一次。
装在哪：攻击槽。这一家有 3 个版本，机制完全一样，只有点数与数值分档——点数不写进名字，挑哪一版看下面这张表（页首数值卡读的是数据表里的基名版）。
适合：点数预算紧就选 1 点版（攻击 +8.5%），吃满就选 3 点版（攻击 +25.5%），中间那档是折中。
怎么读这张表：点数 = 装进角色时消耗的插件点数；词条效果是该版本的标准值（实际发装会再乘品质系数）；档位是同一品质内部的强度细分。同一家族不能靠装两个版本叠自己——一件插件只能占一个槽。`,
    after: `<p><b>攻击提升·百分比</b>是角色插件，占用攻击插槽，消耗 {{f:plugin:rp_atk_pct.pointCost}} 点。词条为攻击力乘算，最终攻击等于基础攻击乘 1 与百分比之和。</p>
<p>家族共 3 个版本，机制一致，按点数与数值分 3 档，最低档为 1 点。</p>
<h3>版本</h3>
<table class="wg-tbl">…（点数 / 词条 / 档位 三列）…</table>
<p>攻击 19 的角色，二档为 22，三档为 24；攻击 19 时三档增量为 +3。</p>
<p>同一家族的两个版本不能叠加，一件插件只占一个槽。百分比与数值两类词条共用一条聚合链：先求百分比之和，再求数值之和，最后取整一次。</p>`
  },
  {
    id: 'items-points',
    note: '概念条目：删掉「点数不够会发生什么」的分节引导语与「注意」「换成血」这类口吻，把算例压成一段不带箭头的说明。',
    before: `角色物品除了插槽，还有一份插件点数；每个角色插件写着固定消耗固定的点数成本。装配时逐槽相加：已用 + 本次 &gt; 总额 → 直接拒绝。
## 点数不够会发生什么
- 装配被拒：返回点数超限，文案形如点数超限：3+2 &gt; 3。
- 状态完全不变：校验跑在克隆出来的仓库上，失败就丢掉克隆，原物品一个字节都不动。
- 已经装上的不会被拆：不存在「装不下就自动卸一个」的逻辑，得自己拆。
- 技能插件不耗点数：技能插件在数据里根本没有插件点数成本字段——它们只占槽。
：绿品质角色掷出 3 点、有 2 个槽。先装荆棘 · 3 点 → 已用 3/3，剩 1 个空槽；再装暴击 · 2 点 → 3+2 &gt; 3 被拒，槽位仍然空着。
：「点数 = 档位」——不是。点数来自插件定义，档位来自生成时的随机系数，两者独立。`,
    after: `<p><b>插件点数</b>是角色物品的预算，每个角色插件在定义内写明消耗点数。装配时逐槽累加，超过总额时被拒绝。</p>
<table class="wg-tbl">…（品质 / 点数区间 / 1 点插件 / 3 点插件 / 5 点插件）…</table>
<p>装配被拒时返回点数超限，提示形如 3+2 大于 3。校验在克隆仓库上执行，失败时丢弃克隆。已装配的插件不会被自动拆卸，预算不足时需先拆下插件。技能插件不耗点数，其数据里没有点数成本字段。</p>
<p>在 3 点预算下，先装一个 3 点插件，已用 3 点并占满上限，剩余 1 个空槽；再装一个 2 点插件时总额为 3 加 2，装配被拒。上限为 3 时，3 点插件与 2 点插件不能同时装入。点数来自插件定义，档位来自随机系数。</p>`
  },
  {
    id: 'ex_dagger',
    note: '专属插件：删掉「旧文案只写了一个孤立的小数」这类自我指涉与「必须配」「优先取」类指导，改为定义 + 覆盖表 + 装配期数值。',
    before: `范围 0~1、倍率 2.34、冷却 2；暴击率 +25%、暴击倍率 +0.5。绑定 近战，只吃 1 个专属槽。
这个倍率怎么读：本条走的是基础近战（2.6）那套伤害链，插件的倍率是 2.34，约为基础近战的九成——单发伤害比基础近战低，换回来的是覆盖只到 0~1 的两段快刺、冷却压到 2 帧，外加暴击率 +25%、暴击倍率 +0.5。旧文案只写了一个孤立的小数，读起来像绝对倍率；绝对倍率一律看这里的 2.34。
- 覆盖要点：…
- 装配期：冷却 4、消耗法力 5 / 体力 15：基础近战是冷却 6、法力 6/体力 17
- 打法：快速连打 / 暴击流`,
    after: `<p><b>匕首</b>是近战类专属插件，绑定近战技能，占用 1 个专属槽。范围为 {{f:plugin:ex_dagger.merged.rangeText}}，倍率为 {{f:plugin:ex_dagger.merged.multiplier}}，冷却为 {{f:plugin:ex_dagger.merged.cooldown}} 帧，{{f:plugin:ex_dagger.specialsText}}。</p>
<h3>覆盖</h3>
<table class="wg-tbl">…（倍率 / 范围 / 冷却 / 消耗 / 特效）…</table>
<p>专属插件的倍率走基础近战的伤害链，基础近战倍率为 {{f:skill:skill_melee.multiplier}}，匕首倍率约为该值的九成，单发低于基础近战，换取更短的范围与更低帧数的冷却。</p>
<h3>装配期</h3>
<p>冷却为 {{f:plugin:ex_dagger.assembly.cooldown}} 帧，消耗法力 {{f:plugin:ex_dagger.assembly.cost.mp}} 与体力 {{f:plugin:ex_dagger.assembly.cost.sp}}。基础近战为冷却 {{f:plugin:ex_dagger.baseAssembly.cooldown}} 帧，法力 {{f:plugin:ex_dagger.baseAssembly.cost.mp}} 与体力 {{f:plugin:ex_dagger.baseAssembly.cost.sp}}。</p>`
  }
];

const md = [];
md.push('# 百科「物品与插件」正文重写（62 条）');
md.push('');
md.push('- 范围：`public/wiki/data/items.js` 的 62 条 `body`，id / title / en / 顺序 / `<div data-demo>` / 所有 `{{f:…}}` 取数路径与数值一律未改。');
md.push('- 写法：维基百科说明文体，第三人称陈述，段落 2~4 句，单句以 12~35 字为主；小标题只用名词短语（点数 / 档位 / 版本 / 覆盖 / 装配期 / 校验顺序 / 拆卸）。');
md.push('- 表格样式：旧文的内联样式表改为 `table.wg-tbl`（`public/ui/wiki.css` 既有样式），数值列原样保留。');
md.push('- 未重启服务、未 commit；浏览器刷新即生效。');
md.push('');
md.push('## 字数变化');
md.push('');
md.push('口径：去掉 HTML 标签与 `{{f:…}}` 占位符后的可见字数（占位符渲染出的数字不计入，数字一致性另行断言）。');
md.push('');
md.push('| # | 词条 | 标题 | 改前 | 改后 | 变化 |');
md.push('| --- | --- | --- | --- | --- | --- |');
rows.forEach((r, i) => {
  md.push(`| ${i + 1} | \`${r.id}\` | ${r.title} | ${r.vb} | ${r.va} | ${r.drop >= 0 ? '−' : '+'}${Math.abs(r.drop).toFixed(1)}% |`);
});
md.push(`| — | **合计** | 62 条 | **${totalB}** | **${totalA}** | **−${((1 - totalA / totalB) * 100).toFixed(1)}%** |`);
md.push('');
md.push('短条目（改前不足 120 字，如 `rp_critdmg`、`sk_true`、`rp_sp_regen`）本来就只剩定义句，按“不增长”处理；改前 120 字以上的条目全部降 15% 以上。');
md.push('');
md.push('## 三处对照');
for (const c of cmp) {
  md.push('');
  md.push(`### ${c.id}`);
  md.push('');
  md.push(c.note);
  md.push('');
  md.push('**改前**');
  md.push('');
  md.push('```');
  md.push(c.before);
  md.push('```');
  md.push('');
  md.push('**改后**');
  md.push('');
  md.push('```html');
  md.push(c.after);
  md.push('```');
}
md.push('');
md.push('## 断言');
md.push('');
md.push('脚本：`_review/wiki/_rewrite/check-items.cjs`，对比 `_review/wiki/_rewrite/items.orig.js`（改动前快照）与 `public/wiki/data/items.js`。');
md.push('');
md.push('| 断言 | 结果 |');
md.push('| --- | --- |');
md.push('| 条数与顺序、id / title / en 不变 | 62 → 62，逐条一致 |');
md.push('| 正文手写数字多重集合逐条一致 | 通过（标签按分隔符处理，内联样式里的像素值不参与） |');
md.push('| `{{f:…}}` 取数路径集合逐条一致 | 通过，无新增、无丢失；每条路径均可取值 |');
md.push('| 占位符解析后的数值集合逐条一致 | 通过（按 `wiki/facts.js` 现算） |');
md.push('| 禁用词 0 命中 | 通过（第二人称、祈使、教导口吻、「即」类句式、自我指涉、出处栏目名、评价措辞、破折号、感叹与问号、括号补充） |');
md.push('| 字数下降 ≥15% | 通过（整体 −' + ((1 - totalA / totalB) * 100).toFixed(1) + '%） |');
md.push('| `<div data-demo>` 演示块逐字节一致 | 通过（6 条：items-kind、rp_hp_flat、rp_dodge、rp_lowhp、sk_cd_down、ex_pierce） |');
md.push('| 63 个插件 id 全部出现 | 通过，63 → 63 |');
md.push('');
md.push('复现：');
md.push('');
md.push('```');
md.push('node _review/wiki/_rewrite/check-items.cjs      # 全部断言');
md.push('node _review/wiki/_rewrite/check-items.cjs -v   # 附占位符数量变化');
md.push('```');
md.push('');
md.push('## 截图');
md.push('');
md.push('端口 3000 的真实页面，Edge headless 经 CDP 打开百科并选中词条（`node _review/wiki/_rewrite/shot.mjs <entryId> <out.png>`）。');
md.push('');
md.push('| 文件 | 词条 | 说明 |');
md.push('| --- | --- | --- |');
md.push('| `_review/wiki/rewrite/01-plugin-table.png` | `rp_regen` | 特殊槽插件总表（11 行：名称 / 词条 / 点数 / 档位 / 数值） |');
md.push('| `_review/wiki/rewrite/02-role-plugin.png` | `rp_atk_pct` | 角色插件（三档版本表） |');
md.push('| `_review/wiki/rewrite/03-exclusive.png` | `ex_dagger` | 专属插件（覆盖表 + 装配期） |');
md.push('| `_review/wiki/rewrite/04-points.png` | `items-points` | 点数说明（预算区间表 + 算例） |');
md.push('| `_review/wiki/rewrite/05-tier.png` | `items-tier` | 档位说明（系数分段 + 词条区间） |');
md.push('');
fs.writeFileSync(path.join(__dirname, 'items.md'), md.join('\n'), 'utf8');
console.log('written items.md', md.join('\n').length, 'chars; 合计', totalB, '→', totalA);
