/* =====================================================================
   configs.js —— 出战配置页（#/configs）
   ---------------------------------------------------------------------
   数据（真实请求）：
     GET  /api/v1/me          → viewedSlotId（主界面在"看"哪份）/ battleSlot（出战）
     GET  /api/v1/me/configs  → slots[3].{slotId,name,loadout,snapshot} + activeSlotId
     GET  /api/v1/me/warehouse→ 只为把 loadout 里的 uid 翻成名字/点数（不内嵌任何假数据）
   动作：
     查看      POST /me/configs/:slotId/select    （只改"主界面显示哪份"，不动出战）
     设为出战  POST /me/configs/:slotId/activate  （服务端完整性校验，409 文案原样显示）
     重命名    PUT  /me/configs/:slotId {name, loadout, baseUpdatedAt}
   与主界面同一套状态：任何一次写操作都 invalidate(['me','configs']) 并广播 configs:changed，
   主界面（Hub）收到后重新拉取，所以两边永远看到同一个 viewedSlot / activeSlotId。
   设计：一屏三张卡，卡内只放"名字 / 角色 / 三技能 / 点数 / 是否出战"，其余收进详情行。
   ===================================================================== */
'use strict';

var Configs = (function () {

var QNAME = { common:'COMMON', rare:'RARE', epic:'EPIC', legendary:'LEGENDARY', mythic:'MYTHIC' };

var S = { host: null, cfg: null, me: null, wh: null, err: {}, wait: '', raf: 0, t: 0, last: 0, icons: [] };

function el(tag, cls, html) { return DL.h(tag, cls, html); }

/* --------------------------------------------------------------- 取值 */
function byUid(wh, uid) {
  if (!wh || !wh.buckets || !uid) return null;
  for (var k in wh.buckets) {
    var list = wh.buckets[k];
    if (!Array.isArray(list)) continue;
    for (var i = 0; i < list.length; i++) if (list[i].uid === uid) return list[i];
  }
  return null;
}
function slotsOf(cfg) { return (cfg && cfg.slots) || []; }
function loadoutOf(cfg) { return (cfg && cfg.loadout) || { role: null, skills: [null, null, null], ai: null }; }
/* 装配状态以**仓库真源**为准：配置里的 loadout 只是引用（含冻结时的插槽快照），
   在装配弹窗里装/卸之后，配置这份快照不会自己变 —— 所以点数与专属插件名都回仓库查。 */
function roleItem(lo) {
  var r = lo && lo.role;
  if (!r) return null;
  return byUid(S.wh, r.uid) || r;
}
function skillItem(sk) {
  if (!sk) return null;
  return byUid(S.wh, sk.uid) || sk;
}
/* 点数占用：角色插槽里已装插件的 pointCost 之和 / 角色可用点数 */
function pointUse(cfg) {
  var role = roleItem(loadoutOf(cfg));
  if (!role) return { used: 0, cap: 0 };
  var used = 0;
  (role.slots || []).forEach(function (s) {
    if (!s.pluginUid) return;
    var p = byUid(S.wh, s.pluginUid);
    if (p && typeof p.pointCost === 'number') used += p.pointCost;
  });
  return { used: used, cap: role.pluginPoints || 0 };
}
function exclusiveOf(sk) {
  if (!sk || !sk.slots) return null;
  for (var i = 0; i < sk.slots.length; i++) {
    if (sk.slots[i].type === 'exclusive' && sk.slots[i].pluginUid) return sk.slots[i].pluginUid;
  }
  return null;
}
function nameOf(uid, fallback) {
  var it = byUid(S.wh, uid);
  return it ? (it.name || uid) : (fallback || null);
}
function activeId() { return (S.cfg && S.cfg.activeSlotId) || (S.me && S.me.battleSlot) || ''; }
function viewedId() { return (S.me && S.me.viewedSlotId) || DL.Session.viewedSlot() || ''; }

/* --------------------------------------------------------------- 绘制 */
function icon(it, size) {
  var box = el('div', 'cfgicon');
  box.style.cssText = 'position:relative;flex:0 0 auto;width:' + size + 'px;height:' + size + 'px;';
  var k = DL.uiScale ? DL.uiScale() : 1;
  var cvs = document.createElement('canvas');
  cvs.width = Math.round(size * k); cvs.height = Math.round(size * k);
  cvs.style.cssText = 'width:' + size + 'px;height:' + size + 'px;display:block;';
  box.appendChild(cvs);
  if (it) {
    var desc = window.IconKit.describe(it);
    var g = cvs.getContext('2d');
    var paint = function (t) { window.IconKit.paint(g, cvs.width, cvs.height, desc, t); };
    paint(0);
    S.icons.push(paint);
  }
  return box;
}
function tick(now) {
  if (!S.host || !document.body.contains(S.host) || !S.icons.length) { S.raf = 0; S.last = 0; return; }
  S.raf = requestAnimationFrame(tick);
  var dt = S.last ? now - S.last : 16;
  S.last = now;
  if (dt > 80) dt = 80;
  S.t += dt / 1000;
  for (var i = 0; i < S.icons.length; i++) { try { S.icons[i](S.t); } catch (e) { } }
}

/* 一张配置卡 */
function card(cfg, idx) {
  var sid = cfg.slotId;
  var lo = loadoutOf(cfg);
  var role = roleItem(lo);
  var skills = (lo.skills || []).map(skillItem);
  var isActive = sid === activeId();
  var isViewed = sid === viewedId();
  var pts = pointUse(cfg);
  var empty = !role && !(skills[0] || skills[1] || skills[2]);

  var c = el('div', 'panel cfg-card' + (isActive ? ' active' : '') + (empty ? ' vacant' : ''));
  var head = el('div', 'cfg-head');
  head.innerHTML =
    '<span class="idx">' + (idx + 1) + '</span>' +
    '<span class="nm" data-name>' + DL.esc(cfg.name || sid) + '</span>' +
    (isActive ? '<span class="tag on">出战</span>' : '') +
    (isViewed && !isActive ? '<span class="tag">当前显示</span>' : '') +
    '<span class="spacer"></span>' +
    '<button class="btn ghost sm" data-rename>改名</button>';
  c.appendChild(head);

  var main = el('div', 'cfg-main');
  /* 角色行 */
  var rrow = el('div', 'cfg-role');
  rrow.appendChild(icon(role, 56));
  var rtxt = el('div', 'txt');
  rtxt.innerHTML = '<div class="nm" style="color:' + (role ? 'var(--q-' + (role.quality || 'common') + ')' : 'var(--dim)') + '">' +
    DL.esc(role ? role.name : '没有角色') + '</div>' +
    '<div class="cap">' + (role ? (QNAME[role.quality] || '') : '这份配置还是空的') + '</div>';
  rrow.appendChild(rtxt);
  var pbox = el('div', 'pt');
  pbox.innerHTML = '<div class="cap">点数</div><b>' + pts.used + ' / ' + pts.cap + '</b>';
  rrow.appendChild(pbox);
  main.appendChild(rrow);

  /* 三技能：图标 + 名字 + 专属插件名 */
  var srow = el('div', 'cfg-skills');
  for (var i = 0; i < 3; i++) {
    var sk = skills[i];
    var cell = el('div', 'cfg-skill');
    cell.appendChild(icon(sk, 44));
    var ex = exclusiveOf(sk);
    var exName = ex ? nameOf(ex, ex) : null;
    var t = el('div', 'txt');
    t.innerHTML = '<div class="nm">' + DL.esc(sk ? sk.name : '空位') + '</div>' +
      '<div class="ex">' + DL.esc(exName || (sk ? '无专属' : '—')) + '</div>';
    cell.appendChild(t);
    srow.appendChild(cell);
  }
  main.appendChild(srow);
  c.appendChild(main);

  /* 详情行：只放"这份配置给不出信息就会困惑"的两条 */
  var foot = el('div', 'cfg-info');
  var snap = cfg.snapshot;
  foot.innerHTML =
    '<span class="cap">' + (snap && snap.hash
      ? '快照 ' + DL.esc(String(snap.hash).slice(7, 15))
      : (empty ? '空配置 · 还不能出战' : '未冻结快照（非出战槽允许不完整）')) + '</span>';
  c.appendChild(foot);

  /* 动作：查看（次）/ 设为出战（主）；已经是出战/已显示时按钮转成"状态"而不是再点一次 */
  var acts = el('div', 'cfg-acts');
  var viewBtn = el('button', 'btn sm' + (isViewed ? ' on' : ''), isViewed ? '正在显示' : '在主界面查看');
  viewBtn.addEventListener('click', function () { select(sid); });
  var actBtn = el('button', 'btn sm ' + (isActive ? 'on' : 'primary'), isActive ? '已是出战配置' : '设为出战');
  if (isActive) { actBtn.disabled = true; }
  actBtn.addEventListener('click', function () { activate(sid); });
  acts.appendChild(viewBtn);
  acts.appendChild(actBtn);
  c.appendChild(acts);

  if (S.err[sid]) c.appendChild(el('div', 'cfg-err', DL.esc(S.err[sid])));

  /* 改名：原地变输入框（不弹第二层窗） */
  head.querySelector('[data-rename]').addEventListener('click', function () {
    var nmEl = head.querySelector('[data-name]');
    var input = document.createElement('input');
    input.className = 'input cfg-rename';
    input.value = cfg.name || sid;
    input.maxLength = 24;
    nmEl.replaceWith(input);
    input.focus();
    input.select();
    var done = function (save) {
      if (input.dataset.done) return;      /* Enter 与 blur 会连着来，只认第一次 */
      input.dataset.done = '1';
      var v = input.value.trim();
      if (!save || !v || v === cfg.name) { render(); return; }
      rename(cfg, v);
    };
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', function () { setTimeout(function () { done(true); }, 120); });
  });

  return c;
}

function render() {
  var host = S.host;
  if (!host) return;
  host.innerHTML = '';
  S.icons = [];
  var page = el('div', 'page');
  var cfg = S.cfg;
  var act = activeId();
  var actName = '';
  slotsOf(cfg).forEach(function (s) { if (s.slotId === act) actName = s.name || s.slotId; });
  page.innerHTML =
    '<div class="page-head">' +
      '<span class="t">出战配置</span>' +
      '<span class="cap">' + (actName ? ('当前出战：' + DL.esc(actName)) : '还没有出战配置') + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn ghost sm" data-back>← 主界面</button>' +
    '</div>';
  var body = el('div', 'page-body');
  var grid = el('div', 'cfg-grid');
  slotsOf(cfg).forEach(function (c, i) { grid.appendChild(card(c, i)); });
  body.appendChild(grid);
  var foot = el('div', 'page-foot');
  foot.innerHTML = '<span class="cap">查看 = 只换主界面显示的那份；设为出战 = 换真正上场的那份（需完整配置）</span>';
  body.appendChild(foot);
  page.appendChild(body);
  host.appendChild(page);
  page.querySelector('[data-back]').addEventListener('click', function () { DL.Router.go('hub'); });
  if (!S.raf) { S.last = 0; S.raf = requestAnimationFrame(tick); }
}

/* --------------------------------------------------------------- 请求 */
function reload(force) {
  return Promise.all([
    DL.fetchConfigs({ force: force !== false, silent: true }),
    DL.fetchMe({ force: force !== false, silent: true }),
    DL.fetchWarehouse({ silent: true })
  ]).then(function (rs) {
    if (rs[0].ok) S.cfg = rs[0].data;
    if (rs[1].ok) S.me = rs[1].data;
    if (rs[2].ok) S.wh = rs[2].data;
    if (!rs[0].ok && rs[0].error) S.err._page = rs[0].error.message || rs[0].error.code;
    render();
  });
}

function select(sid) {
  if (sid === viewedId()) { DL.toast('主界面看的就是这一份', 'warn', 1400); return; }
  S.wait = 'select:' + sid;
  DL.post('/api/v1/me/configs/' + encodeURIComponent(sid) + '/select', {}, { silent: true }).then(function (r) {
    S.wait = '';
    if (!r.ok) {
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      DL.toast('切换失败：' + m, 'err', 3200);
      return;
    }
    if (S.me) S.me.viewedSlotId = (r.data && r.data.viewedSlot) || sid;
    DL.Session.setViewedSlot(S.me ? S.me.viewedSlotId : sid);
    DL.invalidate(['me', 'configs']);
    DL.toast('主界面已切到「' + (nameOf2(sid)) + '」', 'ok', 1800);
    DL.bus.emit('configs:changed');
    reload(true);
  });
}

function nameOf2(sid) {
  var out = sid;
  slotsOf(S.cfg).forEach(function (s) { if (s.slotId === sid) out = s.name || sid; });
  return out;
}

function activate(sid) {
  if (sid === activeId()) { DL.toast('这一份已经在出战', 'warn', 1400); return; }
  S.wait = 'activate:' + sid;
  delete S.err[sid];
  DL.post('/api/v1/me/configs/' + encodeURIComponent(sid) + '/activate', {}, { silent: true }).then(function (r) {
    S.wait = '';
    if (!r.ok) {
      /* 服务端 409（配置不完整 / 非法）→ 文案原样进卡片，不加工 */
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      var det = r.error && r.error.details && r.error.details[0];
      S.err[sid] = m + (det && det.message && det.message !== m ? '（' + det.message + '）' : '');
      DL.toast(m, 'err', 4000);
      render();
      return;
    }
    DL.invalidate(['me', 'configs']);
    DL.toast('已设为出战：' + nameOf2(sid), 'ok');
    DL.bus.emit('configs:changed');
    reload(true);
  });
}

/* 重命名：PUT /me/configs/:slotId 要完整 loadout + baseUpdatedAt（乐观锁） */
function rename(cfg, name) {
  var body = {
    name: name,
    loadout: loadoutOf(cfg),
    baseUpdatedAt: cfg.updatedAt
  };
  delete S.err[cfg.slotId];
  DL.api('/api/v1/me/configs/' + encodeURIComponent(cfg.slotId),
    { method: 'PUT', body: body, silent: true }).then(function (r) {
    if (!r.ok) {
      var m = r.error ? (r.error.message || r.error.code) : ('HTTP ' + r.status);
      var det = r.error && r.error.details && r.error.details[0];
      S.err[cfg.slotId] = '改名失败：' + m + (det && det.message && det.message !== m ? '（' + det.message + '）' : '');
      DL.toast(S.err[cfg.slotId], 'err', 3600);
      render();
      return;
    }
    DL.invalidate(['me', 'configs']);
    DL.toast('已改名：' + name, 'ok');
    DL.bus.emit('configs:changed');
    reload(true);
  });
}

/* --------------------------------------------------------------- 入口 */
var busBound = false;
function mount(host) {
  S.host = host;
  S.err = {};
  S.cfg = null;
  render();
  reload(false);
  if (!busBound) {
    busBound = true;
    DL.bus.on('configs:changed', function () { if (S.host) reload(true); });
  }
}
function unmount() {
  if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
  S.icons = [];
  S.host = null;
}

window.Configs = { mount: mount, unmount: unmount };
return window.Configs;
})();
