'use strict';
/* server/ai/dsl.js —— 战斗 AI 的 JS 构造器 DSL（面向"只会写 JS"的模型，离线可用）
 * 契约来源：server/ai/ast.js（结构白名单 + 合法性规则 D-101 + 快照路径白名单 B26）、
 *          server/ai/runtime.js（执行语义：每 tick 取第一个 action 后挂起，根 body 隐式主循环 D-100）、
 *          server/data/ai-nodes.json（节点清单）。构造风格对齐 server/ranked.js 的 aiLit/aiGet/aiIf。
 *
 * 目标：写程序的人**只写 JS 概念**（前进/后退/放技能/血少防御），
 *      不需要知道 JSON schema、节点 id（seq/if/loop/arith…）、也不需要知道快照路径字符串
 *      （self.hp / enemy.x / self.skills[0].range …）——它们全部在本文件内部写死。
 *
 * 三条硬规则已内建（否则 ast.checkLegality 会拒）：
 *   ① 根 body 必须是 seq —— program() 负责包装；
 *   ② **循环体内每个 if/random 的 then/else 都必须含 action** —— if_() 缺省 else 自动补 act.wait，
 *      空语句块也自动补 act.wait（空块不可能被校验器当成"分支缺少动作"）；
 *   ③ 表达式位只能放 literal/get/getVar/arith/cmp/logic/random —— 条件一律走 cond.*，不手写路径字符串。
 *
 * 复用安全：所有构造器都**深拷贝**传入节点（JSON 数据面无引用语义），所以把同一个节点变量
 *      放进两处也不会触发 ast 的 ai_cycle（对象自引用）检测。`act.turn/defend/wait` 是 getter，
 *      每次取值都返回全新节点，故 `seq([act.wait, act.wait])` 合法。
 *
 * 只用 base 节点集合（seq/literal/get/arith/cmp/action + if/loop/logic），任意段位门控下都可校验通过。
 */

/* ---------- 内部工具 ---------- */
const EXPR_TYPES = new Set(['literal', 'get', 'getVar', 'arith', 'cmp', 'logic', 'random']); // 与 ast.js EXPR_TYPES 同集
const CMP_FLIP = { '<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': '!=', '!=': '==' };
const CMP_OPS = new Set(['<', '<=', '>', '>=', '==', '!=']);

// 快照读路径（**内部**；对外不导出。字段清单 = runner.projectSnapshot 投影，白名单 = ast.isAllowedSnapshotPath）
const P = Object.freeze({
  selfHp: 'self.hp',
  selfMaxHp: 'self.maxHp',
  selfMp: 'self.mp',
  selfSp: 'self.sp',
  selfFacing: 'self.facing',
  selfX: 'self.x',
  enemyHp: 'enemy.hp',
  enemyMaxHp: 'enemy.maxHp',
  enemyX: 'enemy.x',
});
const skillPath = (slot, field) => `self.skills[${slot - 1}].${field}`; // 槽 1..3 ↔ 数组下标 0..2

function fail(msg) { throw new TypeError(msg); }

function describe(x) {
  if (x === null) return 'null';
  if (x === undefined) return 'undefined';
  if (typeof x === 'string') return `字符串 ${JSON.stringify(x)}`;
  if (typeof x === 'number' || typeof x === 'boolean') return `${typeof x} ${JSON.stringify(x)}`;
  if (Array.isArray(x)) return `数组（${x.length} 项）`;
  if (typeof x === 'object') return typeof x.type === 'string' ? `节点 ${x.type}` : '对象（不是节点）';
  return typeof x;
}

function isNode(v) { return !!v && typeof v === 'object' && typeof v.type === 'string'; }
function clone(node) { return node === undefined || node === null ? node : JSON.parse(JSON.stringify(node)); }

// 语句位：节点 / 节点数组 → 克隆后的数组（不做类型推导，见 asBody）
function asNodes(x, what) {
  if (x === undefined || x === null) return [];
  const list = Array.isArray(x) ? x : [x];
  return list.map((n, i) => {
    if (!isNode(n)) {
      fail(`${what} 的第 ${i + 1} 项必须是节点（act.* / if_ / loop / skill 的产物），当前是 ${describe(n)}`);
    }
    return clone(n);
  });
}

// 语句位 → seq（空块补 wait：保证"分支/循环体含 action"恒成立）
function asBody(x, what) {
  if (isNode(x) && x.type === 'seq') return clone(x);
  const list = asNodes(x, what || 'body');
  return { type: 'seq', statements: list.length ? list : [actionNode('wait')] };
}

// 表达式位：必须是表达式节点（与 ast 一致；放语句节点会被运行层静默当 0）
function asExpr(x, what) {
  if (isNode(x) && EXPR_TYPES.has(x.type)) return clone(x);
  if (x && typeof x === 'object' && !isNode(x)) {
    fail(`${what} 收到的是构建器对象（如 gap()），请接一个比较方法：gap().lte(3) / gap().absLte(2)`);
  }
  fail(`${what} 必须是条件表达式（cond.hpOf / cond.facingFoe / cond.gap().lte(3) / and(a,b) / not(a)），当前是 ${describe(x)}`);
}

function lit(value) { return { type: 'literal', value }; }
function actionNode(name) { return { type: 'action', name }; }
function getNode(path) { return { type: 'get', path }; }
function cmpNode(op, left, right) {
  if (!CMP_OPS.has(op)) fail(`比较运算符只能是 ${[...CMP_OPS].join(' / ')}，当前 ${describe(op)}`);
  return { type: 'cmp', op, left, right };
}

function slotOf(slot) {
  const n = typeof slot === 'string' && /^skill[1-3]$/.test(slot) ? Number(slot.slice(5)) : slot;
  if (!Number.isInteger(n) || n < 1 || n > 3) fail(`技能槽只能是 1 / 2 / 3（对应 skill1..skill3），当前 ${describe(slot)}`);
  return n;
}

function whoOf(who) {
  if (who === 'self' || who === 'me') return 'self';
  if (who === 'foe' || who === 'enemy') return 'enemy';
  fail(`血量对象只能是 'self' 或 'foe'，当前 ${describe(who)}`);
}

function fracOf(x) {
  let v = x;
  if (typeof v === 'string' && v.trim().endsWith('%')) v = Number(v.trim().slice(0, -1)) / 100;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1) {
    fail(`血量百分比必须落在 (0, 1]（如 0.2 / 0.5 / 0.8，也接受 '20%'），当前 ${describe(x)}`);
  }
  return v;
}

// 阈值参数：数字 → literal；节点 → 原样（用于"用自己技能射程当阈值"这类组合）
function numOrExpr(x, what) {
  if (typeof x === 'number' && Number.isFinite(x)) return lit(x);
  if (isNode(x)) return asExpr(x, what);
  if (x && typeof x === 'object' && !isNode(x)) {
    fail(`${what} 收到的是构建器对象，请接 .lte(n) / .gte(n) / .absLte(n) 后再用`);
  }
  fail(`${what} 需要数字（格数）或条件表达式，当前是 ${describe(x)}`);
}

/* ---------- 概念：敌我横向差（正 = 敌在右，负 = 敌在左/身后） ----------
 * 快照 x 是**格序号**（D-174）；引擎对 p2 做世界镜像，所以每个 AI 都在自己视角里
 * "面朝 +1（右）＝ 面朝对手"，facing=1 即面向敌人。 */
function gapExpr() {
  return { type: 'arith', op: '-', left: getNode(P.enemyX), right: getNode(P.selfX) };
}

// gap() 构建器：不直接当值用，必须接 .lte/.gte/.lt/.gt/.absLte/.absGte 得到一个条件节点
function gap() {
  return {
    expr: () => gapExpr(), // 进阶：可作为表达式节点参与 and/or
    lt(x) { return cmpNode('<', gapExpr(), numOrExpr(x, 'gap().lt')); },
    lte(x) { return cmpNode('<=', gapExpr(), numOrExpr(x, 'gap().lte')); },
    gt(x) { return cmpNode('>', gapExpr(), numOrExpr(x, 'gap().gt')); },
    gte(x) { return cmpNode('>=', gapExpr(), numOrExpr(x, 'gap().gte')); },
    // 绝对间距 = |gap|；语言没有 abs：|gap| ≤ x ⇔ 且(gap ≤ x, gap ≥ −x)；|gap| ≥ x ⇔ 或(gap ≥ x, gap ≤ −x)
    // 2026-11-21 修正：原实现对 absLte 误用了 or，实际语义是 |gap| ≥ x（恒真），已改为 and。
    absLte(x) {
      const n = numOrExpr(x, 'gap().absLte');
      return andNode(cmpNode('<=', gapExpr(), clone(n)), cmpNode('>=', gapExpr(), lit(-valueOf(n))));
    },
    absGte(x) {
      const n = numOrExpr(x, 'gap().absGte');
      return orNode(cmpNode('>=', gapExpr(), clone(n)), cmpNode('<=', gapExpr(), lit(-valueOf(n))));
    },
  };
}

// 仅用于 absLte/absGte 的取反阈值（只支持数字字面量阈值）
function valueOf(node) {
  if (node && node.type === 'literal' && typeof node.value === 'number') return node.value;
  fail('gap().absLte/absGte 的阈值需要是数字（如 2 / 2.5），不能用表达式');
}

/* ---------- 条件组合 ---------- */
function andNode() {
  // 2026-11-21 修：原实现只接受两个参数，第三个起被静默丢弃（导致 canCast 门失效）。
  // 现在接受任意个，按左结合折叠；单参数原样返回。
  var args = Array.prototype.slice.call(arguments);
  if (!args.length) fail('and() 至少需要 1 个条件');
  var acc = asExpr(args[0], 'and() 的第 1 个参数');
  for (var i = 1; i < args.length; i++) {
    acc = { type: 'logic', op: 'and', left: acc, right: asExpr(args[i], 'and() 的第 ' + (i + 1) + ' 个参数') };
  }
  return acc;
}
function orNode() {
  var args = Array.prototype.slice.call(arguments);
  if (!args.length) fail('or() 至少需要 1 个条件');
  var acc = asExpr(args[0], 'or() 的第 1 个参数');
  for (var i = 1; i < args.length; i++) {
    acc = { type: 'logic', op: 'or', left: acc, right: asExpr(args[i], 'or() 的第 ' + (i + 1) + ' 个参数') };
  }
  return acc;
}

// not：语言里没有 not 节点（logic.op 只有 and/or）→ 按德摩根 / 比较取反展开
function notNode(x) {
  const n = asExpr(x, 'not() 的参数');
  if (n.type === 'cmp') return { type: 'cmp', op: CMP_FLIP[n.op], left: n.left, right: n.right };
  if (n.type === 'logic') {
    const flipped = n.op === 'and' ? 'or' : 'and';
    return { type: 'logic', op: flipped, left: notNode(n.left), right: notNode(n.right) };
  }
  if (n.type === 'literal') return lit(!n.value);
  fail(`not() 只能取反比较/逻辑/字面量条件（语言无 not 节点，按德摩根展开）；${n.type} 请直接写反向条件，例如用 gap().gte(3) 代替 not(gap().lt(3))`);
}

/* ---------- 结构构造器 ---------- */
function seq(list) {
  const nodes = asNodes(list, 'seq()');
  return { type: 'seq', statements: nodes.length ? nodes : [actionNode('wait')] };
}

function program(body) {
  return { type: 'program', version: 2, body: asBody(body, 'program() 的 body') };
}

// if_：缺省 else 自动补 wait()（循环体内分支必须含 action）；then 为空同样补 wait()
function if_(condNode, thenNodes, elseNodes) {
  return {
    type: 'if',
    cond: asExpr(condNode, 'if_() 的第一个参数（条件）'),
    then: asBody(thenNodes === undefined ? [actionNode('wait')] : thenNodes, 'if_ 的 then'),
    else: asBody(elseNodes === undefined ? [actionNode('wait')] : elseNodes, 'if_ 的 else'),
  };
}

// 无限循环（隐式主循环之上再显式一层，便于"每 tick 只跑一轮"的写法）
function loop(body) {
  return { type: 'loop', kind: 'while', cond: lit(true), body: asBody(body, 'loop() 的 body') };
}

// 固定次数循环（每轮仍只产出一个 action/tick）
function loopN(n, body) {
  if (!Number.isInteger(n) || n < 1) fail(`loopN 的次数必须是 ≥1 的整数，当前 ${describe(n)}`);
  return { type: 'loop', kind: 'count', times: lit(n), body: asBody(body, 'loopN() 的 body') };
}

// 直到条件成立才停 → while(!cond)
function loopUntil(condNode, body) {
  return { type: 'loop', kind: 'while', cond: notNode(condNode), body: asBody(body, 'loopUntil() 的 body') };
}

// break：只能在循环体内（ast: break_outside_loop）
function break_() {
  return { type: 'break' };
}

/* ---------- 行动（动作名 = 引擎词汇表 ai-nodes.json actions） ---------- */
// 动态方向：closer = 朝敌，away = 背敌 → 用 gap 符号在运行期选左/右
function towardNode(kind, dirName) {
  const thenDir = dirName === 'closer' ? 'right' : 'left'; // gap>0 = 敌在右
  const elseDir = dirName === 'closer' ? 'left' : 'right';
  return {
    type: 'if',
    cond: cmpNode('>', gapExpr(), lit(0)),
    then: { type: 'seq', statements: [actionNode(`${kind}_${thenDir}`)] },
    else: { type: 'seq', statements: [actionNode(`${kind}_${elseDir}`)] },
  };
}

const act = {
  // move：'left'/'right' 绝对方向；'closer'/'away' 相对敌人
  move(dirName) {
    if (dirName === 'closer' || dirName === 'away') return towardNode('move', dirName);
    if (dirName !== 'left' && dirName !== 'right') {
      fail(`act.move 只接受 'left' | 'right' | 'closer' | 'away'，当前 ${describe(dirName)}`);
    }
    return actionNode(`move_${dirName}`);
  },
  // dodge：1 格闪避 +20% 闪避率（移动 2 格）
  dodge(dirName) {
    if (dirName === 'closer' || dirName === 'away') return towardNode('dodge', dirName);
    if (dirName !== 'left' && dirName !== 'right') {
      fail(`act.dodge 只接受 'closer' | 'away' | 'left' | 'right'，当前 ${describe(dirName)}`);
    }
    return actionNode(`dodge_${dirName}`);
  },
  skill(slot) { return actionNode(`skill:skill${slotOf(slot)}`); }, // 只放，不判射程/资源
  get turn() { return actionNode('turn'); },   // 原地转向（只翻朝向）
  get defend() { return actionNode('defend'); }, // 本 tick 防御（def×1.6）
  get wait() { return actionNode('wait'); },
};

/* ---------- 技能 E 型块（默认 AI 的语义） ----------
 * if (能放：CD 已好 且 资源够) {
 *    if (射程内：gap ≤ 自己该槽射程) 放技能
 *    else 射程外分支（默认 wait）
 * } else 无法释放分支（默认 wait）
 */
function skill(slot, opts) {
  const o = opts || {};
  const n = slotOf(slot);
  const inRange = cmpNode('<=', gapExpr(), getNode(skillPath(n, 'range')));
  const fire = { type: 'seq', statements: [actionNode(`skill:skill${n}`)] };
  const outOfRange = asBody(o.outOfRange === undefined ? [actionNode('wait')] : o.outOfRange, 'skill() 的 outOfRange');
  const cannotCast = asBody(o.cannotCast === undefined ? [actionNode('wait')] : o.cannotCast, 'skill() 的 cannotCast');
  return {
    type: 'if',
    cond: canCastCond(n),
    then: { type: 'if', cond: inRange, then: fire, else: outOfRange },
    else: cannotCast,
  };
}

// 能放 = ready && mp≥costMp && sp≥costSp && hp>costHp（与 runner/ranked 默认 AI 同一表达式；vertical 的射程门另由引擎判定）
function canCastCond(slot) {
  const n = slotOf(slot);
  const ready = cmpNode('==', getNode(skillPath(n, 'ready')), lit(true));
  const mp = cmpNode('>=', getNode(P.selfMp), getNode(skillPath(n, 'costMp')));
  const sp = cmpNode('>=', getNode(P.selfSp), getNode(skillPath(n, 'costSp')));
  const hp = cmpNode('>', getNode(P.selfHp), getNode(skillPath(n, 'costHp')));
  return andNode(andNode(andNode(ready, mp), sp), hp);
}

/* ---------- 条件（语法糖，语义贴游戏概念） ---------- */
const cond = {
  // 血量百分比：hp{op}maxHp×frac（语言无浮点比较，不能先除：arith '/' 会取整成 0）
  hpOf(who, op, frac) {
    const side = whoOf(who);
    // 读血量是段位能力（蓝段起）→ 用专门节点类型，段位门控才能识别；不再直接 get(self.hp)
    const hpNode = { type: side === 'self' ? 'hp_self' : 'hp_foe' };
    const maxPath = side === 'self' ? P.selfMaxHp : P.enemyMaxHp;
    if (!CMP_OPS.has(op)) fail(`hpOf 的比较运算符只能是 ${[...CMP_OPS].join(' / ')}，当前 ${describe(op)}`);
    return cmpNode(op, hpNode, { type: 'arith', op: '*', left: getNode(maxPath), right: lit(fracOf(frac)) });
  },
  facingFoe() { return cmpNode('==', getNode(P.selfFacing), lit(1)); },
  facingAway() { return cmpNode('==', getNode(P.selfFacing), lit(-1)); },
  gap,
  skillReady(slot) { return cmpNode('==', getNode(skillPath(slotOf(slot), 'ready')), lit(true)); },
  canCast(slot) { return canCastCond(slot); },
  // 概率（表达式位 random：只取 prob 求布尔，不产生分支）
  random(p) {
    const v = fracOf(p);
    return { type: 'random', prob: lit(v) };
  },
};

/* ---------- 机制卡用的签名表（tools/ai-spec.mjs 直接读这里，避免文档与代码漂移） ---------- */
const spec = [
  ['program(body)', "包成 {type:'program',version:2,body:seq}；根 body 必须是 seq"],
  ['seq([...])', '语句块（顺序执行；每 tick 只跑到第一个 action 就挂起）'],
  ['loop(body)', '无限循环 while(true)'],
  ['loopN(n, body)', '固定次数循环（n ≥ 1 整数）'],
  ['loopUntil(cond, body)', '直到 cond 成立 → while(not(cond))'],
  ['break_()', '跳出所在循环（只能在循环体内）'],
  ["if_(cond, then[, else])", '缺省 else 自动补 wait()；分支必须含 action'],
  ["act.move('left'|'right'|'closer'|'away')", "closer/away = 朝敌/背敌（1 格）"],
  ['act.dodge(...)', "同上四方向之一；2 格 + 本 tick 闪避率 +20%"],
  ['act.turn / act.defend / act.wait', '转向 / 防御（def×1.6） / 空过'],
  ['act.skill(1|2|3)', "仅发出 skill:skillN（射程/资源全不判）"],
  ['skill(slot, {cannotCast, outOfRange})', 'E 型块：能放→(射程内→放 / 否则 outOfRange)… 否则 cannotCast'],
  ["cond.hpOf('self'|'foe', op, 0.2|0.5|0.8)", "'<' '<=' '>' '>=' '==' '!='；也接受 '20%'"],
  ['cond.facingFoe() / facingAway()', 'facing=1 面向敌人 / -1 背对'],
  ['cond.gap()', '敌我在右为正的格差；接 .lte/.gte/.lt/.gt/.absLte/.absGte(n)'],
  ['cond.skillReady(slot) / canCast(slot)', 'CD 已好 / 再加资源（hp/mp/sp）足够'],
  ['cond.random(0.25|0.5|0.75)', '概率为真（表达式位）'],
  ['and(a,b) / or(a,b) / not(a)', 'not 按比较取反 + 德摩根展开'],
];

module.exports = {
  program, seq, loop, loopN, loopUntil, break_: break_, if_,
  act, skill, cond,
  and: andNode, or: orNode, not: notNode,
  // 兼容别名：把 cond 里的构造器也挂到顶层，两种写法都认
  hpOf: cond.hpOf, facingFoe: cond.facingFoe, facingAway: cond.facingAway,
  gap, skillReady: cond.skillReady, canCast: cond.canCast, random: cond.random,
  spec,
};
