/* =====================================================================
   beta-badge.js —— Beta 测试版细横幅（主界面顶部）
   ---------------------------------------------------------------------
   文案：Beta 测试版 · v<version> · 数据可能重置
   版本号不写死：优先 GET /api/v1/version，失败回退 /api/v1/health
   （两者都读 server/data/version.json，单一来源）。

   约束：
     · 只占顶部 24px（细条、半透明），不遮主界面按钮（Hub 顶部按钮从 y=36 开始）
     · 可关闭；关闭状态存 localStorage（键 dl.beta-banner.v1）
     · 关闭后可在「设置 → 关于」里点「重新显示顶部横幅」恢复（BetaBadge.show()）
     · ?beta=1 强制显示（截图/验收用，不改 localStorage 之外的行为）
   ===================================================================== */
'use strict';

(function () {
  var KEY = 'dl.beta-banner.v1';
  var state = {
    version: '', channel: 'beta', buildAt: null,
    el: null, loading: false
  };

  function storageGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storageSet(k, v) {
    try {
      if (v === null) window.localStorage.removeItem(k);
      else window.localStorage.setItem(k, v);
    } catch (e) { /* 隐私模式/禁用存储：横幅仍可用，只是记不住关闭状态 */ }
  }
  function isHidden() { return storageGet(KEY) === '1'; }

  function text() {
    var v = state.version ? ('v' + state.version) : 'v—';
    return 'Beta 测试版 · ' + v + ' · 数据可能重置';
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function paint() {
    if (!state.el) return;
    var span = state.el.querySelector('[data-beta-text]');
    if (span) span.innerHTML = esc(text());
    state.el.title = state.buildAt
      ? ('Beta 测试版 ' + text() + ' · 构建于 ' + state.buildAt)
      : text();
  }

  function mount() {
    if (state.el) { paint(); return state.el; }
    var bar = document.createElement('div');
    bar.id = 'beta-banner';
    bar.className = 'beta-banner';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    bar.innerHTML =
      '<span class="beta-banner-tag">BETA</span>' +
      '<span class="beta-banner-text" data-beta-text>' + esc(text()) + '</span>' +
      '<button type="button" class="beta-banner-close" data-beta-close ' +
        'title="关闭提示（可在 设置 → 关于 重新打开）" aria-label="关闭 Beta 提示">×</button>';
    bar.querySelector('[data-beta-close]').addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      hide();
    });
    document.body.appendChild(bar);
    state.el = bar;
    paint();
    return bar;
  }

  function hide() {
    storageSet(KEY, '1');
    if (state.el && state.el.parentNode) state.el.parentNode.removeChild(state.el);
    state.el = null;
  }

  function show() {
    storageSet(KEY, null);
    mount();
    loadVersion();
    return true;
  }

  /* 版本信息：/api/v1/version 优先，失败再 /health；都失败就保持 v—（不弹错误，不挡操作） */
  function loadVersion() {
    if (state.loading) return;
    state.loading = true;
    function apply(d) {
      if (!d) return false;
      if (d.version) state.version = String(d.version);
      if (d.channel) state.channel = String(d.channel);
      if (d.buildAt) state.buildAt = String(d.buildAt);
      paint();
      return true;
    }
    function viaHealth() {
      if (!window.DL || !DL.get) { state.loading = false; return; }
      DL.get('/api/v1/health', { silent: true, timeoutMs: 5000, noAuthRedirect: true }).then(function (r) {
        state.loading = false;
        if (r && r.ok) apply(r.data);
      });
    }
    if (!window.DL || !DL.get) { state.loading = false; return; }
    DL.get('/api/v1/version', { silent: true, timeoutMs: 5000, noAuthRedirect: true }).then(function (r) {
      if (r && r.ok && apply(r.data)) { state.loading = false; return; }
      viaHealth();
    });
  }

  var force = /(?:^|[?&])beta=1(?:&|$)/.test(window.location.search || '');
  if (force || !isHidden()) {
    mount();
    loadVersion();
  }

  window.BetaBadge = {
    show: show,
    hide: hide,
    isHidden: isHidden,
    version: function () { return state.version; },
    refresh: loadVersion
  };
})();
