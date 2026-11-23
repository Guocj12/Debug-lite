/* =====================================================================
   boardkit.js —— 排行榜 / 战绩 / 资料三页共用的小件（纯格式化，无 UI）
   ---------------------------------------------------------------------
   为什么要单独一个文件：三页都要「段位中文名 / 胜平负中文 / 模式中文 /
   时间格式 / 对手昵称（publicId → 昵称）」。抄三份必然走形，所以抽这里。

   接口契约（2026-11-15 curl 实测）：
     GET /api/v1/dev/roster   （无需鉴权）
       → { roster:[{ nickname:'Roster12', publicId:'u_356a51c0', playerId, role, rolePlugins, skills }] }
       共 23 个账号（devroster01..23 建号，昵称 Roster01..20 + TANK/WALKER/DODGER）。
       2026-11-23：战绩/防守/排位接口现在**直接回带 opponentNickname**，优先用它；
       dev/roster 只作旧接口/旧数据的兜底映射；两者都没有才回 publicId。
   ===================================================================== */
'use strict';

var BoardKit = (function () {

var TIER_CN = { common: '普通', rare: '稀有', epic: '史诗', legendary: '传说', mythic: '神话' };
var MODE_CN = { quick: '快速', ranked: '排位', defense: '防守' };

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

/* 表格里的时间：MM-DD HH:mm（同年不写年份，省两格宽） */
function fmtTime(ms) {
  if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
  var d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
/* 详情里的时间：带年份，精确到分 */
function fmtFull(ms) {
  if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
  var d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function tierCn(t) { return TIER_CN[t] || t || '—'; }
function modeCn(m) { return MODE_CN[m] || m || '—'; }
function resCn(r) { return r === 'win' ? '胜' : (r === 'loss' ? '负' : (r === 'draw' ? '平' : '—')); }
function sign(v) { return (v > 0 ? '+' : '') + v; }

/* publicId → 昵称；调用方给了 nickname 就直接用；都查不到才回 publicId（界面不编造名字） */
var names = null, namesP = null;
function loadNames() {
  if (namesP) return namesP;
  namesP = DL.get('/api/v1/dev/roster', { silent: true }).then(function (r) {
    names = {};
    if (r.ok && r.data && r.data.roster) {
      r.data.roster.forEach(function (it) {
        if (it && it.publicId) names[it.publicId] = it.nickname || '';
      });
    }
    return names;
  });
  return namesP;
}
function nameOf(publicId, nickname) {
  var nk = (nickname === undefined || nickname === null) ? '' : String(nickname).trim();
  if (nk) return nk;
  var id = String(publicId === undefined || publicId === null ? '' : publicId);
  if (!id) return '—';
  if (names && names[id]) return names[id];
  return id;
}

/* 胜率：只在场次 > 0 时有意义，0 场回 '—'（不显示 0%，那会被读成"输光了"） */
function winRate(wins, games) {
  if (!games) return '—';
  return (Math.round(wins / games * 1000) / 10) + '%';
}

return {
  TIER_CN: TIER_CN, MODE_CN: MODE_CN,
  fmtTime: fmtTime, fmtFull: fmtFull,
  tierCn: tierCn, modeCn: modeCn, resCn: resCn, sign: sign, winRate: winRate,
  loadNames: loadNames, nameOf: nameOf,
  names: function () { return names || {}; }
};
})();

window.BoardKit = BoardKit;
