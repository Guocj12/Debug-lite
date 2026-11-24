/* =====================================================================
   records.js —— 战绩（#/records）：同一页三个 tab（对战战绩 / 防守记录 / 收藏）
   ---------------------------------------------------------------------
   一屏一件事：tab 之上只有一行统计，tab 之下只有列表；每条只放
   结果 · 对手 · 模式 · 积分变化 · 时间，其余字段（seq/tick/段位/seed/战斗ID）
   收进点开的详情行，动作只留一个「看回放」。

   接口契约（2026-11-15 curl 实测，含入参与真实返回）：
     GET /api/v1/me/records?limit=50&since=0
       ⚠ 必须显式带 since=0：since 缺省时服务端用**未读游标** fromSeq 当起点
         （见 server/account.js records()：base = unread.fromSeq），
         读过之后再刷新就会返回空数组。实测：markSeen(1860) 后
         `?limit=3` → records:[] ，`?limit=3&since=0` → 3 条真实记录。
       → data:{ records:[{ battleId:'b_c72ec629e215f3f0', seq:1303, mode:'quick',
                           role:'defender', opponentPublicId:'u_ef3938c8', opponentNickname:'Roster07', mySide:'p2',
                           result:'win', reason:null, ticks:29, pointsDelta:16,
                           tierBefore:'common', tierAfter:'common', seed:325220348,
                           at:1794712310788, seen:false }],
                since:0, latestSeq:1670, limit:20, role:null,
                unread:{ attack:21, defense:16, fromSeq:0 }, maxSeq:1860 }
       · records[] 按 seq 升序、limit 取的是**尾部**（最近 N 场），展示时倒序
       · seen 是逐条已读标记（seq > fromSeq），用它画行内"新"点，不自己算
       · 2026-11-24：每账号最多只保留 **50 条**（收藏不占名额，见下）
     POST /api/v1/me/records/:battleId/favorite  body {on:true|false}
       → { battleId, on, count, limit:30 }
       · 收藏 = 服务端把该场记录**快照**进 record.favorites（最多 30 条；recent 滚掉也还在）
       · 超 30 条 → 409 favorites_full；battleId 不存在 → 404 battle_not_found
     GET /api/v1/me/favorites
       → { favorites:[…行结构与 /me/records 相同…], records:[同 favorites 的别名], count, limit:30 }
       · 最近收藏的在前；seen 恒 true（收藏不是未读）
     GET /api/v1/me/defense?limit=20
       → { drawnCount:16, stats:{wins:8,losses:8,draws:0},
           recent:[{ battleId, seq, opponentPublicId, opponentNickname, result, ticks, at, seen }],
           unread:16 }
       · recent 同 seq 升序（尾部 N 场）；防御列表**没有** mode/pointsDelta/tier/seed
     POST /api/v1/me/records/seen  body {uptoSeq:<整数>}    ← POST /api/v1/me/seen 是同一处理器的别名
       → { uptoSeq, unread:{attack:0, defense:0, fromSeq:1860}, maxSeq }
       ⚠ 一个游标管两边：调一次，attack 与 defense 的未读**同时**归零。
         未读红点因此在主界面 MATCH LOG 与本页同时消失（主界面每次 mount 重拉 /me/records）。
   对手昵称：接口直接回带 opponentNickname（server 从档案/索引补）；缺失时 BoardKit 再查 dev/roster，最后回 publicId。
   ===================================================================== */
'use strict';

var Records = (function () {

var S = {
  host: null, tab: 'attack',
  recs: [], favs: [], favSet: {}, favBusy: false,
  maxSeq: 0, unread: { attack: 0, defense: 0 },
  defense: null, me: null,
  err: '', loading: true, open: null, marked: false, seenTimer: 0
};

function esc(s) { return DL.esc(s); }
function el(tag, cls, html) { return DL.h(tag, cls, html); }
function rowKey(kind, rec) { return kind + ':' + (rec.seq === undefined ? rec.battleId : rec.seq); }

function applyFavorites(data) {
  S.favs = (data && Array.isArray(data.favorites)) ? data.favorites : [];
  S.favSet = {};
  for (var i = 0; i < S.favs.length; i += 1) {
    if (S.favs[i] && S.favs[i].battleId) S.favSet[S.favs[i].battleId] = true;
  }
}

/* --------------------------------------------------------------- 数据 */
function load() {
  S.err = '';
  S.loading = true;
  return Promise.all([
    DL.get('/api/v1/me/records?limit=50&since=0', { silent: true }),
    DL.get('/api/v1/me/defense?limit=20', { silent: true }),
    DL.get('/api/v1/me/favorites', { silent: true }),
    BoardKit.loadNames(),
    DL.fetchMe({ silent: true })
  ]).then(function (rs) {
    S.loading = false;
    var recR = rs[0], defR = rs[1], favR = rs[2], meR = rs[4];
    if (meR.ok) S.me = meR.data;
    if (recR.ok) {
      S.recs = (recR.data && recR.data.records) || [];
      S.maxSeq = DL.num(recR.data.maxSeq, DL.num(recR.data.latestSeq, 0));
      S.unread = (recR.data && recR.data.unread) || { attack: 0, defense: 0 };
    } else {
      S.err = recR.error ? ((recR.error.code || '') + ' ' + (recR.error.message || '')).trim()
        : ('HTTP ' + recR.status);
    }
    if (defR.ok) S.defense = defR.data || null;
    if (favR.ok) applyFavorites(favR.data);
    render();
    scheduleSeen();
  });
}

/* 收藏数变化后只刷新收藏（不重拉整页，避免打乱展开态/滚动位置） */
function refreshFavorites() {
  return DL.get('/api/v1/me/favorites', { silent: true }).then(function (r) {
    if (!r.ok) return;
    applyFavorites(r.data);
    render();
  });
}

/* 收藏 / 取消收藏：☆ → ★ 调 POST /me/records/:battleId/favorite */
function toggleFav(battleId) {
  if (!battleId || S.favBusy) return;
  var on = !S.favSet[battleId];
  S.favBusy = true;
  DL.post('/api/v1/me/records/' + encodeURIComponent(battleId) + '/favorite', { on: on }, { silent: true })
    .then(function (r) {
      S.favBusy = false;
      if (!r.ok) {
        if (r.error && r.error.code === 'favorites_full') DL.toast('收藏已满（最多 30 条）', 'warn');
        else if (r.status === 404) DL.toast('这条战绩不存在', 'warn');
        else DL.toast((r.error && r.error.message) || ('收藏失败 HTTP ' + r.status), 'err');
        return;
      }
      if (!S.host) return;
      DL.toast(on ? '已收藏（永久保存）' : '已取消收藏', 'ok');
      refreshFavorites();
    });
}

/* 标记已读：进页面读到这一屏就算读过（服务端游标一推进，主界面红点下次进就没了）。
   延 700ms 是为了让"新"点先在屏幕上出现一次——否则标记比首帧还快，红点等于没出现。 */
function scheduleSeen() {
  if (S.marked || S.seenTimer) return;
  var upto = S.maxSeq;
  if (!(upto > 0)) { S.marked = true; return; }
  S.seenTimer = setTimeout(function () {
    S.seenTimer = 0;
    if (!S.host) return;
    DL.post('/api/v1/me/records/seen', { uptoSeq: upto }, { silent: true }).then(function (r) {
      if (!r.ok) return;              /* 失败就保留红点，下次进来还能看到 */
      S.marked = true;
      S.unread = { attack: 0, defense: 0 };
      clearDots();
    });
  }, 700);
}
/* 只摘红点，不重画整页（重画会把展开态和滚动位置弄丢） */
function clearDots() {
  if (!S.host) return;
  Array.prototype.forEach.call(S.host.querySelectorAll('.rec-row .nd'), function (n) {
    if (n.parentNode) n.parentNode.removeChild(n);
  });
  Array.prototype.forEach.call(S.host.querySelectorAll('.rec-tabs .nb'), function (n) {
    if (n.parentNode) n.parentNode.removeChild(n);
  });
}

/* ------------------------------------------------------------- 看回放 */
/* 走已有的战斗承载（ui/battle-embed.js）：battle.html?replay=<id>&embed=1
   winner 是**绝对**一方（p1/p2/draw），mySide 才是我在哪边 —— 与 ui/settle.js
   的 verdictOf 口径一致；rec.result 是相对我的，所以这里要按 mySide 折回绝对方。 */
function openReplay(rec) {
  var mySide = rec.mySide === 'p1' ? 'p1' : 'p2';
  var winner = rec.result === 'draw' ? 'draw'
    : (rec.result === 'win' ? mySide : (mySide === 'p1' ? 'p2' : 'p1'));
  var me = S.me || {};
  BattleEmbed.store.save({
    source: 'records',                /* ← app.js 的 #/battle 用这个字段决定播完回哪 */
    replayId: rec.battleId,
    battleId: rec.battleId,
    seed: rec.seed === undefined ? null : rec.seed,
    winner: winner,
    result: rec.result,
    mySide: mySide,
    ticks: rec.ticks === undefined ? null : rec.ticks,
    frames: null,
    verdictPhase: '',
    self: { nickname: me.nickname || me.publicId || '', tier: (me.progress && me.progress.tier) || '' },
    opponent: {
      nickname: BoardKit.nameOf(rec.opponentPublicId, rec.opponentNickname),
      publicId: rec.opponentPublicId || '',
      tier: '',
      pointsBefore: null, pointsAfter: null,
      delta: rec.pointsDelta === undefined ? null : rec.pointsDelta,
      isBot: false
    },
    drops: [],
    at: Date.now()
  });
  var mode = rec.mode === 'ranked' ? 'ranked' : 'quick';
  DL.Router.go('battle?replay=' + encodeURIComponent(rec.battleId) + '&mode=' + mode, true);
}

/* --------------------------------------------------------------- 片段 */
function tabHtml(kind, label, badge) {
  return '<button class="tab' + (S.tab === kind ? ' on' : '') + '" data-tab="' + kind + '">' +
    esc(label) + (badge || '') +
  '</button>';
}

function starHtml(rec) {
  var on = !!(rec && rec.battleId && S.favSet[rec.battleId]);
  return '<button class="star' + (on ? ' on' : '') + '" type="button" data-fav="' +
    esc(rec && rec.battleId ? rec.battleId : '') + '" title="' + (on ? '取消收藏' : '收藏') + '">' +
    (on ? '★' : '☆') + '</button>';
}

function statHtml() {
  if (S.tab === 'fav') {
    return '<div class="rec-stat">' +
        '<span class="cap">永久收藏</span>' +
        '<span class="cap">' + S.favs.length + ' / 30</span>' +
      '</div>';
  }
  var st = null;
  if (S.tab === 'attack') st = (S.me && S.me.record && S.me.record.stats) ? S.me.record.stats.attack : null;
  else st = S.defense && S.defense.stats ? S.defense.stats : null;
  if (!st) return '';
  var extra = S.tab === 'defense'
    ? '<span class="cap">被抽打 ' + DL.num(S.defense.drawnCount, 0) + ' 场</span>'
    : '<span class="cap">全部对局</span>';
  return '<div class="rec-stat">' +
      extra +
      '<span class="w">胜 <b>' + DL.num(st.wins, 0) + '</b></span>' +
      '<span class="d">平 <b>' + DL.num(st.draws, 0) + '</b></span>' +
      '<span class="l">负 <b>' + DL.num(st.losses, 0) + '</b></span>' +
    '</div>';
}

function deltaCls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }

/* 对战战绩一行 */
function attackRow(rec) {
  var k = rowKey('attack', rec);
  var open = S.open === k;
  var d = DL.num(rec.pointsDelta, 0);
  return '<div class="rec-row ' + rec.result + (open ? ' open' : '') + '" data-row="' + esc(k) + '">' +
      '<span class="res">' + BoardKit.resCn(rec.result) + '</span>' +
      '<span class="op">' + starHtml(rec) + (rec.seen === false ? '<i class="nd"></i>' : '') +
        '<span class="nm">' + esc(BoardKit.nameOf(rec.opponentPublicId, rec.opponentNickname)) + '</span>' +
        '<i class="md">' + esc(BoardKit.modeCn(rec.mode)) + '</i></span>' +
      '<span class="dl ' + deltaCls(d) + '">' + (rec.pointsDelta === null || rec.pointsDelta === undefined ? '—' : BoardKit.sign(d)) + '</span>' +
      '<span class="tm">' + esc(BoardKit.fmtTime(rec.at)) + '</span>' +
      '<span class="cv">›</span>' +
    '</div>' +
    (open ? attackDetail(rec) : '');
}
function attackDetail(rec) {
  var k = rowKey('attack', rec);
  return '<div class="rec-detail">' +
      '<div class="kvs">' +
        '<div class="kv"><span>我的阵营</span><b>' + (rec.mySide === 'p2' ? '防守方' : '进攻方') + '</b></div>' +
        '<div class="kv"><span>段位</span><b>' + esc(BoardKit.tierCn(rec.tierBefore)) + ' → ' + esc(BoardKit.tierCn(rec.tierAfter)) + '</b></div>' +
      '</div>' +
      '<div class="side">' +
        (rec.battleId ? '<button class="btn ghost sm" data-replay="' + esc(k) + '">看回放</button>' : '<span class="cap">无回放</span>') +
      '</div>' +
    '</div>';
}

/* 防守记录一行（服务端没给 mode/pointsDelta/tier/seed → 就不显示，不补假值） */
function defenseRow(rec) {
  var k = rowKey('defense', rec);
  var open = S.open === k;
  return '<div class="rec-row ' + rec.result + (open ? ' open' : '') + '" data-row="' + esc(k) + '">' +
      '<span class="res">' + BoardKit.resCn(rec.result) + '</span>' +
      '<span class="op">' + starHtml(rec) + (rec.seen === false ? '<i class="nd"></i>' : '') +
        '<span class="nm">' + esc(BoardKit.nameOf(rec.opponentPublicId, rec.opponentNickname)) + '</span>' +
        '<i class="md">防守</i></span>' +
      '<span class="dl flat">—</span>' +
      '<span class="tm">' + esc(BoardKit.fmtTime(rec.at)) + '</span>' +
      '<span class="cv">›</span>' +
    '</div>' +
    (open ? defenseDetail(rec) : '');
}
function defenseDetail(rec) {
  var k = rowKey('defense', rec);
  return '<div class="rec-detail">' +
      '<div class="kvs">' +
        '<div class="kv"><span>防守方</span><b>我的出战配置</b></div>' +
      '</div>' +
      '<div class="side">' +
        (rec.battleId ? '<button class="btn ghost sm" data-replay="' + esc(k) + '">看回放</button>' : '<span class="cap">无回放</span>') +
      '</div>' +
    '</div>';
}

function listHtml() {
  if (S.tab === 'fav') {
    if (!S.favs.length) {
      return '<div class="rec-empty"><div class="big">还没有收藏</div>' +
        '<div class="cap">在对战战绩里点 ☆ 即可永久收藏</div></div>';
    }
    /* 服务端已按收藏时间倒序（最近收藏的在前） */
    return S.favs.map(attackRow).join('');
  }
  if (S.tab === 'attack') {
    if (!S.recs.length) {
      return '<div class="rec-empty"><div class="big">还没有对战战绩</div></div>';
    }
    /* 服务端按 seq 升序给保留窗口（最多 50 场）→ 倒序显示（最新的在最上面） */
    return S.recs.slice().reverse().map(attackRow).join('');
  }
  var recent = (S.defense && S.defense.recent) || [];
  if (!recent.length) {
    return '<div class="rec-empty"><div class="big">还没有防守记录</div></div>';
  }
  return recent.slice().reverse().map(defenseRow).join('');
}

function footHtml() {
  if (S.tab === 'fav') {
    return '<div class="rec-foot">' +
        '<span class="cap">永久保存 · 不占 50 条战绩名额</span>' +
        '<span class="spacer"></span>' +
        (S.favs.length ? '<span class="cap">' + S.favs.length + ' / 30</span>' : '') +
      '</div>';
  }
  var n = S.tab === 'attack' ? S.recs.length : ((S.defense && S.defense.recent) || []).length;
  return '<div class="rec-foot">' +
      '<span class="cap"></span>' +
      '<span class="spacer"></span>' +
      (n ? '<span class="cap">最近 ' + n + ' 场</span>' : '') +
    '</div>';
}

/* --------------------------------------------------------------- 渲染 */
function render() {
  var host = S.host;
  if (!host) return;
  var prev = host.querySelector('.rec-list');
  var keepTop = prev ? prev.scrollTop : 0;

  var page = el('div', 'page');
  var body;
  if (S.err) {
    body = '<div class="rec-empty"><div class="rec-err">读取失败</div>' +
      '<button class="btn ghost sm" data-retry>重试</button></div>';
  } else if (S.loading) {
    body = '<div class="rec-empty"><span class="loading"><i></i>读取战绩 …</span></div>';
  } else {
    body = '<div class="rec-list scroll">' + listHtml() + '</div>';
  }

  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">战绩</span>' +
      '<span class="cap">MATCH LOG</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body rec-body">' +
      '<div class="rec-tabs">' +
        '<div class="tabs">' +
          tabHtml('attack', '对战战绩', S.unread.attack > 0 ? '<span class="nb">' + DL.num(S.unread.attack, 0) + ' 新</span>' : '') +
          tabHtml('defense', '防守记录', S.unread.defense > 0 ? '<span class="nb">' + DL.num(S.unread.defense, 0) + ' 新</span>' : '') +
          tabHtml('fav', '收藏', S.favs.length > 0 ? '<span class="nb">' + S.favs.length + '</span>' : '') +
        '</div>' +
        '<span class="spacer"></span>' +
        statHtml() +
      '</div>' +
      '<div class="panel rec-panel">' + body + footHtml() + '</div>' +
    '</div>';

  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);

  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  var retry = page.querySelector('[data-retry]');
  if (retry) retry.addEventListener('click', load);
  Array.prototype.forEach.call(page.querySelectorAll('[data-tab]'), function (b) {
    b.addEventListener('click', function () {
      var t = b.getAttribute('data-tab');
      if (S.tab === t) return;
      S.tab = t;
      S.open = null;
      render();
      scheduleSeen();
    });
  });

  var listEl = page.querySelector('.rec-list');
  if (listEl) {
    listEl.scrollTop = keepTop;
    Array.prototype.forEach.call(listEl.querySelectorAll('[data-row]'), function (rowEl) {
      rowEl.addEventListener('click', function () {
        var k = rowEl.getAttribute('data-row');
        S.open = (S.open === k) ? null : k;
        render();
      });
    });
    Array.prototype.forEach.call(listEl.querySelectorAll('[data-fav]'), function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleFav(btn.getAttribute('data-fav'));
      });
    });
    Array.prototype.forEach.call(listEl.querySelectorAll('[data-replay]'), function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var k = btn.getAttribute('data-replay');
        var rec = S.recs.filter(function (x) { return rowKey('attack', x) === k; })[0];
        if (!rec) rec = S.favs.filter(function (x) { return rowKey('attack', x) === k; })[0];
        if (!rec) rec = ((S.defense && S.defense.recent) || []).filter(function (x) { return rowKey('defense', x) === k; })[0];
        if (rec) openReplay(rec);
      });
    });
  }
}

/* --------------------------------------------------------------- 生命周期 */
/* mount(host, query)：支持 #/records?tab=defense / ?tab=fav 直接落在对应分栏
   （同一个页面、同一套组件，只是初始分栏不同；给"从别处带着上下文过来"留的口子） */
function mount(host, query) {
  S.host = host;
  var q = String(query || '');
  S.tab = /(?:^|&)tab=defense/.test(q) ? 'defense' : (/(?:^|&)tab=fav/.test(q) ? 'fav' : 'attack');
  S.open = null;
  S.marked = false;
  if (S.seenTimer) { clearTimeout(S.seenTimer); S.seenTimer = 0; }

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">战绩</span><span class="spacer"></span></div>' +
    '<div class="page-body rec-body"><div class="loading" style="flex:1 1 auto;align-items:center;justify-content:center;">' +
      '<i></i>读取战绩 …</div></div>';
  host.appendChild(page);
  load();
}
function unmount() {
  S.host = null;
  if (S.seenTimer) { clearTimeout(S.seenTimer); S.seenTimer = 0; }
}

window.Records = { mount: mount, unmount: unmount };
return window.Records;
})();
