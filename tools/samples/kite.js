'use strict';
/* tools/samples/kite.js —— ai-bench / ai-deploy / ai-arena 的示例程序（风筝流）
 *
 * 形态 = server/ai/ast.js 的 v2 程序 AST（type:'program' / version:2 / body 是 seq）。
 * 逻辑（方向无关，镜像世界下同样成立）：
 *   gap = enemy.x − self.x          （快照 x 是**格序号**，D-174）
 *   gap >  range → move_right       （太远就推进）
 *   gap < −range → move_left        （敌人绕到身后就后撤）
 *   否则：技能 1 ready → skill:skill1；不 ready → wait（等 CD/资源）
 * 射程取自快照 `self.skills[0].range`（AI 只投影自己的技能数据，D-178），不写死数字。
 *
 * 用法：node tools/ai-bench.mjs tools/samples/kite.js --vs tank,walker,dodger --seeds 3
 * 把它换成你自己的程序：同一形状（导出 program AST，或导出 () => program，或导出 {program}）。
 */

const act = (name) => ({ type: 'action', name });
const get = (path) => ({ type: 'get', path });
const lit = (value) => ({ type: 'literal', value });
const seq = (statements) => ({ type: 'seq', statements });
const cmp = (op, left, right) => ({ type: 'cmp', op, left, right });
const arith = (op, left, right) => ({ type: 'arith', op, left, right });
const logic = (op, left, right) => ({ type: 'logic', op, left, right });

const gap = () => arith('-', get('enemy.x'), get('self.x')); // >0 = 敌在右
const reach = () => get('self.skills[0].range');             // 向前射程（格）
const negReach = () => arith('-', lit(0), reach());
const slot0 = (field) => get(`self.skills[0].${field}`);

// 技能可用 = ready 且 蓝/耐力够（HP 也够，避免自杀式耗血）
const castable = () => logic('and',
  logic('and', slot0('ready'), cmp('>=', get('self.mp'), slot0('costMp'))),
  logic('and', cmp('>=', get('self.sp'), slot0('costSp')), cmp('>', get('self.hp'), slot0('costHp'))));

const inRange = () => seq([{
  type: 'if',
  cond: castable(),
  then: seq([act('skill:skill1')]),
  else: seq([act('wait')]),
}]);

module.exports = {
  type: 'program',
  version: 2,
  body: seq([{
    type: 'loop',
    kind: 'while',
    cond: lit(true),
    body: seq([{
      type: 'if',
      cond: cmp('>', gap(), reach()),
      then: seq([act('move_right')]),
      else: seq([{
        type: 'if',
        cond: cmp('<', gap(), negReach()),
        then: seq([act('move_left')]),
        else: inRange(),
      }]),
    }]),
  }]),
};
