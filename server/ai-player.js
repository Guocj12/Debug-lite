'use strict';
/* server/ai-player.js —— 「AI 玩家」判定的**唯一处**（2026-11-21 用户要求：AI 号无限量装备）
 *
 * 用户口径（已确认）：
 *   · AI 号的全部青色（mythic）物品**不限量**：同一件物品可以同时占多个位置 / 多份配置，
 *     不会再撞 `loadout_invalid（同一物品被多处引用）` 或 `item_in_use（409 跨配置占用）`。
 *   · 普通玩家行为**完全不变**：本开关默认关，关闭时下面每个判定恒 false。
 *
 * 两段式判定（**两段同时成立才算 AI 号**）：
 *   ① 总闸 `DL_AI_PLAYER=1`（环境变量，默认关）。关闸 → 一律按普通玩家走既有规则。
 *   ② 账号标记：`archive.flags.aiPlayer === true`（由 `POST /api/v1/dev/grant-items` 幂等打上，
 *      走 journal `account.patched` 记录，可重放/可审计），
 *      或 开发阵容号（昵称 rosterNN / TANK / WALKER / DODGER —— 与 `server/index.js` 的 dev/roster
 *      过滤同一正则），这样 `DL_AI_PLAYER=1` + 现成 dev 阵容就能直接验收。
 *
 * 保留不放的设计规则（AI 号同样受约束）：`slot_type_mismatch`（类型匹配）、
 *   `slot_occupied`（槽已占用）、`points_exceeded`（角色插件点数）、`tier_locked`（段位门控）。
 */

const SWITCH_ENV = 'DL_AI_PLAYER';

// 开发阵容昵称（与 server/index.js 的 `:546` 过滤、dev/roster.js 的 NICK_PREFIX 同源）
const ROSTER_NICKNAME = /^(roster\d+|tank|walker|dodger)$/i;

function envOf(opts) {
  const e = opts && opts.env;
  return e && typeof e === 'object' ? e : process.env;
}

// 总闸：`DL_AI_PLAYER=1`（其余任何取值 = 关）
function switchOn(opts) {
  return String(envOf(opts)[SWITCH_ENV] || '') === '1';
}

// 账号标记：`flags.aiPlayer === true`（只有 === true 才算，字符串/1 都不算，避免误判）
function marked(archive) {
  const f = archive && archive.flags;
  return !!(f && f.aiPlayer === true);
}

function isRosterNickname(archive) {
  return ROSTER_NICKNAME.test(String((archive && archive.nickname) || ''));
}

/** 该档案是否按「AI 号」处理（总闸关 → 恒 false） */
function aiPlayerOf(archive, opts) {
  if (!switchOn(opts)) return false;
  return marked(archive) || isRosterNickname(archive);
}

module.exports = {
  SWITCH_ENV,
  ROSTER_NICKNAME,
  switchOn,
  marked,
  isRosterNickname,
  aiPlayerOf,
};
