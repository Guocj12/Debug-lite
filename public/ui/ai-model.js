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
   ---------------------------------------------------------------------
   服务端硬约束（照抄 ast.js / runtime.js，必须遵守，否则程序校验不过）：
     · 根 body 必须是 seq（隐式主循环，D-100）；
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
    params: [{ k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 }],
    slots: ['fail', 'out'],
    slotNames: { fail: '无法释放时', out: '对方不在射程内时' }
  },
  /* 内部语句：直接释放（旧格式/反编译保真用，不进调色板） */
  fire: {
    name: '强制释放', kind: 'stmt', hidden: true,
    params: [{ k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 }]
  },

  /* ---------------- 二 条件（只能插在条件槽里） ---------------- */
  hp: {
    name: '自身血量', kind: 'cond',
    params: [
      { k: 'who', label: '谁', list: [{ v: 'self', s: '自身' }, { v: 'foe', s: '对方' }], def: 'self' },
      { k: 'op', label: '比较', list: [{ v: '>=', s: '≥' }, { v: '<=', s: '≤' }], def: '<=' },
      { k: 'thr', label: '阈值', list: [{ v: 20, s: '20%' }, { v: 50, s: '50%' }, { v: 80, s: '80%' }], def: 20 }
    ]
  },
  facing: {
    name: '自身朝向', kind: 'cond',
    params: [{ k: 'dir', label: '朝向', list: [{ v: 'toward', s: '朝向对方' }, { v: 'back', s: '背向对方' }], def: 'back' }]
  },
  gap: {
    name: '与对方距离', kind: 'cond',
    params: [
      { k: 'op', label: '比较', list: [{ v: '>=', s: '≥' }, { v: '<=', s: '≤' }], def: '<=' },
      { k: 'n', label: '格数', num: { min: 0, max: 14, step: 1 }, def: 3 }
    ]
  },
  random: {
    name: '随机', kind: 'cond',
    params: [{ k: 'pct', label: '概率', list: [{ v: 25, s: '25%' }, { v: 50, s: '50%' }, { v: 75, s: '75%' }], def: 50 }]
  },
  /* 内部条件：不单独出现在调色板（释放技能编译期展开），但反编译/AI 复盘需要它存在 */
  usable: {
    name: '技能可用', kind: 'special',
    params: [{ k: 'slot', label: '技能', list: [{ v: 1, s: 'Ⅰ' }, { v: 2, s: 'Ⅱ' }, { v: 3, s: 'Ⅲ' }], def: 1 }],
    hidden: true
  },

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
  },

  /* ---------------- 四 错误块（2026-11-19 用户实测缺陷） ----------------
     「AI 编造了不存在的节点『强制释放』，居然通过校验并被导入」的 UI 侧修复：
     程序里有服务端/编辑器不认识的东西（未知动作 / 未知节点类型 / 缺根循环）时，**显式画成红色错误块**，
     而不是像以前那样悄悄落成「等待」——那会让玩家以为"我写的假节点还能用"。
     这一块参与校验（compile 直接报错），所以不可能"显示校验通过"。 */
  err: {
    name: '错误块', kind: 'stmt', invalid: true,
    params: [{ k: 'text', label: '说明', def: '未知节点' }, { k: 'code', label: '代码', def: 'unknown' }]
  }
};

/* 调色板三组（用户设计：基础 / 条件 / 结构）；preset = 拖出来时预置的参数 */
var GROUPS = [
  { id: 'base', name: '基础', items: [
    { t: 'move', label: '移动' },
    { t: 'defend', label: '防御' },
    { t: 'wait', label: '等待' },
    { t: 'dodge', label: '闪避' },
    { t: 'skill', label: '释放技能' }
  ] },
  { id: 'cond', name: '条件', items: [
    { t: 'hp', label: '自身血量', preset: { who: 'self' } },
    { t: 'hp', label: '对方血量', preset: { who: 'foe' } },
    { t: 'facing', label: '自身朝向' },
    { t: 'gap', label: '与对方距离' },
    { t: 'random', label: '随机' }
  ] },
  { id: 'struct', name: '结构', items: [
    { t: 'if', label: '如果…否则' },
    { t: 'ifloop', label: '如果…则循环' },
    { t: 'loop', label: '循环次数' },
    { t: 'brk', label: '跳出逻辑块' },
    { t: 'mark', label: '标记' },
    { t: 'jump', label: '跳转到标记' }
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
  return n;
}

function cloneNode(n) {
  var c = { id: nid(), t: n.t, p: {} };
  Object.keys(n.p || {}).forEach(function (k) { c.p[k] = n.p[k]; });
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
  if (raw.p && typeof raw.p === 'object') {
    Object.keys(n.p).forEach(function (k) {
      if (raw.p[k] !== undefined && raw.p[k] !== null && raw.p[k] !== '') n.p[k] = raw.p[k];
    });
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

/* ============================================================ 2.5 错误块 */
/* 已知动作表（与 server/data/ai-nodes.json 同源；服务端 strict 校验用的就是这一份）
   —— 编辑器/提示词/服务端必须说同一套词汇，否则会出现"UI 能选、服务端拒"或反过来的偏差。 */
var LEGAL_ACTIONS = ['move_left', 'move_right', 'dodge_left', 'dodge_right', 'wait', 'defend', 'turn',
  'skill:skill1', 'skill:skill2', 'skill:skill3'];
var AST_NODE_TYPES = ['seq', 'literal', 'get', 'var', 'set', 'getVar', 'arith', 'cmp', 'action', 'if', 'loop',
  'break', 'random', 'logic', 'function', 'call'];
var AST_ALLOWED_KEYS = {
  seq: ['statements'], literal: ['value'], get: ['path'], var: ['name', 'value'], set: ['name', 'value'],
  getVar: ['name'], arith: ['op', 'left', 'right'], cmp: ['op', 'left', 'right'], logic: ['op', 'left', 'right'],
  random: ['prob', 'then', 'else'], if: ['cond', 'then', 'else'], loop: ['kind', 'body', 'times', 'cond'],
  break: [], function: ['name', 'body'], call: ['name'], action: ['name']
};
var EXPR_KEYS = ['value', 'left', 'right', 'cond', 'prob', 'times'];

/* 造一个红色错误块（t='err'）；code 用于回映射服务端错误与本地提示 */
function errorNode(text, code) {
  var n = newNode('err');
  n.p.text = String(text === undefined || text === null ? '未知节点' : text);
  n.p.code = String(code || 'unknown');
  return n;
}

/* AST 结构体检：返回 [{path, code, text}]（未知动作 / 未知节点类型 / 未知字段 / 缺根循环） */
function programProblems(program) {
  var problems = [];
  if (!program || typeof program !== 'object' || !program.body) {
    problems.push({ path: 'body', code: 'bad_program', text: '程序形状不认识（没有 body）' });
    return problems;
  }
  var seen = typeof Set === 'function' ? new Set() : null;
  (function walk(n, path) {
    if (!n || typeof n !== 'object' || seen && seen.has(n)) return;
    if (seen) seen.add(n);
    var type = n.type;
    if (typeof type !== 'string') { problems.push({ path: path, code: 'bad_field', text: '节点缺 type' }); return; }
    if (AST_NODE_TYPES.indexOf(type) < 0) {
      problems.push({ path: path, code: 'unknown_node', text: '未知节点：' + type });
      return;
    }
    var allowed = AST_ALLOWED_KEYS[type] || [];
    Object.keys(n).forEach(function (k) {
      if (k === 'type' || allowed.indexOf(k) >= 0) return;
      problems.push({ path: path + '.' + k, code: 'unknown_field', text: '未知字段：' + type + '.' + k });
    });
    if (type === 'action') {
      var nm = n.name;
      if (LEGAL_ACTIONS.indexOf(nm) < 0) {
        problems.push({ path: path, code: 'unknown_action', text: '未知动作：' + String(nm) });
      }
    }
    var kids = [];
    if (type === 'seq' && Array.isArray(n.statements)) kids = n.statements;
    else if (type === 'if' || type === 'random') kids = [n.then, n.else];
    else if (type === 'loop' || type === 'function') kids = [n.body];
    kids.forEach(function (c, i) {
      if (!c || typeof c !== 'object') return;
      var seg = type === 'seq' ? '.s[' + i + ']'
        : (type === 'loop' || type === 'function') ? '.body'
          : (i === 0 ? '.then' : '.else');
      walk(c, path + seg);
    });
    EXPR_KEYS.forEach(function (k) {
      var v = n[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, path + '.' + k);
    });
  })(program.body, 'body');
  // 根循环（服务端 strict 口径）：body 必须是 seq，首条语句必须是 loop(while, cond=literal true)
  var body = program.body;
  var stmts = body.type === 'seq' && Array.isArray(body.statements) ? body.statements : [];
  var first = stmts[0];
  var isForever = !!first && first.type === 'loop' && first.kind === 'while'
    && first.cond && first.cond.type === 'literal' && first.cond.value === true;
  if (!isForever) {
    problems.unshift({ path: 'body', code: 'missing_root_loop', text: '缺少固定入口：无限循环' });
  }
  return problems;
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
    if (!d) { push(n.id, 'unknown', '未知积木 ' + n.t); return; }
    /* 错误块（未知动作 / 未知节点 / 缺根循环）——**必须参与校验**，不能显示"校验通过" */
    if (n.t === 'err') {
      push(n.id, (n.p && n.p.code) || 'unknown', (n.p && n.p.text) || '未知节点');
      return;
    }
    if (d.kind === 'cond' || d.kind === 'special') {
      push(n.id, 'cond_in_stmt', '条件只能放在『如果』/『如果…则循环』的椭圆槽里');
      return;
    }
    if (n.t === 'brk' && !inLoop) push(n.id, 'break_outside_loop', '『跳出逻辑块』必须在某个循环内部（一次跳出一层）');
    if (d.cond) {
      if (!n.cond || n.cond.items.length === 0) push(n.id, 'empty_cond', '『' + d.name + '』的条件槽是空的：请拖一个条件进来');
      (n.cond ? n.cond.items : []).forEach(function (it) {
        if (TYPES[it.node.t].kind === 'special') {
          push(it.node.id, 'internal_cond', '『技能可用』是『释放技能』的内部条件，不能单独放进条件槽');
        }
      });
    }
    if (n.t === 'loop') {
      var body = n.slots.body;
      if (!body.length) push(n.id, 'empty_body', '循环体是空的：至少要放一个动作（否则循环空转）');
      else if (!hasActionStmts(body)) push(n.id, 'branch_without_action', '循环体里没有任何能产生行动的动作（服务端会判定"分支缺少动作"）');
      scanBlock(body, true);
      return;
    }
    if (n.t === 'ifloop') {
      if (!n.slots.body.length) push(n.id, 'empty_body', '循环体是空的：至少要放一个动作');
      else if (!hasActionStmts(n.slots.body)) push(n.id, 'branch_without_action', '循环体里没有任何能产生行动的动作');
      scanBlock(n.slots.body, true);
      return;
    }
    if (n.t === 'if') {
      if (inLoop) {
        if (!n.slots.then.length) push(n.id, 'empty_branch_then', '循环里的『如果』：『则』分支是空的，必须先放一个动作');
        else if (!hasActionStmts(n.slots.then)) push(n.id, 'branch_without_action', '『则』分支里没有任何能产生行动的动作');
        if (!n.slots.else.length) push(n.id, 'empty_branch_else', '循环里的『如果』：『否则』分支是空的（服务端把缺 else 视作空分支）');
        else if (!hasActionStmts(n.slots.else)) push(n.id, 'branch_without_action', '『否则』分支里没有任何能产生行动的动作');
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
    push(n.id, 'jump_without_mark', '跳转到 ' + ROMAN[n.p.label] + '，但没有哪个外层逻辑块定义了『标记 ' + ROMAN[n.p.label] + '』');
  });
  flow.dups.forEach(function (n) {
    push(n.id, 'dup_mark', '标记 ' + ROMAN[n.p.label] + ' 在同一个逻辑块里重复了（每种标记最多一个）');
  });

  if (countNodes(rootList) > 128) {
    push(null, 'too_many', '积木超过 128 个（当前 ' + countNodes(rootList) + ' 个）');
  }

  /* 根入口（2026-11-19）：程序结构固定为 `无限循环 { … }`，根循环不可删除/不可替换。
     这条规则以前只存在于编辑器 UI（lockedRootUid），服务端不强制 ⇒ 模型直接写 AST 就能绕过
     （实测 ailab2 的程序被整段删掉根循环后照样通过校验并导入）。现在编辑器这一侧也显式报错。
     （若树里已经有"缺少固定入口"错误块，则不再重复报一条） */
  var firstBlk = (rootList || [])[0];
  var hasRootErrBlock = false;
  walk(rootList || [], function (n) { if (n && n.t === 'err' && n.p && n.p.code === 'missing_root_loop') hasRootErrBlock = true; });
  if (!hasRootErrBlock && !(firstBlk && firstBlk.t === 'loop' && firstBlk.p && firstBlk.p.mode === 'forever')) {
    push(firstBlk ? firstBlk.id : null, 'missing_root_loop',
      '缺少固定入口：程序根必须是「无限循环 { … }」（根循环不可删除、不可替换）');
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

/* 「技能可用」= ready && hp>costHp && mp>=costMp && sp>=costSp（编译期展开，服务端不需要新节点） */
function skillUsable(idx) {
  var k = 'self.skills[' + idx + ']';
  var a = cmpN('>=', getP('self.mp'), getP(k + '.costMp'));
  var b = cmpN('>=', getP('self.sp'), getP(k + '.costSp'));
  var c = cmpN('>', getP('self.hp'), getP(k + '.costHp'));
  return logicN('and', logicN('and', logicN('and', getP(k + '.ready'), a), b), c);
}

/* 条件 → 布尔表达式 */
function condExpr(node) {
  switch (node.t) {
    case 'hp': {
      var num = node.p.who === 'foe' ? 'enemy.hp' : 'self.hp';
      var den = node.p.who === 'foe' ? 'enemy.maxHp' : 'self.maxHp';
      return cmpN(node.p.op, PCT(num, den), lit(Number(node.p.thr) / 100)); // cl:100（百分比换算）
    }
    case 'facing':
      return cmpN('==', getP('self.facing'), lit(node.p.dir === 'back' ? -1 : 1));
    case 'gap':
      return cmpN(node.p.op, GAP(), lit(Number(node.p.n)));
    case 'random':
      return { type: 'random', prob: lit(Number(node.p.pct) / 100) }; // cl:100（百分比换算）
    case 'usable':
      return skillUsable(Number(node.p.slot) - 1);
    default:
      return lit(false);
  }
}

/* 条件组（第一条 + 后续每条带 且/或）→ 左结合布尔表达式 */
function condGroupExpr(group) {
  var items = (group && group.items) || [];
  if (!items.length) return null;
  var acc = condExpr(items[0].node);
  for (var i = 1; i < items.length; i += 1) {
    acc = logicN(items[i].op === 'or' ? 'or' : 'and', acc, condExpr(items[i].node));
  }
  return acc;
}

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

  flow.dups.forEach(function (n) { err(n.id, '标记 ' + ROMAN[n.p.label] + ' 在同一个逻辑块里重复了（每种标记最多一个）'); });
  flow.unresolved.forEach(function (n) {
    err(n.id, '跳转到 ' + ROMAN[n.p.label] + '，但没有哪个外层逻辑块定义了『标记 ' + ROMAN[n.p.label] + '』');
  });

  /* 分支（seq）：ownerUid 用于把"分支缺少动作"这类错误挂回所属积木；
     defaultWait=true 时空分支补一个『等待』（释放技能的两个开口槽用这条——服务端每个分支都要有 action） */
  function blockSeq(list, path, inLoop, ownerUid, defaultWait) {
    if (ownerUid) map[path] = ownerUid;
    var stmts = emitList(list || [], path, inLoop, 0);
    if (defaultWait && stmts.length === 0) stmts = [actN('wait')];
    return seqN(stmts);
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
      case 'err': {
        /* 错误块：编译直接失败（"编造的节点/动作"不可能被编译成能跑的程序） */
        err(n.id, (n.p && n.p.text) ? n.p.text : '未知节点');
        return null;
      }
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
          cond: skillUsable(idx),
          then: seqN([{ type: 'if', cond: inRange, then: seqN([fire]), else: outSeq }]),
          else: failSeq
        };
      }
      case 'if': {
        var cond = condGroupExpr(n.cond);
        if (!cond) { err(n.id, '『如果』的条件槽是空的'); cond = lit(true); }
        map[path + '.expr'] = n.id;
        return {
          type: 'if', cond: cond,
          then: blockSeq(n.slots.then, path + '.then', inLoop, n.id),
          else: blockSeq(n.slots.else, path + '.else', inLoop, n.id)
        };
      }
      case 'ifloop': {
        var c2 = condGroupExpr(n.cond);
        if (!c2) { err(n.id, '『如果…则循环』的条件槽是空的'); c2 = lit(true); }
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
function defaultTree() {
  var loop = newNode('loop');
  loop.p.mode = 'forever';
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
  loop.slots.body = [iff];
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
/* 只有缺少 `program.ui`（旧 AI / 别的客户端存的）时才走这里，尽力还原成积木；
   遇到认不出的结构 → 一律落成「等待」并给一条 warning，绝不静默改写语义。 */
function fromProgram(program) {
  var warnings = [];
  if (!program || program.type !== 'program' || !program.body) {
    warnings.push('程序形状不认识，已载入默认程序');
    return { root: defaultTree(), warnings: warnings };
  }
  var root = [];

  function isPcDecl(st) {
    return st && st.type === 'loop' && st.kind === 'count' && st.times && st.times.type === 'literal'
      && st.times.value === 0 && /^__pc/.test(declNameOf(st));
  }
  function declNameOf(st) {
    var body = st && st.body ? (st.body.statements || []) : [];
    var v = body.find(function (x) { return x.type === 'var'; });
    return v ? v.name : '';
  }

  function decList(stmts) {
    var out = [];
    (stmts || []).forEach(function (st) {
      var n = decStmt(st);
      if (Array.isArray(n)) n.forEach(function (x) { if (x) out.push(x); });
      else if (n) out.push(n);
    });
    return out;
  }

  function decBranch(branch) {
    if (!branch) return [];
    if (branch.type === 'seq') return decList(branch.statements);
    return decList([branch]);
  }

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
    /* 2026-11-19：未知动作**不再悄悄落成「等待」**（那会让玩家以为编造的节点还能用），
       改成红色错误块：编辑器一眼看见"未知动作：强制释放"，且这块参与校验。 */
    warnings.push('动作 ' + name + ' 不在引擎词汇表，已标成错误块（不会被悄悄改成等待）');
    return errorNode('未知动作：' + String(name), 'unknown_action');
  }

  function numOf(e) { return e && e.type === 'literal' && typeof e.value === 'number' ? e.value : null; }
  function isGap(e) {
    return e && e.type === 'arith' && e.op === '-' && e.left && e.left.type === 'get'
      && e.left.path === 'enemy.x' && e.right && e.right.type === 'get' && e.right.path === 'self.x';
  }
  function isPct(e, num, den) {
    return e && e.type === 'arith' && e.op === '/' && e.left && e.left.type === 'get' && e.left.path === num
      && e.right && e.right.type === 'get' && e.right.path === den;
  }
  function isSkillUsable(e) {
    /* and(and(and(get ready, mp>=costMp), sp>=costSp), hp>costHp) */
    var parts = [];
    (function flat(x) { if (x && x.type === 'logic') { flat(x.left); flat(x.right); } else if (x) parts.push(x); })(e);
    if (parts.length !== 4) return -1;
    var m = /^self\.skills\[(\d)\]\.ready$/.exec(parts[0].path || '');
    return m ? Number(m[1]) : -1;
  }

  function decCond(e) {
    if (!e) return null;
    var out = [];
    /* 「且/或」是左结合二叉逻辑树：中序拍平后，每个叶子挂在"它那一侧的 op"上 */
    (function rec(x, op) {
      if (x && x.type === 'logic') { rec(x.left, x.op); rec(x.right, x.op); return; }
      var c = decCondSingle(x);
      if (c) out.push({ op: out.length === 0 ? 'and' : (op || 'and'), node: c });
    })(e, 'and');
    if (!out.length) return null;
    return { group: out };
  }

  function decCondSingle(e) {
    if (!e || typeof e !== 'object') return null;
    var si = isSkillUsable(e);
    if (si >= 0) { var u = newNode('usable'); u.p.slot = si + 1; return u; }
    if (e.type === 'cmp') {
      var n = numOf(e.right);
      if (e.left && e.left.type === 'get' && e.left.path === 'self.facing' && (n === 1 || n === -1)) {
        var f = newNode('facing'); f.p.dir = n === -1 ? 'back' : 'toward'; return f;
      }
      if (isPct(e.left, 'self.hp', 'self.maxHp')) {
        var h = newNode('hp'); h.p.who = 'self'; h.p.op = e.op === '>=' ? '>=' : '<='; h.p.thr = pctBucket(n); return h;
      }
      if (isPct(e.left, 'enemy.hp', 'enemy.maxHp')) {
        var h2 = newNode('hp'); h2.p.who = 'foe'; h2.p.op = e.op === '>=' ? '>=' : '<='; h2.p.thr = pctBucket(n); return h2;
      }
      if (isGap(e.left) && n !== null) {
        var g = newNode('gap'); g.p.op = e.op === '>=' ? '>=' : '<='; g.p.n = Math.max(0, Math.min(14, n)); return g;
      }
    }
    if (e.type === 'random') {
      var p = numOf(e.prob);
      var r = newNode('random');
      var ip = Math.round((p === null ? 0.5 : p) * 100);
      r.p.pct = RANDOM_PCTS.reduce(function (a, b) { return Math.abs(b - ip) < Math.abs(a - ip) ? b : a; }, 25);
      return r;
    }
    warnings.push('有一条条件认不出，已落成『自身血量 ≤ 20%』占位');
    return newNode('hp');
  }

  function pctBucket(v) {
    var ip = Math.round((v === null ? 0.2 : v) * 100);
    return HP_THRESHOLDS.reduce(function (a, b) { return Math.abs(b - ip) < Math.abs(a - ip) ? b : a; }, 20);
  }

  /* 「释放技能」的整体形状：if(usable){ if(gap<=range){skill:i} else X } else Y */
  function trySkillPattern(st) {
    if (!st || st.type !== 'if') return null;
    var idx = isSkillUsable(st.cond);
    if (idx < 0) return null;
    var inner = st.then && st.then.type === 'seq' ? st.then.statements[0] : st.then;
    if (!inner || inner.type !== 'if') return null;
    var fire = inner.then && inner.then.type === 'seq' ? inner.then.statements[0] : inner.then;
    if (!fire || fire.type !== 'action' || String(fire.name) !== 'skill:skill' + (idx + 1)) return null;
    var sk = newNode('skill');
    sk.p.slot = idx + 1;
    sk.slots.out = decBranch(inner.else);
    sk.slots.fail = decBranch(st.else);
    return sk;
  }

  function decStmt(st) {
    if (!st || typeof st !== 'object') return null;
    if (st.type === 'action') return actNode(st.name);
    if (st.type === 'break') return newNode('brk');
    if (st.type === 'if') {
      var sk = trySkillPattern(st);
      if (sk) return sk;
      var iff = newNode('if');
      var cg = decCond(st.cond);
      iff.cond = { items: cg && cg.group ? cg.group : [] };
      iff.slots.then = decBranch(st.then);
      iff.slots.else = decBranch(st.else);
      return iff;
    }
    if (st.type === 'loop') {
      if (st.kind === 'while' && st.cond && st.cond.type === 'literal' && st.cond.value === true) {
        var lp = newNode('loop'); lp.p.mode = 'forever';
        lp.slots.body = decBranch(st.body);
        return lp;
      }
      if (st.kind === 'count' && numOf(st.times) !== null) {
        var lp2 = newNode('loop'); lp2.p.mode = 'count'; lp2.p.n = Math.max(1, Math.min(32, numOf(st.times)));
        lp2.slots.body = decBranch(st.body);
        return lp2;
      }
      var il = newNode('ifloop');
      var cg2 = decCond(st.cond);
      il.cond = { items: cg2 && cg2.group ? cg2.group : [] };
      il.slots.body = decBranch(st.body);
      return il;
    }
    if (st.type === 'seq') return decList(st.statements);
    if (st.type === 'var' || st.type === 'set') return null; /* 状态机机械码，不还原成积木 */
    /* 2026-11-19：认不出的节点类型不再"跳过"（跳过 = 程序里有个假节点但界面上看不出来），
       改成红色错误块，位置就是它原来的位置。 */
    warnings.push('有一段结构认不出（' + st.type + '），已标成错误块');
    return errorNode('未知节点：' + String(st.type), 'unknown_node');
  }

  var body = program.body.type === 'seq' ? program.body.statements : [program.body];
  body.forEach(function (st) {
    if (isPcDecl(st)) return; /* PC 声明块 */
    var n = decStmt(st);
    if (Array.isArray(n)) n.forEach(function (x) { if (x) root.push(x); });
    else if (n) root.push(n);
  });
  if (!root.length) root = defaultTree();
  return { root: root, warnings: warnings };
}

/* 载入：优先用随程序保存的 UI 树；没有就反编译
   · 但**先做一次结构体检**（2026-11-19）：程序里有编造的节点/动作、或缺根循环时，不能拿 ui 树
     "看起来正常"地渲染过去 —— 那样界面显示正常、服务端/导入却抓瞎。此时改用 fromProgram（它会把
     问题处画成红色错误块），并在错误块里说明原因。 */
function treeFromProgram(program) {
  var problems = programProblems(program);
  if (problems.length > 0) {
    var dec = fromProgram(program);
    var root = dec.root || [];
    var known = {};
    walk(root, function (n) { if (n && n.t === 'err') known[n.p && n.p.code] = true; });
    problems.forEach(function (p) {
      if (known[p.code]) { known[p.code] = false; return; } /* 位置已被 fromProgram 标出 */
      root.unshift(errorNode(p.text, p.code));
    });
    return { root: root, warnings: dec.warnings || [], problems: problems, ok: false };
  }
  if (program && program.ui && program.ui.version === 1 && Array.isArray(program.ui.root)) {
    var uiRoot = program.ui.root.map(normalizeNode).filter(Boolean);
    if (uiRoot.length) return { root: uiRoot, warnings: [], problems: [], ok: true };
  }
  var out = fromProgram(program);
  out.problems = [];
  out.ok = true;
  return out;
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

/* ============================================================ 9. 导出 */
return {
  DIRS: DIRS, TYPES: TYPES, GROUPS: GROUPS, LABELS: LABELS, ROMAN: ROMAN,
  defOf: function (t) { return TYPES[t] || null; },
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
  validateLocal: validateLocal, validateRemote: validateRemote,
  compile: compile, buildProgram: buildProgram, mapServerErrors: mapServerErrors,
  /* 2026-11-19：错误块 + 结构体检（未知动作/未知节点/未知字段/缺根循环） */
  errorNode: errorNode, programProblems: programProblems, LEGAL_ACTIONS: LEGAL_ACTIONS,
  AST_NODE_TYPES: AST_NODE_TYPES,
  defaultTree: defaultTree, lockedRootUid: lockedRootUid,
  fromProgram: fromProgram, treeFromProgram: treeFromProgram,
  emptyList: function () { return []; }
};
})();

window.AiModel = AiModel;
