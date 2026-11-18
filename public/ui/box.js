/* =====================================================================
   box.js —— 开箱页（#/box）
   ---------------------------------------------------------------------
   数据（真实请求，随机性归服务端）：
     POST /api/v1/me/box {tier, times:1}
       → {items:[物品…], counts, caps, seed, tier, times, grantId}
       物品形状与仓库一致（kind/quality/templateId…）→ 直接用 iconkit 画动态图标。
   演出（约 1.2–1.6 秒，不做长过场）：
     箱体收紧 → 箱盖弹开 + 环形冲击 → 物品按品质逐个亮起（绿→蓝→紫→橙→青，越高品质光越亮）
   一屏一件事：进页面先看到"箱子 + 开箱按钮"；开完只留"这次掉了什么 + 再开一个"。
   服务端拒绝（点数不足 / 冷却中 / 段位未解锁）的文案原样显示，不自己编。
   ===================================================================== */
'use strict';

var BoxPage = (function () {

var QNAME = { common:'COMMON', rare:'RARE', epic:'EPIC', legendary:'LEGENDARY', mythic:'MYTHIC' };
var TIER_CN = { common:'普通', rare:'稀有', epic:'史诗', legendary:'传说', mythic:'神话' };
/* 包的种类中文（种类源 = 服务端 package-config.json 的 packageKind） */
var PKG_CN = { role:'角色包', skill:'技能包', rolePlugin:'角色插件包', skillPlugin:'技能插件包', aiNode:'AI 节点包' };
var QCOL = { common:'#2ecc71', rare:'#3498db', epic:'#9b59b6', legendary:'#e67e22', mythic:'#1abc9c' };
var QRANK = { common:0, rare:1, epic:2, legendary:3, mythic:4 };
/* 主界面同一套色（battle.html Pal） */
var Pal = {
  ink:'#05060c', cyan:'#3ef2ff', cyanl:'#c9feff', cyand:'#0c6f83',
  mag:'#ff2ad4', magl:'#ffb6f2', acid:'#a6ff2e', acidl:'#e4ffb4',
  amber:'#ffb020', red:'#ff3b54', steel:'#8fa6b8', white:'#f2feff'
};

var CW = 460, CH = 300;                 /* 动画区设计尺寸 */
var S = {
  host: null, phase: 'idle',            /* idle | opening | result */
  t0: 0, t: 0, raf: 0, last: 0, items: [], err: '', tier: 'common', busy: false,
  cv: null, ctx: null, S: 1, icons: [], wait: false
};

function el(tag, cls, html) { return DL.h(tag, cls, html); }

/* --------------------------------------------------------- 箱子动画 */
function boxCtx() {
  if (!S.cv) return null;
  return S.ctx;
}
function drawBox(tt) {
  var g = S.ctx;
  if (!g) return;
  var P = window.PXD;
  P.use(g);
  P.setScale(S.S);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, S.cv.width, S.cv.height);

  var cx = CW / 2, cy = CH / 2 + 16;
  var open = Math.min(1, Math.max(0, (tt - 0.42) / 0.22));     /* 0 → 1 开盖进度 */
  var shake = S.phase === 'idle' ? 0 : (1 - open) * Math.sin(tt * 62) * 4;
  var bust = Math.max(0, (tt - 0.60) / 0.55);

  /* 地面光环 */
  P.ellipseRing(cx, cy + 66, 126, 24, P.A(Pal.cyan, 0.16 + bust * 0.2), 120);
  var pul = 0.5 + 0.5 * Math.sin(tt * 4);
  P.glow(cx, cy, 150, Pal.mag, 0.05 + 0.05 * pul + bust * 0.12);

  /* 箱体 */
  var bw = 152, bh = 90;
  var bx = cx - bw / 2 + shake, by = cy - 8;
  P.chamferFill(bx, by, bw, bh, 14, 'rgba(9,14,22,0.97)');
  P.chamfer(bx, by, bw, bh, 14, P.A(Pal.cyan, 0.55), 1);
  P.R(bx + 12, by + 18, bw - 24, 1, P.A(Pal.cyan, 0.16));
  /* 箱体上的两道加强筋 + 锁扣 */
  P.R(bx + 22, by + 8, 4, bh - 16, P.A(Pal.cyand, 0.9));
  P.R(bx + bw - 26, by + 8, 4, bh - 16, P.A(Pal.cyand, 0.9));
  var lockCol = open > 0.5 ? Pal.amber : Pal.cyanl;
  P.R(cx - 11 + shake, by + bh - 28, 22, 16, P.A(lockCol, 0.85));
  P.R(cx - 4 + shake, by + bh - 23, 8, 7, 'rgba(0,0,0,0.55)');

  /* 箱盖：开盖时向上抬 + 露出内腔的光 */
  var lidY = by - 30 - open * 62;
  var lidH = 34;
  if (open < 0.98) {
    P.chamferFill(bx - 6, lidY, bw + 12, lidH, 12, 'rgba(11,18,28,0.98)');
    P.chamfer(bx - 6, lidY, bw + 12, lidH, 12, P.A(Pal.cyan, 0.6), 1);
    P.R(bx + 16, lidY + 11, bw - 32, 2, P.A(Pal.cyan, 0.3));
    P.R(cx - 14, lidY + 6, 28, 5, P.A(Pal.magl, 0.55));
  }
  if (open > 0.05) {
    /* 内腔：越开越亮（不要铺成一大块白，会盖掉箱子形状） */
    var ih = 6 + open * 10;
    P.R(bx + 10, by - ih + 6, bw - 20, ih, P.A(Pal.cyanl, 0.16 + 0.26 * open));
    P.glow(cx, by + 4, 38 + open * 40, Pal.cyanl, 0.16 + 0.2 * open);
  }

  /* 冲击环 + 放射线（爆开瞬间） */
  if (bust > 0 && bust < 1) {
    for (var i = 0; i < 3; i++) {
      var bp = Math.min(1, bust * 1.2 - i * 0.15);
      if (bp <= 0) continue;
      P.ring(cx, cy, Math.round(36 + bp * 190), P.A(i === 1 ? Pal.mag : Pal.cyanl, 0.45 * (1 - bp)));
    }
    for (var k = 0; k < 16; k++) {
      var a = (k / 16) * Math.PI * 2 + tt * 0.6;
      var r0 = 48 + bust * 50, r1 = 48 + bust * (110 + (k % 3) * 30);
      P.line(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0,
             cx + Math.cos(a) * r1, cy + Math.sin(a) * r1, P.A(Pal.acid, 0.30 * (1 - bust)));
    }
  }
  /* 箱子在爆开后淡出（结果由 DOM 卡片接手） */
  if (bust > 0.35) {
    var fade = Math.min(1, (bust - 0.35) / 0.5);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = 'rgba(5,7,12,' + (fade * 0.85).toFixed(3) + ')';
    g.fillRect(0, 0, S.cv.width, S.cv.height);
  }
}

function tick(now) {
  if (!S.host || !S.cv || !document.body.contains(S.cv)) { S.raf = 0; S.last = 0; return; }
  S.raf = requestAnimationFrame(tick);
  var dt = S.last ? now - S.last : 16;
  S.last = now;
  if (dt > 60) dt = 60;
  S.t += dt / 1000;
  for (var i = 0; i < S.icons.length; i++) { try { S.icons[i](S.t); } catch (e) { } }
  /* 三态各取一个时间点：待机=合拢 / 开箱中=实时 / 结果=保持最后一帧（随后画布让位给结果卡片） */
  var tt = S.phase === 'opening' ? (S.t - S.t0) : 0.06;
  drawBox(tt);
  if (S.phase === 'opening' && (S.t - S.t0) > 1.05) settle();
}

/* 演出结束 → 落到结果面板 + **屏幕正中弹出开包结果弹窗**（需求 2026-11-18 第 5 条）。
   用定时器兜一手：标签页被挂起时 rAF 不走，但结果不能因此永远不出来
   （这是"数据已到、只等动画"的场景）。 */
function settle() {
  if (S.phase !== 'opening' || !S.pending) return;
  var items = S.pending;
  S.pending = null;
  S.items = items;
  S.phase = 'result';
  renderResult();
  showPackResult(items);
}

/* 结果弹窗：网格 = 本次获得的每一件物品的图标（IconKit 动态图标，点图标看详情） */
function showPackResult(items) {
  if (!window.PackModal || !window.PackModal.open) return;
  window.PackModal.open(items, {
    title: '开箱结果',
    sub: (TIER_CN[S.tier] || '') + ' 段位',
    actions: [
      { label: '再开一个', kind: 'primary', on: function () {
          window.PackModal.closeAll();
          if (S.phase !== 'opening') doOpen();
        } },
      { label: '去仓库', on: function () {
          window.PackModal.closeAll();
          DL.Router.go('warehouse');
        } }
    ]
  });
}

/* --------------------------------------------------------------- 绘制 */
function itemCard(it, i) {
  var q = it.quality || 'common';
  var col = QCOL[q] || '#9aa';
  var c = el('div', 'drop q-' + q);
  c.style.cssText = '--qc:' + col + ';animation-delay:' + (i * 0.11).toFixed(2) + 's;';
  var k = DL.uiScale ? DL.uiScale() : 1;
  var size = 76;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(size * k);
  cvs.height = Math.round(size * k);
  cvs.style.cssText = 'width:' + size + 'px;height:' + size + 'px;display:block;';
  var desc = window.IconKit.describe(it);
  var g = cvs.getContext('2d');
  /* 单件图标画崩了只报这一件，不能让整个结果面板挂掉（也不许静默留白） */
  var paint = function (t) {
    try {
      window.IconKit.paint(g, cvs.width, cvs.height, desc, t);
    } catch (e) {
      if (!cvs.__iconWarned) {
        cvs.__iconWarned = 1;
        console.error('[box] 物品图标绘制失败 glyph=' + (desc && desc.glyph) + ' name=' + (it && it.name), e);
      }
    }
  };
  paint(0);
  S.icons.push(paint);
  c.appendChild(cvs);
  var t2 = el('div', 'txt');
  /* 服务端给角色插件的名字里已经带「（3 点）」，品质行就不重复点数 */
  var isPkg = it.kind === 'package';
  t2.innerHTML = '<div class="nm">' + DL.esc(it.name || '') + '</div>' +
    '<div class="q" style="color:' + col + '">' + (QNAME[q] || q) + (isPkg ? ' · 包' : '') + '</div>' +
    (isPkg ? '<div class="cap" style="margin-top:2px;">' +
      DL.esc(PKG_CN[it.packageKind] || it.packageKind || '') +
      (it.qualityPercent !== undefined && it.qualityPercent !== null ? ' · 质量 ' + it.qualityPercent + '%' : '') +
      '</div>' : '');
  c.appendChild(t2);
  return c;
}

/* --------------------------------------------------------------- 页面 */
function render() {
  var host = S.host;
  if (!host) return;
  host.innerHTML = '';
  S.icons = [];
  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">开箱</span>' +
      '<span class="cap" data-tier></span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>';
  var body = el('div', 'page-body box-body');
  var stage = el('div', 'box-stage');
  var cvs = document.createElement('canvas');
  var k = DL.uiScale ? DL.uiScale() : 1;
  S.S = k;
  cvs.width = Math.round(CW * k);
  cvs.height = Math.round(CH * k);
  cvs.style.cssText = 'width:' + CW + 'px;height:' + CH + 'px;display:block;';
  stage.appendChild(cvs);
  S.stage = stage;
  S.cv = cvs;
  S.ctx = cvs.getContext('2d');
  stage.style.display = S.phase === 'result' ? 'none' : '';
  body.appendChild(stage);

  S.resultBox = el('div', 'box-result');
  body.appendChild(S.resultBox);

  var acts = el('div', 'box-acts');
  var openBtn = el('button', 'btn primary lg', '开箱');
  openBtn.addEventListener('click', function () { if (S.phase !== 'opening') doOpen(); });
  acts.appendChild(openBtn);
  S.openBtn = openBtn;
  var toWh = el('button', 'btn ghost', '去仓库');
  toWh.addEventListener('click', function () { DL.Router.go('warehouse'); });
  acts.appendChild(toWh);
  body.appendChild(acts);

  S.errBox = el('div', 'box-err');
  body.appendChild(S.errBox);

  page.appendChild(body);
  host.appendChild(page);
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  var tierEl = page.querySelector('[data-tier]');
  tierEl.textContent = TIER_CN[S.tier] ? (TIER_CN[S.tier] + ' 段位掉落池') : '普通段位掉落池';

  if (S.phase === 'result' && S.items.length) renderResult();
  else if (S.phase !== 'opening') S.phase = 'idle';
  setErr(S.err);
  if (!S.raf) { S.last = 0; S.raf = requestAnimationFrame(tick); }
}

function setErr(msg) {
  S.err = msg || '';
  if (S.errBox) {
    S.errBox.textContent = S.err;
    S.errBox.style.display = S.err ? '' : 'none';
  }
}

function renderResult() {
  var box = S.resultBox;
  if (!box) return;
  if (S.stage) S.stage.style.display = 'none';   /* 结果面板独占这一屏 */
  if (S.openBtn) S.openBtn.textContent = '再开一个';
  box.innerHTML = '';
  if (!S.items.length) {
    box.appendChild(el('div', 'empty', '<div>这一箱是空的</div><div class="cap">再开一个试试</div>'));
    return;
  }
  /* 品质最高的一件说了算：给整组一个"最高档"的描边色 */
  var top = S.items.reduce(function (a, b) { return (QRANK[b.quality] || 0) > (QRANK[a.quality] || 0) ? b : a; }, S.items[0]);
  var pkgN = S.items.filter(function (x) { return x && x.kind === 'package'; }).length;
  var head = el('div', 'drop-head');
  head.innerHTML = '<span class="cap">本次获得 ' + S.items.length + ' 件</span>' +
    (pkgN ? '<span class="cap">含包 ' + pkgN + ' 个</span>' : '') +
    '<span class="cap" style="color:' + (QCOL[top.quality] || '#9aa') + '">最高 ' + (QNAME[top.quality] || '') + '</span>';
  box.appendChild(head);
  var list = el('div', 'drops' + (S.items.length >= 4 ? ' many' : ''));
  S.items.forEach(function (it, i) { list.appendChild(itemCard(it, i)); });
  box.appendChild(list);
  /* 包是在仓库「包」分类里打开的：结果面板只说这一句，入口仍只有仓库那一处 */
  if (pkgN) {
    var tip = el('div', 'cap', '包在仓库「包」分类里打开');
    tip.style.cssText = 'margin-top:8px;letter-spacing:1px;';
    box.appendChild(tip);
  }
}

/* --------------------------------------------------------------- 请求 */
function doOpen() {
  if (S.busy) return;
  S.busy = true;
  setErr('');
  if (S.openBtn) S.openBtn.disabled = true;
  S.phase = 'opening';
  S.t0 = S.t;
  S.items = [];
  S.pending = null;
  if (S.stage) S.stage.style.display = '';
  if (S.openBtn) { S.openBtn.textContent = '开箱中…'; }
  if (S.resultBox) S.resultBox.innerHTML = '';
  DL.post('/api/v1/me/box', { tier: S.tier, times: 1 }, { silent: true }).then(function (r) {
    S.busy = false;
    if (S.openBtn) S.openBtn.disabled = false;   /* 文案等演出走完再变（避免"再开一个"抢在动画前） */
    if (!r.ok) {
      /* 服务端文案原样透出（点数不足 / 冷却中 / 段位未解锁…），然后回到合拢状态 */
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      S.phase = 'idle';
      if (S.openBtn) S.openBtn.textContent = '开箱';
      setErr('开箱失败：' + m);
      DL.toast(m, 'err', 3600);
      return;
    }
    var items = (r.data && r.data.items) || [];
    S.pending = items;
    DL.invalidate(['warehouse', 'me', 'configs']);
    DL.bus.emit('configs:changed');
    /* 数据到了就排一个兜底：动画走满 1.05s 必落地（rAF 被挂起也不会卡住） */
    setTimeout(settle, 1080);
  });
}

/* --------------------------------------------------------------- 入口 */
function mount(host) {
  S.host = host;
  S.phase = 'idle';
  S.items = [];
  S.err = '';
  render();
}
function unmount() {
  if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
  S.icons = [];
  S.cv = null;
  S.ctx = null;
  S.host = null;
}

window.BoxPage = { mount: mount, unmount: unmount };
return window.BoxPage;
})();

/* =====================================================================
   PackModal —— 开包结果弹窗（需求 2026-11-18 第 5 条）
   ---------------------------------------------------------------------
   场景：开箱页 POST /api/v1/me/box、仓库里「打开包」POST /me/warehouse/open-package
         —— 两条路都在**屏幕正中**弹出同一个结果弹窗。
   内容：本次获得的**每一件物品的图标**（复用 IconKit.describe + paint 的动态图标）。
   交互：
     · 点图标 → 弹出该物品的详情（复用仓库那套渲染：Warehouse.detailView）
     · 点遮罩 → 关**一层**：详情 → 结果弹窗 → 关；不得穿透到下层按钮
     · 结果弹窗底部保留「再开一个 / 去仓库」这类动作（由调用方给）
   为什么用 DL.openModal（core.js 的模态栈）而不再造一套遮罩：
     穿透不是 z-index 问题 —— 遮罩在自己的 pointerdown 上关掉一层之后，**同一次手势**
     剩下的 pointerup/click 已经没有任何东西挡着，会落到下层页面的按钮上。
     core.js 的 modalStack + guardPointer() 捕获闸门 + SWALLOW_MS(350) 静默期已经把这件
     事做对了，而且它是**全站唯一一份**闸门：自建第二套闸门在"仓库本身就是一个
     DL 模态"（主界面里的仓库弹窗）时，两套闸门会互相踩 —— 点我自己卡片上的图标，
     core 的闸门会认为"落在最上层卡片之外"从而把下面那层仓库弹窗关掉。
     所以这里复用公开 API（core.js 一行未改）：每一层 = 一个 DL.openModal 层，
     "一次只关一层"直接由模态栈保证。
   ===================================================================== */
var PackModal = (function () {

var LAYER_RESULT = 'pack-result';
var LAYER_DETAIL = 'pack-detail';

var S = { paints: [], raf: 0, last: 0, t: 0, layers: [] };

function el(tag, cls, html) { return DL.h(tag, cls, html); }
function ik() { return window.IconKit; }
function qcolOf(q) { var I = ik(); return (I && I.QCOL && I.QCOL[q]) || '#9aa'; }
function qnameOf(q) { var I = ik(); return (I && I.QNAME && I.QNAME[q]) || q || ''; }

/* 逐帧绘制登记表：records = {cvs, fn}；canvas 一离开文档就自动摘掉（换页/关层不必手工清） */
function addPaint(cvs, fn) {
  S.paints.push({ cvs: cvs, fn: fn });
  if (!S.raf) { S.last = 0; S.raf = requestAnimationFrame(paintLoop); }
}
function paintLoop(now) {
  S.raf = requestAnimationFrame(paintLoop);
  var dt = S.last ? now - S.last : 16;
  S.last = now;
  if (dt > 80) dt = 80;
  S.t += dt / 1000;
  var live = 0;
  for (var i = S.paints.length - 1; i >= 0; i--) {
    var rec = S.paints[i];
    if (!rec.cvs || !rec.cvs.isConnected) { S.paints.splice(i, 1); continue; }
    live++;
    try { rec.fn(S.t); } catch (e) { /* 单件画崩不影响其它图标 */ }
  }
  if (!live) { cancelAnimationFrame(S.raf); S.raf = 0; S.last = 0; }
}

/* 一层 = 一个 DL 模态层；关掉（遮罩 / ✕ / ESC / 程序调用）都会回调到这里。
   只登记**我自己开的**层：仓库弹窗之类的别层不属于我，关它们会让下面的页面塌掉。 */
function layer(kind, o) {
  var h = DL.openModal({
    id: kind,
    title: o.title || '',
    sub: o.sub || '',
    width: o.width,
    height: o.height,
    onClose: function () {
      for (var i = S.layers.length - 1; i >= 0; i--) if (S.layers[i] === kind) S.layers.splice(i, 1);
      if (o.onClose) o.onClose();
    },
    build: o.build
  });
  S.layers.push(kind);
  return h;
}

/* ------------------------------------------------------------------ 一层：结果 */
function resultBody(items, opts) {
  var wrap = el('div', 'pack-result');
  var list = items || [];
  var top = list.length ? list.reduce(function (a, b) {
    var ra = (ik().QRANK || {})[a.quality] || 0, rb = (ik().QRANK || {})[b.quality] || 0;
    return rb > ra ? b : a;
  }, list[0]) : null;

  var head = el('div', 'pack-head');
  head.innerHTML =
    '<span class="cap">本次获得 <b>' + list.length + '</b> 件</span>' +
    (top ? '<span class="cap" style="color:' + qcolOf(top.quality) + '">最高 ' + DL.esc(qnameOf(top.quality)) + '</span>' : '') +
    '<span class="cap pack-hint">点图标看详情 · 点遮罩关闭</span>';
  wrap.appendChild(head);

  if (!list.length) {
    wrap.appendChild(el('div', 'empty', '<div>这一次没有开出物品</div>'));
  } else {
    var grid = el('div', 'pack-grid');
    list.forEach(function (it, i) { grid.appendChild(tile(it, i)); });
    wrap.appendChild(grid);
  }

  var acts = opts.actions || [];
  if (acts.length) {
    var bar = el('div', 'pack-acts');
    acts.forEach(function (a) {
      var b = el('button', 'btn' + (a.kind === 'primary' ? ' primary' : ' ghost'), DL.esc(a.label));
      b.addEventListener('click', function () { if (a.on) a.on(); });
      bar.appendChild(b);
    });
    wrap.appendChild(bar);
  }
  return wrap;
}

/* 图标格子：点一下 → 该物品详情（不关结果弹窗，详情是压在它上面的一层）。
   画布尺寸按物品种类取 —— 与仓库网格同一套比例（角色 78/技能 216×86/插件·包 60）。
   技能是宽卡，所以那一格在网格里横跨两列（窄格会把技能图标压成一条弧）。 */
var TILE_SZ = {
  role: [76, 76], skill: [176, 70],
  rolePlugin: [64, 64], skillPlugin: [64, 64], package: [64, 64], aiNode: [64, 64]
};

function tile(it, i) {
  var q = it.quality || 'common';
  var col = qcolOf(q);
  var sz = TILE_SZ[it.kind] || [70, 70];
  var wide = sz[0] > 120;
  var b = el('button', 'pack-cell chamfer q-' + q + (wide ? ' wide' : ''));
  b.style.cssText = '--qc:' + col + ';animation-delay:' + (i * 0.05).toFixed(2) + 's;';
  b.title = it.name || '';
  b.setAttribute('data-uid', it.uid || '');

  var k = DL.uiScale ? DL.uiScale() : 1;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(sz[0] * k);
  cvs.height = Math.round(sz[1] * k);
  cvs.style.cssText = 'width:' + sz[0] + 'px;height:' + sz[1] + 'px;display:block;';
  var desc = null;
  try { desc = ik().describe(it); } catch (e) { desc = null; console.error('[pack] describe 失败', e); }
  var paint = function (t) {
    if (!desc) return;
    try { ik().paint(cvs.getContext('2d'), cvs.width, cvs.height, desc, t); }
    catch (e) {
      if (!cvs.__iconWarned) {
        cvs.__iconWarned = 1;
        console.error('[pack] 物品图标绘制失败 glyph=' + (desc && desc.glyph) + ' name=' + (it && it.name), e);
      }
    }
  };
  paint(0);
  addPaint(cvs, paint);
  b.appendChild(cvs);

  var nm = el('div', 'nm');
  nm.textContent = it.name || '物品';
  if (wide) nm.style.width = '176px';
  b.appendChild(nm);
  var qt = el('div', 'q');
  qt.textContent = qnameOf(q) + (it.kind === 'package' ? ' · 包' : '');
  qt.style.color = col;
  b.appendChild(qt);

  b.addEventListener('click', function () { openDetail(it); });
  return b;
}

/* ---------------------------------------------------------------- 二层：详情 */
function openDetail(it) {
  var W = window.Warehouse;
  var v = null;
  if (W && W.detailView) {
    try { v = W.detailView(it, { actions: false }); } catch (e) { console.error('[pack] 详情渲染失败', e); v = null; }
  }
  layer(LAYER_DETAIL, {
    title: it.name || '物品详情',
    sub: qnameOf(it.quality || 'common'),
    width: 440,
    onClose: function () { /* canvas 离开文档后 paint 循环会自己摘掉，这里无事可做 */ },
    build: function (body) {
      if (v && v.el) { body.appendChild(v.el); }
      else {
        body.appendChild(el('div', 'empty', '<div>' + DL.esc(it.name || '物品') + '</div>'
          + '<div class="cap">这件物品没有更多细节</div>'));
      }
    }
  });
  if (v && v.icon) {
    var cvs = v.icon;
    var paint = function (t) { if (W && W.paintIconOn) W.paintIconOn(cvs, t); };
    paint(0);
    addPaint(cvs, paint);
  }
}

/* -------------------------------------------------------------------- 对外 */
function open(items, opts) {
  opts = opts || {};
  closeAll();
  layer(LAYER_RESULT, {
    title: opts.title || '开包结果',
    sub: opts.sub || '',
    width: opts.width || 660,
    build: function (body) { body.appendChild(resultBody(items || [], opts)); }
  });
}

/* 程序化关掉**我自己**开的那几层：从最上层往下（一次一层，与点遮罩同一语义）。
   注意不要碰别人的模态（主界面里的仓库弹窗就在我们下面）。 */
function closeAll() {
  while (S.layers.length) {
    var kind = S.layers[S.layers.length - 1];
    var before = S.layers.length;
    DL.closeModal(kind);                 /* 关不掉（DOM 已被换页清掉）也不能死循环 */
    if (S.layers.length >= before) S.layers.pop();
  }
  S.paints.length = 0;
}
function isOpen() {
  return !!document.querySelector('#modal-root [data-id="' + LAYER_RESULT + '"]')
    || !!document.querySelector('#modal-root [data-id="' + LAYER_DETAIL + '"]');
}

window.PackModal = { open: open, closeAll: closeAll, isOpen: isOpen };
return window.PackModal;
})();
