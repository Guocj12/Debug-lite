/* =====================================================================
   core.js —— 前端骨架（所有页面共用，后续批次只往上加路由与页面）
   ---------------------------------------------------------------------
   提供：DL.api / DL.Session / DL.Router / DL.modal / DL.toast / DL.bus / DL.fitStage
   ---------------------------------------------------------------------
   接口契约（2026-11-15 用真实请求逐条核对过，见每条注释）：
     成功 = HTTP 200 + {ok:true, data:{...}, log:{...}}
     失败 = HTTP 4xx/5xx + {ok:false, error:{code, message, details:[]}}
     鉴权 = Authorization: Bearer <token>
   ===================================================================== */
'use strict';

var DL = (function () {

/* ------------------------------------------------------------------ 环境 */
/* http:// 下与 battle.html 同源、同目录；file:// 直开时窗口打 XHR 需绝对地址
   （battle.html:4977-4978 同款策略） */
var FILE_MODE = location.protocol === 'file:';
var API_BASE = FILE_MODE ? 'http://127.0.0.1:3000' : '';

/* localStorage 键：token + publicId（battle.html 用 dl.battle.*，这里独立命名空间，
   两个页面共用同一后端会话但不会互相覆盖） */
var LS_TOKEN = 'dl.ui.token';
var LS_PUB = 'dl.ui.publicId';
var LS_SLOT = 'dl.ui.viewedSlot';

/* ------------------------------------------------------------------ 工具 */
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
function pct(v) { return (Math.round(num(v, 0) * 1000) / 10) + '%'; }
function h(tag, cls, html) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

/* ------------------------------------------------------------- 事件总线 */
/* 页面之间只通过事件同步（例如仓库改了 → 主界面仓库角标/配置摘要要跟着变） */
var bus = (function () {
  var m = {};
  return {
    on: function (k, fn) { (m[k] = m[k] || []).push(fn); return fn; },
    off: function (k, fn) { if (!m[k]) return; m[k] = m[k].filter(function (f) { return f !== fn; }); },
    emit: function (k, v) { (m[k] || []).forEach(function (f) { try { f(v); } catch (e) { console.error('[bus]', k, e); } }); }
  };
})();

/* ----------------------------------------------------------------- toast */
var toastWrap = null;
function toast(msg, kind, ms) {
  if (!toastWrap) {
    toastWrap = h('div', 'toasts');
    var stage = document.getElementById('stage') || document.body;
    stage.appendChild(toastWrap);
  }
  var t = h('div', 'toast' + (kind ? ' ' + kind : ''), esc(msg));
  toastWrap.appendChild(t);
  setTimeout(function () {
    t.style.transition = 'opacity .16s linear';
    t.style.opacity = '0';
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 200);
  }, ms === undefined ? 2600 : ms);
  return t;
}

/* --------------------------------------------------------------- session */
var Session = {
  token: function () { return localStorage.getItem(LS_TOKEN) || ''; },
  publicId: function () { return localStorage.getItem(LS_PUB) || ''; },
  viewedSlot: function () { return localStorage.getItem(LS_SLOT) || ''; },
  set: function (data) {
    if (!data) return;
    if (data.token) localStorage.setItem(LS_TOKEN, data.token);
    if (data.publicId) localStorage.setItem(LS_PUB, data.publicId);
  },
  setViewedSlot: function (slotId) { if (slotId) localStorage.setItem(LS_SLOT, slotId); },
  clear: function () {
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_PUB);
  },
  has: function () { return !!Session.token(); }
};

/* ------------------------------------------------------------------- api */
/* 约定：
   · 自动带 Authorization（有 token 时）
   · HTTP 401 → 清会话 + 回 #/login + toast（除非 opts.noAuthRedirect）
   · {ok:false,error} → 默认 toast，并把 error 挂在返回值上；调用方想看细节就传 opts.silent
   · **超时**：默认 30s（opts.timeoutMs 可覆盖，<=0 关闭）→ abort → error.code='timeout'
   · 返回 Promise<{status, ok, data, error, json}>，永不 throw（网络异常折成 status:0） */
/* 为什么要超时（2026-11-23）：此前这条链路**没有上限**——只要服务端迟迟不把响应写完
   （实测 quick/run 在 4 场并发时单场 11.6s，历史样本里还有 13.3s；排队更久时会到几十秒），
   调用方的 .then() 就永远不执行：界面停在「正在匹配对手」，既不进战斗也不报失败。
   abort 后 fetch 会 reject，这里按 'timeout' 返回，与真正的网络错误 'network' 区分开，
   调用方可以给不同的文案（快速对战页就是这么用的）。 */
var API_TIMEOUT_MS = 30000;
function api(path, opts) {
  opts = opts || {};
  var headers = { 'content-type': 'application/json' };
  var t = Session.token();
  if (t) headers.Authorization = 'Bearer ' + t;
  if (opts.headers) for (var k in opts.headers) headers[k] = opts.headers[k];
  var init = { method: opts.method || 'GET', headers: headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);

  var timeoutMs = opts.timeoutMs === undefined ? API_TIMEOUT_MS : opts.timeoutMs;
  var ctrl = null, timer = null, timedOut = false;
  if (timeoutMs > 0 && typeof AbortController === 'function') {
    try { ctrl = new AbortController(); init.signal = ctrl.signal; } catch (e) { ctrl = null; }
    if (ctrl) {
      timer = setTimeout(function () {
        timedOut = true;                 /* 只有本定时器会把它置 true → abort 归因可靠 */
        try { ctrl.abort(); } catch (e) { }
      }, timeoutMs);
    }
  }

  return fetch(API_BASE + path, init).then(function (r) {
    return r.text().then(function (txt) {
      var json = null;
      try { json = txt ? JSON.parse(txt) : null; } catch (e) { json = null; }
      var ok = r.status === 200 && json && json.ok === true;
      var out = { status: r.status, ok: ok, data: ok ? (json.data || {}) : null,
        error: (json && json.error) || null, json: json };

      if (r.status === 401 && !opts.noAuthRedirect) {
        Session.clear();
        invalidate();            /* 身份没了，任何缓存都不能再被当成"当前用户的数据" */
        if (location.hash !== '#/login') location.hash = '#/login';
        toast('会话已失效，请重新登录', 'warn');
        return out;
      }
      if (!ok && !opts.silent) {
        var m = out.error && out.error.message ? out.error.message : '操作没有成功';
        toast(m, 'err');
      }
      return out;
    });
  }).catch(function () {
    if (timedOut) {
      if (!opts.silent) toast('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒没有回应）', 'err');
      return { status: 0, ok: false, data: null, error: { code: 'timeout', message: '请求超时' }, json: null };
    }
    if (!opts.silent) toast('连不上服务器', 'err');
    return { status: 0, ok: false, data: null, error: { code: 'network', message: '网络不可达' }, json: null };
  }).then(function (out) {
    /* 成功/失败/超时都走这里：定时器一律回收，避免悬挂的 setTimeout 在测试里撑住事件循环 */
    if (timer) { clearTimeout(timer); timer = null; }
    return out;
  });
}
/* 常用短写 */
function get(path, opts) { return api(path, opts); }
function post(path, body, opts) {
  opts = opts || {};
  opts.method = 'POST';
  opts.body = body === undefined ? {} : body;
  return api(path, opts);
}

/* ------------------------------------------------------------------ 数据 */
/* 轻缓存：同一批页面反复进出不必重复拉；写操作后 invalidate 对应键。
   注意缓存的是**整个返回信封** {status,ok,data,error}，不是 data，
   否则二次读取会拿到裸 data（ok 字段丢失 → 页面误判为失败）。 */
var cache = {};
function memo(key, path, opts) {
  if (cache[key] && !(opts && opts.force)) return Promise.resolve(cache[key]);
  return get(path, opts).then(function (r) {
    if (r.ok) cache[key] = r;
    return r;
  });
}
function fetchMe(opts) { return memo('me', '/api/v1/me', opts); }
function fetchConfigs(opts) { return memo('configs', '/api/v1/me/configs', opts); }
function fetchWarehouse(opts) { return memo('warehouse', '/api/v1/me/warehouse', opts); }
function invalidate(what) {
  if (!what) { cache = {}; return; }
  [].concat(what).forEach(function (k) { delete cache[k]; });
}

/* ---------------------------------------------------------------- modal */
/* 多层模态栈：openModal 压栈（不关旧层），点遮罩 / ESC / ✕ 都只关**最上面一层**。
   ---------------------------------------------------------------------
   ⚠ 遮罩穿透的根因（2026-11-16 用 CDP 真鼠标事件在 1920×1080 上实测）：
     z-index 只能保证"按下时事件目标是遮罩"，管不住**同一次点击序列里遮罩被摘掉之后**
     剩下的那几个事件 —— 关窗发生在遮罩的 click 上，DOM 当场把 .modal 摘掉，
     紧接着的 pointerdown/pointerup/click（双击的第二下、连点的后续、跨关窗时刻的
     松手）就没有任何东西挡着，直接命中下层 #view 里的 <canvas>；而 hub 的按钮
     命中测试是**在 canvas 上用坐标算出来的**（hub.js hitTest），于是
     "点遮罩关窗" 变成 "关窗 + 顺手按下/触发了下层按钮（设为出战 等）"。
   ---------------------------------------------------------------------
   两道闸门：
     1) 捕获阶段统一拦截（guardPointer）：document 上最先看到事件，弹窗栈非空时，
        凡是不落在**最上层卡片内部**的指针/鼠标/触摸/滚轮事件，一律
        stopPropagation + stopImmediatePropagation —— 页面里任何监听（包括 hub
        的 canvas 命中测试、window 上的兜底 pointerup）都收不到，物理上不可能穿透。
     2) 关窗后的短窗口（SWALLOW_MS）：一次手势常常是 pointerdown→mousedown→
        pointerup→mouseup→click（触摸还多一对 touchstart/touchend），关窗只该消耗
        **一次**；窗口内剩下的尾巴事件照样吃掉，所以双击/连点也不会漏。 */
var modalStack = [];
var swallowUntil = 0;        /* 关窗后这段时间内，指针类事件一律吃掉（不关窗，只吞） */
var SWALLOW_MS = 350;        /* 覆盖快速双击/连点的第二下与松手尾巴 */
var guardOn = false;

function topModal() { return modalStack.length ? modalStack[modalStack.length - 1] : null; }
function modalRoot() {
  var r = document.getElementById('modal-root');
  if (!r) {
    r = h('div', '');
    r.id = 'modal-root';
    document.getElementById('stage').appendChild(r);
  }
  return r;
}
function stopEvent(e) {
  e.stopPropagation();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();
}
/* 事件是否落在**最上层**弹窗的卡片里（卡片里的按钮/滚动照常工作） */
function inTopCard(e) {
  var top = topModal();
  if (!top || !top.el) return false;
  var t = e.target;
  if (!t || !t.closest) return false;
  var card = t.closest('.modal-card');
  return !!(card && top.el.contains(card));
}
var GUARD_EVTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup',
  'click', 'dblclick', 'auxclick', 'touchstart', 'touchend', 'contextmenu', 'wheel'];

function guardPointer(e) {
  /* Beta 横幅固定在最上层（z-index 高于 stage 内所有弹窗），它是**全局控件**，
     不是"弹窗外区域"：命中横幅时不吞事件、也不关弹窗，否则横幅的关闭按钮在有弹窗时点不动。 */
  var bt = e.target;
  if (bt && bt.closest && bt.closest('#beta-banner')) return;
  var top = topModal();
  if (top && inTopCard(e)) return;                  /* 卡片内部：不干预 */
  var now = Date.now();
  if (now < swallowUntil) { stopEvent(e); return; }  /* 关窗后的尾巴：只吞，不再关 */
  if (!top) return;                                 /* 没弹窗、也不在窗口内 → 放行 */
  /* 遮罩（以及卡片之外的任何位置）：整条事件链吃掉，并且只关最上面一层 */
  stopEvent(e);
  if (e.type === 'pointerdown' || e.type === 'mousedown' || e.type === 'touchstart') {
    swallowUntil = now + SWALLOW_MS;
    closeModal();                                   /* 一次一层 */
  }
}
/* ESC 一次关一层；关完同样进吞事件窗口（否则 ESC 后紧接的点击会落到下层） */
function onModalKey(e) {
  if (!modalStack.length) return;
  if (e.key !== 'Escape') return;
  var t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  e.preventDefault();
  stopEvent(e);
  swallowUntil = Date.now() + SWALLOW_MS;
  closeModal();
}
function installGuard() {
  if (guardOn) return;
  guardOn = true;
  /* capture:true —— document 是冒泡链上最外层，捕获阶段先于任何页面监听执行 */
  GUARD_EVTS.forEach(function (t) { document.addEventListener(t, guardPointer, true); });
  document.addEventListener('keydown', onModalKey, true);
}
function closeModal(id) {
  if (!modalStack.length) return;
  var idx = modalStack.length - 1;
  if (id) {
    idx = -1;
    for (var i = modalStack.length - 1; i >= 0; i--) {
      if (modalStack[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return;
  }
  var st = modalStack[idx];
  modalStack.splice(idx, 1);
  if (st.el && st.el.parentNode) st.el.parentNode.removeChild(st.el);
  /* 任何关闭路径（遮罩 / ✕ / ESC / 程序调用）都给一次"事件静默期"：
     摘掉 DOM 之后同一串手势的余波不许落到下层 */
  swallowUntil = Date.now() + SWALLOW_MS;
  if (st.onClose) { try { st.onClose(); } catch (e) { console.error('[modal]', e); } }
}
/* 换路由：整栈清掉（onClose 不回调，与旧行为一致；DOM 里不留半截弹层） */
function dropModals() {
  modalStack.length = 0;
  swallowUntil = 0;
  var r = document.getElementById('modal-root');
  if (r) r.innerHTML = '';
}
function openModal(o) {
  o = o || {};
  installGuard();
  var root = modalRoot();
  var wrap = h('div', 'modal');
  wrap.innerHTML =
    '<div class="modal-mask"></div>' +
    '<div class="modal-card" role="dialog" aria-modal="true">' +
      '<div class="modal-head">' +
        '<span class="modal-title">' + esc(o.title || '') + '</span>' +
        (o.sub ? '<span class="modal-sub">' + esc(o.sub) + '</span>' : '') +
        '<span class="spacer"></span>' +
        '<div class="modal-x" role="button" tabindex="0">✕</div>' +
      '</div>' +
      '<div class="modal-body"></div>' +
    '</div>';
  var card = wrap.querySelector('.modal-card');
  if (o.width) card.style.width = o.width + 'px';
  if (o.height) card.style.height = o.height + 'px';
  var body = wrap.querySelector('.modal-body');
  root.appendChild(wrap);

  wrap.dataset.id = o.id || 'modal';
  /* 遮罩的 click 保底：正常路径已被 guardPointer 在捕获阶段吃掉（关窗并吃事件）；
     这里只兜"捕获阶段没跑到"的极端情况（例如合成事件），行为一致：只关一层。 */
  wrap.querySelector('.modal-mask').addEventListener('click', function () {
    var top = topModal();
    if (top && top.el === wrap) { swallowUntil = Date.now() + SWALLOW_MS; closeModal(); }
  });
  wrap.querySelector('.modal-x').addEventListener('click', function () { closeModal(o.id); });

  modalStack.push({ id: o.id || 'modal', el: wrap, onClose: o.onClose });
  swallowUntil = 0;                 /* 新层打开：立刻恢复交互，不吃第一下 */
  if (o.build) o.build(body, wrap);
  return { el: wrap, body: body, close: function () { closeModal(o.id); } };
}

/* --------------------------------------------------------------- router */
/* hash 路由：#/login #/hub #/warehouse #/battle …；未知路由回落 #/hub（需求 2） */
var routes = {};
var current = null;
var routeHost = null;

function host() {
  if (!routeHost) routeHost = document.getElementById('view');
  return routeHost;
}
function parseHash() {
  var hh = (location.hash || '').replace(/^#\/?/, '');
  var qi = hh.indexOf('?');
  var qs = '';
  if (qi >= 0) { qs = hh.slice(qi + 1); hh = hh.slice(0, qi); }
  return { name: hh || '', query: qs };
}
function go(name, replace) {
  var want = '#/' + name;
  if (location.hash === want) { render(); return; }
  if (replace) location.replace(location.pathname + location.search + want);
  else location.hash = want;
}
function render() {
  var r = parseHash();
  var name = r.name || 'hub';
  var def = routes[name];
  /* 未知路由回落主界面，并把地址栏也纠正过去（否则后退/刷新会一直停在死链上） */
  if (!def) {
    if (name !== 'hub') { location.replace(location.pathname + location.search + '#/hub'); return; }
    def = routes.hub;
    if (!def) return;
  }
  if (current && current.name === name && current.def === def && !current.force) return;
  if (current && current.def.unmount) { try { current.def.unmount(); } catch (e) { console.error(e); } }
  var ho = host();
  /* 只清掉非持久层（hub 的画布层自己保留，重新 append 回去） */
  Array.prototype.slice.call(ho.children).forEach(function (c) {
    if (!c.dataset || !c.dataset.persist) ho.removeChild(c);
  });
  current = { name: name, def: def };
  dropModals();
  def.mount(ho, r.query);
  bus.emit('route', { name: name, query: r.query });
}
function addRoute(name, def) { routes[name] = def; }
function startRouter() {
  window.addEventListener('hashchange', render);
  render();
}

/* ---------------------------------------------------------------- stage */
/* 1280×720 设计面**铺满视口**（不再整数倍留黑边）：
     raw  = min(vw/1280, vh/720)                  CSS 倍数
     devW = round(1280 × raw × dpr)               吸附到整设备像素
     s    = devW / (1280 × dpr)                   回算 CSS 倍数（≠raw，但设备像素是整数）
   为什么这样不会糊：canvas 的 backing 按 s×dpr（= 每设计像素多少设备像素）开，
   pxdraw/pixfont 里所有图元的坐标都**乘 s×dpr 后取整**（见 PXD.setScale），
   于是"设计像素 → 设备像素"的每一步都落在整数格上，没有半像素插值；
   1920×1080/dpr=1 时 s = 1.5、backing 正好 1920×1080，画面铺满且干净。 */
var stageScale = 1;
function fitStage() {
  var stage = document.getElementById('stage');
  if (!stage) return 1;
  var dpr = Math.min(3, window.devicePixelRatio || 1);
  var vw = window.innerWidth, vh = window.innerHeight;
  var raw = Math.min(vw / 1280, vh / 720);
  if (!(raw > 0)) raw = 1;
  var devW = Math.max(1, Math.round(1280 * raw * dpr));
  var s = devW / (1280 * dpr);
  var w = 1280 * s, hgt = 720 * s;
  /* 居中偏移也吸附到整设备像素，否则整幅画布会被半像素平移（一样会糊） */
  var tx = Math.round((vw - w) / 2 * dpr) / dpr;
  var ty = Math.round((vh - hgt) / 2 * dpr) / dpr;
  stage.style.width = '1280px';
  stage.style.height = '720px';
  stage.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + s + ')';
  stage.dataset.scale = String(s);
  stageScale = s;
  bus.emit('stage', s);
  return s;
}
/* 每设计像素多少个设备像素：canvas backing 与图元取整都用它 */
function uiScale() {
  return stageScale * Math.min(3, window.devicePixelRatio || 1);
}

/* ----------------------------------------------------------- 全局错误兜底 */
/* 为什么要有（2026-11-23：「点快速对战卡死」这一轮的教训）：
   排查这一类"界面还在、但再也不会动"的问题，最贵的是**没有现场**——
   只要有一处异常从事件回调 / promise 回调里漏出去没被接住，页面就停在最后一帧，
   用户看到的就是"卡死"，而我们连一句错误文案都拿不到。
   这里把 window 的 error / unhandledrejection 统一接住：
     · 一律 console.error（保留原始栈，方便以后再抓）
     · 同时在界面上留一张可关掉的错误条（同样的消息 5s 内不重复、最多同时 3 条）
   只做"显示"，不改任何业务流程，也不调用 preventDefault（异常照旧冒到控制台）。 */
var ERR_LIMIT = 3, ERR_DEDUP_MS = 5000, errShown = 0, errLast = {};
/* 多条错误叠在同一个竖排容器里（否则后一条正好压在前一条上，只看得到最后一条） */
function errorStack() {
  var box = document.getElementById('dl-error-stack');
  if (!box) {
    box = document.createElement('div');
    box.id = 'dl-error-stack';
    box.style.cssText = [
      'position:fixed', 'left:16px', 'right:16px', 'bottom:16px', 'z-index:2147483000',
      'display:flex', 'flex-direction:column', 'gap:8px', 'align-items:stretch',
      'max-width:960px', 'margin:0 auto', 'pointer-events:none',
    ].join(';');
    (document.body || document.documentElement).appendChild(box);
  }
  return box;
}
function errorBar(msg, stack) {
  var bar = document.createElement('div');
  bar.className = 'dl-error-bar';
  bar.style.cssText = [
    'padding:10px 12px 8px',
    'background:rgba(24,4,10,.96)', 'border:1px solid #ff5c7a', 'border-radius:4px',
    'box-shadow:0 6px 24px rgba(0,0,0,.55)', 'color:#ffd8e0',
    'font:12px/1.55 ui-monospace,Consolas,monospace', 'pointer-events:auto',
  ].join(';');
  var head = document.createElement('div');
  head.style.cssText = 'display:flex;gap:10px;align-items:flex-start;';
  var txt = document.createElement('div');
  txt.style.cssText = 'flex:1 1 auto;word-break:break-word;color:#ff9db1;font-weight:600;';
  txt.textContent = '界面出错：' + msg;
  var x = document.createElement('button');
  x.textContent = '✕';
  x.title = '关闭';
  x.style.cssText = 'flex:0 0 auto;background:transparent;border:0;color:#ff9db1;cursor:pointer;font:14px/1 ui-monospace,monospace;padding:0 2px;';
  x.addEventListener('click', function () { if (bar.parentNode) bar.parentNode.removeChild(bar); errShown = Math.max(0, errShown - 1); });
  head.appendChild(txt); head.appendChild(x);
  bar.appendChild(head);
  if (stack) {
    var pre = document.createElement('pre');
    pre.style.cssText = 'margin:6px 0 0;max-height:132px;overflow:auto;white-space:pre-wrap;word-break:break-word;color:#c9a3ad;font:11px/1.45 ui-monospace,Consolas,monospace;';
    pre.textContent = String(stack).slice(0, 2000);
    bar.appendChild(pre);
  }
  errorStack().appendChild(bar);
  return bar;
}
/* 对外也可主动上报（页面自己 catch 到但没法恢复时用） */
function reportError(err, where) {
  var msg = err && err.message ? String(err.message) : String(err === undefined ? '未知错误' : err);
  try { console.error('[DL:' + (where || 'error') + ']', err); } catch (e) { }
  var now = Date.now();
  if (errLast[msg] && now - errLast[msg] < ERR_DEDUP_MS) return null;
  errLast[msg] = now;
  if (errShown >= ERR_LIMIT) return null;
  errShown += 1;
  var stack = err && err.stack ? String(err.stack) : '';
  return errorBar(msg, stack);
}
var errorTrapOn = false;
function installErrorTrap() {
  if (errorTrapOn) return;
  errorTrapOn = true;
  /* 资源加载失败（<img>/<script>/<link>）也会走到 window 的 error 事件，
     但它 target 不是 window：只记控制台，不弹错误条（否则一张 404 图就盖住界面）。 */
  window.addEventListener('error', function (ev) {
    if (ev && ev.target && ev.target !== window && ev.target.tagName) {
      try { console.warn('[DL:resource] 资源加载失败', ev.target.tagName, ev.target.src || ev.target.href || ''); } catch (e) { }
      return;
    }
    var err = (ev && ev.error) || null;
    if (!err && ev && ev.message) err = { message: ev.message, stack: (ev.filename || '') + ':' + ev.lineno + ':' + ev.colno };
    reportError(err || { message: '未知脚本错误' }, 'window.onerror');
  }, false);
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev && ev.reason;
    reportError(r || { message: '未处理的 Promise 拒绝' }, 'unhandledrejection');
  }, false);
}

/* --------------------------------------------------------------- boot */
function boot() {
  installErrorTrap();          /* 先装兜底：boot 里任何异常也要看得见 */
  DL.fitStage();
  window.addEventListener('resize', fitStage);
  startRouter();
}

window.DL = {
  FILE_MODE: FILE_MODE, API_BASE: API_BASE,
  api: api, get: get, post: post, API_TIMEOUT_MS: API_TIMEOUT_MS,
  Session: Session, bus: bus, toast: toast,
  openModal: openModal, closeModal: closeModal, closeAllModals: dropModals,
  modalCount: function () { return modalStack.length; },
  Router: { add: addRoute, go: go, render: render, start: startRouter, current: function () { return current; } },
  fetchMe: fetchMe, fetchConfigs: fetchConfigs, fetchWarehouse: fetchWarehouse, invalidate: invalidate,
  esc: esc, clamp: clamp, num: num, pct: pct, h: h,
  fitStage: fitStage, boot: boot, uiScale: uiScale, stage: function () { return stageScale; },
  /* 全局错误兜底：core.js 里已自动装到 window 上；页面也可以主动上报 */
  reportError: reportError, installErrorTrap: installErrorTrap
};
/* 尽早就装（不等 boot）：脚本一加载完就生效，DOMContentLoaded 之前抛的错也能显示 */
try { installErrorTrap(); } catch (e) { }
return window.DL;
})();
