'use strict';
/* tools/samples/brawler.js —— ai-bench 的第二个示例程序（贴身连招流）
 *
 * 与 kite.js 对照：不做"保持射程"，而是一路推进，进入技能 1 射程内就用技能 1，
 * 技能 1 冷却期间用技能 2（若装配），资源不够则普通防御。用来观察 castsAttempted /
 * outOfRangeCast / cooldown 三类诊断在"高频释放"程序上的分布。
 *
 * 方向无关（镜像世界下同样成立）：只看有符号 gap = enemy.x − self.x。
 */

const act = (name) => ({ type: 'action', name });
const get = (path) => ({ type: 'get', path });
const lit = (value) => ({ type: 'literal', value });
const seq = (statements) => ({ type: 'seq', statements });
const cmp = (op, left, right) => ({ type: 'cmp', op, left, right });
const arith = (op, left, right) => ({ type: 'arith', op, left, right });
const logic = (op, left, right) => ({ type: 'logic', op, left, right });

const gap = () => arith('-', get('enemy.x'), get('self.x'));

const slot = (i, field) => get(`self.skills[${i}].${field}`);
const canCast = (i) => logic('and',
  logic('and', slot(i, 'ready'), cmp('>=', get('self.mp'), slot(i, 'costMp'))),
  logic('and', cmp('>=', get('self.sp'), slot(i, 'costSp')), cmp('>', get('self.hp'), slot(i, 'costHp'))));

// 前进/后退二选一（|gap| > 射程就推进到射程内；敌在身后则转身靠近）
const approach = () => ({
  type: 'if',
  cond: cmp('<', gap(), lit(0)),
  then: seq([act('move_left')]),
  else: seq([act('move_right')]),
});

// 主逻辑：能放技能 1 → 放；否则能放技能 2 → 放；否则推进
const body = seq([{
  type: 'if',
  cond: cmp('<=', gap(), slot(0, 'range')),
  then: seq([{
    type: 'if',
    cond: canCast(0),
    then: seq([act('skill:skill1')]),
    else: seq([{
      type: 'if',
      cond: canCast(1),
      then: seq([act('skill:skill2')]),
      else: approach(),
    }]),
  }]),
  else: approach(),
}]);

module.exports = {
  type: 'program',
  version: 2,
  body: seq([{ type: 'loop', kind: 'while', cond: lit(true), body }]),
};
