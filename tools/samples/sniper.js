'use strict';
/* tools/samples/sniper.js —— **故意写坏的**示例：不判射程，永远尝试放技能 3
 *
 * 用途：验证 ai-bench 的诊断能抓到"想放技能但被引擎拒掉"。
 *   · 本程序每 tick 都产出 `skill:skill3` → castsAttempted 恒 = 帧数
 *   · 技能 3 是 starter 身体里的定点类（vertical），引擎 canCast 会按射程拒绝 →
 *     outOfRangeCast 明显 > 0（其余原因：cooldown / resource）
 * 用法：node tools/ai-bench.mjs tools/samples/sniper.js --vs tank --seeds 2
 */

const act = (name) => ({ type: 'action', name });
const lit = (value) => ({ type: 'literal', value });
const seq = (statements) => ({ type: 'seq', statements });

module.exports = {
  type: 'program',
  version: 2,
  body: seq([{
    type: 'loop',
    kind: 'while',
    cond: lit(true),
    body: seq([act('skill:skill3')]),
  }]),
};
