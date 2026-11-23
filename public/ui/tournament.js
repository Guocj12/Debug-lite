/* =====================================================================
   tournament.js —— 锦标赛 / 排位（#/tournament）
   ---------------------------------------------------------------------
   一屏一件事（2026-11-16 用户第 8 条 + 2026-11-21 用户第 9/10 条）：
     · 打之前 = **段位排行榜**：「段位：X」+ 表头（排名 / 玩家 / 胜率 / 胜-负-平）
       + 当前段位下全部玩家（按胜率降序，胜率相同按胜场多者优先）+ 底部「开始对战」。
       不放解释性小字。
     · 打完之后 = **只有结果**：汇总一行 + 逐场明细（场次 / 对手 / 结果）
       + 底部唯一按钮「返回主菜单」→ #/hub。
       晋升判定照样调 POST /api/v1/ranked/promote，但**自动调**，结果只写汇总那一句。
     · 逐场播放：一场接一场，1.2s 自动进下一场。播放层**不再有任何常驻栏**
       （用户第 10 条：顶部「第 X / 10 场」那一栏与底部进度条都删掉；
         战斗屏 dock 里那枚退出键在排位回放里改叫「跳过」= battle-embed.js 负责）。

   真实接口（2026-11-15 curl 核对 / 2026-11-21 复测）：
     POST /api/v1/ranked/run  body {}            ← 只接受 seed/pool；**没有 rounds 入参**
        → { batchId, seed, tier, requested:10, matches, shortfall,
            wins, draws, losses, invalids, recoveryHours,
            promoted, tierAfter, reward,
            results:[{ match, opponentPublicId, winner:'p1'|'p2'|'draw'|'invalid',
                       ticks, battleId, duplicate }] }
        ⚠ 一轮 = 服务端 rating-config 的 batchSize（固定 10 场）。
        ⚠ **`winner:'invalid'` 的场次没有战斗**：`battleId:null`
          （服务端 `battleOne` 判定该对手快照无法实例化 → 记无效场次跳过）。
          这正是"点进去完全空白、什么都不播"的根因：老代码拿 `battleId:null` 去开战斗承载
          → iframe 的 `?replay=` 缺失 → battle.html 停在「就绪」，既不报 end 也不报 error
          → 逐场播放器永远停在那一场，屏幕看着就是"空白"。现在这类场次**不开承载直接跳过**
          （结果行显示「无效」），并且每一场都加了超时兜底。
        ⚠ results[] 里没有单场积分变化；对手昵称用 `opponentNickname`（2026-11-23 起服务端回带）。
     POST /api/v1/ranked/promote  body {wins} → { tier, promoted, reward, wins }
     GET  /api/v1/me → progress:{tier,...} rating:{points,peakPoints,games,wins,losses,draws}
     GET  /api/v1/leaderboard?scope=tier:<tier>&order=points&offset=&limit=
        → { scope, order, offset, limit, total, hasMore,
            rows:[{rank, publicId, nickname, points, tier, tierUpdatedAt}], self }
        ⚠ 行里**没有**胜负计数（server/store/index-file.js board() 的行投影只有上面 6 个键），
          所以「胜率 / 胜-负-平」按 publicId 从 /ui/tier-stats.json join
          （tools/tier-stats-export.mjs 从档案 archive.rating 导出）。服务端哪天在行里
          补上 wins/losses/draws，本页会**优先用行内字段**，快照自动退居兜底。
     GET  /api/v1/data/rating-config → promoteWins:6 / batchSize:10 …
   ===================================================================== */
'use strict';

var Tournament = (function () {

var TIER_ORDER = ['common', 'rare', 'epic', 'legendary', 'mythic'];
var BOARD_PAGE = 100;           /* leaderboard 的 limit 上限（服务端 1..100） */

var S = {
  host: null, me: null, batch: null, records: {}, names: {}, cfg: null,
  running: false, err: '', t0: 0, timer: 0,
  /* 段位排行榜（入口页主体） */
  tier: '', board: [], boardTotal: 0, stats: {}, boardLoading: false, boardErr: '',
  /* 晋升结论：自动调 /ranked/promote 拿回来（null = 还没回来/失败，失败原因在 settleErr） */
  promote: null, promoteBusy: false, settleErr: '',
  /* 逐场播放：on 正在播；idx 当前场次下标；done 已播完的场次 */
  play: { on: false, idx: 0, step: 'idle', done: 0, auto: 0, tick: 0, last: null, watch: 0 }
};

function el(tag, cls, html) { return DL.h(tag, cls, html); }
function tierCn(t) { return BattleEmbed.TIER_CN[t] || t || '—'; }
function resCn(r) { return r === 'win' ? '胜' : (r === 'loss' ? '负' : (r === 'invalid' ? '无效' : '平')); }
function promoteWins() { return S.cfg && DL.num(S.cfg.promoteWins, 0) ? S.cfg.promoteWins : null; }

/* 对手名（用户口径 2026-11-16）：有昵称用昵称；没有就 publicId 后 6 位（2026-11-23：接口回带 opponentNickname） */
function nameFor(publicId, nickname) {
  var n = (nickname === undefined || nickname === null) ? '' : String(nickname).trim();
  if (!n) n = publicId ? S.names[publicId] : '';
  n = (n === undefined || n === null) ? '' : String(n).trim();
  if (n) return n;
  var id = String(publicId === undefined || publicId === null ? '' : publicId);
  return id || '对手';
}

/* --------------------------------------------------------------- 数据 */
function loadMe(force) {
  return DL.fetchMe({ force: !!force, silent: true }).then(function (r) {
    if (r.ok) S.me = r.data;
    else S.err = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
    return r;
  });
}

function loadConfig() {
  return DL.get('/api/v1/data/rating-config', { silent: true }).then(function (r) {
    if (r.ok && r.data) S.cfg = r.data;
  });
}

/* 对手昵称：dev/roster 给 publicId → nickname（结果面板用） */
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

/* 胜负计数快照（publicId → {w,l,d,g}）：排行榜行没有这三个字段，见文件头。
   注意它是**静态文件**不是 /api/v1 信封（没有 {ok,data}），直接读 json 正文。 */
function loadStats() {
  return DL.get('/ui/tier-stats.json', { silent: true }).then(function (r) {
    var d = (r.ok && r.data) || r.json || null;
    if (d && d.players) S.stats = d.players;
  });
}

/* 当前段位下的全部玩家（分页拉满）：scope=tier:<tier> 是既有实现（单段位榜） */
function loadBoard() {
  S.board = [];
  S.boardTotal = 0;
  S.boardErr = '';
  S.boardLoading = true;
  function page(offset, acc) {
    var q = '/api/v1/leaderboard?scope=' + encodeURIComponent('tier:' + (S.tier || 'common')) +
      '&order=points&offset=' + offset + '&limit=' + BOARD_PAGE;
    return DL.get(q, { silent: true }).then(function (r) {
      if (!r.ok) {
        S.boardErr = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
        return { rows: acc };
      }
      var d = r.data || {};
      var got = d.rows || [];
      var list = acc.concat(got);
      S.boardTotal = DL.num(d.total, list.length);
      if (d.hasMore === true && got.length > 0) return page(offset + got.length, list);
      return { rows: list };
    });
  }
  return page(0, []).then(function (out) {
    S.board = out.rows;
    S.boardLoading = false;
    sortBoard();
    return out;
  });
}

/* 胜率 = 胜 / 场次；没有场次的玩家没有胜率（不是 0%）。
   胜率相同 → 胜场多者优先；再相同 → 沿用服务端积分榜名次（稳定、可复现）。 */
function statOf(row) {
  /* 服务端哪天在行里带上计数就直接用行内的（比快照新） */
  if (DL.num(row.games, -1) > 0 && DL.num(row.wins, -1) >= 0) {
    return { w: DL.num(row.wins, 0), l: DL.num(row.losses, 0), d: DL.num(row.draws, 0), g: DL.num(row.games, 0) };
  }
  var s = S.stats[String(row.publicId || '')];
  if (!s) return null;
  return { w: DL.num(s.w, 0), l: DL.num(s.l, 0), d: DL.num(s.d, 0), g: DL.num(s.g, 0) };
}
function rateOf(row) {
  var st = statOf(row);
  if (!st || st.g <= 0) return -1;
  return st.w / st.g;
}
function sortBoard() {
  S.board.sort(function (a, b) {
    var ra = rateOf(a), rb = rateOf(b);
    if (ra !== rb) return rb - ra;                 /* 胜率降序（无战绩 = -1 → 沉底） */
    var wa = statOf(a), wb = statOf(b);
    var na = wa ? wa.w : 0, nb = wb ? wb.w : 0;
    if (na !== nb) return nb - na;                 /* 胜率相同 → 胜场多者优先 */
    return DL.num(a.rank, 0) - DL.num(b.rank, 0);  /* 再相同 → 服务端名次 */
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
    DL.invalidate(['me', 'configs']);
    /* 先开逐场播放再画页面：render() 会按 S.play.on 决定画"播放中"还是"结果面板" */
    beginPlayback();
    render();
    autoPromote();
    Promise.all([loadRecords(), loadMe(true)]).then(function () {
      if (S.play.on) return;      /* 播放中：只补数据，不重画整页 */
      render();
    });
  });
}

/* =====================================================================
   逐场播放（用户口径：10 场连打也要一场接一场地播）
   ---------------------------------------------------------------------
   为什么不"每场跳一次 #/battle 路由"：
     #/battle 的 unmount 会 BattleEmbed.close()，路由一跳锦标赛页就被拆掉。
   所以这里**不跳页**：锦标赛页保持挂载，用 BattleEmbed.open() 逐场开承载。

   两个必守的不变量（2026-11-21 用户第 10 条 = "对战页面完全空白" 的修法）：
     1) **没有战斗的场次不许开承载**：`winner:'invalid'` 的行 `battleId:null`，
        拿它开 iframe 只会得到没有 `?replay=` 的空屏（既不 end 也不 error），
        播放队列就此卡死。这类场次直接记账跳过。
     2) 每一场都有**超时兜底**：承载任何原因不报 end/error（回放卡住、
        battle.html 报错、消息通道断开），到点按"已播完"记账继续下一场。
   ===================================================================== */
var AUTO_NEXT_MS = 1200;        /* 单场结果停留多久 → 自动进下一场 */
var WATCHDOG_MS = 150000;       /* 单场最多等多久（200+ 帧的回放也够） */

function rows() { return (S.batch && S.batch.results) || []; }
function myNick() { return (S.me && S.me.nickname) || '你'; }

function resultOf(row) {
  var rec = S.records[row.battleId] || null;
  if (rec && rec.result) return rec.result;
  if (row.winner === 'invalid') return 'invalid';
  if (row.winner === 'draw') return 'draw';
  if (row.winner === 'p2') return 'loss';
  if (row.winner === 'p1') return 'win';
  return 'draw';
}
/* 有战斗才有回放：服务端没给 battleId = 该场根本没打起来（无效场次） */
function playable(row) { return !!(row && row.battleId); }

function stopCountdown() {
  if (S.play.tick) { clearInterval(S.play.tick); S.play.tick = 0; }
}
function stopWatchdog() {
  if (S.play.watch) { clearTimeout(S.play.watch); S.play.watch = 0; }
}

function beginPlayback() {
  if (!rows().length) return;
  S.play = { on: true, idx: 0, step: 'play', done: 0, auto: 0, tick: 0, last: null, watch: 0 };
  playMatch(0);
}

/* 从 i 起找第一场**有战斗**的；没有战斗的场次在这里直接记账（不进承载、不占时间） */
function playMatch(i) {
  if (!S.play.on) return;
  var list = rows();
  var j = i;
  while (j < list.length && !playable(list[j])) j += 1;
  S.play.done = Math.max(S.play.done, Math.min(j, list.length));
  if (j >= list.length) { finishPlayback(); return; }
  var row = list[j] || {};
  S.play.idx = j;
  S.play.step = 'play';
  S.play.auto = 0;
  S.play.last = null;
  stopCountdown();
  stopWatchdog();
  S.play.watch = setTimeout(function () {
    if (!S.play.on || S.play.idx !== j) return;
    onMatchEnd(j, row, { frames: 0, error: 'timeout' });
  }, WATCHDOG_MS);
  BattleEmbed.open({
    replayId: row.battleId,
    mode: 'ranked',
    /* 极简承载（用户第 10 条）：战斗屏里不要场次栏/进度条，退出键叫「跳过」 */
    minimal: true,
    p1: myNick(),
    p2: row.opponentPublicId ? nameFor(row.opponentPublicId, row.opponentNickname) : '',
    onEnd: function (d) { onMatchEnd(j, row, d); },
    onError: function (d) {
      /* 单场回放拿不到（401/404/410）：该场按"已播"记账，继续下一场，不中断整轮 */
      onMatchEnd(j, row, { frames: 0, error: (d && (d.code || d.message)) || 'replay' });
    },
    onExit: function () { stopPlayback('exit'); }
  });
}

function onMatchEnd(i, row, d) {
  if (!S.play.on || S.play.idx !== i) return;
  stopWatchdog();
  S.play.step = 'result';
  S.play.done = Math.max(S.play.done, i + 1);
  S.play.last = { idx: i, row: row, err: (d && d.error) || '' };
  startNextTimer(i);
}

/* 1.2s 后自动进下一场（没有任何可见倒计时/进度条，只是停留一下让画面停一帧） */
function startNextTimer(i) {
  stopCountdown();
  S.play.auto = Date.now() + AUTO_NEXT_MS;
  S.play.tick = setInterval(function () {
    if (!S.play.on || S.play.idx !== i) { stopCountdown(); return; }
    if (Date.now() >= S.play.auto) { stopCountdown(); advance(); }
  }, 100);
}

function advance() {
  if (!S.play.on) return;
  playMatch(S.play.idx + 1);
}

/* 跳过：收掉承载（没有播放层可收），直接把结果面板摆出来 */
function stopPlayback(reason) {
  if (!S.play.on) return;
  S.play.on = false;
  S.play.step = 'idle';
  S.play.last = null;
  stopCountdown();
  stopWatchdog();
  try { BattleEmbed.close(); } catch (e) { }
  render();
  if (reason === 'exit') DL.toast('已跳过播放，直接看本轮结果', 'warn');
}

function finishPlayback() {
  stopPlayback('done');
}

/* ----------------------------------------------------------- 晋升 */
/* 自动判定（用户口径：晋升不再是"要用户点的按钮"）：一轮打完后立刻 POST /ranked/promote {wins}。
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
      DL.invalidate(['me', 'configs']);
      loadMe(true);
    }
    if (!S.play.on) render();       /* 播放中就不重画整页（只补数据） */
  });
}

/* 本轮结论（显示口径）：是否晋升以 run 的 promoted 为准（服务端在批次里就判完并落库）；
   run 已经升过段位时 promote 会拿新段位再判一次 → 不能当"晋升"用，否则会多显示一级。 */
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
function resultRow(row, i) {
  var res = resultOf(row);
  var idx = DL.num(row.match, i + 1);
  return '<div class="tr-row ' + res + '"' +
      (row.battleId ? ' data-replay="' + DL.esc(row.battleId) + '"' : '') + '>' +
      '<span class="tr-i">#' + (idx < 10 ? '0' : '') + idx + '</span>' +
      '<span class="tr-n">' + DL.esc(nameFor(row.opponentPublicId, row.opponentNickname)) + '</span>' +
      '<span class="tr-r">' + resCn(res) + '</span>' +
    '</div>';
}

function summaryLine() {
  var b = S.batch || {};
  var v = verdict();
  var tail;
  if (v.pending) {
    tail = '晋升判定中';
  } else {
    tail = (v.promoted ? '晋升' : '未晋升') +
      (v.promoted && v.tierAfter ? ' → ' + tierCn(v.tierAfter) : '');
  }
  return '<span class="tr-t">本轮 ' + DL.num(b.wins, 0) + ' 胜 ' +
      DL.num(b.draws, 0) + ' 平 ' + DL.num(b.losses, 0) + ' 负</span>' +
    '<span class="tr-sep">·</span>' +
    '<span class="tr-v ' + (v.promoted ? 'up' : 'flat') + '">' + DL.esc(tail) + '</span>';
}

/* 打完之后的页面本体：只有「汇总一行 + 逐场结果」（没有结算/再来一轮操作区） */
function donePanel(tier, points, total) {
  var b = S.batch || {};
  var list = b.results || [];
  var tierIdx = TIER_ORDER.indexOf(tier);
  var v = verdict();
  return '<div class="panel tour-result">' +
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
        '<div class="tr-head"><span>场次</span><span>对手</span><span>结果</span></div>' +
        list.map(resultRow).join('') +
      '</div>' +
      (b && DL.num(b.shortfall, 0) > 0
        ? '<div class="tp-note cap">对手不足 ' + b.shortfall + ' 场</div>' : '') +
      (S.err ? '<div class="tp-err">' + DL.esc(S.err) + '</div>' : '') +
      (v.err ? '<div class="tp-err">晋升判定失败</div>' : '') +
    '</div>' +
    '<div class="tour-foot"><button class="btn primary lg" data-home>返回主菜单</button></div>';
}

/* 入口页 = 段位排行榜：排名 · 玩家 · 胜率 · 胜-负-平
   排名 = **本榜名次**（按胜率重排后的 1..N），不是服务端积分榜的 rank
   —— 那一列只用来给同胜率同胜场的人兜底排序。 */
function rankRow(row, i) {
  var me = String(row.publicId || '') === String((S.me && S.me.publicId) || DL.Session.publicId() || '');
  var st = statOf(row);
  var rate = rateOf(row);
  var wr = rate < 0 ? '—' : (Math.round(rate * 1000) / 10).toFixed(1) + '%';
  var rec = st ? (st.w + '-' + st.l + '-' + st.d) : '—';
  return '<div class="tkr-row' + (me ? ' me' : '') + '" data-pid="' + DL.esc(row.publicId || '') + '">' +
      '<span class="tkr-rk">' + (i + 1) + '</span>' +
      '<span class="tkr-nm">' + DL.esc(row.nickname || row.publicId || '') + '</span>' +
      '<span class="tkr-wr' + (rate < 0 ? ' none' : '') + '">' + wr + '</span>' +
      '<span class="tkr-wl' + (st ? '' : ' none') + '">' + rec + '</span>' +
    '</div>';
}

function rankPanel() {
  var body;
  if (!S.board.length) {
    body = S.boardErr ? '<div class="tkr-empty">' + DL.esc(S.boardErr) + '</div>' : '';
  } else {
    body = S.board.map(rankRow).join('');
  }
  return '<div class="panel tour-rank">' +
      '<div class="tkr-title">段位：<b>' + DL.esc(tierCn(S.tier)) + '</b></div>' +
      '<div class="tkr-head">' +
        '<span>排名</span><span>玩家</span><span class="num">胜率</span><span class="num">胜-负-平</span>' +
      '</div>' +
      '<div class="tkr-list">' + body + '</div>' +
    '</div>';
}

function render() {
  var host = S.host;
  if (!host) return;
  var me = S.me || {};
  var prog = me.progress || {};
  var rating = me.rating || {};
  var b = S.batch;
  var tier = S.tier || prog.tier || (b && b.tier) || 'common';
  var points = DL.num(rating.points, 0);
  var total = b ? DL.num(b.requested, 10) : 10;
  /* 打完（且有结果）= 只显示结果列表；播放中/结算中/没开打 = 段位排行榜 + 开始对战 */
  var settled = !!(b && !S.running && !S.play.on && rows().length);

  var acts = '';
  if (!settled) {
    acts = S.running
      ? '<div class="tour-foot"><div class="tp-running"><span class="loading"><i></i>匹配对手中</span><b data-elapsed>0.0s</b></div></div>'
      : '<div class="tour-foot"><button class="btn primary lg" data-run>开始对战</button></div>';
  }

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">锦标赛</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body tour-body' + (settled ? ' tour-done' : '') + '">' +
      (settled
        ? donePanel(tier, points, total)
        : (rankPanel() + acts + (S.err ? '<div class="tp-err">' + DL.esc(S.err) + '</div>' : ''))) +
    '</div>';

  /* 每次状态变化重画整页：先把上一次的页面摘掉，否则会叠出 N 份 */
  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);

  /* 事件 */
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  var home = page.querySelector('[data-home]');
  if (home) home.addEventListener('click', function () { DL.Router.go('hub'); });
  var runBtn = page.querySelector('[data-run]');
  if (runBtn) runBtn.addEventListener('click', startRound);
  /* 单行点一下 = 看这一场回放 */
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
    self: { nickname: me.nickname || me.publicId || '', tier: (me.progress && me.progress.tier) || '' },
    opponent: {
      nickname: nameFor(row.opponentPublicId, row.opponentNickname),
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
  /* 进页先收掉上次残留的逐场播放（路由来回切换时不留半截承载） */
  S.play = { on: false, idx: 0, step: 'idle', done: 0, auto: 0, tick: 0, last: null, watch: 0 };
  stopCountdown();
  stopWatchdog();

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">锦标赛</span><span class="spacer"></span></div>' +
    '<div class="page-body"><div class="loading" style="flex:1 1 auto;align-items:center;justify-content:center;">' +
      '<i></i>读取段位与战绩 …</div></div>';
  host.appendChild(page);

  Promise.all([loadMe(true), loadNames(), loadRecords(), loadConfig(), loadStats()]).then(function () {
    var prog = (S.me && S.me.progress) || {};
    S.tier = BoardKit.TIER_CN[prog.tier] ? prog.tier : 'common';
    return loadBoard();
  }).then(function () {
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
  stopWatchdog();
  S.host = null;
}

window.Tournament = { mount: mount, unmount: unmount };
return window.Tournament;
})();
