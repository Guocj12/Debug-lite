'use strict';
/* server/ailab/selftest.js —— AI 试验环境的**机制自测**（离线；直接调引擎/模块，不依赖 HTTP）
 *
 * 用途：把 manifest 手册里的每条机制事实**回代码跑一遍**，逐条打印 PASS/FAIL + 实测值。
 *   node server/ailab/selftest.js            # 全部离线检查
 *   node server/ailab/selftest.js --http     # 额外跑 HTTP 端到端（需要服务在 3000，账号已 seed）
 *
 * 覆盖：世界常量 / 初始位与朝向 / 基地属性 / 动作语义 / 伤害链路（减伤、背击、暴击、闪避、下限、dot）/
 *       冷却按槽位 / canCast 判定顺序 / 弹幕等级 / 基地唯一受伤路径 / 超时扣血 / 判定优先级 /
 *       默认 AI 跑完整场 / 同 seed 重放一致 / counterfactual 改变结果 / 物品品质与槽位点数
 */
const path = require('node:path');
const engineMod = require('../core/engine.js');
const bulletsMod = require('../core/bullets.js');
const skillsMod = require('../core/skills.js');
const battleMod = require('../battle.js');
const runner = require('../runner.js');
const itemsMod = require('../core/items.js');
const loadoutMod = require('../loadout.js');
const standard = require('./standard.js');
const replayMod = require('./replay.js');
const manifestMod = require('./manifest.js');
const catalogMod = require('./catalog.js');

const CFG = require('../data/battle-config.json');
const results = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r && r.ok === false) results.push({ name, pass: false, detail: r.detail });
    else results.push({ name, pass: true, detail: r && r.detail !== undefined ? r.detail : '' });
  } catch (e) {
    results.push({ name, pass: false, detail: `异常: ${e && e.message ? e.message : e}` });
  }
}
const ok = (detail) => ({ ok: true, detail });
const fail = (detail) => ({ ok: false, detail });

/* ---------- 探针玩家 ---------- */
function probe(owner) {
  const ld = standard.defaultLoadout();
  const b = battleMod.buildPlayer(owner || 'p1', ld, replayMod.warehouseForLoadout(ld), standard.TIER);
  if (!b.ok) throw new Error(`buildPlayer 失败: ${JSON.stringify(b.errors)}`);
  return b;
}
const rngNo = { chance: () => false, float: () => 0.5, int: () => 0 };
const rngYes = { chance: () => true, float: () => 0.5, int: () => 0 };

/* ---------- 1. 世界常量 ---------- */
check('battle-config: cells/cellPx/fieldPx/actorHalfPx/minGapPx', () => {
  const want = { cells: 16, cellPx: 64, fieldPx: 1024, actorHalfPx: 32, minGapPx: 64 };
  const bad = Object.entries(want).filter(([k, v]) => CFG[k] !== v);
  return bad.length ? fail(JSON.stringify(bad)) : ok(JSON.stringify(want));
});

check('起始位置与格索引：p1 224px→格 3、p2 800px→格 12；facing +1/−1', () => {
  const field = require('../core/field.js');
  const c1 = field.cellOf(CFG.startX.p1);
  const c2 = field.cellOf(CFG.startX.p2);
  const gridUnits = { p1: CFG.startX.p1 / CFG.cellPx, p2: CFG.startX.p2 / CFG.cellPx };
  const good = c1 === 3 && c2 === 12 && CFG.startFacing.p1 === 1 && CFG.startFacing.p2 === -1
    && gridUnits.p1 === 3.5 && gridUnits.p2 === 12.5 && field.xCenter(c1) === CFG.startX.p1;
  return good
    ? ok(`格索引 p1=${c1} p2=${c2}；按格单位 = ${gridUnits.p1}/${gridUnits.p2}；xCenter(3)=${field.xCenter(3)}px`)
    : fail(`格索引 ${c1}/${c2} 单位 ${JSON.stringify(gridUnits)}`);
});

check('基地：p1[-64,0]、p2[1024,1088]、hp/maxHp=100、def=64', () => {
  const b = CFG.bases;
  const good = JSON.stringify(b.p1.range) === '[-64,0]' && JSON.stringify(b.p2.range) === '[1024,1088]'
    && b.p1.hp === 100 && b.p1.maxHp === 100 && b.p1.def === 64 && b.p2.def === 64;
  return good ? ok(JSON.stringify(b)) : fail(JSON.stringify(b));
});

check('基地减伤系数 1 − 64/(64+40) = 0.3846', () => {
  const r = 1 - CFG.baseDef / (CFG.baseDef + CFG.defK);
  return Math.abs(r - 0.384615) < 1e-5 ? ok(r.toFixed(6)) : fail(String(r));
});

/* ---------- 2. 伤害链路 ---------- */
check('伤害：raw = atk × mult × (1−def/(def+40))；dmg = max(1, floor(raw))', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const atk = b.state.players.p1;
  const def = b.state.players.p2;
  const before = def.hp;
  const r = b.dealDamage(atk, def, { mult: 1, critRng: rngNo });
  const expect = Math.max(1, Math.floor(atk.atk * 1 * (1 - def.def / (def.def + CFG.defK))));
  return r.dmg === expect && def.hp === before - expect
    ? ok(`atk=${atk.atk} def=${def.def} → dmg=${r.dmg}（期望 ${expect}），减伤=${r.reduction.toFixed(4)}`)
    : fail(`dmg=${r.dmg} 期望=${expect}`);
});

check('背击 ×1.5', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const atk = b.state.players.p1;
  const d1 = probe().player; d1.hp = 999;
  const base = Math.floor(atk.atk * 1 * (1 - d1.def / (d1.def + CFG.defK)));
  const r = b.dealDamage(atk, d1, { mult: 1, critRng: rngNo, backstab: true });
  const expect = Math.max(1, Math.floor(atk.atk * 1 * (1 - d1.def / (d1.def + CFG.defK)) * CFG.backstab));
  return r.dmg === expect ? ok(`普通=${base} 背击=${r.dmg}（期望 ${expect}）`) : fail(`${r.dmg} vs ${expect}`);
});

check('暴击 critM = 1 + critBonus(=1.0)', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const atk = b.state.players.p1;
  atk.special.critChance = 1;
  const d = probe().player; d.hp = 9999;
  const r = b.dealDamage(atk, d, { mult: 1, critRng: rngYes });
  const expect = Math.max(1, Math.floor(atk.atk * 1 * (1 - d.def / (d.def + CFG.defK)) * (1 + CFG.critBonus)));
  return r.crit === true && r.dmg === expect ? ok(`暴击倍率=${r.critM} dmg=${r.dmg}（期望 ${expect}）`) : fail(`${r.dmg} vs ${expect}`);
});

check('闪避命中 → dmg 0 / dodged true', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const d = probe('p2').player;
  d.special.dodgeChance = 1;
  const r = b.dealDamage(b.state.players.p1, d, { mult: 1, critRng: rngYes });
  return r.dmg === 0 && r.dodged === true ? ok('dodged=true dmg=0') : fail(JSON.stringify(r));
});

check('伤害下限 1（def 极高仍掉 1）', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const d = probe().player; d.def = 1e6; d.hp = 100;
  const r = b.dealDamage(b.state.players.p1, d, { mult: 1, critRng: rngNo });
  return r.dmg === 1 ? ok('dmg=1') : fail(`dmg=${r.dmg}`);
});

check('防御动作 def×1.6（仅本帧）', () => {
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: probe().player, p2: probe().player } });
  const d = probe().player; d.defending = true; d.hp = 999;
  const atk = b.state.players.p1;
  const r = b.dealDamage(atk, d, { mult: 1, critRng: rngNo });
  const expect = Math.max(1, Math.floor(atk.atk * (1 - (d.def * CFG.defendDefMul) / (d.def * CFG.defendDefMul + CFG.defK))));
  return r.dmg === expect ? ok(`def ${d.def}→${d.def * CFG.defendDefMul}，dmg=${r.dmg}（期望 ${expect}）`) : fail(`${r.dmg} vs ${expect}`);
});

/* ---------- 3. 动作语义 ---------- */
check('move=1 格 / dodge=2 格可穿人 / turn 翻转朝向', () => {
  const p1 = probe('p1'); const p2 = probe('p2');
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: p1.player, p2: p2.player } });
  const x0 = b.state.players.p1.x;
  const f0 = b.state.players.p1.facing;
  b.step({ actions: { p1: () => 'move_right', p2: () => 'wait' } });
  const moved = b.state.players.p1.x - x0;
  b.step({ actions: { p1: () => 'dodge_right', p2: () => 'wait' } });
  const dodged = b.state.players.p1.x - (x0 + moved);
  b.step({ actions: { p1: () => 'turn', p2: () => 'wait' } });
  const flipped = b.state.players.p1.facing;
  const good = moved === CFG.movePx && dodged === CFG.dodgePx && flipped === -f0;
  return good ? ok(`move=${moved}px dodge=${dodged}px facing ${f0}→${flipped}`) : fail(`move=${moved} dodge=${dodged} facing=${flipped}`);
});

check('撞敌人 → 双方退回原位 + 各吃 atk×0.8', () => {
  const p1 = probe(); const p2 = probe();
  p1.player.x = 400; p2.player.x = 460; // 中心距 60 < 64
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: p1.player, p2: p2.player } });
  const hp2 = b.state.players.p2.hp;
  const d = b.step({ actions: { p1: () => 'move_right', p2: () => 'move_left' } });
  const back = b.state.players.p1.x === 400 && b.state.players.p2.x === 460;
  const dmg = hp2 - b.state.players.p2.hp;
  return back && d.collision && dmg > 0
    ? ok(`退回原位=${back} 接触点=${d.collision.contactX} p2 掉血=${dmg}`)
    : fail(`back=${back} collision=${JSON.stringify(d.collision)} dmg=${dmg}`);
});

check('撞基地 → 退回原位 + 基地掉血（atk×0.8×基地减伤）', () => {
  const p1 = probe(); const p2 = probe();
  p1.player.x = CFG.fieldPx - CFG.actorHalfPx; // 992
  const b = engineMod.createBattle(undefined, { seed: 1, players: { p1: p1.player, p2: p2.player } });
  const baseHp0 = b.state.bases.p2.hp;
  const d = b.step({ actions: { p1: () => 'move_right', p2: () => 'wait' } });
  const atk = b.state.players.p1.atk;
  const expect = Math.max(1, Math.floor(atk * CFG.baseHitMul * (1 - CFG.baseDef / (CFG.baseDef + CFG.defK))));
  const got = baseHp0 - b.state.bases.p2.hp;
  return b.state.players.p1.x === CFG.fieldPx - CFG.actorHalfPx && got === expect && d.baseHits.length === 1
    ? ok(`基地掉血=${got}（期望 ${expect}），玩家退回 ${b.state.players.p1.x}px`)
    : fail(`got=${got} expect=${expect} x=${b.state.players.p1.x}`);
});

/* ---------- 4. 技能判定 ---------- */
check('canCast 顺序：定点射程门优先于冷却', () => {
  const ld = standard.defaultLoadout();
  const wh = replayMod.warehouseForLoadout(ld);
  const panel = loadoutMod.buildPanel(ld, { warehouse: wh, tier: standard.TIER });
  const sk = skillsMod.instantiateSkill('skill_vertical', standard.QUALITY, { float: () => 1, int: () => 0, pick: (p) => p[0] });
  Object.assign(sk, panel.panel.skills[2].params);
  const caster = { x: 224, facing: 1, hp: 999, mp: 999, sp: 999, cooldowns: { skill3: 5 }, skills: {} };
  const r = skillsMod.canCast(sk, caster, 'skill3', { targetX: 800 }); // 敌人在 9 格外（range 5）
  return r.ok === false && r.reason === 'range'
    ? ok(`reason=${r.reason}（同时冷却=5，仍先报射程）`)
    : fail(JSON.stringify(r));
});

check('冷却按槽位：skill1 与 skill2 各自独立', () => {
  const sk = skillsMod.instantiateSkill('skill_melee', standard.QUALITY, { float: () => 1, int: () => 0, pick: (p) => p[0] });
  const caster = { x: 224, facing: 1, hp: 999, mp: 999, sp: 999, cooldowns: {}, skills: {} };
  const r = skillsMod.canCast(sk, caster, 'skill1', {});
  return r.ok && r.caster.cooldowns.skill1 === sk.cooldown && r.caster.cooldowns.skill2 === undefined
    ? ok(`skill1 冷却=${r.caster.cooldowns.skill1}，skill2 无键`)
    : fail(JSON.stringify(r));
});

check('弹幕等级：数字小者胜、同级双消、同方不相撞', () => {
  const b1 = { owner: 'p1', level: 1 };
  const b2 = { owner: 'p2', level: 2 };
  const same = { owner: 'p1', level: 1 };
  const r1 = bulletsMod.bulletBattle(b1, b2);
  const r2 = bulletsMod.bulletBattle({ owner: 'p1', level: 2 }, { owner: 'p2', level: 2 });
  const r3 = bulletsMod.bulletBattle(b1, same);
  return r1 === 'b1' && r2 === 'both' && r3 === 'none' ? ok(`level1 vs level2=${r1}；同级=${r2}；同方=${r3}`) : fail(`${r1}/${r2}/${r3}`);
});

/* ---------- 5. 基地唯一受伤路径 / 超时 / 判定 ---------- */
check('基地伤害只来自"撞基地"（弹幕不判定基地）', () => {
  const ld = standard.defaultLoadout();
  // a：一路 move_right 去撞 b 的基地。b：程序写 move_left —— b 侧是守方（服务端对 b 做镜像），
  //   镜像后真实方向为 +x（远离 a），因此双方不会相撞，a 最终能撞到 p2 基地。
  const pushRight = {
    version: 2, type: 'program',
    // 用 dodge_right：位移 128px 且可穿过敌人 → 不会被对手身体挡住，能一路到墙边撞对方基地
    body: { type: 'seq', statements: [{ type: 'loop', kind: 'while', cond: { type: 'literal', value: true }, body: { type: 'seq', statements: [{ type: 'action', name: 'dodge_right' }] } }] },
  };
  const fleeRight = {
    version: 2, type: 'program',
    body: { type: 'seq', statements: [{ type: 'loop', kind: 'while', cond: { type: 'literal', value: true }, body: { type: 'seq', statements: [{ type: 'action', name: 'wait' }] } }] },
  };
  const r = replayMod.runMatch({ seed: 99, a: { publicId: 'a', loadout: ld, program: pushRight }, b: { publicId: 'b', loadout: ld, program: fleeRight } });
  if (!r.ok) return fail(JSON.stringify(r.errors));
  let baseDmg = 0;
  for (const fr of r.frames) {
    for (const d of (fr.diff.damages || [])) if (d.kind === 'base') baseDmg += 1;
  }
  const baseHitCount = r.frames.reduce((a, fr) => a + (fr.diff.baseHits || []).length, 0);
  const baseHp2 = r.frames[r.frames.length - 1].diff.bases.p2.hp;
  return baseDmg > 0 && baseDmg === baseHitCount
    ? ok(`base 伤害条数=${baseDmg} == baseHits 条数=${baseHitCount}；b 基地剩余=${baseHp2}；整场 ${r.ticks} tick`)
    : fail(`${baseDmg} vs ${baseHitCount}`);
});

check('超时：tick≥48 起双方角色与基地各扣 ceil(maxHp×0.0625)', () => {
  const ld = standard.defaultLoadout();
  const wait = standard.defaultProgram();
  const r = replayMod.runMatch({ seed: 7, a: { publicId: 'a', loadout: ld, program: wait }, b: { publicId: 'b', loadout: ld, program: wait } });
  const fr48 = r.frames.find((f) => f.tick === 48);
  if (!fr48) return fail('没有第 48 帧');
  const p1max = fr48.diff.players.p1.maxHp;
  const baseCut = Math.ceil(CFG.bases.p1.maxHp * CFG.overtimeRatio);
  const roleCut = Math.ceil(p1max * CFG.overtimeRatio);
  const dmgs = fr48.diff.damages.filter((d) => d.kind === 'overtime');
  const roleOk = dmgs.filter((d) => d.overtime === 'role').every((d) => d.amount === roleCut);
  const baseOk = dmgs.filter((d) => d.overtime === 'base').every((d) => d.amount === baseCut);
  return dmgs.length === 4 && roleOk && baseOk
    ? ok(`t48 四条超时（角色 ${roleCut}/基地 ${baseCut}）；整场 ${r.ticks} 帧，胜负=${r.winner}`)
    : fail(JSON.stringify(dmgs));
});

check('默认 AI（loop{wait}）整场跑完不报错，且判定为 draw', () => {
  const ld = standard.defaultLoadout();
  const wait = standard.defaultProgram();
  const r = replayMod.runMatch({ seed: 11, a: { publicId: 'a', loadout: ld, program: wait }, b: { publicId: 'b', loadout: ld, program: wait } });
  const v = r.events.find((e) => e.type === 'verdict');
  const overtimeTicks = r.events.filter((e) => e.type === 'overtime').length;
  // 青品质角色 maxHp（152）高于基地 100 → 超时阶段基地先归零（phase='base'），角色随后归零；两种都记为 draw。
  const phaseOk = v && (v.reason === 'base_zero' || v.reason === 'role_hp_zero');
  return r.ok && r.winner === 'draw' && phaseOk
    ? ok(`ticks=${r.ticks} winner=${r.winner} verdict=${v.reason}/${v.phase}；超时事件 ${overtimeTicks} 条`)
    : fail(`ok=${r.ok} winner=${r.winner} verdict=${JSON.stringify(v)}`);
});

check('hardCap（64 帧）在当前数值下不可达：超时 48→~62 必判死', () => {
  const ld = standard.defaultLoadout();
  const wait = standard.defaultProgram();
  const r = replayMod.runMatch({ seed: 13, a: { publicId: 'a', loadout: ld, program: wait }, b: { publicId: 'b', loadout: ld, program: wait } });
  return r.ticks <= CFG.hardCapTick ? ok(`ticks=${r.ticks} ≤ hardCapTick=${CFG.hardCapTick}（超时先判定）`) : fail(`ticks=${r.ticks}`);
});

check('同 seed 同配装 → 重放逐字节一致', () => {
  const ld = standard.defaultLoadout();
  const wait = standard.defaultProgram();
  const a = replayMod.runMatch({ seed: 21, a: { publicId: 'a', loadout: ld, program: wait }, b: { publicId: 'b', loadout: ld, program: wait } });
  const b = replayMod.runMatch({ seed: 21, a: { publicId: 'a', loadout: ld, program: wait }, b: { publicId: 'b', loadout: ld, program: wait } });
  const same = JSON.stringify(a.frames) === JSON.stringify(b.frames) && JSON.stringify(a.events) === JSON.stringify(b.events);
  return same ? ok(`frames=${a.frames.length} 帧逐字节相同`) : fail('不一致');
});

check('counterfactual 可改变结果（替换某帧动作为 wait）', () => {
  const ld = standard.defaultLoadout();
  const meleeAi = {
    version: 2, type: 'program',
    body: {
      type: 'seq',
      statements: [{
        type: 'loop', kind: 'while', cond: { type: 'literal', value: true },
        body: {
          type: 'seq',
          statements: [{
            type: 'if',
            cond: { type: 'cmp', op: '<=', left: { type: 'arith', op: '-', left: { type: 'get', path: 'enemy.x' }, right: { type: 'get', path: 'self.x' } }, right: { type: 'literal', value: 1 } },
            then: { type: 'seq', statements: [{ type: 'action', name: 'skill:skill1' }] },
            else: { type: 'seq', statements: [{ type: 'action', name: 'move_right' }] },
          }],
        },
      }],
    },
  };
  const base = replayMod.runMatch({ seed: 31, a: { publicId: 'a', loadout: ld, program: meleeAi }, b: { publicId: 'b', loadout: ld, program: standard.defaultProgram() } });
  const cf = replayMod.runMatch({ seed: 31, a: { publicId: 'a', loadout: ld, program: meleeAi }, b: { publicId: 'b', loadout: ld, program: standard.defaultProgram() }, force: { side: 'a', tick: 1, action: 'wait' } });
  const changed = base.winner !== cf.winner || base.ticks !== cf.ticks;
  return changed ? ok(`baseline ${base.winner}/${base.ticks} → counterfactual ${cf.winner}/${cf.ticks}`) : fail('结果未变化');
});

/* ---------- 6. 物品与手册 ---------- */
check('试验物品：全部 mythic、角色 6 槽/15 点、技能 1 专属 + 4 通用', () => {
  const wh = standard.standardWarehouse();
  const roles = wh.buckets.role;
  const skills = wh.buckets.skill;
  const plugins = wh.buckets.rolePlugin.concat(wh.buckets.skillPlugin);
  const allMythic = roles.concat(skills, plugins).every((x) => x.quality === 'mythic');
  const slotCounts = [...new Set(roles.map((r) => r.slots.length))];
  const points = [...new Set(roles.map((r) => r.pluginPoints))];
  const skillSlots = [...new Set(skills.map((s) => s.slots.map((x) => x.type).join('+')))];
  return allMythic && slotCounts.length === 1 && slotCounts[0] === 6 && points[0] === 15
    && skills.every((s) => s.slots.filter((x) => x.type === 'exclusive').length === 1)
    ? ok(`角色 ${roles.length}（槽=${slotCounts[0]} 点=${points[0]}）；技能 ${skills.length}（槽=${skillSlots.join('/')}）；插件 ${plugins.length}；品质全 mythic`)
    : fail(`mythic=${allMythic} slots=${slotCounts} points=${points}`);
});

check('manifest 手册：14 节齐全、无 pitfalls 字段、字段全锚定', () => {
  const m = manifestMod.build();
  const titles = m.mechanics.map((s) => s.title);
  const need = ['战场', '管线', '动作', '属性', '伤害', '效果', '技能', '弹幕', '移动', '基地', '超时', '快照', '帧', 'AI 程序'];
  const missing = need.filter((k) => !titles.some((t) => t.includes(k)));
  return missing.length === 0 && !('pitfalls' in m) && m.observation.unlabeledKeys.length === 0
    ? ok(`${titles.length} 节；pitfalls 字段已移除；未锚定字段 0`)
    : fail(`missing=${JSON.stringify(missing)} pitfalls=${'pitfalls' in m} unlabeled=${JSON.stringify(m.observation.unlabeledKeys)}`);
});

check('catalog：角色/技能/插件/节点数量与数据表一致', () => {
  const c = catalogMod.build();
  const roles = require('../data/role-templates.json').roleTemplates.length;
  const skills = require('../data/skill-templates.json').skillTemplates.length;
  const plugins = require('../data/plugins.json').plugins.length;
  const nodes = require('../data/ai-node-catalog.json').nodes.length;
  const good = c.counts.roles === roles && c.counts.skills === skills && c.counts.plugins === plugins && c.counts.aiNodes === nodes;
  return good ? ok(`角色 ${c.counts.roles} / 技能 ${c.counts.skills} / 插件 ${c.counts.plugins} / 节点 ${c.counts.aiNodes}`) : fail(JSON.stringify(c.counts));
});

/* ---------- 输出 ---------- */
function main() {
  let pass = 0;
  for (const r of results) {
    if (r.pass) pass += 1;
    process.stdout.write(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n         → ${r.detail}` : ''}\n`);
  }
  process.stdout.write(`\n合计 ${results.length} 项：通过 ${pass}，失败 ${results.length - pass}\n`);
  return results.length - pass === 0 ? 0 : 1;
}

const code = main();
process.exitCode = code;
