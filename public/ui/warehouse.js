/* =====================================================================
   warehouse.js —— 仓库（**同一套组件**既当天 modal_warehouse 又当独立页 #/warehouse）
   ---------------------------------------------------------------------
   数据：GET /api/v1/me/warehouse
     {buckets:{role[],skill[],rolePlugin[],skillPlugin[],package[],aiNode[]},
      usage:{uid:{slotIds:[...]}}, caps:{...}, counts:{...}, starterIssued:bool}
   物品格：一律用 catalog 的图标引擎（IconKit.describe + paint），按品质上色 + 品质框，
           点数用左下角方块表示（role=pluginPoints / rolePlugin=pointCost / skillPlugin=affixes 数）
   动作：POST /api/v1/me/warehouse/dismantle    {uids:[...]}   → 成功后刷新
         POST /api/v1/me/warehouse/open-package {packageUids:[...]}
   设计约束：一屏只说仓库这一件事；词条全文、插槽结构放右侧详情；
             拆解是危险操作 → 原地二次确认（不做第二层弹窗）。
   ===================================================================== */
'use strict';

var Warehouse = (function () {

var QNAME = { common:'COMMON', rare:'RARE', epic:'EPIC', legendary:'LEGENDARY', mythic:'MYTHIC' };
var QCN = { common:'绿', rare:'蓝', epic:'紫', legendary:'橙', mythic:'青' };
var KIND_CN = { role:'角色', skill:'技能', rolePlugin:'角色插件', skillPlugin:'技能插件', package:'包', aiNode:'AI 节点' };
/* 包的种类中文（种类源 = 服务端 package-config.json 的 packageKind；未登记值原样显示） */
var PKG_CN = { role:'角色包', skill:'技能包', rolePlugin:'角色插件包', skillPlugin:'技能插件包', aiNode:'AI 节点包' };
/* 图标引擎（catalog 原样移植）：describe(服务端物品) → paint(格子) */
var IK = window.IconKit;

/* 格子尺寸：角色/插件沿用 catalog 的 78/60；技能是宽卡 216×86（catalog 同款） */
var TABS = [
  { key:'role', cn:'角色', w:78, h:78 },
  { key:'skill', cn:'技能', w:216, h:86 },
  { key:'rolePlugin', cn:'角色插件', w:60, h:60 },
  { key:'skillPlugin', cn:'技能插件', w:60, h:60 },
  { key:'package', cn:'包', w:60, h:60 },
  { key:'aiNode', cn:'AI 节点', w:60, h:60 }
];

var S = { els:null, tab:'role', sel:null, wait:false, raf:0, t:0, last:0, cells:[], host:null, opts:null, cfg:null };

/* ------------------------------------------------- 已装配：uid → 配置号 1/2/3 */
/* 数据源：GET /api/v1/me/configs —— 三份配置的 loadout 里引用的 uid（角色/技能模板本体
   与它们 slots[].pluginUid 的插件）。这两处引用就是"装配于配置几"的唯一依据。
   兜底：配置还没回来时用仓库自带的 usage（服务端已按配置算好 slotIds）。 */
var CFG_REF = {};
function cfgIndex(cfgData) {
  var map = {};
  function add(uid, n) {
    if (!uid) return;
    var a = map[uid] || (map[uid] = []);
    if (a.indexOf(n) < 0) a.push(n);
  }
  ((cfgData && cfgData.slots) || []).forEach(function (cfg, i) {
    if (!cfg) return;
    var n = i + 1, lo = cfg.loadout || {};
    add(lo.role && lo.role.uid, n);
    ((lo.role && lo.role.slots) || []).forEach(function (s) { if (s) add(s.pluginUid, n); });
    (lo.skills || []).forEach(function (sk) {
      if (!sk) return;
      add(sk.uid, n);
      (sk.slots || []).forEach(function (s) { if (s) add(s.pluginUid, n); });
    });
  });
  for (var k in map) map[k].sort(function (a, b) { return a - b; });
  return map;
}
function cfgNums(uid) {
  if (!uid) return [];
  if (CFG_REF[uid]) return CFG_REF[uid];
  var u = (S.data && S.data.usage && S.data.usage[uid]) || null;
  var out = [];
  ((u && u.slotIds) || []).forEach(function (sid) {
    var m = /^slot(\d+)$/.exec(String(sid));
    if (m) out.push(parseInt(m[1], 10));
  });
  out.sort(function (a, b) { return a - b; });
  return out;
}
/* 角标统一写罗马数字（用户要求：配置 1/2/3 → I / II / III）。
   号只有一个来源 = cfgNums（该物品被哪几份配置引用），这里只负责写法；
   slots.js 的插件候选 / 角色·技能模板列表 / 弹层表头用的是同一套写法。 */
var CFG_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };
function romanOf(n) { return CFG_ROMAN[n] || String(n); }
function cfgText(nums) { return (nums || []).map(romanOf).join('/'); }
function cfgWhy(nums) { return '已装配于配置 ' + ((nums || []).map(romanOf).join('、') || ''); }
/* 五维条长度基准（与 hub.js STAT_MAX 同一套；Hub 已加载就用它的，避免两处各写一份） */
function statMax() {
  return (window.Hub && window.Hub.statMax) || { hp: 95, atk: 15, def: 8, sp: 73, mp: 62 };
}
var STAT_LABEL = [['hp', 'HP'], ['atk', 'ATK'], ['def', 'DEF'], ['sp', 'SP'], ['mp', 'MP']];

function el(tag, cls, html) { return DL.h(tag, cls, html); }

function pipsOf(it) {
  var n = 0;
  if (it.kind === 'role') n = it.pluginPoints || 0;
  else if (it.kind === 'rolePlugin') n = it.pointCost || 0;
  else if (it.kind === 'skillPlugin') n = (it.affixes && it.affixes.length) || 1;
  return Math.max(0, Math.min(8, n));
}

/* --------------------------------------------------------------- 绘制 */
/* 画一格：单格异常不许连累后面的格子。
   旧版 paintCell 是直接调的 —— 第一格抛一次 TypeError，forEach/rAF 循环就地中断，
   后面的格子连"画"都没画到，于是整排空白（症状=第一格有图、后面全空）。 */
function paintCell(cell) {
  if (!cell || !cell.g || !cell.w || !cell.h) return;
  try {
    IK.paint(cell.g, cell.w, cell.h, cell.desc, S.t * (IK.SPDQ[cell.desc.quality] || 1));
  } catch (e) {
    if (!cell.warned) {
      cell.warned = true;
      console.error('[warehouse] 图标绘制失败 uid=' + cell.uid + ' glyph=' + (cell.desc && cell.desc.glyph), e);
    }
  }
}
/* describe 也不能让一个坏物品掀翻整张网格：失败就退回"未登记"占位描述符 */
function descOf(it) {
  try {
    return IK.describe(it);
  } catch (e) {
    console.error('[warehouse] describe 失败 uid=' + (it && (it.uid || it.id)), e);
    return {
      raw: it, id: (it && (it.uid || it.id)) || '', name: (it && it.name) || '',
      quality: 'common', kind: 'rp', glyph: 'kind_' + ((it && it.kind) || ''),
      n: 0, mod: 'none', src: it || {}, focus: 'none', ph: 0, col: '#2ecc71'
    };
  }
}
function tick(now) {
  S.raf = requestAnimationFrame(tick);
  if (!S.els || !S.els.wrap.isConnected) return;
  var dt = S.last ? now - S.last : 16;
  S.last = now;
  if (dt > 80) dt = 80;
  S.t += dt / 1000;
  /* 只重画在视口里的格子：仓库可能上百个物品 */
  var box = S.els.scroll.getBoundingClientRect();
  for (var i = 0; i < S.cells.length; i++) {
    var c = S.cells[i];
    var r = c.host.getBoundingClientRect();
    if (r.bottom < box.top - 40 || r.top > box.bottom + 40) continue;
    paintCell(c);
  }
  var d = S.els.detailIcon;
  if (d && S.sel && d.desc) {
    try {
      IK.paint(d.getContext('2d'), d.width, d.height, d.desc, S.t);
    } catch (e) {
      if (!d.warned) { d.warned = true; console.error('[warehouse] 详情图标绘制失败 glyph=' + d.desc.glyph, e); }
    }
  }
}

/* --------------------------------------------------------------- 构建 */
function build(host, opts) {
  host.innerHTML = '';
  var wrap = el('div', '');
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto;';
  host.appendChild(wrap);

  /* 顶部：6 个分类选项卡（一屏一组功能，不做二级菜单） */
  var tabs = el('div', 'tabs');
  wrap.appendChild(tabs);

  var body = el('div', '');
  body.style.cssText = 'display:flex;gap:14px;min-height:0;flex:1 1 auto;';
  wrap.appendChild(body);

  var scroll = el('div', 'scroll');
  scroll.style.cssText = 'flex:1 1 auto;min-width:0;padding-right:6px;';
  body.appendChild(scroll);

  var side = el('div', 'panel');
  side.style.cssText = 'flex:0 0 300px;align-self:flex-start;display:flex;flex-direction:column;padding:12px;min-height:0;';
  side.innerHTML = '<div class="cap">DETAIL</div>';
  body.appendChild(side);

  S.els = { wrap:wrap, tabs:tabs, body:body, scroll:scroll, side:side, detailIcon:null, cellsBox:null };
  S.cells = [];
  S.sel = null;
  renderTabs();
  if (!S.raf) S.raf = requestAnimationFrame(tick);
  /* 配置变了（换角色/换插件/切出战）→ 角标要跟着变：重拉配置，只重画网格与详情 */
  if (!S.busOn) {
    S.busOn = true;
    DL.bus.on('configs:changed', function () {
      DL.fetchConfigs({ force: true, silent: true }).then(function (c) {
        CFG_REF = cfgIndex(c && c.ok ? c.data : null);
        if (S.els) { renderGrid(); renderDetail(); }
      });
    });
  }
  /* 网格高度只由物品数量决定（不再补空槽位），所以既不需要"等布局再补一次"，
     也不需要 ResizeObserver 盯着容器尺寸了 —— 这两个钩子随 fillSlots() 一起去掉。 */
}

function renderTabs() {
  var tabs = S.els.tabs;
  tabs.innerHTML = '';
  var counts = (S.data && S.data.counts) || {};
  TABS.forEach(function (t) {
    var b = el('div', 'tab' + (S.tab === t.key ? ' on' : ''),
      DL.esc(t.cn) + '<span class="n">' + (counts[t.key] || 0) + '</span>');
    b.addEventListener('click', function () {
      if (S.tab === t.key) return;
      S.tab = t.key;
      S.sel = null;
      renderTabs();
      renderGrid();
      renderDetail();
    });
    tabs.appendChild(b);
  });
  /* 需求（2026-11-18）：**仓库里不再有开箱入口**。
     开箱只有主界面那一个入口（#/box）；仓库这一屏只说仓库里有什么。
     这里原来挂着一个「去开箱 →」按钮（包分类右上角），已删除。 */
}

function renderGrid() {
  var pb = S.els.scroll;
  pb.innerHTML = '';
  S.cells = [];
  var list = (S.data && S.data.buckets && S.data.buckets[S.tab]) || [];
  var tab = TABS.filter(function (t) { return t.key === S.tab; })[0];
  if (!list.length) {
    /* 空状态：只说清这里现在是空的（需求 2026-11-18：仓库里不再有开箱入口，
       所以这里也不挂「去开箱」按钮；开箱入口只在主界面）。 */
    var empty = el('div', 'empty');
    empty.style.cssText = 'height:280px;';
    empty.innerHTML = '<div>' + (S.tab === 'package' ? '还没有包' : '这个分类还没有东西') + '</div>';
    pb.appendChild(empty);
    S.els.cellsBox = null;
    return;
  }
  var grid = el('div', 'grid');
  grid.style.cssText = 'grid-template-columns:repeat(auto-fill,' + tab.w + 'px);justify-content:start;';
  pb.appendChild(grid);

  list.forEach(function (it) {
    var cell = el('button', 'cell');
    cell.style.cssText = 'width:' + tab.w + 'px;height:' + tab.h + 'px;';
    cell.title = it.name || '';
    var cvs = document.createElement('canvas');
    cvs.width = tab.w; cvs.height = tab.h;
    cell.appendChild(cvs);
    var n = pipsOf(it);
    if (n) {
      var pp = el('div', 'pips');
      for (var i = 0; i < n; i++) pp.appendChild(el('i', ''));
      cell.appendChild(pp);
    }
    var used = S.data.usage && S.data.usage[it.uid];
    if (used) cell.classList.add('used');
    /* 已装配：右上角角标写着配置号（罗马数字 I/II/III），图标略微变暗 —— 照旧留在网格里，不隐藏 */
    var nums = cfgNums(it.uid);
    if (nums.length) {
      cell.classList.add('equip');
      var mk = el('span', 'cfgmark');
      mk.textContent = cfgText(nums);
      mk.title = cfgWhy(nums);
      cell.appendChild(mk);
    }
    cell.addEventListener('click', function () { select(it.uid); });
    grid.appendChild(cell);
    var g2 = cvs.getContext('2d');
    g2.imageSmoothingEnabled = false;
    var rec = { host:cell, g:g2, w:tab.w, h:tab.h, desc:descOf(it), uid:it.uid };
    S.cells.push(rec);
  });
  S.els.cellsBox = grid;
  /* 首帧立即画一次（之后交给 rAF） */
  S.cells.forEach(paintCell);
  /* 默认选第一件：进仓库就能读到词条，不必先点一下（也不写引导） */
  if (!S.sel || !findItem(S.sel)) S.sel = list[0] ? list[0].uid : null;
  markSelected();
}

/* 网格选中态只跟数据下标走，避免每次全量重建 */
function markSelected() {
  if (!S.els || !S.els.cellsBox) return;
  var list = (S.data && S.data.buckets && S.data.buckets[S.tab]) || [];
  var idx = -1;
  for (var i = 0; i < list.length; i++) if (list[i].uid === S.sel) { idx = i; break; }
  Array.prototype.forEach.call(S.els.cellsBox.children, function (c, i) {
    c.classList.toggle('on', i === idx);
  });
}

/* 需求（2026-11-18 第 4 条）：**仓库不再显示空格子**。
   旧版这里有一个 fillSlots()，按容器尺寸把网格补成一整面格子墙（每个空格子是一块
   「＋」占位）。用户实拍：整屏一片 ＋，把"仓库里到底有什么"淹掉了。
   现在网格只渲染 buckets 里的真实物品 → 行数由物品数量自然决定；超出仍由外层
   .scroll 滚动（见 build() 里的 scroll 容器）。这个函数整体删除，不留空实现：
   继续留一个"能补格子"的钩子，下一个人还会把它接回去。 */

function findItem(uid) {
  var b = (S.data && S.data.buckets) || {};
  for (var k in b) {
    for (var i = 0; i < b[k].length; i++) if (b[k][i].uid === uid) return b[k][i];
  }
  return null;
}

function select(uid) {
  S.sel = uid;
  markSelected();
  renderDetail();
}

/* 详情渲染 = **一个可复用的视图**（右侧面板 与 开包结果弹窗的「点图标看详情」共用同一份）。
   返回 { el, icon, desc }：
     · el   —— 一整个详情块（图标行 + 词条/五维/插槽…）；
     · icon —— 那张 84×84 的 canvas（.desc 挂在上面，调用方每帧自己 paint）；
     · 不带动作区时（o.actions === false）不渲染「拆解 / 打开包」——弹窗里的详情只读。 */
function detailView(it, o) {
  o = o || {};
  var q = it.quality || 'common';
  var qcol = 'var(--q-' + q + ')';
  var used = S.data && S.data.usage && S.data.usage[it.uid];

  var wrap = el('div', 'dview');
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;min-height:0;flex:1 1 auto;';

  var row = el('div', '');
  row.style.cssText = 'display:flex;gap:10px;align-items:flex-start;margin-top:8px;';
  var ic = document.createElement('canvas');
  var iw = 84, ih = 84;
  ic.width = iw; ic.height = ih;
  ic.style.cssText = 'flex:0 0 auto;';
  ic.desc = descOf(it);
  var icWrap = el('span', '');
  icWrap.style.cssText = 'position:relative;display:block;flex:0 0 auto;line-height:0;';
  icWrap.appendChild(ic);
  var dnums = cfgNums(it.uid);
  if (dnums.length) {
    var dmk = el('span', 'cfgmark');
    dmk.textContent = cfgText(dnums);
    dmk.title = cfgWhy(dnums);
    icWrap.appendChild(dmk);
  }
  row.appendChild(icWrap);
  /* 图标由调用方每帧画（仓库右侧面板走 tick 的 detailIcon；开包弹窗走 PackModal 的
     绘制循环）—— 这里**不能**碰 S.els：warehouse 没挂载时（在开箱页看详情）S.els 是 null。 */

  var meta = el('div', '');
  meta.style.cssText = 'min-width:0;';
  meta.innerHTML =
    '<div class="name">' + DL.esc(it.name || '') + '</div>' +
    '<div class="q" style="color:' + qcol + '">' + (QNAME[q] || q) + ' · ' + DL.esc(KIND_CN[it.kind] || it.kind) + '</div>' +
    '<div class="kv" style="margin-top:6px"><span>UID</span><b>' + DL.esc(it.uid) + '</b></div>' +
    (dnums.length
      ? '<div class="kv"><span>装配于</span><b style="color:var(--acid)">配置 ' + DL.esc(dnums.map(romanOf).join('、')) + '</b></div>'
      : (used ? '<div class="kv"><span>使用中</span><b style="color:var(--acid)">' + DL.esc((used.slotIds || []).join(', ')) + '</b></div>'
              : '<div class="kv"><span>状态</span><b>空闲</b></div>'));
  row.appendChild(meta);
  wrap.appendChild(row);

  var bodyScroll = el('div', 'scroll');
  bodyScroll.style.cssText = 'flex:1 1 auto;min-height:0;margin-top:10px;display:flex;flex-direction:column;gap:8px;';
  wrap.appendChild(bodyScroll);

  /* 类型专属摘要：角色看五维，技能看出手参数，插件看词条 */
  if (it.stats) {
    /* 五维读数（2026-11-16 全局配色）：hp 粉 / atk 红 / def 银灰 / sp 绿 / mp 蓝。
       色值只在 palette.css 的 --stat-* 定义一次，这里用 .stats5 的类取，不写死颜色；
       条的满格基准与主界面 canvas 五维条同一个（Hub.statMax / hub.js STAT_MAX）。 */
    var st = it.stats;
    var MX = statMax();
    var box5 = el('div', 'stats5');
    STAT_LABEL.forEach(function (m) {
      var key = m[0], v = (st[key] === undefined || st[key] === null) ? 0 : st[key];
      var pctW = Math.max(0, Math.min(100, Math.round((v / ((MX[key] || 1) * 1.5)) * 100)));
      box5.appendChild(el('div', 'r ' + key,
        '<span class="k">' + m[1] + '</span>' +
        '<span class="bar"><i style="width:' + pctW + '%"></i></span>' +
        '<span class="v">' + v + '</span>'));
    });
    bodyScroll.appendChild(box5);
    var extra = [];
    if (it.regen) {
      if (it.regen.sp !== undefined) extra.push('<span class="st-sp">SP +' + it.regen.sp + '</span>');
      if (it.regen.mp !== undefined) extra.push('<span class="st-mp">MP +' + it.regen.mp + '</span>');
    }
    if (it.pluginPoints !== undefined) extra.push('插件点数 <b>' + it.pluginPoints + '</b>');
    if (extra.length) bodyScroll.appendChild(el('div', 'kv', '<span>回复 / 点数</span><b>' + extra.join(' · ') + '</b>'));
  }
  if (it.params) {
    var p = it.params;
    bodyScroll.appendChild(el('div', 'kv', '<span>倍率 / 冷却</span><b>' +
      (p.multiplier !== undefined ? p.multiplier : '-') + ' / ' + (p.cooldown !== undefined ? p.cooldown : '-') + '</b>'));
    bodyScroll.appendChild(el('div', 'kv', '<span>消耗 SP/MP/HP</span><b>' +
      [(p.cost && p.cost.sp) || 0, (p.cost && p.cost.mp) || 0, (p.cost && p.cost.hp) || 0].join(' / ') + '</b>'));
    if (p.range !== undefined) {
      bodyScroll.appendChild(el('div', 'kv', '<span>射程</span><b>' + JSON.stringify(p.range) + '</b>'));
    }
  }
  /* 包种类 / 质量档：种类决定箱体形状，品质（= 段位）决定颜色，质量档是 4 档百分比 */
  if (it.kind === 'package') {
    bodyScroll.appendChild(el('div', 'kv', '<span>包种类</span><b>' +
      DL.esc(PKG_CN[it.packageKind] || it.packageKind || '-') + '</b>'));
    bodyScroll.appendChild(el('div', 'kv', '<span>质量档</span><b>' +
      (it.qualityPercent !== undefined && it.qualityPercent !== null ? it.qualityPercent + '%' : '-') + '</b>'));
  }
  if (it.desc) bodyScroll.appendChild(el('div', 'affix', '<div class="t">' + DL.esc(it.desc) + '</div>'));

  var affs = it.affixes || [];
  if (affs.length) {
    bodyScroll.appendChild(el('div', 'cap', '词条 ' + affs.length));
    affs.forEach(function (a) {
      var v = a.params ? Object.keys(a.params).map(function (k) { return k + '=' + a.params[k]; }).join('  ') : '';
      bodyScroll.appendChild(el('div', 'affix',
        '<div class="t">' + DL.esc(a.desc || a.id) + '</div>' +
        (v ? '<div class="v">' + DL.esc(v) + '</div>' : '')));
    });
  }

  var slots = it.slots || [];
  if (slots.length) {
    bodyScroll.appendChild(el('div', 'cap', '插槽 ' + slots.length));
    var box = el('div', 'slots');
    slots.forEach(function (s2, i) {
      var full = !!s2.pluginUid;
      box.appendChild(el('span', 'slotchip' + (full ? ' full' : ''),
        (i + 1) + ' · ' + DL.esc(s2.type) + (full ? '' : ' · 空')));
    });
    bodyScroll.appendChild(box);
  }
  if (it.exclusive) {
    bodyScroll.appendChild(el('div', 'cap', '专属改造'));
    var ov = it.exclusive.overrides || {};
    bodyScroll.appendChild(el('div', 'affix',
      '<div class="t">' + DL.esc(Object.keys(ov).map(function (k) { return k + '=' + JSON.stringify(ov[k]); }).join('  ')) + '</div>'));
  }

  /* 动作区：拆解危险 → 原地二次确认；包 → 直接开。
     从开包结果弹窗看详情时（o.actions === false）**不渲染动作区**：那一层只说"这是什么东西"。 */
  if (o.actions === false) return { el: wrap, icon: ic, desc: ic.desc };

  var foot = el('div', '');
  foot.style.cssText = 'display:flex;gap:8px;margin-top:10px;';
  wrap.appendChild(foot);

  if (it.kind === 'package') {
    var ob = el('button', 'btn primary', '打开包');
    ob.addEventListener('click', function () { openPackage(it); });
    foot.appendChild(ob);
    return { el: wrap, icon: ic, desc: ic.desc };
  }
  var db = el('button', 'btn danger', '拆解');
  var armed = false, timer = 0;
  db.addEventListener('click', function () {
    if (!armed) {
      armed = true;
      db.textContent = '确认拆解？';
      db.classList.add('on');
      clearTimeout(timer);
      timer = setTimeout(function () {
        armed = false;
        db.textContent = '拆解';
        db.classList.remove('on');
      }, 3000);
      return;
    }
    clearTimeout(timer);
    dismantle(it, db);
  });
  foot.appendChild(db);
  var note = el('span', 'cap');
  note.style.cssText = 'align-self:center;margin-left:auto;';
  note.textContent = it.kind === 'aiNode' ? '节点不可拆解' : '';
  if (it.kind === 'aiNode') db.disabled = true;
  foot.appendChild(note);
  return { el: wrap, icon: ic, desc: ic.desc };
}

/* 右侧详情面板 = 「DETAIL」小标题 + detailView() */
function renderDetail() {
  var side = S.els.side;
  S.els.detailIcon = null;
  if (!S.sel) {
    side.innerHTML = '<div class="cap">DETAIL</div>' +
      '<div class="empty" style="flex:1 1 auto;justify-content:center;">' +
      '<div style="letter-spacing:1px;">这一格是空的</div></div>';
    return;
  }
  var it = findItem(S.sel);
  if (!it) { S.sel = null; renderDetail(); return; }
  side.innerHTML = '';
  side.appendChild(el('div', 'cap', 'DETAIL'));
  var v = detailView(it);
  side.appendChild(v.el);
  S.els.detailIcon = v.icon;    /* tick() 每帧重画这一张（动态图标） */
}

/* 给别的模块用（开包结果弹窗）：返回 { el, icon, desc }，调用方自己 paint。 */
function paintIconOn(canvas, t) {
  if (!canvas || !canvas.desc) return;
  try {
    IK.paint(canvas.getContext('2d'), canvas.width, canvas.height, canvas.desc, t);
  } catch (e) {
    if (!canvas.__iconWarned) {
      canvas.__iconWarned = 1;
      console.error('[warehouse] 详情图标绘制失败 glyph=' + (canvas.desc && canvas.desc.glyph), e);
    }
  }
}

/* --------------------------------------------------------------- 请求 */
function reload(force) {
  var F = { force: force !== false };
  /* 仓库与配置一起取：配置用来算"某件物品装配于哪几份配置"（角标 1/2/3） */
  return Promise.all([
    DL.fetchWarehouse(F),
    DL.fetchConfigs({ force: F.force, silent: true })
  ]).then(function (rs) {
    var r = rs[0], c = rs[1];
    CFG_REF = cfgIndex(c && c.ok ? c.data : null);
    if (!r.ok) {
      if (S.els) S.els.scroll.innerHTML = '<div class="empty" style="height:240px">仓库读取失败</div>';
      return r;
    }
    S.data = r.data;
    if (S.els) { renderTabs(); renderGrid(); renderDetail(); }
    return r;
  });
}
function dismantle(it, btn) {
  if (S.wait) return;
  S.wait = true;
  btn.disabled = true;
  DL.post('/api/v1/me/warehouse/dismantle', { uids: [it.uid] }, { silent: true }).then(function (r) {
    S.wait = false;
    btn.disabled = false;
    btn.textContent = '拆解';
    btn.classList.remove('on');
    if (!r.ok) {
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      DL.toast('拆解失败：' + m, 'err');
      return;
    }
    DL.toast('已拆解 ' + (it.name || ''), 'ok');
    S.sel = null;
    DL.invalidate(['warehouse', 'me', 'configs']);
    if (S.opts && S.opts.onChanged) S.opts.onChanged();
    reload(true);
  });
}
/* 仓库里开包（需求 2026-11-18 第 5 条）：成功后**屏幕正中弹出结果弹窗**，
   网格里是本次开出的每一件物品的图标（IconKit 动态图标），点图标看详情，
   点遮罩一层一层关（详情 → 结果 → 关）。
   弹窗本体在 box.js 的 PackModal（开箱页同一个），这里只负责把物品交给它；
   万一 PackModal 没加载（脚本顺序变了），退回原来的 toast，功能不静默消失。 */
function showPackResult(items) {
  var PM = window.PackModal;
  if (!PM || !PM.open) {
    var n0 = items.length;
    DL.toast(n0 ? ('开出 ' + n0 + ' 件物品') : '包已打开', 'ok');
    return;
  }
  PM.open(items, {
    title: '开包结果',
    actions: [
      { label: '再开一个', kind: 'primary', on: function () {
          PM.closeAll();
          var list = (S.data && S.data.buckets && S.data.buckets[S.tab]) || [];
          if (list.length) openPackage(list[0]);
          else DL.toast('仓库里没有更多包了', 'warn');
        } },
      { label: '关闭', on: function () { PM.closeAll(); } }
    ]
  });
}
function openPackage(it) {
  if (S.wait) return;
  S.wait = true;
  DL.post('/api/v1/me/warehouse/open-package', { packageUids: [it.uid] }, { silent: true }).then(function (r) {
    S.wait = false;
    if (!r.ok) {
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      DL.toast('开包失败：' + m, 'err');
      return;
    }
    var got = (r.data && (r.data.items || r.data.granted || r.data.results)) || [];
    var items = Array.isArray(got) ? got : [];
    S.sel = null;
    /* 开包改的是仓库内容（包少一批、物品多一批）→ warehouse 缓存必须作废 */
    DL.invalidate(['warehouse', 'me', 'configs']);
    if (S.opts && S.opts.onChanged) S.opts.onChanged();
    reload(true).then(function () { showPackResult(items); });
  });
}

/* --------------------------------------------------------------- 入口 */
function mount(host, opts) {
  S.opts = opts || {};
  S.host = host;
  /* 弹窗里保留上次看的分类（弹窗常开常关）；独立页每次进来从第一个分类开始 */
  if (!S.opts.embedded) { S.tab = 'role'; S.sel = null; }
  S.tab = S.tab || 'role';
  build(host, S.opts);
  if (S.data) { renderTabs(); renderGrid(); renderDetail(); }
  /* 进来一律强制拉一次（需求 2026-11-18 #2 的第二道网）：
     缓存失效是主修法（见 settle.js / quick.js / box.js / 本文件里的 invalidate），
     但"仓库内容的写入口"分散在别处（锦标赛掉落、开包、掉落发放…），
     只要有一处漏了 invalidate，仓库就会显示旧包数。所以这里每次进入都取真源 ——
     一次 GET，代价可忽略，换来的是"进了仓库就一定是最新"。 */
  reload(true);
}
function unmount() {
  if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
  S.els = null;
  S.cells = [];
  S.last = 0;
}

/* 对外：mount / unmount / reload + 两件给"开包结果弹窗"复用的东西
   （detailView = 仓库这套详情渲染；paintIconOn = 那一张 84×84 图标的逐帧绘制）。 */
window.Warehouse = {
  mount: mount, unmount: unmount, reload: reload,
  detailView: detailView, paintIconOn: paintIconOn
};
return window.Warehouse;
})();
