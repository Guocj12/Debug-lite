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
  opening: false,            /* 正在等段位查询返回（防连点开两个窗） */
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

/* --------------------------------------------------------- 段位门控（2026-11-22）
   用户口径：百科也按段位门控 —— 当前段位未解锁的内容先隐藏，升段后自动出现。
   数据：public/wiki/unlock-map.js（scripts/build-wiki-unlock.cjs 生成，勿手改）
         { order, items, skills, nodes, sections }
   口径：
     · 大类段位 = UNLOCK.sections[大类 id]（缺省 common）
     · 词条段位 = max(大类段位, items/skills/nodes 里同 id 的段位, factsId 指向的物品/技能段位)
     · 词条段位 > 当前段位 → **不出现**（不是灰掉）；大类的词条全被过滤 → 整个大类从目录里消失
   当前段位：GET /api/v1/me → data.me.progress.tier（缓存 60s；未登录/失败回落 common）。
   升段后：下次打开百科（或 60s 缓存过期后再打开）自动出现新内容，不需要刷新页面。
   验收：Wiki.debug() 里给 { tier, visible, hidden }。 */
var UNLOCK = window.WIKI_UNLOCK || null;
var TIER_ORDER = (UNLOCK && UNLOCK.order && UNLOCK.order.length)
  ? UNLOCK.order : ['common', 'rare', 'epic', 'legendary', 'mythic'];
var TIER_CN = { common: '普通', rare: '稀有', epic: '史诗', legendary: '传说', mythic: '神话' };
var GATE_TTL = 60000;                    /* 段位查询缓存 60s（避免每次开窗都打 /me） */
var gate = { tier: 'common', at: 0, pending: null };
var VIEW = null;                         /* 当前段位的可见集（缓存，换段位即失效） */

function tierIdx(t) { var i = TIER_ORDER.indexOf(t); return i < 0 ? 0 : i; }
function tierHigher(a, b) { return tierIdx(b) > tierIdx(a) ? b : a; }
function tierCn(t) { return TIER_CN[t] || TIER_CN.common; }

/* 当前段位：只读 token，不弹 toast、不做 401 跳转（百科不该因为没登录把人踢走） */
function fetchTier() {
  var tok = '';
  try { tok = localStorage.getItem('dl.ui.token') || ''; } catch (e) { tok = ''; }
  if (!tok) return Promise.resolve(null);
  var base = (window.DL && DL.API_BASE) || '';
  return fetch(base + '/api/v1/me', {
    headers: { authorization: 'Bearer ' + tok },
    cache: 'no-store'
  }).then(function (r) {
    return r.json();
  }).then(function (j) {
    /* 信封：{ ok, data } —— data 本身就是 /me 的 me 对象（部分版本包了一层 data.me），两种都认 */
    var d = (j && j.ok && j.data) ? j.data : null;
    var me = d ? (d.me || d) : null;
    return (me && me.progress) ? me.progress.tier : null;
  }).catch(function () { return null; });
}
function setTier(t) {
  var nx = (typeof t === 'string' && TIER_ORDER.indexOf(t) >= 0) ? t : 'common';
  if (nx !== gate.tier) { VIEW = null; IDX = null; }   /* 段位变了 → 可见集/搜索索引重算 */
  gate.tier = nx;
  gate.at = Date.now();
  return gate.tier;
}
function ensureTier(force) {
  if (!force && gate.at && (Date.now() - gate.at) < GATE_TTL) return Promise.resolve(gate.tier);
  if (gate.pending) return gate.pending;
  gate.pending = fetchTier().then(function (t) {
    gate.pending = null;
    return setTier(t);                   /* null / 非法段位 → 回落 common */
  });
  return gate.pending;
}

function secTier(id) {
  var v = UNLOCK && UNLOCK.sections ? UNLOCK.sections[id] : null;
  return typeof v === 'string' ? v : 'common';
}
/* 物品 / 技能模板 / AI 积木：同一个 id 在表里的段位（三张表各管一类，取较高者） */
function idTier(id) {
  if (!UNLOCK || !id) return null;
  var t = null;
  [UNLOCK.items, UNLOCK.skills, UNLOCK.nodes].forEach(function (tbl) {
    var v = tbl && tbl[id];
    if (typeof v === 'string') t = (t === null) ? v : tierHigher(t, v);
  });
  return t;
}
function entryTier(sec, en) {
  var t = secTier(sec && sec.id);
  var own = idTier(en && en.id);
  if (own) t = tierHigher(t, own);
  var fid = en && en.factsId;              /* 'plugin:ex_pierce' / 'role:role_bal' / 'skill:skill_melee' */
  if (fid) {
    var m = /^(plugin|role|skill):(.+)$/.exec(String(fid));
    if (m) { var ft = idTier(m[2]); if (ft) t = tierHigher(t, ft); }
  }
  if (en && typeof en.unlockTier === 'string') t = tierHigher(t, en.unlockTier);
  return t;
}
function tierOk(t) { return tierIdx(t) <= tierIdx(gate.tier); }

/* 图鉴一件物品（一个家族算一件）：任一版本能拿到就算可见 → 取成员里**最低**段位 */
function codexEntryTier(e) {
  if (!e || !UNLOCK || !UNLOCK.items) return 'common';
  var ids = [e.id];
  (e.versions || []).forEach(function (v) { if (v && v.id) ids.push(v.id); });
  if (e.skillId) ids.push(e.skillId);
  var best = null;
  ids.forEach(function (id) {
    var t = UNLOCK.items[id];
    if (typeof t !== 'string') return;
    if (best === null || tierIdx(t) < tierIdx(best)) best = t;
  });
  return best || 'common';
}

/* 当前段位下的可见集：大类过滤后为空 → 整类不出现在目录里 */
function view() {
  if (VIEW && VIEW.tier === gate.tier) return VIEW;
  var sections = [], visible = 0, hidden = 0;
  (data().sections || []).forEach(function (sec) {
    var keep = [];
    (sec.entries || []).forEach(function (en) {
      if (tierOk(entryTier(sec, en))) keep.push(en);
      else hidden += 1;
    });
    visible += keep.length;
    if (!keep.length) return;              /* 整类隐藏（不是留一个空壳） */
    sections.push({ sec: sec, entries: keep });
  });
  VIEW = { tier: gate.tier, sections: sections, visible: visible, hidden: hidden, total: visible + hidden };
  return VIEW;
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

/* ------------------------------------------------------------- 数值中枢
   2026-11-22（用户口径：物品数值会改、公式与机制不会改 → 只把数值自动化）
     · 正文不再写死数字：写成 {{f:plugin:ex_pierce.pointCost}} 这类占位符，
       渲染时从 window.WIKI_FACTS 现算（facts.js 由 scripts/build-wiki-facts.cjs 生成）
     · 词条带 factsId（如 'plugin:ex_pierce' / 'role:role_bal' / 'skill:skill_melee'）时，
       标题下自动插一块「数值卡」，**每次打开都重算** → 改表 + 刷新即更新
     · 取不到就显示 — 并在 console 警告一次（不崩、不打断渲染） */
var FACTS_WARNED = {};
function factsRoot() {
  return window.WIKI_FACTS || null;
}
function factsWarn(path, why) {
  if (FACTS_WARNED[path]) return;
  FACTS_WARNED[path] = 1;
  if (window.console && console.warn) console.warn('[wiki] 数值取不到：' + path + '（' + why + '）');
}
function factsDig(cur, segs) {
  for (var i = 0; i < segs.length; i++) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[segs[i]];
  }
  return cur;
}
/* 占位符 → 值。取值口径：
     {{f:plugin:<id>.<字段路径>}} / role: / skill: 、以及 {{f:consts.<字段路径>}} */
function factsValue(path) {
  var F = factsRoot();
  if (!F) { factsWarn(path, 'facts.js 未载入'); return undefined; }
  var scope, id, rest;
  if (path.indexOf('consts.') === 0) {
    return factsDig(F.consts, path.slice(7).split('.'));
  }
  var m = /^(plugin|role|skill):([^.]+)\.(.+)$/.exec(path);
  if (!m) { factsWarn(path, '语法应为 plugin:ID.字段'); return undefined; }
  scope = m[1] + 's';
  id = m[2];
  rest = m[3].split('.');
  var node = F[scope] && F[scope][id];
  if (!node) { factsWarn(path, '没有这个 ' + m[1] + '：' + id); return undefined; }
  return factsDig(node, rest);
}
/* 值 → 人话（数组 0~3、布尔 是/否、数字原样） */
function factsText(v) {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.length === 2 ? (v[0] + '~' + v[1]) : v.join(' / ');
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function factsResolve(html) {
  if (typeof html !== 'string' || html.indexOf('{{f:') < 0) return html;
  return html.replace(/\{\{f:([a-zA-Z0-9_:.\-]+)\}\}/g, function (all, path) {
    var txt = factsText(factsValue(path));
    if (txt === null) { factsWarn(path, '字段不存在'); return '—'; }
    return esc(txt);
  });
}

/* ------------------------------------------------------- 数值卡（factsId） */
function cardKv(k, v) {
  if (v === null || v === undefined || v === '') return '';
  return '<span class="wf-kv-i"><span class="wf-k">' + esc(k) + '</span>' +
    '<b class="wf-v">' + esc(String(v)) + '</b></span>';
}
function cardLine(k, v) {
  if (!v) return '';
  return '<div class="wf-line"><span class="wf-k">' + esc(k) + '</span><b class="wf-v">' + esc(String(v)) + '</b></div>';
}
function factCard(entry) {
  var F = factsRoot();
  if (!F || !entry || !entry.factsId) return null;
  var m = /^(plugin|role|skill):(.+)$/.exec(String(entry.factsId));
  if (!m) return null;
  var scope = m[1], id = m[2];
  var node = F[scope + 's'] && F[scope + 's'][id];
  if (!node) return null;

  var h = '';
  var meta = [];
  var kv = '';

  if (scope === 'plugin') {
    meta.push(node.kindCn, node.slotCn ? ('槽位 ' + node.slotCn) : '', node.unlockTierCn ? ('段位 ' + node.unlockTierCn) : '');
    kv += cardKv('点数', node.pointCost === null ? '不耗点数' : (node.pointCost + ' 点'));
    kv += cardKv('槽位', node.slotCn);
    kv += cardKv('档位', node.tiersText);
    (node.affixes || []).forEach(function (a) {
      h += '<div class="wf-line"><span class="wf-k">词条</span><b class="wf-v">' + esc(a.label) + '</b>' +
        (a.rangeText ? '<span class="wf-r">' + esc(a.rangeText) + '</span>' : '') + '</div>';
    });
    if (node.mergedText && node.mergedText.length) {
      var rows = node.mergedText.map(function (r) {
        return '<span class="wf-kv-i"><span class="wf-k">' + esc(r.label) + '</span><b class="wf-v">' + esc(r.value) + '</b></span>';
      }).join('');
      h += '<div class="wf-ov"><div class="wf-ovh">装上后技能变成</div><div class="wf-kv wf-kv-ov">' + rows + '</div>' +
        '<div class="wf-ovf">装配期 ' + esc(String(node.assembly ? node.assembly.cooldown : '—')) + ' 帧 · ' +
        esc(node.assembly ? node.assembly.costText : '—') + '</div></div>';
    }
    var fx = [];
    if (node.hitText) fx.push(node.hitText);
    if (node.castText) fx.push(node.castText);
    if (node.specialsText) fx.push(node.specialsText);
    if (fx.length) h += cardLine('特效', fx.join('、'));
  } else if (scope === 'role') {
    meta.push(node.typeCn, node.highStatCn ? ('高点 ' + node.highStatCn) : '', node.unlockTierCn ? ('段位 ' + node.unlockTierCn) : '');
    kv += cardKv('生命', node.hp);
    kv += cardKv('攻击', node.atk);
    kv += cardKv('防御', node.def);
    kv += cardKv('体力', node.sp);
    kv += cardKv('法力', node.mp);
    h += cardLine('每帧回复', node.regenLine ? node.regenLine.replace(/^每帧回复/, '') : (node.regenMp + ' / ' + node.regenSp));
    h += cardLine('减伤', node.reduceText + (node.guardText ? '（防御态 ' + node.guardText + '）' : ''));
    h += cardLine('插槽', node.slotCount === null ? (node.slotRangeText + '（按品质生成）') : node.slotCount);
    h += cardLine('点数', node.pluginPoints === null ? (node.pointsRangeText + '（按品质生成）') : node.pluginPoints);
  } else {
    meta.push(node.typeCn, '技能模板');
    kv += cardKv('倍率', node.multiplier);
    kv += cardKv('弹级', node.bulletLevel === null ? '—' : node.bulletLevel);
    kv += cardKv('射程', node.rangeText);
    kv += cardKv('冷却', node.cooldown + ' 帧');
    kv += cardKv('消耗', node.costText);
    h += cardLine('装配期', node.assembly.cooldown + ' 帧 · ' + node.assembly.costText);
  }

  var title = node.name || entry.title;
  return '<div class="wf" data-facts="' + esc(String(entry.factsId)) + '">' +
    '<div class="wf-h">' +
      '<span class="wf-tag">数值</span>' +
      '<span class="wf-t">' + esc(title) + '</span>' +
      '<span class="wf-m">' + esc(meta.filter(Boolean).join(' · ')) + '</span>' +
    '</div>' +
    (kv ? '<div class="wf-kv">' + kv + '</div>' : '') +
    h +
    '<div class="wf-f">数值取自 <b>server/data</b> 数据表 · 生成于 ' + esc(String(F.generatedAt || '—')) + '</div>' +
    '</div>';
}

/* 大类 / 词条查找：只在**当前段位可见**的集合里找（隐藏词条连 select 都不认） */
function sectionOf(id) {
  var arr = view().sections;
  for (var i = 0; i < arr.length; i++) if (arr[i].sec.id === id) return arr[i].sec;
  return null;
}

function entryOf(secId, entryId) {
  var arr = view().sections;
  for (var i = 0; i < arr.length; i++) {
    if (arr[i].sec.id !== secId) continue;
    for (var j = 0; j < arr[i].entries.length; j++) {
      if (arr[i].entries[j].id === entryId) return arr[i].entries[j];
    }
  }
  return null;
}
/* 扁平表（键盘上下移动 / 统计用）—— 只含可见词条 */
function flat() {
  var out = [];
  view().sections.forEach(function (x) {
    x.entries.forEach(function (en) { out.push({ sec: x.sec, entry: en }); });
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
  view().sections.forEach(function (x) {
    var sec = x.sec;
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
    x.entries.forEach(function (en) {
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

  /* 数值卡：带 factsId 的词条在标题下自动插一块（每次打开现算，改表刷新即更新） */
  var card = factCard(entry);
  if (card) {
    var cardEl = el('div', '');
    cardEl.innerHTML = card;
    if (cardEl.firstChild) sc.appendChild(cardEl.firstChild);
  }

  if (!entry.body) {
    S.demosTotal = 0;
    S.demosReady = 0;
    renderEmpty(sec, entry);
  } else {
    var body = el('div', 'wg-text');
    body.innerHTML = factsResolve(entry.body);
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
/* 搜索索引：只索引**当前段位可见**的词条 → 段位不够的词条搜也搜不到
   （IDX 带 tier，换段位时 setTier 会把它清空重建） */
function buildIndex() {
  if (IDX && IDX.tier === gate.tier) return IDX.rows;
  var v = view();
  var rows = [];
  v.sections.forEach(function (x) {
    x.entries.forEach(function (en) {
      var text = stripHtml(factsResolve(en.body));   /* 占位符先算成真值，搜索才搜得到数字 */
      rows.push({ sec: x.sec.id, entry: en.id, secTitle: x.sec.title, title: en.title, text: text });
    });
  });
  /* 图鉴里的物品名也能搜到（跳到图鉴页）—— 同样按段位过滤：锁住的物品不进索引。
     数据源：codex.js 的 entries（一个家族一条，versions 是成员版本） */
  var cx = window.WIKI_CODEX;
  var cxEntry = null;
  v.sections.forEach(function (x) {
    if (x.sec.id !== 'codex') return;
    x.entries.forEach(function (en) { if (!cxEntry) cxEntry = en; });
  });
  if (cx && cx.entries && cxEntry) {
    cx.entries.forEach(function (it) {
      if (!it || !it.name) return;
      if (!tierOk(codexEntryTier(it))) return;
      rows.push({
        sec: 'codex', entry: cxEntry.id, secTitle: '图鉴',
        title: it.name + '（物品）', text: [it.sub, it.qualityCn, it.pointsText].filter(Boolean).join(' ') + ' ' + it.id,
        weight: 3
      });
    });
  }
  IDX = { tier: gate.tier, rows: rows };
  return rows;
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
  var v = view();
  var all = flat();
  var writing = 0;
  all.forEach(function (x) { if (x.entry.body) writing++; });
  var root = el('div', 'wg');
  root.innerHTML =
    '<div class="wg-head">' +
      '<span class="wg-cap cy">CODEX</span>' +
      '<span class="wg-cap">词条 <b>' + writing + '</b></span>' +
      '<span class="wg-cap">段位 <b>' + esc(tierCn(v.tier)) + '</b></span>' +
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

/* 打开百科：**先**问一次当前段位（60s 缓存），拿到再建 DOM —— 免得先满格渲染再闪掉 */
function open() {
  if (S.open || S.opening) return;
  if (!window.DL) return;
  S.opening = true;
  ensureTier(false).then(function () {
    S.opening = false;
    if (!window.DL || S.open) return;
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
  });
}

function close() {
  if (!window.DL) return;
  DL.closeModal(MODAL_ID);
  /* core 的关闭路径会回调 onClose；这里兜一次"没被回调"的极端情况 */
  if (S.open) { S.open = false; stopDemos(); }
}

/* 验收脚本读这一坨 */
function debug() {
  var v = view();
  return {
    open: S.open,
    sec: S.secId,
    entry: S.entryId,
    /* 段位门控三件套：当前段位 / 可见词条数 / 被隐藏词条数 */
    tier: v.tier,
    visible: v.visible,
    hidden: v.hidden,
    total: v.total,
    sections: v.sections.map(function (x) { return x.sec.id; }),
    demo: { total: S.demosTotal, ready: S.demosReady },
    hasIO: !!S.io,
    boot: window.__WIKI_BOOT__,
    body: window.WikiDemos ? WikiDemos.stats() : null
  };
}

/* 给 ui/wiki-demos.js（图鉴页）用的门控接口：段位 + 判定原语，口径与本文件完全一致 */
window.WikiGate = {
  tier: function () { return gate.tier; },
  tierCn: tierCn,
  order: TIER_ORDER,
  idx: tierIdx,
  atLeast: function (t) { return tierIdx(t) <= tierIdx(gate.tier); },
  itemTier: function (id) { return idTier(id) || 'common'; },
  codexEntryTier: codexEntryTier,
  codexEntryVisible: function (e) { return tierIdx(codexEntryTier(e)) <= tierIdx(gate.tier); },
  entryTier: entryTier,
  secTier: secTier,
  refresh: function (force) { return ensureTier(force); }
};

return { open: open, close: close, debug: debug, select: select, tier: function () { return gate.tier; } };
})();

if (typeof window !== 'undefined') window.Wiki = Wiki;
