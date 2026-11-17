/* =====================================================================
   pages.js —— 登录页 + 独立页（仓库/落位/其它待开发页）
   ---------------------------------------------------------------------
   登录：POST /api/v1/auth/register {username,password} → {token,publicId,playerId,isAdmin?}
         POST /api/v1/auth/login    {username,password} → 同上
         成功：token/publicId 落 localStorage（DL.Session）→ #/hub
   其它页：本批只落位（骨架验证），每个页就是一次 DL.Router.add，后续批次替换 mount 即可。
   设计约束：一屏一件事；不做新手引导/教程遮罩；主操作醒目、次操作描边弱化。
   ===================================================================== */
'use strict';

var Pages = (function () {

function el(tag, cls, html) { return DL.h(tag, cls, html); }

/* --------------------------------------------------------------- 登录 */
function loginPage(host) {
  var mode = 'login';           /* login | register */
  var wrap = el('div', 'layer');
  wrap.style.cssText = 'display:flex;align-items:center;justify-content:center;';
  wrap.innerHTML =
    '<canvas id="login-bg" width="1280" height="720" style="position:absolute;inset:0;"></canvas>';

  var card = el('div', 'panel');
  card.style.cssText = 'position:relative;width:420px;padding:26px 28px 22px;--cut:14px;--fill:rgba(6,10,18,.94);--line:#2f6f92;';
  card.innerHTML =
    '<div class="cap cy" style="letter-spacing:6px;">DEBUG LITE</div>' +
    '<div id="lg-title" style="font-size:17px;letter-spacing:6px;color:#eafeff;margin:8px 0 2px;">登录</div>' +
    '<div style="height:1px;background:linear-gradient(to right,var(--cyan),transparent);margin:10px 0 18px;"></div>' +
    '<div style="display:flex;flex-direction:column;gap:12px;">' +
      '<div class="field"><label>用户名</label>' +
        '<input id="lg-user" class="input" autocomplete="username" spellcheck="false" maxlength="32"></div>' +
      '<div class="field"><label>密码</label>' +
        '<input id="lg-pass" class="input" type="password" autocomplete="current-password" maxlength="64"></div>' +
      '<div class="form-err" id="lg-err"></div>' +
      '<button class="btn primary lg" id="lg-go" style="width:100%;">进入</button>' +
      '<div style="display:flex;align-items:center;gap:8px;margin-top:2px;">' +
        '<span class="cap" id="lg-hint">还没有账号？</span>' +
        '<button class="btn ghost sm" id="lg-sw">注册</button>' +
        '<span class="cap" style="margin-left:auto;" id="lg-status"></span>' +
      '</div>' +
      (DL.FILE_MODE
        ? '<div class="cap" style="margin-top:6px;color:#4c6474;">file:// 直开 · 接口需经 http://127.0.0.1:3000 访问</div>'
        : '') +
    '</div>';
  wrap.appendChild(card);
  host.appendChild(wrap);

  var userEl = card.querySelector('#lg-user');
  var passEl = card.querySelector('#lg-pass');
  var errEl = card.querySelector('#lg-err');
  var goEl = card.querySelector('#lg-go');
  var swEl = card.querySelector('#lg-sw');
  var hintEl = card.querySelector('#lg-hint');
  var titleEl = card.querySelector('#lg-title');
  var statEl = card.querySelector('#lg-status');

  paintLoginBg(card.parentNode.querySelector('#login-bg'));

  function setMode(m) {
    mode = m;
    var reg = m === 'register';
    titleEl.textContent = reg ? '注册' : '登录';
    goEl.textContent = reg ? '创建账号' : '进入';
    hintEl.textContent = reg ? '已有账号？' : '还没有账号？';
    swEl.textContent = reg ? '登录' : '注册';
    errEl.textContent = '';
    userEl.focus();
  }
  swEl.addEventListener('click', function () { setMode(mode === 'login' ? 'register' : 'login'); });

  function submit() {
    var u = userEl.value.trim();
    var p = passEl.value;
    errEl.textContent = '';
    if (!u || !p) { errEl.textContent = '用户名和密码都要填'; return; }
    goEl.disabled = true;
    statEl.textContent = '…';
    var path = mode === 'register' ? '/api/v1/auth/register' : '/api/v1/auth/login';
    DL.post(path, { username: u, password: p }, { silent: true }).then(function (r) {
      goEl.disabled = false;
      statEl.textContent = '';
      if (!r.ok) {
        var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
        errEl.textContent = m;
        return;
      }
      DL.Session.set(r.data);
      if (r.data.isAdmin) DL.bus.emit('admin', true);
      /* 会话变了，缓存全清，避免带着上一个人的仓库 */
      DL.invalidate();
      DL.toast(mode === 'register' ? '账号已创建' : ('欢迎回来 ' + (r.data.publicId || '')), 'ok');
      if (location.hash === '#/hub') DL.Router.render();
      else DL.Router.go('hub');
    });
  }
  goEl.addEventListener('click', submit);
  [userEl, passEl].forEach(function (i) {
    i.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
  });
  setTimeout(function () { userEl.focus(); }, 30);
}

/* 登录页背景：与主界面同一套天空/地平线，但不画操作元素（避免抢主操作的注意力） */
function paintLoginBg(cv) {
  if (!cv) return;
  var g = cv.getContext('2d');
  var P = window.PXD;
  var W2 = 1280, H2 = 720;
  for (var y = 0; y < H2; y += 2) {
    var t = y / H2;
    g.fillStyle = P.mixC('#04060e', '#160a20', Math.pow(t, 1.6));
    g.fillRect(0, y, W2, 2);
  }
  var cx = 640, cy = 320;
  for (var i = 6; i >= 1; i--) {
    var rr = 150 + i * 34;
    g.fillStyle = 'rgba(62,242,255,' + (0.010 * i).toFixed(3) + ')';
    for (var yy = -rr; yy <= rr; yy++) {
      var w = Math.floor(Math.sqrt(Math.max(0, rr * rr - yy * yy)));
      g.fillRect(cx - w, cy + yy, w * 2, 1);
    }
  }
  for (var j = 5; j >= 1; j--) {
    var rr2 = 96 + j * 26;
    g.fillStyle = 'rgba(255,42,212,' + (0.009 * j).toFixed(3) + ')';
    for (var yy2 = -rr2; yy2 <= rr2; yy2++) {
      var w2 = Math.floor(Math.sqrt(Math.max(0, rr2 * rr2 - yy2 * yy2)));
      g.fillRect(cx - w2, cy + yy2, w2 * 2, 1);
    }
  }
  g.fillStyle = 'rgba(62,242,255,0.14)';
  g.fillRect(0, 486, W2, 1);
  for (var i2 = -10; i2 <= 10; i2++) {
    g.fillStyle = 'rgba(62,242,255,' + (0.03 + 0.02 * (1 - Math.abs(i2) / 10)).toFixed(3) + ')';
    g.fillRect(640 + i2 * 34, 500, 1, 220);
  }
  for (var i3 = 0; i3 < 3; i3++) {
    g.fillStyle = 'rgba(120,170,210,0.12)';
    g.fillRect(36 + i3 * 8, 104, 4, 1);
    g.fillRect(1240 - i3 * 8, 104, 4, 1);
  }
  g.fillStyle = 'rgba(120,170,210,0.16)';
  g.fillRect(36, 110, 1208, 1);
  g.fillRect(400, 630, 480, 1);
}

/* --------------------------------------------------------- 独立仓库页 */
function warehousePage(host) {
  var page = el('div', 'page');
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">仓库</span>' +
      '<span class="cap" id="wh-sub"></span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" id="wh-back">← 主界面</button>' +
    '</div>' +
    '<div class="page-body"><div id="wh-host" style="display:flex;flex-direction:column;min-height:0;flex:1 1 auto;"></div></div>';
  host.appendChild(page);
  page.querySelector('#wh-back').addEventListener('click', function () { DL.Router.go('hub'); });
  var sub = page.querySelector('#wh-sub');
  Warehouse.mount(page.querySelector('#wh-host'), {
    embedded: false,
    onChanged: function () { DL.invalidate(['warehouse', 'me', 'configs']); }
  });
  DL.fetchWarehouse({}).then(function (r) {
    if (!r.ok) return;
    var c = r.data.counts || {};
    var total = Object.keys(c).reduce(function (a, k) { return a + (c[k] || 0); }, 0);
    sub.textContent = total + ' 件';
  });
}

/* --------------------------------------------------------- 待开发页壳 */
/* 后续批次：把 note 换成真实内容即可，路由与外壳不用再动 */
function stubPage(title, note, api) {
  return function (host) {
    var page = el('div', 'page');
    page.innerHTML =
      '<div class="page-head">' +
        '<span class="t">' + DL.esc(title) + '</span>' +
        '<span class="spacer"></span>' +
        '<button class="btn ghost sm" data-back>← 主界面</button>' +
      '</div>' +
      '<div class="page-body">' +
        '<div class="panel" style="flex:1 1 auto;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;--cut:14px;">' +
          '<div style="letter-spacing:4px;color:#eafeff;font-size:14px;">' + DL.esc(note) + '</div>' +
          '<div class="cap">' + DL.esc(api) + '</div>' +
        '</div>' +
      '</div>';
    page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
    host.appendChild(page);
  };
}

window.Pages = {
  login: loginPage,
  warehouse: warehousePage,
  stub: stubPage
};
return window.Pages;
})();
