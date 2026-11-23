/* =====================================================================
   wiki-demos.js —— 百科（CODEX）演示块引擎
   ---------------------------------------------------------------------
   一个演示块 = 正文里的一个空 div：
       <div data-demo="skill" data-id="skill_melee"></div>
   本文件只负责"把这块填满"，**不认识百科的目录结构**（那是 ui/wiki.js 的事），
   也**不做懒加载判断**（ui/wiki.js 的 IntersectionObserver 决定什么时候调 init）。

   六种块 + 各自的复用来源：
     skill    技能动画   ← 复用 catalog/skills3-final.html 的 SKILL LAB 画法：
                          角色 = 正六边形（P1）/ 齿环+四角星（P2），
                          特效 = bladeArc（弧刃带）/ bladeLine（光弹拖尾）/
                                 chargeAt（能量收束）/ impactCore（命中核心）。
                          这些函数是从那份 skill lab 里**逐行搬过来**的（只把 ctx 换成 PXD）。
     item     物品卡     ← 复用 public/ui/iconkit.js（NEON CATALOG 的图标引擎）
                          IconKit.describe(物品) → IconKit.paint(canvas)
     ai-node  AI 积木    ← 复用 batch6.css 的积木样式 + ai-model.js 的词汇表
                          （标题/参数文案一律问 AiModel，不在这里写死中文）
     sandbox  装配预览   ← 五维基准取自 server/data/role-templates.json，
                          插件词条取自 server/data/plugins.json（只显示，不写回仓库）
     formula  公式块     ← 常数取自 server/data/battle-config.json 与
                          server/core/engine.js 的减伤公式（真公式真常数）
     frame    战斗帧     ← 真 iframe：battle.html?replay=<id>&embed=1
                          （会话镜像同 ui/battle-embed.js：dl.ui.* → dl.battle.*）

   画出格子的两种方式：
     · canvas 块（skill / item）：canvas backing = 设计像素 × DL.uiScale()，
       绘制时把 PXD 的 ctx/scale 临时指向这张画布，画完立刻还原
       —— hub.js 的常驻画布也是用同一个 PXD 画在背景上的，不还原会把主界面画花。
     · DOM 块（ai-node / sandbox / formula / frame）：纯 DOM + 现有 class，零绘制。
   ===================================================================== */
'use strict';

window.WikiDemos = (function () {

var P = window.PXD, Pix = window.Pix, IK = window.IconKit;
var A = P.A, clamp = P.clamp, lerp = P.lerp, mixC = P.mixC, PI2 = P.PI2;
var ease = P.ease, easeOut = P.easeOut, easeIn = P.easeIn;

var Pal = {
  cyan:'#3ef2ff', cyanl:'#c9feff', cyand:'#0c6f83', cyandd:'#093340',
  mag:'#ff2ad4', magl:'#ffb6f2', magd:'#7d0f68', magdd:'#35062c',
  acid:'#a6ff2e', acidl:'#e4ffb4', acidD:'#3f6b06',
  amber:'#ffb020', red:'#ff3b54', violet:'#8a5cff',
  white:'#f2feff', steel:'#8fa6b8'
};

/* --------------------------------------------------------------- 小工具 */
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
function stepTo(t, a, b) { return clamp((t - a) / Math.max(0.0001, b - a), 0, 1); }
function uiScale() { return (window.DL && DL.uiScale) ? DL.uiScale() : 1; }

/* canvas 块：backing = 设计像素 × 设备缩放，CSS 尺寸仍是设计像素（与外层 #stage 一起放大） */
function designCanvas(parent, w, h) {
  var S = Math.max(1, uiScale());
  var cv = document.createElement('canvas');
  cv.width = Math.round(w * S);
  cv.height = Math.round(h * S);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  cv.style.display = 'block';
  parent.appendChild(cv);
  return { cv: cv, g: cv.getContext('2d'), S: S, w: w, h: h };
}
/* PXD / Pix 是**全局单例**（模块内一个 ctx + 一个 scale）：
   画进自己的画布前指向自己，画完必须原样还回去，否则主界面下一帧会画到这张小画布上。 */
var PRIMARY = null;   /* 主画布 ctx（第一次见到的非空 ctx），永不还 null */
function withCtx(c, fn) {
  var prevC = P.ctx, prevS = P.scale();
  if (prevC && !PRIMARY) PRIMARY = prevC;
  /* 2026-11-22：切换画布的调用放进 try —— 万一 use/setScale 抛异常，
     finally 的还原仍会执行，不会把全局单例留在别人的画布上（主界面绘制串台的入口）。 */
  try {
    P.use(c.g); P.setScale(c.S);
    Pix.use(c.g); Pix.setScale(c.S);
    fn();
  } finally {
    var back = prevC || PRIMARY;
    P.setScale(prevS); Pix.setScale(prevS);
    if (back) { P.use(back); Pix.use(back); }
  }
}

/* =====================================================================
   1. skill —— 技能动画（**20 个形态**：4 基础 + 16 专属）
   ---------------------------------------------------------------------
   2026-11-22（用户口径）：
     · 定点 / 位移**不再借**平射与近战的画法 —— 它们各有实装段
       （ART.skill_vertical 天坠贯穿 / ART.skill_displace 三格冲刺）
     · 16 个专属插件各有一段专属演出（ART.ex_*），每个形态的关键差异必须一眼可辨
   画法来源：ui/skillart.js —— 由 scripts/build-skillart.cjs 从 public/battle.html
     **逐字抽出** 65 个函数 / 21 段 ART（抽取行号写在该文件末尾的 MANIFEST 里）。
   数值来源：public/wiki/data/skill-forms.js —— 由 scripts/build-codex.cjs 把
     server/data/skill-templates.json 与 plugins.json 的 overrides 合并后生成的
     20 条形态（射程/范围/消耗/冷却/倍率/特效全是真值）。
   本块只做四件事：
     ① 场景（g 对象）按 battle.html buildG 的同一套规则铺格子
     ② 时间轴：F1/F2/F3 = 0.26/0.48/0.67（battle.html:3678 同值）
     ③ 角色位置：位移类让施法者真的走过去（残影/盾牌/擦痕都挂在它上面）
     ④ 粒子推进：stepFx / drawFx 原文
   ===================================================================== */
var F1 = 0.26, F2 = 0.48, F3 = 0.67;
/* HIT_SHAPE 原样照抄 battle.html:3679-3683：决定 impactCore 的碎片形状 */
var HIT_SHAPE = {
  ex_hammer: 'crush', ex_bash: 'crush',
  ex_snipe: 'beam', skill_straight: 'beam',
  ex_pierce: 'star', ex_thrust: 'star', ex_dagger: 'star'
};

function easeInOut(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
function cellX(SA, cell) { return Math.round((32 + 64 * cell) * SA.SC); }

function forms() { return window.WIKI_SKILL_FORMS || []; }
function formOf(id) {
  var a = forms();
  for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i];
  return null;
}

/* g 对象：字段名与 battle.html buildG 的产出一一对应（ART 段只认这些字段） */
function gOf(form, SA) {
  var s = form.scene, v = form.values, fam = form.family;
  var g = {
    type: fam, dir: s.dir || 1, c1: s.c1, c2: s.c1, e: s.c1, T: s.enemy,
    cells: (s.cells || []).slice(), reach: 0, lo: 0, hi: 0, area: v.area || [0, 0],
    D: 0, count: v.bulletCount || 1, lvl: clamp(v.bulletLevel || 1, 1, 5),
    startX: s.startX, landX: s.startX, moved: false, mvPx: 0, hitPts: []
  };
  if (fam === 'melee') {
    g.lo = Math.round(v.range[0]); g.hi = Math.round(v.range[1]);
    g.e = g.cells[g.cells.length - 1];
    g.reach = Math.max(1, g.e - s.c1);
  } else if (fam === 'straight') {
    g.e = s.enemy; g.hi = v.range; g.lo = 1; g.reach = v.range;
  } else if (fam === 'vertical') {
    g.T = s.enemy; g.e = s.enemy; g.reach = Math.abs(s.enemy - s.c1) || 1;
  } else {
    g.c2 = s.land; g.e = s.land; g.D = Math.abs(s.land - s.c1);
    g.landX = s.landX; g.mvPx = s.mvPx; g.moved = s.mvPx >= 8;
    g.dir = s.dir; g.reach = g.D;
  }
  g.hitPts = (s.hitCells || []).map(function (c) { return { x: cellX(SA, c) }; });
  return g;
}

/* 演示伤害：ATK 19（role_bal）/ 对方 DEF 15（role_bal）/ defK 40
   —— 链路与 server/core/engine.js:198-218 同一套（穿透 → 压缩 → 取整） */
var DEMO_ATK = 19, DEMO_DEF = 15, DEFK = 40;
function compressV(v) {
  if (v <= 30) return v * 0.75;
  if (v <= 60) return 30 * 0.75 + (v - 30) * 0.60;
  if (v <= 100) return 30 * 0.75 + 30 * 0.60 + (v - 60) * 0.45;
  return 30 * 0.75 + 30 * 0.60 + 40 * 0.45 + (v - 100) * 0.35;
}
function demoDmg(mult) {
  if (!mult) return 0;
  var pen = 1 - DEMO_DEF / (DEMO_DEF + DEFK);
  return Math.max(1, Math.floor(compressV(DEMO_ATK * mult * pen)));
}

/* 一块技能演示：host ← 挂 DOM；form = WIKI_SKILL_FORMS 里的一条
   opt.compact：图鉴详情里的窄版（不重复标题、尺寸小一号） */
function buildSkill(host, form, opt) {
  opt = opt || {};
  var SA = window.SkillArt;
  if (!SA) { host.appendChild(el('div', 'wd-err', '技能演示暂不可用')); return null; }
  if (!form) { host.appendChild(el('div', 'wd-err', '未登记的技能形态')); return null; }

  /* 场景先算出来：窄版要按"参与者的 x 范围"横向裁一刀，动作带才占满画布 */
  var g = gOf(form, SA);
  var casterX = cellX(SA, form.scene.c1);
  var enemyX = cellX(SA, form.scene.enemy);
  var dmg = demoDmg(form.values.multiplier);

  /* 纵向：只截「角色 + 地面」这一段（世界 y 170~442）；窄版再裁掉一段天 */
  var W = SA.W, YOFF = opt.compact ? 200 : 170, H = opt.compact ? 242 : 272;
  /* 横向：窄版把镜头推到"施法者 ~ 落点/目标"之间（最少 480 设计像素宽） */
  var X0 = 0, X1 = W;
  if (opt.compact) {
    var xs = [casterX, enemyX, form.scene.landX].filter(function (v) { return typeof v === 'number' && isFinite(v); });
    X0 = Math.max(0, Math.min.apply(null, xs) - 80);
    X1 = Math.min(W, Math.max.apply(null, xs) + 80);
    if (X1 - X0 < 480) {
      var mid = (X0 + X1) / 2;
      X0 = Math.max(0, Math.min(W - 480, mid - 240));
      X1 = Math.min(W, X0 + 480);
    }
  }
  var CW = X1 - X0;

  var S = Math.max(1, uiScale());
  var wrap = el('div', 'wds' + (opt.compact ? ' is-compact' : ''));
  var cvWrap = el('div', 'wds-cv');
  var cv = document.createElement('canvas');
  cv.width = Math.round(CW * S);
  cv.height = Math.round(H * S);
  cv.style.width = '100%';
  cv.style.height = 'auto';
  cv.style.display = 'block';
  cvWrap.appendChild(cv);
  wrap.appendChild(cvWrap);
  var g2 = cv.getContext('2d');

  /* 中文数值条（射程 / 消耗 / 冷却 / 倍率 …，全部来自 skill-forms.js） */
  var md = el('div', 'wds-meta');
  md.innerHTML = form.meta.map(function (m) {
    return '<span class="wds-kv"><i>' + esc(m[0]) + '</i><b>' + esc(m[1]) + '</b></span>';
  }).join('');
  wrap.appendChild(md);
  host.appendChild(wrap);

  var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
  var DUR = opt.dur || 2800;
  var raf = 0, prev = 0, alive = true, lastT = 0;
  /* 验收/截图用：把时间轴钉在某一相位（freeze=null 恢复自动播放）。
     钉住后只在前 380ms 继续"施放"，之后只推进粒子 → 画面停在那一刻、火花自然散去。 */
  var freeze = null, freezeAt = 0;

  function frame(now) {
    if (!alive) return;
    var dt = prev ? Math.min(64, now - prev) : 16;
    prev = now;
    var frozen = freeze !== null;
    var t = frozen ? freeze : ((now - t0) / DUR) % 1;
    if (!frozen && t < lastT) SA.fx.clear();   /* 一轮放完 → 粒子清场再从头来 */
    lastT = t;


    var pc = P.ctx, ps = P.scale(), xc = Pix.ctx, xs = Pix.scale();
    if (pc && !PRIMARY) PRIMARY = pc;
    var back = pc || PRIMARY;

    /* 2026-11-22：切画布同样放进 try —— 抛异常时 finally 仍会把单例还回去 */
    try {
      SA.use(g2);
      P.setScale(S); Pix.use(g2); Pix.setScale(S);
      g2.setTransform(1, 0, 0, 1, 0, 0);
      g2.fillStyle = '#05070d';
      g2.fillRect(0, 0, cv.width, cv.height);
      /* PXD / Pix 的图元内部自己乘设备缩放，这里只做一次纯位移（裁掉上方 HUD 留白） */
      g2.setTransform(1, 0, 0, 1, -Math.round(X0 * S), -Math.round(YOFF * S));

      SA.clock(now, { hitLvl: g.lvl, hitShape: HIT_SHAPE[form.art] || (form.family === 'straight' ? 'beam' : 'slash') });
      SA.floor();

      /* 覆盖格底纹：battle.html coverAlpha() 同式 */
      var covA = clamp(t / 0.14, 0, 1) * (1 - 0.8 * stepTo(t, F3, 1));
      SA.coverage(g, SA.Pal.cyan, covA * 0.9, g.dir || 1);

      /* 施法者位置：位移类真的走过去（battle 走 moveCurve，这里在同一段 [f1*0.9, f2] 平滑插值） */
      var cx = casterX;
      if (form.family === 'displacement') {
        var u = easeInOut(clamp((t - F1 * 0.9) / Math.max(0.001, F2 - F1 * 0.9), 0, 1));
        cx = lerp(form.scene.startX, form.scene.landX, u);
      }
      SA.live(cx);

      var lunge = 0.6 * Math.sin(clamp((t - F1 * 0.7) / Math.max(0.001, F3 - F1 * 0.7), 0, 1) * Math.PI);
      var flash = t >= F2 ? clamp(1 - (t - F2) / 0.16, 0, 1) : 0;
      if (form.family === 'displacement' && !g.moved) flash = 0;
      SA.actor('p1', { x: cx, lunge: lunge, shape: 'hex' });
      SA.actor('p2', { x: enemyX, flash: flash * 0.9, shape: 'sq' });

      SA.cast(form.art, { t: t, f1: F1, f2: F2, f3: F3, g: g });
      SA.fx.step(dt);
      SA.fx.draw();

      /* 伤害数字：只在真的造成伤害的形态上出现（倍率 0 = 不造成伤害） */
      if (dmg > 0 && g.hitPts.length) {
        var span = form.family === 'vertical' ? [F2, F2 + 0.20] : [F2, F2 + 0.34];
        if (t >= span[0] && t < span[1]) {
          var uu = (t - span[0]) / (span[1] - span[0]);
          var hx = g.hitPts[0].x;
          var hy = form.family === 'vertical' ? SA.GY - 26 : SA.CY0;
          Pix.textC(String(dmg), hx, hy - (18 + uu * 26), 3, A(SA.Pal.white, 1 - uu));
          if (g.count > 1) Pix.textC('×' + g.count, hx, hy - (4 + uu * 26), 2, A(SA.Pal.cyanl, 0.9 - uu));
        }
      }

      /* 角标：和战斗屏 HUD 同一套点阵字（y 加 YOFF 抵消上面的位移）；窄版不画，标签在 DOM 里 */
      if (!opt.compact) {
        Pix.text(form.en, 16, YOFF + 14, 2, A(SA.Pal.cyan, 0.85));
        Pix.text(form.familyCn + ' / ' + form.family.toUpperCase(), 16, YOFF + 32, 1, A(SA.Pal.steel, 0.7));
      var tick = Math.min(64, 1 + Math.floor(t * 8));
        Pix.textR('TICK ' + (tick < 10 ? '0' + tick : tick), W - 16, YOFF + 14, 2, A(SA.Pal.steel, 0.55));
        Pix.textR(form.from === 'ex' ? 'EX' : 'BASE', W - 16, YOFF + 32, 1,
          A(form.from === 'ex' ? SA.Pal.magl : SA.Pal.steel, 0.6));
      }
    } catch (e) {
      if (window.console) console.error('[wiki-demo:skill]', form.id, e);
    } finally {
      P.setScale(ps); Pix.setScale(ps);
      if (back) { SA.use(back); P.use(back); Pix.use(back); }
    }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  var h = {
    stop: function () { if (!alive) return; alive = false; if (raf) cancelAnimationFrame(raf); try { SA.fx.clear(); } catch (e) {} },
    /* 验收脚本用：钉住时间轴（0~1），null = 恢复自动播放 */
    setFreeze: function (v) {
      freeze = (typeof v === 'number' && isFinite(v)) ? clamp(v, 0, 0.999) : null;
      freezeAt = (window.performance && performance.now) ? performance.now() : Date.now();
      try { SA.fx.clear(); } catch (e) {}
    }
  };
  return h;
}

/* 演示块入口：data-id = skill_melee | skill_straight | skill_vertical |
   skill_displace | ex_longsword … ex_retreat */
function mountSkill(o) {
  var form = formOf(o.id) || formOf('skill_melee');
  var head = el('div', 'wds-hd');
  head.innerHTML = '<span class="wds-tag">' + esc(form.familyCn) + '</span>' +
    '<span class="wds-t">' + esc(form.cn) + '</span>' +
    '<span class="wds-en">' + esc(form.en) + '</span>' +
    (form.from === 'ex'
      ? '<span class="wds-ex">专属 · ' + esc(form.plugin ? form.plugin.category : '') + '</span>'
      : '<span class="wds-base">默认形态</span>');
  var box = el('div', '');
  box.appendChild(head);
  o.body.appendChild(box);
  var inst = buildSkill(box, form, {});
  o.stop = inst ? inst.stop : null;
  o.el.__skill = {
    id: form.id, art: form.art, family: form.family, scene: form.scene, meta: form.meta,
    freeze: inst ? inst.setFreeze : function () {}
  };
}

/* =====================================================================
   2. item —— 图鉴卡（直接调 IconKit，和仓库/图鉴同一套图标引擎）
   ===================================================================== */
/* 图标画布（图鉴卡 / 图鉴网格共用同一个图标引擎）：
   size 是设计像素，backing = size × 设备缩放 —— iconkit 按设备像素画，不自己乘缩放 */
function iconCanvas(desc, size, t) {
  var S = Math.max(1, uiScale());
  var cv = document.createElement('canvas');
  cv.width = Math.round(size * S);
  cv.height = Math.round(size * S);
  cv.style.width = size + 'px';
  cv.style.height = size + 'px';
  cv.style.display = 'block';
  var g = cv.getContext('2d');
  var prevIK = IK.ctx;
  try {
    IK.use(g);
    IK.paint(g, cv.width, cv.height, IK.describe(desc), t === undefined ? 0.9 : t);
  } finally {
    IK.use(prevIK);
  }
  return cv;
}

function codexEntry(id) {
  var C = window.WIKI_CODEX;
  if (!C || !C.entries) return null;
  for (var i = 0; i < C.entries.length; i++) if (C.entries[i].id === id) return C.entries[i];
  return null;
}

var KIND_CN = { role: '角色', rolePlugin: '角色插件', skillGen: '技能通用', skillEx: '专属技能' };

function mountItem(o) {
  var e = codexEntry(o.id);
  var fx = window.WIKI_ITEM_FACTS && window.WIKI_ITEM_FACTS[o.id];

  /* 数据优先级：图鉴条目（含真实数值+品质） → item-facts 兜底 → 「未登记」 */
  var name = e ? e.name : (fx ? fx.name : o.id);
  var quality = e ? e.quality : null;
  var lines = e ? e.lines : (fx ? fx.lines : ['这条物品没有登记。']);
  var sub = e ? (KIND_CN[e.cat] + ' · ' + e.sub) : (fx ? fx.kindCn : '未登记');
  var desc = e ? e.icon : (fx ? fx.desc : { kind: 'rolePlugin', name: name });

  var wrap = el('div', 'wdi');
  var cvWrap = el('div', 'wdi-cv');
  try { cvWrap.appendChild(iconCanvas(desc, 96)); }
  catch (err) { cvWrap.innerHTML = '<div class="wd-err">图标引擎：' + esc(err.message) + '</div>'; }
  wrap.appendChild(cvWrap);

  var qcol = (IK && IK.QCOL && IK.QCOL[quality]) || 'var(--dim)';
  var qname = (IK && IK.QCN && IK.QCN[quality]) || '随机';
  var info = el('div', 'wdi-info');
  info.innerHTML =
    '<div class="wdi-head">' +
      '<span class="wdi-name">' + esc(name) + '</span>' +
      '<span class="wdi-q" style="color:' + qcol + '">' + esc(qname) + '</span>' +
      '<span class="wd-m" style="margin-left:0">' + esc(sub) + '</span>' +
    '</div>' +
    '<div class="wdi-d">' + lines.map(function (l) { return esc(l); }).join('<br>') + '</div>' +
    '<div class="wdi-kv">' +
      (e ? ('<span>点数 <b>' + esc(e.pointsText) + '</b></span><span>档位 <b>' + esc(e.tiersText) + '</b></span>') : '') +
      ((fx && fx.kv && !e) ? fx.kv.map(function (kv) { return '<span>' + esc(kv[0]) + ' <b>' + esc(kv[1]) + '</b></span>'; }).join('') : '') +
    '</div>';
  wrap.appendChild(info);
  o.body.appendChild(wrap);
  o.el.__item = { id: o.id, quality: quality, lines: lines };
}

/* =====================================================================
   2b. codex —— 物品图鉴页（分类图标网格 + 点击详情 + 专属插件内嵌技能演示）
   ---------------------------------------------------------------------
   数据：public/wiki/data/codex.js（由 scripts/build-codex.cjs 从 server/data 生成）
        —— 52 格：角色 11 / 角色插件 18 家族（40 个版本合并）/ 技能通用 7 / 专属技能 16
   2026-11-22（用户口径「同类型不同点数算同一件物品」）：
        网格里一个**家族**占一格，格子上不写点数；图标用最低点数那版；
        点开才在右边看**版本表**（点数 · 词条效果 + 每家的「适合」一句话）。
        只有一个成员的家族，详情就一行，不出表头。
   2026-11-22（用户口径「百科也按段位门控」）：
        锁住的物品**不渲染**（不是灰掉）：格子不出现，分类页签上的数量按可见数量算；
        判定口径与 public/ui/wiki.js 同一份（window.WikiGate → WIKI_UNLOCK.items）。
   图标：ui/iconkit.js 的 describe + paint（和仓库里的物品图标同一套引擎）
   专属技能：详情里直接调用本文件的 buildSkill()，把这个插件把技能改成什么样演出来
   ===================================================================== */

/* 图鉴页的段位门控：wiki.js 提供判定原语，缺它/未载入 → 不做过滤（老页面照样能用） */
function codexGate() { return window.WikiGate || null; }
function codexVisible(e) {
  var g = codexGate();
  if (!g || typeof g.codexEntryVisible !== 'function') return true;
  return g.codexEntryVisible(e);
}

function mountCodex(o) {
  var C = window.WIKI_CODEX;
  if (!C || !C.entries || !C.entries.length) {
    o.body.appendChild(el('div', 'wd-err', '图鉴没有数据'));
    return;
  }
  var G = codexGate();
  var tier = G ? G.tier() : 'common';
  var allEntries = C.entries;
  var shown = allEntries.filter(codexVisible);       /* 锁住的不进网格、不进页签计数 */
  if (!shown.length) {
    o.body.appendChild(el('div', 'wd-err', '当前段位还没有解锁图鉴'));
    return;
  }
  function countOf(cat) { return shown.filter(function (e) { return e.cat === cat; }).length; }
  var cnt = {
    all: shown.length,
    role: countOf('role'),
    rolePlugin: countOf('rolePlugin'),
    skillGen: countOf('skillGen'),
    skillEx: countOf('skillEx')
  };

  var wrap = el('div', 'wcx');
  wrap.innerHTML =
    '<div class="wcx-bar">' +
      '<span class="wcx-count">共 <b>' + cnt.all + '</b> 件 · 角色 <b>' + cnt.role + '</b> / ' +
        '角色插件 <b>' + cnt.rolePlugin + '</b> 家族 / ' +
        '技能通用 <b>' + cnt.skillGen + '</b> / ' +
        '专属 <b>' + cnt.skillEx + '</b></span>' +
    '</div>' +
    '<div class="wcx-tabs" role="tablist"></div>' +
    '<div class="wcx-main">' +
      '<div class="wcx-grid scroll"></div>' +
      '<div class="wcx-detail scroll"></div>' +
    '</div>';
  o.body.appendChild(wrap);

  var tabsEl = wrap.querySelector('.wcx-tabs');
  var gridEl = wrap.querySelector('.wcx-grid');
  var detEl = wrap.querySelector('.wcx-detail');
  var active = null;
  var cur = (C.cats.filter(function (c) { return countOf(c.id) > 0; })[0] || C.cats[0]).id;

  function stopInner() {
    if (active && active.stop) { try { active.stop(); } catch (e) {} }
    active = null;
  }

  /* 家族版本表：一版一行「点数 N · 词条效果」；只有一行时不出表头 */
  function paintVersions(e) {
    var vers = e.versions || [];
    var multi = vers.length > 1;
    var box = el('div', 'wcx-vers');
    var h = '';
    if (multi) {
      h += '<div class="wcx-vers-h">' +
        '<span class="wcx-vers-t">版本表</span>' +
        '<span class="wcx-vers-n">' + vers.length + ' 版 · ' + esc(e.pointsText || '') + '</span>' +
        '</div>';
    }
    h += '<div class="wcx-vers-rows">';
    vers.forEach(function (v) {
      h += '<div class="wcx-vers-row" data-vid="' + esc(v.id || '') + '">' +
        '<b class="wcx-vers-p">点数 ' + esc(String(v.points === null ? '—' : v.points)) + '</b>' +
        '<span class="wcx-vers-s">·</span>' +
        '<span class="wcx-vers-e">' + esc(v.effect || '') + '</span>' +
        '</div>';
    });
    h += '</div>';
    if (e.pick) h += '<div class="wcx-vers-f">' + esc(e.pick) + '</div>';
    box.innerHTML = h;
    return box;
  }

  function paintDetail(e) {
    stopInner();
    detEl.scrollTop = 0;
    detEl.innerHTML = '';
    var qcol = (IK && IK.QCOL && IK.QCOL[e.quality]) || 'var(--dim)';
    var qname = (IK && IK.QCN && IK.QCN[e.quality]) || e.qualityCn;

    var head = el('div', 'wcx-dh');
    var cvBox = el('div', 'wcx-dicon');
    try { cvBox.appendChild(iconCanvas(e.icon, 84)); }
    catch (err) { cvBox.innerHTML = '<div class="wd-err">' + esc(err.message) + '</div>'; }
    var titleBox = el('div', 'wcx-dtitle');
    titleBox.innerHTML =
      '<div class="wcx-dname">' + esc(e.name) + '</div>' +
      '<div class="wcx-dsub">' + esc(KIND_CN[e.cat] || e.cat) + ' · ' + esc(e.sub || '') +
        (e.family && e.members > 1 ? ' · ' + e.members + ' 个版本' : '') + '</div>' +
      '<div class="wcx-dq" style="color:' + qcol + '">品质 ' + esc(qname) + '</div>';
    head.appendChild(cvBox);
    head.appendChild(titleBox);
    detEl.appendChild(head);

    var kv = el('div', 'wcx-kv');
    kv.innerHTML =
      '<span>点数 <b>' + esc(e.pointsText) + '</b></span>' +
      /* 多版本家族的点数是一串（1 / 2 / 3 点），档位没有单一值 → 不写 */
      ((e.family && e.members > 1) ? '' : '<span>档位 <b>' + esc(e.tiersText) + '</b></span>') +
      (e.kv || []).map(function (r) { return '<span>' + esc(r[0]) + ' <b>' + esc(r[1]) + '</b></span>'; }).join('');
    detEl.appendChild(kv);

    if (e.versions && e.versions.length) detEl.appendChild(paintVersions(e));

    if (e.lines && e.lines.length) {
      var lines = el('div', 'wcx-lines');
      lines.innerHTML = e.lines.map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('');
      detEl.appendChild(lines);
    }

    if (e.skillId) {
      var form = formOf(e.skillId);
      if (form) {
        var box = el('div', 'wcx-demo');
        var h = el('div', 'wcx-demo-h');
        h.innerHTML = '<span class="wcx-demo-t">装上它之后 · ' + esc(form.cn) + '</span>';
        box.appendChild(h);
        detEl.appendChild(box);
        active = buildSkill(box, form, { compact: true, dur: 3000 });
        box.__skill = { freeze: active ? active.setFreeze : function () {}, id: form.id };
      }
    }
    o.el.__codexSel = { id: e.id, cat: e.cat, hasSkill: !!e.skillId };
  }

  function selectCell(e, btn) {
    Array.prototype.forEach.call(gridEl.querySelectorAll('.wcx-cell.on'), function (x) { x.classList.remove('on'); });
    btn.classList.add('on');
    paintDetail(e);
  }

  function paintGrid(cat) {
    stopInner();
    gridEl.scrollTop = 0;
    gridEl.innerHTML = '';
    var list = shown.filter(function (e) { return e.cat === cat; });
    var seen = 0, multi = 0;
    list.forEach(function (e, idx) {
      var b = el('button', 'wcx-cell');
      b.type = 'button';
      b.setAttribute('data-id', e.id);
      b.setAttribute('data-cat', e.cat);
      if (e.family) { b.setAttribute('data-family', '1'); b.setAttribute('data-members', String(e.members || 1)); }
      b.title = e.name + (e.family && e.members > 1 ? ' · ' + e.members + ' 个版本（' + e.pointsText + '）' : ' · ' + e.sub);
      var cell = el('div', 'wcx-cell-cv');
      try { cell.appendChild(iconCanvas(e.icon, 56, 0.6 + (idx % 7) * 0.13)); }
      catch (err) { cell.innerHTML = '<span class="wd-err">?</span>'; }
      var qcol = (IK && IK.QCOL && IK.QCOL[e.quality]) || 'var(--dim)';
      cell.style.boxShadow = 'inset 0 0 0 1px ' + qcol;
      b.appendChild(cell);
      b.appendChild(el('span', 'wcx-cell-t', esc(e.name)));
      if (e.family && e.members > 1) { b.appendChild(el('span', 'wcx-cell-n', e.members + ' 版')); multi++; }
      b.addEventListener('click', function () { selectCell(e, b); });
      gridEl.appendChild(b);
      seen++;
    });
    o.el.__codexGrid = { cat: cat, cells: seen, families: seen, multi: multi };
    /* 分类切过去默认选第一个，右侧不留空 */
    var first = gridEl.querySelector('.wcx-cell');
    if (first) first.click();
  }

  C.cats.forEach(function (cat, i) {
    var n = countOf(cat.id);
    if (!n) return;                    /* 这一类全被段位锁住 → 页签也不出现 */
    var b = el('button', 'wcx-tab' + (cat.id === cur ? ' on' : ''),
      esc(cat.title) + '<b>' + n + '</b><i>' + esc(cat.en) + '</i>');
    b.type = 'button';
    b.addEventListener('click', function () {
      cur = cat.id;
      Array.prototype.forEach.call(tabsEl.children, function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      paintGrid(cat.id);
    });
    tabsEl.appendChild(b);
  });

  paintGrid(cur);

  o.stop = stopInner;
  o.el.__codex = {
    tier: tier, visible: cnt.all, hidden: allEntries.length - shown.length, counts: cnt,
    cats: C.cats.map(function (c) { return c.id; })
  };
}

/* =====================================================================
   3. ai-node —— AI 积木（batch6.css 的 DOM 结构 + ai-model 的词汇）
   ===================================================================== */
function rpNode(M, t, p) {
  /* 椭圆报告块（条件）：标题 + 参数小胶囊，参数文案一律问 AiModel */
  var d = M.defOf(t) || { params: [] };
  var html = '<span class="rp rp-' + esc(t) + '">' +
    '<span class="rp-t">' + esc(M.titleOf({ t: t })) + '</span><span class="rp-p">';
  (d.params || []).forEach(function (sp) {
    if (sp.hidden) return;
    html += '<button type="button" class="' + (sp.num ? 'pnum' : 'pdrop') + '">' +
      esc(sp.list ? M.paramText(t, sp.k, p[sp.k]) : String(p[sp.k])) + '</button>';
  });
  return html + '</span></span>';
}

function stmtHead(M, t, p) {
  var d = M.defOf(t) || { params: [] };
  var html = '<span class="blk-t">' + esc(M.titleOf({ t: t })) + '</span>';
  (d.params || []).forEach(function (sp) {
    if (sp.hidden) return;
    html += '<button type="button" class="' + (sp.num ? 'pnum' : 'pdrop') + '">' +
      esc(sp.list ? M.paramText(t, sp.k, p[sp.k]) : String(p[sp.k])) + '</button>';
  });
  return html;
}

function stmt(M, t, p, cls) {
  return '<div class="blk blk-' + esc(t) + (cls ? ' ' + cls : '') + '">' +
    '<div class="blk-h">' + stmtHead(M, t, p) + '</div></div>';
}
function slotHtml(inner, key) {
  return '<div class="blk-body slot" data-slot="' + esc(key) + '">' + inner + '</div>';
}

/* 演示用的那棵树（读自 ai-model 的默认树形状，节点都在引擎白名单里） */
function aiTree(id) {
  var M = window.AiModel;
  if (!M) return '<div class="wd-err">ai-model.js 未加载</div>';

  var loop = '<div class="blk blk-loop blk-locked"><div class="blk-h">' +
    '<span class="blk-t">' + esc(M.titleOf({ t: 'loop' })) + '</span>' +
    '<span class="blk-lock">无限</span></div>' +
    slotHtml(
      '<div class="blk blk-if"><div class="blk-h">' +
        '<span class="blk-t">' + esc(M.titleOf({ t: 'if' })) + '</span>' +
        '<span class="cond-slot"><span class="conditem">' + rpNode(M, 'hp', { who: 'self', op: '<=', thr: 20 }) + '</span></span>' +
        '<span class="blk-t">则</span></div>' +
        slotHtml(stmt(M, 'defend', {}), 'then') +
        '<div class="blk-mid">否则</div>' +
        slotHtml(
          stmt(M, 'move', { dir: 'toward' }) +
          '<div class="blk blk-skill"><div class="blk-h">' + stmtHead(M, 'skill', { slot: 2 }) + '</div>' +
            '<div class="blk-lbl">无法释放时</div>' +
            slotHtml(stmt(M, 'wait', {}), 'fail') +
            '<div class="blk-lbl">对方不在射程内时</div>' +
            slotHtml(stmt(M, 'move', { dir: 'toward' }), 'out') +
            '<div class="blk-tail"></div>' +
          '</div>', 'else') +
        '<div class="blk-tail"></div>' +
      '</div>', 'body') +
    '<div class="blk-tail"></div></div>';

  if (id === 'loop') return loop;

  if (id === 'if') {
    /* 只放「如果」这一块（带两个槽），让人看清 C 形开口 */
    return '<div class="blk blk-if"><div class="blk-h">' +
      '<span class="blk-t">' + esc(M.titleOf({ t: 'if' })) + '</span>' +
      '<span class="cond-slot"><span class="conditem">' + rpNode(M, 'hp', { who: 'self', op: '<=', thr: 20 }) + '</span></span>' +
      '<span class="blk-t">则</span></div>' +
      slotHtml(stmt(M, 'defend', {}), 'then') +
      '<div class="blk-mid">否则</div>' +
      slotHtml(stmt(M, 'move', { dir: 'toward' }) + stmt(M, 'wait', {}), 'else') +
      '<div class="blk-tail"></div></div>';
  }
  return loop;
}

function mountAiNode(o) {
  var wrap = el('div', 'wgn');
  var box = el('div', 'ai-rootbox');
  var slot = el('div', 'slot ai-rootslot');
  slot.innerHTML = aiTree(o.id === 'if_' ? 'if' : o.id);
  box.appendChild(slot);
  wrap.appendChild(box);
  var cap = el('div', 'wgn-cap',
    '<span>语句块 <b>凸起/凹槽</b>咬合</span><span>C 形块 <b>槽</b> 装子语句</span>' +
    '<span>椭圆块 <b>条件</b></span><span>只读演示 · <b>样式来自 batch6.css</b></span>');
  wrap.appendChild(cap);
  o.body.appendChild(wrap);
}

/* =====================================================================
   4. sandbox —— 自由装配预览（五维 / 插件，纯前端算，不写回仓库）
   ===================================================================== */
var ROLES = [
  { id: 'role_bal',     cn: '均衡',      st: { hp:192, atk:19, def:15, sp:90, mp:80 } },
  { id: 'role_spc_atk', cn: '特化·攻击', st: { hp:136, atk:28, def: 8, sp:60, mp:48 } },
  { id: 'role_exp_def', cn: '专家·防御', st: { hp:136, atk:11, def:36, sp:52, mp:42 } }
];
var PLUGS = [
  { id: '',             cn: '不装插件',     aff: null },
  { id: 'rp_atk_pct',   cn: '攻击 +17%',    aff: { k: 'atk', mul: 0.17 } },
  { id: 'rp_hp_flat',   cn: '生命 +16.15',  aff: { k: 'hp', add: 16.15 } },
  { id: 'rp_def_flat',  cn: '防御 +8.16',   aff: { k: 'def', add: 8.16 } },
  { id: 'rp_sp_cap',    cn: 'SP 上限 +17%', aff: { k: 'sp', mul: 0.17 } }
];
var FIVE = [['hp','HP'], ['atk','ATK'], ['def','DEF'], ['sp','SP'], ['mp','MP']];
var STAT_VAR = { hp:'var(--stat-hp)', atk:'var(--stat-atk)', def:'var(--stat-def)', sp:'var(--stat-sp)', mp:'var(--stat-mp)' };
var STAT_MAX = { hp: 420, atk: 40, def: 40, sp: 170, mp: 150 };

function mountSandbox(o) {
  var sel = { role: ROLES[0], plug: PLUGS[0] };
  var wrap = el('div', 'wgs');
  var left = el('div', 'wgs-col l');
  var right = el('div', 'wgs-col r');

  left.innerHTML = '<div class="wgs-cap">五维</div>';
  var rows = {};
  FIVE.forEach(function (kv) {
    var r = el('div', 'wgs-row');
    r.innerHTML = '<span class="wgs-k">' + kv[1] + '</span>' +
      '<span class="wgs-bar"><i class="wgs-fill"></i></span>' +
      '<span class="wgs-v">0</span><span class="wgs-d"></span>';
    rows[kv[0]] = r;
    left.appendChild(r);
  });

  right.innerHTML = '<div class="wgs-cap">角色模板</div>';
  var roleBox = el('div', 'wgs-chips');
  ROLES.forEach(function (r0) {
    var b = el('button', 'wgs-chip' + (r0 === sel.role ? ' on' : ''), esc(r0.cn));
    b.type = 'button';
    b.addEventListener('click', function () {
      sel.role = r0;
      Array.prototype.forEach.call(roleBox.children, function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      paint();
    });
    roleBox.appendChild(b);
  });
  right.appendChild(roleBox);

  right.appendChild(el('div', 'wgs-cap', '装一个插件'));
  var plugBox = el('div', 'wgs-chips');
  PLUGS.forEach(function (p0) {
    var b = el('button', 'wgs-chip' + (p0 === sel.plug ? ' on' : ''), esc(p0.cn));
    b.type = 'button';
    b.addEventListener('click', function () {
      sel.plug = p0;
      Array.prototype.forEach.call(plugBox.children, function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      paint();
    });
    plugBox.appendChild(b);
  });
  right.appendChild(plugBox);
  right.appendChild(el('div', 'wgs-note', '插件词条只做加法：百分比按基准乘、数值按基准加。<br>' +
    ''));

  wrap.appendChild(left);
  wrap.appendChild(right);
  o.body.appendChild(wrap);

  function paint() {
    FIVE.forEach(function (kv) {
      var k = kv[0];
      var v = sel.role.st[k];
      var aff = sel.plug.aff;
      if (aff && aff.k === k) {
        if (aff.mul) v = v * (1 + aff.mul);
        if (aff.add) v = v + aff.add;
      }
      var base = sel.role.st[k];
      var d = v - base;
      var r = rows[k];
      r.querySelector('.wgs-fill').style.cssText =
        'width:' + Math.min(100, (v / STAT_MAX[k]) * 100).toFixed(1) + '%;background:' + STAT_VAR[k];
      r.querySelector('.wgs-v').textContent = (Math.round(v * 10) / 10).toString();
      var dEl = r.querySelector('.wgs-d');
      dEl.textContent = Math.abs(d) > 0.001 ? (d > 0 ? '+' : '') + (Math.round(d * 10) / 10) : '';
      dEl.className = 'wgs-d' + (d < 0 ? ' neg' : '');
    });
  }
  paint();
}

/* =====================================================================
   5. formula —— 公式块（真公式真常数 + 滑杆 + 实时读数条）
   ---------------------------------------------------------------------
   2026-11-22（用户口径）：拖滑杆时**当前值必须就在滑杆旁边实时显示**，
   形如   DEF = 38   减伤 48.7%   最终伤害 7
   · 读数条与滑杆同一行（DOM 同步更新，input 事件里直接改 textContent，无 rAF / 无延迟）
   · 每个 id 的算式与常数都取自源码，右下角再跟一行"这一下怎么算出来的"拆解
   · 伤害链路口径（全部来自 server/core/engine.js:207-218）：
       raw  = 有效ATK × 倍率 × 穿透率 × 背击 × 暴击   （穿透率 = 1 − DEF/(DEF+40)）
       dmg  = max(1, floor(压缩(raw)))                （≤30 ×0.75 / 30–60 ×0.60 / 60–100 ×0.45）
     注意 `reduction` 这个变量名在源码里是**穿透率**（伤害保留率），不是减伤率——
     `engine.js:198` 的 reduction 直接乘进伤害，减伤率是 1 − reduction。
   ===================================================================== */
var DEFK = 40;            /* battle-config.json:15   defender K */
var BASE_HIT = 0.8;       /* battle-config.json:10   baseHitMul（普攻/撞基地用的倍率） */
var CRIT_BONUS = 1.0;     /* battle-config.json:17 → 暴击 = ×(1+1.0) = ×2 */
var LOWHP_THR = 0.5;      /* battle-config.json:14   lowHpThreshold（严格小于） */

/* engine.js:212-217 的分段线性压缩，逐字搬运 */
function compressV(v) {
  if (v <= 30) return v * 0.75;
  if (v <= 60) return 30 * 0.75 + (v - 30) * 0.60;
  if (v <= 100) return 30 * 0.75 + 30 * 0.60 + (v - 60) * 0.45;
  return 30 * 0.75 + 30 * 0.60 + 40 * 0.45 + (v - 100) * 0.35;
}
function dmgOf(raw) { return Math.max(1, Math.floor(compressV(raw))); }
function n1(x) { return (Math.round(x * 10) / 10).toString(); }
function n2(x) { return (Math.round(x * 100) / 100).toString(); }
function pct1(x) { return (Math.round(x * 1000) / 10).toFixed(1) + '%'; }
/* 压缩说明：raw 落在哪一段（写进拆解行，省得读者以为 0.75 是常数） */
function compressNote(raw) {
  if (raw <= 30) return '压缩 ×0.75（≤30 段）';
  if (raw <= 60) return '压缩 30 段封顶 + (raw−30)×0.60';
  return '压缩 高伤段（逐段衰减）';
}

var FORMULAS = {
  /* 引擎：reduction = 1 − def/(def+40)（engine.js:198）；dmg = max(1, floor(compress(atk×mult×reduction))) */
  'def-reduction': {
    label: 'DEF', min: 0, max: 60, step: 1, def0: 15,
    consts: '',
    head: function () {
      return '穿透率 <span class="o">=</span> <span class="k">40</span> <span class="o">÷</span> ' +
        '<span class="o">(</span><span class="v">DEF</span> <span class="o">+</span> <span class="k">40</span><span class="o">)</span>' +
        '　·　最终伤害 <span class="o">=</span> <span class="k">19</span> <span class="o">×</span> <span class="k">1.00</span>' +
        ' <span class="o">×</span> 穿透率 <span class="o">→</span> 压缩 <span class="o">→</span> 取整';
    },
    calc: function (v) {
      var red = v / (v + DEFK);
      var pen = 1 - red;
      var raw = 19 * 1.0 * pen;
      var d = dmgOf(raw);
      return {
        live: [['DEF', '= ' + v, 'eq'], ['减伤', pct1(red), 'red'], ['穿透', pct1(pen), 'mute'], ['最终伤害', String(d), 'out']],
        trace: '19 × 1.00 × ' + pct1(pen) + ' = ' + n2(raw) + ' → ' + compressNote(raw) +
          ' = ' + n2(compressV(raw)) + ' → 取整 ' + d + ' 点' +
          '　（减伤 ' + v + ' ÷ ' + (v + DEFK) + ' = ' + pct1(red) + '）'
      };
    }
  },

  /* ATK 曲线：def 固定 8（特化·攻击模板的基准防御），穿透率 = 1 − 8/48 = 83.3% */
  'atk-damage': {
    label: 'ATK', min: 11, max: 36, step: 1, def0: 19,
    consts: '对方 DEF 8 · 倍率 1.00',
    head: function () {
      return '穿透率 <span class="o">=</span> <span class="k">40</span> <span class="o">÷</span> <span class="o">(</span><span class="k">8</span>' +
        ' <span class="o">+</span> <span class="k">40</span><span class="o">)</span> <span class="o">=</span> <span class="k">83.3%</span>' +
        '　·　最终伤害 <span class="o">=</span> <span class="v">ATK</span> <span class="o">×</span> <span class="k">1.00</span>' +
        ' <span class="o">×</span> <span class="k">83.3%</span> <span class="o">→</span> 压缩';
    },
    calc: function (v) {
      var pen = 1 - 8 / (8 + DEFK);
      var raw = v * 1.0 * pen;
      var d = dmgOf(raw);
      return {
        live: [['ATK', '= ' + v, 'eq'], ['穿透', pct1(pen), 'mute'], ['最终伤害', String(d), 'out']],
        trace: v + ' × 1.00 × ' + pct1(pen) + ' = ' + n2(raw) + ' → ' + compressNote(raw) +
          ' = ' + n2(compressV(raw)) + ' → 取整 ' + d + ' 点'
      };
    }
  },

  /* 暴击：critM = 1 + critBonus(1.0) + 词条加成（engine.js:205）；普通/暴击两态都按压缩算 */
  'crit': {
    label: '暴击率', min: 0, max: 100, step: 1, def0: 17, unit: '%',
    consts: 'ATK 19 · 对方 DEF 8 · 暴击倍率 ×2.0',
    head: function () {
      return '暴击 <span class="o">=</span> 命中时按 <span class="v">暴击率</span> 掷一次；' +
        '暴击伤害 <span class="o">=</span> 普通伤害那串乘法再 <span class="o">×</span> <span class="k">2.0</span>';
    },
    calc: function (v) {
      var p = v / 100;
      var pen = 1 - 8 / (8 + DEFK);
      var plain = dmgOf(19 * 1.0 * pen);
      var critRaw = 19 * 1.0 * pen * (1 + CRIT_BONUS);
      var crit = dmgOf(critRaw);
      var exp = plain * (1 - p) + crit * p;
      return {
        live: [['暴击率', '= ' + v + '%', 'eq'], ['普通', String(plain), 'mute'], ['暴击', String(crit), 'red'], ['期望伤害', n1(exp), 'out']],
        trace: '普通 19 × 1.00 × ' + pct1(pen) + ' = ' + n2(19 * pen) + ' → 取整 ' + plain +
          '；暴击 ' + n2(19 * pen) + ' × 2.0 = ' + n2(critRaw) + ' → ' + compressNote(critRaw) + ' = ' + n2(compressV(critRaw)) + ' → 取整 ' + crit +
          '；期望 = ' + plain + '×' + n1(1 - p) + ' + ' + crit + '×' + n1(p) + ' = ' + n2(exp)
      };
    }
  },

  /* 吸血：lifesteal = floor(dmg × ls)，ls 由多条词条按 1−Π(1−v) 合并（2026-11-23；core/specials.js） */
  'lifesteal': {
    label: '吸血比例', min: 0, max: 60, step: 1, def0: 17, unit: '%',
    consts: '这一发打掉 11 点',
    head: function () {
      return '回血 <span class="o">=</span> <span class="k">floor</span><span class="o">(</span>伤害 <span class="o">×</span> ' +
        '<span class="v">吸血比例</span><span class="o">)</span>　·　向下取整';
    },
    calc: function (v) {
      var p = v / 100;
      var heal = Math.floor(11 * p);
      return {
        live: [['吸血', '= ' + v + '%', 'eq'], ['单发回血', String(heal), 'out'], ['5 发合计', String(heal * 5), 'mute']],
        trace: '11 × ' + n2(p) + ' = ' + n2(11 * p) + ' → floor → ' + heal + ' 点' +
          (heal === 0 ? '（不足 1 点，这一发一点血都没回）' : '')
      };
    }
  },

  /* 荆棘：max(1, round(荆棘 × 攻击者有效atk))（engine.js:242），真实伤害、不吃防御 */
  'thorns': {
    label: '对方 ATK', min: 11, max: 36, step: 1, def0: 19,
    consts: '荆棘 11.33% · 反伤是真实伤害',
    head: function () {
      return '反伤 <span class="o">=</span> <span class="k">max</span><span class="o">(</span>1<span class="o">,</span> ' +
        '<span class="k">round</span><span class="o">(</span><span class="k">11.33%</span> <span class="o">×</span> ' +
        '<span class="v">对方 ATK</span><span class="o">)</span><span class="o">)</span>';
    },
    calc: function (v) {
      var t = 0.1133 * v;
      var d = Math.max(1, Math.round(t));
      return {
        live: [['对方 ATK', '= ' + v, 'eq'], ['反伤', String(d), 'out'], ['占其血量', n1(d / 192 * 100) + '%', 'mute']],
        trace: '0.1133 × ' + v + ' = ' + n2(t) + ' → round → ' + d + ' 点 · 直扣对方 HP，不过防御、不过压缩'
      };
    }
  },

  /* 闪避：min(1, 面板闪避 + 本帧闪避动作 0.2)（engine.js:188）；命中即 0 伤害 */
  'dodge': {
    label: '面板闪避', min: 0, max: 100, step: 1, def0: 15, unit: '%',
    consts: '这一发本来打 11 点 · 闪避动作 +20%',
    head: function () {
      return '本帧闪避 <span class="o">=</span> <span class="k">min</span><span class="o">(</span>1<span class="o">,</span> ' +
        '<span class="v">面板闪避</span> <span class="o">+</span> <span class="k">0.2</span><span class="o">)</span>' +
        '　·　闪避成立时伤害 <span class="o">=</span> <span class="k">0</span>';
    },
    calc: function (v) {
      var p = v / 100;
      var q = Math.min(1, p + 0.2);
      var exp = 11 * (1 - q);
      return {
        live: [['面板闪避', '= ' + v + '%', 'eq'], ['本帧闪避', pct1(q), 'red'], ['期望承伤', n2(exp), 'out']],
        trace: 'min(1, ' + n2(p) + ' + 0.2) = ' + pct1(q) + '；期望承伤 = 11 × (1 − ' + n2(q) + ') = ' + n2(exp) + ' 点'
      };
    }
  },

  /* 低血加攻：hp/maxHp < 0.5（严格小于）→ 有效atk = atk × (1+0.51)（engine.js:160-172） */
  'lowhp': {
    label: '当前血量', min: 0, max: 100, step: 1, def0: 49, unit: '%',
    consts: 'ATK 19 · 背水 +51% · 阈值 50% · 严格小于',
    head: function () {
      return '有效 ATK <span class="o">=</span> <span class="k">19</span> <span class="o">×</span> <span class="o">(</span>1 <span class="o">+</span> ' +
        '<span class="k">0.51</span> 若 血量 <span class="o">&lt;</span> <span class="k">50%</span><span class="o">)</span>' +
        '';
    },
    calc: function (v) {
      var ratio = v / 100;
      var on = ratio < LOWHP_THR;
      var atkEff = 19 * (on ? 1.51 : 1);
      var pen = 1 - 8 / (8 + DEFK);
      var raw = atkEff * 1.0 * pen;
      var d = dmgOf(raw);
      return {
        live: [['血量', '= ' + v + '%', 'eq'], ['有效 ATK', n2(atkEff), on ? 'red' : 'mute'], ['最终伤害', String(d), 'out']],
        trace: atkEff.toFixed(2) + ' × 1.00 × ' + pct1(pen) + ' = ' + n2(raw) + ' → ' + compressNote(raw) +
          ' = ' + n2(compressV(raw)) + ' → 取整 ' + d + ' 点　·　' + (on ? '低于 50%，背水已触发' : '不低于 50%，背水未触发')
      };
    }
  },

  /* 防御动作：def × 1.6 后再进减伤（engine.js:197） */
  'defend-mul': {
    label: 'DEF', min: 0, max: 60, step: 1, def0: 8,
    consts: 'ATK 19 · 本帧选择「防御」· def ×1.6',
    head: function () {
      return '防御中的 DEF <span class="o">=</span> <span class="v">DEF</span> <span class="o">×</span> <span class="k">1.6</span>' +
        '　→　穿透率 <span class="o">=</span> <span class="k">40</span> <span class="o">÷</span> ' +
        '<span class="o">(</span>DEF×1.6 <span class="o">+</span> <span class="k">40</span><span class="o">)</span>' +
        '';
    },
    calc: function (v) {
      var d1 = v * 1.6;
      var pen = 1 - d1 / (d1 + DEFK);
      var raw = 19 * 1.0 * pen;
      var d = dmgOf(raw);
      var penNo = 1 - v / (v + DEFK);
      var dNo = dmgOf(19 * penNo);
      return {
        live: [['DEF', '= ' + v, 'eq'], ['穿透', pct1(pen), 'mute'], ['最终伤害', String(d), 'out'], ['不防御', String(dNo) + ' 点', 'mute']],
        trace: 'DEF ' + v + ' ×1.6 = ' + n1(d1) + ' → 穿透 40÷' + n1(d1 + DEFK) + ' = ' + pct1(pen) +
          '；19 × ' + pct1(pen) + ' = ' + n2(raw) + ' → 取整 ' + d + ' 点 · 不防御时 ' + dNo + ' 点'
      };
    }
  },

  /* 真实伤害：p.trueDamage → 穿透率直接置 1，其余链路（背击/暴击/压缩）照旧（engine.js:198） */
  'true-damage': {
    label: '对方 DEF', min: 0, max: 64, step: 1, def0: 64,
    consts: 'ATK 19 · 倍率 1.00 · 64 = 基地防御 · 场上最高 DEF',
    head: function () {
      return '普通：穿透率 <span class="o">=</span> <span class="k">40</span> <span class="o">÷</span> ' +
        '<span class="o">(</span><span class="v">DEF</span> <span class="o">+</span> <span class="k">40</span><span class="o">)</span>　·　' +
        '真实伤害：穿透率 <span class="o">=</span> <span class="k">1</span>';
    },
    calc: function (v) {
      var pen = 1 - v / (v + DEFK);
      var rawN = 19 * 1.0 * pen;
      var dN = dmgOf(rawN);
      var dT = dmgOf(19);
      return {
        live: [['DEF', '= ' + v, 'eq'], ['普通', String(dN), 'mute'], ['真实伤害', String(dT), 'out'], ['差值', '+' + (dT - dN), 'red']],
        trace: '普通 19 × ' + pct1(pen) + ' = ' + n2(rawN) + ' → 取整 ' + dN +
          '；真伤 19 × 1 = 19 → ×0.75 = 14.25 → 取整 ' + dT + '　·　真伤只是跳过减伤，压缩照样生效'
      };
    }
  },

  /* 回复取整：regenScale = max(1, floor(v×0.75))，v=0 仍为 0（battle.js:345-347） */
  'regen': {
    label: '面板回复', min: 0, max: 8, step: 1, def0: 2,
    consts: '每帧第 10 步结算 · ×0.75 向下取整 · 最低 1',
    head: function () {
      return '每帧实际回复 <span class="o">=</span> <span class="k">max</span><span class="o">(</span>1<span class="o">,</span> ' +
        '<span class="k">floor</span><span class="o">(</span><span class="v">面板回复</span> <span class="o">×</span> <span class="k">0.75</span><span class="o">)</span><span class="o">)</span>' +
        '　（<span class="k">battle.js:345-347</span>；面板 0 仍是 0）';
    },
    calc: function (v) {
      var real = v > 0 ? Math.max(1, Math.floor(v * 0.75)) : 0;
      return {
        live: [['面板', '= ' + v, 'eq'], ['每帧实际', String(real), 'out'], ['16 帧合计', String(real * 16), 'mute']],
        trace: v === 0 ? '面板 0 → 不回复（0 不参与缩放）'
          : 'floor(' + v + ' × 0.75) = floor(' + n2(v * 0.75) + ') = ' + Math.floor(v * 0.75) +
            ' → 最低 1 → 每帧 ' + real + ' 点；第 48 帧起仍按上限封顶'
      };
    }
  }
};

/* 读数条一格：<span class="wg-f-c"><i>减伤</i><b>48.7%</b></span> */
function liveCells(list) {
  return list.map(function (c) {
    return '<span class="wg-f-c' + (c[2] ? ' is-' + c[2] : '') + '">' +
      '<i class="wg-f-lab">' + esc(c[0]) + '</i>' +
      '<b class="wg-f-num">' + esc(c[1]) + '</b></span>';
  }).join('');
}

function mountFormula(o) {
  var f = FORMULAS[o.id] || FORMULAS['def-reduction'];
  var unit = f.unit || '';
  var first = f.calc(f.def0);
  var wrap = el('div', '');
  wrap.innerHTML =
    '<div class="wgf">' + f.head() + '</div>' +
    '<div class="wg-f-row">' +
      '<span class="wg-f-k">' + esc(f.label) + '</span>' +
      '<input class="wg-range" type="range" min="' + f.min + '" max="' + f.max + '" step="' + (f.step || 1) +
        '" value="' + f.def0 + '" aria-label="' + esc(f.label) + '">' +
      '<span class="wg-f-live" data-live>' + liveCells(first.live) + '</span>' +
    '</div>' +
    '<div class="wg-f-trace"><span data-trace>' + esc(first.trace) + '</span></div>' +
    '';
  o.body.appendChild(wrap);

  var range = wrap.querySelector('.wg-range');
  var liveEl = wrap.querySelector('[data-live]');
  var traceEl = wrap.querySelector('[data-trace]');

  /* 滑杆 → 读数：同一个同步回调里算完写回，没有 rAF / 没有 setTimeout */
  function paint() {
    var v = Number(range.value);
    var r = f.calc(v);
    liveEl.innerHTML = liveCells(r.live);
    traceEl.textContent = r.trace;
    return v;
  }
  range.addEventListener('input', paint);
  range.addEventListener('change', paint);
  /* 验收脚本读这两个句柄（不依赖模拟事件也能对表） */
  o.el.__formula = {
    id: o.id, paint: paint, get: function () { return Number(range.value); },
    read: function () {
      return {
        v: Number(range.value),
        live: Array.prototype.map.call(liveEl.querySelectorAll('.wg-f-c'), function (c) {
          return c.querySelector('.wg-f-lab').textContent + ' ' + c.querySelector('.wg-f-num').textContent;
        }),
        trace: traceEl.textContent
      };
    }
  };
  paint();
  void unit;
}

/* =====================================================================
   6. frame —— 战斗帧（真 iframe；会话镜像同 ui/battle-embed.js）
   ===================================================================== */
function handoffSession() {
  try {
    var t = window.DL && DL.Session ? DL.Session.token() : '';
    var p = window.DL && DL.Session ? DL.Session.publicId() : '';
    if (t) localStorage.setItem('dl.battle.token', t);
    if (p) localStorage.setItem('dl.battle.publicId', p);
  } catch (e) { /* 隐私模式吞掉即可 */ }
}

function mountFrame(o) {
  var box = el('div', 'wdf');
  o.body.appendChild(box);
  var rid = (o.el.getAttribute('data-replay') || '').trim();
  var done = false;

  function place(id, mode) {
    if (done) return;
    done = true;
    box.innerHTML = '';
    handoffSession();
    var f = document.createElement('iframe');
    f.setAttribute('scrolling', 'no');
    f.setAttribute('title', '战斗帧演示');
    f.src = 'battle.html?replay=' + encodeURIComponent(id) + '&embed=1&mode=' + (mode === 'ranked' ? 'ranked' : 'quick');
    box.appendChild(f);
  }

  function placeholder(msg, withBtn) {
    box.innerHTML = '';
    var ph = el('div', 'wdf-ph',
      '<span class="t">回放槽 · 未绑定</span><span class="d">' + esc(msg) + '</span>');
    if (withBtn) {
      var b = el('button', 'b', '用最近一局');
      b.type = 'button';
      b.addEventListener('click', function () { b.disabled = true; b.textContent = '读取中…'; resolve(); });
      ph.appendChild(b);
    }
    box.appendChild(ph);
  }

  function resolve() {
    /* /me/records?since=0 才有东西（游标口径见 hub.js 注释），拿最新一条的 battleId */
    var url = '/api/v1/me/records?limit=1&since=0';
    return fetch((window.DL && DL.API_BASE ? DL.API_BASE : '') + url, {
      headers: window.DL && DL.Session && DL.Session.token()
        ? { Authorization: 'Bearer ' + DL.Session.token() } : {}
    }).then(function (r) { return r.json(); }).then(function (j) {
      var rec = j && j.ok && j.data && j.data.records && j.data.records[0];
      if (rec && rec.battleId) { place(rec.battleId, rec.mode); return true; }
      placeholder('这个账号还没有战绩。先在主界面打一局，回放会自动出现在这里。', false);
      return false;
    }).catch(function () {
      placeholder('取不到战绩（未登录 / 网络不通），也可以在正文里写 data-replay="<回放 id>" 直接指定。', false);
      return false;
    });
  }

  if (rid) place(rid, '');
  else { placeholder('正在取最近一局…', false); resolve(); }
}

/* =====================================================================
   注册表 + 对外 API
   ===================================================================== */
var KINDS = {
  skill:   { cn:'技能演示', fn: mountSkill },
  item:    { cn:'物品图鉴', fn: mountItem },
  codex:   { cn:'物品图鉴页', fn: mountCodex },
  'ai-node': { cn:'AI 积木', fn: mountAiNode },
  sandbox: { cn:'装配沙盒', fn: mountSandbox },
  formula: { cn:'公式',     fn: mountFormula },
  frame:   { cn:'战斗帧',   fn: mountFrame }
};

var counters = { ready: 0, failed: 0, byKind: {} };
var mounted = [];

/* 由 ui/wiki.js 在"滚进视口"时调用一次；返回 true 表示这一块确实初始化了 */
function init(wd) {
  if (!wd || wd.dataset.demoInit === '1') return false;
  var kind = wd.getAttribute('data-demo') || '';
  var spec = KINDS[kind];
  var body = wd.querySelector('.wd-b');
  if (!body) return false;
  var o = {
    el: wd, body: body, kind: kind, id: wd.getAttribute('data-id') || '',
    alive: true, stop: null
  };
  if (!spec) {
    wd.dataset.state = 'error';
    wd.dataset.demoInit = '1';
    body.innerHTML = '<div class="wd-err">未登记的演示块类型：' + esc(kind) + '</div>';
    counters.failed++;
    return false;
  }
  try {
    spec.fn(o);
    wd.dataset.state = 'ready';
    counters.byKind[kind] = (counters.byKind[kind] || 0) + 1;
    counters.ready++;
    mounted.push(o);
  } catch (e) {
    wd.dataset.state = 'error';
    body.innerHTML = '<div class="wd-err">这块演示没画出来：' + esc(e && e.message) + '</div>';
    counters.failed++;
    if (window.console) console.error('[wiki-demo]', kind, e);
  }
  wd.dataset.demoInit = '1';
  return true;
}

/* 关弹窗 / 换词条：停掉还在跑的 rAF（不停的话画布都被摘了还在算） */
function stopAll() {
  mounted.forEach(function (o) { if (o.stop) { try { o.stop(); } catch (e) {} } o.alive = false; });
  mounted = [];
}

function labels() {
  var out = {};
  Object.keys(KINDS).forEach(function (k) { out[k] = KINDS[k].cn; });
  return out;
}

return {
  init: init,
  stopAll: stopAll,
  labels: labels,
  kinds: Object.keys(KINDS),
  stats: function () {
    return { ready: counters.ready, failed: counters.failed, byKind: counters.byKind, live: mounted.length };
  }
};
})();
