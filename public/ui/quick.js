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

/* SLOW_HINT_MS：匹配超过这个时长就露出「仍在匹配…（已 Xs）」。
   NOTE_MS：2.5s 就补一句"服务端正在跑这一场"——用户最先炸的是"点了没反应"，
   2.5 秒内必须有"确实在干活"的解释（2026-11-23 真实浏览器复现结论，见下）。
   LATE_MS：15s 之后文案再升一档（这一档才是"真的偏慢"）。

   为什么（2026-11-23 复现结论，headless Edge + CDP 真实点击实测）：
     前端这条链路本身**不卡**（点击 → 进战斗 100~300ms，全程无异常、无长任务、
     Runtime.evaluate 从不超时、DOM 一直可读）。真正让用户"卡在匹配对手页面"的只有一种情况：
     **服务端 quick/run 很慢**。服务端日志实测两种耗时：
       · 热池（对手池判定缓存命中）：46~170ms（日志 poolCache:{hits:400,misses:1}）
       · 冷池（进程刚起 / 缓存 30 分钟过期 / 并发排队）：2985ms、10563ms
         （日志 poolCache:{hits:0,misses:399}，代码注释实测 10.9~14.6s）
     也就是说：**空闲一段时间后点第一场，就是 10 秒上下的纯等待**。
     而这 10 秒里，旧界面只有一行从 0.0s 开始跳的计时——没有任何解释，用户读到的就是"卡死"。
     更糟的是 8 秒时露出的「重试」会**放弃这一笔**再发一笔：服务端对同一 seed 并不幂等
     （实测同 seed 连发两次 → 两个不同 battleId、两次都结算、积分各变一次），
     于是"重试"既救不回等待，又白打一场（积分/掉落已经落账，用户没看见）。
   所以这一版的三件事：
     ① 立刻解释（2.5s / 8s / 15s 三级文案），让等待可读；
     ② 在飞的「重试」只**排队**，绝不放弃当前这一笔（当前这笔成功就直接进战斗）；
     ③ 30s 超时不再直接判失败：先去 /me/records 找回**已经结算完的这一场**并进它的回放
        （超时 ≠ 没开成；这样既不丢积分也不重复打）。 */
var NOTE_MS = 2500;
var SLOW_HINT_MS = 8000;
var LATE_MS = 15000;

var S = { host: null, slot: null, busy: false, started: false, err: null, attempt: 0, t0: 0,
  retryQueued: false, recovering: false };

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
  S.retryQueued = false; S.recovering = false;
}

/* 在飞的「重试」只排队，不另发一笔：当前这笔成功就直接进战斗，
   失败（含超时）时由 finishFail() 自动再发。这样"重试"不会把一场已经结算的对局丢掉。 */
function queueRetry() {
  if (S.recovering) return;                 /* 正在核对超时的那一场：这时再发一笔就是重复对局 */
  if (!S.busy) { start(null, true); return; }
  S.retryQueued = true;
  paint();
}

function paint() {
  if (!S.slot) return;
  if (S.recovering && !S.err) {
    /* 30s 超时后的"核对"态：这一笔可能已经结算完了，先去战绩里找，绝不提示重试 */
    S.slot.innerHTML =
      '<div class="quick-state">' +
        '<div class="qs-title">正在确认结果</div>' +
        '<div class="qs-bar"><i></i></div>' +
        '<div class="qs-sub">30 秒没有收到回包，正在核对这一场是否已经开成…</div>' +
      '</div>';
    return;
  }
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
    S.slot.querySelector('[data-retry]').addEventListener('click', function () { S.err = null; S.retryQueued = false; start(null, true); });
    S.slot.querySelector('[data-hub]').addEventListener('click', function () { DL.Router.go('hub'); });
    return;
  }
  S.slot.innerHTML =
    '<div class="quick-state">' +
      '<div class="qs-title">正在匹配对手</div>' +
      '<div class="qs-bar"><i></i></div>' +
      '<div class="qs-sub" data-ms></div>' +
      /* 2.5s：先给"确实在干活"的解释（服务端一次 quick/run 要跑完一整场并结算） */
      '<div class="qs-sub" data-note hidden>服务端正在结算这一场，结果出来会直接进战斗</div>' +
      /* 8s：仍未回 → 说明偏慢，并明确"重试不会多发一场" */
      '<div class="qs-slow" data-slow hidden>' +
        '<div class="qs-sub">仍在匹配…（已 <b data-slow-ms>8.0</b>s）· 首次匹配 / 服务端刚空闲过会更慢（约 10 秒）</div>' +
        '<div class="qs-acts">' +
          '<button class="btn ghost sm" data-retry' + (S.retryQueued ? ' disabled' : '') + '>' +
            (S.retryQueued ? '已排队重试…' : '还没好就重试') +
          '</button>' +
          '<button class="btn ghost sm" data-hub2>回主界面</button>' +
        '</div>' +
        (S.retryQueued
          ? '<div class="qs-sub" data-queued>已排队：这一笔返回后若失败会自动重试（不会重复打一场）</div>'
          : '') +
      '</div>' +
      /* 15s：再升一档，避免"到底有没有在跑"的怀疑 */
      '<div class="qs-sub" data-late hidden style="color:#ffcf8e">等待偏慢（已 <b data-late-ms>15.0</b>s）：这一笔仍在进行，最长 30 秒会给明确结果</div>' +
    '</div>';
  var retry = S.slot.querySelector('[data-retry]');
  if (retry) retry.addEventListener('click', queueRetry);
  var hub2 = S.slot.querySelector('[data-hub2]');
  if (hub2) hub2.addEventListener('click', function () { DL.Router.go('hub'); });
}

/* 失败收口：排队过重试就自动再来一笔（只在**这一笔真的结束**之后才发） */
function finishFail(msg) {
  S.err = msg;
  S.recovering = false;
  if (S.retryQueued) {
    S.retryQueued = false;
    try { console.warn('[quick] 上一笔失败 → 按排队重试再来一笔：' + msg); } catch (e) { }
    start(null, true);
    return;
  }
  paint();
}

/* 超时找回（2026-11-23）：quick/run 超时 **不等于** 这一场没开成——
   服务端可能已经把对局跑完并结算了，只是响应没赶上客户端的 30s。
   这时如果直接给"失败 + 重试"，用户会丢一场（积分/掉落已落账、战斗没看到），
   点重试还会再打一场（服务端对同 seed 不幂等）。所以先按 /me/records 把这一场找回来：
   最近一条 quick 记录、且落账时间不早于本次请求开始（-3s 容差）→ 直接进它的回放。 */
function pickSettledRecord(recR, t0) {
  if (!recR || !recR.ok) return null;
  var list = (recR.data && recR.data.records) || [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (!it || !it.battleId) continue;
    if (it.mode !== 'quick') continue;
    if (it.mySide && it.mySide !== 'p1') continue;         /* 快速对战里请求者恒为 p1 */
    if (typeof it.at === 'number' && it.at < t0 - 3000) continue;  /* 这一笔之前的老局不算 */
    return it;
  }
  return null;
}
function summaryOfRecovered(rec) {
  var result = rec.result === 'win' || rec.result === 'loss' || rec.result === 'draw' ? rec.result : null;
  return {
    source: 'quick',
    replayId: rec.battleId, battleId: rec.battleId,
    result: result || undefined,
    winner: rec.result === 'win' ? 'p1' : (rec.result === 'loss' ? 'p2' : 'draw'),
    mySide: 'p1',
    ticks: rec.ticks, frames: rec.ticks,
    /* 积分：只剩战绩里的 delta（before/after 让结算屏用战绩补，界面显示 — 而不是假数字） */
    self: { nickname: '', publicId: '', tier: '', pointsBefore: null, pointsAfter: null,
            delta: typeof rec.pointsDelta === 'number' ? rec.pointsDelta : null },
    opponent: { nickname: rec.opponentNickname || rec.opponentPublicId || '',
                publicId: rec.opponentPublicId || '', tier: rec.tierAfter || '' },
    drops: [],                       /* 已发放的掉落拿不回来，宁可空着也不编 */
    recovered: true, recoveredAt: Date.now()
  };
}
function recoverSettled(attempt, t0) {
  S.recovering = true;                 /* 核对期间保持 busy + 专门的界面：不允许再发一笔 */
  S.busy = true;
  paint();
  DL.get('/api/v1/me/records?limit=5&since=0', { silent: true, timeoutMs: 8000 }).then(function (recR) {
    if (attempt !== S.attempt) return;
    var rec = pickSettledRecord(recR, t0);
    if (!rec) {
      /* 没找到 → 这一场确实没开成：给明确的失败 + 重试 */
      S.busy = false;
      finishFail('匹配超时（30 秒没有回应），本场未开成，请重试');
      return;
    }
    try {
      S.busy = false;
      S.recovering = false;
      BattleEmbed.store.save(summaryOfRecovered(rec));
      DL.invalidate(['me', 'configs']);
      DL.toast('这一场其实已经开成，正在进入战斗', 'ok');
      DL.Router.go('battle?replay=' + encodeURIComponent(rec.battleId) + '&mode=quick', true);
    } catch (e) {
      try { console.error('[quick] 找回对局后进入战斗失败:', e); } catch (e2) { }
      S.busy = false;
      finishFail('这一场已经开成，但进入战斗失败（' + rec.battleId + '）');
    }
  }).catch(function (e) {
    if (attempt !== S.attempt) return;
    try { console.warn('[quick] 超时找回失败:', e); } catch (e2) { }
    S.busy = false;
    finishFail('匹配超时（30 秒没有回应），本场未开成，请重试');
  });
}

/* 发真请求。成功 → 落摘要 → 进战斗承载（#/battle?replay=ID），历史用 replace 覆盖 #/quick，
   这样在战斗屏按后退不会又触发一场匹配。

   2026-11-23（匹配页卡死修复，第二轮）——这几条兜底缺一条就可能停在「正在匹配对手」：
     ① S.attempt 代次：重试/重新发起后，旧请求的迟到响应一律作废（不再跳转、不再覆盖界面）；
     ② .then 里 try/catch：摘要/落摘要/路由任一步抛错 → 落「匹配成功但进入战斗失败」+ 重试按钮；
     ③ api() 的 30s 超时（core.js）→ error.code='timeout' → 先**找回**已结算的这一场，再决定是否失败；
     ④ 发请求本身同步抛错（fetch/localStorage/JSON 之类的极端情况）也要落错误态：
        否则 S.busy 永远为 true、界面停在匹配中且**没有任何请求在飞**——那才是真"卡死"。 */
function start(seed, force) {
  if (S.busy && !force) {
    /* 已经有一笔在飞：不要再发一笔，但也不能留白屏 —— 重画匹配态即可
       （计时器每 tick 都会重新查 DOM，所以重画后计数与 8s 提示照常继续） */
    paint();
    return;
  }
  S.busy = true;
  S.err = null;
  S.retryQueued = false;
  S.recovering = false;
  S.t0 = Date.now();
  var attempt = ++S.attempt;
  paint();
  var tick = setInterval(function () {
    if (attempt !== S.attempt) { clearInterval(tick); return; }   /* 已被"重试"取代：自毁 */
    if (!S.slot) { clearInterval(tick); return; }                 /* 已离开页面 */
    var sec = (Date.now() - S.t0) / 1000;
    var msEl = S.slot.querySelector('[data-ms]');
    if (msEl) msEl.textContent = sec.toFixed(1) + 's';
    if (sec * 1000 >= NOTE_MS) {
      var noteEl = S.slot.querySelector('[data-note]');
      if (noteEl && noteEl.hasAttribute('hidden')) noteEl.removeAttribute('hidden');
    }
    if (sec * 1000 >= SLOW_HINT_MS) {
      var slowEl = S.slot.querySelector('[data-slow]');
      if (slowEl && slowEl.hasAttribute('hidden')) slowEl.removeAttribute('hidden');
      var slowMsEl = S.slot.querySelector('[data-slow-ms]');
      if (slowMsEl) slowMsEl.textContent = sec.toFixed(1);
    }
    if (sec * 1000 >= LATE_MS) {
      var lateEl = S.slot.querySelector('[data-late]');
      if (lateEl && lateEl.hasAttribute('hidden')) lateEl.removeAttribute('hidden');
      var lateMsEl = S.slot.querySelector('[data-late-ms]');
      if (lateMsEl) lateMsEl.textContent = sec.toFixed(1);
    }
  }, 120);
  var stopTick = function () { clearInterval(tick); };

  var body = {};
  if (seed) body.seed = seed;                  /* seed 只用于复现同一场（截图/复盘），不影响随机性 */

  var req;
  try {
    req = DL.post('/api/v1/quick/run', body, { silent: true });
  } catch (e) {
    /* 同步抛错：请求根本没发出去。绝不能让界面停在"匹配中"（此前 S.busy 会永远为 true） */
    stopTick();
    S.busy = false;
    try { console.error('[quick] 请求发不出去:', e); } catch (e2) { }
    finishFail('匹配请求没能发出（客户端异常），请重试');
    return;
  }

  req.then(function (r) {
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
        if (code === 'timeout') {
          /* 超时 ≠ 没开成：先找回已结算的这一场（找回失败才落失败态） */
          recoverSettled(attempt, S.t0);
          return;
        }
        finishFail(code === 'network' ? '连不上服务器，请重试' : '没有匹配到对手');
        return;
      }
      var d = r.data || {};
      if (!d.replayId && !d.battleId) {
        finishFail('这一场没有开成');
        return;
      }
      BattleEmbed.store.save(summaryOf(d));
      /* 战绩/积分已经变了：主界面与配置摘要的缓存立即作废（任务 C 的一致性要求） */
      DL.invalidate(['me', 'configs']);
      DL.Router.go('battle?replay=' + encodeURIComponent(d.replayId || d.battleId) + '&mode=quick', true);
    } catch (e) {
      /* 兜底：任何一步抛错都不允许把页面留在匹配中 */
      S.busy = false;
      try { console.error('[quick] 进入战斗失败:', e); } catch (e2) { }
      finishFail('匹配成功但进入战斗失败');
    }
  }).catch(function (e) {
    /* 理论上 api() 永不 reject（网络/超时都折成 {ok:false}）；这里只兜"promise 本身炸了"的极端情况 */
    stopTick();
    if (attempt !== S.attempt) return;
    S.busy = false;
    try { console.error('[quick] 匹配请求异常:', e); } catch (e2) { }
    finishFail('匹配失败（客户端异常），请重试');
  });
}

/* 结算屏「再打一场」直接复用这条链路（同一个请求、同一个承载）。
   已经在发起页 → 直接再发一次；在别的页 → 换页，由 mount() 起一局（不重复请求）。 */
function rerun() {
  S.started = false;
  S.err = null;
  S.recovering = false;
  var cur = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  if (cur === 'quick') { start(); return; }
  DL.Router.go('quick', true);
}

window.Quick = { mount: mount, unmount: unmount, rerun: rerun, summaryOf: summaryOf };
return window.Quick;
})();
