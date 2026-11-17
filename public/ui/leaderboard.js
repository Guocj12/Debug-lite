/* =====================================================================
   leaderboard.js —— 排行榜（#/leaderboard）
   ---------------------------------------------------------------------
   屏幕分工（一屏一件事）：
     顶部切换条 = 范围（全服 / 本段位）× 排序（积分 / 段位到达）
     常驻条     = 我的名次（未上榜时同一块位置给一句自解释）
     主体       = 榜单；行里只有 名次 · 昵称 · 积分 · 段位
     详情       = 点行展开：段位到达时间 + 排行 ID（不铺在行上）
   分页：首屏 50 条；滚到底或按「加载更多」追加，是否还有由服务端 hasMore 决定。

   接口契约（2026-11-15 curl 实测，含入参与真实返回）：
     GET /api/v1/leaderboard?scope=global|tier:<tier>&order=points|arrival&offset=&limit=
       · scope 缺省 global；tier:<tier> 只取单段位；非法 scope → 400 bad_scope
       · order 缺省 points（积分榜）；arrival = 段位榜（段位高→低，同段位 tierUpdatedAt 升序=先到者在前）
       · limit 1..100（缺省 50）；offset ≥ 0；越界 → 400 bad_request
       · 带 Bearer 才回 self；**不带 token 也 200**（只是 self=null），所以本页不会 401
       → data:{
           scope:'global', order:'points', offset:0, limit:50,
           total:175,               // 本榜本 scope 全量
           hasMore:true,            // = offset+rows.length < total
           rows:[{ rank:1, publicId:'u_356a51c0', nickname:'Roster12', points:266,
                   tier:'common', tierUpdatedAt:1794710500513 }],
           self:{ rank:20, publicId:'u_052270fc', nickname:'Roster01', points:33,
                  tier:'common', tierUpdatedAt:1794710500079 } | null
         }
       实测样例：scope=global&order=points&limit=3 → total 175 / hasMore true / self.rank 20；
                 scope=tier:common&order=arrival&limit=3 → rank1 = u_ffea32d7（tierUpdatedAt 最小）
   段位名与「本段位」取值来源：GET /api/v1/me → progress.tier（见 ui/core.js fetchMe 缓存）
   ===================================================================== */
'use strict';

var Leaderboard = (function () {

var LIMIT = 50;                 /* 首屏与每页条数（服务端上限 100） */
var S = {
  host: null, order: 'points', scope: 'global',
  rows: [], total: 0, hasMore: false, offset: 0,
  self: null, me: null, loading: false, err: '', open: null, scrollTop: 0
};

function esc(s) { return DL.esc(s); }
function el(tag, cls, html) { return DL.h(tag, cls, html); }
function tierCn(t) { return BoardKit.tierCn(t); }
function myTier() {
  var t = S.me && S.me.progress ? S.me.progress.tier : '';
  return BoardKit.TIER_CN[t] ? t : 'common';
}
function myPublicId() {
  return (S.me && S.me.publicId) || DL.Session.publicId() || '';
}
function scopeQuery() { return S.scope === 'tier' ? ('tier:' + myTier()) : 'global'; }
function keyOf(r) { return String(r.publicId) + '@' + r.rank; }

/* --------------------------------------------------------------- 数据 */
function load(reset) {
  if (S.loading) return;
  if (reset) {
    S.rows = []; S.offset = 0; S.hasMore = true; S.open = null; S.err = ''; S.scrollTop = 0;
  }
  S.loading = true;
  render();
  var q = '/api/v1/leaderboard?scope=' + encodeURIComponent(scopeQuery()) +
          '&order=' + S.order + '&offset=' + S.offset + '&limit=' + LIMIT;
  DL.get(q, { silent: true }).then(function (r) {
    S.loading = false;
    if (!r.ok) {
      S.err = r.error ? ((r.error.code || '') + ' ' + (r.error.message || '')).trim() : ('HTTP ' + r.status);
      render();
      return;
    }
    var d = r.data || {};
    var got = d.rows || [];
    S.rows = S.offset === 0 ? got : S.rows.concat(got);
    S.offset = S.rows.length;
    S.total = DL.num(d.total, S.rows.length);
    S.hasMore = d.hasMore === true;
    S.self = d.self || null;
    render();
  });
}
function loadMore() { if (!S.loading && S.hasMore) load(false); }

function setOrder(o) {
  if (S.order === o) return;
  S.order = o;
  load(true);
}
function setScope(sc) {
  if (S.scope === sc) return;
  S.scope = sc;
  load(true);
}
function toggleOpen(r) {
  var k = keyOf(r);
  S.open = (S.open === k) ? null : k;
  render();
}

/* --------------------------------------------------------------- 片段 */
function selfBar() {
  var s = S.self;
  if (!s) {
    return '<div class="lb-self none">' +
      '<span class="k">我的名次</span>' +
      '<span class="hint">未上榜 · 打几场快速对战就会出现在这里</span>' +
    '</div>';
  }
  return '<div class="lb-self">' +
    '<span class="k">我的名次</span>' +
    '<b class="rk">#' + DL.num(s.rank, 0) + '</b>' +
    '<span class="nm">' + esc(s.nickname || '') + '</span>' +
    '<span class="spacer"></span>' +
    '<span class="tr">' + esc(tierCn(s.tier)) + '</span>' +
    '<b class="pt">' + DL.num(s.points, 0) + '</b>' +
  '</div>';
}

function rowHtml(r) {
  var me = String(r.publicId) === myPublicId();
  var cls = 'lb-row' + (r.rank <= 3 ? ' top3' : '') + (me ? ' me' : '') + (S.open === keyOf(r) ? ' open' : '');
  /* 悬停：原生 tooltip 给到达时间 + 排行 ID（点开是同一份信息的展开态） */
  var tip = '段位到达 ' + BoardKit.fmtFull(r.tierUpdatedAt) + ' · ID ' + (r.publicId || '');
  return '<div class="' + cls + '" data-row="' + esc(keyOf(r)) + '" title="' + esc(tip) + '">' +
      '<span class="rk">' + DL.num(r.rank, 0) + '</span>' +
      '<span class="nm">' + esc(r.nickname || '') + '</span>' +
      '<span class="pt">' + DL.num(r.points, 0) + '</span>' +
      '<span class="tr">' + esc(tierCn(r.tier)) + '</span>' +
    '</div>';
}
function detailHtml(r) {
  return '<div class="lb-detail">' +
      '<div class="kv"><span>段位到达</span><b>' + esc(BoardKit.fmtFull(r.tierUpdatedAt)) + '</b></div>' +
      '<div class="kv"><span>排行 ID</span><b>' + esc(r.publicId || '—') + '</b></div>' +
    '</div>';
}

function footHtml() {
  var left = '<span class="cap">' + (S.rows.length ? '点一行看段位到达时间' : '') + '</span>';
  var right;
  if (S.loading) right = '<span class="loading"><i></i>读取 …</span>';
  else if (S.hasMore) {
    right = '<span class="cap">已显示 ' + S.rows.length + ' / ' + S.total + '</span>' +
      '<button class="btn ghost sm" data-more>加载更多</button>';
  } else if (S.rows.length) right = '<span class="cap">已到榜尾 · 共 ' + S.total + ' 人</span>';
  else right = '';
  return '<div class="lb-foot">' + left + '<span class="spacer"></span>' + right + '</div>';
}

/* --------------------------------------------------------------- 渲染 */
function render() {
  var host = S.host;
  if (!host) return;
  var prev = host.querySelector('.lb-list');
  if (prev) S.scrollTop = prev.scrollTop;

  var page = el('div', 'page');
  var body;
  if (S.err && !S.rows.length) {
    body = '<div class="lb-empty">' +
        '<div class="lb-err">读取失败：' + esc(S.err) + '</div>' +
        '<button class="btn ghost sm" data-retry>重试</button>' +
      '</div>';
  } else if (!S.rows.length && !S.loading) {
    body = '<div class="lb-empty">' +
        '<div class="big">这个榜还没有人</div>' +
        '<div>打几场快速对战就会出现在这里</div>' +
      '</div>';
  } else {
    var list = S.rows.map(function (r) {
      return rowHtml(r) + (S.open === keyOf(r) ? detailHtml(r) : '');
    }).join('');
    body = '<div class="lb-head">' +
        '<span class="cap">名次</span><span class="cap">昵称</span>' +
        '<span class="cap">积分</span><span class="cap">段位</span>' +
      '</div>' +
      '<div class="lb-list scroll">' + list + '</div>';
  }

  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">排行榜</span>' +
      '<span class="cap">' + (S.scope === 'tier' ? (esc(tierCn(myTier())) + ' 段位榜') : '全服榜') +
        ' · ' + (S.order === 'arrival' ? '按段位到达' : '按积分') + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body lb-body">' +
      '<div class="panel lb-panel">' +
        '<div class="lb-tool">' +
          '<span class="cap lbl">范围</span>' +
          '<div class="tabs">' +
            '<button class="tab' + (S.scope === 'global' ? ' on' : '') + '" data-scope="global">全服</button>' +
            '<button class="tab' + (S.scope === 'tier' ? ' on' : '') + '" data-scope="tier">' +
              esc(tierCn(myTier())) + '段位</button>' +
          '</div>' +
          '<span class="spacer"></span>' +
          '<span class="cap lbl">排序</span>' +
          '<div class="tabs">' +
            '<button class="tab' + (S.order === 'points' ? ' on' : '') + '" data-order="points">积分</button>' +
            '<button class="tab' + (S.order === 'arrival' ? ' on' : '') + '" data-order="arrival">段位到达</button>' +
          '</div>' +
        '</div>' +
        selfBar() +
        body +
        footHtml() +
      '</div>' +
    '</div>';

  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);

  /* 事件 */
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  Array.prototype.forEach.call(page.querySelectorAll('[data-scope]'), function (b) {
    b.addEventListener('click', function () { setScope(b.getAttribute('data-scope')); });
  });
  Array.prototype.forEach.call(page.querySelectorAll('[data-order]'), function (b) {
    b.addEventListener('click', function () { setOrder(b.getAttribute('data-order')); });
  });
  var more = page.querySelector('[data-more]');
  if (more) more.addEventListener('click', loadMore);
  var retry = page.querySelector('[data-retry]');
  if (retry) retry.addEventListener('click', function () { load(true); });

  var listEl = page.querySelector('.lb-list');
  if (listEl) {
    listEl.scrollTop = S.scrollTop;
    listEl.addEventListener('scroll', function () {
      S.scrollTop = listEl.scrollTop;
      /* 滚到底再追加（留 48px 余量，避免"差一点点不触发"） */
      if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 48) loadMore();
    });
    Array.prototype.forEach.call(listEl.querySelectorAll('[data-row]'), function (rowEl) {
      rowEl.addEventListener('click', function () {
        var r = S.rows.filter(function (x) { return keyOf(x) === rowEl.getAttribute('data-row'); })[0];
        if (r) toggleOpen(r);
      });
    });
  }
}

/* --------------------------------------------------------------- 生命周期 */
/* mount(host, query)：支持 #/leaderboard?order=arrival|points&scope=global|tier
   —— 同一页面同一套控件，只是初始态不同（方便带着上下文进来/截图核对），
   不加任何额外按钮。 */
function mount(host, query) {
  var q = String(query || '');
  S.host = host;
  S.order = /(?:^|&)order=arrival/.test(q) ? 'arrival' : 'points';
  S.scope = /(?:^|&)scope=tier/.test(q) ? 'tier' : 'global';
  S.err = '';
  S.open = null;
  S.scrollTop = 0;

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">排行榜</span><span class="spacer"></span></div>' +
    '<div class="page-body lb-body"><div class="loading" style="flex:1 1 auto;align-items:center;justify-content:center;">' +
      '<i></i>读取榜单 …</div></div>';
  host.appendChild(page);

  /* 先拿自己的段位（决定「本段位」是谁 + 自己那一行高亮），再拉榜 */
  DL.fetchMe({ silent: true }).then(function (r) {
    if (r.ok) S.me = r.data;
    if (!S.host) return;
    load(true);
  });
}
function unmount() { S.host = null; }

window.Leaderboard = { mount: mount, unmount: unmount };
return window.Leaderboard;
})();
