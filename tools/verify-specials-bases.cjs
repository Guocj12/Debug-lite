'use strict';
/* tools/verify-specials-bases.cjs —— 2026-11-23 机制改造的两项验收（可重复运行）
 *
 * 用法：node tools/verify-specials-bases.cjs
 * 退出码：0 = 全部断言通过；1 = 有断言失败（逐条打印）。
 *
 * 覆盖：
 *   A. 闪避/吸血改为乘法叠加（1 − Π(1 − v_i)），暴击率保持加法封顶；
 *      · 面板（items.buildRolePanel）、仓库解析（loadout.buildPanel）、战斗（battle.buildPlayer）
 *        三条读取路径同值；
 *      · 引擎 dealDamage 实际使用的闪避率 / 吸血率 / 暴击率 = 面板值（逐位相等 / floor 一致）；
 *      · 1/2/3 条同额词条的边际收益递减（第 3 条明显小于第 1 条）。
 *   B. 基地按玩家段位：
 *      · battle-config.basesByTier 五段齐全且为约定的初值；
 *      · schema 校验拒绝非法值（hp/def 非正整数、段位键缺失）；
 *      · 不同段位对打：p1/p2 基地初始血量 = 各自段位表值；
 *      · 撞家伤害按**被撞基地**的 def 计算（公式值 = 真实 step 的扣血值）；
 *      · 同段位（common）对打 = 旧行为 100/64。
 *
 * 说明：回放索引目录重定向到系统临时目录 —— 验证对局不写 runtime/replay-index。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP_INDEX = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-verify-specials-bases-'));
process.env.DL_REPLAY_INDEX_DIR = TMP_INDEX;

const ROOT = path.join(__dirname, '..');
const items = require(path.join(ROOT, 'server/core/items.js'));
const skills = require(path.join(ROOT, 'server/core/skills.js'));
const specials = require(path.join(ROOT, 'server/core/specials.js'));
const engine = require(path.join(ROOT, 'server/core/engine.js'));
const loadoutApi = require(path.join(ROOT, 'server/loadout.js'));
const battle = require(path.join(ROOT, 'server/battle.js'));
const schema = require(path.join(ROOT, 'server/data/schema.js'));
const CONFIG = require(path.join(ROOT, 'server/data/battle-config.json'));
const TIERS = require(path.join(ROOT, 'server/data/qualities.json')).qualities.map((q) => q.id);

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, message: err && err.message ? err.message : String(err) });
    console.log(`  ✗ ${name}\n      ${err && err.message ? err.message : err}`);
  }
}
function show(x) {
  return Number.isFinite(x) ? Number(x.toFixed(6)) : x;
}
function fmtSpecial(s) {
  return Object.fromEntries(Object.entries(s || {}).map(([k, v]) => [k, show(v)]));
}

/* ============================ 造测试用角色/技能/插件 ============================ */
// 生成本身走 items.generate*；固定 RNG 让物品数值可重复（float=1 → 品质系数取区间上限）
const GEN_RNG = { float: () => 1, int: (a, b) => b, pick: (arr) => arr[arr.length - 1] };
const ROLE = items.generateRoleItem('role_bal', 'epic', GEN_RNG);
const SKILLS = [
  items.generateSkillItem('skill_straight', 'epic', GEN_RNG),
  items.generateSkillItem('skill_melee', 'epic', GEN_RNG),
  items.generateSkillItem('skill_displace', 'epic', GEN_RNG),
];
const AI = { type: 'program', version: 2, body: { type: 'seq', statements: [{ type: 'action', name: 'wait' }] } };

// 造 n 条同额词条插件（uid 唯一；id 故意不在 plugins.json → derivePluginAffixes 原样保留 v）
function craftPlugins(field, v, n) {
  const list = [];
  for (let i = 0; i < n; i += 1) {
    list.push({
      uid: `vtest_${field}_${i}`,
      kind: 'rolePlugin',
      id: `__verify_${field}_${i}`,
      name: '验证插件',
      desc: '',
      slot: 'special',
      category: '验证',
      quality: 'common',
      tier: 1,
      equipped: true,
      pointCost: 1,
      affixes: [{ id: field, params: { v } }],
    });
  }
  return list;
}

// 一份"只装这些插件"的完整出战配置（角色/技能正文放在 loadout 里 = 快照形状；仓库同时给全量）
function makeCase(plugins) {
  const role = Object.assign({}, ROLE, { slots: plugins.map((p) => ({ type: 'special', pluginUid: p.uid })) });
  const warehouse = { buckets: { role: [role], skill: SKILLS, rolePlugin: plugins, skillPlugin: [] } };
  const load = { role, skills: SKILLS, ai: AI };
  return { role, warehouse, load };
}

// 用面板/战斗两条路径分别取值
function readPaths(plugins) {
  const c = makeCase(plugins);
  const direct = items.buildRolePanel(c.role, plugins);           // 面板聚合（单一实现）
  const viaLoadout = loadoutApi.buildPanel(c.load, { warehouse: c.warehouse, tier: 'common' }); // 仓库解析路径
  const built = battle.buildPlayer('p1', c.load, c.warehouse, 'common'); // 战斗运行时
  assert.equal(viaLoadout.ok, true, `buildPanel 失败：${JSON.stringify(viaLoadout.errors)}`);
  assert.equal(built.ok, true, `buildPlayer 失败：${JSON.stringify(built.errors)}`);
  return {
    direct: direct.special || {},
    warehouse: viaLoadout.panel.role.special || {},
    battle: built.player.special || {},
    built,
  };
}

// 引擎实际使用值探针：同一面板值 → dealDamage 返回的闪避率 / 吸血量 / 暴击概率
function probeEngine(built, mode) {
  const base = built.player;
  const mk = () => ({
    owner: 'p1', id: 'A', x: 224, facing: 1,
    hp: base.maxHp, maxHp: base.maxHp, mp: base.maxMp, maxMp: base.maxMp, sp: base.maxSp, maxSp: base.maxSp,
    atk: base.atk, def: base.def, regen: { ...base.regen }, cooldowns: {}, effects: [], skills: {},
    special: mode === 'dodge' ? {} : { ...base.special }, // 闪避由**防守方**结算
  });
  const attacker = mk();
  const defender = mk();
  defender.owner = 'p2';
  defender.id = 'B';
  defender.x = 800;
  defender.facing = -1;
  defender.special = mode === 'dodge' ? { ...base.special } : {};
  const calls = [];
  const rng = { chance: (p, stream) => { calls.push({ p, stream }); return false; } }; // 不闪避/不暴击
  const b = engine.createBattle(undefined, {
    seed: 1, players: { p1: attacker, p2: defender }, tiers: { p1: 'common', p2: 'common' },
  });
  const res = b.dealDamage(b.state.players.p1, b.state.players.p2, { mult: 1, critRng: rng });
  const critCall = calls.find((c) => c.stream === 'crit') || null;
  return { res, critChanceUsed: critCall ? critCall.p : null };
}

/* ================================== A 部分 ================================== */
console.log('\n[A] 闪避 / 吸血 非线性叠加（乘法）+ 暴击率保持加法封顶');
const A_ROWS = {};
for (const field of ['dodge_chance', 'lifesteal', 'crit_chance']) {
  const specialKey = { dodge_chance: 'dodgeChance', lifesteal: 'lifesteal', crit_chance: 'critChance' }[field];
  A_ROWS[specialKey] = [];
  for (const n of [1, 2, 3]) {
    const plugins = craftPlugins(field, 0.2, n);
    const paths = readPaths(plugins);
    check(`${specialKey} × ${n}：面板 / 仓库 / 战斗三路同值`, () => {
      assert.deepEqual(paths.direct, paths.warehouse, 'items.buildRolePanel 与 loadout.buildPanel 不一致');
      assert.deepEqual(paths.direct, paths.battle, '面板值与 battle.buildPlayer 的 special 不一致');
    });
    // 数学期望：乘法字段 1−Π(1−v)；暴击率 Σv（封顶 1）
    const expected = specials.combineAll(specialKey, new Array(n).fill(0.2));
    check(`${specialKey} × ${n}：值 = ${specialKey === 'critChance' ? 'Σv（加法）' : '1−Π(1−v)（乘法）'} = ${show(expected)}`, () => {
      assert.equal(paths.battle[specialKey], expected);
    });
    // 引擎实际使用值 = 面板值
    const probe = probeEngine(paths.built, specialKey === 'dodgeChance' ? 'dodge' : 'attack');
    if (specialKey === 'dodgeChance') {
      check(`${specialKey} × ${n}：引擎实际闪避率 = 面板值（逐位相等）`, () => {
        assert.equal(probe.res.dodgeChanceTotal, paths.battle.dodgeChance);
      });
    } else if (specialKey === 'lifesteal') {
      check(`${specialKey} × ${n}：引擎实际吸血量 = floor(dmg × 面板值)`, () => {
        assert.equal(probe.res.lifesteal, Math.floor(probe.res.dmg * paths.battle.lifesteal));
      });
    } else {
      check(`${specialKey} × ${n}：引擎暴击判定用的概率 = 面板值（逐位相等）`, () => {
        assert.equal(probe.critChanceUsed, paths.battle.critChance);
      });
    }
    A_ROWS[specialKey].push({ n, panel: paths.direct[specialKey], battle: paths.battle[specialKey], res: probe.res, critChanceUsed: probe.critChanceUsed });
  }
}

console.log('\n  1/2/3 条同额（v=0.2）实测：');
for (const key of ['dodgeChance', 'lifesteal', 'critChance']) {
  const rows = A_ROWS[key];
  const gains = rows.map((r, i) => (i === 0 ? r.panel : r.panel - rows[i - 1].panel));
  const metric = key === 'dodgeChance' ? (r) => `引擎=${show(r.res.dodgeChanceTotal)}`
    : key === 'lifesteal' ? (r) => `引擎=${r.res.lifesteal} 回血（dmg=${r.res.dmg}）`
      : (r) => `引擎判定概率=${show(r.critChanceUsed)}`;
  for (const r of rows) console.log(`    ${key} 条数=${r.n} 面板=${show(r.panel)}  ${metric(r)}`);
  console.log(`      边际增量（第n条 → 相对上一条）: ${gains.map((g) => show(g)).join(' / ')}`);
  if (key !== 'critChance') {
    check(`${key}：第 3 条同额收益明显小于第 1 条（≤80%）`, () => {
      assert.ok(gains[2] <= gains[0] * 0.8, `第3条增量 ${gains[2]} 未明显小于第1条 ${gains[0]}`);
      assert.ok(rows[2].panel < 3 * 0.2, '乘法叠加结果不应等于线性累加');
      assert.ok(rows[2].panel <= 1, '概率结果不应超过 1');
    });
  } else {
    check('critChance：仍为线性累加（3×0.2 = 0.6），未被乘法化', () => {
      assert.equal(rows[2].panel, 0.6000000000000001);
      assert.equal(rows[2].panel, 0.2 * 3);
    });
  }
}

// 技能侧（skills.addSpecial / applyExclusive）与引擎合并口径
check('skills.addSpecial：吸血乘法叠加（2 条 0.2 → 0.36）', () => {
  const base = skills.instantiateSkill('skill_straight', 'epic', GEN_RNG);
  const applied = skills.applySkillPlugins(base, [
    { id: '__v_ls_0', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
    { id: '__v_ls_1', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
  ]);
  assert.equal(applied.specials.lifesteal, specials.combineAll('lifesteal', [0.2, 0.2]));
  assert.ok(Math.abs(applied.specials.lifesteal - 0.36) < 1e-12, `期望≈0.36，实际 ${applied.specials.lifesteal}`);
});
check('skills.addSpecial：暴击率仍为加法（2 条 0.2 → 0.4）', () => {
  const base = skills.instantiateSkill('skill_straight', 'epic', GEN_RNG);
  const applied = skills.applySkillPlugins(base, [
    { id: '__v_crit_0', slot: 'general', affixes: [{ id: 'crit_chance', params: { v: 0.2 } }] },
    { id: '__v_crit_1', slot: 'general', affixes: [{ id: 'crit_chance', params: { v: 0.2 } }] },
  ]);
  assert.equal(applied.specials.critChance, 0.4);
});
check('skills.applyExclusive：专属 specials 与通用词条同口径（0.36 + 0.2 → 0.488）', () => {
  const base = skills.instantiateSkill('skill_straight', 'epic', GEN_RNG);
  const withGeneral = skills.applySkillPlugins(base, [
    { id: '__v_ls_0', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
    { id: '__v_ls_1', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
  ]);
  const withExclusive = skills.applySkillPlugins(withGeneral, [
    { id: '__v_ex_ls', slot: 'exclusive', exclusive: { forTypes: ['straight'], overrides: {}, specials: { lifesteal: 0.2 } } },
  ]);
  assert.equal(withExclusive.specials.lifesteal, specials.combine('lifesteal', withGeneral.specials.lifesteal, 0.2));
  assert.ok(Math.abs(withExclusive.specials.lifesteal - 0.488) < 1e-12, `期望≈0.488，实际 ${withExclusive.specials.lifesteal}`);
});
check('engine 合并「面板 + 技能」：0.488 与 0.2 → 0.5904（= 四条独立贡献）', () => {
  const paths = readPaths(craftPlugins('lifesteal', 0.2, 3)); // 面板 0.488
  const b = engine.createBattle(undefined, {
    seed: 1,
    players: {
      p1: Object.assign({}, paths.built.player, { special: { ...paths.built.player.special } }),
      p2: Object.assign({}, paths.built.player, { owner: 'p2', id: 'B', x: 800, facing: -1, hp: paths.built.player.maxHp, special: {} }),
    },
    tiers: { p1: 'common', p2: 'common' },
  });
  const res = b.dealDamage(b.state.players.p1, b.state.players.p2, {
    mult: 1, critRng: { chance: () => false }, specials: { lifesteal: 0.2 },
  });
  const expected = specials.combine('lifesteal', paths.battle.lifesteal, 0.2);
  assert.ok(Math.abs(expected - 0.5904) < 1e-12, `期望≈0.5904，实际 ${expected}`);
  assert.equal(res.lifesteal, Math.floor(res.dmg * expected));
});
check('engine 使用技能侧面板值（无角色词条）：0.36 → floor(dmg×0.36)', () => {
  const base = skills.instantiateSkill('skill_straight', 'epic', GEN_RNG);
  const applied = skills.applySkillPlugins(base, [
    { id: '__v_ls_0', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
    { id: '__v_ls_1', slot: 'general', affixes: [{ id: 'lifesteal', params: { v: 0.2 } }] },
  ]);
  const dummy = {
    owner: 'p1', id: 'A', x: 224, facing: 1, hp: 100, maxHp: 100, mp: 0, maxMp: 0, sp: 0, maxSp: 0,
    atk: 20, def: 10, regen: { mp: 0, sp: 0 }, special: {}, cooldowns: {}, effects: [], skills: {},
  };
  const b = engine.createBattle(undefined, {
    seed: 1,
    players: { p1: dummy, p2: Object.assign({}, dummy, { owner: 'p2', id: 'B', x: 800, facing: -1, special: {} }) },
    tiers: { p1: 'common', p2: 'common' },
  });
  const res = b.dealDamage(b.state.players.p1, b.state.players.p2, {
    mult: 1, critRng: { chance: () => false }, specials: applied.specials,
  });
  assert.equal(res.lifesteal, Math.floor(res.dmg * applied.specials.lifesteal));
  assert.ok(Math.abs(applied.specials.lifesteal - 0.36) < 1e-12);
});

/* ================================== B 部分 ================================== */
console.log('\n[B] 基地血量 / 防御按玩家段位');
const EXPECTED_TABLE = {
  common: { hp: 100, def: 64 },
  rare: { hp: 130, def: 68 },
  epic: { hp: 170, def: 72 },
  legendary: { hp: 200, def: 76 },
  mythic: { hp: 240, def: 80 },
};
check('battle-config.basesByTier：五段齐全且为约定初值', () => {
  assert.deepEqual(Object.keys(CONFIG.basesByTier).sort(), [...TIERS].sort());
  for (const tier of TIERS) {
    assert.deepEqual({ hp: CONFIG.basesByTier[tier].hp, def: CONFIG.basesByTier[tier].def }, EXPECTED_TABLE[tier]);
  }
});
check('schema.validateBattleBases：现行表通过', () => {
  assert.deepEqual(schema.validateBattleBases(CONFIG), []);
});
check('schema.validateBattleBases：拒绝缺段位 / 非正整数 hp、def', () => {
  const missing = JSON.parse(JSON.stringify(CONFIG));
  delete missing.basesByTier.rare;
  assert.ok(schema.validateBattleBases(missing).some((p) => p.includes('rare') && p.includes('缺失')));
  const bad = JSON.parse(JSON.stringify(CONFIG));
  bad.basesByTier.epic.hp = 0;
  bad.basesByTier.legendary.def = -3;
  bad.basesByTier.mythic.hp = '240';
  const problems = schema.validateBattleBases(bad);
  assert.ok(problems.some((p) => p.includes('epic.hp')));
  assert.ok(problems.some((p) => p.includes('legendary.def')));
  assert.ok(problems.some((p) => p.includes('mythic.hp')));
});

// 真实档案（存在则用；缺失则回退到本脚本自己造的完整配置）
function runtimeArchives() {
  const indexPath = path.join(ROOT, 'runtime/index.json');
  if (!fs.existsSync(indexPath)) return null;
  let idx = null;
  try { idx = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch (e) { return null; }
  if (!idx || !idx.byTier) return null;
  const loadArchive = (pid) => {
    const file = path.join(ROOT, 'runtime/players', pid.slice(3, 5), `${pid}.json`);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  };
  const pick = (tier) => {
    for (const pid of (idx.byTier[tier] || []).slice(0, 40)) {
      const a = loadArchive(pid);
      if (!a) continue;
      const slot = (a.configs && a.configs.slots || []).find((s) => s && s.loadout);
      if (!slot) continue;
      const built = battle.buildPlayer('p1', slot.loadout, a.warehouse, tier);
      if (built.ok) return { pid, loadout: slot.loadout, warehouse: a.warehouse, tier };
    }
    return null;
  };
  const common = pick('common');
  const mythic = pick('mythic');
  if (!common || !mythic) return null;
  return { common, mythic };
}

const ARCH = runtimeArchives();
// 回退配置：本脚本自造（同一份配置分别按 common / mythic 实例化）
const FALLBACK = (() => {
  const plugins = craftPlugins('dodge_chance', 0.2, 1);
  const c = makeCase(plugins);
  return { loadout: c.load, warehouse: c.warehouse };
})();
const SIDE_COMMON = ARCH ? ARCH.common : { loadout: FALLBACK.loadout, warehouse: FALLBACK.warehouse, tier: 'common' };
const SIDE_MYTHIC = ARCH ? ARCH.mythic : { loadout: FALLBACK.loadout, warehouse: FALLBACK.warehouse, tier: 'mythic' };

function runOne(tierP1, tierP2, side1, side2) {
  const a = side1 || SIDE_COMMON;
  const b = side2 || SIDE_MYTHIC;
  const r = battle.runBattle({
    p1: a.loadout, p2: b.loadout,
    p1Warehouse: a.warehouse, p2Warehouse: b.warehouse,
    warehouse: a.warehouse,
    tier: tierP1, tierP1, tierP2, seed: 12345,
    fast: true, recompute: true,
  });
  assert.equal(r.status, 200, `runBattle 失败：${r.status} ${r.code || ''} ${r.message || ''}`);
  return r.data;
}

console.log(`  数据来源：${ARCH ? `真实档案（common=${ARCH.common.pid} / mythic=${ARCH.mythic.pid}）` : '脚本自造配置（runtime 档案不可用）'}`);
check('不同段位对打：p1(common)=100/64，p2(mythic)=240/80（runBattle 摘要与引擎同值）', () => {
  const d = runOne('common', 'mythic');
  assert.deepEqual(d.bases.p1, { hp: 100, maxHp: 100, def: 64, tier: 'common' });
  assert.deepEqual(d.bases.p2, { hp: 240, maxHp: 240, def: 80, tier: 'mythic' });
  assert.equal(d.tierP1, 'common');
  assert.equal(d.tierP2, 'mythic');
});
check('同段位对打：common/common → 基地仍是旧行为 100/64', () => {
  const d = runOne('common', 'common', SIDE_COMMON, SIDE_COMMON);
  assert.deepEqual(d.bases.p1, { hp: 100, maxHp: 100, def: 64, tier: 'common' });
  assert.deepEqual(d.bases.p2, { hp: 100, maxHp: 100, def: 64, tier: 'common' });
});

// 撞家伤害：直接走引擎 step（真实 14 步管线），验证按**被撞基地**的 def 计算
function buildRuntimes() {
  const tier1 = 'common';
  const tier2 = 'mythic';
  const b1 = battle.buildPlayer('p1', SIDE_COMMON.loadout, SIDE_COMMON.warehouse, tier1);
  const b2 = battle.buildPlayer('p2', SIDE_MYTHIC.loadout, SIDE_MYTHIC.warehouse, tier2);
  assert.equal(b1.ok, true, `p1 buildPlayer 失败：${JSON.stringify(b1.errors)}`);
  assert.equal(b2.ok, true, `p2 buildPlayer 失败：${JSON.stringify(b2.errors)}`);
  return { p1: b1.player, p2: b2.player };
}
const RUNTIMES = buildRuntimes();
const baseEngine = engine.createBattle(undefined, {
  seed: 7, players: { p1: RUNTIMES.p1, p2: RUNTIMES.p2 }, tiers: { p1: 'common', p2: 'mythic' },
});

function expectedBaseHit(atk, def) {
  const reduction = 1 - def / (def + CONFIG.defK);
  return Math.max(1, Math.floor(atk * CONFIG.baseHitMul * reduction));
}

check('引擎基地初始血量按各自段位（p1 common / p2 mythic）', () => {
  assert.equal(baseEngine.state.bases.p1.hp, 100);
  assert.equal(baseEngine.state.bases.p1.def, 64);
  assert.equal(baseEngine.state.bases.p2.hp, 240);
  assert.equal(baseEngine.state.bases.p2.def, 80);
});
check('撞家公式：p1 撞 p2 基地用 def=80、p2 撞 p1 基地用 def=64', () => {
  const atk1 = RUNTIMES.p1.atk; // 低血加攻未触发（满血）
  const atk2 = RUNTIMES.p2.atk;
  assert.equal(baseEngine.baseHitDamage(RUNTIMES.p1, 'p2'), expectedBaseHit(atk1, 80));
  assert.equal(baseEngine.baseHitDamage(RUNTIMES.p2, 'p1'), expectedBaseHit(atk2, 64));
});
check('真实 step：撞家扣血 = 公式值，且各扣各的基地', () => {
  // p1 贴右边界朝右撞 p2 基地
  baseEngine.state.players.p1.x = CONFIG.fieldPx - CONFIG.actorHalfPx;
  baseEngine.state.players.p1.facing = 1;
  baseEngine.state.players.p2.x = 800;
  baseEngine.state.players.p2.facing = -1;
  const before2 = baseEngine.state.bases.p2.hp;
  const d1 = baseEngine.step({ actions: { p1: 'move_right', p2: 'wait' } });
  const hit1 = (d1.damages || []).find((x) => x.kind === 'base' && x.target === 'p2');
  assert.ok(hit1, 'p1 撞 p2 基地没有产生 base 伤害');
  assert.equal(hit1.amount, expectedBaseHit(RUNTIMES.p1.atk, 80));
  assert.equal(before2 - baseEngine.state.bases.p2.hp, hit1.amount);
  assert.equal(baseEngine.state.bases.p1.hp, 100, 'p1 基地不应被 p1 自己撞');

  // p2 贴左边界朝左撞 p1 基地
  baseEngine.state.players.p1.x = 800;
  baseEngine.state.players.p1.facing = 1;
  baseEngine.state.players.p2.x = CONFIG.actorHalfPx;
  baseEngine.state.players.p2.facing = -1;
  const before1 = baseEngine.state.bases.p1.hp;
  const d2 = baseEngine.step({ actions: { p1: 'wait', p2: 'move_left' } });
  const hit2 = (d2.damages || []).find((x) => x.kind === 'base' && x.target === 'p1');
  assert.ok(hit2, 'p2 撞 p1 基地没有产生 base 伤害');
  assert.equal(hit2.amount, expectedBaseHit(RUNTIMES.p2.atk, 64));
  assert.equal(before1 - baseEngine.state.bases.p1.hp, hit2.amount);
});

// 回放索引：逐侧段位 + 基地初始值要落盘，且按索引重算得到同一组值（确定性）
const recorded = battle.runBattle({
  p1: SIDE_COMMON.loadout, p2: SIDE_MYTHIC.loadout,
  p1Warehouse: SIDE_COMMON.warehouse, p2Warehouse: SIDE_MYTHIC.warehouse,
  warehouse: SIDE_COMMON.warehouse,
  tier: 'common', tierP1: 'common', tierP2: 'mythic', seed: 24680,
  fast: true, indexOnly: true, // 只登记索引（不产帧），验证索引字段
});
check('回放索引：meta 带 tierP1/tierP2/bases，按索引重算得到同一组基地值', () => {
  assert.equal(recorded.status, 200, `runBattle 失败：${recorded.status} ${recorded.code || ''}`);
  const meta = battle.REPLAY_INDEX.get(recorded.data.id);
  assert.ok(meta, '索引里找不到本场');
  assert.equal(meta.tierP1, 'common');
  assert.equal(meta.tierP2, 'mythic');
  assert.deepEqual(meta.bases.p1, { hp: 100, maxHp: 100, def: 64, tier: 'common' });
  assert.deepEqual(meta.bases.p2, { hp: 240, maxHp: 240, def: 80, tier: 'mythic' });
  const sim = battle.simulateFromIndex(meta);
  assert.equal(sim.ok, true, `按索引重算失败：${JSON.stringify(sim.result || {})}`);
  assert.deepEqual(sim.data.bases, meta.bases);
  const replay = battle.getReplay(recorded.data.id);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data.bases, meta.bases);
});
check('回放索引落盘行：g1/g2 + bh（双方基地初始值）', () => {
  battle.flushIndex();
  const files = fs.existsSync(TMP_INDEX) ? fs.readdirSync(TMP_INDEX).filter((f) => /^shard-\d+\.jsonl$/.test(f)) : [];
  assert.ok(files.length > 0, '索引分片没有落盘');
  let line = null;
  for (const f of files) {
    const ln = fs.readFileSync(path.join(TMP_INDEX, f), 'utf8').split('\n').find((x) => x.includes(`"${recorded.data.id}"`));
    if (ln) { line = JSON.parse(ln); break; }
  }
  assert.ok(line, '索引行里找不到本场');
  assert.equal(line.g1, 'common');
  assert.equal(line.g2, 'mythic');
  assert.deepEqual(line.bh, [[100, 100, 64, 'common'], [240, 240, 80, 'mythic']]);
});

/* ================================== 汇总 ================================== */
console.log('\n================ 汇总 ================');
console.log(`A. dodgeChance 三档：${A_ROWS.dodgeChance.map((r) => show(r.panel)).join(' / ')}（引擎 ${A_ROWS.dodgeChance.map((r) => show(r.res.dodgeChanceTotal)).join(' / ')}）`);
console.log(`A. lifesteal  三档：${A_ROWS.lifesteal.map((r) => show(r.panel)).join(' / ')}（引擎回血 ${A_ROWS.lifesteal.map((r) => r.res.lifesteal).join(' / ')}）`);
console.log(`A. critChance 三档：${A_ROWS.critChance.map((r) => show(r.panel)).join(' / ')}（加法，保持不变）`);
console.log(`B. common/common 基地 = 100/64；common/mythic = 100/64 vs 240/80`);
console.log(`B. 撞家：p1→p2( def=80 ) = ${baseEngine.baseHitDamage(RUNTIMES.p1, 'p2')}；p2→p1( def=64 ) = ${baseEngine.baseHitDamage(RUNTIMES.p2, 'p1')}`);
if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 项：`);
  for (const f of failures) console.error(`  - ${f.name}: ${f.message}`);
  process.exitCode = 1;
} else {
  console.log('\n全部断言通过。');
}
// 验证用的回放索引目录（临时目录，不碰 runtime/）
try { fs.rmSync(TMP_INDEX, { recursive: true, force: true }); } catch (e) { /* ignore */ }
