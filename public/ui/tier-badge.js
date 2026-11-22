/* =====================================================================
   tier-badge.js —— 段位徽记（五档 · 六边形主体 · 一个函数参数化）
   ---------------------------------------------------------------------
   用法（画布 backing 已按 scale 开好，绘制坐标一律「设计坐标」）：
     TierBadge.draw(ctx, cx, cy, size, level, { scale: S, pulse: 0..1 });
       ctx   : CanvasRenderingContext2D
       cx,cy : 图标中心（设计坐标）
       size  : 图标外框边长（设计坐标；主界面 24 → 与布局 rect 完全一致）
       level : 0..4（普通 / 稀有 / 史诗 / 传说 / 神话）
       scale : 每设计像素的设备像素数（hub.js 的 S；默认 1）

   五档差异全部由 level 决定（同一张笔画表 + 同一套绘制，不写五份代码）：
     0 绿  外六边形描边 + 中央实心核心
     1 蓝  + 内层第二圈细线 + 核心细环
     2 紫  + 六个顶点装饰点
     3 橙  + 第二层边（双层边）+ 顶点点加大 + 外发光
     4 青  + 内层切角纹（旋转 30° 六边形）+ 径向刻线 + 强外发光（带呼吸）
   颜色取 palette.css 的品质色（--q-common/rare/epic/legendary/mythic）：
     绿 #2ecc71 / 蓝 #3498db / 紫 #9b59b6 / 橙 #e67e22 / 青 #1abc9c
   只动视觉：不读、不写任何段位数值逻辑。
   ===================================================================== */
(function (global) {
'use strict';

/* ---------------------------------------------------------------- 五档表 */
var KEYS = ['common', 'rare', 'epic', 'legendary', 'mythic'];
var CN = ['普通', '稀有', '史诗', '传说', '神话'];
var EN = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'];
var COLORS = ['#2ecc71', '#3498db', '#9b59b6', '#e67e22', '#1abc9c'];

function clamp(v, a, b) { v = Number(v); if (!isFinite(v)) v = a; return v < a ? a : (v > b ? b : v); }
function clampLevel(v) {
  v = Math.floor(Number(v));
  if (!isFinite(v)) v = 0;
  return v < 0 ? 0 : (v > 4 ? 4 : v);
}
function rgba(hex, a) {
  var n = parseInt(hex.slice(1), 16);
  var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (a === undefined || a >= 1) return 'rgb(' + r + ',' + g + ',' + b + ')';
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (Math.round(a * 1000) / 1000) + ')';
}

/* ------------------------------------------------------------ 六边形几何 */
/* 尖顶六边形：顶点在正上方，每 60° 一个，共 6 个顶点 / 6 条边。
   deg = 0 → 尖顶（上下各一顶点）；deg = 30 → 平顶（"切角"内层用）。 */
function hexPoints(cx, cy, r, deg) {
  var p = [];
  var off = (deg || 0) - 90;
  for (var i = 0; i < 6; i++) {
    var a = (off + i * 60) * Math.PI / 180;
    p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return p;
}

/* 一档的笔画表：描边轮廓 + 径向刻线。绘制与断言共用这一份。 */
function shapeSet(level, cx, cy, r) {
  level = clampLevel(level);
  var out = [];
  out.push({ id: 'outer', pts: hexPoints(cx, cy, r, 0), closed: true,
             w: 1.15, alpha: 1, name: '主体六边形' });
  if (level >= 1) {
    out.push({ id: 'inner', pts: hexPoints(cx, cy, r * 0.70, 0), closed: true,
               w: 0.85, alpha: level >= 3 ? 0.50 : 0.55, name: '内层第二圈' });
  }
  if (level >= 3) {
    out.push({ id: 'edge2', pts: hexPoints(cx, cy, r * 0.86, 0), closed: true,
               w: 0.95, alpha: 0.82, name: '第二层边' });
  }
  if (level >= 4) {
    out.push({ id: 'chamfer', pts: hexPoints(cx, cy, r * 0.44, 30), closed: true,
               w: 0.9, alpha: 0.78, name: '内层切角纹' });
    var a0 = hexPoints(cx, cy, r * 0.47, 30), a1 = hexPoints(cx, cy, r * 0.58, 30);
    for (var i = 0; i < 6; i++) {
      out.push({ id: 'tick' + i, pts: [a0[i], a1[i]], closed: false,
                 w: 0.7, alpha: 0.45, name: '径向刻线' });
    }
  }
  return out;
}

/* 断言用元数据：顶点数 / 轮廓数 / 路径段数 / 各装饰开关（与绘制同源） */
function metaOf(level) {
  level = clampLevel(level);
  var shapes = shapeSet(level, 0, 0, 1);
  var segments = 0;
  for (var i = 0; i < shapes.length; i++) {
    var s = shapes[i];
    segments += s.closed ? s.pts.length : Math.max(0, s.pts.length - 1);
  }
  var ringCount = 0;
  for (var j = 0; j < shapes.length; j++) if (shapes[j].closed) ringCount++;
  return {
    level: level,
    key: KEYS[level], cn: CN[level], en: EN[level], color: COLORS[level],
    mainShape: 'hexagon',
    vertices: 6,
    rings: ringCount,
    contours: shapes.length,
    segments: segments,
    innerRing: level >= 1,
    core: 'disc', hasCore: true,
    vertexDots: level >= 2 ? 6 : 0,
    doubleEdge: level >= 3,
    chamfer: level >= 4,
    glow: level >= 3 ? (level === 4 ? 2 : 1) : 0,
    shapeIds: shapes.map(function (s) { return s.id; })
  };
}

/* -------------------------------------------------------------- 绘制本体 */
/* g 的 backing 已按 scale 开好；这里所有落笔都把设计坐标 × k 再取整，
   与 pxdraw.js 的 R/line/disc 同一套"每设备像素各自吸附"的像素风。 */
function draw(g, cx, cy, size, level, opts) {
  if (!g || !(size > 0)) return null;
  level = clampLevel(level);
  opts = opts || {};
  var k = opts.scale > 0 ? opts.scale : 1;
  var pulse = clamp(opts.pulse === undefined ? 0 : opts.pulse, 0, 1);
  var col = COLORS[level];
  var s = Number(size);
  var r = s * 0.43;                     /* 外接圆半径：24px 图标 → 10.32（含描边/顶点点仍在框内） */
  var lw = Math.min(3.2, Math.max(1, s * 0.048));  /* 主描边宽（设计像素） */
  var cx0 = Number(cx), cy0 = Number(cy);

  function dev(v) { return Math.round(v * k); }
  function rect(x, y, w, h, c) {
    var x0 = dev(x), y0 = dev(y), x1 = dev(x + w), y1 = dev(y + h);
    if (x1 <= x0 || y1 <= y0 || !c) return;
    g.fillStyle = c;
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  /* 像素直线：Bresenham + tw×tw 方笔，和 pxdraw.line 同款手感 */
  function seg(x0, y0, x1, y1, c, w) {
    var tw = Math.max(1, Math.round((w || 1) * k));
    var ax = dev(x0), ay = dev(y0), bx = dev(x1), by = dev(y1);
    var dx = Math.abs(bx - ax), sx = ax < bx ? 1 : -1;
    var dy = -Math.abs(by - ay), sy = ay < by ? 1 : -1;
    var err = dx + dy, guard = 0, o = Math.floor((tw - 1) / 2);
    g.fillStyle = c;
    for (;;) {
      g.fillRect(ax - o, ay - o, tw, tw);
      if ((ax === bx && ay === by) || guard++ > 20000) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; ax += sx; }
      if (e2 <= dx) { err += dx; ay += sy; }
    }
  }
  function contour(pts, closed, c, w) {
    for (var i = 0; i + 1 < pts.length; i++) seg(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], c, w);
    if (closed && pts.length > 2) {
      var z = pts[pts.length - 1];
      seg(z[0], z[1], pts[0][0], pts[0][1], c, w);
    }
  }
  function disc(x, y, rr, c) {
    var rd = Math.round(rr * k);
    var px0 = dev(x), py0 = dev(y);
    g.fillStyle = c;
    if (rd < 1) { g.fillRect(px0, py0, 1, 1); return; }
    for (var yy = -rd; yy <= rd; yy++) {
      var ww = Math.floor(Math.sqrt(rd * rd - yy * yy));
      if (ww < 0) continue;
      g.fillRect(px0 - ww, py0 + yy, ww * 2 + 1, 1);
    }
  }
  /* 多边形填充：按设备像素行扫描，行内两端各自吸附（不出斜缝） */
  function polyFill(pts, c) {
    var ys = [], i;
    for (i = 0; i < pts.length; i++) ys.push(pts[i][1]);
    var top = Math.min.apply(null, ys), bot = Math.max.apply(null, ys);
    var dy0 = dev(top), dy1 = dev(bot);
    g.fillStyle = c;
    for (var yy = dy0; yy < dy1; yy++) {
      var sy = (yy + 0.5) / k, xs = [];
      for (i = 0; i < pts.length; i++) {
        var a = pts[i], b = pts[(i + 1) % pts.length];
        if ((a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy)) {
          xs.push(a[0] + (sy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
      }
      xs.sort(function (p, q) { return p - q; });
      for (var j = 0; j + 1 < xs.length; j += 2) {
        var x0 = dev(xs[j]), x1 = dev(xs[j + 1]);
        if (x1 > x0) g.fillRect(x0, yy, x1 - x0, 1);
      }
    }
  }
  function halo(rad, alpha) {
    var rd = Math.max(1, Math.round(rad * k));
    var gx = dev(cx0), gy = dev(cy0);
    var grd = g.createRadialGradient(gx, gy, Math.max(0, Math.round(rd * 0.30)), gx, gy, rd);
    grd.addColorStop(0, rgba(col, alpha));
    grd.addColorStop(0.55, rgba(col, alpha * 0.38));
    grd.addColorStop(1, rgba(col, 0));
    g.fillStyle = grd;
    g.beginPath();
    g.arc(gx, gy, rd, 0, Math.PI * 2);
    g.fill();
  }
  function ringStroke(rad, c, w) {
    var tw = Math.max(1, Math.round((w || 1) * k));
    g.beginPath();
    g.arc(dev(cx0), dev(cy0), Math.max(1, Math.round(rad * k)), 0, Math.PI * 2);
    g.strokeStyle = c;
    g.lineWidth = tw;
    g.stroke();
  }

  var outer = hexPoints(cx0, cy0, r, 0);
  var shapes = shapeSet(level, cx0, cy0, r);

  /* 1) 外发光：3 档一圈，4 档两圈（带呼吸，pulse 由调用方给）。
        半径压在图标外框附近：光晕可以微微出框，但不往布局里糊一大团。 */
  if (level >= 3) {
    halo(s * 0.52, level >= 4 ? 0.36 + 0.10 * pulse : 0.19);
    if (level >= 4) halo(s * 0.78, 0.16 + 0.06 * pulse);
  }

  /* 2) 底：深色底衬（在花背景上也读得清）+ 品质色薄染 */
  polyFill(outer, 'rgba(3,6,11,0.62)');
  polyFill(outer, rgba(col, 0.07 + level * 0.035));
  if (level >= 4) polyFill(hexPoints(cx0, cy0, r * 0.44, 30), rgba(col, 0.12));

  /* 3) 描边轮廓（外六边形 → 内圈 → 第二层边 → 切角纹 → 径向刻线） */
  for (var i = 0; i < shapes.length; i++) {
    var sh = shapes[i];
    var w = lw * (sh.id === 'outer' ? 1 : 0.82);
    contour(sh.pts, sh.closed, rgba(col, sh.alpha), w);
  }

  /* 4) 顶点装饰点：2 档 6 颗小点，3/4 档加大 + 点心提亮 */
  if (level >= 2) {
    var dr = r * (level >= 3 ? 0.155 : 0.115);
    for (var v = 0; v < 6; v++) {
      disc(outer[v][0], outer[v][1], dr, rgba(col, 0.98));
      if (level >= 3) disc(outer[v][0], outer[v][1], dr * 0.42, 'rgba(240,255,255,0.75)');
    }
  }

  /* 5) 核心：实心核（0 档就有）→ 1 档起加核心细环 */
  disc(cx0, cy0, r * 0.16, rgba(col, 0.96));
  if (level >= 1) ringStroke(r * 0.31, rgba(col, 0.45), 0.8);
  if (level >= 3) ringStroke(r * 0.31, rgba(col, 0.75), 0.9);
  if (level >= 4) disc(cx0, cy0, r * 0.075, 'rgba(235,255,255,0.85)');

  return metaOf(level);
}

/* ---------------------------------------------------------------- 导出 */
global.TierBadge = {
  version: 1,
  count: 5,
  keys: KEYS, cn: CN, en: EN, colors: COLORS,
  colorAt: function (level) { return COLORS[clampLevel(level)]; },
  nameAt: function (level) { return CN[clampLevel(level)]; },
  keyAt: function (level) { return KEYS[clampLevel(level)]; },
  levelOfKey: function (key) {
    var i = KEYS.indexOf(String(key));
    return i < 0 ? 0 : i;
  },
  hexPoints: hexPoints,
  shapes: shapeSet,
  meta: metaOf,
  draw: draw
};
})(typeof window !== 'undefined' ? window : globalThis);
