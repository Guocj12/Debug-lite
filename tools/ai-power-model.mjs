#!/usr/bin/env node
'use strict';
/* tools/ai-power-model.mjs —— v2（基线 = 第18轮）：从战斗机制推导的「贡献值」模型
 *
 * 定位：**粗调工具**。回答两件事：① 各类属性的边际贡献；② 现有物品「贡献/点数」是否自洽。
 * 尺子：P = DPS × EHP（兰彻斯特平方律），**1 贡献点 = 相对战力 +1%**（= 100 × ΔlnP）
 *
 * v2 相对 v1 的三处机制升级（都是第18轮实测逼出来的）：
 *   A. **资源池合并**：mp/sp 是三个槽共用的池子。每帧需求 Σ(cost_s/cd_s) 对每帧供给 (cap/T + regen)。
 *      第18轮实测：mp 需求 8.52/帧 vs 供给 5.27 → 缩放 0.62（mp 是瓶颈，与"见底侧 MP 77 / SP 15"一致）。
 *   B. **技能变体走实测**：直接读 244 场回放帧里"每个变体（专属插件/模板）每次施放的实际伤害、命中数、
 *      控制帧、位移格"，不再用参数推算（专属插件的 area/多弹/控制因此第一次被真实计价）。
 *   C. **时间价值重算**：局长 8.49 → 18.95 帧，1 帧 = 100/18.95 = 5.28 点（v1 是 11.78）。
 *
 * 数值来源（全部可复现）：
 *   server/core/engine.js       伤害链路 / 压缩分段（工具从源码正则提取并断言）
 *   server/battle.js            inflateSkill / BALANCE18（cd+2 → 夹 ≥4；cost×1.5 + 口味重分；回复×0.75 最低 1）
 *   server/data/*.json          模板 / 插件 / 词条 / 品质 / 战场
 *   runs/pm/mech-coeffs18.json  第18轮实测系数（r18 = 新；v1 = 第17轮，用于新旧对比）
 *   runs/pm/template-stats-r18.json  逐变体实测（casts/命中/伤害/控制帧/位移格）
 *   runs/pm/panels18.json       40 套配置装配后面板（含 inflateSkill 后的 cd/cost）
 *
 * 用法：
 *   node tools/ai-power-model.mjs                        # 换算表（文本）
 *   node tools/ai-power-model.mjs --emit-md [--out F]    # Markdown（物品对照 + 建议）
 *   node tools/ai-power-model.mjs --json F
 *   node tools/ai-power-model.mjs --selfcheck runs/round18_40x780x5.json
 *   node tools/ai-power-model.mjs --frames v1            # 用第17轮实测系数（新旧对比）
 *
 * 可复现：纯读表 + 算术，无随机、无网络。node --check 通过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireCjs = createRequire(import.meta.url);
const cjs = (p) => requireCjs(path.join(ROOT, p));
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

function parseArgs(argv) {
  const o = { emitMd: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--emit-md') o.emitMd = true;
    else if (a === '--json') o.json = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--selfcheck') o.selfcheck = argv[++i];
    else if (a === '--frames') o.frames = argv[++i];
    else if (a === '--panels') o.panels = argv[++i];
    else if (a === '--help') o.help = true;
  }
  return o;
}
const ARGS = parseArgs(process.argv.slice(2));
if (ARGS.help) { console.log('node tools/ai-power-model.mjs [--emit-md] [--out F] [--json F] [--selfcheck F] [--frames r18|v1]'); process.exit(0); }

/* ============================ 1. 常量（源码/数据表） ============================ */
const CFG = cjs('server/data/battle-config.json');
const QUALITY = Object.fromEntries(cjs('server/data/qualities.json').qualities.map((q) => [q.id, q]));
const ROLE_T = cjs('server/data/role-templates.json').roleTemplates;
const SKILL_T = cjs('server/data/skill-templates.json').skillTemplates;
const PLUGINS = cjs('server/data/plugins.json').plugins;
const AFFIX = cjs('server/data/affix-registry.json').affixes;
const MECH = cjs('server/data/skill-mechanics.json');
const battleMod = cjs('server/battle.js');

const DEF_K = CFG.defK;
const BACKSTAB = CFG.backstab;
const CRIT_BONUS = CFG.critBonus;
const CELL_PX = CFG.cellPx;
const START_GAP = CFG.startX.p2 - CFG.startX.p1;

const ENGINE_SRC = fs.readFileSync(path.join(ROOT, 'server/core/engine.js'), 'utf8');
const RE_C = /if \(v <= 30\) return v \* ([\d.]+);\s*if \(v <= 60\) return 30 \* ([\d.]+) \+ \(v - 30\) \* ([\d.]+);\s*if \(v <= 100\) return 30 \* ([\d.]+) \+ 30 \* ([\d.]+) \+ \(v - 60\) \* ([\d.]+);\s*return 30 \* ([\d.]+) \+ 30 \* ([\d.]+) \+ 40 \* ([\d.]+) \+ \(v - 100\) \* ([\d.]+);/;
const CMR = ENGINE_SRC.match(RE_C);
if (!CMR) throw new Error('engine.js 压缩分段未识别：源码已变，请同步更新 RE_C 与推导');
const SLOPES = [Number(CMR[1]), Number(CMR[3]), Number(CMR[6]), Number(CMR[10])];
const BREAKS = [30, 60, 100];
function compress(v) {
  let acc = 0;
  for (let i = 0; i < 3; i += 1) {
    if (v <= BREAKS[i]) return acc + (v - (i === 0 ? 0 : BREAKS[i - 1])) * SLOPES[i];
    acc += (BREAKS[i] - (i === 0 ? 0 : BREAKS[i - 1])) * SLOPES[i];
  }
  return acc + (v - BREAKS[2]) * SLOPES[3];
}
const bandOf = (v) => {
  const i = v <= 30 ? 0 : v <= 60 ? 1 : v <= 100 ? 2 : 3;
  return { i, slope: SLOPES[i], elasticity: (SLOPES[i] * v) / compress(v) };
};
const reductionOf = (def) => DEF_K / (def + DEF_K);

/* ============================ 2. 实测系数 ============================ */
const CO = readJson('runs/pm/mech-coeffs18.json');
const USE = ARGS.frames === 'v1' ? 'v1' : 'r18';
const M = CO[USE];
const TVAR = CO.template.templates;
const T_MATCH = M.means.ticks;
const T_KILL = T_MATCH;
const TIME_POINT = 100 / T_KILL;
const OPP_DPT = M.oppDmgPerTick || 10.7;        // 对手每帧输出（伤害当量）
const GEOM_HIT = M.summary.hitRate;
const pCollide = (lv) => (M.byLevel && M.byLevel[String(lv)] ? M.byLevel[String(lv)].pCollide : 0);
/** 保序池化：L2/L3/L4 单看样本不足（L3 只有 467 发），合并成一个"弱弹级"档 */
const pCollidePooled = (lv) => {
  if (lv <= 1) return pCollide(lv);
  let sp = 0; let c = 0;
  for (const k of ['2', '3', '4']) {
    const b = M.byLevel && M.byLevel[k];
    if (!b) continue;
    sp += b.spawn; c += b.collide;
  }
  return sp ? c / sp : 0;
};

/* ============================ 3. 基线 ============================ */
const PANELS = readJson(ARGS.panels || 'runs/pm/panels18.json');
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const meanOf = (arr, f) => mean(arr.map(f).filter((x) => typeof x === 'number' && Number.isFinite(x)));

const BASE_STATE = (() => {
  const stats = {};
  for (const k of ['hp', 'atk', 'def', 'sp', 'mp']) stats[k] = meanOf(PANELS, (p) => p.stats[k]);
  const special = {};
  for (const k of ['critChance', 'critMul', 'lifesteal', 'dodgeChance', 'thorns', 'lowHpAtk']) special[k] = meanOf(PANELS, (p) => p.special[k] || 0);
  const regen = {};
  for (const k of ['hp', 'mp', 'sp']) regen[k] = meanOf(PANELS, (p) => p.regen[k] || 0);
  return { stats, special, regen, tag: `第18轮 40 套实战配置均值（panels18.json, n=${PANELS.length}）` };
})();

// 基线「平均技能组」：40 套里全部 120 个槽位的均值（cd 4.13、cost mp11.7/sp8.2、mult 1.02）
const AVG_SLOT = (() => {
  const arr = [];
  for (const p of PANELS) for (const s of p.skills) arr.push(s);
  return {
    n: arr.length,
    cd: meanOf(arr, (s) => s.cooldown),
    mp: meanOf(arr, (s) => s.cost.mp || 0),
    sp: meanOf(arr, (s) => s.cost.sp || 0),
    mult: meanOf(arr, (s) => s.multiplier),
    level: meanOf(arr, (s) => s.bulletLevel),
  };
})();
// 实测施法利用率：cd / 实测施法间隔（= AI 实际能跑到 cd 的几成）
const UTILIZATION = (() => {
  const gaps = Object.values(M.gapDetail || {}).map((g) => g.meanGap).filter((x) => typeof x === 'number');
  return Math.min(1, AVG_SLOT.cd / (gaps.length ? mean(gaps) : AVG_SLOT.cd));
})();
// 实测「每帧命中次数」（荆棘等"每次受击触发"的机制）
const HITS_PER_TICK = (() => {
  if (!M.byLevel) return 0.38;
  let hits = 0;
  for (const v of Object.values(M.byLevel)) hits += v.hits;
  const sideTicks = (M.matches || 244) * 2 * T_MATCH;
  return sideTicks ? hits / sideTicks : 0.38;
})();
const LOWHP_DUTY = 0.35;   // 低血加攻的触发占空比（帧数据未记 hp 曲线，一阶假设）

const slotOf = (i) => ({
  sid: `avg${i}`, type: 'avg', multiplier: AVG_SLOT.mult, cost: { hp: 0, mp: AVG_SLOT.mp, sp: AVG_SLOT.sp },
  cooldown: AVG_SLOT.cd, bulletLevel: Math.round(AVG_SLOT.level), bulletCount: 1, falloff: 0, trueDamage: false,
});
const BASE_KIT = [slotOf(1), slotOf(2), slotOf(3)];

function critExpect(st) {
  const p = Math.min(1, st.special.critChance || 0);
  const m = 1 + CRIT_BONUS + (st.special.critMul || 0);
  return { p, m, e: 1 + p * (m - 1) };
}
/** 资源池：每帧供给 vs 每帧需求（A 项） */
function resourceOf(st, kit) {
  const out = {};
  let scale = 1;
  for (const dim of ['mp', 'sp']) {
    let demand = 0;
    for (const s of kit) demand += (s.cost[dim] || 0) / Math.max(1, s.cooldown);
    const cap = dim === 'mp' ? st.stats.mp : st.stats.sp;
    const supply = cap / T_MATCH + (st.regen[dim] || 0);
    const k = demand > 0 ? Math.min(1, supply / demand) : 1;
    out[dim] = { demand: +demand.toFixed(3), supply: +supply.toFixed(3), scale: +k.toFixed(3) };
    scale = Math.min(scale, k);
  }
  out.scale = +scale.toFixed(3);
  return out;
}
function skillDps(st, sk, opts) {
  const o = opts || {};
  const red = sk.trueDamage ? 1 : reductionOf(o.def === undefined ? BASE_STATE.stats.def : o.def);
  const ce = critExpect(st);
  const raw = st.stats.atk * sk.multiplier * red * (o.backstab ? BACKSTAB : 1) * ce.e;
  const dmg = Math.max(1, compress(raw));
  const surv = 1 - pCollide(sk.bulletLevel);
  const hits = (sk.bulletCount || 1) * GEOM_HIT * surv;
  return { dmg, raw, band: bandOf(raw), surv, hits };
}
function powerOf(st, kit) {
  const res = resourceOf(st, kit);
  // 实际施法率 = min(资源缩放, 实测利用率)：资源再多也超不过 AI 的施法节奏（实测 81%）
  const eff = Math.min(res.scale, UTILIZATION);
  const sp = st.special || {};
  let dps = 0;
  for (const sk of kit) {
    const d = skillDps(st, sk, { def: BASE_STATE.stats.def });
    dps += d.dmg * d.hits * (eff / Math.max(1, sk.cooldown));
  }
  // 非乘区机制（一阶折算）
  dps += (sp.thorns || 0) * st.stats.atk * HITS_PER_TICK;              // 荆棘：招招反伤
  dps *= 1 + (sp.lowHpAtk || 0) * LOWHP_DUTY;                          // 低血加攻（35% 帧占空比假设）
  const resRef = resourceOf(BASE_STATE, BASE_KIT);
  const effRef = Math.min(resRef.scale, UTILIZATION);
  let dpsRef = 0;
  for (const sk of BASE_KIT) {
    const d = skillDps(BASE_STATE, sk, { def: st.stats.def });
    dpsRef += d.dmg * d.hits * (effRef / Math.max(1, sk.cooldown));
  }
  let ttk = dpsRef > 0 ? st.stats.hp / dpsRef : Infinity;
  const dodge = Math.min(0.95, sp.dodgeChance || 0);
  ttk /= 1 - dodge;                                                    // 闪避：EHP ÷(1−p)
  const ls = Math.min(0.95, sp.lifesteal || 0);
  ttk *= 1 + Math.min(3, (ls * dps * T_MATCH) / Math.max(1, st.stats.hp)); // 吸血：有限时域
  return { P: dps * ttk, dps, dpsRef, ttk, res, eff };
}
const BASE_P = powerOf(BASE_STATE, BASE_KIT);

function baseState() { return { stats: { ...BASE_STATE.stats }, special: { ...BASE_STATE.special }, regen: { ...BASE_STATE.regen } }; }
function contribOf(mutate) {
  const st = baseState();
  const kit = BASE_KIT.map((s) => ({ ...s, cost: { ...s.cost } }));
  const extra = mutate(st, kit) || null;
  const P = powerOf(st, kit).P;
  return { contrib: 100 * Math.log(P / BASE_P.P), P, extra };
}

/* ============================ 4. 单位换算表 ============================ */
function unitTable() {
  const rows = [];
  const push = (key, label, contrib, note, extra) => rows.push({ key, label, contrib: contrib === null ? null : +contrib.toFixed(2), note, ...(extra || {}) });
  const S = BASE_STATE.stats;
  const ce = critExpect(BASE_STATE);
  const res = resourceOf(BASE_STATE, BASE_KIT);
  const gaps = Object.values(M.gapDetail || {}).map((g) => g.meanGap).filter((x) => typeof x === 'number');
  const U = Math.min(1, AVG_SLOT.cd / (gaps.length ? mean(gaps) : AVG_SLOT.cd));

  push('atk', '攻击 +1', contribOf((st) => { st.stats.atk += 1; }).contrib,
    `∂lnP/∂atk = e/atk，e=${bandOf(S.atk).elasticity.toFixed(2)}（段 ${['≤30', '30–60', '60–100', '>100'][bandOf(S.atk).i]}），atk=${S.atk.toFixed(1)}`);
  push('hp', '生命 +1', contribOf((st) => { st.stats.hp += 1; }).contrib, `1/hp = 1/${S.hp.toFixed(1)}`);
  push('def', '防御 +1', contribOf((st) => { st.stats.def += 1; }).contrib, `e/(def+${DEF_K})，def=${S.def.toFixed(1)}`);
  push('critP', '暴击率 +1%', contribOf((st) => { st.special.critChance = Math.min(1, (st.special.critChance || 0) + 0.01); }).contrib,
    `(m−1)/(1+p(m−1))，p=${(ce.p * 100).toFixed(1)}% m=${ce.m.toFixed(2)}`);
  push('critMul1', '暴击倍率 +1.0', contribOf((st) => { st.special.critMul = (st.special.critMul || 0) + 1; }).contrib, 'p/(1+p(m−1))');
  push('critMul01', '暴击倍率 +0.01（词条刻度）', contribOf((st) => { st.special.critMul = (st.special.critMul || 0) + 0.01; }).contrib, 'rp_critdmg / sk_critdmg 的单位');
  push('capMp', 'MP 上限 +1', contribOf((st) => { st.stats.mp += 1; }).contrib, `供给 += 1/T = ${(1 / T_MATCH).toFixed(3)}/帧（mp 缩放 ${res.mp.scale}）`);
  push('capSp', 'SP 上限 +1', contribOf((st) => { st.stats.sp += 1; }).contrib, `同上（sp 缩放 ${res.sp.scale}）`);
  push('regenMp', '回蓝 +1/帧', contribOf((st) => { st.regen.mp += 1; }).contrib, `供给 += 1/帧；需求 ${res.mp.demand} / 供给 ${res.mp.supply}`);
  push('regenSp', '回体 +1/帧', contribOf((st) => { st.regen.sp += 1; }).contrib, `需求 ${res.sp.demand} / 供给 ${res.sp.supply}`);
  const closeRate = Math.max(0.1, (START_GAP / CELL_PX - M.means.dist / CELL_PX) / Math.max(0.1, M.firstCastTick.p1));
  const dtRange = 1 / closeRate;
  push('range', '射程 +1 格', TIME_POINT * dtRange,
    `接近速度 ${closeRate.toFixed(2)} 格/帧（首发 ${M.firstCastTick.p1.toFixed(2)} 帧、剩 ${(M.means.dist / CELL_PX).toFixed(2)} 格）→ Δt=${dtRange.toFixed(3)} 帧 × ${TIME_POINT.toFixed(2)} 点/帧`);
  const lv = (a, b) => ((1 - pCollidePooled(b)) / (1 - pCollidePooled(a)) - 1);
  push('level32', '弹级 3→2', 100 * lv(3, 2), `实测被撞 ${(pCollide(3) * 100).toFixed(1)}% → ${(pCollide(2) * 100).toFixed(1)}%；L2/L3/L4 单看无统计差异，按保序池化 ${(pCollidePooled(2) * 100).toFixed(1)}% → 真实差 ≈0`);
  push('level21', '弹级 2→1', 100 * lv(2, 1), `实测被撞 ${(pCollidePooled(2) * 100).toFixed(1)}% → ${(pCollide(1) * 100).toFixed(1)}%（含定点不参与互撞）`);
  const d3 = (M.dispGroups || {})['d3/nopass'] || null;
  push('disp', '位移 +1 格（前向）', TIME_POINT * (1 - (d3 ? d3.zeroShare : 0)),
    `实测 3 格位移 ${d3 ? (d3.zeroShare * 100).toFixed(1) : '?'}% 对撞归零 → 每格只剩 ${(1 - (d3 ? d3.zeroShare : 0)).toFixed(2)} 帧价值`);
  push('backstab', '背刺命中 1 次', (() => {
    const d = skillDps(BASE_STATE, BASE_KIT[0], {});
    return 100 * ((BACKSTAB - 1) * d.dmg) / BASE_STATE.stats.hp;
  })(), `(1.5−1)×单发伤害/EHP；实测触发 ${(M.summary.backstabRate * 100).toFixed(2)}% → 实际≈0`);
  push('control', '控场 1 帧', TIME_POINT, `剥夺 1 帧 = 对手 ${OPP_DPT.toFixed(1)} 伤害当量；实测控场覆盖 ${(M.summary.controlTickShare * 100).toFixed(1)}% 帧`);
  push('immune', '全程免疫 1 帧', TIME_POINT, '吞掉 1 帧伤害');

  const cdRows = BASE_KIT.map((sk, i) => {
    const ratio = sk.cooldown / Math.max(1, sk.cooldown - 1) - 1;
    const c = contribOf((st, kit) => { kit[i].cooldown -= 1; }).contrib;
    return { sid: sk.sid, cd: sk.cooldown, analytic: +(ratio * 100).toFixed(2), contrib: +c.toFixed(2) };
  });
  const costRows = [
    { dim: 'mp', from: AVG_SLOT.mp, contrib: +contribOf((st, kit) => { kit[1].cost.mp = Math.max(0, kit[1].cost.mp - 1); }).contrib.toFixed(2) },
    { dim: 'sp', from: AVG_SLOT.sp, contrib: +contribOf((st, kit) => { kit[0].cost.sp = Math.max(0, kit[0].cost.sp - 1); }).contrib.toFixed(2) },
  ];
  return { rows, cdRows, costRows, closeRate, dtRange, timePoint: TIME_POINT, res, U: +U.toFixed(3) };
}

/* ============================ 5. 变体（实测模式，B 项） ============================ */
function variantOut(key) {
  const t = TVAR[key];
  if (!t) return null;
  const dmg = t.dmgPerCast || 0;
  const ctrl = (t.ctrlPerCast || 0) * OPP_DPT;
  const imm = (t.immuneFrames || 0) / Math.max(1, t.casts) * OPP_DPT;
  // 位移：只用"省下的帧"计价；后撤（负格）不给负分——风筝/拉开的价值本模型未建模，记 0 并单独说明
  const dispFrames = t.dispN ? Math.max(0, t.dispMeanCells - 1) : 0;
  const disp = dispFrames * OPP_DPT;
  const perCast = Math.max(0, dmg + ctrl + imm + disp);
  return {
    perCast: +perCast.toFixed(2), dmg: +dmg.toFixed(1), ctrl: +ctrl.toFixed(1), imm: +imm.toFixed(1), disp: +disp.toFixed(1),
    rate: t.rate, out: +(perCast * (t.rate || 0)).toFixed(3), casts: t.casts, presentSideTicks: t.presentSideTicks,
  };
}
// 同类型槽位比较（位移型只在位移型之间比，因为一个槽只能放同类型技能）
const BASE_OF_TYPE = { melee: 'skill_melee', straight: 'skill_straight', vertical: 'skill_vertical', displacement: 'skill_displace' };
function variantContrib(exclusiveId, type) {
  const v = variantOut(exclusiveId);
  const b = variantOut(BASE_OF_TYPE[type]);
  if (!v || !b || !(b.out > 0)) return { contrib: 0, note: '无实测样本' };
  const contrib = 100 * Math.log(Math.max(1e-9, v.out) / b.out) / 3;
  return {
    contrib,
    note: `每帧当量 ${v.out}（${v.dmg} 伤害 + ${(v.ctrl + v.imm + v.disp).toFixed(1)} 机制）vs 同类型基准 ${b.out}`,
    detail: { v, b },
  };
}

/* ============================ 6. 物品 → 贡献点 ============================ */
function affixValue(base, qualityId, tier, roll) {
  const q = QUALITY[qualityId];
  const seg = q.tiers[Math.max(0, Math.min(q.tiers.length - 1, tier - 1))];
  const v = base * Number(seg[0]);
  return roll === 'int' ? Math.round(v) : Math.round(v * 1000) / 1000;
}
function affixesOf(def, qualityId, tier) {
  return (def.affixes || []).map((a) => ({ id: a.id, v: affixValue(a.params.v, qualityId, tier, AFFIX[a.id] && AFFIX[a.id].roll) }))
    .filter((a) => AFFIX[a.id]);
}
function applyRoleAffixes(st, affixes) {
  const pct = {}; const flat = {};
  for (const a of affixes) {
    const reg = AFFIX[a.id];
    if (reg.agg) {
      if (reg.agg.mode === 'pct') pct[reg.agg.target] = (pct[reg.agg.target] || 0) + a.v;
      else flat[reg.agg.target] = (flat[reg.agg.target] || 0) + a.v;
    } else if (reg.special) {
      const cap = reg.cap === 'probability' ? 1 : Infinity;
      st.special[reg.special] = Math.min(cap, (st.special[reg.special] || 0) + a.v);
    } else if (reg.regen) st.regen[reg.regen] = (st.regen[reg.regen] || 0) + a.v;
  }
  for (const k of Object.keys({ ...pct, ...flat })) st.stats[k] = Math.max(1, Math.round((st.stats[k] || 0) * (1 + (pct[k] || 0)) + (flat[k] || 0)));
  return st;
}
function applySkillOps(st, sk, affixes) {
  for (const a of affixes) {
    const reg = AFFIX[a.id];
    if (!reg || !reg.skillOp) continue;
    const op = reg.skillOp; const v = a.v;
    switch (op.op) {
      case 'scalePct': {
        const digits = MECH.precision[op.round] === undefined ? MECH.precision.stat : MECH.precision[op.round];
        const scale = 10 ** digits;
        sk[op.field] = Math.round(sk[op.field] * (1 + v) * scale) / scale;
        break;
      }
      case 'scaleCooldownPct': {
        const min = MECH.bounds[op.min] === undefined ? 1 : MECH.bounds[op.min];
        sk[op.field] = Math.max(min, Math.floor(sk[op.field] * (1 - v)));
        break;
      }
      case 'scaleCostCeilByDim': sk.cost[op.dim] = Math.ceil(sk.cost[op.dim] * (1 - v)); break;
      case 'scaleCostCeil': for (const d of MECH.costDims) sk.cost[d] = Math.ceil(sk.cost[d] * (1 - v)); break;
      case 'addSpecial': {
        const cap = reg.cap === 'probability' ? 1 : Infinity;
        st.special[op.field] = Math.min(cap, (st.special[op.field] || 0) + v);
        break;
      }
      case 'setTrueDamage': sk.trueDamage = true; break;
      default: break;
    }
  }
  return sk;
}
function rolePluginContrib(def, qualityId, tier) {
  const affixes = affixesOf(def, qualityId, tier || 3);
  const r = contribOf((st) => { applyRoleAffixes(st, affixes); });
  return { affixes, contrib: r.contrib };
}
/** 技能通用插件：按**装配顺序**折算（词条先作用在"装配前"的值，再 inflateSkill：cost×1.5 → cd+2 → 夹 ≥4）
 *  基线槽是"已装配后"的值，所以这里先反推出装配前：cd0 = cd−2、cost0 = cost/1.5。 */
function skillPluginContrib(def, qualityId, tier) {
  const affixes = affixesOf(def, qualityId, tier || 3);
  const r = contribOf((st, kit) => {
    const cd0 = Math.max(1, kit[1].cooldown - 2);
    const cost0 = { mp: kit[1].cost.mp / 1.5, sp: kit[1].cost.sp / 1.5 };
    const pre = { sid: 'avg', type: 'straight', multiplier: kit[1].multiplier, cost: cost0, cooldown: cd0, bulletLevel: kit[1].bulletLevel, bulletCount: 1, falloff: 0, trueDamage: false };
    const applied = battleMod.inflateSkill(applySkillOps(st, pre, affixes));
    kit[1] = { ...kit[1], cooldown: applied.cooldown, cost: applied.cost, multiplier: applied.multiplier, trueDamage: applied.trueDamage };
  });
  return { affixes, contrib: r.contrib };
}

const Q0 = 'mythic';
function buildItems(tier) {
  const rows = [];
  for (const def of PLUGINS) {
    const kind = def.kind === 'rolePlugin' ? '角色插件' : (def.slot === 'exclusive' ? '技能专属插件' : '技能通用插件');
    let contrib = 0; let text = ''; let note = ''; let detail = null;
    if (def.kind === 'rolePlugin') {
      const r = rolePluginContrib(def, Q0, tier);
      contrib = r.contrib; text = r.affixes.map((a) => `${a.id}=${a.v}`).join(', ');
    } else if (def.slot === 'exclusive') {
      const types = (def.exclusive && def.exclusive.forTypes) || [];
      const type = types[0] || 'straight';
      const r = variantContrib(def.id, type);
      contrib = r.contrib; note = r.note; detail = r.detail || null;
      text = Object.entries(Object.assign({}, def.exclusive.overrides || {}, (def.exclusive.qualityOverrides || {})[Q0] || {})).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
    } else {
      const r = skillPluginContrib(def, Q0, tier);
      contrib = r.contrib; text = r.affixes.map((a) => `${a.id}=${a.v}`).join(', ');
      note = '承载「平均槽」(cd4.13 / cost mp11.7·sp8.2)';
    }
    rows.push({
      id: def.id, name: def.name, kind, slot: def.slot, affixes: text, note, detail,
      pointCost: typeof def.pointCost === 'number' ? def.pointCost : 1,
      costUnit: def.kind === 'rolePlugin' ? '点' : '槽',
      contrib: +contrib.toFixed(2),
    });
  }
  return rows;
}

/* ============================ 7. 模板贡献 ============================ */
function roleTemplateRows() {
  const raw = ROLE_T.map((t) => {
    const st = { stats: { ...t.baseStats }, special: { ...BASE_STATE.special }, regen: { hp: 0, mp: t.regen.mp, sp: t.regen.sp } };
    return { t, P: powerOf(st, BASE_KIT).P };
  });
  const refP = mean(raw.map((r) => r.P));
  return raw.map(({ t, P }) => ({ id: t.id, name: t.name, type: t.type, stats: t.baseStats, contrib: +(100 * Math.log(P / refP)).toFixed(2) }));
}
function skillTemplateRows() {
  return SKILL_T.map((t) => {
    const v = variantOut(t.id);
    const b = variantOut(BASE_OF_TYPE[t.type]);
    return {
      id: t.id, name: t.name, type: t.type,
      casts: v ? v.casts : 0, dmgPerCast: v ? v.dmg : null,
      ctrlEq: v ? +(v.ctrl + v.imm).toFixed(1) : null, dispEq: v ? v.disp : null,
      out: v ? v.out : null,
      contrib: v && b && b.out > 0 ? +(100 * Math.log(Math.max(1e-9, v.out) / b.out) / 3).toFixed(2) : null,
    };
  });
}

/* ============================ 8. 统计/建议 ============================ */
function statsOf(a) {
  if (!a.length) return null;
  const m = mean(a);
  const sd = Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
  return { n: a.length, mean: +m.toFixed(3), sd: +sd.toFixed(3), min: +Math.min(...a).toFixed(3), max: +Math.max(...a).toFixed(3) };
}
const qtl = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.max(0, Math.floor(p * (b.length - 1))))]; };
function anchorK(rows) {
  const pos = rows.filter((r) => r.kind === '角色插件' && r.contrib > 0).map((r) => r.contrib / r.pointCost);
  return { K: +qtl(pos, 0.5).toFixed(3), n: pos.length };
}
function suggest(rows, K) {
  for (const r of rows) {
    r.ratio = +(r.contrib / r.pointCost).toFixed(3);
    r.norm = +(r.ratio / K).toFixed(3);
    const want = Math.max(1, Math.min(9, Math.round(r.contrib / K)));
    r.suggestPoint = want;
    r.suggestDelta = want - r.pointCost;
    r.ratioAfter = +(r.contrib / want).toFixed(3);
    r.normAfter = +(r.ratioAfter / K).toFixed(3);
    r.valueScale = r.contrib > 0 ? +((K * r.pointCost) / r.contrib).toFixed(3) : null;
  }
  return rows;
}

/* ============================ 9. 自检 ============================ */
function pearson(x, y) {
  const mx = mean(x); const my = mean(y);
  let sxy = 0; let sxx = 0; let syy = 0;
  for (let i = 0; i < x.length; i += 1) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}
function rank(a) {
  const idx = a.map((v, i) => [v, i]).sort((p, q2) => p[0] - q2[0]);
  const r = new Array(a.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j += 1;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) r[idx[k][1]] = avg;
    i = j + 1;
  }
  return r;
}
const spearman = (x, y) => pearson(rank(x), rank(y));
function modelPowerOfPanel(p) {
  const st = { stats: { ...p.stats }, special: p.special || {}, regen: p.regen || { mp: 0, sp: 0 } };
  const kit = p.skills.map((s) => ({
    sid: s.templateId, type: s.type, multiplier: s.multiplier, cost: s.cost, cooldown: s.cooldown,
    bulletLevel: s.bulletLevel, bulletCount: s.bulletCount || 1, falloff: s.falloff, trueDamage: s.trueDamage === true,
  }));
  return powerOf(st, kit);
}
function selfcheck(rel) {
  const run = readJson(rel);
  const byName = Object.fromEntries(PANELS.map((p) => [p.name, p]));
  const rows = [];
  for (const b of run.buildsSummary || []) {
    const p = byName[b.name];
    if (!p) continue;
    const mp = modelPowerOfPanel(p);
    const n = b.played || (b.W + b.L + b.D);
    rows.push({ name: b.name, P: +(mp.P / BASE_P.P).toFixed(4), winRate: n ? (b.W + 0.5 * b.D) / n : 0, W: b.W, L: b.L, D: b.D, n, ttk: +mp.ttk.toFixed(2) });
  }
  const out = { source: rel, builds: null, items: null, notes: [] };
  if (rows.length) {
    const P = rows.map((r) => r.P); const wr = rows.map((r) => r.winRate);
    out.builds = { n: rows.length, pearson: +pearson(P, wr).toFixed(4), spearman: +spearman(P, wr).toFixed(4), rows };
  }
  const ver = (rel.match(/round(\d+)/) || [])[1] || '18';
  let ist = null;
  for (const c of [`runs/itemstats-r${ver}.json`]) { try { ist = readJson(c); out.notes.push(`itemstats ← ${c}`); break; } catch (e) { /* next */ } }
  if (ist && Array.isArray(ist.items)) {
    const items = buildItems(3);
    const byTpl = Object.fromEntries(items.map((r) => [r.id, r]));
    const joined = [];
    for (const it of ist.items) {
      const mrow = byTpl[it.templateId];
      if (!mrow) continue;
      joined.push({ id: it.templateId, kind: mrow.kind, contrib: mrow.contrib, pointCost: mrow.pointCost, winRate: it.winRate / 100, n: it.matches, builds: it.builds });
    }
    out.items = {
      n: joined.length,
      spearmanAll: joined.length > 3 ? +spearman(joined.map((j) => j.contrib), joined.map((j) => j.winRate)).toFixed(4) : null,
      within10: joined.filter((j) => Math.abs(j.winRate - 0.5) <= 0.10).length,
      rows: joined,
    };
    out.items.share = +(out.items.within10 / joined.length * 100).toFixed(1);
  }
  return out;
}

/* ============================ 10. main ============================ */
const rawItems = buildItems(3);
const AK = anchorK(rawItems);
const K = AK.K;
const OUT = {
  meta: {
    version: 'v2', frames: USE, base: BASE_STATE.tag, tMatch: T_MATCH, timePoint: TIME_POINT, oppDpt: OPP_DPT, geomHit: GEOM_HIT,
    avgSlot: AVG_SLOT, constants: { DEF_K, BACKSTAB, CRIT_BONUS, CELL_PX, START_GAP, slopes: SLOPES, breaks: BREAKS },
    resource: resourceOf(BASE_STATE, BASE_KIT),
  },
  base: { stats: BASE_STATE.stats, special: BASE_STATE.special, regen: BASE_STATE.regen, tag: BASE_STATE.tag, crit: critExpect(BASE_STATE) },
  units: unitTable(),
  anchor: { K, n: AK.n },
  items: suggest(rawItems, K),
  roleTemplates: roleTemplateRows(),
  skillTemplates: skillTemplateRows(),
  variants: Object.fromEntries(Object.keys(TVAR).map((k) => [k, variantOut(k)])),
};
OUT.meta.utilization = OUT.units.U;
OUT.itemStats = {
  role: statsOf(OUT.items.filter((r) => r.kind === '角色插件').map((r) => r.norm)),
  general: statsOf(OUT.items.filter((r) => r.kind === '技能通用插件').map((r) => r.norm)),
  exclusive: statsOf(OUT.items.filter((r) => r.kind === '技能专属插件').map((r) => r.norm)),
  all: statsOf(OUT.items.map((r) => r.norm)),
  inBand: OUT.items.filter((r) => r.kind !== '技能专属插件' && r.norm >= 0.85 && r.norm <= 1.15).length,
  inBandAll: OUT.items.filter((r) => r.norm >= 0.85 && r.norm <= 1.15).length,
  nNoExcl: OUT.items.filter((r) => r.kind !== '技能专属插件').length,
};
if (ARGS.selfcheck) OUT.selfcheck = selfcheck(ARGS.selfcheck);
if (ARGS.json) fs.writeFileSync(path.resolve(ROOT, ARGS.json), JSON.stringify(OUT, null, 1));
if (ARGS.emitMd) {
  const L = [];
  const u = OUT.units;
  L.push('# 贡献值模型 v2（基线 = 第18轮）', '');
  L.push(`- 基线：${BASE_STATE.tag}`);
  L.push(`- 五维：hp ${BASE_STATE.stats.hp.toFixed(1)} / atk ${BASE_STATE.stats.atk.toFixed(2)} / def ${BASE_STATE.stats.def.toFixed(2)} / sp ${BASE_STATE.stats.sp.toFixed(1)} / mp ${BASE_STATE.stats.mp.toFixed(1)}；regen mp ${BASE_STATE.regen.mp} / sp ${BASE_STATE.regen.sp}`);
  L.push(`- 局长 ${T_MATCH} 帧 → 1 帧 = ${TIME_POINT.toFixed(2)} 点；对手每帧输出当量 ${OPP_DPT.toFixed(2)}；实测施法利用率 ${(u.U * 100).toFixed(0)}%`);
  L.push(`- 资源池：mp 需求 ${OUT.meta.resource.mp.demand}/帧 vs 供给 ${OUT.meta.resource.mp.supply}/帧 → 缩放 ${OUT.meta.resource.mp.scale}；sp ${OUT.meta.resource.sp.demand}/${OUT.meta.resource.sp.supply} → ${OUT.meta.resource.sp.scale}`);
  L.push(`- 点数汇率 K = ${K}（median 贡献/点数，正贡献角色插件 n=${AK.n}）`, '');
  L.push('## 单位换算表', '', '| 属性 | 贡献点 | 依据 |', '|---|---|---|');
  for (const r of u.rows) L.push(`| ${r.label} | ${r.contrib === null ? 'n/a' : r.contrib.toFixed(2)} | ${r.note} |`);
  L.push('', '### 冷却 −1 帧', '', '| 槽 | cd | 解析 | 模型 |', '|---|---|---|---|');
  for (const r of u.cdRows) L.push(`| ${r.sid} | ${r.cd} | ${r.analytic}% | ${r.contrib} |`);
  L.push('', '## 物品对照', '', '| 物品 | 类别 | 词条/覆盖 | 贡献点 | 点数 | 贡献/点数 | 归一化 | 建议点数 | 改后 |', '|---|---|---|---|---|---|---|---|---|');
  for (const r of OUT.items.slice().sort((a, b) => b.norm - a.norm)) {
    L.push(`| ${r.id} | ${r.kind} | ${(r.affixes || r.note || '').slice(0, 50)} | ${r.contrib} | ${r.pointCost}${r.costUnit} | ${r.ratio} | ${r.norm} | ${r.suggestPoint} | ${r.normAfter} |`);
  }
  L.push('', `带内（0.85~1.15）：${OUT.itemStats.inBandAll}/${OUT.items.length}（全） / ${OUT.itemStats.inBand}/${OUT.itemStats.nNoExcl}（不含专属）`);
  for (const k of ['role', 'general', 'exclusive', 'all']) {
    const s = OUT.itemStats[k];
    if (s) L.push(`- ${k}: n=${s.n} mean ${s.mean} sd ${s.sd} min ${s.min} max ${s.max}`);
  }
  const text = L.join('\n');
  if (ARGS.out) { fs.writeFileSync(path.resolve(ROOT, ARGS.out), text); console.log('wrote ' + ARGS.out); } else console.log(text);
}
if (!ARGS.emitMd && !ARGS.json && !ARGS.selfcheck) {
  console.log(`基线: ${BASE_STATE.tag}`);
  console.log(`实测(${USE}): 局长 ${T_MATCH} 帧, 1 帧 = ${TIME_POINT.toFixed(2)} 点, 命中率 ${(GEOM_HIT * 100).toFixed(1)}%, 利用率 ${(OUT.units.U * 100).toFixed(0)}%`);
  console.log('资源池', JSON.stringify(OUT.meta.resource));
  console.log('单位换算：');
  for (const r of OUT.units.rows) console.log('  ' + r.label.padEnd(26) + (r.contrib === null ? 'n/a' : r.contrib.toFixed(2)).padStart(8) + '   ' + r.note);
  console.log('冷却 −1：');
  for (const r of OUT.units.cdRows) console.log(`  ${r.sid} cd ${r.cd} 解析 ${r.analytic}% → ${r.contrib}`);
}
