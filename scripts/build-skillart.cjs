/* =====================================================================
   scripts/build-skillart.cjs —— 从 public/battle.html 逐字抽出技能美术
   ---------------------------------------------------------------------
   用法：node scripts/build-skillart.cjs
   产出：
     public/ui/skillart.js                          （百科演示用的美术层）
     F:/Game/dny/_review/wiki/demos/skillart-manifest.json （抽取清单 + 行号）

   为什么是"抽"而不是"重写"：
     百科里的技能演示要和战斗屏**长得一模一样**。任何一份手抄副本都会漂移，
     所以这里按函数名做括号匹配，把 battle.html 里的整段原文切出来，只加
     一个前置换算层（场景常数 / 调色板 / PXD 图元桥 / 粒子系统变量）。

   抽取范围（2026-11-22：用户口径「定点/位移不要占位复用，16 个专属也要有」）：
     · 基础 4 段：skill_melee / skill_straight / skill_vertical / skill_displace
     · 专属 16 段：ex_longsword … ex_retreat（+ 闪避段 ex_dodge，备用）
     · 这些段用到的全部工具箱函数：bladeArc / slashSeg / bladeLine / impactCore /
       chargeAt / radialBurst / groundMark / drawCoverage / aimLine / arcStroke /
       meleeSpan / hitFarX / dispStart / dispLand / dispTrailN … 以及粒子系统
       （burst / scar / addSkid / shockRing / stepFx / drawFx）
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'public', 'battle.html');
const OUT = path.join(ROOT, 'public', 'ui', 'skillart.js');
const MANI = 'F:/Game/dny/_review/wiki/demos/skillart-manifest.json';

const src = fs.readFileSync(SRC, 'utf8');
const lines = src.split(/\r?\n/);

/* ------------------------------------------------------------ 括号匹配 */
/* 扫一段 JS，跳过字符串/模板串/注释/正则，找到与第 i 个 '{' 配对的 '}' */
function matchBrace(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    const nx = text[i + 1];
    if (ch === '/' && nx === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (ch === '/' && nx === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch; i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === q) break;
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/* 找 `function NAME(` 或 `ART.NAME = function` 的整段（含函数体） */
function sliceFn(name, kind) {
  const decl = kind === 'art'
    ? new RegExp('ART\\.' + name + '\\s*=\\s*function\\s*\\(', 'm')
    : new RegExp('function\\s+' + name + '\\s*\\(', 'm');
  const m = decl.exec(src);
  if (!m) throw new Error('抽不到：' + (kind === 'art' ? 'ART.' : '') + name);
  const open = src.indexOf('{', m.index);
  /* 函数体第一个 '{' 可能在参数默认值里，但本文件没有默认对象参数 → 直接用第一个 */
  const close = matchBrace(src, open);
  if (close < 0) throw new Error('括号没配对：' + name);
  const text = src.slice(m.index, close + 1);
  const line0 = src.slice(0, m.index).split('\n').length;
  const line1 = src.slice(0, close).split('\n').length;
  return { name, kind: kind === 'art' ? 'art' : 'fn', text, line0, line1 };
}

/* ------------------------------------------------------------ 抽取清单 */
const FNS = [
  '_h1', '_bandQuads',
  'drawCoverage', 'arcStroke', 'aimLine', 'groundMark',
  'bladeArc', 'slashSeg', 'radialBurst', 'bladeLine', 'chargeAt', 'impactCore',
  'dust', 'burst', 'numPopup', 'scar', 'addSkid', 'shockRing', 'stepFx', 'drawFx',
  'dispLand', 'dispStart', 'dispMoved', 'dispMvPx', 'dispTrailN', 'hitPtsOf', 'hitFarX',
  'meleeSpan', 'MXS', 'effW', 'withMirror', 'liveWX', 'liveX', 'ghost', 'addSkidSafe',
  'regPolyPts', 'starPts', 'strokePoly', 'ccColor',
  'shapeSides', 'orbOfShape', 'drawBodyShape', 'drawBodyRim', 'arcBand'
];

const ARTS = [
  'skill_melee', 'skill_straight', 'skill_vertical', 'skill_displace',
  'ex_longsword', 'ex_dagger', 'ex_whirl', 'ex_hammer',
  'ex_pierce', 'ex_rapid', 'ex_scatter', 'ex_snipe',
  'ex_fireball', 'ex_rain', 'ex_vine', 'ex_curse',
  'ex_bash', 'ex_blink', 'ex_thrust', 'ex_retreat',
  'ex_dodge'
];

const picked = [];
FNS.forEach(function (n) { picked.push(sliceFn(n, 'fn')); });
ARTS.forEach(function (n) { picked.push(sliceFn(n, 'art')); });

/* --------------------------------------------------------------- 前导 */
const PRELUDE = `/* =====================================================================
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
`;

/* --------------------------------------------------------------- 尾巴 */
const TAIL = `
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
`;

/* --------------------------------------------------------------- 组装 */
let body = '';
picked.forEach(function (p) {
  const bio = p.kind === 'art'
    ? '/* ---- 原样来自 battle.html:' + p.line0 + '-' + p.line1 + '  ART.' + p.name + ' ---- */\n'
    : '/* ---- 原样来自 battle.html:' + p.line0 + '-' + p.line1 + '  ' + p.name + ' ---- */\n';
  body += bio + p.text + '\n\n';
});

const manifest = picked.map(function (p) {
  return { name: (p.kind === 'art' ? 'ART.' : '') + p.name, kind: p.kind, line0: p.line0, line1: p.line1 };
});

const MANI_JS = 'var SKILLART_MANIFEST = ' + JSON.stringify(manifest, null, 1) + ';\n';

const out = PRELUDE + '\n' + body + MANI_JS + TAIL;
fs.writeFileSync(OUT, out, 'utf8');

fs.mkdirSync(path.dirname(MANI), { recursive: true });
fs.writeFileSync(MANI, JSON.stringify({
  source: 'public/battle.html',
  generatedAt: new Date().toISOString(),
  functions: manifest,
  arts: manifest.filter(function (m) { return m.kind === 'art'; }).map(function (m) { return m.name; })
}, null, 1), 'utf8');

console.log('wrote ' + OUT + ' (' + out.length + ' bytes), functions=' + manifest.length);
