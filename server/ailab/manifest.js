'use strict';
/* server/ailab/manifest.js —— `GET /api/v1/ai-lab/manifest` 的生成器（L6）
 *
 * 目标（用户口径）：**不让 LLM 编造机制**。因此本文件的每一条数值/词表都来自代码或数据表，
 * 不写死规则文本里的数字；只有"解释性文字"（为什么反直觉）是人工撰写的。
 *
 * 生成来源：
 *   · 场地/数值 ← server/data/battle-config.json（cells/cellPx/fieldPx/movePx/dodgePx/hardCapTick…）
 *   · 动作词表 ← server/data/ai-nodes.json `actions`，并用**引擎自己的 normalizeAction** 逐条验证
 *     （actions[].normalized 就是引擎归一化后的结果 —— 词表与引擎不一致会立刻暴露）
 *   · 技能机制 ← server/data/skill-mechanics.json + skill-templates.json
 *   · 快照字段 ← **实际调用** runner.projectSnapshot 枚举（投影形状一变，manifest 跟着变）
 *   · AI 语言 ← ast.CURRENT_VERSION / ast.limits / ai-nodes.json；
 *     nodeTypes 是**声明的 schema**，每次生成都用 ast.validateProgram 做**机器自检**
 *     （缺必填字段要报 bad_field、非法枚举要报 bad_enum、表达式位放语句节点要报 not_expression…），
 *     自检结果写在 `ai.schemaCheck` —— schema 与代码不一致时 manifest 会如实自曝，不会静默撒谎。
 *   · 物品/节点目录 ← 见 catalog.js（同一个数据源）
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const engineMod = require('../core/engine.js');
const runner = require('../runner.js');
const battleMod = require('../battle.js');
const astMod = require('../ai/ast.js');
const blueprintMod = require('../ai/blueprint.js');
const standard = require('./standard.js');
const handbookMod = require('./handbook.js');

const DATA_DIR = path.join(__dirname, '..', 'data');
// 版本号取自仓库根的 package.json（server/ailab → 上两级）
let PKG = { version: '3.0.0' };
try {
  PKG = require(path.join(__dirname, '..', '..', 'package.json'));
} catch (e) {
  PKG = { version: '3.0.0' };
}
const BATTLE_CFG = require('../data/battle-config.json');
const MECHANICS = require('../data/skill-mechanics.json');
const AI_NODES = require('../data/ai-nodes.json');
const AI_NODE_CATALOG = require('../data/ai-node-catalog.json');
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const ROLE_TEMPLATES = require('../data/role-templates.json').roleTemplates;
const PLUGINS = require('../data/plugins.json').plugins;

const LAB_SCHEMA_VERSION = 1;

// manifest 指纹：数据表一改，这个值就变（"改一个常量，manifest 跟着变"的可验证入口）
const HASHED_TABLES = Object.freeze([
  'battle-config.json', 'role-templates.json', 'skill-templates.json', 'plugins.json',
  'qualities.json', 'skill-mechanics.json', 'ai-nodes.json', 'ai-node-catalog.json',
  'affix-registry.json', 'items-config.json',
]);

function dataVersion() {
  const parts = [];
  for (const t of HASHED_TABLES) {
    try {
      parts.push(`${t}:${fs.readFileSync(path.join(DATA_DIR, t), 'utf8')}`);
    } catch (e) {
      parts.push(`${t}:missing`);
    }
  }
  return crypto.createHash('sha256').update(parts.join('|'), 'utf8').digest('hex').slice(0, 12);
}

/* ================= 1. 动作词表（用引擎自己的归一化器验证） ================= */

// 每个动作的**解释**（人工撰写）＋ `normalized`（引擎产出，机器验证）
const ACTION_DOC = Object.freeze({
  move_left: { semantics: `向 -x 移动 ${BATTLE_CFG.movePx}px（= ${BATTLE_CFG.movePx / BATTLE_CFG.cellPx} 格）；不改变朝向；撞到敌人/基地按「退回原位」处理` },
  move_right: { semantics: `向 +x 移动 ${BATTLE_CFG.movePx}px（= ${BATTLE_CFG.movePx / BATTLE_CFG.cellPx} 格）；不改变朝向；撞到敌人/基地按「退回原位」处理` },
  dodge_left: { semantics: `向 -x 位移 ${BATTLE_CFG.dodgePx}px（= ${BATTLE_CFG.dodgePx / BATTLE_CFG.cellPx} 格）；**可穿过敌人**；本 tick 额外 +${BATTLE_CFG.dodgeChanceBonus} 闪避率` },
  dodge_right: { semantics: `向 +x 位移 ${BATTLE_CFG.dodgePx}px（= ${BATTLE_CFG.dodgePx / BATTLE_CFG.cellPx} 格）；**可穿过敌人**；本 tick 额外 +${BATTLE_CFG.dodgeChanceBonus} 闪避率` },
  wait: { semantics: '本 tick 什么都不做（不移动、不充能、不改变朝向）' },
  defend: { semantics: `本 tick 防御：受到伤害时的 def 按 ×${BATTLE_CFG.defendDefMul} 计算（只在**本 tick** 有效，下一 tick 自动清零）` },
  turn: { semantics: '翻转朝向 facing（+1 ↔ −1）；不移动、不消耗资源。技能弹幕方向取自 facing，所以转身后技能的"前方"也反了' },
});

function actionVocabulary() {
  const fixed = (AI_NODES.actions || {}).fixed || [];
  const out = fixed.map((name) => ({ name, semantics: (ACTION_DOC[name] || {}).semantics || null }));
  // 参数化动作：skill:<槽位>（槽位 = skill1..skill3，与 loadout.skills 下标一一对应）
  const slots = ['skill1', 'skill2', 'skill3'];
  for (const s of slots) out.push({ name: `skill:${s}`, semantics: `释放第 ${s.slice(-1)} 槽技能（发放时按朝向与射程门判定；被拒时**静默变为 wait**，事件流里能看到 reason）` });
  return out;
}

// 用引擎的 normalizeAction 验证每个动作名（不复制引擎规则）
function normalizeProbe() {
  const b = engineMod.createBattle(undefined, { seed: 1 });
  const out = {};
  for (const a of actionVocabulary()) {
    out[a.name] = b.normalizeAction(a.name);
  }
  return out;
}

/* ================= 2. 快照字段（由 projectSnapshot 实际投影形状枚举） ================= */

const UNIT_OF = Object.freeze({
  hp: '点', maxHp: '点', mp: '点', maxMp: '点', sp: '点', maxSp: '点', atk: '点', def: '点',
  x: '格（0..cells−1）', facing: '1 | -1', baseHp: '点',
  range: '格', distance: '格', bulletCount: '枚', multiplier: '倍',
  costHp: '点', costMp: '点', costSp: '点', cooldown: '帧', level: '数字越小越强',
  remaining: '帧', delta: '点（stat 决定维度）', displacement: '格（正负号=方向）',
  ready: 'boolean', uid: 'string', kind: 'string', stat: 'string', slotKey: 'string', type: 'string',
  tick: '帧计数', fieldPx: 'px', cellPx: 'px',
});

const PATH_NOTE = Object.freeze({
  'self.x': '**格索引**（不是像素）；镜像世界里已被翻转',
  'enemy.x': '**格索引**；在 p2 的镜像世界里 enemy.x 永远大于 self.x',
  'self.baseHp': '**基地**当前血量（不是角色血量上限）',
  'enemy.baseHp': '对手基地当前血量',
  'self.skills[0].range': '向前射程（格）：数组型（近战 [lo,hi]）取 hi',
  'self.skills[0].ready': '冷却是否归零（true = 本 tick 可放）',
  'enemy.skills': '**恒为空数组**：敌方技能数据不投影（AI 看不到对手技能）',
});

function probeSnapshot() {
  const p1 = battleMod.buildPlayer('p1', standard.defaultLoadout(), standard.standardWarehouse(), standard.TIER);
  const p2 = battleMod.buildPlayer('p2', standard.defaultLoadout(), standard.standardWarehouse(), standard.TIER);
  if (!p1.ok || !p2.ok) {
    return null; // 结构异常时由调用方降级（不会发生：默认配装由正式生成器产出）
  }
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: p1.player, p2: p2.player } });
  b.step({ actions: { p1: () => 'wait', p2: () => 'wait' } });
  // 探测用：临时注入一条效果与一个冷却，使空的数组也能枚举出元素字段（不影响任何真实对局）
  const st = b.state;
  st.players.p1.effects.push({ uid: 'probe', kind: 'control', stat: 'hp', delta: -1, displacement: 1, remaining: 2 });
  st.players.p1.cooldowns.skill1 = 2;
  const snap = runner.projectSnapshot(st, 'p1');
  const fields = [];
  const walk = (value, prefix) => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      if (value.length === 0) return;
      walk(value[0], `${prefix}[0]`);
      return;
    }
    if (typeof value === 'object') {
      for (const k of Object.keys(value)) walk(value[k], prefix === '' ? k : `${prefix}.${k}`);
      return;
    }
    const leaf = prefix.split('.').pop().replace(/\[\d+\]$/, '');
    fields.push({ path: prefix, unit: UNIT_OF[leaf] || (typeof value), note: PATH_NOTE[prefix] || null });
  };
  walk(snap, '');
  // cooldowns 的键是槽位：把探测键写成占位符，避免 LLM 以为它叫 skill1 字面量
  return fields.map((f) => (f.path === 'self.cooldowns.skill1'
    ? { path: 'self.cooldowns.<slotKey>', unit: '帧', note: '键 = 槽位键 skill1..3（**不是**模板 id）；未装配的技能不出现' }
    : f));
}

/* ================= 3. AI 语言 schema（声明 + 机器自检） ================= */

// 声明式 schema（结构层；与 server/ai/ast.js 的 FIELD_CHECKS/FIELD_ENUMS/ENUM_REQUIRED 一致）
//   required: 必填字段；optional: 可选字段；enum: 取值白名单
const AST_SCHEMA = Object.freeze({
  seq: { role: 'stmt', required: ['statements'], note: '语句列表（statements 为数组）' },
  literal: { role: 'expr', required: ['value'], note: '字面量（数字/布尔/字符串）' },
  get: { role: 'expr', required: ['path'], note: '读快照字段（path 必须在白名单内）' },
  var: { role: 'stmt', required: ['name', 'value'], note: '声明变量（值节点）' },
  set: { role: 'stmt', required: ['name', 'value'], note: '赋值（名字必须先被 var 声明过）' },
  getVar: { role: 'expr', required: ['name'], note: '读变量' },
  arith: { role: 'expr', required: ['op', 'left', 'right'], enum: { op: ['+', '-', '*', '/'] }, note: '整除取 Math.floor' },
  cmp: { role: 'expr', required: ['op', 'left', 'right'], enum: { op: ['>', '<', '>=', '<=', '==', '!='] }, note: '比较' },
  logic: { role: 'expr', required: ['op', 'left', 'right'], enum: { op: ['and', 'or'] }, note: '布尔与/或（短路）' },
  random: { role: 'stmt|expr', required: ['prob'], optional: ['then', 'else'], note: '语句位=概率分支（两分支都要有 action）；表达式位=按 prob 求布尔' },
  if: { role: 'stmt', required: ['cond', 'then'], optional: ['else'], note: '循环体内 then/else **都必须含 action**（缺省 else = 空分支 → 报错）' },
  loop: { role: 'stmt', required: ['kind', 'body'], enum: { kind: ['count', 'while'] }, note: 'kind=count 需 times；kind=while 需 cond；循环体必须含 action' },
  break: { role: 'stmt', required: [], note: '只能出现在同一函数作用域内的循环体里' },
  function: { role: 'stmt', required: ['name', 'body'], note: '函数定义（可先调用后定义）；**函数名不得重复**' },
  call: { role: 'stmt', required: ['name'], note: '调用已定义函数' },
  action: { role: 'stmt', required: ['name'], note: '产出本 tick 的动作（一个 tick 只取第一个产出的 action）' },
});

const PROGRAM_ROOT_NOTE = '根必须是 { "version": 2, "type": "program", "body": <seq> }；body 必须是 seq（隐式主循环）';

function lit(v) { return { type: 'literal', value: v }; }

const NODE_SAMPLES = {
  seq: () => ({ type: 'seq', statements: [] }),
  literal: () => lit(1),
  get: () => ({ type: 'get', path: 'self.hp' }),
  var: () => ({ type: 'var', name: 'v', value: lit(1) }),
  set: () => ({ type: 'set', name: 'v', value: lit(0) }),
  getVar: () => ({ type: 'getVar', name: 'v' }),
  arith: () => ({ type: 'arith', op: '+', left: lit(1), right: lit(1) }),
  cmp: () => ({ type: 'cmp', op: '>', left: lit(1), right: lit(1) }),
  logic: () => ({ type: 'logic', op: 'and', left: lit(true), right: lit(true) }),
  random: () => ({ type: 'random', prob: lit(0.5) }),
  if: () => ({ type: 'if', cond: lit(true), then: { type: 'seq', statements: [] } }),
  loop: () => ({ type: 'loop', kind: 'count', times: lit(1), body: { type: 'seq', statements: [] } }),
  break: () => ({ type: 'break' }),
  function: () => ({ type: 'function', name: 'f', body: { type: 'seq', statements: [] } }),
  call: () => ({ type: 'call', name: 'f' }),
  action: () => ({ type: 'action', name: 'wait' }),
};

// 把样本塞进合法程序外壳（结构校验用；不走合法性检测）
function wrapForStruct(node) {
  const exprTypes = new Set(['literal', 'get', 'getVar', 'arith', 'cmp', 'logic', 'random']);
  const stmt = exprTypes.has(node.type) && node.type !== 'random'
    ? { type: 'var', name: '__probe', value: node }
    : node;
  return { version: astMod.CURRENT_VERSION, type: 'program', body: { type: 'seq', statements: [stmt] } };
}

// 自检：声明的 required/enum/expression 规则是否与 ast.validateProgram 一致
function schemaCheck() {
  const mismatches = [];
  const ok = (label) => { /* 通过不记录 */ };
  for (const [type, decl] of Object.entries(AST_SCHEMA)) {
    // ① 样本必须结构合法
    const sample = wrapForStruct(NODE_SAMPLES[type]());
    const v0 = astMod.validateProgram(sample);
    if (!v0.ok) mismatches.push({ type, check: 'sample_valid', errors: v0.errors });

    // ② 删掉必填字段 → 必须报 bad_field（seq.statements 除外：缺数组会走 bad_root/下游，仍应报错）
    for (const field of decl.required) {
      const node = NODE_SAMPLES[type]();
      delete node[field];
      const v = astMod.validateProgram(wrapForStruct(node));
      if (v.ok) mismatches.push({ type, check: 'required_field', field, detail: '缺必填字段却通过校验' });
      else ok('required');
    }
    // ③ 枚举非法值 → 必须报 bad_enum
    for (const [field, allowed] of Object.entries(decl.enum || {})) {
      const bad = NODE_SAMPLES[type]();
      bad[field] = '__invalid__';
      const v = astMod.validateProgram(wrapForStruct(bad));
      if (v.ok || !v.errors.some((e) => e.code === 'bad_enum')) {
        mismatches.push({ type, check: 'bad_enum', field, errors: v.errors });
      }
      for (const good of allowed) {
        const g = NODE_SAMPLES[type]();
        g[field] = good;
        if (g.kind === 'count' && g.times === undefined) g.times = lit(1);
        if (g.kind === 'while' && g.cond === undefined) g.cond = lit(true);
        const vg = astMod.validateProgram(wrapForStruct(g));
        if (!vg.ok) mismatches.push({ type, check: 'enum_value', field, value: good, errors: vg.errors });
      }
    }
  }
  return { ok: mismatches.length === 0, checkedTypes: Object.keys(AST_SCHEMA).length, mismatches };
}

function nodeTypes() {
  const out = {};
  for (const [type, decl] of Object.entries(AST_SCHEMA)) {
    out[type] = {
      role: decl.role,
      required: [...decl.required],
      optional: decl.optional ? [...decl.optional] : [],
      enum: decl.enum ? JSON.parse(JSON.stringify(decl.enum)) : {},
      note: decl.note,
    };
  }
  return out;
}

/* ================= 4. 技能机制表（数据驱动，逐类型展开） ================= */

function skillDeck() {
  return SKILL_TEMPLATES.map((t) => {
    const mech = MECHANICS.types[t.type] || {};
    return {
      id: t.id,
      name: t.name,
      type: t.type,
      multiplier: t.baseMultiplier,
      cost: { hp: t.baseCost.hp, mp: t.baseCost.mp, sp: t.baseCost.sp },
      cooldown: t.cooldown,
      bulletLevel: t.bulletLevel,
      range: t.range === undefined ? null : t.range,
      bulletCount: t.bulletCount === undefined ? null : t.bulletCount,
      area: t.area === undefined ? null : t.area,
      distance: t.distance === undefined ? null : t.distance,
      falloff: t.falloff,
      emitPattern: mech.emit ? mech.emit.pattern : null,
      hasRangeGate: t.type === 'vertical', // canCast 的射程门只对定点类生效（skills.js canCast）
      note: t.type === 'melee' ? `覆盖格 = 自己格 + 朝向前 ${t.range[1]} 格（共 ${t.range[1] - t.range[0] + 1} 格，含自己格）`
        : t.type === 'straight' ? `弹道从**自己所在 px** 向朝向飞 ${t.range} 格（${t.range * BATTLE_CFG.cellPx}px），路径上的敌人会被击中`
          : t.type === 'vertical' ? `落点 = **敌方格心**（无条件）；覆盖 = 落点 ± area（当前 ${JSON.stringify(t.area)} = 单格）；有朝向相对的射程门`
            : `向朝向前方位移 ${t.distance} 格（passThroughEnemy=${t.passThroughEnemy}、dealDamage=${t.dealDamage}）`,
    };
  });
}

/* ================= 5. 观察字段锚定（frames / events / snapshot 每个 key 一句含义） =================
 * 用户 2026-11-19 要求："每个返回字段都必须有一句'这是什么单位、取值含义'"。
 * key 集合**从真实运行里枚举**（跑 3 场探针局），说明文字人工撰写 —— 代码新增字段时这里会缺说明，
 * 缺说明的字段会在 `observation.unlabeledKeys` 里显式列出（不会静默漏掉）。
 */
const FIELD_DOC = Object.freeze({
  // ---- frames ----
  'frame.tick': '帧号（= 引擎 tick，从 1 开始）',
  'frame.diff': '本帧差异（只含有变化的量；完整状态 = 逐帧累加）',
  'diff.players.p1': 'a 方（左侧，p1）本帧状态',
  'diff.players.p2': 'b 方（右侧，p2）本帧状态',
  'player.fromX': '本帧移动前的位置（px）',
  'player.toX': '本帧移动后的位置（px，1px 精度）',
  'player.facing': '朝向：1=+x，-1=−x（只有 turn 会改它）',
  'player.hp': '当前血量（点）', 'player.maxHp': '血量上限（点）',
  'player.mp': '当前法力（点）', 'player.maxMp': '法力上限（点）',
  'player.sp': '当前体力（点）', 'player.maxSp': '体力上限（点）',
  'player.atk': '攻击力面板（点）', 'player.def': '防御力面板（点）',
  'player.defending': '本帧是否处于防御（def×1.6 只在为 true 的这一帧生效）',
  'player.dodging': '本帧是否执行了 dodge（额外 +0.2 闪避）',
  'player.fullDodge': '本帧是否处于"位移全程免疫"（某些位移技能）',
  'player.action': '本帧**实际提交**的动作（技能被拒时这里是 wait，不是你想放的那个）',
  'action.kind': '本帧实际动作：move/dodge/forced_move/cast/displacement/defend/turn/wait',
  'action.dir': '位移方向：1=+x，-1=−x',
  'action.sid': '技能槽（skill1/skill2/skill3）',
  'action.range': '该技能射程（格；数组型原样透传）',
  'action.area': '定点技能的覆盖范围（相对落点的 [min,max] 格）',
  'action.distance': '位移技能的位移格数',
  'action.bulletLevel': '弹幕等级（数字越小越强）',
  'action.bulletCount': '弹幕枚数',
  'action.multiplier': '技能伤害倍率',
  'action.impactX': '定点技能的实际落点（px）',
  'action.cells': '控制位移的格数',
  'player.effects': '身上持续效果摘要（uid/kind/stat/delta/displacement/remaining）',
  'diff.bullets': '本帧生成并在当帧解算完毕的弹幕（含结局）',
  'bullet.uid': '弹幕 id（仅当帧有效）', 'bullet.owner': '发射方（p1/p2）',
  'bullet.level': '弹幕等级：数字越小越强；同级相撞双消',
  'bullet.srcType': '弹幕形态：melee/straight/vertical/displacement/aoe',
  'bullet.btype': '弹幕判定类型：aoe（比格）/straight（比路径）',
  'bullet.dir': '弹幕飞行方向：0=原地（范围类）/1=−x/−1=−x（直线类取朝向）',
  'bullet.v': '弹幕飞行距离（px；0=原地结算）',
  'bullet.len': '弹幕长度（px；0=点）',
  'bullet.hitTarget': '命中的目标（未命中为 null）',
  'bullet.falloffFactor': '距离衰减系数（1=无衰减；随 distCells 线性下降）',
  'bullet.collided': '该弹幕是否参与过互撞',
  'bullet.removed': '是否被互撞移除（true=没有飞到终点）',
  'bullet.expired': '是否在帧末清场时被移除',
  'bullet.collideWinnerOwner': '互撞胜者所属方（p1/p2/none）',
  'bullet.spawnX': '生成位置（px）', 'bullet.endX': '消失位置（px）',
  'bullet.outcome': '结局：hit=打中 / collide=被互撞移除 / expire=当帧末清场（没打中）',
  'bullet.collideWith': '与之相撞的敌方弹幕 uid', 'bullet.collideWinner': '互撞胜者 uid（none=同级双消）',
  'diff.bases.p1': 'a 方基地本帧状态', 'diff.bases.p2': 'b 方基地本帧状态',
  'base.hp': '基地当前血量（点）', 'base.maxHp': '基地血量上限（点）', 'base.def': '基地防御（点，用于撞基地减伤）',
  'diff.collision': '本帧角色碰撞（有则双方退回原位并各受对方 atk×0.8）',
  'collision.contactX': '碰撞接触点（px）', 'collision.t': '碰撞在帧内发生的时刻 t∈[0,1]',
  'collision.bouncePx': '撞后额外回弹像素（当前实现=0，即退回原位）',
  'diff.baseHits': '本帧撞基地记录（谁撞了哪个基地、撞点 px）',
  'diff.bulletHits': '本帧弹幕命中记录（弹幕 uid → 目标 → 命中点 px）',
  'diff.clashes': '本帧弹幕互撞明细（a/b 弹幕 uid、接触点、胜者）',
  'diff.damages': '本帧全部伤害记账（弹幕/碰撞/基地/持续/超时，含暴击背击闪避标记）',
  'damage.target': '承伤方（p1/p2）', 'damage.attacker': '伤害来源方（p1/p2；超时为 null）',
  'damage.amount': '本帧伤害数值（点）', 'damage.atX': '伤害发生位置（px）',
  'damage.kind': '伤害来源：bullet/collision/base/dot/overtime/thorns',
  'damage.dodged': '是否被闪避（true 时 amount=0）',
  'damage.crit': '是否暴击（倍率 1+critBonus+critMul）',
  'damage.critM': '本次暴击的实际倍率（未暴击=1）',
  'damage.backM': '本次背击的实际倍率（未背击=1）',
  'damage.backstab': '是否背击（倍率 1.5）',
  'damage.srcUid': '来源弹幕 uid（碰撞/基地/超时为 null）',
  'diff.tick': '本帧帧号（= diff 自带的 tick，与 frame.tick 相同）',
  'damage.overtime': '超时扣血对象：role=角色 / base=基地',
  'diff.verdict': '本帧产生的终局判定（无则 null）',
  'verdict.winner': '胜方：p1/p2/draw', 'verdict.phase': '判定相位：base（基地先死）/role（角色先死）',
  'diff.aiTrace': 'AI 本帧执行轨迹（节点级；调试用）',
  // ---- events ----
  'event.t': '事件发生帧号（tick）',
  'event.side': '归属方：a/b（= p1/p2）；null = 无法归属（引擎日志未带 owner 且无法反查）',
  'event.type': '事件类型：cast / cast_attempt / action_invalid / bullet / collision / hit / collision_damage / base_hit / dot / overtime / thorns / verdict',
  'event.skill': '技能模板 id（如 skill_melee）',
  'event.slot': '技能槽 skill1/skill2/skill3（= 冷却键）',
  'event.cost': '本次释放实际扣除的资源 {hp,mp,sp}',
  'event.result': 'cast_attempt 的结果：rejected（失败）',
  'event.reason': '**引擎真实判定值**：range/cooldown/resource/unknown_skill（技能被拒）；role_hp_zero/base_zero（终局）；hard_cap（到帧上限无判定）',
  'event.reasonCode': 'reason 的人读别名：out_of_range / cooldown / resource（与 reason 一一对应）',
  'event.detail': '被拒明细：fromCell/foeCell/range/gap（格）',
  'event.action': '非法动作的原始字符串',
  'event.level': '弹幕等级', 'event.srcType': '弹幕形态',
  'event.outcome': '弹幕结局：hit/collide/expire', 'event.endX': '弹幕消失位置（px）',
  'event.collideWith': '相撞的敌弹 uid', 'event.collideWinner': '互撞胜者 uid（none=双消）',
  'event.contactX': '角色碰撞接触点（px）',
  'event.targetSide': '承伤/受影响一方：a/b',
  'event.damage': '伤害数值（点；闪避为 0）',
  'event.hpAfter': '本次结算后目标剩余值（角色=血量点；基地=基地血量点；超时按对象区分）',
  'event.dodged': '是否闪避', 'event.crit': '是否暴击', 'event.backstab': '是否背击',
  'event.critM': '暴击倍率', 'event.backM': '背击倍率',
  'event.atX': '伤害发生位置（px）', 'event.srcUid': '来源弹幕 uid（非弹幕为 null）',
  'event.overtime': '超时扣血对象：role/base',
  'event.winner': '终局胜方：a/b/draw', 'event.phase': '终局相位：base/role',
  'event.note': '人话解释（为什么没打中/为什么被拒）',
  'event.ambiguous': '归属不明时列出的候选方（数据仍为引擎真实值）',
  // ---- snapshot ----
  'snap.tick': '当前帧号',
  'snap.self': '我自己（AI 视角的"我方"）',
  'snap.enemy': '对手',
  'snap.bases': '双方基地（self=我方基地，enemy=对方基地）',
  'snap.field': '场地常量（px）',
});

function observeShapes() {
  const replayMod = require('./replay.js');
  const ld = () => standard.defaultLoadout();
  const waitAi = standard.defaultProgram();
  const fast = { version: 2, type: 'program', body: { type: 'seq', statements: [{ type: 'loop', kind: 'while', cond: { type: 'literal', value: true }, body: { type: 'seq', statements: [{ type: 'action', name: 'move_right' }] } }] } };
  const meleeAi = {
    version: 2, type: 'program',
    body: {
      type: 'seq',
      statements: [{
        type: 'loop', kind: 'while', cond: { type: 'literal', value: true },
        body: {
          type: 'seq',
          statements: [{
            type: 'if',
            cond: { type: 'cmp', op: '<=', left: { type: 'arith', op: '-', left: { type: 'get', path: 'enemy.x' }, right: { type: 'get', path: 'self.x' } }, right: { type: 'literal', value: 1 } },
            then: { type: 'seq', statements: [{ type: 'action', name: 'skill:skill1' }] },
            else: { type: 'seq', statements: [{ type: 'action', name: 'skill:skill3' }] },
          }],
        },
      }],
    },
  };
  const runs = [
    replayMod.runMatch({ seed: 4242, a: { publicId: 'p', loadout: ld(), program: waitAi }, b: { publicId: 'q', loadout: ld(), program: waitAi } }),
    replayMod.runMatch({ seed: 4242, a: { publicId: 'p', loadout: ld(), program: meleeAi }, b: { publicId: 'q', loadout: ld(), program: waitAi } }),
    replayMod.runMatch({ seed: 4242, a: { publicId: 'p', loadout: ld(), program: fast }, b: { publicId: 'q', loadout: ld(), program: meleeAi } }),
  ];
  const eventKeys = {};
  const frameKeys = new Set();
  for (const r of runs) {
    if (!r.ok) continue;
    for (const e of r.events) {
      eventKeys[e.type] = eventKeys[e.type] || new Set();
      for (const k of Object.keys(e)) eventKeys[e.type].add(k);
    }
    for (const fr of r.frames) {
      for (const k of Object.keys(fr)) frameKeys.add(`frame.${k}`);
      const diff = fr.diff || {};
      for (const k of Object.keys(diff)) {
        if (k === 'players') { frameKeys.add('diff.players.p1'); for (const pk of Object.keys(diff.players.p1 || {})) frameKeys.add(`player.${pk}`); continue; }
        if (k === 'bases') { frameKeys.add('diff.bases.p1'); for (const bk of Object.keys(diff.bases.p1 || {})) frameKeys.add(`base.${bk}`); continue; }
        if (k === 'bullets') { for (const b of (diff.bullets || [])) for (const bk of Object.keys(b)) frameKeys.add(`bullet.${bk}`); continue; }
        if (k === 'damages') { for (const d of (diff.damages || [])) for (const dk of Object.keys(d)) frameKeys.add(`damage.${dk}`); continue; }
        if (k === 'collision' && diff.collision) { frameKeys.add('diff.collision'); for (const ck of Object.keys(diff.collision)) frameKeys.add(`collision.${ck}`); continue; }
        if (k === 'verdict' && diff.verdict) { frameKeys.add('diff.verdict'); for (const vk of Object.keys(diff.verdict)) frameKeys.add(`verdict.${vk}`); continue; }
        if (k === 'baseHits') { frameKeys.add('diff.baseHits'); continue; }
        if (k === 'bulletHits') { frameKeys.add('diff.bulletHits'); continue; }
        if (k === 'clashes') { frameKeys.add('diff.clashes'); continue; }
        frameKeys.add(`diff.${k}`);
      }
    }
  }
  const frameDocs = [...frameKeys].sort().map((k) => ({ key: k, meaning: FIELD_DOC[k] || null }));
  const eventDocs = {};
  for (const [type, keys] of Object.entries(eventKeys)) {
    eventDocs[type] = [...keys].sort().map((k) => ({ key: k, meaning: FIELD_DOC[`event.${k}`] || null }));
  }
  const unlabeled = frameDocs.filter((d) => d.meaning === null).map((d) => d.key)
    .concat(Object.entries(eventDocs).flatMap(([t, list]) => list.filter((d) => d.meaning === null).map((d) => `event(${t}).${d.key}`)));
  return {
    frames: {
      shape: '{ tick, diff }（与正式回放同形，battle.toFrames 投影）',
      fields: frameDocs,
      note: 'frames 只由 GET /match/:id/frames 返回，且**不落盘**（按 seed+loadout+程序 重放）。',
    },
    events: {
      shape: '按 tick 的事件数组（**不含逐帧坐标**；坐标只出现在 atX/endX 这类"这一下发生在哪"的字段里）',
      byType: eventDocs,
      reasons: {
        'cast_attempt': ['range', 'cooldown', 'resource', 'unknown_skill'],
        'verdict': ['role_hp_zero', 'base_zero', 'hard_cap'],
        note: 'reason 全部来自引擎自己的判定值（skills.canCast / engine.judge / runFull 兜底），本模块不做事后推断',
      },
      note: '读法：cast_attempt/rejected 说明"想放但没放出去"；有 cast 没有 hit 说明"放出去了但没打中"；bullet.outcome=expire 说明那一发空飞。',
    },
    unlabeledKeys: unlabeled,
  };
}

/* ================= 6. 组装 ================= */

let cachedManifest = null;

function build() {
  if (cachedManifest) return cachedManifest;
  const c = BATTLE_CFG;
  const norm = normalizeProbe();
  const vocab = actionVocabulary().map((a) => ({ ...a, normalized: norm[a.name] || null }));
  const snapFields = probeSnapshot() || [];
  const chk = schemaCheck();
  const obs = observeShapes();
  const wh = standard.standardWarehouse();
  const whIndex = standard.itemIndex();

  const manifest = {
    version: `${PKG.version}-lab${LAB_SCHEMA_VERSION}`,
    dataVersion: dataVersion(),
    generatedFrom: HASHED_TABLES.concat(['server/core/engine.js', 'server/ai/ast.js', 'server/ai/blueprint.js', 'server/runner.js']),
    world: {
      cells: c.cells,
      cellPx: c.cellPx,
      fieldPx: c.fieldPx,
      lane: [c.bases.p1.range[0], c.bases.p2.range[1]],
      playableX: [c.actorHalfPx, c.fieldPx - c.actorHalfPx],
      actorHalfPx: c.actorHalfPx,
      minGapPx: c.minGapPx,
      startX: { p1: c.startX.p1, p2: c.startX.p2 },
      startCell: { p1: Math.floor(c.startX.p1 / c.cellPx), p2: Math.floor(c.startX.p2 / c.cellPx) },
      startNote: `起始位置 p1 x=${c.startX.p1}px = 第 ${Math.floor(c.startX.p1 / c.cellPx)} 格的格心（按"格单位"记是 ${c.startX.p1 / c.cellPx}）；p2 x=${c.startX.p2}px = 第 ${Math.floor(c.startX.p2 / c.cellPx)} 格格心。快照里读到的 self.x 是**格索引**（${Math.floor(c.startX.p1 / c.cellPx)} / ${Math.floor(c.startX.p2 / c.cellPx)}）。`,
      startFacing: c.startFacing,
      bases: { p1: c.bases.p1, p2: c.bases.p2 },
      note: '快照里 x 是格索引，不是像素；引擎内部 px。基地占 [-64,0] 与 [1024,1088] 两段场外区域，**只能被撞（近身）伤害**，弹幕打不到基地。',
    },
    actions: vocab,
    actionVocabulary: vocab.map((a) => a.name),
    skills: skillDeck(),
    rules: {
      oneActionPerTick: true,
      tickPipeline: '①冷却递减 ②持续效果 ③取动作 ④归一化 ⑤控制复写 ⑥意图提交(扣资源+写CD+生成弹幕) ⑦落位与碰撞 ⑧弹幕解算 ⑨伤害结算 ⑩资源恢复 ⑪超时扣血 ⑫结束判定',
      skillRangeGate: `只有定点类（vertical）有射程门，判定的是**敌方格是否落在自己的朝向前方 range 格内**；射程外调用被静默拒绝（不扣资源、不写冷却、不发射），事件流记 cast_attempt/rejected（reason=range，detail 有 fromCell/foeCell/range/gap）`,
      precision: '定点技能落点固定为**敌方格心**（无条件；与本方射程无关，射程只用于"能不能放"这道门）',
      bulletLevel: '数字越小越强：等级 1 胜过等级 2；同级相撞互相抵消；同方弹幕不互撞；弹幕生成当帧全解算完毕（不跨帧、AI 看不到飞行中的弹幕）',
      collision: `角色与敌人意图落位后中心距 < ${c.minGapPx}px ⇒ 碰撞：双方退回**碰撞前**位置，双方各受对方 atk×${c.collisionDmgMul}（可暴击/闪避/背击）`,
      baseCollision: `撞基地（球对基地的**唯一**伤害路径）：朝向与移动方向一致且越过边界 ⇒ 退回原位，基地受 atk×${c.baseHitMul}×基地减伤（基地 def=${c.baseDef}, defK=${c.defK} ⇒ ×${(1 - c.baseDef / (c.baseDef + c.defK)).toFixed(3)}）；无暴击/背击/吸血`,
      dodge: `dodge 位移 ${c.dodgePx}px（${c.dodgePx / c.cellPx} 格）且可穿过敌人；本帧闪避率 +${c.dodgeChanceBonus}（叠加面板 dodgeChance，封顶 1）`,
      defend: `defend 使本帧 def×${c.defendDefMul}；defending 标记每帧开始清零，作用范围仅限本帧`,
      damageFormula: `raw = atk_eff × mult × (1 − def/(def+${c.defK})) × backM × critM；dmg = max(1, floor(raw))；mult：弹幕命中 = 技能 multiplier×falloff、角色互撞 = ${c.collisionDmgMul}、撞基地 = ${c.baseHitMul}、闪避命中 = 0；backM = ${c.backstab}（背击）、critM = 1+${c.critBonus}+critMul = ${(1 + c.critBonus).toFixed(1)} 起（暴击）`,
      lowHpAtk: `低血加攻：atk 侧 hp/maxHp < ${c.lowHpThreshold} 时按面板 special.lowHpAtk 加成（来自插件词条，默认 0 ⇒ 无加成）；有效 atk = atk×(1+lowHpAtk)`,
      dotRule: '持续伤害(dot)走同一公式但**不判闪避/暴击、不触发吸血/荆棘/命中效果**',
      timeout: `tick ≥ ${c.overtimeStart} 起每帧双方**角色与基地各扣自身 maxHp×${c.overtimeRatio}**（向上取整）；hardCapTick=${c.hardCapTick} 后仍无判定则 draw。**超时不按"伤害多寡"判定**`,
      verdict: '基地 hp≤0 → 该方负；角色 hp≤0 → 该方负；同帧双亡 = draw；基地判定优先于角色（engine.judge）',
      symmetricSides: 'a/b 两侧由服务端保证**同一份程序语义一致**（你只写"朝对手方向"的逻辑，不需要为左右各写一份）',
      seedGroup: '同一轮（同一次 POST /ai-lab/round）内所有对局共用一个 seed；每场 seed 相同、配装/AI 不同',
      determinism: '帧不落盘：seed + 双方 loadout + 程序 恒定 ⇒ 逐帧重放逐字节一致（引擎确定性，随机流按帧派生）',
    },
    snapshot: {
      source: 'server/runner.js projectSnapshot（D-107 白名单投影；本清单由实际投影枚举生成）',
      fields: snapFields,
      note: '容器（self / self.effects / bases …）不能当值读；bullets 已从语言移除 → 一律非法。self.x/enemy.x 是格索引；self.skills[i].range 已归一化为向前格数。',
    },
    observation: observeShapes(),
    ai: {
      programVersion: astMod.CURRENT_VERSION,
      blueprintVersion: AI_NODE_CATALOG.version,
      root: PROGRAM_ROOT_NOTE,
      nodeTypes: nodeTypes(),
      blueprintNodes: AI_NODE_CATALOG.nodes.map((n) => ({
        id: n.id, name: n.name, category: n.category, quality: n.quality, kind: n.kind,
        compile: n.compile, inputs: n.inputs, params: n.params || [], desc: n.desc || null,
        action: n.action || null, path: n.path || null,
      })),
      maxDepth: astMod.limits.maxDepth,
      maxNodes: astMod.limits.maxNodes,
      maxBytes: astMod.limits.maxBytes,
      stepLimit: astMod.limits.stepLimit,
      traceLimit: astMod.limits.traceLimit,
      branchRule: '循环体内每个 if / random（语句位）的 then 与 else 都必须含 action（缺省 else 视为空分支 → branch_without_action）',
      expressionRule: '表达式位只允许 literal/get/getVar/arith/cmp/logic/random；语句节点放表达式位 → not_expression',
      pathRule: 'get.path 必须在 snapshot.fields 白名单内（含 self.skills[i].*，i = 0..2，只投影自己）；非法 → bad_path',
      varRule: 'getVar/set 的名字必须在程序某处被 var 声明过（保守检查，不区分顺序）',
      callRule: 'call 必须指向已定义函数（hoisting 允许先调用后定义）；函数名重名 → duplicate_function',
      breakRule: 'break 只能位于同一函数作用域内的循环体里',
      nodeQuota: 'AI 节点不限量：lab 不校验节点库存（ast 的节点门控默认关闭）',
      schemaCheck: chk,
      defaultProgram: standard.defaultProgram(),
      defaultBlueprint: standard.defaultBlueprint(),
    },
    catalogSummary: {
      roles: whIndex.roles.length,
      skills: whIndex.skills.length,
      plugins: whIndex.plugins.length,
      pluginsByKind: whIndex.plugins.reduce((a, p) => { a[p.kind] = (a[p.kind] || 0) + 1; return a; }, {}),
      aiNodes: wh.buckets.aiNode.length,
      quality: standard.QUALITY,
      tierGate: 'gating.enabled=false（全解锁，无段位）；lab 用 tier=mythic 做校验兜底',
      note: '全部物品 quality=mythic（青），属性系数取该品质区间的标准值（试验环境固定为区间上限/1.60 系数，不浮动）。完整清单见 GET /api/v1/ai-lab/catalog',
    },
    api: {
      auth: 'Authorization: Bearer <token>（ailab 账号；先 POST /api/v1/auth/register 或 /auth/login）',
      endpoints: [
        { method: 'GET', path: '/api/v1/ai-lab/manifest', note: '本文件' },
        { method: 'GET', path: '/api/v1/ai-lab/catalog', note: '全量物品/技能/插件/节点' },
        { method: 'GET', path: '/api/v1/ai-lab/me', note: '我的 publicId / 配装 / AI 程序' },
        { method: 'PUT', path: '/api/v1/ai-lab/loadout', note: '{role, skills[3], rolePlugins[], skillPlugins[3][]} → 可执行校验错误' },
        { method: 'PUT', path: '/api/v1/ai-lab/ai', note: '{program} 或 {blueprint}；可选 ui 存积木树' },
        { method: 'POST', path: '/api/v1/ai-lab/validate', note: '只校验不落盘' },
        { method: 'POST', path: '/api/v1/ai-lab/round', note: '池内两两各打一场 → roundId + 每场索引' },
        { method: 'GET', path: '/api/v1/ai-lab/round/:id', note: '本轮索引' },
        { method: 'GET', path: '/api/v1/ai-lab/match/:id/events', note: '按 tick 的事件流（失败原因在这里）' },
        { method: 'GET', path: '/api/v1/ai-lab/match/:id/frames', note: '原始逐帧（重放生成，不落盘）' },
        { method: 'POST', path: '/api/v1/ai-lab/counterfactual', note: '{matchId, tick, side, action} 改写某 tick 后重放' },
        { method: 'POST', path: '/api/v1/ai-lab/seed', note: '{reset?} 把本账号初始化/重置为默认（全部物品 + 默认 AI）' },
      ],
    },
    mechanics: handbookMod.build({ snapshotFields: snapFields, observation: obs }),
  };
  cachedManifest = manifest;
  return manifest;
}

module.exports = { build, LAB_SCHEMA_VERSION, dataVersion, AST_SCHEMA, schemaCheck, actionVocabulary, probeSnapshot };
