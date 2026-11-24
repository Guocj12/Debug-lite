/* =====================================================================
   account.js —— 设置（#/settings）与个人资料（#/profile）
   ---------------------------------------------------------------------
   设置页三块，一屏放下、不用滚：账号（昵称 / 改密码）· 会话（退出登录）· 关于（版本）。
   个人资料页只讲"我是谁"：头像 / 昵称 / 段位 / 积分 / 胜负，不再放第二个入口。

   接口契约（2026-11-15 curl 实测，含入参与真实返回）：
     GET /api/v1/me
       → { nickname:'Roster01', publicId:'u_052270fc',
           progress:{ tier:'common', peakTier:'common', batchesPlayed, batchesPromoted },
           rating:{ points:33, peakPoints:98, games:36, wins:16, losses:20, draws:0 },
           record:{ stats:{ attack:{wins,losses,draws}, defense:{...} }, unread:{attack,defense,fromSeq} },
           pool:{ inPool, drawnCount }, flags:{ unverifiedLoadout, isBot, isAdmin } }

     PUT /api/v1/me/nickname  body {nickname}
       · 规则 1~16 字符（服务端 archive.isValidNickname + nicknameMax）
       → { nickname, publicId }
       · 空/超长 → 400 { code:'bad_request', message:'昵称需 1~16 字符' }
       实测：{"nickname":"Roster02x"} → {"nickname":"Roster02x","publicId":"u_05ec66a0"}

     POST /api/v1/auth/change-password  body {oldPassword, newPassword}
       · POST /api/v1/auth/password 是同一处理器的另一条路径（两条都通；PUT 不通 → 404）
       · body 也接受 snake_case（old_password/new_password）
       · 新密码 8~72 字符（auth.validatePassword）
       → { changed:true, revokedOthers:4, keepSession:true }   ← 当前会话保留，不用重新登录
       · 原密码错 → **HTTP 401** { code:'invalid_credentials', message:'原密码错误' }
         ⚠ 必须带 noAuthRedirect：core.js 的 api() 见到 401 会清会话并踢回登录页，
           而这里 401 只是"原密码填错"，不是会话失效（否则用户一填错密码就被登出）。
       · 新密码太短 → 400 { code:'weak_password', message:'密码长度需 8~72 字符（实际 N）' }

     POST /api/v1/auth/logout     body {}  → { revoked:true }；之后该 token 再访问 /me → 401

     GET  /api/v1/health          → { status:'ok', version:'3.1.0-beta.1', channel:'beta', buildAt:'…' }
                                       ← 版本号/构建时间取这里，不写死（单一来源 server/data/version.json）
   ===================================================================== */
'use strict';

var Account = (function () {

/* --------------------------------------------------------------- 共用 */
function esc(s) { return DL.esc(s); }
function el(tag, cls, html) { return DL.h(tag, cls, html); }
function tierCn(t) { return BoardKit.tierCn(t); }
function msgOf(r) {
  if (r && r.error && r.error.message) return r.error.message;      /* 服务端文案原样显示 */
  if (r && r.error && r.error.code) return r.error.code;
  return '请求失败';
}

/* ================================================================ 设置 */
/* nickVal/oldVal/newVal：重画时把用户已经敲进去的内容原样放回
   （改密码失败最常见的下一步就是重填原密码，被清空会很烦） */
var S = {
  host: null, me: null, version: '', channel: '', buildAt: null, busy: false,
  nickMsg: null, pwMsg: null, outMsg: null,
  nickVal: null, oldVal: '', newVal: ''
};

/* 构建时间：ISO(UTC) → `2026-11-24 13:00 UTC`；解析失败原样显示，绝不显示 NaN */
function fmtBuildAt(iso) {
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' UTC';
}

function loadSettings() {
  return Promise.all([
    DL.fetchMe({ silent: true }),
    DL.get('/api/v1/health', { silent: true })
  ]).then(function (rs) {
    var meR = rs[0], hR = rs[1];
    if (meR.ok) S.me = meR.data;
    if (hR.ok && hR.data) {
      S.version = String(hR.data.version || '');
      S.channel = String(hR.data.channel || '');
      S.buildAt = hR.data.buildAt || null;
    }
    renderSettings();
  });
}

function setMsg(kind, cls, text) {
  S[kind] = cls ? { cls: cls, text: text } : null;
}
function msgHtml(kind) {
  var m = S[kind];
  return '<div class="set-msg' + (m && m.cls ? ' ' + m.cls : '') + '">' + esc(m ? m.text : '') + '</div>';
}

function saveNickname(input) {
  if (S.busy) return;
  var nick = String(input.value || '').trim();
  S.nickVal = nick;
  if (!nick) { setMsg('nickMsg', 'err', '昵称不能为空'); renderSettings(); return; }
  if (nick === (S.me ? S.me.nickname : '')) { setMsg('nickMsg', null, ''); S.nickVal = null; renderSettings(); return; }
  S.busy = true;
  setMsg('nickMsg', null, '保存中 …');
  renderSettings();
  DL.api('/api/v1/me/nickname', { method: 'PUT', body: { nickname: nick }, silent: true }).then(function (r) {
    S.busy = false;
    if (!r.ok) {
      setMsg('nickMsg', 'err', '昵称没有保存');
      renderSettings();                     /* nickVal 仍是用户填的内容 */
      return;
    }
    if (S.me) S.me.nickname = r.data.nickname || nick;
    S.nickVal = null;
    setMsg('nickMsg', 'ok', '昵称已更新');
    /* 主界面/排行榜读的是同一个 /me，缓存作废后下次进入就是新昵称 */
    DL.invalidate(['me']);
    DL.bus.emit('me', S.me);
    renderSettings();
  });
}

function changePassword(oldEl, newEl) {
  if (S.busy) return;
  var oldP = String(oldEl.value || '');
  var newP = String(newEl.value || '');
  if (!oldP || !newP) { setMsg('pwMsg', 'err', '原密码和新密码都要填'); renderSettings(); return; }
  S.busy = true;
  setMsg('pwMsg', null, '提交中 …');
  renderSettings();
  /* noAuthRedirect：401 在这里表示"原密码错误"，不能当成会话失效 */
  DL.post('/api/v1/auth/change-password', { oldPassword: oldP, newPassword: newP },
    { silent: true, noAuthRedirect: true }).then(function (r) {
    S.busy = false;
    if (!r.ok) { setMsg('pwMsg', 'err', '密码没有改成'); renderSettings(); return; }
    S.oldVal = ''; S.newVal = '';          /* 成功了才清空，失败保留输入 */
    setMsg('pwMsg', 'ok', '密码已修改');
    renderSettings();
  });
}

function logout() {
  if (S.busy) return;
  S.busy = true;
  setMsg('outMsg', null, '正在退出 …');
  renderSettings();
  DL.post('/api/v1/auth/logout', {}, { silent: true }).then(function () {
    S.busy = false;
    DL.Session.clear();
    DL.invalidate();
    /* battle.html 有自己的命名空间；不清会留着一个已吊销的 token（下次进战斗屏要重走鉴权） */
    try {
      localStorage.removeItem('dl.battle.token');
      localStorage.removeItem('dl.battle.publicId');
    } catch (e) { /* 隐私模式忽略 */ }
    DL.toast('已退出登录', 'ok');
    DL.Router.go('login', true);
  });
}

function renderSettings() {
  var host = S.host;
  if (!host) return;
  var nickVal = S.nickVal === null ? ((S.me && S.me.nickname) || '') : S.nickVal;
  var me = S.me || {};
  var prog = me.progress || {};
  var rating = me.rating || {};

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">设置</span>' +

      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body set-body">' +
      '<div class="set-grid">' +

        /* ---------------- 账号 ---------------- */
        '<div class="panel set-panel">' +
          '<div class="set-h"><span class="t">账号</span></div>' +
          '<div class="set-sub">' +
            (prog.tier ? esc(tierCn(prog.tier)) + ' · ' + DL.num(rating.points, 0) + ' 分' : '') +
          '</div>' +

          '<div class="set-row">' +
            '<div class="field"><label>昵称</label>' +
              '<input id="set-nick" class="input" maxlength="16" spellcheck="false" value="' + esc(nickVal) + '"></div>' +
            '<button class="btn primary" data-save-nick' + (S.busy ? ' disabled' : '') + '>保存</button>' +
          '</div>' +
          msgHtml('nickMsg') +

          '<div class="rule"></div>' +

          '<div class="set-h"><span class="cap">修改密码</span><span class="spacer"></span></div>' +
          '<div class="set-row">' +
            '<div class="field"><label>原密码</label>' +
              '<input id="set-old" class="input" type="password" autocomplete="current-password" maxlength="72" value="' + esc(S.oldVal) + '"></div>' +
            '<div class="field"><label>新密码</label>' +
              '<input id="set-new" class="input" type="password" autocomplete="new-password" maxlength="72" value="' + esc(S.newVal) + '"></div>' +
          '</div>' +
          '<div class="set-acts"><button class="btn ghost" data-pw' + (S.busy ? ' disabled' : '') + '>改密码</button></div>' +
          msgHtml('pwMsg') +
        '</div>' +

        '<div style="display:flex;flex-direction:column;gap:14px;">' +

          /* ---------------- 会话 ---------------- */
          '<div class="panel set-panel">' +
            '<div class="set-h"><span class="t">会话</span></div>' +
            '<div class="set-kv"><span class="k">当前账号</span>' +
              '<span class="v">' + esc(me.nickname || me.publicId || '—') + '</span>' +
              '<span class="spacer"></span></div>' +
            '<button class="btn danger" data-logout style="width:100%;"' + (S.busy ? ' disabled' : '') + '>退出登录</button>' +
            msgHtml('outMsg') +
          '</div>' +

          /* ---------------- 关于 ---------------- */
          '<div class="panel set-panel">' +
            '<div class="set-h"><span class="t">关于</span></div>' +
            '<div class="set-kv"><span class="k">版本</span>' +
              '<span class="v">v' + esc(S.version || '—') +
              (S.channel ? ' · ' + esc(S.channel) : '') + '</span>' +
              '<span class="spacer"></span></div>' +
            '<div class="set-kv"><span class="k">构建时间</span>' +
              '<span class="v">' + esc(fmtBuildAt(S.buildAt)) + '</span>' +
              '<span class="spacer"></span></div>' +
            /* Beta 横幅被关掉后从这里的入口恢复（横幅关闭状态在 localStorage） */
            '<div class="set-acts" style="margin-top:8px;">' +
              '<button class="btn ghost sm" data-beta-show>重新显示顶部 Beta 提示</button>' +
            '</div>' +
          '</div>' +

        '</div>' +
      '</div>' +
    '</div>';

  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);

  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  var nickEl = page.querySelector('#set-nick');
  var oldEl = page.querySelector('#set-old');
  var newEl = page.querySelector('#set-new');
  /* 输入内容存进状态：任何一次重画都不会把用户敲的字弄丢 */
  nickEl.addEventListener('input', function () { S.nickVal = nickEl.value; });
  oldEl.addEventListener('input', function () { S.oldVal = oldEl.value; });
  newEl.addEventListener('input', function () { S.newVal = newEl.value; });
  page.querySelector('[data-save-nick]').addEventListener('click', function () { saveNickname(nickEl); });
  nickEl.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') saveNickname(nickEl); });
  page.querySelector('[data-pw]').addEventListener('click', function () { changePassword(oldEl, newEl); });
  [oldEl, newEl].forEach(function (i) {
    i.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') changePassword(oldEl, newEl); });
  });
  page.querySelector('[data-logout]').addEventListener('click', logout);
  var betaBtn = page.querySelector('[data-beta-show]');
  if (betaBtn) {
    betaBtn.addEventListener('click', function () {
      if (window.BetaBadge && typeof BetaBadge.show === 'function') BetaBadge.show();
      DL.toast('Beta 提示已恢复', 'ok');
    });
  }
}

function mountSettings(host) {
  S.host = host;
  S.me = null;
  S.version = '';
  S.channel = '';
  S.buildAt = null;
  S.busy = false;
  S.nickMsg = null; S.pwMsg = null; S.outMsg = null;
  S.nickVal = null; S.oldVal = ''; S.newVal = '';
  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">设置</span><span class="spacer"></span></div>' +
    '<div class="page-body set-body"><div class="loading" style="flex:1 1 auto;align-items:center;justify-content:center;">' +
      '<i></i>读取账号 …</div></div>';
  host.appendChild(page);
  loadSettings();
}
function unmountSettings() { S.host = null; }

/* ============================================================ 个人资料 */
var P = { host: null, me: null };

function renderProfile() {
  var host = P.host;
  if (!host) return;
  var me = P.me || {};
  var prog = me.progress || {};
  var rating = me.rating || {};
  var games = DL.num(rating.games, 0);
  var wins = DL.num(rating.wins, 0);
  var losses = DL.num(rating.losses, 0);
  var draws = DL.num(rating.draws, 0);
  var nick = String(me.nickname || me.publicId || '—');
  var initial = nick.charAt(0);

  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">个人资料</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>' +
    '<div class="page-body prof-body">' +
      '<div class="panel prof-panel">' +
        '<div class="prof-top">' +
          '<div class="prof-av">' + esc(initial) + '</div>' +
          '<div class="prof-id">' +
            '<div class="nm">' + esc(nick) + '</div>' +
            '<div class="meta">' +
              '<span class="prof-chip">' + esc(tierCn(prog.tier)) + '</span>' +
              '<span class="prof-chip cy">' + DL.num(rating.points, 0) + ' 分</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="prof-stats">' +
          '<div class="prof-stat w"><span class="k">胜</span><b>' + wins + '</b></div>' +
          '<div class="prof-stat l"><span class="k">负</span><b>' + losses + '</b></div>' +
          '<div class="prof-stat d"><span class="k">平</span><b>' + draws + '</b></div>' +
          '<div class="prof-stat"><span class="k">胜率</span><b>' + esc(BoardKit.winRate(wins, games)) + '</b></div>' +
        '</div>' +
        '<div class="set-kv"><span class="k">最高段位</span>' +
          '<span class="v">' + esc(tierCn(prog.peakTier || prog.tier)) + '</span>' +
          '<span class="spacer"></span>' +
          '<span class="cap">共 ' + games + ' 场</span></div>' +
      '</div>' +
    '</div>';

  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(page);
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
}

function mountProfile(host) {
  P.host = host;
  P.me = null;
  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head"><span class="t">个人资料</span><span class="spacer"></span></div>' +
    '<div class="page-body prof-body"><div class="loading" style="align-items:center;justify-content:center;">' +
      '<i></i>读取档案 …</div></div>';
  host.appendChild(page);
  DL.fetchMe({ silent: true }).then(function (r) {
    if (!P.host) return;
    if (!r.ok) {
      P.me = {};
      renderProfile();
      var errEl = P.host.querySelector('.prof-stats');
      if (errEl) errEl.parentNode.insertAdjacentHTML('beforeend',
        '<div class="set-msg err">读取失败</div>');
      return;
    }
    P.me = r.data;
    renderProfile();
  });
}
function unmountProfile() { P.host = null; }

window.Settings = { mount: mountSettings, unmount: unmountSettings };
window.Profile = { mount: mountProfile, unmount: unmountProfile };
return { Settings: window.Settings, Profile: window.Profile };
})();
