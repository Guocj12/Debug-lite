/* =====================================================================
   quick.js —— 快速对战（#/quick）：主界面「快速对战」按钮的落地页
   ---------------------------------------------------------------------
   一屏一件事：进来只有「正在匹配」一个状态，成功立刻进战斗承载（#/battle），
   失败才露出重试。没有确认弹窗、没有参数面板、没有教程。

   真实接口（2026-11-15 逐字段 curl 核对，一次 141ms 左右）：
     POST /api/v1/quick/run   body {seed?}
       → { battleId, seed, winner:'p1'|'p2'|'draw', ticks, window, opponentWeight,
           recoveryHours, zeroSum, duplicate,
           self:     { playerId, publicId, nickname, pointsBefore, pointsAfter, delta, winProbability },
           opponent: { playerId, publicId, nickname, tier, isBot,
                       pointsBefore, pointsAfter, delta },
           replayId,                                  // = battleId
           assembly: { p1:{role,rolePlugins:{...}skills}, p2:{...} },   // 双方外观装配
           drops:    [{ uid, kind:'package', packageKind, name, quality, qualityPercent }],
           frames:   [{ tick, diff:{ players:{p1,p2:{fromX,toX,hp,mp,sp,atk,def,...}},
                                    bases, bullets, damages[], bulletHits[], verdict, aiTrace[] } }] }
       注意：`self` 的 tier 仍需另取 GET /api/v1/me（2026-11-23：nickname/publicId 已随请求回带）；
             胜者是绝对口径（p1/p2），请求者恒为 p1（与本文件 mySide 一致）。
             `delta` 会被 clamp(R+Δ, 0, cap) 压到 0：新号 0 分输了就是 0 → 界面照实显示 0。
     GET  /api/v1/replay/:id   → 同一批帧（参与者鉴权，battle.html 里带同一 token 取）
   ===================================================================== */
'use strict';

var Quick = (function () {

/* SLOW_HINT_MS：匹配超过这个时长就露出「仍在匹配…（已 Xs）」+「重试」。
   为什么需要（2026-11-23）：服务端 quick/run 在并发时会线性变慢（实测 4 场并发 → 单场 11.6s），
   此前这里只有一行计时，用户无法区分"还在跑"和"已经卡死"，也没有任何可操作的重试入口。
   超时上限在 core.js 的 api() 里（30s，error.code='timeout'）。 */
var SLOW_HINT_MS = 8000;

var S = { host: null, slot: null, busy: false, started: false, err: null, attempt: 0, t0: 0 };

function el(tag, cls, html) { return DL.h(tag, cls, html); }

/* quick/run 的返回 → 结算屏摘要（丢掉 frames/assembly：结算不需要几十帧 diff） */
function summaryOf(d) {
  var frames = d.frames || [];
  var last = frames.length ? frames[frames.length - 1] : null;
  var verdict = last && last.diff && last.diff.verdict ? last.diff.verdict : null;
  return {
    source: 'quick',
    replayId: d.replayId || d.battleId || '',
    battleId: d.battleId || d.replayId || '',
    seed: d.seed,
    winner: d.winner || (verdict && verdict.winner) || 'draw',
    ticks: d.ticks || frames.length,
    frames: frames.length,
    verdictPhase: (verdict && verdict.phase) || (d.phase || ''),
    mySide: 'p1',
    self: d.self ? {
      /* 2026-11-23：quick/run 已回带本人 nickname/publicId；旧服务端没有时结算页再用 GET /me 补 */
      nickname: d.self.nickname || '',
      publicId: d.self.publicId || '',
      tier: '',                           /* 段位仍由结算页用 GET /me 补 */
      pointsBefore: d.self.pointsBefore,
      pointsAfter: d.self.pointsAfter,
      delta: d.self.delta,
      winProbability: d.self.winProbability
    } : null,
    opponent: d.opponent ? {
      nickname: d.opponent.nickname || d.opponent.publicId || '',
      publicId: d.opponent.publicId || '',
      tier: d.opponent.tier || '',
      pointsBefore: d.opponent.pointsBefore,
      pointsAfter: d.opponent.pointsAfter,
      delta: d.opponent.delta,
      isBot: !!d.opponent.isBot
    } : null,
    drops: (d.drops || []).map(function (it) {
      return {
        uid: it.uid, kind: it.kind, packageKind: it.packageKind,
        name: it.name, quality: it.quality, qualityPercent: it.qualityPercent
      };
    }),
    zeroSum: !!d.zeroSum,
    window: d.window,
    opponentWeight: d.opponentWeight,
    at: Date.now()
  };
}

/* 页面骨架：三种状态共用一块面板，只换里层内容（不叠模态、不做多步） */
function mount(host, query) {
  S.host = host;
  S.err = null;
  var seed = null;
  var m = /(?:^|&)seed=(\d+)/.exec(query || '');
  if (m) seed = parseInt(m[1], 10);

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">快速对战</span>' +

      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body quick-body"><div class="panel quick-panel" data-slot></div></div>';
  host.appendChild(page);
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  S.slot = page.querySelector('[data-slot]');

  /* 已经在打的别重开一局（render() 可能因 hashchange 再进一次） */
  if (!S.started) {
    S.started = true;
    start(seed);
  } else if (S.busy) {
    paint();                                  /* 在飞：只重画，不重复请求 */
  } else {
    start(seed);                              /* 上一笔已结束/已失败：必须重新发起，否则会停在"没有请求的匹配页" */
  }
}

function unmount() {
  S.host = null; S.slot = null; S.started = false; S.busy = false;
}

function paint() {
  if (!S.slot) return;
  if (S.err) {
    S.slot.innerHTML =
      '<div class="quick-state">' +
        '<div class="qs-title err">匹配失败</div>' +
        '<div class="qs-sub">' + DL.esc(S.err) + '</div>' +
        '<div class="qs-acts">' +
          '<button class="btn primary lg" data-retry>重试</button>' +
          '<button class="btn ghost" data-hub>回主界面</button>' +
        '</div>' +
      '</div>';
    S.slot.querySelector('[data-retry]').addEventListener('click', function () { S.err = null; start(null, true); });
    S.slot.querySelector('[data-hub]').addEventListener('click', function () { DL.Router.go('hub'); });
    return;
  }
  S.slot.innerHTML =
    '<div class="quick-state">' +
      '<div class="qs-title">正在匹配对手</div>' +
      '<div class="qs-bar"><i></i></div>' +
      '<div class="qs-sub" data-ms></div>' +
      /* 8 秒后才露出来的「仍在匹配 + 重试」：默认 hidden，由 start() 的计时器在 SLOW_HINT_MS 时摘掉 */
      '<div class="qs-slow" data-slow hidden>' +
        '<div class="qs-sub">仍在匹配…（已 <b data-slow-ms>8.0</b>s）</div>' +
        '<div class="qs-acts"><button class="btn ghost sm" data-retry>重试</button></div>' +
      '</div>' +
    '</div>';
  var retry = S.slot.querySelector('[data-retry]');
  if (retry) {
    retry.addEventListener('click', function () {
      /* force：上一笔请求可能还挂着（S.busy 仍为 true），重试必须能重新发起 */
      start(null, true);
    });
  }
}

/* 发真请求。成功 → 落摘要 → 进战斗承载（#/battle?replay=ID），历史用 replace 覆盖 #/quick，
   这样在战斗屏按后退不会又触发一场匹配。

   2026-11-23（匹配页卡死修复）——三条兜底，缺一条就可能永久停在「正在匹配对手」：
     ① S.attempt 代次：重试/重新发起后，旧请求的迟到响应一律作废（不再跳转、不再覆盖界面）；
     ② .then 里 try/catch：摘要/落摘要/路由任一步抛错 → 落「匹配成功但进入战斗失败」+ 重试按钮；
        此前 S.busy 已置 false 却既不 paint 也不跳转，界面就永远停在匹配中；
     ③ api() 的 30s 超时（core.js）→ r.error.code='timeout' → 明确的失败文案。 */
function start(seed, force) {
  if (S.busy && !force) {
    /* 已经有一笔在飞：不要再发一笔，但也不能留白屏 —— 重画匹配态即可
       （计时器每 tick 都会重新查 DOM，所以重画后计数与 8s 提示照常继续） */
    paint();
    return;
  }
  S.busy = true;
  S.err = null;
  S.t0 = Date.now();
  var attempt = ++S.attempt;
  paint();
  var tick = setInterval(function () {
    if (attempt !== S.attempt) { clearInterval(tick); return; }   /* 已被"重试"取代：自毁 */
    if (!S.slot) { clearInterval(tick); return; }                 /* 已离开页面 */
    var sec = (Date.now() - S.t0) / 1000;
    var msEl = S.slot.querySelector('[data-ms]');
    if (msEl) msEl.textContent = sec.toFixed(1) + 's';
    if (sec * 1000 >= SLOW_HINT_MS) {
      var slowEl = S.slot.querySelector('[data-slow]');
      if (slowEl && slowEl.hasAttribute('hidden')) slowEl.removeAttribute('hidden');
      var slowMsEl = S.slot.querySelector('[data-slow-ms]');
      if (slowMsEl) slowMsEl.textContent = sec.toFixed(1);
    }
  }, 120);
  var stopTick = function () { clearInterval(tick); };

  var body = {};
  if (seed) body.seed = seed;                  /* seed 只用于复现同一场（截图/复盘），不影响随机性 */

  DL.post('/api/v1/quick/run', body, { silent: true }).then(function (r) {
    stopTick();
    /* 迟到响应：已经被"重试"取代的那一代，直接丢弃（对局已在服务端结算，界面不再跟着它跳） */
    if (attempt !== S.attempt) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[quick] 丢弃迟到响应（已被重试取代）', attempt);
      return;
    }
    S.busy = false;
    try {
      if (!r.ok) {
        var code = r.error && r.error.code;
        S.err = code === 'timeout'
          ? '匹配超时（30 秒没有回应），请重试'
          : (code === 'network' ? '连不上服务器，请重试' : '没有匹配到对手');
        paint();
        return;
      }
      var d = r.data || {};
      if (!d.replayId && !d.battleId) {
        S.err = '这一场没有开成';
        paint();
        return;
      }
      BattleEmbed.store.save(summaryOf(d));
      /* 战绩/积分已经变了：主界面与配置摘要的缓存立即作废（任务 C 的一致性要求） */
      DL.invalidate(['me', 'configs']);
      DL.Router.go('battle?replay=' + encodeURIComponent(d.replayId || d.battleId) + '&mode=quick', true);
    } catch (e) {
      /* 兜底：任何一步抛错都不允许把页面留在匹配中（这就是本 bug 的现场） */
      S.busy = false;
      S.err = '匹配成功但进入战斗失败';
      try { console.error('[quick] 进入战斗失败:', e); } catch (e2) { }
      paint();
    }
  }).catch(function (e) {
    /* 理论上 api() 永不 reject（网络/超时都折成 {ok:false}）；这里只兜"promise 本身炸了"的极端情况 */
    stopTick();
    if (attempt !== S.attempt) return;
    S.busy = false;
    S.err = '匹配失败（客户端异常），请重试';
    try { console.error('[quick] 匹配请求异常:', e); } catch (e2) { }
    paint();
  });
}

/* 结算屏「再打一场」直接复用这条链路（同一个请求、同一个承载）。
   已经在发起页 → 直接再发一次；在别的页 → 换页，由 mount() 起一局（不重复请求）。 */
function rerun() {
  S.started = false;
  S.err = null;
  var cur = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  if (cur === 'quick') { start(); return; }
  DL.Router.go('quick', true);
}

window.Quick = { mount: mount, unmount: unmount, rerun: rerun, summaryOf: summaryOf };
return window.Quick;
})();
