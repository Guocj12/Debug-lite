/* =====================================================================
   app.js —— 启动 + 路由表（后续 8 个页面的接入点就在这里）
   ---------------------------------------------------------------------
   路由一览：
     #/login        登录/注册（免登录）
     #/hub          主界面（Hub，canvas 场景）
     #/warehouse    仓库独立页（与主界面弹窗同一套 Warehouse 组件）
     #/configs      出战配置页（三份配置：查看 / 设为出战 / 改名）
     #/box          开箱页（POST /me/box + 开箱演出）
     #/quick        快速对战发起页（POST /quick/run → 立刻进 #/battle）  ← 第三批
     #/battle       战斗承载（iframe + battle.html?replay=<id>&embed=1）  ← 第三批改造
     #/settle       结算屏（胜负 / 积分滚动 / 掉落 / 再打一场）            ← 第三批
     #/tournament   锦标赛（一轮 10 场：ranked/run + ranked/promote）      ← 第三批
     #/leaderboard  排行榜（GET /leaderboard：积分榜/段位榜 + 分页 + 本人名次）  ← 第四批
     #/records      战绩（两个 tab：GET /me/records + GET /me/defense）        ← 第四批
     #/settings     设置（昵称 / 改密码 / 退出登录 / 版本）                    ← 第四批
     #/profile      个人资料（GET /me 的身份与战绩摘要）                       ← 第四批
     #/ai           AI 编辑器（积木树 → 编译成 program → /me/ai/validate + /me/ai）← 第六批
     未知路由 → #/hub（需求 2）
   加新页面只需三件事：
     1) 在 ui/ 下写一个 mount(host)；
     2) 在本文件 ROUTES 里加一行 { path:'#/xxx', mount:..., needAuth:true }；
     3) 在 hub.js 的 fire() 里把按钮 action 指到 DL.Router.go('xxx')。
   ===================================================================== */
'use strict';

(function () {

/* 登录态闸门：未登录访问任何受保护页 → 回 #/login（需求 3） */
function gate(fn) {
  return function (host, query) {
    if (!DL.Session.has()) { DL.Router.go('login', true); return; }
    fn(host, query);
  };
}

var ROUTES = [
  { path: '#/login', needAuth: false, mount: function (host) {
      /* 已登录还来登录页：直接去主界面（避免"登录了还要再点一次"） */
      if (DL.Session.has()) {
        DL.fetchMe({ silent: true }).then(function (r) {
          if (r.ok) DL.Router.go('hub', true);
          else Pages.login(host);
        });
        return;
      }
      Pages.login(host);
    } },

  { path: '#/hub', needAuth: true, mount: function (host) { Hub.mount(host); }, unmount: function () { Hub.unmount(); } },

  { path: '#/warehouse', needAuth: true, mount: function (host) { Pages.warehouse(host); },
    unmount: function () { Warehouse.unmount(); } },

  /* 本批：出战配置页 + 开箱页 */
  { path: '#/configs', needAuth: true, mount: function (host) { Configs.mount(host); },
    unmount: function () { Configs.unmount(); } },
  { path: '#/box', needAuth: true, mount: function (host) { BoxPage.mount(host); },
    unmount: function () { BoxPage.unmount(); } },

  /* ------------------------------------------------------- 第四批：榜单/战绩/账号 */
  { path: '#/leaderboard', needAuth: true,
    mount: function (host, query) { Leaderboard.mount(host, query); },
    unmount: function () { Leaderboard.unmount(); } },
  { path: '#/records', needAuth: true,
    mount: function (host, query) { Records.mount(host, query); },
    unmount: function () { Records.unmount(); } },
  { path: '#/settings', needAuth: true,
    mount: function (host) { Settings.mount(host); },
    unmount: function () { Settings.unmount(); } },
  { path: '#/profile', needAuth: true,
    mount: function (host) { Profile.mount(host); },
    unmount: function () { Profile.unmount(); } },

  /* ------------------------------------------------- 第六批：AI 编辑器 */
  /* 积木树 → 编译成 program → POST /me/ai/validate 实时校验 / POST|PUT /me/ai 保存。
     页面自己持有树模型（不含服务端蓝图），见 ui/ai-model.js + ui/ai-editor.js */
  { path: '#/ai', needAuth: true,
    mount: function (host) { AiEditor.mount(host); },
    unmount: function () { AiEditor.unmount(); } },

  /* ---------------------------------------------------- 第三批：对战链路 */  /* 主界面点「快速对战」→ #/quick 立刻 POST /api/v1/quick/run → #/battle 观战 → #/settle 结算 */
  { path: '#/quick', needAuth: true,
    mount: function (host, query) { Quick.mount(host, query); },
    unmount: function () { Quick.unmount(); } },

  { path: '#/tournament', needAuth: true,
    mount: function (host) { Tournament.mount(host); },
    unmount: function () { Tournament.unmount(); } },

  /* 战斗承载：统一 iframe + battle.html?replay=<id>&embed=1（见 ui/battle-embed.js）
     · 结束 → battle.html postMessage({type:'battle:end'}) → 定格 1.1s（让"对局结束"看得见）→ #/settle
     · 从战绩页点「看回放」进来时 store.source==='records'：那是**旧局回放**，
       播完/失败都回 #/records（再进结算屏会让人以为刚打完一场，也会给错的"再打一场"） */
  { path: '#/battle', needAuth: true, mount: function (host, query) {
      var q = String(query || '');
      var mReplay = /(?:^|&)replay=([^&]+)/.exec(q);
      var mMode = /(?:^|&)mode=(\w+)/.exec(q);
      var mode = mMode && mMode[1] === 'ranked' ? 'ranked' : 'quick';
      if (!mReplay) { DL.Router.go('quick', true); return; }
      var replayId;
      try { replayId = decodeURIComponent(mReplay[1]); } catch (e) { replayId = mReplay[1]; }
      var run = BattleEmbed.store.get() || {};
      var from = run.source === 'records' ? 'records' : null;
      BattleEmbed.open({
        replayId: replayId,
        mode: mode,
        p1: (run.self && run.self.nickname) || '',
        p2: (run.opponent && run.opponent.nickname) || '',
        onEnd: function (d) {
          /* 帧数/胜者/判定以战斗屏真正播完的那份数据为准（回放接口的权威值） */
          BattleEmbed.store.patch({
            frames: d.frames || undefined,
            winner: d.winner || undefined,
            verdictPhase: d.phase || undefined
          });
          setTimeout(function () { DL.Router.go(from || 'settle', true); }, 1100);
        },
        onError: function (d) {
          DL.toast('回放加载失败：' + (d.code || ''), 'err');
          setTimeout(function () {
            BattleEmbed.close();
            DL.Router.go(from || (mode === 'ranked' ? 'tournament' : 'hub'), true);
          }, 1600);
        }
      });
    },
    unmount: function () { BattleEmbed.close(); } },

  { path: '#/settle', needAuth: true,
    mount: function (host) { Settle.mount(host); },
    unmount: function () { Settle.unmount(); } }
];

function install() {
  ROUTES.forEach(function (r) {
    var name = r.path.replace(/^#\//, '');
    DL.Router.add(name, {
      mount: r.needAuth ? gate(r.mount) : r.mount,
      unmount: r.unmount
    });
  });
}

var booted = false;

function boot() {
  /* 只装一次、只启一次：DOMContentLoaded 与"脚本晚于 DOM 就绪"两条路径都可能踩到同一帧 */
  if (booted) return;
  booted = true;

  install();

  /* 没有 hash（裸开 http://host/ 或外部链接进来）：有 token 进主界面，否则进登录。
     ⚠ 这里**不能**再 `location.replace(...); return;`：
       location.replace 只做片段导航，不会重新执行 boot，于是 startRouter() 永远不跑，
       地址栏虽然变成 #/login，但 render() 一次都没发生 → #view 空白（原致命 bug）。
     现在改成：先把目标路由写进地址栏，然后**照常** DL.boot() 一次。
       · 用 history.replaceState 改 hash：不新增历史记录，也不派发 hashchange，
         因此随后的 startRouter() 里的首次 render() 是**唯一**一次挂载（无重复 mount）；
       · 极端环境（某些 file:// / 沙箱）replaceState 不可用时回退 location.hash：
         它派发的 hashchange 会落到 startRouter 已注册的监听上，
         而 render() 自带 "同名同 route 直接 return" 的幂等保护，仍然只挂一次。 */
  if (!location.hash) {
    var want = DL.Session.has() ? '#/hub' : '#/login';
    var url = location.pathname + location.search + want;
    try { window.history.replaceState(null, '', url); }
    catch (e) { location.hash = want; }
  }

  DL.boot();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
