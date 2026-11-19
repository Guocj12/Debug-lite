'use strict';
/* server/ailab/handbook.js —— AI 试验环境的**引擎参考手册**（L6，纯文档层）
 *
 * 用户 2026-11-19 口径：
 *   · 从真实战斗代码里总结**全量完整**的机制，不筛选、不挑重点、不排优先级；
 *   · 按固定顺序枚举（战场 → 管线 → 动作 → 属性 → 伤害 → 效果 → 技能 → 弹幕 → 移动碰撞 → 基地 → 超时判定 → 快照 → 帧 → AI 语言）；
 *   · 每条都是事实陈述，数字来自 server/data/*.json 或代码常量，括号标注来源（文件 + 行号/符号）；
 *   · 不含策略、不含"注意/务必/推荐/建议"这类措辞、不含目标/劝告。
 *
 * 生成方式：文本条目人工撰写（这是文档层），但**所有数字**用 require 的数据表/常量插值，
 *   且第 12/13 节（快照与帧字段）**由实际运行枚举**（manifest.js 的 probeSnapshot / observeShapes），
 *   代码新增字段时手册会跟着变。
 */
const BATTLE_CFG = require('../data/battle-config.json');
const MECHANICS = require('../data/skill-mechanics.json');
const QUALITIES = require('../data/qualities.json');
const AI_NODES = require('../data/ai-nodes.json');
const AI_NODE_CATALOG = require('../data/ai-node-catalog.json');
const ROLE_TEMPLATES = require('../data/role-templates.json');
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const PLUGINS = require('../data/plugins.json').plugins;
const AFFIX = require('../data/affix-registry.json');

const C = BATTLE_CFG;
const AST = require('../ai/ast.js');
const standard = require('./standard.js');

function roleTpl(id) {
  return ROLE_TEMPLATES.roleTemplates.find((r) => r.id === id) || {};
}
function skillTpl(type) {
  return SKILL_TEMPLATES.find((s) => s.type === type) || {};
}

const DEF_REDUCE = 1 - C.baseDef / (C.baseDef + C.defK);
const BASE_HIT_MIN = Math.max(1, Math.floor(15 * C.baseHitMul * DEF_REDUCE));
const QUALITY_IDS = QUALITIES.qualities.map((q) => q.id);
const MYTHIC = QUALITIES.qualities.find((q) => q.id === 'mythic');

function build(extra) {
  const e = extra || {};
  const sections = [];

  /* ---------- 1 ---------- */
  sections.push({
    id: 'world',
    title: '1. 战场与坐标系',
    items: [
      { text: `场地 = ${C.cells} 格 × ${C.cellPx}px，总长 fieldPx = ${C.fieldPx}px；格索引 0..${C.cells - 1}。`, source: 'server/data/battle-config.json:2-4（cells/cellPx/fieldPx）' },
      { text: `角色中心坐标 x 为浮点 px（结算后取整），可活动范围 [${C.actorHalfPx}, ${C.fieldPx - C.actorHalfPx}]；越界被夹到端点。`, source: 'server/core/field.js:18-19（BOUND_LOW/BOUND_HIGH）、26-32（clampX）' },
      { text: `格归属 = floor(x / ${C.cellPx})，结果夹在 0..${C.cells - 1}；格心 xCenter(c) = c×${C.cellPx} + ${C.actorHalfPx}。`, source: 'server/core/field.js:35-40（cellOf）、43-45（xCenter）' },
      { text: `初始位置：p1 x=${C.startX.p1}px（= 第 ${Math.floor(C.startX.p1 / C.cellPx)} 格格心）、facing=${C.startFacing.p1}；p2 x=${C.startX.p2}px（= 第 ${Math.floor(C.startX.p2 / C.cellPx)} 格格心）、facing=${C.startFacing.p2}。`, source: 'server/data/battle-config.json:21-22（startX/startFacing）；server/battle.js:22-34（buildPlayer）' },
      { text: `基地占场外两段：p1 x∈[${C.bases.p1.range[0]}, ${C.bases.p1.range[1]}]、p2 x∈[${C.bases.p2.range[0]}, ${C.bases.p2.range[1]}]；hp=maxHp=${C.bases.p1.hp}、def=${C.bases.p1.def}。`, source: 'server/data/battle-config.json:23-26（bases）' },
      { text: `撞基地判定条件：移动方向 dir 与该角色 facing 相同，且意图终点越过边界（dir>0 时 >${C.fieldPx - C.actorHalfPx}，dir<0 时 <${C.actorHalfPx}）；命中的基地归属由 facing 决定（facing>0 → p2 基地，facing<0 → p1 基地）。`, source: 'server/core/field.js:66-77（touchesBase）' },
      { text: `两个角色的中心距 < ${C.minGapPx}px 视为"接触/碰撞"的判定阈值。`, source: 'server/data/battle-config.json:6（minGapPx）、server/core/engine.js:356（minGap 判定）' },
      { text: `快照中的 self.x / enemy.x 是格索引（px → floor(x/${C.cellPx})），不是像素。`, source: 'server/runner.js:124（pick() 里 fieldApi.cellOf）、server/core/field.js:35-40' },
    ],
  });

  /* ---------- 2 ---------- */
  sections.push({
    id: 'pipeline',
    title: '2. 每 tick 的执行管线（顺序固定）',
    items: [
      { text: `一次 step 依次执行编号 stepLog(1)..stepLog(13) 的 13 段（引擎注释称"14 步"，其中步骤 13 = 帧输出，步骤 14 为 tick.end 日志）；顺序在引擎内写死，不可配置。`, source: 'server/core/engine.js:419-739（step）、430-438（stepLog）' },
      { text: `步骤 1：双方所有冷却 max(0, cd−1)；同时把 defending / fullDodgeDuring / dodging 三个标记清零。`, source: 'server/core/engine.js:435-441' },
      { text: `步骤 2：结算持续效果。本帧新加入（addedTick === 当前帧）的效果不结算；每个效果 remaining −1，归零即移除；资源类（hp/mp/sp）改动按 max 封顶、0 下限；面板类（atk/def）每帧叠加 delta 并记录实际生效量，效果到期时把累计生效量减回（下限 0）。`, source: 'server/core/engine.js:447-459；server/core/effects.js:73-124（resolveContinuous）、60-68（revertPanelEffect）' },
      { text: `持续伤害（效果带 mult 且 stat=hp）在步骤 2 走"倍率 × 施法者 atk × 防御减伤"的常规伤害公式，dot 模式不判闪避/暴击、不触发吸血/荆棘/命中效果。`, source: 'server/core/engine.js:448-459（dotDamage）、175-243（dealDamage，isDot 分支）' },
      { text: `步骤 3：取本帧动作。actions.p1 / actions.p2 若是函数则调用 (state, player) 取其返回值，否则直接取值。`, source: 'server/core/engine.js:461-469' },
      { text: `步骤 4：行动归一化。字符串在动作白名单内 → 对应意图；以 "skill:" 开头 → 技能意图（sid = 冒号后的槽位键）；其它任何值 → wait。`, source: 'server/core/engine.js:295-312（normalizeAction）' },
      { text: `步骤 5：控制效果复写。若存在 kind=control 且 displacement=0 的效果 → 本帧意图改为 wait；否则若存在 displacement≠0 的 control → 意图改为 forced_move（dir=符号、cells=|displacement|）。复写发生在扣资源/写冷却之前，因此控制帧不消耗资源、不进入冷却。`, source: 'server/core/engine.js:475-484；server/core/effects.js:127-158（resolveControl）' },
      { text: `步骤 6：意图提交。move/dodge/forced_move 只计算意图终点（不写回位置）；技能则查 p.skills[槽位]（未装配 → 空行动并记 action.invalid）→ 过 canCast（定点射程门 → 冷却 → 资源）→ 通过后扣资源、写该槽位冷却、生成弹幕、必要时执行位移/位移免疫/入队释放类效果；defend 置 defending=true；turn 只是标记（翻转在步骤 7 写回）。`, source: 'server/core/engine.js:486-549' },
      { text: `步骤 7：统一落位与角色碰撞。先写回 turn 的朝向翻转，再对双方意图终点做统一解算（撞基地 → 碰撞 → 到达/后推），最后写回 x。`, source: 'server/core/engine.js:558-578（含 turn 写回 560-564、resolveActorCollision 调用 565-574）' },
      { text: `步骤 8：弹幕解算（互撞 → 命中 → 帧末清场），本帧生成的全部弹幕在本帧结算完毕。`, source: 'server/core/engine.js:580-587；server/core/bullets.js:66-136' },
      { text: `步骤 9：伤害结算，顺序为 弹幕命中 → 角色碰撞（双方各 atk×${C.collisionDmgMul}）→ 撞基地（逐条）。每一步都走完整伤害链路（闪避/暴击/背击/吸血/荆棘），撞基地不走暴击/背击/吸血。`, source: 'server/core/engine.js:589-628' },
      { text: `步骤 10：资源恢复。角色 hp>0 时 hp += regen.hp，mp += regen.mp，sp += regen.sp，三者都按各自 max 封顶。`, source: 'server/core/engine.js:630-642' },
      { text: `步骤 11：超时扣血。tick ≥ ${C.overtimeStart} 起，每帧双方角色扣 ceil(自身 maxHp×${C.overtimeRatio})、基地扣 ceil(自身 maxHp×${C.overtimeRatio})。`, source: 'server/core/engine.js:644-667；server/data/battle-config.json:18-19' },
      { text: `步骤 12：结束判定（基地优先于角色，同帧双亡为平局），判定结果写入 state.verdict。`, source: 'server/core/engine.js:669-678；403-417（judge）' },
      { text: `步骤 13：输出本帧差异（players/bullets/bases/events/collision/baseHits/bulletHits/clashes/damages/verdict/aiTrace）。`, source: 'server/core/engine.js:680-738' },
      { text: `整场执行的帧数上限 hardCapTick = ${C.hardCapTick}；到上限仍无判定时 runFull 返回的 winner 为 undefined，对局层记为 draw。`, source: 'server/data/battle-config.json:20；server/core/engine.js:779-788（runFull）；server/ailab/replay.js（winner 兜底）' },
    ],
  });

  /* ---------- 3 ---------- */
  sections.push({
    id: 'actions',
    title: '3. 动作全集与精确语义',
    items: [
      { text: `引擎动作白名单（固定名）：${(AI_NODES.actions.fixed || []).join(' / ')}；另有前缀式参数动作 ${(AI_NODES.actions.parametric || []).join(' / ')}<槽位>，槽位取 skill1/skill2/skill3。`, source: 'server/data/ai-nodes.json:12-15；server/core/engine.js:19（ACTIONS）、307-309（skill: 前缀）' },
      { text: `move_left / move_right：沿 ±x 移动 ${C.movePx}px（= ${C.movePx / C.cellPx} 格）；不改变 facing。`, source: 'server/data/battle-config.json:7（movePx）；server/core/engine.js:493-499' },
      { text: `dodge_left / dodge_right：沿 ±x 位移 ${C.dodgePx}px（= ${C.dodgePx / C.cellPx} 格），位移过程可穿过敌人（pass=true），并使本帧 dodging=true（受击时闪避率 +${C.dodgeChanceBonus}）；不改变 facing。`, source: 'server/data/battle-config.json:8,13；server/core/engine.js:493-499' },
      { text: `defend：本帧 defending=true，受到伤害时 def ×${C.defendDefMul}；该标记每帧开始清零，故只影响本帧。`, source: 'server/core/engine.js:540-542、438；server/core/engine.js:194' },
      { text: `turn：翻转 facing（+1 ↔ −1），不移动、不消耗资源；写回发生在步骤 7。`, source: 'server/core/engine.js:543-546、560-564' },
      { text: `wait：空行动（意图类型 wait，plan.kind='wait'）。`, source: 'server/core/engine.js:492' },
      { text: `skill:skillN：释放第 N 槽技能（N=1..3，对应 loadout.skills 的下标）。资源与冷却按该槽位结算；被拒时该帧实际动作为 wait。`, source: 'server/core/engine.js:505-539' },
      { text: `引擎每帧对每一方只接受一个动作字符串；AI 程序在本帧产出第一个 action 之后即结束本帧执行。`, source: 'server/core/engine.js:465-472；server/ai/runtime.js:159-...（resume 推进到产出 action）' },
    ],
  });

  /* ---------- 4 ---------- */
  sections.push({
    id: 'stats',
    title: '4. 角色属性与资源',
    items: [
      { text: `参与面板聚合的五维：hp / atk / def / sp / mp。`, source: 'server/data/affix-registry.json:stats' },
      { text: `面板聚合公式：每个维度 result = round(base × (1 + Σpct) + Σflat)，结果 <1 时取 1。`, source: 'server/core/items.js:622-655（applyAffixes）、645-652' },
      { text: `regen（每帧恢复）：模板值 ${JSON.stringify(roleTpl('role_bal').regen)}；词条 sp_regen/mp_regen/hp_regen 按维度叠加到该值上（只叠一次）。`, source: 'server/data/role-templates.json:14；server/core/items.js:663-681（buildRolePanel）' },
      { text: `每帧恢复受上限约束：hp 只在 hp>0 时恢复，三者都不超过各自 maxHp/maxMp/maxSp。`, source: 'server/core/engine.js:630-642' },
      { text: `低血加攻：攻击者 hp/maxHp < ${C.lowHpThreshold} 时，有效 atk = atk × (1 + special.lowHpAtk)；special.lowHpAtk 默认 0（由角色插件的 lowHpAtk 词条提供）。`, source: 'server/core/engine.js:154-169（lowHpAtkOf / effectiveAtk）；server/data/battle-config.json:14' },
      { text: `概率类 special（dodgeChance / critChance / lifesteal）按 caps.probability = ${AFFIX.caps.probability} 封顶；非概率类（thorns / critMul / lowHpAtk）不封顶。`, source: 'server/data/affix-registry.json:caps；server/core/items.js:637-642' },
      { text: `品质系数（物品生成时用于缩放五维/倍率/冷却）：${QUALITIES.qualities.map((q) => `${q.id} ${JSON.stringify(q.statRange)}`).join('；')}。`, source: 'server/data/qualities.json:9-25' },
      { text: `本次试验账号的物品品质为 ${MYTHIC.id}（${MYTHIC.name}），其插槽区间 roleSlotRange=${JSON.stringify(MYTHIC.roleSlotRange)}、skillSlotRange=${JSON.stringify(MYTHIC.skillSlotRange)}、pluginPointsRange=${JSON.stringify(MYTHIC.pluginPointsRange)}；试验环境把这些随机量固定为区间上限（插槽与点数充足）。`, source: 'server/data/qualities.json:22-24；server/ailab/standard.js（standardRng）' },
      { text: `角色类型修饰（生成时套用，乘性守恒）：特化 specialized high=${ROLE_TEMPLATES.typeModifiers.specialized.high}、low=${ROLE_TEMPLATES.typeModifiers.specialized.low.toFixed(6)}（一个随机低属性）；专家 expert high=${ROLE_TEMPLATES.typeModifiers.expert.high}、其余四维按 spread=${JSON.stringify(ROLE_TEMPLATES.typeModifiers.expert.spread.map((x) => Number(x.toFixed(4))))} 洗牌。基础模板 baseStats = ${JSON.stringify(roleTpl('role_bal').baseStats)}。`, source: 'server/data/role-templates.json:5-10、12-14；server/core/items.js:74-98（applyTypeModifier）' },
    ],
  });

  /* ---------- 5 ---------- */
  sections.push({
    id: 'damage',
    title: '5. 伤害结算完整链路',
    items: [
      { text: `入口 dealDamage(attacker, defender, params) 的判定顺序：位移全程免疫 → 闪避 → 防御系数 → 减伤 → 背击 → 暴击 → 取整与下限 → 吸血 → 附加效果 → 荆棘反伤。`, source: 'server/core/engine.js:171-243（dealDamage）' },
      { text: `位移全程免疫：defender.fullDodgeDuring 为 true 时直接返回 {dmg:0, dodged:true, fullDodgeDuring:true}，不参与闪避判定、不吃伤害。`, source: 'server/core/engine.js:179-183' },
      { text: `闪避判定：dodgeChanceTotal = min(1, special.dodgeChance + (本帧 dodge 行动 ? ${C.dodgeChanceBonus} : 0))；命中该概率则返回 {dmg:0, dodged:true}。`, source: 'server/core/engine.js:184-189' },
      { text: `防御系数：defender 本帧 defending=true 时用于减伤的 def = def × ${C.defendDefMul}。`, source: 'server/core/engine.js:194；server/data/battle-config.json:12' },
      { text: `减伤公式：reduction = 1 − def/(def + ${C.defK})（真实伤害 trueDamage 时 reduction=1）。`, source: 'server/core/engine.js:195；server/data/battle-config.json:15（defK）' },
      { text: `背击倍率 backM = ${C.backstab}（背击时），否则 1。`, source: 'server/core/engine.js:198；server/data/battle-config.json:16' },
      { text: `暴击：critChance = min(1, special.critChance + 技能词条 critChance)；命中时 critM = 1 + ${C.critBonus} + critMul（critMul 来自面板/技能词条，默认 0）。`, source: 'server/core/engine.js:199-202；server/data/battle-config.json:17' },
      { text: `伤害数值：raw = atk_eff × mult × reduction × backM × critM；dmg = max(1, floor(raw))，只取整一次。atk_eff 含低血加攻。`, source: 'server/core/engine.js:204-206' },
      { text: `mult 的取值来源：弹幕命中 = 技能 multiplier × falloffFactor；角色碰撞 = ${C.collisionDmgMul}；撞基地 = ${C.baseHitMul}（走基地 def 减伤）；持续伤害 = 效果自身的 mult；dealDamage 未显式传 mult 时默认 ${C.baseHitMul}。`, source: 'server/core/engine.js:192-193、597-599、611-616、619-627、451-457' },
      { text: `吸血：lifesteal = min(1, special.lifesteal + 技能词条)；生效量 = floor(dmg × lifesteal)，攻击者 hp 增加且不超过 maxHp。`, source: 'server/core/engine.js:207-214' },
      { text: `附加效果（命中类）：伤害生效后按词条注册表的 hitEffect 结算，kind ∈ control（眩晕/击退/拉近）| continuous（持续伤害或属性持续改变）| flatTrueDamage（附加真实伤害）。`, source: 'server/core/engine.js:222-223、256-293（addAffixEffect）；server/data/affix-registry.json:stun/knockback/pull/dot/true_dmg' },
      { text: `荆棘反伤：受击方 special.thorns > 0 且命中真实成立时，攻击者受到 max(1, round(thorns × atk_eff)) 的真实伤害（直接扣 hp，不再递归走 dealDamage）；持续伤害不触发荆棘。`, source: 'server/core/engine.js:224-241' },
      { text: `真实伤害（技能级 trueDamage）使 reduction=1，但仍计背击/暴击。`, source: 'server/core/engine.js:195、600' },
      { text: `持续伤害（dot）口径：不判闪避、不判暴击、不触发吸血/荆棘/命中类附加效果；位移全程免疫仍然生效。`, source: 'server/core/engine.js:175-243（isDot 分支）、448-459' },
      { text: `附加真实伤害（flatTrueDamage）：max(0, floor(v))，直接扣 hp，无下限 1。`, source: 'server/core/engine.js:284-291' },
      { text: `背击判定：近战类（srcType 非 vertical/aoe/straight/displacement）看"攻方本体 x 是否位于受击方朝向的反侧"；straight/displacement 弹幕看"弹幕方向是否等于受击方 facing"；vertical/aoe 永不背击。`, source: 'server/core/engine.js:245-252（isBackstab）' },
    ],
  });

  /* ---------- 6 ---------- */
  sections.push({
    id: 'effects',
    title: '6. 效果系统',
    items: [
      { text: `效果对象字段：kind（control | continuous）、stat（hp/mp/sp/atk/def）、delta（每帧数值变化）、displacement（位移格数，正负号=方向）、remaining（剩余帧数）、mult（持续伤害倍率）、source（施放方）、uid、addedTick。`, source: 'server/core/effects.js:41-53；server/core/engine.js:62-72（快照摘要字段）' },
      { text: `加入时机：效果在步骤 6 入队，addedTick = 当前帧，故最早在下一帧结算。`, source: 'server/core/effects.js:41-53、90' },
      { text: `持续效果的资源类（hp/mp/sp）改动结算即生效、到期不回滚；面板类（atk/def）到期把累计实际生效量减回（下限 0）。`, source: 'server/core/effects.js:27-34、60-68、103-121' },
      { text: `控制类：displacement=0 视为眩晕（本帧意图改为 wait）；displacement≠0 视为强制位移（意图改为 forced_move，dir=符号、cells=|displacement|），且该位移不可穿过敌人。同一帧同时存在眩晕与位移时眩晕优先。`, source: 'server/core/effects.js:135-145；server/core/engine.js:475-484、500-504' },
      { text: `控制位移的落位约束：朝对方移动且终点与对方中心距 < ${C.minGapPx}px 时，停在对方前方 ${C.minGapPx}px；并夹在 [${C.actorHalfPx}, ${C.fieldPx - C.actorHalfPx}]。`, source: 'server/core/effects.js:163-172（resolveControlMove）' },
      { text: `所有 control 效果的 remaining 每帧 −1，归零即移除。`, source: 'server/core/effects.js:147-154' },
    ],
  });

  /* ---------- 7 ---------- */
  sections.push({
    id: 'skills',
    title: '7. 技能系统',
    items: [
      { text: `技能装在 loadout.skills[0..2]，槽位键 skill1/skill2/skill3；引擎用槽位键查 p.skills 与写冷却，因此同一模板装两槽时两槽冷却独立。`, source: 'server/core/engine.js:505-517；server/core/skills.js:233-283' },
      { text: `释放判定 canCast 的顺序：① 定点（vertical）射程门 ② 冷却 ③ 资源。任一不过 → 返回 {ok:false, reason}，引擎把该帧动作退化为 wait，且**不扣资源、不写冷却、不生成弹幕**。`, source: 'server/core/skills.js:239-283；server/core/engine.js:513-516' },
      { text: `定点射程门：range 支持标量或 [min,max]；按 facing 展开为格区间 [fromCell + min×facing, fromCell + max×facing]，敌方格（本帧行动前位置）落在该闭区间内才允许释放，否则 reason='range'。`, source: 'server/core/skills.js:242-263' },
      { text: `冷却与资源：canCast 通过时 hp/mp/sp 各扣该技能 cost 对应值，并把该槽位冷却写为该技能的 cooldown。`, source: 'server/core/skills.js:274-282' },
      { text: `技能参数含义：multiplier=伤害倍率；cost={hp,mp,sp}=释放消耗；cooldown=释放后进入的冷却帧数；bulletLevel=弹幕等级（越小越强）；range=按类型不同（见下条）；area=[min,max] 相对落点的覆盖格；distance=位移格数；bulletCount=弹幕枚数；falloff=每格距离衰减；passThroughEnemy/dealDamage/fullDodgeDuring=位移类开关。`, source: 'server/core/skills.js:71-93；server/data/skill-mechanics.json:35-105' },
      { text: `range 的四种语义：melee=[lo,hi] 表示"自己格 + 朝向前 lo..hi 格"的覆盖格集合；straight=弹道长度（格），弹道从施法者 px 出发向 facing 飞 range×${C.cellPx}px；vertical=射程门用的最远格数（落点另行计算）；displacement=distance 字段表示位移格数（range 不参与）。`, source: 'server/data/skill-mechanics.json:36-104；server/core/skills.js:37-59、285-334' },
      { text: `定点（vertical）落点：无条件取"敌方所在格的格心"（敌方本帧行动前位置）；拿不到敌方坐标时才退化为 clampX(施法者 x + facing×range×${C.cellPx})。覆盖格 = 落点格 ± area。`, source: 'server/core/skills.js:47-59（impactXOf）、285-300（coveredCellRanges）；server/core/engine.js:518-525' },
      { text: `melee 弹幕：aoe 型，覆盖区间内每格生成一枚 v=0/len=0 的原地弹幕，命中条件是"目标本帧落位格 == 该弹幕格"。`, source: 'server/data/skill-mechanics.json:36-49；server/core/bullets.js:106-112' },
      { text: `straight 弹幕：按 bulletCount 生成，起点=施法者 px，方向=facing，v=len=range×${C.cellPx}；命中用连续方程在 t∈[0,1] 上解交点。`, source: 'server/data/skill-mechanics.json:51-65；server/core/bullets.js:113-124' },
      { text: `displacement 技能：位移 cells=distance 格（moveDir='backward' 或 distance 为负时反向）；passThroughEnemy 决定能否穿过敌人；dealDamage=true 时沿路径逐格生成弹幕；fullDodgeDuring=true 时本帧位移全程免疫。`, source: 'server/data/skill-mechanics.json:85-104；server/core/skills.js:311-322；server/core/engine.js:525-535' },
      { text: `插件叠加顺序：专属插件（slot=exclusive，按 forTypes 绑定技能类型，声明式覆盖形态字段/名称/动画音效，并可携带 qualityOverrides 按插件品质覆盖）→ 通用插件（词条加成）。专属插件每个技能至多 1 个。`, source: 'server/core/skills.js:160-231；server/data/plugins.json' },
      { text: `技能词条算子：scalePct（倍率百分比）、sub/add（整数项的减/加，带下限）、addSlot（按机制表 slots 映射到真实字段，如 range/bulletCount/distance）、addSpecial（概率类封顶 1）、scaleCooldownPct（冷却百分比，下限 ${MECHANICS.bounds.minCooldownReduced}）、scaleCostCeil / scaleCostCeilByDim（消耗向上取整降低）、setTrueDamage（整次命中改真实伤害）。`, source: 'server/core/skills.js:96-149；server/data/affix-registry.json:mult_up/cooldown_down/range_plus/level_up/cost_down/true_convert 等' },
      { text: `出战面板里的技能参数 = 物品 params 经插件聚合后的白名单投影（multiplier/cost/cooldown/bulletLevel/bulletCount/range/area/distance/passThroughEnemy/dealDamage/fullDodgeDuring/moveDir/trueDamage/falloff/specials/castEffects/affixes 等）。`, source: 'server/loadout.js:308-326' },
      { text: `本环境的 4 个技能模板：${SKILL_TEMPLATES.map((s) => `${s.id}(${s.type}: mult=${s.baseMultiplier}, cost=${JSON.stringify(s.baseCost)}, cd=${s.cooldown}, level=${s.bulletLevel}${s.range !== undefined ? `, range=${JSON.stringify(s.range)}` : ''}${s.area !== undefined ? `, area=${JSON.stringify(s.area)}` : ''}${s.distance !== undefined ? `, distance=${s.distance}` : ''}${s.bulletCount !== undefined ? `, 弹幕数=${s.bulletCount}` : ''}, falloff=${s.falloff})`).join('；')}。`, source: 'server/data/skill-templates.json' },
      { text: `插件总数 ${PLUGINS.length} 件：${Object.entries(PLUGINS.reduce((a, p) => { a[p.kind] = (a[p.kind] || 0) + 1; return a; }, {})).map(([k, v]) => `${k}=${v}`).join('，')}；角色插件按品质点数区间生成 pointCost，装配受角色 pluginPoints 预算约束。`, source: 'server/data/plugins.json；server/core/items.js:344-356（generatePlugin）、765-775（assemble 点数校验）' },
    ],
  });

  /* ---------- 8 ---------- */
  sections.push({
    id: 'bullets',
    title: '8. 弹幕',
    items: [
      { text: `弹幕字段：uid、owner、order（生成序）、type（aoe|straight）、srcType（melee|straight|vertical|displacement|aoe）、level、dir、x0（生成位置 px）、len、v（本帧位移 px）、payload（multiplier/falloff/affixes/specials/trueDamage）。`, source: 'server/core/bullets.js:43-63（spawnBullets）、157-159' },
      { text: `本帧生成的全部弹幕在本帧解算完毕，不跨帧存在，也不进入 AI 快照。`, source: 'server/core/bullets.js:66-136；server/runner.js:131（不投影 bullets）' },
      { text: `互撞只发生在不同 owner 的弹幕之间；判定按接触时刻 t 升序逐对结算，t=0（同位置生成）优先；胜者留在场上继续前进，败者当帧移出。`, source: 'server/core/bullets.js:81-101' },
      { text: `等级对抗：level 相同 → 双方都被移除（互消）；level 小的一方胜出、另一方被移除。`, source: 'server/core/bullets.js:35-40（bulletBattle）、139-158（battleResolve）' },
      { text: `aoe 弹幕命中条件：目标本帧落位后所在格 == 弹幕生成格。`, source: 'server/core/bullets.js:106-112' },
      { text: `straight 弹幕命中条件：在 t∈[0,1] 内存在交点（弹幕 x0+v·t = 目标 x1+(x2−x1)·t），同一目标每发弹幕只命中一次（hitSet 去重）。`, source: 'server/core/bullets.js:113-124、27-33（solveIntersection）' },
      { text: `不命中同方、不命中已阵亡目标、不命中本帧 fullDodge 目标。`, source: 'server/core/bullets.js:107、114-115' },
      { text: `距离衰减：falloffFactor = max(0, 1 − falloff × distCells)，distCells 由机制表声明（melee=与施法者格差、vertical=与落点格差、straight=0）。`, source: 'server/core/bullets.js:161-163；server/data/skill-mechanics.json:distCells' },
      { text: `帧末清场：未被互撞移除的弹幕统一在帧末清除（$reason=tick_end）。`, source: 'server/core/bullets.js:126-135' },
    ],
  });

  /* ---------- 9 ---------- */
  sections.push({
    id: 'movement',
    title: '9. 移动与碰撞',
    items: [
      { text: `规则 0（撞基地）：任一方意图越过边界且方向与 facing 相同 → 命中，该方落位退回出发点；双方可在同一帧各自撞到对方基地。`, source: 'server/core/engine.js:317-338' },
      { text: `规则 1-2（角色碰撞）：双方都不可穿（move/forced_move）时，若本帧运动中最小中心距 < ${C.minGapPx}px → 判定碰撞，双方各自退回本帧出发点，并在步骤 9 各受对方 atk×${C.collisionDmgMul} 的一击。`, source: 'server/core/engine.js:344-379；610-616' },
      { text: `规则 3（到达后重叠）：双方都到达意图终点但中心距 < ${C.minGapPx}px 时——双方都可穿（dodge）则各沿原方向再进一格；仅一方可穿则把该方让到对方外侧 ${C.minGapPx}px。`, source: 'server/core/engine.js:380-393' },
      { text: `控制位移不可穿（pass=false），其落位由 resolveControlMove 约束（见第 6 节）。`, source: 'server/core/engine.js:503；server/core/effects.js:163-172' },
      { text: `move 与 dodge 都不改变 facing；只有 turn 改变 facing。`, source: 'server/core/engine.js:493-499、543-546' },
      { text: `位移技能（displacement）的 pass 取决于模板 passThroughEnemy 字段。`, source: 'server/core/engine.js:526-529；server/data/skill-mechanics.json:85-104' },
    ],
  });

  /* ---------- 10 ---------- */
  sections.push({
    id: 'bases',
    title: '10. 基地',
    items: [
      { text: `基地属性：p1/p2 各自 hp=${C.bases.p1.hp}、maxHp=${C.bases.p1.maxHp}、def=${C.bases.p1.def}。`, source: 'server/data/battle-config.json:23-26' },
      { text: `基地的唯一受伤路径是"撞基地"：弹幕命中只对双方角色判定（actors 仅 p1/p2），不判定基地。`, source: 'server/core/bullets.js:103-124；server/core/engine.js:580-586（actors 构造）' },
      { text: `撞基地伤害 = max(1, floor(atk_eff × ${C.baseHitMul} × (1 − ${C.baseDef}/(${C.baseDef}+${C.defK}))))，不参与暴击/背击/吸血；以 atk=15 为例约 ${BASE_HIT_MIN} 点/次。`, source: 'server/core/engine.js:619-627' },
      { text: `撞基地同样"退回原位"（落位回到本帧出发点），前端按 baseHits[].atX 表现冲撞。`, source: 'server/core/engine.js:321-325；713' },
      { text: `基地血量进入快照：self.baseHp / enemy.baseHp 与 bases.self.{hp,maxHp,def} / bases.enemy.{hp,maxHp,def}。`, source: 'server/runner.js:122-137' },
    ],
  });

  /* ---------- 11 ---------- */
  sections.push({
    id: 'verdict',
    title: '11. 超时与胜负判定',
    items: [
      { text: `超时阈值为 tick ≥ ${C.overtimeStart}；该帧起每帧双方角色扣 ceil(自身 maxHp × ${C.overtimeRatio})、双方基地扣 ceil(自身 maxHp × ${C.overtimeRatio})。`, source: 'server/core/engine.js:644-667；server/data/battle-config.json:18-19' },
      { text: `以角色 maxHp=100、基地 maxHp=100 计，每帧各扣 ${Math.ceil(100 * C.overtimeRatio)} 点；角色与基地同步下降。`, source: 'server/core/engine.js:653-663' },
      { text: `帧数硬上限 ${C.hardCapTick}：到上限仍无判定时对局结果记为 draw。`, source: 'server/core/engine.js:779-788；server/ailab/replay.js（winner 兜底 draw）' },
      { text: `判定顺序：先比较双方基地 hp，任一 ≤0 即产生胜者（双方同时 ≤0 → draw，phase='base'）；否则比较双方角色 hp，任一 ≤0 即产生胜者（同时 → draw，phase='role'）。`, source: 'server/core/engine.js:403-417（judge）' },
      { text: `角色 hp 归零在步骤 12 统一判定，因此本帧已归零的角色仍参与了本帧的步骤 3..11。`, source: 'server/core/engine.js:669-678' },
    ],
  });

  /* ---------- 12 ---------- */
  // 快照字段：**由实际投影枚举**（manifest.probeSnapshot），逐条给单位与含义
  const snapFields = Array.isArray(e.snapshotFields) ? e.snapshotFields : [];
  sections.push({
    id: 'snapshot',
    title: '12. 快照字段逐个锚定（AI 每帧能读到的全部值）',
    items: snapFields.map((f) => ({
      text: `${f.path} — 单位/取值域：${f.unit}${f.note ? `；${f.note}` : ''}`,
      source: 'server/runner.js:69-139（projectSnapshot）；路径白名单见 server/ai/ast.js:113-141',
    })).concat([
      { text: `容器（self / self.effects / self.skills / bases …）不能当值读；bullets 不在白名单内。`, source: 'server/ai/ast.js:126-141（isAllowedSnapshotPath）' },
      { text: `self.skills[i] 只投影**自己**的 3 个技能槽（下标 0..2 对应 skill1..skill3）；enemy.skills 恒为空数组。`, source: 'server/runner.js:104-121、135' },
      { text: `self.cooldowns 的键是槽位键（skill1/skill2/skill3），未装配的技能不出现。`, source: 'server/runner.js:75-83；server/core/engine.js:513-517' },
    ]),
  });

  /* ---------- 13 ---------- */
  // 帧字段：**由实际帧枚举**（manifest.observeShapes），逐条给含义
  const frameDocs = (e.observation && e.observation.frames && e.observation.frames.fields) || [];
  const eventDocs = (e.observation && e.observation.events && e.observation.events.byType) || {};
  const eventItems = Object.entries(eventDocs).map(([type, list]) => ({
    text: `events[type=${type}] 的字段：${list.map((x) => (x.meaning ? `${x.key}（${x.meaning}）` : x.key)).join('；')}`,
    source: 'server/ailab/replay.js（projectEvents 投影；值来自引擎记录与 diff.damages/verdict）',
  }));
  sections.push({
    id: 'frames',
    title: '13. 帧 diff 字段逐个锚定',
    items: frameDocs.map((f) => ({
      text: `${f.key} — ${f.meaning || '（未标注）'}`,
      source: 'server/core/engine.js:703-735（diff）；server/battle.js:120-130（toFrames）',
    })).concat([
      { text: `frames 只由 GET /api/v1/ai-lab/match/:id/frames 返回，形状为 { tick, diff }；不落盘，按 seed + 双方 loadout + 程序重放生成。`, source: 'server/battle.js:120-130；server/ailab/replay.js（runMatch）' },
    ]),
  });
  sections.push({
    id: 'events',
    title: '13b. 事件流字段逐个锚定（GET /match/:id/events）',
    items: eventItems.concat([
      { text: `事件 type 取值：${Object.keys(eventDocs).join(' / ')}。`, source: 'server/ailab/replay.js（projectEvents）' },
      { text: `cast_attempt 的 reason 取自引擎 canCast 的返回值：range（定点射程门未过）/ cooldown（该槽冷却未归零）/ resource（hp/mp/sp 不足）；另有 unknown_skill（技能未装配，来自引擎 action.invalid）。`, source: 'server/core/skills.js:239-283；server/core/engine.js:505-516' },
      { text: `verdict 的 reason：role_hp_zero（角色阵亡判定）/ base_zero（基地阵亡判定）/ hard_cap（到 ${C.hardCapTick} 帧仍无判定）。`, source: 'server/core/engine.js:403-417、779-788' },
      { text: `伤害类事件的数值直接来自引擎的 diff.damages 记账（amount/dodged/crit/backstab/critM/backM/srcUid/atX），hpAfter 取同帧 diff.players 或 diff.bases 的值。`, source: 'server/core/engine.js:603-627、729' },
      { text: `事件流不含逐帧坐标；坐标只作为 atX / endX / contactX 出现在"该次结算发生在哪里"。`, source: 'server/ailab/replay.js（projectEvents）' },
    ]),
  });

  /* ---------- 14 ---------- */
  sections.push({
    id: 'ai-language',
    title: '14. AI 程序结构（AST v2）',
    items: [
      { text: `程序根对象必须形如 { "version": ${AST.CURRENT_VERSION}, "type": "program", "body": <seq 节点> }；body 必须是 seq（隐式主循环：body 执行完一轮后回到入口，变量保留）。`, source: 'server/ai/ast.js:242-246（bad_root）；server/ai/runtime.js:10（隐式主循环）' },
      // 2026-11-19（用户实测：ailab2 的程序把最外层「无限循环」整段删掉，照样过校验并被导入）：
      //   根循环以前只由编辑器 UI 保证（lockedRootUid），服务端不强制。lab/导入侧已改用 strict 口径。
      { text: `**根循环固定**（strict 口径，lab/导入强制）：body 必须是 seq，且**首条语句必须是「无限循环」** loop{kind:"while", cond:{type:"literal", value:true}}，其 body 必须是非空 seq。不满足 → missing_root_loop / empty_root_loop。根循环不可删除、不可替换。`, source: 'server/ai/ast.js:checkRootLoop（strict）；server/ailab/index.js:validateAi' },
      // 2026-11-19（用户实测：模型编造「强制释放」动作，居然"校验通过"）：strict 口径把 unknown_action 升级为 error
      { text: `**不允许发明节点或动作**：节点 type 只能取白名单内的；action.name 只能取 ${AST.ACTION_LEGAL.join(' / ')}。表外取值在 strict 口径下分别是 unknown_node / unknown_action（error，不是 warning），未知字段 → unknown_field。`, source: 'server/ai/ast.js:ACTION_LEGAL、strictScan；server/data/ai-nodes.json' },
      { text: `节点类型白名单（${AI_NODES.nodes.length} 种）：${AI_NODES.nodes.join(' / ')}。`, source: 'server/data/ai-nodes.json:6-9；server/ai/ast.js:88-90' },
      { text: `字段与必填项：seq{statements[]}；literal{value}；get{path}；var{name,value}；set{name,value}；getVar{name}；arith{op,left,right}；cmp{op,left,right}；logic{op,left,right}；random{prob,then?,else?}；if{cond,then,else?}；loop{kind,body}（kind=count 需 times、kind=while 需 cond）；break{}；function{name,body}；call{name}；action{name}。`, source: 'server/ai/ast.js:766-783（FIELD_CHECKS）、760-763（ENUM_REQUIRED）' },
      { text: `枚举取值：arith.op ∈ {+,-,*,/}（/ 为 Math.floor 整除）；cmp.op ∈ {>,<,>=,<=,==,!=}；logic.op ∈ {and,or}；loop.kind ∈ {count,while}。`, source: 'server/ai/ast.js:752-757（FIELD_ENUMS）；server/ai/runtime.js:108-134' },
      { text: `表达式位只允许 literal / get / getVar / arith / cmp / logic / random；语句节点放进表达式位 → 错误 not_expression。`, source: 'server/ai/ast.js:144、387-395' },
      { text: `分支行动规则：循环体内每个 if / random（语句位）的 then 与 else 都必须包含 action 或"会产出 action 的函数调用"，缺 else 视为空分支 → branch_without_action。顶层 if 不受此规则约束。`, source: 'server/ai/ast.js:537-567；server/ai/ast.js:476-493（branchHasAction）' },
      { text: `random 的两种语义：语句位 = 概率分支（按 prob 为真执行 then，否则执行 else，缺 else 跳过）；表达式位 = 按 prob 求布尔（then/else 不执行）。`, source: 'server/ai/runtime.js:135-140；server/ai/ast.js:556-567' },
      { text: `get.path 白名单：见第 12 节字段清单；非法路径 → bad_path（运行层另把非法/缺失路径读成 0）。`, source: 'server/ai/ast.js:126-141、368-371' },
      { text: `变量：getVar/set 引用的名字必须在程序某处用 var 声明过，否则 undefined_var（保守检查，不区分作用域与顺序）。`, source: 'server/ai/ast.js:521-526、583-586' },
      { text: `函数：call 必须指向已定义函数（允许先调用后定义）；同名函数重复定义 → duplicate_function；函数体内 break 只能指向函数内自己的循环。`, source: 'server/ai/ast.js:506-520、573-581' },
      { text: `break 只能位于循环体内，否则 break_outside_loop。`, source: 'server/ai/ast.js:569-571' },
      { text: `程序不含任何 action → no_action_program（含空 body）。`, source: 'server/ai/ast.js:599-604' },
      { text: `规模上限：深度 ${AST.limits.maxDepth}、节点数 ${AST.limits.maxNodes}、序列化字节 ${AST.limits.maxBytes}、单帧执行步数 ${AST.limits.stepLimit}、单帧 trace ${AST.limits.traceLimit}、递归深度 ${AST.limits.recursionLimit}。`, source: 'server/ai/ast.js:150-158（LIMITS）；server/ai/runtime.js:25-27' },
      { text: `程序版本 ${AST.CURRENT_VERSION}；高于该版本 → ai_version_unsupported；版本 1 会被迁移到 2。`, source: 'server/ai/ast.js:160-166、197-217' },
      { text: `每帧执行模型：从上次停下的位置继续推进，直到产出一个 action 或步数耗尽；步数耗尽则该帧动作记为 wait。`, source: 'server/ai/runtime.js:159-...（resume）；server/ai/ast.js:17（步数兜底）' },
      { text: `默认 AI（本环境每个账号的初始值）是 program 与 blueprint 同源编译产物：${JSON.stringify(standard.defaultProgram())}。`, source: 'server/ailab/standard.js（defaultBlueprint / defaultProgram）；server/ai/blueprint.js（compileBlueprint）' },
      { text: `积木树（blueprint）字段：{ type:'blueprint', version:${AI_NODE_CATALOG.version}, body:[{uid, node, inputs:[], params:{}}] }；节点 id 目录 ${AI_NODE_CATALOG.nodes.length} 个（如 f_seq / f_if / f_forever / a_wait / a_advance …），编译成上面同一套 AST。`, source: 'server/data/ai-node-catalog.json；server/ai/blueprint.js:118-185、349-...' },
      { text: `提交方式：PUT /api/v1/ai-lab/ai，body 可为 { program } 或 { blueprint }（也可两者同给，要求同源）；可选 ui 字段保存积木树。校验失败返回 400 ai_invalid + details[{path,code,message}]。`, source: 'server/ailab/index.js（putAi / normalizeAi）' },
    ],
  });

  return sections;
}

module.exports = { build, DEF_REDUCE, BASE_HIT_MIN };
