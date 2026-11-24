'use strict';
/* =====================================================================
   journey.cjs —— Debug-Lite 真实浏览器端到端巡检（Playwright + Edge）
   ---------------------------------------------------------------------
   目的：把「玩家能点的功能」在真实 Chromium 内核里串行跑一遍，留下
        可复核的通过/失败、耗时、截图与控制台异常。

   约束（来自任务）：
     · 只起 1 个浏览器实例、1 个页面，全程串行，不并发开页；
     · 不改代码/配置/数值，不重启服务；服务固定 http://127.0.0.1:3000；
     · 测试账号用前端表单注册（e2e<时间戳>），跑完用 /api/v1/dev/delete-accounts 删除；
     · 截图/报告落 runtime/_e2e/（runtime/ 已 gitignore）。

   用法：
     cd tools/e2e && node journey.cjs
     （可选）DL_E2E_BASE=http://127.0.0.1:3000 覆盖基址
   ===================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = process.env.DL_E2E_BASE || 'http://127.0.0.1:3000';
const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'runtime', '_e2e');
const SHOTS = path.join(OUT, 'shots');

const STAMP = Date.now();
const USER = 'e2e' + String(STAMP).slice(-10);          // 13 字符，[A-Za-z0-9]
const PASS = 'E2ePass!' + String(STAMP).slice(-4);

const R = {
  startedAt: new Date().toISOString(),
  base: BASE,
  user: USER,
  viewport: { width: 1280, height: 800 },
  steps: [],
  battles: [],
  consoleErrors: [],
  consoleWarnings: [],
  pageErrors: [],
  httpErrors: [],
  requestFailed: [],
  shots: [],
  notes: [],
  findings: [],
  accounts: { baseline: null, extrasBeforeCleanup: null, deleted: null, final: null, roster: null },
};

let browser = null;
let ctx = null;
let page = null;
let token = '';

/* ------------------------------------------------------------ 小工具 */
function log(...a) { console.log('[journey]', ...a); }
function chk(cond, msg) { if (!cond) throw new Error(msg); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function rel(p) { return path.relative(ROOT, p).replace(/\\/g, '/'); }
function uniqPush(arr, keyFn, item) {
  const k = keyFn(item);
  if (!arr.some((x) => keyFn(x) === k)) arr.push(item);
}
function pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 + '%' : '—'; }

async function shot(name) {
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file });
  R.shots.push({ name, path: rel(file) });
  return rel(file);
}

async function collectFrameErrors() {
  if (!page) return;
  for (const f of page.frames()) {
    try {
      const arr = await f.evaluate(() => {
        const a = window.__E2E_ERRS || [];
        window.__E2E_ERRS = [];
        return a;
      });
      for (const e of arr || []) {
        uniqPush(R.pageErrors, (x) => x.kind + '|' + x.msg + '|' + (x.src || ''), {
          kind: e.kind, msg: e.msg, src: e.src || '', frameUrl: f.url(),
          at: new Date().toISOString(),
        });
      }
    } catch (_) { /* frame 已 detach / 跨进程错误 */ }
  }
}

/* --------------------------------------------------------- 页面导航 */
async function waitHash(prefix, timeout = 40000) {
  await page.waitForFunction((p) => location.hash.startsWith(p), prefix, { timeout });
}
async function nav(hash) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(250);
}
async function waitHub(timeout = 30000) {
  await page.waitForFunction(() => {
    if (!(window.Hub && window.Hub.data && window.Hub.data.ready === true)) return false;
    const c = window.Hub.canvas && Hub.canvas();
    if (!c || !c.isConnected) return false;
    const r = c.getBoundingClientRect();
    return r.width > 200 && r.height > 100;
  }, null, { timeout });
}
async function hubElem(idOrKey) {
  return page.evaluate((id) => {
    if (!window.Hub || !Hub.canvas) return null;
    const c = Hub.canvas();
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const list = Hub.elems();
    const e = list.find((x) => x.id === id) || list.find((x) => x.key === id);
    if (!e) return null;
    /* 命中点：普通矩形/切角按钮取中心；多边形按钮（角色/技能是透视四边形）要取
       「在多边形内部」的点 —— 直接取包围盒中心会点空（实测点 skill_1 无效）。 */
    let px = e.cx, py = e.cy;
    if (Array.isArray(e.pp) && e.pp.length >= 3) {
      const inside = (p) => (window.P && P.inPoly ? P.inPoly({ x: p[0], y: p[1] }, e.pp) : true);
      const cands = [[
        e.pp.reduce((a, p) => a + p[0], 0) / e.pp.length,
        e.pp.reduce((a, p) => a + p[1], 0) / e.pp.length,
      ]];
      for (let gy = 0.15; gy <= 0.9; gy += 0.1) {
        for (let gx = 0.15; gx <= 0.9; gx += 0.1) {
          cands.push([e.x + gx * e.w, e.y + gy * e.h]);
        }
      }
      const pick = cands.find(inside) || cands[0];
      px = pick[0]; py = pick[1];
    }
    return {
      id: e.id, key: e.key, action: e.action, kind: e.kind,
      x: r.left + (px / 1280) * r.width,
      y: r.top + (py / 720) * r.height,
      design: { px, py, cx: e.cx, cy: e.cy, x: e.x, y: e.y, w: e.w, h: e.h },
    };
  }, idOrKey);
}
async function hubMove(idOrKey) {
  const p = await hubElem(idOrKey);
  chk(p, '主界面元素不存在: ' + idOrKey);
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(150);
  return p;
}
async function hubClick(idOrKey) {
  const p = await hubMove(idOrKey);
  await page.mouse.down();
  await page.waitForTimeout(50);
  await page.mouse.up();
  await page.waitForTimeout(420);
  return p;
}
/* 关掉可能残留的浮层（弹窗 / 槽旁弹层 / 装配环绕层），回到可点的主界面状态。
   失败步骤不会自动关层，后续步骤再点画布就会被 uiLocked 吃掉 —— 每个要操作主界面的
   步骤开头都先调它。 */
async function ensureCleanHub() {
  for (let i = 0; i < 5; i += 1) {
    const st = await page.evaluate(() => ({
      modal: !!document.querySelector('#modal-root .modal'),
      pop: !!(window.Slots && Slots.popupOpen && Slots.popupOpen()),
      ring: !!(window.Slots && Slots.active && Slots.active()),
    })).catch(() => ({ modal: false, pop: false, ring: false }));
    if (!st.modal && !st.pop && !st.ring) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(550);
  }
  await page.waitForTimeout(300);
}

function hubHover() {
  return page.evaluate(() => (window.Hub && Hub.input ? Hub.input() : null));
}

/* ------------------------------------------------------ 服务端旁路校验 */
async function apiGet(p) {
  const r = await ctx.request.get(BASE + p, { headers: authHeaders() });
  let j = null;
  try { j = await r.json(); } catch (_) {}
  return { status: r.status(), json: j };
}
async function apiPost(p, body) {
  const r = await ctx.request.post(BASE + p, { headers: authHeaders(), data: body });
  let j = null;
  try { j = await r.json(); } catch (_) {}
  return { status: r.status(), json: j };
}
function authHeaders() {
  return token ? { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
    : { 'content-type': 'application/json' };
}
async function mePoints() {
  const r = await apiGet('/api/v1/me');
  const d = (r.json && r.json.data) || {};
  return { points: d.rating ? d.rating.points : null, nickname: d.nickname, win: d.rating ? d.rating.wins : null };
}

/* --------------------------------------------------------- 战斗流程 */
async function waitBattleFrames(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const f = page.frames().find((fr) => /battle\.html/.test(fr.url()));
    if (f) {
      try {
        const ok = await f.evaluate(
          () => typeof FRAMES !== 'undefined' && Array.isArray(FRAMES) && FRAMES.length > 0
        );
        if (ok) return f;
      } catch (_) {}
    }
    await page.waitForTimeout(150);
  }
  throw new Error('战斗承载 60s 内没有出现可播放的帧（battle.html 未就绪）');
}

async function battleInfo(f) {
  return f.evaluate(() => {
    const last = FRAMES[FRAMES.length - 1] || {};
    const d = last.diff || {};
    const v = d.verdict || {};
    const pl = d.players || {};
    const base = d.bases || {};
    return {
      frames: FRAMES.length,
      runTicks: (typeof RUN !== 'undefined' && RUN && RUN.ticks) || null,
      runWinner: (typeof RUN !== 'undefined' && RUN && RUN.winner) || null,
      verdictWinner: v.winner || null,
      verdictPhase: v.phase || null,
      hp: {
        p1: pl.p1 ? pl.p1.hp : null, p1max: pl.p1 ? pl.p1.maxHp : null,
        p2: pl.p2 ? pl.p2.hp : null, p2max: pl.p2 ? pl.p2.maxHp : null,
      },
      mp: { p1: pl.p1 ? pl.p1.mp : null, p2: pl.p2 ? pl.p2.mp : null },
      sp: { p1: pl.p1 ? pl.p1.sp : null, p2: pl.p2 ? pl.p2.sp : null },
      bases: { p1: base.p1 ? base.p1.hp : null, p2: base.p2 ? base.p2.hp : null },
      speed: typeof speed !== 'undefined' ? speed : null,
      paused: typeof paused !== 'undefined' ? paused : null,
      playing: typeof playing !== 'undefined' ? playing : null,
      tick: typeof xi !== 'undefined' ? Math.round((xi + xf) * 100) / 100 : null,
    };
  });
}

async function hudProbe(f) {
  return f.evaluate(() => {
    const c = document.getElementById('c');
    if (!c) return { ok: false, why: 'no canvas' };
    const g = c.getContext('2d');
    const w = c.width, h = c.height;
    const topH = Math.max(1, Math.round(h * 0.14));           // HUD 在上部
    let litAll = 0, litTop = 0, nAll = 0, nTop = 0;
    const read = (y0, y1) => {
      const d = g.getImageData(0, y0, w, y1 - y0).data;
      const step = 4 * 37;
      let lit = 0, n = 0;
      for (let i = 0; i < d.length; i += step) {
        n += 1;
        if (d[i] > 26 || d[i + 1] > 26 || d[i + 2] > 26) lit += 1;
      }
      return { lit, n };
    };
    const a = read(0, h); litAll = a.lit; nAll = a.n;
    const t = read(0, topH); litTop = t.lit; nTop = t.n;
    const logText = (typeof logs !== 'undefined' && Array.isArray(logs)) ? logs.map((x) => String(x.s)) : [];
    return {
      ok: true, w, h,
      litAllPct: Math.round((litAll / Math.max(1, nAll)) * 1000) / 10,
      litTopPct: Math.round((litTop / Math.max(1, nTop)) * 1000) / 10,
      logs: logText, logsLen: logText.length,
    };
  });
}

async function settleInfo() {
  return page.evaluate(() => {
    const t = (sel) => { const e = document.querySelector(sel); return e ? String(e.textContent || '').trim() : null; };
    return {
      verdict: t('.settle-verdict .sv-main'),
      sub: t('.settle-verdict .sv-sub'),
      selfAfter: t('[data-self-after]'),
      selfDelta: t('[data-self-delta]'),
      oppAfter: t('[data-opp-after]'),
      rec: t('[data-rec]'),
      drops: t('[data-drops]'),
    };
  });
}

/* opt: { index, controls:bool }
   返回 { msMatch, msPlayable, info, settle, pointsBefore, pointsAfter } */
async function playQuickBattle(opt) {
  opt = opt || {};
  const idx = opt.index;
  /* 从任何页面都把主界面走一遍（#/records 等页面结束时 hash 不是 #/hub） */
  await nav('#/hub');
  await waitHash('#/hub', 20000).catch(() => {});
  await ensureCleanHub();
  await waitHub();
  const before = await mePoints();
  const t0 = Date.now();
  await hubClick('btn_quick');
  await waitHash('#/battle', 45000);
  const msMatch = Date.now() - t0;
  const f = await waitBattleFrames(60000);
  const msPlayable = Date.now() - t0;

  const info = await battleInfo(f);
  const hud = await hudProbe(f);

  const out = { index: idx, msMatch, msPlayable, info, hud, pointsBefore: before.points, controls: null };

  if (opt.controls) {
    /* 1) 正在播放：截图 + 证明 tick 在前进 */
    await shot(`06-quick-battle-${idx}-playing.png`);
    const tA = (await battleInfo(f)).tick;
    await page.waitForTimeout(1200);
    const tB = (await battleInfo(f)).tick;
    out.controls = { tickA: tA, tickB: tB, advanced: tA !== tB };
    /* 播放中的事件日志采样：日志只在命中时出现，载入瞬间可能还是 0 条 → 轮询最多 ~12s */
    let logLines = [];
    for (let i = 0; i < 50; i += 1) {
      logLines = await f.evaluate(() =>
        (typeof logs !== 'undefined' && Array.isArray(logs)) ? logs.map((x) => String(x.s)) : []
      );
      if (logLines.length) break;
      await page.waitForTimeout(250);
    }
    out.hudPlaying = { logs: logLines, logsLen: logLines.length };

    /* 2) 暂停 */
    await f.click('#btnPlay');
    await page.waitForTimeout(350);
    const paused = await f.evaluate(() => ({
      paused, playing, speed,
      btn: (document.getElementById('btnPlay') || {}).textContent,
      lab: (document.getElementById('tickLab') || {}).textContent,
      overlay: document.getElementById('frame') ? document.getElementById('frame').className : '',
    }));
    out.controls.pausedState = paused;
    await shot(`07-battle-${idx}-paused.png`);

    /* 3) 倍速 4x */
    await f.click('button[data-spd="4"]');
    await page.waitForTimeout(300);
    out.controls.speedState = await f.evaluate(() => ({
      speed,
      on: (document.querySelector('button[data-spd="4"]') || {}).className,
      pressed: (document.querySelector('button[data-spd="4"]') || {}).getAttribute
        ? document.querySelector('button[data-spd="4"]').getAttribute('aria-pressed') : null,
    }));
    await shot(`08-battle-${idx}-speed4.png`);

    /* 4) 继续播放（按钮回到 ❚❚ 暂停） */
    await f.click('#btnPlay');
    await page.waitForTimeout(400);
    out.controls.resumed = await f.evaluate(() => ({ paused, playing }));
    await shot(`09-battle-${idx}-resumed.png`);

    /* 5) 跳过：把进度条拖到末帧（等同"跳过本场剩余演出"） */
    await f.evaluate(() => {
      const tl = document.getElementById('tl');
      if (!tl) return;
      tl.value = tl.max;
      tl.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(300);
    out.controls.afterSkip = await battleInfo(f);
    await shot(`10-battle-${idx}-skipped.png`);
  } else {
    /* 直接 4x，尽快把演出看完 */
    try { await f.click('button[data-spd="4"]'); } catch (_) {}
  }

  /* 等战斗结束 → 承载层 1.1s 后跳结算 */
  await page.waitForFunction(() => location.hash.startsWith('#/settle'), null, { timeout: 90000 });
  await page.waitForSelector('.settle-verdict .sv-main', { timeout: 20000 });
  await page.waitForTimeout(500);
  out.settle = await settleInfo();
  out.pointsAfter = (await mePoints()).points;
  await shot(`11-settle-${idx}.png`);

  /* 回主界面（结算页自己的按钮，真实点击） */
  const hubBtn = await page.$('[data-hub]');
  if (hubBtn) { await hubBtn.click(); } else { await nav('#/hub'); }
  await waitHash('#/hub', 30000);
  await waitHub();
  return out;
}

/* -------------------------------------------------------------- 主流程 */
async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  /* 起始档案快照：用于最后核对"400 bench + 0 测试号" */
  R.accounts.baseline = listArchives();
  log('起始档案数', R.accounts.baseline.count);

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  log('browser', browser.version());
  ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  });
  await ctx.addInitScript(() => {
    window.__E2E_ERRS = [];
    addEventListener('error', (e) => {
      try {
        window.__E2E_ERRS.push({
          kind: 'error',
          msg: String((e && (e.message || (e.error && e.error.message))) || 'error'),
          src: (e && e.filename ? e.filename : '') + ':' + ((e && e.lineno) || 0),
        });
      } catch (_) {}
    });
    addEventListener('unhandledrejection', (e) => {
      try {
        const r = e && e.reason;
        window.__E2E_ERRS.push({
          kind: 'unhandledrejection',
          msg: String((r && r.message) || r || 'rejection'),
          src: '',
        });
      } catch (_) {}
    });
  });
  page = await ctx.newPage();
  page.setDefaultTimeout(20000);

  page.on('console', (msg) => {
    const type = msg.type();
    const loc = msg.location() || {};
    const item = {
      type,
      text: msg.text(),
      url: loc.url || '',
      line: loc.lineNumber || 0,
      at: new Date().toISOString(),
    };
    if (type === 'error') uniqPush(R.consoleErrors, (x) => x.text + '|' + x.url, item);
    else if (type === 'warning') uniqPush(R.consoleWarnings, (x) => x.text + '|' + x.url, item);
  });
  page.on('pageerror', (err) => {
    uniqPush(R.pageErrors, (x) => x.kind + '|' + x.msg + '|' + (x.src || ''), {
      kind: 'pageerror', msg: String(err && err.message || err), src: (err && err.stack ? String(err.stack).split('\n')[0] : ''),
      frameUrl: page.url(), at: new Date().toISOString(),
    });
  });
  page.on('requestfailed', (req) => {
    const f = req.failure();
    /* 页面切换时被主动 abort 的请求不算缺陷；仍保留记录以便复核 */
    uniqPush(R.requestFailed, (x) => x.url + '|' + x.err, {
      url: req.url(), method: req.method(), err: (f && f.errorText) || 'unknown',
      resourceType: req.resourceType(), at: new Date().toISOString(),
    });
  });
  page.on('response', async (res) => {
    const s = res.status();
    if (s >= 400) {
      let body = '';
      try { body = (await res.text()).slice(0, 500); } catch (_) {}
      uniqPush(R.httpErrors, (x) => x.status + '|' + x.method + '|' + x.url, {
        status: s, method: res.request().method(), url: res.url(),
        body, frameUrl: (res.frame() && res.frame().url()) || '', at: new Date().toISOString(),
      });
    }
  });

  /* ============================ 1 · 注册 ============================ */
  await step('1', '注册（前端表单，新账号）', async () => {
    await page.goto(BASE + '/#/login', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#lg-user', { timeout: 20000 });
    await shot('01-register-login-page.png');
    await page.click('#lg-sw');
    await page.waitForTimeout(200);
    const title = await page.textContent('#lg-title');
    chk(title && title.includes('注册'), '没有切到注册模式，标题=' + title);
    await page.fill('#lg-user', USER);
    await page.fill('#lg-pass', PASS);
    await page.click('#lg-go');
    await page.waitForFunction(() => location.hash === '#/hub', null, { timeout: 25000 });
    await waitHub();
    const sess = await page.evaluate(() => ({
      token: localStorage.getItem('dl.ui.token'),
      publicId: localStorage.getItem('dl.ui.publicId'),
      nick: (window.Hub && Hub.data.me && Hub.data.me.nickname) || null,
    }));
    chk(sess.token, '注册后没有拿到 token（localStorage dl.ui.token 为空）');
    chk(sess.publicId, '注册后没有拿到 publicId');
    token = sess.token;
    R.publicId = sess.publicId;
    R.nicknameOriginal = sess.nick;
    const me = await apiGet('/api/v1/me');
    chk(me.status === 200, '注册后 /me 返回 ' + me.status);
    /* 新号首进主界面会自动弹一次百科（hub.js maybeAutoWiki，写 dl.wiki.seen=1）——先记录再关掉 */
    await page.waitForTimeout(1200);
    const autoWikiOpen = await page.evaluate(() => !!document.querySelector('#modal-root .modal'));
    if (autoWikiOpen) {
      await shot('02b-register-auto-wiki.png');
      R.notes.push('新号首次进主界面会自动打开百科（hub.js maybeAutoWiki：0 场 0 批且本浏览器未看过 → 开一次并写 dl.wiki.seen=1）；02b 截图即该首屏，02 是关掉后的主界面。');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(700);
    }
    await shot('02-register-hub.png');
    return `账号=${USER} publicId=${sess.publicId} 昵称=${sess.nick} /me=200 首进自动百科=${autoWikiOpen}`;
  }, { fatal: true });

  /* ==================== 2 · 登录保持 / 登出 / 再登录 ==================== */
  await step('2', '登录保持 · 登出 · 再登录', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => location.hash === '#/hub', null, { timeout: 20000 });
    await waitHub();
    await ensureCleanHub();
    const afterReload = await page.evaluate(() => ({
      token: !!localStorage.getItem('dl.ui.token'),
      hash: location.hash,
    }));
    chk(afterReload.token, '刷新后 token 丢了');
    await shot('03-session-keep.png');

    /* 登出：从主界面点「设置」→ 设置页「退出登录」 */
    await hubClick('btn_settings');
    await waitHash('#/settings', 20000);
    await page.waitForSelector('[data-logout]', { timeout: 20000 });
    await page.click('[data-logout]');
    await page.waitForFunction(() => location.hash.startsWith('#/login'), null, { timeout: 20000 });
    await page.waitForSelector('#lg-user', { timeout: 20000 });
    const afterLogout = await page.evaluate(() => ({
      token: localStorage.getItem('dl.ui.token'),
      battleToken: localStorage.getItem('dl.battle.token'),
    }));
    chk(!afterLogout.token, '登出后 dl.ui.token 还在');
    await shot('04-logout-login.png');

    /* 再登录 */
    await page.fill('#lg-user', USER);
    await page.fill('#lg-pass', PASS);
    await page.click('#lg-go');
    await page.waitForFunction(() => location.hash === '#/hub', null, { timeout: 25000 });
    await waitHub();
    const re = await page.evaluate(() => localStorage.getItem('dl.ui.token'));
    chk(re, '再登录后没有 token');
    token = re;
    await shot('05-login-again-hub.png');
    return `刷新保持=OK 登出清 token=OK 再登录=OK（token 轮换=${re !== afterLogout.token}）`;
  }, { fatal: true });

  /* ========================== 3 · 主界面入口 ========================== */
  await step('3', '主界面：各入口可见可点', async () => {
    await ensureCleanHub();
    await nav('#/hub');
    await waitHub();
    const elems = await page.evaluate(() => Hub.elems().map((e) => ({ id: e.id, key: e.key, action: e.action, kind: e.kind, cx: e.cx, cy: e.cy })));
    const need = ['用户头像', 'btn_warehouse', 'btn_ai', 'btn_settings', 'btn_board', 'btn_tournament', 'btn_quick',
      'crest_role', 'skill_1', 'skill_2', 'skill_3', 'slot_1', 'slot_2', 'slot_3', '设为出战', '对战历史', 'btn_wiki'];
    const missing = need.filter((k) => !elems.some((e) => e.id === k || e.key === k));
    chk(!missing.length, '缺入口: ' + missing.join(','));

    const seen = [];
    const clickAndCheck = async (id, hashPrefix, label) => {
      await hubClick(id);
      await waitHash(hashPrefix, 20000);
      await page.waitForTimeout(500);
      seen.push(label);
      await nav('#/hub');
      await waitHub();
    };

    /* 悬停命中（可点性最直接的证据） */
    await hubMove('btn_quick');
    const hover = await hubHover();
    chk(hover && hover.hover === 'btn_quick', 'hover 主界面「快速对战」没有命中，实际=' + JSON.stringify(hover));

    await clickAndCheck('用户头像', '#/profile', '个人资料');
    await clickAndCheck('btn_settings', '#/settings', '设置');
    await clickAndCheck('btn_board', '#/leaderboard', '排行榜');
    await clickAndCheck('btn_tournament', '#/tournament', '锦标赛');
    await clickAndCheck('对战历史', '#/records', '对战历史');
    /* AI 编辑：首屏会自动发一次 /me/ai/validate（本轮会记录它的返回码），顺手记下界面状态 */
    await hubClick('btn_ai');
    await waitHash('#/ai', 20000);
    await page.waitForTimeout(1500);
    /* 等远程校验落定（badge 不再是「校验中…」） */
    await page.waitForFunction(() => {
      const b = document.querySelector('.ai-badge');
      return !!b && !/校验中/.test(b.textContent);
    }, null, { timeout: 10000 }).catch(() => {});
    const aiState = await page.evaluate(() => {
      const btn = document.querySelector('[data-hook=savebtn]');
      return {
        badge: (document.querySelector('.ai-badge') || {}).textContent || '',
        problems: Array.from(document.querySelectorAll('.ai-prob, .ai-issue, .ai-p')).map((x) => x.textContent.replace(/\s+/g, ' ').trim()).slice(0, 3),
        saveDisabled: !!(btn && btn.disabled),
        saveTitle: (btn && (btn.title || btn.getAttribute('aria-label'))) || '',
      };
    });
    seen.push('AI 编辑');
    R.aiEditor = aiState;
    await shot('12b-ai-editor.png');
    await nav('#/hub');
    await waitHub();

    /* 百科：全屏浮层 */
    await hubClick('btn_wiki');
    await page.waitForSelector('#modal-root .wg-h1', { timeout: 20000 });
    seen.push('百科浮层');
    await shot('12-hub-wiki-overlay.png');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(650);
    chk(!(await page.$('#modal-root .modal')), 'ESC 没有关掉百科浮层');

    /* 仓库：模态 */
    await hubClick('btn_warehouse');
    await page.waitForSelector('#modal-root .modal-card', { timeout: 20000 });
    await page.waitForTimeout(600);
    const modalText = await page.evaluate(() => {
      const m = document.querySelector('#modal-root .modal-card');
      return m ? m.innerText.slice(0, 200) : '';
    });
    seen.push('仓库模态');
    await shot('13-hub-warehouse-modal.png');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(650);

    /* 三个技能格：围绕插槽层 */
    for (const id of ['skill_1', 'skill_2', 'skill_3']) {
      await hubClick(id);
      await page.waitForTimeout(400);
      const active = await page.evaluate(() => !!(window.Slots && Slots.active && Slots.active()));
      chk(active, '点 ' + id + ' 没有展开装配环绕层');
      seen.push(id);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(650);          /* 关层后有 350ms 静默期，等它过去再点下一处 */
    }
    /* 角色格 */
    await hubClick('crest_role');
    await page.waitForTimeout(400);
    chk(await page.evaluate(() => !!(window.Slots && Slots.active && Slots.active())), '点角色没有展开环绕层');
    seen.push('crest_role');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(650);

    /* 切换显示配置 + 设为出战（按钮反应，不改数值） */
    await hubClick('slot_2');
    await page.waitForTimeout(600);
    const viewed = await page.evaluate(() => (window.Hub && Hub.data && Hub.data.viewed) || null);
    await hubClick('battle');
    await page.waitForTimeout(600);
    const toast = await page.evaluate(() => {
      const t = document.querySelectorAll('#stage .toasts .toast');
      return t.length ? t[t.length - 1].textContent : '';
    });
    await shot('14-hub-slot-switch.png');
    await hubClick('slot_1');
    await page.waitForTimeout(500);
    seen.push('配置切换/设为出战');
    R.notes.push('「设为出战」点击反馈（当前显示配置不完整时）：' + (toast || '（无 toast）') + '；viewed=' + viewed);
    R.notes.push('AI 编辑器首屏（新账号、未存过战术）状态：badge=「' + (aiState.badge || '') + '」，问题行=' + JSON.stringify(aiState.problems) + '，保存按钮 disabled=' + aiState.saveDisabled + (aiState.saveTitle ? '，title=' + aiState.saveTitle : ''));
    if (aiState.problems.some((p) => /loop/.test(p))) {
      R.findings.push({
        severity: 'severe',
        text: '**AI 编辑器对 common 段位新号首屏必报错**：打开 `#/ai` 时编辑器把根入口固定成 `loop` 并自动送去校验，服务端返回 400 `ai_invalid`（"节点 loop 需 rare 段位"）。界面显示「' + aiState.badge + '」+「' + aiState.problems[0] + '」，保存按钮 `disabled=' + aiState.saveDisabled + '`；而根 `loop` 是锁定节点（不可删除/换类型）→ **common 段位玩家在升到 rare 之前无法保存任何 AI 战术**。',
      });
    }
    return `17 个入口全部命中；已点击验证：${seen.join('、')}；hover 命中=OK；AI 编辑器首屏 badge=「${(aiState.badge || '').replace(/\s+/g, ' ')}」；仓库模态文本前 200 字=「${modalText.replace(/\s+/g, ' ').slice(0, 80)}」`;
  }, { fatal: false });

  /* ========================= 4 · 快速对战 3 场 ========================= */
  for (let i = 1; i <= 3; i += 1) {
    const controls = i === 1;
    let rec = null;
    await step(`4.${i}`, `快速对战第 ${i} 场（真实点击 → 战斗页可播放${controls ? ' · 控制项' : ''}）`, async () => {
      rec = await playQuickBattle({ index: i, controls });
      R.battles.push(rec);
      const inf = rec.info;
      chk(inf.frames > 1, '帧数异常: ' + inf.frames);
      chk(rec.settle && rec.settle.verdict, '没有结算屏判定');
      chk(rec.msPlayable < 60000, '战斗页可播放耗时过长: ' + rec.msPlayable + 'ms');
      return `匹配 ${rec.msMatch}ms / 可播放 ${rec.msPlayable}ms / 帧 ${inf.frames} / tick ${inf.runTicks} / 判定 ${rec.settle.verdict}（${rec.settle.sub || ''}） / 积分 ${rec.pointsBefore}→${rec.pointsAfter}`;
    }, { fatal: true });
  }

  /* ========================== 5 · 战斗界面细节 ========================== */
  await step('5', '战斗界面：播放/暂停/倍速/跳过 + 血条/技能条/事件日志', async () => {
    const b = R.battles[0];
    chk(b, '第一场没有记录');
    const c = b.controls || {};
    chk(c.advanced, '播放时 tick 没有前进（tickA=' + c.tickA + ' tickB=' + c.tickB + '）');
    chk(c.pausedState && c.pausedState.paused === true, '点暂停后 paused 不为 true：' + JSON.stringify(c.pausedState));
    chk(String(c.pausedState.btn || '').includes('继续'), '暂停后按钮文案不是「继续」：' + c.pausedState.btn);
    chk(String(c.pausedState.lab || '').includes('PAUSED'), '暂停后 TICK 行没有 PAUSED 标记：' + c.pausedState.lab);
    chk(c.speedState && c.speedState.speed === 4, '倍速没有切到 4x：' + JSON.stringify(c.speedState));
    chk(c.resumed && c.resumed.paused === false, '继续播放后 paused 仍为 true：' + JSON.stringify(c.resumed));
    chk(c.afterSkip && c.afterSkip.tick !== null && c.afterSkip.tick >= b.info.frames - 2,
      '跳过没有到末帧：tick=' + (c.afterSkip && c.afterSkip.tick) + ' / frames=' + b.info.frames);
    const hud = b.hud || {};
    const hudPlay = b.hudPlaying || hud;
    chk(hud.ok, '拿不到战斗画布');
    chk(hud.litAllPct > 1, '战斗画布几乎是空的（lit=' + hud.litAllPct + '%）');
    chk(hud.litTopPct > 0.2, 'HUD 区域没有绘制内容（litTop=' + hud.litTopPct + '%）');
    const hp = b.info.hp || {};
    chk(typeof hp.p1 === 'number' && typeof hp.p2 === 'number' && hp.p1max > 0 && hp.p2max > 0,
      '血条数据不完整：' + JSON.stringify(hp));
    chk(typeof b.info.mp.p1 === 'number' && typeof b.info.sp.p1 === 'number', '技能条（MP/SP）数据缺失');
    chk(hudPlay.logsLen > 0, '事件日志为空（logs=[]）');
    return `播放 tick ${c.tickA}→${c.tickB}；暂停 paused=true 文案「${c.pausedState.btn}」TICK 行「${c.pausedState.lab.replace(/\s+/g, ' ').trim()}」；倍速 speed=${c.speedState.speed}（aria=${c.speedState.pressed}）；继续 paused=${c.resumed.paused}；跳过 tick=${c.afterSkip.tick}/${b.info.frames}；画布 lit=${hud.litAllPct}% / HUD litTop=${hud.litTopPct}%；血条 p1 ${hp.p1}/${hp.p1max} · p2 ${hp.p2}/${hp.p2max}；MP/SP=${b.info.mp.p1}/${b.info.sp.p1}；事件日志 ${hudPlay.logsLen} 条如「${(hudPlay.logs[0] || '').slice(0, 40)}」`;
  }, { fatal: false });

  /* ============================= 6 · 战绩页 ============================= */
  await step('6', '战绩页：3 场可见 · 对手昵称 · 每行星标可点', async () => {
    await nav('#/records');
    await page.waitForSelector('.rec-row', { timeout: 25000 });
    await page.waitForTimeout(500);
    const rows = await page.evaluate(() => {
      const list = Array.from(document.querySelectorAll('.rec-list .rec-row'));
      return list.map((r) => ({
        text: r.innerText.replace(/\s+/g, ' ').trim().slice(0, 120),
        nick: (r.querySelector('.op .nm') || {}).textContent || '',
        star: r.querySelector('.star') ? {
          battleId: r.querySelector('.star').getAttribute('data-fav'),
          title: r.querySelector('.star').getAttribute('title'),
          text: r.querySelector('.star').textContent,
        } : null,
      }));
    });
    chk(rows.length === 3, '战绩条数不是 3：' + rows.length);
    const noNick = rows.filter((r) => !r.nick || !r.nick.trim());
    chk(!noNick.length, '有行没有对手昵称：' + JSON.stringify(noNick));
    const noStar = rows.filter((r) => !r.star || !r.star.battleId);
    chk(!noStar.length, '有行没有星标按钮：' + noStar.length);
    await shot('15-records-3.png');
    R.recordsFirst = rows;
    return `3 行；对手昵称=${rows.map((r) => r.nick).join(' / ')}；星标 ${rows.filter((r) => r.star).length}/3 可点（☆）`;
  }, { fatal: true });

  /* ============================== 7 · 收藏 ============================== */
  let favBattleId = null;
  await step('7.1', '收藏第 1 条 → 收藏 tab 可见', async () => {
    await nav('#/records');
    await page.waitForSelector('.rec-row', { timeout: 25000 });
    await page.waitForTimeout(400);
    const first = await page.evaluate(() => {
      const r = document.querySelector('.rec-list .rec-row');
      const s = r && r.querySelector('.star');
      return s ? { battleId: s.getAttribute('data-fav'), text: s.textContent } : null;
    });
    chk(first && first.battleId, '第一条没有星标');
    favBattleId = first.battleId;
    await page.click(`.star[data-fav="${favBattleId}"]`);
    await page.waitForFunction((id) => {
      const s = document.querySelector(`.star[data-fav="${id}"]`);
      return s && s.classList.contains('on');
    }, favBattleId, { timeout: 15000 });
    await page.click('[data-tab="fav"]');
    await page.waitForTimeout(700);
    const fav = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rec-list .rec-row'));
      return {
        n: rows.length,
        text: rows.length ? rows[0].innerText.replace(/\s+/g, ' ').trim().slice(0, 100) : '',
        stat: (document.querySelector('.rec-stat') || {}).innerText || '',
        star: (document.querySelector('.rec-list .star') || {}).className || '',
      };
    });
    chk(fav.n === 1, '收藏 tab 条数不是 1：' + fav.n);
    chk(fav.star.includes('on'), '收藏 tab 里星标不是 ★');
    await shot('16-records-favorite-tab.png');
    const api = await apiGet('/api/v1/me/favorites');
    chk(api.status === 200 && api.json && api.json.data && api.json.data.count === 1,
      'GET /me/favorites count 不是 1：' + JSON.stringify(api.json && api.json.data && api.json.data.count));
    return `已收藏 ${favBattleId}（★）；收藏 tab 1 行「${fav.text}」；服务端 count=1`;
  }, { fatal: true });

  await step('7.2', '再打 3 场（共 6 场）→ 收藏仍在', async () => {
    for (let i = 4; i <= 6; i += 1) {
      const rec = await playQuickBattle({ index: i, controls: false });
      R.battles.push(rec);
      chk(rec.settle && rec.settle.verdict, '第 ' + i + ' 场没有结算');
    }
    await nav('#/records');
    await page.waitForSelector('.rec-row', { timeout: 25000 });
    await page.waitForTimeout(600);
    const attackCount = await page.evaluate(() => document.querySelectorAll('.rec-list .rec-row').length);
    chk(attackCount === 6, '6 场后对战战绩条数不是 6：' + attackCount);
    await shot('17-records-6.png');
    await page.click('[data-tab="fav"]');
    await page.waitForTimeout(700);
    const fav = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rec-list .rec-row'));
      return { n: rows.length, star: rows.length ? (rows[0].querySelector('.star') || {}).className : '', ids: rows.map((r) => (r.querySelector('.star') || {}).getAttribute('data-fav')) };
    });
    chk(fav.n === 1 && fav.ids[0] === favBattleId, '6 场后收藏丢了：' + JSON.stringify(fav));
    await shot('18-records-favorite-after-6.png');
    const api = await apiGet('/api/v1/me/favorites');
    chk(api.json && api.json.data && api.json.data.count === 1, '收藏 count 不是 1');
    return `6 场后对战战绩 6 条；收藏仍为 1 条（${favBattleId}）；服务端 count=1`;
  }, { fatal: true });

  await step('7.3', '取消收藏 → 收藏 tab 消失', async () => {
    await page.click('[data-tab="attack"]');
    await page.waitForTimeout(600);
    await page.waitForSelector(`.star[data-fav="${favBattleId}"]`, { timeout: 15000 });
    const cls = await page.evaluate((id) => (document.querySelector(`.star[data-fav="${id}"]`) || {}).className || '', favBattleId);
    chk(cls.includes('on'), '取消前星标不是 ★：' + cls);
    await page.click(`.star[data-fav="${favBattleId}"]`);
    await page.waitForFunction((id) => {
      const s = document.querySelector(`.star[data-fav="${id}"]`);
      return s && !s.classList.contains('on');
    }, favBattleId, { timeout: 15000 });
    await page.click('[data-tab="fav"]');
    await page.waitForTimeout(700);
    const empty = await page.evaluate(() => ({
      rows: document.querySelectorAll('.rec-list .rec-row').length,
      txt: (document.querySelector('.rec-empty') || {}).innerText || '',
    }));
    chk(empty.rows === 0, '取消收藏后收藏 tab 仍有 ' + empty.rows + ' 行');
    chk(empty.txt.includes('还没有收藏'), '收藏空态文案不对：' + empty.txt.replace(/\s+/g, ' '));
    await shot('19-records-favorite-cancelled.png');
    const api = await apiGet('/api/v1/me/favorites');
    chk(api.json && api.json.data && api.json.data.count === 0, '服务端 count 不是 0');
    return `取消后收藏 tab 0 行、文案「${empty.txt.replace(/\s+/g, ' ').trim()}」；服务端 count=0`;
  }, { fatal: true });

  /* ============================== 8 · 仓库 ============================== */
  await step('8', '仓库：列表加载 · 分类筛选 · 词条数值', async () => {
    /* 8a 主界面仓库模态 */
    await nav('#/hub');
    await ensureCleanHub();
    await waitHub();
    await hubClick('btn_warehouse');
    await page.waitForSelector('#modal-root .modal-card .tabs .tab', { timeout: 20000 });
    await page.waitForTimeout(800);
    const modalCells = await page.evaluate(() => document.querySelectorAll('#modal-root .modal-card .grid .cell').length);
    chk(modalCells > 0, '仓库模态没有物品格');
    await shot('20-warehouse-modal.png');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);

    /* 8b 独立页 */
    await nav('#/warehouse');
    await page.waitForSelector('.tabs .tab', { timeout: 20000 });
    await page.waitForSelector('.grid .cell', { timeout: 20000 });
    await page.waitForTimeout(600);
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.tabs .tab')).map((b) => b.innerText.replace(/\s+/g, ' ').trim()));
    chk(tabs.length >= 5, '仓库分类页签不是 5 个：' + tabs.length);
    const perTab = [];
    const detailTexts = [];
    for (let i = 0; i < tabs.length; i += 1) {
      await page.click(`.tabs .tab:nth-child(${i + 1})`);
      await page.waitForTimeout(500);
      const info = await page.evaluate(() => {
        const cells = Array.from(document.querySelectorAll('.grid .cell'));
        return { cells: cells.length, label: (document.querySelector('.tabs .tab.on') || {}).innerText || '' };
      });
      perTab.push({ tab: tabs[i], cells: info.cells });
      if (info.cells > 0) {
        await page.click('.grid .cell');
        await page.waitForTimeout(300);
        const d = await page.evaluate(() => {
          const side = document.querySelector('.scroll + .panel') || document.querySelectorAll('.panel')[0];
          return side ? side.innerText.replace(/\s+/g, ' ').trim() : '';
        });
        detailTexts.push({ tab: tabs[i], text: d.slice(0, 300) });
      }
    }
    const allText = await page.evaluate(() => document.body.innerText);
    const badTokens = /(^|[^Na])\bNaN\b|undefined/i.test(allText);
    chk(!badTokens, '仓库页面出现 undefined/NaN 字样');
    chk(detailTexts.length >= 3, '可读详情的分类过少：' + detailTexts.length);
    const badDetail = detailTexts.filter((d) => /undefined|NaN/.test(d.text));
    chk(!badDetail.length, '词条出现 undefined/NaN：' + JSON.stringify(badDetail).slice(0, 300));
    await shot('21-warehouse-page.png');
    /* 点数/词条样例 */
    await page.click('.tabs .tab:nth-child(1)');
    await page.waitForTimeout(400);
    await page.click('.grid .cell');
    await page.waitForTimeout(400);
    const detail = await page.evaluate(() => {
      const side = document.querySelectorAll('.panel')[0];
      return side ? side.innerText.replace(/\s+/g, ' ').trim() : '';
    });
    await shot('22-warehouse-detail.png');
    const hasSort = await page.evaluate(() => {
      const t = document.body.innerText;
      return /排序/.test(t);
    });
    R.notes.push('仓库没有独立的排序控件（页面内无「排序」字样：' + !hasSort + '）；筛选＝分类页签（' + tabs.join('/') + '）');
    return `模态 ${modalCells} 格；独立页分类=${perTab.map((x) => x.tab + ':' + x.cells).join(' / ')}；详情样例「${detail.slice(0, 120)}」；无 undefined/NaN；排序控件=无（分类页签承担筛选）`;
  }, { fatal: false });

  /* ============================ 9 · 装配页 ============================ */
  await step('9', '装配页：三技能槽 · 角色词条 · 点数', async () => {
    await nav('#/configs');
    await page.waitForSelector('.cfg-card', { timeout: 25000 });
    await page.waitForTimeout(600);
    const cards = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('.cfg-card')).map((c) => ({
        name: (c.querySelector('.cfg-head .nm') || {}).textContent || '',
        role: (c.querySelector('.cfg-role .nm') || {}).textContent || '',
        skills: Array.from(c.querySelectorAll('.cfg-skills .sk, .cfg-skills > *')).map((s) => s.innerText.replace(/\s+/g, ' ').trim()),
        pts: (c.querySelector('.pt b') || {}).textContent || '',
        active: c.classList.contains('active'),
      }));
    });
    chk(cards.length === 3, '配置卡不是 3 张：' + cards.length);
    const first = cards[0];
    chk(/^\d+\s*\/\s*\d+$/.test(first.pts.replace(/\s+/g, ' ').trim()), '点数显示异常：' + first.pts);
    chk(first.skills.length >= 3, '三技能槽不足 3：' + first.skills.length);
    await shot('23-configs.png');

    /* 主界面装配环绕层 + 插件候选弹层（角色词条/点数） */
    await nav('#/hub');
    await ensureCleanHub();
    await waitHub();
    await hubClick('crest_role');
    await page.waitForTimeout(700);
    const ring = await page.evaluate(() => ({
      active: !!(window.Slots && Slots.active && Slots.active()),
      state: window.Slots && Slots.state ? Slots.state() : null,
      ring: window.Slots && Slots.ring ? Slots.ring() : null,
    }));
    chk(ring.active, '角色装配环绕层没打开');
    chk(ring.state && ring.state.cards && ring.state.cards.length > 0, '环绕层没有插槽卡片');
    await shot('24-assembly-ring.png');
    /* 依次点插槽卡片，直到出现带「候选行 / 点数」的弹层
       （已装插件的槽走 popMenu：只有 1 行详情 + 点数 + 替换/卸下；空槽走 popPick：候选 .sprow） */
    let pop = { open: false };
    let clicked = -1;
    for (let i = 0; i < Math.min(4, ring.state.cards.length); i += 1) {
      const c = ring.state.cards[i];
      const pt = await page.evaluate((card) => {
        const cv = Hub.canvas();
        const r = cv.getBoundingClientRect();
        const x = card.x + card.w / 2, y = card.y + card.h / 2;
        return { x: r.left + (x / 1280) * r.width, y: r.top + (y / 720) * r.height };
      }, c);
      await page.mouse.move(pt.x, pt.y);
      await page.waitForTimeout(150);
      await page.mouse.down();
      await page.waitForTimeout(50);
      await page.mouse.up();
      await page.waitForTimeout(700);
      pop = await page.evaluate(() => {
        const el = document.querySelector('.spop');
        return el ? {
          open: true,
          text: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 400),
          rows: el.querySelectorAll('.sprow').length,
          item: el.querySelectorAll('.spopitem').length,
        } : { open: false };
      });
      if (pop.open && (pop.rows > 0 || /点数/.test(pop.text))) { clicked = i; break; }
      if (pop.open) { await page.keyboard.press('Escape'); await page.waitForTimeout(550); }
    }
    chk(pop.open, '点插槽卡片没有打开插件弹层');
    chk(pop.rows > 0 || /点数/.test(pop.text), '插件弹层既没有候选行也没有点数信息：' + pop.text);
    chk(/点|已装|装配/.test(pop.text), '插件弹层没有点数/装配信息：' + pop.text);
    await shot('25-assembly-popup.png');
    /* 关掉弹层与环绕层 */
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    return `配置卡 3 张；第一张 角色=${first.role} 技能槽=${first.skills.length} 点数=${first.pts}；环绕层卡片 ${ring.state.cards.length} 个（等距 spread=${ring.ring ? ring.ring.spread : '?'}px）；第 ${clicked + 1} 张卡弹层 ${pop.rows} 行候选 / ${pop.item || 0} 条装配项，含点数；样例「${pop.text.slice(0, 120)}」`;
  }, { fatal: false });

  /* ========================= 10 · 百科 / 图鉴 ========================= */
  await step('10', '百科/图鉴：近战倍率 2.0 · 真伤 −30%', async () => {
    await nav('#/hub');
    await ensureCleanHub();
    await waitHub();
    const openWiki = async () => {
      await hubClick('btn_wiki');
      try {
        await page.waitForSelector('#modal-root .wg-q input', { timeout: 10000 });
        return true;
      } catch (_) {
        await ensureCleanHub();
        await nav('#/hub');
        await waitHub();
        await hubClick('btn_wiki');
        await page.waitForSelector('#modal-root .wg-q input', { timeout: 20000 });
        return true;
      }
    };
    await openWiki();
    await page.waitForTimeout(400);

    const readEntry = async () => {
      const h1 = await page.evaluate(() => {
        const h = document.querySelector('#modal-root .wg-h1');
        return h ? h.textContent.trim() : '';
      });
      const body = await page.evaluate(() => {
        const b = document.querySelector('#modal-root .wg-doc') || document.querySelector('#modal-root .modal-body');
        return b ? b.innerText.replace(/\s+/g, ' ').trim() : '';
      });
      return { h1, body };
    };
    /* 搜索 → 依次试前几个结果，直到命中判定（搜索结果可能把同一词条的多处命中排在前面） */
    const searchFor = async (q, pred) => {
      let last = { h1: '', body: '' };
      for (let k = 0; k < 6; k += 1) {
        const inp = await page.$('#modal-root .wg-q input');
        if (!inp) break;
        await inp.click({ clickCount: 3 });
        await page.fill('#modal-root .wg-q input', q);
        await page.waitForTimeout(450);
        const items = await page.$$('#modal-root .wg-res.on .wg-res-i');
        if (!items.length || k >= items.length) break;
        await items[k].click();
        await page.waitForTimeout(750);
        last = await readEntry();
        if (pred(last.h1, last.body)) return last;
      }
      return last;
    };

    const predMelee = (h, b) => /近战/.test(h) && /倍率\s*2(\.0)?/.test(b);
    const m = await searchFor('近战', predMelee);
    chk(predMelee(m.h1, m.body), '搜索「近战」没有落到含「倍率 2」的近战词条（标题=' + m.h1 + '，正文=' + m.body.slice(0, 160) + '）');
    await shot('26-wiki-melee.png');

    const predTrue = (h, b) => /真实伤害|真伤/.test(h + b) && /[−-]\s*30\s*%/.test(b);
    let t = await searchFor('真实伤害', predTrue);
    let tierRaised = false;
    if (!predTrue(t.h1, t.body)) {
      /* 图鉴按段位门控：蓝/紫/金物品对 common 账号不渲染（连搜索索引都进不去）。
         为了抽查「真伤 −30%」这条渲染结果，把**临时测试账号**用 dev/set-tier 提到 mythic
         （只影响这个跑完就删的账号，不碰任何 bench 账号与配置），再走图鉴页的网格点开。 */
      const secsCommon = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#modal-root .wg-sec')).map((x) => x.getAttribute('data-sec'))
      );
      R.notes.push('common 段位下百科目录只有：' + secsCommon.join(' / ') +
        ' —— 「物品与插件 / 图鉴 / 技能形态 / 常见误解与排错」四类因段位门控整类不出现（wiki.js view() 的既有口径）。');
      const st = await apiPost('/api/v1/dev/set-tier', { account: USER, tier: 'mythic' });
      chk(st.status === 200, 'dev/set-tier 失败：HTTP ' + st.status + ' ' + JSON.stringify(st.json && st.json.error));
      tierRaised = true;
      await page.evaluate(() => { if (window.DL) { DL.invalidate(); } });
      /* 必须真刷新：同 URL 的 hash 变更不会重建页面，百科的段位门控缓存（60s）仍是 common */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitHub();
      await ensureCleanHub();
      await openWiki();
      const hasCodex = await page.evaluate(() =>
        !!document.querySelector('#modal-root .wg-sec[data-sec="codex"]')
      );
      chk(hasCodex, '提段到 mythic 后百科目录里仍没有「图鉴」大类（门控缓存没刷新？）');
      /* 目录默认全部收起：先点「图鉴」大类标题展开，再点「物品图鉴」词条 */
      const secHead = page.locator('#modal-root .wg-sec[data-sec="codex"] .wg-sec-h');
      await secHead.scrollIntoViewIfNeeded();
      await secHead.click();
      await page.waitForTimeout(400);
      await page.click('#modal-root .wg-item[data-sec="codex"][data-entry="codex-item"]');
      await page.waitForSelector('.wcx-tab', { timeout: 25000 });
      /* 默认落在「角色」页签 → 先切到「技能通用」（真实伤害属这一类） */
      await page.locator('.wcx-tab', { hasText: '技能通用' }).first().click();
      await page.waitForSelector('.wcx-cell[data-id="sk_true"]', { timeout: 25000 });
      await page.click('.wcx-cell[data-id="sk_true"]');
      await page.waitForTimeout(800);
      const dtext = await page.evaluate(() => {
        const d = document.querySelector('.wcx-detail');
        return d ? d.innerText.replace(/\s+/g, ' ').trim() : '';
      });
      const dtitle = await page.evaluate(() => {
        const d = document.querySelector('.wcx-dname');
        return d ? d.textContent.trim() : '';
      });
      t = { h1: '物品图鉴 · ' + dtitle, body: dtext };
      R.notes.push('图鉴按段位门控：common 段位的测试账号看不到「真实伤害」（蓝/稀有）条目；为抽查它的渲染值，用 dev/set-tier 把该测试账号临时提到 mythic（账号跑完即删）。');
    }
    chk(predTrue(t.h1, t.body), '没有找到含「−30%」的真伤词条（标题=' + t.h1 + '，正文=' + t.body.slice(0, 160) + '）');
    await shot('27-wiki-true-damage.png');

    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    return `近战：标题「${m.h1}」，正文含「${(m.body.match(/倍率\s*2(\.0)?/) || [''])[0]}」；真实伤害：标题「${t.h1}」，正文含「${(t.body.match(/[−-]\s*30\s*%/) || [''])[0]}」${tierRaised ? '（图鉴条目按段位门控，抽查时临时把测试账号提到 mythic）' : ''}`;
  }, { fatal: false });

  /* ============================ 11 · 排行榜 ============================ */
  await step('11', '排行榜：能加载 · 显示昵称', async () => {
    await nav('#/leaderboard');
    await page.waitForSelector('.lb-row', { timeout: 25000 });
    await page.waitForTimeout(400);
    const lb = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.lb-row'));
      return {
        n: rows.length,
        names: rows.slice(0, 8).map((r) => ((r.querySelector('.nm') || {}).textContent || '').trim()),
        total: (document.querySelector('.lb-foot') || {}).innerText || '',
        self: (document.querySelector('.lb-self') || {}).innerText || '',
      };
    });
    chk(lb.n >= 10, '榜单行数过少：' + lb.n);
    chk(lb.names.every((x) => x && x.length > 0), '有行没有昵称：' + JSON.stringify(lb.names));
    await shot('28-leaderboard.png');
    /* 排序/范围切换 */
    await page.click('[data-order="arrival"]');
    await page.waitForTimeout(900);
    const arrival = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.lb-row'));
      return { n: rows.length, first: rows.length ? rows[0].innerText.replace(/\s+/g, ' ').trim() : '' };
    });
    await page.click('[data-scope="tier"]');
    await page.waitForTimeout(900);
    const tier = await page.evaluate(() => document.querySelectorAll('.lb-row').length);
    chk(arrival.n > 0 && tier > 0, '排序/范围切换后榜单为空');
    await shot('29-leaderboard-arrival-tier.png');
    return `首屏 ${lb.n} 行；昵称=${lb.names.slice(0, 4).join(' / ')}；${lb.total.replace(/\s+/g, ' ')}；我的名次「${lb.self.replace(/\s+/g, ' ')}」；段位到达榜 ${arrival.n} 行（榜首 ${arrival.first}）；本段位榜 ${tier} 行`;
  }, { fatal: false });

  /* ============================= 12 · 设置 ============================= */
  await step('12', '设置：改昵称 → 保存 → 刷新仍生效 → 改回', async () => {
    const original = R.nicknameOriginal || (await mePoints()).nickname;
    chk(original, '拿不到原昵称');
    const next = ('E2E' + String(STAMP).slice(-8)).slice(0, 16);
    await nav('#/settings');
    await page.waitForSelector('#set-nick', { timeout: 20000 });
    await page.fill('#set-nick', next);
    await page.click('[data-save-nick]');
    await page.waitForFunction(() => {
      const m = document.querySelector('.set-msg');
      return m && /昵称已更新/.test(m.textContent);
    }, null, { timeout: 20000 });
    await shot('30-settings-nickname-saved.png');
    const apiNick = (await mePoints()).nickname;
    chk(apiNick === next, '/me 昵称没有变：' + apiNick);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#set-nick', { timeout: 20000 });
    await page.waitForTimeout(700);
    const persisted = await page.inputValue('#set-nick');
    chk(persisted === next, '刷新后昵称输入框不是新昵称：' + persisted);
    await shot('31-settings-nickname-persisted.png');

    /* 改回 */
    await page.fill('#set-nick', original);
    await page.click('[data-save-nick]');
    await page.waitForFunction((orig) => {
      const m = document.querySelector('.set-msg');
      return m && /昵称已更新/.test(m.textContent) && document.querySelector('#set-nick').value === orig;
    }, original, { timeout: 20000 });
    const back = (await mePoints()).nickname;
    chk(back === original, '改回失败：' + back);
    await shot('32-settings-nickname-restored.png');
    return `昵称 ${original} → ${next}（/me 已生效，刷新后输入框仍是新昵称）→ 改回 ${original}；版本区块与退出登录按钮均在`;
  }, { fatal: false });

  /* ====================== 13 · 演练名单（/battle.html） ====================== */
  await step('13', '演练名单：两个下拉各 400 条 → 选两号开一局', async () => {
    /* battle.html 用 dl.battle.* 命名空间；把当前会话镜像过去，避免它自动注册 bt_ 账号 */
    await page.evaluate(() => {
      const t = localStorage.getItem('dl.ui.token');
      const p = localStorage.getItem('dl.ui.publicId');
      if (t) localStorage.setItem('dl.battle.token', t);
      if (p) localStorage.setItem('dl.battle.publicId', p);
    });
    await page.goto(BASE + '/battle.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#btnModePvp', { timeout: 25000 });
    await page.click('#btnModePvp');
    await page.waitForFunction(() => {
      const a = document.getElementById('selP1'), b = document.getElementById('selP2');
      return a && b && a.options.length >= 400 && b.options.length >= 400;
    }, null, { timeout: 40000 });
    const opts = await page.evaluate(() => {
      const a = document.getElementById('selP1'), b = document.getElementById('selP2');
      return {
        p1: a.options.length, p2: b.options.length,
        sample: [a.options[0] && a.options[0].textContent, a.options[399] && a.options[399].textContent],
        v0: a.options[0].value, v1: a.options[1].value,
      };
    });
    chk(opts.p1 === 400 && opts.p2 === 400, '下拉不是各 400 条：' + opts.p1 + '/' + opts.p2);
    await shot('33-battle-roster-400.png');
    await page.selectOption('#selP1', opts.v0);
    await page.selectOption('#selP2', opts.v1);
    await page.waitForTimeout(200);
    const note = await page.evaluate(() => (document.getElementById('lobbyNote') || {}).textContent || '');
    /* 等会话就绪：btnNew 在 boot() 拿到 ME 前是 disabled；过早点击会带着空 token 打 dev/match */
    await page.waitForFunction(() => {
      const b = document.getElementById('btnNew');
      return !!(b && !b.disabled && typeof ME !== 'undefined' && ME && (ME.publicId || ME.nickname));
    }, null, { timeout: 30000 });
    await page.click('#btnNew');
    const f = await waitBattleFrames(60000);
    await page.waitForTimeout(600);
    const inf = await battleInfo(f);
    const hud = await hudProbe(f);
    chk(inf.frames > 1, '演练对局没有帧');
    await shot('34-battle-roster-playing.png');
    /* 4x 看完 */
    try { await f.click('button[data-spd="4"]'); } catch (_) {}
    await page.waitForFunction(() => typeof ended !== 'undefined' && ended === true, null, { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(600);
    await shot('35-battle-roster-ended.png');
    return `selP1/selP2 各 ${opts.p1}/${opts.p2} 条（首项「${opts.sample[0]}」末项「${opts.sample[1]}」）；选中 ${opts.v0} vs ${opts.v1}（lobbyNote=「${note}」）；开战帧数 ${inf.frames}，tick ${inf.runTicks}，判定 ${inf.runWinner || inf.verdictWinner}，画布 lit=${hud.litAllPct}%`;
  }, { fatal: false });

  /* ============================== 14 · 汇总 ============================== */
  await step('14', '控制台/网络异常汇总', async () => {
    await collectFrameErrors();
    return `console.error ${R.consoleErrors.length} 条 / pageerror ${R.pageErrors.length} 条 / 4xx-5xx ${R.httpErrors.length} 条 / console.warn ${R.consoleWarnings.length} 条 / requestfailed ${R.requestFailed.length} 条`;
  }, { fatal: false });
}

/* --------------------------------------------------------- 步骤包装 */
async function step(id, title, fn, opts) {
  opts = opts || {};
  const t0 = Date.now();
  try {
    const detail = await fn();
    R.steps.push({ id, title, ok: true, detail: String(detail || ''), ms: Date.now() - t0 });
    log(`PASS ${id} ${title} (${Date.now() - t0}ms)`);
  } catch (e) {
    const msg = String((e && e.message) || e);
    R.steps.push({ id, title, ok: false, detail: msg, ms: Date.now() - t0 });
    log(`FAIL ${id} ${title}: ${msg}`);
    await collectFrameErrors().catch(() => {});
    try { await shot(`99-fail-${String(id).replace(/\./g, '-')}.png`); } catch (_) {}
    /* 失败时大概率有浮层没关：清掉，避免后续步骤被 uiLocked 连带失败 */
    try { await ensureCleanHub(); } catch (_) {}
    if (opts.fatal) throw e;
  }
  await collectFrameErrors().catch(() => {});
}

/* ------------------------------------------------------ 档案/账号核对 */
function listArchives() {
  const dir = path.join(ROOT, 'runtime', 'players');
  const files = [];
  if (!fs.existsSync(dir)) return { count: 0, ids: [], files: [] };
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const sub = path.join(dir, ent.name);
    for (const f of fs.readdirSync(sub)) {
      if (!f.endsWith('.json')) continue;
      files.push(path.join(sub, f));
    }
  }
  const ids = files.map((f) => path.basename(f, '.json'));
  return { count: files.length, ids, files };
}

async function deleteAccounts(usernames) {
  if (!usernames.length) return { ok: true, skipped: true };
  /* 用 Node 自带 fetch：即使浏览器已经关掉/崩掉，清理也必须能跑完 */
  const r = await fetch(BASE + '/api/v1/dev/delete-accounts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usernames, dryRun: false }),
  });
  let j = null;
  try { j = await r.json(); } catch (_) {}
  return { status: r.status, json: j };
}

/* ---------------------------------------------------------------- 报告 */
function buildReport() {
  const pass = R.steps.filter((s) => s.ok).length;
  const total = R.steps.length || 1;
  const L = [];
  L.push('# Debug-Lite 真实浏览器端到端巡检报告');
  L.push('');
  L.push(`- 生成时间：${new Date().toISOString()}`);
  L.push(`- 目标服务：${BASE}（未重启、未改配置）`);
  L.push(`- 浏览器：Microsoft Edge ${R.browserVersion || ''} · headless · 单一实例 / 单页面 / 串行`);
  L.push(`- 视口：${R.viewport.width}×${R.viewport.height} @1x`);
  L.push(`- 测试账号：\`${USER}\`（publicId=${R.publicId || '—'}，跑完已删）`);
  L.push(`- 截图目录：\`runtime/_e2e/shots/\`（共 ${R.shots.length} 张）`);
  L.push('');
  L.push(`## 总览：${pass}/${total} 个子步骤通过（${pct(pass, total)}）`);
  L.push('');
  /* 14 项清单归并 */
  const groups = new Map();
  for (const s of R.steps) {
    const key = String(s.id).split('.')[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const names = {
    1: '注册', 2: '登录/保持/登出/再登录', 3: '主界面入口', 4: '快速对战 3 场', 5: '战斗界面',
    6: '战绩页', 7: '收藏（收藏/持久/取消）', 8: '仓库', 9: '装配页', 10: '百科/图鉴',
    11: '排行榜', 12: '设置', 13: '演练名单', 14: '控制台异常',
  };
  let okItems = 0;
  L.push('## 清单逐项（14 项）');
  L.push('');
  L.push('| 项 | 功能 | 结果 | 子步骤 |');
  L.push('|----|------|------|--------|');
  for (const [k, list] of groups) {
    const ok = list.every((s) => s.ok);
    if (ok) okItems += 1;
    L.push(`| ${k} | ${names[k] || ''} | ${ok ? '✅ 通过' : '❌ 失败'} | ${list.map((s) => `${s.id}:${s.ok ? '✓' : '✗'}`).join(' ')} |`);
  }
  L.push('');
  L.push(`**清单通过率：${okItems}/${groups.size}（${pct(okItems, groups.size)}）**`);
  L.push('');
  L.push('| # | 项目 | 结果 | 耗时 | 说明 |');
  L.push('|---|------|------|------|------|');
  for (const s of R.steps) {
    L.push(`| ${s.id} | ${s.title} | ${s.ok ? '✅ 通过' : '❌ 失败'} | ${s.ms}ms | ${String(s.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 300)} |`);
  }
  L.push('');
  L.push('## 逐项明细');
  L.push('');
  for (const s of R.steps) {
    L.push(`### ${s.id} · ${s.title} — ${s.ok ? '通过' : '失败'}`);
    L.push('');
    L.push(`- 耗时：${s.ms}ms`);
    L.push(`- 结果：${s.detail}`);
    L.push('');
  }

  L.push('## 快速对战逐场记录');
  L.push('');
  if (R.battles.length) {
    L.push('| 场次 | 匹配耗时 | 可播放耗时 | 帧数 | tick | 判定 | 积分前→后 | 结算屏 |');
    L.push('|------|----------|------------|------|------|------|-----------|--------|');
    for (const b of R.battles) {
      L.push(`| ${b.index} | ${b.msMatch}ms | ${b.msPlayable}ms | ${b.info.frames} | ${b.info.runTicks} | ${(b.settle && b.settle.verdict) || b.info.runWinner} | ${b.pointsBefore} → ${b.pointsAfter} | ${(b.settle && b.settle.sub) || ''} |`);
    }
  } else {
    L.push('（无）');
  }
  L.push('');
  L.push('## 截图清单');
  L.push('');
  for (const s of R.shots) L.push(`- \`${s.path}\``);
  L.push('');
  L.push('## 控制台异常 / 失败请求原文');
  L.push('');
  L.push(`### console.error（${R.consoleErrors.length}）`);
  L.push('');
  if (R.consoleErrors.length) {
    for (const e of R.consoleErrors) L.push(`- ${e.text}  \n  ↳ ${e.url || ''}:${e.line || 0}`);
  } else L.push('无。');
  L.push('');
  L.push(`### pageerror / 未捕获异常（${R.pageErrors.length}）`);
  L.push('');
  if (R.pageErrors.length) {
    for (const e of R.pageErrors) L.push(`- [${e.kind}] ${e.msg}  \n  ↳ ${e.src || ''} ${e.frameUrl ? '\n  ↳ frame: ' + e.frameUrl : ''}`);
  } else L.push('无。');
  L.push('');
  L.push(`### 4xx / 5xx 响应（${R.httpErrors.length}）`);
  L.push('');
  if (R.httpErrors.length) {
    for (const e of R.httpErrors) {
      L.push(`- HTTP ${e.status} ${e.method} ${e.url}  \n  ↳ frame: ${e.frameUrl || ''}` + (e.body ? `\n  ↳ body: \`${e.body.replace(/`/g, '\\`')}\`` : ''));
    }
  } else L.push('无。');
  L.push('');
  L.push(`### console.warn（${R.consoleWarnings.length}，仅供参考）`);
  L.push('');
  if (R.consoleWarnings.length) for (const e of R.consoleWarnings) L.push(`- ${e.text}  \n  ↳ ${e.url || ''}:${e.line || 0}`);
  else L.push('无。');
  L.push('');
  L.push(`### requestfailed（${R.requestFailed.length}，含页面切换时的主动 abort）`);
  L.push('');
  if (R.requestFailed.length) for (const e of R.requestFailed) L.push(`- ${e.method} ${e.url} — ${e.err} (${e.resourceType})`);
  else L.push('无。');
  L.push('');
  L.push('## 观察 / 说明');
  L.push('');
  /* 先把补充观察/问题算好，再写「观察」「问题清单」两节（否则晚 push 的 note 不会出现） */
  R.extraIssues = [
    '仓库页没有独立「排序」控件（页面无「排序」字样）：筛选由 5 个分类页签承担；候选列表的排序只在装配/插件弹层内部隐式按「可用→品质→点数」排，玩家无法自选排序维度。',
  ];
  if (R.httpErrors.some((e) => /favicon\.ico/.test(e.url))) {
    R.extraIssues.push('`/battle.html` 未声明 favicon，浏览器会请求 `/favicon.ico` 并得到 404（控制台/网络噪音，非功能缺陷）。');
  }
  if (R.httpErrors.some((e) => /\/me\/configs\/slot\d+\/activate/.test(e.url))) {
    R.notes.push('网络记录里的 409（POST /me/configs/slot2/activate）是巡检故意把「设为出战」点在一个空配置上触发的预期业务拒绝，不是缺陷。');
    R.extraIssues.push('另有 1 条 409（`POST /me/configs/slot2/activate`）是巡检故意点空配置触发的预期业务拒绝，不算缺陷。');
  }
  const iconWarns = R.consoleWarnings.filter((w) => /未登记的图标 key/.test(w.text));
  if (iconWarns.length) {
    const keys = iconWarns.map((w) => (w.text.match(/key: "([^"]+)"/) || [])[1]).filter(Boolean);
    R.findings.push({
      severity: 'minor',
      text: '控制台有 ' + iconWarns.length + ' 条 AI 节点图标缺登记告警：`' + keys.join(' / ') +
        '` —— 这些节点在 AI 编辑器/图鉴里画成「未登记」占位图（iconkit.js 的 GLYPH_TABLE / AI_NODE_CLASS 缺登记）。',
    });
  }
  if (R.consoleWarnings.some((w) => /willReadFrequently/.test(w.text))) {
    R.notes.push('console.warn 里那条 Canvas2D `willReadFrequently` 是本巡检脚本自己用 getImageData 采样画布触发的（不是被测页面代码），保留原文仅作记录。');
  }
  for (const n of R.notes) L.push(`- ${n}`);
  L.push('');
  L.push('## 账号核对');
  L.push('');
  L.push(`- 起始档案数：${R.accounts.baseline ? R.accounts.baseline.count : '—'}`);
  L.push(`- 清理前档案数：${R.accounts.extrasBeforeCleanup ? R.accounts.extrasBeforeCleanup.total : '—'}`);
  L.push(`- 本次产生的测试档案：${R.accounts.deleted ? R.accounts.deleted.usernames.join(', ') || '（无）' : '—'}`);
  L.push(`- 删除接口返回：${R.accounts.deleted ? JSON.stringify(R.accounts.deleted.result && R.accounts.deleted.result.json && R.accounts.deleted.result.json.data ? {
    count: R.accounts.deleted.result.json.data.count,
    removed: (R.accounts.deleted.result.json.data.removed || []).map((x) => x.username),
    allGone: (R.accounts.deleted.result.json.data.removed || []).every((x) => x.fileDeleted && x.loadArchiveNull && x.indexRemoved),
  } : R.accounts.deleted.result) : '—'}`);
  L.push(`- 最终档案数：${R.accounts.final ? R.accounts.final.count : '—'}`);
  L.push(`- 最终 dev/roster 条数：${R.accounts.roster === null ? '—' : R.accounts.roster}`);
  L.push(`- 未删除的测试号：${(R.accounts.final && R.accounts.final.extras && R.accounts.final.extras.length) || 0}`);
  L.push('');
  L.push('## 问题清单（按严重度）');
  L.push('');
  L.push(buildIssues());
  L.push('');
  return L.join('\n');
}

function buildIssues() {
  /* 逐项（14 项清单）归并：同一主项的子步骤取 AND */
  const groups = new Map();
  for (const s of R.steps) {
    const key = String(s.id).split('.')[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const blockers = [];
  const majors = [];
  const minors = [];
  const extra = R.extraIssues || [];
  for (const [key, list] of groups) {
    const bad = list.filter((s) => !s.ok);
    if (!bad.length) continue;
    const item = bad.map((s) => `**${s.id} ${s.title}**：${s.detail}`).join('<br>');
    const n = parseInt(key, 10);
    if (n === 1 || n === 2 || n === 4) blockers.push(item);
    else if (n >= 5 && n <= 13) majors.push(item);
    else minors.push(item);
  }
  if (R.pageErrors.length) {
    blockers.push(`存在未捕获异常 ${R.pageErrors.length} 条：` + R.pageErrors.slice(0, 3).map((e) => e.msg).join('；'));
  }
  if (R.httpErrors.length) {
    const api = R.httpErrors.filter((e) => e.url.includes('/api/') && !/\/me\/configs\/slot\d+\/activate/.test(e.url));
    const other = R.httpErrors.filter((e) => !e.url.includes('/api/'));
    if (api.length) majors.push(`接口 4xx/5xx ${api.length} 条：` + api.slice(0, 5).map((e) => `HTTP ${e.status} ${e.method} ${e.url}`).join('；'));
    if (other.length) minors.push(`非接口 4xx/5xx ${other.length} 条：` + other.slice(0, 5).map((e) => `HTTP ${e.status} ${e.method} ${e.url}`).join('；'));
  }
  if (R.consoleErrors.length) {
    minors.push(`有 ${R.consoleErrors.length} 条 console.error（见上节原文）`);
  }
  for (const f of R.findings) {
    if (f.severity === 'severe') majors.unshift(f.text);
    else minors.push(f.text);
  }
  for (const x of extra) minors.push(x);
  const out = [];
  out.push('### 阻断');
  out.push('');
  if (blockers.length) blockers.forEach((x) => out.push('- ' + x));
  else out.push('- 无。');
  out.push('');
  out.push('### 严重');
  out.push('');
  if (majors.length) majors.forEach((x) => out.push('- ' + x));
  else out.push('- 无。');
  out.push('');
  out.push('### 轻微');
  out.push('');
  if (minors.length) minors.forEach((x) => out.push('- ' + x));
  else out.push('- 无。');
  return out.join('\n');
}

/* ---------------------------------------------------------------- 收尾 */
async function cleanupAccounts() {
  const before = listArchives();
  R.accounts.extrasBeforeCleanup = {
    total: before.count,
    extras: before.ids.filter((id) => !R.accounts.baseline.ids.includes(id)),
  };
  const extraFiles = before.files.filter((f) => !R.accounts.baseline.ids.includes(path.basename(f, '.json')));
  const usernames = [];
  for (const f of extraFiles) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const u = j && j.auth && (j.auth.username || j.auth.usernameLower);
      if (u && !usernames.includes(u)) usernames.push(u);
    } catch (_) {}
  }
  if (!usernames.length) {
    R.accounts.deleted = { usernames: [], result: { status: 0, json: null } };
  } else {
    const result = await deleteAccounts(usernames);
    R.accounts.deleted = { usernames, result };
  }
  const after = listArchives();
  R.accounts.final = {
    count: after.count,
    extras: after.ids.filter((id) => !R.accounts.baseline.ids.includes(id)),
  };
  try {
    const roster = await fetch(BASE + '/api/v1/dev/roster');
    const j = await roster.json();
    R.accounts.roster = j && j.data && Array.isArray(j.data.roster) ? j.data.roster.length : null;
  } catch (_) { R.accounts.roster = null; }
}

/* ----------------------------------------------------------------- main */
(async () => {
  let fatal = null;
  try {
    await main();
  } catch (e) {
    fatal = e;
    log('中止：', e && e.stack ? e.stack : e);
    try { await shot('98-fatal.png'); } catch (_) {}
  } finally {
    R.browserVersion = browser ? browser.version() : '';
    try { await collectFrameErrors(); } catch (_) {}
    try { if (browser) await browser.close(); } catch (_) {}
    try { await cleanupAccounts(); } catch (e) { log('清理失败', e); }
    R.finishedAt = new Date().toISOString();
    R.fatal = fatal ? String(fatal.message || fatal) : null;
    try {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, 'journey-state.json'), JSON.stringify(R, null, 2), 'utf8');
      fs.writeFileSync(path.join(OUT, 'report.md'), buildReport(), 'utf8');
      log('报告：', path.join(OUT, 'report.md'));
    } catch (e) { log('写报告失败', e); }
    if (fatal) process.exitCode = 1;
  }
})();
