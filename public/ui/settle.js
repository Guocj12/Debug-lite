/* =====================================================================
   settle.js —— 结算屏（#/settle）
   ---------------------------------------------------------------------
   什么时候进来：战斗承载（#/battle）收到 battle.html 的 {type:'battle:end'} 之后。
   一屏一件事：**这场的结果**。一条视线从上到下：
     胜负大字 → 双方积分（数字滚动）→ 一行对局细节 → 本场掉落 → 两个操作

   数据源（全部真实，2026-11-15 curl 核对）：
     主   BattleEmbed.store ← POST /api/v1/quick/run 的返回摘要（字段清单见 quick.js 文件头）
     补   GET /api/v1/me → nickname / progress.tier（quick/run 的 self 只有 playerId，没有昵称）
     校   GET /api/v1/me/records?limit=20
          → {records:[{battleId, seq, mode:'quick'|'ranked', role, opponentPublicId, mySide,
                       result:'win'|'loss'|'draw', reason, ticks, pointsDelta,
                       tierBefore, tierAfter, seed, at, seen}], since, latestSeq, limit, unread, maxSeq}
          按 battleId join：锦标赛单场回放没有 pointsDelta → 只能从这里取；
          tierBefore≠tierAfter 时补一句段位变化。
     掉落  quick/run 的 drops[]：{uid, kind:'package', packageKind, name, quality, qualityPercent}
          → IconKit.describe + paint（与仓库/开箱同一套动态图标引擎）
   ===================================================================== */
'use strict';

var Settle = (function () {

var PHASE_CN = { role: '击倒角色', base: '摧毁基地', timeout: '时间到', draw: '平局判定' };

var S = {
  host: null, run: null, raf: 0, last: 0, icons: [],
  selfDeltaEl: null, selfAfterEl: null, oppDeltaEl: null, oppAfterEl: null, recEl: null
};

function el(tag, cls, html) { return DL.h(tag, cls, html); }
function sign(v) { return v > 0 ? '+' + v : String(v); }
function dcls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }
function tierCn(t) { return BattleEmbed.TIER_CN[t] || t || '—'; }
function numOr(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

/* 结果口径：quick/run 的 winner 是绝对的 p1/p2/draw，请求者恒为 p1；
   锦标赛单场回放优先用战绩里的 result（服务端口径） */
function verdictOf(run) {
  if (!run) return 'draw';
  if (run.result === 'win' || run.result === 'loss' || run.result === 'draw') return run.result;
  if (run.winner === 'draw') return 'draw';
  return run.winner === (run.mySide || 'p1') ? 'win' : 'loss';
}
function verdictText(v) { return v === 'win' ? '胜利' : (v === 'loss' ? '失败' : '平局'); }

/* ------------------------------------------------------------ 数字滚动 */
/* 积分变化必须动起来：先停在 before，再滚到 after（easeOutCubic，720ms） */
function rollTo(node, from, to, ms) {
  if (!node) return;
  if (from === to) { node.textContent = String(to); return; }
  var t0 = 0;
  function step(now) {
    if (!t0) t0 = now;
    var k = Math.min(1, (now - t0) / ms);
    var e = 1 - Math.pow(1 - k, 3);
    node.textContent = String(Math.round(from + (to - from) * e));
    if (k < 1 && node.parentNode) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* --------------------------------------------------------- 掉落动态图标 */
function dropCard(it, i) {
  var q = it.quality || 'common';
  var IK = window.IconKit;
  var col = (IK && IK.QCOL[q]) || '#9aa';
  var card = el('div', 'drop q-' + q);
  card.style.cssText = '--qc:' + col + ';animation-delay:' + (i * 0.09).toFixed(2) + 's;';
  var size = 66;
  var k = DL.uiScale ? DL.uiScale() : 1;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(size * k);
  cvs.height = Math.round(size * k);
  cvs.style.cssText = 'width:' + size + 'px;height:' + size + 'px;display:block;';
  var desc = IK.describe(it);
  var g = cvs.getContext('2d');
  var paint = function (t) { IK.paint(g, cvs.width, cvs.height, desc, t); };
  paint(0);
  S.icons.push(paint);
  card.appendChild(cvs);
  var txt = el('div', 'txt');
  var pct = numOr(it.qualityPercent, null);
  txt.innerHTML =
    '<div class="nm">' + DL.esc(it.name || '物品') + '</div>' +
    '<div class="q" style="color:' + col + '">' +
      DL.esc((IK && IK.QNAME && IK.QNAME[q]) || q) + (pct === null ? '' : ' · ' + pct + '%') +
    '</div>';
  card.appendChild(txt);
  return card;
}

function iconTick(now) {
  if (!S.host || !document.body.contains(S.host)) { S.raf = 0; S.last = 0; return; }
  S.raf = requestAnimationFrame(iconTick);
  var dt = S.last ? now - S.last : 16;
  S.last = now;
  if (dt > 60) dt = 60;
  for (var i = 0; i < S.icons.length; i++) { try { S.icons[i](now / 1000); } catch (e) { } }
}

/* ------------------------------------------------------------- 页面 */
function mount(host) {
  S.host = host;
  S.icons = [];
  var run = BattleEmbed.store.get();

  if (!run) {                                   /* 直链/刷新进来：没有对局摘要 */
    var page0 = el('div', 'page');
    page0.innerHTML =
      '<div class="page-head"><span class="t">结算</span><span class="spacer"></span></div>' +
      '<div class="page-body"><div class="empty" style="flex:1 1 auto;gap:14px;">' +
        '<div>还没有可结算的对局</div>' +
        '<button class="btn primary lg" data-hub>回主界面</button>' +
      '</div></div>';
    host.appendChild(page0);
    page0.querySelector('[data-hub]').addEventListener('click', function () {
      /* 本场（如果有）可能发过掉落到仓库 → warehouse 缓存一起作废 */
      DL.invalidate(['warehouse', 'me', 'configs']);
      DL.Router.go('hub');
    });
    return;
  }
  S.run = run;

  var v = verdictOf(run);
  var source = run.source === 'ranked' ? 'ranked' : 'quick';
  var self = run.self || {};
  var opp = run.opponent || {};
  /* quick/run 一定带 pointsBefore/After/delta；锦标赛单场回放没这些字段 → 显示 —，等战绩补 */
  var sBefore = numOr(self.pointsBefore, null);
  var sAfter = numOr(self.pointsAfter, null);
  var sDelta = numOr(self.delta, null);
  var oBefore = numOr(opp.pointsBefore, null);
  var oAfter = numOr(opp.pointsAfter, null);
  var oDelta = numOr(opp.delta, null);
  var dash = '—';

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">结算</span>' +
      '<span class="cap">' + (source === 'ranked' ? 'RANKED · 单场回放' : 'QUICK MATCH') + '</span>' +
      '<span class="spacer"></span>' +
      '<span class="cap">' + DL.esc(run.replayId ? ('对局 ' + run.replayId) : '') + '</span>' +
    '</div>' +
    '<div class="page-body settle-body">' +

      '<div class="settle-verdict ' + v + '">' +
        '<div class="sv-main">' + verdictText(v) + '</div>' +
        '<div class="sv-sub">' +
          '<b data-self-name>' + DL.esc(self.nickname || '我') + '</b>' +
          '<span class="cap">vs</span>' +
          '<b>' + DL.esc(opp.nickname || '对手') + '</b>' +
          (opp.tier ? '<span class="cap">· ' + DL.esc(tierCn(opp.tier)) + '</span>' : '') +
        '</div>' +
      '</div>' +

      (source === 'ranked'
        /* 排位不改积分（D-133 双轨）：这里没有"积分变化"可言，只留一行口径说明 + 战绩，
           不摆两个 — → — 的空行（那才是堆信息） */
        ? '<div class="settle-points ranked">' +
            '<div class="sp-note cap" data-rec>排位不改积分 · 胜负只决定晋升</div>' +
          '</div>'
        : '<div class="settle-points">' +
            '<div class="sp-row me">' +
              '<span class="sp-who">你</span>' +
              '<span class="sp-num"><b>' + (sBefore === null ? dash : sBefore) + '</b>' +
                '<i>→</i><b data-self-after>' + (sAfter === null ? dash : sAfter) + '</b></span>' +
              '<span class="sp-delta ' + (sDelta === null ? 'flat' : dcls(sDelta)) + '" data-self-delta>' +
                (sDelta === null ? dash : sign(sDelta)) + '</span>' +
            '</div>' +
            '<div class="sp-row opp">' +
              '<span class="sp-who">对手</span>' +
              '<span class="sp-num"><b>' + (oBefore === null ? dash : oBefore) + '</b>' +
                '<i>→</i><b data-opp-after>' + (oAfter === null ? dash : oAfter) + '</b></span>' +
              '<span class="sp-delta ' + (oDelta === null ? 'flat' : dcls(oDelta)) + '" data-opp-delta>' +
                (oDelta === null ? dash : sign(oDelta)) + '</span>' +
            '</div>' +
            '<div class="sp-note cap" data-rec></div>' +
          '</div>') +

      '<div class="settle-meta">' +
        '<span>帧数 <b>' + numOr(run.frames, 0) + '</b></span>' +
        '<span>tick <b>' + numOr(run.ticks, 0) + '</b></span>' +
        (run.verdictPhase ? '<span>判定 <b>' + DL.esc(PHASE_CN[run.verdictPhase] || run.verdictPhase) + '</b></span>' : '') +
      '</div>' +

      '<div class="settle-drops">' +
        '<div class="sd-head cap">' + ((run.drops && run.drops.length) ? '本场掉落' : '本场掉落 · 无') + '</div>' +
        '<div class="drops" data-drops></div>' +
      '</div>' +

      '<div class="settle-acts">' +
        (source === 'ranked'
          ? '<button class="btn primary lg" data-back-round>回到本轮</button>'
          : '<button class="btn primary lg" data-again>再打一场</button>') +
        '<button class="btn ghost" data-hub>← 回主界面</button>' +
      '</div>' +
    '</div>';
  host.appendChild(page);

  /* 掉落：有就画动态图标；没有就把空状态并进那行标题，不再多摆一句 */
  var dropBox = page.querySelector('[data-drops]');
  var drops = run.drops || [];
  if (drops.length) {
    drops.forEach(function (it, i) { dropBox.appendChild(dropCard(it, i)); });
    S.raf = requestAnimationFrame(iconTick);
  } else {
    dropBox.style.display = 'none';
  }

  /* 操作 */
  var againBtn = page.querySelector('[data-again]');
  if (againBtn) {
    againBtn.addEventListener('click', function () {
      againBtn.disabled = true;
      againBtn.textContent = '正在匹配 …';
      Quick.rerun();
    });
  }
  var backRound = page.querySelector('[data-back-round]');
  if (backRound) backRound.addEventListener('click', function () { DL.Router.go('tournament'); });
  page.querySelector('[data-hub]').addEventListener('click', function () {
    /* 任务 C：回主界面一律刷新主界面数据（段位/积分/战绩都已变）。
       ⚠ 本场掉落是**服务端真写进仓库**的（quick/run 的 drops[]），所以 warehouse
       必须一起作废 —— 旧版只 invalidate(['me','configs'])，导致"拿了包但进仓库看不到"
       （仓库面板读的是 memo 里的旧 counts）。 */
    DL.invalidate(['warehouse', 'me', 'configs']);
    DL.Router.go('hub');
  });

  /* 积分滚动 */
  S.selfAfterEl = page.querySelector('[data-self-after]');
  S.selfDeltaEl = page.querySelector('[data-self-delta]');
  S.oppAfterEl = page.querySelector('[data-opp-after]');
  S.oppDeltaEl = page.querySelector('[data-opp-delta]');
  S.recEl = page.querySelector('[data-rec]');
  if (sBefore !== null && sAfter !== null) {
    S.selfAfterEl.textContent = String(sBefore);
    setTimeout(function () { rollTo(S.selfAfterEl, sBefore, sAfter, 720); }, 140);
  }
  if (oBefore !== null && oAfter !== null) {
    S.oppAfterEl.textContent = String(oBefore);
    setTimeout(function () { rollTo(S.oppAfterEl, oBefore, oAfter, 720); }, 140);
  }

  /* 本人昵称/段位：quick/run 的 self 只有 playerId，昵称从 /me 取 */
  DL.fetchMe({ silent: true }).then(function (r) {
    if (!r.ok) return;
    var nick = r.data.nickname || '';
    var tier = (r.data.progress && r.data.progress.tier) || '';
    if (!run.self) run.self = {};
    run.self.nickname = nick;
    run.self.tier = tier;
    var node = page.querySelector('[data-self-name]');
    if (node && nick) node.textContent = nick;
    BattleEmbed.store.patch({ self: run.self });
  });

  /* 战绩核对（同一 battleId）：补单场回放的积分变化 + 段位变化 */
  DL.get('/api/v1/me/records?limit=20', { silent: true }).then(function (r) {
    if (!r.ok) return;
    var rec = (r.data.records || []).filter(function (x) { return x.battleId === run.battleId; })[0];
    if (!rec) return;
    if (sDelta === null && S.selfDeltaEl) {
      S.selfDeltaEl.textContent = sign(rec.pointsDelta);
      S.selfDeltaEl.className = 'sp-delta ' + dcls(rec.pointsDelta);
    }
    if (S.recEl) {
      var bits = [
        '战绩 ' + (rec.result === 'win' ? '胜' : rec.result === 'loss' ? '负' : '平'),
        '积分 ' + sign(rec.pointsDelta),
        '模式 ' + (rec.mode === 'ranked' ? '排位' : '快速')
      ];
      if (rec.tierBefore && rec.tierAfter && rec.tierBefore !== rec.tierAfter) {
        bits.push('段位 ' + tierCn(rec.tierBefore) + ' → ' + tierCn(rec.tierAfter));
      }
      S.recEl.textContent = bits.join(' · ');
    }
  });
}

function unmount() {
  S.host = null;
  S.run = null;
  S.icons = [];
  if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
  S.last = 0;
  S.selfAfterEl = S.selfDeltaEl = S.oppAfterEl = S.oppDeltaEl = S.recEl = null;
}

window.Settle = { mount: mount, unmount: unmount };
return window.Settle;
})();
