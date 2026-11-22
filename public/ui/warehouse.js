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

var S = { els:null, tab:'role', sel:null, wait:false, raf:0, t:0, last:0, cells:[], host:null, opts:null, cfg:null, modalCells:[] };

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

/* ------------------------------------------------- 词条/参数 → 玩家可读文本
   服务端给的是结构化对象（range/cost/cooldown/multiplier/bulletLevel…），
   界面**不许**把 JSON.stringify 的结果直接喷给玩家：字段名走中文表，
   消耗（hp/mp/sp）合并成一段，空值（null/''/false/不消耗）不显示。
   多条词条/多个参数由调用方逐行渲染，这里只负责"一条怎么读"。 */
var COST_CN = { hp:'生命', mp:'法力', sp:'体力' };
var FIELD_CN = {
  range:'范围', area:'范围', distance:'距离', multiplier:'倍率',
  bulletLevel:'弹级', bulletCount:'弹数', falloff:'衰减',
  moveDir:'方向', dealDamage:'造成伤害', passThroughEnemy:'穿透敌人',
  fullDodgeDuring:'全程闪避', cost:'消耗', cooldown:'冷却'
};
/* 专属改造的字段出场顺序（跟战斗里读参数的顺序一致：范围 → 位移 → 倍率 →
   弹幕 → 衰减/标记 → 消耗 → 冷却）；表外字段排在后面，不丢。 */
var FIELD_ORDER = ['range', 'area', 'distance', 'multiplier', 'bulletLevel', 'bulletCount',
  'falloff', 'moveDir', 'dealDamage', 'passThroughEnemy', 'fullDodgeDuring', 'cost', 'cooldown'];
var DIR_CN = { backward:'后撤', forward:'正向', left:'左', right:'右' };
var SLOT_CN = { atk:'攻击', def:'防御', hp:'生命', mp:'法力', sp:'体力', special:'特殊', any:'万能', exclusive:'专属' };

function numText(v) {
  if (typeof v !== 'number' || !isFinite(v)) return String(v);
  return String(Math.round(v * 1000) / 1000);
}
/* 范围/射程：数组 = 区间「[a, b]」，标量 = 单个格数 */
function rangeText(v) {
  if (Array.isArray(v)) return '[' + v.map(numText).join(', ') + ']';
  return numText(v);
}
/* 消耗：hp/mp/sp 合并成一段，为 0（= 不消耗）的档位不写 */
function costText(cost) {
  if (!cost || typeof cost !== 'object') return '';
  var out = [];
  ['hp', 'mp', 'sp'].forEach(function (k) {
    var v = cost[k];
    if (typeof v !== 'number' || !isFinite(v) || v === 0) return;
    out.push(COST_CN[k] + ' ' + numText(v));
  });
  return out.join(' / ');
}
function isEmptyVal(v) {
  return v === undefined || v === null || v === '' || v === false ||
    (Array.isArray(v) && !v.length);
}
/* 单个字段 → 「范围 [−1, 1]」这样的一段；返回 '' 表示这一项不显示 */
function fieldText(key, v) {
  if (isEmptyVal(v)) return '';
  var label = FIELD_CN[key] || key;
  if (key === 'range') label = Array.isArray(v) ? '范围' : '射程';
  if (key === 'cost') return costText(v) ? ('消耗 ' + costText(v)) : '';
  if (v === true) return label;                       /* 布尔标记：只写"是什么"，不写 true */
  if (typeof v === 'string') return label + ' ' + (DIR_CN[v] || v);
  return label + ' ' + rangeText(v);
}
/* 专属改造：一行说完，字段按 FIELD_ORDER 排，· 分隔 */
function overrideLine(ov) {
  var keys = [], seen = {};
  FIELD_ORDER.forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(ov || {}, k)) { keys.push(k); seen[k] = true; }
  });
  Object.keys(ov || {}).forEach(function (k) { if (!seen[k]) keys.push(k); });
  var segs = [];
  keys.forEach(function (k) {
    var t = fieldText(k, ov[k]);
    if (t) segs.push(t);
  });
  return segs.join(' · ');
}
/* 配置号：内部 slot id（slot1/2/3）→ 罗马数字，界面不出现内部编号 */
function slotRomanText(slotIds) {
  var out = [];
  (slotIds || []).forEach(function (sid) {
    var m = /^slot(\d+)$/.exec(String(sid));
    if (!m) return;
    out.push(romanOf(parseInt(m[1], 10)));
  });
  return out.join('、');
}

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
  /* 弹窗里的图标（开包结果卡 / 物品详情弹窗）：随弹窗关闭自动出列，不用单独起一条 rAF */
  for (var j = S.modalCells.length - 1; j >= 0; j--) {
    var mc = S.modalCells[j];
    if (!mc.host || !mc.host.isConnected) { S.modalCells.splice(j, 1); continue; }
    paintCell(mc);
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
  side.innerHTML = '<div class="cap">详情</div>';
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
  /* 页签行只有分类，不放动作按钮：开箱入口只留在"包分类为空"的空状态里那一处。 */
}

function renderGrid() {
  var pb = S.els.scroll;
  pb.innerHTML = '';
  S.cells = [];
  var list = (S.data && S.data.buckets && S.data.buckets[S.tab]) || [];
  var tab = TABS.filter(function (t) { return t.key === S.tab; })[0];
  if (!list.length) {
    /* 空状态：说清去哪拿，并把入口放在这句话旁边（开箱页是唯一入口，这里只跳转） */
    var empty = el('div', 'empty');
    empty.style.cssText = 'height:280px;';
    empty.innerHTML = '<div>' + (S.tab === 'package' ? '还没有包' : '这个分类还没有东西') + '</div>';
    var btn = el('button', 'btn acid', '去开箱');
    btn.addEventListener('click', function () { goBox(); });
    empty.appendChild(btn);
    pb.appendChild(empty);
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

/* 空位：**什么都不画**（不补占位格、不画框、不画加号）。
   网格只由真实物品撑起来，空处保持干净；格子间距由 .grid 的 gap 保证，
   所以撤掉占位格不会让格子塌成一片（列宽仍由 grid-template-columns 固定）。
   旧实现会按"列×行"补 .slot-empty 占位格，整屏都是方框+加号，视觉很脏。 */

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

function renderDetail() {
  var side = S.els.side;
  S.els.detailIcon = null;
  side.innerHTML = '';
  side.appendChild(el('div', 'cap', '详情'));
  if (!S.sel) {
    var empty = el('div', 'empty');
    empty.style.cssText = 'flex:1 1 auto;justify-content:center;';
    empty.appendChild(el('div', '', '暂无物品'));
    side.appendChild(empty);
    return;
  }
  var it = findItem(S.sel);
  if (!it) { S.sel = null; renderDetail(); return; }
  fillDetail(side, it, true);
}

/* 详情正文 —— 右侧详情面板与"开包结果里点开的物品详情弹窗"共用这一份渲染：
   withActions=true  = 面板（带拆解 / 打开包动作）；false = 弹窗（只读）。
   这样两处的图标、五维、词条、插槽、专属改造永远同一套写法。 */
function fillDetail(hostBox, it, withActions) {
  var isSide = !!(S.els && hostBox === S.els.side);
  var q = it.quality || 'common';
  var qcol = 'var(--q-' + q + ')';
  var used = S.data && S.data.usage && S.data.usage[it.uid];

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
  if (isSide) S.els.detailIcon = ic;
  else {
    var g2 = ic.getContext('2d');
    g2.imageSmoothingEnabled = false;
    var rec = { host:ic, g:g2, w:iw, h:ih, desc:ic.desc, uid:it.uid };
    paintCell(rec);
    S.modalCells.push(rec);
  }

  var meta = el('div', '');
  meta.style.cssText = 'min-width:0;';
  /* 状态行：装配于哪几份配置 / 被哪个内部槽位引用 / 空闲。
     **不写物品 id**（item_177 这类服务端内部编号对玩家没有意义）。
     内部 slot id（slot1/2/3）也换成人能读的配置号（I/II/III）。 */
  var usedCn = slotRomanText(used && used.slotIds);
  var stateKv = dnums.length
    ? ['装配于', '<b style="color:var(--acid)">配置 ' + DL.esc(dnums.map(romanOf).join('、')) + '</b>']
    : (usedCn
        ? ['使用中', '<b style="color:var(--acid)">配置 ' + DL.esc(usedCn) + '</b>']
        : ['状态', '<b>空闲</b>']);
  meta.innerHTML =
    '<div class="name">' + DL.esc(it.name || '') + '</div>' +
    '<div class="q" style="color:' + qcol + '">' + (QNAME[q] || q) + ' · ' + DL.esc(KIND_CN[it.kind] || it.kind) + '</div>' +
    '<div class="kv" style="margin-top:6px"><span>' + stateKv[0] + '</span>' + stateKv[1] + '</div>';
  row.appendChild(meta);
  hostBox.appendChild(row);

  var bodyScroll = el('div', 'scroll');
  bodyScroll.style.cssText = 'flex:1 1 auto;min-height:0;margin-top:10px;display:flex;flex-direction:column;gap:8px;';
  hostBox.appendChild(bodyScroll);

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
      bodyScroll.appendChild(el('div', 'kv', '<span>射程</span><b>' + DL.esc(rangeText(p.range)) + '</b>'));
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
    /* 一条词条 = 一块：首行是有名字的说明，参数逐行往下排（不拼成一坨，
       也不再打印 {k:v} 这种原始结构）。 */
    affs.forEach(function (a) {
      var box = el('div', 'affix', '<div class="t">' + DL.esc(a.desc || a.id) + '</div>');
      Object.keys(a.params || {}).forEach(function (k) {
        var v = a.params[k];
        if (isEmptyVal(v)) return;
        var label = FIELD_CN[k] || (k === 'v' ? '值' : k);
        box.appendChild(el('div', 'v', DL.esc(label + ' ' + rangeText(v))));
      });
      bodyScroll.appendChild(box);
    });
  }

  var slots = it.slots || [];
  if (slots.length) {
    bodyScroll.appendChild(el('div', 'cap', '插槽 ' + slots.length));
    var box = el('div', 'slots');
    slots.forEach(function (s2, i) {
      var full = !!s2.pluginUid;
      box.appendChild(el('span', 'slotchip' + (full ? ' full' : ''),
        (i + 1) + ' · ' + DL.esc(SLOT_CN[s2.type] || '插槽') + (full ? '' : ' · 空')));
    });
    bodyScroll.appendChild(box);
  }
  if (it.exclusive) {
    /* 专属改造 = 这枚插件把技能改成什么样（范围/消耗/冷却/倍率/弹级…）。
       源数据是 overrides 对象，这里换成一整行玩家语：中文字段名 + · 分隔 +
       消耗合并；空值不显示。没有任何可读字段时整块不出现（不留空标题）。 */
    var line = overrideLine(it.exclusive.overrides || {});
    if (line) {
      bodyScroll.appendChild(el('div', 'cap', '专属改造'));
      bodyScroll.appendChild(el('div', 'affix', '<div class="t">' + DL.esc(line) + '</div>'));
    }
  }

  if (!withActions) return;

  /* 动作区：拆解危险 → 原地二次确认；包 → 直接开 */
  var foot = el('div', '');
  foot.style.cssText = 'display:flex;gap:8px;margin-top:10px;';
  hostBox.appendChild(foot);

  if (it.kind === 'package') {
    var ob = el('button', 'btn primary', '打开包');
    ob.addEventListener('click', function () { openPackage(it); });
    foot.appendChild(ob);
    return;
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
}

/* ------------------------------------------------------- 开包结果 / 物品详情弹窗 */
/* 开包结果：把本次开到的每一件按"图标 + 名字 + 品质"摆出来。
   多个包一起开 → 按包分组（每组一行种类小标题）；单包 → 直接一列。
   关闭方式全部交给 core.js 的 openModal：点遮罩任意位置 / ✕ / ESC，都只关最上面一层；
   点其中一件 → 叠一层物品详情弹窗（与本页右侧详情共用 fillDetail）。 */
var QCOL = { common:'#2ecc71', rare:'#3498db', epic:'#9b59b6', legendary:'#e67e22', mythic:'#1abc9c' };

function dropCard(it, i) {
  var q = it.quality || 'common';
  var col = QCOL[q] || '#9aa';
  var card = el('button', 'drop q-' + q + ' drop-btn');
  card.type = 'button';
  card.style.cssText = '--qc:' + col + ';animation-delay:' + (i * 0.06).toFixed(2) + 's;' +
    'border:0;cursor:pointer;text-align:center;';
  card.title = it.name || '';
  var k = (window.DL && DL.uiScale) ? DL.uiScale() : 1;
  var size = 72;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(size * k);
  cvs.height = Math.round(size * k);
  cvs.style.cssText = 'width:' + size + 'px;height:' + size + 'px;display:block;';
  var desc = descOf(it);
  var g = cvs.getContext('2d');
  g.imageSmoothingEnabled = false;
  var rec = { host:cvs, g:g, w:cvs.width, h:cvs.height, desc:desc, uid:it.uid };
  paintCell(rec);
  S.modalCells.push(rec);
  card.appendChild(cvs);

  var txt = el('div', 'txt');
  txt.innerHTML =
    '<div class="nm">' + DL.esc(it.name || '') + '</div>' +
    '<div class="q" style="color:' + col + '">' + (QNAME[q] || q) + ' · ' +
      DL.esc(KIND_CN[it.kind] || it.kind || '') + '</div>';
  card.appendChild(txt);
  card.addEventListener('click', function () { openItemDetail(it); });
  return card;
}

function openItemDetail(it) {
  DL.openModal({
    id: 'modal_wh_item',
    title: '物品详情',
    width: 420,
    build: function (body) {
      body.style.padding = '12px 18px 16px';
      fillDetail(body, it, false);
      /* 详情贴着内容长；超过一屏（520）才在面板内滚动 */
      var sc = body.querySelector('.scroll');
      if (sc && sc.scrollHeight > 520) sc.style.maxHeight = '520px';
    },
  });
}

function showOpenResult(data) {
  var groups = [];
  ((data && data.opened) || []).forEach(function (g) {
    if (g && g.items && g.items.length) groups.push({ kind:g.packageKind, items:g.items });
  });
  var total = groups.reduce(function (n, g) { return n + g.items.length; }, 0);
  if (!total) {
    var flat = (data && data.items) || [];
    if (!flat.length) return false;
    groups = [{ kind:'', items:flat }];
    total = flat.length;
  }
  /* 宽高贴着内容：一行最多 4 张卡；只有一件时弹窗就只占一件的大小（不留大片空地） */
  var widest = groups.reduce(function (n, g) { return Math.max(n, g.items.length); }, 1);
  var cols = Math.max(1, Math.min(4, widest));
  var width = Math.max(260, 40 + cols * 176 + (cols - 1) * 12);
  DL.openModal({
    id: 'modal_pkg_open',
    title: '本次开出',
    sub: total + ' 件',
    width: width,
    build: function (body) {
      body.style.padding = '12px 18px 16px';
      var sc = el('div', 'scroll');
      sc.style.cssText = 'flex:0 1 auto;min-height:0;display:flex;flex-direction:column;gap:14px;';
      body.appendChild(sc);
      groups.forEach(function (g) {
        if (groups.length > 1) {
          sc.appendChild(el('div', 'cap', (PKG_CN[g.kind] || '包') + ' · 开出 ' + g.items.length + ' 件'));
        }
        var list = el('div', 'drops');
        list.style.cssText = 'justify-content:center;align-content:flex-start;';
        g.items.forEach(function (it, i) { list.appendChild(dropCard(it, i)); });
        sc.appendChild(list);
      });
      /* 内容超过一屏才滚：先量内容高度，再钉住上限 */
      var h = sc.scrollHeight;
      if (h > 520) sc.style.maxHeight = '520px';
    },
  });
  return true;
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
      DL.toast('拆解失败', 'err');
      return;
    }
    DL.toast('已拆解 ' + (it.name || ''), 'ok');
    S.sel = null;
    DL.invalidate(['warehouse', 'me', 'configs']);
    if (S.opts && S.opts.onChanged) S.opts.onChanged();
    reload(true);
  });
}
function openPackage(it) {
  if (S.wait) return;
  S.wait = true;
  DL.post('/api/v1/me/warehouse/open-package', { packageUids: [it.uid] }, { silent: true }).then(function (r) {
    S.wait = false;
    if (!r.ok) {
      DL.toast('包打不开', 'err');
      return;
    }
    /* 结果展示 = 弹窗（图标 + 名字 + 品质），内容直接取接口回带的开出件；
       先刷新仓库再弹，弹窗里点开的物品详情能读到最新的装配状态。 */
    var data = r.data || {};
    S.sel = null;
    DL.invalidate(['warehouse', 'me', 'configs']);
    if (S.opts && S.opts.onChanged) S.opts.onChanged();
    reload(true).then(function () {
      if (!showOpenResult(data)) DL.toast('包已打开', 'ok');
    });
  });
}
/* 空状态里的唯一入口：开箱页（#/box）。开箱本身是独立一屏，仓库不重复实现一遍。 */
function goBox() {
  DL.closeModal();
  DL.Router.go('box');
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
  reload(false);
}
function unmount() {
  if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
  S.els = null;
  S.cells = [];
  S.modalCells = [];
  S.last = 0;
}

window.Warehouse = { mount: mount, unmount: unmount, reload: reload };
return window.Warehouse;
})();
