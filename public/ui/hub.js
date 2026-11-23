/* =====================================================================
   hub.js —— 主界面（严格按 ui/hub-layout.js 的 22 个元素）
   ---------------------------------------------------------------------
   画法/演出沿用 hub-demo（同一套图元、同一套 hover·press·pulse 手感）；
   数据全部来自后端，不内嵌假数据：
     GET /api/v1/me          → {nickname, publicId, progress.tier, rating.{points,wins,losses,draws,games},
                                 slots[3].{slotId,name}, activeSlotId, battleSlot, viewedSlotId}
     GET /api/v1/me/configs  → {slots[3].{slotId,name,loadout.{role,skills[],ai}}, activeSlotId, maxSlots}
     GET /api/v1/me/records  → {records[].{result,at,pointsDelta,opponentPublicId,mode}, unread:{attack,defense}}
                               （前端固定带 since=0，取"最近 10 局"；游标只决定 unread）
   交互按 layout.desc 逐条实现：
     btn_warehouse → 仓库弹窗          slot_1/2/3 → 切显示配置（POST select，持久化）
     设为出战      → POST activate（服务端完整性校验，失败由 DL.api 统一 toast）
     battle_badge_* → 只有出战那份显示「出战」角标
     crest/skill   → config-open：读当前显示配置的详情
     其余          → 页面跳转；AI 编辑本轮给「施工中」提示
   ===================================================================== */
'use strict';

var Hub = (function () {

var W = 1280, H = 720;
/* S = 每设计像素的设备像素数（= #stage 的 CSS 缩放 × dpr）；DW/DH = canvas backing 尺寸。
   布局表与所有绘制坐标仍是 1280×720，只有"取整"落到设备像素上（见 PXD.setScale）。 */
var S = 1, DW = W, DH = H;
var P = window.PXD, Pix = window.Pix, IK = window.IconKit;
/* 中文一律用 hub-demo 的描边字（阈值二值化，硬边、比 catalog 版更粗，和参考稿一致） */
var cjk = P.cjk, cjkW = P.cjkW, cjkH = P.cjkH;
var R = P.R, line = P.line, disc = P.disc, ring = P.ring, ellipseRing = P.ellipseRing,
    poly = P.poly, glow = P.glow, chamfer = P.chamfer, chamferFill = P.chamferFill,
    A = P.A, mixC = P.mixC, clamp = P.clamp, PI2 = P.PI2;

/* battle.html:183..203 的 Pal，一字不差（主界面与战斗屏共用同一套色） */
var Pal = {
  ink:'#05060c', deep:'#080a14',
  cyan:'#3ef2ff', cyanl:'#c9feff', cyand:'#0c6f83', cyandd:'#093340',
  mag:'#ff2ad4', magl:'#ffb6f2', magd:'#7d0f68', magdd:'#35062c',
  acid:'#a6ff2e', acidl:'#e4ffb4', acidD:'#3f6b06',
  amber:'#ffb020', red:'#ff3b54', violet:'#8a5cff',
  white:'#f2feff', steel:'#8fa6b8', dim:'#1a2336'
};

/* ------------------------------------------------------------ 缓动工具（统一） */
/* 全项目唯一的一套缓动：动的东西（环绕卡 stagger / 弹窗进出 / 页面切换 / 按压回弹）
   全部用这里的曲线，参数只在一处改。
   挂在 DL.fx 上是因为 core.js 这次不在可改文件清单里（本次只许动 hub.js / slots.js /
   batch2.css），而 hub.js 是这三个文件里最先执行的，于是把它装进 DL 命名空间即可，
   后续任何页面写 DL.fx.outCubic(...) 都是同一套实现。 */
var FX = {
  clamp01: function (t) { return t < 0 ? 0 : (t > 1 ? 1 : t); },
  linear: function (t) { return FX.clamp01(t); },
  outQuad: function (t) { t = FX.clamp01(t); return 1 - (1 - t) * (1 - t); },
  inQuad: function (t) { t = FX.clamp01(t); return t * t; },
  outCubic: function (t) { t = FX.clamp01(t); return 1 - Math.pow(1 - t, 3); },
  inCubic: function (t) { t = FX.clamp01(t); return t * t * t; },
  outQuint: function (t) { t = FX.clamp01(t); return 1 - Math.pow(1 - t, 5); },
  inOutQuad: function (t) { t = FX.clamp01(t); return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
  /* 过冲（"弹开"）：k 越大过冲越明显；k=1.15 对应约 5% 的越界 */
  outBack: function (t, k) {
    t = FX.clamp01(t);
    var c = k === undefined ? 1.15 : k, c3 = c + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
  },
  inBack: function (t, k) {
    t = FX.clamp01(t);
    var c = k === undefined ? 1.15 : k, c3 = c + 1;
    return c3 * t * t * t - c * t * t;
  },
  /* 由 0 走到 1 的进度推进（dt / dur 都是毫秒） */
  step: function (p, dt, dur) { return FX.clamp01(p + (dur > 0 ? dt / dur : 1)); }
};
if (window.DL) { if (!DL.fx) DL.fx = FX; } else { window.DL = { fx: FX }; }

var TIER_CN = { common:'普通', rare:'稀有', epic:'史诗', legendary:'传说', mythic:'神话' };
var TIER_ORDER = ['common', 'rare', 'epic', 'legendary', 'mythic'];

/* ---------------------------------------------------------------- 画布 */
var cv = null, mctx = null, bcv = null, bctx = null, ctx = null;
var layer = null;          /* 常驻层：切页面时不销毁，回来直接复用（背景只烤一次） */

var ELEMS = [], byId = {};
/* 悬停"转一下"的时长与峰值倍率：角速度 ×(1+boost)，boost 从 GAIN 二次缓出到 0 */
var SPIN_KICK_MS = 780, SPIN_KICK_GAIN = 9;
var st = {
  t: 0, last: 0, hover: null, down: null, spin: 0,
  spinOn: false, kick: -1,
  mounted: false, raf: 0, miss: null, lastMiss: -1e9
};
var data = {
  ready: false, err: '', me: null, configs: null, records: null, wh: null,
  viewed: '', battle: '', slots: []
};

/* ------------------------------------------------------------ 布局准备 */
function prepare() {
  var src = window.HUB_LAYOUT.elements;
  ELEMS = src.map(function (e) {
    var r = e.rect;
    var o = {
      id: e.id, key: e.key || e.id, kind: e.kind, hit: e.hit,
      cut: e.cut || 8, action: e.action || '', target: e.target || null,
      label: e.label || '', desc: e.desc || '', press: e.press || null,
      z: e.z || 0, x: r[0], y: r[1], w: r[2], h: r[3],
      pp: e.pathPointsPx || null,
      hov: 0, held: false, relT: 2, pulse: -1, flash: 0
    };
    return o;
  });
  byId = {};
  ELEMS.forEach(function (e) { byId[e.id] = e; });
  ELEMS.sort(function (a, b) { return (a.z || 0) - (b.z || 0); });
}
/* path 元素的绝对顶点（相对画布） */
function absPts(el, dy) {
  if (!el.pp) return null;
  var o = dy || 0;
  return el.pp.map(function (p) { return [el.x + p[0], el.y + p[1] + o]; });
}
function P_abs(el, dy) { return absPts(el, dy) || P.chamferPts(el.x, el.y, el.w, el.h, el.cut); }

/* ------------------------------------------------------------- 背景烤制 */
/* 背景按设备分辨率烤一次（坐标仍旧是设计坐标，落笔时乘 S 取整），
   这样铺满 1920×1080 时地平线/钢琴条不会被拉伸糊掉。 */
var bg = document.createElement('canvas');
function buildBg(s) {
  var k = s || 1;
  bg.width = Math.max(1, Math.round(W * k));
  bg.height = Math.max(1, Math.round(H * k));
  var g = bg.getContext('2d');
  /* FR = 设计坐标落设备像素（两条边各自吸附，避免相邻条之间漏缝） */
  function FR(x, y, w, h) {
    var x0 = Math.round(x * k), y0 = Math.round(y * k);
    var x1 = Math.round((x + w) * k), y1 = Math.round((y + h) * k);
    if (x1 <= x0 || y1 <= y0) return;
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  for (var y = 0; y < 500; y += 2) {
    var t = y / 500;
    g.fillStyle = mixC('#04060e', '#160a20', Math.pow(t, 1.9));
    FR(0, y, W, 2);
  }
  var s2 = 424242;
  function r2() { s2 = (s2 * 1103515245 + 12345) >>> 0; return s2 / 4294967296; }
  function band(baseY, hMin, hMax, col, win) {
    var x = -20;
    while (x < W + 40) {
      var w = 10 + Math.floor(r2() * 40);
      var hh = hMin + Math.floor(r2() * (hMax - hMin));
      var y = baseY - hh;
      g.fillStyle = col;
      FR(x, y, w, hh);
      if (r2() < 0.3) FR(x + Math.floor(w / 2), y - 5 - Math.floor(r2() * 10), 1, 12);
      var n = Math.floor(r2() * 7);
      for (var i = 0; i < n; i++) {
        g.fillStyle = (win === 'cyan' ? 'rgba(62,242,255,' : 'rgba(255,42,212,') + (0.15 + r2() * 0.45).toFixed(2) + ')';
        FR(x + 1 + Math.floor(r2() * (w - 2)), y + 3 + Math.floor(r2() * (hh - 5)), 1, 1);
      }
      x += w + 2 + Math.floor(r2() * 10);
    }
  }
  band(486, 70, 190, '#080b14', 'cyan');
  band(492, 30, 120, '#0d0a18', 'mag');
  for (var i2 = 0; i2 < 60; i2++) {
    g.fillStyle = 'rgba(255,42,212,' + (0.10 * (1 - i2 / 60)).toFixed(3) + ')';
    FR(0, 486 - i2, W, 1);
  }
  g.fillStyle = 'rgba(62,242,255,0.18)';
  FR(0, 486, W, 1);
  var cx = 640, cy = 286;
  for (var i3 = 6; i3 >= 1; i3--) {
    var rr = 150 + i3 * 26;
    g.fillStyle = 'rgba(62,242,255,' + (0.012 * i3).toFixed(3) + ')';
    for (var yy = -rr; yy <= rr; yy++) {
      var ww = Math.floor(Math.sqrt(Math.max(0, rr * rr - yy * yy)));
      FR(cx - ww, cy + yy, ww * 2, 1);
    }
  }
  for (var i4 = 5; i4 >= 1; i4--) {
    var rr2 = 96 + i4 * 22;
    g.fillStyle = 'rgba(255,42,212,' + (0.010 * i4).toFixed(3) + ')';
    for (var yy2 = -rr2; yy2 <= rr2; yy2++) {
      var ww2 = Math.floor(Math.sqrt(Math.max(0, rr2 * rr2 - yy2 * yy2)));
      FR(cx - ww2, cy + yy2, ww2 * 2, 1);
    }
  }
}
buildBg(1);

/* --------------------------------------------------------------- 数据视图 */
function slotIdAt(idx) {
  var s = data.slots[idx];
  return (s && s.slotId) ? s.slotId : ('slot' + (idx + 1));
}
function slotIndexById(sid) {
  for (var i = 0; i < 3; i++) if (slotIdAt(i) === sid) return i;
  return -1;
}
function viewedIndex() {
  var k = slotIndexById(data.viewed);
  return k >= 0 ? k : 0;
}
function battleIndex() {
  var k = slotIndexById(data.battle);
  return k;
}
/* 当前显示配置的 loadout（configs.slots 里按 slotId 找） */
function viewedConfig() {
  var sid = data.viewed;
  var list = (data.configs && data.configs.slots) || [];
  for (var i = 0; i < list.length; i++) if (list[i].slotId === sid) return list[i];
  return list[0] || null;
}
function nickname() { return (data.me && (data.me.nickname || data.me.publicId)) || '—'; }
function tierOf() {
  var t = data.me && data.me.progress ? data.me.progress.tier : 'common';
  return TIER_CN[t] ? t : 'common';
}
function rating() { return (data.me && data.me.rating) || { points:0, wins:0, losses:0, draws:0, games:0 }; }

/* ------------------------------------------------------------- 交互状态 */
/* 一个元素的手感只从这里出：
     hov   0→1（≈85ms 逼近）：描边亮起 + 抬起 1px
     press 1（按住）→ 阻尼余弦回弹（松手可轻微越界向上，约 1.2s 收干净）：下压 2px
     flash 0→1→0（≈130ms）：按下瞬间整块亮度闪一下（frame() 里统一叠一层亮色） */
function stateOf(el) {
  var press = 0;
  if (el.held) press = 1;
  else if (el.relT < 1.2) press = Math.exp(-el.relT * 9) * Math.cos(el.relT * 17);
  press = clamp(press, -0.35, 1);
  var hov = el.hov;
  var dy = Math.round(press * 2) - (hov > 0.5 ? 1 : 0);
  return { hov: hov, press: press, dy: dy, pulse: el.pulse };
}
function ripple(x, y, col) { st.miss = { x:x, y:y, col:col, t:0 }; }
function logLine(s) { /* 只在左下角留一行最近动作，够用即可；不做滚动日志墙 */ st.note = { s:s, t:st.t }; }

/* ---------------------------------------------------------------- 绘制 */
/* ======================= 游戏标题（顶部中间原来那条空线/空位） =======================
   用户口径：「主界面最上面中间有一根空线/空位 → 在那儿写 DEBUG-LITE 当游戏标题」。
   做法：原来那条居中的装饰横线（y=58）让位给标题，横线整体下移到 y=78 当标题基线；
     · 字：5×7 像素字放大 4 倍（28px 高；正文的中文描边字约 18px）→ 大一号
     · 重：像素字本身满格笔画，再叠一层青色 glow → 字重高于正文
     · 位置：画布水平中心 x=640，字形顶 y=34（左边用户块在 x≤230、右边战绩块在 x=974 起，都碰不到）
     · 不加副标题 / 不加中文解释 / 不加装饰符号，只有这一行字 + 下面那条基线
   TITLE_DEBUG 只给验收读（证明确实画了、画在哪、多宽）。 */
var TITLE_TXT = 'DEBUG-LITE';
var TITLE_SC = 4, TITLE_TRACK = 4, TITLE_Y = 34;
var TITLE_DEBUG = { text: TITLE_TXT, x: 0, y: TITLE_Y, w: 0, h: 7 * TITLE_SC, size: 7 * TITLE_SC, color: Pal.white };
function titleWidth() {
  var n = TITLE_TXT.length;
  return n * 6 * TITLE_SC - TITLE_SC + TITLE_TRACK * (n - 1);
}
function drawTitle() {
  var w = titleWidth();
  var x = Math.round(640 - w / 2);
  TITLE_DEBUG.x = x; TITLE_DEBUG.w = w;
  for (var i = 0; i < TITLE_TXT.length; i++) {
    Pix.text(TITLE_TXT.charAt(i), x, TITLE_Y, TITLE_SC, Pal.white, Pal.cyan);
    x += 6 * TITLE_SC + TITLE_TRACK;
  }
}

function drawBackdrop() {
  ctx.drawImage(bg, 0, 0);

  for (var y = 500; y < H; y += 2) {
    var t = (y - 500) / (H - 500);
    R(0, y, W, 2, mixC('#080a16', '#03040a', Math.pow(t, 0.8)));
  }
  for (var i = -10; i <= 10; i++) {
    line(640, 486, 640 + i * 132, H, A(Pal.cyan, 0.035 + 0.02 * (1 - Math.abs(i) / 10)));
  }
  for (var k = 1; k <= 12; k++) {
    var t2 = k / 12;
    var yy = 500 + Math.pow(t2, 1.8) * (H - 500);
    R(0, yy, W, 1, A(Pal.mag, (0.04 + 0.12 * t2) * (0.6 + 0.4 * Math.sin(st.t * 0.0016 - k))));
  }
  var sy = 500 + ((st.t * 0.06) % 220);
  R(0, sy, W, 1, A(Pal.cyan, 0.09));

  ctx.globalCompositeOperation = 'lighter';
  ellipseRing(640, 470, 300, 84, A(Pal.cyan, 0.10), 128);
  ellipseRing(640, 470, 220, 62, A(Pal.mag, 0.09), 112);
  ellipseRing(640, 470, 150, 42, A(Pal.cyan, 0.07), 96);
  for (var j = 0; j < 36; j++) {
    var a = (j / 36) * PI2;
    var r0 = 300, r1 = j % 3 === 0 ? 288 : 294;
    line(640 + Math.cos(a) * r0, 470 + Math.sin(a) * 84, 640 + Math.cos(a) * r1, 470 + Math.sin(a) * 82,
      A(j % 3 === 0 ? Pal.cyan : Pal.mag, 0.14));
  }
  ctx.globalCompositeOperation = 'source-over';

  [22, 1258].forEach(function (rx) {
    var c = rx < 640 ? Pal.cyan : Pal.mag;
    R(rx, 118, 1, 566, A(c, 0.22));
    for (var y2 = 130; y2 < 684; y2 += 24) R(rx - 2, y2, 5, 1, A(c, 0.13));
    R(rx - 3, 240, 7, 1, A(c, 0.4));
    R(rx - 3, 440, 7, 1, A(c, 0.4));
    R(rx - 3, 620, 7, 1, A(c, 0.4));
  });

  R(36, 110, 1208, 1, 'rgba(120,170,210,0.16)');
  R(36, 110, 210, 1, A(Pal.cyan, 0.45));
  R(1034, 110, 210, 1, A(Pal.mag, 0.45));
  R(400, 630, 480, 1, 'rgba(120,170,210,0.14)');
  R(400, 630, 90, 1, A(Pal.cyan, 0.35));
  R(790, 630, 90, 1, A(Pal.mag, 0.35));
  for (var i2 = 0; i2 < 3; i2++) {
    R(36 + i2 * 8, 104, 4, 1, A(Pal.cyan, 0.5));
    R(1240 - i2 * 8, 104, 4, 1, A(Pal.mag, 0.5));
  }
  chCorner(12, 12, 1, 1, A(Pal.cyan, 0.35));
  chCorner(W - 12, 12, -1, 1, A(Pal.mag, 0.35));
  chCorner(12, H - 12, 1, -1, A(Pal.cyan, 0.35));
  chCorner(W - 12, H - 12, -1, -1, A(Pal.mag, 0.35));

  [[68, 106, 250], [68, 326, 450], [1212, 106, 250], [1212, 326, 450]].forEach(function (c) {
    for (var y3 = c[1]; y3 < c[2]; y3 += 7) R(c[0], y3, 1, 3, 'rgba(120,170,210,0.14)');
    R(c[0] - 3, Math.round((c[1] + c[2]) / 2), 7, 1, 'rgba(120,170,210,0.26)');
  });
  R(420, 357, 440, 1, A(Pal.cyan, 0.16));
  R(420, 513, 440, 1, A(Pal.mag, 0.12));
  R(420, 357, 1, 6, A(Pal.cyan, 0.4));
  R(859, 357, 1, 6, A(Pal.cyan, 0.4));
  R(420, 506, 1, 6, A(Pal.mag, 0.3));
  R(859, 506, 1, 6, A(Pal.mag, 0.3));

  /* 顶栏：游戏标题（原来这里是一根空线）。标题下方的基线跟着标题宽度走，
     两头各压一段亮色（左青 / 右洋红各一半），刻度也一起下移，
     这样"空线"的位置被标题占住，观感上标题是被这条基线托住的。 */
  drawTitle();
  var tw = titleWidth();
  R(640 - tw / 2 - 10, 78, tw + 20, 1, 'rgba(120,170,210,0.30)');
  R(640 - tw / 2 - 10, 78, 46, 1, A(Pal.cyan, 0.62));
  R(640 + tw / 2 - 36, 78, 46, 1, A(Pal.mag, 0.62));
  for (var i5 = 0; i5 < 2; i5++) {
    R(640 - tw / 2 - 16 + i5 * 6, 73, 3, 1, A(Pal.cyan, 0.45));
    R(640 + tw / 2 + 10 - i5 * 6, 73, 3, 1, A(Pal.mag, 0.45));
  }
  /* 星尘 */
  ctx.globalCompositeOperation = 'lighter';
  for (var i7 = 0; i7 < 40; i7++) {
    var x2 = (i7 * 97.3 + st.t * (0.004 + (i7 % 5) * 0.002)) % W;
    var y4 = (i7 * 61.7 + 40 - st.t * (0.006 + (i7 % 3) * 0.003)) % 700;
    R(x2, y4 < 0 ? y4 + 700 : y4, 1, 1, A(Pal.cyanl, 0.10 + 0.10 * Math.sin(st.t * 0.002 + i7)));
  }
  ctx.globalCompositeOperation = 'source-over';

  /* 底部不写任何状态说明 */
}
function chCorner(x, y, dx, dy, col) {
  R(dx > 0 ? x : x - 26, y, 27, 1, col);
  R(x, dy > 0 ? y : y - 26, 1, 27, col);
}

function panel(x, y, w, h, o) {
  o = o || {};
  var cut = o.cut === undefined ? 8 : o.cut;
  chamferFill(x, y, w, h, cut, o.fill || 'rgba(6,10,18,0.9)');
  for (var i = 0; i < 10; i++) R(x + cut, y + h - 26 + i, w - cut * 2, 1, 'rgba(255,255,255,0.012)');
  if (o.accent) R(x + cut + 4, y + 1, 2, h - 2, A(o.accent, 0.5));
  chamfer(x, y, w, h, cut, o.border || 'rgba(120,170,210,0.35)', 1);
  if (o.border2) chamfer(x + 2, y + 2, w - 4, h - 4, Math.max(3, cut - 2), A(o.border2, 0.35), 1);
  if (o.ticks) {
    R(x + cut + 3, y + 3, 5, 1, A(o.ticks, 0.7));
    R(x + w - cut - 8, y + h - 4, 5, 1, A(o.ticks, 0.7));
  }
}
function scanSheen(x, y, w, h, cut, t, col) {
  var p = (t % 1);
  var sx = x - h + p * (w + h);
  ctx.save();
  P.tracePath(P.chamferPts(x, y, w, h, cut));
  ctx.clip();
  for (var i = 0; i < 18; i++) R(sx + i * 3, y, 3, h, A(col, 0.045 * (1 - Math.abs(i - 9) / 9)));
  ctx.restore();
}

/* 小图标（hub-demo 同款） */
function iconCrate(x, y, s, col) {
  R(x, y + 4, s, s - 6, A(col, 0.16));
  chamfer(x, y + 4, s, s - 6, 3, A(col, 0.85));
  line(x, y + 4, x + s, y + s - 2, A(col, 0.5));
  line(x + s, y + 4, x, y + s - 2, A(col, 0.5));
  R(x + s / 2 - 2, y + s / 2 - 2, 4, 4, A(col, 0.95));
}
function iconGear(x, y, s, col, rot) {
  var cx = x + s / 2, cy = y + s / 2, r = s * 0.30;
  for (var i = 0; i < 8; i++) {
    var a = rot + i * (PI2 / 8);
    var tx = cx + Math.cos(a) * (r + 3), ty = cy + Math.sin(a) * (r + 3);
    R(tx - 1.5, ty - 1.5, 3, 3, A(col, 0.9));
  }
  ring(cx, cy, r, A(col, 0.9));
  ring(cx, cy, r - 3, A(col, 0.35));
  disc(cx, cy, 2, A(col, 1));
}
function iconCodex(x, y, s, col) {
  /* 百科：两页摊开的书 + 书脊 */
  R(x, y + 3, s * 0.46, s - 6, A(col, 0.22));
  R(x + s * 0.54, y + 3, s * 0.46, s - 6, A(col, 0.22));
  chamfer(x, y + 3, s * 0.46, s - 6, 2, A(col, 0.9));
  chamfer(x + s * 0.54, y + 3, s * 0.46, s - 6, 2, A(col, 0.9));
  R(x + s * 0.5 - 1, y + 3, 2, s - 6, A(col, 0.95));
  R(x + 3, y + 7, s * 0.34, 1, A(col, 0.55));
  R(x + 3, y + 11, s * 0.34, 1, A(col, 0.55));
  R(x + s * 0.57, y + 7, s * 0.34, 1, A(col, 0.55));
  R(x + s * 0.57, y + 11, s * 0.34, 1, A(col, 0.55));
}
function iconBars(x, y, s, col) {
  R(x + 1, y + s * 0.55, s * 0.22, s * 0.42, A(col, 0.55));
  R(x + s * 0.39, y + s * 0.24, s * 0.22, s * 0.73, A(col, 0.95));
  R(x + s * 0.77, y + s * 0.42, s * 0.22, s * 0.55, A(col, 0.75));
  R(x, y + s, s, 1, A(col, 0.5));
}
function iconCup(x, y, s, col) {
  poly([[x + s * 0.22, y + s * 0.10], [x + s * 0.78, y + s * 0.10], [x + s * 0.62, y + s * 0.62], [x + s * 0.38, y + s * 0.62]], A(col, 0.8));
  R(x + s * 0.46, y + s * 0.62, s * 0.08, s * 0.18, A(col, 0.8));
  R(x + s * 0.30, y + s * 0.80, s * 0.40, 2, A(col, 0.9));
  R(x + s * 0.18, y + s * 0.14, 2, s * 0.26, A(col, 0.5));
  R(x + s * 0.80, y + s * 0.14, 2, s * 0.26, A(col, 0.5));
}
function iconBolt(x, y, s, col) {
  poly([[x + s * 0.58, y + s * 0.02], [x + s * 0.24, y + s * 0.54], [x + s * 0.46, y + s * 0.54],
        [x + s * 0.36, y + s * 0.98], [x + s * 0.76, y + s * 0.40], [x + s * 0.52, y + s * 0.40]], A(col, 0.95));
}
function iconAvatar(x, y, s, col, rot, wr) {
  var cx = x + s / 2, cy = y + s / 2;
  var p = [];
  for (var i = 0; i < 6; i++) {
    var a = rot + i * (PI2 / 6);
    p.push([cx + Math.cos(a) * s * 0.42, cy + Math.sin(a) * s * 0.42]);
  }
  poly(p, A(col, 0.16));
  for (var i2 = 0; i2 < 6; i2++) line(p[i2][0], p[i2][1], p[(i2 + 1) % 6][0], p[(i2 + 1) % 6][1], A(col, 0.75));
  ring(cx, cy, s * 0.24, A(col, 0.9));
  poly([[cx, cy - s * 0.16], [cx + s * 0.12, cy], [cx, cy + s * 0.16], [cx - s * 0.12, cy]], A(Pal.white, 0.9));
}
function iconChevrons(x, y, s, col, n) {
  for (var k = 0; k < n; k++) {
    var yy = y + k * (s * 0.30);
    poly([[x, yy], [x + s * 0.5, yy + s * 0.16], [x + s, yy], [x + s, yy + 3],
          [x + s * 0.5, yy + s * 0.16 + 3], [x, yy + 3]], A(col, 0.9 - k * 0.18));
  }
}

/* --------------------------------------------------------- 元素绘制 */
function drawAvatar(el) {
  var s2 = stateOf(el);
  var x = el.x, y = el.y + s2.dy, s = el.w;
  var col = s2.hov > 0.5 ? Pal.cyanl : Pal.cyan;
  glow(x + s / 2, y + s / 2, 40 + s2.hov * 12, Pal.cyan, 0.16 + s2.hov * 0.16);
  /* 胜率弧：打了几局 = 弧多长；没打过就空环（自解释，不写引导字） */
  var r = rating();
  var wr = r.games > 0 ? clamp(r.wins / r.games, 0, 1) : 0;
  for (var i = 0; i < 40; i++) {
    var a = -Math.PI / 2 + (i / 40) * PI2 * 0.72;
    var on = (i / 40) <= wr * 0.72 / 0.72;
    R(x + s / 2 + Math.cos(a) * (s / 2 + 3), y + s / 2 + Math.sin(a) * (s / 2 + 3), 1, 1,
      on ? A(Pal.acid, 0.9) : A(Pal.steel, 0.16));
  }
  chamferFill(x, y, s, s, 10, '#070c14');
  iconAvatar(x + 4, y + 4, s - 8, col, st.t * 0.0007);
  chamfer(x, y, s, s, 10, A(col, 0.55 + s2.hov * 0.45), 1);
  chamfer(x + 2, y + 2, s - 4, s - 4, 9, A(col, 0.18), 1);
  if (s2.pulse >= 0) {
    var p = s2.pulse / 0.42;
    ring(x + s / 2, y + s / 2, Math.round(18 + p * 34), A(Pal.cyanl, 0.55 * (1 - p)));
  }
}

function drawWarehouse(el) {
  var s2 = stateOf(el);
  var x = el.x, y = el.y + Math.round(s2.press * 3), w = el.w, h = el.h;
  var col = s2.hov > 0.5 ? Pal.cyanl : Pal.cyan;
  glow(x + w / 2, y + h / 2, 38, Pal.cyan, 0.10 + s2.hov * 0.14);
  panel(x, y, w, h, { cut: 8, border: A(col, 0.35 + s2.hov * 0.5), accent: Pal.cyan, ticks: col });
  iconCrate(x + w / 2 - 11, y + 12, 22, col);
  cjk('仓库', x + w / 2, y + h - 22, 13, s2.hov > 0.5 ? Pal.cyanl : '#9fb4c6', 'center');
  if (s2.hov > 0.2) scanSheen(x, y, w, h, 8, (st.t * 0.0012) % 1, Pal.cyanl);
  if (s2.pulse >= 0) {
    var p = s2.pulse / 0.42;
    ring(x + w / 2, y + h / 2, Math.round(14 + p * 40), A(Pal.cyanl, 0.5 * (1 - p)));
  }
}

/* 次级入口（仓库 / 排行）：64×64 只要"看得见、点得到"，不抢主操作的注意力 */
function drawMini(el, cn, color, icon) {
  var s2 = stateOf(el);
  var x = el.x, y = el.y + s2.dy, w = el.w, h = el.h;
  var col = s2.hov > 0.5 ? color : Pal.steel;
  if (s2.hov > 0.2) glow(x + w / 2, y + h / 2, 38, color, 0.08 + s2.hov * 0.12);
  panel(x, y, w, h, { cut: 8, fill: 'rgba(6,10,18,0.55)',
    border: s2.hov > 0.5 ? A(color, 0.35 + s2.hov * 0.45) : 'rgba(120,170,210,0.20)' });
  icon(x + w / 2 - 11, y + 12, 22, col);
  cjk(cn, x + w / 2, y + h - 21, 12, s2.hov > 0.5 ? color : '#7f97a8', 'center');
  if (s2.hov > 0.2) scanSheen(x, y, w, h, 8, (st.t * 0.0012) % 1, color);
  if (s2.pulse >= 0) {
    var p = s2.pulse / 0.42;
    ring(x + w / 2, y + h / 2, Math.round(14 + p * 40), A(color, 0.5 * (1 - p)));
  }
}
function drawWarehouse(el) { drawMini(el, '仓库', Pal.cyan, iconCrate); }
function drawCodex(el) { drawMini(el, '百科', Pal.violet || Pal.mag, iconCodex); }

function drawBoard(el) { drawMini(el, '排行', Pal.mag, iconBars); }

/* 宽按钮：四个（AI 编辑 / 设置 / 锦标赛 / 快速对战）**同一档**——
     描边亮度、字号 18、图标 34、填充、内分隔线、箭头全部一致；
     主次只靠 hover 表达（hover：描边到满亮 + 抬起 1px + 扫光），不靠常驻高亮。
     左右两列只保留色相差异（左青 / 右洋红，快速对战保留酸绿），亮度参数完全相同。
     2026-11-22 亮度参数整体上调一档（主行动档）：
       外描边 .38→.78   内描边 .10→.22   左亮条 .24→.64
       上线 .34→.70     下线 .12→.44     刻度 .13→.34
       填充 → rgba(13,28,41,.94)（比背景面板亮一档，按钮形状先立起来）
       标题 #9db4c4→#e6f6ff（hover #ffffff） 图标混色 .45→.16  箭头 .22→.55
       外发光 .055→.10   hover 一律比常驻再亮一档 */
/* 四个宽按钮的英文副标题（D 组：上几轮当"啰嗦提示"删掉的英文标题，现在按用户给的
   四个标签补回来：AI 编辑→AI EDITOR / 设置→SETTINGS / 锦标赛→TOURNAMENT /
   快速对战→QUICK MATCH。只有英文标签本体，没有中文解释、没有符号装饰）。
   SUB_DEBUG 只给验收读：本帧每个按钮画了哪一行英文、画在哪。 */
var SUB_TEXT = { ai: 'AI EDITOR', settings: 'SETTINGS', tour: 'TOURNAMENT', quick: 'QUICK MATCH' };
var SUB_DEBUG = {};
function drawWide(el, kind) {
  var s2 = stateOf(el);
  var x = el.x, y = el.y + s2.dy, w = el.w, h = el.h;
  var right = x > 640;
  var base = kind === 'quick' ? Pal.acid : (right ? Pal.mag : Pal.cyan);
  var lit = kind === 'quick' ? Pal.acidl : (right ? Pal.magl : Pal.cyanl);
  /* 三个色相的固有亮度差很多（青 #3ef2ff L=.72 / 酸 #a6ff2e L=.80 / 洋红 #ff2ad4 L=.28）：
     只调 alpha 的话，同一档参数下洋红那一列会明显暗一截。
     所以结构线（描边/亮条/刻度/内描边）取"同亮度"的色相：洋红用洋红混白 (255,184,241)，
     色相仍是洋红，只把亮度补到与青/酸同档；光晕与图标仍用饱和洋红，色相辨识不受影响。 */
  var hue = kind === 'tour' ? mixC(Pal.mag, '#ffffff', 0.6667) : base;
  var on = s2.hov > 0.5;
  var edgeA = 0.78 + s2.hov * 0.22;      /* 四键共用：主行动档，常驻就要看得见 */
  var lineA = 0.70 + s2.hov * 0.28;
  var edgeCol = on ? lit : hue;
  glow(x + w / 2, y + h / 2, 92, base, 0.10 + s2.hov * 0.14);

  chamferFill(x, y, w, h, 12, 'rgba(13,28,41,0.94)');
  R(x + 14, y + 1, w - 28, 1, A(hue, lineA));
  R(x + 14, y + h - 2, w - 28, 1, A(hue, 0.44 + s2.hov * 0.34));
  R(right ? x + w - 6 : x + 4, y + 12, 2, h - 24, A(hue, 0.64 + s2.hov * 0.30));
  for (var i = 0; i < 4; i++) R(right ? x + w - 9 : x + 1, y + 18 + i * 16, 8, 1, A(hue, 0.34 + s2.hov * 0.24));
  chamfer(x, y, w, h, 12, A(edgeCol, edgeA), 1);
  chamfer(x + 3, y + 3, w - 6, h - 6, 10, A(hue, 0.22 + s2.hov * 0.14), 1);

  var ix = right ? x + w - 64 : x + 30;
  var iy = y + h / 2 - 17;
  /* 图标函数内部会自己调 A(hex, alpha)，所以这里必须传 hex，不能传 rgba */
  var ic = mixC(base, '#0b1220', 0.16 - s2.hov * 0.10);
  if (kind === 'ai') {
    var pts = [[ix + 4, iy + 10], [ix + 18, iy + 3], [ix + 18, iy + 24], [ix + 32, iy + 14]];
    for (var a1 = 0; a1 < pts.length; a1++) {
      for (var b1 = a1 + 1; b1 < pts.length; b1++) {
        if (a1 === 0 || b1 === 3 || (a1 === 1 && b1 === 2)) {
          line(pts[a1][0], pts[a1][1], pts[b1][0], pts[b1][1], A(base, 0.55 + s2.hov * 0.40));
        }
      }
    }
    pts.forEach(function (p, k2) { disc(p[0], p[1], k2 === 3 ? 4 : 3, ic); });
  } else if (kind === 'settings') {
    /* 齿轮固定不转（要求：设置按钮的齿轮静态） */
    iconGear(ix, iy - 2, 34, ic, 0);
  } else if (kind === 'tour') {
    iconCup(ix + 2, iy - 2, 30, ic);
  } else if (kind === 'quick') {
    iconBolt(ix + 2, iy - 4, 34, ic);
  }

  var lx = right ? x + w - 88 : x + 86;
  var align = right ? 'right' : 'left';
  var lsz = 18;                                    /* 四键共用字号 */
  var lcol = on ? '#ffffff' : '#e6f6ff';           /* 标题：主行动档（原来的 #9db4c4 发灰） */
  cjk(el.label, lx, y + h / 2 - 16, lsz, lcol, align);

  /* 英文副标题（D 组）：按钮标题下面一行小号英文，只写标签本体。
     亮度取 palette.css 三档里的**次行动档** --lv2-text:#b6d3e2 —— 比标题（#e6f6ff / hover #fff）
     低一档，不抢标题。
     2026-11-22 字号回退：上一版把它放大到 5×7 像素字的 **2 倍（14px 高）**，用户口径
     「比之前大了，调回之前那档」→ 回到 git 历史里 SUB_TEXT 未改动前的那一档：**1 倍**
     （5×7 字高 7px，再乘设备缩放 S 落像素）。整行高度 14px → 7px，位置仍在标题正下方
     （标题底 506 → 本行 512..519，与 18px 标题同一条竖轴、同一侧对齐）。
     验收只读：SUB_DEBUG[id] = 文本，'@pos' = 落点 + 字高（h），'@sz' = 像素倍率。 */
  SUB_DEBUG[el.key] = '';
  var sub = SUB_TEXT[kind];
  if (sub) {
    var SUB_SC = 1;                                  /* 1× 像素字（= 改动前那一档） */
    var sy = Math.round(y + h / 2 + 8);
    var scol = on ? '#d5ecf8' : NAME_COL;
    if (right) Pix.textR(sub, lx, sy, SUB_SC, scol);
    else Pix.text(sub, lx, sy, SUB_SC, scol);
    var subW = Pix.textW(sub, SUB_SC);
    SUB_DEBUG[el.key] = sub;
    SUB_DEBUG[el.key + '@pos'] = { x: right ? lx - subW : lx, y: sy, w: subW, h: 7 * SUB_SC };
    SUB_DEBUG[el.key + '@sz'] = { sc: SUB_SC, h: 7 * SUB_SC, prevSc: 2, prevH: 14 };
  }

  var chx = right ? x + 22 : x + w - 40;
  for (var i2 = 0; i2 < 2; i2++) {
    var bx = chx + i2 * 7 * (right ? -1 : 1);
    var a2 = 0.55 + s2.hov * 0.45;
    line(bx, y + h / 2 - 6, bx + (right ? -6 : 6), y + h / 2, A(edgeCol, a2));
    line(bx + (right ? -6 : 6), y + h / 2, bx, y + h / 2 + 6, A(edgeCol, a2));
  }
  if (s2.hov > 0.15) scanSheen(x, y, w, h, 12, (st.t * 0.0013) % 1, lit);
  if (s2.pulse >= 0) {
    var p2 = s2.pulse / 0.42;
    ring(x + w / 2, y + h / 2, Math.round(30 + p2 * 120), A(edgeCol, 0.45 * (1 - p2)));
  }
}

/* ---------------------------------------------------- 角色（crest）真实装配 */
/* 角色形状按模板类型：均衡=正六边形 / 特化=正方形 / 专家=三角形 */
function roleShapeOf(templateId) {
  var t = String(templateId || '');
  if (/^role_spc/.test(t) || /specialized/.test(t)) return 'square';
  if (/^role_exp/.test(t) || /expert/.test(t)) return 'triangle';
  return 'hex';
}
function shapePts(shape, cx, cy, r) {
  var pts = [], i, a;
  if (shape === 'square') {
    var e = r * 0.94;
    return [[cx - e, cy - e], [cx + e, cy - e], [cx + e, cy + e], [cx - e, cy + e]];
  }
  var n = shape === 'triangle' ? 3 : 6;
  var rr = shape === 'triangle' ? r * 1.18 : r;
  for (i = 0; i < n; i++) {
    a = -Math.PI / 2 + i * (PI2 / n);
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}
/* 仓库里的一件真实物品（插件名/品质都从 /me/warehouse 取，不猜） */
function whItem(uid) {
  if (!uid) return null;
  var b = (data.wh && data.wh.buckets) || {};
  for (var k in b) {
    var list = b[k];
    if (!Array.isArray(list)) continue;
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].uid === uid) return list[i];
  }
  return null;
}
/* 已装插件 = role.slots[] 里真带 pluginUid 的项（顺序就是叠加顺序）。
   数量/插件名以**仓库那一件**为准（装配接口写的是仓库；配置里的 loadout 是写入时的快照），
   所以先按 uid 去仓库取，取不到才退回配置里的那份。 */
function whEquipped(item) {
  if (!item || !item.uid) return item;
  return whItem(item.uid) || item;
}
function installedPlugins(role) {
  var src = whEquipped(role);
  var out = [];
  ((src && src.slots) || []).forEach(function (s) {
    if (!s || !s.pluginUid) return;
    out.push({ slot: s, plugin: whItem(s.pluginUid) });
  });
  return out;
}
/* ------------------------------------------- 五维条（画在六边形**内侧**） */
/* 2026-11-16 第二次调整：条仍然**平行于所在那条边**（只画颜色 + 长度，一条 = STAT_SEG 格），
   但整条从"外沿之外 15px"挪到"内沿之内 STAT_IN px"——需求原话「五维条放到框内」。
   内侧空间核算（crest_role 六边形：apothem 125.7/130.9，中心 (640,281)）：
     条中心线 = 边中点向心 STAT_IN=17 → 最近的左竖条内沿 ≈ 106.2（设计像素）；
     中心模型的**外包络**（含公转方块）≈ 99（见下面的 LO），留 7px 空隙 → 不压条、不压模型。 */
var STAT_MAX = { hp: 95, atk: 15, def: 8, sp: 73, mp: 62 };
/* 五维配色（2026-11-16 全局统一）：hp 粉 / atk 红 / def 银灰 / sp 绿 / mp 蓝。
   **唯一真源 = palette.css 的 --stat-***，canvas 读不到 CSS 变量，所以启动时把
   :root 的计算值抄进 STAT_COL（读不到才用下面这组兜底值）。
   其他页面（HTML 侧）用 palette.css 的 .stats5 / .st-hp 类，调的是同一组变量 →
   主界面五维条、仓库详情五维读数、以后任何页面的五维数值都是同一个色。
   对外还挂了两处入口（同源，不复制色值）：
     · window.DL.statColor('hp') → '#ff5fb4'
     · window.Hub.statColor('hp') */
var STAT_VAR = { hp: '--stat-hp', atk: '--stat-atk', def: '--stat-def', sp: '--stat-sp', mp: '--stat-mp' };
var STAT_COL = { hp: '#ff5fb4', atk: '#ff3b54', def: '#c6d2dc', sp: '#a6ff2e', mp: '#3f8cff' };
var STAT_COL_READ = false;
function readStatCols() {
  var cs = null;
  try { cs = window.getComputedStyle(document.documentElement); } catch (e) { cs = null; }
  if (!cs) return;
  for (var k in STAT_VAR) {
    var v = '';
    try { v = String(cs.getPropertyValue(STAT_VAR[k]) || '').trim(); } catch (e2) { v = ''; }
    if (v) STAT_COL[k] = v;
  }
  STAT_COL_READ = true;
}
function statCol(key) {
  if (!STAT_COL_READ) readStatCols();      /* 首帧兜底：样式表可能比脚本晚一帧生效 */
  return STAT_COL[key] || Pal.steel;
}
var STAT_SEG = 10;                 /* 一维 = 10 格 */
var STAT_TH = 5;                   /* 条厚（设计像素） */
var STAT_IN = 17;                  /* 条中心线到那条边的**内**法向距离（紧贴六边形内侧） */

/* a/b = 这条边的两个端点（绝对坐标）；cen = 多边形中心（判法线朝向用） */
/* BAR_DEBUG：验收用只读快照（Hub.debug().bars）——记下每条条的走向，证明它与边平行、且在内侧 */
var BAR_DEBUG = [];
function statBar(a, b, cen, key, role, hov) {
  var has = !!(role && role.stats);
  var v = has ? Math.round(role.stats[key] || 0) : 0;
  var norm = has ? clamp(v / (STAT_MAX[key] * 1.5), 0, 1) : 0;
  var col = statCol(key);
  var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  var dx = b[0] - a[0], dy = b[1] - a[1];
  var len = Math.hypot(dx, dy) || 1;
  var ux = dx / len, uy = dy / len;
  /* 读向归一：横条一律向右，竖条一律向下（左右两条斜边因此镜像对称） */
  if (Math.abs(ux) < 0.2 ? (uy < 0) : (ux < 0)) { ux = -ux; uy = -uy; }
  /* 外法线 = 垂直于这条边、且指向远离中心的一侧（先判朝向，再反向当内法线用） */
  var nx = -uy, ny = ux;
  if ((mx - cen[0]) * nx + (my - cen[1]) * ny < 0) { nx = -nx; ny = -ny; }

  var L = Math.min(90, Math.max(46, len * 0.48));
  var step = L / STAT_SEG;
  var on = has ? Math.round(norm * STAT_SEG) : 0;
  /* 向内偏移：条中心线落在多边形**内侧**（nx/ny 是外法线，取负号即向心） */
  var bx = mx - nx * STAT_IN, by = my - ny * STAT_IN;
  var ht = STAT_TH / 2;
  BAR_DEBUG.push({ key: key, v: v, x: bx, y: by, ux: ux, uy: uy, nx: nx, ny: ny, len: L,
                   inward: STAT_IN, cen: [cen[0], cen[1]], mid: [mx, my] });
  for (var k = 0; k < STAT_SEG; k++) {
    var t0 = -L / 2 + step * k, t1 = t0 + step - 1.5;
    var q = [
      [bx + ux * t0 - nx * ht, by + uy * t0 - ny * ht],
      [bx + ux * t1 - nx * ht, by + uy * t1 - ny * ht],
      [bx + ux * t1 + nx * ht, by + uy * t1 + ny * ht],
      [bx + ux * t0 + nx * ht, by + uy * t0 + ny * ht]
    ];
    if (k < on) {
      poly(q, A(col, (0.88 + hov * 0.12).toFixed(3)));
      line(q[0][0], q[0][1], q[1][0], q[1][1], A('#ffffff', 0.20));   /* 顶面高光：像素块的手感 */
    } else {
      poly(q, 'rgba(255,255,255,0.055)');
    }
  }
}

/* 六条边：**右竖边空着**（原来在这里竖排角色模板名 → 与方框下方的名字重复，
   2026-11-22 按用户口径删掉；六边形里/侧边不再写任何名字），
   其余五条 = 五维条；左右成对镜像，围绕中心对称 */
function crestEdges(Pp, role, hov) {
  BAR_DEBUG.length = 0;
  var c = P.polyCentroid(Pp);
  var cx = c[0], cy = c[1];
  var edge = [];
  for (var i = 0; i < Pp.length; i++) {
    var a = Pp[i], b = Pp[(i + 1) % Pp.length];
    edge.push({ a: a, b: b, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 });
  }
  var rightI = 0, best = -1e9;
  edge.forEach(function (e, k) { if (e.mx > best) { best = e.mx; rightI = k; } });

  /* 右竖边：模板名（竖排，落在六边形**内侧**，与五维条同一档内缩）
     2026-11-22 二次裁定：用户要的是这一份（六边形右边的竖排字），
     方框下方那份重复的名字已删 → 全页只此一处。 */
  var chars = (role && role.name ? String(role.name) : '').split('');
  var lh = 13;
  var ly = Math.round(cy - (chars.length * lh) / 2);
  var nx = Math.round(edge[rightI].mx) - STAT_IN;
  R(nx + 9, cy - 30, 1, 60, A(Pal.cyan, 0.14 + hov * 0.18));
  if (!chars.length) {
    cjk('＋', nx, cy - 9, 13, A(Pal.steel, 0.45), 'center');
  } else {
    chars.forEach(function (ch, k) {
      cjk(ch, nx, ly + k * lh, 12, A(Pal.cyanl, 0.88 + hov * 0.12), 'center');
    });
    /* 调试口：竖排也算"名字落笔"，记一笔（整帧仍应只有 1 笔） */
    NAME_SITES.push({ site: 'crest_role_side', text: String(role.name), x: nx, y: ly,
      w: 0, h: chars.length * lh, size: 12, vertical: true });
  }

  /* 其余五条边：固定映射（左右镜像对称），一条边一条数值条 */
  var used = {}; used[rightI] = 1;
  var byPos = {};
  for (var k2 = 0; k2 < edge.length; k2++) {
    if (used[k2]) continue;
    var e2 = edge[k2];
    var side = (Math.abs(e2.my - cy) < 6) ? 'left' : (e2.my < cy ? 'top' : 'bottom');
    var lr = e2.mx > cx ? 'r' : 'l';
    byPos[side + lr] = k2;
  }
  [['hp', 'topr'], ['atk', 'bottomr'], ['def', 'bottoml'], ['sp', 'topl'], ['mp', 'leftl']].forEach(function (m) {
    var k3 = byPos[m[1]];
    if (k3 === undefined) return;
    var e3 = edge[k3];
    statBar(e3.a, e3.b, [cx, cy], m[0], role, hov);
  });
}

/* =====================================================================
   中心：角色模型 = catalog/loadout.html 里**那一版**角色预览的原始绘制
   ---------------------------------------------------------------------
   需求原话：「我想要的就是 loadout 里那个装好插件的角色预览的模型，就按照那个等比放大」。
   所以这里不是"再调一版比例"，而是把 loadout.html 的
       drawHero（本体） + drawHeroRim（本体轮廓压回） + FXDEF + fx1..18（插件叠加）
   整段照搬过来，**一个比例参数都不改**，只把世界单位乘一个统一系数 LO 放大。

   从 loadout 取的参数（全部原值，见下面对应实现）：
     本体
       · 包围框半边长 BOX = 23；内框 = rx-4（sq/tri 为 rx-5）；辐条连内外框顶点
       · 内芯多边形 = rx×(0.60 hex / 0.58 sq / 0.55 tri)，反向旋转 -1.7×，
         朝向 +1.2（hex）/ +π/4（sq）/ -π/2（tri）；**填充** mixC(c,'#05060c',0.42)
       · 中心核 = 半径 4.6 的六边形（转 2.4×）+ 2×2 白点 + 中心辉光（loadout 是 12/0.30，
         这套像素图元的辉光是"叠实心圆"，同参数会糊成白饼，故半径/强度各收一档，见 drawHero）
       · 本体线框**不填充**（loadout 就是空心的；旧版把它填成实心六边形 → 「看着怪怪的」之一）
       · 公转方块 ORB = 3（hex）/ 4（sq）/ 6（tri），轨道 rx+9，方块 5×5，角速 rot×1.25
       · 呼吸 R0 = 23·(1+0.045·sin(t·0.0026))，rx = R0·(1-br·0.035)，ry = R0·(1+br·0.055)
       · 自转 0.0013 rad/ms；纵向浮动 round(sin(t·0.0033)·2.2)
     插件层（18 类，一层一件，颜色/半径/方向/转速/层级全部原值）
       · 层半径 r = min(LIM, d.r·(1+0.04·(lv-1)))，LIM = BOX-4 = 19
       · 相位 ph = hash32(affix)%1000/1000·2π；rot = ph + t·0.001·spd·dir
       · z=0 画在本体前、z=1 画在本体后；整层 globalAlpha 0.86
   等比放大：
       LO = 2.145（世界单位 → 设计像素）。loadout 自己是"1:1 世界 + CAM=2.2 镜头放大"，
       所以主界面上的模型 = 它预览的 2.145/2.2 ≈ 0.975 倍，**整体**缩放、比例不动。
       本体半径 = 23×2.145 ≈ 49.3；外包络（公转方块）≈ 74 设计像素 < 五维条内沿 106
       → 放得进六边形、不压条（比上一轮更宽松）。
    2026-11-16 第三次调整（需求原话「角色这次没问题，就是太大了，改到现在的 75%」）：
      上一轮 LO = 2.86 → 这一轮 ×0.75 = 2.145。**只改这一个系数**：BOX / LIM /
      世界坐标 / 呼吸 / 自转 / 18 层插件的半径与转速全部原值 → 纯等比缩小，不重新调比例；
      中心辉光半径同步 ×0.75（光晕跟着本体走，否则看着"人小了、光还是大的"）。
   刻意不做：地面影子 / 光柱（loadout 里绑定地平面的场景件，主界面没有地面）、
   技能脚下标记 / BUFF 粒子（主界面不演出战斗）。
   ===================================================================== */
var LO = 2.145;                    /* 世界单位 → 设计像素（唯一的一处比例，等比；= 上一轮 2.86 × 0.75） */
var BOX = 23;                      /* loadout 的角色包围框半边长 */
var LIM = BOX - 4;                 /* 插件几何体最大半径（框内留 4 世界像素） */
var BODY_R = BOX * LO;             /* ≈49.3：本体半径（设计像素），对外只读快照用 */
/* 模型自带的辉光光晕（画在 roleModel 里）按"和上一轮的比例"一起缩：
   LO 从 2.86 收到 2.145 = ×0.75，光晕半径/高度也 ×0.75，改 LO 时不用再去改光晕的魔数。 */
var LO_PREV = 2.86, MODEL_K = LO / LO_PREV;
var MODEL_X = 0, MODEL_Y = 0;      /* 本帧模型中心（设计像素），由 roleModel 写入 */
var MB = { x: 0, cy: 0, rx: BOX, ry: BOX, rot: 0, shape: 'hex', col: Pal.cyan };

/* ---- 世界坐标 → 画布坐标：所有 loadout 图元只在这里乘一次 LO ---- */
function wx(v) { return MODEL_X + v * LO; }
function wy(v) { return MODEL_Y + v * LO; }
function wR(x, y, w, h, c) { R(wx(x), wy(y), w * LO, h * LO, c); }
function wPx(x, y, c) { R(wx(x), wy(y), LO, LO, c); }
function wLine(x0, y0, x1, y1, c, t) { line(wx(x0), wy(y0), wx(x1), wy(y1), c, (t || 1) * LO); }
function wPoly(pts, c) { poly(pts.map(function (p) { return [wx(p[0]), wy(p[1])]; }), c); }
function wStroke(pts, col, t) {
  for (var i = 0; i < pts.length; i++) {
    var a = pts[i], b = pts[(i + 1) % pts.length];
    wLine(a[0], a[1], b[0], b[1], col, t || 1);
  }
}
function soldTri(pts, col, a) { wPoly(pts, A(col, a)); }

function hash32(s) {
  var h = 2166136261 >>> 0;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
/* loadout 的 regPolyPts：x/y 半径可各给一个（呼吸的各向异性靠它） */
function regPolyPts(cx, cy, r, n, rot, ry) {
  var out = [], RY = (ry === undefined) ? r : ry;
  for (var i = 0; i < n; i++) {
    var a = rot + i * (PI2 / n);
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * RY]);
  }
  return out;
}
/* 连续实心弧带（loadout 原文）：a0→a1，厚 thick 世界像素，末端最亮 */
function wArcBand(cx, cy, r, a0, a1, hex, thick, amax) {
  thick = thick || 1;
  var steps = Math.max(6, Math.ceil(Math.abs(a1 - a0) * r * 1.9));
  for (var i = 0; i <= steps; i++) {
    var k = i / steps, a = a0 + (a1 - a0) * k;
    for (var d = 0; d < thick; d++) {
      var rr = r - d;
      wR(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 1, 1, A(hex, (0.16 + 0.84 * k) * amax));
    }
  }
}
function wArcDash(cx, cy, r, a0, a1, hex, n, duty, amax) {
  var seg = (a1 - a0) / n;
  for (var i = 0; i < n; i++) {
    wArcBand(cx, cy, r, a0 + seg * i, a0 + seg * (0.5 + duty * 0.5), hex, 1, amax);
  }
}

/* ---- 18 类角色插件的叠加层（loadout.html §二 原文；半径/方向/转速/层级一字不改） ---- */
var FXDEF = {
  atk_pct:     { col: '#ff5a4a', r: 19, dir: 1, spd: 1.15, z: 1, fx: fxAtkPct },
  atk_flat:    { col: '#ff5a4a', r: 13, dir: -1, spd: 1.45, z: 1, fx: fxAtkFlat },
  hp_pct:      { col: '#2ecc71', r: 19, dir: 1, spd: 0.45, z: 0, fx: fxHpPct },
  hp_flat:     { col: '#2ecc71', r: 15, dir: 1, spd: 0.85, z: 0, fx: fxHpFlat },
  def_flat:    { col: '#4aa8ff', r: 17, dir: -1, spd: 0.55, z: 1, fx: fxDefFlat },
  sp_cap:      { col: '#a6ff2e', r: 16, dir: 1, spd: 0.35, z: 1, fx: fxSpCap },
  sp_flat:     { col: '#a6ff2e', r: 11, dir: -1, spd: 2.40, z: 1, fx: fxSpFlat },
  mp_cap:      { col: '#8a5cff', r: 19, dir: 1, spd: 0.30, z: 0, fx: fxMpCap },
  mp_flat:     { col: '#8a5cff', r: 9, dir: -1, spd: 0.90, z: 0, fx: fxMpFlat },
  hp_regen:    { col: '#2ecc71', r: 7, dir: 1, spd: 0.60, z: 1, fx: fxHpRegen },
  sp_regen:    { col: '#a6ff2e', r: 14, dir: 1, spd: 1.60, z: 0, fx: fxSpRegen },
  mp_regen:    { col: '#8a5cff', r: 12, dir: -1, spd: 1.00, z: 0, fx: fxMpRegen },
  dodge_chance:{ col: '#ffb020', r: 18, dir: -1, spd: 0.70, z: 0, fx: fxDodge },
  crit_chance: { col: '#ffd257', r: 12, dir: 1, spd: 1.90, z: 1, fx: fxCritRate },
  lifesteal:   { col: '#ff3b54', r: 14, dir: -1, spd: 1.10, z: 1, fx: fxLifesteal },
  thorns:      { col: '#a6ff2e', r: 15, dir: 1, spd: 0.50, z: 1, fx: fxThorns },
  critMul:     { col: '#ff8a1f', r: 19, dir: -1, spd: 0.75, z: 0, fx: fxCritDmg },
  lowHpAtk:    { col: '#ff3b54', r: 17, dir: 1, spd: 0.25, z: 0, fx: fxLowHp }
};
var FXLIST = ['atk_pct', 'atk_flat', 'hp_pct', 'hp_flat', 'def_flat', 'sp_cap', 'sp_flat',
  'mp_cap', 'mp_flat', 'hp_regen', 'sp_regen', 'mp_regen', 'dodge_chance', 'crit_chance',
  'lifesteal', 'thorns', 'critMul', 'lowHpAtk'];

/* ---- 1 攻击提升·百分比：环绕实心弧刃 ---- */
function fxAtkPct(L) {
  var c = L.col, n = L.lv, span = 0.55;
  wArcBand(L.x, L.y, L.r, 0, PI2, c, 1, 0.16);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    wArcBand(L.x, L.y, L.r, a, a + span, c, 2, 0.95);
    var ae = a + span;
    wLine(L.x + Math.cos(ae) * (L.r - 2), L.y + Math.sin(ae) * (L.r - 2),
          L.x + Math.cos(ae) * (L.r + 1), L.y + Math.sin(ae) * (L.r + 1),
          A(mixC(c, '#ffffff', 0.6), 0.95));
    wArcBand(L.x, L.y, L.r - 3, a, a + span * 0.5, c, 1, 0.4);
  }
}
/* ---- 2 攻击提升·数值：实心小方块沿环逆时针绕行 ---- */
function fxAtkFlat(L) {
  var c = L.col, n = 3 + (L.lv - 1), s = Math.round(3 + 0.5 * (L.lv - 1));
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    wR(x - s / 2, y - s / 2, s, s, A(mixC(c, '#05060c', 0.25), 0.95));
    wR(x - s / 2, y - s / 2, s, 1, A(mixC(c, '#ffffff', 0.55), 0.95));
  }
}
/* ---- 3 生命强化·百分比：环绕实心血滴 ---- */
function fxHpPct(L) {
  var c = L.col, n = L.lv;
  wArcBand(L.x, L.y, L.r, 0, PI2, c, 1, 0.15);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    wPoly([[x, y - 3], [x + 3, y + 1], [x, y + 3], [x - 3, y + 1]], A(c, 0.95));
    wR(x - 1, y - 2, 2, 2, A(mixC(c, '#ffffff', 0.55), 0.95));
    wLine(x, y, L.x + Math.cos(a) * (L.r - 6), L.y + Math.sin(a) * (L.r - 6), A(c, 0.35));
  }
}
/* ---- 4 生命强化·数值：实心血瓶，液面 30/60/90% ---- */
function fxHpFlat(L) {
  var c = L.col, lv = L.lv;
  var x = L.x, y = L.y, w = 8, h = 11;
  var pts = [
    [x - w * 0.55, y - h], [x + w * 0.55, y - h],
    [x + w * 0.80, y - h * 0.58], [x + w, y + h * 0.52],
    [x + w * 0.58, y + h], [x - w * 0.58, y + h],
    [x - w, y + h * 0.52], [x - w * 0.80, y - h * 0.58]
  ];
  var frac = 0.30 + 0.30 * (lv - 1);
  var top = y + h - (h * 2) * frac;
  wPoly(pts, A(c, 0.22));
  ctx.save();
  P.tracePath(pts.map(function (p) { return [wx(p[0]), wy(p[1])]; }));
  ctx.clip();
  wR(x - w, top, w * 2, y + h - top, A(c, 0.55));
  wR(x - w, top, w * 2, 1, A(mixC(c, '#ffffff', 0.55), 0.95));
  wR(x - w, top + 2, w * 2, 1, A(c, 0.35));
  ctx.restore();
  wStroke(pts, A(mixC(c, '#ffffff', 0.35), 0.95));
  wR(x - w * 0.55 - 2, y - h - 3, w * 1.1 + 4, 2, A(c, 0.9));
  wR(x - w * 0.55 - 2, y - h - 4, w * 1.1 + 4, 1, A(mixC(c, '#ffffff', 0.45), 0.85));
  for (var i = 1; i <= 3; i++) {
    var lit = i <= lv;
    wR(x + w + 2, y + h - i * 6, 2, 3, A(lit ? mixC(c, '#ffffff', 0.3) : c, lit ? 0.95 : 0.22));
  }
}
/* ---- 5 防御强化·数值：六边线框护壳 + 六枚顶点 ---- */
function fxDefFlat(L) {
  var c = L.col;
  var o = regPolyPts(L.x, L.y, L.r, 6, L.rot);
  wStroke(o, A(c, 0.85));
  wStroke(regPolyPts(L.x, L.y, L.r - 5, 6, L.rot), A(c, 0.30));
  for (var i = 0; i < 6; i++) wR(o[i][0] - 1, o[i][1] - 1, 3, 3, A(mixC(c, '#ffffff', 0.4), 0.9));
  for (var k = 0; k < 3; k++) wLine(o[k][0], o[k][1], o[k + 3][0], o[k + 3][1], A(c, 0.22));
}
/* ---- 6 SP 优化·上限：环绕实心横梁 ---- */
function fxSpCap(L) {
  var c = L.col, n = L.lv, half = 9;
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var off = L.r * 0.55;
    var x = L.x + Math.cos(a) * off, y = L.y + Math.sin(a) * off;
    var tx = Math.cos(a + Math.PI / 2), ty = Math.sin(a + Math.PI / 2);
    wLine(x - tx * half, y - ty * half, x + tx * half, y + ty * half, A(mixC(c, '#ffffff', 0.5), 0.95), 2);
    wR(x - tx * half - 1, y - ty * half - 1, 2, 2, A(c, 0.9));
    wR(x + tx * half - 1, y + ty * half - 1, 2, 2, A(c, 0.9));
  }
}
/* ---- 7 SP 强化·数值：高速逆时针短划环 ---- */
function fxSpFlat(L) {
  var c = L.col, n = 5 + (L.lv - 1);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    var tx = Math.cos(a + Math.PI / 2), ty = Math.sin(a + Math.PI / 2);
    wLine(x - tx * 2, y - ty * 2, x + tx * 2, y + ty * 2, A(c, 0.95));
    wPx(x + Math.cos(a) * 3, y + Math.sin(a) * 3, A(c, 0.45));
  }
}
/* ---- 8 MP 优化·上限：实心穹顶半环 + 三枚菱形 ---- */
function fxMpCap(L) {
  var c = L.col;
  wArcBand(L.x, L.y, L.r, L.rot + Math.PI, L.rot + PI2, c, 2, 0.9);
  for (var i = 0; i < 3; i++) {
    var a = L.rot + Math.PI + (i + 0.5) / 3 * Math.PI;
    var x = L.x + Math.cos(a) * (L.r - 1), y = L.y + Math.sin(a) * (L.r - 1);
    wPoly([[x, y - 2], [x + 2, y], [x, y + 2], [x - 2, y]], A(mixC(c, '#ffffff', 0.35), 0.9));
  }
  for (var k = 0; k < 2; k++) {
    var a2 = L.rot + Math.PI * (k ? 1.5 : 0.5);
    wR(L.x + Math.cos(a2) * (L.r - 5) - 1, L.y + Math.sin(a2) * (L.r - 5) - 1, 2, 2, A(c, 0.6));
  }
}
/* ---- 9 MP 强化·数值：实心微晶簇 ---- */
function fxMpFlat(L) {
  var c = L.col, n = 4 + (L.lv - 1);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    wPoly([[x, y - 2], [x + 2, y], [x, y + 2], [x - 2, y]], A(c, 0.9));
    wPx(x, y - 1, A(mixC(c, '#ffffff', 0.6), 0.95));
  }
}
/* ---- 10 再生：实心十字徽记 + 外圈三段弧 ---- */
function fxHpRegen(L) {
  var c = L.col, arms = 3 + (L.lv - 1);
  var ca = Math.cos(L.rot), sa = Math.sin(L.rot);
  wLine(L.x - ca * arms, L.y - sa * arms, L.x + ca * arms, L.y + sa * arms, A(mixC(c, '#ffffff', 0.4), 0.95), 2);
  wLine(L.x + sa * arms, L.y - ca * arms, L.x - sa * arms, L.y + ca * arms, A(mixC(c, '#ffffff', 0.4), 0.95), 2);
  wR(L.x - 1, L.y - 1, 2, 2, A('#ffffff', 0.95));
  wArcDash(L.x, L.y, 14, L.rot, L.rot + PI2, c, 3, 0.55, 0.55);
}
/* ---- 11 体力循环：细环 + 实心滑块 ---- */
function fxSpRegen(L) {
  var c = L.col;
  wArcBand(L.x, L.y, L.r, 0, PI2, c, 1, 0.40);
  var n = 4 + (L.lv - 1);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    wR(x - 1, y - 1, 3, 3, A(mixC(c, '#ffffff', 0.45), 0.95));
    wPx(L.x + Math.cos(a + 0.28) * L.r, L.y + Math.sin(a + 0.28) * L.r, A(c, 0.45));
  }
  var ea = L.rot;
  soldTri([[L.x + Math.cos(ea) * (L.r + 3), L.y + Math.sin(ea) * (L.r + 3)],
           [L.x + Math.cos(ea + 0.3) * (L.r + 1), L.y + Math.sin(ea + 0.3) * (L.r + 1)],
           [L.x + Math.cos(ea - 0.3) * (L.r + 1), L.y + Math.sin(ea - 0.3) * (L.r + 1)]], c, 0.85);
}
/* ---- 12 法力循环：双环反向对转 + 三枚夹块 ---- */
function fxMpRegen(L) {
  var c = L.col;
  wArcDash(L.x, L.y, L.r, L.rot, L.rot + PI2, c, 6, 0.5, 0.75);
  wArcDash(L.x, L.y, L.r + 3, -L.rot, -L.rot + PI2, c, 6, 0.5, 0.35);
  for (var i = 0; i < 3; i++) {
    var a = -L.rot * 1.4 + i * PI2 / 3;
    var x = L.x + Math.cos(a) * (L.r + 1.5), y = L.y + Math.sin(a) * (L.r + 1.5);
    wR(x - 1, y - 1, 2, 2, A(mixC(c, '#ffffff', 0.4), 0.85));
  }
}
/* ---- 13 闪避：三层残影轮廓（分段跳变）+ 断续弧 ---- */
function fxDodge(L) {
  var B = MB, c = L.col;
  var step = Math.floor(L.t / 130) % 4;
  var dx = step === 0 ? 0 : step === 1 ? 3 : step === 2 ? -3 : 2;
  var n = shapeSides(B.shape);
  for (var g = 3; g >= 1; g--) {
    var k = 1 - g * 0.08;
    var off = dx * (g % 2 ? 1 : -1);
    wStroke(regPolyPts(B.x + off, B.cy, B.rx * k, n, B.rot + g * 0.05, B.ry * k), A(c, 0.34 / g));
  }
  wArcDash(L.x, L.y, L.r, L.rot, L.rot + PI2, c, 5, 0.35, 0.45);
}
/* ---- 14 暴击：实心四角星，周期爆闪 ---- */
function fxCritRate(L) {
  var c = L.col;
  var f = (L.t % 1400) / 1400;
  var burst = Math.pow(Math.max(0, 1 - f * 1.5), 2);
  var r0 = 4 + 1.5 * (L.lv - 1) + burst * 3, r1 = 2;
  var pts = [];
  for (var i = 0; i < 8; i++) {
    var a = L.rot + i * PI2 / 8;
    var rr = i % 2 === 0 ? Math.min(LIM, r0 + 4) : r1;
    pts.push([L.x + Math.cos(a) * rr, L.y + Math.sin(a) * rr]);
  }
  wPoly(pts, A(c, 0.9));
  wPoly(pts.map(function (p) { return [L.x + (p[0] - L.x) * 0.45, L.y + (p[1] - L.y) * 0.45]; }),
    A(mixC(c, '#ffffff', 0.55), 0.85));
  if (burst > 0.05) wArcDash(L.x, L.y, L.r, L.rot, L.rot + PI2, c, 4, 0.3, 0.5 * burst);
}
/* ---- 15 吸血：细环 + 实心獠牙 ---- */
function fxLifesteal(L) {
  var c = L.col, n = 2 + (L.lv - 1);
  wArcBand(L.x, L.y, L.r, L.rot, L.rot + PI2, c, 1, 0.30);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var x = L.x + Math.cos(a) * L.r, y = L.y + Math.sin(a) * L.r;
    var tx = Math.cos(a + Math.PI / 2), ty = Math.sin(a + Math.PI / 2);
    soldTri([[x, y], [x - tx * 3 - Math.cos(a) * 4, y - ty * 3 - Math.sin(a) * 4],
             [x + tx * 3 - Math.cos(a) * 4, y + ty * 3 - Math.sin(a) * 4]], c, 0.85);
  }
  wArcBand(L.x, L.y, L.r + 2, L.rot + 0.6, L.rot + 1.4, c, 2, 0.55);
}
/* ---- 16 荆棘：实心刺环，长短交替 ---- */
function fxThorns(L) {
  var c = L.col, n = 8, base = L.r;
  wArcBand(L.x, L.y, base, L.rot, L.rot + PI2, c, 1, 0.35);
  for (var i = 0; i < n; i++) {
    var a = L.rot + i * PI2 / n;
    var len = (i % 2 ? 3 : 5) + (L.lv - 1);
    var x0 = L.x + Math.cos(a) * base, y0 = L.y + Math.sin(a) * base;
    var x1 = L.x + Math.cos(a) * Math.min(LIM, base + len);
    var y1 = L.y + Math.sin(a) * Math.min(LIM, base + len);
    var tx = Math.cos(a + Math.PI / 2) * 1.2, ty = Math.sin(a + Math.PI / 2) * 1.2;
    soldTri([[x1, y1], [x0 + tx, y0 + ty], [x0 - tx, y0 - ty]], c, 0.9);
  }
}
/* ---- 17 致命：四角实心括号 + 十字细线 ---- */
function fxCritDmg(L) {
  var c = L.col, r = L.r, arm = 4 + L.lv;
  for (var i = 0; i < 4; i++) {
    var a = L.rot + Math.PI / 4 + i * PI2 / 4;
    var x = L.x + Math.cos(a) * r, y = L.y + Math.sin(a) * r;
    var dx = Math.cos(a), dy = Math.sin(a);
    wLine(x - dx * arm, y - dy * arm, x, y, A(c, 0.75));
    wLine(x, y, x - dy * arm * 0.85, y + dx * arm * 0.85, A(c, 0.75));
    wR(x - 1, y - 1, 2, 2, A(mixC(c, '#ffffff', 0.5), 0.9));
  }
  for (var s = -1; s <= 1; s += 2) {
    wLine(L.x + Math.cos(L.rot) * 4 * s, L.y + Math.sin(L.rot) * 4 * s,
          L.x + Math.cos(L.rot) * r * 0.8 * s, L.y + Math.sin(L.rot) * r * 0.8 * s, A(c, 0.25));
    wLine(L.x + Math.cos(L.rot + 1.5708) * 4 * s, L.y + Math.sin(L.rot + 1.5708) * 4 * s,
          L.x + Math.cos(L.rot + 1.5708) * r * 0.8 * s, L.y + Math.sin(L.rot + 1.5708) * r * 0.8 * s, A(c, 0.25));
  }
}
/* ---- 18 背水：实心警戒扇区，缓慢扫过 ---- */
function fxLowHp(L) {
  var c = L.col, span = 0.55 + 0.12 * (L.lv - 1);
  var flick = 0.55 + 0.45 * Math.sin(L.t * 0.007);
  var a0 = L.rot + Math.PI / 2 - span / 2;
  wArcBand(L.x, L.y, L.r, a0, a0 + span, c, 3, 0.55 + 0.4 * flick);
  wArcBand(L.x, L.y, L.r - 3, a0, a0 + span, c, 1, 0.3 + 0.3 * flick);
  for (var i = 0; i < 2; i++) {
    var a = a0 + span * i;
    var x = L.x + Math.cos(a) * (L.r + 1), y = L.y + Math.sin(a) * (L.r + 1);
    var tx = Math.cos(a + Math.PI / 2), ty = Math.sin(a + Math.PI / 2);
    soldTri([[x + tx * 2, y + ty * 2], [x - tx * 2, y - ty * 2],
             [x + Math.cos(a) * 3, y + Math.sin(a) * 3]], c, 0.9);
  }
}

function shapeSides(s) { return s === 'hex' ? 6 : s === 'sq' ? 4 : 3; }
/* 模板类型 → loadout 的三种形状标识（roleShapeOf 对外仍是 hex/square/triangle） */
function loShape(templateId) {
  var s = roleShapeOf(templateId);
  return s === 'square' ? 'sq' : (s === 'triangle' ? 'tri' : 'hex');
}
/* 本帧已装的插件 → { affix: 最高点数 }（loadout 的 S.lv 同义：同词条取最高档） */
function affixLevels(role) {
  var out = {};
  installedPlugins(role).forEach(function (p) {
    var pl = p.plugin || {};
    var a = (pl.affixes && pl.affixes[0] && pl.affixes[0].id) || '';
    if (!a || !FXDEF[a]) return;
    var lv = clamp(Math.round(pl.pointCost || 1), 1, 3);
    if (!out[a] || lv > out[a]) out[a] = lv;
  });
  return out;
}
/* 叠加层总调度（loadout 原文：z=0 在本体之前、z=1 在本体之后，整层 alpha 0.86） */
function drawRoleFx(pre) {
  var lvMap = affixLevels(VIEW_ROLE);
  var a0 = ctx.globalAlpha;
  ctx.globalAlpha = a0 * 0.86;
  for (var i = 0; i < FXLIST.length; i++) {
    var affix = FXLIST[i];
    var lv = lvMap[affix] || 0;
    if (!lv) continue;
    var d = FXDEF[affix];
    if ((d.z === 1) !== pre) continue;
    var ph = (hash32(affix) % 1000) / 1000 * PI2;
    d.fx({
      x: 0, y: MB.cy,
      r: Math.min(LIM, d.r * (1 + 0.04 * (lv - 1))),
      rot: ph + st.t * 0.001 * d.spd * d.dir,
      col: d.col, lv: lv, t: st.t, dir: d.dir, spd: d.spd, ph: ph
    });
  }
  ctx.globalAlpha = a0;
}

/* ---- 角色本体（loadout drawHero 原文：线框 + 反向内芯 + 中心核 + 公转方块） ---- */
function drawHero() {
  var B = MB, c = B.col, x = B.x, cy = B.cy, rx = B.rx, ry = B.ry, rot = B.rot;
  var o, i2, tri, i;
  if (B.shape === 'hex') {
    o = regPolyPts(x, cy, rx, 6, rot, ry);
    i2 = regPolyPts(x, cy, Math.max(4, rx - 4), 6, rot, Math.max(4, ry - 4));
    wStroke(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    wStroke(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (i = 0; i < 6; i++) wLine(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    tri = regPolyPts(x, cy, rx * 0.6, 3, -rot * 1.7 + 1.2, ry * 0.6);
    wPoly(tri, A(mixC(c, '#05060c', 0.42), 1));
    wStroke(tri, A(mixC(c, '#ffffff', 0.45), 0.8));
  } else if (B.shape === 'sq') {
    o = regPolyPts(x, cy, rx, 4, rot + Math.PI / 4, ry);
    i2 = regPolyPts(x, cy, Math.max(4, rx - 5), 4, rot + Math.PI / 4, Math.max(4, ry - 5));
    wStroke(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    wStroke(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (i = 0; i < 4; i++) wLine(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    var sq2 = regPolyPts(x, cy, rx * 0.58, 4, -rot * 1.7 + Math.PI / 4, ry * 0.58);
    wPoly(sq2, A(mixC(c, '#05060c', 0.42), 1));
    wStroke(sq2, A(mixC(c, '#ffffff', 0.45), 0.8));
    for (i = 0; i < 4; i++) {
      var aq = rot + i * PI2 / 4;
      wR(x + Math.cos(aq) * rx * 0.78 - 1, cy + Math.sin(aq) * ry * 0.78 - 1, 2, 2, A(c, 0.7));
    }
  } else {
    o = regPolyPts(x, cy, rx, 3, -Math.PI / 2 + rot, ry);
    i2 = regPolyPts(x, cy, Math.max(4, rx - 5), 3, -Math.PI / 2 + rot, Math.max(4, ry - 5));
    wStroke(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    wStroke(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (i = 0; i < 3; i++) wLine(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    var tri2 = regPolyPts(x, cy, rx * 0.55, 3, -Math.PI / 2 - rot * 1.7, ry * 0.55);
    wPoly(tri2, A(mixC(c, '#05060c', 0.42), 1));
    wStroke(tri2, A(mixC(c, '#ffffff', 0.45), 0.8));
    for (i = 0; i < 3; i++) wR(o[i][0] - 1, o[i][1] - 1, 3, 3, A(c, 0.75));
  }
  wPoly(regPolyPts(x, cy, 4.6, 6, rot * 2.4), A(mixC(c, '#ffffff', 0.35), 1));
  wR(x - 1, cy - 1, 2, 2, A('#ffffff', 0.95));
  /* 中心核的辉光：loadout 是 glow(x, cy, 12, c, 0.30)（它的 glow 是平滑径向渐变）；
     这套像素图元是"N 层实心圆"，同参数会糊成一块白饼，所以半径/强度按同一比例收一档 */
  glow(wx(x), wy(cy), 7.5 * LO, c, 0.22);

  var ORB = B.shape === 'hex' ? 3 : (B.shape === 'sq' ? 4 : 6);
  for (var k = 0; k < ORB; k++) {
    var a = rot * 1.25 + k * (PI2 / ORB);
    var ox = x + Math.cos(a) * (rx + 9), oy = cy + Math.sin(a) * (ry + 9);
    wLine(x + Math.cos(a) * rx, cy + Math.sin(a) * ry, ox, oy, A(c, 0.45));
    wR(ox - 2, oy - 2, 5, 5, A(mixC(c, '#05060c', 0.55), 0.95));
    wR(ox - 2, oy - 2, 5, 1, A(mixC(c, '#ffffff', 0.55), 0.95));
  }
}
/* 插件层之上再压一遍本体轮廓（loadout drawHeroRim）：内部再花，剪影始终清晰 */
function drawHeroRim() {
  var B = MB, c = B.col, x = B.x, cy = B.cy, rot = B.rot;
  var rx = B.rx, ry = B.ry, n = shapeSides(B.shape);
  var off = B.shape === 'sq' ? Math.PI / 4 : (B.shape === 'tri' ? -Math.PI / 2 : 0);
  var o = regPolyPts(x, cy, rx, n, rot + off, ry);
  var i2 = regPolyPts(x, cy, Math.max(4, rx - 4), n, rot + off, Math.max(4, ry - 4));
  wStroke(o, A(mixC(c, '#ffffff', 0.50), 0.95));
  wStroke(i2, A(mixC(c, '#05060c', 0.30), 0.5));
}

/* 本帧正在画的那个角色（drawRoleFx 取 affix 档位用） */
var VIEW_ROLE = null;

/* 中心本体：完全按 loadout 的 drawHero → drawHeroRim → drawRoleFx(z0) → drawRoleFx(z1) 顺序 */
function roleModel(cx, cy, role, hov) {
  MODEL_X = cx; MODEL_Y = cy;
  VIEW_ROLE = role;
  var base = role ? Pal.cyan : Pal.steel;

  glow(cx, cy - 24 * MODEL_K, 130 * MODEL_K, Pal.cyan, 0.09 + hov * 0.10);
  glow(cx, cy - 24 * MODEL_K, 84 * MODEL_K, Pal.mag, 0.10 + hov * 0.08);

  if (!role) {
    cjk('＋', cx, cy - 22, 34, A(Pal.steel, 0.45), 'center');
    return;
  }

  /* loadout bodyPose，一处不改：
       本体自转 0.0013 rad/ms（由 st.spin 积分，hover 时另加"转一下"的加速）
       呼吸 br = sin(t·0.0026)，R0 = 23·(1+0.045·br)
       各向异性 rx = R0·(1-0.035·br)，ry = R0·(1+0.055·br)（本体"呼吸"是压扁而不是等比胀缩）
       纵向浮动 round(sin(t·0.0033)·2.2) 世界像素 */
  var br = Math.sin(st.t * 0.0026);
  var R0 = BOX * (1 + br * 0.045);
  MB = {
    x: 0,
    cy: Math.round(Math.sin(st.t * 0.0033) * 2.2),
    rx: R0 * (1 - br * 0.035),
    ry: R0 * (1 + br * 0.055),
    rot: st.spin,
    shape: loShape(role.templateId),
    col: base
  };
  drawHero();
  drawHeroRim();
  /* 插件叠加层：装一件多一层；层色/几何/半径/转速全取插件词条（affixes[0].id）+ 点数 */
  drawRoleFx(false);
  drawRoleFx(true);
}
/* crest：外框就是 layout 的多边形，不是它的外接矩形 */
function drawCrest(el) {
  var s2 = stateOf(el);
  var oy = s2.dy;
  var Pp = P.shiftPts(absPts(el), 0).map(function (p) { return [p[0], p[1] + oy]; });
  var c = P.polyCentroid(Pp);
  var hov = s2.hov;
  var x = el.x, y = el.y + oy, w = el.w;
  var cfg = viewedConfig();
  var role = cfg && cfg.loadout ? cfg.loadout.role : null;
  /* 环绕层开在"自己身上"时，中心本体与边上的数值让位给插槽层；
     环绕层开在技能上时，角色这一块保持原样（只被压暗），不要留一个大空壳 */
  var ringSelf = ringOn() && window.Slots.centerKey && Slots.centerKey() === 'crest_role';

  glow(c[0], c[1] - 24, 130, Pal.cyan, 0.09 + hov * 0.10);
  glow(c[0], c[1] - 24, 84, Pal.mag, 0.10 + hov * 0.08);

  poly(Pp, 'rgba(5,9,16,0.87)');
  ctx.save();
  P.tracePath(Pp);
  ctx.clip();
  for (var i = 0; i < 78; i++) R(x, y + i * 4, w, 1, 'rgba(255,255,255,0.010)');
  for (var i2 = 0; i2 < 30; i2++) R(x, y + 300 - i2, w, 1, 'rgba(0,0,0,0.045)');
  ctx.restore();
  P.polyStroke(Pp, A(Pal.cyan, 0.32 + hov * 0.45), 1);
  P.polyStroke(P.insetPts(Pp, 5), A(Pal.mag, 0.14 + hov * 0.10), 1);
  Pp.forEach(function (p) { R(p[0] - 1, p[1] - 1, 3, 3, A(Pal.cyanl, 0.5 + hov * 0.3)); });

  /* 中间只放角色本体（战斗模型）：不再画那层小六边形边框，也不再写 ROLE / PLUGIN 字样。
     环绕插槽层开在自己身上时，只是把边上的数值条让出来（本体留着，回答"这是谁"）。 */
  if (!ringSelf) crestEdges(Pp, role, hov);
  roleModel(c[0], c[1], role, hov);

  /* 角色名：**全页只这一处**，居中在六边形下沿那一块空横格里（用户口径「只留方框
     下方居中的名字」）。2026-11-22：框内右竖边原来还竖排了一份（crestEdges），
     两处重复 → 侧边那份已删，这里保留。
     为什么没把名字挪到框外（六边形底尖 434 之下）：那一段被技能 II 卡顶部的 V 形凹口
     压住——凹口在 y=446 只有 36px 净宽、y=450 只剩 20px，2 字名字（约 24px 宽）勉强，
     5 字名字（「特化·HP」约 60px）一定压到菱形边框。所以名字留在框内下沿，
     技能名/插件名则各自在自己的框**下方**（见 drawSkillLabel / slots.js）。
     空槽不写任何字（模型区自己画＋）。 */
  /* 角色名：**只在六边形右竖边竖排一份**（crestEdges 里画）。
     2026-11-22 二次裁定：用户要的是侧边竖排那份，方框下方这份是重复的 → 删除。
     空槽由 crestEdges 画「＋」，这里不再写任何字。 */
  NAME_DEBUG['crest_role'] = { text: '', x: 0, y: 0, w: 0, h: 0, empty: true, side: 'right-edge' };

  if (hov > 0.15) P.polySheen(Pp, (st.t * 0.0009) % 1, Pal.cyanl);
  if (s2.pulse >= 0) {
    var p4 = s2.pulse / 0.42;
    P.polyStroke(P.offsetPts(Pp, p4 * 22), A(Pal.cyanl, 0.42 * (1 - p4)), 1);
    P.polyStroke(P.offsetPts(Pp, p4 * 13), A(Pal.magl, 0.3 * (1 - p4)), 1);
  }
}

/* 技能卡：外框就是 layout 多边形；卡内不再画图标，只画固定文本「技能 I/II/III」，
   文本沿该多边形的主轴斜排（斜置平行四边形/菱形 → 字跟着那条走向躺下去）。
   卡下方只保留一行真实数据标签（技能名），不再是"技能名 / 专属插件"两行：
   插件行于 2026-11-22 按用户口径整行删除。 */
var SKILL_LABEL_Y = 510;           /* 技能名那一行（唯一一行）；已删的插件行旧基线是 528 */
var SKILL_TXT = ['技能 I', '技能 II', '技能 III'];
var SKILL_TXT_MAX = 15;            /* 字号上限（设计像素）：再大就塞不进斜条 */
var SKILL_TXT_MIN = 9;
var _skillTxt = {};                /* el.id → { txt, ang, cx, cy, size, w, h }（布局静态，算一次） */

/* 主轴角（度）：按**边长**投票，最长的一族方向就是这个按钮的走向；
   两族等长且互为镜像（对称形，如技能 II 那个带凹口的六边形）→ 判定"没有斜向"，取 0°。 */
function skillAxisDeg(Pp) {
  var bins = {}, n = Pp.length, i;
  for (i = 0; i < n; i++) {
    var a = Pp[i], b = Pp[(i + 1) % n];
    var len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    var deg = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    if (deg < 0) deg += 180;                        /* θ 与 θ+180 是同一条边 */
    var key = Math.round(deg / 5) * 5;              /* 5° 分箱，抵消顶点小数误差 */
    bins[key] = (bins[key] || 0) + len;
  }
  var keys = Object.keys(bins).map(Number);
  keys.sort(function (x, y) { return bins[y] - bins[x] || x - y; });
  var best = keys[0];
  if (keys.length > 1) {
    var sec = keys[1];
    if (bins[sec] >= bins[best] * 0.85 && Math.abs(((best + sec) % 180)) < 12) return 0;
  }
  return best > 90 ? best - 180 : best;
}
function segDist(p, a, b) {
  var dx = b[0] - a[0], dy = b[1] - a[1];
  var dd = dx * dx + dy * dy || 1;
  var t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / dd, 0, 1);
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}
/* 在多边形里找一块 w×h（沿主轴 ang 倾斜）的矩形：四角必须在内，取离边最远的落点 */
/* 在多边形里给一块 w×h（沿主轴 ang 倾斜）的文本矩形找落点：
   · 采样 5×3 个点（含四角 / 边中点 / 中心）判"整块在内"——只判四角会漏掉
     技能 II 那种顶部带凹口的形状（矩形会跨过凹口）
   · 落点优先贴近"主轴包围盒中心"，其次才看离边距离（避免文字歪到条带一头） */
function skillTxtFit(Pp, ang, w, h) {
  var hw = w / 2, hh = h / 2;
  var ca = Math.cos(ang), sa = Math.sin(ang);
  var u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, i;
  for (i = 0; i < Pp.length; i++) {
    var u = Pp[i][0] * ca + Pp[i][1] * sa;
    var v = -Pp[i][0] * sa + Pp[i][1] * ca;
    if (u < u0) u0 = u; if (u > u1) u1 = u;
    if (v < v0) v0 = v; if (v > v1) v1 = v;
    x0 = Math.min(x0, Pp[i][0]); x1 = Math.max(x1, Pp[i][0]);
    y0 = Math.min(y0, Pp[i][1]); y1 = Math.max(y1, Pp[i][1]);
  }
  var iu = (u0 + u1) / 2, iv = (v0 + v1) / 2;
  var ix = iu * ca - iv * sa, iy = iu * sa + iv * ca;   /* 理想落点（主轴包围盒中心） */
  var best = null;
  for (var gy = y0 - 2; gy <= y1 + 2; gy += 1.5) {
    for (var gx = x0 - 2; gx <= x1 + 2; gx += 1.5) {
      var ok = true, clr = 1e9;
      for (var a = 0; a <= 2 && ok; a++) {
        for (var b = 0; b <= 4 && ok; b++) {
          var lx = -hw + (hw * 2) * (b / 4), ly = -hh + (hh * 2) * (a / 2);
          var px2 = [gx + lx * ca - ly * sa, gy + lx * sa + ly * ca];
          if (!P.inPoly({ x: px2[0], y: px2[1] }, Pp)) { ok = false; break; }
          for (var e = 0; e < Pp.length; e++) clr = Math.min(clr, segDist(px2, Pp[e], Pp[(e + 1) % Pp.length]));
        }
      }
      if (!ok || clr < 4) continue;
      var dd = Math.hypot(gx - ix, gy - iy);
      if (!best || dd < best.dd) best = { cx: gx, cy: gy, clr: clr, dd: dd };
    }
  }
  return best;
}
function skillTxtLayout(el) {
  if (_skillTxt[el.id]) return _skillTxt[el.id];
  var idx = parseInt(String(el.key || el.id).replace(/^skill_/, ''), 10) - 1;
  var txt = SKILL_TXT[idx] || SKILL_TXT[0];
  var Pp = absPts(el);
  var angDeg = skillAxisDeg(Pp);
  var ang = angDeg * Math.PI / 180;
  var out = null;
  for (var size = SKILL_TXT_MAX; size >= SKILL_TXT_MIN; size--) {
    var w = cjkW(txt, size), h = cjkH(size);
    var fit = skillTxtFit(Pp, ang, w + 8, h + 6);
    if (fit) { out = { txt: txt, ang: ang, angDeg: angDeg, cx: fit.cx, cy: fit.cy, size: size, w: w, h: h }; break; }
  }
  if (!out) {
    /* 兜底：任何尺寸都放不进时，仍然给一个居中、不旋转的落点（理论上不会发生） */
    var cc = P.polyCentroid(Pp);
    out = { txt: txt, ang: 0, angDeg: 0, cx: cc[0], cy: cc[1], size: SKILL_TXT_MIN,
            w: cjkW(txt, SKILL_TXT_MIN), h: cjkH(SKILL_TXT_MIN) };
  }
  _skillTxt[el.id] = out;
  return out;
}
function skillExclusive(sk) {
  var src = whEquipped(sk);
  if (!src || !src.slots) return null;
  for (var i = 0; i < src.slots.length; i++) {
    var s = src.slots[i];
    if (s && s.type === 'exclusive' && s.pluginUid) return whItem(s.pluginUid);
  }
  return null;
}
function drawSkill(el, idx) {
  var s2 = stateOf(el);
  var oy = s2.dy;
  var Pp = absPts(el).map(function (p) { return [p[0], p[1] + oy]; });
  var c = P.polyCentroid(Pp);
  var base = [Pal.cyan, Pal.mag, Pal.acid][idx];
  var lit = [Pal.cyanl, Pal.magl, Pal.acidl][idx];
  var col = s2.hov > 0.5 ? lit : base;
  var hov = s2.hov;
  var cfg = viewedConfig();
  var sk = cfg && cfg.loadout && cfg.loadout.skills ? cfg.loadout.skills[idx] : null;
  var ringSelf = ringOn() && window.Slots.centerKey && Slots.centerKey() === ('skill_' + (idx + 1));

  glow(c[0], c[1], 84, base, 0.07 + hov * 0.15);

  poly(Pp, 'rgba(6,10,18,0.94)');
  ctx.save();
  P.tracePath(Pp);
  ctx.clip();
  for (var i = 0; i < 46; i++) R(c[0] - 96, c[1] - 90 + i * 4, 192, 1, 'rgba(255,255,255,0.013)');
  ctx.restore();
  P.polyStroke(Pp, A(col, 0.50 + hov * 0.40), 1);
  P.polyStroke(P.insetPts(Pp, 5), A(col, 0.10 + hov * 0.12), 1);
  Pp.forEach(function (p) { R(p[0] - 1, p[1] - 1, 3, 3, A(col, 0.8)); });

  /* ---- 卡内唯一内容：固定文本「技能 I / II / III」，沿多边形主轴斜排 ----
     需求：技能图标（那个方形边框的图腾）干脆不画了，只留文本；
     文本要**顺着多边形按钮的走向**倾斜摆、居中、完整可见、不压边框。
     主轴 / 落点 / 字号都是按顶点算出来的（见下面的 skillTxtLayout），不是手填坐标：
       · 主轴 = 最长边族的方向（平行四边形/菱形的主走向）；对称形的两族等长 → 回到水平
       · 落点 = 栅格搜索：整块文字矩形（5×3 采样点）必须落在多边形内且离边 ≥4px，
                在满足条件的点里取最靠近"主轴包围盒中心"的那个（不会歪到条带一头）
       · 字号 = 从 SKILL_TXT_MAX 往下降，直到放得进去（保证不溢出、不压框） */
  var g = skillTxtLayout(el);
  var hasSk = !!sk;
  var txtCol = hasSk ? (hov > 0.5 ? lit : mixC(base, '#ffffff', 0.30)) : A(Pal.steel, 0.55 + hov * 0.25);
  if (g) {
    var gy = g.cy + oy;
    var ca = Math.cos(g.ang), sa = Math.sin(g.ang);
    /* 两条基准轨：平行主轴、夹住文字，两端带短刻线（斜排的刻度尺感，代替原来的图腾位）。
       轨长按多边形**逐端收**：任一端点落到形状外（判定用 6px 内缩多边形）就缩 2px，保证不压外框。 */
    var PpIn = P.insetPts(Pp, 6);
    for (var rq = -1; rq <= 1; rq += 2) {
      var offR = (g.h / 2 + 4) * rq;
      var ax = g.cx - sa * offR, ay = gy + ca * offR;
      var half = g.w / 2 + 6;
      while (half > 8) {
        var ex1 = [ax + ca * half, ay + sa * half], ex2 = [ax - ca * half, ay - sa * half];
        if (P.inPoly({ x: ex1[0], y: ex1[1] }, PpIn) && P.inPoly({ x: ex2[0], y: ex2[1] }, PpIn)) break;
        half -= 2;
      }
      if (half <= 8) continue;
      var hx = ca * half, hy = sa * half;
      line(ax - hx, ay - hy, ax + hx, ay + hy, A(col, 0.08 + hov * 0.10), 1);
      for (var tq = -1; tq <= 1; tq += 2) {
        var qx = ax + hx * tq, qy = ay + hy * tq;
        line(qx - sa * 3, qy + ca * 3, qx + sa * 3, qy - ca * 3, A(col, 0.13 + hov * 0.12), 1);
      }
    }
    /* 文本：在旋转坐标系里贴像素字（位图 1:1 贴上去，硬边不糊），居中于多边形主轴 */
    ctx.save();
    ctx.translate(g.cx * S, gy * S);
    ctx.rotate(g.ang);
    cjk(g.txt, 0, -Math.round(g.size * 0.60), g.size, txtCol, 'center');
    ctx.restore();
    glow(g.cx, gy, 26, base, 0.08 + hov * 0.12);
  }

  if (hov > 0.15) P.polySheen(Pp, (st.t * 0.0012 + idx * 0.3) % 1, lit);
  if (s2.pulse >= 0) {
    var p5 = s2.pulse / 0.42;
    P.polyStroke(P.offsetPts(Pp, p5 * 16), A(lit, 0.42 * (1 - p5)), 1);
  }

  if (!ringSelf) drawSkillLabel(el, idx, sk, base, lit);
}

/* ======================= 装配名字（方框正下方那一行小字） =======================
   用户口径：装配区每个**已装配**的方框下面都要有名字（角色→角色名 / 技能→技能名 /
   插件→插件名），空槽一个字都不写，长名字截断，别溢出到相邻方框。
   亮度：palette.css 三档里的**次行动档** —— canvas 读不到 CSS 变量，这里取同值
         --lv2-text:#b6d3e2（标题档是 --lv1-text:#ffffff，按钮标题用的是 #e6f6ff），
         所以名字永远比标题暗一档，不抢标题。
   字号：技能名 13 / 角色名 12 / 插件名 10，都比按钮标题（18）小。 */
var NAME_COL = '#b6d3e2';
var NAME_HI = '#d9eefb';
var NAME_SIZE = 11;
var NAME_DEBUG = {};                    /* 本帧画出来的名字：{方框 id: {text,x,y,w}}，验收只读 */
/* 本帧**所有**"名字"的落笔点（含已删掉的六边形右竖边竖排名，改造前它也会 push）：
   { site, text, x, y, size, vertical }。验收用它在画布层面数「均衡」出现了几次。 */
var NAME_SITES = [];
function fitName(s, maxW, size) {
  s = String(s == null ? '' : s);
  if (!s) return '';
  if (cjkW(s, size) <= maxW) return s;
  while (s.length > 1 && cjkW(s + '…', size) > maxW) s = s.slice(0, -1);
  return s + '…';
}
/* 居中一行名字；返回实际画出去的字符串（'' = 没画） */
function drawName(key, cx, y, text, maxW, hov, size) {
  var sz = size || NAME_SIZE;
  var t = fitName(text, maxW, sz);
  if (!t) return '';
  cjk(t, cx, y, sz, hov > 0.5 ? NAME_HI : NAME_COL, 'center');
  var w = cjkW(t, sz);
  NAME_DEBUG[key] = { text: t, x: Math.round(cx - w / 2), y: Math.round(y), w: Math.round(w), h: cjkH(sz), maxW: maxW };
  NAME_SITES.push({ site: key, text: t, x: Math.round(cx - w / 2), y: Math.round(y),
                    w: Math.round(w), size: sz, vertical: false });
  return t;
}
/* 这件技能上已装的全部插件（专属 / 通用 …），名字以仓库那一件为准 */
function skillPlugins(sk) {
  var src = whEquipped(sk);
  var out = [];
  ((src && src.slots) || []).forEach(function (s) {
    if (!s || !s.pluginUid) return;
    var it = whItem(s.pluginUid);
    out.push({ type: s.type || '', name: (it && it.name) || '', uid: s.pluginUid });
  });
  return out;
}

/* 技能标签带：只有一行
      行 1（510）：序号 + 真实技能名 + 弹道等级点阵
    2026-11-22 按用户口径删掉原来的行 2（528：这件技能上所有已装插件的名字），
    技能块下方只显示技能自己的名字，一个插件名都不画。
    空槽（没装技能）一个字都不写。 */
function drawSkillLabel(el, idx, sk, base, lit) {
  var key = 'skill_' + (idx + 1);
  if (!sk) { NAME_DEBUG[key] = { text: '', x: 0, y: 0, w: 0, h: 0, empty: true }; return; }
  var cx = el.x + el.w / 2;
  var hov = el.hov > 0.5;
  var name = sk.name || '';
  var lvl = sk.params ? (sk.params.bulletLevel || 0) : 0;
  var numTxt = '0' + (idx + 1);
  var wNum = Pix.textW(numTxt, 1);
  var sz = 13;
  var wName = Math.min(el.w - 40, cjkW(name, sz));
  var pipsW = 3 * 8 + 4;
  var total = wNum + 7 + wName + 8 + pipsW;
  var x = Math.round(cx - total / 2);
  var y = SKILL_LABEL_Y;

  Pix.text(numTxt, x, y + 4, 1, A(base, hov ? 0.95 : 0.62));
  /* 技能名：次行动档（原来 #e8f3fb，和按钮标题一样亮 → 抢标题） */
  cjk(name, x + wNum + 7, y, sz, hov ? NAME_HI : NAME_COL, 'left');
  NAME_DEBUG[key] = { text: name, x: Math.round(x + wNum + 7), y: y,
                      w: Math.round(wName), h: cjkH(sz), maxW: el.w - 40 };
  var px0 = x + wNum + 7 + wName + 8;
  for (var i = 0; i < 4; i++) {
    R(px0 + i * 8, y + 10, 4, 4, i < lvl ? A(base, 0.9) : 'rgba(255,255,255,0.10)');
    if (i < lvl) R(px0 + i * 8, y + 10, 4, 1, A('#ffffff', 0.45));
  }
  R(cx - el.w / 2 + 22, y - 6, el.w - 44, 1, A(base, hov ? 0.26 : 0.12));

  /* 2026-11-22 删掉技能块下方的插件行（用户口径：技能名下**不要**显示插件，
     「专属 · 旋风斩   通用 · 暴击率」那一行整行不要）。
     技能块下方只留技能自己的名字（上面那一行），插件信息不再落到画布；
     装配数据本身没删（Hub.debug().assembled.skills[].plugins 仍然给验收读）。 */
  NAME_DEBUG['skillplug_' + (idx + 1)] = { text: '', x: 0, y: 0, w: 0, h: 0, empty: true };
}

/* 配置槽：press:state —— 当前"显示"的那份保持按下（次操作：默认低对比，hover 才提亮） */
function drawSlot(el, idx) {
  var s2 = stateOf(el);
  var active = viewedIndex() === idx;
  var x = el.x, y = el.y + s2.dy + (active ? 2 : 0), w = el.w, h = el.h;
  var col = active ? Pal.amber : (s2.hov > 0.5 ? Pal.cyanl : Pal.steel);
  if (active) glow(x + w / 2, y + h / 2, 34, Pal.amber, 0.16);
  chamferFill(x, y, w, h, 8, active ? 'rgba(30,22,6,0.95)' : 'rgba(6,10,18,0.72)');
  chamfer(x, y, w, h, 8, A(col, active ? 0.95 : 0.20 + s2.hov * 0.50), 1);
  if (active) {
    chamfer(x + 2, y + 2, w - 4, h - 4, 7, A(Pal.amber, 0.25), 1);
    R(x + 8, y + h - 3, w - 16, 2, A(Pal.amber, 0.9));
  }
  Pix.textC(el.label, x + w / 2, y + h / 2 - 5, 2, A(active ? '#ffe0a0' : '#a9c1d2', active ? 1 : 0.62 + s2.hov * 0.3));
  if (active) {
    for (var i = 0; i < 3; i++) R(x + w / 2 - 4 + i * 3, y - 6, 2, 3, A(Pal.amber, 0.9 - i * 0.2));
  }
  if (s2.pulse >= 0) {
    var p = s2.pulse / 0.42;
    ring(x + w / 2, y + h / 2, Math.round(12 + p * 30), A(col, 0.5 * (1 - p)));
  }
}

/* 设为出战：press:state —— 显示的那份就是出战那份时按下。
   它是主操作之一：未出战时给酸绿描边 + 呼吸圈（比 64×64 次入口明显亮一档），
   已出战时收敛成"状态徽记"（勾 + 降亮度），不再抢"快速对战"。 */
function drawActivate(el) {
  var s2 = stateOf(el);
  var x = el.x, y = el.y + s2.dy, w = el.w, h = el.h;
  var on = viewedIndex() === battleIndex() && battleIndex() >= 0;
  var breath = 0.5 + 0.5 * Math.sin(st.t * 0.005);
  var col = on ? Pal.acid : (s2.hov > 0.5 ? Pal.acidl : Pal.acid);
  if (on) glow(x + w / 2, y + h / 2, 46, Pal.acid, 0.14);
  else glow(x + w / 2, y + h / 2, 54, Pal.acid, 0.07 + 0.07 * breath + s2.hov * 0.10);
  chamferFill(x, y, w, h, 8, on ? 'rgba(18,26,8,0.95)' : 'rgba(22,30,10,0.92)');
  chamfer(x, y, w, h, 8, A(col, on ? 0.9 : 0.55 + 0.25 * breath + s2.hov * 0.2), 1);
  if (!on) chamfer(x + 2, y + 2, w - 4, h - 4, 7, A(col, 0.10 + 0.08 * breath), 1);
  cjk(el.label, x + w / 2 + (on ? 7 : 0), y + h / 2 - 9, 15, on ? '#e6ffc2' : '#e8ffc4', 'center');
  if (on) {
    line(x + 16, y + h / 2, x + 20, y + h / 2 + 4, A(Pal.acid, 0.95));
    line(x + 20, y + h / 2 + 4, x + 26, y + h / 2 - 5, A(Pal.acid, 0.95));
  }
  if (s2.pulse >= 0) {
    var p = s2.pulse / 0.42;
    ring(x + w / 2, y + h / 2, Math.round(20 + p * 60), A(col, 0.5 * (1 - p)));
  }
}

/* 对战历史：真实战绩（最近 10 局 + 积分）。
   192×64 里只放三行：标题行 / 战绩条或空状态 / 积分；行高 18，字不压边框。
   第四批：整块可点 → #/records（layout 里 kind 已改为 button），
   未读红点取自 /me/records 的 unread{attack,defense}（一次 seen 之后两边同时归零）。 */
function drawHistory(el) {
  var x = el.x, y = el.y, w = el.w, h = el.h;
  panel(x, y, w, h, { cut: 10, fill: 'rgba(6,10,18,0.82)', border: 'rgba(120,170,210,0.28)' });
  var r = rating();
  var un = unreadCount();
  if (un > 0) {
    var dx = x + 12;
    var on3 = 0.6 + 0.4 * Math.sin(st.t * 0.006);
    R(dx, y + 9, 4, 4, A(Pal.red, 0.75 + 0.25 * on3));
    glow(dx + 2, y + 11, 7, Pal.red, 0.18 + 0.14 * on3);
  }
  var tail = r.wins + 'W / ' + r.losses + 'L';
  Pix.textR(tail, x + w - 12, y + 8, 1, A(Pal.steel, 0.8));
  R(x + 12, y + 20, w - 24, 1, 'rgba(120,170,210,0.14)');
  var recs = (data.records && data.records.records) || [];
  if (!recs.length) {
    /* 空状态：一句话说清现在没有战绩（"打一局才会有"由 快速对战 入口自己表达） */
    cjk('还没有战绩', x + 12, y + 24, 12, A(Pal.steel, 0.55), 'left');
    return;
  }
  var n = Math.min(10, recs.length);
  var cw = Math.min(17, Math.floor((w - 24) / n));
  for (var i = 0; i < n; i++) {
    var rec = recs[recs.length - 1 - i];   /* 最近的在左 */
    var win = rec.result === 'win';
    var dr = rec.result === 'draw';
    var px2 = x + 12 + i * cw;
    var col = win ? Pal.acid : (dr ? Pal.amber : Pal.red);
    R(px2, y + 24, cw - 4, 12, A(col, 0.18));
    R(px2, y + 24, cw - 4, 1, A(col, 0.8));
    if (win) { line(px2 + 3, y + 30, px2 + 5, y + 32, A(Pal.acid, 0.95)); line(px2 + 5, y + 32, px2 + 9, y + 26, A(Pal.acid, 0.95)); }
    else if (dr) { R(px2 + 3, y + 30, 6, 1, A(Pal.amber, 0.9)); }
    else { line(px2 + 4, y + 27, px2 + 8, y + 31, A(Pal.red, 0.8)); line(px2 + 8, y + 27, px2 + 4, y + 31, A(Pal.red, 0.8)); }
  }
}

/* 未读战绩条数：GET /me/records 的 unread{attack,defense}
   （服务端一个游标管两边，POST /me/records/seen 推进后两边一起归零） */
function unreadCount() {
  var u = data.records && data.records.unread;
  if (!u) return 0;
  return DL.num(u.attack, 0) + DL.num(u.defense, 0);
}

/* 段位徽记：五档六边形（绿/蓝/紫/橙/青），越高越华丽。
   绘制实现集中在 ui/tier-badge.js（一个参数化函数），这里只做接入。 */
function drawTierIcon(el) {
  var x = el.x, y = el.y, s = el.w;
  var lv = TierBadge.levelOfKey(tierOf());
  var pulse = 0.5 + 0.5 * Math.sin(st.t * 0.0016);
  TierBadge.draw(ctx, x + s / 2, y + s / 2, s, lv, { scale: S, pulse: pulse });
}
function drawTierName(el) {
  var x = el.x, y = el.y, w = el.w, h = el.h;
  /* 段位名：在 24px 高里居中放（10 号字 ink 高 ≈ 11px），下划线放到字形之下，
     原来那条 y+h-8 的线正好从字腰穿过 → 现在没有穿字的线了。 */
  cjk(TIER_CN[tierOf()], x, y + 3, 11, A(Pal.amber, 0.92), 'left');
  R(x, y + h - 3, Math.min(w - 8, 46), 1, A(Pal.amber, 0.30));
}

function drawUser(el) {
  var x = el.x, y = el.y, w = el.w, h = el.h;
  var nm = nickname();
  var avail = 208;                       /* 头像右侧可用宽度（到中栏标题之前） */
  /* 昵称：行一（36..52）。纯 ASCII 走像素字（原稿观感），中文走描边字；超宽就降字号再截断，
     绝不放任它溢到段位图标/标题栏上。 */
  if (/^[\x20-\x7e]+$/.test(nm)) {
    var sc = 2;
    if (Pix.textW(nm.slice(0, 16), sc) > avail) sc = 1;
    var cut = nm.slice(0, sc === 2 ? 16 : 24);
    Pix.text(cut, x, y + 1, sc, A(Pal.white, 0.95));
  } else {
    var size = 14;
    while (size > 10 && cjkW(nm, size) > avail) size -= 1;
    var shown = nm;
    while (shown.length > 2 && cjkW(shown + '…', size) > avail) shown = shown.slice(0, -1);
    if (shown !== nm) shown += '…';
    cjk(shown, x, y - 2, size, A(Pal.white, 0.95), 'left');
  }
  /* 分隔线固定在第 1 行与第 2 行之间（y+18），不参与文字高度计算 */
  R(x, y + 18, w + 6, 1, A(Pal.cyan, 0.30));
  R(x, y + 18, 46, 1, A(Pal.cyanl, 0.85));
  var on = 0.5 + 0.5 * Math.sin(st.t * 0.005);
  var dx = x + 6;
  disc(dx, y + 25, 2, A(Pal.acid, 0.55 + 0.45 * on));
  glow(dx, y + 25, 8, Pal.acid, 0.10 + 0.12 * on);
}

/* 出战角标：只有出战那份显示。48×18 放 2 个中文 → 9 号字，居中不压框。 */
function drawBadge(el, idx) {
  var on = battleIndex() === idx && battleIndex() >= 0;
  var x = el.x, y = el.y, w = el.w, h = el.h;
  if (on) {
    glow(x + w / 2, y + h / 2, 24, Pal.acid, 0.22);
    poly([[x + 4, y], [x + w - 4, y], [x + w, y + h / 2], [x + w - 4, y + h], [x + 4, y + h], [x, y + h / 2]], A(Pal.acid, 0.22));
    poly([[x + 4, y], [x + w - 4, y], [x + w - 4, y + 1], [x + 4, y + 1]], A(Pal.acid, 0.95));
    poly([[x + 4, y + h - 1], [x + w - 4, y + h - 1], [x + w - 4, y + h], [x + 4, y + h]], A(Pal.acid, 0.5));
    cjk('出战', x + w / 2, y + 2, 9, '#e9ffc0', 'center');
  }
  /* 非出战那份不画占位框：屏幕上的"出战"只属于一份配置，不重复出现 */
}

function drawElement(el) {
  switch (el.key) {
    case '用户头像': drawAvatar(el); break;
    case 'btn_warehouse': drawWarehouse(el); break;
    case 'btn_board': drawBoard(el); break;
    case 'btn_wiki': drawCodex(el); break;
    case 'btn_ai': drawWide(el, 'ai'); break;
    case 'btn_settings': drawWide(el, 'settings'); break;
    case 'btn_tournament': drawWide(el, 'tour'); break;
    case 'btn_quick': drawWide(el, 'quick'); break;
    case 'crest_role': drawCrest(el); break;
    case 'skill_1': drawSkill(el, 0); break;
    case 'skill_2': drawSkill(el, 1); break;
    case 'skill_3': drawSkill(el, 2); break;
    case 'slot_1': drawSlot(el, 0); break;
    case 'slot_2': drawSlot(el, 1); break;
    case 'slot_3': drawSlot(el, 2); break;
    case 'battle': drawActivate(el); break;
    case '对战历史': drawHistory(el); break;
    case '段位图标': drawTierIcon(el); break;
    case '段位名': drawTierName(el); break;
    case '用户名': drawUser(el); break;
    case 'battle_badge_1': drawBadge(el, 0); break;
    case 'battle_badge_2': drawBadge(el, 1); break;
    case 'battle_badge_3': drawBadge(el, 2); break;
  }
}

function drawRipple(dt) {
  if (!st.miss) return;
  st.miss.t += dt;
  var p = st.miss.t / 420;
  if (p >= 1) { st.miss = null; return; }
  for (var k = 0; k < 3; k++) {
    ring(st.miss.x, st.miss.y, Math.round(6 + p * (54 + k * 16)), A(st.miss.col, 0.35 * (1 - p) * (1 - k * 0.25)));
  }
}

function drawOverlay() {
  if (data.ready) return;
  R(0, 0, W, H, 'rgba(3,5,10,0.55)');
  if (data.err) {
    Pix.textC('CONNECT FAILED', 640, 340, 2, A(Pal.red, 0.85));
    Pix.textC(String(data.err).slice(0, 64).toUpperCase(), 640, 366, 1, A(Pal.steel, 0.7));
  } else {
    Pix.textC('SYNCING', 640, 348, 2, A(Pal.cyan, 0.7));
    for (var i = 0; i < 3; i++) {
      var on = (Math.floor(st.t / 220) % 3) === i;
      R(600 + i * 14, 372, 8, 3, A(Pal.cyan, on ? 0.9 : 0.2));
    }
  }
}

/* ---------------------------------------------------------------- 命中 */
function canvasPt(ev) {
  var r = cv.getBoundingClientRect();
  return { x: (ev.clientX - r.left) / r.width * W, y: (ev.clientY - r.top) / r.height * H };
}
function hitTest(pt) {
  for (var i = ELEMS.length - 1; i >= 0; i--) {
    var el = ELEMS[i];
    if (el.kind !== 'button') continue;
    if (el.hit === 'path') {
      if (P.inPoly(pt, absPts(el))) return el;
    } else if (el.hit === 'alpha') {
      if (P.inPoly(pt, P.chamferPts(el.x, el.y, el.w, el.h, el.cut))) return el;
    } else if (pt.x >= el.x && pt.x <= el.x + el.w && pt.y >= el.y && pt.y <= el.y + el.h) {
      return el;
    }
  }
  return null;
}

/* --------------------------------------------------------------- 动作 */
function fire(el) {
  if (uiLocked()) return;        /* 业务锁：层开着时任何 action 都不触发（不依赖事件顺序） */
  el.pulse = 0;
  var cx = el.x + el.w / 2, cy = el.y + el.h / 2;
  var col = el.key === 'btn_quick' ? Pal.acid : (el.key === 'btn_board' ? Pal.mag : Pal.cyan);
  ripple(cx, cy, col);
  switch (el.action) {
    case 'goto-profile': DL.Router.go('profile'); break;
    case 'goto-settings': DL.Router.go('settings'); break;
    case 'goto-leaderboard': DL.Router.go('leaderboard'); break;
    case 'goto-records': DL.Router.go('records'); break;
    case 'goto-tournament': DL.Router.go('tournament'); break;
    case 'goto-quick': DL.Router.go('quick'); break;
    case 'warehouse-open': openWarehouse(); break;
    case 'wiki-open': if (window.Wiki && Wiki.open) Wiki.open(); break;
    case 'goto-ai-editor': DL.Router.go('ai'); break;
    /* 角色 / 技能点击 = 主界面原地展开环绕插槽层（不是弹窗），见 ui/slots.js。
       没装角色/技能时也**照常展开**：中间就是那个"＋"模板槽，点它选模板装上
       （旧逻辑"没装就点不动"会让新号永远装不上）。 */
    case 'config-open':
      if (window.Slots && Slots.openFor) Slots.openFor(el.key);
      break;
    case 'config-select': selectSlot(parseInt(el.label, 10) - 1); break;
    case 'config-activate': activateSlot(); break;
    default: break;
  }
  logLine(el.action);
}

function openWarehouse() {
  var counts = {};
  var r = [];
  DL.fetchWarehouse({ silent: true }).then(function (res) {
    if (!res.ok) return;
    counts = res.data.counts || {};
    var total = Object.keys(counts).reduce(function (a, k) { return a + (counts[k] || 0); }, 0);
    var card = document.querySelector('#modal-root .modal-sub');
    if (card) card.textContent = total + ' 件';
  });
  DL.openModal({
    id: 'modal_warehouse',
    title: '仓库',
    sub: '…',
    width: 1080,
    height: 560,
    onClose: function () { Warehouse.unmount(); },
    build: function (body) {
      Warehouse.mount(body, { embedded: true, onChanged: function () { DL.invalidate(['warehouse', 'me', 'configs']); load(true); } });
    }
  });
}

/* 切换"显示"的配置：POST /api/v1/me/configs/:slotId/select → {viewedSlot} */
function selectSlot(idx) {
  if (idx < 0 || idx > 2) return;
  var sid = slotIdAt(idx);
  if (sid === data.viewed) return;
  DL.post('/api/v1/me/configs/' + encodeURIComponent(sid) + '/select', {}, { silent: true }).then(function (r) {
    if (!r.ok) { DL.toast('切换失败', 'err'); return; }
    data.viewed = (r.data && r.data.viewedSlot) || sid;
    DL.Session.setViewedSlot(data.viewed);
    if (data.me) data.me.viewedSlotId = data.viewed;
    DL.invalidate('me');
    DL.bus.emit('configs:changed');
  });
}

/* 设为出战：POST /api/v1/me/configs/:slotId/activate（服务端完整性校验，失败只给一句自解释的报错） */
function activateSlot() {
  var vi = viewedIndex();
  var sid = slotIdAt(vi);
  if (sid === data.battle) return;
  DL.post('/api/v1/me/configs/' + encodeURIComponent(sid) + '/activate', {}, { silent: true }).then(function (r) {
    if (!r.ok) { DL.toast('配置不完整，无法设为出战', 'err', 4200); return; }
    data.battle = (r.data && r.data.activeSlotId) || sid;
    if (data.me) data.me.battleSlot = data.battle;
    DL.invalidate(['me', 'configs']);
    DL.toast('已设为出战', 'ok');
    load(true);
    DL.bus.emit('config:activate', data.battle);
    DL.bus.emit('configs:changed');
  });
}

/* ---------------------------------------------------------------- 输入 */
/* 环绕插槽层（ui/slots.js）是画在同一张 canvas 上的：它比背景按钮优先吃指针。
   分层规则（一次点击只做一件事）：
     1) 槽旁候选弹窗（DOM，slots.js 自己管）→ 点画布任意处先收起它
     2) 环绕层：点卡片 = 开该槽的候选弹窗；点中心模板槽 = 换模板；点空白 = 收起
     3) 都没有 → 主界面按钮 */
function ringOn() { return !!(window.Slots && Slots.active && Slots.active()); }
function popOn() { return !!(window.Slots && Slots.popupOpen && Slots.popupOpen()); }
/* 共享业务锁（2026-11-17）：装配/环绕层或槽旁弹层开着、以及刚关掉的 350ms 静默期内，
   本文件的四个指针处理**开头就 return** —— 不更新 hover、不做 hitTest、不触发任何 action。
   这条不依赖事件顺序（遮罩 DOM 是另一道闸门），是最可靠的一道：
   旧版只有 document 捕获守卫，而它只在"槽旁弹层开着"时才吃事件；
   环绕层是画在 canvas 上的，DOM 里没有它 → 守卫放行 → canvas 照常命中「排行」。 */
function uiLocked() {
  var S = window.Slots;
  if (!S) return false;
  if (S.locked) return S.locked();
  return !!((S.isOpen && S.isOpen()) || (S.active && S.active()) || (S.popupOpen && S.popupOpen()));
}
function wireInput() {
  cv.addEventListener('pointermove', function (ev) {
    if (uiLocked()) { st.hover = null; return; }
    var pt = canvasPt(ev);
    if (ringOn() && Slots.pointer(pt)) {
      st.hover = null;
      cv.style.cursor = 'pointer';
      return;
    }
    var hit = hitTest(pt);
    st.hover = hit ? hit.id : null;
    cv.style.cursor = hit ? 'pointer' : 'default';
  });
  cv.addEventListener('pointerdown', function (ev) {
    if (uiLocked()) { st.hover = null; st.down = null; return; }
    var pt = canvasPt(ev);
    if (ringOn() && Slots.pointerDown(pt)) { st.down = null; return; }
    var hit = hitTest(pt);
    st.down = hit ? hit.id : null;
    if (hit) { hit.held = true; hit.relT = 2; hit.flash = 1; }
  });
  cv.addEventListener('pointerup', function (ev) {
    if (uiLocked()) { st.hover = null; st.down = null; return; }
    var pt = canvasPt(ev);
    if (ringOn()) {
      if (Slots.pointerUp(pt)) {
        if (st.down) { var d0 = byId[st.down]; if (d0) { d0.held = false; d0.relT = 0; } }
        st.down = null;
        return;
      }
      /* 点空白 → 收起环绕层，不触发下面的按钮（一次点击只做一件事） */
      if (!hitTest(pt)) {
        if (st.down) { var d1 = byId[st.down]; if (d1) { d1.held = false; d1.relT = 0; } }
        st.down = null;
        Slots.closeRing();
        return;
      }
    }
    var hit = hitTest(pt);
    if (st.down) {
      var el = byId[st.down];
      if (el) { el.held = false; el.relT = 0; }
      if (el && hit && hit.id === st.down) fire(el);
    }
    st.down = null;
  });
  cv.addEventListener('pointerleave', function () {
    st.hover = null;
    if (ringOn()) Slots.pointer({ x: -1, y: -1 });
  });
  window.addEventListener('pointerup', function () {
    if (st.down) {
      var el = byId[st.down];
      if (el) { el.held = false; el.relT = 0; }
      st.down = null;
    }
    if (uiLocked()) st.hover = null;
  });
  /* 1/2/3 直接切显示配置：快捷键，不是引导。
     ESC 用**捕获阶段**，一次 ESC 只关一层：槽旁弹窗 → DL 弹窗 → 环绕层。 */
  function onKey(ev) {
    if (!st.mounted) return;
    var target = ev.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    if (ev.key === 'Escape') {
      if (popOn()) { ev.preventDefault(); ev.stopPropagation(); Slots.closePopup(); return; }
      if (document.querySelector('#modal-root .modal')) return;   /* 交给 DL 的 document 监听 */
      if (ringOn()) { ev.preventDefault(); ev.stopPropagation(); Slots.closeRing(); }
      return;
    }
    if (ev.key === '1' || ev.key === '2' || ev.key === '3') {
      if (popOn()) return;
      var idx = parseInt(ev.key, 10) - 1;
      selectSlot(idx);
      var el = byId['slot_' + (idx + 1)];
      if (el) ripple(el.x + 24, el.y + 24, Pal.amber);
    }
  }
  window.addEventListener('keydown', onKey, true);
}

/* --------------------------------------------------------------- 数据 */
function applyMe(me) {
  data.me = me;
  var slots = (me && me.slots) || [];
  data.slots = slots.map(function (s) { return { slotId: s.slotId, name: s.name }; });
  data.battle = (me && me.battleSlot) || '';
  var viewed = (me && me.viewedSlotId) || DL.Session.viewedSlot() || '';
  data.viewed = viewed || (slots[0] && slots[0].slotId) || 'slot1';
  if (data.viewed) DL.Session.setViewedSlot(data.viewed);
}
function applyConfigs(cfg) {
  data.configs = cfg;
  if (!data.slots.length && cfg && cfg.slots) {
    data.slots = cfg.slots.map(function (s) { return { slotId: s.slotId, name: s.name }; });
  }
  if (cfg && cfg.activeSlotId && !data.battle) data.battle = cfg.activeSlotId;
}

/* ---------------------------------------------- 新号首次进主界面：自动开一次百科
   用户口径（2026-11-22）：新注册的用户第一次进游戏时自动打开百科一次。
   判定：/me 的战绩 wins + losses + draws === 0（一场没打过）且 localStorage 没有 dl.wiki.seen。
   补充（同一个"一场没打过"的判定）：排位批次只写段位与战绩明细，不改 rating.wins/losses 计数，
   所以再叠一道 progress.batchesPlayed === 0 —— 刷过排位批次的号不算新号。
   打开后立刻写 dl.wiki.seen = '1' —— 同一账号（同一浏览器）之后不再弹。
   文案与弹窗都走正常百科，不加任何"请阅读 / 新手引导"式提示。 */
var WIKI_SEEN_KEY = 'dl.wiki.seen';
var wikiFirstDone = false;                     /* 本次页面生命周期只判定一次 */
function maybeAutoWiki(me) {
  if (wikiFirstDone) return;
  var r = me && me.rating;
  if (!r) return;
  var played = (r.wins || 0) + (r.losses || 0) + (r.draws || 0);
  var batches = (me.progress && me.progress.batchesPlayed) || 0;
  if (played !== 0 || batches !== 0) { wikiFirstDone = true; return; }
  var seen = '';
  try { seen = localStorage.getItem(WIKI_SEEN_KEY) || ''; } catch (e) { seen = ''; }
  if (seen === '1') { wikiFirstDone = true; return; }
  wikiFirstDone = true;
  /* 等主界面这一帧画完再开（否则弹窗会压在还没挂好的主页面上） */
  setTimeout(function () {
    if (!(window.Wiki && Wiki.open)) return;
    try { Wiki.open(); } catch (e) { return; }
    try { localStorage.setItem(WIKI_SEEN_KEY, '1'); } catch (e2) { /* 隐私模式：本次会话不再弹即可 */ }
  }, 0);
}
function load(force) {
  data.err = '';
  return Promise.all([
    DL.fetchMe({ force: !!force, silent: true }),
    DL.fetchConfigs({ force: !!force, silent: true }),
    /* since=0：不带 since 时服务端会用**未读游标**当起点（server/account.js records()），
       在战绩页读过一次之后这里就会返回空数组 → 战绩卡会误显示"还没有战绩"。
       游标只管未读红点（unread），不该管"最近 10 局"这份展示数据。 */
    DL.get('/api/v1/me/records?limit=10&since=0', { silent: true }),
    /* 仓库：主界面要显示"真实装配"——插件名/品质/点数都在这里，配置里只有 uid。
       同一份缓存 slots.js 也在用（DL.fetchWarehouse 是 memo）。 */
    DL.fetchWarehouse({ force: !!force, silent: true })
  ]).then(function (rs) {
    var meR = rs[0], cfgR = rs[1], recR = rs[2], whR = rs[3];
    if (!meR.ok) {
      data.err = meR.error ? (meR.error.code + ' ' + (meR.error.message || '')) : ('HTTP ' + meR.status);
      data.ready = false;
      return;
    }
    applyMe(meR.data);
    if (cfgR.ok) applyConfigs(cfgR.data);
    if (recR.ok) data.records = recR.data;
    if (whR && whR.ok) data.wh = whR.data;
    data.ready = true;
    DL.bus.emit('me', data.me);
    maybeAutoWiki(data.me);              /* 新号（0 场）首次进主界面 → 自动开百科一次 */
  });
}

/* ------------------------------------------------------------ 图标贴图缓存 */
/* IconKit.paint 内部 setTransform(单位阵) → 只能画在原点；所以先烤到离屏小图，
   再按设备像素 1:1 贴到画布（约 12fps 重烤一次：动画在，CPU 不烧）。
   环绕插槽卡片（slots.js）也走这里 → 全屏只有一套图标烘焙。 */
var tiles = {}, tilePaintT = -1;
function iconTile(item, px) {
  if (!item || !IK || !IK.describe) return null;
  var dev = Math.max(8, Math.round(px * S));
  var key = String(item.uid || item.id || item.name || '?') + '|' + dev;
  var e = tiles[key];
  if (!e) {
    var c2 = document.createElement('canvas');
    c2.width = dev; c2.height = dev;
    e = { c: c2, g: c2.getContext('2d'), px: dev, desc: IK.describe(item) };
    tiles[key] = e;
  }
  return e;
}
function paintIkTiles(tSec) {
  if (tilePaintT >= 0 && tSec - tilePaintT < 0.08) return;
  tilePaintT = tSec;
  for (var k in tiles) {
    var e = tiles[k];
    try { IK.paint(e.g, e.px, e.px, e.desc, tSec); } catch (err) { /* 单张失败不影响其它 */ }
  }
}
/* 按下瞬间整块亮一下（统一手感：不逐个元素写闪白） */
function flashOver(el) {
  var f = el.flash;
  if (!(f > 0)) return;
  var a = 0.16 * f * f;
  var col = 'rgba(196,240,255,' + a.toFixed(3) + ')';
  var dx = el.hit === 'path' ? 0 : 0;
  ctx.globalCompositeOperation = 'lighter';
  if (el.hit === 'path') poly(absPts(el).map(function (p) { return [p[0], p[1] + dx]; }), col);
  else poly(P.chamferPts(el.x, el.y, el.w, el.h, el.cut || 8), col);
  ctx.globalCompositeOperation = 'source-over';
}

/* ------------------------------------------------------- 过渡：页面 / 弹窗 */
/* core.js 的挂载与卸载是同步的（不在本次可改文件里），于是这里用 MutationObserver
   给"被移除的那一帧"拍一张替身（ghost）：
     · DL.modal 被移除 → 替身 130ms 淡出收缩（退出动画），遮罩同帧渐变
     · 页面（.page）被移除 → 替身 120ms 淡出，新页由 batch2.css 的 pageIn 淡入
   替身不吃指针、结束即销毁。 */
var ghosting = {};
function cloneCanvasPixels(src, dst) {
  var sa = src.querySelectorAll ? src.querySelectorAll('canvas') : [];
  var da = dst.querySelectorAll ? dst.querySelectorAll('canvas') : [];
  for (var i = 0; i < sa.length && i < da.length; i++) {
    try {
      da[i].width = sa[i].width; da[i].height = sa[i].height;
      da[i].getContext('2d').drawImage(sa[i], 0, 0);
    } catch (e) { /* 跨域/尺寸异常：clone 的空白画布也能接受 */ }
  }
}
function ghostOf(node, ms) {
  var key = node.className || 'ghost';
  var host = document.getElementById('stage');
  if (!host || ghosting[key]) return;
  ghosting[key] = 1;
  var g = document.createElement('div');
  g.className = 'dl-ghost';
  var copy = node.cloneNode(true);
  cloneCanvasPixels(node, copy);
  copy.style.animation = 'none';
  g.appendChild(copy);
  host.appendChild(g);
  setTimeout(function () {
    if (g.parentNode) g.parentNode.removeChild(g);
    delete ghosting[key];
  }, ms + 30);
}
function installTransitions() {
  var stage = document.getElementById('stage');
  if (!stage || stage.dataset.ghost === '1') return;
  stage.dataset.ghost = '1';
  var mo = new MutationObserver(function (muts) {
    muts.forEach(function (m) {
      Array.prototype.forEach.call(m.removedNodes, function (n) {
        if (!n || n.nodeType !== 1 || !n.classList) return;
        if (n.classList.contains('modal')) ghostOf(n, 130);
        else if (n.classList.contains('page')) ghostOf(n, 120);
      });
    });
  });
  mo.observe(stage, { childList: true, subtree: true });
}

/* ---------------------------------------------------------------- 循环 */
function frame(now) {
  st.raf = requestAnimationFrame(frame);
  var dt = st.last ? now - st.last : 16;
  st.last = now;
  if (dt > 60) dt = 60;
  if (dt < 0) dt = 0;
  if (!st.mounted) return;
  st.t += dt;
  NAME_SITES.length = 0;        /* 本帧名字落笔记录清空：整帧画完后就是这一帧的全部名字 */

  /* 业务锁（第三道）：装配/环绕层开着、或刚关掉的静默期内，主界面按钮不保持
     hover / 按下态 —— 用户实测的那张"排行被粉色高亮"的截图就出在这里：
     环绕层是画在 canvas 上的，旧逻辑指针照常进来给 st.hover 赋值。 */
  if (uiLocked()) {
    st.hover = null;
    if (st.down) {
      var dLock = byId[st.down];
      if (dLock) { dLock.held = false; dLock.relT = 0; }
      st.down = null;
    }
  }

  ELEMS.forEach(function (el) {
    if (el.kind !== 'button') return;
    var want = (st.hover === el.id) ? 1 : 0;
    el.hov += (want - el.hov) * Math.min(1, dt * 0.012);
    if (!el.held && el.relT < 2) el.relT += dt / 1000;
    if (el.flash > 0) el.flash = Math.max(0, el.flash - dt / 130);
    if (el.pulse >= 0) {
      el.pulse += dt / 1000;
      if (el.pulse > 0.42) el.pulse = -1;
    }
  });
  var crest = byId['crest_role'];
  /* 中心角色：进 / 出大六边形各"加速转一下"（约 0.78s，二次缓出回到常态转速）。
     纯视觉：只影响 st.spin 的角速度，不碰任何数据。 */
  var crestOn = !!(crest && crest.hov > 0.5);
  if (crestOn !== st.spinOn) {
    st.spinOn = crestOn;
    st.kick = 0;                        /* 进入一次、移开一次，各转一下 */
  }
  var boost = 0;
  if (st.kick >= 0) {
    st.kick += dt;
    if (st.kick >= SPIN_KICK_MS) st.kick = -1;
    else { var kp = 1 - st.kick / SPIN_KICK_MS; boost = SPIN_KICK_GAIN * kp * kp; }
  }
  /* 自转角速度取 loadout bodyPose 的原值：0.0013 rad/ms（hover 时另加同样比例的加速） */
  st.spin += dt * (0.0013 + (crest ? crest.hov : 0) * 0.0009) * (1 + boost);

  ctx = bctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  /* 清屏**必须绕过 PXD**（2026-11-22 主界面"巨大青色半圆"根因之一）：
     PXD 是**进程级单例**（一个 ctx + 一个 scale），别的页面会把它临时指到自己的画布上
     （ui/wiki-demos.js 的 withCtx / 演示循环、ui/skillart.js 的 use）。只要有一条异常路径
     没还回来，R() 就画到别人的小画布上去了；此时本画布只剩 ctx 自己这几笔，而烘焙背景
     在地平线以下（设计 y=500 之下）是**半透明/空的** → 那圈青色 halo 每帧被叠一次，
     1~2s 后饱和成"巨大的青色半圆"盖住中央。ctx 直写 fillRect 保证每帧整块清干净，
     与 PXD 的 ctx/scale 处于什么状态无关。 */
  ctx.globalAlpha = 1;
  if ('filter' in ctx) ctx.filter = 'none';
  ctx.fillStyle = Pal.ink;
  ctx.fillRect(0, 0, DW, DH);
  drawBackdrop();
  paintIkTiles(st.t / 1000);
  ctx.save();
  ELEMS.forEach(function (el) {
    drawElement(el);
    if (el.kind === 'button' && el.hov > 0.02) {
      var hc = el.key === 'btn_quick' ? Pal.acid : (el.x >= 640 ? Pal.magl : Pal.cyanl);
      if (el.hit === 'path') {
        P.polyStroke(absPts(el), A(hc, 0.75 * el.hov), 1);
        P.polyStroke(P.offsetPts(absPts(el), 1), A(hc, 0.22 * el.hov), 1);
      } else {
        chamfer(el.x - 1, el.y - 1, el.w + 2, el.h + 2, 10, A(hc, 0.22 * el.hov), 1);
      }
    }
    flashOver(el);
  });
  /* 环绕插槽（ui/slots.js）：主界面**原地展开**——先压暗一档（其它 22 个元素仍在，
     只是降对比），再把中心本体按原对比重画一遍，最后贴环绕卡片。
     Slots 在展开/收起动画期间仍然算"开着"，所以这层压暗不会闪。 */
  if (ringOn()) {
    R(0, 0, W, H, 'rgba(3,5,10,0.58)');
    var ck = Slots.centerKey ? Slots.centerKey() : '';
    var cel = ck ? byId[ck] : null;
    if (cel) drawElement(cel);
    Slots.drawCards(ctx, S, st.t);
  }
  drawRipple(dt);
  drawOverlay();
  ctx.restore();

  ctx = mctx;
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(bcv, 0, 0);
  /* 扫描线 + 暗角：与 battle.html postFx 同参数，但周期按设备像素取整
     （3 设计像素 ≠ 4.5 设备像素，不吸附就会出现一粗一细的摩尔纹）。 */
  var vw3 = Math.max(2, Math.round(3 * S)), vh2 = Math.max(2, Math.round(2 * S));
  mctx.fillStyle = 'rgba(0,0,0,0.19)';
  for (var y = 0; y < DH; y += vw3) mctx.fillRect(0, y, DW, 1);
  for (var i = 0; i < 46; i++) {
    var a = 0.030 * Math.pow(1 - i / 46, 2);
    mctx.fillStyle = 'rgba(2,2,8,' + a.toFixed(3) + ')';
    mctx.fillRect(i * vw3, 0, vw3, DH);
    mctx.fillRect(DW - i * vw3 - vw3, 0, vw3, DH);
    mctx.fillRect(0, i * vh2, DW, vh2);
    mctx.fillRect(0, DH - i * vh2 - vh2, DW, vh2);
  }
  for (var j = 0; j < 46; j++) {
    R(Math.random() * (W - 1), Math.random() * (H - 1), 1, 1, 'rgba(190,225,255,0.045)');
  }
}

/* ---------------------------------------------------------------- 挂载 */
/* 画布 backing 按设备像素开：1920×1080 下 S=1.5 → 1920×1080 的 backing，
   CSS 仍是 1280×720（由 #stage 的 scale 放大 1.5）→ 一比一落在屏幕上，不重采样。 */
function applyScale() {
  var s = DL.uiScale ? DL.uiScale() : 1;
  S = s;
  DW = Math.max(1, Math.round(W * S));
  DH = Math.max(1, Math.round(H * S));
  if (cv) { cv.width = DW; cv.height = DH; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
  if (bcv) { bcv.width = DW; bcv.height = DH; }
  if (mctx) mctx.imageSmoothingEnabled = false;
  if (bctx) bctx.imageSmoothingEnabled = false;
  ctx = bctx;
  P.use(bctx); Pix.use(bctx); IK.use(bctx);
  P.setScale(S); Pix.setScale(S);
  _skillTxt = {};                /* 字形位图按 S 重烤 → 技能卡文字排版（宽度/落点）重算 */
  buildBg(S);
}

function build() {
  layer = document.createElement('div');
  layer.className = 'layer';
  layer.dataset.persist = '1';
  cv = document.createElement('canvas');
  layer.appendChild(cv);
  mctx = cv.getContext('2d', { alpha: false });
  bcv = document.createElement('canvas');
  bctx = bcv.getContext('2d', { alpha: false });
  prepare();
  applyScale();
  /* 五维配色：从 palette.css 的 --stat-* 读一次（canvas 用同一个色，不再各自写死） */
  readStatCols();
  if (window.DL) { DL.statColor = statCol; DL.statCol = statCol; }
  wireInput();
  installTransitions();
  /* 窗口尺寸/缩放变化 → 重新开 backing（背景一起重烤），不需要刷新页面 */
  DL.bus.on('stage', function () { if (cv) applyScale(); });
  /* 配置页/装配弹窗改了配置 → 主界面跟着换（同一套服务端状态） */
  DL.bus.on('configs:changed', function () { if (st.mounted) load(true); });
}

/* 进入主界面的**硬复位**（2026-11-22「间歇性画布错乱」修法之一）
   ------------------------------------------------------------------
   PXD / Pix / IconKit 都是进程内单例（各一个 ctx + 一个 scale），ui/wiki-demos.js 的
   withCtx / 演示循环、ui/skillart.js 的 use() 会把它们临时指到自己的画布上。只要有一条
   异常路径没还回来，重新进入主界面时**整幅画面都会画到别人的画布上**，主画布只剩烘焙背景，
   那圈青色 halo 就裸露在中央（用户实拍的那张"巨大青色半圆"）。
   这里在每次 mount 时把三件事一起复原：
     ① 尺度/backing/背景：applyScale() 本来只在首次 build() 与 'stage' 事件里跑，
        重新进入时**从来不会跑** → 缩放和画布尺寸可能停在旧值；
     ② 画布状态：globalAlpha / globalCompositeOperation / filter / transform 硬复位；
     ③ 手感态：hover / press / flash / pulse / 自转 / 涟漪 —— 离开时按住的元素不会带回来。 */
function resetPaint() {
  applyScale();
  [bctx, mctx].forEach(function (g) {
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    if ('filter' in g) g.filter = 'none';
  });
  ctx = bctx;
  P.use(bctx); Pix.use(bctx);
  if (IK && IK.use) IK.use(bctx);
  P.setScale(S); Pix.setScale(S);
}
function resetFeel() {
  st.hover = null; st.down = null;
  st.spin = 0; st.spinOn = false; st.kick = -1;
  st.miss = null; st.note = null; st.lastMiss = -1e9;
  st.t = 0;                       /* 动画时钟从头走：半径/相位类算式不会继承离开前的值 */
  tilePaintT = -1;                /* 图标贴图立刻重烤一帧 */
  NAME_SITES.length = 0;
  for (var i = 0; i < ELEMS.length; i++) {
    var el = ELEMS[i];
    el.hov = 0; el.held = false; el.relT = 2; el.flash = 0; el.pulse = -1;
  }
}

function mount(hostEl) {
  if (!layer) build();
  if (layer.parentNode !== hostEl) hostEl.appendChild(layer);
  layer.style.display = '';
  st.mounted = true;
  st.last = 0;
  resetPaint();
  resetFeel();
  if (!st.raf) st.raf = requestAnimationFrame(frame);
  load(false);
}
/* 离开主界面：只停渲染、藏起常驻层（画布与背景不销毁，回来零成本） */
function unmount() {
  st.mounted = false;
  st.hover = null;
  st.down = null;
  if (window.Slots && Slots.closeRing) Slots.closeRing();
  if (window.Slots && Slots.closePopup) Slots.closePopup(true);
  if (layer) layer.style.display = 'none';
}

/* 验收用只读快照：五维条的走向（证平行 + 证在内侧）、中心模型半径/形状/外包络、
   叠加层、技能卡文字排版（证斜排 + 完整可见） */
function roleDebug() {
  var cfg = viewedConfig();
  var role = cfg && cfg.loadout ? cfg.loadout.role : null;
  var cen = null;
  try { cen = P.polyCentroid(absPts(byId['skill_1'])); } catch (e) { cen = null; }
  return {
    ready: !!data.ready,
    spin: st.spin, kick: st.kick, spinOn: st.spinOn,
    shape: role ? roleShapeOf(role.templateId) : null,
    name: role ? role.name : null,
    /* 模型：等比放大系数 + 本体半径 + 外包络（含公转方块）→ 与五维条内沿比较 */
    model: {
      lo: LO, box: BOX, lim: LIM, r: Math.round(BODY_R * 10) / 10,
      extent: Math.round((BOX * 1.045 + 9 + 2.5) * LO),
      shape: MB.shape, rx: Math.round(MB.rx * 100) / 100, ry: Math.round(MB.ry * 100) / 100,
      rot: Math.round(MB.rot * 1000) / 1000
    },
    modelR: BODY_R,
    /* 五维配色（取自 palette.css 的 --stat-*，验收时直接读这里比对） */
    statColors: (function () {
      var o = {};
      for (var k in STAT_VAR) o[k] = statCol(k);
      return o;
    })(),
    /* 模型缩放：LO / 上一轮 2.86 = 0.75 时为"改到现在的 75%" */
    modelScale: Math.round(MODEL_K * 1000) / 1000,
    /* 五维条：inward>0 表示向心偏移（画在框内）；distCen = 条中心线到六边形中心的距离 */
    barIn: STAT_IN,
    bars: BAR_DEBUG.map(function (b) {
      return { key: b.key, v: b.v, x: b.x, y: b.y, ux: b.ux, uy: b.uy, nx: b.nx, ny: b.ny, len: b.len,
               inward: b.inward,
               distCen: Math.round(Math.hypot(b.x - b.cen[0], b.y - b.cen[1]) * 100) / 100,
               midDist: Math.round(Math.hypot(b.mid[0] - b.cen[0], b.mid[1] - b.cen[1]) * 100) / 100 };
    }),
    /* 技能卡：固定文本 + 主轴角 + 字号 + 落点（证明跟着多边形主轴斜排、且在形状内） */
    skillTxt: ['skill_1', 'skill_2', 'skill_3'].map(function (id) {
      var el = byId[id];
      if (!el) return null;
      var g = skillTxtLayout(el);
      return g ? { id: id, txt: g.txt, angDeg: g.angDeg, size: g.size,
                   cx: Math.round(g.cx * 10) / 10, cy: Math.round(g.cy * 10) / 10,
                   w: Math.round(g.w * 10) / 10, h: g.h } : null;
    }),
    plugs: installedPlugins(role).map(function (p) {
      var pl = p.plugin || {};
      return {
        name: pl.name || '',
        affix: (pl.affixes && pl.affixes[0] && pl.affixes[0].id) || '',
        cost: pl.pointCost || 0,
        slot: (p.slot && p.slot.type) || ''
      };
    }),
    /* ---- 本轮三条改动的只读快照（验收直接比对数字） ---- */
    /* 1) 顶部标题：文本 + 落点 + 字号（字高 == 7*4 = 28，比正文 18 大） */
    title: (function () { var t = TITLE_DEBUG; return { text: t.text, x: t.x, y: t.y, w: t.w, h: t.h, size: t.size, color: t.color }; })(),
    /* 2) 四个宽按钮的英文副标题：文本 + 落点（空串 = 没画） + 像素倍率/字高（改前 2×/14px） */
    subs: (function () {
      var o = {};
      ['btn_ai', 'btn_settings', 'btn_tournament', 'btn_quick'].forEach(function (id) {
        o[id] = { key: id, text: SUB_DEBUG[id] || '', pos: SUB_DEBUG[id + '@pos'] || null,
                  sz: SUB_DEBUG[id + '@sz'] || null };
      });
      return o;
    })(),
    /* 3) 装配名字：每个方框画出来的名字（text=='' 即空槽没写任何字） */
    names: (function () {
      var o = {};
      for (var k in NAME_DEBUG) {
        if (k.indexOf('@') >= 0) continue;
        var v = NAME_DEBUG[k];
        o[k] = { text: v.text || '', x: v.x, y: v.y, w: v.w, h: v.h, empty: !!v.empty };
      }
      return o;
    })(),
    /* 3b) 名字落笔点（**整帧**，含已删除的六边形侧边竖排名）：
       数「角色名」在画布上到底落了几笔 —— 1 笔 = 不重复；vertical:true = 竖排（已不该出现） */
    nameSites: NAME_SITES.slice(),
    roleNameDraws: (function () {
      var rl = cfg && cfg.loadout ? cfg.loadout.role : null;
      var rn = rl ? rl.name : null;
      if (!rn) return [];
      return NAME_SITES.filter(function (s) { return s.text === rn; }).map(function (s) {
        return { site: s.site, x: s.x, y: s.y, w: s.w, size: s.size, vertical: !!s.vertical };
      });
    })(),
    /* 名字计数用：装配区四个方框（角色 + 3 技能）里的物品 / 插件 */
    assembled: (function () {
      var ld = (cfg && cfg.loadout) || {};
      var rl = ld.role || null;
      var sks = ld.skills || [];
      var out = {
        role: rl ? { name: rl.name || '' } : null,
        skills: sks.map(function (s, i) {
          return s ? { idx: i, name: s.name || '', plugins: skillPlugins(s).map(function (p) { return p.name; }) } : null;
        }),
        rolePlugins: rl ? installedPlugins(rl).map(function (p) { return (p.plugin && p.plugin.name) || ''; }) : []
      };
      out.itemCount = (rl ? 1 : 0) + sks.filter(Boolean).length;
      out.pluginCount = sks.reduce(function (a, s) { return a + (s ? skillPlugins(s).length : 0); }, 0);
      return out;
    })()
  };
}

/* 对外：slots.js 复用同一套图标烘焙 / 仓库查找 / 形状判定（不重复实现） */
window.Hub = {
  mount: mount, unmount: unmount, data: data,
  reload: function () { return load(true); },
  icon: iconTile,
  whItem: whItem,
  installedPlugins: installedPlugins,
  roleShapeOf: roleShapeOf,
  statColor: statCol,
  statMax: STAT_MAX,                 /* 五维条满格基准：仓库详情/以后任何页面的条都取这里 */
  debug: roleDebug,
  fx: FX,
  /* ---- 验收/调试用（只读）：给真实鼠标测试算屏幕坐标、读输入态 ---- */
  canvas: function () { return cv; },
  canvasPt: canvasPt,                /* 与内部同一套换算：clientX/Y → 1280×720 设计坐标 */
  input: function () { return { hover: st.hover, down: st.down, locked: uiLocked() }; },
  /* 每个按钮的设计坐标中心（测试里再乘 stage 缩放） */
  elems: function () {
    return ELEMS.map(function (e) {
      return { id: e.id, key: e.key, action: e.action, kind: e.kind,
               cx: e.x + e.w / 2, cy: e.y + e.h / 2,
               x: e.x, y: e.y, w: e.w, h: e.h, hov: Math.round(e.hov * 1000) / 1000,
               pp: e.pp ? e.pp.map(function (p) { return [e.x + p[0], e.y + p[1]]; }) : null };
    });
  }
};
return window.Hub;
})();
