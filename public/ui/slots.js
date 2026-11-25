/* =====================================================================
   slots.js —— 环绕式插槽（主界面原地展开 + 槽旁就地弹层）
   ---------------------------------------------------------------------
   交互（按用户要求重做）：
     · 点主界面角色 / 技能 → **原地展开**：中心一个"模板槽"，外围按真实
       slot 数量均匀分布插件槽（角色 = 正六边形 6 向；技能 = 正方形 4 向：
       上 / 右 / 下 / 左）。**没有的槽不画**（按 role.slots[] / skill.slots[]）。
     · 点中心模板槽 → 换角色 / 技能模板；点外围槽 → 装配 / 替换 / 卸下插件。
     · 候选弹层**出现在该槽旁边**（随槽位置自动左右/上下翻转，不出画面），
       不再是固定居中的大弹窗。
     · 没装角色/技能时按钮照样能点：展开层里就是一个 "＋" 模板槽。
   动画（DL.fx 统一缓动，参数集中在下方 T）：
     · 展开：中心槽先出（190ms），外围卡按 48ms 逐个向外弹开
       （0.6→1 缩放 + outBack 轻微过冲 + 透明度渐变）
     · 收起：反向（最后一个先收），间隔 34ms，inCubic 加速收回中心
   数据全部来自真实接口（GET /me/warehouse + GET /me/configs），不写死任何插槽/插件。
   ===================================================================== */
'use strict';

window.Slots = (function () {

var P = window.PXD, IK = window.IconKit;
var cjk = P.cjk, cjkW = P.cjkW, cjkH = P.cjkH, R = P.R, A = P.A, line = P.line, poly = P.poly,
    disc = P.disc, glow = P.glow, PI2 = P.PI2, clamp = P.clamp, mixC = P.mixC;
/* 与 iconkit / battle.html 同一套色（不新造色值） */
var Pal = (IK && IK.Pal) || {
  cyan: '#3ef2ff', cyanl: '#c9feff', mag: '#ff2ad4', magl: '#ffb6f2',
  acid: '#a6ff2e', acidl: '#e4ffb4', amber: '#ffb020', red: '#ff3b54',
  white: '#f2feff', steel: '#9fb4c6', violet: '#8a5cff'
};

/* ------------------------------------------------------------ 动画参数 */
var T = {
  IN_STAGGER: 48,    /* 逐个弹开间隔（ms）：要求 40–60 */
  IN_DUR: 250,       /* 单张卡展开时长（ms） */
  OUT_STAGGER: 34,   /* 收起间隔（ms，反向） */
  OUT_DUR: 190,      /* 单张卡收起时长（ms） */
  TPL_DUR: 190,      /* 中心模板槽（锚点）展开时长 */
  HOVER_DUR: 90      /* hover 提亮过渡 */
};

/* ------------------------------------------------------------ 几何常量 */
/* 尺寸层级：主界面角色（crest 高 306） >> 中心模板槽 > 外围插件槽
   2026-11-16：槽位**只画图标**（不再画品质方框/描边），所以半径就是图标的一半。
   2026-11-17（用户要求 2）：旧表是"边中点优先 + 角点补位"的矩形表（半宽 88 / 半高 66），
   于是上/下槽距中心 66、左/右槽距中心 88、角点 110 —— **距离不相等**（用户原话：
   "插件模板上面那个到模板的距离显然比右面那个到模板的距离短，我要距离完全相等"）。
   现在改成**同一半径 R 的等距环**：所有槽中心到模板中心的距离**完全相同**（±0.0px），
   只有角度不同：
     · 角色 = 6 个顶点方向（正上起顺时针，60° 一个）→ n<6 时取前 n 个方向，R 不变；
     · 技能 = 上/右/下/左（90° 一个）→ n>4 时按 360/n 等分角度，R 仍然不变。
   2026-11-17（用户要求 3）：整组以模板中心为基准等比放大 ×1.5（ZOOM）。 */
var ROLE = { tplR: 36, plugR: 30, max: 6, shape: 'hex' };
var SKILL = { tplHalf: 26, plugHalf: 24, max: 8, shape: 'square' };

var ZOOM = 1.5;            /* 装配层整体等比放大（模板槽 + 插件槽 + 槽内图标 一起放大） */
var ROLE_R = 117;          /* 角色环半径（设计像素，未乘 ZOOM） */
var SKILL_R = 74;          /* 技能环半径（设计像素，未乘 ZOOM） */
var RING_PAD = 8;          /* 整组离设计面边缘的最小留白 */
var RING_BOTTOM = 518;     /* 整组（含方框下方那一行名字）底边上限：
                              名字顶 = 底边 + 4、高 16 → 518 + 20 = 538，
                              离「出战」小角标（y=542 起）还有 4px，
                              也压不到三个配置槽（564 起）与「设为出战 648」。 */

/* 角度表（度，正上 = -90，顺时针为正）：只有角度不同，半径一律同一个 R */
function ringDirs(kind, n) {
  var out = [], i, m = Math.max(0, Math.min(n | 0, kind === 'role' ? ROLE.max : SKILL.max));
  if (kind === 'role') {
    /* 正六边形 6 个顶点方向（正上起，顺时针：上 / 右下… 实为 60° 等分） */
    for (i = 0; i < m; i++) out.push(-90 + i * 60);
    return out;
  }
  if (m <= 4) {
    /* 技能 4 槽 = 上 / 右 / 下 / 左（90°/90°），与旧表同方向，但**同一半径** */
    var base = [-90, 0, 90, 180];
    for (i = 0; i < m; i++) out.push(base[i]);
    return out;
  }
  for (i = 0; i < m; i++) out.push(-90 + i * (360 / m));   /* >4 槽：等分角度 */
  return out;
}

var KIND_CN = { role: '角色', skill: '技能' };
var SLOT_CN = {
  hp: '生命', mp: '法力', sp: '体力', atk: '攻击', def: '防御',
  any: '万能', special: '特殊', exclusive: '专属', general: '通用'
};
var QNAME = { common: 'COMMON', rare: 'RARE', epic: 'EPIC', legendary: 'LEGENDARY', mythic: 'MYTHIC' };
var FLAT = ['atk', 'def', 'hp', 'sp', 'mp'];

/* ---------------------------------------------------------------- 状态 */
var S = {
  phase: '',          /* '' | 'in' | 'on' | 'out' */
  kind: 'role',
  idx: 0,
  uid: '',
  t0: 0,
  tpl: null,
  cards: [],
  wh: null,
  target: null,
  hover: -1,
  hoverTpl: false,
  err: '',
  busy: false
};

var POP = { el: null, mask: null, mode: '', slot: -1, busy: false };

/* ------------------------------------------------------------- 小工具 */
function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
function fx() { return (window.DL && DL.fx) || { clamp01: function (t) { return t < 0 ? 0 : t > 1 ? 1 : t; },
  outBack: function (t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return 1 + 2.15 * Math.pow(t - 1, 3) + 1.15 * Math.pow(t - 1, 2); },
  inCubic: function (t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * t; } }; }
function hubData() { return (window.Hub && window.Hub.data) || {}; }
function viewedCfg() {
  var d = hubData();
  var list = (d.configs && d.configs.slots) || [];
  for (var i = 0; i < list.length; i++) if (list[i].slotId === d.viewed) return list[i];
  return list[0] || null;
}
function loadoutItem(kind, idx) {
  var cfg = viewedCfg();
  var lo = (cfg && cfg.loadout) || {};
  return kind === 'role' ? (lo.role || null) : (((lo.skills || [])[idx]) || null);
}
function bucket(wh, key) { return (wh && wh.buckets && wh.buckets[key]) || []; }
function findItem(wh, uid) {
  if (!wh || !wh.buckets || !uid) return null;
  for (var k in wh.buckets) {
    var list = wh.buckets[k];
    if (!Array.isArray(list)) continue;
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].uid === uid) return list[i];
  }
  return null;
}
/* ------------------------------------------- 已装配信息（uid → 配置号 1/2/3） */
/* 数据源：GET /api/v1/me/configs（Hub.data.configs）——三份配置的 loadout 里引用的 uid。
   覆盖两类：
     · 角色 / 技能模板本体（loadout.role.uid / loadout.skills[].uid）
     · 已装插件（role.slots[].pluginUid / skills[].slots[].pluginUid）
   兜底：配置还没拉回来时用仓库自带的 usage（{uid:{slotIds:['slot1']}}，
   服务端已经按配置算好了），两边都不空才算"没装配"。 */
var CFG_REF = {};
function cfgRefIndex() {
  var d = hubData();
  var list = (d.configs && d.configs.slots) || [];
  var map = {};
  function add(uid, n) {
    if (!uid) return;
    var arr = map[uid] || (map[uid] = []);
    if (arr.indexOf(n) < 0) arr.push(n);
  }
  list.forEach(function (cfg, i) {
    if (!cfg) return;
    var n = i + 1;
    var lo = cfg.loadout || {};
    add(lo.role && lo.role.uid, n);
    ((lo.role && lo.role.slots) || []).forEach(function (s) { if (s) add(s.pluginUid, n); });
    (lo.skills || []).forEach(function (sk) {
      if (!sk) return;
      add(sk.uid, n);
      (sk.slots || []).forEach(function (s) { if (s) add(s.pluginUid, n); });
    });
  });
  /* 兜底：仓库 usage（只在配置里没登记时补，顺序仍按配置号） */
  var wh = (d.wh && d.wh.usage) || {};
  for (var uid in wh) {
    if (map[uid]) continue;
    var ids = (wh[uid] && wh[uid].slotIds) || [];
    ids.forEach(function (sid) {
      var m = /^slot(\d+)$/.exec(String(sid));
      if (m) add(uid, parseInt(m[1], 10));
    });
  }
  for (var k in map) map[k].sort(function (a, b) { return a - b; });
  return map;
}
function refreshCfgRef() { CFG_REF = cfgRefIndex(); return CFG_REF; }
/* 某个 uid 被哪几份配置引用；返回 [1] / [1,2] / [] */
function cfgNums(uid) {
  if (!uid) return [];
  if (!CFG_REF || !Object.keys(CFG_REF).length) refreshCfgRef();
  return CFG_REF[uid] ? CFG_REF[uid].slice() : [];
}
/* 角标统一写成罗马数字（用户要求：配置 1/2/3 → I / II / III）。
   角标的"号"只有一个来源 = 该物品被哪几份配置引用（cfgNums），这里只负责把号写成罗马数字；
   仓库网格、插件候选、角色/技能模板列表、仓库详情头部四处共用同一套写法。 */
var CFG_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };
function romanOf(n) { return CFG_ROMAN[n] || String(n); }
function cfgText(nums) { return (nums || []).map(romanOf).join('/'); }
function cfgWhy(nums) {
  return '已装配于配置 ' + ((nums || []).map(romanOf).join('、') || '');
}
function cfgNumsText(uid) { return cfgText(cfgNums(uid)); }
/* 当前主界面看的是第几份配置（1 起；与角标同源 = slots[] 的下标） */
function viewedCfgNo() {
  var d = hubData();
  var list = (d.configs && d.configs.slots) || [];
  for (var i = 0; i < list.length; i++) if (list[i].slotId === d.viewed) return i + 1;
  return 1;
}
/* 当前在看的那份配置是不是**正在出战**那份（出战标记只有一个真源：Hub.data.battle，
   兜底 configs.activeSlotId / me.battleSlot —— 与 hub.applyMe/applyConfigs 同口径）。
   用途：出战配置里的模板可以换、但不能卸（卸完就不完整了，服务端 loadout_invalid 会拒）。 */
function viewedIsBattle() {
  var d = hubData();
  var cfg = viewedCfg();
  if (!cfg) return false;
  var act = d.battle || (d.configs && d.configs.activeSlotId) || (d.me && d.me.battleSlot) || '';
  return !!act && cfg.slotId === act;
}
/* 角色/技能模板的"槽位说明"（装配中那一行与候选行共用同一句） */
function tplSlotLine(it) {
  var sl = (it && it.slots) || [];
  return sl.length + ' 插槽 · ' + (sl.map(function (s) { return slotCN(s && s.type); }).join(' / ') || '无插槽');
}

function slotCN(t) { return SLOT_CN[t] || t || ''; }
function shortName(s) {
  var v = String(s || '');
  return v.length > 6 ? v.slice(0, 5) + '…' : v;
}
/* 槽位-插件类型匹配（与服务端 core/items.slotMatches 同一判据） */
function slotMatches(pluginSlot, slotType) {
  if (pluginSlot === slotType) return true;
  return slotType === 'any' && FLAT.indexOf(pluginSlot) >= 0;
}
function templateType(templateId) {
  var m = /^skill_(.+)$/.exec(String(templateId || ''));
  return m ? m[1] : '';
}
function pointUsed(role, wh) {
  var sum = 0;
  ((role && role.slots) || []).forEach(function (s) {
    if (!s || !s.pluginUid) return;
    var p = findItem(wh, s.pluginUid);
    if (p && typeof p.pointCost === 'number') sum += p.pointCost;
  });
  return sum;
}
function affixLine(it) {
  var out = [];
  (it.affixes || []).forEach(function (a) { if (a && a.desc) out.push(a.desc); });
  if (!out.length && it.desc) out.push(it.desc);
  return out.join(' / ');
}

/* --------------------------------------------------------- 几何：位置 */
function layerEls() { return (window.HUB_LAYOUT && window.HUB_LAYOUT.elements) || []; }
function crestCenter() {
  var els = layerEls();
  for (var i = 0; i < els.length; i++) {
    if (els[i].id !== 'crest_role') continue;
    var r = els[i].rect, pts = (els[i].pathPointsPx || []).map(function (p) { return [r[0] + p[0], r[1] + p[1]]; });
    if (!pts.length) return [r[0] + r[2] / 2, r[1] + r[3] / 2];
    return P.polyCentroid(pts);
  }
  return [640, 281];
}
function skillCenter(idx) {
  var els = layerEls(), id = 'skill_' + (idx + 1);
  for (var i = 0; i < els.length; i++) {
    if (els[i].id === id) {
      var r = els[i].rect;
      return [r[0] + r[2] / 2, r[1] + r[3] / 2];
    }
  }
  return [640, 434];
}
function hexPts(cx, cy, r) {
  var out = [], i, a;
  for (i = 0; i < 6; i++) {
    a = -Math.PI / 2 + i * (PI2 / 6);
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}
function sqPts(cx, cy, h) {
  return [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]];
}
function shapeAt(shape, cx, cy, r) { return shape === 'square' ? sqPts(cx, cy, r) : hexPts(cx, cy, r); }
function bbox(pts) {
  var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  pts.forEach(function (p) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  });
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}
/* 整组外包络（模板槽 + 全部插件槽）：给"放大后不许出画面、不许压下方按钮"用 */
function groupBox(cx, cy, offs, rTpl, rPlug) {
  var x0 = cx - rTpl, y0 = cy - rTpl, x1 = cx + rTpl, y1 = cy + rTpl;
  offs.forEach(function (o) {
    if (cx + o[0] - rPlug < x0) x0 = cx + o[0] - rPlug;
    if (cx + o[0] + rPlug > x1) x1 = cx + o[0] + rPlug;
    if (cy + o[1] - rPlug < y0) y0 = cy + o[1] - rPlug;
    if (cy + o[1] + rPlug > y1) y1 = cy + o[1] + rPlug;
  });
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}
/* 一份"环的布局方案"：中心（含整组微调 dx/dy 后的落点）+ 同一半径 R + 角度表 + 半径尺寸。
   tplGeom / plugGeom 都从这里取数 —— 两者**一定**共用同一个中心与同一套微调，
   组内相对关系不变（用户要求 3 的"整组往上/下微调"）。 */
function ringPlan(kind, idx, n) {
  var c = kind === 'role' ? crestCenter() : skillCenter(idx);
  var G = kind === 'role' ? ROLE : SKILL;
  var R = (kind === 'role' ? ROLE_R : SKILL_R) * ZOOM;
  var tplR = (kind === 'role' ? G.tplR : G.tplHalf) * ZOOM;
  var plugR = (kind === 'role' ? G.plugR : G.plugHalf) * ZOOM;
  var dirs = ringDirs(kind, n);
  var offs = dirs.map(function (deg) {
    var a = deg * Math.PI / 180;
    return [Math.cos(a) * R, Math.sin(a) * R];
  });
  var bx = groupBox(c[0], c[1], offs, tplR, plugR);
  var dx = 0, dy = 0;
  if (bx.x0 < RING_PAD) dx = RING_PAD - bx.x0;
  if (bx.x1 + dx > 1280 - RING_PAD) dx = 1280 - RING_PAD - bx.x1;
  if (bx.y1 > RING_BOTTOM) dy = RING_BOTTOM - bx.y1;
  if (bx.y0 + dy < RING_PAD) dy = RING_PAD - bx.y0;      /* 上边更紧时以上边为准（不越出画面） */
  return {
    cx: c[0] + dx, cy: c[1] + dy, R: R, dirs: dirs, offs: offs,
    tplR: tplR, plugR: plugR, shape: G.shape, dx: dx, dy: dy
  };
}
/* 中心模板槽：位置 = 环中心（同一份 plan），半径 ×ZOOM */
function tplGeom(kind, idx, n) {
  var p = ringPlan(kind, idx, n == null ? (kind === 'role' ? ROLE.max : 4) : n);
  return { cx: p.cx, cy: p.cy, ox: p.cx, oy: p.cy, shape: p.shape, r: p.tplR };
}
/* 外围槽：**同一半径 R 的等距布点**（方向见 ringDirs），数量 = 真实槽数 */
function plugGeom(kind, idx, n) {
  var p = ringPlan(kind, idx, n);
  var out = [];
  for (var i = 0; i < p.dirs.length; i++) {
    out.push({
      cx: p.cx + p.offs[i][0],
      cy: p.cy + p.offs[i][1],
      ox: p.cx, oy: p.cy,
      shape: p.shape,
      r: p.plugR
    });
  }
  return out;
}

/* ------------------------------------------------------------- 重建数据 */
function rebuild() {
  refreshCfgRef();                       /* 已装配角标：配置引用表每次重建都刷新（数据很小） */
  var item = loadoutItem(S.kind, S.idx);
  if (item && item.uid) S.uid = item.uid;
  else if (!item) S.uid = '';
  var whIt = item && item.uid ? findItem(S.wh, item.uid) : null;
  S.target = whIt || item || null;
  var slots = (S.target && S.target.slots) || [];
  var n = Math.min(slots.length, S.kind === 'role' ? ROLE.max : SKILL.max);
  var geo = plugGeom(S.kind, S.idx, n);
  S.cards = geo.map(function (g, i) {
    var s = slots[i] || {};
    return {
      i: i, cx: g.cx, cy: g.cy, ox: g.ox, oy: g.oy, shape: g.shape, r: g.r,
      slot: s,
      hasPlug: !!s.pluginUid,
      plugin: s.pluginUid ? findItem(S.wh, s.pluginUid) : null
    };
  });
  S.tpl = tplGeom(S.kind, S.idx, n);        /* 与插件槽共用同一份 ringPlan（同中心、同微调） */
  if (S.hover >= S.cards.length) S.hover = -1;
}
function loadWarehouse() {
  return DL.fetchWarehouse({ force: true, silent: true }).then(function (r) {
    if (r.ok) { S.wh = r.data; rebuild(); }
    else DL.toast('读取仓库失败', 'err', 3600);
  });
}

/* ------------------------------------------------------------- 卡片绘制 */
function tile(item, px) {
  var H = window.Hub;
  if (!H || !H.icon) return null;
  return H.icon(item, px);
}

/* 空槽的**唯一**外观（外围插件空槽 + 中心空模板槽共用，2026-11-21 用户要求）：
   闭合方框（像素矩形，硬边不糊）+ 中央＋，低对比但一眼可辨；
   hover 时边框提亮 + 外发光，手感与已装槽一致。
   旧版中心模板槽只画一个孤零零的＋、外围空槽是方框+加号 → 同一层里两种观感，
   现在统一成"方框里带加号"。
   尺寸/端点不变：方框半边长 r*0.94（与插件图标方块 r*2.0 同档），位置仍是槽心。 */
function paintEmptyBox(cx, cy, r, hov) {
  var h2 = r * 0.94;
  var bx0 = Math.round(cx - h2), by0 = Math.round(cy - h2);
  var bw = Math.max(3, Math.round(h2 * 2)), bh = bw;
  var bc = mixC('#5b8dad', '#eafeff', hov);
  var ba = 0.50 + hov * 0.38;
  R(bx0, by0, bw, bh, A('#0a1725', 0.74 + hov * 0.08));                 /* 背景（暗，但不是透明） */
  R(bx0, by0, bw, 1, A(bc, ba));                                        /* 上边 */
  R(bx0, by0 + bh - 1, bw, 1, A(bc, ba));                               /* 下边 */
  R(bx0, by0, 1, bh, A(bc, ba));                                        /* 左边 */
  R(bx0 + bw - 1, by0, 1, bh, A(bc, ba));                               /* 右边 */
  if (hov) glow(cx, cy, r * 1.6, Pal.cyanl, 0.10);
  var ec = mixC('#a3c4d6', '#eafeff', hov);
  /* ＋ 的字号与基线跟着半径走（放大 ×ZOOM 后不会变成"小加号 + 大方框"） */
  cjk('＋', cx, cy - r * 0.375, Math.max(11, Math.round(r * 0.708)), A(ec, 0.72 + hov * 0.26), 'center');
}

/* ------------------------------------------------- 方框正下方的名字（2026-11-25）
   用户口径：装配弹窗里**每个槽位方框下面**都要有名字 ——
     · 角色/技能模板槽 → 模板名（「均衡」「专家·攻击」/「近战」「平射」…）
     · 外围插件槽     → 该槽已装插件的名字（「攻击 +15%」「吸血」「双刃」…）
     · 空槽           → 「空」
   颜色/字号沿用 hub.js 主界面名字那一档（次行动档 #b6d3e2，字号 11），
   长名字按可用宽度逐字截断 + 省略号，绝不撑破相邻方框/下方按钮。 */
var NAME_COL = '#b6d3e2';
var NAME_HI = '#d9eefb';
var NAME_SIZE = 11;
var SLOT_NAMES = [];               /* 本帧实际画出的名字（只读，给验收） */

function fitName(s, maxW, size) {
  s = String(s == null ? '' : s);
  if (!s) return '';
  if (cjkW(s, size) <= maxW) return s;
  while (s.length > 1 && cjkW(s + '…', size) > maxW) s = s.slice(0, -1);
  return s + '…';
}
/* cx = 方框中心；bottom = 方框下沿（设计坐标）；返回实际写出去的字符串 */
function drawSlotName(key, cx, bottom, text, maxW, hov, size) {
  var sz = size || NAME_SIZE;
  var t = fitName(text, maxW, sz);
  if (!t) return '';
  var y = bottom + 4;
  cjk(t, cx, y, sz, hov ? NAME_HI : NAME_COL, 'center');
  SLOT_NAMES.push({ key: key, text: t, cx: Math.round(cx), y: Math.round(y),
                    w: Math.round(cjkW(t, sz)), h: cjkH(sz), size: sz });
  return t;
}
function slotNameMaxW(r) { return Math.max(64, Math.round(r * 2 + 14)); }


function paintTpl(ctx, q, alpha, hov, scale) {
  var g = S.tpl;
  if (!g) return;
  var cx = g.cx, cy = g.cy;
  var sp = 0.72 + 0.28 * q;
  var r = g.r * sp;
  var isRole = S.kind === 'role';
  ctx.save();
  ctx.globalAlpha = alpha;
  if (hov) glow(cx, cy, r * 2.8, Pal.cyanl, 0.15);

  var t = clamp((q - 0.35) / 0.65, 0, 1);
  if (t > 0) {
    ctx.globalAlpha = alpha * t;
    /* 仓库真源优先（rebuild 已把 S.target 定为 whItem || 配置引用）：
       这样配置里只存 uid 时，图标与名字也不会落空。 */
    var item = S.target || loadoutItem(S.kind, S.idx);
    /* 只画图标本身：不画方框、不画描边、不写名字（品质靠图标自己的颜色） */
    var px = Math.round(r * 2.0);
    if (item) {
      var tl = tile(item, px);
      if (tl) ctx.drawImage(tl.c, Math.round((cx - px / 2) * scale), Math.round((cy - px / 2) * scale), tl.px, tl.px);
    } else {
      /* 没装角色/技能：与外围空插槽同一套观感（方框 + 加号），占位不再是裸＋ */
      paintEmptyBox(cx, cy, r, hov);
    }
    /* 方框正下方一行名字：模板名（空 = 「空」）；字号 12 与主界面角色名同档 */
    drawSlotName('tpl_' + S.kind, cx, cy + r, item ? (item.name || '') : '空',
      slotNameMaxW(r), hov, 12);
    /* 没有任何引导文字：hover 只提亮，不写字 */
  }
  ctx.restore();
}

function paintPlug(ctx, card, q, alpha, hov, scale) {
  var cx = card.ox + (card.cx - card.ox) * q;
  var cy = card.oy + (card.cy - card.oy) * q;
  var sp = 0.70 + 0.30 * q;
  var r = card.r * sp;
  ctx.save();
  ctx.globalAlpha = alpha;
  /* 与中心的一点连线：说明"这个槽挂在谁身上"（极淡，不构成框） */
  line(card.ox, card.oy, cx, cy, A(hov ? Pal.cyanl : Pal.cyan, 0.05 + (hov ? 0.10 : 0)));

  var t = clamp((q - 0.35) / 0.65, 0, 1);
  if (t > 0) {
    ctx.globalAlpha = alpha * t;
    if (card.plugin) {
      /* 只画插件图标本身：品质方框/描边/槽类型字全部去掉（品质由图标自身颜色体现） */
      var px = Math.round(r * 2.0);
      var tl = tile(card.plugin, px);
      if (tl) ctx.drawImage(tl.c, Math.round((cx - px / 2) * scale), Math.round((cy - px / 2) * scale), tl.px, tl.px);
      if (hov) {
        /* hover：四角短准星（开口，不是闭合的框） */
        var e = r * 0.92, L = Math.round(7 * ZOOM);
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (s2) {
          line(cx + s2[0] * e, cy + s2[1] * e, cx + s2[0] * (e + L), cy + s2[1] * e, A(Pal.cyanl, 0.9));
          line(cx + s2[0] * e, cy + s2[1] * e, cx + s2[0] * e, cy + s2[1] * (e + L), A(Pal.cyanl, 0.9));
        });
      }
    } else {
      /* 空槽（2026-11-16 需求「空白槽位只有一个加号和周围四个角，太难辨识」）：
         **有背景 + 有边框**，中间一个＋；与中心空模板槽共用 paintEmptyBox
         （2026-11-21：两条路径合成一处，样式不再分叉）。 */
      paintEmptyBox(cx, cy, r, hov);
    }
    /* 方框正下方一行名字：已装插件名 / 「空」 */
    var nm = card.plugin ? (card.plugin.name || '') : (card.hasPlug ? '…' : '空');
    drawSlotName(S.kind + '_' + S.idx + '_slot_' + card.i, cx, cy + r, nm,
      slotNameMaxW(r), hov, NAME_SIZE);
  }
  ctx.restore();
}

/* 展开 / 收起的进度（0..1 的"展开度" + 透明度） */
function progCard(elapsed, i, n) {
  var f = fx();
  if (S.phase !== 'out') {
    var p = clamp((elapsed - T.TPL_DUR - i * T.IN_STAGGER) / T.IN_DUR, 0, 1);
    return { q: f.outBack(p, 1.15), a: clamp(p * 2.4, 0, 1) };
  }
  var j = n - 1 - i;                     /* 反向：最后一个先收 */
  var p2 = clamp(1 - (elapsed - j * T.OUT_STAGGER) / T.OUT_DUR, 0, 1);
  return { q: f.inCubic(p2), a: p2 };
}
function progTpl(elapsed, n) {
  var f = fx();
  if (S.phase !== 'out') {
    var p = clamp(elapsed / T.TPL_DUR, 0, 1);
    return { q: f.outBack(p, 1.10), a: clamp(p * 2.2, 0, 1) };
  }
  var p2 = clamp(1 - (elapsed - n * T.OUT_STAGGER) / T.OUT_DUR, 0, 1);
  return { q: f.inCubic(p2), a: p2 };
}

/* hub.js 每帧调用（ctx = 主画布，scale = 每设计像素的设备像素数） */
function drawCards(ctx, scale, tMs) {
  syncWall();                       /* 事件墙与"层是否开着"每帧对齐（幂等，只做一次 DOM 增删） */
  SLOT_NAMES = [];                  /* 本帧名字先清空，只记录真正画出去的 */
  if (!S.phase) return;
  var el = now() - S.t0;
  var n = S.cards.length;
  var pt = progTpl(el, n);
  if (pt.a > 0.001) paintTpl(ctx, pt.q, pt.a, S.hoverTpl, scale);
  for (var i = 0; i < n; i++) {
    var pr = progCard(el, i, n);
    if (pr.a <= 0.001) continue;
    paintPlug(ctx, S.cards[i], pr.q, pr.a, S.hover === i, scale);
  }
  if (S.phase === 'in' && el > T.TPL_DUR + n * T.IN_STAGGER + T.IN_DUR) S.phase = 'on';
  if (S.phase === 'out' && el > (n + 1) * T.OUT_STAGGER + T.OUT_DUR) {
    S.phase = ''; S.cards = []; S.tpl = null; S.target = null;
  }
}

/* ------------------------------------------------------------------ 命中 */
function cardPts(c) { return shapeAt(c.shape, c.cx, c.cy, c.r); }
function hitCards(pt) {
  for (var i = S.cards.length - 1; i >= 0; i--) {
    if (P.inPoly(pt, cardPts(S.cards[i]))) return i;
  }
  return -1;
}
function hitTpl(pt) {
  if (!S.tpl) return false;
  return P.inPoly(pt, shapeAt(S.tpl.shape, S.tpl.cx, S.tpl.cy, S.tpl.r));
}
function interactive() { return S.phase === 'in' || S.phase === 'on'; }

/* =====================================================================
   事件墙 + 共享业务锁（2026-11-17，用户第 3 次报的穿透）
   ---------------------------------------------------------------------
   为什么上一版没挡住（真实鼠标实测的顺序证据见 _review/t3-ev-order.json）：
     · 环绕层是**画在 canvas 上**的，DOM 里没有任何它的元素；
     · .spopmask 只在"槽旁菜单/候选弹窗"打开时才存在 → **只有环绕层**时
       页面上一个遮挡物都没有；
     · hub.js 的 pointermove/pointerdown/pointerup 挂在 <canvas> 上（冒泡阶段），
       槽旁弹窗开着时靠 slots.js 的 document 捕获守卫 stopPropagation 才吃得到；
       环绕层开着时 POP.el 为空 → 守卫直接放行 → canvas 照常按坐标 hitTest，
       「排行」既会 hover 高亮，也会被真的点进去。
   两道互相独立的闸门（顺序无关）：
     1) 事件墙 .dlwall：环绕层一打开就挂上的**真 DOM 遮罩**（fixed + inset:0，
        z-index 压住 canvas 与页面元素，低于槽旁弹层）。指针事件落在遮罩上，
        物理到不了 canvas；遮罩自己把坐标翻译成环绕层命中：
        点卡片 = 开该槽的候选/菜单弹层，点模板 = 换模板，点空白 = 收起一层。
     2) 共享业务锁 Slots.locked() / DL.uiLock：hub 的四个指针处理**开头就 return**，
        不更新 hover、不做 hitTest、不 fire —— 不依赖事件顺序，遮罩万一被摘掉也拦得住。
   关掉一层后 350ms 内 locked() 仍为真（GUARD_SWALLOW_MS），双击/连点的第二下漏不下去。
   ===================================================================== */
var WALL = { el: null, downPt: null, resized: false };

function stopWall(ev) {
  ev.stopPropagation();
  if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
}
/* 与 hub 完全同一套坐标换算（直接复用 hub 的 canvasPt，避免两处公式漂移） */
function wallPt(ev) {
  var H = window.Hub;
  if (!H || !H.canvasPt) return null;
  var pt = H.canvasPt(ev);
  if (!pt || !isFinite(pt.x) || !isFinite(pt.y)) return null;
  return pt;
}
function onWallMove(ev) {
  stopWall(ev);
  var pt = wallPt(ev);
  if (pt && interactive()) pointer(pt);      /* 环绕层自己的 hover 照常（只亮槽，不亮下层按钮） */
}
function onWallDown(ev) {
  stopWall(ev);
  WALL.downPt = wallPt(ev);
  if (POP.el) closePopup();                  /* 弹层开着：点遮罩只关最上面一层 */
}
function onWallUp(ev) {
  stopWall(ev);
  var pt = wallPt(ev) || WALL.downPt;
  WALL.downPt = null;
  if (POP.el) { closePopup(); return; }
  if (!interactive() || !pt) { swallow(); syncWall(); return; }
  var i = hitCards(pt);
  if (i >= 0) { openSlotPopup(i); return; }  /* 点槽：开候选/菜单（一层） */
  if (hitTpl(pt)) { openTplPopup(); return; }/* 点模板：换模板（一层） */
  swallow();                                 /* 点空白：收起环绕层，一次只关一层 */
  closeRing();
  syncWall();
}
function mountWall() {
  if (WALL.el) return;
  var host = popHost();
  if (!host) return;
  var el = document.createElement('div');
  el.className = 'dlwall';
  el.dataset.slots = 'ring';                 /* 验收脚本用它证明"墙真的在 DOM 里" */
  el.setAttribute('aria-hidden', 'true');
  el.addEventListener('pointermove', onWallMove);
  el.addEventListener('pointerdown', onWallDown);
  el.addEventListener('pointerup', onWallUp);
  el.addEventListener('pointercancel', function (ev) { stopWall(ev); WALL.downPt = null; });
  el.addEventListener('click', stopWall);
  el.addEventListener('contextmenu', function (ev) { ev.preventDefault(); stopWall(ev); });
  el.addEventListener('wheel', stopWall, { passive: true });
  host.appendChild(el);
  WALL.el = el;
  fitWall();
  if (!WALL.resized) {
    WALL.resized = true;
    window.addEventListener('resize', fitWall);
    if (window.DL && DL.bus && DL.bus.on) DL.bus.on('stage', fitWall);
  }
}
/* #stage 带 transform（缩放到铺满视口），它是 fixed 子元素的包含块 →
   CSS 的 inset:0 只等于 1280×720 设计面。为了**真的铺满整个视口**（含 16:10 之类
   尺寸的黑边），这里按 stage 的实时缩放/偏移把遮罩的盒子换算成"整屏"：
   设计像素 = (CSS 像素 − 偏移) / 缩放。换算后遮罩的 getBoundingClientRect 恒等于视口。 */
function fitWall() {
  var el = WALL.el;
  var cvs = (window.Hub && Hub.canvas) ? Hub.canvas() : null;
  if (!el || !cvs) return;
  var r = cvs.getBoundingClientRect();
  if (!r || !r.width || !r.height) return;
  var sc = r.width / 1280;
  var vw = window.innerWidth, vh = window.innerHeight;
  el.style.left = (-r.left / sc) + 'px';
  el.style.top = (-r.top / sc) + 'px';
  el.style.width = (vw / sc) + 'px';
  el.style.height = (vh / sc) + 'px';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
}
function unmountWall() {
  var el = WALL.el;
  WALL.el = null;
  WALL.downPt = null;
  if (el && el.parentNode) el.parentNode.removeChild(el);
}
function syncWall() {
  if (interactive()) { if (!WALL.el) mountWall(); }
  else if (WALL.el) unmountWall();
}
/* 是否"有层开着"（环绕层含收起动画 + 槽旁弹层）：hub 的业务锁直接用它 */
function isOpen() { return !!S.phase || !!POP.el; }
/* 锁：有层开着，或刚关掉还在 350ms 静默期 → 一律不响应下层 */
function locked() { return isOpen() || Date.now() < guardUntil; }

/* ------------------------------------------------------------ 开关环绕层 */
function openFor(key) {
  var kind = key === 'crest_role' ? 'role' : 'skill';
  var idx = kind === 'role' ? 0 : (parseInt(String(key).replace('skill_', ''), 10) - 1);
  var cfg = viewedCfg();
  if (!cfg) { DL.toast('还没有配置数据', 'warn'); return; }
  /* 已经在同一目标上再点一次 = 直接开"换模板"（等价于点中心模板槽） */
  if (interactive() && S.kind === kind && S.idx === idx) { openTplPopup(); return; }
  closePopup(true);
  S.kind = kind;
  S.idx = idx;
  S.hover = -1;
  S.hoverTpl = false;
  S.err = '';
  var it = loadoutItem(kind, idx);
  S.uid = it && it.uid ? it.uid : '';
  /* 主界面已经把仓库拉回来了（Hub.data.wh）→ 直接同步用，别让第一帧画成空槽 */
  if (!S.wh && window.Hub && Hub.data && Hub.data.wh) S.wh = Hub.data.wh;
  S.phase = 'in';
  S.t0 = now();
  rebuild();
  syncWall();                                /* 立刻挂墙：不等下一帧，第一下点击就被挡住 */
  if (!S.wh) loadWarehouse();
}
function closeRing() {
  closePopup();
  if (!S.phase || S.phase === 'out') return;
  S.phase = 'out';
  S.t0 = now();
  S.hover = -1;
  S.hoverTpl = false;
  unmountWall();                             /* 收起动画期间不再需要墙（业务锁兜底） */
}
function centerKey() { return S.kind === 'role' ? 'crest_role' : ('skill_' + (S.idx + 1)); }
function active() { return !!S.phase; }

/* ---- 指针（hub 转发，坐标是 1280×720 设计坐标） ---- */
function pointer(pt) {
  if (!interactive()) { S.hover = -1; S.hoverTpl = false; return false; }
  var i = hitCards(pt);
  var tp = i < 0 && hitTpl(pt);
  S.hover = i;
  S.hoverTpl = !!tp;
  return i >= 0 || tp;
}
function pointerDown(pt) {
  if (POP.el) return true;                       /* 弹层开着：这次按下交给 pointerUp 收弹层 */
  if (!interactive()) return false;
  return hitCards(pt) >= 0 || hitTpl(pt);
}
function pointerUp(pt) {
  if (POP.el) { closePopup(); return true; }     /* 点画布任何位置：只收弹层 */
  if (!interactive()) return false;
  var i = hitCards(pt);
  if (i >= 0) { openSlotPopup(i); return true; }
  if (hitTpl(pt)) { openTplPopup(); return true; }
  return false;
}

/* ---------------------------------------------------------------- 请求 */
function afterWrite(msg) {
  S.busy = false;
  POP.busy = false;
  closePopup();
  DL.invalidate(['warehouse', 'configs', 'me']);
  if (msg) DL.toast(msg, 'ok');
  return DL.fetchWarehouse({ force: true, silent: true }).then(function (r) {
    if (r.ok) S.wh = r.data;
    rebuild();
    DL.bus.emit('configs:changed');
  });
}

function doAssemble(slotIndex, plugin) {
  if (S.busy) return;
  var target = S.target;
  if (!target) return;
  S.busy = true;
  POP.busy = true;
  var slot = (target.slots || [])[slotIndex] || {};
  var occupied = !!slot.pluginUid;
  var pre = occupied
    ? DL.post('/api/v1/me/warehouse/disassemble',
        { targetUid: target.uid, slotIndex: slotIndex }, { silent: true })
    : Promise.resolve({ ok: true });
  pre.then(function (r0) {
    if (!r0.ok) {
      S.busy = false; POP.busy = false;
      DL.toast('卸不下原来的插件', 'err', 3600);
      return null;
    }
    return DL.post('/api/v1/me/warehouse/assemble',
      { targetUid: target.uid, pluginUid: plugin.uid, slotIndex: slotIndex }, { silent: true })
      .then(function (r) {
        if (!r.ok) {
          S.busy = false; POP.busy = false;
          DL.toast('装不上这件插件', 'err', 3600);
          return;
        }
        afterWrite('已装配 ' + (plugin.name || ''));
      });
  });
}

function doClear(slotIndex) {
  if (S.busy) return;
  var target = S.target;
  if (!target) return;
  S.busy = true;
  POP.busy = true;
  DL.post('/api/v1/me/warehouse/disassemble',
    { targetUid: target.uid, slotIndex: slotIndex }, { silent: true })
    .then(function (r) {
      if (!r.ok) {
        S.busy = false; POP.busy = false;
        DL.toast('卸不下这件插件', 'err', 3600);
        return;
      }
      afterWrite('已卸下');
    });
}

/* 替换角色 / 技能模板：PUT /me/configs/:slotId（loadout 只给 uid，正文由服务端按仓库解析） */
/* ------------------------------------------- 换模板前的冲突预判（只读，不动服务端）
   服务端的两条判据（都能从 GET /api/v1/me/configs 提前算出来）：
     ① 同一份配置内，角色 uid + 技能[0..2] uid 必须两两不同
        → 撞了 400 loadout_invalid「同一物品被多处引用: <uid>（一件物品同时只能占一个位置）」
        （server/loadout.js resolveItems 的 mark()，顺序 = 角色 → 技能 1 → 2 → 3）
     ② 一件物品同时只能被一份配置引用（跨配置独占）
        → 撞了 409 item_in_use「物品已被其它配置使用」
        （server/account.js exclusivityDetails，依据 = archive.warehouseUsage[uid].slotIds）
   doSetTemplate 提交的正文只带 uid（role.uid / skills[i].uid），所以只要把"换上去之后的
   那 4 个 uid"排一遍，就能在点之前判断 ①；② 用同一张引用表（cfgNums）判断。
   字段来源：slots[i].loadout.role.uid、slots[i].loadout.skills[j].uid。 */
function tplCells(cfg, kind, idx, uid) {
  var lo = (cfg && cfg.loadout) || {};
  var cur = lo.skills || [];
  var out = [{ who: '角色', uid: kind === 'role' ? uid : ((lo.role && lo.role.uid) || '') }];
  for (var i = 0; i < 3; i++) {
    var u = (kind === 'skill' && i === idx) ? uid : ((cur[i] && cur[i].uid) || '');
    out.push({ who: '技能 ' + (i + 1), uid: u });
  }
  return out;
}
/* 找出第一处重复：{uid, heldBy（先占位的那个）, hits（被判定重复的那个）}；没有 → null */
function tplDup(cells) {
  var seen = {}, dup = null;
  cells.forEach(function (c) {
    if (!c.uid) return;
    if (seen[c.uid]) {
      if (!dup) dup = { uid: c.uid, heldBy: seen[c.uid], hits: c.who };
      return;
    }
    seen[c.uid] = c.who;
  });
  return dup;
}
var KIND_TXT = { role: '角色', skill: '技能' };
/* 预判一件候选：{ok, why}。ok=false 的行照样列出来、照样可点，点了把原因说清楚。 */
function tplConflict(kind, idx, cand, cfg) {
  var uid = cand && cand.uid ? cand.uid : '';
  var mine = kind === 'role' ? '角色' : ('技能 ' + (idx + 1));
  /* ① 这份配置自己就写不进去：换成这一件之后仍有别处两两重复 */
  var dup = tplDup(tplCells(cfg, kind, idx, uid));
  if (dup) {
    if (uid && dup.uid === uid) return { ok: false, why: '这件物品已经被占用' };
    return { ok: false, why: '这份配置里已经有这件物品' };
  }
  /* ② 候选被别的配置占着（跨配置独占） */
  var cur = viewedCfgNo();
  var others = cfgNums(uid).filter(function (n) { return n !== cur; });
  if (others.length) {
    return { ok: false, why: '这件物品在别的配置里' };
  }
  return { ok: true, why: '' };
}

function doSetTemplate(kind, item) {
  var cfg = viewedCfg();
  if (!cfg) { DL.toast('还没有配置数据', 'warn'); return; }
  var lo = cfg.loadout || {};
  var curSkills = lo.skills || [];
  var loadout = {
    role: kind === 'role' ? { uid: item.uid } : (lo.role && lo.role.uid ? { uid: lo.role.uid } : null),
    skills: [0, 1, 2].map(function (i) {
      if (kind === 'skill' && i === S.idx) return { uid: item.uid };
      var sk = curSkills[i];
      return sk && sk.uid ? { uid: sk.uid } : null;
    }),
    ai: lo.ai || null
  };
  var name = cfg.name || cfg.slotId;
  S.busy = true;
  DL.api('/api/v1/me/configs/' + encodeURIComponent(cfg.slotId),
    { method: 'PUT', body: { name: name, loadout: loadout }, silent: true }).then(function (r) {
      S.busy = false;
      if (!r.ok) {
        DL.toast('这件物品换不上去', 'err', 4200);
        return;
      }
      S.uid = item.uid;
      closePopup();
      DL.invalidate(['warehouse', 'configs', 'me']);
      DL.toast('已换上 ' + (item.name || ''), 'ok');
      var p = (window.Hub && Hub.reload) ? Hub.reload() : Promise.resolve();
      Promise.resolve(p).then(function () {
        return DL.fetchWarehouse({ force: true, silent: true });
      }).then(function (w) {
        if (w && w.ok) S.wh = w.data;
        rebuild();
      });
      DL.bus.emit('configs:changed');
    });
}

/* 卸下角色 / 技能模板：与 doSetTemplate 同一条 PUT，只把这一格写成 null。
   · 非出战配置：正常卸下（服务端 D-160 起允许非出战槽不完整）。
   · 出战配置：**不可卸**（服务端会以 loadout_invalid 拒绝不完整的出战配置）。
     按钮已经是 disabled（natives 吞掉 click），这里再判一次 —— 保证"点了也什么都不发生"：
     不发请求、不弹提示、数据不动。 */
function doClearTemplate(kind, idx) {
  if (viewedIsBattle()) return;
  var cfg = viewedCfg();
  if (!cfg) { DL.toast('还没有配置数据', 'warn'); return; }
  var lo = cfg.loadout || {};
  var curSkills = lo.skills || [];
  var loadout = {
    role: kind === 'role' ? null : (lo.role && lo.role.uid ? { uid: lo.role.uid } : null),
    skills: [0, 1, 2].map(function (i) {
      if (kind === 'skill' && i === idx) return null;
      var sk = curSkills[i];
      return sk && sk.uid ? { uid: sk.uid } : null;
    }),
    ai: lo.ai || null
  };
  var name = cfg.name || cfg.slotId;
  S.busy = true;
  DL.api('/api/v1/me/configs/' + encodeURIComponent(cfg.slotId),
    { method: 'PUT', body: { name: name, loadout: loadout }, silent: true }).then(function (r) {
      S.busy = false;
      if (!r.ok) {
        DL.toast('这件模板卸不下来', 'err', 4200);
        return;
      }
      S.uid = '';
      closePopup();
      DL.invalidate(['warehouse', 'configs', 'me']);
      DL.toast('已卸下', 'ok');
      var p = (window.Hub && Hub.reload) ? Hub.reload() : Promise.resolve();
      Promise.resolve(p).then(function () {
        return DL.fetchWarehouse({ force: true, silent: true });
      }).then(function (w) {
        if (w && w.ok) S.wh = w.data;
        rebuild();
      });
      DL.bus.emit('configs:changed');
    });
}

/* ------------------------------------------------------- 候选列表（真实） */
function candidates(target, slotIndex) {
  var slot = target.slots[slotIndex];
  var pool = bucket(S.wh, target.kind === 'role' ? 'rolePlugin' : 'skillPlugin');
  var tplType = target.kind === 'skill' ? templateType(target.templateId) : '';
  var used = target.kind === 'role' ? pointUsed(target, S.wh) : 0;
  var budget = target.kind === 'role' ? (target.pluginPoints || 0) : null;
  var list = [];
  pool.forEach(function (p) {
    if (!slotMatches(p.slot, slot.type)) return;
    var row = { it: p, why: '', ok: true };
    if (p.equipped === true && p.uid !== slot.pluginUid) {
      /* 需求：不要藏起来，也不要"静默失败"——照样列出来（带配置号角标），
         点一下把原因说清楚："已装配于配置 2"。 */
      var nums = cfgNums(p.uid);
      row.ok = false;
      row.why = nums.length ? cfgWhy(nums) : '这件物品已被占用';
    } else if (p.slot === 'exclusive' && target.kind === 'skill') {
      var types = (p.forTypes && p.forTypes.length ? p.forTypes
        : ((p.exclusive && p.exclusive.forTypes) || []));
      if (types.length && tplType && types.indexOf(tplType) < 0) {
        row.ok = false; row.why = '这件插件不适用于这个技能';
      }
    }
    if (row.ok && budget !== null) {
      var cost = p.pointCost || 0;
      var already = (slot.pluginUid === p.uid);
      if (!already && used + cost > budget) {
        row.ok = false;
        row.why = '点数不够';
      }
    }
    list.push(row);
  });
  var QR = { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 };
  list.sort(function (a, b) {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    var qa = QR[a.it.quality] || 0, qb = QR[b.it.quality] || 0;
    if (qa !== qb) return qb - qa;
    return (b.it.pointCost || 0) - (a.it.pointCost || 0);
  });
  return list;
}

/* ------------------------------------------------- 弹层里的动态小图标 */
var ROW_ICONS = [], rowRaf = 0, rowLast = 0, rowT = 0;
function iconCanvas(it, size, mark) {
  var box = document.createElement('span');
  box.className = 'spicon';
  var k = DL.uiScale ? DL.uiScale() : 1;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(size * k);
  cvs.height = Math.round(size * k);
  cvs.style.cssText = 'width:' + size + 'px;height:' + size + 'px;display:block;';
  box.appendChild(cvs);
  /* 已装在某份配置上：右上角一个小角标（配置号，罗马数字 I/II/III），图标本身不变 */
  if (mark && mark.length) {
    var b = document.createElement('span');
    b.className = 'cfgmark';
    b.textContent = cfgText(mark);
    box.appendChild(b);
  }
  var desc = IK.describe(it);
  var g = cvs.getContext('2d');
  var paint = function (t) { IK.paint(g, cvs.width, cvs.height, desc, t); };
  paint(0);
  ROW_ICONS.push(paint);
  return box;
}
function rowTick(nowMs) {
  if (!ROW_ICONS.length) { rowRaf = 0; rowLast = 0; return; }
  rowRaf = requestAnimationFrame(rowTick);
  var dt = rowLast ? nowMs - rowLast : 16;
  rowLast = nowMs;
  if (dt > 80) dt = 80;
  rowT += dt / 1000;
  for (var i = 0; i < ROW_ICONS.length; i++) { try { ROW_ICONS[i](rowT); } catch (e) {} }
}
function startRowTick() { if (!rowRaf) { rowLast = 0; rowRaf = requestAnimationFrame(rowTick); } }

/* ------------------------------------------------------------ 弹层骨架 */
function popHost() { return document.getElementById('stage') || document.body; }

/* =====================================================================
   遮罩 + 指针闸门（2026-11-16 需求：装配角色/技能/插件的弹层必须有遮罩，
   隔着遮罩不能点到下面的按钮）
   ---------------------------------------------------------------------
   为什么只加 z-index 不够（与 core.js guardPointer 的结论一致）：
     z-index 只保证"按下那一刻命中的是遮罩"，管不住**同一次手势里遮罩被摘掉之后**
     剩下的 pointerup / click / 第二下 —— 那几下没有任何东西挡着，会落到 #view 里的
     canvas，而主界面按钮的命中是**在 canvas 上用坐标算的**（hub.js hitTest），
     于是"点遮罩关窗"会顺手触发下层按钮。
   所以三道闸门，全部在本文件内实现（core.js 不改）：
     1) .spopmask：整面盖住 1280×720 设计面（#stage 的 inset:0），自己吃指针事件；
        弹层 .spop 的 z-index 比它高一档 → 弹层内交互照常。
     2) document 捕获阶段守卫 guard()：弹层开着时，**不在弹层内部**的指针/鼠标/触摸/
        滚轮事件一律 stopPropagation + stopImmediatePropagation（页面里任何监听都
        收不到，物理上不可能穿透）。关窗后 350ms 内的"尾巴事件"继续吞掉 →
        快速双击、连点的第二下也漏不下去。
     3) ESC 一次关一层（捕获阶段），关完同样进静默期，ESC 之后紧接的点击不会落到下层。
   --------------------------------------------------------------------- */
var GUARD_SWALLOW_MS = 350;      /* 关窗后的静默期：覆盖双击/连点的第二下与松手尾巴 */
var guardUntil = 0, guardOn = false;
var GUARD_EVTS = ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup',
  'click', 'dblclick', 'auxclick', 'touchstart', 'touchend', 'contextmenu', 'wheel'];

function stopEv(e) {
  e.stopPropagation();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();
}
function inPopTarget(t) { return !!(POP.el && t && POP.el.contains && POP.el.contains(t)); }
function swallow() { guardUntil = Date.now() + GUARD_SWALLOW_MS; }

function guard(e) {
  var now = Date.now();
  if (inPopTarget(e.target)) return;                    /* 弹层内部：不干预 */
  if (!POP.el) {                                        /* 已关窗：只吞静默期内的尾巴 */
    if (now < guardUntil) stopEv(e);
    return;
  }
  stopEv(e);                                            /* 遮罩/弹层之外：整条事件链吃掉 */
  if (e.type === 'pointerdown' || e.type === 'mousedown' || e.type === 'touchstart') {
    closePopup();                                       /* 一次手势只关一层 */
  }
}
function guardEsc(e) {
  if (!POP.el || String(e.key) !== 'Escape') return;
  var t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  e.preventDefault();
  stopEv(e);
  swallow();
  closePopup();
}
function installGuard() {
  if (guardOn) return;
  guardOn = true;
  /* capture:true —— document 是最外层，捕获阶段先于任何页面监听执行 */
  GUARD_EVTS.forEach(function (t) { document.addEventListener(t, guard, true); });
  document.addEventListener('keydown', guardEsc, true);
}

function closePopup(instant) {
  var el = POP.el, mask = POP.mask;
  POP.el = null;
  POP.mask = null;
  POP.mode = '';
  POP.slot = -1;
  POP.busy = false;
  ROW_ICONS.length = 0;
  /* 任何关闭路径（遮罩 / ✕ / ESC / 程序调用）都给一次"事件静默期"：
     遮罩当场摘掉，同一串手势的余波不许落到下层 canvas */
  swallow();
  if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
  if (!el) return;
  if (instant) { if (el.parentNode) el.parentNode.removeChild(el); return; }
  el.classList.add('out');
  setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 160);
}
function popupOpen() { return !!POP.el; }

/* 位置：贴着槽放——左半边的槽往右开、右半边的槽往左开；放不下就翻到另一边，
   上下靠边则上下翻转，最后再夹进画面（任何槽的弹层都不会出界） */
function placeFor(a, w, h) {
  var W2 = 1280, H2 = 720, pad = 10, gap = Math.round(14 * ZOOM);   /* 贴槽间距随装配层放大一起放大 */
  var rightX = a.x + a.w + gap, leftX = a.x - gap - w;
  var fitsR = rightX + w <= W2 - pad, fitsL = leftX >= pad;
  var preferLeft = a.x + a.w / 2 > W2 * 0.55;
  var side, x, tx;
  if (preferLeft && fitsL) { x = leftX; side = 'r'; tx = '-10px'; }
  else if (fitsR) { x = rightX; side = 'l'; tx = '10px'; }
  else if (fitsL) { x = leftX; side = 'r'; tx = '-10px'; }
  else { x = clamp(a.x + a.w / 2 - w / 2, pad, W2 - pad - w); side = 'c'; tx = '0px'; }
  var cy = a.y + a.h / 2;
  var y, vs;
  if (cy < H2 * 0.42) { y = a.y - 8; vs = 't'; }
  else if (cy > H2 * 0.58) { y = a.y + a.h + 8 - h; vs = 'b'; }
  else { y = cy - h / 2; vs = 'm'; }
  y = clamp(y, pad, H2 - pad - h);
  var ox = side === 'l' ? '0%' : (side === 'r' ? '100%' : '50%');
  var oy = vs === 't' ? '0%' : (vs === 'b' ? '100%' : '50%');
  return { x: Math.round(x), y: Math.round(y), side: side, tx: tx, origin: ox + ' ' + oy };
}

function popShell(title, sub) {
  closePopup(true);
  installGuard();
  guardUntil = 0;                       /* 新层打开：立刻恢复交互，不吃第一下 */
  /* 遮罩先入 DOM，弹层后入 → 弹层盖在遮罩上；z-index 也已分档（71 / 72） */
  var mask = document.createElement('div');
  mask.className = 'spopmask';
  popHost().appendChild(mask);
  POP.mask = mask;
  /* 遮罩 click 保底：正常路径已被 guard() 在捕获阶段吃掉并关窗，
     这里只兜"捕获阶段没跑到"的极端情况（合成事件），行为一致：只关一层。 */
  mask.addEventListener('click', function () { if (POP.el) closePopup(); });

  var el = document.createElement('div');
  el.className = 'spop pre';
  el.innerHTML =
    '<div class="spophead">' +
      '<span class="t">' + DL.esc(title) + '</span>' +
      (sub ? '<span class="s">' + DL.esc(sub) + '</span>' : '') +
      '<span class="spacer"></span><span class="x" role="button" tabindex="0">✕</span>' +
    '</div>' +
    '<div class="spopbody scroll"></div>' +
    '<div class="spopfoot"></div>';
  popHost().appendChild(el);
  POP.el = el;
  el.querySelector('.x').addEventListener('click', function () { closePopup(); });
  return el;
}
function popFinish(el, anchor) {
  var w = el.offsetWidth, h = el.offsetHeight;
  var pos = placeFor(anchor, w, h);
  el.style.left = pos.x + 'px';
  el.style.top = pos.y + 'px';
  el.style.transformOrigin = pos.origin;
  el.style.setProperty('--tx', pos.tx);
  el.dataset.side = pos.side;
  requestAnimationFrame(function () { if (POP.el === el) el.classList.remove('pre'); });
}
function popRow(it, o) {
  o = o || {};
  var mark = o.mark || [];
  var r = document.createElement('button');
  r.type = 'button';
  r.className = 'sprow' + (o.cls ? ' ' + o.cls : '') + (mark.length ? ' equip' : '');
  if (mark.length) r.dataset.cfg = cfgText(mark);
  r.dataset.uid = it.uid || '';            /* 只给验收脚本认行用，不显示 */
  r.appendChild(iconCanvas(it, 34, mark));
  var t = document.createElement('span');
  t.className = 't';
  var nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = it.name || '';
  t.appendChild(nm);
  if (o.cost) {
    var cs = document.createElement('span');
    cs.className = 'cost';
    cs.textContent = o.cost;
    t.appendChild(cs);
  }
  if (o.line) {
    var af = document.createElement('span');
    af.className = 'af';
    af.textContent = o.line;
    t.appendChild(af);
  }
  if (o.why) {
    var wh = document.createElement('span');
    wh.className = 'why';
    wh.textContent = o.why;
    t.appendChild(wh);
  }
  r.appendChild(t);
  if (o.onClick) r.addEventListener('click', o.onClick);
  return r;
}
function popFoot(el, btns) {
  var f = el.querySelector('.spopfoot');
  f.innerHTML = '';
  btns.forEach(function (b) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm' + (b.cls ? ' ' + b.cls : '');
    btn.textContent = b.label;
    /* 禁用态（出战配置的「卸下」）：只变暗 + 点不动，不隐藏、不换文案。
       native disabled 已经吞掉 click；handler 里再判一次，双保险。 */
    if (b.disabled) { btn.disabled = true; btn.setAttribute('aria-disabled', 'true'); }
    btn.addEventListener('click', b.onClick);
    f.appendChild(btn);
  });
}

/* --------------------------------------------------- 弹层：装插件 / 卸下 */
function anchorOfCard(i) {
  var c = S.cards[i];
  return bbox(cardPts(c));
}
function anchorOfTpl() {
  return bbox(shapeAt(S.tpl.shape, S.tpl.cx, S.tpl.cy, S.tpl.r));
}

function openSlotPopup(i) {
  var t = S.target;
  if (!t || !t.slots || !t.slots[i]) return;
  var slot = t.slots[i];
  var plug = slot.pluginUid ? findItem(S.wh, slot.pluginUid) : null;
  POP.slot = i;
  var title = '插槽 ' + (i + 1) + ' · ' + slotCN(slot.type);
  var sub = (t.name || '') + ' · ' + (KIND_CN[t.kind] || '');
  if (plug) popMenu(title, sub, slot, plug, i);
  else popPick(title, sub, i);
}

function popPick(title, sub, i) {
  var t = S.target;
  var slot = t.slots[i];
  var rows = candidates(t, i);
  var el = popShell(title, sub);
  var body = el.querySelector('.spopbody');
  var cap = document.createElement('div');
  cap.className = 'spopcap';
  cap.textContent = '插件 ' + rows.length;
  body.appendChild(cap);
  if (!rows.length) {
    var e = document.createElement('div');
    e.className = 'spopempty';
    e.textContent = '没有可用的插件';
    body.appendChild(e);
  }
  rows.forEach(function (row) {
    var it = row.it;
    var equipped = t.slots[i].pluginUid === it.uid;
    var mark = cfgNums(it.uid);                 /* 已装配于配置几（[1] / [1,2] / []） */
    var costTxt = it.pointCost ? (it.pointCost + ' 点') : '免费';
    body.appendChild(popRow(it, {
      cls: (row.ok ? '' : 'off') + (equipped ? ' sel' : ''),
      mark: mark,
      cost: equipped ? '已装' : costTxt,
      line: affixLine(it) || (it.category || ''),
      why: row.ok ? '' : row.why,
      onClick: function () {
        if (!row.ok) { DL.toast(row.why, 'warn', 2600); return; }
        doAssemble(i, it);
      }
    }));
  });
  popFoot(el, [{ label: '关闭', cls: 'ghost', onClick: function () { closePopup(); } }]);
  startRowTick();
  popFinish(el, anchorOfCard(i));
}

function popMenu(title, sub, slot, plug, i) {
  var el = popShell(title, sub);
  var body = el.querySelector('.spopbody');
  var head = document.createElement('div');
  head.className = 'spopitem';
  head.appendChild(iconCanvas(plug, 56, cfgNums(plug.uid)));
  var meta = document.createElement('div');
  meta.className = 'm';
  var q = QNAME[plug.quality] || plug.quality || '';
  /* 点数（2026-11-22 用户口径）：名字不带点数 → 装配预览里把点数与同族其它版本摊开读 */
  var costLine = (plug.kind === 'rolePlugin' && typeof plug.pointCost === 'number')
    ? '<div class="af">点数 ' + plug.pointCost + ' 点</div>' : '';
  meta.innerHTML = '<div class="nm">' + DL.esc(plug.name || '') + '</div>' +
    '<div class="q" style="color:var(--q-' + (plug.quality || 'common') + ')">' + DL.esc(q) + ' · ' + DL.esc(slotCN(slot.type)) + ' 槽</div>' +
    '<div class="af">' + DL.esc(affixLine(plug) || '—') + '</div>' +
    costLine;
  head.appendChild(meta);
  body.appendChild(head);
  /* 同族版本：同一 family 的其它点数版本逐行列出「N 点 · 关键数值」，本件标「本件」 */
  var fam = plug.familyVersions || [];
  if (fam.length > 1) {
    var fb = document.createElement('div');
    fb.className = 'affix';
    fam.forEach(function (v) {
      var d = document.createElement('div');
      d.className = 'v';
      /* 本件行用这件的实际点数（老存档实例点数可能是历史值）；其它版本用定义层标准点数 */
      var cost = (v.id === plug.id && typeof plug.pointCost === 'number') ? plug.pointCost : v.pointCost;
      d.textContent = (v.id === plug.id ? '本件 · ' : '') +
        (typeof cost === 'number' ? cost + ' 点' : '—') + ' · ' + (v.value || '');
      fb.appendChild(d);
    });
    body.appendChild(fb);
  }
  popFoot(el, [
    { label: '替换', onClick: function () { popPick(title, sub, i); } },
    { label: '卸下', cls: 'danger', onClick: function () { doClear(i); } },
    { label: '关闭', cls: 'ghost', onClick: function () { closePopup(); } }
  ]);
  startRowTick();
  popFinish(el, anchorOfCard(i));
}

/* --------------------------------------------------- 弹层：换角色/技能模板
   2026-11-22（用户报：模板弹窗看不到已装配项，只剩一句"没有可用的模板"）：
     根因——候选池把"这一格自己装着的那件"用 `it.uid !== cur.uid` 滤掉了。
            而一件物品在一份配置里只能占一个位置（服务端 loadout.js resolveItems 的去重），
            仓库里只有那一件模板时池子直接空掉 → 弹窗只剩空态。
            插件弹窗没这个毛病，因为 popMenu 把当前装配项**单独**取出来渲染成头部。
     现在与插件弹窗同一个结构：
       ① 头部 = 装配中那一行（图标 + 名字 + 品质 + 槽位说明，.spopitem 与插件同款）
       ② 下面 = 可替换的候选（只列换上去真能成的：同配置两两不同 + 跨配置独占，
          判据仍用 tplConflict；被别的槽位占着的不再列出来）
       ③ 底部 = [卸下] [关闭]：替换 = 直接点候选行（**永远可点**，出战配置也一样）；
          卸下在"正在出战"的配置里 disabled（变暗 + 点不动，不隐藏、不弹提示）。 */
function openTplPopup() {
  var kind = S.kind;
  var cfg = viewedCfg();
  var el = popShell(kind === 'role' ? '角色模板' : ('技能模板 · 技能' + (S.idx + 1)),
    (cfg && cfg.name) || '');
  var body = el.querySelector('.spopbody');
  var cur = loadoutItem(kind, S.idx) || null;
  var curItem = (cur && cur.uid) ? (findItem(S.wh, cur.uid) || cur) : null;

  /* ① 装配中那一行（这一格自己装着的那件；先在仓库翻全文，翻不到就用配置里的引用） */
  if (curItem) {
    var head = document.createElement('div');
    head.className = 'spopitem';
    head.setAttribute('data-tpl', 'on');       /* 验收脚本用它定位"装配中" */
    head.dataset.uid = curItem.uid || '';      /* 同上，认 uid 用，不显示 */
    head.appendChild(iconCanvas(curItem, 56, cfgNums(curItem.uid)));
    var meta = document.createElement('div');
    meta.className = 'm';
    meta.innerHTML =
      '<div class="nm">' + DL.esc(curItem.name || '') + '<span class="on">装配中</span></div>' +
      '<div class="q" style="color:var(--q-' + DL.esc(curItem.quality || 'common') + ')">' +
        DL.esc(QNAME[curItem.quality] || curItem.quality || '') + ' · ' + DL.esc(KIND_CN[kind] || '') + '模板</div>' +
      '<div class="af">' + DL.esc(tplSlotLine(curItem)) + '</div>';
    head.appendChild(meta);
    body.appendChild(head);
  }

  /* ② 候选：既排除它自己那件（已经在头部），也排除被其它槽位 / 其它配置占着的（唯一性规则） */
  var pool = bucket(S.wh, kind).filter(function (it) { return !curItem || it.uid !== curItem.uid; });
  var rows = pool.filter(function (it) { return tplConflict(kind, S.idx, it, cfg).ok; });
  rows.forEach(function (it) {
    body.appendChild(popRow(it, {
      mark: cfgNums(it.uid),                    /* 理论上恒为空（被占用的一律不列），保留同源角标写法 */
      cost: QNAME[it.quality] || it.quality || '',
      line: tplSlotLine(it),
      onClick: function () { doSetTemplate(kind, it); }
    }));
  });
  /* 真的什么都没有（这一格空着、仓库里也没有能换的）：只留最短那行状态，
     与文本清理后的既有写法一致；**装了东西的时候不出现**（那正是本次修掉的那句话）。 */
  if (!curItem && !rows.length) {
    var e = document.createElement('div');
    e.className = 'spopempty';
    e.textContent = '没有可用的' + (KIND_CN[kind] || '') + '模板';
    body.appendChild(e);
  }

  /* ③ 底部按钮 */
  var btns = [];
  if (curItem) {
    btns.push({
      label: '卸下', cls: 'danger', disabled: viewedIsBattle(),
      onClick: function () { doClearTemplate(kind, S.idx); }
    });
  }
  btns.push({ label: '关闭', cls: 'ghost', onClick: function () { closePopup(); } });
  popFoot(el, btns);
  startRowTick();
  popFinish(el, S.tpl ? anchorOfTpl() : { x: 540, y: 240, w: 200, h: 80, cx: 640 });
}

/* ------------------------------------------------------------------ 导出 */
/* 共享业务锁：任何页面/任何模块都能问"现在有层开着吗"（不依赖事件顺序） */
if (window.DL && !DL.uiLock) {
  DL.uiLock = locked;
  DL.uiLockIsOpen = isOpen;
}

return window.Slots = {
  /* hub 侧 */
  openFor: openFor,
  active: active,
  interactive: interactive,
  closeRing: closeRing,
  centerKey: centerKey,
  drawCards: drawCards,
  pointer: pointer,
  pointerDown: pointerDown,
  pointerUp: pointerUp,
  popupOpen: popupOpen,
  closePopup: closePopup,
  /* 事件墙 + 锁（hub.js 的 pointermove/pointerdown/pointerup/click 开头就查） */
  isOpen: isOpen,
  locked: locked,
  wallOn: function () { return !!WALL.el; },
  zoom: ZOOM,
  /* 调试/验收用（只读） */
  state: function () {
    return {
      phase: S.phase, kind: S.kind, idx: S.idx, uid: S.uid, t0: S.t0,
      hover: S.hover, hoverTpl: !!S.hoverTpl,
      tpl: S.tpl ? { shape: S.tpl.shape, r: S.tpl.r, cx: S.tpl.cx, cy: S.tpl.cy } : null,
      cards: S.cards.map(function (c) {
        var b = bbox(cardPts(c));
        return { i: c.i, shape: c.shape, x: b.x, y: b.y, w: b.w, h: b.h, type: c.slot.type, plugin: c.plugin ? c.plugin.name : null };
      }),
      /* 本帧方框下方画出的名字（验收用；空槽 text === '空'） */
      names: SLOT_NAMES.slice()
    };
  },
  /* 等距证明：每个槽中心 → 模板中心的距离（要求 max-min ≤ 1px） */
  ring: function () {
    if (!S.tpl) return null;
    var d = S.cards.map(function (c) {
      return Math.round(Math.hypot(c.cx - S.tpl.cx, c.cy - S.tpl.cy) * 1000) / 1000;
    });
    return {
      kind: S.kind, idx: S.idx, zoom: ZOOM,
      tpl: { cx: S.tpl.cx, cy: S.tpl.cy, r: S.tpl.r },
      plugR: S.cards.length ? S.cards[0].r : null,
      dist: d,
      min: d.length ? Math.min.apply(null, d) : null,
      max: d.length ? Math.max.apply(null, d) : null,
      spread: d.length ? Math.max.apply(null, d) - Math.min.apply(null, d) : null,
      angles: S.cards.map(function (c) {
        return Math.round((Math.atan2(c.cy - S.tpl.cy, c.cx - S.tpl.cx) * 180 / Math.PI) * 100) / 100;
      })
    };
  },
  geometry: function (kind, idx, n) {
    var t = tplGeom(kind, idx, n);
    return plugGeom(kind, idx, n).map(function (g, i) {
      var b = bbox(shapeAt(g.shape, g.cx, g.cy, g.r));
      return {
        i: i, x: b.x, y: b.y, w: b.w, h: b.h,
        cx: g.cx, cy: g.cy,
        dist: Math.round(Math.hypot(g.cx - t.cx, g.cy - t.cy) * 1000) / 1000
      };
    });
  }
};
})();
