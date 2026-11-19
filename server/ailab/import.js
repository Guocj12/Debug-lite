'use strict';
/* server/ailab/import.js —— **导入（服务器侧）**：把一个 AI 账号 bundle 落到正式档案
 *
 * 与 export.js 的分工（2026-11-19 用户口径："不是一次性脚本，将来会有大量 AI 账号导入正式服"）：
 *   export.js（本地/训练机）  = 纯计算，产出与目标机器无关的 bundle，**不碰 store、不联网**；
 *   import.js（正式服）        = 只做落库，**只走已日志化的 store API**，因此重启后不会被 recovery 回滚
 *                                （历史教训：直改 runtime/players/*.json 会被一次恢复覆盖，见 dev/roster.js 注释）。
 *
 * 落库路径（每一步都有 journal 记录，可重放、可审计）：
 *   物品     store.grantBox               → box.opened
 *   装配     store.applyWarehouseChange   → warehouse.assemble（逐槽一条）
 *   AI 程序  store.createAi / updateAi    → ai.created / ai.updated
 *   出战配置 store.saveConfigSlot         → player.config.saved + 冻结快照
 *   池子     store.setPool                → player.pool.changed（--pool / --no-pool 显式指定才写）
 *   新号     store.createAccount           → account.created（仅 --create-if-missing）
 *
 * 幂等（同一 bundle 重复导入 = 零新增）：
 *   · 物品按 uid 去重（已存在的不再发放，grantBox 一次都不调）；
 *   · 装配按"槽里已经就是这个插件"跳过；
 *   · AI 按 program 内容 hash 比较 → created / updated / skipped；
 *   · 配置按 loadout 内容 hash 比较 → created / saved / skipped。
 *
 * 合法性的唯一裁决者仍是 core/items（装配）+ loadout.js（配置）+ ai/ast.js 严格口径（程序）：
 *   · 每个槽在写之前都用 items.assemble 在**档案真值的克隆**上复核；不合法就跳过并记录原因，
 *     **绝不写一条非法装配**；
 *   · 程序在导入前重跑严格校验（unknown_action / 未知节点 / 未知字段 / 缺根循环一律拒绝，退出码非 0）；
 *   · 配置用**档案真值重拼的 loadout**（不是 bundle 里那份抄件）再校验一遍，不合法就不写。
 *
 * 用法：
 *   node server/ailab/import.js --bundle out/ailab3.bundle.json --dry-run
 *   node server/ailab/import.js --bundle out/ailab3.bundle.json
 *   node server/ailab/import.js --dir out/ --create-if-missing --dry-run
 *   node server/ailab/import.js --dir out/ --json
 *
 * 单进程锁：store 是单进程锁的。服务在跑时本命令会以 store_locked 退出（exit 1）——
 *   先停 `node server/index.js`，导入完成后重启（journal 是权威，重启不会回滚）。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const storeMod = require('../store/index.js');
const archiveMod = require('../store/archive.js');
const canonical = require('../store/canonical.js');
const itemsMod = require('../core/items.js');
const loadoutMod = require('../loadout.js');
const astMod = require('../ai/ast.js');
const authMod = require('../auth.js');
const { nullLogger } = require('../../shared/log.js');

const BUNDLE_VERSION = 1;
const BUNDLE_KIND = 'debug-lite/ailab-account-bundle';
const TIER = 'mythic';
const DEFAULT_SLOT = 'slot1';
const DEFAULT_PASSWORD = 'AilabPass123';
const GRANT_SEED = 20261119;
const REPORT_DIR_DEFAULT = path.join('F:', path.sep, 'Game', 'dny', '_review', 'ailab');

/* ================= 小工具 ================= */

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function parseArgs(argv) {
  const opts = {
    bundle: null, dir: null, createIfMissing: false, dryRun: false, json: false,
    dataDir: null, slot: null, reportDir: REPORT_DIR_DEFAULT, password: DEFAULT_PASSWORD,
    pool: null, help: false, quiet: false,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--bundle' || a === '-b') opts.bundle = args[++i];
    else if (a.startsWith('--bundle=')) opts.bundle = a.slice('--bundle='.length);
    else if (a === '--dir' || a === '-d') opts.dir = args[++i];
    else if (a.startsWith('--dir=')) opts.dir = a.slice('--dir='.length);
    else if (a === '--create-if-missing') opts.createIfMissing = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--data-dir') opts.dataDir = args[++i];
    else if (a.startsWith('--data-dir=')) opts.dataDir = a.slice('--data-dir='.length);
    else if (a === '--slot') opts.slot = args[++i];
    else if (a.startsWith('--slot=')) opts.slot = a.slice('--slot='.length);
    else if (a === '--report-dir') opts.reportDir = args[++i];
    else if (a.startsWith('--report-dir=')) opts.reportDir = a.slice('--report-dir='.length);
    else if (a === '--password') opts.password = args[++i];
    else if (a.startsWith('--password=')) opts.password = a.slice('--password='.length);
    else if (a === '--pool') opts.pool = true;
    else if (a === '--no-pool') opts.pool = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`未知参数 ${a}`);
  }
  return opts;
}

function usage() {
  console.log('用法: node server/ailab/import.js --bundle <bundle.json> [--create-if-missing] [--dry-run] [--json]');
  console.log('      node server/ailab/import.js --dir <bundles/>  [--create-if-missing] [--dry-run] [--json]');
  console.log('');
  console.log('  --bundle FILE       要导入的 bundle（export.js 产出）');
  console.log('  --dir DIR           批量：导入目录下所有 *.bundle.json（逐个报结果）');
  console.log('  --create-if-missing 目标账号不存在时建号（publicId/playerId 来自 bundle；缺省按 username 派生）');
  console.log('  --dry-run           只校验并打印"将要做什么"，不写存储');
  console.log('  --json              以 JSON 输出结果（脚本消费）');
  console.log('  --slot SLOT         写哪个配置槽（默认取 bundle 里的 slotId，再缺省 slot1）');
  console.log('  --pool / --no-pool  显式把该账号放进/移出匹配池（默认不动池子）');
  console.log('  --data-dir DIR      运行时数据目录（默认 DL_DATA_DIR 或 <repo>/runtime）');
  console.log('  --report-dir DIR    报告输出目录（默认 F:\\Game\\dny\\_review\\ailab）');
  console.log('  --password PW       建号时用的密码（默认 AilabPass123）');
  console.log('');
  console.log('幂等：重复导入同一 bundle 不会重复发物品 / 重复建档 / 弄坏配置。');
  console.log('存储是单进程锁：服务在跑时会以 store_locked 退出 —— 先停 node server/index.js，导完再起。');
}

function findWarehouse(warehouse, uid) {
  const buckets = (warehouse && warehouse.buckets) || {};
  for (const key of Object.keys(buckets)) {
    const list = buckets[key];
    if (!Array.isArray(list)) continue;
    const it = list.find((x) => x && x.uid === uid);
    if (it) return it;
  }
  return null;
}

function warehouseOf(archive) {
  return (archive && archive.warehouse) || null;
}

function slotOfArchive(archive, slotId) {
  const slots = (archive && archive.configs && Array.isArray(archive.configs.slots)) ? archive.configs.slots : [];
  return slots.find((s) => s && s.slotId === slotId) || null;
}

function activeSlotIdOf(archive) {
  return (archive && archive.configs && archive.configs.activeSlotId) || null;
}

/* ================= bundle 读取与静态校验 ================= */

function readBundle(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`bundle 不存在: ${abs}`);
  const text = fs.readFileSync(abs, 'utf8');
  let body;
  try {
    body = JSON.parse(text);
  } catch (err) {
    throw new Error(`bundle 不是合法 JSON: ${abs}（${err && err.message ? err.message : err}）`);
  }
  if (!body || body.kind !== BUNDLE_KIND) throw new Error(`不是 ailab bundle（kind=${body && body.kind}）：${abs}`);
  if (body.bundleVersion !== BUNDLE_VERSION) {
    throw new Error(`bundle 版本不支持（${body.bundleVersion}，本工具支持 ${BUNDLE_VERSION}）：${abs}`);
  }
  for (const key of ['account', 'items', 'placements', 'loadout', 'ai']) {
    if (body[key] === undefined || body[key] === null) throw new Error(`bundle 缺字段 ${key}：${abs}`);
  }
  if (!Array.isArray(body.items)) throw new Error(`bundle.items 必须是数组：${abs}`);
  if (!Array.isArray(body.placements)) throw new Error(`bundle.placements 必须是数组：${abs}`);
  if (!body.loadout.role || !Array.isArray(body.loadout.skills) || body.loadout.skills.length !== 3) {
    throw new Error(`bundle.loadout 形状不对（需要 role + 3 skills）：${abs}`);
  }
  if (!body.ai.program) throw new Error(`bundle.ai.program 缺失：${abs}`);
  return { file: abs, bundle: body, bundleHash: sha256(text) };
}

// 程序严格校验（用户 2026-11-19：编造的节点/动作、缺根循环，一律不许"先导进去再说"）
function validateProgramStrict(program) {
  const v = astMod.validate(program, TIER, { strict: true });
  if (v.ok) return { ok: true, errors: [], warnings: v.warnings || [] };
  const errors = (v.errors || []).map((e) => ({
    code: e.code || 'error', path: e.path || '', message: e.message || e.code || '',
  }));
  if (errors.some((e) => e.code === 'unknown_action')) {
    errors.push({ path: '', code: 'legal_actions', message: `唯一合法的动作表（action.name 只能取这些，不允许发明）：${astMod.ACTION_LEGAL.join(' / ')}` });
  }
  if (errors.some((e) => e.code === 'missing_root_loop' || e.code === 'empty_root_loop')) {
    errors.push({
      path: '', code: 'root_shape',
      message: '程序结构固定为 `无限循环 { … }`：body 必须是 seq，首条语句必须是 loop{kind:"while", cond:{type:"literal", value:true}}（根循环不可删除/替换），循环体必须非空。',
    });
  }
  return { ok: false, errors, warnings: v.warnings || [] };
}

/* ================= 账号定位 / 建号 ================= */

async function findArchiveByPublicId(store, publicId) {
  if (typeof publicId !== 'string' || publicId === '') return null;
  const ids = store.listPlayerIds();
  for (const pid of ids) {
    /* eslint-disable no-await-in-loop */
    const a = await store.loadArchive(pid);
    if (a && a.publicId === publicId) return a;
  }
  return null;
}

async function findArchiveByUsername(store, username) {
  if (typeof username !== 'string' || username === '') return null;
  const lower = username.toLowerCase();
  const ids = store.listPlayerIds();
  const hits = [];
  for (const pid of ids) {
    /* eslint-disable no-await-in-loop */
    const a = await store.loadArchive(pid);
    if (!a) continue;
    const u = a.auth && (a.auth.username || a.auth.usernameLower);
    if (String(u || '').toLowerCase() === lower) hits.push(a);
  }
  if (hits.length === 0) return null;
  if (hits.length > 1) throw new Error(`用户名 ${username} 命中 ${hits.length} 个档案（${hits.map((h) => h.playerId).join(',')}）`);
  return hits[0];
}

function derivePlayerId(username) {
  return `pl_${sha256(`dl-ailab-import|player|${username}`).slice(0, 16)}`;
}

function derivePublicId(username) {
  return `player${(parseInt(sha256(`dl-ailab-import|public|${username}`).slice(0, 8), 16) % 900000) + 100000}`;
}

async function createAccountFor(store, bundle, opts) {
  const username = bundle.account.username;
  if (typeof username !== 'string' || username === '') {
    throw new Error('--create-if-missing 需要 bundle.account.username（否则无法建号）');
  }
  const playerId = bundle.account.playerId || derivePlayerId(username);
  const publicId = bundle.account.publicId || derivePublicId(username);
  const existing = await store.loadArchive(playerId);
  if (existing) {
    if (existing.publicId !== publicId) {
      throw new Error(`playerId ${playerId} 已被占用且 publicId 不一致（档案 ${existing.publicId} ≠ bundle ${publicId}）`);
    }
    return { archive: existing, created: false, playerId, publicId };
  }
  const auth = Object.assign(authMod.hashPassword(opts.password, store.config && store.config.auth), {
    username, usernameLower: username.toLowerCase(),
  });
  // **与正式注册完全同一条路径**（server/account.js createPlayerArchive 的 starter 分支）：
  //   新手套装仓库 + slot1 完整出战（冻结快照）+ slot2/slot3 空槽 + 一条 starter AI。
  //   为什么不"空档案 + 后面再补"：store 的不变量要求"档案必有出战配置槽"（空档案直接
  //   store_inconsistent）；而且这条路是正式服自己也走的，形状最不会漂。
  const starterMod = require('../starter.js');
  const starter = starterMod.buildStarter({ publicId, playerId, logger: nullLogger });
  if (!starter || !starter.ok) throw new Error('建号失败：新手套装生成不出来（starter 不可用）');
  const snapshot = store.freezeSnapshot(starter.loadout, store.versions, { warehouse: starter.warehouse });
  if (!snapshot || !snapshot.hash) throw new Error('建号失败：默认出战配置冻结失败（快照库不可用）');
  const slotId = archiveMod.slotIdOf(store.config || {}, 1);
  await store.createAccount({
    playerId,
    publicId,
    nickname: bundle.account.nickname || username,
    auth,
    at: Date.now(),
    tier: bundle.meta && bundle.meta.account && bundle.meta.account.tier ? bundle.meta.account.tier : 'common',
    points: bundle.meta && bundle.meta.account && Number.isInteger(bundle.meta.account.points) ? bundle.meta.account.points : 0,
    slots: [
      {
        slotId, name: '配置1',
        snapshotHash: snapshot.hash, configHash: snapshot.configHash,
        versions: store.versions, warehouseVerified: true,
      },
      { slotId: archiveMod.slotIdOf(store.config || {}, 2), name: '配置2', loadout: archiveMod.emptyIncompleteLoadout() },
      { slotId: archiveMod.slotIdOf(store.config || {}, 3), name: '配置3', loadout: archiveMod.emptyIncompleteLoadout() },
    ],
    warehouse: starter.warehouse,
    aiLibrary: starter.aiLibrary,
  });
  const fresh = await store.loadArchive(playerId);
  if (!fresh) throw new Error(`建号后仍读不到档案 ${playerId}（存储层异常）`);
  return { archive: fresh, created: true, playerId, publicId };
}

/* ================= 落库步骤（每一步都可 dry-run 预演） ================= */

// ① 物品：按 uid 去重，只发缺的
function planGrant(archive, bundle) {
  const wh = warehouseOf(archive);
  const missing = [];
  const already = [];
  for (const entry of bundle.items) {
    const item = entry && entry.item;
    if (!item || typeof item.uid !== 'string') continue;
    if (findWarehouse(item && item.uid ? wh : null, item.uid)) already.push(item.uid);
    else missing.push({ bucket: entry.bucket || null, item });
  }
  return { missing, already };
}

// ② 装配：把档案收敛到 bundle 要求的槽位布局
//    为什么不是"逐条装"：同一个插件在仓库里只能占一个位置（items.assemble 的唯一性/空槽规则）。
//    正式档案里往往已经有**上一次导出**装好的插件，甚至装在不同的角色/技能上（比如换了角色模板）。
//    所以导入 = **收敛**：先释放所有"位置不对"的占用（disassemble），再按 bundle 装回去（assemble）。
//    这样同一份 bundle 反复导入是幂等的（第二次发现布局已一致 → 0 次写入），也不会被历史残留绊住。
function planConvergence(archive, bundle) {
  const wh = clone(warehouseOf(archive));
  const desired = new Map();  // "targetUid|slotIndex" → pluginUid
  const targetUids = new Set();
  for (const p of bundle.placements) {
    desired.set(`${p.targetUid}|${p.slotIndex}`, p.pluginUid);
    targetUids.add(p.targetUid);
  }
  // bundle 里每个目标物品的槽数（用规划结果，缺省退回档案里的物品）
  const planned = new Map();
  for (const t of (bundle.warehousePlan || [])) {
    if (t && t.uid) planned.set(t.uid, Array.isArray(t.slots) ? t.slots.length : 0);
  }
  const whereOfPlugin = new Map(); // pluginUid → {targetUid, slotIndex}
  for (const list of Object.values(wh.buckets || {})) {
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      if (!it || !Array.isArray(it.slots)) continue;
      it.slots.forEach((s, i) => { if (s && typeof s.pluginUid === 'string' && s.pluginUid !== '') whereOfPlugin.set(s.pluginUid, { targetUid: it.uid, slotIndex: i }); });
    }
  }

  const disassemble = [];
  const assemble = [];
  const unchanged = [];
  const rejected = [];
  const planKeys = new Set([...desired.keys()]);

  // ① 目标物品上的"位置不对"占用（含"该空着却装着别的插件"）
  for (const uid of targetUids) {
    const item = findWarehouse(wh, uid);
    if (!item) {
      rejected.push({ targetUid: uid, slotIndex: null, code: 'unknown_target', message: `目标物品不在档案仓库: ${uid}` });
      continue;
    }
    const slots = Array.isArray(item.slots) ? item.slots : [];
    const want = planned.get(uid);
    const n = want === undefined ? slots.length : Math.min(want, slots.length);
    for (let i = 0; i < slots.length; i += 1) {
      const cur = slots[i] && typeof slots[i].pluginUid === 'string' ? slots[i].pluginUid : null;
      const key = `${uid}|${i}`;
      const wantUid = desired.get(key) || null;
      if (i >= n && cur !== null) {
        disassemble.push({ targetUid: uid, slotIndex: i, pluginUid: cur, reason: 'extra_slot' });
        continue;
      }
      if (cur === wantUid) { if (cur) unchanged.push({ targetUid: uid, slotIndex: i, pluginUid: cur }); continue; }
      if (cur !== null) disassemble.push({ targetUid: uid, slotIndex: i, pluginUid: cur, reason: 'slot_mismatch' });
    }
  }
  // ② 计划要用的插件，若当前装在**别的物品**上（不在本次目标里，或目标里的其它槽）→ 先释放
  for (const [key, pluginUid] of desired) {
    const at = whereOfPlugin.get(pluginUid);
    if (!at) continue;
    const keyAt = `${at.targetUid}|${at.slotIndex}`;
    if (keyAt === key) continue;
    if (!disassemble.some((d) => d.targetUid === at.targetUid && d.slotIndex === at.slotIndex)) {
      disassemble.push({ targetUid: at.targetUid, slotIndex: at.slotIndex, pluginUid, reason: 'equipped_elsewhere' });
    }
  }
  // ③ 按计划装回去（用 items.assemble 在影子仓库上复核；非法就不写）
  let shadow = wh;
  for (const d of disassemble) {
    const r = itemsMod.disassemble(shadow, { targetUid: d.targetUid, slotIndex: d.slotIndex });
    if (r.ok) shadow = r.warehouse;
    else d.warning = `${r.code}: ${r.message}`;
  }
  for (const [key, pluginUid] of desired) {
    const [targetUid, idx] = key.split('|');
    const slotIndex = Number(idx);
    const target = findWarehouse(shadow, targetUid);
    const slot = target && Array.isArray(target.slots) ? target.slots[slotIndex] : null;
    if (slot && slot.pluginUid === pluginUid) continue; // 已在位
    const r = itemsMod.assemble(shadow, { targetUid, pluginUid, slotIndex, tier: TIER });
    if (!r.ok) {
      rejected.push({ targetUid, slotIndex, pluginUid, code: r.code || 'assemble_failed', message: r.message || '' });
      continue;
    }
    shadow = r.warehouse;
    assemble.push({ targetUid, slotIndex, pluginUid });
  }
  reconcileEquipped(shadow);
  return { disassemble, assemble, unchanged, rejected, plannedWarehouse: shadow };
}

// 让 `equipped` 与"槽里的引用"一一对应（历史 bug 的形态：槽里有引用、插件 equipped=false）。
// 装配的**唯一**语义是"槽里引用它 + 它是 equipped"，两者必须同真同假，否则 loadout 校验会报"插件未装配"。
function reconcileEquipped(wh) {
  if (!wh || !wh.buckets) return wh;
  const referenced = new Set();
  for (const list of Object.values(wh.buckets)) {
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      if (!it || !Array.isArray(it.slots)) continue;
      for (const s of it.slots) if (s && typeof s.pluginUid === 'string' && s.pluginUid !== '') referenced.add(s.pluginUid);
    }
  }
  for (const key of ['rolePlugin', 'skillPlugin']) {
    for (const p of (wh.buckets[key] || [])) {
      if (!p) continue;
      p.equipped = referenced.has(p.uid);
    }
  }
  return wh;
}

// ③ 配置：用档案真值重拼 loadout（不是 bundle 里的抄件）
function loadoutFromArchive(archive, bundle) {
  const wh = warehouseOf(archive);
  const pick = (item) => {
    const uid = item && item.uid;
    const live = uid ? findWarehouse(wh, uid) : null;
    return live ? clone(live) : null;
  };
  const loadout = {
    role: pick(bundle.loadout.role),
    skills: (bundle.loadout.skills || []).map(pick),
    ai: clone(bundle.ai.program),
    aiId: (bundle.loadout && bundle.loadout.aiId) || (bundle.ai && bundle.ai.aiId) || 'lab_current',
  };
  for (const key of Object.keys(loadout)) if (loadout[key] === undefined) loadout[key] = null;
  return loadout;
}

function validateLoadoutStrict(loadout, warehouse) {
  const v = loadoutMod.validateLoadout(loadout, { warehouse, tier: TIER });
  if (!v.ok) return { ok: false, where: 'loadout', errors: (v.errors || []).slice(0, 8) };
  let battle;
  try {
    battle = require('../battle.js');
  } catch (err) {
    return { ok: false, where: 'instantiate', errors: [{ code: 'battle_unavailable', message: err && err.message ? err.message : String(err) }] };
  }
  const built = battle.buildPlayer('p1', loadout, warehouse, TIER);
  if (!built.ok) return { ok: false, where: 'instantiate', errors: (built.errors || []).slice(0, 8) };
  try { require('../ai/runtime.js').destroyContext(built.ctx); } catch (e) { /* 释放失败不影响结论 */ }
  return { ok: true, errors: [] };
}

/* ================= 主流程：一个 bundle ================= */

async function importOne(store, loaded, opts) {
  const { bundle, bundleHash } = loaded;
  const slotId = opts.slot || (bundle.config && bundle.config.slotId) || DEFAULT_SLOT;
  const report = {
    at: nowIso(), bundle: path.basename(loaded.file), bundleHash: bundleHash.slice(0, 16),
    dryRun: !!opts.dryRun, ok: false, stage: 'start',
    account: { username: bundle.account.username || null, publicId: bundle.account.publicId || null, playerId: bundle.account.playerId || null },
    program: null, granted: null, assembled: null, ai: null, config: null, dropped: [], errors: [],
  };

  /* ① 程序严格校验（先做：不合法就一个字节都不写） */
  const pv = validateProgramStrict(bundle.ai.program);
  report.program = {
    ok: pv.ok, hash: astMod.programHash(bundle.ai.program), uiNodes: bundle.ai.uiNodes || 0,
    errors: pv.errors, warnings: pv.warnings,
  };  if (!pv.ok) {
    report.stage = 'program_invalid';
    report.errors = pv.errors;
    return report;
  }

  /* ② 账号定位 / 建号 */
  let archive = null;
  let created = false;
  if (bundle.account.publicId) archive = await findArchiveByPublicId(store, bundle.account.publicId);
  if (!archive && bundle.account.username) archive = await findArchiveByUsername(store, bundle.account.username);
  if (archive) {
    if (bundle.account.publicId && archive.publicId !== bundle.account.publicId) {
      report.stage = 'identity_mismatch';
      report.errors = [{ code: 'identity_mismatch', path: 'account.publicId', message: `档案 publicId=${archive.publicId} 与 bundle ${bundle.account.publicId} 不一致（拒绝写入，避免污染其它账号）` }];
      return report;
    }
    if (bundle.account.username && archive.auth && archive.auth.username
      && archive.auth.username.toLowerCase() !== String(bundle.account.username).toLowerCase()) {
      report.stage = 'identity_mismatch';
      report.errors = [{ code: 'identity_mismatch', path: 'account.username', message: `档案用户名=${archive.auth.username} 与 bundle ${bundle.account.username} 不一致（拒绝写入）` }];
      return report;
    }
  } else if (opts.createIfMissing) {
    if (opts.dryRun) {
      report.account.wouldCreate = true;
      report.account.playerId = bundle.account.playerId || derivePlayerId(bundle.account.username);
      report.account.publicId = bundle.account.publicId || derivePublicId(bundle.account.username);
      report.stage = 'dry-run';
      report.ok = true;
      // dry-run 下没有档案 → 用 bundle 里的规划仓库做一次"能不能装进正式服"的预演
      return finishDryRunWithoutArchive(report, bundle, opts, slotId);
    }
    const made = await createAccountFor(store, bundle, opts);
    archive = made.archive;
    created = made.created;
  } else {
    report.stage = 'account_missing';
    report.errors = [{
      code: 'account_missing', path: 'account',
      message: `正式档案里找不到 ${bundle.account.publicId || bundle.account.username}（加 --create-if-missing 可建号：node server/ailab/import.js --bundle ${path.basename(loaded.file)} --create-if-missing）`,
    }];
    return report;
  }
  report.account.playerId = archive.playerId;
  report.account.publicId = archive.publicId;
  report.account.created = created;
  report.account.appliedSeqBefore = archive.record && archive.record.appliedSeq;

  // 半成品档案防御：store 的不变量要求"任何时刻都有出战配置槽"。若目标档案一个槽都没有
  // （历史遗留 / 建号中途失败），它连一条记录都落不下去 —— 与其在写物品时抛 500，不如当场说清楚。
  const slotCount = (archive.configs && Array.isArray(archive.configs.slots)) ? archive.configs.slots.length : 0;
  const hasActive = !!(archive.configs && archive.configs.activeSlotId);
  if (slotCount === 0 || !hasActive) {
    report.stage = 'archive_incomplete';
    report.errors = [{
      code: 'archive_incomplete', path: 'configs',
      message: `档案 ${archive.playerId} 没有可用的出战配置槽（slots=${slotCount}, active=${hasActive ? '有' : '空'}）：`
        + 'store 的不变量要求"任何时刻都有出战配置"，这种半成品档案无法通过 journal 补写。'
        + '处理：删掉该档案后重跑 `--create-if-missing`（新建会走正式注册路径，自带 slot1/slot2/slot3），或人工修复档案。',
    }];
    return report;
  }

  /* ③ 物品 */
  const grant = planGrant(archive, bundle);
  report.granted = { total: bundle.items.length, missing: grant.missing.length, already: grant.already.length };

  /* ④ 收敛计划（预演时用磁盘上的档案真值；写库时重读后重算） */
  let conv = planConvergence(archive, bundle);
  report.assembled = {
    toFree: conv.disassemble.length, toApply: conv.assemble.length,
    unchanged: conv.unchanged.length, rejected: conv.rejected.length,
  };

  if (opts.dryRun) {
    report.stage = 'dry-run';
    report.ok = true;
    // 预演配置：用"档案真值 + 将发放的物品 + 收敛后的装配"重拼
    const shadow = applyShadow(archive, grant.missing.map((x) => x.item), conv);
    const loadout = loadoutFromArchive(shadow, bundle);
    const pruned = loadoutMod.pruneDanglingPluginRefs(loadout, warehouseOf(shadow));
    const check = validateLoadoutStrict(pruned.loadout, warehouseOf(shadow));
    const slot = slotOfArchive(shadow, slotId);
    const sameLoadout = !!slot && canonical.contentHash(slot.loadout) === canonical.contentHash(pruned.loadout);
    const aiItem = ((shadow.ai && shadow.ai.items) || []).find((a) => a && a.aiId === bundle.ai.aiId);
    report.dropped = pruned.removed;
    report.ai = {
      aiId: bundle.ai.aiId, name: bundle.ai.name,
      action: aiItem ? (canonical.contentHash(aiItem.program) === canonical.contentHash(bundle.ai.program) ? 'skipped' : 'updated') : 'created',
      uiNodes: bundle.ai.uiNodes || 0,
      hasUiTree: !!(bundle.ai.program && bundle.ai.program.ui && Array.isArray(bundle.ai.program.ui.root)),
    };
    report.config = {
      slotId, action: !slot ? 'created' : (sameLoadout ? 'skipped' : 'saved'),
      ok: check.ok, where: check.ok ? null : check.where, errors: check.ok ? [] : check.errors,
      role: pruned.loadout.role ? { templateId: pruned.loadout.role.templateId, plugins: (pruned.loadout.role.slots || []).filter((x) => x && x.pluginUid).length } : null,
      skills: (pruned.loadout.skills || []).map((s) => (s ? { templateId: s.templateId, plugins: (s.slots || []).filter((x) => x && x.pluginUid).length } : null)),
      plugins: countPlugins(pruned.loadout),
    };
    report.assembled.rejectedList = conv.rejected.map((r) => ({
      where: `${r.targetUid}.slots[${r.slotIndex}]`, pluginUid: r.pluginUid, code: r.code, message: r.message,
    }));
    if (!check.ok) {
      report.ok = false;
      report.stage = 'config_invalid';
      report.errors = check.errors;
    }
    return report;
  }

  /* ---- 真正落库 ---- */
  // ⑤ 发放物品（journal: box.opened）
  if (grant.missing.length > 0) {
    const granted = await store.grantBox({
      playerId: archive.playerId, seed: GRANT_SEED, tier: TIER, times: 1,
      items: grant.missing.map((x) => clone(x.item)),
    });
    report.granted.grantId = granted.grantId;
    report.granted.dropped = grant.missing.length - (Array.isArray(granted.items) ? granted.items.length : 0);
  } else {
    report.granted.grantId = null;
  }

  // ⑥ 装配收敛（journal: warehouse.disassemble / warehouse.assemble，逐槽一条）
  let cur = await store.loadArchive(archive.playerId);
  conv = planConvergence(cur, bundle);
  const freed = [];
  for (const d of conv.disassemble) {
    /* eslint-disable no-await-in-loop */
    await store.applyWarehouseChange({ playerId: archive.playerId, op: 'disassemble', targetUid: d.targetUid, slotIndex: d.slotIndex });
    freed.push(d);
  }
  const applied = [];
  for (const p of conv.assemble) {
    /* eslint-disable no-await-in-loop */
    await store.applyWarehouseChange({ playerId: archive.playerId, op: 'assemble', targetUid: p.targetUid, slotIndex: p.slotIndex, pluginUid: p.pluginUid });
    applied.push(p);
  }
  // 落档后**复核**：每条引用都必须"插件存在且 equipped=true"（历史 bug 就是这里出问题：
  //   槽里写了引用、插件 equipped 却是 false → 配置校验报"插件未装配"）。
  const expected = conv.unchanged.concat(applied);
  let repaired = [];
  let verify = verifyRefs(await store.loadArchive(archive.playerId), expected);
  if (verify.bad.length > 0) {
    for (const b of verify.bad) {
      /* eslint-disable no-await-in-loop */
      await store.applyWarehouseChange({ playerId: archive.playerId, op: 'assemble', targetUid: b.targetUid, slotIndex: b.slotIndex, pluginUid: b.pluginUid });
      repaired.push(b);
    }
    verify = verifyRefs(await store.loadArchive(archive.playerId), expected);
  }
  // ⑦ 收尾断言（只在**本次真有改动**时写）：对每个目标槽追加一对 `disassemble` + `assemble` 记录
  //   （成对是必须的，见下）。这对记录是 journal 里 seq 最大的那批 warehouse.* 记录，
  //   且**任何一次重放都会把它们真正 apply**（拆卸后槽为空 ⇒ 装配记录的内容幂等键必然不成立），
  //   因此无论重放窗口里混进了多少历史记录，最终态都收敛到 bundle 的要求。
  //
  //   为什么需要（实测根因）：store 恢复会从"全库最小 appliedSeq"开始重放 journal；重放时
  //   `isRecordApplied` 是按**内容**判定的（assemble 只看"这个槽现在是不是这个插件"，不看 equipped）。
  //   历史上"同一槽换过主人"的旧 assemble 记录会被补 apply：它把槽写回旧插件，并把当时被挤走的那个
  //   插件 `equipped` 置 false；而"我这条装配记录"因为槽内容恰好已对 → 被判已应用 → **跳过** →
  //   那个插件的 equipped 就永远停 false。实测：导入后档案 0 坏引用，重启一次冒出 3 条"插件未装配"，
  //   quick/run 直接 409。成对的 dis+asm 让"装配"永远能真正落地，这条链就闭合了。
  //   代价：首次导入多写 2×装配数 条记录（journal 是增量日志，不影响档案真值）；重复导入不写。
  let asserted = 0;
  if (conv.disassemble.length > 0 || conv.assemble.length > 0) {
    const want = [];
    for (const p of bundle.placements) want.push({ targetUid: p.targetUid, slotIndex: p.slotIndex, pluginUid: p.pluginUid });
    want.sort((a, b) => (a.targetUid < b.targetUid ? -1 : a.targetUid > b.targetUid ? 1 : a.slotIndex - b.slotIndex));
    for (const w of want) {
      /* eslint-disable no-await-in-loop */
      await store.applyWarehouseChange({ playerId: archive.playerId, op: 'disassemble', targetUid: w.targetUid, slotIndex: w.slotIndex });
      await store.applyWarehouseChange({ playerId: archive.playerId, op: 'assemble', targetUid: w.targetUid, slotIndex: w.slotIndex, pluginUid: w.pluginUid });
      asserted += 2;
    }
    // 目标物品上"该空着"的槽：拆掉历史残留（同样只在本次有改动时写）
    const seen = new Set(want.map((w) => w.targetUid));
    const live = await store.loadArchive(archive.playerId);
    for (const targetUid of seen) {
      const item = findWarehouse(warehouseOf(live), targetUid);
      if (!item) continue;
      const slots = Array.isArray(item.slots) ? item.slots : [];
      for (let i = 0; i < slots.length; i += 1) {
        const cur = slots[i] && slots[i].pluginUid;
        if (!cur) continue;
        if (want.some((w) => w.targetUid === targetUid && w.slotIndex === i)) continue;
        /* eslint-disable no-await-in-loop */
        await store.applyWarehouseChange({ playerId: archive.playerId, op: 'disassemble', targetUid, slotIndex: i });
        asserted += 1;
      }
    }
    verify = verifyRefs(await store.loadArchive(archive.playerId), expected);
  }
  report.assembled = {
    ...report.assembled,
    toFree: conv.disassemble.length,
    toApply: conv.assemble.length,
    unchanged: conv.unchanged.length,
    rejected: conv.rejected.length,     // 用**发放之后**重算的计划（发放前引用的物品还不存在，会被算成 unknown_plugin）
    freed: freed.length,
    written: applied.length,
    repaired: repaired.length,
    asserted,
    stillBad: verify.bad.length,
    rejectedList: conv.rejected.map((r) => ({ where: `${r.targetUid}.slots[${r.slotIndex}]`, pluginUid: r.pluginUid, code: r.code, message: r.message })),
  };

  // ⑦ AI（journal: ai.created / ai.updated）
  cur = await store.loadArchive(archive.playerId);
  const aiId = bundle.ai.aiId || 'lab_current';
  const libAi = ((cur.ai && cur.ai.items) || []).find((a) => a && a.aiId === aiId);
  const sameProgram = !!libAi && canonical.contentHash(libAi.program) === canonical.contentHash(bundle.ai.program);
  const sameStatus = !!libAi && archiveMod.aiStatusOf(libAi) === 'ready';
  const sameName = !!libAi && libAi.name === bundle.ai.name;
  let aiAction = 'skipped';
  if (!libAi) {
    await store.createAi({ playerId: archive.playerId, aiId, name: bundle.ai.name, program: bundle.ai.program, status: 'ready' });
    aiAction = 'created';
  } else if (!sameProgram || !sameStatus || !sameName) {
    await store.updateAi({ playerId: archive.playerId, aiId, name: bundle.ai.name, program: bundle.ai.program, status: 'ready' });
    aiAction = 'updated';
  }
  report.ai = {
    aiId, name: bundle.ai.name, action: aiAction,
    programHash: astMod.programHash(bundle.ai.program),
    uiNodes: bundle.ai.uiNodes || 0,
    hasUiTree: !!(bundle.ai.program && bundle.ai.program.ui && Array.isArray(bundle.ai.program.ui.root)),
  };

  // ⑧ 出战配置（journal: player.config.saved + 冻结快照）——用档案真值重拼 + 再校验一次
  cur = await store.loadArchive(archive.playerId);
  const loadout = loadoutFromArchive(cur, bundle);
  const pruned = loadoutMod.pruneDanglingPluginRefs(loadout, warehouseOf(cur));
  report.dropped = pruned.removed;
  const finalCheck = validateLoadoutStrict(pruned.loadout, warehouseOf(cur));
  if (!finalCheck.ok) {
    report.stage = 'config_invalid';
    report.ok = false;
    report.errors = finalCheck.errors.map((e) => ({ code: e.code || 'error', path: e.where || e.path || '', message: e.message || '' }));
    report.config = { slotId, action: 'none', ok: false, where: finalCheck.where };
    return report;
  }
  const slot = slotOfArchive(cur, slotId);
  const slotName = (bundle.config && bundle.config.name) || slotId;
  const activate = bundle.config ? bundle.config.activate !== false : true;
  const sameLoadout = !!slot && canonical.contentHash(slot.loadout) === canonical.contentHash(pruned.loadout);
  const isActive = activeSlotIdOf(cur) === slotId;
  let configAction = 'skipped';
  if (!slot) {
    await store.createConfigSlot({
      playerId: archive.playerId, loadout: pruned.loadout, name: slotName,
      versions: store.versions, warehouseVerified: true, warehouse: warehouseOf(cur),
    });
    if (activate) {
      await store.activateConfigSlot({ playerId: archive.playerId, slotId: (slotOfArchive(await store.loadArchive(archive.playerId), slotId) || {}).slotId || slotId, versions: store.versions });
    }
    configAction = 'created';
  } else if (!sameLoadout || (activate && !isActive)) {
    await store.saveConfigSlot({
      playerId: archive.playerId, slotId, loadout: pruned.loadout, name: slotName,
      activate, versions: store.versions, warehouseVerified: true, warehouse: warehouseOf(cur),
    });
    configAction = 'saved';
  }

  // ⑨ 池子（可选，显式指定才动）
  let poolAction = 'untouched';
  if (opts.pool === true || opts.pool === false) {
    const before = !!(cur.pool && cur.pool.inPool);
    if (before !== opts.pool) {
      await store.setPool({ playerId: archive.playerId, inPool: opts.pool });
      poolAction = opts.pool ? 'in_pool' : 'out_of_pool';
    } else {
      poolAction = 'unchanged';
    }
  }

  // ⑩ 落档后的真值
  const after = await store.loadArchive(archive.playerId);
  const wb = (after.warehouse && after.warehouse.buckets) || {};
  const afterSlot = slotOfArchive(after, slotId);
  report.config = {
    slotId, action: configAction, name: slotName, activate,
    activeSlotId: activeSlotIdOf(after),
    ok: !!afterSlot && loadoutMod.validateLoadout(afterSlot.loadout, { warehouse: after.warehouse, tier: TIER }).ok,
    role: afterSlot && afterSlot.loadout && afterSlot.loadout.role ? {
      uid: afterSlot.loadout.role.uid, templateId: afterSlot.loadout.role.templateId,
      plugins: (afterSlot.loadout.role.slots || []).filter((x) => x && x.pluginUid).length,
    } : null,
    skills: ((afterSlot && afterSlot.loadout && afterSlot.loadout.skills) || []).map((sk) => (sk ? {
      uid: sk.uid, templateId: sk.templateId,
      plugins: (sk.slots || []).filter((x) => x && x.pluginUid).length,
    } : null)),
    snapshotHash: afterSlot && afterSlot.snapshot ? afterSlot.snapshot.hash : null,
    plugins: countPlugins(afterSlot && afterSlot.loadout),
  };
  report.pool = poolAction;
  report.warehouse = {
    counts: Object.fromEntries(Object.entries(wb).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
    equippedPlugins: ['rolePlugin', 'skillPlugin'].reduce((n, k) => n + (wb[k] || []).filter((p) => p && p.equipped === true).length, 0),
  };
  report.appliedSeq = after.record && after.record.appliedSeq;
  report.verified = {
    refsChecked: verify.checked,
    refsOk: verify.bad.length === 0,
    bad: verify.bad,
  };
  report.ok = report.verified.refsOk && report.config.ok;
  report.stage = report.ok ? 'done' : 'verify_failed';
  return report;
}

// dry-run 且没有档案（--create-if-missing）：用 bundle 自带的规划仓库预演
function finishDryRunWithoutArchive(report, bundle, opts, slotId) {
  const wh = itemsMod.emptyWarehouse();
  for (const entry of bundle.items) {
    const item = entry && entry.item;
    if (!item) continue;
    const bucket = archiveMod.bucketOfKind(item.kind);
    if (Array.isArray(wh.buckets[bucket])) wh.buckets[bucket].push(clone(item));
  }
  const place = planConvergence({ warehouse: wh }, bundle);
  report.assembled = { toFree: place.disassemble.length, toApply: place.assemble.length, unchanged: 0, rejected: place.rejected.length };
  const shadow = { warehouse: place.plannedWarehouse, configs: { slots: [] }, ai: { items: [] } };
  const loadout = loadoutFromArchive(shadow, { ...bundle, loadout: bundle.loadout });
  const pruned = loadoutMod.pruneDanglingPluginRefs(loadout, place.plannedWarehouse);
  const check = validateLoadoutStrict(pruned.loadout, place.plannedWarehouse);
  report.ai = {
    aiId: bundle.ai.aiId, name: bundle.ai.name, action: 'created',
    uiNodes: bundle.ai.uiNodes || 0,
    hasUiTree: !!(bundle.ai.program && bundle.ai.program.ui && Array.isArray(bundle.ai.program.ui.root)),
  };
  report.config = {
    slotId, action: 'created', ok: check.ok, where: check.ok ? null : check.where,
    errors: check.ok ? [] : check.errors,
    role: pruned.loadout.role ? { templateId: pruned.loadout.role.templateId, plugins: (pruned.loadout.role.slots || []).filter((x) => x && x.pluginUid).length } : null,
    skills: (pruned.loadout.skills || []).map((s) => (s ? { templateId: s.templateId, plugins: (s.slots || []).filter((x) => x && x.pluginUid).length } : null)),
    plugins: countPlugins(pruned.loadout),
  };
  report.dropped = pruned.removed;
  report.ok = check.ok;
  if (!check.ok) {
    report.stage = 'config_invalid';
    report.errors = check.errors;
  }
  return report;
}

// 本地影子：把"将发放的物品 + 收敛后的装配"叠加到档案副本上（dry-run 预演配置用）
function applyShadow(archive, items, conv) {
  const shadow = clone(archive);
  for (const item of items) {
    const bucket = archiveMod.bucketOfKind(item.kind);
    if (Array.isArray(shadow.warehouse.buckets[bucket])) shadow.warehouse.buckets[bucket].push(clone(item));
  }
  // 收敛计划里的 plannedWarehouse 已经是"发放 + 拆卸 + 装配"之后的真值
  if (conv && conv.plannedWarehouse) shadow.warehouse = clone(conv.plannedWarehouse);
  return shadow;
}

// 复核：落档后每条装配引用都必须"插件在仓库且 equipped=true"
function verifyRefs(archive, appliedList) {
  const wh = warehouseOf(archive);
  const bad = [];
  let checked = 0;
  for (const p of appliedList) {
    checked += 1;
    const target = findWarehouse(wh, p.targetUid);
    const slot = target && Array.isArray(target.slots) ? target.slots[p.slotIndex] : null;
    const plugin = findWarehouse(wh, p.pluginUid);
    if (!slot || slot.pluginUid !== p.pluginUid) {
      bad.push({ ...p, reason: !slot ? 'slot_missing' : 'slot_not_written' });
      continue;
    }
    if (!plugin) { bad.push({ ...p, reason: 'plugin_missing' }); continue; }
    if (plugin.equipped !== true) { bad.push({ ...p, reason: 'not_equipped' }); continue; }
  }
  return { checked, bad };
}

function countPlugins(loadout) {
  if (!loadout) return 0;
  const cnt = (it) => (it && Array.isArray(it.slots) ? it.slots.filter((s) => s && s.pluginUid).length : 0);
  return cnt(loadout.role) + (loadout.skills || []).reduce((a, sk) => a + cnt(sk), 0);
}

/* ================= 报告 ================= */

function writeReport(report, opts) {
  try {
    const dir = path.resolve(opts.reportDir);
    fs.mkdirSync(dir, { recursive: true });
    const key = (report.account && (report.account.publicId || report.account.username)) || 'unknown';
    const file = path.join(dir, `import-${String(key).replace(/[^\w.-]/g, '_')}.json`);
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return file;
  } catch (err) {
    return null;
  }
}

function printReport(r, file) {
  const L = [];
  const p = (x) => L.push(x);
  const who = `${r.account.username || '?'}（${r.account.publicId || '-'} / ${r.account.playerId || '-'}）`;
  p(`${r.ok ? '✅' : '❌'} [import] ${who} ← ${r.bundle}${r.dryRun ? '（dry-run，未写库）' : ''}`);
  if (r.account.created) p('[import]   建号（account.created）');
  if (r.account.wouldCreate) p('[import]   将要建号（--create-if-missing）');
  if (r.program) {
    p(`[import]   程序  ${r.program.ok ? '严格校验通过' : '严格校验未通过'} hash=${String(r.program.hash).slice(0, 16)} ui 节点 ${r.program.uiNodes}`);
    if (!r.program.ok) {
      for (const e of (r.program.errors || []).slice(0, 8)) p(`[import]     ✗ ${e.code} ${e.path} ${e.message}`);
    }
  } else if (r.errors && r.errors.length > 0) {
    for (const e of r.errors.slice(0, 8)) p(`[import]   ✗ ${e.code} ${e.message}`);
  }
  if (r.granted) {
    p(`[import]   物品  目标 ${r.granted.total} 件 / 新增 ${r.granted.missing} / 已有 ${r.granted.already}`
      + (r.granted.grantId ? ` grantId=${r.granted.grantId}` : '')
      + (r.granted.dropped ? ` ⚠ 丢弃 ${r.granted.dropped}` : ''));
  }
  if (r.assembled) {
    p(`[import]   装配  待释放 ${r.assembled.toFree} / 待安装 ${r.assembled.toApply} / 已在位 ${r.assembled.unchanged} / 拒绝 ${r.assembled.rejected}`
      + (r.assembled.written !== undefined ? ` / 实装 ${r.assembled.written} / 实拆 ${r.assembled.freed} / 补写修复 ${r.assembled.repaired} / 仍异常 ${r.assembled.stillBad}` : ''));
    for (const x of (r.assembled.rejectedList || []).slice(0, 8)) p(`[import]     ✗ ${x.where} ← ${x.pluginUid}：${x.code} ${x.message}`);
  }
  if (r.dropped && r.dropped.length > 0) {
    p(`[import]   从 loadout 剔除 ${r.dropped.length} 条（未装配的引用）：`);
    for (const d of r.dropped.slice(0, 10)) p(`[import]     - ${d.where} ← ${d.uid}：${d.reason || d.code}`);
  }
  if (r.ai) p(`[import]   AI     ${r.ai.action} aiId=${r.ai.aiId} name=${r.ai.name} ui 树=${r.ai.hasUiTree} 节点 ${r.ai.uiNodes}`);
  if (r.config) {
    p(`[import]   配置   ${r.config.action} ${r.config.slotId}`
      + (r.config.activeSlotId ? `（出战=${r.config.activeSlotId}）` : '')
      + ` 校验=${r.config.ok ? '通过' : '未通过'}`
      + (r.config.role ? ` 角色 ${r.config.role.templateId}/${r.config.role.plugins}插件` : '')
      + (r.config.skills ? ` 技能 ${r.config.skills.map((s) => s && `${s.templateId}/${s.plugins}`).join(' · ')}` : '')
      + (r.config.plugins !== undefined ? ` 合计插件 ${r.config.plugins}` : ''));
    for (const e of (r.config.errors || []).slice(0, 6)) p(`[import]     ✗ ${e.code} ${e.message}`);
  }
  if (r.verified) p(`[import]   复核   引用 ${r.verified.refsChecked} 条 / ${r.verified.refsOk ? '全部在位（插件 equipped=true）' : `异常 ${r.verified.bad.length}`}`);
  if (r.warehouse) p(`[import]   仓库   ${JSON.stringify(r.warehouse.counts)}（已装插件 ${r.warehouse.equippedPlugins}）`);
  if (r.pool && r.pool !== 'untouched') p(`[import]   池子   ${r.pool}`);
  if (r.errors && r.errors.length > 0 && r.program && !r.program.ok) p('[import]   见上面的程序错误（不合法 → 一个字节都没写）');
  else if (r.errors && r.errors.length > 0 && (!r.program || r.program.ok)) for (const e of r.errors.slice(0, 6)) p(`[import]   ✗ ${e.code} ${e.message}`);
  if (file) p(`[import]   报告   ${file}`);
  return L.join('\n');
}

/* ================= CLI ================= */

function bundleFilesOf(dir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) throw new Error(`目录不存在: ${abs}`);
  const files = fs.readdirSync(abs)
    .filter((f) => /\.json$/i.test(f) && /\.bundle\.json$/i.test(f))
    .map((f) => path.join(abs, f))
    .sort();
  return files;
}

async function cliAction(argv) {
  const opts = parseArgs(argv);
  if (opts.help) { usage(); return 0; }
  if (!opts.bundle && !opts.dir) throw new Error('缺少 --bundle <file> 或 --dir <dir>');

  const files = [];
  if (opts.bundle) files.push(path.resolve(opts.bundle));
  if (opts.dir) files.push(...bundleFilesOf(opts.dir));
  if (files.length === 0) throw new Error(`没有可导入的 *.bundle.json（--dir ${opts.dir}）`);

  // 先做静态检查（bundle 形状 + 程序严格校验），一个都不合法时不必开 store
  const loaded = [];
  const preErrors = [];
  for (const f of files) {
    try {
      loaded.push(readBundle(f));
    } catch (err) {
      preErrors.push({ file: f, message: err && err.message ? err.message : String(err) });
    }
  }
  if (preErrors.length > 0) {
    for (const e of preErrors) console.error(`[import] ✗ ${e.file}：${e.message}`);
  }

  // 程序不合法 → 不导入（也不开 store）：直接把原因逐条打出来
  const badPrograms = loaded.filter((l) => !validateProgramStrict(l.bundle.ai.program).ok);
  if (badPrograms.length > 0) {
    for (const l of badPrograms) {
      const v = validateProgramStrict(l.bundle.ai.program);
      console.error(`[import] ✗ 拒绝导入 ${path.basename(l.file)}：AI 程序未通过严格校验（不会"先导进去再说"）`);
      for (const e of v.errors.slice(0, 12)) console.error(`[import]     ${e.code} @ ${e.path}：${e.message}`);
    }
    if (badPrograms.length === loaded.length && preErrors.length === 0) return 1;
  }
  const okLoaded = loaded.filter((l) => validateProgramStrict(l.bundle.ai.program).ok);
  if (okLoaded.length === 0 && preErrors.length === 0) return 1;

  const dataDir = storeMod.resolveDataDir(opts.dataDir || undefined, process.env);
  let store = null;
  const results = [];
  try {
    store = await storeMod.openStore({ dataDir, env: process.env, logger: nullLogger });
    for (const l of okLoaded) {
      /* eslint-disable no-await-in-loop */
      let r;
      try {
        r = await importOne(store, l, opts);
      } catch (err) {
        r = {
          at: nowIso(), bundle: path.basename(l.file), bundleHash: l.bundleHash.slice(0, 16), dryRun: !!opts.dryRun,
          ok: false, stage: 'exception',
          account: { username: l.bundle.account.username, publicId: l.bundle.account.publicId, playerId: l.bundle.account.playerId },
          program: null, errors: [{ code: (err && err.code) || 'exception', message: err && err.message ? err.message : String(err) }],
        };
      }
      const file = opts.dryRun ? null : writeReport(r, opts);
      results.push(r);
      if (!opts.json) {
        console.log(printReport(r, file));
        console.log('');
      }
    }
  } finally {
    if (store && typeof store.close === 'function') await store.close();
  }

  const failed = results.filter((r) => !r.ok);
  if (opts.json) {
    console.log(JSON.stringify({ ok: failed.length === 0 && preErrors.length === 0 && badPrograms.length === 0, results, preErrors }, null, 2));
  } else {
    const total = results.length + preErrors.length + badPrograms.length;
    console.log(`[import] 汇总：共 ${total} 个 bundle / 成功 ${results.filter((r) => r.ok).length}`
      + ` / 失败 ${failed.length + preErrors.length + badPrograms.length}`
      + `（dataDir=${dataDir}${opts.dryRun ? '，dry-run' : ''}）`);
  }
  return (failed.length === 0 && preErrors.length === 0 && badPrograms.length === 0) ? 0 : 1;
}

if (require.main === module) {
  cliAction(process.argv).then((code) => {
    if (code) process.exitCode = code;
  }).catch((err) => {
    const msg = err && err.message ? err.message : String(err);
    console.error(`[import] 失败：${msg}`);
    if (err && err.code === 'store_locked') {
      console.error('[import] 提示：存储层被正在运行的服务占着（单进程锁）。先停 `node server/index.js`，'
        + '导入完成后再启动即可（journal 是权威，重启不会回滚）。');
    }
    process.exitCode = 1;
  });
}

module.exports = {
  importOne, readBundle, validateProgramStrict, planGrant, planConvergence,
  loadoutFromArchive, validateLoadoutStrict, verifyRefs, findArchiveByPublicId,
  findArchiveByUsername, createAccountFor, BUNDLE_VERSION, BUNDLE_KIND, TIER, DEFAULT_SLOT, DEFAULT_PASSWORD,
};
