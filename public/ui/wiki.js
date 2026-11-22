/* =====================================================================
   wiki.js —— 百科（CODEX）弹窗
   ---------------------------------------------------------------------
   入口：主界面右上角「百科」按钮（hub-layout.js 的 btn_wiki → action=wiki-open）
         → Wiki.open()
   结构（全部复用 core.js 的弹窗与 palette.css 的视觉）：
       DL.openModal({ id:'modal_wiki' })            ← 层级/遮罩/ESC/✕ 都走既有那一套
         .wg-head    CODEX · 演示块载入计数
         .wg-nav     两级目录（大类可折叠 / 词条高亮）
         .wg-scroll  正文滚动区（标题 + 正文 + 演示块）
   演示块：正文 HTML 里写 <div data-demo="...">，这里只做三件事
     ① 套上 .wd 外框（标题行 / 懒加载占位）
     ② IntersectionObserver 盯着它，滚进视口才交给 WikiDemos.init()
     ③ 关窗/换词条时 WikiDemos.stopAll() 停掉还在跑的动画
   ===================================================================== */
'use strict';

/* 整页刷新哨兵：切词条只换 DOM，这个值永远不变（验收脚本用它对表） */
window.__WIKI_BOOT__ = (window.__WIKI_BOOT__ || 0) ||
  (Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36));

var Wiki = (function () {

var MODAL_ID = 'modal_wiki';

var S = {
  open: false,
  secId: '', entryId: '',
  navEl: null, scrollEl: null, loadEl: null,
  io: null,                 /* IntersectionObserver（懒加载） */
  demosTotal: 0, demosReady: 0,
  lastFocus: null
};

var DATA = null;
function data() {
  if (!DATA) DATA = window.WIKI || { sections: [] };
  return DATA;
}
function el(tag, cls, html) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}
function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sectionOf(id) {
  var arr = data().sections || [];
  for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
  return null;
}
function entryOf(secId, entryId) {
  var sec = sectionOf(secId);
  if (!sec) return null;
  for (var i = 0; i < (sec.entries || []).length; i++) {
    if (sec.entries[i].id === entryId) return sec.entries[i];
  }
  return null;
}
/* 扁平表（键盘上下移动 / 统计用） */
function flat() {
  var out = [];
  (data().sections || []).forEach(function (sec) {
    (sec.entries || []).forEach(function (en) { out.push({ sec: sec, entry: en }); });
  });
  return out;
}

/* ------------------------------------------------------------- 目录树 */
/* 2026-11-22（用户第 6 条）：目录默认**全部收起**，只显示大类标题。
   · 打开百科：所有大类 closed，正文仍直接给第一条（不让右边空着）
   · 点大类标题：展开 / 收起该大类，其它大类不动
   · 点词条：该大类自动展开 + 词条高亮（markActive 里只展开“当前那一个”）
   · 大类标题在“自己下面有当前词条”时点一下 .has-on，收起状态下也知道读到哪 */
function buildNav() {
  var nav = S.navEl;
  nav.innerHTML = '';
  (data().sections || []).forEach(function (sec) {
    var wrap = el('div', 'wg-sec closed');
    wrap.dataset.sec = sec.id;

    var h = el('button', 'wg-sec-h');
    h.type = 'button';
    h.setAttribute('aria-expanded', 'false');
    h.innerHTML = '<span class="wg-caret">▸</span>' +
      '<span class="wg-sec-t">' + esc(sec.title) + '</span>' +
      (sec.en ? '<span class="wg-sec-en">' + esc(sec.en) + '</span>' : '');
    h.addEventListener('click', function () {
      var closed = wrap.classList.toggle('closed');
      h.querySelector('.wg-caret').textContent = closed ? '▸' : '▾';
      h.setAttribute('aria-expanded', closed ? 'false' : 'true');
      /* 收起时把目录滚回自己这一行，展开后不至于把标题顶出可视区 */
      if (!closed) {
        var nb = nav.getBoundingClientRect(), hb = h.getBoundingClientRect();
        if (hb.top < nb.top) nav.scrollTop += (hb.top - nb.top) - 6;
      }
    });

    var ul = el('ul', 'wg-list');
    (sec.entries || []).forEach(function (en) {
      var li = el('li');
      var b = el('button', 'wg-item' + (en.body ? '' : ' is-empty'));
      b.type = 'button';
      b.dataset.sec = sec.id;
      b.dataset.entry = en.id;
      b.innerHTML = '<span class="wg-dot"></span><span class="wg-item-t">' + esc(en.title) + '</span>';
      b.addEventListener('click', function () { select(sec.id, en.id); });
      li.appendChild(b);
      ul.appendChild(li);
    });

    wrap.appendChild(h);
    wrap.appendChild(ul);
    nav.appendChild(wrap);
  });
}

function markActive(secId, entryId, expand) {
  var nav = S.navEl;
  if (!nav) return;
  Array.prototype.forEach.call(nav.querySelectorAll('.wg-item.on'), function (x) { x.classList.remove('on'); });
  Array.prototype.forEach.call(nav.querySelectorAll('.wg-sec.has-on'), function (x) { x.classList.remove('has-on'); });
  var btn = nav.querySelector('.wg-item[data-sec="' + secId + '"][data-entry="' + entryId + '"]');
  if (!btn) return;
  btn.classList.add('on');
  var sec = btn.closest('.wg-sec');
  if (!sec) return;
  sec.classList.add('has-on');
  /* expand !== false：点词条 / 键盘切词条都展开它这一类 */
  if (expand !== false) {
    sec.classList.remove('closed');
    var h = sec.querySelector('.wg-sec-h .wg-caret');
    if (h) h.textContent = '▾';
    var sh = sec.querySelector('.wg-sec-h');
    if (sh) sh.setAttribute('aria-expanded', 'true');
  }
  /* 目录自己滚到当前项（长目录也不会把高亮项藏起来） */
  var nb = nav.getBoundingClientRect(), bb = btn.getBoundingClientRect();
  if (bb.top < nb.top || bb.bottom > nb.bottom) nav.scrollTop += (bb.top - nb.top) - 8;
}

/* ------------------------------------------------------------- 内容区 */
function setLoadText() {
  if (!S.loadEl) return;
  S.loadEl.innerHTML = '演示块 <b>' + S.demosReady + '</b> / ' + S.demosTotal;
}

function stopDemos() {
  if (S.io) { try { S.io.disconnect(); } catch (e) {} S.io = null; }
  if (window.WikiDemos) WikiDemos.stopAll();
}

function renderEmpty(sec, entry) {
  var sc = S.scrollEl;
  sc.appendChild(el('div', 'wg-empty',
    '<div class="t">尚未编写</div>' +
    '<div class="d">这一条的正文还没写。</div>'));
}

/* 占位高度：按块类型给个"和真块差不多"的高度，懒加载时版式不跳 */
var PEND_H = { skill: 344, item: 136, 'ai-node': 268, sandbox: 214, formula: 236, frame: 384 };

/* 给每个 [data-demo] 套外框 + 挂观察器（懒加载的唯一入口） */
function bindDemos(root) {
  var list = root.querySelectorAll('[data-demo]');
  var labels = (window.WikiDemos && WikiDemos.labels) ? WikiDemos.labels() : {};
  S.demosTotal = list.length;
  S.demosReady = 0;

  Array.prototype.forEach.call(list, function (wd) {
    var kind = wd.getAttribute('data-demo') || '';
    var id = wd.getAttribute('data-id') || '';
    var title = wd.getAttribute('data-title') || '';
    wd.classList.add('wd');
    wd.dataset.state = 'pending';
    wd.innerHTML =
      '<div class="wd-h">' +
        '<span class="wd-tag">' + esc(labels[kind] || '演示') + '</span>' +
        (title ? '<span class="wd-t">' + esc(title) + '</span>' : '') +
      '</div>' +
      '<div class="wd-b" style="min-height:' + (PEND_H[kind] || 104) + 'px">' +
        '<span class="wd-load">滚到视口即加载</span>' +
      '</div>';
  });
  setLoadText();

  /* 没有 IntersectionObserver（老内核）→ 直接全初始化，不给空白块 */
  if (!('IntersectionObserver' in window)) {
    Array.prototype.forEach.call(list, function (wd) {
      if (WikiDemos.init(wd)) { S.demosReady++; }
    });
    setLoadText();
    return;
  }

  S.io = new IntersectionObserver(function (ents) {
    ents.forEach(function (en) {
      if (!en.isIntersecting) return;
      var wd = en.target;
      try { S.io.unobserve(wd); } catch (e) {}
      if (window.WikiDemos && WikiDemos.init(wd)) {
        S.demosReady++;
        setLoadText();
      }
      var b = wd.querySelector('.wd-b');
      if (b) b.style.minHeight = '';       /* 真内容接管高度 */
    });
  }, { root: S.scrollEl, rootMargin: '0px 0px -2% 0px', threshold: 0.01 });

  Array.prototype.forEach.call(list, function (wd) { S.io.observe(wd); });
}

function select(secId, entryId, opts) {
  var sec = sectionOf(secId), entry = entryOf(secId, entryId);
  if (!sec || !entry) return;
  S.secId = secId;
  S.entryId = entryId;

  stopDemos();
  var sc = S.scrollEl;
  sc.scrollTop = 0;
  sc.innerHTML = '';

  var head = el('div', '');
  head.innerHTML =
    '<h1 class="wg-h1">' + esc(entry.title) + '</h1>' +
    '<div class="wg-sub">' + esc(sec.title) + (entry.en ? ' · ' + esc(entry.en) : '') + '</div>' +
    '<div class="wg-rule"></div>';
  sc.appendChild(head);

  if (!entry.body) {
    S.demosTotal = 0;
    S.demosReady = 0;
    renderEmpty(sec, entry);
  } else {
    var body = el('div', 'wg-text');
    body.innerHTML = entry.body;
    sc.appendChild(body);
    bindDemos(sc);
  }
  setLoadText();
  markActive(secId, entryId, !(opts && opts.keepClosed));
}

/* ------------------------------------------------------------ 键盘 */
function step(delta) {
  var all = flat();
  if (!all.length) return;
  var idx = -1;
  for (var i = 0; i < all.length; i++) {
    if (all[i].sec.id === S.secId && all[i].entry.id === S.entryId) { idx = i; break; }
  }
  var n = all.length;
  var nx = all[((idx + delta) % n + n) % n];
  select(nx.sec.id, nx.entry.id);
  /* 当前词条所在大类一定是展开的（markActive 刚展开过），所以这个按钮可见可聚焦 */
  var btn = S.navEl && S.navEl.querySelector('.wg-item.on');
  if (btn && btn.offsetParent) btn.focus();
  else { var h = S.navEl && S.navEl.querySelector('.wg-sec.has-on .wg-sec-h'); if (h) h.focus(); }
}

function onKey(e) {
  var tag = e.target && e.target.tagName;
  /* 滑杆 / 输入框里的方向键与 ESC 归控件自己（core.js 也会在这儿放行） */
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    /* 搜索框自己处理 ↑↓/回车/Esc（见 bindSearch），这里不再抢 */
    if (e.target && e.target.closest && e.target.closest('.wg-q')) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    return;
  }
  if (e.key === 'Escape') { e.preventDefault(); close(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); step(1); return; }
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); step(-1); return; }
  if (e.key === 'Home') { e.preventDefault(); var a = flat()[0]; if (a) select(a.sec.id, a.entry.id); return; }
  if (e.key === 'End') {
    e.preventDefault();
    var z = flat(); var l = z[z.length - 1];
    if (l) select(l.sec.id, l.entry.id);
  }
}


/* ------------------------------------------------------------ 搜索
   索引：词条标题 + 大类名 + 正文纯文本（去标签）+ 图鉴物品名
   交互：输入即搜、↑↓ 选、回车跳、Esc 清空；点结果直接跳 */
var IDX = null;
function stripHtml(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function buildIndex() {
  if (IDX) return IDX;
  IDX = [];
  (data().sections || []).forEach(function (sec) {
    (sec.entries || []).forEach(function (en) {
      var text = stripHtml(en.body);
      IDX.push({ sec: sec.id, entry: en.id, secTitle: sec.title, title: en.title, text: text });
    });
  });
  /* 图鉴里的物品名也能搜到（跳到图鉴页） */
  var cx = window.WIKI_CODEX;
  if (cx && cx.items) {
    var cxEntry = null;
    (data().sections || []).forEach(function (sec) {
      if (sec.id !== 'codex') return;
      (sec.entries || []).forEach(function (en) { if (!cxEntry) cxEntry = en; });
    });
    if (cxEntry) {
      Object.keys(cx.items).forEach(function (id) {
        var it = cx.items[id] || {};
        if (!it.name) return;
        IDX.push({
          sec: 'codex', entry: cxEntry.id, secTitle: '图鉴',
          title: it.name + '（物品）', text: [it.kindCn, it.category, it.desc].filter(Boolean).join(' ') + ' ' + id,
          weight: 3
        });
      });
    }
  }
  return IDX;
}
function searchRun(q) {
  var key = String(q || '').trim().toLowerCase();
  if (!key) return [];
  var idx = buildIndex();
  var hit = [];
  idx.forEach(function (row) {
    var title = row.title.toLowerCase();
    var score = -1;
    if (title === key) score = 0;
    else if (title.indexOf(key) === 0) score = 1;
    else if (title.indexOf(key) >= 0) score = 2;
    else if (row.text.toLowerCase().indexOf(key) >= 0) score = 4;
    if (score < 0) return;
    if (row.weight) score += row.weight;
    hit.push({ row: row, score: score });
  });
  hit.sort(function (a, b) {
    if (a.score !== b.score) return a.score - b.score;
    return a.row.title.length - b.row.title.length;
  });
  return hit.slice(0, 12).map(function (x) { return x.row; });
}
function snippet(text, key) {
  var i = text.toLowerCase().indexOf(key);
  if (i < 0) return text.slice(0, 46);
  var a = Math.max(0, i - 16);
  return (a > 0 ? '…' : '') + text.slice(a, i + key.length + 24) + '…';
}
function bindSearch(root) {
  var box = root.querySelector('.wg-q');
  var inp = root.querySelector('.wg-q input');
  var pop = root.querySelector('.wg-res');
  if (!inp || !pop) return;
  var list = [], cursor = -1;

  function closePop() { pop.classList.remove('on'); pop.innerHTML = ''; list = []; cursor = -1; }
  function paint() {
    if (!list.length) { pop.innerHTML = '<div class="wg-res-e">没有匹配的词条</div>'; pop.classList.add('on'); return; }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      html += '<div class="wg-res-i' + (i === cursor ? ' cur' : '') + '" data-i="' + i + '">' +
        '<span class="wg-res-s">' + esc(r.secTitle) + '</span>' +
        '<span class="wg-res-t">' + esc(r.title) + '</span>' +
        '<span class="wg-res-d">' + esc(snippet(r.text, inp.value.trim().toLowerCase())) + '</span>' +
        '</div>';
    }
    pop.innerHTML = html;
    pop.classList.add('on');
  }
  function run() {
    list = searchRun(inp.value);
    cursor = list.length ? 0 : -1;
    paint();
  }
  function go(i) {
    var r = list[i];
    if (!r) return;
    inp.value = '';
    closePop();
    select(r.sec, r.entry);
    var btn = S.navEl && S.navEl.querySelector('.wg-item.on');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) {} }
  }

  inp.addEventListener('input', run);
  inp.addEventListener('focus', function () { if (inp.value.trim()) run(); });
  inp.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (list.length) { cursor = (cursor + 1) % list.length; paint(); } return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (list.length) { cursor = (cursor - 1 + list.length) % list.length; paint(); } return; }
    if (e.key === 'Enter') { e.preventDefault(); if (cursor >= 0) go(cursor); return; }
    if (e.key === 'Escape') { e.preventDefault(); if (pop.classList.contains('on')) { closePop(); } else { inp.value = ''; close(); } return; }
  });
  pop.addEventListener('mousedown', function (e) {
    var it = e.target.closest ? e.target.closest('.wg-res-i') : null;
    if (!it) return;
    e.preventDefault();
    go(parseInt(it.getAttribute('data-i'), 10));
  });
  document.addEventListener('mousedown', function (e) {
    if (!box.contains(e.target)) closePop();
  });
  S.searchEl = inp;
}

/* ------------------------------------------------------------ 打开/关闭 */
function build(body) {
  body.innerHTML = '';
  var all = flat();
  var writing = 0;
  all.forEach(function (x) { if (x.entry.body) writing++; });
  var root = el('div', 'wg');
  root.innerHTML =
    '<div class="wg-head">' +
      '<span class="wg-cap cy">CODEX</span>' +
      '<span class="wg-cap">词条 <b>' + writing + '</b></span>' +
      '<span class="wg-q"><input type="text" placeholder="搜索词条 / 物品" aria-label="搜索百科" autocomplete="off" spellcheck="false"><span class="wg-q-k">Enter</span></span>' +
      '<div class="wg-res" role="listbox"></div>' +
      '<span class="wg-sp"></span>' +
    '</div>' +
    '<div class="wg-body">' +
      '<nav class="wg-nav scroll" role="tree"></nav>' +
      '<div class="wg-doc"><div class="wg-scroll scroll" role="region"></div></div>' +
    '</div>';
  body.appendChild(root);

  S.navEl = root.querySelector('.wg-nav');
  S.scrollEl = root.querySelector('.wg-scroll');
  S.loadEl = root.querySelector('.wg-load');

  buildNav();
  bindSearch(root);
  root.addEventListener('keydown', onKey);

  var first = flat()[0];
  /* keepClosed：打开百科时目录保持全收起（正文照样给第一条），
     用户点大类标题才展开那一类；点词条时 markActive 会展开它自己那一类 */
  if (first) select(first.sec.id, first.entry.id, { keepClosed: true });
}

function open() {
  if (S.open) return;
  if (!window.DL) return;
  S.open = true;
  S.lastFocus = document.activeElement;
  DL.openModal({
    id: MODAL_ID,
    title: '百科 / CODEX',
    sub: 'WIKI',
    width: 1180,
    height: 648,
    onClose: function () {
      S.open = false;
      stopDemos();
      S.navEl = S.scrollEl = S.loadEl = null;
      if (S.lastFocus && S.lastFocus.focus) { try { S.lastFocus.focus(); } catch (e) {} }
      S.lastFocus = null;
    },
    build: build
  });
  /* 打开后把焦点放到"看得见的第一项"上 → 方向键立刻可用，ESC 也走本文件的处理。
     目录默认全收起时词条是隐藏的，那就落到当前大类标题上 */
  var btn = S.navEl && S.navEl.querySelector('.wg-item.on');
  if (!btn || !btn.offsetParent) btn = S.navEl && S.navEl.querySelector('.wg-sec.has-on .wg-sec-h');
  if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); } }
}

function close() {
  if (!window.DL) return;
  DL.closeModal(MODAL_ID);
  /* core 的关闭路径会回调 onClose；这里兜一次"没被回调"的极端情况 */
  if (S.open) { S.open = false; stopDemos(); }
}

/* 验收脚本读这一坨 */
function debug() {
  return {
    open: S.open,
    sec: S.secId,
    entry: S.entryId,
    demo: { total: S.demosTotal, ready: S.demosReady },
    hasIO: !!S.io,
    boot: window.__WIKI_BOOT__,
    body: window.WikiDemos ? WikiDemos.stats() : null
  };
}

return { open: open, close: close, debug: debug, select: select };
})();

if (typeof window !== 'undefined') window.Wiki = Wiki;
