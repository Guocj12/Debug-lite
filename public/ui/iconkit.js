/* =====================================================================
   iconkit.js —— 物品动态图标引擎（**catalog 原样移植，勿在此手改图形**）
   ---------------------------------------------------------------------
   生成：_tmp/build-iconkit.cjs，源 = F:\Game\debug-lite-frontend\catalog\index.html
     972..1268   Pal / QCOL / 图元 / chamfer / 5x7 像素字体 / CJK 描边字
     1386..2390  图标核心（32×32 单位坐标系）/ 品质框三档 / 28 组 glyph / drawIcon
   要改图形请改 catalog 再重跑生成脚本，保证仓库/物品格与 catalog 永远同形。
   对外：window.IconKit.{ describe(item), paint(ctx,w,h,desc,t), QCOL, QNAME, QCN }
   ===================================================================== */
(function () {
'use strict';

const Pal = {
  ink: '#05060c', deep: '#080a14',
  cyan: '#3ef2ff', cyanl: '#c9feff', cyand: '#0c6f83', cyandd: '#093340',
  mag: '#ff2ad4', magl: '#ffb6f2', magd: '#7d0f68', magdd: '#35062c',
  acid: '#a6ff2e', acidl: '#e4ffb4', acidD: '#3f6b06',
  amber: '#ffb020', red: '#ff3b54', violet: '#8a5cff',
  white: '#f2feff', steel: '#9fb4c6', dim: '#1a2336'
};
const QCOL = {
  common: '#2ecc71', rare: '#3498db', epic: '#9b59b6',
  legendary: '#e67e22', mythic: '#1abc9c'
};
const QNAME = { common: 'COMMON', rare: 'RARE', epic: 'EPIC', legendary: 'LEGENDARY', mythic: 'MYTHIC' };
const QCN = { common: '绿', rare: '蓝', epic: '紫', legendary: '橙', mythic: '青' };
const QRANK = { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 };
const SPDQ = { common: 1, rare: 1.15, epic: 1.3, legendary: 1.5, mythic: 1.75 };

/* --------------------------------------------------------------- maths */
const PI2 = Math.PI * 2;
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function ease(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
function easeOut(t) { t = clamp(t, 0, 1); return 1 - (1 - t) * (1 - t); }
let _seed = 0x9e3779b9;
function frand() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
function fr(a, b) { return a + frand() * (b - a); }
function fir(a, b) { return Math.floor(fr(a, b + 1)); }
function hash32(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

/* -------------------------------------------------------------- colors */
const _ac = new Map();
function A(hex, a) {
  if (a === undefined) a = 1;
  if (a >= 1) return hex;
  const k = hex + '|' + a;
  let v = _ac.get(k);
  if (v) return v;
  const n = parseInt(hex.slice(1), 16);
  v = 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  _ac.set(k, v);
  return v;
}
const _mc = new Map();
function hex2(n) { n = Math.max(0, Math.min(255, Math.round(n))); return (n < 16 ? '0' : '') + n.toString(16); }
function mixC(h1, h2, k) {
  if (k <= 0.001) return h1;
  if (k >= 0.999) return h2;
  k = Math.round(k * 24) / 24;
  const key = h1 + h2 + k;
  let v = _mc.get(key);
  if (v) return v;
  const a = parseInt(h1.slice(1), 16), b = parseInt(h2.slice(1), 16);
  v = '#' + hex2(((a >> 16) & 255) * (1 - k) + ((b >> 16) & 255) * k) +
          hex2(((a >> 8) & 255) * (1 - k) + ((b >> 8) & 255) * k) +
          hex2((a & 255) * (1 - k) + (b & 255) * k);
  _mc.set(key, v);
  return v;
}

/* ---------------------------------------------------------- primitives */
let ctx = null;   /* changed by build-iconkit: 由 IconKit.use(ctx) 切换 */
function R(x, y, w, h, c) {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  if (w <= 0 || h <= 0 || !c) return;
  ctx.fillStyle = c;
  ctx.fillRect(x, y, w, h);
}
function line(x0, y0, x1, y1, c, t) {
  t = t || 1;
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, guard = 0;
  ctx.fillStyle = c;
  for (;;) {
    ctx.fillRect(x0, y0, t, t);
    if ((x0 === x1 && y0 === y1) || guard++ > 3000) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
function disc(cx, cy, r, c) {
  r = Math.round(r); cx = Math.round(cx); cy = Math.round(cy);
  if (r < 1) { R(cx, cy, 1, 1, c); return; }
  ctx.fillStyle = c;
  for (let y = -r; y <= r; y++) {
    const w = Math.floor(Math.sqrt(Math.max(0, r * r - y * y)));
    ctx.fillRect(cx - w, cy + y, w * 2 + 1, 1);
  }
}
function ring(cx, cy, r, c) {
  r = Math.round(r); cx = Math.round(cx); cy = Math.round(cy);
  if (r < 1) { R(cx, cy, 1, 1, c); return; }
  ctx.fillStyle = c;
  for (let y = -r; y <= r; y++) {
    const w = Math.floor(Math.sqrt(Math.max(0, r * r - y * y)));
    ctx.fillRect(cx - w, cy + y, 1, 1);
    ctx.fillRect(cx + w, cy + y, 1, 1);
  }
  ctx.fillRect(cx, cy - r, 1, 1);
  ctx.fillRect(cx, cy + r, 1, 1);
}
function poly(pts, c) {
  let minY = 1e9, maxY = -1e9;
  for (let i = 0; i < pts.length; i++) { if (pts[i][1] < minY) minY = pts[i][1]; if (pts[i][1] > maxY) maxY = pts[i][1]; }
  minY = Math.floor(minY); maxY = Math.ceil(maxY);
  ctx.fillStyle = c;
  const xs = [];
  for (let y = minY; y <= maxY; y++) {
    xs.length = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (y >= Math.min(a[1], b[1]) && y < Math.max(a[1], b[1])) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
    }
    xs.sort(function (m, n) { return m - n; });
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x0 = Math.round(xs[i]), x1 = Math.round(xs[i + 1]);
      if (x1 > x0) ctx.fillRect(x0, y, x1 - x0, 1);
    }
  }
}
function glow(cx, cy, r, hex, a) {
  if (a <= 0.004 || r <= 0) return;
  ctx.globalCompositeOperation = 'lighter';
  const steps = clamp(Math.round(r / 7), 2, 5);
  for (let i = steps; i >= 1; i--) {
    disc(cx, cy, Math.max(1, Math.round(r * i / steps)), A(hex, a * (0.10 + 0.30 * (1 - i / steps))));
  }
  ctx.globalCompositeOperation = 'source-over';
}
function chamfer(x, y, w, h, cut, col, t) {
  /* 绝对坐标描边（调用方传的都是画布/瓦片像素坐标，不能走 IR/ICS） */
  t = t || 1;
  R(x + cut, y, w - cut * 2, t, col);
  R(x + cut, y + h - t, w - cut * 2, t, col);
  R(x, y + cut, t, h - cut * 2, col);
  R(x + w - t, y + cut, t, h - cut * 2, col);
  for (let i = 0; i < cut; i++) {
    R(x + cut - i - 1, y + i, 1, 1, col);
    R(x + w - cut + i, y + i, 1, 1, col);
    R(x + cut - i - 1, y + h - 1 - i, 1, 1, col);
    R(x + w - cut + i, y + h - 1 - i, 1, 1, col);
  }
}
function chamferPath(x, y, w, h, cut) {
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}
function chamferFill(x, y, w, h, cut, col) {
  poly([[x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut],
        [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut]], col);
}

/* ------------------------------------------------------------ pix font */
const GLY = {
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'I': ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  'J': ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  'M': ['10001', '11011', '10101', '10001', '10001', '10001', '10001'],
  'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  'W': ['10001', '10001', '10001', '10001', '10101', '11011', '10001'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '10101', '11001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '/': ['00001', '00001', '00010', '00100', '01000', '10000', '10000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '%': ['11001', '11011', '00010', '00100', '01000', '11011', '10011'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111']
};
function textW(s, sc) { return String(s).length * 6 * sc - sc; }
function _glyphs(s, x, y, sc, col) {
  let cx = Math.round(x);
  ctx.fillStyle = col;
  for (const raw of String(s)) {
    const g = GLY[raw.toUpperCase()] || GLY[' '];
    for (let r = 0; r < 7; r++) {
      const row = g[r];
      let st = -1;
      for (let c = 0; c <= 5; c++) {
        const on = c < 5 && row[c] === '1';
        if (on && st < 0) st = c;
        if (!on && st >= 0) { ctx.fillRect(cx + st * sc, y + r * sc, (c - st) * sc, sc); st = -1; }
      }
    }
    cx += 6 * sc;
  }
}
function text(s, x, y, sc, col) { _glyphs(s, x, y, sc, col); }
function textC(s, xc, y, sc, col) { text(s, xc - textW(s, sc) / 2, y, sc, col); }
function textR(s, xr, y, sc, col) { text(s, xr - textW(s, sc), y, sc, col); }

/* ------------------------------------------------ cjk text (hard edges) */
const FONT_STACK = '"Microsoft YaHei","PingFang SC","Heiti SC","SimHei",sans-serif';
const _tctx = document.createElement('canvas').getContext('2d');
const _tcache = new Map();
function parseCol(c) {
  c = String(c);
  if (c.charAt(0) === '#') {
    const n = parseInt(c.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  return [255, 255, 255, 1];
}
function cjkImg(str, size, color) {
  const pc = parseCol(color);
  if (size < 15) size = 15;
  const key = '2|' + size + '|' + pc[0] + ',' + pc[1] + ',' + pc[2] + ',' + pc[3] + '|' + str;
  let c = _tcache.get(key);
  if (c) return c;
  const ds = size * 2;
  const font = '700 ' + ds + 'px ' + FONT_STACK;
  _tctx.font = font;
  const w = Math.ceil(_tctx.measureText(str).width) + 4;
  const h = Math.ceil(ds * 1.42) + 4;
  const big = document.createElement('canvas');
  big.width = w; big.height = h;
  const g = big.getContext('2d');
  g.font = font; g.textBaseline = 'top'; g.fillStyle = '#ffffff';
  g.fillText(str, 2, 2);
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const cr = pc[0], cg = pc[1], cb = pc[2], ca = Math.round(255 * pc[3]);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 105) { d[i] = cr; d[i + 1] = cg; d[i + 2] = cb; d[i + 3] = ca; }
    else { d[i + 3] = 0; }
  }
  g.putImageData(img, 0, 0);
  const half = document.createElement('canvas');
  half.width = Math.max(1, Math.floor(w / 2));
  half.height = Math.max(1, Math.floor(h / 2));
  const hg = half.getContext('2d');
  hg.imageSmoothingEnabled = false;
  hg.drawImage(big, 0, 0, half.width, half.height);
  _tcache.set(key, half);
  return half;
}function cjk(str, x, y, size, color, align) {
  const src = cjkImg(str, size, color);
  let dx = x;
  if (align === 'center') dx = x - src.width / 2;
  else if (align === 'right') dx = x - src.width;
  ctx.drawImage(src, Math.round(dx), Math.round(y));
}
function cjkW(str, size) { return cjkImg(str, size, '#ffffff').width - 4; }


/* ------------------------------------------------------------ icon core */
/* icons are drawn on a 32x32 unit grid centred in the tile */
let ICX = 0, ICY = 0, ICS = 1, ICT = 0, LPART = 2, LCUR = '#2ecc71', LRANK = 0;
function IU(v) { return v * ICS; }
function IR(x, y, w, h, c) {
  const s = ICS;
  R(ICX + x * s, ICY + y * s, Math.max(1, w * s), Math.max(1, h * s), c);
}
function ID(x, y, r, c) { disc(ICX + x * ICS, ICY + y * ICS, Math.max(0.6, r * ICS), c); }
function IL(x0, y0, x1, y1, c, t) {
  line(ICX + x0 * ICS, ICY + y0 * ICS, ICX + x1 * ICS, ICY + y1 * ICS, c, Math.max(1, Math.round((t || 1) * ICS)));
}
function IP(pts, c) {
  const q = pts.map(function (p) { return [ICX + p[0] * ICS, ICY + p[1] * ICS]; });
  poly(q, c);
}
function IRing(x, y, r, c) { ring(ICX + x * ICS, ICY + y * ICS, Math.max(1, r * ICS), c); }

/* quality frame — geometry differs per tier, colour alone is not the cue */
function prevFrame(w, h, rank, col, t) {
  const light = mixC(col, '#ffffff', 0.5);
  const L = 18;
  R(3, 3, L, 1, A(col, 0.85)); R(3, 3, 1, L, A(col, 0.85));
  R(w - 3 - L, 3, L, 1, A(col, 0.85)); R(w - 4, 3, 1, L, A(col, 0.85));
  R(3, h - 4, L, 1, A(col, 0.6)); R(3, h - 3 - L, 1, L, A(col, 0.6));
  R(w - 3 - L, h - 4, L, 1, A(col, 0.6)); R(w - 4, h - 3 - L, 1, L, A(col, 0.6));
  for (let i = 0; i <= rank; i++) R(6, h - 12 - i * 4, 4, 2, A(light, 0.9));
  const p2 = 0.5 + 0.5 * Math.sin(t * 2.2);
  R(3, 12, 1, h - 24, A(col, 0.10 + 0.10 * p2));
  R(w - 4, 12, 1, h - 24, A(col, 0.10 + 0.10 * p2));
}

function qFrameWide(w, h, rank, col, t) {
  const light = mixC(col, '#ffffff', 0.55);
  chamfer(0, 0, w, h, 6, A(col, rank >= 2 ? 0.72 : 0.5), 1);
  if (rank >= 1) chamfer(2, 2, w - 4, h - 4, 5, A(col, 0.18), 1);
  if (rank >= 2) {
    for (let i = 0; i < 4; i++) {
      R(10 + i * 5, 0, 3, 1, A(light, 0.7));
      R(w - 13 - i * 5, h - 1, 3, 1, A(light, 0.5));
    }
  }
  if (rank === 3) {
    R(6, 3, w - 12, 1, A(light, 0.20));
    R(6, h - 4, w - 12, 1, A(light, 0.20));
    const px = 8 + ((t * 34) % Math.max(4, w - 20));
    R(px, 3, 7, 1, A(light, 0.95));
    R(Math.max(8, w - px - 7), h - 4, 7, 1, A(light, 0.7));
    for (let i = 0; i < 3; i++) R(w - 10 - i * 5, 4, 2, 2, A(col, 0.85));
  } else if (rank === 4) {
    for (let i = 0; i < 6; i++) R(6 + i * 5, h - 6, 1, 5, A(light, 0.45));
    R(6, 3, w - 12, 1, A(light, 0.32));
    const px = 8 + ((t * 26) % Math.max(4, w - 24));
    R(px, 3, 9, 1, A(light, 0.95));
  }
}

function qFrame(w, h, rank, col, t) {
  const light = mixC(col, '#ffffff', 0.55);
  const cut = 6;
  if (rank === 0) {
    chamfer(0, 0, w, h, cut, A(col, 0.55), 1);
    R(cut + 2, 0, 8, 1, A(light, 0.5));
  } else if (rank === 1) {
    chamfer(0, 0, w, h, cut, A(col, 0.6), 1);
    chamfer(2, 2, w - 4, h - 4, cut - 1, A(col, 0.16), 1);
    R(w - 14, 0, 12, 2, A(light, 0.75));
    R(w - 2, 2, 2, 12, A(light, 0.75));
  } else if (rank === 2) {
    chamfer(0, 0, w, h, cut, A(col, 0.7), 1);
    chamfer(3, 3, w - 6, h - 6, cut - 2, A(light, 0.35), 1);
    for (let i = 0; i < 3; i++) {
      R(cut + 3 + i * 4, 0, 3, 1, A(light, 0.7));
      R(w - cut - 6 - i * 4, h - 1, 3, 1, A(light, 0.5));
    }
    R(0, cut + 2, 1, 10, A(col, 0.9));
    R(w - 1, h - cut - 12, 1, 10, A(col, 0.9));
  } else if (rank === 3) {
    chamfer(0, 0, w, h, cut, A(col, 0.55), 1);
    const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.44;
    const rot = t * 0.5;
    const p = [];
    for (let i = 0; i < 4; i++) {
      const a = rot + i * Math.PI / 2;
      p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    for (let i = 0; i < 4; i++) line(p[i][0], p[i][1], p[(i + 1) % 4][0], p[(i + 1) % 4][1], A(light, 0.45));
    for (let i = 0; i < 3; i++) {
      const a = -rot * 1.6 + i * 2.094;
      R(cx + Math.cos(a) * (r + 4) - 1, cy + Math.sin(a) * (r + 4) - 1, 3, 3, A(light, 0.9));
    }
  } else {
    chamfer(0, 0, w, h, cut, A(col, 0.5), 1);
    const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.40;
    const p = [];
    for (let i = 0; i < 6; i++) {
      const a = t * 0.35 + i * PI2 / 6;
      p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    for (let i = 0; i < 6; i++) line(p[i][0], p[i][1], p[(i + 1) % 6][0], p[(i + 1) % 6][1], A(light, 0.55));
    for (let i = 0; i < 6; i++) {
      const a = -t * 0.8 + i * PI2 / 6;
      R(cx + Math.cos(a) * (r + 5) - 1, cy + Math.sin(a) * (r + 5) - 1, 2, 2, A(light, 0.85));
    }
    IRing(0, 0, 15.5, A(col, 0.28));
  }
}

/* ------------------------------------------------------------ glyph bat */
const GC = {
  hp: '#2ecc71', atk: '#ff5a4a', def: '#4aa8ff', sp: '#a6ff2e', mp: '#8a5cff',
  crit: '#ffb020', util: '#3ef2ff'
};

function gVessel(col, t, n) {
  const fill = 0.5 + 0.35 * Math.sin(t * 1.6);
  IP([[-5, -11], [5, -11], [7, -9], [7, 9], [5, 11], [-5, 11], [-7, 9], [-7, -9]], A(col, 0.16));
  for (let i = 0; i < 3; i++) {
    IL(-5 + i * 5, -11, -5 + i * 5, 11, A(col, 0.10));
  }
  IL(-5, -11, 5, -11, A(col, 0.9)); IL(5, -11, 7, -9, A(col, 0.9)); IL(7, -9, 7, 9, A(col, 0.9));
  IL(7, 9, 5, 11, A(col, 0.9)); IL(5, 11, -5, 11, A(col, 0.9)); IL(-5, 11, -7, 9, A(col, 0.9));
  IL(-7, 9, -7, -9, A(col, 0.9)); IL(-7, -9, -5, -11, A(col, 0.9));
  IR(-5, -9, 10, 18, A(col, 0.10));
  for (let i = 0; i < Math.round(16 * fill); i++) IR(-5, 8 - i, 10, 1, A(col, 0.65 - i * 0.02));
  IR(-3, -7, 6, 1, A('#ffffff', 0.5));
  const pr = 9 + ((t * 8) % 6);
  IRing(0, 0, pr, A(col, 0.30 * (1 - (pr - 9) / 6)));
  for (let i = 0; i < LPART; i++) {
    const yy = -12 + ((t * 14 + i * 7) % 24);
    IR(-1 + Math.sin(t * 2 + i) * 3, yy, 1, 2, A(col, 0.7));
  }
}

function gBlade(col, t, n) {
  const jab = Math.round(1.5 + 1.5 * Math.sin(t * 3.2));
  IP([[0, -13 - jab], [3, -6], [1.4, 6], [-1.4, 6], [-3, -6]], A('#e9f6ff', 0.92));
  IP([[0, -12 - jab], [1.2, -5], [0, 5], [-1.2, 5], [-1.2, -5]], A(col, 0.9));
  IR(-6, 5, 12, 2, A(col, 0.9));
  IR(-2, 7, 4, 7, A(col, 0.6));
  IR(-1, 14, 2, 2, A('#ffffff', 0.8));
  for (let i = 0; i < LPART; i++) {
    const a = t * 2.4 + i * 2.1;
    IR(Math.cos(a) * 10 - 1, Math.sin(a) * 10 - 1, 2, 2, A(col, 0.75));
  }
}

function gShield(col, t, n) {
  /* 防御 = 正六边形 */
  const R0 = 12.5;
  const p6 = [];
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + i * PI2 / 6;
    p6.push([Math.cos(a) * R0, Math.sin(a) * R0]);
  }
  IP(p6, A(col, 0.20));
  for (let i = 0; i < 6; i++) IL(p6[i][0], p6[i][1], p6[(i + 1) % 6][0], p6[(i + 1) % 6][1], A(col, 0.95));
  const p5 = p6.map(function (q) { return [q[0] * 0.62, q[1] * 0.62]; });
  for (let i = 0; i < 6; i++) IL(p5[i][0], p5[i][1], p5[(i + 1) % 6][0], p5[(i + 1) % 6][1], A(col, 0.45));
  for (let i = 0; i < 6; i++) IR(p6[i][0] - 1, p6[i][1] - 1, 3, 3, A(mixC(col, '#ffffff', 0.5), 0.9));
  for (let i = 0; i < 2; i++) {
    const r = 4 + ((t * 9 + i * 5) % 7);
    IRing(0, 0, r, A('#ffffff', 0.4 * (1 - (r - 4) / 7)));
  }
  ID(0, 0, 2.5, A(mixC(col, '#ffffff', 0.6), 0.95));
  for (let i = 0; i < LPART; i++) {
    const a = t * 1.6 + i * PI2 / Math.max(1, LPART);
    IR(Math.cos(a) * 15, Math.sin(a) * 15, 2, 2, A(col, 0.55));
  }
}

function gBolt(col, t, n) {
  const f = (t * 6) % 1;
  IP([[-2, -14], [7, -14], [2, -2], [8, -2], [-4, 15], [0, 2], [-6, 2]], A('#f4ffe0', 0.95));
  IP([[-1, -12], [4, -12], [0, -1], [5, -1], [-2, 11], [0, 1], [-4, 1]], A(col, 0.95));
  for (let i = 0; i < 3; i++) {
    const y = -10 + i * 9;
    IR(-12 - ((t * 24 + i * 13) % 10), y, 7, 1, A(col, 0.35 * (1 - f)));
  }
  for (let i = 0; i < LPART; i++) {
    const a = t * 3 + i * 2.4;
    IR(Math.cos(a) * 11 - 1, Math.sin(a) * 11 - 1, 2, 2, A('#ffffff', 0.8));
  }
}

function gOrb(col, t, n) {
  ID(0, 0, 8, A(col, 0.22));
  IRing(0, 0, 8, A(col, 0.9));
  IRing(0, 0, 6.5, A('#ffffff', 0.35));
  const pu = 0.5 + 0.5 * Math.sin(t * 2.4);
  ID(0, 0, 3 + pu, A(mixC(col, '#ffffff', 0.35 + pu * 0.35), 0.95));
  for (let i = 0; i < 3; i++) {
    const a = t * 2.2 + i * PI2 / 3;
    const rr = 11 + Math.sin(t * 1.7 + i) * 1.5;
    IR(Math.cos(a) * rr - 1, Math.sin(a) * rr * 0.9 - 1, 2, 2, A(col, 0.9));
  }
  for (let i = 0; i < LPART; i++) {
    const yy = 10 - ((t * 9 + i * 8) % 20);
    IR(-1 + Math.sin(t + i) * 5, yy, 1, 2, A(col, 0.5));
  }
}

function gStar(col, t, n) {
  const k = Math.sin(t * 3) * 0.5 + 0.5;
  const r0 = 12 + k * 2, r1 = 5 + k;
  const p = [];
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + i * PI2 / 8;
    const rr = i % 2 === 0 ? r0 : r1;
    p.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  IP(p, A(col, 0.9));
  IP(p.map(function (q) { return [q[0] * 0.5, q[1] * 0.5]; }), A('#ffffff', 0.75));
  for (let i = 0; i < LPART; i++) {
    const a = t * 3.4 + i * PI2 / Math.max(1, LPART);
    IR(Math.cos(a) * 14 - 1, Math.sin(a) * 14 - 1, 2, 2, A('#ffffff', 0.9));
  }
}

function gGhost(col, t, n) {
  const sh = Math.round(Math.sin(t * 2.2) * 4);
  for (let i = 0; i < 3; i++) {
    const a = 0.10 + i * 0.06;
    IP([[sh - i * 5, -10], [sh - i * 5 + 7, 0], [sh - i * 5, 10], [sh - i * 5 - 7, 0]], A(col, a));
  }
  IP([[sh, -10], [sh + 7, 0], [sh, 10], [sh - 7, 0]], A(col, 0.18));
  const p = [[sh, -10], [sh + 7, 0], [sh, 10], [sh - 7, 0]];
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4];
    for (let t2 = 0; t2 < 1; t2 += 0.25) {
      if (Math.floor(t2 * 4 + t * 3) % 2 === 0) continue;
      IR(a[0] + (b[0] - a[0]) * t2, a[1] + (b[1] - a[1]) * t2, 1.6, 1.6, A(col, 0.9));
    }
  }
  for (let i = 0; i < LPART; i++) IR(sh + 10 + i * 3, -6 + i * 6, 3, 1, A(col, 0.4));
}

function gFang(col, t, n) {
  IP([[0, -12], [7, -2], [0, 12], [-7, -2]], A(col, 0.25));
  IL(0, -12, 7, -2, A(col, 0.95));
  IL(0, -12, -7, -2, A(col, 0.95));
  for (let i = 0; i < 3; i++) {
    const yy = -6 + ((t * 12 + i * 8) % 18);
    IR(-1.5, yy, 3, 3, A('#ffffff', 0.85));
  }
  IP([[0, -4], [3, -1], [0, 3], [-3, -1]], A('#ffffff', 0.9));
  for (let i = 0; i < LPART; i++) IR(8 + i * 3, 6 - i * 4, 2, 2, A(col, 0.6));
}

function gThorn(col, t, n) {
  const pu = 0.5 + 0.5 * Math.sin(t * 3.4);
  ID(0, 0, 5 + pu * 1.5, A(col, 0.85));
  for (let i = 0; i < 8; i++) {
    const a = i * PI2 / 8 + t * 0.5;
    const r0 = 6, r1 = 13 + (i % 2) * 2 + pu * 1.5;
    IP([[Math.cos(a - 0.16) * r0, Math.sin(a - 0.16) * r0],
        [Math.cos(a) * r1, Math.sin(a) * r1],
        [Math.cos(a + 0.16) * r0, Math.sin(a + 0.16) * r0]], A(col, 0.9));
    IR(Math.cos(a) * r1 - 1, Math.sin(a) * r1 - 1, 2, 2, A('#ffffff', 0.8));
  }
  IRing(0, 0, 15, A(col, 0.2));
}

function gCap(col, t, n, kind) {
  const w = 9 + Math.round(Math.sin(t * 2) * 1.3);
  IR(-w, -9, 1, 18, A(col, 0.9));
  IR(w - 1, -9, 1, 18, A(col, 0.9));
  IR(-w, -9, 3, 1, A(col, 0.9));
  IR(w - 3, -9, 3, 1, A(col, 0.9));
  IR(-w, 8, 3, 1, A(col, 0.9));
  IR(w - 3, 8, 3, 1, A(col, 0.9));
  if (kind === 'sp') {
    IP([[-2, -6], [5, -6], [1, -1], [5, -1], [-2, 6], [0, 0], [-4, 0]], A('#ffffff', 0.92));
  } else {
    ID(0, 0, 4.5, A(col, 0.25));
    IRing(0, 0, 4.5, A(col, 0.95));
    ID(0, 0, 1.8, A('#ffffff', 0.85));
  }
  const d = Math.round(1 + Math.sin(t * 3) * 1.4);
  IL(-6, -13 - d, 0, -17 - d, A(col, 0.9), 1.5);
  IL(6, -13 - d, 0, -17 - d, A(col, 0.9), 1.5);
  for (let i = 0; i < LPART; i++) IR(-6 + i * 6, 11, 4, 2, A(col, 0.5));
  IRing(0, 0, 14, A(col, 0.16));
}

function gRegen(col, t, n, kind) {
  if (kind === 'hp') {
    IR(-2, -10, 4, 20, A(col, 0.9));
    IR(-10, -2, 20, 4, A(col, 0.9));
    IR(-4, -4, 8, 8, A('#ffffff', 0.55));
    for (let i = 0; i < Math.max(2, LPART); i++) {
      const yy = 12 - ((t * 16 + i * 9) % 26);
      IR(-1 + Math.sin(t * 1.6 + i) * 6, yy, 2, 2, A(col, 0.75));
    }
    IRing(0, 0, 13, A(col, 0.22));
  } else if (kind === 'sp') {
    for (let k = 0; k < 2; k++) {
      const a = Math.PI / 4 + k * Math.PI / 2;
      IL(Math.cos(a) * -9, Math.sin(a) * -9, Math.cos(a) * 9, Math.sin(a) * 9, A(col, 0.85), 1.5);
    }
    IP([[0, -8], [6, -8], [2, -1], [6, -1], [-1, 8], [1, 0], [-3, 0]], A('#ffffff', 0.9));
    for (let i = 0; i < 3 + LPART; i++) {
      const a = t * 3 + i * 2.1;
      IR(Math.cos(a) * 11 - 1, Math.sin(a) * 11 - 1, 2, 2, A(col, 0.6));
    }
  } else {
    IRing(0, 0, 9, A(col, 0.9));
    IP([[0, -6], [5, 0], [0, 7], [-5, 0]], A(col, 0.85));
    ID(0, 0, 2, A('#ffffff', 0.6));
    for (let i = 0; i < Math.max(2, LPART); i++) {
      const yy = 10 - ((t * 8 + i * 7) % 20);
      IR(-6 + i * 5, yy, 2, 2, A(col, 0.55));
    }
    IRing(0, 0, 13, A(col, 0.2));
  }
}

function gDown(col, t, n) {
  /* low-hp: gauge drains, the core swells and bursts */
  const cyc = (t * 0.55) % 1;
  const lvl = 1 - (cyc < 0.7 ? cyc / 0.7 : 1);
  const pu = cyc < 0.7 ? 0 : (cyc - 0.7) / 0.3;
  IR(-7, -14, 14, 4, 'rgba(255,255,255,0.08)');
  IR(-7, -14, Math.max(1, Math.round(14 * lvl)), 4, A('#ff3b54', 0.9));
  IR(-7, -14, 14, 1, A('#ffffff', 0.25));
  IR(-7, -9, 14, 1, A(col, 0.3));
  const d = 2 + Math.round(pu * 3);
  IP([[0, -6], [5, -4], [5, -1], [0, 1 + d], [-5, -1], [-5, -4]], A(col, 0.9));
  IP([[0, -5], [3, -3], [3, -1], [0, 1 + d * 0.6], [-3, -1], [-3, -3]], A('#ffffff', 0.6));
  const rc = 4 + pu * 5;
  ID(0, 8, rc, A('#ff3b54', 0.55 + pu * 0.4));
  IRing(0, 8, rc + 2 + pu * 6, A('#ff3b54', 0.7 * (1 - pu)));
  for (let i = 0; i < LPART; i++) {
    const a = t * 2.2 + i * 2.1;
    IR(Math.cos(a) * (10 + pu * 3) - 1, 4 + Math.sin(a) * 8 - 1, 2, 2, A('#ff8a7a', 0.7));
  }
  for (let i = 0; i < 3; i++) IR(-9 + i * 6, 14, 3, 2, A(col, 0.4));
}

function gClock(col, t) {
  IRing(0, 0, 11, A(col, 0.9));
  ID(0, 0, 9, A(col, 0.10));
  for (let i = 0; i < 12; i++) {
    const a = i * PI2 / 12;
    IR(Math.cos(a) * 9 - 0.5, Math.sin(a) * 9 - 0.5, 1.5, 1.5, A(col, i % 3 === 0 ? 0.9 : 0.4));
  }
  const a = -t * 2.6;
  IL(0, 0, Math.cos(a) * 7, Math.sin(a) * 7, A('#ffffff', 0.95), 1);
  IL(0, 0, Math.cos(a * 0.4 + 1) * 5, Math.sin(a * 0.4 + 1) * 5, A(col, 0.9), 1);
  IR(-1, -1, 3, 3, A('#ffffff', 0.9));
}

function gCost(col, t, sym) {
  if (sym === 'sp') {
    IP([[-2, -12], [6, -12], [1, -2], [6, -2], [-4, 12], [0, 1], [-5, 1]], A(col, 0.9));
  } else {
    IP([[0, -12], [7, -1], [0, 10], [-7, -1]], A(col, 0.9));
    ID(0, -1, 3, A('#ffffff', 0.5));
  }
  IR(-8, 4, 16, 4, A('#05060c', 0.85));
  IR(-5, 5, 10, 2, A('#ffffff', 0.9));
  for (let i = 0; i < 2; i++) {
    const yy = -8 + ((t * 9 + i * 11) % 18);
    IR(-12 + i * 22, yy, 2, 2, A(col, 0.55));
  }
}

function gMult(col, t, up) {
  for (let i = 0; i < 3; i++) {
    const f = (t * 1.2 + i * 0.33) % 1;
    const y = up ? 8 - f * 18 : -8 + f * 18;
    const a = 0.25 + 0.75 * (1 - f);
    const d = up ? 1 : -1;
    IL(-8, y, 0, y - d * 6, A(col, a), 1.5);
    IL(8, y, 0, y - d * 6, A(col, a), 1.5);
  }
  IR(-1, -1, 2, 2, A('#ffffff', 0.6));
}

/* =====================================================================
   包（模块包）图腾 —— **本仓新增分支**（catalog 无对应图腾，上游文件勿手改）
   ---------------------------------------------------------------------
   母题 = 同一套「箱体 + 封盖 + 封条 + 贴标」：**种类靠形状细节**区分
   （箱体比例 / 封口样式 / 贴标图形 / 角标），**品质只换色**（QCOL）+ 动效强度。
   动效（与仓库其它物品共用同一条 rAF 时间轴 t）：
     ① 箱盖呼吸：盖沿上下浮动，幅度随品质档增大
     ② 内腔微光脉动：盖缝里一条脉动的光（箱里在发光）
     ③ 封条流动：封条上的短段沿封条方向匀速滑动
     ④ 浮尘粒子：粒子数 = LPART（2+品质档），从盖缝往上飘
     ⑤ 品质 ≥ EPIC 额外外圈点阵，≥ LEGENDARY 额外脉动光环
   种类取值 = server/data/package-config.json 的 packageKind：
     role / skill / rolePlugin / skillPlugin / aiNode；未登记值 → 通用纸箱。
   ===================================================================== */
const PKG_DARK = '#0a0f18';

/* 箱体：暗底 + 硬边（左/上亮、右/下暗），像素风不加渐变 */
function pkgBody(x, y, w, h, col, a) {
  IR(x, y, w, h, A(mixC(col, PKG_DARK, 0.74), a === undefined ? 0.96 : a));
  IR(x, y, w, 0.6, A(col, 0.85));
  IR(x, y, 0.6, h, A(col, 0.50));
  IR(x, y + h - 0.6, w, 0.6, A(col, 0.30));
  IR(x + w - 0.6, y, 0.6, h, A(col, 0.42));
}
/* 封盖：比箱体宽一点的帽檐，dy = 呼吸位移 */
function pkgLid(x, y, w, h, col, dy) {
  IR(x, y + dy, w, h, A(mixC(col, PKG_DARK, 0.56), 0.99));
  IR(x, y + dy, w, 0.6, A(col, 0.95));
  IR(x, y + dy, 0.6, h, A(col, 0.55));
  IR(x + w - 0.6, y + dy, 0.6, h, A(col, 0.40));
}
/* 盖缝里的内腔光：dy>0（盖抬起）时露出的光更高，配合 alpha 脉动 */
function pkgGap(x, w, yTop, col, pu, rank, dy) {
  const a = Math.min(0.92, 0.13 + 0.22 * pu + rank * 0.06);
  const hh = 0.9 + Math.max(0, dy) * 0.85;
  IR(x, yTop - hh, w, hh, A(mixC(col, '#ffffff', 0.55), a));
}
/* 竖封条 + 流动短段 */
function pkgTapeV(cx, y0, y1, w, col, t, rank) {
  IR(cx - w / 2, y0, w, y1 - y0, A(mixC(col, '#ffffff', 0.10), 0.34));
  const seg = 2.3, gap = 2.1, step = seg + gap, spd = 1.3 + rank * 0.55;
  for (let yy = y0 + ((t * spd) % step) - step; yy < y1; yy += step) {
    const a = Math.max(y0, yy), b = Math.min(y1, yy + seg);
    if (b - a > 0.3) IR(cx - w / 2 + 0.3, a, w - 0.6, b - a, A(mixC(col, '#ffffff', 0.78), 0.88));
  }
}
/* 横封条 + 流动短段 */
function pkgTapeH(cy, x0, x1, h, col, t, rank) {
  IR(x0, cy - h / 2, x1 - x0, h, A(mixC(col, '#ffffff', 0.10), 0.34));
  const seg = 2.6, gap = 2.2, step = seg + gap, spd = 1.3 + rank * 0.55;
  for (let xx = x0 + ((t * spd) % step) - step; xx < x1; xx += step) {
    const a = Math.max(x0, xx), b = Math.min(x1, xx + seg);
    if (b - a > 0.3) IR(a, cy - h / 2 + 0.3, b - a, h - 0.6, A(mixC(col, '#ffffff', 0.78), 0.88));
  }
}

/* ---- ① role：竖高箱（正面单竖封条 + 人形贴标 + 四角护角） ---- */
function pkgRole(col, t, rank, pu, br) {
  pkgBody(-6, -1, 12, 12, col);
  pkgGap(-5.4, 10.8, -1, col, pu, rank, br * 0.9);
  pkgLid(-7, -4.6, 14, 3.6, col, br * 0.9);
  pkgTapeV(0, -0.9, 11, 2.4, col, t, rank);
  /* 人形贴标（"角色模块"） */
  ID(3.5, 3.1, 1.1, A(mixC(col, '#ffffff', 0.72), 0.95));
  IP([[1.7, 6.2], [2.3, 4.6], [4.7, 4.6], [5.3, 6.2]], A(mixC(col, '#ffffff', 0.5), 0.9));
  /* 四角护角 */
  const L = 2.2;
  IR(-6, 8.5, L, 0.9, A(col, 0.8)); IR(-6, 8.5, 0.9, L, A(col, 0.8));
  IR(6 - L, 8.5, L, 0.9, A(col, 0.8)); IR(5.1, 8.5, 0.9, L, A(col, 0.8));
  IR(-6, -0.9, L, 0.8, A(col, 0.42)); IR(-6, -0.9, 0.8, L, A(col, 0.42));
  IR(6 - L, -0.9, L, 0.8, A(col, 0.42)); IR(5.2, -0.9, 0.8, L, A(col, 0.42));
}

/* ---- ② skill：横扁箱（双卡扣 + 双斜刃贴标） ---- */
function pkgSkill(col, t, rank, pu, br) {
  pkgBody(-10, 0, 20, 9, col);
  pkgGap(-9.2, 18.4, 0, col, pu, rank, br * 0.9);
  pkgLid(-10.6, -3.5, 21.2, 3.5, col, br * 0.9);
  /* 两枚卡扣（横扁箱的封口特征） */
  IR(-7.8, -3.2 + br * 0.9, 3.0, 4.0, A(mixC(col, '#ffffff', 0.26), 0.92));
  IR(4.8, -3.2 + br * 0.9, 3.0, 4.0, A(mixC(col, '#ffffff', 0.26), 0.92));
  /* 两条竖向捆扎带（流动） */
  pkgTapeV(-7.0, 0.4, 9, 1.9, col, t, rank);
  pkgTapeV(7.0, 0.4, 9, 1.9, col, t * 1.15, rank);
  /* 双斜刃贴标 */
  IL(-3.2, 2.2, -0.6, 6.9, A('#ffffff', 0.92), 1.2);
  IL(-1.9, 2.2, 0.7, 6.9, A(col, 0.95), 1.2);
  IL(1.5, 2.2, 4.1, 6.9, A('#ffffff', 0.85), 1.2);
  IL(2.8, 2.2, 5.4, 6.9, A(col, 0.95), 1.2);
}

/* ---- ③ rolePlugin：方箱（盖前横胶带 + 十字胶带 + 方形芯片座） ---- */
function pkgRolePlugin(col, t, rank, pu, br) {
  pkgBody(-7, -0.5, 14, 10.5, col);
  pkgGap(-6.4, 12.8, -0.5, col, pu, rank, br * 0.9);
  pkgLid(-8, -4.2, 16, 3.7, col, br * 0.9);
  /* 盖前横胶带（方箱封口特征） */
  pkgTapeH(-1.2 + br * 0.9, -8, 8, 1.5, col, t * 0.9, rank);
  pkgTapeV(0, 0, 10, 2.6, col, t, rank);
  /* 方形芯片座贴标 */
  IR(-3.3, 3.3, 6.6, 5.4, A('#070b12', 0.86));
  IR(-3.3, 3.3, 6.6, 0.8, A(mixC(col, '#ffffff', 0.6), 0.9));
  IR(-3.3, 7.9, 6.6, 0.8, A(col, 0.7));
  for (let i = 0; i < 3; i++) IR(-2.5 + i * 2, 4.7, 1.2, 2.7, A(mixC(col, '#ffffff', 0.35), 0.6 + 0.35 * pu));
  /* 上两角护角 */
  IR(-7, -0.5, 2.0, 0.85, A(col, 0.5)); IR(-7, -0.5, 0.85, 2.0, A(col, 0.5));
  IR(5.0, -0.5, 2.0, 0.85, A(col, 0.5)); IR(6.15, -0.5, 0.85, 2.0, A(col, 0.5));
}

/* ---- ④ skillPlugin：斜盖方箱（斜封带流动 + 菱形芯片 + 右下切角） ---- */
function pkgSkillPlugin(col, t, rank, pu, br) {
  const bodyPts = [[-7, -0.6], [7, -0.6], [7, 7.4], [4.4, 10.6], [-7, 10.6]];
  IP(bodyPts, A(mixC(col, PKG_DARK, 0.74), 0.96));
  for (let i = 0; i < bodyPts.length; i++) {
    const a = bodyPts[i], b = bodyPts[(i + 1) % bodyPts.length];
    IL(a[0], a[1], b[0], b[1], A(col, i === 0 ? 0.9 : 0.45), 1);
  }
  pkgGap(-6.4, 12.6, -0.6, col, pu, rank, br * 0.9);
  /* 斜盖：平行四边形（比箱体略宽） */
  const dy = br * 0.9;
  IP([[-8, -4.2 + dy], [8, -4.2 + dy], [6.6, -0.8 + dy], [-6.6, -0.8 + dy]], A(mixC(col, PKG_DARK, 0.52), 0.99));
  IL(-8, -4.2 + dy, 8, -4.2 + dy, A(col, 0.95), 1);
  IL(8, -4.2 + dy, 6.6, -0.8 + dy, A(col, 0.5), 1);
  IL(-8, -4.2 + dy, -6.6, -0.8 + dy, A(col, 0.6), 1);
  /* 斜封带：先铺一条半透明底带（静态也读得出"斜封口"），再叠流动短段 */
  IP([[-6.6, -0.9], [-4.6, -0.9], [7.0, 8.1], [5.0, 8.1]], A(mixC(col, '#ffffff', 0.16), 0.40));
  const spd = 0.30 + rank * 0.13;
  for (let i = 0; i < 7; i++) {
    const u = ((i / 7) + (t * spd) % 1) % 1;
    const x = -5.6 + u * 11.2, y = -0.2 + u * 9.4;
    IR(x - 1.5, y - 0.7, 3.0, 1.5, A(mixC(col, '#ffffff', 0.72), 0.5 + 0.4 * (1 - Math.abs(u - 0.5) * 1.2)));
  }
  /* 菱形芯片（技能插件） */
  ID(0.4, 5.2, 3.4, A('#070b12', 0.86));
  IP([[0.4, 1.9], [3.6, 5.2], [0.4, 8.5], [-2.8, 5.2]], A(col, 0.30));
  IL(0.4, 1.9, 3.6, 5.2, A(mixC(col, '#ffffff', 0.6), 0.9), 1);
  IL(3.6, 5.2, 0.4, 8.5, A(mixC(col, '#ffffff', 0.45), 0.9), 1);
  IL(0.4, 8.5, -2.8, 5.2, A(col, 0.85), 1);
  IL(-2.8, 5.2, 0.4, 1.9, A(col, 0.85), 1);
  ID(0.4, 5.2, 1.0 + pu * 0.5, A('#ffffff', 0.85));
  /* 右下切角标 */
  IR(4.4, 10.0, 2.6, 0.7, A(col, 0.75));
}

/* ---- ⑤ aiNode：等轴测立方（顶部 X 绑带 + 节点天线 + 电路纹） ---- */
function pkgAiNode(col, t, rank, pu, br) {
  const dy = br * 0.8;
  const top = [[-7, -3.2 + dy], [0.2, -7.4 + dy], [7.6, -3.2 + dy], [0.4, 1.0 + dy]];
  const lf = [[-7, -3.2 + dy], [0.4, 1.0 + dy], [0.4, 9.2], [-7, 4.8]];
  const rt = [[0.4, 1.0 + dy], [7.6, -3.2 + dy], [7.6, 4.8], [0.4, 9.2]];
  IP(rt, A(mixC(col, PKG_DARK, 0.82), 0.97));
  IP(lf, A(mixC(col, PKG_DARK, 0.66), 0.97));
  IP(top, A(mixC(col, PKG_DARK, 0.48), 0.98));
  /* 棱线 */
  for (let i = 0; i < 4; i++) IL(top[i][0], top[i][1], top[(i + 1) % 4][0], top[(i + 1) % 4][1], A(col, 0.9), 1);
  IL(-7, -3.2 + dy, -7, 4.8, A(col, 0.5), 1);
  IL(-7, 4.8, 0.4, 9.2, A(col, 0.7), 1);
  IL(0.4, 9.2, 7.6, 4.8, A(col, 0.45), 1);
  IL(7.6, 4.8, 7.6, -3.2 + dy, A(col, 0.4), 1);
  /* 顶面 X 绑带（节点包的封口特征） */
  IL(-3.4, -5.3 + dy, 4.0, 0.6 + dy, A(mixC(col, '#ffffff', 0.55), 0.75), 1);
  IL(4.0, -5.3 + dy, -3.4, 0.6 + dy, A(mixC(col, '#ffffff', 0.35), 0.7), 1);
  /* 内腔光（正面中线） */
  IR(-6.4, 3.4, 6.4, 1.4, A(mixC(col, '#ffffff', 0.55), 0.14 + 0.22 * pu + rank * 0.05));
  /* 电路纹 */
  for (let i = 0; i < 3; i++) {
    const yy = 5.0 + i * 1.5;
    IR(-6.2, yy, 2.6 + (i % 2) * 1.4, 0.7, A(col, 0.5));
    IR(1.4, 5.4 + i * 1.6, 3.0 - (i % 2) * 1.2, 0.7, A(col, 0.45));
  }
  /* 节点天线 + 脉动 */
  const ant = 1.4 + pu * 0.9;
  IL(0.2, -7.2 + dy, 0.2, -9.8 - ant, A(col, 0.9), 1);
  ID(0.2, -9.9 - ant, 1.5 + pu * 0.8, A(mixC(col, '#ffffff', 0.62), 0.9));
  IRing(0.2, -9.9 - ant, 2.6 + pu * 1.6, A(col, 0.45 * (1 - pu * 0.5)));
}

/* ---- 通用纸箱（未登记 packageKind 的兜底） ---- */
function pkgGeneric(col, t, rank, pu, br) {
  pkgBody(-7, -0.8, 14, 10.8, col);
  pkgGap(-6.4, 12.8, -0.8, col, pu, rank, br * 0.9);
  pkgLid(-8, -4.4, 16, 3.6, col, br * 0.9);
  pkgTapeV(0, -0.6, 10.4, 2.5, col, t, rank);
  IR(-3.0, 4.2, 6.0, 4.6, A('#070b12', 0.8));
  IR(-3.0, 4.2, 6.0, 0.8, A(mixC(col, '#ffffff', 0.55), 0.85));
}

function gPackage(col, t, kind, rank) {
  const r = clamp(rank || 0, 0, 4);
  const spd = 0.85 + r * 0.30;                          /* 品质越高动得越快 */
  const pu = 0.5 + 0.5 * Math.sin(t * 1.8 * spd);       /* 内腔微光脉动 */
  const br = Math.sin(t * 1.5 * spd) * (0.55 + r * 0.28); /* 箱盖呼吸 */
  /* 箱体母题自身只占 ~18 单位，按 1.35 放大到与其它图腾同等的视觉重量 */
  const s0 = ICS;
  ICS = s0 * 1.35;
  glow(ICX, ICY - 2 * ICS, (10 + r * 1.8) * ICS, col, 0.06 + r * 0.045 + pu * (0.03 + r * 0.02));
  const k = String(kind || '');
  if (k === 'role') pkgRole(col, t, r, pu, br);
  else if (k === 'skill') pkgSkill(col, t, r, pu, br);
  else if (k === 'rolePlugin') pkgRolePlugin(col, t, r, pu, br);
  else if (k === 'skillPlugin') pkgSkillPlugin(col, t, r, pu, br);
  else if (k === 'aiNode') pkgAiNode(col, t, r, pu, br);
  else pkgGeneric(col, t, r, pu, br);
  /* 浮尘粒子：数量 = LPART（2 + 品质档） */
  const n = Math.max(2, LPART);
  for (let i = 0; i < n; i++) {
    const q = (((t * (0.5 + r * 0.15)) + i / n) % 1);
    const px = -5 + i * (10 / Math.max(1, n - 1)) + Math.sin(t * 1.6 + i * 1.7) * 0.9;
    IR(px, -5.5 - q * (5 + r), 1.2, 1.2, A(mixC(col, '#ffffff', 0.7), (1 - q) * (0.5 + r * 0.09)));
  }
  /* 品质 ≥ EPIC：外圈点阵；≥ LEGENDARY：额外脉动光环（沿用五档强度差） */
  if (r >= 2) {
    for (let i = 0; i < r + 1; i++) {
      const a2 = -Math.PI / 2 + t * (0.55 + r * 0.22) + i * PI2 / (r + 1);
      IR(Math.cos(a2) * 12.5 - 0.7, Math.sin(a2) * 10.5 - 0.7, 1.4, 1.4, A(mixC(col, '#ffffff', 0.8), 0.7));
    }
  }
  if (r >= 3) IRing(0, 1, 14.5, A(col, 0.14 + 0.10 * pu));
  ICS = s0;
}

/* skills */
function gMelee(col, t, lvl) {
  /* 太刀横斩剑气：近乎直线的长浅弧 + 长尾渐隐 */
  const S = 1.2;
  const p = (t * 0.9) % 1;
  const sweep = clamp(p / 0.62, 0, 1);
  const fade = p > 0.74 ? 1 - (p - 0.74) / 0.26 : 1;
  const X0 = -16.5, X1 = 16.5;
  const headX = X0 + sweep * (X1 - X0);
  const N = 68;
  const ycOf = function (u) { return -2.0 + Math.sin(Math.PI * Math.pow(u, 0.92)) * 3.3; };
  const thOf = function (u) { return Math.pow(Math.sin(Math.PI * Math.pow(u, 0.92)), 0.62) * 1.45 + 0.22; };

  /* 两道更细更淡的平行残影 */
  for (let g = 2; g >= 1; g--) {
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const x = X0 + u * (X1 - X0);
      if (x > headX - g * 1.4) continue;
      const y = ycOf(u) + thOf(u) + 0.45 + g * 1.05;
      const al = (0.14 / g) * (1 - Math.abs(x - headX) / 30) * fade;
      if (al <= 0.02) continue;
      IR(x * S - 0.5, y * S, 1.7, 0.85, A(col, al));
    }
  }

  /* 主体：中间厚、两端 1px 尖，尾部拉长渐隐 */
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const x = X0 + u * (X1 - X0);
    if (x > headX) continue;
    const back = headX - x;
    const near = clamp(1 - back / 26, 0, 1);
    const al = (0.08 + 0.92 * near) * fade;
    if (al <= 0.02) continue;
    const th = thOf(u), yc = ycOf(u);
    const band = mixC(col, '#ffffff', clamp(1 - back / 8, 0, 1) * 0.9);
    IR(x * S - 0.6, (yc - th) * S, 1.9, th * 2 * S, A(band, al * 0.85));
    IR(x * S - 0.6, (yc + th - 0.5) * S, 1.9, 0.85, A('#ffffff', al));
    IR(x * S - 0.6, (yc - th) * S, 1.9, Math.max(0.5, th * 0.7) * S, A(mixC(col, '#0b1018', 0.4), al * 0.5));
  }

  /* 刀头爆闪（不是箭头） */
  if (sweep > 0.04) {
    const hy = ycOf(clamp((headX - X0) / (X1 - X0), 0, 1)) * S;
    const hx = headX * S;
    IR(hx - 1, hy - 1, 2.1, 2.1, A('#ffffff', 0.9 * fade));
    glow(ICX + hx * ICS, ICY + hy * ICS, 6.5 * ICS, col, 0.26 * fade);
    for (let i = 0; i < 3; i++) {
      const a = -0.6 + i * 0.6;
      IR(hx + Math.cos(a) * 3.0, hy + Math.sin(a) * 3.0, 1.5, 1.5, A('#ffffff', 0.5 * fade));
    }
  }
}

function gStraight(col, t, lvl) {
  const p = (t * 1.1) % 1;
  const x = -14 + p * 28;
  for (let i = 0; i < 10; i++) IR(x - i * 1.6, -1, 2, 2, A(col, 0.7 - i * 0.06));
  IP([[x + 2, 0], [x - 4, -4], [x - 4, 4]], A('#ffffff', 0.95));
  IP([[x, -1.5], [x + 4 + lvl, 0], [x, 1.5]], A(col, 0.9));
  IR(-14, 4, 28, 1, A(col, 0.25));
  for (let i = 0; i < lvl; i++) IR(-10 + i * 5, 8, 3, 2, A(col, 0.6));
}

function gVertical(col, t, lvl) {
  /* 定点：从上方落向标记点 */
  const p = (t * 0.8) % 1;
  const gy = 9;
  IRing(0, gy, 9, A(col, 0.55));
  IRing(0, gy, 6, A(col, 0.26));
  IR(-11, gy, 5, 1, A(col, 0.7));
  IR(6, gy, 5, 1, A(col, 0.7));
  ID(0, gy, 1.6, A(col, 0.85));
  const fy = -11 + p * 20;
  IR(-3, fy - 8, 6, 8, A(col, 0.22));
  IR(-1.5, fy - 8, 3, 8, A(col, 0.72));
  IR(-0.5, fy - 8, 1, 8, A('#ffffff', 0.6));
  IR(-7, fy - 4, 1, 4, A(col, 0.30));
  IR(6, fy - 4, 1, 4, A(col, 0.30));
  IP([[-5, fy], [5, fy], [0, fy + 6]], A('#ffffff', 0.96));
  IP([[-3, fy + 1], [3, fy + 1], [0, fy + 4]], A(col, 0.9));
  glow(ICX, ICY + fy * ICS, 10 * ICS, col, 0.32);
  if (p > 0.78) {
    const q = (p - 0.78) / 0.22;
    IRing(0, gy, 3 + q * 9, A('#ffffff', 0.85 * (1 - q)));
    IRing(0, gy, 6 + q * 13, A(col, 0.55 * (1 - q)));
    for (let i = 0; i < 5; i++) {
      const a = -0.8 + i * 0.4;
      IR(Math.cos(a) * (5 + q * 10), gy + Math.sin(a) * (5 + q * 10) * 0.45, 2, 2, A('#ffffff', 0.8 * (1 - q)));
    }
  }
}

function gDash(col, t, lvl) {
  const p = (t * 0.9) % 1;
  const x = -13 + p * 26;
  for (let i = 0; i < 4; i++) {
    const tx = x - i * 4;
    IP([[tx, -6], [tx + 5, 0], [tx, 6], [tx - 3, 0]], A(col, 0.5 - i * 0.1));
  }
  IP([[x, -7], [x + 6, 0], [x, 7], [x - 5, 0]], A('#ffffff', 0.85));
  for (let i = 0; i < 5; i++) IR(-13 + i * 6, 10, 3, 1, A(col, 0.4));
  if (lvl > 2) IRing(x, 0, 9, A(col, 0.25));
}

/* exclusive variants */
function gSword(col, t, kind) {
  const jab = Math.round(1 + Math.sin(t * 3) * 1.5);
  if (kind === '长剑') {
    IP([[-2, 12], [2, 12], [2, -16 - jab], [-2, -16 - jab]], A('#e9f6ff', 0.9));
    IR(-7, 9, 14, 2, A(col, 0.95));
    IR(-1.5, 11, 3, 5, A(col, 0.8));
    for (let i = 0; i < 3; i++) IR(-12 + i * 10, -2 + i * 3, 4, 1, A(col, 0.4));
  } else if (kind === '双刀') {
    /* 双刀（服务端 近战·双刀）：两柄斜刀交叉成 X，反相上撩，交点闪白。
       旧版没有这一支 → 会被下面的 else 当成重锤画，是"图标和设计不一样"的一处来源。 */
    const cyc = (t * 0.85) % 1;
    const lA = Math.sin(cyc * PI2) * 1.8;
    const lB = Math.sin(cyc * PI2 + Math.PI) * 1.8;
    const wG = 2.0, wT = 0.62;
    /* quad(柄, 尖, 法线, 上撩量)：刀身是从柄到尖逐渐收细的四边形 */
    const quad = function (g, tip, n, lift) {
      return [
        [g[0] - n[0] * wG, g[1] - n[1] * wG - lift],
        [tip[0] - n[0] * wT, tip[1] - n[1] * wT - lift],
        [tip[0] + n[0] * wT, tip[1] + n[1] * wT - lift],
        [g[0] + n[0] * wG, g[1] + n[1] * wG - lift]
      ];
    };
    /* 右刀（先画，压在下面） */
    IP(quad([10.5, 9.5], [-6.5, -10.5], [0.763, -0.648], lB), A('#cfe4f6', 0.9));
    /* 左刀 */
    IP(quad([-10.5, 9.5], [6.5, -10.5], [0.763, 0.648], lA), A('#eef8ff', 0.96));
    /* 刀柄（品质色）+ 护手细横条 */
    IR(-12.8, 9.4 - lA, 4.4, 2.4, A(col, 0.95));
    IR(8.4, 9.4 - lB, 4.4, 2.4, A(col, 0.95));
    IL(-9.8, 7.2 - lA, -7.2, 11.6 - lA, A('#ffffff', 0.6), 1);
    IL(7.2, 7.2 - lB, 9.8, 11.6 - lB, A('#ffffff', 0.55), 1);
    /* 交点火花 */
    const kd = 0.5 + 0.5 * Math.sin(t * 4.4);
    ID(0, -0.4, 2.2 + kd * 1.6, A('#ffffff', 0.92));
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + i * 2.1 + t * 2;
      IR(Math.cos(a) * (6 + kd * 3) - 0.8, -0.4 + Math.sin(a) * (6 + kd * 3) - 0.8, 1.6, 1.6, A(col, 0.8));
    }
  } else if (kind === '匕首') {
    /* horizontal dagger, tip pointing right: fast thrust then retract */
    const cyc = (t * 0.9) % 1;
    const push = cyc < 0.2 ? Math.round(cyc / 0.2 * 4)
               : (cyc < 0.48 ? 4 - Math.round((cyc - 0.2) / 0.28 * 4) : 0);
    const x = push;
    for (let i = 0; i < 3; i++) IR(-16 + x + i * 2, -4 + i * 3, 7 - i * 2, 1, A(col, 0.36 - i * 0.09));
    IR(-14 + x, -1.5, 2, 3, A(col, 0.95));
    IR(-12 + x, -1, 4, 2, A(col, 0.72));
    IR(-8 + x, -4, 2, 8, A(col, 0.95));
    IR(-9 + x, -4, 3, 1, A('#ffffff', 0.5));
    IP([[-6 + x, -2.2], [5 + x, -1.2], [8 + x, 0], [5 + x, 1.2], [-6 + x, 2.2]], A('#e9f6ff', 0.96));
    IR(-6 + x, -1, 11, 1, A('#ffffff', 0.65));
    if (push >= 3) {
      IP([[10 + x, -3], [15 + x, 0], [10 + x, 3]], A('#ffffff', 0.85));
      glow(ICX + (11 + x) * ICS, ICY, 9 * ICS, col, 0.32);
      for (let i = 0; i < LPART; i++) {
        const a = t * 3 + i * 2.1;
        IR(9 + x + Math.cos(a) * 4, Math.sin(a) * 4, 2, 2, A(col, 0.7));
      }
    }
  } else if (kind === '旋风斩') {
    for (let k = 0; k < 3; k++) {
      for (let i = 0; i < 18; i++) {
        const a = t * 3 + k * 2.1 + i * 0.22;
        const r = 4 + k * 4;
        IR(Math.cos(a) * r - 1, Math.sin(a) * r - 1, 2, 2, A(col, 0.85 - k * 0.2));
      }
    }
    ID(0, 0, 3, A('#ffffff', 0.9));
  } else {
    /* hammer, head facing DOWN: raise -> heavy slam -> ground impact */
    const cyc = (t * 0.52) % 1;
    let hy;
    if (cyc < 0.5) {
      hy = -2 - Math.round(Math.sin((cyc / 0.5) * Math.PI * 0.5) * 7);
    } else if (cyc < 0.66) {
      const k = (cyc - 0.5) / 0.16;
      hy = -9 + Math.round(k * k * 16);
    } else if (cyc < 0.84) {
      hy = 7;
    } else {
      const k = (cyc - 0.84) / 0.16;
      hy = 7 - Math.round(k * 9);
    }
    /* slim handle + collar */
    IR(-1, hy - 8, 2, 8, A(mixC(col, '#1a2330', 0.35), 0.95));
    IR(-1, hy - 8, 1, 8, A(mixC(col, '#ffffff', 0.30), 0.85));
    IR(-3, hy - 9, 6, 2, A(col, 0.95));
    /* thick head block */
    IP([[-8, hy], [8, hy], [9, hy + 7], [-9, hy + 7]], A('#e7f1f8', 0.97));
    IP([[-8, hy], [8, hy], [8, hy + 2], [-8, hy + 2]], A('#ffffff', 0.95));
    IP([[-9, hy + 3], [9, hy + 3], [9, hy + 5], [-9, hy + 5]], A(mixC(col, '#ffffff', 0.25), 0.9));
    IP([[-9, hy + 5], [9, hy + 5], [9, hy + 7], [-9, hy + 7]], A(mixC(col, '#0b1018', 0.35), 0.95));
    IR(-7, hy + 2, 2, 3, A('#ffffff', 0.55));
    IR(5, hy + 2, 2, 3, A('#ffffff', 0.35));
    IR(-10, hy + 7, 20, 1, A(mixC(col, '#ffffff', 0.55), 0.95));
    if (cyc >= 0.64 && cyc < 0.88) {
      const q = clamp((cyc - 0.64) / 0.24, 0, 1);
      const gy = 15;
      IRing(0, gy, 3 + q * 10, A(col, 0.95 * (1 - q)));
      IRing(0, gy, 2 + q * 5, A('#ffffff', 0.85 * (1 - q)));
      IR(-14, gy, 28, 1, A('#ffffff', 0.7 * (1 - q)));
      for (let i = 0; i < LPART; i++) {
        const a = -Math.PI * (0.10 + 0.80 * (i / Math.max(1, LPART - 1)));
        IR(Math.cos(a) * (5 + q * 12), gy + Math.sin(a) * (2 + q * 4), 2, 2, A('#ffffff', 0.95 * (1 - q)));
      }
      glow(ICX, ICY + gy * ICS, 15 * ICS, col, 0.55 * (1 - q));
    }
    for (let i = 0; i < LPART; i++) IR(-10 + i * 5, -14 - Math.round(Math.abs(Math.sin(t * 2 + i)) * 2), 2, 2, A(col, 0.40));
  }
}

function gShot(col, t, kind) {
  if (kind === '穿甲') {
    const cyc = (t * 0.75) % 1;
    const px = -15 + cyc * 30;
    IR(-3, -13, 6, 26, A(col, 0.35));
    for (let i = 0; i < 5; i++) IR(-3, -11 + i * 5.5, 6, 1, A(col, 0.55));
    /* hole punched once the arrow passes */
    if (px > -2) {
      IR(-4, -4, 8, 8, '#05060c');
      IR(-4, -4, 8, 1, A('#ffffff', 0.5));
      IR(-4, 3, 8, 1, A('#ffffff', 0.5));
    }
    IL(Math.max(-16, px - 12), 0, Math.min(16, px), 0, A('#ffffff', 0.95), 1.5);
    IP([[px + 3, 0], [px - 4, -4], [px - 4, 4]], A('#ffffff', 0.98));
    for (let i = 0; i < LPART; i++) IR(-14 + ((t * 20 + i * 7) % 28), -10 + i * 5, 3, 1, A(col, 0.35));
  } else if (kind === '连射') {
    for (let i = 0; i < 3; i++) {
      const xx = -10 + ((t * 22 + i * 9) % 24);
      IR(xx, -8 + i * 6, 6, 2, A(col, 0.9));
      IP([[xx + 8, -7 + i * 6], [xx + 5, -9 + i * 6], [xx + 5, -5 + i * 6]], A('#ffffff', 0.8));
    }
  } else if (kind === '霰弹') {
    for (let i = 0; i < 5; i++) {
      const a = -0.6 + i * 0.3;
      const xx = -12 + ((t * 18 + i * 4) % 18);
      IL(xx, 0, xx + 8 * Math.cos(a), 8 * Math.sin(a), A(col, 0.85));
      IR(xx + 8 * Math.cos(a) - 1, 8 * Math.sin(a) - 1, 2, 2, A('#ffffff', 0.8));
    }
  } else {
    /* sniper: scope charges, shot fires on the beat */
    const cyc = (t * 0.62) % 1;
    const chg = cyc < 0.6 ? cyc / 0.6 : 0;
    const rr = 8 - Math.round(chg * 3);
    IRing(-9, 0, rr, A(col, 0.85));
    IRing(-9, 0, rr + 3, A(col, 0.22));
    IL(-9 - rr - 3, 0, -9 + rr + 3, 0, A(col, 0.35), 1);
    IL(-9, -rr - 3, -9, rr + 3, A(col, 0.35), 1);
    IR(-10, -1, 3, 2, A('#ffffff', 0.95));
    if (cyc > 0.6) {
      const f = (cyc - 0.6) / 0.4;
      const ex = -6 + f * 22;
      IR(-6, -1, Math.min(22, ex + 6), 2, A('#ffffff', 0.95 * (1 - f * 0.4)));
      IR(-6, -1, Math.min(22, ex + 6), 1, A(col, 0.9));
      if (f > 0.85) IRing(ex, 0, 3 + (f - 0.85) * 40, A('#ffffff', 0.6 * (1 - f) * 6));
    } else {
      for (let i = 0; i < 2; i++) IR(-9 + (i - 0.5) * 3, -1, 1, 2, A(col, 0.5 + 0.5 * chg));
    }
    for (let i = 0; i < LPART; i++) IR(-14 + ((t * 12 + i * 6) % 26), 6 + i * 2, 2, 1, A(col, 0.3));
  }
}

function gStrike(col, t, kind) {
  if (kind === '火球') {
    /* falling fireball: ball centred, trail straight above it */
    const p = (t * 0.9) % 1;
    const y = -4.5 + p * 5;
    /* trail above the ball */
    for (let i = 1; i <= 7; i++) {
      const q = i / 7;
      const tw = Math.max(1, 3.4 * (1 - q));
      IR(-tw / 2, y - q * 11, tw, 2.4, A(mixC('#ffb020', Pal.red, q), 0.7 * (1 - q * 0.8)));
    }
    for (let i = 0; i < 4; i++) {
      const q = (t * 1.6 + i * 0.25) % 1;
      IR(Math.sin(i * 2.1 + t) * 2.4, y - 2 - q * 10, 1.6, 1.6, A('#ffd27a', 0.7 * (1 - q)));
    }
    /* body */
    disc(ICX, ICY + y * ICS, 5.4 * ICS, A('#ffb020', 0.28));
    disc(ICX, ICY + y * ICS, 4.0 * ICS, A('#ffb020', 0.95));
    disc(ICX, ICY + y * ICS, 2.3 * ICS, A('#fff2c8', 1));
    glow(ICX, ICY + y * ICS, 12 * ICS, '#ffb020', 0.45);
    for (let i = 0; i < LPART + 1; i++) {
      const a = i * PI2 / (LPART + 1) + t * 2;
      IR(Math.cos(a) * 6.4, y + Math.sin(a) * 6.4, 2, 2, A(col, 0.8));
    }
    /* impact at the bottom on the beat */
    if (p > 0.78) {
      const q = (p - 0.78) / 0.22;
      IRing(0, 11, 3 + q * 8, A('#ffb020', 0.85 * (1 - q)));
      IRing(0, 11, 2 + q * 4, A('#ffffff', 0.6 * (1 - q)));
      for (let i = 0; i < LPART; i++) {
        const a = -Math.PI * (0.12 + 0.76 * (i / Math.max(1, LPART - 1)));
        IR(Math.cos(a) * (4 + q * 9), 11 + Math.sin(a) * (2 + q * 4), 2, 2, A('#ffd27a', 0.85 * (1 - q)));
      }
    }
  } else if (kind === '箭雨') {
    for (let i = 0; i < 4; i++) {
      const p = ((t * 0.8 + i * 0.25) % 1);
      const x = -9 + i * 6;
      const y = -16 + p * 26;
      IL(x, y - 5, x, y, A(col, 0.9));
      IP([[x, y + 2], [x - 3, y - 4], [x + 3, y - 4]], A('#ffffff', 0.8));
    }
    IR(-11, 11, 22, 1, A(col, 0.5));
  } else if (kind === '藤蔓') {
    for (let i = 0; i < 3; i++) {
      const ph = t * 1.6 + i * 2;
      const h = 4 + (Math.sin(ph) * 0.5 + 0.5) * 12;
      IL(-8 + i * 8, 11, -8 + i * 8 + Math.sin(ph) * 3, 11 - h, A(col, 0.85), 1.5);
      IR(-8 + i * 8 + Math.sin(ph) * 3 - 2, 9 - h, 4, 2, A('#ffffff', 0.6));
    }
    IR(-12, 11, 24, 1, A(col, 0.4));
  } else {
    /* 诅咒：碎裂的环 + 邪眼 + 滴落 + 病态绿 */
    const PUR = '#5a2a7a', GRN = '#8fd14f', BONE = '#dfe4d0';
    const pu = 0.5 + 0.5 * Math.sin(t * 1.7);
    /* 破碎外环（带缺口与侵蚀凸起） */
    for (let i = 0; i < 64; i++) {
      const a = -Math.PI / 2 + (i / 64) * PI2;
      const gap = (i > 8 && i < 12) || (i > 26 && i < 30) || (i > 46 && i < 50);
      if (gap) continue;
      const r = 11.6 + (i % 5 === 0 ? 1.0 : 0) + pu * 0.5;
      IR(Math.cos(a) * r - 0.8, Math.sin(a) * r - 0.8, 2.0, 2.0, A(i % 3 === 0 ? PUR : mixC(PUR, GRN, 0.35), 0.95));
    }
    /* 尖刺 */
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + i * (PI2 / 5) + 0.4;
      IP([[Math.cos(a) * 10.5, Math.sin(a) * 10.5],
          [Math.cos(a + 0.16) * 10.5, Math.sin(a + 0.16) * 10.5],
          [Math.cos(a + 0.08) * (15 + pu * 1.2), Math.sin(a + 0.08) * (15 + pu * 1.2)]], A(PUR, 0.9));
    }
    /* 邪眼 */
    const blink = (t * 0.45) % 1;
    const open = blink < 0.1 ? 1 - Math.abs(blink - 0.05) / 0.05 : (blink > 0.12 && blink < 0.9 ? 1 : 0.15);
    if (open > 0.4) {
      IP([[-6.5, 0], [0, -4.2 * open], [6.5, 0], [0, 4.2 * open]], A(GRN, 0.92));
      IP([[-4.6, 0], [0, -2.6 * open], [4.6, 0], [0, 2.6 * open]], A('#101a08', 0.95));
      IP([[0, -2.8 * open], [1.3, 0], [0, 2.8 * open], [-1.3, 0]], A(BONE, 0.9));
    } else {
      IR(-5, 0, 10, 0.9, A(GRN, 0.8));
    }
    /* 滴落 */
    for (let i = 0; i < 3; i++) {
      const q = (t * 0.55 + i * 0.34) % 1;
      const dx = -4 + i * 4;
      IR(dx, 4 + q * 9, 1.6, 2.4, A(mixC(GRN, PUR, q), 0.9 * (1 - q * 0.7)));
      if (q > 0.8) IR(dx - 0.6, 4 + q * 9 + 2.2, 2.6, 1.4, A(GRN, 0.5 * (1 - q)));
    }
    /* 不祥脉动 */
    IRing(0, 0, 15, A(PUR, 0.10 + pu * 0.16));
  }
}
function gMove(col, t, kind) {
  if (kind === '盾突') {
    const x = -12 + ((t * 1.1) % 1) * 20;
    IP([[x, -10], [x + 8, -6], [x + 8, 6], [x, 10], [x - 4, 0]], A(col, 0.85));
    IP([[x - 1, -6], [x + 4, -4], [x + 4, 4], [x - 1, 6]], A('#ffffff', 0.35));
    for (let i = 0; i < 3; i++) IR(x - 8 - i * 4, -3 + i * 3, 4, 1, A(col, 0.4));
  } else if (kind === '瞬移') {
    /* vanish -> reappear in front, with afterimage + shock ring (no drift) */
    const p = (t * 0.85) % 1;
    const homeX = -9, destX = 9;
    if (p < 0.42) {
      const fade = 1 - p / 0.42;
      IR(homeX - 1, -7, 3, 14, A('#ffffff', 0.25 + 0.6 * fade));
      IR(homeX, -1, 4, 2, A(col, 0.5 * fade));
      for (let i = 1; i <= 3; i++) IR(homeX - i * 3, -6, 2, 12, A(col, 0.30 * fade - i * 0.06));
      for (let i = 0; i < 3; i++) IR(homeX - 4 + i * 3, Math.round(6 - p * 20), 2, 2, A(col, 0.6 * fade));
    } else if (p < 0.5) {
      IR(homeX, -1, 4, 2, A(col, 0.35));
    } else {
      const q = (p - 0.5) / 0.5;
      IR(destX - 1, -7, 3, 14, A('#ffffff', 0.95));
      IR(destX, -1, 4, 2, A(col, 0.95));
      for (let i = 1; i <= 2; i++) IR(destX - i * 4, -6, 2, 12, A(col, 0.22 - i * 0.06));
      if (q < 0.6) {
        const s = q / 0.6;
        IRing(destX, 0, 3 + s * 11, A(col, 0.8 * (1 - s)));
        IRing(destX, 0, 2 + s * 6, A('#ffffff', 0.5 * (1 - s)));
        for (let i = 0; i < LPART; i++) {
          const a = i * PI2 / LPART;
          IR(destX + Math.cos(a) * (4 + s * 10), Math.sin(a) * (4 + s * 10), 2, 2, A(col, 0.8 * (1 - s)));
        }
      }
    }
  } else if (kind === '突刺') {
    const x = -12 + ((t * 1.6) % 1) * 22;
    IL(x - 10, 0, x + 8, 0, A(col, 0.5 - 0.3 * (x / 10)), 1);
    IP([[x + 10, 0], [x + 2, -4], [x + 2, 4]], A('#ffffff', 0.95));
    IR(x + 4, -1, 8, 2, A(col, 0.9));
  } else {
    const p = (t * 1.1) % 1;
    const x = 10 - p * 24;
    IR(x, -7, 3, 14, A('#ffffff', 0.85));
    for (let i = 0; i < 3; i++) IR(x + 5 + i * 5, -4 + i * 4, 4, 1, A(col, 0.5));
    IL(x + 3, 0, x + 12, 0, A(col, 0.4), 1);
  }
}

function gRoleCore(col, t, type, focus) {
  const sp = type === 'balanced' ? 0 : type === 'specialized' ? 1 : 2;
  if (sp === 0) {
    const p = [];
    for (let i = 0; i < 6; i++) { const a = t * 0.5 + i * PI2 / 6; p.push([Math.cos(a) * 9, Math.sin(a) * 9]); }
    IP(p, A(col, 0.18));
    for (let i = 0; i < 6; i++) IL(p[i][0], p[i][1], p[(i + 1) % 6][0], p[(i + 1) % 6][1], A(col, 0.85));
  } else if (sp === 1) {
    /* 特化 = 正方形 */
    const p = [];
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * PI2 / 4 + t * 0.30;
      p.push([Math.cos(a) * 9.5, Math.sin(a) * 9.5]);
    }
    IP(p, A(col, 0.18));
    for (let i = 0; i < 4; i++) IL(p[i][0], p[i][1], p[(i + 1) % 4][0], p[(i + 1) % 4][1], A(col, 0.95));
    IP([[ -3.5, -3.5], [3.5, -3.5], [3.5, 3.5], [-3.5, 3.5]], A(col, 0.30));
    IRing(0, 0, 13, A(col, 0.30));
  } else {
    /* 专家 = 三角形 */
    const p = [];
    for (let i = 0; i < 3; i++) { const a = -Math.PI / 2 + i * PI2 / 3 + t * 0.78; p.push([Math.cos(a) * 11, Math.sin(a) * 11]); }
    IP(p, A(col, 0.18));
    for (let i = 0; i < 3; i++) IL(p[i][0], p[i][1], p[(i + 1) % 3][0], p[(i + 1) % 3][1], A(col, 0.95));
    IRing(0, 0, 13, A(col, 0.30));
    IRing(0, 0, 15, A(col, 0.16));
  }
  const pu = 0.5 + 0.5 * Math.sin(t * 2.6);
  ID(0, 0, 3 + pu * 2, A(mixC(col, '#ffffff', 0.65), 0.95));
  glow(ICX, ICY, 10 * ICS, col, 0.25);
  /* focus emblem */
  if (focus && focus !== 'none') {
    const fc = GC[focus] || col;
    const ex = 11, ey = 11;
    if (focus === 'hp') { IR(ex - 3, ey - 3, 6, 6, A(fc, 0.9)); IR(ex - 1, ey - 5, 2, 10, A(fc, 0.9)); IR(ex - 5, ey - 1, 10, 2, A(fc, 0.9)); }
    else if (focus === 'atk') { IP([[ex, ey - 5], [ex + 3, ey + 4], [ex, ey + 2], [ex - 3, ey + 4]], A(fc, 0.95)); }
    else if (focus === 'def') { IP([[ex, ey - 5], [ex + 4, ey - 2], [ex + 4, ey + 2], [ex, ey + 5], [ex - 4, ey + 2], [ex - 4, ey - 2]], A(fc, 0.9)); }
    else if (focus === 'sp') { IP([[ex - 1, ey - 5], [ex + 3, ey - 5], [ex, ey], [ex + 3, ey], [ex - 2, ey + 5], [ex - 1, ey]], A(fc, 0.95)); }
    else { ID(ex, ey, 4, A(fc, 0.9)); ID(ex - 1, ey - 1, 1.5, A('#ffffff', 0.7)); }
  }
}

/* ---- crit family: role-side star vs skill-side star, rate vs damage ---- */
function starPath(cx, cy, r0, r1, pts, rot) {
  const out = [];
  for (let i = 0; i < pts * 2; i++) {
    const a = rot + i * Math.PI / pts;
    const rr = i % 2 === 0 ? r0 : r1;
    out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return out;
}
function starLine(cx, cy, r0, r1, pts, rot, col) {
  const p2 = starPath(cx, cy, r0, r1, pts, rot);
  for (let i = 0; i < p2.length; i++) IL(p2[i][0], p2[i][1], p2[(i + 1) % p2.length][0], p2[(i + 1) % p2.length][1], col);
}
function gCritRate(col, t, n) {
  /* 角色插件·暴击率：概率环 + 空心星 + 扫动的指针 */
  for (let i = 0; i < 16; i++) {
    const a = -Math.PI / 2 + (i / 16) * PI2;
    const on = i < 6;
    IR(Math.cos(a) * 12 - 0.5, Math.sin(a) * 12 - 0.5, 1.6, 1.6, A(on ? col : '#ffffff', on ? 0.85 : 0.10));
  }
  starLine(0, 0, 8.5, 3.6, 5, -Math.PI / 2, A(col, 0.95));
  starLine(0, 0, 5, 2, 5, -Math.PI / 2, A('#ffffff', 0.35));
  const a2 = t * 1.5;
  IR(Math.cos(a2) * 12 - 1, Math.sin(a2) * 12 - 1, 2.5, 2.5, A('#ffffff', 0.95));
  for (let i = 0; i < LPART; i++) IR(-7 + i * 4, 13, 3, 2, A(col, 0.55));
}
function gCritDmg(col, t, n) {
  /* 角色插件·致命：实心星 + 伤害柱 + 冲击刻度 */
  const k = 0.5 + 0.5 * Math.sin(t * 3.2);
  IP(starPath(0, 1, 9 + k * 2, 4 + k, 4, -Math.PI / 2 + t * 0.3), A(col, 0.95));
  IP(starPath(0, 1, 4.5 + k, 2, 4, -Math.PI / 2 + t * 0.3), A('#ffffff', 0.85));
  IR(-2, -16, 4, 5 + Math.round(k * 4), A('#ffffff', 0.95));
  IR(-5, -12, 10, 1, A(col, 0.6));
  IR(-7, 13, 14, 2, A(col, 0.5));
  for (let i = 0; i < LPART; i++) {
    const a = t * 3 + i * 2.1;
    IR(Math.cos(a) * 13 - 1, 1 + Math.sin(a) * 13 - 1, 2, 2, A(col, 0.75));
  }
}
function gSkCritRate(col, t, n) {
  /* 技能插件·暴击率：技能弧光 + 命中点空心星 */
  const p2 = (t * 0.9) % 1;
  for (let i = 0; i <= 22; i++) {
    const a = -1.3 + (i / 22) * 2.6;
    const al = 0.25 + 0.75 * Math.max(0, 1 - Math.abs(p2 - i / 22) * 2.2);
    IR(Math.cos(a) * 10 - 1, Math.sin(a) * 10 - 0.6, 2, 2, A(col, al));
  }
  starLine(6, -4, 6, 2.6, 5, -Math.PI / 2 + t * 0.6, A('#ffffff', 0.9));
  starLine(6, -4, 4, 1.8, 5, -Math.PI / 2 + t * 0.6, A(col, 0.6));
  IRing(6, -4, 9, A(col, 0.25));
  for (let i = 0; i < LPART; i++) IR(6 + Math.cos(t * 2 + i * 2) * 11 - 1, -4 + Math.sin(t * 2 + i * 2) * 11 - 1, 2, 2, A(col, 0.6));
}
function gSkCritDmg(col, t, n) {
  /* 技能插件·暴击伤害：技能弧光 + 命中实心星 + 倍率柱 */
  const p2 = (t * 0.9) % 1;
  for (let i = 0; i <= 22; i++) {
    const a = -1.3 + (i / 22) * 2.6;
    const al = 0.25 + 0.75 * Math.max(0, 1 - Math.abs(p2 - i / 22) * 2.2);
    IR(Math.cos(a) * 10 - 1, Math.sin(a) * 10 - 0.6, 2, 2, A(col, al));
  }
  const k = 0.5 + 0.5 * Math.sin(t * 3.4);
  IP(starPath(6, -3, 7 + k * 2, 3 + k, 4, -Math.PI / 2), A('#ffffff', 0.95));
  IP(starPath(6, -3, 3.4 + k, 1.6, 4, -Math.PI / 2), A(col, 0.9));
  IR(0, 12, 14, 2, A('#ffffff', 0.8));
  IR(0, 12, Math.max(2, Math.round(14 * (0.45 + k * 0.5))), 2, A(col, 0.95));
  IRing(6, -3, 11, A(col, 0.22));
}

/* =====================================================================
   AI 节点图腾（键 = 'ai_<nodeId>'）
   ---------------------------------------------------------------------
   catalog 里没有 AI 节点，这一族按 catalog 的"模块"语言补齐：
     统一外形 = 切角节点框 + 顶部类别色条（流程/条件/感知/动作/取值各一色）
     内芯按具体 nodeId 换形（顺序/分支、与/或/阈值/随机/就绪、各类读数、各类动作、取值）
   颜色：主笔画沿用品质色（LCUR），类别色只做色条与共鸣光 —— 品质信息不被抢。
   ===================================================================== */
const AI_HUE = { flow: Pal.cyan, cond: Pal.amber, sense: Pal.acid, act: Pal.mag, val: Pal.violet };
const AI_NODE_CLASS = {
  f_seq: 'flow', f_if: 'flow',
  c_and: 'cond', c_or: 'cond', c_gap_less: 'cond', c_gap_greater: 'cond',
  c_hp_below: 'cond', c_random: 'cond', c_skill_ready: 'cond',
  s_my_hp: 'sense', s_my_hp_pct: 'sense', s_my_sp: 'sense', s_my_mp_pct: 'sense',
  s_my_cd: 'sense', s_tick: 'sense', s_gap: 'sense', s_foe_hp_pct: 'sense',
  a_advance: 'act', a_retreat: 'act', a_dodge_back: 'act', a_defend: 'act',
  a_wait: 'act', a_skill: 'act',
  v_number: 'val',
  /* 2026-11-24：16 个可拥有积木（nodeId 与 server/data/ai-node-catalog.json、编辑器调色板一一对应）。
     此前只登记了旧的 54 原语 id → ai_move / ai_if … 全部落「未登记」占位并刷 console.warn。 */
  if: 'flow', ifloop: 'flow', loop: 'flow', brk: 'flow', mark: 'flow', jump: 'flow',
  facing: 'cond', gap: 'cond', random: 'cond',
  hp_self: 'sense', hp_foe: 'sense',
  move: 'act', defend: 'act', wait: 'act', dodge: 'act', skill: 'act'
};
/* 新 nodeId → 既有母题（画同一个形，不再各写一套） */
const AI_ALIAS = {
  if: 'f_if', ifloop: 'f_ifloop', loop: 'f_loop', brk: 'f_brk', mark: 'f_mark', jump: 'f_jump',
  facing: 'c_facing', gap: 'c_gap_less', random: 'c_random',
  hp_self: 's_my_hp', hp_foe: 's_foe_hp_pct',
  move: 'a_advance', defend: 'a_defend', wait: 'a_wait', dodge: 'a_dodge_back', skill: 'a_skill'
};
/* 切角节点框（20×20 单位，四角切 4） */
function aiFrame(c, a) {
  const s = 10, k = 4;
  IR(-s + k, -s, 2 * (s - k), 1, A(c, a));
  IR(-s + k, s - 1, 2 * (s - k), 1, A(c, a));
  IR(-s, -s + k, 1, 2 * (s - k), A(c, a));
  IR(s - 1, -s + k, 1, 2 * (s - k), A(c, a));
  IL(-s, -s + k, -s + k, -s, A(c, a), 1);
  IL(s - 1, -s + k, s - k, -s, A(c, a), 1);
  IL(-s, s - 1 - k, -s + k, s - 1, A(c, a), 1);
  IL(s - 1, s - 1 - k, s - k, s - 1, A(c, a), 1);
}
function aiArrow(x0, x1, c, a) { IP([[x0, -4.0], [x1, 0], [x0, 4.0]], A(c, a)); }
/* 任意方向的箭头头部（循环/转向母题用） */
function aiArrowHead(x, y, ang, c, a, s) {
  const k = s || 2.4;
  IP([
    [x + Math.cos(ang) * k, y + Math.sin(ang) * k],
    [x + Math.cos(ang + 2.3) * k, y + Math.sin(ang + 2.3) * k],
    [x + Math.cos(ang - 2.3) * k, y + Math.sin(ang - 2.3) * k]
  ], A(c, a));
}
/* 循环：断续圆环 + 沿环走的箭头（与「转向」的弧线区分：闭环 vs 单向弧） */
function aiLoopRing(col, t) {
  const rot = t * 1.2;
  const n = 18;
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * PI2 + rot;
    const on = i >= 6;                       /* 缺口处留出箭头头部 */
    IR(Math.cos(a) * 7.2 - 0.7, Math.sin(a) * 7.2 - 0.7, 1.4, 1.4,
      A(on ? col : '#ffffff', on ? 0.42 + 0.4 * (i / n) : 0.55));
  }
  const aEnd = -Math.PI / 2 + (6 / n) * PI2 + rot;
  aiArrowHead(Math.cos(aEnd) * 7.2, Math.sin(aEnd) * 7.2, aEnd + Math.PI / 2, '#ffffff', 0.95);
  ID(0, 0, 1.5, A('#ffffff', 0.85));
}
/* 流程：顺序 / 分支 / 循环 / 如果…则循环 / 跳出 / 标记 / 跳转 */
function aiFlow(col, t, id) {
  if (id === 'f_if' || id === 'f_ifloop') {
    /* 如果…否则：上块 → 左右两条分支轮流点亮 */
    IP([[-4.4, -7], [4.4, -7], [4.4, -2.6], [-4.4, -2.6]], A(col, 0.88));
    IL(0, -2.6, -5, 0.6, A(col, 0.55), 1);
    IL(0, -2.6, 5, 0.6, A(col, 0.55), 1);
    const k = (t * 0.7) % 1;
    IP([[-8.6, 0.6], [-3.6, 0.6], [-3.6, 5.6], [-8.6, 5.6]], A(col, k < 0.5 ? 0.92 : 0.28));
    IP([[3.6, 0.6], [8.6, 0.6], [8.6, 5.6], [3.6, 5.6]], A(col, k >= 0.5 ? 0.92 : 0.28));
    IR(-6.1, 4.9, 2.5, 0.8, A('#ffffff', 0.55));
    IR(6.1, 4.9, 2.5, 0.8, A('#ffffff', 0.55));
    /* 如果…则循环：在分支母题右下补一圈小循环箭头，和普通「如果」区分 */
    if (id === 'f_ifloop') {
      IRing(5.4, 8.4, 2.6, A('#ffffff', 0.55));
      aiArrowHead(5.4 + 2.6, 8.4, 0, col, 0.9, 1.8);
    }
  } else if (id === 'f_loop') {
    aiLoopRing(col, t);
  } else if (id === 'f_brk') {
    /* 跳出逻辑块：一堵墙中间断开 + 箭头穿出 */
    const k = 0.5 + 0.5 * Math.sin(t * 2.2);
    IR(-1.4, -8.6, 2, 6.4, A(col, 0.85));
    IR(-1.4, 2.2, 2, 6.4, A(col, 0.85));
    IR(-1.4, -8.6, 2, 17.2, A(col, 0.22));
    aiArrow(-8, 7.4, '#ffffff', 0.8 + 0.15 * k);
  } else if (id === 'f_mark') {
    /* 标记：旗杆 + 飘动的旗面 */
    IL(-4.6, -9, -4.6, 9, A(col, 0.9), 1);
    const w = 8.6 + 1.2 * Math.sin(t * 2.4);
    IP([[-4.6, -8.4], [-4.6 + w, -6.2], [-4.6, -3.4]], A(col, 0.9));
    IR(-4.6, 8.2, 10.4, 1.4, A('#ffffff', 0.45));
  } else if (id === 'f_jump') {
    /* 跳转到标记：小旗 + 指向旗子的箭头 */
    IL(4.6, -8.6, 4.6, 2.2, A(col, 0.9), 1);
    IP([[4.6, -8.2], [8.4, -6.4], [4.6, -4.6]], A(col, 0.9));
    IL(-8, 6.6, -2.2, 2.4, A('#ffffff', 0.55), 1);
    aiArrowHead(-1.2, 1.8, -0.72, '#ffffff', 0.95, 2.6);
    IR(-8, 7.6, 4, 1.2, A(col, 0.35));
  } else {
    /* 按顺序：三节竖排 + 沿脊下滑的脉冲 */
    for (let i = 0; i < 3; i++) {
      IP([[-3.4, -7.4 + i * 4.8], [3.4, -7.4 + i * 4.8], [3.4, -4.2 + i * 4.8], [-3.4, -4.2 + i * 4.8]], A(col, 0.5 + i * 0.16));
    }
    IR(-0.6, -9.8, 1.2, 3.4, A(col, 0.45));
    const p = (t * 0.85) % 1;
    ID(0, -6.4 + p * 13.6, 1.7, A('#ffffff', 0.95));
  }
}
/* 条件：与/或/距离阈值/血量阈值/随机/技能就绪 */
function aiCond(col, t, id) {
  if (id === 'c_and') {
    /* 且：两条输入汇聚成一条输出 */
    IR(-7, -6.4, 5, 1.6, A(col, 0.8));
    IR(2, -6.4, 5, 1.6, A(col, 0.8));
    IL(-4.5, -4.8, 0, -1.6, A(col, 0.62), 1);
    IL(4.5, -4.8, 0, -1.6, A(col, 0.62), 1);
    IP([[-2.4, -1.6], [2.4, -1.6], [2.4, 2.4], [-2.4, 2.4]], A(col, 0.92));
    IR(-1.7, -0.9, 3.4, 1.4, A('#ffffff', 0.55));
    const p = (t * 1.2) % 1;
    IR(-0.7, -6.4 + p * 4.6, 1.4, 1.4, A('#ffffff', 0.9));
  } else if (id === 'c_or') {
    /* 或：一条输入分叉成两条输出 */
    IP([[-2.4, -6.6], [2.4, -6.6], [2.4, -2.8], [-2.4, -2.8]], A(col, 0.92));
    IL(0, -2.8, -4.8, 0.6, A(col, 0.62), 1);
    IL(0, -2.8, 4.8, 0.6, A(col, 0.62), 1);
    IR(-7, 0.6, 5, 1.6, A(col, 0.8));
    IR(2, 0.6, 5, 1.6, A(col, 0.8));
    const p = (t * 1.2) % 1;
    IR(-5.2 - p * 1.4, 0.9, 1.4, 1.4, A('#ffffff', 0.85));
    IR(4.2 + p * 1.4, 0.9, 1.4, 1.4, A('#ffffff', 0.85));
  } else if (id === 'c_facing') {
    /* 自身朝向：单向弧形箭头（转向） + 主体圆点 —— 与「循环」的闭环区分 */
    const sweep = Math.PI * 1.25;
    const a0 = -Math.PI * 0.15;
    for (let i = 0; i < 15; i++) {
      const a = a0 + (i / 14) * sweep;
      IR(Math.cos(a) * 7 - 0.7, Math.sin(a) * 7 - 0.7, 1.4, 1.4,
        A(i === 14 ? '#ffffff' : col, i === 14 ? 0.95 : 0.5 + 0.3 * (i / 14)));
    }
    const ae = a0 + sweep;
    aiArrowHead(Math.cos(ae) * 7, Math.sin(ae) * 7, ae + Math.PI / 2, '#ffffff', 0.95);
    ID(0, 0, 1.6, A('#ffffff', 0.85));
    IRing(0, 0, 3.2, A(col, 0.35));
  } else if (id === 'c_gap_less' || id === 'c_gap_greater') {
    /* 距离阈值：两条站位竖线 + 中间测距；收拢=小于 / 张开=大于 */
    const less = id === 'c_gap_less';
    const k = 0.5 + 0.5 * Math.sin(t * 1.8);
    IR(-8, -6, 1.6, 12, A(col, 0.75));
    IR(6.4, -6, 1.6, 12, A(col, 0.75));
    IR(-6.2, -0.5, 12.4, 1, A(col, 0.35));
    for (let i = 0; i < 4; i++) IR(-5 + i * 3.4, -1.6, 1, 3.2, A(col, 0.3));
    const s = k * 0.6;
    if (less) { aiArrow(-6.4 + s, -2.2, '#ffffff', 0.92); aiArrow(6.4 - s, 2.2, '#ffffff', 0.92); }
    else { aiArrow(-0.6, -6.4 - s, '#ffffff', 0.92); aiArrow(0.6, 6.4 + s, '#ffffff', 0.92); }
  } else if (id === 'c_hp_below') {
    /* 血量阈值：血滴 + 下探的阈值箭头 */
    const pu2 = 0.5 + 0.5 * Math.sin(t * 2.4);
    IP([[0, -7.6], [4.6, -1.8], [4.6, 2.0], [0, 6.2], [-4.6, 2.0], [-4.6, -1.8]], A(col, 0.88));
    IR(-3.6, 1.2, 7.2, 2.2, A('#05060c', 0.88));
    IR(-3.6, 1.2, 7.2, 0.8, A(mixC(col, '#ffffff', 0.6), 0.9));
    IP([[-2.6, 4.4], [2.6, 4.4], [0, 8.6]], A('#ffffff', 0.8 + pu2 * 0.18));
  } else if (id === 'c_random') {
    /* 随机：骰面 + 呼吸的骰点 */
    IR(-6.8, -6.8, 13.6, 13.6, A(col, 0.14));
    IR(-6.8, -6.8, 13.6, 1, A(col, 0.8));
    IR(-6.8, 5.8, 13.6, 1, A(col, 0.8));
    IR(-6.8, -5.8, 1, 12.6, A(col, 0.8));
    IR(5.8, -5.8, 1, 12.6, A(col, 0.8));
    const px = [-3.5, 3.5, -3.5, 3.5, 0];
    const py = [-3.5, -3.5, 3.5, 3.5, 0];
    for (let i = 0; i < 5; i++) {
      const on = Math.abs(Math.sin(t * 1.5 + i * 1.3)) > 0.42;
      IR(px[i] - 1.1, py[i] - 1.1, 2.2, 2.2, A(on ? '#ffffff' : col, on ? 0.95 : 0.5));
    }
  } else {
    /* 技能就绪：将合未合的读数环 + 中心火花（只报读数，不给方向） */
    const p = (t * 0.8) % 1;
    for (let i = 0; i < 18; i++) {
      const a = -Math.PI / 2 + (i / 18) * PI2;
      const on = (i / 18) < 0.72;
      IR(Math.cos(a) * 7.8 - 0.6, Math.sin(a) * 7.8 - 0.6, 1.4, 1.4, A(on ? col : '#ffffff', on ? 0.85 : 0.12));
    }
    starLine(0, -0.6, 4.6 + 0.6 * Math.sin(t * 3), 1.8, 4, -Math.PI / 2 + t * 0.4, A('#ffffff', 0.9));
    IR(-6, 8.4, 12, 1, A(col, 0.5));
    IR(-6 + p * 10, 8.1, 2, 1.6, A('#ffffff', 0.95));
  }
}
/* 感知：雷达扫掠 + 各类读数符号 */
function aiSense(col, t, id) {
  const sw = -Math.PI / 2 + (t * 1.3) % PI2;
  for (let i = 0; i < 24; i++) {
    const a = -Math.PI / 2 + (i / 24) * PI2;
    let d = Math.abs(a - sw) % PI2;
    if (d > Math.PI) d = PI2 - d;
    const on = d < 0.9 ? 1 - d / 0.9 : 0;
    IR(Math.cos(a) * 8.4 - 0.6, Math.sin(a) * 8.4 - 0.6, 1.3, 1.3, A(col, 0.16 + 0.72 * on));
  }
  if (id === 's_tick') {
    /* 当前帧数：三条横刻 + 走的游标 */
    for (let i = 0; i < 3; i++) IR(-5.5, -4.5 + i * 4, 11, 1.4, A(col, 0.35 + i * 0.2));
    const p = (t * 0.9) % 1;
    IR(-5.5 + p * 9, -6.2, 2, 1.6, A('#ffffff', 0.95));
  } else if (id === 's_gap') {
    /* 与对手的距离：两个站位括号 + 测距线 */
    IL(-6.6, -6, -4.2, -6, A(col, 0.85), 1);
    IL(-6.6, -6, -6.6, 6, A(col, 0.85), 1);
    IL(-6.6, 6, -4.2, 6, A(col, 0.85), 1);
    IL(6.6, -6, 4.2, -6, A(col, 0.85), 1);
    IL(6.6, -6, 6.6, 6, A(col, 0.85), 1);
    IL(6.6, 6, 4.2, 6, A(col, 0.85), 1);
    IR(-3.4, -0.6, 6.8, 1.2, A('#ffffff', 0.8));
    IR(-1, -2.2, 2, 1.2, A(col, 0.9));
  } else if (id === 's_my_cd') {
    /* 技能冷却：时钟弧 + 转针 */
    for (let i = 0; i < 16; i++) {
      const a = -Math.PI / 2 + (i / 16) * PI2 * 0.85;
      IR(Math.cos(a) * 5.4 - 0.6, Math.sin(a) * 5.4 - 0.6, 1.3, 1.3, A(col, 0.7));
    }
    const a2 = -Math.PI / 2 + (t * 1.6) % PI2;
    IL(0, 0, Math.cos(a2) * 4.2, Math.sin(a2) * 4.2, A('#ffffff', 0.9), 1);
    ID(0, 0, 1.2, A('#ffffff', 0.9));
  } else if (id === 's_my_sp') {
    /* 体力：闪电 + 存量条 */
    IP([[-1.2, -6], [3.4, -6], [0.2, -1], [3.2, -1], [-2.4, 6.2], [-1.2, 0.4], [-3.4, 0.4]], A(col, 0.9));
    IR(-6, 7.6, 12 * (0.45 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2))), 1.4, A('#ffffff', 0.7));
    IR(-6, 7.6, 12, 0.8, A(col, 0.4));
  } else if (id === 's_my_mp_pct') {
    /* 法力：空心球 + 液面 */
    IRing(0, 0, 5, A(col, 0.85));
    const lv = 0.5 + 0.5 * Math.sin(t * 1.8) * 0.6;
    IP([[-3.4, 1], [3.4, 1], [3.4, -2.6 * lv + 1], [-3.4, -2.6 * lv + 1]], A(col, 0.5));
    ID(-1.4, -1.2, 1.1, A('#ffffff', 0.85));
  } else {
    /* 血量类：血滴（我方实心 / 对手空心）+ 百分比刻度 */
    const foe = id === 's_foe_hp_pct';
    const drop = [[0, -6.2], [3.8, -1.6], [3.8, 1.4], [0, 5.4], [-3.8, 1.4], [-3.8, -1.6]];
    if (foe) {
      starLine(0, 0, 6.4, 3.4, 6, -Math.PI / 2, A(col, 0.55));
      IRing(0, 0, 4.2, A(col, 0.35));
    } else {
      IP(drop, A(col, 0.9));
      IP([[-2.2, -0.6], [2.2, -0.6], [2.2, 1.2], [-2.2, 1.2]], A('#ffffff', 0.5));
    }
    for (let i = 0; i < 5; i++) IR(-4 + i * 2, 7.4, 1.2, 2.2, A(col, 0.35 + i * 0.1));
  }
}
/* 动作：推进/后撤/闪避/防御/等待/释放技能 */
function aiAct(col, t, id) {
  const p = (t * 0.9) % 1;
  if (id === 'a_advance') {
    for (let i = 0; i < 3; i++) {
      const x = -7 + i * 5 + p * 2;
      aiArrow(x, x + 4.2, i === 2 ? '#ffffff' : col, i === 2 ? 0.95 : 0.6 + i * 0.12);
    }
  } else if (id === 'a_retreat') {
    for (let i = 0; i < 3; i++) {
      const x = 7 - i * 5 - p * 2;
      aiArrow(x, x - 4.2, i === 2 ? '#ffffff' : col, i === 2 ? 0.95 : 0.6 + i * 0.12);
    }
  } else if (id === 'a_dodge_back') {
    /* 后跳闪避：向后（左）的箭头 + 残影 + 起跳弧 */
    const s = p * 3;
    aiArrow(-2 - s, -7 - s, '#ffffff', 0.95);
    for (let i = 1; i <= 3; i++) IR(-3 + i * 3 - s, -5, 1.6, 10, A(col, 0.28 - i * 0.06));
    IRing(2, 4, 5 + p * 3, A(col, 0.45 * (1 - p)));
    IR(-8, 6.6, 16, 1, A(col, 0.4));
  } else if (id === 'a_defend') {
    /* 防御：六边盾面 + 受击波纹（不是 gShield 的护甲造型，动作节点用"姿态"语言） */
    const k = 0.5 + 0.5 * Math.sin(t * 2.2);
    const sh = [];
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + i * PI2 / 6;
      sh.push([Math.cos(a) * 6.2, Math.sin(a) * 6.8]);
    }
    IP(sh, A(col, 0.28 + 0.12 * k));
    for (let i = 0; i < 6; i++) {
      const p1 = sh[i], p2 = sh[(i + 1) % 6];
      IL(p1[0], p1[1], p2[0], p2[1], A(col, 0.92), 1);
    }
    IRing(0, 0, 3.4 + k * 1.6, A('#ffffff', 0.5));
    IR(-1.4, -1.4, 2.8, 2.8, A('#ffffff', 0.8));
  } else if (id === 'a_wait') {
    /* 等待：两竖暂停 + 慢闪的点（不做沙漏，和"冷却"区分开） */
    IR(-5, -5.6, 3.2, 11.2, A(col, 0.85));
    IR(1.8, -5.6, 3.2, 11.2, A(col, 0.85));
    const k = 0.5 + 0.5 * Math.sin(t * 1.4);
    IR(-6.4, 7.2, 12.8, 1.4, A('#ffffff', 0.2 + 0.5 * k));
  } else {
    /* 释放技能：起手的四角火花 + 扩散环 */
    const k = (t * 0.7) % 1;
    starLine(0, 0, 6.4, 2.4, 4, -Math.PI / 2 + t * 0.5, A(col, 0.95));
    IRing(0, 0, 3 + k * 7, A('#ffffff', 0.7 * (1 - k)));
    for (let i = 0; i < 4; i++) {
      const a = -Math.PI / 2 + i * PI2 / 4;
      IR(Math.cos(a) * (6 + k * 4) - 0.8, Math.sin(a) * (6 + k * 4) - 0.8, 1.7, 1.7, A(col, 0.85 * (1 - k * 0.7)));
    }
  }
}
/* 取值：数字（用引擎自带的 5×7 像素字，和 CD/SP 那行同一套字形） */
function aiVal(col, t) {
  const sc = Math.max(1, Math.round(ICS * 0.46));
  const w = 3 * 6 * sc - sc;
  _glyphs('123', Math.round(ICX - w / 2), Math.round(ICY - 3.5 * sc), sc, A('#ffffff', 0.95));
  const k = Math.round((0.5 + 0.5 * Math.sin(t * 2.6)) * 3 * sc);
  IR(-9, 7.4, 7, 1.4, A(col, 0.45));
  IR(-9, 7.4, Math.max(1, k + 2), 1.4, A('#ffffff', 0.8));
  IR(2, 7.4, 3, 1.4, A(col, 0.45));
}
function gAiNode(col, t, id) {
  const cls = AI_NODE_CLASS[id] || '';
  const hue = AI_HUE[cls] || Pal.steel;
  const shape = AI_ALIAS[id] || id;   /* 新 nodeId → 既有母题；旧 54 原语 id 原样 */
  const pu = 0.5 + 0.5 * Math.sin(t * 1.7);
  /* 底板 + 切角框 = "逻辑模块" 的统一外形 */
  IP([[-8, -8], [8, -8], [8, 8], [-8, 8]], A(col, 0.06 + 0.05 * pu));
  aiFrame(hue, 0.5 + 0.22 * pu);
  IR(-7, -10.4, 14, 1.4, A(hue, 0.85));          /* 顶部类别色条：一眼分出 流程/条件/感知/动作/取值 */
  glow(ICX, ICY, 12 * ICS, hue, 0.08 + 0.06 * pu);
  if (cls === 'flow') aiFlow(col, t, shape);
  else if (cls === 'cond') aiCond(col, t, shape);
  else if (cls === 'sense') aiSense(col, t, shape);
  else if (cls === 'act') aiAct(col, t, shape);
  else aiVal(col, t);
}

/* =====================================================================
   技能插件·通用词条里 catalog 没有的分支（射程/弹数/等级/距离/减耗/真伤/控制/持续/施法增益）
   之前这些 affix 直接落通用星芒 —— 现在各有母题，一个 key 一种形。
   ===================================================================== */
function gRangePlus(col, t) {
  /* 射程 +：标尺两端向外推 */
  const k = 0.5 + 0.5 * Math.sin(t * 2.2);
  IR(-8, -0.8, 16, 1.6, A(col, 0.3));
  for (let i = 0; i <= 4; i++) IR(-8 + i * 4, -3, 1, 6, A(col, 0.55));
  IP([[-9.6 - k * 1.6, -4], [-5.2, 0], [-9.6 - k * 1.6, 4]], A('#ffffff', 0.92));
  IP([[9.6 + k * 1.6, -4], [5.2, 0], [9.6 + k * 1.6, 4]], A('#ffffff', 0.92));
  IR(-3, 6.6, 6, 1.6, A(col, 0.6));
  IR(-1, 9.2, 2, 1.6, A(col, 0.4));
}
function gBulletPlus(col, t) {
  /* 弹数 +：三发齐射 + 数量档 */
  for (let i = 0; i < 3; i++) {
    const p = (t * 1.3 + i * 0.22) % 1;
    const y = -6 + i * 6;
    const x = -9 + p * 16;
    IP([[x + 2.6, y], [x - 2, y - 2.4], [x - 2, y + 2.4]], A('#ffffff', 0.9));
    IR(x - 3.4, y - 0.7, 4.2, 1.4, A(col, 0.8));
  }
  IR(-6, 9.4, 12, 1.4, A(col, 0.45));
  for (let i = 0; i < 4; i++) IR(-6 + i * 3.4, 11.4, 1.8, 1.8, A(col, 0.7 - i * 0.1));
}
function gLevelUp(col, t) {
  /* 等级：阶梯 + 上推的箭头（等级越高，弹丸等级档越低） */
  const k = 0.5 + 0.5 * Math.sin(t * 2.4);
  IR(-8, 5, 4, 4, A(col, 0.4));
  IR(-2.5, 3, 4, 6, A(col, 0.6));
  IR(3, 0.5, 4, 8.5, A(col, 0.8));
  IP([[-1.6, -3.6], [1.6, -3.6], [1.6, -8.6], [-1.6, -8.6]], A('#ffffff', 0.85));
  IP([[-4.4, -7.2 + k * 1.4], [4.4, -7.2 + k * 1.4], [0, -12 + k * 1.4]], A('#ffffff', 0.95));
  IR(-8, 10.4, 16, 1.2, A(col, 0.35));
}
function gDistPlus(col, t) {
  /* 距离 +：滑步残影 + 双向距离条 */
  const p = (t * 1.05) % 1;
  for (let i = 0; i < 3; i++) {
    const x = -5 - i * 2.6 + p * 3;
    IP([[x, -6], [x + 4, 0], [x, 6], [x - 2.6, 0]], A(col, 0.5 - i * 0.12));
  }
  IR(-10, 8.6, 20, 1.4, A(col, 0.35));
  IP([[-12.6, 6.2], [-9.4, 8.6 + 0.7], [-12.6, 11]], A('#ffffff', 0.9));
  IP([[12.6, 6.2], [9.4, 8.6 + 0.7], [12.6, 11]], A('#ffffff', 0.9));
}
function gCostDown(col, t, which) {
  /* 减耗：SP/MP 槽里向下的箭头（which='sp'|'mp'|'both'） */
  const k = 0.5 + 0.5 * Math.sin(t * 2.2);
  const dims = which === 'both' ? ['sp', 'mp'] : [which === 'mp' ? 'mp' : 'sp'];
  dims.forEach(function (d, i) {
    const x = dims.length === 1 ? 0 : (i === 0 ? -5.8 : 5.8);
    const c = d === 'mp' ? GC.mp : GC.sp;
    IR(x - 3.6, -8.6, 7.2, 11.4, A(c, 0.20));
    IR(x - 3.6, -8.6, 7.2, 1.2, A(c, 0.9));
    IR(x - 3.6, 1.6, 7.2, 1.2, A(c, 0.9));
    IR(x - 3.6, -8.6, 1.2, 11.4, A(c, 0.9));
    IR(x + 2.4, -8.6, 1.2, 11.4, A(c, 0.9));
    IP([[x - 2.8, -3.6 + k], [x + 2.8, -3.6 + k], [x, 1.4 + k]], A('#ffffff', 0.95));
  });
  IR(-7.4, 10.2, 14.8, 1.4, A(col, 0.4));
}
function gTrueConvert(col, t) {
  /* 改为真伤：白色箭矢穿透护甲板 + 破口（"无视防御"的语义） */
  const p = (t * 1.2) % 1;
  for (let i = 0; i < 3; i++) {
    const y = -6 + i * 6;
    const x = -10 + p * 12;
    IR(x, y - 0.9, 10, 1.8, A('#ffffff', 0.9 - i * 0.12));
    IP([[x + 11.6, y], [x + 8.4, y - 2.2], [x + 8.4, y + 2.2]], A('#ffffff', 0.95));
  }
  IR(-1, -10, 2, 20, A(col, 0.55));
  IRing(0, 0, 11, A(col, 0.2));
  /* 被击穿的护甲片 */
  IP([[6, -9], [9, -7.6], [8, -5.6], [5.4, -6.6]], A(col, 0.6));
  IP([[-8.6, 6.4], [-6.2, 8.6], [-8.2, 10.2], [-9.6, 8.0]], A(col, 0.5));
}
function gTrueDmg(col, t) {
  /* 真伤·固定值：白色伤害块 + 迸射线（与"改为真伤"的穿透块区分开） */
  const k = 0.5 + 0.5 * Math.sin(t * 2.6);
  IP([[-5.6, -5.6], [5.6, -5.6], [5.6, 5.6], [-5.6, 5.6]], A('#ffffff', 0.92));
  IP([[-3.2, -3.2], [3.2, -3.2], [3.2, 3.2], [-3.2, 3.2]], A(mixC(col, '#0b1018', 0.35), 0.95));
  for (let i = 0; i < 8; i++) {
    const a = i * PI2 / 8 + t * 0.5;
    const r0 = 7.2, r1 = 10.4 + k * 2.6;
    IL(Math.cos(a) * r0, Math.sin(a) * r0, Math.cos(a) * r1, Math.sin(a) * r1, A('#ffffff', 0.78), 1);
  }
  IRing(0, 0, 12.6, A(col, 0.22 + 0.16 * k));
}
function gStun(col, t) {
  /* 控制·眩晕：向心的螺旋 + 三颗绕圈的小星（读"晕"，不是"爆"） */
  for (let i = 0; i < 34; i++) {
    const a = i * 0.42 + t * 2.2;
    const r = 1.6 + i * 0.34;
    IR(Math.cos(a) * r - 0.55, Math.sin(a) * r * 0.9 - 0.55, 1.1, 1.1, A(col, 0.35 + 0.6 * (1 - i / 34)));
  }
  for (let i = 0; i < 3; i++) {
    const a = t * 2.6 + i * PI2 / 3;
    const x = Math.cos(a) * 10.4, y = -6.6 + Math.sin(a) * 2.6;
    starLine(x, y, 2.8, 1.1, 4, a, A('#ffffff', 0.92));
  }
  IR(-7, 10.4, 14, 1, A(col, 0.28));
}
function gKnock(col, t) {
  /* 击退：向右的推力 + 冲击线 */
  const p = (t * 1.15) % 1;
  const x = -6 + p * 8;
  IP([[x, -7], [x + 6, 0], [x, 7], [x - 2.6, 0]], A('#ffffff', 0.95));
  for (let i = 0; i < 3; i++) IR(x - 5 - i * 3, -3.4 + i * 3.4, 2.4 + i, 1.2, A(col, 0.6 - i * 0.12));
  IRing(x + 7.6, 0, 3 + p * 4, A(col, 0.4 * (1 - p)));
  IR(-10, 9.4, 20, 1, A(col, 0.3));
}
function gPull(col, t) {
  /* 拉拽：四周向内的箭头（与击退互为镜像） */
  const k = 0.5 + 0.5 * Math.sin(t * 2.2);
  const d = 10 - k * 2.2;
  for (let i = 0; i < 4; i++) {
    const a = -Math.PI / 2 + i * PI2 / 4;
    const x = Math.cos(a) * d, y = Math.sin(a) * d;
    IP([[x * 0.55, y * 0.55], [x + Math.cos(a + 1.9) * 2.4, y + Math.sin(a + 1.9) * 2.4],
        [x + Math.cos(a - 1.9) * 2.4, y + Math.sin(a - 1.9) * 2.4]], A('#ffffff', 0.85));
  }
  ID(0, 0, 3.2 + k, A(col, 0.85));
  IRing(0, 0, 12, A(col, 0.22));
}
function gDot(col, t) {
  /* 持续伤害：血滴 + 三段时间刻度逐个走 */
  IP([[0, -8], [4.4, -2.4], [4.4, 1.2], [0, 6.4], [-4.4, 1.2], [-4.4, -2.4]], A(col, 0.85));
  IR(-2.4, -1.6, 4.8, 1.4, A('#ffffff', 0.6));
  for (let i = 0; i < 3; i++) {
    const on = ((t * 0.9) % 1) * 3 > i;
    IR(-6 + i * 4.4, 9.4, 2.6, 2.2, A(on ? '#ffffff' : col, on ? 0.9 : 0.35));
  }
}
function gCastBuff(col, t) {
  /* 施法增益：身体块被增益光包围 + 上升的粗箭头（读"给自己上 buff"） */
  const k = 0.5 + 0.5 * Math.sin(t * 2.0);
  IR(-4.6, 2.4, 9.2, 6.4, A(col, 0.30));
  IR(-4.6, 2.4, 9.2, 1.2, A(col, 0.88));
  IR(-4.6, 7.6, 9.2, 1.2, A(col, 0.88));
  IR(-4.6, 2.4, 1.2, 6.6, A(col, 0.72));
  IR(3.4, 2.4, 1.2, 6.6, A(col, 0.72));
  IR(-1.5, -6.2 + k * 1.2, 3.0, 6.4, A('#ffffff', 0.92));
  IP([[-4.6, -6.2 + k * 1.2], [4.6, -6.2 + k * 1.2], [0, -10.8 + k * 1.2]], A('#ffffff', 0.96));
  for (let i = 0; i < 10; i++) {
    const a = Math.PI * (0.15 + (i / 9) * 0.7);
    const x = Math.cos(a) * 9.6, y = Math.sin(a) * 9.6 + 3.4;
    IR(x - 0.7, y - 0.7, 1.4, 1.4, A(col, 0.34));
    IR(-x - 0.7, y - 0.7, 1.4, 1.4, A(col, 0.34));
  }
}

/* =====================================================================
   glyph 分派（登记制）
   ---------------------------------------------------------------------
   key 的唯一来源是 describe()：
     role_<balanced|specialized|expert>        角色（focus 补五维小徽）
     sk_<melee|straight|vertical|displacement> 技能模板
     ex_<专属插件尾巴>                          技能插件·专属（近战·双刀 → ex_双刀）
     <affix id>                                角色插件 / 技能插件·通用（hp_pct→hp、mult_up→mult_pos…）
     pkg_<packageKind>                         包（上一轮新增，保留）
     ai_<nodeId>                               AI 节点
   **没登记的 key 不再静默变通用星芒**：控制台 console.warn 打出具体 key，并画一个显眼的
   "未登记"标记（红环 + ?），保证"看得见、查得到"，不会伪装成一张正常图标。
   ===================================================================== */
const _warnedKey = Object.create(null);
function warnKey(key, note) {
  if (_warnedKey[key]) return;
  _warnedKey[key] = 1;
  if (typeof console !== 'undefined' && console.warn) {
    console.warn('[iconkit] 未登记的图标 key: "' + key + '"' + (note ? '（' + note + '）' : '') +
      ' —— 已画"未登记"占位；请在 iconkit.js 的 GLYPH_TABLE / EX_FAMILY / AI_NODE_CLASS 里登记');
  }
}
function gUnknown(col, t) {
  for (let i = 0; i < 24; i++) {
    if (i % 3 === 0) continue;
    const a = -Math.PI / 2 + (i / 24) * PI2 + t * 0.25;
    IR(Math.cos(a) * 13 - 0.7, Math.sin(a) * 13 - 0.7, 1.5, 1.5, A(Pal.red, 0.8));
  }
  const sc = Math.max(1, Math.round(ICS * 0.55));
  _glyphs('?', Math.round(ICX - 2.5 * sc), Math.round(ICY - 3.5 * sc), sc, A(Pal.red, 0.95));
}
function lvOf(it) { return (it && it.n) || 1; }
const GLYPH_TABLE = {
  /* ---- 角色：核心图腾 + focus 小徽 ---- */
  role_balanced: function (c, t, it) { gRoleCore(c, t, (it.src && it.src.type) || 'balanced', it.focus); },
  role_specialized: function (c, t, it) { gRoleCore(c, t, (it.src && it.src.type) || 'specialized', it.focus); },
  role_expert: function (c, t, it) { gRoleCore(c, t, (it.src && it.src.type) || 'expert', it.focus); },
  /* ---- 技能模板 ---- */
  sk_melee: function (c, t, it) { gMelee(c, t, lvOf(it)); },
  sk_straight: function (c, t, it) { gStraight(c, t, lvOf(it)); },
  sk_vertical: function (c, t, it) { gVertical(c, t, lvOf(it)); },
  sk_displacement: function (c, t, it) { gDash(c, t, lvOf(it)); },
  /* ---- 五维 / 上限 / 回复 ---- */
  atk: function (c, t, it) { gBlade(GC.atk, t, lvOf(it)); },
  hp: function (c, t, it) { gVessel(GC.hp, t, lvOf(it)); },
  def: function (c, t, it) { gShield(GC.def, t, lvOf(it)); },
  sp_cap: function (c, t, it) { gCap(GC.sp, t, lvOf(it), 'sp'); },
  mp_cap: function (c, t, it) { gCap(GC.mp, t, lvOf(it), 'mp'); },
  sp: function (c, t, it) { gBolt(GC.sp, t, lvOf(it)); },
  mp: function (c, t, it) { gOrb(GC.mp, t, lvOf(it)); },
  hp_regen: function (c, t, it) { gRegen(GC.hp, t, lvOf(it), 'hp'); },
  sp_regen: function (c, t, it) { gRegen(GC.sp, t, lvOf(it), 'sp'); },
  mp_regen: function (c, t, it) { gRegen(GC.mp, t, lvOf(it), 'mp'); },
  /* ---- 特殊词条 ---- */
  crit_chance: function (c, t, it) { if (it.kind === 'sp') gSkCritRate(c, t, lvOf(it)); else gCritRate(c, t, lvOf(it)); },
  critMul: function (c, t, it) { if (it.kind === 'sp') gSkCritDmg(c, t, lvOf(it)); else gCritDmg(c, t, lvOf(it)); },
  dodge_chance: function (c, t, it) { gGhost(GC.util, t, lvOf(it)); },
  lifesteal: function (c, t, it) { gFang('#ff3b54', t, lvOf(it)); },
  thorns: function (c, t, it) { gThorn(GC.sp, t, lvOf(it)); },
  lowHpAtk: function (c, t, it) { gDown(GC.atk, t, lvOf(it)); },
  cooldown_down: function (c, t) { gClock(Pal.cyan, t); },
  cost_down_sp: function (c, t) { gCost(GC.sp, t, 'sp'); },
  cost_down_mp: function (c, t) { gCost(GC.mp, t, 'mp'); },
  mult_pos: function (c, t) { gMult(Pal.acid, t, true); },
  mult_neg: function (c, t) { gMult(Pal.amber, t, false); IR(-9, 12, 18, 1, A(Pal.amber, 0.5)); },
  /* ---- 技能插件·通用：本批补齐（此前全部落通用星芒） ---- */
  range_plus: function (c, t) { gRangePlus(c, t); },
  distance_plus: function (c, t) { gDistPlus(c, t); },
  bullet_plus: function (c, t) { gBulletPlus(c, t); },
  level_up: function (c, t) { gLevelUp(c, t); },
  cost_down: function (c, t) { gCostDown(c, t, 'both'); },
  /* 星芒仍在，但只能被显式登记调用（含 'star' 这个 key），不再是"查不到就星芒"的兜底 */
  star: function (c, t, it) { gStar(Pal.white, t, lvOf(it)); },
  true_convert: function (c, t) { gTrueConvert(c, t); },
  true_dmg: function (c, t) { gTrueDmg(c, t); },
  stun: function (c, t) { gStun(c, t); },
  knockback: function (c, t) { gKnock(c, t); },
  pull: function (c, t) { gPull(c, t); },
  dot: function (c, t) { gDot(c, t); },
  cast_buff: function (c, t) { gCastBuff(c, t); }
};
/* 专属插件：category 的 '·' 后半段 → 母题族（近战/远程/定点/位移 四族） */
const EX_FAMILY = {
  '长剑': 'sword', '双刀': 'sword', '匕首': 'sword', '旋风斩': 'sword', '重锤': 'sword',
  '穿甲': 'shot', '连射': 'shot', '霰弹': 'shot', '狙击': 'shot',
  '火球': 'strike', '箭雨': 'strike', '藤蔓': 'strike', '诅咒': 'strike',
  '盾突': 'move', '瞬移': 'move', '突刺': 'move', '后撤': 'move'
};
function glyphFn(key) {
  if (!key) return null;
  if (GLYPH_TABLE[key]) return GLYPH_TABLE[key];
  if (key.indexOf('ex_') === 0) {
    const k = key.slice(3);
    const fam = EX_FAMILY[k];
    if (!fam) return null;
    return function (c, t) {
      if (fam === 'sword') gSword(c, t, k);
      else if (fam === 'shot') gShot(c, t, k);
      else if (fam === 'strike') gStrike(c, t, k);
      else gMove(c, t, k);
    };
  }
  if (key.indexOf('ai_') === 0) {
    const id = key.slice(3);
    if (!AI_NODE_CLASS[id]) return null;
    return function (c, t) { gAiNode(c, t, id); };
  }
  return null;
}

/* ------------------------------------------------------- icon switcher */
/* 只做两件事：查表 → 画；查不到 = 打警告 + 画"未登记"标记（绝不静默变通用图标） */
function drawGlyph(it, t) {
  const col = LCUR;
  const key = String((it && it.glyph) || '');
  /* 包：glyph = 'pkg_<packageKind>'（上一轮新增分支，按种类分形、按品质分色与动效强度） */
  if (key.indexOf('pkg_') === 0) { gPackage(col, t, key.slice(4), LRANK); return; }
  const fn = glyphFn(key);
  if (fn) { fn(col, t, it); return; }
  warnKey(key, (it && it.kind) ? ('物品 kind=' + it.kind) : '');
  gUnknown(col, t);
}

/* modifier layer: percent = a sweeping gauge, flat = discrete pips (1..3) */
function drawSlotSquares(x, y, n, filled) {
  for (let i = 0; i < n; i++) {
    const bx = x + i * 6;
    if (filled) {
      R(bx, y, 4, 4, A('#2ecc71', 0.95));
      R(bx, y, 4, 1, A('#d8ffe4', 0.95));
    } else {
      R(bx, y, 4, 1, 'rgba(198,214,230,0.60)');
      R(bx, y + 3, 4, 1, 'rgba(198,214,230,0.60)');
      R(bx, y, 1, 4, 'rgba(198,214,230,0.60)');
      R(bx + 3, y, 1, 4, 'rgba(198,214,230,0.60)');
    }
  }
}
function drawMod(it, w, h, t, mx) {
  const col = LCUR;
  if (it.mod === 'pkg') return;           /* 包不带"点数方块"：它的信息在箱体与贴标上 */
  const bx = 5, by = h - 10;              /* 统一左下角，4x4，间距 2 */
  if (it.kind === 'role') {
    drawSlotSquares(bx, by, 2, false);
    text('0-2', bx + 15, by - 1, 1, A(Pal.steel, 0.9));
    return;
  }
  if (it.kind === 'skill') {
    drawSlotSquares(bx, by, 1, false);
    text('1 + 0-1', bx + 9, by - 1, 1, A(Pal.steel, 0.9));
    return;
  }
  const pts = clamp(it.n || 1, 1, 3);
  drawSlotSquares(bx, by, pts, true);
  if (it.kind === 'rp' && it.mod === 'pct') {
    const r = Math.min(w, h) * 0.36;
    for (let i = 0; i < 40; i++) {
      const a = -Math.PI / 2 + (i / 40) * PI2;
      const on = i < 30;
      R(w / 2 + Math.cos(a) * r - 0.5, h / 2 + Math.sin(a) * r - 0.5, 1.4, 1.4, A(on ? col : Pal.white, on ? 0.5 : 0.10));
    }
    const sw = -Math.PI / 2 + ((t * 1.2) % 1) * PI2;
    R(w / 2 + Math.cos(sw) * r - 1.5, h / 2 + Math.sin(sw) * r - 1.5, 3, 3, A('#ffffff', 0.95));
  }
}
/* full icon render into the current ctx, tile of w x h */
function drawIcon(it, w, h, t, q) {
  const qq = q || 'common';
  const col = QCOL[qq];
  const rank = QRANK[qq];
  LPART = 2 + rank;
  LCUR = col;
  LRANK = rank;
  ctx.clearRect(0, 0, w, h);
  /* plate */
  chamferFill(0, 0, w, h, 6, 'rgba(5,8,14,0.94)');
  /* rank backdrop motif */
  if (rank >= 2) {
    for (let i = 0; i < 5; i++) R(4, 4 + i * ((h - 8) / 5), w - 8, 1, 'rgba(255,255,255,0.014)');
  }
  const wide = w / h > 1.6;
  const bigIcon = w > 120;
  const inner = Math.min(w, h) * (it.kind === 'skill' ? (wide ? 0.42 : 0.34) : it.kind === 'role' ? 0.34 : 0.30);
  ICX = (it.kind === 'skill' && wide) ? w * 0.30 : w / 2;
  ICY = h / 2 + (it.kind === 'skill' ? 0 : -Math.round(h * 0.04));
  ICS = inner / 16;
  ICT = t;
  ctx.save();
  chamferPath(0, 0, w, h, 6);
  ctx.clip();
  drawGlyph(it, t + it.ph);
  ctx.restore();
  if (bigIcon) {
    ctx.save();
    chamferPath(1, 1, w - 2, h - 2, 6);
    ctx.clip();
    drawGlyph(it, t + it.ph);
    ctx.restore();
  }
  /* quality frame on top */
  if (wide) qFrameWide(w, h, rank, col, t * 0.6 + it.ph);
  else if (bigIcon) prevFrame(w, h, rank, col, t);
  else qFrame(w, h, rank, col, t * 0.6 + it.ph);
  drawMod(it, w, h, t + it.ph, ICX);
  if (it.kind === 'skill' && wide) {
    /* 宽技能卡右侧的读数行：cooldown / cost / range 一律走 describe() 给的 src，
       并且**读不到就写 '-'**——绝不因为某个字段缺失抛错（旧版这里一抛，
       整格在 clearRect 之后被打断 = 仓库里的空白格）。 */
    const st = it.src || {};
    const cost = st.cost || {};
    const rng = Array.isArray(st.range) ? st.range[1] : (st.range === undefined || st.range === null ? '-' : st.range);
    const cd = st.cooldown === undefined || st.cooldown === null ? '-' : st.cooldown;
    const mp = cost.mp === undefined || cost.mp === null ? 0 : cost.mp;
    const sp = cost.sp === undefined || cost.sp === null ? 0 : cost.sp;
    const tx0 = Math.round(w * 0.58);
    cjk(it.name || '', tx0, h / 2 - 22, 17, A('#eef8ff', 0.97), 'left');
    text(String(st.type || '').toUpperCase(), tx0, h / 2 + 2, 1, A(it.col, 0.85));
    text('CD' + cd + ' MP' + mp + ' SP' + sp + ' R' + rng, tx0, h / 2 + 16, 1, A(Pal.steel, 0.55));
    R(tx0, h / 2 + 11, Math.min(150, w - tx0 - 12), 1, A(it.col, 0.18));
  }
  /* corner glyph id for odd ranks */
  if (rank >= 1) {
    const cx2 = 6, cy2 = h - 6;
    R(cx2 - 1, cy2 - 1, 3 + rank, 1, A(it.col, 0.55));
  }
}


/* =====================================================================
   ADAPTER —— 服务端物品 → catalog 图标描述符
   ---------------------------------------------------------------------
   映射规则与 catalog/index.html 的 buildItems() 完全同源（只换数据来源）：
     role        质量取服务端 quality；glyph = 'role_' + type（type 由 templateId 前缀给出：
                 role_bal→balanced / role_spc_*→specialized / role_exp_*→expert），
                 focus = templateId 末段（hp/atk/def/sp/mp）
     skill       glyph = 'sk_' + type（skill_melee / skill_straight / skill_vertical / skill_displace→displacement）
                 n = params.bulletLevel
     rolePlugin  glyph = affixes[0].id 去掉 _pct/_flat 后缀；n = pointCost
     skillPlugin exclusive → glyph = 'ex_' + category 的 '·' 后半段（'近战·匕首' → 'ex_匕首'）
                 general   → glyph = affixes[0].id（如 critMul / cost_down_sp）
     package     glyph = 'pkg_' + packageKind（本地新增：role/skill/rolePlugin/skillPlugin/aiNode
                 各一种箱体母题，未登记值落通用纸箱；品质只换色 + 换动效强度）
     aiNode      glyph = 'ai_' + nodeId（本批新增：切角节点框 + 类别色条 + 按 nodeId 换形；
                 未登记的 nodeId 会 console.warn，不再静默变通用星芒）
   未登记的 key：一律 console.warn 打出具体 key + 画"未登记"标记（红环 + ?），不静默回退。
   ===================================================================== */
const SKILL_TYPE = {
  skill_melee: 'melee', skill_straight: 'straight',
  skill_vertical: 'vertical', skill_displace: 'displacement', skill_displacement: 'displacement'
};
/* 已登记的包裹种类（package-config.json 的 packageKind） */
const PKG_KINDS = { role: 1, skill: 1, rolePlugin: 1, skillPlugin: 1, aiNode: 1 };
function roleTypeOf(tpl) {
  const t = String(tpl || '');
  if (/^role_exp/.test(t)) return 'expert';
  if (/^role_spc/.test(t)) return 'specialized';
  return 'balanced';
}
function focusOf(tpl) {
  const m = /_(hp|atk|def|sp|mp)$/.exec(String(tpl || ''));
  return m ? m[1] : 'none';
}
function hash32s(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
/* affix id → glyph key（与 catalog buildItems() 同规则：
   mult_up 按数值正负落 mult_pos / mult_neg，否则 'mult_up' 这个 key 没有母题） */
function affixGlyph(id, v) {
  const base = String(id || '').replace(/_(pct|flat)$/, '');
  if (base === 'mult_up' || base === 'mult_down') return (typeof v === 'number' && v < 0) ? 'mult_neg' : 'mult_pos';
  return base;
}
function firstAffix(item) {
  const a = (item.affixes && item.affixes[0]) || null;
  return { id: a && a.id ? String(a.id) : '', v: (a && a.params && typeof a.params.v === 'number') ? a.params.v : undefined };
}
/* item: /api/v1/me/warehouse 的一个物品对象。返回 catalog 的 it 形状。 */
function describe(item) {
  item = item || {};
  const kind = item.kind;
  const out = {
    raw: item, id: item.uid || item.id || '', name: item.name || '',
    quality: QCOL[item.quality] ? item.quality : 'common',
    kind: 'rp', glyph: '', n: 1, mod: 'none', src: item, focus: 'none', ph: 0
  };
  if (kind === 'role') {
    const type = roleTypeOf(item.templateId);
    out.kind = 'role';
    out.glyph = 'role_' + type;
    out.focus = focusOf(item.templateId);
    out.n = 0;
    out.src = { type: type, focus: out.focus, name: item.name };
  } else if (kind === 'skill') {
    const tpl = String(item.templateId || '');
    const prm = item.params || {};
    const type = SKILL_TYPE[tpl] || '';
    if (!type) warnKey('sk_' + tpl, '技能 templateId 未登记（kind=skill，物品 ' + (item.name || item.uid || '') + '）');
    out.kind = 'skill';
    out.glyph = 'sk_' + (type || 'melee');
    out.n = prm.bulletLevel || 1;
    out.mod = 'lvl';
    /* src 必须带三件读数：cooldown / cost(mp·sp) / range。
       —— 旧版只给了 type/name/params，drawIcon 取 it.src.cost.mp 抛 TypeError，
          该格在 clearRect 之后被打断 = 仓库"空白格"的真根因。 */
    out.src = {
      type: type || 'melee', name: item.name, params: prm,
      cooldown: prm.cooldown !== undefined ? prm.cooldown : item.cooldown,
      cost: prm.cost || item.cost || {},
      range: prm.range !== undefined ? prm.range : item.range
    };
  } else if (kind === 'rolePlugin') {
    const aff = firstAffix(item);
    out.kind = 'rp';
    out.glyph = affixGlyph(aff.id || 'hp_flat', aff.v);
    out.focus = item.slot || 'none';
    out.mod = item.slot === 'special' ? 'sp' : (/_pct$/.test(aff.id) ? 'pct' : 'flat');
    out.n = item.pointCost || 1;
  } else if (kind === 'skillPlugin') {
    out.kind = 'sp';
    if (item.slot === 'exclusive') {
      const cat = String(item.category || '');
      const tail = /·(.+)$/.exec(cat);
      out.glyph = 'ex_' + (tail ? tail[1] : cat);
      out.mod = 'ex';
      out.n = 0;
    } else {
      const aff = firstAffix(item);
      /* 技能插件·通用：mult_up 按数值正负 → mult_pos / mult_neg（catalog 同款规则），
         否则 'mult_up' 无母题 → 旧版静默退成通用星芒（"通用星芒"报告的一处来源）。 */
      out.glyph = affixGlyph(aff.id || 'mult_pos', aff.v) || 'mult_pos';
      out.mod = 'sp';
      out.n = item.pointCount || 1;
    }
    out.src = { type: item.category || '', slot: item.slot };
  } else if (kind === 'package') {
    /* 包（模块包）：按 packageKind 分种类画动态包裹；aiNode / role / skill / rolePlugin / skillPlugin
       都走这里（源 = package-config.json 的 packageKind，未登记值落通用纸箱） */
    const pk = String(item.packageKind || '');
    out.kind = 'rp';
    out.glyph = 'pkg_' + pk;
    out.n = 0;
    out.mod = 'pkg';
    out.focus = 'none';
    out.src = { packageKind: pk, qualityPercent: item.qualityPercent };
    if (!PKG_KINDS[pk]) warnKey('pkg_' + pk, 'packageKind 未登记（kind=package，物品 ' + (item.name || item.uid || '') + '）');
  } else if (kind === 'aiNode') {
    /* AI 节点：本批新增图腾（ai_<nodeId>）。未登记 nodeId → console.warn，不再静默变星芒。 */
    const nid = String(item.nodeId || item.templateId || '');
    out.kind = 'rp';
    out.glyph = 'ai_' + nid;
    out.n = 0;
    out.mod = 'none';
    out.focus = item.category || 'none';
    out.src = { nodeId: nid, category: item.category || '' };
    if (!AI_NODE_CLASS[nid]) warnKey('ai_' + nid, 'AI 节点 nodeId 未登记（物品 ' + (item.name || item.uid || '') + '）');
  } else {
    /* 未登记的 kind：明确报出来并画"未登记"标记（不伪装成正常图标） */
    out.kind = 'rp';
    out.glyph = 'kind_' + String(kind || '');
    out.n = 0;
    out.mod = 'none';
    warnKey('kind_' + String(kind || ''), '物品 kind 未登记（' + (item.name || item.uid || '') + '）');
  }
  out.col = QCOL[out.quality];
  out.ph = (hash32s(String(out.id)) % 1000) / 1000 * PI2;
  return out;
}

/* 把一张物品画进任意 2d 上下文（w×h 的格子），t = 秒级动画时间 */
function paint(g, w, h, desc, t) {
  const prev = ctx;
  ctx = g;
  g.setTransform(1, 0, 0, 1, 0, 0);
  drawIcon(desc, w, h, t || 0, desc.quality);
  ctx = prev;
}

const api = {
  QCOL: QCOL, QNAME: QNAME, QCN: QCN, QRANK: QRANK, SPDQ: SPDQ, Pal: Pal,
  describe: describe, paint: paint, drawIcon: drawIcon, drawGlyph: drawGlyph,
  chamfer: chamfer, chamferFill: chamferFill, chamferPath: chamferPath,
  cjk: cjk, cjkW: cjkW,   /* CJK 描边字：2× 超采样后降采样，canvas 页面共用一个字形缓存 */
  use: function (c) { ctx = c; },
  get ctx() { return ctx; }
};
if (typeof window !== 'undefined') window.IconKit = api;
return api;

})();
