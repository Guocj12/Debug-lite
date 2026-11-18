/* =====================================================================
   tournament.js —— 锦标赛 / 排位（#/tournament）
   ---------------------------------------------------------------------
   一屏一件事（2026-11-16 用户第 8 条口径：打完不要"结算晋升 / 再来一轮"）：
     · 打之前：段位 + 积分（一行小字）+ 本轮进度 + 「开始本轮」一个按钮
     · 打完之后：**只有结果**
         - 汇总一行：「本轮 X 胜 Y 平 Z 负 · 是否晋升：是/否（胜场 5 / 需超过 6）」
         - 10 行明细：场次 / 对手（昵称，没有就 publicId 后 6 位）/ 胜负 / 帧数
         - 底部**唯一**按钮「返回主菜单」→ #/hub
       晋升判定照样调 POST /api/v1/ranked/promote，但**自动调**（不是要用户点的交互），
       结果只用来写汇总里那一句。
     · 逐场播放（保留下来的口径）：一场接一场，1.2s 自动进下一场；
       「跳过全部」是场次条上常驻的小按钮（不是阻断弹窗）。

   真实接口（2026-11-15 curl 核对，含入参）：
     POST /api/v1/ranked/run  body {}            ← 只接受 seed/pool；**没有 rounds 入参**
        → { batchId, seed, tier, requested:10, matches, shortfall,
            wins, draws, losses, invalids, recoveryHours,
            promoted:false, tierAfter:'common', reward:'common',
            results:[{ match, opponentPublicId, winner:'p1'|'p2'|'draw', ticks,
                       battleId, duplicate, frames:[...] }] }
        ⚠ 一轮 = 服务端 rating-config 的 batchSize（固定 10 场），客户端指定 rounds 会被忽略；
          180ms~数秒（并发结算），所以必须有加载态。
        ⚠ results[] 里**没有**昵称、也没有单场积分变化：昵称查 GET /api/v1/dev/roster
          （{roster:[{nickname, publicId, playerId, role, rolePlugins, skills}]}），
          单场积分变化查 GET /api/v1/me/records（按 battleId join）。
        ⚠ 段位其实在 `run` 里就判完了（服务端 ledger.promoteAfterBatch + ranked.promoted 落库，
          D-122）：返回的 `promoted` / `tierAfter` 就是**本轮的真实结论**。
     POST /api/v1/ranked/promote  body {wins}    ← wins **必填**（非负整数 ≤10），缺了 → 400 bad_wins
        → { tier, promoted, reward, wins }
        （body.tier 若给且与档案不一致 → 403 forbidden；所以前端不传 tier）
        ⚠ 它是**纯函数**（不落库）：run 已经升过段位时，这里读到的是**晋升后**的段位，
          同样 7 胜会再判一次"晋升"。所以显示口径 —— 是否晋升以 run 的 promoted 为准，
          promote 的响应只用来显示"胜场 / 阈值"这半句（服务端原文）。
     GET  /api/v1/me → progress:{tier, peakTier, batchesPlayed, batchesPromoted}
                       rating:{points, peakPoints, games, wins, losses, draws}
     GET  /api/v1/me/records?limit=20 → records[]:{battleId, mode, result, pointsDelta,
                       ticks, opponentPublicId, tierBefore, tierAfter, ...}
     GET  /api/v1/data/rating-config → promoteWins:6 / batchSize:10 …
   ===================================================================== */
'use strict';

var Tournament = (function () {

var TIER_ORDER = ['common', 'rare', 'epic', 'legendary', 'mythic'];

var S = {
  host: null, me: null, batch: null, records: {}, names: {}, cfg: null,
  running: false, err: '', t0: 0, timer: 0,
  /* 晋升结论：自动调 /ranked/promote 拿回来（null = 还没回来/失败，失败原因在 settleErr） */
  promote: null, promoteBusy: false, settleErr: '',
  /* 逐场播放（用户口径 2026-11-16：10 场要一场接一场地播，不是一次性刷 10 条结果；
     2026-11-16 第 7 条追加：**不要**"下一场 / 跳过本轮"那种阻断弹窗，一场播完自动进下一场）
       on    正在播
       idx   当前场次下标（0..9）
       step  'play'（战斗承载里播）| 'result'（该场已出结果，场次条上闪 1.2s 后自动进下一场）
       done  已播完的场次
       auto  自动进入下一场的截止时间戳
       tick  倒计时刷新器
       last  最近一场的结果快照 {idx,row,frames,err}（只给场次条上的小结果条用）
       seen  该场回放真实帧数（battle:end 里带回来）→ 结果列表里的「帧数」列 */
  play: { on: false, idx: 0, step: 'idle', done: 0, auto: 0, tick: 0, last: null, seen: {} }
};

function el(tag, cls, html) { return DL.h(tag, cls, html); }
function tierCn(t) { return BattleEmbed.TIER_CN[t] || t || '—'; }
function resCn(r) { return r === 'win' ? '胜' : (r === 'loss' ? '负' : '平'); }
function promoteWins() { return S.cfg && DL.num(S.cfg.promoteWins, 0) ? S.cfg.promoteWins : null; }

/* 对手名（用户口径 2026-11-16）：有昵称用昵称；没有就 publicId 后 6 位 */
function nameFor(publicId) {
  var n = publicId ? S.names[publicId] : '';
  n = (n === undefined || n === null) ? '' : String(n).trim();
  if (n) return n;
  var id = String(publicId === undefined || publicId === null ? '' : publicId);
  return id ? id.slice(-6) : '对手';
}

/* --------------------------------------------------------------- 数据 */
function loadMe(force) {
  return DL.fetchMe({ force: !!force, silent: true }).then(function (r) {
    if (r.ok) S.me = r.data;
    else S.err = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
    return r;
  });
}

/* 晋升线/批次规模：GET /api/v1/data/rating-config（公开表）
   → {base, cap, scale, kBase, kMin, kMax, drawFactor, matchWindowStart, ..., promoteWins:6, batchSize:10}
   用它把「为什么没晋级」说清楚，而不是自己写死一个数字 */
function loadConfig() {
  return DL.get('/api/v1/data/rating-config', { silent: true }).then(function (r) {
    if (r.ok && r.data) S.cfg = r.data;
  });
}

/* 对手昵称：dev/roster 给 publicId → nickname（锦标赛的一轮里 9~10 个不同对手都在里面） */
function loadNames() {
  return DL.get('/api/v1/dev/roster', { silent: true }).then(function (r) {
    if (!r.ok || !r.data || !r.data.roster) return;
    r.data.roster.forEach(function (it) {
      if (it && it.publicId) S.names[it.publicId] = it.nickname || '';
    });
  });
}

function loadRecords() {
  return DL.get('/api/v1/me/records?limit=20', { silent: true }).then(function (r) {
    if (!r.ok) return;
    var map = {};
    (r.data.records || []).forEach(function (x) { if (x && x.battleId) map[x.battleId] = x; });
    S.records = map;
  });
}

/* --------------------------------------------------------- 开始一轮 */
function startRound() {
  if (S.running) return;
  S.running = true;
  S.err = '';
  S.promote = null;
  S.promoteBusy = false;
  S.settleErr = '';
  S.batch = null;
  render();

  var t0 = Date.now();
  S.t0 = t0;
  if (S.timer) clearInterval(S.timer);
  S.timer = setInterval(function () {
    var node = S.host && S.host.querySelector('[data-elapsed]');
    if (!node) return;
    node.textContent = ((Date.now() - t0) / 1000).toFixed(1) + 's';
  }, 100);

  DL.post('/api/v1/ranked/run', {}, { silent: true }).then(function (r) {
    if (S.timer) { clearInterval(S.timer); S.timer = 0; }
    S.running = false;
    if (!r.ok) {
      S.err = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
      render();
      return;
    }
    S.batch = r.data || { results: [] };
    /* 一轮打完后：单场积分变化只能从战绩拿（results[] 只有 winner/ticks/battleId） */
    DL.invalidate(['me', 'configs', 'warehouse']);
    /* 先开逐场播放再画页面：render() 会按 S.play.on 决定画"播放中"还是"结果面板"，
       顺序反了会在播放第一场时就把结果列表摆出来（播放层一收就露馅）。
       播放层是 body 上的固定层，页面在底下。 */
    beginPlayback();
    render();
    /* 晋升判定：自动发，不等用户点（只用来写结果汇总里的那一句） */
    autoPromote();
    Promise.all([loadRecords(), loadMe(true)]).then(function () {
      if (S.play.on) { detailRefresh(); return; }   /* 播放中：只补数据，不重画整页 */
      render();
    });
  });
}

/* =====================================================================
   逐场播放（用户口径：锦标赛 10 场连打也要播放动画，一场接着一场播）
   ---------------------------------------------------------------------
   为什么不"每场跳一次 #/battle 路由"：
     #/battle 的 unmount 会 BattleEmbed.close()，路由一跳锦标赛页就被拆掉、
     S.batch 也会被 mount() 重置 → 播到第 2 场就丢了本轮结果。
   所以这里**不跳页**：锦标赛页保持挂载，直接用 BattleEmbed.open() 逐场开承载，
   在 body 上叠一层播放 UI（只一条场次条），播完再收层回到结果面板。
   ---------------------------------------------------------------------
   2026-11-16 第 7 条：连播中间**不许再有阻断层**。
     · 单场播完 → 结果压到场次条里（小色块 + 胜/负/平 + 累计），底边细线走完
       1.2s 就自动开下一场；播放层整体 pointer-events:none，只场次条可点。
     · 「跳过全部」是场次条上常驻的小按钮（不是弹窗），想跳才点。
     · 10 场播完 → 收层、回到页面本体：汇总一行 + 10 行结果 + 「返回主菜单」。
   ===================================================================== */
var AUTO_NEXT_MS = 1200;          /* 单场结果在场次条上停留多久 → 自动进下一场（与 CSS 同名动画同值） */

var P = { root: null, bar: null };   /* 播放层 DOM（只在播放期间存在） */

function rows() { return (S.batch && S.batch.results) || []; }
function myNick() { return (S.me && S.me.nickname) || '你'; }
function resultOf(row) {
  var rec = S.records[row.battleId] || null;
  if (rec && rec.result) return rec.result;
  if (row.winner === 'draw') return 'draw';
  if (row.winner === 'p2') return 'loss';
  if (row.winner === 'p1') return 'win';
  return 'draw';
}

function ensureLayer() {
  if (P.root && P.root.parentNode) return;
  P.root = el('div', 'tp-play');
  P.root.innerHTML = '<div class="tpp-bar"></div>';
  /* 挂在 body：z-index 高于 .be(70)，低于 .modal(80) 的语义区 → 播放层压住 iframe */
  document.body.appendChild(P.root);
  P.bar = P.root.querySelector('.tpp-bar');
}

function dropLayer() {
  stopCountdown();
  if (P.root && P.root.parentNode) P.root.parentNode.removeChild(P.root);
  P.root = null; P.bar = null;
}

function stopCountdown() {
  if (S.play.tick) { clearInterval(S.play.tick); S.play.tick = 0; }
}

function beginPlayback() {
  var list = rows();
  if (!list.length) return;
  S.play = { on: true, idx: 0, step: 'play', done: 0, auto: 0, tick: 0, last: null, seen: {} };
  ensureLayer();
  playMatch(0);
}

/* 单场：进战斗承载播这一场（回放 = ranked/run 返回的 battleId） */
function playMatch(i) {
  var list = rows();
  if (!S.play.on) return;
  if (i >= list.length) { finishPlayback(); return; }
  var row = list[i] || {};
  S.play.idx = i;
  S.play.step = 'play';
  S.play.auto = 0;
  S.play.last = null;               /* 上一场的小结果条随下一场开始消失 */
  stopCountdown();
  ensureLayer();
  drawBar();
  BattleEmbed.open({
    replayId: row.battleId,
    mode: 'ranked',
    p1: myNick(),
    p2: row.opponentPublicId ? nameFor(row.opponentPublicId) : '',
    onEnd: function (d) { onMatchEnd(i, row, d); },
    onError: function (d) {
      /* 单场回放拿不到（401/404）：该场按"已播"记账，继续下一场，不中断整轮 */
      onMatchEnd(i, row, { frames: 0, error: (d && (d.code || d.message)) || 'replay' });
    },
    onExit: function () { stopPlayback('exit'); }
  });
}

/* 单场结束：只在场次条上闪结果，不弹任何居中卡片/遮罩（非阻断） */
function onMatchEnd(i, row, d) {
  if (!S.play.on || S.play.idx !== i) return;
  S.play.step = 'result';
  S.play.done = Math.max(S.play.done, i + 1);
  S.play.seen[row.battleId] = (d && d.frames) || 0;
  S.play.last = {
    idx: i, row: row,
    frames: DL.num(d && d.frames, 0),
    err: (d && d.error) || ''
  };
  drawBar();
  startNextTimer(i);
}

/* 1.2s 后自动进下一场；倒计时只刷新场次条上那行小字（不打断战斗屏） */
function startNextTimer(i) {
  stopCountdown();
  var total = rows().length;
  var more = i + 1 < total;
  S.play.auto = Date.now() + AUTO_NEXT_MS;
  S.play.tick = setInterval(function () {
    if (!S.play.on || S.play.idx !== i) { stopCountdown(); return; }
    var left = S.play.auto - Date.now();
    var node = P.bar && P.bar.querySelector('[data-cd]');
    if (node) {
      node.textContent = more
        ? ('第 ' + Math.min(total, i + 2) + ' 场 ' + Math.max(0, left / 1000).toFixed(1) + 's')
        : ('汇总 ' + Math.max(0, left / 1000).toFixed(1) + 's');
    }
    if (left <= 0) { stopCountdown(); advance(); }
  }, 100);
}

function advance() {
  if (!S.play.on) return;
  var next = S.play.idx + 1;
  if (next >= rows().length) { finishPlayback(); return; }
  playMatch(next);
}

/* 跳过全部：收掉承载与播放层，直接把结果面板（汇总 + 10 行）摆出来（常驻小按钮，不是弹窗） */
function skipAll() {
  stopPlayback('skip-all');
}

function stopPlayback(reason) {
  if (!S.play.on) return;
  S.play.on = false;
  S.play.step = 'idle';
  S.play.last = null;
  stopCountdown();
  try { BattleEmbed.close(); } catch (e) { }
  dropLayer();
  /* 退出/跳过全部/播完 → 回结果面板（此时 S.promote 通常已经回来了） */
  render();
  if (reason === 'skip-all') DL.toast('已跳过播放，直接看本轮结果', 'warn');
  if (reason === 'exit') DL.toast('已退出逐场播放', 'warn');
}

function finishPlayback() {
  stopPlayback('done');
}

/* --------------------------------------------------------- 播放层绘制 */
function tallyUpTo(i) {
  var list = rows();
  var w = 0, dr = 0, l = 0;
  for (var k = 0; k <= i && k < list.length; k++) {
    var rr = resultOf(list[k]);
    if (rr === 'win') w++; else if (rr === 'draw') dr++; else l++;
  }
  return { w: w, d: dr, l: l };
}

function drawBar() {
  if (!S.play.on || !P.bar) return;
  var list = rows();
  var i = S.play.idx, total = list.length;
  var row = list[i] || {};
  var dots = '';
  for (var k = 0; k < total; k++) {
    dots += '<i class="' + (k < S.play.done ? 'done' : (k === i ? 'cur' : '')) + '"></i>';
  }
  /* 单场结果条：非阻断，只在场次条里；data-for 标记它属于哪一场 */
  var chip = '';
  var last = S.play.last;
  if (S.play.step === 'result' && last && last.idx === i) {
    var res = resultOf(last.row);
    var t = tallyUpTo(i);
    chip =
      '<span class="tpp-res ' + res + '" data-for="' + i + '">' + resCn(res) +
        (last.err ? '（回放缺失）' : '') + '</span>' +
      '<span class="tpp-tally2">累计 <b class="w">' + t.w + '</b>胜 <b class="d">' + t.d +
        '</b>平 <b class="l">' + t.l + '</b>负</span>' +
      '<span class="tpp-cd" data-cd>第 ' + Math.min(total, i + 2) + ' 场 1.2s</span>';
  }
  P.bar.innerHTML =
    '<span class="tpp-idx">第 <b data-idx>' + (i + 1) + '</b> <span class="cap">/ ' + total + ' 场</span></span>' +
    '<span class="tpp-dots">' + dots + '</span>' +
    '<span class="tpp-vs">对手 <b>' + DL.esc(row.opponentPublicId ? nameFor(row.opponentPublicId) : '对手') + '</b></span>' +
    chip +
    '<span class="spacer"></span>' +
    '<button class="btn ghost sm" data-skipall>跳过全部</button>';
  var sa = P.bar.querySelector('[data-skipall]');
  if (sa) sa.addEventListener('click', skipAll);
}

/* 播放中补到战绩数据后：只刷新场次条（不重画整页、不打断播放） */
function detailRefresh() {
  if (!S.play.on) return;
  drawBar();
}

/* ----------------------------------------------------------- 晋升 */
/* 自动判定（用户口径：晋升不再是"要用户点的按钮"）：
   一轮打完后立刻 POST /ranked/promote {wins}，结果只写进汇总那一句。
   wins 必填（非负整数 ≤10）→ 直接用本轮服务端给的胜场数。 */
function autoPromote() {
  if (!S.batch || S.promoteBusy) return;
  S.promoteBusy = true;
  S.promote = null;
  S.settleErr = '';
  DL.post('/api/v1/ranked/promote', { wins: DL.num(S.batch.wins, 0) }, { silent: true }).then(function (r) {
    S.promoteBusy = false;
    if (!r.ok) {
      S.settleErr = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
    } else {
      S.promote = r.data || {};
      DL.invalidate(['me', 'configs', 'warehouse']);
      loadMe(true);
    }
    if (!S.play.on) render();       /* 播放中就不重画整页（只补数据） */
  });
}

/* 本轮结论（显示口径）：是否晋升以 run 的 promoted 为准（服务端在批次里就判完并落库），
   /ranked/promote 的响应用来显示"胜场 X / 需超过 N"这半句服务端原文。
   run 已经升过段位时 promote 会拿新段位再判一次 → 不能再当"晋升"用，否则会多显示一级。 */
function verdict() {
  var b = S.batch || {};
  var p = S.promote || null;
  var byBatch = b.promoted === true;
  var byApi = p ? (p.promoted === true) : false;
  var promoted = p ? (byBatch || byApi) : byBatch;
  var tierAfter = byBatch
    ? (b.tierAfter || (p && p.tier) || '')
    : (byApi ? ((p && p.tier) || '') : (b.tierAfter || ''));
  return {
    wins: p ? DL.num(p.wins, DL.num(b.wins, 0)) : DL.num(b.wins, 0),
    need: promoteWins(),
    promoted: promoted,
    tierAfter: tierAfter,
    pending: !p && !S.settleErr,
    err: S.settleErr
  };
}

/* ------------------------------------------------------------- 渲染 */
function segs(done, total) {
  var out = '';
  for (var i = 0; i < total; i++) out += '<i class="' + (i < done ? 'on' : '') + '"></i>';
  return out;
}

/* 结果列表一行：场次 / 对手 / 胜负 / 帧数（帧数只有真正播过那一场才知道，没播过写 —） */
function resultRow(row, i) {
  var res = resultOf(row);
  var frames = DL.num(S.play.seen && S.play.seen[row.battleId], 0);
  var idx = DL.num(row.match, i + 1);
  return '<div class="tr-row ' + res + '"' +
      (row.battleId ? ' data-replay="' + DL.esc(row.battleId) + '" title="点击看这一场回放"' : '') + '>' +
      '<span class="tr-i">#' + (idx < 10 ? '0' : '') + idx + '</span>' +
      '<span class="tr-n">' + DL.esc(nameFor(row.opponentPublicId)) + '</span>' +
      '<span class="tr-r">' + resCn(res) + '</span>' +
      '<span class="tr-f cap">' + (frames > 0 ? frames + ' 帧' : '—') + '</span>' +
    '</div>';
}

/* 汇总一行（用户指定的那句）：「本轮 X 胜 Y 平 Z 负 · 是否晋升：是/否（胜场 5 / 需超过 6）」 */
function summaryLine() {
  var b = S.batch || {};
  var v = verdict();
  var tail;
  if (v.pending) {
    tail = '是否晋升：判定中 …';
  } else {
    /* 服务端判定是 wins > promoteWins（server/store/ledger.js promoteAfterBatch），
       所以这里写"需超过 6"：写成"需 6"会出现"6 胜却没晋升"的自相矛盾 */
    tail = '是否晋升：' + (v.promoted ? '是' : '否') +
      '（胜场 ' + v.wins + (v.need ? ' / 需超过 ' + v.need : '') + '）' +
      (v.promoted && v.tierAfter ? ' → ' + tierCn(v.tierAfter) : '');
  }
  return '<span class="tr-t">本轮 ' + DL.num(b.wins, 0) + ' 胜 ' +
      DL.num(b.draws, 0) + ' 平 ' + DL.num(b.losses, 0) + ' 负</span>' +
    '<span class="tr-sep">·</span>' +
    '<span class="tr-v ' + (v.promoted ? 'up' : 'flat') + '">' + DL.esc(tail) + '</span>';
}

/* 打完之后的页面本体：只有「汇总一行 + 10 行结果」（没有结算/再来一轮操作区） */
function donePanel(tier, points, total) {
  var b = S.batch || {};
  var list = b.results || [];
  var tierIdx = TIER_ORDER.indexOf(tier);
  var v = verdict();
  var html = '<div class="panel tour-result">' +
      '<div class="tr-line">' +
        '<span class="cap">段位</span>' +
        '<b class="tp-tier">' + DL.esc(tierCn(tier)) + '</b>' +
        (tierIdx >= 0 ? '<span class="cap">' + DL.esc(String(tier).toUpperCase()) +
          ' · ' + (tierIdx + 1) + '/' + TIER_ORDER.length + '</span>' : '') +
        '<span class="spacer"></span>' +
        '<span class="cap">积分</span><b class="tp-pts">' + points + '</b>' +
      '</div>' +
      '<div class="tr-sum">' + summaryLine() + '</div>' +
      '<div class="tr-list">' +
        '<div class="tr-head"><span>场次</span><span>对手</span><span>结果</span><span>帧数</span></div>' +
        list.map(resultRow).join('') +
      '</div>' +
      (b && DL.num(b.shortfall, 0) > 0
        ? '<div class="tp-note cap">对手不足 ' + b.shortfall + ' 场（本轮只打了 ' +
          list.length + ' / ' + total + ' 场，缺场不结段位）</div>' : '') +
      '<div class="tp-note cap">排位只判晋升 · 积分由快速对战累计（服务端 D-133）</div>' +
      (S.err ? '<div class="tp-err">' + DL.esc(S.err) + '</div>' : '') +
      (v.err ? '<div class="tp-err">晋升判定失败：' + DL.esc(v.err) + '</div>' : '') +
    '</div>' +
    '<div class="tour-foot"><button class="btn primary lg" data-home>返回主菜单</button></div>';
  return html;
}

/* 打之前 / 服务端结算中 / 逐场播放中：段位 + 积分 + 进度 + 一个动作 */
function livePanel(tier, points, tierIdx, done, total) {
  var b = S.batch;
  return '<div class="panel tour-panel">' +
      '<div class="tp-line">' +
        '<span class="cap">段位</span>' +
        '<b class="tp-tier">' + DL.esc(tierCn(tier)) + '</b>' +
        (tierIdx >= 0 ? '<span class="cap">' + DL.esc(String(tier).toUpperCase()) +
          ' · ' + (tierIdx + 1) + '/' + TIER_ORDER.length + '</span>' : '') +
        '<span class="spacer"></span>' +
        '<span class="cap">积分</span><b class="tp-pts">' + points + '</b>' +
      '</div>' +

      '<div class="tp-prog">' +
        '<div class="tp-bar">' + (S.running ? '<i class="on run"></i>' : segs(done, total)) + '</div>' +
        '<div class="tp-progline">' +
          '<span class="cap">本轮进度</span>' +
          '<b>' + done + ' / ' + total + '</b>' +
          (promoteWins() ? '<span class="cap">晋升线 ' + promoteWins() + ' 胜</span>' : '') +
          (b && (b.shortfall > 0) ? '<span class="cap warn">对手不足 ' + b.shortfall + ' 场</span>' : '') +
        '</div>' +
        (S.running
          ? '<div class="tp-tally idle">10 场正在服务端结算 · 结果马上出来</div>'
          : (b
              ? '<div class="tp-tally">' +
                  '<span class="w">胜 <b>' + DL.num(b.wins, 0) + '</b></span>' +
                  '<span class="d">平 <b>' + DL.num(b.draws, 0) + '</b></span>' +
                  '<span class="l">负 <b>' + DL.num(b.losses, 0) + '</b></span>' +
                  (DL.num(b.invalids, 0) > 0 ? '<span class="cap">无效 ' + b.invalids + '</span>' : '') +
                '</div>'
              : '<div class="tp-tally idle">还没开打 · 点下面按钮打满这一轮</div>')) +
        /* 排位不改积分（D-133 双轨）—— 战绩里的 pointsDelta 全是 0，先说清口径再列明细 */
        '<div class="tp-note cap">排位只判晋升 · 积分由快速对战累计（服务端 D-133）</div>' +
      '</div>' +

      '<div class="tp-acts">' +
        (S.play.on
          ? '<div class="tp-running"><span class="loading"><i></i>逐场播放中</span>' +
              '<b>第 ' + (S.play.idx + 1) + ' / ' + total + ' 场</b>' +
              '<button class="btn ghost sm" data-skipall>跳过全部</button></div>'
          : (S.running
            ? '<div class="tp-running"><span class="loading"><i></i>正在对战 ' + total + ' 场…</span>' +
                '<b data-elapsed>0.0s</b></div>'
            : '<button class="btn primary lg" data-run>开始本轮</button>')) +
      '</div>' +

      (S.err ? '<div class="tp-err">' + DL.esc(S.err) + '</div>' : '') +
    '</div>';
}

function render() {
  var host = S.host;
  if (!host) return;
  var me = S.me || {};
  var prog = me.progress || {};
  var rating = me.rating || {};
  var b = S.batch;
  var tier = prog.tier || (b && b.tier) || '';
  var points = DL.num(rating.points, 0);
  var total = b ? DL.num(b.requested, 10) : 10;
  /* 逐场播放期间进度条按"已播完的场次"走（播放层盖在上面，底下这层是给退出后看的） */
  var done = b ? (S.play.on ? DL.num(S.play.done, 0) : DL.num(b.matches, 0)) : 0;
  var tierIdx = TIER_ORDER.indexOf(tier);
  /* 打完（且有结果）= 只显示结果列表；播放中/结算中/没开打 = 原来的状态面板 */
  var settled = !!(b && !S.running && !S.play.on && rows().length);

  var page = el('div', 'page');
  var html = '';
  html +=
    '<div class="page-head">' +
      '<span class="t">锦标赛</span>' +
      '<span class="cap">TOURNAMENT · 一轮 ' + total + ' 场</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body tour-body' + (settled ? ' tour-done' : '') + '">' +
      (settled ? donePanel(tier, points, total) : livePanel(tier, points, tierIdx, done, total)) +
    '</div>';

  page.innerHTML = html;
  /* 每次状态变化重画整页：先把上一次的页面摘掉，否则会叠出 N 份 */
  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);

  /* 事件 */
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  var home = page.querySelector('[data-home]');
  if (home) home.addEventListener('click', function () { DL.Router.go('hub'); });
  var runBtn = page.querySelector('[data-run]');
  if (runBtn) runBtn.addEventListener('click', startRound);
  var ska = page.querySelector('[data-skipall]');
  if (ska) ska.addEventListener('click', function () { skipAll(); });
  /* 单行点一下 = 看这一场回放（不是按钮，不占结果列） */
  Array.prototype.forEach.call(page.querySelectorAll('[data-replay]'), function (rowEl) {
    rowEl.addEventListener('click', function () {
      var id = rowEl.getAttribute('data-replay');
      var row = (S.batch ? (S.batch.results || []) : []).filter(function (x) { return x.battleId === id; })[0];
      if (row) openReplay(row);
    });
  });
}

/* --------------------------------------------------------- 单场回放 */
/* 走同一个战斗承载（iframe + ?replay=），结束后进结算屏 */
function openReplay(row) {
  var me = S.me || {};
  var rec = S.records[row.battleId] || null;
  BattleEmbed.store.save({
    source: 'ranked',
    replayId: row.battleId,
    battleId: row.battleId,
    seed: S.batch ? S.batch.seed : null,
    winner: row.winner || (rec ? (rec.result === 'win' ? 'p1' : rec.result === 'loss' ? 'p2' : 'draw') : null),
    result: rec ? rec.result : null,
    mySide: (rec && rec.mySide) || 'p1',
    ticks: row.ticks || (rec && rec.ticks) || null,
    frames: null,
    verdictPhase: '',
    self: { nickname: me.nickname || '', tier: (me.progress && me.progress.tier) || '' },
    opponent: {
      nickname: nameFor(row.opponentPublicId),
      publicId: row.opponentPublicId || '',
      tier: '', pointsBefore: null, pointsAfter: null, delta: null, isBot: false
    },
    drops: [],                        /* 排位单场没有掉落（那是 quick/run 的字段） */
    at: Date.now()
  });
  DL.Router.go('battle?replay=' + encodeURIComponent(row.battleId) + '&mode=ranked', true);
}

/* --------------------------------------------------------------- 生命周期 */
function mount(host) {
  S.host = host;
  S.err = '';
  S.promote = null;
  S.promoteBusy = false;
  S.settleErr = '';
  S.batch = null;
  S.running = false;
  /* 进页先收掉上次残留的逐场播放（路由来回切换时不留半截承载/播放层） */
  S.play = { on: false, idx: 0, step: 'idle', done: 0, auto: 0, tick: 0, last: null, seen: {} };
  stopCountdown();
  dropLayer();

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">锦标赛</span><span class="spacer"></span></div>' +
    '<div class="page-body"><div class="loading" style="flex:1 1 auto;align-items:center;justify-content:center;">' +
      '<i></i>读取段位与战绩 …</div></div>';
  host.appendChild(page);

  Promise.all([loadMe(true), loadNames(), loadRecords(), loadConfig()]).then(function () {
    if (S.host) render();
  });
}

function unmount() {
  if (S.timer) { clearInterval(S.timer); S.timer = 0; }
  /* 离页要把逐场播放一起收掉：否则战斗承载 iframe 会飘在别的页面上 */
  if (S.play.on) {
    S.play.on = false;
    S.play.step = 'idle';
    try { BattleEmbed.close(); } catch (e) { }
  }
  stopCountdown();
  dropLayer();
  S.host = null;
}

window.Tournament = { mount: mount, unmount: unmount };
return window.Tournament;
})();
