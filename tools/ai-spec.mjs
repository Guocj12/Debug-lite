#!/usr/bin/env node
/* tools/ai-spec.mjs —— 从代码生成战斗 AI 机制卡（不手写文档、不硬编码数字）
 *
 * 数据源：server/data/*.json（数值）+ server/core/engine.js（回合管线 / 判定顺序 / 伤害下限）
 *        + server/ai/ast.js（快照可见字段）+ server/ai/dsl.js（DSL 签名表）
 * 输出：≤60 行，直接喂给"只会写 JS 的模型"当上下文。
 * 用法：node tools/ai-spec.mjs
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => require(path.join(ROOT, p));

const cfg = load('server/data/battle-config.json');
const aiNodes = load('server/data/ai-nodes.json');
const templates = load('server/data/skill-templates.json').skillTemplates;
const mech = load('server/data/skill-mechanics.json');
const roles = load('server/data/role-templates.json').roleTemplates;
const dsl = load('server/ai/dsl.js');
const ast = load('server/ai/ast.js');
const engineSrc = readFileSync(path.join(ROOT, 'server/core/engine.js'), 'utf8');
const astSrc = readFileSync(path.join(ROOT, 'server/ai/ast.js'), 'utf8');

/* ---------- 从 engine.js 源码里抽结构（不复制数字） ---------- */
const sliceFn = (src, name) => {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return '';
  const end = src.indexOf('\n  }', start);
  return src.slice(start, end + 4);
};
const stepBlock = sliceFn(engineSrc, 'step');
const steps = [...stepBlock.matchAll(/\/\/\s*步骤\s*(\d+)\s*[：:]\s*([^\n（(]+)/g)]
  .map((m) => m[2].trim().replace(/\s+[A-Za-z]+$/, '')); // 去掉行内代码残留（如 "冷却递减 max"）
const judgeBlock = sliceFn(engineSrc, 'judge');
const phases = [...new Set([...judgeBlock.matchAll(/phase:\s*'([a-z]+)'/g)].map((m) => m[1]))];
const PHASE_CN = { base: '基地血量', role: '角色血量' };
const minDmg = (/Math\.max\((\d+),\s*Math\.floor\(raw\)\)/.exec(engineSrc) || [, '?'])[1];

/* ---------- 从 ast.js 源码里抽"AI 能看见什么" ---------- */
const fieldSet = (name) => {
  const m = new RegExp(`${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(astSrc);
  return m ? m[1].split(',').map((s) => s.trim().replace(/'/g, '')).join('/') : '?';
};
const actorFields = fieldSet('SNAPSHOT_ACTOR_FIELDS');
const skillFields = fieldSet('SNAPSHOT_SKILL_FIELDS');

const role = roles.find((r) => r.id === 'role_bal') || roles[0];
const pct = (v) => `${Math.round(v * 100)}%`;
const rangeOf = (t) => (Array.isArray(t.range) ? `射程[${t.range.join(',')}]`
  : t.range === undefined ? `位移${t.distance}格` : `射程${t.range}`);
const costOf = (t) => mech.costDims.filter((d) => t.baseCost && t.baseCost[d]).map((d) => `${d}${t.baseCost[d]}`).join('+') || '免费';
const skillLine = (t) => `${t.name}(${t.id}) ${t.type} ${rangeOf(t)} 消耗${costOf(t)} CD${t.cooldown}`;

/* ---------- 3 个最小示例（真建树 + 真校验，节点数由 ast.statsOf 算） ---------- */
const { program, loop, seq, if_, act, skill, cond } = dsl;
const examples = [
  ['空过', 'program(loop(seq([act.wait])))', program(loop(seq([act.wait])))],
  ['贴脸近战', "program(loop(seq([if_(cond.gap().absLte(2), [act.skill(2)], [act.move('closer')])])))",
    program(loop(seq([if_(cond.gap().absLte(2), [act.skill(2)], [act.move('closer')])])))],
  ['放风筝', "program(loop(seq([if_(cond.gap().absLte(2), [act.move('away')]), skill(1, { outOfRange: [act.move('closer')] })])))",
    program(loop(seq([if_(cond.gap().absLte(2), [act.move('away')]), skill(1, { outOfRange: [act.move('closer')] })])))],
];

/* ---------- 卡片 ---------- */
const out = [];
const w = (s = '') => out.push(s);

w('# 战斗 AI 机制卡（自动生成：server/data/*.json + engine/ast 源码 + dsl 签名；勿手改）');
w();
w(`场地 ${cfg.cells} 格 × ${cfg.cellPx}px = ${cfg.fieldPx}px；1 格 = ${cfg.cellPx}px；移动 ${cfg.movePx}px / 闪避 ${cfg.dodgePx}px；最近间距 ${cfg.minGapPx}px（${cfg.minGapPx / cfg.cellPx} 格）`);
w(`每 tick 顺序：${steps.join(' → ')}`);
w(`超时：tick ≥ ${cfg.overtimeStart} 起每 tick 双方角色与基地各扣 ceil(maxHp×${+(cfg.overtimeRatio * 100).toFixed(2)}%)；硬上限 ${cfg.hardCapTick} tick，到顶仍无判定 = draw`);
w(`行动：${aiNodes.actions.fixed.join(' / ')} / ${aiNodes.actions.parametric[0]}skill1..3（skill:skillN = 放第 N 槽技能）`);
w(`  移动 1 格 · 闪避 2 格且本 tick 闪避率 +${pct(cfg.dodgeChanceBonus)} · 转向只翻朝向 · 防御 def×${cfg.defendDefMul} · wait 空过`);
w(`技能（${mech.types ? Object.keys(mech.types).join('/') : '?'}）：${skillLine(templates[0])} | ${skillLine(templates[1])}`);
w(`  ${skillLine(templates[2])} | ${skillLine(templates[3])}`);
w(`资源：hp ${role.baseStats.hp} / mp ${role.baseStats.mp} / sp ${role.baseStats.sp}；每 tick 回 mp+${role.regen.mp} sp+${role.regen.sp}（上限封顶）`);
w(`释放条件：该槽 CD=0 且 ${mech.costDims.join('/')} ≥ 消耗（vertical 另需敌方格落在朝向射程内）`);
w(`伤害：atk×倍率×(1−def/(def+${cfg.defK}))×背刺${cfg.backstab}×暴击${(1 + cfg.critBonus).toFixed(1)}，取整后 ≥${minDmg}；撞人双方各 ×${cfg.collisionDmgMul}`);
w(`  撞基地 atk×${cfg.baseHitMul}（基地 def ${cfg.baseDef}，hp ${cfg.bases.p1.hp}）；防御时 def×${cfg.defendDefMul}`);
w(`胜负顺序：${phases.map((p) => PHASE_CN[p] || p).join(' → ')}（两者同时归零 = draw；前面阶段优先）`);
w(`AI 可见：${actorFields} / self.skills[i].{${skillFields}}（i=0..2 ↔ 槽 1..3，只投影自己）/ field.cellPx`);
w(`  x 是**格序号** 0..${cfg.cells - 1}；对 p2 引擎做世界镜像，故每个 AI 视角里"面朝 +1 = 面向对手"（facing=1 面向敌人）`);
w();
w('DSL（server/ai/dsl.js，require(\'../server/ai/dsl.js\')）：');
for (const [sig, note] of dsl.spec) w(`· ${sig} — ${note}`);
w();
w('示例（均已通过 ast.validate，节点数由 statsOf 现算）：');
for (const [name, code, prog] of examples) {
  const st = ast.statsOf(prog);
  const ok = ast.validate(prog).ok ? 'OK' : 'FAIL';
  w(`例·${name}：${code}`);
  w(`  → nodes=${st.nodes} depth=${st.depth} ${ok}`);
}
w('校验：node tools/ai-check.mjs programs/xxx.js [--emit out.json]');

const text = `${out.join('\n')}\n`;
process.stdout.write(text);
