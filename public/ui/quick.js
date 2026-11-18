/* =====================================================================
   quick.js —— 快速对战（#/quick）：主界面「快速对战」按钮的落地页
   ---------------------------------------------------------------------
   一屏一件事：进来只有「正在匹配」一个状态，成功立刻进战斗承载（#/battle），
   失败才露出重试。没有确认弹窗、没有参数面板、没有教程。

   真实接口（2026-11-15 逐字段 curl 核对，一次 141ms 左右）：
     POST /api/v1/quick/run   body {seed?}
       → { battleId, seed, winner:'p1'|'p2'|'draw', ticks, window, opponentWeight,
           recoveryHours, zeroSum, duplicate,
           self:     { playerId, pointsBefore, pointsAfter, delta, winProbability },
           opponent: { playerId, publicId, nickname, tier, isBot,
                       pointsBefore, pointsAfter, delta },
           replayId,                                  // = battleId
           assembly: { p1:{role,rolePlugins:{...}skills}, p2:{...} },   // 双方外观装配
           drops:    [{ uid, kind:'package', packageKind, name, quality, qualityPercent }],
           frames:   [{ tick, diff:{ players:{p1,p2:{fromX,toX,hp,mp,sp,atk,def,...}},
                                    bases, bullets, damages[], bulletHits[], verdict, aiTrace[] } }] }
       注意：`self` **没有** nickname/tier（只有 playerId），本人昵称要另取 GET /api/v1/me；
             胜者是绝对口径（p1/p2），请求者恒为 p1（与本文件 mySide 一致）。
             `delta` 会被 clamp(R+Δ, 0, cap) 压到 0：新号 0 分输了就是 0 → 界面照实显示 0。
     GET  /api/v1/replay/:id   → 同一批帧（参与者鉴权，battle.html 里带同一 token 取）
   ===================================================================== */
'use strict';

var Quick = (function () {

var S = { host: null, busy: false, started: false, err: null, attempt: 0 };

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
      nickname: '',                       /* 由结算页用 GET /me 补（quick/run 不返回本人昵称） */
      tier: '',                           /* 同上：progress.tier */
      pointsBefore: d.self.pointsBefore,
      pointsAfter: d.self.pointsAfter,
      delta: d.self.delta,
      winProbability: d.self.winProbability
    } : null,
    opponent: d.opponent ? {
      nickname: d.opponent.nickname || '',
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
      '<span class="cap">INSTANT MATCH</span>' +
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
  } else if (!S.busy) {
    paint();                                  /* 回来后只重画，不重复请求 */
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
    S.slot.querySelector('[data-retry]').addEventListener('click', function () { S.err = null; start(); });
    S.slot.querySelector('[data-hub]').addEventListener('click', function () { DL.Router.go('hub'); });
    return;
  }
  S.slot.innerHTML =
    '<div class="quick-state">' +
      '<div class="qs-cap cap">POST /api/v1/quick/run</div>' +
      '<div class="qs-title">正在匹配对手</div>' +
      '<div class="qs-bar"><i></i></div>' +
      '<div class="qs-sub" data-ms>真实对战 · 开局后进入观战</div>' +
    '</div>';
}

/* 发真请求。成功 → 落摘要 → 进战斗承载（#/battle?replay=ID），历史用 replace 覆盖 #/quick，
   这样在战斗屏按后退不会又触发一场匹配。 */
function start(seed) {
  if (S.busy) return;
  S.busy = true;
  S.err = null;
  paint();
  var t0 = Date.now();
  var msEl = S.slot ? S.slot.querySelector('[data-ms]') : null;
  var tick = setInterval(function () {
    if (!msEl || !msEl.parentNode) return;
    msEl.textContent = '真实对战 · 已等待 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's';
  }, 120);

  var body = {};
  if (seed) body.seed = seed;                  /* seed 只用于复现同一场（截图/复盘），不影响随机性 */

  DL.post('/api/v1/quick/run', body, { silent: true }).then(function (r) {
    clearInterval(tick);
    S.busy = false;
    S.attempt++;
    if (!r.ok) {
      S.err = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
      paint();
      return;
    }
    var d = r.data || {};
    if (!d.replayId && !d.battleId) {
      S.err = '返回里没有 replayId，无法进入战斗屏';
      paint();
      return;
    }
    BattleEmbed.store.save(summaryOf(d));
    /* 战绩/积分已经变了：主界面与配置摘要的缓存立即作废（任务 C 的一致性要求）。
       warehouse 也必须在这里作废：quick/run 的 drops[] 是**服务端真落库**的包，
       下一站（结算屏 → 主界面 → 仓库）读的必须是新数据，不能是开打前的旧 counts。 */
    DL.invalidate(['warehouse', 'me', 'configs']);
    DL.Router.go('battle?replay=' + encodeURIComponent(d.replayId || d.battleId) + '&mode=quick', true);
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
