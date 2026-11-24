/* =====================================================================
   ai-editor.js —— #/ai AI 编辑器（Scratch 形态）
   ---------------------------------------------------------------------
   形状（用户 2026-11-17 定稿）：
     · 语句块 = 带凹槽/凸起的积木，纵向堆叠；
     · 「如果」「如果…则循环」「循环次数」= C 型块，内部是开口槽（左缘竖线 + 内容缩进）；
     · 「释放技能」= E 型块，一条脊柱上下两个开口槽
        槽 A「无法释放时」     ← 显示顺序 = 判断顺序：先判能不能放（CD/法力/体力/血量）
        槽 B「对方不在射程内时」← 能放但够不着
        空槽默认按「等待」编译（服务端"每条分支都要有 action"因此天然满足）；
     · 条件是椭圆报告块，插进 C 型块头部的椭圆槽；从第二个条件起前面有「且/或」下拉；
     · 参数一律是块上的**真下拉菜单**（2026-11-18 用户要求：点一下展开全部选项，
       点哪个就是哪个，不再点击循环切换）与内联数字框，不弹输入框；
     · 左侧调色板分「基础 / 条件 / 结构」三组，**拖出**即放到目标槽；拖到空白处 = 删除；
     · 拖动时目标槽显示**插入位置横线**（条件槽高亮），可任意嵌套。

   2026-11-21 两处修复：
      1) **语义保真**：反编译认不出的结构由 ai-model 落成「原始条件 / 原始语句」只读节点
         （虚线琥珀色，`⧉ 原始条件：<原样 AST 文本>`）。它们没有任何参数下拉、不可改类型，
         删除时整棵子树一起删，编译/保存时原样写回 —— 不再把条件降级成"自身血量 ≤ 20%"占位。
      2) **条件芯片不再被压成竖排字**：芯片内部 `flex:0 0 auto` + 标签 nowrap（不被挤窄），
         参数单独一层 `.rp-p`（够窄时整体折到第二行）；条件链 `.cond-slot` 整体折行，
         每个「条件 + 紧跟它的且/或」是一个 `.conditem` 折行单元（运算符跟条件同进退）。

   2026-11-18 四条修复（用户原话见 docs 提交说明）：
     1) 参数 → 真下拉菜单（.pdrop / .opdrop + body 上的 .ai-drop 浮层）；
     2) 最外层「循环（无限循环）」= **锁定根**：无删除按钮、无拖动手柄、不能改类型
        （模式下拉换成静态文字 + 🔒 角标），拖动/删除尝试都有 toast + 抖动反馈；
        **根层不再接受任何节点**（节点只能放进循环的开口槽），根层命中回 toast；
     3) 顶部「← 主界面」按钮（.btn.ghost.sm，与其它页同一套）→ #/hub；
     4) 我的 AI 列表：右上角角标 = 该 AI 被哪几份配置引用（I/II/III，与 slots.js 的
        cfgNums 同一口径但代码自带）；每项 ✕ 删除 + 二次确认；
        **正在出战（activeSlotId 那份配置引用的）AI 不能删**：按钮禁用 + 行内写明原因。
   校验：每次增/删/改都跑一次 —— 本地规则（空分支、循环体无动作、跳出越界、标记/跳转配对…）
   立刻出结果；再把编译好的 program 送 `POST /api/v1/me/ai/validate` 拿服务端逐条中文错误，
   错误 path 由 ai-model 的 map 回映射到积木 → 出错块高亮 + 就地提示。
   ===================================================================== */
'use strict';

var AiEditor = (function () {

var M = null;
var S = {
  host: null, active: false,
  root: [], name: '', aiId: null, lockedUid: null,
  list: [], local: [], server: null, tx: 0, timer: 0,
  busy: false, els: null, scroll: 0,
  hotEl: null, lineEl: null,
  /* 出战/引用（需求 4）：cfgRef = aiId → [配置号 1/2/3]；activeNo = 出战配置号 */
  cfgRef: {}, activeNo: 0, cfgOk: false, usage: {}, listErr: false,
  /* 积木数量（2026-11-22）：owned = 仓库里每种节点的拥有数；ownedReady = 仓库是否已读到 */
  owned: {}, ownedReady: false, legacyOnly: false
};

/* ----------------------------------------------------------------- 小工具 */
function el(tag, cls, txt) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined && txt !== null) e.textContent = txt;
  return e;
}
function q(sel, root) { return (root || document).querySelector(sel); }
function depthOf(node) { var d = 0; while (node && node.parentNode) { d += 1; node = node.parentNode; } return d; }
function kindOf(n) { var d = n && M.defOf(n.t); return d ? d.kind : 'stmt'; }
function isCond(n) { var k = kindOf(n); return k === 'cond' || k === 'special'; }

/* ============================================================ 1. 页面骨架 */
function renderShell() {
  var p = el('div', 'ai-page');
  p.innerHTML =
    '<div class="ai-top">' +
      /* 需求 3：AI 屏也能回主界面。位置/样式与仓库/战绩/配置页的「← 主界面」同一套 */
      '<button class="btn ghost sm ai-back" data-act="back">← 主界面</button>' +
      '<span class="ai-title">AI 编辑器</span>' +
      '<input class="ai-name" data-hook="name" maxlength="24" spellcheck="false" placeholder="AI 名称">' +
      '<span class="ai-badge wait" data-hook="badge">…</span>' +
      '<span class="ai-sp"></span>' +
      '<button class="ai-btn" data-act="new">新建</button>' +
      '<button class="ai-btn" data-act="check">重新校验</button>' +
      '<button class="ai-btn" data-act="draft">存为草稿</button>' +
      '<button class="ai-btn primary" data-act="save" data-hook="savebtn">保存</button>' +
    '</div>' +
    '<div class="ai-main">' +
      '<div class="ai-pal" data-hook="pal"></div>' +
      '<div class="ai-canvas" data-hook="canvas"></div>' +
      '<div class="ai-side">' +
        '<div class="ai-side-h">我的 AI</div>' +
        '<div class="ai-list" data-hook="list"><div class="ai-tip">读取中…</div></div>' +
        '<div class="ai-side-h">问题</div>' +
        '<div class="ai-problems" data-hook="problems"></div>' +
      '</div>' +
    '</div>';
  S.host.appendChild(p);

  S.els = {
    page: p,
    name: q('[data-hook=name]', p),
    badge: q('[data-hook=badge]', p),
    savebtn: q('[data-hook=savebtn]', p),
    pal: q('[data-hook=pal]', p),
    canvas: q('[data-hook=canvas]', p),
    list: q('[data-hook=list]', p),
    problems: q('[data-hook=problems]', p)
  };

  S.els.name.value = S.name;
  S.els.name.addEventListener('input', function () { S.name = S.els.name.value; updateBadge(); });

  p.addEventListener('click', function (e) {
    var act = e.target.closest('[data-act]');
    if (act) {
      var a = act.getAttribute('data-act');
      if (a === 'back') { DL.Router.go('hub'); return; }
      if (a === 'new') newAi();
      else if (a === 'check') { scheduleValidate(true); }
      else if (a === 'draft') save('draft');
      else if (a === 'save') save('ready');
      return;
    }
    /* 需求 1：参数一律走真下拉（点开选项列表，选哪个是哪个） */
    var pdl = e.target.closest('.pdrop, .opdrop');
    if (pdl) { openDrop(pdl); return; }
    var del = e.target.closest('.blk-x');
    if (del) { removeByUid(del.getAttribute('data-del')); return; }
    /* 需求 4：列表项的删除入口（先于"点一行 = 打开这个 AI"） */
    var delAi = e.target.closest('.ai-item-x');
    if (delAi) { askDeleteAi(delAi.getAttribute('data-delaid')); return; }
    var ai = e.target.closest('[data-aiid]');
    if (ai) { loadAi(ai.getAttribute('data-aiid')); return; }
    var prob = e.target.closest('[data-problemuid]');
    if (prob) { focusUid(prob.getAttribute('data-problemuid')); return; }
  });

  S.els.canvas.addEventListener('change', function (e) {
    var inp = e.target.closest('.pnum');
    if (!inp) return;
    var box = inp.closest('[data-uid]');
    if (!box) return;
    var node = findNode(S.root, box.getAttribute('data-uid'));
    if (!node) return;
    var spec = paramSpec(node.t, inp.getAttribute('data-p'));
    var v = Number(inp.value);
    if (!isFinite(v)) v = spec && spec.num ? spec.num.min : 0;
    if (spec && spec.num) v = Math.max(spec.num.min, Math.min(spec.num.max, Math.round(v)));
    node.p[inp.getAttribute('data-p')] = v;
    renderProgram();
    scheduleValidate();
  });

  /* 捕获阶段：先于一切页面监听（拖动起点判定 + 下拉层收起） */
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', closeDrop);
  document.addEventListener('scroll', closeDrop, true);
  renderPalette();
}

/* ============================================================ 2. 调色板 */
/* 积木数量（2026-11-22 用户拍板）：每个积木显示「剩余/拥有」
     · 拥有 = 仓库 aiNode 桶里该 nodeId 的堆叠数量之和（基础 5 个恒 ∞，不走仓库）；
     · 剩余 = 拥有 − **本程序里已放的同类型积木数**（口径见 M.countBlocks：编辑器积木实例数）；
     · 剩余 0 → 该积木变暗（仍可见，拖不动）；拥有 0 → 整项不显示。 */
function ownedOfNode(nodeId) {
  if (M.isUnlimited(nodeId)) return Infinity;
  return S.owned[nodeId] || 0;
}
function placedBlocks() {
  return M.countBlocks(S.root, { lockedUid: S.lockedUid });
}

function renderPalette() {
  var pal = S.els && S.els.pal;
  if (!pal) return;
  pal.innerHTML = '';
  var placed = placedBlocks();
  M.GROUPS.forEach(function (g) {
    var box = el('div', 'pal-grp');
    var head = el('div', 'pal-h', g.name);
    var shown = 0;
    g.items.forEach(function (it) {
      var nodeId = it.node || it.t;
      var unlimited = M.isUnlimited(nodeId);
      var own = ownedOfNode(nodeId);
      /* 拥有 0 → 整项不显示（仓库还没读到时先不隐藏，避免首帧把调色板清空） */
      if (!unlimited && S.ownedReady && own <= 0) return;
      var used = placed[nodeId] || 0;
      var left = unlimited ? Infinity : Math.max(0, own - used);
      var label = it.label || (M.defOf(it.t) ? M.defOf(it.t).name : it.t);
      var cls = 'pal-item' + (kindOf({ t: it.t }) === 'stmt' ? ' stmt' : ' cond');
      if (left <= 0) cls += ' off';
      var item = el('div', cls);
      item.setAttribute('data-tpl', it.t);
      item.setAttribute('data-grip', '1');
      item.setAttribute('data-node', nodeId);
      item.setAttribute('data-own', unlimited ? 'inf' : String(own));
      item.setAttribute('data-left', unlimited ? 'inf' : String(left));
      if (left <= 0) item.setAttribute('data-off', '1');
      if (it.preset) item.setAttribute('data-preset', JSON.stringify(it.preset));
      item.setAttribute('data-label', label);
      item.appendChild(el('span', 'pal-t', label));
      var q = M.blockDef(nodeId) ? M.blockDef(nodeId).quality : '';
      if (q) item.setAttribute('data-q', q);
      var cnt = el('span', 'pal-n', unlimited ? '∞'
        : (S.ownedReady ? (left + '/' + own) : '…'));
      item.appendChild(cnt);
      box.appendChild(item);
      shown += 1;
    });
    if (shown === 0) return;
    box.insertBefore(head, box.firstChild);
    pal.appendChild(box);
  });
}

/* ============================================================ 3. 积木渲染 */
function paramSpec(t, key) {
  var d = M.defOf(t);
  if (!d) return null;
  return (d.params || []).filter(function (s) { return s.k === key; })[0] || null;
}

/* 参数控件 —— 2026-11-18：点击循环切换 → **真下拉菜单**（.pdrop / .opdrop + body 上的 .ai-drop 浮层） */
function dropBtn(node, spec) {
  var b = el('button', 'pdrop');
  b.setAttribute('type', 'button');
  b.setAttribute('data-p', spec.k);
  b.textContent = M.paramText(node.t, spec.k, node.p[spec.k]);
  return b;
}

function paramEl(node, sp) {
  if (sp.num) {
    var wrap = el('span', 'pnumwrap');
    var inp = el('input', 'pnum');
    inp.type = 'number';
    inp.min = sp.num.min; inp.max = sp.num.max; inp.step = sp.num.step || 1;
    inp.value = node.p[sp.k];
    inp.setAttribute('data-p', sp.k);
    wrap.appendChild(inp);
    return wrap;
  }
  return dropBtn(node, sp);
}

/* hidden 参数（内部形状标记，如血量条件的 form/frac）不进界面：它们只为"编译回原程序时逐字节一致"存在 */
function visibleParams(t) {
  var d = M.defOf(t);
  return (d && d.params ? d.params : []).filter(function (sp) { return sp.hidden !== true; });
}

function paramRow(node) {
  return visibleParams(node.t).map(function (sp) { return paramEl(node, sp); });
}

function specOf(node, key) {
  var d = M.defOf(node.t);
  return (d.params || []).filter(function (s) { return s.k === key; })[0] || null;
}

/* 语句块 */
function blockEl(node) {
  var d = M.defOf(node.t);
  if (!d) return el('div', 'blk', '?');
  if (isCond(node)) return reporterEl(node);
  /* 「原始语句」= 反编译时认不出的语句位结构：只读块，编译时原样写回，绝不改写 */
  if (d.raw) return rawStmtEl(node);

  /* 需求 2：最外层「循环（无限循环）」= 锁定根 —— 不能删、不能拖、不能改类型 */
  var locked = !!S.lockedUid && node.id === S.lockedUid;

  var wrap = el('div', 'blk blk-' + node.t + (locked ? ' blk-locked' : ''));
  wrap.setAttribute('data-uid', node.id);
  if (locked) wrap.setAttribute('data-locked', '1');

  /* 头部（拖动手柄）—— 锁定的根没有手柄，样式也是"不可拖" */
  var head = el('div', 'blk-h');
  if (!locked) head.setAttribute('data-grip', '1');
  var title = el('span', 'blk-t');
  if (node.t === 'if') title.textContent = '如果';
  else if (node.t === 'ifloop') title.textContent = '如果';
  else if (node.t === 'loop') title.textContent = '循环';
  else title.textContent = M.titleOf(node);
  head.appendChild(title);

  if (node.t === 'if' || node.t === 'ifloop') {
    head.appendChild(condSlot(node));
    head.appendChild(el('span', 'blk-t', node.t === 'if' ? '则' : '则循环'));
  }
  if (node.t === 'loop') {
    if (locked) {
      /* 模式写成静态文字：既不能被切到「次数」，也不给任何可点的参数入口 */
      head.appendChild(el('span', 'blk-lock', '🔒'));
    } else {
      /* 循环：模式下拉 + （次数模式下）内联数字框；标题只说「循环」，避免和模式下拉重复 */
      var modeSpec = specOf(node, 'mode');
      var nSpec = specOf(node, 'n');
      if (modeSpec) head.appendChild(paramEl(node, modeSpec));
      if (node.p.mode === 'count' && nSpec) {
        head.appendChild(paramEl(node, nSpec));
        head.appendChild(el('span', 'blk-t', '次'));
      }
    }
  } else {
    paramRow(node).forEach(function (x) { head.appendChild(x); });
  }

  if (!locked) {
    var x = el('button', 'blk-x', '✕');
    x.setAttribute('data-del', node.id);
    head.appendChild(x);
  }
  wrap.appendChild(head);

  /* 开口槽 */
  if (node.t === 'if') {
    wrap.appendChild(bodySlot(node, 'then'));
    wrap.appendChild(el('div', 'blk-mid', '否则'));
    wrap.appendChild(bodySlot(node, 'else'));
    wrap.appendChild(el('div', 'blk-tail'));
  } else if (node.t === 'ifloop' || node.t === 'loop') {
    wrap.appendChild(bodySlot(node, 'body'));
    wrap.appendChild(el('div', 'blk-tail'));
  } else if (node.t === 'skill') {
    ['fail', 'out'].forEach(function (k) { /* fail = 槽A（先判），out = 槽B */
      var lbl = el('div', 'blk-lbl', (d.slotNames && d.slotNames[k]) || k);
      wrap.appendChild(lbl);
      wrap.appendChild(bodySlot(node, k, true));
    });
    wrap.appendChild(el('div', 'blk-tail'));
  }
  return wrap;
}

function bodySlot(node, key, isSkillSlot) {
  var s = el('div', 'blk-body slot');
  s.setAttribute('data-slot', key);
  s.setAttribute('data-owner', node.id);
  var list = (node.slots && node.slots[key]) || [];
  list.forEach(function (c) { s.appendChild(blockEl(c)); });
  if (!list.length) {
    s.appendChild(el('div', 'slot-empty', ''));
  }
  return s;
}

function condSlot(node) {
  var s = el('span', 'cond-slot');
  s.setAttribute('data-condslot', node.id);
  var items = (node.cond && node.cond.items) || [];
  if (!items.length) s.appendChild(el('span', 'cond-empty', ''));
  items.forEach(function (it, i) {
    /* 「条件 + 紧跟它的 且/或」= 一个折行单元：条件链折行时，运算符跟着**前一个条件**
       留在行尾，不会孤零零掉到下一行行首（运算符的视觉归属永远清楚）。 */
    var cell = el('span', 'conditem');
    cell.appendChild(reporterEl(it.node));
    if (i < items.length - 1) cell.appendChild(opDrop(i + 1, items[i + 1].op));
    s.appendChild(cell);
  });
  return s;
}

/* 「且/或」= 参数，同样是下拉（data-op = 它所连接的下一条条件在 cond.items 里的下标） */
function opDrop(index, op) {
  var b = el('button', 'opdrop', op === 'or' ? '或' : '且');
  b.setAttribute('type', 'button');
  b.setAttribute('data-op', String(index));
  return b;
}

/* 椭圆报告块（条件） */
function reporterEl(node) {
  var d = M.defOf(node.t);
  /* 「原始条件」= 只读芯片：文字原样来自程序，不可编辑 / 不可改类型，
     删除只是把这一颗（连同它的子树）整块拿掉，绝不改写程序 */
  if (d && d.raw) return rawCondEl(node);

  var r = el('span', 'rp rp-' + node.t);
  r.setAttribute('data-uid', node.id);
  r.setAttribute('data-grip', '1');
  r.appendChild(el('span', 'rp-t', M.titleOf(node)));
  /* 参数单独成组：芯片被挤窄时只会**整体折到第二行**，不会把标签压成竖排字 */
  var box = el('span', 'rp-p');
  paramRow(node).forEach(function (x) { box.appendChild(x); });
  r.appendChild(box);
  if (node.id !== S.lockedUid) {
    var x = el('button', 'blk-x', '✕');
    x.setAttribute('data-del', node.id);
    r.appendChild(x);
  }
  return r;
}

/* 「原始条件」只读芯片 */
function rawCondEl(node) {
  var full = M.rawText ? M.rawText(node) : '';
  var r = el('span', 'rp rp-raw');
  r.setAttribute('data-uid', node.id);
  r.setAttribute('data-grip', '1');
  r.setAttribute('data-raw', '1');
  r.appendChild(el('span', 'rp-t', '⧉ 原始条件'));
  r.appendChild(el('span', 'rp-raw-t', full));
  var x = el('button', 'blk-x', '✕');
  x.setAttribute('data-del', node.id);
  r.appendChild(x);
  return r;
}

/* 「原始语句」只读块 */
function rawStmtEl(node) {
  var full = M.rawText ? M.rawText(node) : '';
  var wrap = el('div', 'blk blk-raw');
  wrap.setAttribute('data-uid', node.id);
  wrap.setAttribute('data-raw', '1');
  var head = el('div', 'blk-h');
  head.setAttribute('data-grip', '1');
  head.appendChild(el('span', 'blk-t', '⧉ 原始语句'));
  var t = el('span', 'blk-raw-t', full);
  head.appendChild(t);
  var x = el('button', 'blk-x', '✕');
  x.setAttribute('data-del', node.id);
  head.appendChild(x);
  wrap.appendChild(head);
  return wrap;
}

function renderProgram() {
  if (!S.els) return;
  var cv = S.els.canvas;
  var keep = cv.scrollTop;
  cv.innerHTML = '';
  var holder = el('div', 'ai-rootbox');
  var slot = el('div', 'slot ai-rootslot');
  slot.setAttribute('data-slot', 'root');
  slot.setAttribute('data-owner', '');
  S.root.forEach(function (n) { slot.appendChild(blockEl(n)); });
  if (!S.root.length) slot.appendChild(el('div', 'slot-empty', ''));
  holder.appendChild(slot);
  cv.appendChild(holder);
  cv.scrollTop = keep;
  renderPalette();   /* 放了/删了积木 → 调色板的「剩余」立刻跟着变 */
  applyErrors();
}

/* ============================================================ 4. 错误高亮 */
function errsByUid() {
  var m = {};
  function add(e) {
    if (!e || !e.uid) return;
    (m[e.uid] = m[e.uid] || []).push(e.message);
  }
  S.local.forEach(add);
  if (S.server && !S.server.ok) (S.server.errors || []).forEach(add);
  return m;
}
function applyErrors() {
  var map = errsByUid();
  var nodes = S.els.canvas.querySelectorAll('[data-uid]');
  Array.prototype.forEach.call(nodes, function (box) {
    var uid = box.getAttribute('data-uid');
    var msgs = map[uid];
    var prev = box.querySelector(':scope > .errmsg');
    if (prev) prev.parentNode.removeChild(prev);
    box.classList.toggle('err', !!msgs);
    if (msgs && msgs.length) {
      var d = el('div', 'errmsg', msgs.join('；'));
      box.appendChild(d);
    }
  });
}
function focusUid(uid) {
  var box = S.els.canvas.querySelector('[data-uid="' + uid + '"]');
  if (!box) return;
  box.scrollIntoView({ block: 'center' });
  box.classList.add('flash');
  setTimeout(function () { box.classList.remove('flash'); }, 900);
}

/* ============================================================ 5. 参数交互 */
/* 需求 1：参数一律是**真下拉菜单**（点一下展开全部选项，点哪个就是哪个），
   不再"点一下切到下一个值"。浮层挂在 body 上（position:fixed）：
     · 不会被 .ai-canvas 的 overflow 裁掉；
     · 不参与积木的命中测试，也不影响拖动；
     · #stage 有整倍数缩放（DL.stage()），浮层跟着 scale 才能和积木同字号。 */
var POP = { el: null, anchor: null };

function closeDrop() {
  if (POP.el && POP.el.parentNode) POP.el.parentNode.removeChild(POP.el);
  if (POP.anchor) POP.anchor.classList.remove('open');
  POP.el = null;
  POP.anchor = null;
}

/* 解析一个下拉按钮要展开什么：参数列表（spec.list）或「且/或」 */
function dropSource(anchor) {
  if (anchor.classList.contains('opdrop')) {
    var sl = anchor.closest('[data-condslot]');
    if (!sl) return null;
    var onode = findNode(S.root, sl.getAttribute('data-condslot'));
    var i = Number(anchor.getAttribute('data-op'));
    if (!onode || !onode.cond || !onode.cond.items[i]) return null;
    return {
      node: onode, kind: 'op', key: i, cur: onode.cond.items[i].op,
      items: [{ v: 'and', s: '且' }, { v: 'or', s: '或' }]
    };
  }
  var box = anchor.closest('[data-uid]');
  if (!box) return null;
  var node = findNode(S.root, box.getAttribute('data-uid'));
  if (!node) return null;
  var key = anchor.getAttribute('data-p');
  var spec = paramSpec(node.t, key);
  if (!spec || !spec.list) return null;
  return { node: node, kind: 'param', key: key, cur: node.p[key], items: spec.list };
}

function openDrop(anchor) {
  var reopened = POP.anchor === anchor;
  closeDrop();
  if (reopened) return;                 /* 再点同一个按钮 = 收起 */

  var src = dropSource(anchor);
  if (!src) return;

  var pop = el('div', 'ai-drop');
  pop.setAttribute('data-for', src.kind + ':' + src.key);
  src.items.forEach(function (it) {
    var o = el('button', 'ai-drop-opt' + (it.v === src.cur ? ' on' : ''), it.s);
    o.setAttribute('type', 'button');
    o.setAttribute('data-v', String(it.v));
    if (it.v === src.cur) o.setAttribute('aria-current', 'true');
    o.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      applyDrop(src, it.v);
    });
    pop.appendChild(o);
  });
  document.body.appendChild(pop);

  /* 贴着按钮下沿展开；下方放不下就翻到上沿；右边界再夹一次 */
  var scale = (window.DL && DL.stage) ? (DL.stage() || 1) : 1;
  var r = anchor.getBoundingClientRect();
  pop.style.transformOrigin = 'top left';
  pop.style.transform = 'scale(' + scale + ')';
  pop.style.left = Math.round(r.left) + 'px';
  pop.style.top = Math.round(r.bottom + 3) + 'px';
  var pr = pop.getBoundingClientRect();
  if (pr.bottom > window.innerHeight - 4) {
    pop.style.top = Math.max(4, Math.round(r.top - pr.height - 3)) + 'px';
    pr = pop.getBoundingClientRect();
  }
  if (pr.right > window.innerWidth - 4) {
    pop.style.left = Math.max(4, Math.round(pr.left - (pr.right - window.innerWidth) - 4)) + 'px';
  }

  POP.el = pop;
  POP.anchor = anchor;
  anchor.classList.add('open');
}

function applyDrop(src, v) {
  closeDrop();
  if (!src || !src.node) return;
  if (src.kind === 'op') {
    var it = src.node.cond && src.node.cond.items[src.key];
    if (!it) return;
    it.op = v === 'or' ? 'or' : 'and';
  } else {
    src.node.p[src.key] = v;
    /* 用户手动改了阈值/概率 → 丢掉反编译时记下的"精确比例"，
       否则 20% 改 50% 后编译还会用旧的 0.2（那是保真用的隐藏参数） */
    if (src.key === 'thr' || src.key === 'pct') delete src.node.p.frac;
  }
  renderProgram();
  scheduleValidate();
}

/* ESC 收起下拉（与"再点一次按钮"同一个心智） */
function onKey(e) {
  if (!S.active || !POP.el) return;
  if (e.key === 'Escape') { closeDrop(); }
}

function findNode(list, uid) {
  var hit = null;
  if (uid) M.walk(list, function (n) { if (!hit && n.id === uid) hit = n; });
  return hit;
}

function removeByUid(uid) {
  if (!uid) return;
  if (uid === S.lockedUid) { feedbackLocked(null, '这一块不能删除'); return; }
  M.removeNode(S.root, uid);
  renderProgram();
  scheduleValidate();
}

/* 需求 2 的**明确反馈**：锁定的根被拖动/删除时 toast + 抖动，绝不静默失败 */
var lockTimer = 0;
function feedbackLocked(nodeEl, msg) {
  DL.toast(msg || '这一块不能改动', 'warn', 2400);
  if (!nodeEl) return;
  nodeEl.classList.remove('blk-nope');
  void nodeEl.offsetWidth;             /* 重启动画 */
  nodeEl.classList.add('blk-nope');
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = setTimeout(function () {
    lockTimer = 0;
    if (nodeEl) nodeEl.classList.remove('blk-nope');
  }, 780);
}

/* ============================================================ 6. 拖动 */
var drag = null;

function onDown(e) {
  if (!S.active) return;
  var t = e.target;
  if (!t || !t.closest) return;

  /* 下拉层：点选项照常（它自己的 click 处理）；点别处则收起。
     点同一个按钮不在这里收 —— 交给 click 里的 toggle，否则会"关了又开"。 */
  if (POP.el) {
    if (t.closest('.ai-drop')) return;
    if (!t.closest('.pdrop, .opdrop')) closeDrop();
  }
  if (e.button !== 0) return;
  if (t.closest('.pdrop, .opdrop, .pnum, .blk-x, .ai-name, input, textarea, select')) return;

  /* 需求 2：锁定的最外层循环 —— 拖动尝试要有明确反馈（槽里的子积木不受影响）。
     注意根槽 data-slot="root" 是它的父容器：只有"根槽之外没有更近的开口槽"时才算点在锁上。 */
  var lockedEl = t.closest('[data-locked]');
  if (lockedEl) {
    var nearSlot = t.closest('[data-slot]');
    var inNestedSlot = !!nearSlot && nearSlot.getAttribute('data-slot') !== 'root';
    if (!inNestedSlot) { feedbackLocked(lockedEl); return; }
  }

  var grip = t.closest('[data-grip]');
  if (!grip) return;

  var palItem = t.closest('[data-tpl]');
  var nodeEl = t.closest('[data-uid]');

  if (palItem) {
    /* 数量拦截（2026-11-22）：剩余 0 的积木在**拖拽入口**直接拒绝 —— 不是拖到一半才提示 */
    if (palItem.getAttribute('data-off') === '1' || palItem.getAttribute('data-left') === '0') {
      var nm = palItem.getAttribute('data-label') || '这个积木';
      DL.toast(nm + ' 已经用完了', 'warn', 2200);
      palItem.classList.remove('pal-nope');
      void palItem.offsetWidth;              /* 重启动画 */
      palItem.classList.add('pal-nope');
      setTimeout(function () { palItem.classList.remove('pal-nope'); }, 700);
      return;
    }
    var tpl = palItem.getAttribute('data-tpl');
    var preset = null;
    try { preset = JSON.parse(palItem.getAttribute('data-preset') || 'null'); } catch (err) { preset = null; }
    drag = { kind: 'tpl', tpl: tpl, preset: preset, label: palItem.getAttribute('data-label'), blocked: {} };
  } else if (nodeEl) {
    var uid = nodeEl.getAttribute('data-uid');
    var node = findNode(S.root, uid);
    if (!node) return;
    if (uid === S.lockedUid) { feedbackLocked(nodeEl); return; }
    var blocked = {};
    M.walk([node], function (n) { blocked[n.id] = true; });
    drag = { kind: 'node', uid: uid, node: node, label: M.titleOf(node), blocked: blocked };
  } else {
    return;
  }

  drag.cond = drag.kind === 'tpl' ? (kindOf({ t: drag.tpl }) !== 'stmt') : isCond(drag.node);
  drag.moved = false;
  drag.ghost = el('div', 'drag-ghost' + (drag.cond ? ' cond' : ''), drag.label);
  document.body.appendChild(drag.ghost);
  moveGhost(e.clientX, e.clientY);

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
  e.preventDefault();
}

function moveGhost(x, y) {
  if (!drag || !drag.ghost) return;
  drag.ghost.style.left = (x + 12) + 'px';
  drag.ghost.style.top = (y + 10) + 'px';
}

function onMove(e) {
  if (!drag) return;
  if (!drag.moved) drag.moved = true;
  moveGhost(e.clientX, e.clientY);
  var hit = hitTest(e.clientX, e.clientY);
  showIndicator(hit);
  e.preventDefault();
}

function onUp(e) {
  document.removeEventListener('mousemove', onMove, true);
  document.removeEventListener('mouseup', onUp, true);
  var hit = hitTest(e.clientX, e.clientY);
  clearIndicator();
  if (drag && drag.ghost && drag.ghost.parentNode) drag.ghost.parentNode.removeChild(drag.ghost);

  var d = drag;
  drag = null;
  if (!d) return;

  if (!hit) {
    /* 拖到空白处 = 删除（调色板拖出没放下 = 什么都不做，只给一句"该放哪儿"的提示） */
    if (d.kind === 'node') {
      M.removeNode(S.root, d.uid);
      DL.toast('已移除积木', 'ok');
      renderProgram();
      scheduleValidate();
    } else {
      DL.toast('要放进循环里面', 'warn', 2400);
    }
    return;
  }

  if (hit.type === 'cond') {
    var owner = findNode(S.root, hit.owner);
    if (!owner || !owner.cond) return;
    if (!d.cond) { DL.toast('这里要放条件', 'warn'); return; }
    var cnode = d.kind === 'tpl' ? M.newNode(d.tpl, d.preset) : M.removeNode(S.root, d.uid);
    if (!cnode) return;
    owner.cond.items.push({ op: 'and', node: cnode });
    renderProgram();
    scheduleValidate();
    return;
  }

  /* 语句槽：rare+ 的锁定根循环是**唯一入口**，根层不接受任何节点；
     common 的默认程序是纯 seq（没有锁定根）→ 根层就是普通语句列表，必须允许拖放，
     否则玩家删掉默认的那一块后就没法再往空程序里加东西。 */
  if (d.cond) { DL.toast('条件要放进「如果」里', 'warn'); return; }
  if (hit.key === 'root' && S.lockedUid) {
    DL.toast('要放进循环里面', 'warn', 2400);
    renderProgram();
    scheduleValidate();
    return;
  }
  var ownerNode = hit.owner ? findNode(S.root, hit.owner) : null;
  var newNodeObj;
  var adjust = 0;
  if (d.kind === 'tpl') {
    newNodeObj = M.newNode(d.tpl, d.preset);
  } else {
    var from = M.locate(S.root, d.uid);
    if (from && from.parent && hit.owner && from.parent.id === hit.owner && from.slot === hit.key && from.index < hit.index) {
      adjust = -1;
    }
    newNodeObj = M.removeNode(S.root, d.uid);
  }
  if (!newNodeObj) return;
  M.insertNode(S.root, ownerNode, hit.key === 'root' ? null : hit.key, hit.index + adjust, newNodeObj);
  renderProgram();
  scheduleValidate();
}

/* 命中测试：语句槽（插入下标）与条件槽（整体替换/追加） */
function hitTest(x, y) {
  if (!drag) return null;
  var best = null;

  if (drag.cond) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-condslot]'), function (cs) {
      var owner = cs.getAttribute('data-condslot');
      if (drag.blocked[owner]) return;
      var r = cs.getBoundingClientRect();
      var pad = 8;
      if (x < r.left - pad || x > r.right + pad || y < r.top - pad || y > r.bottom + pad) return;
      var cx = (r.left + r.right) / 2;
      var cy = (r.top + r.bottom) / 2;
      var score = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) - depthOf(cs) * 4;
      if (!best || score < best.score) best = { type: 'cond', owner: owner, score: score, el: cs };
    });
    return best;
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-slot]'), function (slotEl) {
    var owner = slotEl.getAttribute('data-owner') || '';
    if (owner && drag.blocked[owner]) return;
    var r = slotEl.getBoundingClientRect();
    if (x < r.left - 70 || x > r.right + 40) return;
    if (y < r.top - 16 || y > r.bottom + 16) return;

    var kids = Array.prototype.filter.call(slotEl.children, function (c) { return c.classList.contains('blk'); });
    var idx = 0;
    for (var i = 0; i < kids.length; i += 1) {
      var kr = kids[i].getBoundingClientRect();
      if (y > kr.top + kr.height / 2) idx += 1;
    }
    var lineY;
    if (kids.length === 0) lineY = r.top + Math.min(10, r.height / 2);
    else if (idx < kids.length) lineY = kids[idx].getBoundingClientRect().top;
    else lineY = kids[kids.length - 1].getBoundingClientRect().bottom;

    var score = Math.abs(y - lineY) - depthOf(slotEl) * 5;
    /* 根层只做兜底：永远输给真正的开口槽（循环体/如果分支/技能槽） */
    if (slotEl.getAttribute('data-slot') === 'root') score += 240;
    if (!best || score < best.score) {
      best = { type: 'slot', owner: owner || null, key: slotEl.getAttribute('data-slot'), index: idx, score: score, el: slotEl };
    }
  });
  return best;
}

function showIndicator(hit) {
  clearIndicator();
  if (!hit) return;
  if (hit.type === 'cond') {
    hit.el.classList.add('hot');
    S.hotEl = hit.el;
    return;
  }
  /* rare+ 锁定根层不接受节点（也不画插入横线）；common 纯 seq 的根层正常显示 */
  if (hit.key === 'root' && S.lockedUid) return;
  var line = el('div', 'drop-line');
  var kids = Array.prototype.filter.call(hit.el.children, function (c) { return c.classList.contains('blk'); });
  if (hit.index < kids.length) hit.el.insertBefore(line, kids[hit.index]);
  else hit.el.appendChild(line);
  S.lineEl = line;
}

function clearIndicator() {
  if (S.hotEl) { S.hotEl.classList.remove('hot'); S.hotEl = null; }
  if (S.lineEl && S.lineEl.parentNode) S.lineEl.parentNode.removeChild(S.lineEl);
  S.lineEl = null;
}

/* 数量超配（本地预检，口径与服务端一致：每种有数量的积木 ≤ 仓库拥有数；基础 5 个豁免） */
function quotaProblems() {
  var out = [];
  if (!S.ownedReady) return out;
  var placed = placedBlocks();
  Object.keys(placed).forEach(function (id) {
    if (M.isUnlimited(id)) return;
    if (placed[id] > ownedOfNode(id)) out.push({ uid: null, code: 'node_quota', message: '节点不足' });
  });
  return out;
}

/* ============================================================ 7. 校验 */
function scheduleValidate(force) {
  if (!S.active || !S.els) return;
  S.local = M.validateLocal(S.root).concat(quotaProblems());
  renderProblems();
  updateBadge();
  if (S.timer) clearTimeout(S.timer);
  S.timer = setTimeout(runRemote, force ? 0 : 260);
}

/* 随 AI 一起提交/落库的积木用量（权威口径 = 编辑器积木实例数，未经编译重写）：
   · body.nodeCounts  → 服务端配额主判定（本次请求）；
   · program.ui.nodeCounts → 跟着程序一起持久化（下次打开/复查仍可核对）。 */
function attachedCounts(built) {
  var limited = M.limitedCounts(S.root, { lockedUid: S.lockedUid });
  if (built && built.program) {
    if (!built.program.ui) built.program.ui = { version: 1, root: JSON.parse(JSON.stringify(S.root)) };
    built.program.ui.nodeCounts = limited;
  }
  return limited;
}

function runRemote() {
  if (!S.active) return;
  var built = M.buildProgram(S.root);
  var counts = attachedCounts(built);
  var mine = ++S.tx;
  S.busy = true;
  updateBadge();
  DL.post('/api/v1/me/ai/validate', { program: built.program, nodeCounts: counts }, { silent: true }).then(function (r) {
    if (!S.active || mine !== S.tx) return;
    S.busy = false;
    if (r.ok) {
      S.server = { ok: true, warnings: (r.data && r.data.warnings) || [] };
    } else {
      var e = r.error || {};
      var details = Array.isArray(e.details) ? e.details : [];
      S.server = {
        ok: false,
        message: '校验没通过',
        errors: details.length ? M.mapServerErrors(built.map, details)
          : [{ uid: null, message: '校验没通过' }]
      };
    }
    applyErrors();
    renderProblems();
    updateBadge();
  });
}

function totalProblems() {
  var n = S.local.length;
  if (S.server && !S.server.ok) n += (S.server.errors || []).length;
  return n;
}

function updateBadge() {
  if (!S.els) return;
  var badge = S.els.badge;
  var n = totalProblems();
  if (S.busy) { badge.className = 'ai-badge wait'; badge.textContent = '校验中…'; }
  else if (n > 0) { badge.className = 'ai-badge bad'; badge.textContent = '✗ ' + n + ' 个问题'; }
  else if (S.server && S.server.ok) { badge.className = 'ai-badge ok'; badge.textContent = '✓ 校验通过'; }
  else { badge.className = 'ai-badge wait'; badge.textContent = '待校验'; }

  var btn = S.els.savebtn;
  var why = saveBlockedReason();
  btn.disabled = !!why || S.busy;
}

function saveBlockedReason() {
  if (!S.name || !String(S.name).trim()) return '先给 AI 起个名字';
  if (S.local.length) return '还有 ' + S.local.length + ' 个问题';
  if (S.busy) return '正在校验';
  if (S.server && !S.server.ok) return '校验没通过';
  if (!S.server || !S.server.ok) return '还没校验';
  return '';
}

function renderProblems() {
  if (!S.els) return;
  var box = S.els.problems;
  box.innerHTML = '';
  var any = false;
  S.local.forEach(function (e) {
    any = true;
    box.appendChild(problemRow(e.uid, e.message, ''));
  });
  if (S.server && !S.server.ok) {
    (S.server.errors || []).forEach(function (e) {
      any = true;
      box.appendChild(problemRow(e.uid, e.message, ''));
    });
    if (!(S.server.errors || []).length) {
      any = true;
      box.appendChild(problemRow(null, S.server.message || '校验没通过', ''));
    }
  }
  if (!any) {
    var ok = el('div', 'ai-ok', '✓ 没有发现问题');
    box.appendChild(ok);
    if (S.server && S.server.ok && (S.server.warnings || []).length) {
      S.server.warnings.forEach(function (w) {
        box.appendChild(el('div', 'ai-warn', w.message || '有需要注意的地方'));
      });
    }
  }
  updateBadge();
}

function problemRow(uid, msg, tag) {
  var row = el('div', 'ai-prob');
  if (uid) {
    row.setAttribute('data-problemuid', uid);
  }
  if (tag) row.appendChild(el('span', 'ai-prob-tag', tag));
  row.appendChild(el('span', 'ai-prob-txt', msg));
  return row;
}

/* ============================================================ 8. 存取 */
function newAi() {
  /* 2026-11-24：默认程序按段位给 —— common 无 loop（纯 seq），rare+ 用根 loop 外壳。
     段位由 mount 时 GET /me 填入（S.tier，缺省 common：与服务端「段位缺失按最低算」同口径）。 */
  S.root = M.defaultTree(S.tier);
  S.lockedUid = M.lockedRootUid ? M.lockedRootUid(S.root) : (S.root[0] ? S.root[0].id : null);
  S.name = '新 AI';
  S.aiId = null;
  S.server = null;
  if (S.els) {
    S.els.name.value = S.name;
    renderProgram();
    renderList();
  }
  scheduleValidate(true);
}

function loadAi(aiId) {
  var item = null;
  S.list.forEach(function (x) { if (x.aiId === aiId) item = x; });
  if (!item) return;
  var t = M.treeFromProgram(item.program);
  S.root = t.root;
  S.lockedUid = M.lockedRootUid ? M.lockedRootUid(S.root)
    : ((S.root[0] && S.root[0].t === 'loop') ? S.root[0].id : null);
  S.name = item.name || 'AI';
  S.aiId = item.aiId;
  S.server = null;
  if (S.els) S.els.name.value = S.name;
  renderProgram();
  renderList();
  if (t.warnings && t.warnings.length) DL.toast(t.warnings[0], 'warn', 4200);
  else DL.toast('已打开「' + S.name + '」', 'ok');
  scheduleValidate(true);
}

/* ------------------------------------------------- 出战 / 引用角标（需求 4）
   数据源：GET /api/v1/me/configs → 三份配置各自 loadout.ai.aiId（服务端同时保留扁平的
   loadout.aiId，两个形状都读一遍）。activeSlotId 指向的那份 = **正在出战**。
   角标口径与仓库/插件候选的 cfgNums 一致：角标 = 该 AI 被哪几份配置引用（I / II / III）；
   代码自带一份（slots.js 那边是仓库页专用的，不能跨页复用）。 */
var CFG_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };
function romanOf(n) { return CFG_ROMAN[n] || String(n); }
function cfgTextOf(nums) { return (nums || []).map(romanOf).join('/'); }

function aiIdOfLoadout(lo) {
  if (!lo) return '';
  if (lo.ai && typeof lo.ai.aiId === 'string' && lo.ai.aiId) return lo.ai.aiId;
  if (typeof lo.aiId === 'string' && lo.aiId) return lo.aiId;
  return '';
}
/* { aiId: [配置号…] } */
function cfgRefOf(data) {
  var map = {};
  var slots = (data && data.slots) || [];
  slots.forEach(function (cfg, i) {
    if (!cfg) return;
    var aid = aiIdOfLoadout(cfg.loadout);
    if (!aid) return;
    var arr = map[aid] || (map[aid] = []);
    if (arr.indexOf(i + 1) < 0) arr.push(i + 1);
  });
  return map;
}
/* 出战配置号（1 起；拿不到就 0） */
function activeNoOf(data) {
  var slots = (data && data.slots) || [];
  var want = data && data.activeSlotId;
  if (!want) return 0;
  for (var i = 0; i < slots.length; i += 1) if (slots[i] && slots[i].slotId === want) return i + 1;
  return 0;
}

/* 某个 AI 被哪几份配置引用：优先 /me/configs，其次 /me/ai 自带的 usage（兜底） */
function cfgUses(aiId) {
  if (!aiId) return [];
  if (S.cfgRef[aiId] && S.cfgRef[aiId].length) return S.cfgRef[aiId].slice();
  var u = (S.usage && S.usage[aiId]) || [];
  return u.map(function (sid) {
    var m = /^slot(\d+)$/.exec(String(sid));
    return m ? parseInt(m[1], 10) : 0;
  }).filter(Boolean).sort(function (a, b) { return a - b; });
}
/* 正在出战（= 出战配置引用的那个配置号）；0 = 不在出战 */
function deployedIn(aiId) {
  var uses = cfgUses(aiId);
  if (!uses.length) return 0;
  if (!S.activeNo) return 0;
  return uses.indexOf(S.activeNo) >= 0 ? S.activeNo : 0;
}

function renderList() {
  if (!S.els) return;
  var box = S.els.list;
  box.innerHTML = '';
  if (!S.list.length) { box.appendChild(el('div', 'ai-tip', '还没有保存过的 AI')); return; }
  S.list.forEach(function (it) {
    var uses = cfgUses(it.aiId);
    var dep = deployedIn(it.aiId);
    var b = el('div', 'ai-item' + (it.aiId === S.aiId ? ' on' : '') + (uses.length ? ' has-cfg' : ''));
    b.setAttribute('data-aiid', it.aiId);

    if (uses.length) {
      /* 右上角角标：被哪几份配置引用（I / II / III） */
      var mk = el('span', 'cfgmark', cfgTextOf(uses));
      mk.setAttribute('data-cfgmark', '1');
      b.appendChild(mk);
    }

    var main = el('div', 'ai-item-main');
    main.appendChild(el('span', 'ai-item-n', it.name || it.aiId));
    if (dep) main.appendChild(el('span', 'ai-item-why', '出战于配置 ' + romanOf(dep)));
    b.appendChild(main);

    b.appendChild(el('span', 'ai-item-s ' + (it.status === 'draft' ? 'draft' : 'ready'),
      it.status === 'draft' ? '草稿' : '正式'));

    var x = el('button', 'ai-item-x', '✕');
    x.setAttribute('type', 'button');
    x.setAttribute('data-delaid', it.aiId);
    if (dep) {
      x.disabled = true;
      x.classList.add('off');
    }
    b.appendChild(x);

    box.appendChild(b);
  });
}

function fetchList() {
  S.listErr = false;
  return DL.get('/api/v1/me/ai', { silent: true }).then(function (r) {
    if (!S.active) return;
    if (r.ok && r.data) {
      S.list = r.data.items || [];
      S.usage = r.data.usage || {};
    } else {
      S.listErr = true;
    }
  });
}

function fetchCfgRef() {
  return DL.get('/api/v1/me/configs', { silent: true }).then(function (r) {
    if (!S.active) return;
    if (r.ok && r.data) {
      S.cfgRef = cfgRefOf(r.data);
      S.activeNo = activeNoOf(r.data);
      S.cfgOk = true;
    }
  });
}

/* 积木拥有数（2026-11-22）：仓库 aiNode 桶按 nodeId 累加。基础 5 个恒 ∞（不读仓库）。
   读不到（未登录/接口失败）→ ownedReady 保持 false：调色板显示「…」且不隐藏任何项（服务端仍会兜底拦）。
   旧档案兼容：仓库里只有**已下线 id**（54 原语时代存下的堆叠）时同样按"数量未知"处理，
   否则整块调色板会被 0 拥有全部隐藏掉（那些 id 已不对应任何积木）。 */
function fetchWarehouse() {
  return DL.get('/api/v1/me/warehouse', { silent: true }).then(function (r) {
    if (!S.active || !r.ok || !r.data) return;
    var own = {};
    var stacks = (r.data.buckets && r.data.buckets.aiNode) || [];
    var known = 0;
    stacks.forEach(function (st) {
      if (!st || typeof st.nodeId !== 'string') return;
      if (M.blockDef(st.nodeId)) known += 1;
      var c = (typeof st.count === 'number' && st.count > 0) ? st.count : 1;
      own[st.nodeId] = (own[st.nodeId] || 0) + c;
    });
    S.legacyOnly = stacks.length > 0 && known === 0;
    S.owned = own;
    S.ownedReady = !S.legacyOnly;
    renderPalette();
    scheduleValidate();
  });
}

/* 列表 + 出战标记一起刷（两者都回来后只重画一次，避免角标闪一帧） */
function refresh() {
  return Promise.all([fetchList(), fetchCfgRef()]).then(function () {
    if (!S.active || !S.els) return;
    if (S.listErr) { S.els.list.innerHTML = '<div class="ai-tip">读取失败</div>'; return; }
    renderList();
  });
}

/* 需求 4：删除 AI（二次确认；出战中 → 按钮已禁用，这里再兜一次） */
function askDeleteAi(aiId) {
  if (!aiId) return;
  var item = null;
  S.list.forEach(function (x) { if (x.aiId === aiId) item = x; });
  var name = (item && item.name) || aiId;
  var dep = deployedIn(aiId);
  if (dep) {
    DL.toast('这个 AI 正在出战，删不掉', 'warn', 2400);
    return;
  }
  var m = DL.openModal({
    id: 'ai-del', title: '删除 AI', sub: name, width: 420,
    build: function (body) {
      body.innerHTML =
        '<div class="ai-del-q">确定删除「' + DL.esc(name) + '」？</div>' +
        '<div class="ai-del-acts">' +
          '<button class="btn ghost" data-no>取消</button>' +
          '<button class="btn danger" data-yes>删除</button>' +
        '</div>';
      body.querySelector('[data-no]').addEventListener('click', function () { m.close(); });
      body.querySelector('[data-yes]').addEventListener('click', function () {
        m.close();
        doDeleteAi(aiId, name);
      });
    }
  });
}

function doDeleteAi(aiId, name) {
  DL.api('/api/v1/me/ai/' + encodeURIComponent(aiId), { method: 'DELETE', silent: true }).then(function (r) {
    if (!S.active) return;
    if (r.ok) {
      DL.toast('已删除「' + name + '」', 'ok');
      if (S.aiId === aiId) newAi();
      refresh();
      return;
    }
    var e = r.error || {};
    DL.toast(e.code === 'ai_in_use' ? '这个 AI 正在出战，删不掉' : '删除失败', 'err', 3200);
  });
}

function save(status) {
  if (S.busy) return;
  var name = String(S.els.name.value || '').trim();
  if (!name) { DL.toast('先给 AI 起个名字', 'warn'); return; }
  if (status === 'ready') {
    var why = saveBlockedReason();
    if (why) { DL.toast('保存不了：' + why, 'err', 3200); return; }
  }
  S.name = name;
  var built = M.buildProgram(S.root);
  var counts = attachedCounts(built);
  var body = { name: name, program: built.program, status: status, nodeCounts: counts };
  S.busy = true;
  updateBadge();
  var req;
  if (S.aiId) {
    req = DL.api('/api/v1/me/ai/' + encodeURIComponent(S.aiId), { method: 'PUT', body: body, silent: true });
  } else {
    req = DL.post('/api/v1/me/ai', body, { silent: true });
  }
  req.then(function (r) {
    S.busy = false;
    if (r.ok) {
      S.aiId = (r.data && r.data.aiId) || S.aiId;
      DL.toast(status === 'draft' ? '已存为草稿' : '已保存', 'ok');
      refresh();
      updateBadge();
      return;
    }
    var e = r.error || {};
    if (e.code === 'node_quota') { DL.toast('节点不足', 'err', 3200); updateBadge(); return; }
    DL.toast('保存失败', 'err', 3200);
    updateBadge();
  });
}

/* ============================================================ 9. 挂载/卸载 */
function mount(host) {
  M = window.AiModel;
  S.host = host;
  S.active = true;
  if (!M) {
    host.innerHTML = '<div class="ai-page"><div class="ai-fatal">编辑器没加载出来</div></div>';
    return;
  }
  /* 顺序要紧：先建骨架（S.els 才有值），再灌默认程序 → 否则渲染会读到 null。
     2026-11-24：默认程序依赖段位（common 不能带 loop），故先取 /me 再 newAi()。
     GET /me 在 hub 已经拉过（DL.memo 缓存），通常同步命中；失败也照常落 common。 */
  S.root = [];
  S.lockedUid = null;
  S.tier = 'common';
  S.name = '新 AI';
  S.aiId = null;
  S.server = null;
  S.local = [];
  S.list = [];
  S.cfgRef = {};
  S.activeNo = 0;
  S.cfgOk = false;
  S.usage = {};
  S.listErr = false;
  S.owned = {};
  S.ownedReady = false;
  S.legacyOnly = false;
  renderShell();
  renderProgram();
  renderList();
  DL.fetchMe().then(function (r) {
    if (!S.active) return;
    var me = (r.ok && r.data && (r.data.me || r.data)) || null;
    var tier = me && me.progress && me.progress.tier ? me.progress.tier : 'common';
    S.tier = tier;
    newAi();
    fetchWarehouse();
    refresh();
  });
}

function unmount() {
  S.active = false;
  if (S.timer) { clearTimeout(S.timer); S.timer = 0; }
  if (lockTimer) { clearTimeout(lockTimer); lockTimer = 0; }
  if (drag) {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    if (drag.ghost && drag.ghost.parentNode) drag.ghost.parentNode.removeChild(drag.ghost);
    drag = null;
  }
  document.removeEventListener('mousedown', onDown, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', closeDrop);
  document.removeEventListener('scroll', closeDrop, true);
  closeDrop();
  clearIndicator();
  S.els = null;
  S.root = [];
  S.list = [];
  S.server = null;
  S.cfgRef = {};
  S.activeNo = 0;
  S.usage = {};
  S.owned = {};
  S.ownedReady = false;
  S.legacyOnly = false;
  S.host = null;
}

/* 测试/调试钩子（截图脚本用；不参与业务逻辑） */
function _state() {
  var rows = [];
  if (S.els) {
    Array.prototype.forEach.call(S.els.list.querySelectorAll('.ai-item'), function (b) {
      var x = b.querySelector('.ai-item-x');
      var mk = b.querySelector('[data-cfgmark]');
      rows.push({
        aiId: b.getAttribute('data-aiid'),
        cfg: mk ? mk.textContent : '',
        delDisabled: !!(x && x.disabled),
        why: (b.querySelector('.ai-item-why') || {}).textContent || ''
      });
    });
  }
  /* 调色板数量（截图/断言用）：node / label / own / left / off / shown */
  var pal = [];
  if (S.els) {
    Array.prototype.forEach.call(S.els.pal.querySelectorAll('[data-node]'), function (b) {
      pal.push({
        node: b.getAttribute('data-node'),
        label: b.getAttribute('data-label') || '',
        own: b.getAttribute('data-own'),
        left: b.getAttribute('data-left'),
        off: b.getAttribute('data-off') === '1',
        text: (b.querySelector('.pal-n') || {}).textContent || ''
      });
    });
  }
  return {
    name: S.name, aiId: S.aiId, local: S.local, server: S.server,
    tier: S.tier,
    problems: totalProblems(),
    tree: JSON.parse(JSON.stringify(S.root)),
    saveBlocked: saveBlockedReason(),
    badge: S.els ? S.els.badge.textContent : '',
    lockedUid: S.lockedUid,
    cfgRef: JSON.parse(JSON.stringify(S.cfgRef)),
    activeNo: S.activeNo,
    rows: rows,
    popOpen: !!POP.el,
    ownedReady: S.ownedReady,
    legacyOnly: S.legacyOnly,
    owned: JSON.parse(JSON.stringify(S.owned)),
    placed: placedBlocks(),
    limited: M ? M.limitedCounts(S.root, { lockedUid: S.lockedUid }) : {},
    palette: pal
  };
}

return { mount: mount, unmount: unmount, _state: _state };
})();

window.AiEditor = AiEditor;
