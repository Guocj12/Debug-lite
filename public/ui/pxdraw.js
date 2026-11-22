/* =====================================================================
   pxdraw.js —— 绘图图元 + 多边形命中几何（**hub-demo 原样移植**）
   生成：_tmp/build-pxdraw.cjs ← hub-demo/index.html:53..338
   用法：PXD.use(ctx) 之后用 PXD.R(...) / PXD.poly(...) / PXD.inPoly(pt, pts)
   ===================================================================== */
(function () {
'use strict';
let ctx = null;
/* hub-demo 的 cjkImg 只会解析 #rrggbb；这里补一个 rgba()/hex 都吃的解析器，
   否则传 A(hex, alpha) 会画出空白（实测：角色名整块消失） */
function parseCol(c) {
  if (typeof c !== 'string') return [255, 255, 255];
  if (c.charAt(0) === '#') {
    const n = parseInt(c.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(c);
  return m ? [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])] : [255, 255, 255];
}
const PI2 = Math.PI * 2;
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function ease(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
function easeOut(t) { t = clamp(t, 0, 1); return 1 - (1 - t) * (1 - t); }
function easeIn(t) { t = clamp(t, 0, 1); return t * t; }
let _seed = 0x51fa3d;
function frand() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
function fr(a, b) { return a + frand() * (b - a); }
function fir(a, b) { return Math.floor(fr(a, b + 1)); }

/* ------------------------------------------------------- device scaling */
/* 调用方全部用「设计坐标」（1280×720）作图；图元内部把每条边乘 S 再取整，
   落到整设备像素上 —— 这样 S=1.5 时也不会有半像素插值造成的糊边/摩尔纹。
   S = 每设计像素的设备像素数（= #stage 的 CSS 缩放 × devicePixelRatio）。 */
let S = 1;
function setScale(s) {
  s = (typeof s === 'number' && isFinite(s) && s > 0) ? s : 1;
  if (s === S) return S;
  S = s;
  /* 字形位图是按 S 渲染的，换了 S 必须重烤，否则会拿着旧分辨率的图去缩 */
  if (typeof _tcache !== 'undefined') _tcache.clear();
  return S;
}
function scale() { return S; }
/* 设计坐标 → 设备整数（左/上边） */
function dv(v) { return Math.round(v * S); }
/* 一段区间 → [起, 长]，两端各自吸附，相邻图元不会漏 1px 缝 */
function dspan(a, b) {
  const p = Math.round(a * S), q = Math.round(b * S);
  return [p, q - p];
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
/* R 是唯一入口：x/y/w/h 都是设计坐标，落到设备像素时四条边各自吸附 */
function R(x, y, w, h, c) {
  if (!c) return;
  const sx = dspan(x, x + w), sy = dspan(y, y + h);
  if (sx[1] <= 0 || sy[1] <= 0) return;
  ctx.fillStyle = c;
  ctx.fillRect(sx[0], sy[0], sx[1], sy[1]);
}
function px(x, y, c) { R2(dv(x), dv(y), 1, 1, c); }
/* 设备坐标直写（只在已换算过的地方用） */
function R2(x, y, w, h, c) {
  if (w <= 0 || h <= 0 || !c) return;
  ctx.fillStyle = c;
  ctx.fillRect(x, y, w, h);
}
function line(x0, y0, x1, y1, c, t) {
  const tw = Math.max(1, Math.round((t || 1) * S));
  let ax = Math.round(x0 * S), ay = Math.round(y0 * S);
  const bx = Math.round(x1 * S), by = Math.round(y1 * S);
  const dx = Math.abs(bx - ax), sx = ax < bx ? 1 : -1;
  const dy = -Math.abs(by - ay), sy = ay < by ? 1 : -1;
  let err = dx + dy, guard = 0;
  ctx.fillStyle = c;
  for (;;) {
    ctx.fillRect(ax, ay, tw, tw);
    if ((ax === bx && ay === by) || guard++ > 8000) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; ax += sx; }
    if (e2 <= dx) { err += dx; ay += sy; }
  }
}
function disc(cx, cy, r, c) {
  const rd = Math.round(r * S);
  /* 最后一道闸（2026-11-22）：半径是「设计像素 × 全局 S」，而 S 是模块级单例，
     一旦被别的页面/异常路径留在别处，r 合理也会变成几百像素的大圆。NaN/无穷/离奇大半径
     一律不画 —— 宁可少一个光晕，也不要一块圆盖住整屏。 */
  if (!isFinite(rd) || !isFinite(cx) || !isFinite(cy) || rd > 4096) return;
  const x = Math.round(cx * S), y = Math.round(cy * S);
  if (rd < 1) { R2(x, y, 1, 1, c); return; }
  ctx.fillStyle = c;
  for (let dy = -rd; dy <= rd; dy++) {
    const w = Math.floor(Math.sqrt(Math.max(0, rd * rd - dy * dy)));
    ctx.fillRect(x - w, y + dy, w * 2 + 1, 1);
  }
}
function ring(cx, cy, r, c) {
  const rd = Math.round(r * S);
  const x = Math.round(cx * S), y = Math.round(cy * S);
  if (rd < 1) { R2(x, y, 1, 1, c); return; }
  ctx.fillStyle = c;
  for (let dy = -rd; dy <= rd; dy++) {
    const w = Math.floor(Math.sqrt(Math.max(0, rd * rd - dy * dy)));
    ctx.fillRect(x - w, y + dy, 1, 1);
    ctx.fillRect(x + w, y + dy, 1, 1);
  }
  ctx.fillRect(x, y - rd, 1, 1);
  ctx.fillRect(x, y + rd, 1, 1);
}
function ellipseRing(cx, cy, rx, ry, c, n) {
  n = n || 64;
  ctx.fillStyle = c;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * PI2;
    ctx.fillRect(Math.round((cx + Math.cos(a) * rx) * S), Math.round((cy + Math.sin(a) * ry) * S), 1, 1);
  }
}
function ellipse(cx, cy, rx, ry, c) {
  const x = Math.round(cx * S), y = Math.round(cy * S);
  const rxD = Math.max(1, Math.round(rx * S)), ryD = Math.max(1, Math.round(ry * S));
  ctx.fillStyle = c;
  for (let dy = -ryD; dy <= ryD; dy++) {
    const k = 1 - (dy * dy) / (ryD * ryD);
    const w = Math.floor(rxD * Math.sqrt(Math.max(0, k)));
    ctx.fillRect(x - w, y + dy, Math.max(1, w * 2 + 1), 1);
  }
}
function poly(pts, c) {
  /* 扫描线走在设备行上（行中心取采样），x 交点换算成设备像素后吸附 */
  let minY = 1e9, maxY = -1e9;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][1] < minY) minY = pts[i][1];
    if (pts[i][1] > maxY) maxY = pts[i][1];
  }
  const y0 = Math.round(minY * S), y1 = Math.round(maxY * S);
  ctx.fillStyle = c;
  const xs = [];
  for (let yd = y0; yd < y1; yd++) {
    const y = (yd + 0.5) / S;
    xs.length = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ya = a[1], yb = b[1];
      if (y >= Math.min(ya, yb) && y < Math.max(ya, yb)) xs.push(a[0] + (y - ya) / (yb - ya) * (b[0] - a[0]));
    }
    xs.sort(function (m, n) { return m - n; });
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.round(xs[i] * S), xb = Math.round(xs[i + 1] * S);
      if (xb > xa) ctx.fillRect(xa, yd, xb - xa, 1);
    }
  }
}
function glow(cx, cy, r, hex, a) {
  if (a <= 0.004 || r <= 0) return;
  const prev = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'lighter';
  /* 成对恢复放进 finally（2026-11-22）：原来 disc() 抛异常就把 'lighter' 留在画布上，
     之后所有绘制都变成叠加态，「多个光晕叠加溢出」就是这么来的。 */
  try {
    const steps = clamp(Math.round(r / 7), 2, 5);
    for (let i = steps; i >= 1; i--) {
      disc(cx, cy, Math.max(1, Math.round(r * i / steps)), A(hex, a * (0.10 + 0.30 * (1 - i / steps))));
    }
  } finally {
    ctx.globalCompositeOperation = prev;
  }
}
function chamfer(x, y, w, h, cut, col, t) {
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
function chamferFill(x, y, w, h, cut, col) {
  poly([
    [x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut],
    [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut]
  ], col);
}

/* ------------------------------------------------- polygon hit paths */
/* tracePath 走设备坐标：它只用来 clip / 画路径，视觉必须和 poly 落同一批像素 */
function tracePath(pts) {
  ctx.beginPath();
  ctx.moveTo(Math.round(pts[0][0] * S), Math.round(pts[0][1] * S));
  for (let i = 1; i < pts.length; i++) ctx.lineTo(Math.round(pts[i][0] * S), Math.round(pts[i][1] * S));
  ctx.closePath();
}
function absPts(el) {
  const out = [];
  for (let i = 0; i < el.pp.length; i++) out.push([el.x + el.pp[i][0], el.y + el.pp[i][1]]);
  return out;
}
function shiftPts(pts, dy) { return pts.map(function (p) { return [p[0], p[1] + dy]; }); }
function polyStroke(pts, col, t) {
  t = t || 1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    line(a[0], a[1], b[0], b[1], col, t);
  }
}
function polyCentroid(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-6) {
    let sx = 0, sy = 0;
    pts.forEach(function (p) { sx += p[0]; sy += p[1]; });
    return [sx / pts.length, sy / pts.length];
  }
  return [cx / (6 * a), cy / (6 * a)];
}
function insetPts(pts, k) {
  const c = polyCentroid(pts);
  let r = 0;
  pts.forEach(function (p) { r += Math.hypot(p[0] - c[0], p[1] - c[1]); });
  r = Math.max(1, r / pts.length);
  const s = Math.max(0.25, (r - k) / r);
  return pts.map(function (p) { return [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s]; });
}
function offsetPts(pts, k) {
  const c = polyCentroid(pts);
  return pts.map(function (p) {
    const dx = p[0] - c[0], dy = p[1] - c[1], d = Math.hypot(dx, dy) || 1;
    return [p[0] + dx / d * k, p[1] + dy / d * k];
  });
}
function inPoly(pt, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function chordAt(pts, y) {
  let xL = 1e9, xR = -1e9;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
      const x = a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
      if (x < xL) xL = x;
      if (x > xR) xR = x;
    }
  }
  return xR > xL ? [xL, xR] : null;
}
function widestChord(pts, pad) {
  let y0 = 1e9, y1 = -1e9;
  pts.forEach(function (p) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
  let best = null;
  for (let y = Math.ceil(y0 + pad); y <= Math.floor(y1 - pad); y++) {
    const c = chordAt(pts, y);
    if (!c) continue;
    if (!best || (c[1] - c[0]) > (best[1] - best[0])) best = [c[0], c[1], y];
  }
  return best || [pts[0][0], pts[0][0] + 40, (y0 + y1) / 2];
}
function polySheen(pts, t, col) {
  let y0 = 1e9, y1 = -1e9, x0 = 1e9, x1 = -1e9;
  pts.forEach(function (p) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); });
  const hh = y1 - y0, ww = x1 - x0;
  const p = t % 1;
  const sx = x0 - hh + p * (ww + hh * 2);
  ctx.save();
  tracePath(pts);
  ctx.clip();
  for (let i = 0; i < 18; i++) R(sx + i * 3, y0, 3, hh, A(col, 0.05 * (1 - Math.abs(i - 9) / 9)));
  ctx.restore();
}
const _spots = {};
/* largest axis-aligned box inscribed in the layout polygon (cached) */
function contentSpot(el) {
  if (_spots[el.id]) return _spots[el.id];
  const P = absPts(el);
  const rows = [];
  const xEnd = Math.ceil(el.x + el.w);
  for (let y = Math.ceil(el.y) + 2; y < el.y + el.h - 2; y += 2) {
    let runStart = -1;
    let bestRun = null;
    for (let x = Math.ceil(el.x) + 2; x <= xEnd; x++) {
      const inside = inPoly({ x: x, y: y }, P);
      if (inside && runStart < 0) runStart = x;
      if ((!inside || x === xEnd) && runStart >= 0) {
        const runEnd = inside ? x : x - 1;
        if (!bestRun || (runEnd - runStart) > (bestRun[1] - bestRun[0])) bestRun = [runStart, runEnd];
        runStart = -1;
      }
    }
    if (bestRun) rows.push({ y: y, x0: bestRun[0], x1: bestRun[1] });
  }
  let best = null;
  for (let a = 0; a < rows.length; a++) {
    let x0 = rows[a].x0, x1 = rows[a].x1;
    for (let b = a; b < rows.length; b++) {
      if (rows[b].x0 > x0) x0 = rows[b].x0;
      if (rows[b].x1 < x1) x1 = rows[b].x1;
      const w2 = x1 - x0, h2 = rows[b].y - rows[a].y + 2;
      if (w2 <= 0) break;
      const area = w2 * h2;
      if (!best || area > best.area) best = { area: area, x0: x0, y0: rows[a].y, w: w2, h: h2 };
    }
  }
  if (!best) best = { x0: el.x + 10, y0: el.y + 10, w: el.w - 20, h: el.h - 20 };
  _spots[el.id] = best;
  return best;
}
function chamferPts(x, y, w, h, cut) {
  return [[x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut],
          [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut]];
}

/* ------------------------------------------------ cjk text (hard edges) */
const _tctx = document.createElement('canvas').getContext('2d');
const _tcache = new Map();
/* 字形位图按**设备分辨率**烤（字号 = size × S），画的时候 1:1 贴上去，
   所以 S=1.5 时中文不会因为位图放大而糊。阈值二值化保留硬边观感。 */
function cjkImg(str, size, color) {
  const key = S + '|' + size + '|' + color + '|' + str;
  let c = _tcache.get(key);
  if (c) return c;
  const px = Math.max(1, size * S);
  const font = '700 ' + px.toFixed(1) + 'px "Microsoft YaHei","PingFang SC","Heiti SC","SimHei",sans-serif';
  _tctx.font = font;
  const pad = Math.max(2, Math.round(2 * S));
  const w = Math.ceil(_tctx.measureText(str).width) + pad * 2;
  const h = Math.ceil(px * 1.45) + pad * 2;
  const cc = document.createElement('canvas');
  cc.width = w; cc.height = h;
  const g = cc.getContext('2d');
  g.font = font; g.textBaseline = 'top'; g.fillStyle = '#ffffff';
  g.fillText(str, pad, pad);
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const _pc = parseCol(color);
  const cr = _pc[0], cg = _pc[1], cb = _pc[2];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 110) { d[i] = cr; d[i + 1] = cg; d[i + 2] = cb; d[i + 3] = 255; }
    else { d[i + 3] = 0; }
  }
  g.putImageData(img, 0, 0);
  _tcache.set(key, cc);
  return cc;
}
/* y 仍是设计坐标里的**左上角**（和改造前一致，调用方不用改算式） */
function cjk(str, x, y, size, color, align) {
  const src = cjkImg(str, size, color);
  const pad = Math.max(2, Math.round(2 * S));
  let dx = x * S;
  if (align === 'center') dx = x * S - (src.width - pad * 2) / 2 - pad;
  else if (align === 'right') dx = x * S - src.width;
  ctx.drawImage(src, Math.round(dx), Math.round(y * S));
}
/* 设计坐标下的字形宽/高（排版算间距用，别拿设备像素去比） */
function cjkW(str, size) {
  const pad = Math.max(2, Math.round(2 * S));
  const c = cjkImg(str, size, '#ffffff');
  return (c.width - pad * 2) / S;
}
function cjkH(size) {
  return Math.ceil(size * 1.45);
}

const api = {
  use: function (c) { ctx = c; },
  get ctx() { return ctx; },
  setScale, scale, dv, dspan,
  R, px, R2, line, disc, ring, ellipse, ellipseRing, poly, glow, chamfer, chamferFill,
  tracePath, absPts, shiftPts, polyStroke, polyCentroid, insetPts, offsetPts,
  inPoly, chordAt, widestChord, polySheen, contentSpot, chamferPts,
  cjk, cjkW, cjkH,
  A, mixC, clamp, lerp, ease, easeOut, easeIn, PI2
};
if (typeof window !== 'undefined') window.PXD = api;
return api;
})();
