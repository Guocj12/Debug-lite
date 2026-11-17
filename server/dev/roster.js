'use strict';
/* server/dev/roster.js —— 开发用测试阵容（roster）种子器（只在 dev 目录，不接触业务逻辑）
 *
 * 目的：造 **20 个真实账号**（走 store 的建号事务 / 档案不变量，不是 bot 占位），让 `POST /api/v1/quick/run`
 *   能在它们之间随机匹配，从而把 **20 个技能（4 基础 + 16 专属插件）的特效**全部打出来。
 *
 * 每个账号的形态（20 个账号轮换，确定性派生 → 重跑逐字段一致）：
 *   · 角色：均衡 / 特化 / 专家 轮换，品质轮换（common→rare→epic→legendary→mythic）；
 *   · 技能：**只装 1 个技能**（放 skills[0]，即引擎槽位键 `skill1`）；专属账号把对应插件装进该技能的
 *     专属槽（`items.assemble`）→ `action.exclusiveId` 才会出现；skills[1]/skills[2] 重复同一模板（无插件）；
 *   · 角色插件：每账号 2~5 个、点数按插件定义（1~3）；**18 类词条在 20 个账号里每类至少一次**
 *     （前 18 个账号各"保底"一类，其余随机填满）；
 *   · AI：**按账号自己的技能射程生成**（不再"右移 5 次"）——
 *       loop while true { if (enemy.x − self.x > 射程) { move_right } else { skill:skill1 } }
 *     射程取该技能生效后的向前射程（基础技能取 `skill-templates.json` 的 `range`；带专属插件取
 *     `plugins.json` 的 `exclusive.overrides.range`；数组取上限、标量原样；**位移类技能恒取 1**，走到相邻格就放）。
 *     AI 坐标在快照里已是**格**（`projectSnapshot` 的 px→cellOf），故比较值与射程同单位。程序经 `ai/ast.js`
 *     全量校验（结构+合法性+门控），以 `status:'ready'`（正式）写进 AI 库，并被出战配置的 `loadout.ai/aiId` 引用。
 *
 * 匹配候选池的硬条件（server/quickmatch.js `candidatePool`）：未封禁 / `inPool` / 出战胜负快照有正文
 *   （`snapshot.loadout`）/ 带装配引用时仓库能覆盖全部引用且能被 `battle.buildPlayer` 实例化。
 *   本脚本产出的档案同时具备：服务端权威仓库（角色+3 技能+全部插件）、冻结快照、已验证标记。
 *
 * 幂等：playerId / publicId / 物品 uid / AI id / 会话 token 全部由固定字符串派生；已存在的账号按
 *   "仓库桶 + 出战配置正文 + AI 程序"内容比对，**只在内容不一致时改写装配**（不会重复建号）。
 *
 * 用法（服务需先停，单进程锁 runtime/lock）：
 *   node server/dev/roster.js --seed              建/更新 20 个账号 + 写会话与清单
 *   node server/dev/roster.js --verify            逐账号打印 技能/专属/角色插件/AI 是否写入成功（HTTP）
 *   node server/dev/roster.js --rounds 20         用 20 个账号的 token 轮流跑 quick/run，打印技能命中统计
 *   node server/dev/roster.js --seed --rounds 40  先种子再打覆盖
 * 可选：--base http://127.0.0.1:3000  --data-dir <DL_DATA_DIR>
 *
 * 服务启动时自动落地（默认关闭）：`DL_DEV_ROSTER=1 node server/index.js` → server/index.js 里的接入点
 *   调 `require('./dev/roster.js').ensure({store, logger})`，与 `--seed` 等价（同进程持锁，不会抢锁）。
 */

const crypto = require('node:crypto');
const path = require('node:path');

const { createRng } = require('../core/rng.js');
const itemsMod = require('../core/items.js');
const loadoutMod = require('../loadout.js');
const astMod = require('../ai/ast.js');
const authMod = require('../auth.js');
const archiveMod = require('../store/archive.js');
const canonical = require('../store/canonical.js');
const storeMod = require('../store/index.js');
const fieldMod = require('../core/field.js');   // cellOf：帧里的 px → 格，用于"首次 cast 时的格差"判定
const { nullLogger } = require('../../shared/log.js');

/* ================= 阵容定义（单一来源就在这段常量里） ================= */

const ROSTER_SIZE = 20;
const ACCOUNT_TIER = 'common';
const ACCOUNT_POINTS = 0;            // 全员同分 → 匹配窗口(100~600)恒命中，候选池 = 其余 19 人
const ROSTER_PASSWORD = 'DevRoster_2026!';
const SESSION_SECRET = 'debug-lite-dev-roster-v1';
const SESSION_TTL_MS = 7 * 86400000;
const MANIFEST_NAME = 'dev-roster.json';
const NICK_PREFIX = 'Roster';

// 20 个技能 = 4 基础 + 16 专属插件（与 plugins.json 的 slot:'exclusive' 一一对应）
const BASE_SKILLS = ['skill_melee', 'skill_straight', 'skill_vertical', 'skill_displace'];
const EXCLUSIVES = [
  'ex_longsword', 'ex_dagger', 'ex_whirl', 'ex_hammer',
  'ex_pierce', 'ex_rapid', 'ex_scatter', 'ex_snipe',
  'ex_fireball', 'ex_rain', 'ex_vine', 'ex_curse',
  'ex_bash', 'ex_blink', 'ex_thrust', 'ex_retreat',
];

// 专属插件的 forTypes → 基础技能模板
const TYPE_TO_TEMPLATE = {
  melee: 'skill_melee',
  straight: 'skill_straight',
  vertical: 'skill_vertical',
  displacement: 'skill_displace',
};

// 18 类角色插件词条（要求 20 个账号里每类至少出现一次）
const AFFIX_CLASSES = [
  'atk_pct', 'atk_flat', 'hp_pct', 'hp_flat', 'def_flat',
  'sp_cap', 'sp_flat', 'mp_cap', 'mp_flat',
  'hp_regen', 'sp_regen', 'mp_regen',
  'dodge_chance', 'crit_chance', 'lifesteal', 'thorns', 'critMul', 'lowHpAtk',
];

const ROLE_DIMS = ['hp', 'atk', 'def', 'sp', 'mp'];
const QUALITY_IDS = require('../data/qualities.json').qualities.map((q) => q.id);
const ROLE_TEMPLATES = require('../data/role-templates.json').roleTemplates;
const SKILL_TEMPLATES = require('../data/skill-templates.json').skillTemplates;
const PLUGINS = require('../data/plugins.json').plugins;

const PLUGIN_BY_ID = new Map(PLUGINS.map((p) => [p.id, p]));
const ROLE_PLUGIN_DEFS = PLUGINS.filter((p) => p.kind === 'rolePlugin');
const SKILL_TEMPLATE_BY_ID = new Map(SKILL_TEMPLATES.map((s) => [s.id, s]));

/* ================= 纯工具 ================= */

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 内容指纹（键序无关；用于"同一份装配"的幂等判定）
function fingerprint(value) {
  return canonical.contentHash(value);
}

// 固定 AI 程序：按该账号技能的射程"走进射程 → 到位就放技能 1"，外层无限循环。
//   `gap` 两侧都是**格**（runner.projectSnapshot 已把 px → cellOf）。
//   **方向双向自适应**（2026-11-15 修正）：战斗驱动 `runner.makeAiDriver` 对 p2 会先做镜像快照
//   （`mirrorSnapshot`：x' = (CELLS−1) − x），镜像世界里 `enemy.x − self.x` 恒 ≥ 0；但**不能依赖它**——
//   任何不经镜像的路径（内置对手、离线重算、未来新驱动器、玩家自己写的程序复用这段判据）里 p2 的
//   差值恒为负，只判 `gap > 射程` 会让 p2 永远走 else → 在射程外空放技能（匕首 5 格外开火、0 伤害）。
//   故写成方向二分：`gap > R → 前进`、`gap < −R → 后退`、`|gap| ≤ R → 放技能`
//   （镜像世界下与单向判据等价；不镜像时同样正确）。
function buildAiProgram(rangeCells) {
  const range = Number.isInteger(rangeCells) && rangeCells >= 0 ? rangeCells : 1;
  const action = (name) => ({ type: 'action', name });
  const seq = (statements) => ({ type: 'seq', statements });
  const gapExpr = () => ({
    type: 'arith',
    op: '-',
    left: { type: 'get', path: 'enemy.x' },
    right: { type: 'get', path: 'self.x' },
  });
  const step = {
    type: 'if',
    cond: { type: 'cmp', op: '>', left: gapExpr(), right: { type: 'literal', value: range } },
    then: seq([action('move_right')]),
    else: seq([{
      type: 'if',
      cond: { type: 'cmp', op: '<', left: gapExpr(), right: { type: 'literal', value: -range } },
      then: seq([action('move_left')]),
      else: seq([action('skill:skill1')]),
    }]),
  };
  const loop = {
    type: 'loop',
    kind: 'while',
    cond: { type: 'literal', value: true },
    body: seq([step]),
  };
  return { type: 'program', version: astMod.CURRENT_VERSION, body: seq([loop]) };
}

// 从程序里取「AI 条件值」= 各 cmp 右侧字面量的**最大正值**（方向二分会写 +R 与 −R，取 +R 即射程），供 --verify 核对
function aiThresholdOf(program) {
  let found = null;
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'cmp' && node.right && node.right.type === 'literal'
      && typeof node.right.value === 'number') {
      if (found === null || node.right.value > found) found = node.right.value;
    }
    for (const key of ['statements', 'then', 'else', 'body', 'cond', 'left', 'right', 'prob']) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(walk);
      else if (child && typeof child === 'object') walk(child);
    }
  })(program && program.body);
  return found;
}

// 该技能**生效后**的向前射程（格）：基础技能看模板 range，专属插件看 exclusive.overrides.range；
// 位移类技能一律 1（走到相邻格就放）。数组型（近战 [lo,hi]）取上限，标量原样。
const DISPLACEMENT_RANGE_CELLS = 1;

function normalizeRangeToCells(raw) {
  if (Array.isArray(raw)) {
    const nums = raw.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (nums.length === 0) return null;
    return Math.max.apply(null, nums);
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  return null;
}

function skillRangeCellsOf(skillSpec) {
  const template = SKILL_TEMPLATE_BY_ID.get(skillSpec.templateId);
  if (!template) throw new Error(`未知技能模板 ${skillSpec.templateId}`);
  if (template.type === 'displacement') return DISPLACEMENT_RANGE_CELLS; // 位移类：相邻格即放
  if (skillSpec.exclusiveId) {
    const def = PLUGIN_BY_ID.get(skillSpec.exclusiveId);
    const overrides = (def && def.exclusive && def.exclusive.overrides) || {};
    const fromExclusive = normalizeRangeToCells(overrides.range);
    if (fromExclusive !== null) return fromExclusive;
  }
  const fromTemplate = normalizeRangeToCells(template.range);
  return fromTemplate === null ? 1 : fromTemplate;
}


/* ================= 阵容派生（确定性：同 index 恒得同一套内容） ================= */

function roleTemplateIdOf(index) {
  const mode = index % 3;
  if (mode === 0) return 'role_bal';
  const dim = ROLE_DIMS[index % ROLE_DIMS.length];
  return mode === 1 ? `role_spc_${dim}` : `role_exp_${dim}`;
}

// 技能：前 4 个账号装 4 个基础技能（无专属），后 16 个装专属插件 + 对应类型的基础模板
function skillSpecOf(index) {
  if (index < BASE_SKILLS.length) return { templateId: BASE_SKILLS[index], exclusiveId: null };
  const exclusiveId = EXCLUSIVES[(index - BASE_SKILLS.length) % EXCLUSIVES.length];
  const def = PLUGIN_BY_ID.get(exclusiveId);
  const type = Array.isArray(def.forTypes) && def.forTypes.length > 0 ? def.forTypes[0] : null;
  const templateId = TYPE_TO_TEMPLATE[type] || 'skill_melee';
  if (!SKILL_TEMPLATE_BY_ID.has(templateId)) throw new Error(`专属插件 ${exclusiveId} 的类型 ${type} 无对应技能模板`);
  return { templateId, exclusiveId };
}

// 该词条类别里随机挑一件插件定义（点数 1~3 由插件定义固定）
function pickRolePluginDef(rng, affixClass) {
  const pool = ROLE_PLUGIN_DEFS.filter((d) => (d.affixes || []).some((a) => a.id === affixClass));
  if (pool.length === 0) throw new Error(`词条 ${affixClass} 没有对应角色插件`);
  return rng.pick(pool, `rolePlugin:${affixClass}`);
}

function rolePluginPlanOf(index, rng) {
  const target = rng.int(2, 5, 'rolePluginCount'); // 每账号 2~5 个
  const out = [];
  // 保底：前 18 个账号各领一类 → 18 类词条必然全覆盖（其余随机填满）
  if (index < AFFIX_CLASSES.length) out.push(pickRolePluginDef(rng, AFFIX_CLASSES[index]));
  while (out.length < target) {
    const cls = rng.pick(AFFIX_CLASSES, 'rolePluginClass');
    out.push(pickRolePluginDef(rng, cls));
  }
  return out;
}

function uidOf(index, tag) {
  return `roster_${pad2(index + 1)}_${tag}`;
}

function findInWarehouse(warehouse, uid) {
  return loadoutMod.findItem(warehouse, uid);
}

/**
 * 造一个账号应有的全部内容（仓库 + 出战配置 + AI）——纯函数，不碰磁盘。
 * @returns {{meta, warehouse, loadout, program, aiId, aiName}}
 */
function buildRosterEntry(index) {
  const rng = createRng(parseInt(sha256Hex(`dl-dev-roster|seed|${index}`).slice(0, 8), 16), { logger: nullLogger });
  const skill = skillSpecOf(index);
  const roleTemplateId = roleTemplateIdOf(index);
  const roleQuality = QUALITY_IDS[index % QUALITY_IDS.length];
  const skillQuality = QUALITY_IDS[(index * 2) % QUALITY_IDS.length];
  const aiId = `ai_roster_${pad2(index + 1)}`;
  const aiName = `roster-ai-${pad2(index + 1)}`;
  // 每个账号按**自己那个技能的射程**生成 AI（位移类恒 1；专属插件用 overrides.range）
  const rangeCells = skillRangeCellsOf(skill);
  const program = buildAiProgram(rangeCells);
  const threshold = aiThresholdOf(program);

  const warehouse = itemsMod.emptyWarehouse();
  let role = itemsMod.generateRoleItem(roleTemplateId, roleQuality, rng);
  role.uid = uidOf(index, 'role');
  role.slotCount = 0;
  role.slots = [];
  role.pluginPoints = 0;
  warehouse.buckets.role.push(role);

  // 角色插件：插槽按插件自身 slot 生成（special/atk/... 一一对应），点数预算 = 实际点数之和
  const plan = rolePluginPlanOf(index, rng);
  role.slots = plan.map((def) => ({ type: def.slot, pluginUid: null }));
  role.slotCount = plan.length;
  role.pluginPoints = plan.reduce((sum, def) => sum + (Number.isInteger(def.pointCost) ? def.pointCost : 0), 0);
  if (role.pluginPoints < 1) role.pluginPoints = 1;
  const installedRolePlugins = [];
  plan.forEach((def, slotIndex) => {
    const plugin = itemsMod.generatePlugin('rolePlugin', roleQuality, rng, [def]);
    plugin.uid = uidOf(index, `rp${slotIndex + 1}`);
    warehouse.buckets.rolePlugin.push(plugin);
    const res = itemsMod.assemble(clone(warehouse), {
      targetUid: role.uid, pluginUid: plugin.uid, slotIndex, tier: 'mythic',
    });
    if (!res.ok) throw new Error(`账号 ${index + 1} 装配角色插件失败（${plugin.id}）：${res.code} ${res.message}`);
    installedRolePlugins.push({ uid: plugin.uid, id: plugin.id, slot: plugin.slot, pointCost: plugin.pointCost, affix: (plugin.affixes || []).map((a) => a.id) });
  });

  // 技能：3 个槽装同一模板（只 skills[0] 是"这个账号的技能"），专属账号把专属插件装进 skills[0] 的专属槽
  const template = SKILL_TEMPLATE_BY_ID.get(skill.templateId);
  const skillItems = [];
  for (let k = 0; k < 3; k += 1) {
    const item = itemsMod.generateSkillItem(template, skillQuality, rng);
    item.uid = uidOf(index, `skill${k + 1}`);
    warehouse.buckets.skill.push(item);
    skillItems.push(item);
  }
  let exclusivePlugin = null;
  if (skill.exclusiveId) {
    const def = PLUGIN_BY_ID.get(skill.exclusiveId);
    const plugin = itemsMod.generatePlugin('skillPlugin', skillQuality, rng, [def]);
    plugin.uid = uidOf(index, 'ex');
    warehouse.buckets.skillPlugin.push(plugin);
    const res = itemsMod.assemble(clone(warehouse), {
      targetUid: skillItems[0].uid, pluginUid: plugin.uid, slotIndex: 0, tier: 'mythic',
    });
    if (!res.ok) throw new Error(`账号 ${index + 1} 装配专属插件失败（${plugin.id}）：${res.code} ${res.message}`);
    exclusivePlugin = { uid: plugin.uid, id: plugin.id, tier: plugin.tier, forTypes: plugin.forTypes };
  }

  // 装配是"克隆→返回新仓库"，故最终仓库要重放一遍装配结果（按 uid 重新取回带 pluginUid 的物品）
  const finalWarehouse = itemsMod.emptyWarehouse();
  finalWarehouse.buckets.role = warehouse.buckets.role;
  finalWarehouse.buckets.skill = warehouse.buckets.skill;
  finalWarehouse.buckets.rolePlugin = warehouse.buckets.rolePlugin;
  finalWarehouse.buckets.skillPlugin = warehouse.buckets.skillPlugin;
  let wh = finalWarehouse;
  plan.forEach((def, slotIndex) => {
    const res = itemsMod.assemble(wh, {
      targetUid: role.uid, pluginUid: uidOf(index, `rp${slotIndex + 1}`), slotIndex, tier: 'mythic',
    });
    if (!res.ok) throw new Error(`账号 ${index + 1} 重放装配失败：${res.code}`);
    wh = res.warehouse;
  });
  if (exclusivePlugin) {
    const res = itemsMod.assemble(wh, {
      targetUid: skillItems[0].uid, pluginUid: exclusivePlugin.uid, slotIndex: 0, tier: 'mythic',
    });
    if (!res.ok) throw new Error(`账号 ${index + 1} 重放专属装配失败：${res.code}`);
    wh = res.warehouse;
  }

  const loadout = {
    role: clone(findInWarehouse(wh, role.uid)),
    skills: skillItems.map((it) => clone(findInWarehouse(wh, it.uid))),
    ai: clone(program),
    aiId,
  };
  loadout.role.slots = loadout.role.slots || [];

  const meta = {
    index,
    username: `devroster${pad2(index + 1)}`,
    nickname: `${NICK_PREFIX}${pad2(index + 1)}`,
    playerId: `pl_${sha256Hex(`dl-dev-roster|player|${index}`).slice(0, 16)}`,
    publicId: `u_${sha256Hex(`dl-dev-roster|public|${index}`).slice(0, 8)}`,
    roleTemplateId,
    roleQuality,
    skillQuality,
    skill: { templateId: skill.templateId, exclusiveId: skill.exclusiveId },
    rolePlugins: installedRolePlugins.map((p) => ({ id: p.id, slot: p.slot, pointCost: p.pointCost, affix: p.affix })),
    exclusivePlugin,
    rangeCells,
    aiCondition: threshold,
    aiId,
    aiName,
  };
  return { meta, warehouse: wh, loadout, program, aiId, aiName };
}

function buildRoster() {
  const out = [];
  for (let i = 0; i < ROSTER_SIZE; i += 1) out.push(buildRosterEntry(i));
  return out;
}

/* ================= 校验（建号前用同一套服务端校验函数） ================= */

function validateEntry(entry) {
  const aiV = astMod.validate(entry.program, ACCOUNT_TIER);
  if (!aiV.ok) {
    return { ok: false, where: 'ai', errors: aiV.errors };
  }
  const v = loadoutMod.validateLoadout(entry.loadout, { warehouse: entry.warehouse, tier: ACCOUNT_TIER });
  if (!v.ok) return { ok: false, where: 'loadout', errors: v.errors };
  // 与对局实例化同一实现（battle.buildPlayer）：证明"抽得到就打得了"
  const battle = require('../battle.js');
  const built = battle.buildPlayer('p1', entry.loadout, entry.warehouse, ACCOUNT_TIER);
  if (!built.ok) return { ok: false, where: 'instantiate', errors: built.errors };
  require('../ai/runtime.js').destroyContext(built.ctx);
  return { ok: true, warnings: aiV.warnings || [] };
}

/* ================= 会话（token 只存 sha256，服务重启后仍有效） ================= */

function sessionTokenOf(playerId) {
  return crypto.createHash('sha256').update(`dl-dev-roster|session|${playerId}|${SESSION_SECRET}`, 'utf8')
    .digest('base64url').slice(0, 43);
}

function ensureSession(store, playerId) {
  const token = sessionTokenOf(playerId);
  const tokenHash = sha256Hex(token);
  const now = Date.now();
  store.sessions.put({
    tokenHash,
    playerId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    lastUsedAt: now,
    userAgentHash: null,
    ipHash: null,
  });
  return token;
}

/* ================= 落盘：建号 / 按需改写装配 ================= */

async function seedOne(store, entry, logger) {
  const log = logger || nullLogger;
  const { meta, warehouse, loadout, program, aiId, aiName } = entry;

  const auth = Object.assign(authMod.hashPassword(ROSTER_PASSWORD, store.config && store.config.auth), {
    username: meta.username,
    usernameLower: meta.username.toLowerCase(),
  });

  // 冻结快照（内容寻址；同一份 loadout 重跑 → 同一 hash，不产生垃圾）
  const snapshot = store.freezeSnapshot(loadout, store.versions, { warehouse });
  if (!snapshot || !snapshot.hash) throw new Error(`账号 ${meta.index + 1} 快照冻结失败`);
  const slotSpec = {
    slotId: archiveMod.slotIdOf(store.config || {}, 1),
    name: '测试阵容',
    snapshotHash: snapshot.hash,
    configHash: snapshot.configHash,
    versions: store.versions,
    warehouseVerified: true,
    activate: true,
  };
  const aiLibrary = [{ aiId, name: aiName, program: clone(program), status: 'ready' }];

  const existing = await store.loadArchive(meta.playerId);
  if (!existing) {
    await store.createAccount({
      playerId: meta.playerId,
      publicId: meta.publicId,
      nickname: meta.nickname,
      auth,
      at: Date.now(),
      tier: ACCOUNT_TIER,
      points: ACCOUNT_POINTS,
      slot: slotSpec,
      warehouse,
      aiLibrary,
    });
    log.info('store', 'store.write', `dev roster 建号 #${meta.index + 1}（${meta.skill.templateId}${meta.skill.exclusiveId ? '+' + meta.skill.exclusiveId : ''}）`, {
      op: 'devRoster.create', playerId: meta.playerId, skill: meta.skill.templateId, exclusiveId: meta.skill.exclusiveId,
    });
    return { created: true };
  }

  const active = archiveMod.activeSlot(existing);
  // 只比"装备四桶"（role/skill/rolePlugin/skillPlugin）：`package`/`aiNode` 是打对局/开箱自然涨出来的，
  //   不属于本脚本管理的装配内容，否则每次战斗掉包都会把幂等判定误判成"仓库被改动"。
  const gearOf = (wh) => {
    const b = (wh && wh.buckets) || {};
    return { role: b.role || [], skill: b.skill || [], rolePlugin: b.rolePlugin || [], skillPlugin: b.skillPlugin || [] };
  };
  const sameWarehouse = fingerprint(gearOf(existing.warehouse)) === fingerprint(gearOf(warehouse));
  const sameLoadout = !!(active && active.loadout) && fingerprint(active.loadout) === fingerprint(loadout);
  const aiItem = (existing.ai && Array.isArray(existing.ai.items) ? existing.ai.items : []).find((a) => a && a.aiId === aiId);
  const sameAi = !!aiItem && fingerprint(aiItem.program) === fingerprint(program) && archiveMod.aiStatusOf(aiItem) === 'ready';
  if (sameWarehouse && sameLoadout && sameAi) return { skipped: true };

  // ⚠️ 更新路径必须走 **journal**（`player.config.saved` / `ai.updated`）：store 的恢复流程会按 journal
  //   重放重建档案，若只在内存/档案上直改（updateArchive），一次恢复就把改动**回滚**成 journal 里的旧内容
  //   （实测：2026-11-15 一次恢复把 20 个账号的 AI 打回了最初的"右移 5 次"）。
  if (!sameWarehouse) {
    throw new Error(`账号 ${meta.index + 1} 仓库内容与期望不一致（本脚本只通过 journal 记录更新配置/AI；`
      + '仓库若被改动需要重建账号：删掉该档案后重跑 --seed）');
  }

  // ① AI 库（journal：ai.created / ai.updated）
  if (!sameAi) {
    const listing = await store.listAi(meta.playerId);
    const libAi = ((listing && listing.items) || []).find((a) => a && a.aiId === aiId);
    if (!libAi) {
      await store.createAi({ playerId: meta.playerId, name: aiName, program: clone(program), status: 'ready' });
    } else {
      await store.updateAi({ playerId: meta.playerId, aiId, name: aiName, program: clone(program), status: 'ready' });
    }
  }

  // ② 出战配置（journal：player.config.saved + 冻结快照；快照内容寻址，同内容天然去重）
  if (!sameLoadout) {
    const slotId = (active && active.slotId) || slotSpec.slotId;
    const saveArgs = {
      playerId: meta.playerId,
      loadout: clone(loadout),
      name: slotSpec.name,
      activate: false,
      versions: store.versions,
      warehouseVerified: true,
      warehouse,
    };
    if (active) await store.saveConfigSlot({ ...saveArgs, slotId });
    else await store.createConfigSlot({ ...saveArgs, activate: true });
  }

  log.info('store', 'store.write', `dev roster 更新装配 #${meta.index + 1}`, {
    op: 'devRoster.update', playerId: meta.playerId, sameWarehouse, sameLoadout, sameAi,
  });
  return { updated: true };
}

/**
 * 幂等落地整份阵容。store 必须是**已 open** 的适配器（与 server/index.js 同一进程时不会抢锁）。
 * @returns {{created:number, updated:number, skipped:number, accounts:Array}}
 */
async function ensure(options) {
  const o = options || {};
  const store = o.store;
  const log = o.logger || nullLogger;
  if (!store || typeof store.createAccount !== 'function' || typeof store.loadArchive !== 'function') {
    throw new TypeError('dev/roster.ensure 需要已装配的 store 适配器');
  }
  const entries = buildRoster();
  const stats = { created: 0, updated: 0, skipped: 0, accounts: [] };
  for (const entry of entries) {
    const v = validateEntry(entry);
    if (!v.ok) {
      throw new Error(`账号 ${entry.meta.index + 1} 校验未通过（${v.where}）：${JSON.stringify((v.errors || []).slice(0, 3))}`);
    }
    const res = await seedOne(store, entry, log);
    if (res.created) stats.created += 1;
    else if (res.updated) stats.updated += 1;
    else stats.skipped += 1;
    const token = ensureSession(store, entry.meta.playerId);
    stats.accounts.push(manifestAccountOf(entry, token));
  }
  if (typeof store.flushIndex === 'function') store.flushIndex();
  return stats;
}

function manifestAccountOf(entry, token) {
  return {
    index: entry.meta.index,
    username: entry.meta.username,
    nickname: entry.meta.nickname,
    playerId: entry.meta.playerId,
    publicId: entry.meta.publicId,
    token,
    roleTemplateId: entry.meta.roleTemplateId,
    roleQuality: entry.meta.roleQuality,
    skillQuality: entry.meta.skillQuality,
    skill: entry.meta.skill,
    rolePlugins: entry.meta.rolePlugins,
    exclusivePlugin: entry.meta.exclusivePlugin,
    rangeCells: entry.meta.rangeCells,
    aiCondition: entry.meta.aiCondition,
    aiId: entry.meta.aiId,
    aiName: entry.meta.aiName,
    aiProgramHash: astMod.programHash(entry.program),
  };
}

/* ================= 池子清理（--prune-others）：只留 20 个阵容账号 =================
 * 软移出：`archive.pool.inPool = false`（可逆，不删档案、不动 ban/积分/仓库/会话）。
 * 依据：quickmatch.candidatePool 逐个判定 `entry.inPool`（索引由 archive.pool.inPool 派生），
 *   故把非阵容账号置 inPool=false 后，它们**不会**再被抽到；阵中账号保持原状。
 * 判定"是不是阵容账号"：playerId 命中 roster 的确定性 playerId，或 auth.username 命中 devrosterNN
 *   （后者兜住"档案是手动建过/playerId 变过"的极端情况）。
 */
async function pruneOthers(options) {
  const o = options || {};
  const store = o.store;
  const apply = o.apply === true;
  const log = o.logger || nullLogger;
  if (!store || typeof store.updateArchive !== 'function') {
    throw new TypeError('dev/roster.pruneOthers 需要已装配的 store 适配器');
  }
  const entries = buildRoster();
  const rosterIds = new Set(entries.map((e) => e.meta.playerId));
  const rosterNames = new Set(entries.map((e) => e.meta.username));
  const ids = store.index.playerIds();
  const stats = { total: ids.length, kept: 0, pruned: 0, already: 0, missing: 0, targets: [] };
  for (const playerId of ids) {
    const archive = await store.loadArchive(playerId);
    if (!archive) { stats.missing += 1; continue; }
    const username = archive.auth && typeof archive.auth.username === 'string' ? archive.auth.username : null;
    if (rosterIds.has(playerId) || (username !== null && rosterNames.has(username))) {
      stats.kept += 1;
      continue;
    }
    const inPool = !!(archive.pool && archive.pool.inPool);
    if (!inPool) { stats.already += 1; continue; }
    stats.targets.push({
      playerId, username, nickname: archive.nickname,
      tier: archive.progress ? archive.progress.tier : null,
      points: archive.rating ? archive.rating.points : null,
    });
    if (!apply) continue;
    // 走 journal（`player.pool.changed`）而不是直接改档案：store 恢复重放时才不会把 inPool 改回来
    if (typeof store.setPool === 'function') await store.setPool({ playerId, inPool: false });
    else {
      await store.updateArchive(playerId, (a) => {
        a.pool = a.pool && typeof a.pool === 'object' ? a.pool : {};
        a.pool.inPool = false;
        return a;
      });
    }
    stats.pruned += 1;
  }
  if (apply && stats.pruned > 0 && typeof store.flushIndex === 'function') store.flushIndex();
  log.info('store', 'store.write', apply
    ? `dev roster 池子清理（移出 ${stats.pruned} 个，保留 ${stats.kept} 个）`
    : `dev roster 池子清理预览（将移出 ${stats.targets.length} 个，保留 ${stats.kept} 个）`, {
    op: 'devRoster.pruneOthers', apply, ...stats, targets: stats.targets.map((t) => t.username || t.playerId),
  });
  return stats;
}

function printPrune(stats, apply) {
  console.log('');
  console.log(`池子清理${apply ? '' : '（预览，未落盘）'}：档案总数 ${stats.total} / 保留 ${stats.kept} / `
    + `${apply ? '已移出' : '将移出'} ${apply ? stats.pruned : stats.targets.length} / 已在池外跳过 ${stats.already}`
    + (stats.missing ? ` / 读不到档案 ${stats.missing}` : ''));
  if (stats.targets.length === 0) {
    console.log('  没有需要移出的账号（池子里只剩阵容账号）。');
    return;
  }
  console.log(`  ${apply ? '已' : '将'}移出（inPool=false，档案保留、可逆）：`);
  for (const t of stats.targets.slice(0, 200)) {
    console.log(`    ${String(t.username || '(无名)').padEnd(18)} ${t.playerId}  ${t.tier || '-'}  ${t.points === null ? '-' : t.points}  昵称=${t.nickname || '-'}`);
  }
  if (stats.targets.length > 200) console.log(`    …其余 ${stats.targets.length - 200} 个省略`);
  if (!apply) console.log('  这是预览；加 --apply 执行。');
}

/* ================= 清单文件（token 是明文，只落在 dev 数据目录里） ================= */

function manifestPathOf(dataDir) {
  return path.join(dataDir, MANIFEST_NAME);
}

function writeManifest(dataDir, accounts) {
  const body = {
    version: 1,
    generatedAt: Date.now(),
    size: accounts.length,
    password: ROSTER_PASSWORD,
    accounts,
  };
  require('node:fs').writeFileSync(manifestPathOf(dataDir), JSON.stringify(body, null, 2), 'utf8');
  return manifestPathOf(dataDir);
}

function readManifest(dataDir) {
  const file = manifestPathOf(dataDir);
  try {
    const body = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    if (!body || !Array.isArray(body.accounts) || body.accounts.length === 0) return null;
    return body;
  } catch (err) {
    return null;
  }
}

/* ================= HTTP：校验视图 + 覆盖统计 ================= */

async function httpJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body = null;
  try { body = text === '' ? null : JSON.parse(text); } catch (err) { body = { raw: text }; }
  return { status: res.status, body };
}

async function apiGet(base, pathName, token) {
  return httpJson(`${base}${pathName}`, { headers: { authorization: `Bearer ${token}` } });
}

async function apiPost(base, pathName, payload, token) {
  return httpJson(`${base}${pathName}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(payload === undefined ? {} : payload),
  });
}

function payloadOf(res) {
  const b = res && res.body;
  if (!b) return null;
  if (b.ok === true && b.data !== undefined) return b.data;
  return null;
}

// 单个账号的写入结果（技能/专属/角色插件/AI）——从 /me/configs + /me/warehouse + /me/ai 读出来
async function inspectAccountHttp(base, account) {
  const [cfgRes, whRes, aiRes] = await Promise.all([
    apiGet(base, '/api/v1/me/configs', account.token),
    apiGet(base, '/api/v1/me/warehouse', account.token),
    apiGet(base, '/api/v1/me/ai', account.token),
  ]);
  const cfg = payloadOf(cfgRes);
  const whView = payloadOf(whRes);
  const aiView = payloadOf(aiRes);
  if (!cfg || !whView || !aiView) {
    return { ok: false, error: { configs: cfgRes.status, warehouse: whRes.status, ai: aiRes.status } };
  }
  const slots = cfg.slots || [];
  const active = slots.find((s) => s.slotId === cfg.activeSlotId) || slots[0] || null;
  const loadout = active && active.loadout ? active.loadout : null;
  if (!loadout) return { ok: false, error: { configs: 'no_active_slot' } };
  const items = [];
  // /me/warehouse 的 data 就是仓库视图（{buckets,usage,caps,counts}）；兼容被包一层 warehouse 的形状
  const whRoot = whView.warehouse && whView.warehouse.buckets ? whView.warehouse : whView;
  const buckets = (whRoot && whRoot.buckets) || {};
  for (const list of Object.values(buckets)) for (const it of Array.isArray(list) ? list : []) items.push(it);
  const byUid = new Map(items.map((it) => [it.uid, it]));

  const skillItem = loadout.skills && loadout.skills[0] ? loadout.skills[0] : null;
  const exUid = skillItem && Array.isArray(skillItem.slots)
    ? (skillItem.slots.find((s) => s && s.pluginUid) || {}).pluginUid || null : null;
  const exItem = exUid ? byUid.get(exUid) || null : null;
  const rolePlugins = [];
  for (const s of (loadout.role && Array.isArray(loadout.role.slots) ? loadout.role.slots : [])) {
    if (!s || !s.pluginUid) continue;
    const p = byUid.get(s.pluginUid);
    rolePlugins.push({ uid: s.pluginUid, id: p ? p.id : null, pointCost: p ? p.pointCost : null, affix: p ? (p.affixes || []).map((a) => a.id) : [] });
  }
  const ais = aiView.items || [];
  const ai = ais.find((a) => a.aiId === loadout.aiId) || ais[0] || null;
  const loadoutAiHash = loadout.ai ? astMod.programHash(loadout.ai) : null;
  const libAiHash = ai && ai.program ? astMod.programHash(ai.program) : null;
  // AI 条件值 = 程序里 cmp 右侧字面量（射程格数）；与清单里该账号的射程逐值核对
  const loadoutCond = loadout.ai ? aiThresholdOf(loadout.ai) : null;
  const libCond = ai && ai.program ? aiThresholdOf(ai.program) : null;
  const expectedCond = Number.isInteger(account.aiCondition) ? account.aiCondition : account.rangeCells;

  return {
    ok: true,
    activeSlotId: cfg.activeSlotId,
    verified: active && active.snapshot ? !!active.snapshot.verifiedAgainstWarehouse : false,
    unverifiedLoadout: !!cfg.unverifiedLoadout,
    skill: {
      templateId: skillItem ? skillItem.templateId : null,
      quality: skillItem ? skillItem.quality : null,
      exclusiveId: exItem ? exItem.id : null,
      exclusiveTier: exItem ? exItem.tier : null,
      expectedSkill: account.skill.templateId,
      expectedExclusive: account.skill.exclusiveId,
    },
    rolePlugins,
    ai: {
      aiId: ai ? ai.aiId : null,
      name: ai ? ai.name : null,
      status: ai ? ai.status : null,
      referenced: loadout.aiId === (ai ? ai.aiId : null),
      programMatch: loadoutAiHash !== null && loadoutAiHash === libAiHash,
      hash: libAiHash,
      expectedHash: account.aiProgramHash,
      condition: loadoutCond,
      libraryCondition: libCond,
      expectedCondition: expectedCond === null || expectedCond === undefined ? null : expectedCond,
      conditionMatch: loadoutCond !== null && loadoutCond === expectedCond && libCond === expectedCond,
    },
  };
}

// 从响应帧里提取"本场真正放出来的技能" → [{animKey, exclusiveId, sid, side}]
function skillsOfFrame(frame) {
  const out = [];
  const diff = frame && frame.diff ? frame.diff : null;
  const players = diff && diff.players ? diff.players : null;
  if (!players) return out;
  for (const side of ['p1', 'p2']) {
    const action = players[side] && players[side].action ? players[side].action : null;
    if (!action) continue;
    if (action.kind !== 'cast' && action.kind !== 'displacement') continue;
    out.push({
      side,
      kind: action.kind,
      sid: action.sid === undefined ? null : action.sid,
      animKey: action.animKey === undefined ? null : action.animKey,
      exclusiveId: action.exclusiveId === undefined ? null : action.exclusiveId,
    });
  }
  return out;
}

async function runCoverage(options) {
  const o = options || {};
  const base = o.base;
  const manifest = o.manifest;
  const rounds = Number.isInteger(o.rounds) && o.rounds > 0 ? o.rounds : ROSTER_SIZE;
  const seedBase = Number.isInteger(o.seedBase) ? o.seedBase : 1;
  const accounts = manifest.accounts;
  const rosterPublicIds = new Set(accounts.map((a) => a.publicId));
  const tally = new Map();       // 技能键（exclusiveId || animKey）→ 累计命中帧数
  const bySkillId = new Map();   // 技能键 → { animKeys:Set, exclusiveIds:Set }
  const firstCast = new Map();   // 技能键 → [{tick, gap, side, byRoster, battle}]（每场每键一条）
  const rows = [];
  let failed = 0;
  for (let round = 0; round < rounds; round += 1) {
    const account = accounts[round % accounts.length];
    const res = await apiPost(base, '/api/v1/quick/run', { seed: (seedBase + round) % 2000000000 + 1 }, account.token);
    const data = payloadOf(res);
    if (!data) {
      failed += 1;
      rows.push({ round, self: account.username, status: res.status, error: res.body && (res.body.code || res.body.message) });
      continue;
    }
    // 对手若不是阵容账号（旧测试账号/别人的档案），它的 AI 不归本脚本管 → 越界判定要排除它的 cast
    const opponentPublicId = data.opponent ? data.opponent.publicId : null;
    const opponentIsRoster = opponentPublicId !== null && rosterPublicIds.has(opponentPublicId);
    const frames = Array.isArray(data.frames) ? data.frames : [];
    const seen = new Set();
    const firstOf = new Map();     // 本场：技能键 → {tick, gap, side, byRoster}
    let dmgToP1 = 0;
    let dmgToP2 = 0;
    for (const frame of frames) {
      const tick = Number.isInteger(frame.tick) ? frame.tick : null;
      const players = frame.diff && frame.diff.players ? frame.diff.players : {};
      // 决策时刻的格差：取本 tick 的 fromX（= AI 做决定时看到的站位），两侧都用绝对值 → 与镜像无关
      const fromX1 = players.p1 && typeof players.p1.fromX === 'number' ? players.p1.fromX : null;
      const fromX2 = players.p2 && typeof players.p2.fromX === 'number' ? players.p2.fromX : null;
      const gap = fromX1 === null || fromX2 === null
        ? null : Math.abs(fieldMod.cellOf(fromX2) - fieldMod.cellOf(fromX1));
      for (const dmg of (frame.diff && Array.isArray(frame.diff.damages) ? frame.diff.damages : [])) {
        if (dmg.kind === 'overtime' || !(dmg.amount > 0)) continue;
        if (dmg.target === 'p1') dmgToP1 += dmg.amount;
        else if (dmg.target === 'p2') dmgToP2 += dmg.amount;
      }
      for (const hit of skillsOfFrame(frame)) {
        const key = hit.exclusiveId || hit.animKey || hit.sid;
        if (!key) continue;
        // 该 cast 是否由"阵容账号（AI 由本脚本生成）"打出：p1 恒为阵容账号；p2 要看对手是不是阵容账号
        const byRoster = hit.side === 'p1' ? true : opponentIsRoster;
        tally.set(key, (tally.get(key) || 0) + 1);
        if (!seen.has(key)) seen.add(key);
        if (tick !== null && !firstOf.has(key)) {
          firstOf.set(key, { tick, gap, side: hit.side, byRoster });
        }
        const rec = bySkillId.get(key) || { animKeys: new Set(), exclusiveIds: new Set() };
        if (hit.animKey) rec.animKeys.add(hit.animKey);
        if (hit.exclusiveId) rec.exclusiveIds.add(hit.exclusiveId);
        bySkillId.set(key, rec);
      }
    }
    for (const [key, info] of firstOf) {
      const list = firstCast.get(key) || [];
      list.push({
        ...info,
        battle: `${account.username}(${account.skill.exclusiveId || account.skill.templateId})`,
        opponent: opponentPublicId,
        opponentIsRoster,
      });
      firstCast.set(key, list);
    }
    rows.push({
      round,
      self: account.username,
      selfSkill: account.skill.exclusiveId || account.skill.templateId,
      selfRange: account.rangeCells,
      opponent: opponentPublicId,
      opponentNickname: data.opponent ? data.opponent.nickname : null,
      opponentIsRoster,
      winner: data.winner,
      ticks: data.ticks,
      skills: [...seen],
      firstCast: Object.fromEntries([...firstOf].map(([k, v]) => [k, v])),
      dmgToP1,
      dmgToP2,
    });
  }
  return { rounds, failed, tally, bySkillId, firstCast, rows, accounts, rosterPublicIds };
}

// 期望的 20 个技能键：专属 → 插件 id；基础 → 模板 animKey；每项带该技能的射程（格）用于硬验收
function expectedSkillKeys() {
  const out = [];
  for (const id of BASE_SKILLS) {
    const t = SKILL_TEMPLATE_BY_ID.get(id);
    out.push({
      key: t.animKey || id, label: `${id}（基础）`, kind: 'base', id,
      range: skillRangeCellsOf({ templateId: id, exclusiveId: null }),
    });
  }
  for (const id of EXCLUSIVES) {
    const spec = skillSpecOf(BASE_SKILLS.length + EXCLUSIVES.indexOf(id)); // 复用同一派生：类型 → 模板
    out.push({ key: id, label: `${id}（专属）`, kind: 'exclusive', id, range: skillRangeCellsOf(spec) });
  }
  return out;
}

function printCoverage(result) {
  const expected = expectedSkillKeys();
  const lines = [];
  lines.push('');
  lines.push(`覆盖统计（${result.rounds} 场 quick/run；失败 ${result.failed} 场）`);
  lines.push('  #  技能                          射程  命中次数  首cast 平均tick  阵容账号 首cast 格差(min/avg/max)  越界');
  lines.push('  ----------------------------------------------------------------------------------------------------------');
  let covered = 0;
  const avgTicks = [];
  const violations = [];
  const foreignOver = [];
  expected.forEach((e, i) => {
    const hits = result.tally.get(e.key) || 0;
    if (hits > 0) covered += 1;
    const rec = result.bySkillId.get(e.key);
    const anim = rec ? [...rec.animKeys].join(',') : '';
    const entries = (result.firstCast && result.firstCast.get(e.key)) || [];
    // 只有"阵容账号（AI 由本脚本生成）"打出的 cast 才归本脚本负责；对手是旧测试账号时不纳入硬验收
    const mine = entries.filter((x) => x.byRoster);
    const foreign = entries.filter((x) => !x.byRoster);
    const ticks = mine.map((x) => x.tick);
    const gaps = mine.map((x) => x.gap).filter((g) => typeof g === 'number');
    const avg = ticks.length === 0 ? null : Math.round((ticks.reduce((s, v) => s + v, 0) / ticks.length) * 10) / 10;
    if (avg !== null) avgTicks.push({ label: e.label, avg, min: Math.min(...ticks), max: Math.max(...ticks), battles: ticks.length });
    const gapText = gaps.length === 0 ? '   -   '
      : `${Math.min(...gaps)}/${(gaps.reduce((s, v) => s + v, 0) / gaps.length).toFixed(1)}/${Math.max(...gaps)}`;
    const over = mine.filter((x) => typeof x.gap === 'number' && x.gap > e.range);
    if (over.length > 0) {
      violations.push({ skill: e.label, range: e.range, over: over.map((x) => `${x.battle}@t${x.tick}(${x.gap}格)`) });
    }
    const overForeign = foreign.filter((x) => typeof x.gap === 'number' && x.gap > e.range);
    if (overForeign.length > 0) {
      foreignOver.push({ skill: e.label, range: e.range, over: overForeign.map((x) => `对手${x.opponent}@t${x.tick}(${x.gap}格)`) });
    }
    lines.push(`  ${String(i + 1).padStart(2, ' ')} ${e.label.padEnd(28)} ${String(e.range).padStart(3, ' ')} ${String(hits).padStart(7, ' ')}`
      + ` ${(avg === null ? '  -  ' : `${avg.toFixed(1)}`).padStart(9, ' ')}（${String(mine.length).padStart(2, ' ')} 场）`
      + `  ${gapText.padEnd(18)} ${over.length === 0 ? '✓' : `✗${over.length}`}   ${anim}`);
  });
  const missing = expected.filter((e) => !(result.tally.get(e.key) > 0)).map((e) => e.label);
  // "阵容自打覆盖"：该技能是否被它**自己的阵容账号**（而不是对手）真正放出来过
  const rookies = expected.filter((e) => {
    const entries = (result.firstCast && result.firstCast.get(e.key)) || [];
    return entries.some((x) => x.byRoster);
  });
  const selfMissing = expected.filter((e) => !rookies.includes(e)).map((e) => e.label);
  lines.push('  ----------------------------------------------------------------------------------------------------------');
  lines.push(`  覆盖 ${covered}/${expected.length}${missing.length ? `；缺：${missing.join('、')}` : '；全部 20 个技能至少命中一次'}`);
  lines.push(`  阵容自打覆盖 ${rookies.length}/${expected.length}${selfMissing.length ? `；未由本账号放出：${selfMissing.join('、')}（提高 --rounds 再跑）` : '；每个技能都由自己的阵容账号放出过'}`);
  // 硬验收：首次 cast 时的格差必须 ≤ 该技能射程（近战类尤其）
  if (violations.length === 0) {
    lines.push('  射程验收（阵容账号）✓ 全部技能首次 cast 的格差都 ≤ 自身射程（无"射程外空放"）');
  } else {
    lines.push(`  射程验收（阵容账号）✗ ${violations.length} 个技能在射程外开火：`);
    for (const v of violations) lines.push(`    · ${v.skill} 射程 ${v.range} → ${v.over.join(', ')}`);
  }
  if (foreignOver.length > 0) {
    const total = foreignOver.reduce((s, v) => s + v.over.length, 0);
    lines.push(`  参考：非阵容账号（自带 AI，不由本脚本生成）越界开火 ${total} 次 —— 例如：`);
    for (const v of foreignOver.slice(0, 4)) lines.push(`    · ${v.skill} 射程 ${v.range} → ${v.over.join(', ')}`);
  }
  // 池子干净度：每场对手是否都来自阵容（--prune-others 之后应当 100%）
  const okRows = result.rows.filter((r) => !r.error);
  const rosterOpp = okRows.filter((r) => r.opponentIsRoster).length;
  const outsiders = okRows.filter((r) => !r.opponentIsRoster)
    .map((r) => `${r.self}→${r.opponentNickname || r.opponent}`);
  lines.push(rosterOpp === okRows.length
    ? `  对手来源：${rosterOpp}/${okRows.length} 场对手都是阵容账号（池子干净）`
    : `  对手来源：${rosterOpp}/${okRows.length} 场是阵容账号；非阵容对手：${[...new Set(outsiders)].slice(0, 8).join('、')}`);
  // 伤害：确认双方都真的打到了（0 伤害 = 空放/未命中）
  const withDmg = result.rows.filter((r) => !r.error && (r.dmgToP1 > 0 || r.dmgToP2 > 0)).length;
  const bothDmg = result.rows.filter((r) => !r.error && r.dmgToP1 > 0 && r.dmgToP2 > 0).length;
  lines.push(`  伤害验收：${withDmg}/${result.rows.length} 场有实伤，其中 ${bothDmg} 场双方都掉血`);
  const extras = [...result.tally.keys()].filter((k) => !expected.some((e) => e.key === k));
  if (extras.length > 0) lines.push(`  其它键（非期望集合）：${extras.map((k) => `${k}×${result.tally.get(k)}`).join('、')}`);
  console.log(lines.join('\n'));
  return { covered, total: expected.length, missing, avgTicks, violations, foreignOver, selfCovered: rookies.length, selfMissing };
}

function printVerify(rows) {
  console.log('');
  console.log('账号  技能模板(+专属)              射程/条件   角色插件（点数/词条）                          AI');
  console.log('---------------------------------------------------------------------------------------------------------------------');
  let bad = 0;
  for (const row of rows) {
    const a = row.account;
    if (!row.inspect || !row.inspect.ok) {
      bad += 1;
      console.log(`${a.username}  ✗ 读取失败 ${JSON.stringify(row.inspect && row.inspect.error)}`);
      continue;
    }
    const ins = row.inspect;
    const skillText = `${ins.skill.templateId || '?'}${ins.skill.exclusiveId ? '+' + ins.skill.exclusiveId : ''}`;
    const pluginText = ins.rolePlugins.map((p) => `${p.id}(${p.pointCost}:${(p.affix || []).join('/')})`).join(' ');
    const aiOk = ins.ai.status === 'ready' && ins.ai.referenced && ins.ai.programMatch
      && ins.ai.hash === a.aiProgramHash && ins.ai.conditionMatch;
    if (!aiOk) bad += 1;
    const okSkill = ins.skill.templateId === a.skill.templateId && ins.skill.exclusiveId === (a.skill.exclusiveId || null);
    if (!okSkill) bad += 1;
    // 射程/条件：物理射程（期望） / AI 程序里的 cmp 条件值 / AI 库内程序的条件值
    const rangeText = `${ins.ai.expectedCondition}/${ins.ai.condition}/${ins.ai.libraryCondition}`;
    console.log(`${a.username}  ${(okSkill ? '✓' : '✗')} ${skillText.padEnd(28)} ${(ins.ai.conditionMatch ? '✓' : '✗')} ${rangeText.padEnd(10)} ${pluginText.slice(0, 46).padEnd(48)} ${aiOk ? '✓ ready' : '✗'} ref=${ins.ai.referenced ? 'Y' : 'N'}`);
  }
  console.log('---------------------------------------------------------------------------------------------------------------------');
  console.log('注：射程/条件 列 = 期望射程 / 出战配置 AI 条件值 / AI 库内程序条件值（三者一致才算 ✓）');
  console.log(`校验完成：${rows.length} 个账号，异常 ${bad} 处`);
  return bad;
}

/* ================= CLI ================= */

function parseArgs(argv) {
  const opts = {
    seed: false, verify: false, rounds: null, pruneOthers: false, apply: false,
    base: 'http://127.0.0.1:3000', dataDir: null, seedBase: 1,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--seed') opts.seed = true;
    else if (a === '--verify') opts.verify = true;
    else if (a === '--prune-others') opts.pruneOthers = true;
    else if (a === '--apply') opts.apply = true;
    else if (a === '--rounds') { opts.rounds = parseInt(args[++i], 10); }
    else if (a.startsWith('--rounds=')) opts.rounds = parseInt(a.slice('--rounds='.length), 10);
    else if (a === '--base') opts.base = args[++i];
    else if (a.startsWith('--base=')) opts.base = a.slice('--base='.length);
    else if (a === '--data-dir') opts.dataDir = args[++i];
    else if (a.startsWith('--data-dir=')) opts.dataDir = a.slice('--data-dir='.length);
    else if (a === '--seed-base') opts.seedBase = parseInt(args[++i], 10);
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

function dataDirOf(opts) {
  return storeMod.resolveDataDir(opts.dataDir || undefined, process.env);
}

async function openStoreForSeed(dataDir) {
  try {
    return await storeMod.openStore({ dataDir, env: process.env, logger: nullLogger });
  } catch (err) {
    if (err && err.code === 'store_locked') {
      const hint = '运行时目录被正在运行的服务占用（单进程锁）→ 先停掉 `node server/index.js`，'
        + '或改用 `DL_DEV_ROSTER=1 node server/index.js` 让服务启动时自己落地阵容。';
      const e = new Error(`store_locked: ${hint}`);
      e.code = 'store_locked';
      throw e;
    }
    throw err;
  }
}

async function cliAction(options) {
  const opts = options || parseArgs(process.argv);
  if (opts.help) {
    console.log('用法: node server/dev/roster.js [--seed] [--verify] [--prune-others [--apply]] [--rounds N] [--base URL] [--data-dir DIR]');
    console.log('  --seed                    建/更新 20 个阵容账号（幂等）');
    console.log('  --verify                  逐账号打印 技能/专属/角色插件/射程/条件/AI（HTTP）');
    console.log('  --prune-others            预览：把非阵容账号移出匹配池（inPool=false，软移出）');
    console.log('  --prune-others --apply    执行上面的移出');
    console.log('  --rounds N                用 20 个账号轮流跑 quick/run，打印覆盖率/首cast tick/格差/伤害');
    return 0;
  }
  const dataDir = dataDirOf(opts);
  const wantSeed = opts.seed || (!opts.verify && !opts.pruneOthers && (opts.rounds === null || opts.rounds === undefined));
  let exitCode = 0;

  if (wantSeed) {
    const store = await openStoreForSeed(dataDir);
    try {
      const res = await ensure({ store, logger: nullLogger });
      // 会话记录与档案都已落盘；清单供 --verify/--rounds 复用
      const accounts = res.accounts;
      const manifestFile = writeManifest(dataDir, accounts);
      console.log(`[roster] 新建 ${res.created} / 更新 ${res.updated} / 跳过 ${res.skipped}（共 ${accounts.length} 个账号）`);
      console.log(`[roster] dataDir = ${dataDir}`);
      console.log(`[roster] 清单 = ${manifestFile}（含明文 token，仅 dev）`);
      console.log('[roster] 账号表：');
      for (const a of accounts) {
        console.log(`  ${a.username}  ${a.skill.templateId}${a.skill.exclusiveId ? '+' + a.skill.exclusiveId : ''}`
          + `  射程 ${a.rangeCells}  角色 ${a.roleTemplateId}/${a.roleQuality}  插件 ${a.rolePlugins.length} 个  AI ${a.aiId}`);
      }
    } finally {
      if (typeof store.close === 'function') await store.close();
    }
  }

  if (opts.pruneOthers) {
    const store = await openStoreForSeed(dataDir);
    try {
      const stats = await pruneOthers({ store, apply: opts.apply === true, logger: nullLogger });
      printPrune(stats, opts.apply === true);
    } finally {
      if (typeof store.close === 'function') await store.close();
    }
  }

  if (opts.verify) {
    const manifest = readManifest(dataDir);
    if (!manifest) {
      console.error(`[roster] 没有清单 ${manifestPathOf(dataDir)}：先跑 --seed（或在服务启动时 DL_DEV_ROSTER=1）`);
      return 1;
    }
    const rows = [];
    for (const account of manifest.accounts) {
      /* eslint-disable no-await-in-loop */
      const inspect = await inspectAccountHttp(opts.base, account);
      rows.push({ account, inspect });
    }
    const bad = printVerify(rows);
    if (bad > 0) exitCode = 1;
  }

  if (opts.rounds !== null && opts.rounds !== undefined) {
    const manifest = readManifest(dataDir);
    if (!manifest) {
      console.error(`[roster] 没有清单 ${manifestPathOf(dataDir)}：先跑 --seed（或在服务启动时 DL_DEV_ROSTER=1）`);
      return 1;
    }
    const result = await runCoverage({ base: opts.base, manifest, rounds: opts.rounds, seedBase: opts.seedBase });
    const cov = printCoverage(result);
    console.log(`[roster] 每场明细（前 ${Math.min(result.rows.length, 40)} 场）：`);
    for (const row of result.rows.slice(0, 40)) {
      if (row.error) console.log(`  #${row.round + 1} ${row.self} ✗ ${row.status} ${row.error}`);
      else {
        const first = Object.entries(row.firstCast || {})
          .map(([k, v]) => `${k}@t${v.tick}(格差${v.gap === null ? '?' : v.gap})`).join(' ');
        console.log(`  #${row.round + 1} ${row.self}[${row.selfSkill}/射程${row.selfRange}] vs ${row.opponentNickname || row.opponent}`
          + ` (${row.ticks} ticks) 首次cast=${first || '-'} 伤害${row.dmgToP2}→p2 / ${row.dmgToP1}→p1`);
      }
    }
    if (cov.covered < cov.total) exitCode = 2;
    // 硬验收：任何技能在"格差 > 自身射程"时开火 → 视为没修好
    if (cov.violations.length > 0) exitCode = 3;
  }
  return exitCode;
}

if (require.main === module) {
  cliAction(parseArgs(process.argv)).then((code) => {
    if (code) process.exitCode = code;
  }).catch((err) => {
    console.error(`[roster] 失败：${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}

module.exports = {
  ROSTER_SIZE,
  ROSTER_PASSWORD,
  BASE_SKILLS,
  EXCLUSIVES,
  AFFIX_CLASSES,
  buildAiProgram,
  aiThresholdOf,
  skillRangeCellsOf,
  normalizeRangeToCells,
  DISPLACEMENT_RANGE_CELLS,
  buildRoster,
  buildRosterEntry,
  seedOne,
  expectedSkillKeys,
  runCoverage,
  skillsOfFrame,
  inspectAccountHttp,
  pruneOthers,
  printPrune,
  ensure,
  manifestPathOf,
  readManifest,
  writeManifest,
};
