/* =====================================================================
   ai-model.js —— AI 编辑器（#/ai）的积木模型 / 编译器 / 校验器
   ---------------------------------------------------------------------
   设计（用户 2026-11-17 拍板）：
     · 积木 = **Scratch 形态**：语句块（带凹槽凸起）/ C 形块（内部开口槽）/
       椭圆报告块（条件）。叶子节点表由本文件持有（不与服务端蓝图目录耦合）。
     · 编译目标 = **旧 AST 程序** `{type:'program', version:2, body}`：
       本文件把树**直接编译成程序对象**（不再走 blueprint），
       然后交给服务端 `POST /api/v1/me/ai/validate` / `POST /api/v1/me/ai`。
     · 服务端校验错误里的 `path` 是 AST 路径（body.s[0].then …）→ 本文件在编译期
       维护 `map[astPath] = 节点 id`，把错误**回映射**到用户在 UI 里放的那个积木块。
     · 结构类节点（标记 / 跳转到标记）在编译期做**状态机重写**（服务端 AST 没有 goto）：
       把"包含标记的逻辑块"切成若干段，用记忆变量存程序计数器（PC），
       段口径为 `如果 PC==n 则 <段内容> 否则 <下一段>`，段尾写 PC=n+1（末段写 0）；
       「跳转到标记 J」编译成 `set PC = J 段号`，其后同段的语句用 `如果 PC==本段` 兜住。
       没有标记/跳转的逻辑块**完全不做重写**（保持原样）。
     · **语义保真**（2026-11-21 用户拍板；反编译侧的铁律）：
       ① 认得出的结构 → 可编辑积木（血量百分比同时认 `hp ≤ maxHp×k` 与 `hp ≤ hp/maxHp` 两种形状；
          距离比较保留 < / <= / > / >= 四种，绝不把严格不等归一成非严格）；
       ② 认不出的结构 → 「原始条件 / 原始语句」只读节点：AST 子树原样存进 node.raw，
          编译时原样写回；界面不可编辑，删除 = 整棵子树一起删，**绝不改写**；
       ③ 每条语句都要过一遍「编译回来逐字节比对」(见 fromProgram 的 stmtFidelity)，
          对不上就自动降级成原始节点 ⇒ "打开 → 保存"永不悄悄改语义，也不再产出占位条件。
   ---------------------------------------------------------------------
   服务端硬约束（照抄 ast.js / runtime.js，必须遵守，否则程序校验不过）：
     · 根 body 必须是 seq（隐式主循环）；
     · 循环体内每个 if（语句位 random 同规则）的 then 与 else **各自**至少含一个 action；
     · 循环体必须至少含一个 action；break 只能出现在循环体内；
     · 表达式位只能放 literal/get/getVar/arith/cmp/logic/random；
     · get.path 必须在快照白名单内（self.facing / self.skills[i].cost* / ready 都在）；
     · getVar/set 用到的名字必须在程序某处被 var 声明（**保守**检查，不看作用域与顺序）。
   ===================================================================== */
'use strict';

var AiModel = (function () {

/* ============================================================ 1. 词汇表 */

/* 移动/闪避的五个方向（用户设计：向左 / 向右 / 靠近对方 / 远离对方 / 转身） */
var DIRS = [
  { v: 'left', s: '向左' },
  { v: 'right', s: '向右' },
  { v: 'toward', s: '靠近对方' },
  { v: 'away', s: '远离对方' },
  { v: 'turn', s: '转身' }
];
/* 方向 → 引擎动作名（ai-nodes.json actions.fixed 白名单内） */
var MOVE_ACT = { left: 'move_left', right: 'move_right', toward: 'move_right', away: 'move_left', turn: 'turn' };
/* 闪避没有绝对方向的独立动作：靠近=朝对手闪避、远离=向后闪避，转向退化成转身 */
var DODGE_ACT = { left: 'dodge_left', right: 'dodge_right', toward: 'dodge_right', away: 'dodge_left', turn: 'turn' };

var ROMAN = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ'];
var LABELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
var HP_THRESHOLDS = [20, 50, 80];
var RANDOM_PCTS = [25, 50, 75];

/* 节点类型表：kind = stmt（语句）/ cond（条件）/ special（内部条件，不进调色板） */
var TYPES = {
  /* ---------------- 一 基础 ---------------- */
  move: { name: '移动', kind: 'stmt', params: [{ k: 'dir', label: '方向', list: DIRS, def: 'toward' }] },
  defend: { name: '防御', kind: 'stmt' },
  wait: { name: '等待', kind: 'stmt' },
  dodge: { name: '闪避', kind: 'stmt', params: [{ k: 'dir', label: '方向', list: DIRS, def: 'away' }] },
  /* 释放技能 = **E 型块**（一条脊柱上开两个开口槽）：两个槽都是可嵌套逻辑块，空槽按「等待」编译。
     槽的**上下顺序 = 实际判断顺序**（用户 2026-11-17 拍板）：
       槽 A「无法释放时」  ← 先判能不能放（CD + 法力 + 体力 + 血量）
       槽 B「对方不在射程内时」← 能放但够不着
     编译：if(技能可用){ if(敌人在射程内){放技能} else {槽B} } else {槽A} */
  skill: {
    name: '释放技能', kind: 'stmt',
    params: [
      { k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 },
      /* 'get' = ready 当布尔（本编辑器口径）；'cmp' = ready == true（DSL skill()/canCast 口径） */
      { k: 'rf', hidden: true, def: 'get' }
    ],
    slots: ['fail', 'out'],
    slotNames: { fail: '无法释放时', out: '对方不在射程内时' }
  },
  /* 内部语句：直接释放（旧格式/反编译保真用，不进调色板） */
  fire: {
    name: '强制释放', kind: 'stmt', hidden: true,
    params: [{ k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 }]
  },
  /* 「原始语句」= 反编译时语句位认不出的结构：AST 子树**原样存**在 node.raw 里，
     界面只读（不可编辑 / 不可改类型），编译时原样写回 ⇒ round-trip 一个字节都不变。
     进不了调色板（用户拖不出来），只能来自「打开一个已有程序」。 */
  rawstmt: { name: '原始语句', kind: 'stmt', raw: true },

  /* ---------------- 二 条件（只能插在条件槽里） ---------------- */
  hp: {
    name: '自身血量', kind: 'cond',
    params: [
      { k: 'who', label: '谁', list: [{ v: 'self', s: '自身' }, { v: 'foe', s: '对方' }], def: 'self' },
      { k: 'op', label: '比较', list: [{ v: '<=', s: '≤' }, { v: '>=', s: '≥' }, { v: '<', s: '<' }, { v: '>', s: '>' }], def: '<=' },
      { k: 'thr', label: '阈值', list: [{ v: 20, s: '20%' }, { v: 50, s: '50%' }, { v: 80, s: '80%' }], def: 20 },
      /* 内部参数（hidden：不上界面，只为"编译回原程序时逐字节一致"）
         form = 'mul' → hp {op} maxHp × k（server/ai/dsl.js 的 cond.hpOf 口径，**默认**；
                这个语言里 arith '/' 会整除，写 hp/maxHp 会变成 0，所以默认必须是乘法）
              = 'div' → hp {op} (hp / maxHp)（旧版写法的反编译保真）
         frac = 原程序里的**精确**比例（0.2 这种）；用户改「阈值」下拉时先清掉它 */
      { k: 'form', hidden: true, def: 'mul' },
      { k: 'frac', hidden: true, def: null }
    ]
  },
  facing: {
    name: '自身朝向', kind: 'cond',
    params: [{ k: 'dir', label: '朝向', list: [{ v: 'toward', s: '朝向对方' }, { v: 'back', s: '背向对方' }], def: 'back' }]
  },
  gap: {
    name: '与对方距离', kind: 'cond',
    params: [
      /* 四种比较都保留：严格不等（< / >）绝不能悄悄变成 <= / >= */
      { k: 'op', label: '比较', list: [{ v: '<=', s: '≤' }, { v: '>=', s: '≥' }, { v: '<', s: '<' }, { v: '>', s: '>' }], def: '<=' },
      /* 阈值可以是负数（例如 gap ≥ −2 这种"左右各两格"的写法）；反编译时按原值保留 */
      { k: 'n', label: '格数', num: { min: -14, max: 14, step: 1 }, def: 3 }
    ]
  },
  random: {
    name: '随机', kind: 'cond',
    params: [
      { k: 'pct', label: '概率', list: [{ v: 25, s: '25%' }, { v: 50, s: '50%' }, { v: 75, s: '75%' }], def: 50 },
      { k: 'frac', hidden: true, def: null } /* 原程序里的精确概率 */
    ]
  },
  /* 内部条件：不单独出现在调色板（释放技能编译期展开），但反编译/AI 复盘需要它存在 */
  usable: {
    name: '技能可用', kind: 'special',
    params: [
      { k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 },
      /* 'get' = ready 直接当布尔用（本编辑器口径）；'cmp' = ready == true（DSL canCast 口径） */
      { k: 'form', hidden: true, def: 'get' }
    ],
    hidden: true
  },
  /* 「原始条件」= 条件位认不出的结构：AST 子树**原样存**在 node.raw 里，只读，编译时原样写回。 */
  rawcond: { name: '原始条件', kind: 'cond', raw: true },

  /* ---------------- 三 结构 ---------------- */
  if: { name: '如果', kind: 'stmt', cond: true, slots: ['then', 'else'], slotNames: { then: '则', else: '否则' } },
  ifloop: { name: '如果…则循环', kind: 'stmt', cond: true, slots: ['body'], slotNames: { body: '循环' } },
  loop: {
    name: '循环次数', kind: 'stmt', slots: ['body'], slotNames: { body: '循环' },
    params: [
      { k: 'mode', label: '方式', list: [{ v: 'count', s: '次数' }, { v: 'forever', s: '无限循环' }], def: 'count' },
      { k: 'n', label: '次数', num: { min: 1, max: 32, step: 1 }, def: 3 }
    ]
  },
  brk: { name: '跳出逻辑块', kind: 'stmt' },
  mark: {
    name: '标记', kind: 'stmt',
    params: [{ k: 'label', label: '标记', list: LABELS.map(function (n) { return { v: n, s: ROMAN[n] }; }), def: 1 }]
  },
  jump: {
    name: '跳转到标记', kind: 'stmt',
    params: [{ k: 'label', label: '标记', list: LABELS.map(function (n) { return { v: n, s: ROMAN[n] }; }), def: 1 }]
  }
};

/* 16 个「可拥有、有数量」的积木（2026-11-22 用户拍板；与服务端 server/data/ai-node-catalog.json 一一对应）。
   · unlimited = true 的 5 个基础动作**不消耗仓库**，永远可放；
   · 其余 11 个按仓库拥有数限量（剩余 = 拥有 − 本程序里已放的同类型积木数）。
   node 字段 = 该调色板项对应的节点 id（「自身血量/对方血量」是同一个 hp 积木的两个条目，靠 who 参数区分）。 */
var BLOCKS = {
  move: { name: '移动', quality: 'common', unlimited: true },
  defend: { name: '防御', quality: 'common', unlimited: true },
  wait: { name: '等待', quality: 'common', unlimited: true },
  dodge: { name: '闪避', quality: 'common', unlimited: true },
  skill: { name: '释放技能', quality: 'common', unlimited: true },
  facing: { name: '自身朝向', quality: 'common' },
  gap: { name: '与对方距离', quality: 'common' },
  if: { name: '如果…否则', quality: 'common' },
  hp_self: { name: '自身血量', quality: 'rare' },
  hp_foe: { name: '对方血量', quality: 'rare' },
  loop: { name: '循环次数', quality: 'rare' },
  ifloop: { name: '如果…则循环', quality: 'epic' },
  brk: { name: '跳出逻辑块', quality: 'epic' },
  random: { name: '随机', quality: 'legendary' },
  mark: { name: '标记', quality: 'mythic' },
  jump: { name: '跳转到标记', quality: 'mythic' }
};

/* 调色板三组（用户设计：基础 / 条件 / 结构）；preset = 拖出来时预置的参数；
   node = 该条目对应的 16 节点 id（算数量/配额的口径） */
var GROUPS = [
  { id: 'base', name: '基础', items: [
    { t: 'move', label: '移动', node: 'move' },
    { t: 'defend', label: '防御', node: 'defend' },
    { t: 'wait', label: '等待', node: 'wait' },
    { t: 'dodge', label: '闪避', node: 'dodge' },
    { t: 'skill', label: '释放技能', node: 'skill' }
  ] },
  { id: 'cond', name: '条件', items: [
    { t: 'hp', label: '自身血量', node: 'hp_self', preset: { who: 'self' } },
    { t: 'hp', label: '对方血量', node: 'hp_foe', preset: { who: 'foe' } },
    { t: 'facing', label: '自身朝向', node: 'facing' },
    { t: 'gap', label: '与对方距离', node: 'gap' },
    { t: 'random', label: '随机', node: 'random' }
  ] },
  { id: 'struct', name: '结构', items: [
    { t: 'if', label: '如果…否则', node: 'if' },
    { t: 'ifloop', label: '如果…则循环', node: 'ifloop' },
    { t: 'loop', label: '循环次数', node: 'loop' },
    { t: 'brk', label: '跳出逻辑块', node: 'brk' },
    { t: 'mark', label: '标记', node: 'mark' },
    { t: 'jump', label: '跳转到标记', node: 'jump' }
  ] }
];

/* ============================================================ 2. 树模型 */

var UID = 0;
function nid() { UID += 1; return 'n' + UID + '_' + Math.random().toString(36).slice(2, 6); }

function newNode(t, preset) {
  var d = TYPES[t];
  var n = { id: nid(), t: t, p: {} };
  (d.params || []).forEach(function (s) { n.p[s.k] = s.def; });
  if (preset) Object.keys(preset).forEach(function (k) { if (n.p[k] !== undefined) n.p[k] = preset[k]; });
  if (d.cond) n.cond = { items: [] };
  if (d.slots) { n.slots = {}; d.slots.forEach(function (k) { n.slots[k] = []; }); }
  if (d.raw) n.raw = null;                       /* 原始条件/原始语句：原子树（见 rawOf） */
  return n;
}

function cloneAst(v) { return v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)); }
/* 原始节点的原子树（永远返回副本，绝不把树里的对象交给编译器/别人改） */
function rawOf(node) { return cloneAst(node && node.raw); }

function cloneNode(n) {
  var c = { id: nid(), t: n.t, p: {} };
  Object.keys(n.p || {}).forEach(function (k) { c.p[k] = n.p[k]; });
  if (n.raw !== undefined && n.raw !== null) c.raw = cloneAst(n.raw);
  if (n.bs) { c.bs = {}; if (n.bs.then) c.bs.then = true; if (n.bs.else) c.bs.else = true; }
  if (n.cond) {
    c.cond = { items: n.cond.items.map(function (it) { return { op: it.op, node: cloneNode(it.node) }; }) };
  }
  if (n.slots) {
    c.slots = {};
    Object.keys(n.slots).forEach(function (k) { c.slots[k] = n.slots[k].map(cloneNode); });
  }
  return c;
}

/* 非报告块永远用不到 cond，反之亦然；读取时统一成"安全形状"（容错：脏数据不至于炸渲染） */
function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object' || !TYPES[raw.t]) return null;
  var n = newNode(raw.t);
  if (TYPES[raw.t].raw) {
    if (!raw.raw || typeof raw.raw !== 'object' || typeof raw.raw.type !== 'string') return null;
    n.raw = cloneAst(raw.raw);
    return n;
  }
  if (raw.p && typeof raw.p === 'object') {
    Object.keys(n.p).forEach(function (k) {
      if (raw.p[k] !== undefined && raw.p[k] !== null && raw.p[k] !== '') n.p[k] = raw.p[k];
    });
  }
  /* 分支形状（'bare' = 原程序里这条分支是裸节点而不是 seq）：反编译保真用，不进参数面板 */
  if (raw.bs && typeof raw.bs === 'object') {
    n.bs = {};
    if (raw.bs.then === true) n.bs.then = true;
    if (raw.bs.else === true) n.bs.else = true;
  }
  if (n.cond && raw.cond && Array.isArray(raw.cond.items)) {
    n.cond.items = raw.cond.items.map(function (it) {
      var c = normalizeNode(it && it.node);
      return c && (TYPES[c.t].kind === 'cond' || TYPES[c.t].kind === 'special')
        ? { op: it.op === 'or' ? 'or' : 'and', node: c } : null;
    }).filter(Boolean);
  }
  if (n.slots && raw.slots && typeof raw.slots === 'object') {
    Object.keys(n.slots).forEach(function (k) {
      n.slots[k] = Array.isArray(raw.slots[k]) ? raw.slots[k].map(normalizeNode).filter(Boolean) : [];
    });
  }
  return n;
}

/* 深度优先：cb(node, 所在语句列表, 下标, 父节点, 槽名) */
function walk(list, cb, parent, slot) {
  (list || []).forEach(function (n, i) {
    cb(n, list, i, parent || null, slot || null);
    if (n.cond) n.cond.items.forEach(function (it) { cb(it.node, null, 0, n, 'cond'); });
    if (n.slots) Object.keys(n.slots).forEach(function (k) { walk(n.slots[k], cb, n, k); });
  });
}

/* 找到节点所在的容器（语句列表）与下标 —— 拖动用它做"取出" */
function locate(root, uid) {
  var found = null;
  walk(root, function (n, list, i, parent, slot) {
    if (found || !list) return;
    if (n.id === uid) found = { list: list, index: i, node: n, parent: parent, slot: slot };
  });
  return found;
}

function findCondSlot(root, uid) {
  var found = null;
  walk(root, function (n, list, i, parent, slot) {
    if (found || slot !== 'cond') return;
    if (n.id === uid) found = { group: parent, node: n };
  });
  return found;
}

function removeNode(root, uid) {
  var loc = locate(root, uid);
  if (!loc) {
    var cs = findCondSlot(root, uid);
    if (!cs) return null;
    var idx = cs.group.cond.items.findIndex(function (it) { return it.node.id === uid; });
    if (idx < 0) return null;
    var item = cs.group.cond.items.splice(idx, 1)[0];
    return item.node;
  }
  loc.list.splice(loc.index, 1);
  return loc.node;
}

/* 把节点插进语句列表（parent 为空 = 根）的 slot 槽第 index 位 */
function insertNode(rootList, parent, slot, index, node) {
  var list = parent ? parent.slots[slot] : rootList;
  if (!list) return false;
  var i = Math.max(0, Math.min(typeof index === 'number' ? index : list.length, list.length));
  list.splice(i, 0, node);
  return true;
}

/* 判断 a 是否是 b 的祖先（含自身）—— 拖动时禁止把块塞进自己肚子里 */
function containsNode(node, uid) {
  var hit = false;
  walk([node], function (n) { if (n.id === uid) hit = true; });
  return hit;
}

function countNodes(root) {
  var c = 0;
  walk(root, function () { c += 1; });
  return c;
}

/* ---------------- 积木数量（16 节点口径） ----------------
   权威计数 = **编辑器里的积木实例数**（玩家真正放了几个），不是编译后的 AST 节点数：
   编译器会把 mark/jump 重写成 PC 状态机、把「释放技能」展开成 if 嵌套，
   那些产物对玩家不可见，也不该算进"用了几个积木"。 */
function nodeIdOf(n) {
  if (!n || !n.t) return null;
  if (n.t === 'hp') return (n.p && n.p.who === 'foe') ? 'hp_foe' : 'hp_self';
  return Object.prototype.hasOwnProperty.call(BLOCKS, n.t) ? n.t : null;
}

/* 每种积木已放几个（含不限量的基础 5 个；调用方自行按 BLOCKS[id].unlimited 过滤）。
   opts.lockedUid = 根上锁的「无限循环」uid —— 它是程序入口的固定外壳，不是玩家放的积木，故不计入。 */
function countBlocks(rootList, opts) {
  var o = opts || {};
  var out = {};
  walk(rootList || [], function (n) {
    if (o.lockedUid && n.id === o.lockedUid) return;
    var id = nodeIdOf(n);
    if (!id) return;
    out[id] = (out[id] || 0) + 1;
  });
  return out;
}

/* 只留「有数量」的类型 → 随 AI 一起提交给服务端做配额校验的 nodeCounts 口径
   （基础 5 个不限量，服务端也豁免，故不进这份表） */
function limitedCounts(rootList, opts) {
  var all = countBlocks(rootList, opts);
  var out = {};
  Object.keys(all).forEach(function (id) {
    if (BLOCKS[id] && BLOCKS[id].unlimited === true) return;
    out[id] = all[id];
  });
  return out;
}

/* ============================================================ 3. 本地校验 */
/* 返回 [{ uid, code, message }]；口径尽量与服务端一致，但**不替代**服务端校验 */
function validateLocal(rootList) {
  var errors = [];
  var push = function (uid, code, message) { errors.push({ uid: uid, code: code, message: message }); };

  function hasActionStmts(list) {
    var found = false;
    (list || []).forEach(function (n) {
      if (found) return;
      if (n.t === 'move' || n.t === 'defend' || n.t === 'wait' || n.t === 'dodge' || n.t === 'skill' || n.t === 'fire'
        || n.t === 'jump' || n.t === 'brk') {
        /* jump/brk 编译时会各补一个『等待』（服务端要求分支含 action），因此也算"能产生行动" */
        found = true; return;
      }
      /* 「原始语句」是原样写回的 AST：里面有没有 action 要按它自己的子树算 */
      if (TYPES[n.t] && TYPES[n.t].raw && hasActionAst(n.raw)) { found = true; return; }
      if (n.slots) Object.keys(n.slots).forEach(function (k) { if (hasActionStmts(n.slots[k])) found = true; });
    });
    return found;
  }

  /* 逻辑块（语句列表）遍历；标记/跳转的**配对**统一交给 analyzeFlow 判（跳转可解析到外层块） */
  function scanBlock(list, inLoop) {
    (list || []).forEach(function (n) { scanNode(n, inLoop); });
  }

  function scanNode(n, inLoop) {
    var d = TYPES[n.t];
    if (!d) { push(n.id, 'unknown', '这块认不出来'); return; }
    if (d.kind === 'cond' || d.kind === 'special') {
      push(n.id, 'cond_in_stmt', '条件放错地方了');
      return;
    }
    if (n.t === 'brk' && !inLoop) push(n.id, 'break_outside_loop', '「跳出」要放在循环里');
    if (d.cond) {
      if (!n.cond || n.cond.items.length === 0) push(n.id, 'empty_cond', '条件槽是空的');
      /* 注：『技能可用』不再算错误 —— 反编译 DSL 程序的 canCast 条件时会合法地产生它
         （调色板里不提供，所以用户拖不出来；它编译成 ready+资源 的普通表达式，服务端接受） */
    }
    if (n.t === 'loop') {
      var body = n.slots.body;
      if (!body.length) push(n.id, 'empty_body', '循环体是空的');
      else if (!hasActionStmts(body)) push(n.id, 'branch_without_action', '循环体里没有动作');
      scanBlock(body, true);
      return;
    }
    if (n.t === 'ifloop') {
      if (!n.slots.body.length) push(n.id, 'empty_body', '循环体是空的');
      else if (!hasActionStmts(n.slots.body)) push(n.id, 'branch_without_action', '循环体里没有动作');
      scanBlock(n.slots.body, true);
      return;
    }
    if (n.t === 'if') {
      if (inLoop) {
        if (!n.slots.then.length) push(n.id, 'empty_branch_then', '「则」分支是空的');
        else if (!hasActionStmts(n.slots.then)) push(n.id, 'branch_without_action', '「则」分支里没有动作');
        if (!n.slots.else.length) push(n.id, 'empty_branch_else', '「否则」分支是空的');
        else if (!hasActionStmts(n.slots.else)) push(n.id, 'branch_without_action', '「否则」分支里没有动作');
      }
      scanBlock(n.slots.then, inLoop);
      scanBlock(n.slots.else, inLoop);
      return;
    }
    if (n.t === 'skill') {
      /* 两个开口槽都是可嵌套逻辑块；**空槽按『等待』编译**（服务端每条分支都要有 action） */
      scanBlock(n.slots.out, inLoop);
      scanBlock(n.slots.fail, inLoop);
      return;
    }
  }

  scanBlock(rootList, false);

  /* 标记/跳转配对（与编译期同一套作用域解析） */
  var flow = analyzeFlow(rootList || []);
  flow.unresolved.forEach(function (n) {
    push(n.id, 'jump_without_mark', '跳转的标记没有定义');
  });
  flow.dups.forEach(function (n) {
    push(n.id, 'dup_mark', '标记重复了');
  });

  if (countNodes(rootList) > 128) {
    push(null, 'too_many', '积木太多了');
  }
  return errors;
}

/* ============================================================ 4. 编译器（树 → AST 程序） */

var NOT_OP_UNUSED = null; /* 反编译不需要取反：条件节点自带 op */
function lit(v) { return { type: 'literal', value: v }; }
function getP(p) { return { type: 'get', path: p }; }
function cmpN(op, l, r) { return { type: 'cmp', op: op, left: l, right: r }; }
function logicN(op, l, r) { return { type: 'logic', op: op, left: l, right: r }; }
function actN(name) { return { type: 'action', name: name }; }
function seqN(list) { return { type: 'seq', statements: list || [] }; }
function GAP() { return { type: 'arith', op: '-', left: getP('enemy.x'), right: getP('self.x') }; }
function PCT(num, den) { return { type: 'arith', op: '/', left: getP(num), right: getP(den) }; }

/* 「技能可用」= ready && hp>costHp && mp>=costMp && sp>=costSp（编译期展开，服务端不需要新节点）
   形状随原程序：form='get' → ready 直接当布尔；form='cmp' → ready == true（server/ai/dsl.js 口径） */
function skillUsable(idx, form) {
  var k = 'self.skills[' + idx + ']';
  var ready = form === 'cmp' ? cmpN('==', getP(k + '.ready'), lit(true)) : getP(k + '.ready');
  var a = cmpN('>=', getP('self.mp'), getP(k + '.costMp'));
  var b = cmpN('>=', getP('self.sp'), getP(k + '.costSp'));
  var c = cmpN('>', getP('self.hp'), getP(k + '.costHp'));
  return logicN('and', logicN('and', logicN('and', ready, a), b), c);
}

/* 条件 → 布尔表达式 */
function condExpr(node) {
  switch (node.t) {
    case 'hp': {
      var side = node.p.who === 'foe' ? 'foe' : 'self';
      var num = side === 'foe' ? 'enemy.hp' : 'self.hp';
      var den = side === 'foe' ? 'enemy.maxHp' : 'self.maxHp';
      var frac = (typeof node.p.frac === 'number' && isFinite(node.p.frac)) ? node.p.frac : Number(node.p.thr) / 100; // cl:100（百分比换算）
      if (node.p.form === 'div') return cmpN(node.p.op, PCT(num, den), lit(frac));  // 旧版写法（保真还原）
      /* 默认乘法：这语言的 arith '/' 会整除，写成 hp/maxHp 会恒为 0 */
      return cmpN(node.p.op, getP(num), { type: 'arith', op: '*', left: getP(den), right: lit(frac) });
    }
    case 'facing':
      return cmpN('==', getP('self.facing'), lit(node.p.dir === 'back' ? -1 : 1));
    case 'gap':
      return cmpN(node.p.op, GAP(), lit(Number(node.p.n)));
    case 'random': {
      var rf = (typeof node.p.frac === 'number' && isFinite(node.p.frac)) ? node.p.frac : Number(node.p.pct) / 100;
      return { type: 'random', prob: lit(rf) }; // cl:100（百分比换算）
    }
    case 'usable':
      return skillUsable(Number(node.p.slot) - 1, node.p.form === 'cmp' ? 'cmp' : 'get');
    case 'rawcond':
      return rawOf(node) || lit(false);
    default:
      return lit(false);
  }
}

/* 条件组（第一条 + 后续每条带 且/或）→ 左结合布尔表达式。
   反编译端用同一个函数把"拍平后的条件列表"重新折出来，和原 AST 比对：
   折得回去 = 语义能无损表达；折不回去 = 整条落成「原始条件」，绝不错配优先级。 */
function foldCondItems(items) {
  var list = items || [];
  if (!list.length) return null;
  var acc = condExpr(list[0].node);
  for (var i = 1; i < list.length; i += 1) {
    acc = logicN(list[i].op === 'or' ? 'or' : 'and', acc, condExpr(list[i].node));
  }
  return acc;
}

function condGroupExpr(group) { return foldCondItems((group && group.items) || []); }

/* AST 逐字节比对（键序也算）：反编译保真验证的唯一口径 */
function sameAst(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function hasActionAst(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'action' || node.type === 'call') return true;
  if (node.type === 'seq') return (node.statements || []).some(hasActionAst);
  if (node.type === 'if') return hasActionAst(node.then) || hasActionAst(node.else);
  if (node.type === 'random') return hasActionAst(node.then) || hasActionAst(node.else);
  if (node.type === 'loop') return hasActionAst(node.body);
  return false;
}

/* ---------------------------------------------------------------- 标记/跳转分析
   作用域规则（对用户可解释）：**跳转解析到"最近的、定义了该标记的外层逻辑块"**——
   同块内的标记当然优先；嵌套在『如果』里的跳转也能跳到外层循环体的标记上。
   只有被跳转指向（或自己就含跳转）的逻辑块才做状态机重写，其余块完全不动。
   每个被重写的块分配一个记忆变量当 PC（__pc1 / __pc2 …）。 */
function segmentsOf(list) {
  var segs = [[]];
  var labelToSeg = {};
  var seen = {};
  (list || []).forEach(function (n) {
    if (n.t === 'mark') {
      segs.push([]);
      if (seen[n.p.label] === undefined) { seen[n.p.label] = true; labelToSeg[n.p.label] = segs.length - 1; }
    } else {
      segs[segs.length - 1].push(n);
    }
  });
  return { segs: segs, labelToSeg: labelToSeg };
}

function analyzeFlow(rootList) {
  var byList = new Map();
  var jumpTarget = new Map();
  var unresolved = [];
  var dups = [];
  var pcCount = 0;

  function analyze(list, inLoop, scope) {
    var rec = { list: list, marks: {}, pc: null, need: false, nestedTargeted: false, inLoop: !!inLoop, labelToSeg: {} };
    (list || []).forEach(function (n) {
      if (n.t !== 'mark') return;
      if (rec.marks[n.p.label]) dups.push(n);
      else rec.marks[n.p.label] = n;
    });
    var self = scope.concat([rec]);
    (list || []).forEach(function (n) {
      if (n.t === 'jump') {
        rec.need = true;
        var hit = null;
        for (var i = self.length - 1; i >= 0; i -= 1) {
          if (self[i].marks[n.p.label]) { hit = self[i]; break; }
        }
        if (!hit) unresolved.push(n);
        else {
          hit.need = true;
          if (hit !== rec) hit.nestedTargeted = true;
          jumpTarget.set(n, hit);
        }
      }
      if (n.slots) {
        var childLoop = rec.inLoop || n.t === 'loop' || n.t === 'ifloop';
        Object.keys(n.slots).forEach(function (k) { analyze(n.slots[k], childLoop, self); });
      }
    });
    byList.set(list, rec);
    return rec;
  }

  var rootRec = analyze(rootList || [], false, []);

  byList.forEach(function (rec) {
    if (!rec.need) return;
    pcCount += 1;
    rec.pc = '__pc' + pcCount;
    var s = segmentsOf(rec.list);
    rec.labelToSeg = s.labelToSeg;
    rec.segCount = s.segs.length;
  });

  return { byList: byList, jumpTarget: jumpTarget, unresolved: unresolved, dups: dups, rootRec: rootRec, hasPc: pcCount > 0 };
}

/* compile(rootList) → { program, map, errors }
     · map[astPath] = 积木 id（把服务端错误 path 回映射到 UI）
     · errors       = 本地静态错误（编译期发现的结构问题）
     · program      = {type:'program', version:2, body}（**不含** ui 树） */
function compile(rootList) {
  var flow = analyzeFlow(rootList || []);
  var map = { body: null };
  var errors = [];
  var decls = [];
  var rootOff = flow.hasPc ? 1 : 0; /* 根语句从 s[rootOff] 起（PC 声明块占 s[0]） */

  function err(uid, message) { errors.push({ uid: uid || null, message: message }); }

  flow.dups.forEach(function (n) { err(n.id, '标记重复了'); });
  flow.unresolved.forEach(function (n) {
    err(n.id, '跳转的标记没有定义');
  });

  /* 分支（seq）：ownerUid 用于把"分支缺少动作"这类错误挂回所属积木；
     defaultWait=true 时空分支补一个『等待』（释放技能的两个开口槽用这条——服务端每个分支都要有 action） */
  function blockSeq(list, path, inLoop, ownerUid, defaultWait) {
    if (ownerUid) map[path] = ownerUid;
    var stmts = emitList(list || [], path, inLoop, 0);
    if (defaultWait && stmts.length === 0) stmts = [actN('wait')];
    return seqN(stmts);
  }

  /* 分支输出：正常是 seq；反编译遇到"裸节点分支"（例如 DSL skill() 的 then 直接是一个 if）
     就按原形状输出裸节点，保证 round-trip 逐字节一致。 */
  function branchOut(list, bare, path, inLoop, ownerUid) {
    var arr = list || [];
    var rec = flow.byList.get(list);
    if (bare && arr.length === 1 && !(rec && rec.need)) {
      var one = emitStmt(arr[0], path, inLoop);
      if (one && !Array.isArray(one)) { if (ownerUid) map[path] = ownerUid; return one; }
    }
    return blockSeq(list, path, inLoop, ownerUid);
  }

  /* 写出一个完整的 set PC */
  function setPc(name, value) { return { type: 'set', name: name, value: lit(value) }; }

  /* 逻辑块编译：被跳转指向/含跳转 → 状态机重写；否则原样顺序编译 */
  function emitList(list, path, inLoop, off) {
    var rec = flow.byList.get(list);
    var base = off || 0;
    if (!rec || !rec.need) {
      var plain = [];
      (list || []).forEach(function (n, i) { emitInto(plain, n, path + '.s[' + (i + base) + ']', inLoop); });
      return plain;
    }
    return emitStateMachine(rec, path, inLoop, base);
  }

  /* emitStmt 可能返回数组（跳转/跳出要补一个动作才满足"分支必须有 action"） */
  function emitInto(out, n, path, inLoop) {
    var r = emitStmt(n, path, inLoop);
    if (Array.isArray(r)) r.forEach(function (x) { if (x) out.push(x); });
    else if (r) out.push(r);
  }

  function emitStateMachine(rec, path, inLoop, base) {
    var list = rec.list;
    var pc = rec.pc;
    if (decls.indexOf(pc) < 0) decls.push(pc);
    var segs = segmentsOf(list).segs;
    var labelToSeg = rec.labelToSeg;

    function segStatements(segIndex, basePath) {
      var items = segs[segIndex];
      var out = [];
      var jumpAt = -1;
      for (var i = 0; i < items.length; i += 1) if (items[i].t === 'jump') { jumpAt = i; break; }

      for (var j = 0; j < (jumpAt < 0 ? items.length : jumpAt); j += 1) {
        emitInto(out, items[j], basePath + '.s[' + out.length + ']', inLoop);
      }
      if (jumpAt < 0) {
        out.push(setPc(pc, (segIndex + 1) % segs.length));
        return out;
      }
      /* 同块跳转 → set PC = 目标段号（并把跳转自己的路径登记到 map） */
      var jn = items[jumpAt];
      var jPath = basePath + '.s[' + out.length + ']';
      map[jPath] = jn.id;
      out.push(setPc(pc, labelToSeg[jn.p.label] === undefined ? 0 : labelToSeg[jn.p.label]));
      /* 跳转之后的残余语句：用「如果 PC==本段」兜住（真 goto 不该继续往下走） */
      var rest = items.slice(jumpAt + 1);
      var guardPath = basePath + '.s[' + out.length + ']';
      map[guardPath] = jn.id;
      var restBody = [];
      rest.forEach(function (n, k) { emitInto(restBody, n, guardPath + '.then.s[' + (k + restBody.length) + ']', inLoop); });
      restBody.push(setPc(pc, (segIndex + 1) % segs.length));
      if (!hasActionAst(seqN(restBody))) restBody.push(actN('wait')); // 分支必须有动作
      var guardElse = inLoop ? seqN([actN('wait')]) : null;
      out.push({ type: 'if', cond: cmpN('==', { type: 'getVar', name: pc }, lit(segIndex)), then: seqN(restBody), else: guardElse });
      return out;
    }

    /* 段尾推进 PC：若本块被"嵌套跳转"改写（外层 PC 可能已被子块改掉），
       推进必须**受 PC==本段 保护**，否则会把跳到别的段的结果覆盖掉。 */
    function advance(segIndex, target) {
      var set = setPc(pc, target);
      if (!rec.nestedTargeted) return set;
      var thenBody = [set, actN('wait')];
      var elseBody = [actN('wait')];
      return { type: 'if', cond: cmpN('==', { type: 'getVar', name: pc }, lit(segIndex)), then: seqN(thenBody), else: seqN(elseBody) };
    }

    function chain(segIndex, ifPath) {
      var thenPath = ifPath + '.then';
      var stmts = segStatements(segIndex, thenPath);
      /* 段尾（正常推进）：把最后一条 set 换成受保护的推进 */
      if (stmts.length && stmts[stmts.length - 1].type === 'set' && stmts[stmts.length - 1].name === pc) {
        stmts[stmts.length - 1] = advance(segIndex, (segIndex + 1) % segs.length);
      }
      if (!hasActionAst(seqN(stmts))) stmts.push(actN('wait')); // 循环里的分支必须有动作
      var node = { type: 'if', cond: cmpN('==', { type: 'getVar', name: pc }, lit(segIndex)), then: seqN(stmts), else: null };
      if (segIndex < segs.length - 1) {
        node.else = seqN([chain(segIndex + 1, ifPath + '.else.s[0]')]);
      } else {
        /* PC 越界兜底：回到第一段（不会发生，但保证 else 分支非空） */
        var fb = [setPc(pc, 0)];
        if (!hasActionAst(seqN(fb))) fb.push(actN('wait'));
        node.else = seqN(fb);
      }
      return node;
    }

    var rootIfPath = path + '.s[' + base + ']';
    return [chain(0, rootIfPath)];
  }

  function emitStmt(n, path, inLoop) {
    if (!n || !TYPES[n.t]) return null;
    map[path] = n.id;
    switch (n.t) {
      case 'move': return actN(MOVE_ACT[n.p.dir] || 'wait');
      case 'dodge': return actN(DODGE_ACT[n.p.dir] || 'wait');
      case 'defend': return actN('defend');
      case 'wait': return actN('wait');
      case 'brk': return [{ type: 'break' }, actN('wait')];
      case 'mark': return null; /* 段切分时已被吃掉 */
      case 'jump': {
        /* 跨块/同块统一在这里兜住：set 目标块的 PC = 目标段号。
           后面补一个『等待』：服务端要求"循环体内 if 的每条分支都含 action"，
           而 set/break 不算 action（同 blueprint.js 的 branchOf 兜底口径）。 */
        var tgt = flow.jumpTarget.get(n);
        if (!tgt || !tgt.pc) return null;
        if (decls.indexOf(tgt.pc) < 0) decls.push(tgt.pc);
        var seg = tgt.labelToSeg ? tgt.labelToSeg[n.p.label] : undefined;
        return [setPc(tgt.pc, seg === undefined ? 0 : seg), actN('wait')];
      }
      case 'fire': return actN('skill:skill' + n.p.slot);
      case 'skill': {
        var idx = Math.max(0, Number(n.p.slot) - 1);
        var fire = actN('skill:skill' + n.p.slot);
        var inRange = cmpN('<=', GAP(), getP('self.skills[' + idx + '].range'));
        var innerPath = path + '.then.s[0]';
        /* 顺序（用户定的语义顺序）：先判能不能放（资源 + CD）→ 不能就进槽2；
           能放再看射程 → 射程外进槽1；都在范围内才真放。空槽 = 等待。 */
        var outSeq = blockSeq(n.slots.out, innerPath + '.else', inLoop, n.id, true);
        var failSeq = blockSeq(n.slots.fail, path + '.else', inLoop, n.id, true);
        return {
          type: 'if',
          cond: skillUsable(idx, n.p.rf === 'cmp' ? 'cmp' : 'get'),
          then: seqN([{ type: 'if', cond: inRange, then: seqN([fire]), else: outSeq }]),
          else: failSeq
        };
      }
      case 'rawstmt':
        /* 「原始语句」：原样写回原子树（反编译时认不出的结构，绝不改写） */
        return rawOf(n);
      case 'if': {
        var cond = condGroupExpr(n.cond);
        if (!cond) { err(n.id, '条件槽是空的'); cond = lit(true); }
        map[path + '.expr'] = n.id;
        var bs = n.bs || {};
        return {
          type: 'if', cond: cond,
          then: branchOut(n.slots.then, bs.then === true, path + '.then', inLoop, n.id),
          else: branchOut(n.slots.else, bs.else === true, path + '.else', inLoop, n.id)
        };
      }
      case 'ifloop': {
        var c2 = condGroupExpr(n.cond);
        if (!c2) { err(n.id, '条件槽是空的'); c2 = lit(true); }
        map[path + '.expr'] = n.id;
        return { type: 'loop', kind: 'while', cond: c2, body: blockSeq(n.slots.body, path + '.body', true, n.id) };
      }
      case 'loop': {
        var body = blockSeq(n.slots.body, path + '.body', true, n.id);
        if (n.p.mode === 'forever') return { type: 'loop', kind: 'while', cond: lit(true), body: body };
        return { type: 'loop', kind: 'count', times: lit(Math.max(1, Math.min(32, Number(n.p.n) || 1))), body: body };
      }
      default: return actN('wait');
    }
  }

  var bodyStmts = emitList(rootList || [], 'body', false, rootOff);

  /* 记忆变量声明：放进「执行 0 次」的循环体（runtime 对 count=0 直接弹栈，不产行动），
     既满足 ast 的"变量必须先声明"保守检查，又不会在隐式主循环里每轮重置。
     它固定占根语句的 s[0]（rootOff=1），因此编译期算路径时已把下标整体 +1。 */
  if (rootOff === 1) {
    var declBody = decls.map(function (nm) { return { type: 'var', name: nm, value: lit(0) }; });
    declBody.push(actN('wait')); /* 循环体必须含 action（times=0 → 永不执行） */
    bodyStmts = [{ type: 'loop', kind: 'count', times: lit(0), body: seqN(declBody) }].concat(bodyStmts);
  }
  if (!hasActionAst(seqN(bodyStmts))) bodyStmts.push(actN('wait'));

  return {
    program: { type: 'program', version: 2, body: seqN(bodyStmts) },
    map: map,
    errors: errors
  };
}

/* 树 → 可直接 POST 的 program（把 UI 树一起带上，刷新/换浏览器都能完整还原结构） */
function buildProgram(rootList) {
  var r = compile(rootList);
  var tree = JSON.parse(JSON.stringify(rootList));
  r.program.ui = { version: 1, root: tree };
  return r;
}

/* ============================================================ 5. 错误 → 节点 */

function lookupUid(map, astPath) {
  var cur = String(astPath === undefined || astPath === null ? '' : astPath);
  for (var i = 0; i < 24 && cur; i += 1) {
    if (Object.prototype.hasOwnProperty.call(map, cur) && map[cur]) return map[cur];
    var next = cur.replace(/\.(s\[\d+\]|then|else|body|expr|path|cond|prob|times|value|left|right)$/, '');
    if (next === cur) break;
    cur = next;
  }
  return null;
}

/* 把服务端 details（[{path,code,message}]）落到积木上 */
function mapServerErrors(map, details) {
  var out = [];
  (details || []).forEach(function (d) {
    out.push({
      uid: lookupUid(map, d.path),
      code: d.code || 'server_error',
      path: d.path || '',
      message: d.message || d.code || '校验未通过'
    });
  });
  return out;
}

/* ============================================================ 6. 默认程序 */
/* 用户设计的新手 AI（= 服务端 ranked.buildDefaultLoadout 的默认 AST 的积木形态）：
     无限循环 {
       如果 背向对方 则 [转身] 否则 [
         释放技能Ⅰ（射程外 → 向对方移动；无法释放 → 等待）
       ]
     }
   注：服务端硬规则「循环里 if 的 then/else 都必须含 action」，
   所以"释放技能"这一整段必须放在"否则"分支里。 */
var TIER_ORDER = ['common', 'rare', 'epic', 'legendary', 'mythic'];
function tierAtLeast(tier, want) {
  var i = TIER_ORDER.indexOf(String(tier || 'common'));
  var j = TIER_ORDER.indexOf(want);
  return i >= 0 && i >= j;
}
/* 默认 AI 的公共主体：背向对方 → 转身，否则 → 释放技能（射程外推进 / 无法释放等待） */
function defaultIfBlock() {
  var iff = newNode('if');
  iff.cond = { items: [{ op: 'and', node: Object.assign(newNode('facing'), { p: { dir: 'back' } }) }] };
  var turn = newNode('move'); turn.p.dir = 'turn';
  var sk = newNode('skill'); sk.p.slot = 1;
  var adv = newNode('move'); adv.p.dir = 'toward';
  var wt = newNode('wait');
  sk.slots.out = [adv];
  sk.slots.fail = [wt];
  iff.slots.then = [turn];
  iff.slots.else = [sk];
  return iff;
}
/* 2026-11-24 段位门控修复：`loop` 是 **rare 段位积木**，绿段（common）新号用它当
   默认程序 → 服务端 400 node_locked（「节点 loop 需 rare 段位」），而根循环在 UI 上
   锁定不可删 → 绿段存不了任何 AI。口径（A）：默认程序按段位给 ——
     · common：**纯 seq**，只用一个 `if`（转身 / 释放技能），不含 loop；
     · rare 及以上：仍用「无限循环」外壳（根 loop = 入口，锁定不可删）。
   服务端隐式主循环（body 每 tick 重跑）保证两种形状语义一致。 */
function defaultTree(tier) {
  if (!tierAtLeast(tier, 'rare')) return [defaultIfBlock()];
  var loop = newNode('loop');
  loop.p.mode = 'forever';
  loop.slots.body = [defaultIfBlock()];
  return [loop];
}

/* 根入口锁定（用户 2026-11-18）：最外层的「循环（无限循环）」不能删除 / 拖动 / 改类型，
   它固定是 AI 的入口，玩家只能往它里面的开口槽放节点。
   · 返回该节点的 uid（根不是循环时返回 null）；
   · 顺手把根循环的 mode 归一成 forever —— 旧存档里若是「次数」模式的根循环，
     编辑器已经不再给模式下拉，若不平移会出现"显示无限循环、编译成次数"的偏差。 */
function lockedRootUid(rootList) {
  var first = (rootList || [])[0];
  if (!first || first.t !== 'loop') return null;
  if (!first.p || typeof first.p !== 'object') first.p = { mode: 'forever' };
  first.p.mode = 'forever';
  return first.id;
}

/* ============================================================ 7. 反编译（program → 树） */
/* 只有缺少 `program.ui`（旧 AI / 别的客户端存的）时才走这里。
   铁律（2026-11-21）：**语义保真**——
     · 认得出的结构 → 还原成可编辑积木；
     · 认不出的结构 → 「原始条件 / 原始语句」节点（AST 子树原样存在 node.raw），只读、
       编译时**原样写回**；绝不改写成"自身血量 ≤ 20%"占位，也绝不把语句"跳过"；
     · 每条语句都过一次「编译回来逐字节比对」(stmtFidelity)：对不上就自动降级成原始节点，
       所以"打开 → 保存"永远不会悄悄改程序的语义。 */
function fromProgram(program) {
  var warnings = [];
  if (!program || program.type !== 'program' || !program.body) {
    warnings.push('程序认不出来，已载入默认程序');
    return { root: defaultTree(), warnings: warnings };
  }
  var root = [];

  function decList(stmts) {
    var out = [];
    (stmts || []).forEach(function (st) {
      var n = decStmt(st);
      if (Array.isArray(n)) n.forEach(function (x) { if (x) out.push(x); });
      else if (n) out.push(n);
    });
    return out;
  }

  /* 分支 → { bare, list }；bare = true 表示原程序里这条分支是**裸节点**而不是 seq
     （例如 DSL skill() 的 then 直接就是一个 if），编译回去要按原形状输出（见 branchOut） */
  function decBranch(branch) {
    if (!branch) return { bare: false, list: [] };
    if (branch.type === 'seq') return { bare: false, list: decList(branch.statements) };
    return { bare: true, list: decList([branch]) };
  }

  function rawCondOf(e) { var n = newNode('rawcond'); n.raw = cloneAst(e); return n; }
  function rawStmtOf(st) { var n = newNode('rawstmt'); n.raw = cloneAst(st); return n; }

  /* 动作名 → 积木；没有对应积木的动作返回 null（上层落成「原始语句」，绝不改成『等待』） */
  function actNode(name) {
    if (name === 'wait') return newNode('wait');
    if (name === 'defend') return newNode('defend');
    if (name === 'turn') { var tn = newNode('move'); tn.p.dir = 'turn'; return tn; }
    if (name === 'move_left') { var a = newNode('move'); a.p.dir = 'left'; return a; }
    if (name === 'move_right') { var b = newNode('move'); b.p.dir = 'right'; return b; }
    if (name === 'dodge_left') { var c = newNode('dodge'); c.p.dir = 'left'; return c; }
    if (name === 'dodge_right') { var d = newNode('dodge'); d.p.dir = 'right'; return d; }
    var m = /^skill:skill(\d)$/.exec(String(name));
    if (m) { var s = newNode('fire'); s.p.slot = Number(m[1]); return s; }
    return null;
  }

  function numOf(e) { return e && e.type === 'literal' && typeof e.value === 'number' ? e.value : null; }
  function boolOf(e) { return e && e.type === 'literal' && typeof e.value === 'boolean' ? e.value : null; }
  function isGet(e, path) { return !!e && e.type === 'get' && e.path === path; }
  function isGap(e) {
    return !!e && e.type === 'arith' && e.op === '-' && isGet(e.left, 'enemy.x') && isGet(e.right, 'self.x');
  }
  /* 血量百分比：两种写法都认
       ① 乘法 = server/ai/dsl.js 的 cond.hpOf 口径： hp {op} maxHp × k
          （这语言的 arith '/' 会整除，所以 DSL 只能用乘法，这是**主形状**）
       ② 除法 = 旧版写法： hp {op} (hp / maxHp)
     k 必须是 0~1 的数字字面量。返回 {who, frac, pct, form} 或 null。 */
  function pctOf(e) {
    var who = null; var form = null; var frac = null;
    if (isGet(e.left, 'self.hp') && e.right && e.right.type === 'arith' && e.right.op === '*' && isGet(e.right.left, 'self.maxHp')) {
      who = 'self'; form = 'mul'; frac = numOf(e.right.right);
    } else if (isGet(e.left, 'enemy.hp') && e.right && e.right.type === 'arith' && e.right.op === '*' && isGet(e.right.left, 'enemy.maxHp')) {
      who = 'foe'; form = 'mul'; frac = numOf(e.right.right);
    } else if (e.left && e.left.type === 'arith' && e.left.op === '/' && isGet(e.left.left, 'self.hp') && isGet(e.left.right, 'self.maxHp')) {
      who = 'self'; form = 'div'; frac = numOf(e.right);
    } else if (e.left && e.left.type === 'arith' && e.left.op === '/' && isGet(e.left.left, 'enemy.hp') && isGet(e.left.right, 'enemy.maxHp')) {
      who = 'foe'; form = 'div'; frac = numOf(e.right);
    }
    if (!who || frac === null || !(frac > 0) || !(frac <= 1)) return null;
    return { who: who, frac: frac, pct: Math.round(frac * 1000) / 10, form: form };
  }
  /* 技能可用：四叶 and 链 ready && mp>=costMp && sp>=costSp && hp>costHp。
     ready 可能是 get（本编辑器口径）或 `ready == true`（DSL canCast 口径）→ {slot, form}；slot=-1 = 不是 */
  function skillUsableOf(e) {
    var miss = { slot: -1, form: null };
    var parts = [];
    (function flat(x) { if (x && x.type === 'logic') { flat(x.left); flat(x.right); } else if (x) parts.push(x); })(e);
    if (parts.length !== 4) return miss;
    var p0 = parts[0];
    if (p0 && p0.type === 'get') {
      var m = /^self\.skills\[(\d)\]\.ready$/.exec(p0.path || '');
      return m ? { slot: Number(m[1]), form: 'get' } : miss;
    }
    if (p0 && p0.type === 'cmp' && p0.op === '==' && p0.left && p0.left.type === 'get' && boolOf(p0.right) === true) {
      var m2 = /^self\.skills\[(\d)\]\.ready$/.exec(p0.left.path || '');
      return m2 ? { slot: Number(m2[1]), form: 'cmp' } : miss;
    }
    return miss;
  }

  /* 条件保真：把候选积木编译回表达式，要求与原 AST 逐字节相等 */
  function condFidelity(node, e) {
    try { return sameAst(condExpr(node), e); } catch (err) { return false; }
  }

  /* 单个条件叶子 → 积木（认不出返回 null，调用方落成「原始条件」） */
  function decCondSingle(e) {
    if (!e || typeof e !== 'object') return null;
    var cands = [];

    /* ① 技能可用 = 整条四叶 and 链（不是单个叶子） */
    var su = skillUsableOf(e);
    if (su.slot >= 0) {
      var u = newNode('usable'); u.p.slot = su.slot + 1; u.p.form = su.form;
      cands.push(u);
    }

    if (e.type === 'cmp') {
      /* ② 自身朝向 */
      if (e.left && e.left.type === 'get' && e.left.path === 'self.facing') {
        var fv = numOf(e.right);
        if (fv === 1 || fv === -1) {
          var fn = newNode('facing'); fn.p.dir = fv === -1 ? 'back' : 'toward';
          cands.push(fn);
        }
      }
      /* ③ 血量百分比（乘法 / 除法两种形状，op 原样保留，含严格不等） */
      var pc = pctOf(e);
      if (pc) {
        var h = newNode('hp');
        h.p.who = pc.who; h.p.op = e.op; h.p.thr = pc.pct; h.p.frac = pc.frac; h.p.form = pc.form;
        cands.push(h);
      }
      /* ④ 距离比较（< <= > >= 全保留，绝不归一化） */
      if (isGap(e.left)) {
        var gn = numOf(e.right);
        if (gn !== null) {
          var g = newNode('gap'); g.p.op = e.op; g.p.n = gn;
          cands.push(g);
        }
      }
    }

    /* ⑤ 随机概率 */
    if (e.type === 'random') {
      var pr = numOf(e.prob);
      if (pr !== null) {
        var r = newNode('random'); r.p.pct = Math.round(pr * 1000) / 10; r.p.frac = pr;
        cands.push(r);
      }
    }

    for (var i = 0; i < cands.length; i += 1) if (condFidelity(cands[i], e)) return cands[i];
    return null;
  }

  /* 整个条件表达式 → { group }（条件链）。一条都拆不回去就整条落成「原始条件」。 */
  function decCond(e) {
    if (!e || typeof e !== 'object') return null;
    /* ① 整表达式本身就可能是一个概念（技能可用） */
    var whole = decCondSingle(e);
    if (whole) return { group: [{ op: 'and', node: whole }] };
    /* ② 「且/或」拍平：中序展开，每个叶子挂在"它那一侧的 op"上 */
    var items = [];
    (function rec(x, op) {
      if (x && x.type === 'logic') { rec(x.left, x.op); rec(x.right, x.op); return; }
      if (!x || typeof x !== 'object') return;
      items.push({ op: items.length === 0 ? 'and' : (op || 'and'), node: decCondSingle(x) || rawCondOf(x) });
    })(e, 'and');
    if (!items.length) return { group: [{ op: 'and', node: rawCondOf(e) }] };
    /* ③ 条件链只能表达**左结合**的嵌套：折不回原形状 → 整条落成「原始条件」（不错配优先级） */
    if (!sameAst(foldCondItems(items), e)) return { group: [{ op: 'and', node: rawCondOf(e) }] };
    return { group: items };
  }

  /* 语句保真：把候选积木单独编译一遍，要求与原 AST 逐字节相等（对不上 → 降级成原始节点） */
  function stmtFidelity(cand, st) {
    var list = Array.isArray(cand) ? cand : [cand];
    var got = null;
    try { got = compile(list).program.body.statements; } catch (err) { return false; }
    return sameAst(got, [st]);
  }

  /* 「释放技能」的整体形状：if(usable){ if(gap<=range){skill:i} else X } else Y
     —— 只在本编辑器自己编译出来的形状上生效（then 是 seq）；DSL skill() 的裸节点 then
     走通用『如果』分支（形状不同，由 stmtFidelity 判谁对）。 */
  function trySkillPattern(st) {
    if (!st || st.type !== 'if') return null;
    var su = skillUsableOf(st.cond);
    if (su.slot < 0) return null;
    if (!st.then || st.then.type !== 'seq') return null;
    var inner = st.then.statements[0];
    if (!inner || inner.type !== 'if') return null;
    var fire = inner.then && inner.then.type === 'seq' ? inner.then.statements[0] : inner.then;
    if (!fire || fire.type !== 'action' || String(fire.name) !== 'skill:skill' + (su.slot + 1)) return null;
    var sk = newNode('skill');
    sk.p.slot = su.slot + 1;
    sk.p.rf = su.form;
    sk.slots.out = decBranch(inner.else).list;
    sk.slots.fail = decBranch(st.else).list;
    return sk;
  }

  /* 通用还原：认得出形状才返回积木（语义对不对由 stmtFidelity 判） */
  function genericStmt(st) {
    if (st.type === 'action') return actNode(st.name);
    if (st.type === 'break') return newNode('brk');
    if (st.type === 'if') {
      var iff = newNode('if');
      var cg = decCond(st.cond);
      iff.cond = { items: cg && cg.group ? cg.group : [] };
      var tb = decBranch(st.then);
      var eb = decBranch(st.else);
      iff.slots.then = tb.list;
      iff.slots.else = eb.list;
      /* 分支形状也要记住：裸节点分支不能编译回 seq，否则 round-trip 结构就变了 */
      if (tb.bare || eb.bare) {
        iff.bs = {};
        if (tb.bare) iff.bs.then = true;
        if (eb.bare) iff.bs.else = true;
      }
      return iff;
    }
    if (st.type === 'loop') {
      if (st.kind === 'while' && st.cond && st.cond.type === 'literal' && st.cond.value === true) {
        var lp = newNode('loop'); lp.p.mode = 'forever';
        lp.slots.body = decBranch(st.body).list;
        return lp;
      }
      var times = numOf(st.times);
      if (st.kind === 'count' && times !== null) {
        var lp2 = newNode('loop'); lp2.p.mode = 'count'; lp2.p.n = times;
        lp2.slots.body = decBranch(st.body).list;
        return lp2;
      }
      var il = newNode('ifloop');
      var cg2 = decCond(st.cond);
      il.cond = { items: cg2 && cg2.group ? cg2.group : [] };
      il.slots.body = decBranch(st.body).list;
      return il;
    }
    return null;
  }

  /* 语句 → 积木：先试「释放技能」，再试通用形状，两者都必须过保真验证；
     全都对不上 → 「原始语句」（原样保留，既不跳过、也不改成『等待』） */
  function decStmt(st) {
    if (!st || typeof st !== 'object') return null;
    var cands = [];
    var sk = trySkillPattern(st);
    if (sk) cands.push(sk);
    var gen = genericStmt(st);
    if (gen) cands.push(gen);
    for (var i = 0; i < cands.length; i += 1) if (stmtFidelity(cands[i], st)) return cands[i];
    return rawStmtOf(st);
  }

  var body = program.body.type === 'seq' ? program.body.statements : [program.body];
  decList(body).forEach(function (n) { if (n) root.push(n); });
  if (!root.length) root = defaultTree();
  return { root: root, warnings: warnings };
}

/* 载入：优先用随程序保存的 UI 树；没有就反编译 */
function treeFromProgram(program) {
  if (program && program.ui && program.ui.version === 1 && Array.isArray(program.ui.root)) {
    var root = program.ui.root.map(normalizeNode).filter(Boolean);
    if (root.length) return { root: root, warnings: [] };
  }
  return fromProgram(program);
}

/* ============================================================ 8. 远端校验 */

var seqNo = 0;

/* 走服务端 POST /api/v1/me/ai/validate（传 program；服务端会跑结构 + 合法性 + 段位门控） */
function validateRemote(rootList) {
  var built = buildProgram(rootList);
  var mine = ++seqNo;
  return DL.post('/api/v1/me/ai/validate', { program: built.program }, { silent: true })
    .then(function (r) {
      if (mine !== seqNo) return { stale: true, ok: false, errors: [], warnings: [] };
      if (r.ok) {
        return { stale: false, ok: true, errors: [], warnings: (r.data && r.data.warnings) || [], stats: r.data && r.data.stats };
      }
      var err = r.error || {};
      var details = Array.isArray(err.details) ? err.details : [];
      return {
        stale: false, ok: false, status: r.status,
        message: err.message || err.code || ('HTTP ' + r.status),
        errors: details.length
          ? mapServerErrors(built.map, details)
          : [{ uid: null, code: err.code || 'error', message: err.message || '校验失败' }],
        warnings: []
      };
    });
}

/* ============================================================ 9. 原始节点的可读化 */
/* 「原始条件 / 原始语句」= 只读芯片：给用户看一眼**原程序到底写了什么**，
   避免"认不出"变成黑箱。渲染口径贴 AST 字面（self.x / enemy.x 原样保留），
   运算符用中文（且 / 或）和数学符号（≤ ≥ −），不改变任何语义。 */
var CMP_TXT = { '<': '<', '<=': '≤', '>': '>', '>=': '≥', '==': '==', '!=': '≠' };

function fmtLit(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === true) return '真';
  if (v === false) return '假';
  if (v === null || v === undefined) return String(v);
  return String(v);
}

/* 表达式 → { t: 文本, p: 优先级 }（优先级只用于决定要不要加括号） */
function astPart(e) {
  if (!e || typeof e !== 'object') return { t: String(e), p: 9 };
  if (e.type === 'literal') return { t: fmtLit(e.value), p: 9 };
  if (e.type === 'get') return { t: String(e.path), p: 9 };
  if (e.type === 'getVar') return { t: '变量' + e.name, p: 9 };
  if (e.type === 'random') {
    var rp = e.prob && e.prob.type === 'literal' && typeof e.prob.value === 'number' ? Math.round(e.prob.value * 100) : null;
    return { t: rp === null ? '随机' : '随机 ' + rp + '%', p: 9 };
  }
  if (e.type === 'arith') {
    var sym = e.op === '-' ? ' − ' : (' ' + e.op + ' ');
    return { t: bracketed(astPart(e.left), 6) + sym + bracketed(astPart(e.right), 7), p: 6 };
  }
  if (e.type === 'cmp') {
    return { t: bracketed(astPart(e.left), 7) + ' ' + (CMP_TXT[e.op] || e.op) + ' ' + bracketed(astPart(e.right), 7), p: 5 };
  }
  if (e.type === 'logic') {
    return {
      t: bracketed(astPart(e.left), 5) + (e.op === 'or' ? ' 或 ' : ' 且 ') + bracketed(astPart(e.right), 6),
      p: 4
    };
  }
  return { t: String(e.type), p: 9 };
}
function bracketed(part, min) { return part.p < min ? '(' + part.t + ')' : part.t; }

/* 语句 → 一行文本 */
function astStmtText(st) {
  if (!st || typeof st !== 'object') return String(st);
  switch (st.type) {
    case 'action': return '动作 ' + st.name;
    case 'break': return '跳出循环';
    case 'var': return '变量 ' + st.name + ' = ' + astPart(st.value).t;
    case 'set': return st.name + ' = ' + astPart(st.value).t;
    case 'seq': return '{ ' + (st.statements || []).map(astStmtText).join('；') + ' }';
    case 'if': return '如果 ' + astPart(st.cond).t + ' 则 ' + astStmtText(st.then) + (st.else ? ' 否则 ' + astStmtText(st.else) : '');
    case 'random': return '随机 ' + astPart(st.prob).t + ' 则 ' + astStmtText(st.then) + ' 否则 ' + astStmtText(st.else);
    case 'loop': return (st.kind === 'count' ? '循环 ' + astPart(st.times).t + ' 次' : '当 ' + astPart(st.cond).t) + ' ' + astStmtText(st.body);
    default: return st.type;
  }
}

/* 原始节点 → 供 UI 显示的一行文本（过长截断） */
function rawText(node) {
  if (!node || node.raw === null || node.raw === undefined) return '';
  var raw = node.t === 'rawcond' ? astPart(node.raw).t : astStmtText(node.raw);
  return raw.length > 220 ? raw.slice(0, 219) + '…' : raw;
}

/* ============================================================ 10. 导出 */
return {
  DIRS: DIRS, TYPES: TYPES, GROUPS: GROUPS, LABELS: LABELS, ROMAN: ROMAN, BLOCKS: BLOCKS,
  defOf: function (t) { return TYPES[t] || null; },
  astText: function (e) { return astPart(e).t; },
  astStmtText: astStmtText,
  rawText: rawText,
  titleOf: function (n) {
    if (!n) return '';
    if (n.t === 'hp') return '血量'; /* 自身/对方由参数下拉区分，标题不再重复 */
    return TYPES[n.t] ? TYPES[n.t].name : n.t;
  },
  labelText: function (v) { return ROMAN[v] || String(v); },
  paramText: function (t, k, v) {
    var d = TYPES[t];
    if (!d) return String(v);
    var s = (d.params || []).filter(function (x) { return x.k === k; })[0];
    if (!s) return String(v);
    if (s.list) {
      var hit = s.list.filter(function (x) { return x.v === v; })[0];
      return hit ? hit.s : String(v);
    }
    return String(v);
  },
  newNode: newNode, cloneNode: cloneNode, normalizeNode: normalizeNode,
  walk: walk, locate: locate, removeNode: removeNode, insertNode: insertNode,
  containsNode: containsNode, countNodes: countNodes,
  nodeIdOf: nodeIdOf, countBlocks: countBlocks, limitedCounts: limitedCounts,
  blockDef: function (id) { return BLOCKS[id] || null; },
  isUnlimited: function (id) { return !!(BLOCKS[id] && BLOCKS[id].unlimited === true); },
  validateLocal: validateLocal, validateRemote: validateRemote,
  compile: compile, buildProgram: buildProgram, mapServerErrors: mapServerErrors,
  defaultTree: defaultTree, lockedRootUid: lockedRootUid,
  fromProgram: fromProgram, treeFromProgram: treeFromProgram,
  emptyList: function () { return []; }
};
})();

window.AiModel = AiModel;
