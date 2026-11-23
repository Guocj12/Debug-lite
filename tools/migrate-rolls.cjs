'use strict';
/* tools/migrate-rolls.cjs —— 一次性迁移：把仓库物品里「发放时冻结的最终数值」改成「浮动系数」
 *
 * 背景 / 口径（与 _review/refactor-audit.md 对齐）：
 *   · 角色物品：五维是 **5 个互相独立的系数**（生成时 rand() 在每维循环体内）。
 *       迁移写 `rolls:{hp,atk,def,sp,mp}` + `rollMod`（类型修饰的分配：低属性是谁 / expert spread 顺序）。
 *       读取 = round(modifiedBase(当前 role-templates) × rolls[k])。
 *   · 技能物品：**1 个系数 k**（multiplier = round3(baseMultiplier×k)，cooldown = max(0,round(baseCd×k))）。
 *       迁移写 `roll = k`；cost/range/area/... 读取时从 skill-templates 现取。
 *       若「用倍率反推的 k」与「原 cooldown」不能由同一个 k 同时满足，会在 ±0.5/baseCd 内微调 k；
 *       仍无解 → 写 `cooldownOverride` 保留原冷却（并计数）。
 *       skill_displace 的 baseMultiplier=0，只能由 cooldown 反推 k = 原cd / baseCd。
 *   · 插件物品：**1 个系数 coeff**（stat 类词条 v = round3(base_v × coeff)）。
 *       整数型词条（roll:"int"）的系数**不可反推**（生成时取整，v 只会是 1/2）→ 保留物品原值、不参与派生。
 *
 * 用法：node tools/migrate-rolls.cjs [--dry-run]
 *   · 幂等：已有 rolls / roll 的物品跳过（第二次运行不会重写）；
 *   · 写盘前把**受影响的档案**复制到 runtime/backup-rolls-<timestamp>/（保留分片目录结构）；
 *   · 末尾输出统计 + 自检（派生值与原值不一致的件数必须为 0）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PLAYERS_DIR = path.join(ROOT, 'runtime', 'players');
const items = require(path.join(ROOT, 'server', 'core', 'items.js'));
const roleTemplates = require(path.join(ROOT, 'server', 'data', 'role-templates.json'));
const skillTemplates = require(path.join(ROOT, 'server', 'data', 'skill-templates.json')).skillTemplates;
const pluginDefs = require(path.join(ROOT, 'server', 'data', 'plugins.json')).plugins;
const qualities = require(path.join(ROOT, 'server', 'data', 'qualities.json')).qualities;
const registry = require(path.join(ROOT, 'server', 'data', 'affix-registry.json'));

const FIVE = registry.stats;
const roleMap = new Map(roleTemplates.roleTemplates.map((t) => [t.id, t]));
const skillMap = new Map(skillTemplates.map((t) => [t.id, t]));
const pluginMap = new Map(pluginDefs.map((p) => [p.id, p]));
const qMap = new Map(qualities.map((q) => [q.id, q]));
const TM = roleTemplates.typeModifiers;

const DRY_RUN = process.argv.includes('--dry-run');
const EPS = 1e-12;

/* ---------------- 通用小工具 ---------------- */

function round3(x) {
  return Math.round(Number(x) * 1000) / 1000;
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listArchives() {
  const out = [];
  for (const ent of fs.readdirSync(PLAYERS_DIR, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const shard = path.join(PLAYERS_DIR, ent.name);
    for (const name of fs.readdirSync(shard)) {
      // 只迁移权威档案；`pl_*.json.corrupt-*` 是恢复过程留下的隔离副本，不碰。
      if (!/^pl_[0-9a-f]+\.json$/.test(name)) continue;
      out.push({ shard: ent.name, name, file: path.join(shard, name) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/* ---------------- 角色：修饰分配枚举 / 反推 ---------------- */

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  for (let i = 0; i < arr.length; i += 1) {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) out.push([arr[i]].concat(p));
  }
  return out;
}

// 该模板可能出现的全部「类型修饰分配」（与 rollRoleModifier 的输出形状一致）
function candidatePlansOf(template) {
  if (template.type === 'specialized') {
    return FIVE.filter((k) => k !== template.highStat).map((low) => ({
      type: 'specialized', high: template.highStat, low,
    }));
  }
  if (template.type === 'expert') {
    const idx = [0, 1, 2, 3];
    return permutations(idx).map((spreadOrder) => ({
      type: 'expert', high: template.highStat, spreadOrder,
    }));
  }
  return [{ type: 'balanced' }];
}

// 在某个分配下，能产生 stat 的 roll 区间（与 statRange 求交；stat=1 是生成时的下限钳位）
function rollIntervalOf(stat, modified, q) {
  let lo = q.statRange[0];
  let hi = q.statRange[1];
  if (stat === 1) {
    hi = Math.min(hi, 1.5 / modified);
  } else {
    lo = Math.max(lo, (stat - 0.5) / modified);
    hi = Math.min(hi, (stat + 0.5) / modified);
  }
  return [lo, hi];
}

// 选最可能的分配：每个维度可产生该 stat 的 roll 区间宽度乘积最大（= 均匀分布下的最大似然）
function pickPlan(template, stats, q) {
  let best = null;
  let bestScore = -Infinity;
  let fits = 0;
  for (const plan of candidatePlansOf(template)) {
    const modified = items.roleModifiedBase(template, plan);
    let score = 0;
    let ok = true;
    for (const k of FIVE) {
      const [lo, hi] = rollIntervalOf(stats[k], modified[k], q);
      const w = hi - lo;
      if (!(w > 0)) { ok = false; break; }
      score += Math.log(w);
    }
    if (ok) {
      fits += 1;
      if (score > bestScore) { best = plan; bestScore = score; }
    }
  }
  return { plan: best, fits };
}

// 反推每个维度的 roll：优先 stat/modified，浮点越界时退回取整平台中点
function rollForStat(stat, modified) {
  let roll = stat / modified;
  if (Math.round(modified * roll) === stat) return roll;
  const lo = stat === 1 ? 0 : (stat - 0.5) / modified;
  const hi = stat === 1 ? 1.5 / modified : (stat + 0.5) / modified;
  roll = (lo + hi) / 2;
  return roll;
}

/* ---------------- 技能：k 反推 + 冷却微调 ---------------- */

// 在「multiplier=round3(baseMult×k)」与「cooldown=round(baseCd×k)」的交集里找 k
function fitSkillK(t, multiplier, cooldown) {
  const k0 = multiplier / t.baseMultiplier;
  const mLo = Math.min((multiplier - 0.0005) / t.baseMultiplier, (multiplier + 0.0005) / t.baseMultiplier);
  const mHi = Math.max((multiplier - 0.0005) / t.baseMultiplier, (multiplier + 0.0005) / t.baseMultiplier);
  // Math.round(x)=cd ⇔ x ∈ [cd-0.5, cd+0.5)；上界取开区间（减 EPS）避免恰好落在 .5 被进位。
  const cLo = (cooldown - 0.5) / t.cooldown;
  const cHi = (cooldown + 0.5) / t.cooldown - EPS;
  const lo = Math.max(mLo, cLo);
  const hi = Math.min(mHi, cHi);
  if (!(lo <= hi)) return { ok: false, k: k0 };
  let k = clamp(k0, lo, hi);
  if (k >= hi) k = Math.max(lo, hi - EPS);
  const verify = (x) => round3(t.baseMultiplier * x) === multiplier && Math.round(t.cooldown * x) === cooldown;
  if (!verify(k)) k = (lo + hi) / 2;
  if (!verify(k)) {
    // 极少数浮点边界：在交集内细扫
    for (let i = 0; i <= 2000; i += 1) {
      const x = lo + ((hi - lo) * i) / 2000;
      if (verify(x)) { k = x; break; }
    }
  }
  return { ok: verify(k), k, adjusted: Math.abs(k - k0) > 1e-12 };
}

/* ---------------- 插件：coeff 反推 ---------------- */

function baseAffixOf(def, id) {
  const list = Array.isArray(def && def.affixes) ? def.affixes : [];
  return list.find((a) => a && a.id === id) || null;
}

function statAffixesOf(item, def) {
  const out = [];
  for (const a of Array.isArray(item.affixes) ? item.affixes : []) {
    const reg = registry.affixes[a && a.id];
    if (!reg) continue;
    if (reg.roll === 'int') continue; // 整数型：显式不派生
    const base = baseAffixOf(def, a.id);
    if (!base || !base.params || !Number.isFinite(base.params.v)) continue;
    out.push({ affix: a, base: base.params.v });
  }
  return out;
}

function verifyPlugin(item, statList) {
  for (const { affix, base } of statList) {
    const got = round3(base * item.roll);
    if (got !== affix.params.v) return false;
  }
  return true;
}

/* ---------------- 单个物品迁移 ---------------- */

function migrateRole(item, s) {
  s.total += 1;
  if (item.rolls) { s.already += 1; return false; }
  const t = roleMap.get(item.templateId);
  const q = qMap.get(item.quality);
  const orig = item.stats;
  if (!t || !q || !orig || !FIVE.every((k) => Number.isFinite(orig[k]))) {
    s.unresolved += 1;
    return false;
  }
  let plan;
  let rolls = {};
  if (FIVE.every((k) => orig[k] === Math.max(1, Math.round(t.baseStats[k])))) {
    // 标准发装（grant standard）口径：不套类型修饰，系数 1
    plan = { type: 'standard' };
    for (const k of FIVE) rolls[k] = 1;
    s.standard += 1;
  } else {
    const pickedRes = pickPlan(t, orig, q);
    const picked = pickedRes.plan;
    if (pickedRes.fits > 1) s.ambiguous += 1;
    if (picked) {
      plan = picked;
      const modified = items.roleModifiedBase(t, plan);
      for (const k of FIVE) {
        rolls[k] = rollForStat(orig[k], modified[k]);
        if (orig[k] === 1) s.clampedStats += 1;
      }
    } else {
      // 理论上不会发生（实测 100% 可分配到某档）；兜底：不套修饰，把全部差异吃进 rolls
      plan = { type: 'balanced' };
      for (const k of FIVE) rolls[k] = rollForStat(orig[k], t.baseStats[k]);
      s.allocationFallback += 1;
    }
  }
  item.rolls = rolls;
  item.rollMod = plan;
  // 自检：当前表下派生值必须逐维等于原值
  const derived = items.deriveRoleStats(item).stats;
  if (!FIVE.every((k) => derived[k] === orig[k])) {
    // 自检失败 → 回滚内存字段，绝不把未验证的系数写进档案
    delete item.rolls;
    delete item.rollMod;
    s.mismatch += 1;
    return false;
  }
  s.migrated += 1;
  return true;
}

function migrateSkill(item, s) {
  s.total += 1;
  if (Number.isFinite(item.roll)) { s.already += 1; return false; }
  const t = skillMap.get(item.templateId);
  const p = item.params;
  if (!t || !p || !Number.isFinite(p.multiplier) || !Number.isFinite(p.cooldown)) {
    s.unresolved += 1;
    return false;
  }
  let k;
  let override = null;
  if (t.baseMultiplier > 0) {
    const fit = fitSkillK(t, p.multiplier, p.cooldown);
    if (fit.ok) {
      k = fit.k;
      if (fit.adjusted) s.kAdjusted += 1;
    } else {
      // 倍率优先：保 multiplier，冷却用快照覆盖（保留原值）
      k = p.multiplier / t.baseMultiplier;
      override = p.cooldown;
      s.cooldownOverride += 1;
    }
  } else if (t.cooldown > 0 && p.cooldown > 0) {
    // 位移技：倍率恒 0 无信息，用 cooldown 反推 k
    k = p.cooldown / t.cooldown;
    s.displace += 1;
    if (round3(t.baseMultiplier * k) !== p.multiplier || Math.round(t.cooldown * k) !== p.cooldown) {
      k = 1;
      override = p.cooldown;
      s.cooldownOverride += 1;
    }
  } else {
    k = 1;
    override = p.cooldown;
    s.cooldownOverride += 1;
  }
  item.roll = k;
  if (override !== null) item.cooldownOverride = override;
  else delete item.cooldownOverride;
  // 自检：派生出的 multiplier / cooldown / cost / 各 copy 字段必须与原值一致
  const d = items.deriveSkillParams(item).params;
  const same = d.multiplier === p.multiplier && d.cooldown === p.cooldown
    && JSON.stringify(d.cost) === JSON.stringify(p.cost)
    && ['range', 'area', 'bulletCount', 'bulletLevel', 'distance', 'falloff', 'passThroughEnemy', 'dealDamage', 'fullDodgeDuring']
      .every((f) => JSON.stringify(d[f]) === JSON.stringify(p[f]));
  if (!same) {
    // 自检失败 → 回滚内存字段，绝不把未验证的系数写进档案
    delete item.roll;
    delete item.cooldownOverride;
    s.mismatch += 1;
    return false;
  }
  s.migrated += 1;
  return true;
}

function migratePlugin(item, s) {
  s.total += 1;
  if (Number.isFinite(item.roll)) { s.already += 1; return false; }
  const def = pluginMap.get(item.id);
  if (!def) { s.unresolved += 1; return false; }
  const statList = statAffixesOf(item, def);
  if (statList.length === 0) {
    // 无 stat 类词条：整数型 / 专属无词条 → 系数无信息，写 1（int 词条读取时保留原值）
    item.roll = 1;
    if (Array.isArray(item.affixes) && item.affixes.length > 0) s.intOnly += 1;
    else s.noAffix += 1;
    s.migrated += 1;
    return true;
  }
  // 各词条取整区间求交：round3(base×coeff)=v → coeff ∈ [(v-0.0005)/base, (v+0.0005)/base]
  let lo = -Infinity;
  let hi = Infinity;
  for (const { base, affix } of statList) {
    const v = affix.params.v;
    const a = (v - 0.0005) / base;
    const b = (v + 0.0005) / base;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  let coeff = null;
  if (lo <= hi + EPS) {
    if (statList.every(({ base, affix }) => affix.params.v === base)) {
      coeff = 1; // 标准件：所有 stat 词条都等于定义值
      s.standard += 1;
    } else {
      coeff = (lo + hi) / 2;
    }
  }
  if (coeff !== null) {
    item.roll = coeff;
    if (!verifyPlugin(item, statList)) coeff = null;
  }
  if (coeff === null) {
    // 兜底：用第一条 stat 词条 v/base 作为 coeff；仍有词条对不上 → 记 unresolvable（不静默写错）
    const first = statList[0];
    item.roll = first.affix.params.v / first.base;
    if (!verifyPlugin(item, statList)) {
      delete item.roll;
      s.unresolved += 1;
      return false;
    }
    s.coeffFallback += 1;
  }
  s.migrated += 1;
  return true;
}

// 专属插件快照刷新（旧实例仍带发放时的 exclusive 副本；消费端已现取表，这里顺手补齐存档）
function refreshExclusive(item, s) {
  const def = pluginMap.get(item.id);
  if (!def || !def.exclusive || !item.exclusive) return false;
  if (JSON.stringify(item.exclusive) === JSON.stringify(def.exclusive)) return false;
  item.exclusive = JSON.parse(JSON.stringify(def.exclusive));
  s.refreshed += 1;
  return true;
}

/* ---------------- 主流程 ---------------- */

const stats = {
  files: 0,
  filesChanged: 0,
  parseErrors: 0,
  role: {
    total: 0, migrated: 0, already: 0, standard: 0, unresolved: 0,
    ambiguous: 0, allocationFallback: 0, clampedStats: 0, mismatch: 0,
  },
  skill: {
    total: 0, migrated: 0, already: 0, displace: 0, kAdjusted: 0,
    cooldownOverride: 0, unresolved: 0, mismatch: 0,
  },
  plugin: {
    total: 0, migrated: 0, already: 0, intOnly: 0, noAffix: 0, standard: 0,
    coeffFallback: 0, unresolved: 0, refreshed: 0,
  },
};

const backupDir = path.join(ROOT, 'runtime', `backup-rolls-${stamp()}`);
let backups = 0;

for (const entry of listArchives()) {
  stats.files += 1;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(entry.file, 'utf8'));
  } catch (err) {
    stats.parseErrors += 1;
    console.log(`[skip] 解析失败 ${entry.shard}/${entry.name}: ${err.message}`);
    continue;
  }
  const buckets = (doc.warehouse && doc.warehouse.buckets) || {};
  let changed = false;
  for (const it of Array.isArray(buckets.role) ? buckets.role : []) {
    if (migrateRole(it, stats.role)) changed = true;
  }
  for (const it of Array.isArray(buckets.skill) ? buckets.skill : []) {
    if (migrateSkill(it, stats.skill)) changed = true;
  }
  for (const kind of ['rolePlugin', 'skillPlugin']) {
    for (const it of Array.isArray(buckets[kind]) ? buckets[kind] : []) {
      if (migratePlugin(it, stats.plugin)) changed = true;
      if (refreshExclusive(it, stats.plugin)) changed = true;
    }
  }
  if (!changed) continue;
  stats.filesChanged += 1;
  if (DRY_RUN) continue;
  const backupFile = path.join(backupDir, entry.shard, entry.name);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.copyFileSync(entry.file, backupFile);
  backups += 1;
  fs.writeFileSync(entry.file, JSON.stringify(doc));
}

const report = {
  mode: DRY_RUN ? 'dry-run（未写盘）' : 'apply',
  backupDir: DRY_RUN ? null : backupDir,
  backups,
  files: stats.files,
  filesChanged: stats.filesChanged,
  parseErrors: stats.parseErrors,
  role: stats.role,
  skill: stats.skill,
  plugin: stats.plugin,
};
console.log(JSON.stringify(report, null, 2));

const bad = stats.role.mismatch + stats.skill.mismatch + stats.plugin.unresolved;
if (bad !== 0) {
  console.error(`\n[FAIL] 自检失败：角色不一致 ${stats.role.mismatch} 件 / 技能不一致 ${stats.skill.mismatch} 件 / 插件无法反推 ${stats.plugin.unresolved} 件`);
  process.exitCode = 1;
} else {
  console.log('\n[OK] 全部已迁移物品在当前数据表下派生值 === 原值（0 处不一致）。');
}
