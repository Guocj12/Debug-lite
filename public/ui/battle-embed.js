/* =====================================================================
   battle-embed.js —— 战斗承载（第三批）：**所有** 战斗入口都走这里
   ---------------------------------------------------------------------
   需求（任务 A/C）：
     · 快速对战与锦标赛单场回放共用同一个战斗屏：public/battle.html（定稿，不重写渲染）
     · 承载方式 = iframe + query（battle.html?replay=<id>&embed=1&p1=&p2=&mode=）
     · 跨窗口只用 postMessage：battle.html 播放结束 → {type:'battle:end', replayId, winner, ticks, frames}
     · 结算屏返回主界面时刷新主界面数据 → DL.invalidate(['me','configs'])

   为什么 iframe 挂在 <body> 而不是 #stage：
     #stage 有 transform:scale()（ui/core.js fitStage），transform 会成为 fixed 定位的
     包含块 —— 挂在 #stage 里 iframe 会被一起缩放（画布再被 1.5 倍重采样 → 糊）。
     所以承载层直接挂 body、z-index 盖在 #screen 之上，交给 battle.html 自己的 fit()。

   接口契约（2026-11-15 用真实请求逐条核对）：
     GET  /api/v1/replay/:id               → {id, seed, tier?, winner, phase, ticks, frames[]}
                                             ⚠ 参与者鉴权：必须带 Bearer，否则 401 unauthorized
     POST /api/v1/quick/run {seed?}        → 见 quick.js 文件头（字段清单在那边）
   ===================================================================== */
'use strict';

var BattleEmbed = (function () {

/* battle.html 自己的会话命名空间（battle.html:4975）；同源 → 直接镜像，等于"同一账号"。
   不镜像会怎样：battle.html 的 ensureSession() 发现没有 dl.battle.token 就
   **自动注册一个新账号**，回放鉴权（参与者）就会 401。 */
var LS_T = 'dl.battle.token';
var LS_P = 'dl.battle.publicId';

/* 段位中文名（与开箱页/仓库同一套：batch2 没导出，这里放一份给第三批共用） */
var TIER_CN = { common: '普通', rare: '稀有', epic: '史诗', legendary: '传说', mythic: '神话' };

var wrapEl = null, frameEl = null, endCb = null, errCb = null, exitCb = null;
var lastOpt = null, closing = false;

function handoffSession() {
  var t = DL.Session.token();
  if (t) localStorage.setItem(LS_T, t);
  var p = DL.Session.publicId();
  if (p) localStorage.setItem(LS_P, p);
}

/* 退出后回哪一级（用户口径 2026-11-16）：
     快速对战 → #/hub；锦标赛 → #/tournament；战绩页点进来的旧回放 → #/records
   调用方给了 onExit 就完全交给它（锦标赛逐场播放需要自己接管，不能跳页）。 */
function backRoute() {
  var run = store.get() || {};
  var mode = (lastOpt && lastOpt.mode) || '';
  if (run.source === 'records') return 'records';
  if (mode === 'ranked' || run.source === 'ranked') return 'tournament';
  return 'hub';
}

/* 父页面 ← battle.html 的唯一通道；按 e.source 校验（跨 file:// 时 origin 是 "null"，故不用 origin 判） */
function onMsg(e) {
  if (!frameEl || e.source !== frameEl.contentWindow) return;
  var d = e.data;
  if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
  if (d.type === 'battle:end' && endCb) endCb(d);
  else if (d.type === 'battle:error' && errCb) errCb(d);
  else if (d.type === 'battle:exit') requestExit('iframe-button', d);
}

/* 退出（Esc / 战斗屏里的「✕ 退出战斗」都汇到这里）：
   exitCb 存在 → 交给调用方；否则按来源回上一级。 */
function requestExit(by) {
  if (!wrapEl || closing) return;
  if (exitCb) { exitCb({ by: by || 'exit' }); return; }
  var back = backRoute();
  close();
  DL.Router.go(back);
}

/* Esc 兜底：焦点在父页面（iframe 没拿到焦点）时也能退出 */
function onKey(e) {
  if (e.key === 'Escape' && wrapEl) { e.preventDefault(); requestExit('esc'); }
}

/* opt = { replayId, p1, p2, mode:'quick'|'ranked', onEnd(d), onError(d), onExit(d) } */
function open(opt) {
  opt = opt || {};
  close();
  handoffSession();
  lastOpt = opt;
  closing = false;

  var qs = ['embed=1'];
  if (opt.replayId) qs.push('replay=' + encodeURIComponent(opt.replayId));
  if (opt.p1) qs.push('p1=' + encodeURIComponent(opt.p1));
  if (opt.p2) qs.push('p2=' + encodeURIComponent(opt.p2));
  if (opt.mode) qs.push('mode=' + encodeURIComponent(opt.mode));

  wrapEl = DL.h('div', 'be');
  wrapEl.innerHTML =
    '<div class="be-load"><span class="loading"><i></i>载入中 …</span>' +
      '<span class="cap">battle.html?replay=' + DL.esc(opt.replayId || '-') + '</span></div>' +
    '<iframe class="be-frame" scrolling="no" src="battle.html?' + qs.join('&') + '"></iframe>';
  frameEl = wrapEl.querySelector('.be-frame');
  endCb = opt.onEnd || null;
  errCb = opt.onError || null;
  exitCb = opt.onExit || null;
  document.body.appendChild(wrapEl);

  /* 载入遮罩：iframe 首帧出来就撤（battle.html 自己也有 BATTLE 开场 banner，不叠两层字）。
     排位回放（锦标赛逐场播放）再顺手做两处用户口径（2026-11-21 第 10 条）：
       ① 底部进度条（dock 里的 #tl 拖动条）不出现；
       ② 退出键改叫「跳过」（功能不变：battle:exit → 父页面收承载 → 看本轮结果）。
     只在调用方显式要"极简承载"时做（`minimal:true`，锦标赛逐场播放传的），
     单场回放（战绩页/结果行点进来的查看器）保持原样 —— 那种场景反而要能拖进度。 */
  frameEl.addEventListener('load', function () {
    var l = wrapEl && wrapEl.querySelector('.be-load');
    if (l && l.parentNode) l.parentNode.removeChild(l);
    if (opt.minimal === true) skinRankedReplay(frameEl);
  });
  window.addEventListener('message', onMsg);
  document.addEventListener('keydown', onKey);
  return wrapEl;
}

function close() {
  closing = true;
  window.removeEventListener('message', onMsg);
  document.removeEventListener('keydown', onKey);
  if (wrapEl && wrapEl.parentNode) wrapEl.parentNode.removeChild(wrapEl);
  wrapEl = null; frameEl = null; endCb = null; errCb = null; exitCb = null; lastOpt = null;
}

function isOpen() { return !!wrapEl; }

/* 排位回放的两处口径（2026-11-21 用户第 10 条）：底部进度条**不存在** + 退出键叫「跳过」。
   同源 iframe → 直接改它的 DOM，battle.html 本身一个字都不动（那个文件是全站共用的，
   快速对战/自选对战还要进度条与「✕ 退出战斗」）。
   幂等：同一支回放重复 open 只会做一次。 */
function skinRankedReplay(frame) {
  var doc = null, win = null;
  try { doc = frame && frame.contentDocument; win = frame && frame.contentWindow; } catch (e) { doc = null; }
  if (!doc || !doc.head) return;

  /* ① 底部进度条（dock 里的 #tl 拖动条）：整块从 DOM 摘掉。
     battle.html 里 applyRun()/update() 每场/每帧都会 el('tl') 再写 max/value，
     节点没了那些写入就会抛错 —— 所以在 iframe 的全局 el() 上做一次按 id 的兜底：
     它继续返回**同一个已脱离文档**的 input（写入全部照旧生效，只是永远不渲染）。
     摘不掉（拿不到全局 el）就退化成 display:none，别让回放因此崩掉。 */
  var bar = doc.getElementById('tl');
  if (bar) {
    var swapped = false;
    try {
      if (win && typeof win.el === 'function') {
        var origEl = win.el;
        win.el = function (id) { return id === 'tl' ? bar : origEl(id); };
        swapped = true;
      }
    } catch (e) { swapped = false; }
    if (swapped) {
      if (bar.parentNode) bar.parentNode.removeChild(bar);
    } else if (!doc.getElementById('be-ranked-skin')) {
      var st = doc.createElement('style');
      st.id = 'be-ranked-skin';
      st.textContent = '#tl{display:none!important}';
      doc.head.appendChild(st);
    }
  }

  /* ② 退出键改名「跳过」（功能不变：battle:exit → 父页面收承载 → 看本轮结果） */
  var exit = doc.getElementById('btnExit');
  if (exit) {
    exit.textContent = '跳过';
    exit.title = '跳过（Esc）';
  }
}

/* --------------------------------------------------------------- 对局数据 */
/* 结算屏要的是"这一场的业务摘要"，帧数据（几十~上百帧的 diff）不落 sessionStorage。
   形状 = quick/run 的真实返回 + 少量派生字段：
     { source:'quick'|'ranked', replayId, battleId, seed, winner, ticks, frames, verdictPhase,
       self:{nickname,tier,pointsBefore,pointsAfter,delta,winProbability},
       opponent:{nickname,publicId,tier,pointsBefore,pointsAfter,delta,isBot},
       drops:[{uid,kind,packageKind,name,quality,qualityPercent}],
       zeroSum, window, opponentWeight, at } */
var KEY = 'dl.ui.lastRun';
var LAST = null;

var store = {
  save: function (run) {
    LAST = run;
    try { sessionStorage.setItem(KEY, JSON.stringify(run)); } catch (e) { /* 配额满就只留内存 */ }
    return run;
  },
  get: function () {
    if (LAST) return LAST;
    try {
      var s = sessionStorage.getItem(KEY);
      if (s) LAST = JSON.parse(s);
    } catch (e) { LAST = null; }
    return LAST;
  },
  patch: function (obj) {
    var cur = store.get() || {};
    for (var k in obj) if (obj[k] !== undefined) cur[k] = obj[k];
    return store.save(cur);
  },
  clear: function () {
    LAST = null;
    try { sessionStorage.removeItem(KEY); } catch (e) { }
  }
};

return {
  open: open, close: close, isOpen: isOpen, store: store, TIER_CN: TIER_CN,
  exit: requestExit, backRoute: backRoute
};
})();
