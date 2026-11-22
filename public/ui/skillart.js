/* =====================================================================
   ui/skillart.js —— 百科「技能演示」用的战斗美术（**自动生成，勿手改**）
   ---------------------------------------------------------------------
   生成器：scripts/build-skillart.cjs（读 public/battle.html 取当前实装）
   本文件除最上面的「前置换算层」外，其余函数都是**逐字**从 public/battle.html
   切出来的（按函数名做括号匹配）。改了 battle.html 的美术就重跑生成器。
   抽取清单 + 行号见文件末尾的 SKILLART_MANIFEST 与
   F:/Game/dny/_review/wiki/demos/skillart-manifest.json

   前置换算层做四件事（不碰任何画法）：
     ① 场景常数（W/H/GY/CY0/CELLS/GRID_PX/CELL_W/SC，与 battle.html 同值）
     ② 调色板与阵营色（Pal / SIDES，与 battle.html:640 同值）
     ③ 基础图元转调 ui/pxdraw.js 的 PXD（同一个 ctx 单例）
     ④ 粒子系统的**容器与运行态**（parts/rings/numbers/scars/skids、MIRNOW、
        LIVEW/ACTIVE、BODY、SK）——粒子怎么生成、怎么画、怎么衰减，全部是抽出来的
        burst/scar/stepFx/drawFx 原文，这里只提供它们要读写的那几个变量。
   ===================================================================== */
'use strict';

window.SkillArt = (function () {
  var P = window.PXD, Pix = window.Pix;

  /* ---- 场景常数（battle.html:249,573-584 同值） ---- */
  var W = 960, H = 434, GY = 406, CX = W / 2, CY0 = GY - 44;
  var CELLS = 16, GRID_PX = 64, FIELDW = 1024, ACT_R = 23;
  var CELL_W = W / CELLS;              /* 60 screen px / cell */
  var SC = CELL_W / GRID_PX;           /* 0.9375 */

  /* ---- 调色板（battle.html:291-311 同值） ---- */
  var Pal = {
    ink: '#05060c', deep: '#080a14',
    cyan: '#3ef2ff', cyanl: '#c9feff', cyand: '#0c6f83', cyandd: '#093340',
    mag: '#ff2ad4', magl: '#ffb6f2', magd: '#7d0f68', magdd: '#35062c',
    acid: '#a6ff2e', acidl: '#e4ffb4', acidD: '#3f6b06',
    amber: '#ffb020', red: '#ff3b54', violet: '#8a5cff',
    white: '#f2feff', steel: '#8fa6b8', dim: '#1a2336'
  };
  var SIDES = {
    p1: { key: 'p1', main: Pal.cyan, light: Pal.cyanl, dark: Pal.cyand, deep: Pal.cyandd, acc: Pal.violet },
    p2: { key: 'p2', main: Pal.mag, light: Pal.magl, dark: Pal.magd, deep: Pal.magdd, acc: Pal.acid }
  };

  /* ---- 运行态（battle.html:341-342,309,3165-3166,3141 同名同义） ---- */
  var ctx = null;
  var time = 0;                 /* 美术时钟（ms） */
  var SK = null;                /* impactCore 读 hitLvl / hitShape */
  var BODY = { x: CX, cy: CY0, rx: ACT_R, ry: ACT_R, rot: 0, shape: 'hex', col: Pal.cyan };
  var _seed = 20261122;
  var parts = [], rings = [], numbers = [], scars = [], skids = [];
  var MIRNOW = false, TEXTFLIP = false;
  var LIVEW = { p1: CX, p2: CX };
  var ACTIVE = 'p1';
  var _lastSkid = 0;            /* battle.html:1706 —— addSkidSafe 的节流计时 */
  var ASM = { p1: { role: { templateId: 'role_bal' } }, p2: { role: { templateId: 'role_bal' } } };

  /* ---- 基础图元：全部转调 PXD（同一套 ctx / 设备缩放） ---- */
  var A = P.A, mixC = P.mixC, clamp = P.clamp, lerp = P.lerp, PI2 = P.PI2;
  var ease = P.ease, easeIn = P.easeIn, easeOut = P.easeOut;
  function R(x, y, w, h, c) { P.R(x, y, w, h, c); }
  function px(x, y, c) { P.px(x, y, c); }
  function line(x0, y0, x1, y1, c, t) { P.line(x0, y0, x1, y1, c, t); }
  function disc(cx, cy, r, c) { P.disc(cx, cy, r, c); }
  function ring(cx, cy, r, c) { P.ring(cx, cy, r, c); }
  function ellipse(cx, cy, rx, ry, c) { P.ellipse(cx, cy, rx, ry, c); }
  function ellipseRing(cx, cy, rx, ry, c, n) { P.ellipseRing(cx, cy, rx, ry, c, n); }
  function poly(pts, c) { P.poly(pts, c); }
  function glow(cx, cy, r, hex, a) { P.glow(cx, cy, r, hex, a); }

  /* ---- 数学小件（battle.html:321-333 同式） ---- */
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
  function stepTo(t, a, b) { return clamp((t - a) / Math.max(0.0001, b - a), 0, 1); }
  function frand() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
  function fr(a, b) { return a + frand() * (b - a); }

  /* ---- 坐标换算（battle.html:580-583） ---- */
  function X(wx) { return Math.round(num(wx, 0) * SC); }
  function cellC(i) { return 32 + GRID_PX * i; }
  function cellCX(i) { return X(cellC(i)); }
  function cellL(i) { return X(GRID_PX * i); }

  /* ---- 5x7 像素字（battle.html:590-623 的 text / textW / textC 语义）----
     战斗屏用的是文件内自带的点阵字表；这里转调 ui/pixfont.js 的同一套 5x7 字模，
     sc 的比例与居中算式保持原样（抽出来的美术段只拿它写 STUN / CRIT / DEF-4 这类角标）。 */
  var TEXTFLIP2 = false;
  function textW(s, sc) { return String(s).length * 6 * (sc || 1) - (sc || 1); }
  function text(s, x, y, sc, col, glowHex) {
    void glowHex; void TEXTFLIP2;
    Pix.text(String(s), Math.round(x), Math.round(y), Math.max(1, Math.round(sc || 1)), col);
  }
  function textC(s, xc, y, sc, col, glowHex) { text(s, xc - textW(s, sc) / 2, y, sc, col, glowHex); }

  /* ---- 角色形态（battle.html:3245 shapeOfTemplate 的等价：演示里 p1=hex / p2=sq） ---- */
  function shapeOfTemplate() { return ACTIVE === 'p2' ? 'sq' : 'hex'; }

  var ART = {};

/* ---- 原样来自 battle.html:1178-1178  _h1 ---- */
function _h1(i, s) { const x = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return x - Math.floor(x); }

/* ---- 原样来自 battle.html:1180-1221  _bandQuads ---- */
function _bandQuads(P, W2, col, lite, dark, alpha) {
  const n = P.length;
  if (n < 2) return;
  const q = function (i, a, b) {
    return [
      [P[i].x + P[i].nx * a, P[i].y + P[i].ny * a],
      [P[i + 1].x + P[i + 1].nx * b, P[i + 1].y + P[i + 1].ny * b],
      [P[i + 1].x - P[i + 1].nx * b, P[i + 1].y - P[i + 1].ny * b],
      [P[i].x - P[i].nx * a, P[i].y - P[i].ny * a]
    ];
  };
  /* 外晕：暗色扩散 */
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n - 1; i++) {
    if (W2[i] < 0.3 && W2[i + 1] < 0.3) continue;
    poly(q(i, W2[i] * 3.6, W2[i + 1] * 3.6), A(col, 0.085 * alpha));
    poly(q(i, W2[i] * 1.72, W2[i + 1] * 1.72), A(col, 0.20 * alpha));
  }
  /* 主体 */
  for (let i = 0; i < n - 1; i++) {
    poly(q(i, W2[i], W2[i + 1]), A(mixC(col, lite, 0.34), 0.97 * alpha));
  }
  ctx.globalCompositeOperation = 'source-over';
  /* 内侧暗边：让刃有厚度 */
  for (let i = 0; i < n - 1; i++) {
    const a = W2[i], b = W2[i + 1];
    if (a < 1.3 && b < 1.3) continue;
    poly([
      [P[i].x - P[i].nx * a, P[i].y - P[i].ny * a],
      [P[i + 1].x - P[i + 1].nx * b, P[i + 1].y - P[i + 1].ny * b],
      [P[i + 1].x - P[i + 1].nx * b * 0.78, P[i + 1].y - P[i + 1].ny * b * 0.78],
      [P[i].x - P[i].nx * a * 0.78, P[i].y - P[i].ny * a * 0.78]
    ], A(dark, 0.62 * alpha));
  }
  /* 芯线 */
  for (let i = 0; i < n - 1; i++) {
    if (W2[i] < 0.45) continue;
    line(P[i].x + P[i].nx * W2[i] * 0.18, P[i].y + P[i].ny * W2[i] * 0.18,
      P[i + 1].x + P[i + 1].nx * W2[i + 1] * 0.18, P[i + 1].y + P[i + 1].ny * W2[i + 1] * 0.18,
      A('#ffffff', 0.99 * alpha), 2);
  }
}

/* ---- 原样来自 battle.html:1114-1137  drawCoverage ---- */
function drawCoverage(g, col, a, dir) {
  if (!g.cells.length || a <= 0.01) return;
  const c0 = g.cells[0], c1 = g.cells[g.cells.length - 1];
  const x0 = cellL(c0), x1 = cellL(c1) + CELL_W;
  ctx.globalCompositeOperation = 'lighter';
  R(x0, GY + 3, x1 - x0, 2, A(col, 0.34 * a));
  R(x0, GY + 12, x1 - x0, 1, A(col, 0.10 * a));
  R(x0, GY + 3, 1, 10, A(col, 0.32 * a));
  R(x1 - 1, GY + 3, 1, 10, A(col, 0.32 * a));
  for (let i = 0; i < g.cells.length; i++) {
    const x = cellCX(g.cells[i]);
    R(x, GY + 3, 1, 10, A(col, 0.10 * a));
    ellipse(x, GY + 8, 24, 4, A(col, 0.04 * a));
    ellipseRing(x, GY + 8, 25, 5, A(col, 0.24 * a), 34);
  }
  const d = dir || 1;
  for (let k = 0; k < 3; k++) {
    const u = ((time * 0.0005 + k / 3) % 1);
    const x = lerp(x0 + 4, x1 - 4, d > 0 ? u : 1 - u);
    R(x, GY + 5, 2, 4, A(col, 0.30 * a));
    R(x - 3 * d, GY + 6, 2, 2, A(col, 0.16 * a));
  }
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1140-1146  arcStroke ---- */
function arcStroke(cx, cy, rx, ry, a0, a1, col, thick, steps) {
  steps = steps || 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, ang = a0 + (a1 - a0) * t;
    R(cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry, thick, Math.max(1, thick * 0.7), col);
  }
}

/* ---- 原样来自 battle.html:1148-1155  aimLine ---- */
function aimLine(x0, y0, x1, y1, col, a, phase) {
  const n = Math.max(4, Math.round(Math.abs(x1 - x0) / 6));
  for (let i = 0; i < n; i++) {
    const t = i / n;
    if (((i + Math.floor(time * 0.02 + (phase || 0) * 8)) % 3) === 0) continue;
    R(lerp(x0, x1, t), lerp(y0, y1, t), 1, 1, A(col, a));
  }
}

/* ---- 原样来自 battle.html:1157-1163  groundMark ---- */
function groundMark(x, col, a, w) {
  w = w || 26;
  ctx.globalCompositeOperation = 'lighter';
  ellipseRing(x, GY + 4, w, 5, A(col, 0.45 * a), 44);
  ellipse(x, GY + 4, w * 0.6, 3, A(col, 0.09 * a));
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1224-1260  bladeArc ---- */
function bladeArc(cx, cy, rx, ry, a0, a1, head, col, lite, opt) {
  opt = opt || {};
  const fade = opt.fade === undefined ? 1 : opt.fade;
  head = clamp(head, 0, 1);
  if (head < 0.004 || fade < 0.02) return;
  const wMax = opt.w === undefined ? 8 : opt.w;
  const steps = opt.steps || 54;
  const seed = opt.seed === undefined ? 3 : opt.seed;
  const dark = opt.dark || Pal.cyandd;
  /* even: 0=原来的月牙剖面（中间粗、两端收尖）
     even: →1 时剖面更均匀，横向拉宽后整条都够粗（不改默认，别的技不受影响） */
  const even = clamp(opt.even || 0, 0, 1);
  const N = Math.max(3, Math.round(steps * head));
  const P = [], W2 = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N, U = u * head;
    const a = a0 + (a1 - a0) * U;
    P.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry * 1, U: U });
    const Uc = clamp(U, 0.0001, 0.9999);
    const prof0 = Math.pow(Math.sin(Math.PI * Math.pow(Uc, 0.78)), 1.05) * (0.42 + 0.58 * U);
    const profE = 0.52 + 0.48 * Math.sin(Math.PI * Uc);
    const prof = prof0 + (profE - prof0) * even;
    const rag = 0.66 + 0.62 * _h1(i, seed);
    W2.push(Math.max(0.2, wMax * prof * rag));
  }
  for (let i = 0; i <= N; i++) {
    const a = P[Math.min(N, i + 1)], b = P[Math.max(0, i - 1)];
    const dx = a.x - b.x, dy = a.y - b.y;
    const L = Math.hypot(dx, dy) || 1;
    P[i].nx = -dy / L; P[i].ny = dx / L;
  }
  _bandQuads(P, W2, col, lite, dark, fade);
  const hp = P[N], hb = P[Math.max(0, N - 1)];
  const ang = Math.atan2(hp.y - hb.y, hp.x - hb.x);
  R(hp.x - 1, hp.y - 1, 3, 3, A('#ffffff', 0.96 * fade));
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1263-1296  slashSeg ---- */
function slashSeg(x0, y0, x1, y1, head, fade, opt) {
  opt = opt || {};
  head = clamp(head, 0, 1);
  if (head < 0.004 || fade < 0.02) return;
  const wMax = opt.w === undefined ? 6 : opt.w;
  const col = opt.col || Pal.cyan, lite = opt.lite || '#ffffff', dark = opt.dark || Pal.cyandd;
  const seed = opt.seed === undefined ? 5 : opt.seed;
  const steps = opt.steps || 36;
  const N = Math.max(3, Math.round(steps * head));
  const P = [], W2 = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N, U = u * head;
    P.push({ x: lerp(x0, x1, U), y: lerp(y0, y1, U), U: U });
    const prof = Math.pow(Math.sin(Math.PI * Math.pow(clamp(U, 0.0001, 0.9999), 0.74)), 1.02) * (0.40 + 0.60 * U);
    W2.push(Math.max(0.2, wMax * prof * (0.66 + 0.62 * _h1(i, seed))));
  }
  for (let i = 0; i <= N; i++) {
    const a = P[Math.min(N, i + 1)], b = P[Math.max(0, i - 1)];
    const dx = a.x - b.x, dy = a.y - b.y;
    const L = Math.hypot(dx, dy) || 1;
    P[i].nx = -dy / L; P[i].ny = dx / L;
  }
  _bandQuads(P, W2, col, lite, dark, fade);
  const hp = P[N], hb = P[Math.max(0, N - 1)];
  const ang = Math.atan2(hp.y - hb.y, hp.x - hb.x);
  R(hp.x - 1, hp.y - 1, 3, 3, A('#ffffff', 0.96 * fade));
  ctx.globalCompositeOperation = 'lighter';
  disc(hp.x, hp.y, 8, A(col, 0.18 * fade));
  for (let k = 0; k < 5; k++) {
    const u = 0.2 + _h1(k, seed + 11) * 0.7;
    R(hp.x - Math.cos(ang) * u * 22, hp.y - Math.sin(ang) * u * 22, 4, 1, A(lite, 0.32 * fade * (1 - u)));
  }
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1299-1317  radialBurst ---- */
function radialBurst(x, y, n, len, col, lite, seed) {
  seed = seed || 2;
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const a = (i / n) * PI2 + _h1(i, seed) * 0.4;
    const L = len * (0.42 + _h1(i, seed + 1) * 1.15);
    const r0 = 2 + _h1(i, seed + 2) * 6;
    line(x + Math.cos(a) * r0, y + Math.sin(a) * r0, x + Math.cos(a) * L, y + Math.sin(a) * L,
      A(i % 3 ? lite : '#ffffff', 0.78), 1);
    if (i % 3 === 0) {
      const L2 = L * 0.62;
      line(x + Math.cos(a) * L2, y + Math.sin(a) * L2,
        x + Math.cos(a + 0.22) * (L2 + 6), y + Math.sin(a + 0.22) * (L2 + 6), A(col, 0.4), 1);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  disc(x, y, 3, A('#ffffff', 0.95));
  disc(x, y, 7, A(col, 0.22));
}

/* ---- 原样来自 battle.html:1320-1350  bladeLine ---- */
function bladeLine(x0, x1, y, prog, col, lite, wMax, fade, retract) {
  const p = clamp(prog, 0, 1);
  if (p <= 0.004) return;
  wMax = wMax || 4;
  fade = fade === undefined ? 1 : fade;
  retract = clamp(retract === undefined ? 0 : retract, 0, 1);
  const xh = lerp(x0, x1, p);
  const tail = xh - (xh - x0) * (1 - retract);
  const span = Math.abs(xh - tail);
  if (span < 1.2 || fade < 0.02) return;
  const lo = Math.min(tail, xh), hi = Math.max(tail, xh);
  const dir = Math.sign(xh - tail) || 1;
  ctx.globalCompositeOperation = 'lighter';
  for (let x = Math.round(lo); x <= Math.round(hi); x++) {
    const u = clamp((x - lo) / span, 0, 1);
    const al = Math.pow(u, 1.2) * fade;
    if (al < 0.02) continue;
    const w = wMax * (0.18 + 1.15 * u);
    R(x, y - w, 1, Math.max(1, w * 2), A(mixC(col, lite, 0.15 + 0.55 * u), al * 0.85));
  }
  ctx.globalCompositeOperation = 'source-over';
  for (let x = Math.round(lo); x <= Math.round(hi); x++) {
    const u = clamp((x - lo) / span, 0, 1);
    if (u > 0.2) R(x, y, 1, 1, A('#ffffff', Math.pow(u, 1.2) * 0.9 * fade));
  }
  R(xh - 1, y - wMax * 1.4, 2, wMax * 2.8, A('#ffffff', 0.95 * fade));
  R(xh + dir * 2, y - wMax * 0.6, 4, wMax * 1.2, A(lite, 0.65 * fade));
  ctx.globalCompositeOperation = 'lighter';
  disc(xh, y, 8, A(col, 0.20 * fade));
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1352-1366  chargeAt ---- */
function chargeAt(x, y, k, col, lite, r0) {
  k = clamp(k, 0, 1);
  r0 = r0 || 44;
  ctx.globalCompositeOperation = 'lighter';
  const rr = lerp(r0, 7, easeIn(k));
  ellipseRing(x, y, rr, rr * 0.72, A(col, 0.30 + 0.25 * k), 30);
  for (let i = 0; i < 11; i++) {
    const t = ((i / 11) + k * 1.6) % 1;
    const ang = i * 0.57 + k * 2.4;
    const d = lerp(r0, 3, easeIn(t));
    R(x + Math.cos(ang) * d, y + Math.sin(ang) * d * 0.8, 2, 1, A(i % 3 ? col : lite, 0.55 * (1 - t) + 0.2));
  }
  disc(x, y, 2 + 5 * easeIn(k), A(lite, 0.30 + 0.45 * k));
  ctx.globalCompositeOperation = 'source-over';
}

/* ---- 原样来自 battle.html:1369-1418  impactCore ---- */
function impactCore(x, y, k, col, lite, dir) {
  /* 命中强度跟着技能弹幕等级走：1 = 小火星，5 = 大爆点 */
  const lvl = SK ? (SK.hitLvl || 3) : 3;
  const shape = SK ? (SK.hitShape || 'slash') : 'slash';
  k = clamp(k, 0, 1);
  dir = dir || 1;
  if (k >= 0.999) return;
  const eo = easeOut(k);
  ctx.globalCompositeOperation = 'lighter';
  disc(x, y, (9 + lvl * 9) * (0.30 + eo), A(col, 0.24 * (1 - k * 0.75)));
  ctx.globalCompositeOperation = 'source-over';
  disc(x, y, Math.max(1, (4 + lvl * 1.7) * (1 - k)), A('#ffffff', 0.96 * (1 - k)));
  const n = 5 + lvl * 2;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * PI2 + lvl * 0.7;
    const L = (9 + lvl * 8) * (0.3 + eo) * (0.55 + 0.45 * Math.abs(Math.cos(a)));
    const sy = shape === 'beam' ? 0.32 : (shape === 'crush' ? 0.55 : 0.85);
    line(x + Math.cos(a) * (2 + lvl), y + Math.sin(a) * (2 + lvl) * sy,
      x + Math.cos(a) * L * dir, y + Math.sin(a) * L * sy, A(i % 3 ? lite : '#ffffff', 0.74 * (1 - k)));
  }
  if (shape === 'crush') {
    for (let i = 0; i < 3; i++) {
      const d = (7 + i * 10) * (0.55 + eo);
      R(x - d, y - d * 0.55, d * 2, 1, A(col, 0.5 * (1 - k)));
      R(x - d, y + d * 0.55, d * 2, 1, A(col, 0.5 * (1 - k)));
      R(x - d, y - d * 0.55, 1, d * 1.1, A(col, 0.42 * (1 - k)));
      R(x + d, y - d * 0.55, 1, d * 1.1, A(col, 0.42 * (1 - k)));
    }
  } else if (shape === 'beam') {
    const d = (9 + lvl * 9) * (0.45 + eo);
    R(x - d, y - 1, d * 2, 2, A('#ffffff', 0.55 * (1 - k)));
    R(x - 1, y - d * 0.45, 2, d * 0.9, A(lite, 0.45 * (1 - k)));
  } else if (shape === 'star') {
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI / 2) + 0.45;
      const L = (13 + lvl * 8) * (0.3 + eo);
      line(x, y, x + Math.cos(a) * L * dir, y + Math.sin(a) * L * 0.8, A('#ffffff', 0.82 * (1 - k)), 1);
    }
  }
  if (lvl >= 3 && k < 0.72) {
    ctx.globalCompositeOperation = 'lighter';
    ring(x, y, Math.round((5 + lvl * 5) * (0.35 + eo)), A(lite, 0.34 * (1 - k)));
    ctx.globalCompositeOperation = 'source-over';
  }
  if (lvl >= 5 && k < 0.45) {
    ctx.globalCompositeOperation = 'lighter';
    ring(x, y, Math.round((16 + lvl * 5) * (0.3 + eo)), A('#ffffff', 0.25 * (1 - k * 2)));
    ctx.globalCompositeOperation = 'source-over';
  }
}

/* ---- 原样来自 battle.html:1420-1428  dust ---- */
function dust(x, n, spread, col) {
  for (let i = 0; i < n; i++) {
    parts.push({
      x: MXS(x) + fr(-spread, spread), y: GY + fr(-2, 4),
      vx: fr(-1.1, 1.1), vy: -fr(0.3, 1.5), g: 0.02,
      life: 0, max: fr(320, 620), col: col || '#2a4a58', sz: frand() < 0.4 ? 2 : 1
    });
  }
}

/* ---- 原样来自 battle.html:970-979  burst ---- */
function burst(x, y, n, cols, spd, life, grav) {
  for (let i = 0; i < n; i++) {
    const a = fr(0, PI2), v = fr(spd * 0.25, spd);
    parts.push({
      x: MXS(x), y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.8 - fr(0, spd * 0.3),
      g: grav === undefined ? 0.28 : grav, life: 0, max: fr(life * 0.5, life),
      col: cols[i % cols.length], sz: frand() < 0.25 ? 2 : 1
    });
  }
}

/* ---- 原样来自 battle.html:980-989  numPopup ---- */
function numPopup(x, y, str, col, sc, vy, style) {
  const st = style || 'hit';
  numbers.push({
    x: MXS(x), y: y, t: String(str), col: col, sc: sc || 2, life: 0,
    max: st === 'dot' ? 640 : (st === 'crit' ? 1200 : 900),
    vy: vy === undefined ? -0.55 : vy, dx: fr(-1, 1), style: st,
    rise: st === 'crit' ? 30 : (st === 'dot' ? 12 : 18),
    slide: st === 'dodge' ? 16 : 0
  });
}

/* ---- 原样来自 battle.html:990-992  scar ---- */
function scar(x, y, ang, len, col) {
  scars.push({ x: MXS(x), y: y, a: ang, l: len, col: col, life: 0, max: 520 });
}

/* ---- 原样来自 battle.html:993-996  addSkid ---- */
function addSkid(wx, col) {
  skids.push({ x: wx, life: 0, max: 760, col: col });
  if (skids.length > 18) skids.shift();
}

/* ---- 原样来自 battle.html:997-999  shockRing ---- */
function shockRing(x, y, r0, r1, ms, col, style) {
  rings.push({ x: MXS(x), y: y, r: r0, rm: r1, rr: r0, life: 0, max: ms, col: col, style: style });
}

/* ---- 原样来自 battle.html:1000-1027  stepFx ---- */
function stepFx(vdt) {
  if (vdt <= 0) return;
  const k = vdt / 16.7;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.life += vdt;
    if (p.life >= p.max) { parts.splice(i, 1); continue; }
    p.x += p.vx * k; p.y += p.vy * k; p.vy += p.g * k; p.vx *= 0.985;
  }
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i]; r.life += vdt;
    r.rr = lerp(r.r, r.rm, easeOut(r.life / r.max));
    if (r.life >= r.max) rings.splice(i, 1);
  }
  for (let i = numbers.length - 1; i >= 0; i--) {
    const n = numbers[i]; n.life += vdt;
    n.y += n.vy * k * 0.85; n.vy *= 0.97;
    if (n.life >= n.max) numbers.splice(i, 1);
  }
  for (let i = scars.length - 1; i >= 0; i--) {
    scars[i].life += vdt;
    if (scars[i].life >= scars[i].max) scars.splice(i, 1);
  }
  for (let i = skids.length - 1; i >= 0; i--) {
    skids[i].life += vdt;
    if (skids[i].life >= skids[i].max) skids.splice(i, 1);
  }
}

/* ---- 原样来自 battle.html:1028-1108  drawFx ---- */
function drawFx() {
  for (let i = 0; i < skids.length; i++) {
    const sk = skids[i];
    const t = sk.life / sk.max;
    const aa = (1 - t) * 0.55;
    const sx = X(sk.x);
    for (let k = 0; k < 5; k++) {
      R(sx - 11 + k * 5, GY + 2 + (k % 2), 4, 1, A(sk.col, aa * (1 - k * 0.14)));
    }
    R(sx - 2, GY + 5, 5, 1, A(Pal.white, aa * 0.35));
  }
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    const t = r.life / r.max;
    const al = 1 - t;
    if (r.style === 'ellipse') {
      ellipseRing(r.x, r.y, r.rr, r.rr * 0.28, A(r.col, 0.7 * al), 48);
    } else if (r.style === 'dash') {
      for (let k = 0; k < 16; k++) {
        if ((k + Math.floor(time * 0.02)) % 3 === 0) continue;
        const ang = k * (PI2 / 16);
        R(r.x + Math.cos(ang) * r.rr, r.y + Math.sin(ang) * r.rr * 0.8, 1, 1, A(r.col, 0.8 * al));
      }
    } else if (r.style === 'square') {
      const s = Math.round(r.rr);
      R(r.x - s, r.y - s * 0.6, s * 2, 1, A(r.col, 0.7 * al));
      R(r.x - s, r.y + s * 0.6, s * 2, 1, A(r.col, 0.7 * al));
      R(r.x - s, r.y - s * 0.6, 1, s * 1.2, A(r.col, 0.7 * al));
      R(r.x + s, r.y - s * 0.6, 1, s * 1.2, A(r.col, 0.7 * al));
    } else {
      ring(r.x, r.y, r.rr, A(r.col, 0.85 * al));
      if (t < 0.5) ring(r.x, r.y, Math.max(1, r.rr * 0.6), A(Pal.white, 0.4 * al));
    }
  }
  for (let i = 0; i < scars.length; i++) {
    const sc = scars[i];
    const t = sc.life / sc.max;
    const al = 1 - t;
    const w = sc.l * (0.55 + 0.45 * Math.min(1, t * 3.5));
    const dx = Math.cos(sc.a) * w * 0.5, dy = Math.sin(sc.a) * w * 0.5;
    ctx.globalCompositeOperation = 'lighter';
    line(sc.x - dx, sc.y - dy, sc.x + dx, sc.y + dy, A(sc.col, 0.70 * al), 2);
    line(sc.x - dx * 0.6, sc.y - dy * 0.6, sc.x + dx * 0.6, sc.y + dy * 0.6, A('#ffffff', 0.85 * al), 1);
    ctx.globalCompositeOperation = 'source-over';
  }
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const t = p.life / p.max;
    const al = 1 - t;
    R(p.x, p.y, p.sz, p.sz, A(p.col, Math.min(1, al * 1.4)));
    if (p.sz > 1) R(p.x - p.vx * 0.8, p.y - p.vy * 0.8, 1, 1, A(p.col, al * 0.5));
  }
  for (let i = 0; i < numbers.length; i++) {
    const n = numbers[i];
    const t = n.life / n.max;
    const al = t < 0.70 ? 1 : Math.max(0, 1 - (t - 0.70) / 0.30);
    /* 弹出：前 15% 做整数跳档放大（像素字体不走小数缩放，保持硬边），然后上浮淡出 */
    const pop = (t < 0.05 && n.sc > 1) ? 2 : (t < 0.13 && n.sc > 1 ? 1 : 0);
    const sc = n.sc + pop;
    const y = n.y - n.rise * easeOut(t);
    const x = n.x + n.dx * Math.sin(n.life * 0.01) * 2 + n.slide * easeOut(t);
    /* 影子 */
    textC(n.t, x, y, sc, A('#05060c', 0.6 * al));
    if (n.style === 'crit') {
      /* 暴击：金色大字 + 白芯 + 外光 */
      ctx.globalCompositeOperation = 'lighter';
      textC(n.t, x, y - 1, sc, A('#ffb020', 0.20 * al));
      ctx.globalCompositeOperation = 'source-over';
      textC(n.t, x, y - 1, sc, A(n.col, al), '#ffb020');
      textC(n.t, x, y - 1, sc, A('#fff6d8', al * 0.55));
    } else if (n.style === 'dodge') {
      textC(n.t, x, y - 1, sc, A(n.col, al * 0.95), '#7fa6bb');
    } else if (n.style === 'dot') {
      textC(n.t, x, y - 1, sc, A(n.col, al), '#a6ff2e');
    } else if (n.style === 'base') {
      textC(n.t, x, y - 1, sc, A(n.col, al), '#ff3b54');
    } else {
      textC(n.t, x, y - 1, sc, A(n.col, al), n.style === 'back' ? '#ff2ad4' : undefined);
    }
  }
}

/* ---- 原样来自 battle.html:1444-1444  dispLand ---- */
function dispLand(g) { return (g && typeof g.landX === 'number') ? g.landX : cellCX(g ? g.c2 : 0); }

/* ---- 原样来自 battle.html:1445-1445  dispStart ---- */
function dispStart(g) { return (g && typeof g.startX === 'number') ? g.startX : cellCX(g ? g.c1 : 0); }

/* ---- 原样来自 battle.html:1446-1446  dispMoved ---- */
function dispMoved(g) { return !!(g && g.moved); }

/* ---- 原样来自 battle.html:1447-1447  dispMvPx ---- */
function dispMvPx(g) { return (g && typeof g.mvPx === 'number') ? g.mvPx : 0; }

/* ---- 原样来自 battle.html:1449-1449  dispTrailN ---- */
function dispTrailN(g, step) { return clamp(Math.round(dispMvPx(g) / (step || 16)), 0, 6); }

/* ---- 原样来自 battle.html:1451-1451  hitPtsOf ---- */
function hitPtsOf(g) { return (g && g.hitPts && g.hitPts.length) ? g.hitPts : null; }

/* ---- 原样来自 battle.html:1452-1459  hitFarX ---- */
function hitFarX(g) {
  const hs = hitPtsOf(g);
  if (!hs) return null;
  const d = (g.dir || 1), s0 = dispStart(g);
  let best = hs[0];
  for (let i = 1; i < hs.length; i++) if ((hs[i].x - s0) * d > (best.x - s0) * d) best = hs[i];
  return best.x;
}

/* ---- 原样来自 battle.html:1461-1472  meleeSpan ---- */
function meleeSpan(g) {
  const c1 = (g && typeof g.c1 === 'number') ? g.c1 : 0;
  const cells = (g && g.cells && g.cells.length) ? g.cells : [c1];
  const x0 = cellCX(c1);
  const lastC = cells[cells.length - 1];
  const xEnd = cellL(lastC) + CELL_W;              /* 覆盖末端（格右边缘） */
  const dir = Math.sign(xEnd - x0) || 1;
  const bodyX = x0 + dir * 24;                     /* 角色本体边缘 */
  let endX = xEnd;
  if (Math.abs(endX - bodyX) < CELL_W * 0.55) endX = bodyX + dir * CELL_W * 0.55;
  return { x0: x0, bodyX: bodyX, endX: endX, span: Math.abs(endX - bodyX), dir: dir };
}

/* ---- 原样来自 battle.html:3152-3152  MXS ---- */
function MXS(x) { return MIRNOW ? W - x : x; }

/* ---- 原样来自 battle.html:3153-3153  effW ---- */
function effW(w) { return MIRNOW ? FIELDW - w : w; }

/* ---- 原样来自 battle.html:3154-3162  withMirror ---- */
function withMirror(mir, fn) {
  if (!mir) { MIRNOW = false; fn(); return; }
  ctx.save();
  ctx.transform(-1, 0, 0, 1, W, 0);
  MIRNOW = true;
  fn();
  MIRNOW = false;
  ctx.restore();
}

/* ---- 原样来自 battle.html:3167-3167  liveWX ---- */
function liveWX(side) { const w = num(LIVEW[ACTIVE], CX); return MIRNOW ? FIELDW - w : w; }

/* ---- 原样来自 battle.html:3168-3168  liveX ---- */
function liveX(side) { return X(liveWX(side)); }

/* ---- 原样来自 battle.html:3169-3179  ghost ---- */
function ghost(side, x, cy, alpha) {
  const asm = ASM[ACTIVE];
  const tid = asm && asm.role ? asm.role.templateId : null;
  const sh = shapeOfTemplate(tid);
  const n = shapeSides(sh);
  const off = sh === 'sq' ? Math.PI / 4 : (sh === 'tri' ? -Math.PI / 2 : 0);
  const a = clamp(alpha * 3.4, 0.05, 0.9);
  const rot = time * 0.0013;
  strokePoly(regPolyPts(x, cy, 22, n, rot + off, 22), A(SIDES[ACTIVE].main, a));
  strokePoly(regPolyPts(x, cy, 14, n, rot + off, 14), A(SIDES[ACTIVE].main, a * 0.6));
}

/* ---- 原样来自 battle.html:1707-1709  addSkidSafe ---- */
function addSkidSafe(wx, col) {
  if (time - _lastSkid > 70) { _lastSkid = time; addSkid(MIRNOW ? FIELDW - wx : wx, col); }
}

/* ---- 原样来自 battle.html:940-948  regPolyPts ---- */
function regPolyPts(cx, cy, r, n, rot, ry) {
  const out = [];
  const RY = (ry === undefined) ? r : ry;
  for (let i = 0; i < n; i++) {
    const a = rot + i * (PI2 / n);
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * RY]);
  }
  return out;
}

/* ---- 原样来自 battle.html:949-959  starPts ---- */
function starPts(cx, cy, rOut, rIn, n, rot, ry) {
  const out = [];
  const RY = (ry === undefined) ? rOut : ry;
  const s = RY / rOut;
  for (let i = 0; i < n * 2; i++) {
    const a = rot + i * (PI2 / (n * 2));
    const rr = (i % 2 === 0) ? rOut : rIn;
    out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * s]);
  }
  return out;
}

/* ---- 原样来自 battle.html:960-966  strokePoly ---- */
function strokePoly(pts, col, t) {
  t = t || 1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    line(a[0], a[1], b[0], b[1], col, t);
  }
}

/* ---- 原样来自 battle.html:529-533  ccColor ---- */
function ccColor(hex, flash, alpha) {
  let c = flash > 0.01 ? mixC(hex, '#ffffff', clamp(flash, 0, 1) * 0.85) : hex;
  if (alpha !== undefined && alpha < 0.995) return A(c, alpha);
  return c;
}

/* ---- 原样来自 battle.html:3142-3142  shapeSides ---- */
function shapeSides(s) { return s === 'hex' ? 6 : s === 'sq' ? 4 : 3; }

/* ---- 原样来自 battle.html:3251-3251  orbOfShape ---- */
function orbOfShape(sh) { return sh === 'hex' ? 3 : sh === 'sq' ? 4 : 6; }

/* ---- 原样来自 battle.html:3464-3512  drawBodyShape ---- */
function drawBodyShape(st) {
  const c = ccColor(BODY.col, st.flash, 1);
  const x = BODY.x, cy = BODY.cy, rx = BODY.rx, ry = BODY.ry, rot = BODY.rot;
  const shape = BODY.shape, atk = Math.max(0, st.lunge);
  if (shape === 'hex') {
    const o = regPolyPts(x, cy, rx, 6, rot, ry);
    const i2 = regPolyPts(x, cy, Math.max(4, rx - 4), 6, rot, Math.max(4, ry - 4));
    strokePoly(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    strokePoly(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (let i = 0; i < 6; i++) line(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    const tri = regPolyPts(x, cy, rx * 0.6, 3, -rot * 1.7 + 1.2, ry * 0.6);
    poly(tri, A(mixC(c, '#05060c', 0.42), 1));
    strokePoly(tri, A(mixC(c, '#ffffff', 0.45), 0.8));
  } else if (shape === 'sq') {
    const o = regPolyPts(x, cy, rx, 4, rot + Math.PI / 4, ry);
    const i2 = regPolyPts(x, cy, Math.max(4, rx - 5), 4, rot + Math.PI / 4, Math.max(4, ry - 5));
    strokePoly(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    strokePoly(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (let i = 0; i < 4; i++) line(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    const sq2 = regPolyPts(x, cy, rx * 0.58, 4, -rot * 1.7 + Math.PI / 4, ry * 0.58);
    poly(sq2, A(mixC(c, '#05060c', 0.42), 1));
    strokePoly(sq2, A(mixC(c, '#ffffff', 0.45), 0.8));
    for (let i = 0; i < 4; i++) {
      const a = rot + i * PI2 / 4;
      R(x + Math.cos(a) * rx * 0.78 - 1, cy + Math.sin(a) * ry * 0.78 - 1, 2, 2, A(c, 0.7));
    }
  } else {
    const o = regPolyPts(x, cy, rx, 3, -Math.PI / 2 + rot, ry);
    const i2 = regPolyPts(x, cy, Math.max(4, rx - 5), 3, -Math.PI / 2 + rot, Math.max(4, ry - 5));
    strokePoly(o, A(mixC(c, '#ffffff', 0.55), 0.95));
    strokePoly(i2, A(mixC(c, '#05060c', 0.45), 0.9));
    for (let i = 0; i < 3; i++) line(i2[i][0], i2[i][1], o[i][0], o[i][1], A(mixC(c, '#05060c', 0.7), 0.85));
    const tri2 = regPolyPts(x, cy, rx * 0.55, 3, -Math.PI / 2 - rot * 1.7, ry * 0.55);
    poly(tri2, A(mixC(c, '#05060c', 0.42), 1));
    strokePoly(tri2, A(mixC(c, '#ffffff', 0.45), 0.8));
    for (let i = 0; i < 3; i++) R(o[i][0] - 1, o[i][1] - 1, 3, 3, A(c, 0.75));
  }
  poly(regPolyPts(x, cy, 4.6, 6, rot * 2.4), A(mixC(c, '#ffffff', 0.35), 1));
  R(x - 1, cy - 1, 2, 2, '#ffffff');
  glow(x, cy, 12 + atk * 6, BODY.col, 0.30);
  const ORB = orbOfShape(shape);
  for (let i = 0; i < ORB; i++) {
    const a = rot * 1.25 + i * (PI2 / ORB);
    const ox = x + Math.cos(a) * (rx + 9), oy = cy + Math.sin(a) * (ry + 9);
    line(x + Math.cos(a) * rx, cy + Math.sin(a) * ry, ox, oy, A(c, 0.45));
    R(ox - 2, oy - 2, 5, 5, A(mixC(c, '#05060c', 0.55), 0.95));
    R(ox - 2, oy - 2, 5, 1, A(mixC(c, '#ffffff', 0.55), 0.95));
  }
}

/* ---- 原样来自 battle.html:3513-3520  drawBodyRim ---- */
function drawBodyRim(st) {
  const c = ccColor(BODY.col, st.flash, 1);
  const x = BODY.x, cy = BODY.cy, rot = BODY.rot, rx = BODY.rx, ry = BODY.ry;
  const n = shapeSides(BODY.shape);
  const off = BODY.shape === 'sq' ? Math.PI / 4 : (BODY.shape === 'tri' ? -Math.PI / 2 : 0);
  strokePoly(regPolyPts(x, cy, rx, n, rot + off, ry), A(mixC(c, '#ffffff', 0.50), 0.95));
  strokePoly(regPolyPts(x, cy, Math.max(4, rx - 4), n, rot + off, Math.max(4, ry - 4)), A(mixC(c, '#05060c', 0.30), 0.5));
}

/* ---- 原样来自 battle.html:2814-2824  arcBand ---- */
function arcBand(cx, cy, r, a0, a1, hex, thick, amax) {
  thick = thick || 1;
  const steps = Math.max(6, Math.ceil(Math.abs(a1 - a0) * r * 1.9));
  for (let i = 0; i <= steps; i++) {
    const k = i / steps, a = a0 + (a1 - a0) * k;
    for (let d = 0; d < thick; d++) {
      const rr = r - d;
      R(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 1, 1, A(hex, (0.16 + 0.84 * k) * amax));
    }
  }
}

/* ---- 原样来自 battle.html:1475-1547  ART.skill_melee ---- */
ART.skill_melee = function (q) {
  const g = q.g, ms = meleeSpan(g);
  const x0 = ms.x0, x1 = ms.endX;
  const cy = CY0, reach = ms.span;
  const dir = ms.dir;
  const col = Pal.cyan, lite = Pal.cyanl;
  /* 2026-11-15（用户口径）：这一招整体缩到 75%（尺寸/线宽/扫角都不变比例），
     左边界与水平轴锚定不动（向右释放时左端仍贴本体边缘），只向右收；
     出手更快 —— 把 strike 窗口压到原来的 72%，弧扫得更干脆。 */
  const K_SCALE = 0.75;
  const K_SPEED = 0.72;
  const sp = stepTo(q.t, q.f1, q.f1 + (q.f2 - q.f1) * K_SPEED);
  const im = stepTo(q.t, q.f2, q.f3);
  const rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    chargeAt(x0 + 16, cy, k, col, lite, 34);
    for (let i = 1; i <= 3; i++) {
      const x = x0 + i * CELL_W * 0.97;
      if (x > x1 + 6) break;
      const a = 0.16 * ease(k);
      line(x, cy - 12, x, cy + 12, A(col, a), 1);
      R(x - 1, cy - 13, 3, 1, A(lite, a * 1.4));
    }
    for (let i = 0; i < 4; i++) {
      const t = ((k * 2.4 + i * 0.25) % 1);
      R(lerp(x1 - 4, x0 + 20, t), cy + Math.sin(i * 2.2 + q.t * 30) * 12, 2, 1, A(lite, 0.45 * (1 - t) * k));
    }
  }

  if (q.t >= q.f1) {
    const fade = 1 - 0.6 * rc;
    /* 刀光 = **一道弧**。只做「整体形变」：
       横向从本体边缘（bodyX）拉到覆盖范围末端（endX），
       纵向弧高保持原样（arcH ≈ 原来的半高），不加刃丝 / 多道横斩 / 风压面。
       弧的圆心放在本体边缘 → 扫到中点时弧腹正好顶到范围末端。 */
    const spanX = Math.max(CELL_W * 0.92, ms.span) * K_SCALE;
    const arcH = CELL_W * 0.42 * K_SCALE;
    bladeArc(ms.bodyX, cy, spanX, arcH, -1.50, 1.50, sp, col, lite,
      { w: 9.6 * K_SCALE, fade: fade, steps: 76, seed: 17, even: 0.82 });
    if (sp > 0.62) {
      const k2 = stepTo(sp, 0.62, 1);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 6; i++) {
        R(ms.endX - fr(0, 14), cy + fr(-12, 12), 3, 1, A(lite, 0.45 * k2 * fade));
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (im > 0) {
    const hx = hitFarX(g);
    if (hx !== null) {
      impactCore(hx, cy, Math.min(1, im * 1.6), col, lite, dir);
      if (im < 0.9) {
        const k = 1 - im;
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 3; i++) {
          const yy = cy - 14 + i * 13;
          line(hx - 26, yy, hx + 6, yy - 4 + i * 3, A(lite, 0.55 * k), 1);
        }
        ctx.globalCompositeOperation = 'source-over';
      }
    }
  }
  if (rc > 0.1 && rc < 0.8) {
    const k = 1 - rc;
    /* 收势：刀光只留残影，不再补横向刀痕 */
    ctx.globalCompositeOperation = 'lighter';
    disc(ms.bodyX + ms.span * 0.55, cy, 16 * k, A(col, 0.10 * k));
    ctx.globalCompositeOperation = 'source-over';
  }
}

/* ---- 原样来自 battle.html:1550-1588  ART.skill_straight ---- */
ART.skill_straight = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e);
  const cy = CY0, col = Pal.cyan, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2);
  const rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    aimLine(x0 + 20, cy, x1, cy, col, 0.26 * k, q.t);
    chargeAt(x0 + 16, cy, k, col, lite, 30);
  }
  if (q.t >= q.f1) {
    const run = Math.pow(clamp(sp, 0, 1), 0.82);
    const xh = lerp(x0 + 22, x1, run);
    const fade = 1 - clamp((rc - 0.55) / 0.45, 0, 1);
    bladeLine(x0 + 22, xh, cy, 1, col, lite, 4.2, fade, q.t >= q.f2 ? 1 - Math.pow(1 - stepTo(q.t, q.f2, q.f3), 2.4) : 0);
    /* 弹体：拉伸的菱形 + 白核 */
    poly([[xh + 13, cy], [xh - 4, cy - 5], [xh - 10, cy], [xh - 4, cy + 5]], A(lite, 0.95 * fade));
    R(xh - 1, cy - 1, 3, 3, A('#ffffff', fade));
    for (let i = 0; i < 5; i++) {
      const a = fr(-0.35, 0.35);
      R(xh - 6 + Math.cos(a) * fr(6, 22), cy + Math.sin(a) * fr(2, 8), 2, 1, A(col, 0.55 * fade));
    }
    if (sp < 0.1) {
      const f = 1 - sp / 0.1;
      ctx.globalCompositeOperation = 'lighter';
      disc(x0 + 22, cy, 18 * f + 5, A(col, 0.30 * f));
      ctx.globalCompositeOperation = 'source-over';
      for (let i = 0; i < 8; i++) {
        const a = fr(-0.42, 0.42);
        R(x0 + 20 + Math.cos(a) * fr(6, 30), cy + Math.sin(a) * fr(3, 12), 2, 1, A(lite, 0.8 * f));
      }
    }
  }
  if (q.t >= q.f2) {
    const im = stepTo(q.t, q.f2, q.f2 + (q.f3 - q.f2) * 0.55);
    impactCore(x1, cy, im, col, lite, 1);
  }
}

/* ---- 原样来自 battle.html:1591-1644  ART.skill_vertical ---- */
ART.skill_vertical = function (q) {
  const g = q.g, tx = cellCX(g.T), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const halfW = 7 + (g.area[1] - g.area[0]) * 10;
  const sp = stepTo(q.t, q.f1, q.f2);
  const im = stepTo(q.t, q.f2, q.f3);
  const rc = stepTo(q.t, q.f3, 1);

  /* 起手：天上先给一道极细的指示光，下方锁定 */
  if (q.t >= q.f1 * 0.28) {
    const k = ease(stepTo(q.t, q.f1 * 0.28, q.f1));
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
      const a = time * 0.0012 * (i % 2 ? -1 : 1) + i * 0.4;
      const r = lerp(30, 13, k);
      const pts = regPolyPts(tx, GY + 4, r, 4, a, r * 0.30);
      strokePoly(pts, A(col, 0.45 * k * (1 - 0.7 * rc)), 1);
    }
    ctx.globalCompositeOperation = 'source-over';
    aimLine(tx, 34, tx, GY - 6, col, 0.20 * k, q.t * 2);
    if (q.t < q.f1) chargeAt(tx, GY - 4, k, col, lite, 40);
  }

  if (q.t >= q.f1) {
    const yb = lerp(30, GY - 4, easeIn(sp));
    const fade = 1 - clamp((rc - 0.3) / 0.7, 0, 1);
    ctx.globalCompositeOperation = 'lighter';
    for (let x = tx - halfW; x <= tx + halfW; x += 2) {
      const ed = 1 - Math.abs((x - tx) / (halfW + 1));
      const al = (0.05 + 0.26 * ed) * (0.45 + 0.55 * sp) * fade;
      R(x, 30, 1, Math.max(0, yb - 30), A(col, al));
    }
    ctx.globalCompositeOperation = 'source-over';
    /* 前缘：柱底那条压下来的亮线 */
    R(tx - halfW, yb - 3, halfW * 2, 3, A(lite, 0.92 * fade));
    R(tx - halfW, yb - 1, halfW * 2, 1, A('#ffffff', fade));
    R(tx - halfW - 4, yb - 9, halfW * 2 + 8, 2, A(col, 0.30 * fade));
    R(tx - halfW, 30, 1, Math.max(0, yb - 30), A(lite, 0.5 * fade));
    R(tx + halfW, 30, 1, Math.max(0, yb - 30), A(lite, 0.5 * fade));
    for (let i = 0; i < 10; i++) {
      R(fr(tx - halfW, tx + halfW), yb + fr(-46, -4), 1, 3, A(lite, fr(0.15, 0.5) * fade));
    }
  }

  if (im > 0) {
    const t = Math.min(1, im);
    ctx.globalCompositeOperation = 'lighter';
    ellipseRing(tx, GY + 2, halfW * (0.8 + t * 1.5), 7 + t * 12, A(lite, 0.6 * (1 - t)), 60);
    disc(tx, GY - 16, 8 + t * 30, A(col, 0.16 * (1 - t)));
    ctx.globalCompositeOperation = 'source-over';
    impactCore(tx, GY - 6, Math.min(1, im * 2.2), col, lite, 1);
    if (im > 0.1 && im < 0.4) burst(tx, GY - 8, 8, [lite, col], 2.2, 380, 0.3);
  }
}

/* ---- 原样来自 battle.html:1647-1704  ART.skill_displace ---- */
ART.skill_displace = function (q) {
  const g = q.g, cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const ax = liveX('p1'), awx = liveWX('p1');
  const x0 = dispStart(g), x1 = dispLand(g);          /* 落点 = 真实 toX */
  const dir = g.dir || (Math.sign(x1 - x0) || 1);
  const rc = stepTo(q.t, q.f3, 1);
  const moved = dispMoved(g);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    groundMark(x0, col, 0.35 + 0.65 * k);
    chargeAt(x0 - dir * 12, cy + 10, k * 0.8, col, lite, 26);
    ctx.globalCompositeOperation = 'lighter';
    arcStroke(x0 - dir * 16, cy + 16, 24, 8, Math.PI * 1.06, Math.PI * 1.94, A(lite, 0.30 * k), 1, 24);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (q.t >= q.f2 - 0.001 && rc < 0.99) {
    /* 拖影长度 = |toX − fromX|：一格就画一格，被挡住就只留原地一团 */
    const tn = dispTrailN(g, 16);
    if (tn > 0) {
      for (let i = tn; i >= 1; i--) ghost('p1', ax - dir * i * 16, cy, 0.26 - i * 0.045);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 6; i++) {
        R(ax - dir * (15 + i * 10), cy - 14 + i * 6, 16 + i * 7, 1, A(lite, 0.34 - i * 0.045));
      }
      for (let i = 0; i < 14; i++) {
        R(lerp(x0, ax, fr(0, 1)), cy + fr(-24, 24), 1, 1, A(col, fr(0.2, 0.7)));
      }
      ctx.globalCompositeOperation = 'source-over';
      addSkidSafe(awx, col);
    } else {
      /* 被挡住：脚下一圈压缩气流 + 小尘土，远端一点不画 */
      const k = stepTo(q.t, q.f2, q.f3);
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(ax - dir * 4, GY + 4, 16 + k * 8, 4 + k * 2, A(lite, 0.45 * (1 - k * 0.7)), 26);
      for (let i = 0; i < 5; i++) R(ax - dir * fr(2, 18), GY - fr(0, 10), 1, 1, A(col, 0.5 * (1 - k)));
      ctx.globalCompositeOperation = 'source-over';
      if (k < 0.22) dust(ax, 4, 8);
    }
  }
  if (q.t >= q.f3 - 0.002) {
    const k = 1 - rc;
    if (moved) {
      groundMark(x1, col, 0.9 * k);
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(x1, GY + 4, 18 + rc * 32, 5 + rc * 6, A(lite, 0.5 * k), 44);
      ctx.globalCompositeOperation = 'source-over';
      if (rc < 0.15) { dust(x1, 8, 12); burst(x1, GY - 4, 6, [lite, col], 1.6, 340, 0.4); }
    } else {
      /* 0 位移：脚下压缩环，不铺落点法阵 */
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(x1, GY + 4, 10 + rc * 10, 3 + rc * 2, A(lite, 0.34 * k), 30);
      ctx.globalCompositeOperation = 'source-over';
      if (rc < 0.18) dust(x1, 3, 6);
    }
  }
}

/* ---- 原样来自 battle.html:1714-1770  ART.ex_longsword ---- */
ART.ex_longsword = function (q) {
  const g = q.g, ms = meleeSpan(g);
  /* 几何照搬 catalog/skills3-final.html：起点 = 本体所在格中点（cellCX(c1)），
     终点 = 覆盖末格中点（cellCX(g.e)）—— 与本页 meleeSpan 的 endX（末格右沿）
     不是同一个锚，定稿用的是格中点，这里按定稿取。 */
  const x0 = ms.x0, x1 = cellCX(g.e), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const hx0 = (hitFarX(g) !== null) ? hitFarX(g) : x1;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    chargeAt(x0 + 12, cy - 6, k, col, lite, 44);
    R(x0 + 10, cy - 16, 1, 10, A(lite, 0.2 + 0.5 * k));
    for (let i = 1; i <= 4; i++) {
      const x = x0 + i * CELL_W;
      if (x > x1 + 4) break;
      R(x, cy - 20, 1, 6, A(col, 0.20 * k));
    }
    disc(x0 + 18 + 8 * k, cy - 16, 2, A('#ffffff', 0.6 * k));
  }
  if (q.t >= q.f1) {
    const fade = 1 - 0.64 * rc;
    /* 双刀 = 定稿 skills3-final.html 的原版几何：两道**同时**起手的长斜斩，
       第一道自本体左上（cy−40）劈向右下（cy+22）、宽 10；
       第二道自本体左下（cy+34）撩向右上（cy−26）、宽 8。
       起点贴本体格中点偏移 +10，末端越过末格中点 +6，中间交叉成 X。
       时序：两道都用 sp/0.50 同步推进（原先是第二道延后 0.14，导致看起来像"横斩"）。 */
    const p1 = clamp(sp / 0.50, 0, 1);
    if (p1 > 0) slashSeg(x0 + 10, cy - 40, x1 + 6, cy + 22, p1, fade, { w: 10, col: col, lite: lite, seed: 11, steps: 44 });
    const p2 = clamp(sp / 0.50, 0, 1);
    if (p2 > 0) slashSeg(x0 + 10, cy + 34, x1 + 6, cy - 26, p2, fade, { w: 8, col: col, lite: lite, seed: 23, steps: 44 });
    if (sp > 0.15 && sp < 0.55) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 10; i++) {
        const u = fr(sp * 0.4, sp);
        R(lerp(x0, x1, u), lerp(cy - 40, cy + 22, u) + fr(-7, 7), 1, 1, A(lite, fr(0.1, 0.5) * fade));
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 1.8);
    if (hitPtsOf(g)) impactCore(hx0, cy, k, col, lite, 1);
    if (im < 0.30) radialBurst(hx0, cy, 12, 34, col, lite, 31);
    const hold = 1 - rc * 0.92;
    ctx.globalCompositeOperation = 'lighter';
    line(hx0 - 34, cy - 26, hx0 + 12, cy + 18, A('#ffffff', 0.8 * hold), 1);
    line(hx0 - 28, cy + 22, hx0 + 10, cy - 22, A('#ffffff', 0.6 * hold), 1);
    ctx.globalCompositeOperation = 'source-over';
    if (im > 0.05 && im < 0.3) {
      burst(hx0, cy, 12, [lite, col, Pal.white], 2.6, 460, 0.16);
      scar(hx0, cy - 4, 0.55, 40, lite);
      scar(hx0, cy + 2, -0.65, 32, lite);
    }
  }
}

/* ---- 原样来自 battle.html:1773-1812  ART.ex_dagger ---- */
ART.ex_dagger = function (q) {
  const g = q.g, ms = meleeSpan(g);
  const x0 = ms.x0, x1 = ms.endX, cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const hx0 = (hitFarX(g) !== null) ? hitFarX(g) : x1;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    chargeAt(x0 + 22, cy + 1, k * 0.9, col, lite, 20);
    R(x0 + 18, cy - 10, 8, 1, A(lite, 0.45 * k));
    R(x0 + 18, cy + 10, 8, 1, A(lite, 0.45 * k));
  }
  if (q.t >= q.f1) {
    const fade = 1 - 0.72 * rc;
    const p1 = clamp(sp / 0.34, 0, 1);
    const p2 = clamp((sp - 0.52) / 0.40, 0, 1);
    /* 匕首短刺：起点贴本体边缘、末端到覆盖格右沿（[0,1] → 约 1 格），不飘到远端 */
    /* 2026-11-15：横向收到原来的 1/3、纵向收到 2/3 —— 更立、更小 */
    const dgH = Math.round(29 * 2 / 3);
    const dgW = (x1 + 2 - ms.bodyX) / 3;
    if (p1 > 0) slashSeg(ms.bodyX, cy + dgH, ms.bodyX + dgW, cy - dgH, p1, fade, { w: 5, col: col, lite: lite, seed: 41, steps: 24 });
    if (p2 > 0) slashSeg(ms.bodyX, cy - dgH, ms.bodyX + dgW, cy + dgH, p2, fade, { w: 5, col: col, lite: lite, seed: 53, steps: 24 });
    if (sp < 0.18) {
      ctx.globalCompositeOperation = 'lighter';
      disc(x0 + 22, cy, 12 * (1 - sp / 0.18), A(col, 0.22 * fade));
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.2);
    if (hitPtsOf(g)) impactCore(hx0, cy, k, col, lite, 1);
    const hold = 1 - rc;
    ctx.globalCompositeOperation = 'lighter';
    line(hx0 - 8, cy - 16, hx0 + 8, cy + 14, A('#ffffff', 0.9 * hold), 1);
    line(hx0 - 7, cy + 15, hx0 + 7, cy - 14, A('#ffffff', 0.9 * hold), 1);
    ctx.globalCompositeOperation = 'source-over';
    if (im < 0.22) { radialBurst(hx0, cy, 8, 22, col, lite, 61); burst(hx0, cy, 8, [lite, Pal.white], 2.6, 300, 0.1); }
  }
}

/* ---- 原样来自 battle.html:1815-1863  ART.ex_whirl ---- */
ART.ex_whirl = function (q) {
  const g = q.g, cx = cellCX(g.c1), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl, acc = Pal.violet;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const R1 = CELL_W * 1.02, R2 = CELL_W * 0.66;

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const r = R1 * (1.3 - 0.3 * k);
      ellipseRing(cx, GY + 4, r, r * 0.19, A(i === 0 ? acc : col, 0.16 * k), 40);
    }
    ctx.globalCompositeOperation = 'source-over';
    chargeAt(cx, cy, k, col, lite, 32);
    R(cx - R2 * 0.9, cy - 1, R2 * 0.8 * k, 2, A(lite, 0.4 * k));
  }
  if (q.t >= q.f1) {
    const fade = 1 - 0.66 * rc;
    bladeArc(cx, cy, R1, R1 * 0.45, -Math.PI * 0.55, Math.PI * 1.45, sp, acc, lite,
      { w: 13, steps: 70, fade: fade, seed: 71, dark: Pal.magdd });
    bladeArc(cx, cy, R2, R2 * 0.45, Math.PI * 0.85, Math.PI * 2.55, clamp(sp - 0.10, 0, 1), col, lite,
      { w: 9.5, steps: 62, fade: fade * 0.9, seed: 83 });
    ctx.globalCompositeOperation = 'lighter';
    ellipseRing(cx, GY + 4, R1 * (0.45 + sp * 0.72), 5 + sp * 5, A(lite, 0.32 * fade), 48);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 1.9);
    /* 冲击点 = 真实命中 atX（贴脸时就在角色身边那一格），没有命中才退回两侧兜底 */
    const hs = hitPtsOf(g), pts = [];
    if (hs) {
      for (let i = 0; i < hs.length; i++) if (pts.indexOf(hs[i].x) < 0) pts.push(hs[i].x);
    }
    if (!pts.length) { pts.push(cx + (g.hi || 1) * CELL_W); pts.push(cx - CELL_W); }
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i], fwd = (px >= cx) ? 1 : -1;
      impactCore(px, cy, i === 0 ? k : k * 0.75, fwd > 0 ? col : acc, lite, fwd);
      if (im < 0.26) radialBurst(px, cy, fwd > 0 ? 10 : 8, fwd > 0 ? 30 : 24, fwd > 0 ? col : acc, lite, fwd > 0 ? 91 : 97);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 14; i++) {
      const a = i * 0.449;
      R(cx + Math.cos(a) * (R1 + im * 24), cy + Math.sin(a) * (R1 * 0.45 + im * 14), 2, 1, A(lite, 0.55 * (1 - im)));
    }
    ctx.globalCompositeOperation = 'source-over';
    if (im < 0.3) dust(cx, 10, 44, '#1d3d4c');
  }
}

/* ---- 原样来自 battle.html:1871-2001  ART.ex_hammer ---- */
ART.ex_hammer = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e), cy = CY0;
  const cyan = Pal.cyan, lite = Pal.cyanl, amber = Pal.amber;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const LX = x0 + Math.round(96 * SC);      /* 范围正中：前方 1.5 格 */
  const LAND = GY - 16;
  const SKY = 248;                          /* 从屏幕一半高度生成 */

  /* 锤：头朝下、柄朝上；暗芯 + 霓虹描边 + 能量线 */
  function mace(hx, hy, sc, ga, alpha) {
    const hw = 30 * sc, hh = 16 * sc;
    const span = function (dy) {
      const v = clamp(dy / hh, -1, 1);
      return Math.round(hw * Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(v), 2.9))));
    };
    const top = Math.round(hy - hh), bot = Math.round(hy + hh);
    const w0 = span(0);
    for (let y = top - 6; y > top - 12 - 54 * sc; y -= 5) {
      R(hx - 2, y, 4, 5, A('#08131b', 0.95 * alpha));
      R(hx - 2, y, 4, 1, A(cyan, 0.55 * alpha));
      R(hx - 1, y + 2, 1, 2, A(lite, 0.30 * alpha));
    }
    for (let y = top; y <= bot; y++) {
      const w = span(y - hy);
      if (w <= 0) continue;
      R(hx - w, y, w * 2, 1, A('#08131b', 0.96 * alpha));
    }
    for (let y = top; y <= bot; y++) {
      const w = span(y - hy);
      if (w <= 0) continue;
      R(hx - w, y, 2, 1, A(cyan, 0.80 * alpha));
      R(hx + w - 1, y, 1, 1, A(cyan, 0.45 * alpha));
    }
    R(hx - w0, top, w0 * 2, 1, A(lite, 0.85 * alpha));
    R(hx - w0, bot, w0 * 2, 1, A(Pal.cyand, 0.9 * alpha));
    R(hx - w0 + 4, hy, (w0 - 4) * 2, 2, A(amber, (0.30 + ga) * alpha));
    R(hx - w0 + 4, hy + 3, (w0 - 4) * 2, 1, A(lite, (0.16 + ga) * alpha));
    for (let i = 0; i < 3; i++) {
      R(hx - w0 + 7 + i * 7, top + 5, 2, Math.max(1, hh * 2 - 12 - i * 3), A(cyan, 0.22 * alpha));
    }
    R(hx - 4, bot, 8, 3, A(cyan, 0.75 * alpha));
    R(hx - 1, bot + 3, 2, 3, A(lite, 0.65 * alpha));
    if (ga > 0.005) {
      ctx.globalCompositeOperation = 'lighter';
      R(hx - w0, top, w0 * 2, hh * 2, A(cyan, 0.06 + ga));
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    const hy = SKY - easeOut(k) * 8 + Math.sin(time * 0.006) * 2;
    mace(LX, hy, 0.9, 0.02 * k, Math.min(1, k * 3));
    ctx.globalCompositeOperation = 'lighter';
    R(LX, hy + 18, 1, Math.max(0, LAND - hy - 18), A(cyan, 0.10 * k));
    ellipseRing(LX, GY + 3, 16 + 4 * Math.sin(time * 0.01), 5, A(cyan, 0.35 * k), 30);
    ellipseRing(LX, GY + 3, 26, 7, A(amber, 0.18 * k), 30);
    ctx.globalCompositeOperation = 'source-over';
    if (k > 0.5) chargeAt(LX, LAND - 24, (k - 0.5) / 0.5, cyan, lite, 20);
  }
  if (q.t >= q.f1 && q.t < q.f2) {
    const p = easeIn(sp);
    const hy = lerp(SKY - 6, LAND, p);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 1; i <= 4; i++) {
      R(LX - 30 + i * 3, hy - 66 - i * 12, 60 - i * 6, 40, A(cyan, 0.09 * (1 - i / 5)));
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 1; i <= 4; i++) R(LX - 1, hy - 36 - i * 14, 2, 10, A(cyan, 0.22 / i));
    mace(LX, hy, 0.9 + p * 0.12, 0.04 + 0.06 * p, 1);
  }
  if (q.t >= q.f2) {
    const hold = 1 - 0.82 * rc;
    const drop = Math.min(1, im * 7);
    mace(LX, LAND + drop * 4, 1.02, 0.03 * (1 - rc), 1);

    /* 落点的矩形冲击波（方块框，向外扩散）
       rings/parts/numbers 是在**非镜像空间**里画的（drawFx 在 withMirror 外面），
       所以在 ART 里 push 出去的坐标必须过一次 MXS：镜像态 → W - x */
    if (im < 0.4) {
      rings.push({ x: MXS(LX), y: GY - 6, r: 5, rm: 74, rr: 5, life: 0, max: 460, col: lite, style: 'square' });
      rings.push({ x: MXS(LX), y: GY - 6, r: 5, rm: 110, rr: 5, life: 0, max: 560, col: cyan, style: 'square' });
    }
    for (let i = 0; i < 3; i++) {
      const s2 = Math.round(12 + i * 16 + Math.min(1, im * 1.9) * 96);
      const a = (0.62 - i * 0.16) * (1 - Math.min(1, im * 0.95));
      R(LX - s2, GY - 8, s2 * 2, 2, A(i ? amber : lite, a));
      R(LX - s2, GY + 3, s2 * 2, 2, A(i ? amber : lite, a * 0.75));
      R(LX - s2, GY - 8, 2, 12, A(i ? amber : lite, a * 0.9));
      R(LX + s2, GY - 8, 2, 12, A(i ? amber : lite, a));
    }
    /* 裂纹 */
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 11; i++) {
      const a = -Math.PI * 0.62 + i * 0.135;
      const L = Math.min(1, im * 2.2) * (30 + (i % 3) * 22);
      line(LX, GY + 2, LX + Math.cos(a) * L, GY + 2 + Math.sin(a) * L * 0.42, A(i % 2 ? cyan : lite, 0.45 * hold), 1);
    }
    /* 冲击波锋面扫到目标格 */
    const fw = clamp(im / 0.42, 0, 1);
    const wx = lerp(LX, x1 + 12, easeOut(fw));
    if (fw < 1) {
      ctx.globalCompositeOperation = 'lighter';
      R(LX, GY - 5, Math.max(1, wx - LX), 10, A(cyan, 0.18 * (1 - fw * 0.5)));
      ctx.globalCompositeOperation = 'source-over';
      R(wx - 2, GY - 11, 4, 21, A(lite, 0.85 * (1 - fw * 0.3)));
      R(wx - 4, GY - 5, 8, 9, A(cyan, 0.5));
    }
    ctx.globalCompositeOperation = 'source-over';
    if (im < 0.44) {
      impactCore(LX, GY - 12, Math.min(1, im * 2.6), cyan, lite, 1);
      burst(LX, GY - 6, 18, [cyan, lite, Pal.white], 3.2, 520, 0.5);
      dust(LX, 18, 30, '#123240');
    }
    if (fw >= 0.98) {
      const ag = clamp((im - 0.42) / 0.30, 0, 1);
      if (ag < 1) {
        impactCore(x1, cy - 2, ag, cyan, lite, 1);
        if (ag < 0.3) burst(x1, cy, 12, [cyan, lite], 2.6, 400, 0.3);
      }
    }
    if (im > 0.3) {
      for (let i = 0; i < 3; i++) {
        const a = time * 0.007 + i * 2.094;
        const sx = x1 + Math.cos(a) * 22, sy = cy - 34 + Math.sin(a) * 7;
        poly([[sx, sy - 3], [sx + 3, sy], [sx, sy + 3], [sx - 3, sy]], A(lite, 0.85 * hold));
      }
      textC('STUN', x1, cy - 70, 1, A(amber, 0.85 * hold));
    }
  }
}

/* ---- 原样来自 battle.html:2008-2070  ART.ex_pierce ---- */
ART.ex_pierce = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e), xe = cellCX(g.e), cy = CY0;
  const col = Pal.violet, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  function drill(x, y, spin, a) {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 5; i++) {
      const u = i / 5;
      const w = 3.2 + i * 2.2;
      const xx = x - i * 4.5;
      poly([[xx + 4, y], [xx - 3, y - w], [xx - 3, y + w]],
        A(i === 0 ? '#ffffff' : mixC(col, lite, 0.4 * (1 - u)), a * (1 - u * 0.45)));
    }
    const tipR = 5 + Math.sin(spin) * 1.4;
    for (let k = 0; k < 3; k++) {
      const a2 = spin + k * 2.094;
      line(x + 4, y, x + 4 + Math.cos(a2) * tipR, y + Math.sin(a2) * tipR, A(lite, a), 1);
    }
    R(x + 2, y, 2, 1, A('#ffffff', a));
    ctx.globalCompositeOperation = 'source-over';
  }
  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    drill(x0 + 20, cy, time * 0.016, 0.5 + 0.5 * k);
    chargeAt(x0 + 20, cy, k, col, lite, 30);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) R(xe - 2, cy - 14 + i * 10, 3, 6, A(col, 0.25 * k));
    ctx.globalCompositeOperation = 'source-over';
  }
  if (q.t >= q.f1) {
    const xh = lerp(x0 + 22, x1, easeIn(sp));
    const fade = 1 - clamp((rc - 0.2) / 0.7, 0, 1);
    const rtP = 1 - Math.pow(1 - rc, 2.4);
    drill(xh, cy, time * 0.022, 0.95 * fade);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 22; i++) {
      const u = i / 22;
      const xx = xh - 8 - u * (xh - x0 - 22) * (1 - rtP);
      if (xx < x0 + 20) break;
      R(xx, cy + Math.sin(u * 12 + time * 0.02) * (4 + u * 6), 2, 2, A(col, (1 - u) * 0.5 * fade));
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.2);
    impactCore(xe, cy, k, col, lite, 1);
    if (im < 0.26) radialBurst(xe, cy, 11, 32, col, lite, 131);
    const hold = 1 - rc;
    for (let i = 0; i < 3; i++) {
      const d = easeOut(k) * (16 + i * 11);
      const px2 = xe - d * 0.5, py2 = cy - 14 + i * 12 - d * 0.55;
      const s = 5 - i;
      R(px2 - s / 2, py2, s, s + 2, A(i % 2 ? col : Pal.steel, 0.9 * hold));
      R(px2 - s / 2, py2, s, 1, A(lite, 0.8 * hold));
    }
    ctx.globalCompositeOperation = 'lighter';
    disc(xe, cy, 5, A(col, 0.35 * hold));
    disc(xe, cy, 11, A(col, 0.10 * hold));
    ctx.globalCompositeOperation = 'source-over';
    if (im < 0.22) burst(xe, cy, 10, [col, lite], 2.4, 380, 0.1);
  }
}

/* ---- 原样来自 battle.html:2074-2112  ART.ex_rapid ---- */
ART.ex_rapid = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const N = 3;
  const run = stepTo(q.t, q.f1, q.f3);
  const FIRE = [0.00, 0.15, 0.30];
  const LAND = [0.30, 0.46, 0.62];

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    for (let i = 0; i < N; i++) R(x0 + 20 + 6 * k, cy - 13 + i * 13, 3, 2, A(lite, 0.4 + 0.5 * k));
    chargeAt(x0 + 18, cy, k * 0.7, col, lite, 20);
  }
  if (q.t >= q.f1) {
    for (let i = 0; i < N; i++) {
      const y = cy - 13 + i * 13;
      const p = clamp((run - FIRE[i]) / (LAND[i] - FIRE[i]), 0, 1);
      if (p > 0 && p < 0.999) {
        const xh = lerp(x0 + 22, x1, easeOut(p));
        bladeLine(Math.max(x0 + 22, xh - 44), xh, y, 1, i === 1 ? lite : col, lite, 2.0, 1, 1 - Math.pow(1 - p, 2.2));
        poly([[xh + 8, y], [xh - 2, y - 3], [xh - 6, y], [xh - 2, y + 3]], A(lite, 0.95));
        if (p < 0.18) {
          ctx.globalCompositeOperation = 'lighter';
          disc(x0 + 22, y, 11, A(col, 0.28 * (1 - p / 0.18)));
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      const age = clamp((run - LAND[i]) / 0.20, 0, 1);
      if (age > 0 && age < 1) {
        impactCore(x1, y, age, col, lite, 1);
        if (age < 0.3) burst(x1, y, 5, [col, lite], 2.0, 300, 0.12);
      }
    }
  }
  if (q.t >= q.f3) {
    for (let i = 0; i < N; i++) R(x0 + 26 - i * 4, cy + 14 + i, 2, 1, A(col, 0.25 * (1 - rc)));
  }
}

/* ---- 原样来自 battle.html:2115-2172  ART.ex_scatter ---- */
ART.ex_scatter = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl, acc = Pal.amber;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const N = 5;

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    for (let i = 0; i < N; i++) {
      const a = (i - (N - 1) / 2) / N * 1.1;
      line(x0 + 22, cy, x0 + 22 + Math.cos(a) * (x1 - x0 - 10), cy + Math.sin(a) * (x1 - x0 - 10) * 0.42, A(col, 0.10 + 0.16 * k), 1);
    }
    chargeAt(x0 + 20, cy, k, col, lite, 26);
  }
  if (q.t >= q.f1) {
    const fade = 1 - 0.66 * rc;
    for (let i = 0; i < N; i++) {
      const a = (i - (N - 1) / 2) / N * 1.05;
      const p = easeOut(sp);
      if (p >= 0.999) continue;
      const d = (x1 - x0) * p;
      const px2 = x0 + 22 + Math.cos(a) * d, py2 = cy + Math.sin(a) * d * 0.42;
      const tx2 = px2 - Math.cos(a) * 14, ty2 = py2 - Math.sin(a) * 5;
      line(tx2, ty2, px2, py2, A(i % 2 ? lite : col, 0.85 * fade), 2);
      R(px2 - 1, py2 - 1, 2, 2, A('#ffffff', 0.9 * fade));
    }
    if (sp < 0.26) {
      const f = 1 - sp / 0.26;
      ctx.globalCompositeOperation = 'lighter';
      poly([[x0 + 20, cy - 3], [x0 + 20 + 40 * f, cy - 20 * f], [x0 + 20 + 50 * f, cy], [x0 + 20 + 40 * f, cy + 20 * f], [x0 + 20, cy + 3]], A(acc, 0.32 * f));
      disc(x0 + 22, cy, 16 * f, A(lite, 0.5 * f));
      ctx.globalCompositeOperation = 'source-over';
      for (let i = 0; i < 10; i++) {
        const a = fr(-0.5, 0.5);
        R(x0 + 24 + Math.cos(a) * fr(6, 40), cy + Math.sin(a) * fr(2, 16), 2, 1, A(lite, 0.7 * f));
      }
    }
  }
  if (q.t >= q.f2) {
    for (let i = 0; i < N; i++) {
      const ai = (i - (N - 1) / 2) / N * 1.05;
      const hx = x1 + Math.cos(ai) * 14, hy = cy + Math.sin(ai) * 32;
      const kk = clamp(im * 1.9 - i * 0.04, 0, 1);
      if (kk > 0 && kk < 1) {
        impactCore(hx, hy, kk, col, lite, 1);
        if (kk < 0.32) burst(hx, hy, 4, [col, lite, acc], 2.2, 320, 0.22);
      }
    }
    if (im < 0.3) radialBurst(x1, cy, 10, 28, col, lite, 151);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 7; i++) {
      const a = -0.5 + i * 0.16;
      R(x1 - Math.cos(a) * (10 + im * 34), cy + Math.sin(a) * (10 + im * 22), 3, 1, A(i % 2 ? lite : acc, 0.6 * (1 - im)));
    }
    ctx.globalCompositeOperation = 'source-over';
    if (im < 0.3) { burst(x1, cy, 12, [col, lite, acc], 3.0, 380, 0.24); dust(x1, 6, 10); }
  }
}

/* ---- 原样来自 battle.html:2175-2235  ART.ex_snipe ---- */
ART.ex_snipe = function (q) {
  const g = q.g, x0 = cellCX(g.c1), x1 = cellCX(g.e), cy = CY0;
  const col = Pal.cyan, lite = '#ffffff';
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    R(0, 0, W, H, A('#02030a', 0.30 * easeIn(k)));
    aimLine(x0 + 24, cy, x1, cy, lite, 0.14 + 0.30 * k, 0);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      ellipseRing(x0 + 24, cy, Math.max(3, 26 - i * 6 - 16 * k), Math.max(2, 14 - i * 3 - 8 * k), A(lite, 0.20 + 0.3 * k), 30);
    }
    disc(x0 + 24, cy, 3 + 7 * k, A('#ffffff', 0.4 + 0.5 * k));
    ctx.globalCompositeOperation = 'source-over';
    if (k > 0.55) chargeAt(x0 + 24, cy, (k - 0.55) / 0.45, col, lite, 22);
  }
  if (q.t >= q.f1) {
    const cut = q.f2 + (q.f3 - q.f2) * 0.42;
    const a = q.t < cut ? 1 : Math.max(0, 1 - stepTo(q.t, cut, q.f3) * 0.95);
    if (a > 0.02) {
      const rtS = q.t < cut ? 0 : 1 - Math.pow(1 - stepTo(q.t, cut, q.f3), 2.6);
      const bx0 = x0 + 24 + rtS * (x1 - x0 - 30);
      const bwS = Math.max(1, x1 - bx0);
      ctx.globalCompositeOperation = 'lighter';
      R(bx0, cy - 9, bwS, 18, A(col, 0.09 * a));
      R(bx0, cy - 4, bwS, 8, A(col, 0.18 * a));
      ctx.globalCompositeOperation = 'source-over';
      R(bx0, cy - 2, bwS, 4, A(lite, 0.92 * a));
      R(bx0, cy - 1, bwS, 2, A('#ffffff', a));
    }
    if (im < 0.5) {
      const t2 = im / 0.5;
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(x0 + 26, cy, 10 + t2 * 26, 12 + t2 * 20, A(lite, 0.5 * (1 - t2)), 32);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (im < 0.3) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) {
        const d = fr(4, 96) * easeOut(im);
        R(x0 + 26 + d, cy + fr(-1.5, 1.5), 4, 1, A(lite, 0.6 * (1 - im)));
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.4);
    impactCore(x1, cy, k, col, lite, 1);
    if (im < 0.22) radialBurst(x1, cy, 14, 42, col, lite, 173);
    const hold = 1 - rc * 0.85;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
      const a2 = -1.2 + i * 0.8;
      line(x1, cy, x1 + Math.cos(a2) * 40 * (0.4 + im), cy + Math.sin(a2) * 40 * (0.4 + im), A(i % 2 ? lite : col, 0.45 * hold), 1);
    }
    R(x1 - 2, cy - 36, 3, 72, A(col, 0.20 * hold));
    R(x1, cy - 36, 1, 72, A(lite, 0.5 * hold));
    ctx.globalCompositeOperation = 'source-over';
  }
}

/* ---- 原样来自 battle.html:2238-2294  ART.ex_fireball ---- */
ART.ex_fireball = function (q) {
  const g = q.g, x0 = cellCX(g.c1), xt = cellCX(g.T), cy = CY0;
  const amber = Pal.amber, hot = '#ff6a2a', lite = '#ffe2a8';
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    const ox = x0 + 16, oy = cy - 6;
    chargeAt(ox, oy, k, amber, lite, 30);
    disc(ox, oy, 3 + 6 * k, A(hot, 0.55 + 0.35 * k));
    disc(ox, oy, 1 + 3 * k, A('#ffffff', 0.8));
    for (let i = 0; i < 3; i++) {
      const a = time * 0.008 + i * 2.094;
      R(ox + Math.cos(a) * (8 + 4 * k), oy + Math.sin(a) * (7 + 3 * k), 2, 2, A(lite, 0.85));
    }
  }
  if (q.t >= q.f1 && q.t < q.f2 + (q.f3 - q.f2) * 0.06) {
    const u = clamp(sp, 0.001, 1);
    const px2 = lerp(x0 + 18, xt, u);
    const py2 = cy - 6 - Math.sin(Math.PI * u) * 84;
    for (let i = 0; i < 14; i++) {
      const uu = clamp(u - i * 0.035, 0, 1);
      R(lerp(x0 + 18, xt, uu) + fr(-2, 2), cy - 6 - Math.sin(Math.PI * uu) * 84 + fr(-2, 2), 2, 2, A(i % 3 ? hot : lite, 0.5 * (1 - i / 14)));
    }
    disc(px2, py2, 8, A(hot, 0.30));
    disc(px2, py2, 4, A(amber, 0.85));
    disc(px2, py2, 2, A('#ffffff', 0.95));
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 1.7);
    const fade = 1 - rc * 0.75;
    for (let i = -g.area[1]; i <= g.area[1]; i++) {
      const x = xt + i * CELL_W;
      const h = (26 + Math.sin(time * 0.02 + i) * 8) * clamp(im * 3, 0, 1) * fade;
      for (let yy = 0; yy < h; yy += 3) {
        const w = Math.max(1, Math.round(9 * (1 - yy / h) + 2));
        R(x - w / 2 + Math.sin(yy * 0.4 + time * 0.02) * 2, GY - yy, w, 2, A(yy > h * 0.6 ? amber : hot, (0.55 - yy / h * 0.4) * fade));
      }
      R(x - 12, GY - 1, 24, 2, A(amber, 0.5 * fade));
    }
    impactCore(xt, GY - 10, k, hot, lite, 1);
    if (im < 0.34) {
      burst(xt, GY - 8, 16, [hot, amber, lite], 3.0, 520, -0.05);
      radialBurst(xt, GY - 8, 12, 34, hot, lite, 191);
      rings.push({ x: MXS(xt), y: GY + 2, r: 6, rm: 56, rr: 6, life: 0, max: 480, col: amber, style: 'ellipse' });
    }
    if (im > 0.12) {
      const ex = cellCX(g.e);
      for (let i = 0; i < 3; i++) {
        const ph = clamp(im * 1.3 - i * 0.3, 0, 1);
        if (ph <= 0) continue;
        R(ex - 6 + i * 5, cy + 6 - ph * 30, 2, 4, A(hot, 0.7 * (1 - ph)));
        R(ex - 5 + i * 5, cy + 4 - ph * 30, 3, 2, A(lite, 0.5 * (1 - ph)));
      }
    }
  }
}

/* ---- 原样来自 battle.html:2298-2350  ART.ex_rain ---- */
ART.ex_rain = function (q) {
  const g = q.g, xt = cellCX(g.T);
  const col = Pal.steel, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const N = 9;
  const span = (g.area[1] - g.area[0] + 1) * CELL_W;
  const run = stepTo(q.t, q.f1, q.f3);
  const L = [];
  for (let i = 0; i < N; i++) {
    const slot = (i + 0.5) / N;
    L.push({
      x: xt + (slot - 0.5) * span * 0.86 + (_h1(i, 617) - 0.5) * span * 0.05,
      d: 0.03 + i * (0.56 / N) + _h1(i, 631) * 0.02,
      f: 0.22,
      s: 0.75 + _h1(i, 641) * 0.55
    });
  }

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    for (let i = 0; i < N; i++) {
      ellipseRing(L[i].x, GY + 4, 9, 3, A(col, 0.30 * k), 18);
      R(L[i].x, 104, 1, 46, A(col, 0.08 + 0.12 * k));
    }
    aimLine(xt - span / 2, 100, xt + span / 2, 100, lite, 0.18 * k, q.t);
    for (let i = 0; i < 6; i++) R(xt - span / 2 + fr(0, span), 54 - k * 36, 1, 8, A(lite, 0.3 * k));
  }
  if (q.t >= q.f1) {
    for (let i = 0; i < N; i++) {
      const a = L[i];
      const p = clamp((run - a.d) / a.f, 0, 1);
      if (p > 0 && p < 0.999) {
        const y = lerp(44, GY - 6, p * p);
        const hh = Math.round(18 * a.s);
        R(a.x - 1, y - hh, 2, hh, A(lite, 0.9));
        R(a.x - 2, y - 5, 5, 6, A(col, 0.9));
        R(a.x - 3, y - 1, 7, 1, A(lite, 0.7));
        for (let k2 = 1; k2 <= 4; k2++) R(a.x, y - hh - k2 * 7, 1, 5, A(col, 0.30 / k2));
      }
      const age = clamp((run - (a.d + a.f)) / 0.20, 0, 1);
      if (age > 0 && age < 1) {
        impactCore(a.x, GY - 8, age, col, lite, 1);
        if (age < 0.25) dust(a.x, 3, 8, '#243542');
      }
      if (age > 0) {
        const fade = 1 - rc * 0.9;
        R(a.x, GY - 14, 1, 15, A(lite, 0.7 * fade));
        R(a.x - 2, GY - 17, 5, 2, A(col, 0.8 * fade));
        R(a.x - 3, GY - 15, 7, 1, A(lite, 0.5 * fade));
      }
    }
  }
}

/* ---- 原样来自 battle.html:2353-2425  ART.ex_vine ---- */
ART.ex_vine = function (q) {
  const g = q.g, tx2 = cellCX(g.e), cy = CY0;
  const green = Pal.acid, deep = '#3f6b06', lite = Pal.acidl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    ctx.globalCompositeOperation = 'lighter';
    ellipseRing(tx2, GY + 4, 8 + 22 * k, 3 + 7 * k, A(green, 0.30 * k), 30);
    for (let i = 0; i < 8; i++) {
      const a = i * 0.785 + k * 1.6;
      R(tx2 + Math.cos(a) * (26 - 20 * k), GY - Math.sin(a) * (10 - 8 * k), 2, 2, A(lite, 0.5 * k));
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 5; i++) {
      const a = -1.9 + i * 0.42;
      line(tx2, GY + 3, tx2 + Math.cos(a) * 16 * k, GY + 3 + Math.sin(a) * 8 * k, A(deep, 0.8 * k), 1);
    }
  }
  if (q.t >= q.f1) {
    const grow = easeIn(sp);
    const topY = lerp(GY - 2, cy - 14, grow);
    for (let y = GY; y > topY; y -= 3) {
      const u = (GY - y) / Math.max(1, GY - topY);
      const x = tx2 + Math.sin(u * 5 + time * 0.006) * (4 + 6 * (1 - u));
      R(x - 1, y, 3, 3, A(deep, 0.95));
      R(x - 1, y - 1, 2, 1, A(green, 0.8));
      if (Math.floor(u * 9) !== Math.floor((u + 0.02) * 9) && u > 0.15) {
        const side = Math.floor(u * 9) % 2 ? 1 : -1;
        R(x + side * 3, y - 2, 4, 2, A(green, 0.85));
        R(x + side * 5, y - 3, 2, 1, A(lite, 0.7));
      }
    }
    R(tx2 - 4, topY - 2, 9, 3, A(lite, 0.9));

  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.0);
    const hold = 1 - rc * 0.8;
    for (let i = 0; i < 3; i++) {
      const r = 30 - i * 6 - k * 6;
      const ang = time * 0.003 * (i % 2 ? -1 : 1);
      for (let a = 0; a < PI2; a += 0.06) {
        const rr = r * (0.9 + 0.12 * Math.sin(a * 3 + i));
        R(tx2 + Math.cos(a + ang) * rr, cy + Math.sin(a + ang) * rr * 0.82, 2, 2, A(i % 2 ? green : deep, 0.8 * hold));
      }
    }
    for (let i = 0; i < 7; i++) {
      const a = i * 0.897 + time * 0.002;
      R(tx2 + Math.cos(a) * 22, cy + Math.sin(a) * 18, 2, 2, A(lite, 0.8 * hold));
    }
    for (let arm = 0; arm < 3; arm++) {
      const a0 = -1.35 + arm * 1.15;
      for (let s2 = 0; s2 <= 10; s2++) {
        const u = s2 / 10;
        const ax2 = tx2 + Math.sin(a0) * (28 * (1 - u * 0.30)) + Math.sin(u * 6 + arm) * 2;
        const ay2 = GY - u * (GY - cy) * 0.86;
        R(ax2 - 1, ay2, 3, 3, A(u > 0.72 ? green : deep, 0.85 * hold));
      }
    }
    const sq2 = 1 - 0.15 * Math.sin(Math.min(1, im * 2) * Math.PI);
    for (let i = 0; i < 2; i++) {
      ellipseRing(tx2, cy, (27 - i * 7) * sq2, (23 - i * 6) * sq2, A(i ? lite : green, 0.5 * hold), 20);
    }
    textC('BOUND 2', tx2, cy - 82, 1, A(green, 0.7 * hold));
    textC('ROOT', tx2, cy - 66, 1, A(green, 0.8 * hold));
    if (im < 0.18) burst(tx2, cy, 8, [green, lite], 1.6, 420, 0.1);
    if (rc > 0.5) {
      const k3 = (rc - 0.5) / 0.5;
      R(tx2 - 2, GY - (1 - k3) * 40, 4, (1 - k3) * 40, A(deep, 0.8));
    }
  }
}

/* ---- 原样来自 battle.html:2428-2511  ART.ex_curse ---- */
ART.ex_curse = function (q) {
  const g = q.g, xt = cellCX(g.T), cy = CY0;
  const col = Pal.violet, acc = Pal.mag, lite = Pal.magl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const span = (g.area[1] - g.area[0] + 1) * CELL_W;

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    const r = 34;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 6; i++) {
      const a0 = i * (PI2 / 6), a1 = a0 + (PI2 / 6) * clamp(k * 1.6 - i * 0.1, 0, 1);
      for (let a = a0; a < a1; a += 0.05) R(xt + Math.cos(a) * r, GY + 4 + Math.sin(a) * r * 0.30, 1, 1, A(col, 0.7));
    }
    for (let i = 0; i < 3; i++) {
      const a0 = -Math.PI / 2 + i * (PI2 / 3) + time * 0.001;
      const a1 = a0 + (PI2 / 3) * clamp(k * 1.4 - i * 0.12, 0, 1);
      for (let a = a0; a < a1; a += 0.05) R(xt + Math.cos(a) * r * 0.55, GY + 4 + Math.sin(a) * r * 0.17, 1, 1, A(acc, 0.55));
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 6; i++) {
      const ph = ((k * 1.4 + i * 0.16) % 1);
      const x = xt - span * 0.4 + (i / 6) * span * 0.8;
      R(x, GY - 6 - ph * 40, 1, 4, A(acc, 0.6 * (1 - ph) * k));
    }
  }
  if (q.t >= q.f1) {
    const fade = 1 - rc * 0.85;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 16; i++) {
      const y = GY - 6 - i * 6;
      const w = span * (0.5 + 0.1 * Math.sin(time * 0.004 + i * 0.5)) * (1 - i / 22);
      R(xt - w / 2, y, w, 2, A(col, (0.06 + 0.05 * (1 - i / 16)) * fade * sp));
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 8; i++) {
      const ph = ((sp * 1.3 + i * 0.14) % 1);
      const x = xt + Math.sin(i * 2.1) * span * 0.42;
      const y = GY - 4 - ph * 76;
      const sz = i % 3 === 0 ? 2 : 1;
      R(x, y, sz, sz, A(i % 2 ? acc : lite, 0.85 * (1 - ph) * fade));
      R(x - 1, y + 2, 3, 1, A(col, 0.5 * (1 - ph) * fade));
    }
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.2);
    const hold = 1 - rc * 0.85;
    const ex = cellCX(g.e);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      const r = 26 + i * 5;
      const pts = regPolyPts(ex, cy, r, i ? 3 : 6, time * (i ? -0.0015 : 0.0012), r * 0.8);
      strokePoly(pts, A(i ? acc : col, 0.55 * k * hold), 1);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 3; i++) {
      const a = -1.1 + i * 1.1;
      const d = easeOut(k) * (12 + i * 8);
      const px2 = ex + Math.cos(a) * d, py2 = cy - 8 + Math.sin(a) * d * 0.8 + rc * 26;
      R(px2 - 3, py2 - 4, 6, 9, A(Pal.steel, 0.75 * hold));
      R(px2 - 3, py2 - 4, 6, 1, A(lite, 0.7 * hold));
      if (i % 2) R(px2 - 3, py2, 6, 1, A('#05060c', 0.8 * hold));
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 24; i++) {
      const yy = GY - 4 - i * 3.2;
      const ww2 = Math.max(2, (16 - i * 0.55) * (0.5 + 0.7 * k) * hold);
      R(ex - ww2 / 2, yy, ww2, 2, A(col, 0.26 * hold * (1 - i / 24)));
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 10; i++) {
      const ph = ((im * 1.4 + i * 0.11) % 1);
      const xx = ex + Math.sin(i * 1.7 + time * 0.003) * 26;
      R(xx, cy - 44 + ph * 44, 2, 3, A(i % 3 ? col : acc, 0.5 * (1 - ph) * hold));
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const rr2 = 26 + i * 9 + Math.sin(time * 0.004 + i) * 2;
      ellipseRing(ex, cy + 4, rr2, rr2 * 0.7, A(col, (0.16 - i * 0.035) * hold), 30);
    }
    ctx.globalCompositeOperation = 'source-over';
    textC('DEF-4', ex, cy - 64, 1, A(acc, 0.85 * hold));
  }
}

/* ---- 原样来自 battle.html:2514-2576  ART.ex_bash ---- */
ART.ex_bash = function (q) {
  const g = q.g, x0 = dispStart(g), x1 = dispLand(g), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl, steel = Pal.steel;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const ax = liveX('p1');
  const dir = g.dir || 1;
  const moved = dispMoved(g);
  const hitX = hitFarX(g);                       /* 命中点 = bulletHits[].atX */
  const shX = x1 + dir * 24;                     /* 盾牌跟着真实落点走 */

  function shield(x, y, a, s) {
    const pts = regPolyPts(x, y, 22 * s, 6, 0, 26 * s);
    poly(pts, A('#0a1a22', 0.75 * a));
    strokePoly(pts, A(lite, 0.9 * a), 1);
    strokePoly(regPolyPts(x, y, 14 * s, 6, 0, 17 * s), A(col, 0.6 * a), 1);
    R(x - 2 * s, y - 8 * s, 4 * s, 16 * s, A(col, 0.22 * a));
    R(x - 1, y - 8 * s, 2, 16 * s, A(lite, 0.55 * a));
  }
  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    shield(x0 + dir * 26 + k * 6, cy + 7, 0.4 + 0.6 * k, 0.5 + 0.5 * k);
    chargeAt(x0 + dir * 26, cy, k, col, lite, 26);
    groundMark(x0, col, 0.4 + 0.4 * k);
  }
  if (q.t >= q.f1 && q.t < q.f2 + 0.001) {
    const bx = ax + dir * 26;
    shield(bx, cy + 7, 1, 1.05);
    /* 拖影 = 实际位移长度，被挡住就只剩原地一帧 */
    const tn = dispTrailN(g, 16);
    for (let i = tn; i >= 1; i--) ghost('p1', ax - dir * i * 16, cy, 0.24 - i * 0.045);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 8; i++) R(bx - dir * (30 + i * 9), cy - 12 + i * 4, 18, 1, A(lite, 0.30 - i * 0.03));
    ctx.globalCompositeOperation = 'source-over';
    addSkidSafe(liveWX('p1'), col);
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.0);
    /* 冲击落在接触点（命中 atX）；没命中就落在盾牌自己的位置 */
    const bxI = (hitX !== null) ? hitX : shX;
    shield(shX, cy + 7, 1 - rc, 1.05);
    const sq = moved ? 1 : 0.6;                  /* 被挡住 → 冲击波收小 */
    for (let i = 0; i < 3; i++) {
      const s = Math.round((10 + i * 14 + im * 46) * sq);
      const a = (0.55 - i * 0.13) * (1 - im * 0.8);
      R(bxI - s, cy - s * 0.8, s * 2, 2, A(i ? col : lite, a));
      R(bxI - s, cy + s * 0.8, s * 2, 2, A(i ? col : lite, a));
      R(bxI - s, cy - s * 0.8, 2, s * 1.6, A(i ? col : lite, a));
      R(bxI + s, cy - s * 0.8, 2, s * 1.6, A(i ? col : lite, a));
    }
    impactCore(bxI, cy, k, col, lite, dir);
    if (im < 0.28) {
      burst(bxI, cy, 12, [lite, col, steel], 2.4, 400, 0.2);
      radialBurst(bxI, cy, 10, 30, col, lite, 231);
      rings.push({ x: MXS(bxI), y: cy, r: 4, rm: moved ? 46 : 26, rr: 4, life: 0, max: 380, col: lite, style: 'square' });
    }
    if (im > 0.2) {
      ctx.globalCompositeOperation = 'lighter';
      const rr = 34 + Math.sin(time * 0.006) * 2;
      strokePoly(regPolyPts(ax, cy, rr, 6, time * 0.0012, rr * 0.9), A(lite, 0.35 * (1 - rc)), 1);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}

/* ---- 原样来自 battle.html:2579-2627  ART.ex_blink ---- */
ART.ex_blink = function (q) {
  const g = q.g, x0 = dispStart(g), x1 = dispLand(g), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const ax = liveX('p1'), ex = x1;

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    for (let i = 0; i < 16; i++) {
      const a = i * 0.393;
      const d = 6 + 26 * easeIn(k) * (0.4 + (i % 3) * 0.3);
      R(x0 + Math.cos(a) * d, cy + Math.sin(a) * d * 0.9, 2, 2, A(i % 3 ? col : lite, 0.7 * k));
    }
    for (let i = 0; i <= 22; i++) {
      if (i % 2) continue;
      R(lerp(x0, x1, i / 22), cy, 2, 1, A(col, 0.30 * k * (0.4 + 0.6 * i / 22)));
    }
    ellipseRing(x1, GY + 4, 10 + 14 * k, 4 + 4 * k, A(lite, 0.4 * k), 30);
  }
  if (q.t >= q.f1) {
    const hold = 1 - stepTo(q.t, q.f1, q.f1 + (q.f2 - q.f1) * 0.85);
    if (hold > 0) {
      for (let i = 0; i < 12; i++) {
        const a = i * 0.523;
        R(x0 + Math.cos(a) * (10 + 18 * (1 - hold)), cy + Math.sin(a) * (12 + 16 * (1 - hold)), 2, 2, A(lite, 0.6 * hold));
      }
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 30; i++) {
      const u = i / 30;
      R(lerp(x0, ax, u), cy - 2 + Math.sin(u * 9 + time * 0.02) * 2, 2, 1, A(u > 0.7 ? lite : col, 0.5 * (u * 0.8 + 0.2)));
    }
    ctx.globalCompositeOperation = 'source-over';
    if (Math.abs(ax - ex) < 46) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 2; i++) ellipseRing(ex, cy, 30 + i * 8, 26 + i * 6, A(lite, 0.45), 40);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (q.t >= q.f2) {
    if (im < 0.3) {
      /* 重组爆发落在真实落点 toX（被挡住就只在原地炸开） */
      burst(x1, cy, 12, [lite, col], 2.2, 380, 0);
      radialBurst(x1, cy, 8, 24, col, lite, 251);
      rings.push({ x: MXS(x1), y: cy, r: 3, rm: 34, rr: 3, life: 0, max: 320, col: lite });
    }
    groundMark(x1, col, (1 - rc) * 0.9);
  }
}

/* ---- 原样来自 battle.html:2630-2671  ART.ex_thrust ---- */
ART.ex_thrust = function (q) {
  const g = q.g, x0 = dispStart(g), x1 = dispLand(g), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const ax = liveX('p1');
  const dir = g.dir || 1;
  const moved = dispMoved(g);
  const hitX = hitFarX(g);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    chargeAt(x0 + dir * 24, cy, k, col, lite, 22);
    R(x0 + dir * 18, cy - 1, 6 + 10 * k, 2, A(lite, 0.5 + 0.4 * k));
    disc(x0 + dir * (28 + 10 * k), cy, 1, A('#ffffff', 0.7 * k));
  }
  if (q.t >= q.f1) {
    const p = clamp(sp, 0, 1);
    /* 针刺轨迹只画到真实落点（突刺穿人后 toX 在敌人另一侧） */
    slashSeg(x0 + dir * 20, cy, x1 + dir * 16, cy, p, 1 - 0.85 * rc, { w: 6, col: col, lite: lite, seed: 271, steps: 26 });
    if (p < 0.4) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 8; i++) R(x0 + dir * (20 + i * 7), cy + fr(-14, 14), 5, 1, A(lite, 0.3 * (1 - p / 0.4)));
      ctx.globalCompositeOperation = 'source-over';
    }
    const tn = dispTrailN(g, 14);
    for (let i = tn; i >= 1; i--) ghost('p1', ax - dir * i * 14, cy, 0.22 - i * 0.05);
  }
  if (q.t >= q.f2) {
    const k = Math.min(1, im * 2.4);
    /* 突刺的落点星芒贴在 toX：穿人之后就在敌人另一侧，不在敌人身上 */
    if (moved) impactCore(x1, cy, k, col, lite, dir);
    if (hitX !== null) impactCore(hitX, cy, Math.min(1, im * 2.0), col, lite, dir);
    if (im < 0.2) radialBurst(x1, cy, 12, 36, col, lite, 291);
    const hold = 1 - rc;
    const s = 12 + 12 * Math.min(1, im * 3);
    const pts = starPts(x1, cy, s, s * 0.22, 4, time * 0.004, s);
    poly(pts, A(lite, 0.5 * hold));
    strokePoly(pts, A('#ffffff', 0.9 * hold), 1);
    if (hitX !== null) textC('CRIT', hitX, cy - 62, 1, A(Pal.amber, 0.92 * hold));
    if (im < 0.26) burst(x1, cy, 12, [lite, col, Pal.amber], 2.8, 380, 0.16);
  }
}

/* ---- 原样来自 battle.html:2674-2729  ART.ex_retreat ---- */
ART.ex_retreat = function (q) {
  const g = q.g, x0 = dispStart(g), x1 = dispLand(g), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl, acc = Pal.acid;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const ax = liveX('p1'), awx = liveWX('p1');
  /* 后撤是反方向：dir 用真实 toX−fromX 的符号，绝不用 facing */
  const dir = g.dir || (Math.sign(x1 - x0) || -1);
  const moved = dispMoved(g);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    chargeAt(x0 + dir * 6, cy + 12, k, acc, lite, 20);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 5; i++) R(x0 + dir * (8 + i * 5), cy + 12 + i, 4, 1, A(acc, 0.3 * k));
    ctx.globalCompositeOperation = 'source-over';
    groundMark(x0, col, 0.4 + 0.4 * k);
  }
  if (q.t >= q.f2 - 0.001 && rc < 0.99) {
    const tn = dispTrailN(g, 15);
    if (tn > 0) {
      for (let i = tn; i >= 1; i--) ghost('p1', ax - dir * i * 15, cy, 0.22 - i * 0.05);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 12; i++) {
        const u = i / 12;
        R(ax - dir * (14 + u * 46), cy + 10 + fr(-6, 6), 3, 2, A(i % 3 ? acc : lite, 0.5 * (1 - u)));
      }
      for (let i = 0; i < 6; i++) R(ax - dir * (10 + i * 12), cy - 12 + i * 5, 12, 1, A(lite, 0.24 - i * 0.03));
      ctx.globalCompositeOperation = 'source-over';
      addSkidSafe(awx, col);
    }
  }
  if (q.t >= q.f2) {
    groundMark(x1, col, (1 - rc) * 0.85);
    if (im < 0.35) dust(x1, moved ? 8 : 3, moved ? 12 : 6);
    const hold = Math.min(1, im * 2) * (1 - rc * 0.9);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < (moved ? 3 : 1); i++) {
      const r = 20 + i * 7 + im * 12;
      ellipseRing(x1, GY + 4 - im * 8, r, r * 0.28, A(i ? col : acc, 0.5 * hold), 34);
    }
    for (let i = 0; i < 3; i++) {
      const y = GY - 12 - i * 10 - im * 20;
      R(x1 - 10, y, 20, 1, A(acc, 0.55 * hold));
      R(x1 - 10, y, 1, 5, A(lite, 0.5 * hold));
      R(x1 + 9, y, 1, 5, A(lite, 0.5 * hold));
    }
    textC('ATK+4.5', x1, GY - 58 - im * 10, 1, A(acc, 0.85 * hold));
    ctx.globalCompositeOperation = 'source-over';
    /* 后撤不产生命中；"WHIFF"只在真的后退了的时候跟着落点飘一下 */
    if (moved && im > 0.1) {
      const w = clamp(im * 2.4, 0, 1);
      bladeArc(x1 - dir * 6, CY0, 34, 18, -0.75, 0.75, w, Pal.mag, Pal.magl, { w: 7.5, steps: 28, fade: 1 - rc, seed: 311, dark: Pal.magdd });
      textC('WHIFF', x1, CY0 - 66, 1, A(Pal.magl, 0.8 * (1 - rc)));
    }
  }
}

/* ---- 原样来自 battle.html:2735-2812  ART.ex_dodge ---- */
ART.ex_dodge = function (q) {
  const g = q.g, x0 = dispStart(g), x1 = dispLand(g), cy = CY0;
  const col = Pal.cyan, lite = Pal.cyanl;
  const sp = stepTo(q.t, q.f1, q.f2), im = stepTo(q.t, q.f2, q.f3), rc = stepTo(q.t, q.f3, 1);
  const ax = liveX('p1'), awx = liveWX('p1');
  const dir = g.dir || (Math.sign(x1 - x0) || 1);
  const moved = dispMoved(g);

  if (q.t < q.f1) {
    const k = stepTo(q.t, 0, q.f1);
    groundMark(x0, col, 0.30 + 0.55 * k);
    /* 起手指引线朝**前**（+dir），不是朝后 */
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const L = Math.round((8 + i * 8) * (0.35 + 0.95 * k));
      R(dir > 0 ? x0 + 14 + i * 5 : x0 - (14 + i * 5) - L, cy - 12 + i * 11, L, 1,
        A(i === 0 ? lite : col, 0.55 * k));
    }
    ellipseRing(x0 - dir * 15, GY + 4, 17 + 7 * k, 4, A(col, 0.32 * k), 28);
    ctx.globalCompositeOperation = 'source-over';
    chargeAt(x0 + dir * 8, cy + 4, k, col, lite, 22);
    disc(x0 + dir * 24, cy, 1, A('#ffffff', 0.55 * k));
  }
  if (q.t >= q.f1) {
    /* 残影：全部落在 ax − dir*i（身后）；前进侧一格都不放。淡而密 → 拖尾，不是栅栏 */
    const tn = Math.max(1, dispTrailN(g, 16));
    for (let i = tn; i >= 1; i--) {
      ghost('p1', ax - dir * i * 16, cy + ((i % 2) ? 1 : -1) * (i % 3), 0.15 - i * 0.022);
    }
    ctx.globalCompositeOperation = 'lighter';
    /* 速度线：5 条细短线，离身体越远越短越淡，各自错开 y（不叠成网格） */
    for (let i = 0; i < 5; i++) {
      const len = Math.max(6, Math.round((30 - i * 4.5) * (0.40 + 0.60 * sp)));
      const bx = ax - dir * (34 + i * 26);
      R(dir > 0 ? bx - len : bx, cy + (i - 2) * 9 + fr(-1.5, 1.5), len, 1, A(i % 2 ? lite : col, 0.30 - i * 0.045));
    }
    for (let i = 0; i < 7; i++) {
      const u = i / 7;
      R(ax - dir * (10 + u * 74), cy + fr(-18, 18), 2, 1, A(col, 0.5 * (1 - u)));
    }
    /* 冲刺头：身前只给一小截亮尖，方向 = 前进方向 */
    R(dir > 0 ? ax + 3 : ax - 15, cy - 1, 12, 2, A('#ffffff', 0.55 * (1 - 0.5 * rc)));
    R(dir > 0 ? ax + 6 : ax - 12, cy - 9, 6, 1, A(lite, 0.38 * (1 - 0.5 * rc)));
    R(dir > 0 ? ax + 6 : ax - 12, cy + 8, 6, 1, A(lite, 0.38 * (1 - 0.5 * rc)));
    /* 穿过的那条线：整段路程留着 → 读到"从后往前穿过去" */
    for (let i = 0; i < 16; i++) {
      const u = i / 16;
      R(lerp(x0, ax, u), cy + Math.sin(u * 7 + time * 0.02) * 3, 4, 1, A(lite, 0.22 * (0.3 + 0.7 * u)));
    }
    ctx.globalCompositeOperation = 'source-over';
    addSkidSafe(awx, col);
  }
  if (q.t >= q.f2) {
    if (moved) {
      const hold = 1 - rc;
      groundMark(x1, col, 0.9 * hold);
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(x1, GY + 4, 16 + rc * 26, 5 + rc * 5, A(lite, 0.45 * hold), 40);
      ctx.globalCompositeOperation = 'source-over';
      if (im < 0.26) { dust(x1, 6, 10); burst(x1, cy + 8, 5, [lite, col], 1.4, 300, 0.4); }
      /* 落地再往前指一下：确认"冲过去"而不是"退回来" */
      const k2 = Math.min(1, im * 2.2);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i++) {
        const L = Math.round((10 + i * 8) * k2);
        R(dir > 0 ? x1 + 6 + i * 4 : x1 - 6 - i * 4 - L, cy - 8 + i * 8, L, 1, A(i ? col : lite, 0.5 * hold));
      }
      ctx.globalCompositeOperation = 'source-over';
    } else {
      /* 被挡下（撞基地 / 边界）：只画原地一圈压缩，不铺落点法阵 */
      const k = Math.min(1, im * 1.8) * (1 - rc);
      ctx.globalCompositeOperation = 'lighter';
      ellipseRing(x1, GY + 4, 12 + k * 10, 3 + k * 2, A(lite, 0.40 * (1 - rc)), 28);
      ctx.globalCompositeOperation = 'source-over';
      if (im < 0.2) dust(x1, 3, 6);
    }
  }
}

var SKILLART_MANIFEST = [
 {
  "name": "_h1",
  "kind": "fn",
  "line0": 1178,
  "line1": 1178
 },
 {
  "name": "_bandQuads",
  "kind": "fn",
  "line0": 1180,
  "line1": 1221
 },
 {
  "name": "drawCoverage",
  "kind": "fn",
  "line0": 1114,
  "line1": 1137
 },
 {
  "name": "arcStroke",
  "kind": "fn",
  "line0": 1140,
  "line1": 1146
 },
 {
  "name": "aimLine",
  "kind": "fn",
  "line0": 1148,
  "line1": 1155
 },
 {
  "name": "groundMark",
  "kind": "fn",
  "line0": 1157,
  "line1": 1163
 },
 {
  "name": "bladeArc",
  "kind": "fn",
  "line0": 1224,
  "line1": 1260
 },
 {
  "name": "slashSeg",
  "kind": "fn",
  "line0": 1263,
  "line1": 1296
 },
 {
  "name": "radialBurst",
  "kind": "fn",
  "line0": 1299,
  "line1": 1317
 },
 {
  "name": "bladeLine",
  "kind": "fn",
  "line0": 1320,
  "line1": 1350
 },
 {
  "name": "chargeAt",
  "kind": "fn",
  "line0": 1352,
  "line1": 1366
 },
 {
  "name": "impactCore",
  "kind": "fn",
  "line0": 1369,
  "line1": 1418
 },
 {
  "name": "dust",
  "kind": "fn",
  "line0": 1420,
  "line1": 1428
 },
 {
  "name": "burst",
  "kind": "fn",
  "line0": 970,
  "line1": 979
 },
 {
  "name": "numPopup",
  "kind": "fn",
  "line0": 980,
  "line1": 989
 },
 {
  "name": "scar",
  "kind": "fn",
  "line0": 990,
  "line1": 992
 },
 {
  "name": "addSkid",
  "kind": "fn",
  "line0": 993,
  "line1": 996
 },
 {
  "name": "shockRing",
  "kind": "fn",
  "line0": 997,
  "line1": 999
 },
 {
  "name": "stepFx",
  "kind": "fn",
  "line0": 1000,
  "line1": 1027
 },
 {
  "name": "drawFx",
  "kind": "fn",
  "line0": 1028,
  "line1": 1108
 },
 {
  "name": "dispLand",
  "kind": "fn",
  "line0": 1444,
  "line1": 1444
 },
 {
  "name": "dispStart",
  "kind": "fn",
  "line0": 1445,
  "line1": 1445
 },
 {
  "name": "dispMoved",
  "kind": "fn",
  "line0": 1446,
  "line1": 1446
 },
 {
  "name": "dispMvPx",
  "kind": "fn",
  "line0": 1447,
  "line1": 1447
 },
 {
  "name": "dispTrailN",
  "kind": "fn",
  "line0": 1449,
  "line1": 1449
 },
 {
  "name": "hitPtsOf",
  "kind": "fn",
  "line0": 1451,
  "line1": 1451
 },
 {
  "name": "hitFarX",
  "kind": "fn",
  "line0": 1452,
  "line1": 1459
 },
 {
  "name": "meleeSpan",
  "kind": "fn",
  "line0": 1461,
  "line1": 1472
 },
 {
  "name": "MXS",
  "kind": "fn",
  "line0": 3152,
  "line1": 3152
 },
 {
  "name": "effW",
  "kind": "fn",
  "line0": 3153,
  "line1": 3153
 },
 {
  "name": "withMirror",
  "kind": "fn",
  "line0": 3154,
  "line1": 3162
 },
 {
  "name": "liveWX",
  "kind": "fn",
  "line0": 3167,
  "line1": 3167
 },
 {
  "name": "liveX",
  "kind": "fn",
  "line0": 3168,
  "line1": 3168
 },
 {
  "name": "ghost",
  "kind": "fn",
  "line0": 3169,
  "line1": 3179
 },
 {
  "name": "addSkidSafe",
  "kind": "fn",
  "line0": 1707,
  "line1": 1709
 },
 {
  "name": "regPolyPts",
  "kind": "fn",
  "line0": 940,
  "line1": 948
 },
 {
  "name": "starPts",
  "kind": "fn",
  "line0": 949,
  "line1": 959
 },
 {
  "name": "strokePoly",
  "kind": "fn",
  "line0": 960,
  "line1": 966
 },
 {
  "name": "ccColor",
  "kind": "fn",
  "line0": 529,
  "line1": 533
 },
 {
  "name": "shapeSides",
  "kind": "fn",
  "line0": 3142,
  "line1": 3142
 },
 {
  "name": "orbOfShape",
  "kind": "fn",
  "line0": 3251,
  "line1": 3251
 },
 {
  "name": "drawBodyShape",
  "kind": "fn",
  "line0": 3464,
  "line1": 3512
 },
 {
  "name": "drawBodyRim",
  "kind": "fn",
  "line0": 3513,
  "line1": 3520
 },
 {
  "name": "arcBand",
  "kind": "fn",
  "line0": 2814,
  "line1": 2824
 },
 {
  "name": "ART.skill_melee",
  "kind": "art",
  "line0": 1475,
  "line1": 1547
 },
 {
  "name": "ART.skill_straight",
  "kind": "art",
  "line0": 1550,
  "line1": 1588
 },
 {
  "name": "ART.skill_vertical",
  "kind": "art",
  "line0": 1591,
  "line1": 1644
 },
 {
  "name": "ART.skill_displace",
  "kind": "art",
  "line0": 1647,
  "line1": 1704
 },
 {
  "name": "ART.ex_longsword",
  "kind": "art",
  "line0": 1714,
  "line1": 1770
 },
 {
  "name": "ART.ex_dagger",
  "kind": "art",
  "line0": 1773,
  "line1": 1812
 },
 {
  "name": "ART.ex_whirl",
  "kind": "art",
  "line0": 1815,
  "line1": 1863
 },
 {
  "name": "ART.ex_hammer",
  "kind": "art",
  "line0": 1871,
  "line1": 2001
 },
 {
  "name": "ART.ex_pierce",
  "kind": "art",
  "line0": 2008,
  "line1": 2070
 },
 {
  "name": "ART.ex_rapid",
  "kind": "art",
  "line0": 2074,
  "line1": 2112
 },
 {
  "name": "ART.ex_scatter",
  "kind": "art",
  "line0": 2115,
  "line1": 2172
 },
 {
  "name": "ART.ex_snipe",
  "kind": "art",
  "line0": 2175,
  "line1": 2235
 },
 {
  "name": "ART.ex_fireball",
  "kind": "art",
  "line0": 2238,
  "line1": 2294
 },
 {
  "name": "ART.ex_rain",
  "kind": "art",
  "line0": 2298,
  "line1": 2350
 },
 {
  "name": "ART.ex_vine",
  "kind": "art",
  "line0": 2353,
  "line1": 2425
 },
 {
  "name": "ART.ex_curse",
  "kind": "art",
  "line0": 2428,
  "line1": 2511
 },
 {
  "name": "ART.ex_bash",
  "kind": "art",
  "line0": 2514,
  "line1": 2576
 },
 {
  "name": "ART.ex_blink",
  "kind": "art",
  "line0": 2579,
  "line1": 2627
 },
 {
  "name": "ART.ex_thrust",
  "kind": "art",
  "line0": 2630,
  "line1": 2671
 },
 {
  "name": "ART.ex_retreat",
  "kind": "art",
  "line0": 2674,
  "line1": 2729
 },
 {
  "name": "ART.ex_dodge",
  "kind": "art",
  "line0": 2735,
  "line1": 2812
 }
];

  /* =====================================================================
     对外 API：百科演示块直接用这些（不复制任何美术代码）
     ===================================================================== */
  function clearFx() { parts.length = 0; rings.length = 0; numbers.length = 0; scars.length = 0; skids.length = 0; }

  var API = {
    W: W, H: H, GY: GY, CY0: CY0, CX: CX, CELL_W: CELL_W, CELLS: CELLS, GRID_PX: GRID_PX, SC: SC,
    Pal: Pal, SIDES: SIDES, ART: ART,
    use: function (c) { ctx = c; P.use(c); },
    /* 每帧开画前：时间轴（ms）+ 冲击等级（impactCore 读它） */
    clock: function (ms, sk) { time = ms; SK = sk || null; },
    /* 演示脚手架：只画地面与格子刻度（战斗屏的完整背景在 drawBackdrop 里，
       依赖预渲染的天空/城市图层，不属于技能画法，不搬） */
    floor: function () {
      ctx.globalCompositeOperation = 'source-over';
      R(0, GY + 20, W, H - GY - 20, A(Pal.deep, 1));
      R(0, GY + 2, W, 1, A(Pal.steel, 0.22));
      for (var i = 0; i <= CELLS; i++) {
        R(Math.round(i * CELL_W), GY + 2, 1, 10, A(Pal.steel, 0.16));
        if (i < CELLS) R(cellCX(i), GY + 14, 2, 2, A(Pal.steel, 0.10));
      }
      R(0, GY + 12, W, 1, A(Pal.deep, 0.9));
    },
    /* 角色：side = 'p1' | 'p2'，shape = 'hex' | 'sq' | 'tri' */
    actor: function (side, opt) {
      var o = opt || {};
      var st = {
        side: side, x: Math.round(o.x), cy: o.cy === undefined ? CY0 : o.cy,
        shape: o.shape || 'hex', flash: o.flash || 0, lunge: o.lunge || 0,
        defending: !!o.defending, downed: false, effects: [], hp: 1, maxHp: 1
      };
      var br = Math.sin(time * 0.0026 + (side === 'p2' ? 1.1 : 0));
      var R0 = ACT_R * (1 + br * 0.045) + Math.max(0, st.lunge) * 2;
      BODY = {
        x: st.x, cy: st.cy, rx: R0 * (1 - br * 0.035), ry: R0 * (1 + br * 0.055),
        rot: (side === 'p2' ? -1 : 1) * time * (0.0013 + Math.max(0, st.lunge) * 0.0018),
        shape: st.shape, col: SIDES[side].main
      };
      ellipse(st.x, GY + 4, 24, 5, A(BODY.col, 0.10));
      ellipseRing(st.x, GY + 4, 27 + Math.max(0, st.lunge) * 6, 6, A(BODY.col, 0.30), 40);
      ctx.globalCompositeOperation = 'lighter';
      for (var i = 0; i < 5; i++) R(st.x - 6 + i * 3, st.cy + BODY.ry - 4, 1, GY - st.cy - BODY.ry + 4, A(BODY.col, (0.10 - Math.abs(i - 2) * 0.02)));
      R(st.x - 1, GY - 3, 2, 3, A(SIDES[side].light, 0.55));
      ctx.globalCompositeOperation = 'source-over';
      drawBodyShape(st);
      drawBodyRim(st);
      if (st.defending) {
        ctx.globalCompositeOperation = 'lighter';
        arcBand(st.x, st.cy, 29, -0.95 + (side === 'p2' ? Math.PI : 0), 0.95 + (side === 'p2' ? Math.PI : 0), BODY.col, 2, 0.7);
        ctx.globalCompositeOperation = 'source-over';
      }
      return st;
    },
    /* 覆盖格底纹（battle.html drawCoverage） */
    coverage: function (g, col, a, dir) { drawCoverage(g, col || Pal.cyan, a === undefined ? 0.8 : a, dir || 1); },
    /* 技能段：ART[animKey]({ t, f1, f2, f3, g }) */
    cast: function (animKey, q) {
      var fn = ART[animKey];
      if (!fn) return false;
      fn(q);
      return true;
    },
    has: function (k) { return !!ART[k]; },
    /* 位移类段要读"当前施法者位置"（残影/盾牌/擦痕都挂在它上面） */
    live: function (x, side) { ACTIVE = side || 'p1'; LIVEW[ACTIVE] = num(x, CX); },
    /* 粒子系统：生成由抽出来的段自己 push，推进/描画用这两个（battle.html stepFx / drawFx） */
    fx: { step: stepFx, draw: drawFx, clear: clearFx },
    count: function (k) { return k ? (k === 'parts' ? parts.length : k === 'rings' ? rings.length : k === 'numbers' ? numbers.length : k === 'scars' ? scars.length : skids.length) : (parts.length + rings.length + numbers.length + scars.length + skids.length); }
  };

  API.MANIFEST = SKILLART_MANIFEST;
  return API;
})();
