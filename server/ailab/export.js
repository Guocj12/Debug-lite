'use strict';
/* server/ailab/export.js —— **导出（本地侧）**：把 ailab 训练环境里的一个账号物化成自包含 bundle
 *
 * 定位（2026-11-19 拆分，用户口径"不是一次性脚本，将来会有大量 AI 账号导入正式服"）：
 *   本文件只做"读本地训练状态 → 算出计划 → 写一个 bundle 文件"，**不打开 store、不联网、不需要停服务**。
 *   落到正式服的那一半在 `server/ailab/import.js`（服务器侧，只走已日志化的 store API）。
 *   两个命令分开的理由：训练机与正式服不是同一台机器、正式服可能正在跑（store 单进程锁），
 *   而"导出"天然只是纯计算。
 *
 * 修掉的两个真 bug（实测，见 _review/ailab/REPORT-import.md）：
 *   ① 旧实现读 `acc.loadout.ai` 当程序。而 `PUT /api-labs/ai`（ailab/index.js putAi → state.saveAi）**只写
 *      `acc.ai`，从不回写 `acc.loadout.ai`** ⇒ 先存配装、后训练 AI 的账号，导出出去的是**旧程序**（默认
 *      loop{wait}）。实测证据：ailab3 档案里的 `lab_current` 名字是"默认（无限循环等待）"，而
 *      `acc.ai.name` 是"AI 试验配置（ailab3）"。现在：**`acc.ai.program` 权威**，`loadout.ai` 只作回退，
 *      两者不一致时如实进报告（`meta.source.program.diverged = true`）。
 *   ② 旧实现的装配规划只覆盖"角色 + 碰巧轮到的技能"，装不下的插件被静默丢弃（详见 server/ailab/plan.js
 *      文件头）。现在统一走 `plan.planAssembly`：角色 6 槽 + 3 技能各自全部槽都逐槽规划，
 *      装不下的逐条给原因，引用了却装不上的从 loadout 里剔除并记录。
 *
 * 用法：
 *   node server/ailab/export.js --username ailab3 --bundle out/ailab3.bundle.json
 *   node server/ailab/export.js --all --out out/                 # 批量导出全部 ailab 账号
 *   node server/ailab/export.js --username ailab3               # 只打印计划，不写文件
 *   node server/ailab/export.js --username ailab3 --bundle F:\x\a.json --dry-run
 *   node server/ailab/export.js --username ailab3 --minimal      # 只导出本套配装用到的物品
 *   node server/ailab/export.js --username ailab3 --no-autoplace # 只复刻 ailab 已落位的插件
 *
 * 产物（bundle）与目标机器无关：不含绝对路径、不含本机 runtime 引用；物品 uid 由模板/插件 id 派生
 * （`lab_role_*` / `lab_skill_*` / `lab_plugin_*`），跨机器/跨进程稳定。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const canonical = require('../store/canonical.js');
const itemsMod = require('../core/items.js');
const loadoutMod = require('../loadout.js');
const astMod = require('../ai/ast.js');
const standard = require('./standard.js');
const planMod = require('./plan.js');
const placement = require('./placement.js');

const REPO = path.join(__dirname, '..', '..');
const BUNDLE_VERSION = 1;
const BUNDLE_KIND = 'debug-lite/ailab-account-bundle';
const GENERATOR = 'server/ailab/export.js';
const TIER = 'mythic';
const DEFAULT_SLOT = 'slot1';
const AI_ID = 'lab_current';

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
    username: null, all: false, out: null, bundle: null, aiLabDir: null, dataDir: null,
    slot: DEFAULT_SLOT, name: null, dryRun: false, minimal: false, autoplace: true,
    json: null, help: false,
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--username' || a === '-u') opts.username = args[++i];
    else if (a.startsWith('--username=')) opts.username = a.slice('--username='.length);
    else if (a === '--all') opts.all = true;
    else if (a === '--out') opts.out = args[++i];
    else if (a.startsWith('--out=')) opts.out = a.slice('--out='.length);
    else if (a === '--bundle') opts.bundle = args[++i];
    else if (a.startsWith('--bundle=')) opts.bundle = a.slice('--bundle='.length);
    else if (a === '--ai-lab-dir') opts.aiLabDir = args[++i];
    else if (a.startsWith('--ai-lab-dir=')) opts.aiLabDir = a.slice('--ai-lab-dir='.length);
    else if (a === '--data-dir') opts.dataDir = args[++i];
    else if (a.startsWith('--data-dir=')) opts.dataDir = a.slice('--data-dir='.length);
    else if (a === '--slot') opts.slot = args[++i];
    else if (a.startsWith('--slot=')) opts.slot = a.slice('--slot='.length);
    else if (a === '--name') opts.name = args[++i];
    else if (a.startsWith('--name=')) opts.name = a.slice('--name='.length);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--minimal') opts.minimal = true;
    else if (a === '--no-autoplace') opts.autoplace = false;
    else if (a === '--repair') opts.repair = args[++i] || 'root-loop';
    else if (a.startsWith('--repair=')) opts.repair = a.slice('--repair='.length);
    else if (a === '--json') opts.json = args[++i];
    else if (a.startsWith('--json=')) opts.json = a.slice('--json='.length);
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`未知参数 ${a}`);
  }
  opts.repairRootLoop = String(opts.repair || '').split(',').map((x) => x.trim()).includes('root-loop');
  return opts;
}

function usage() {
  console.log('用法: node server/ailab/export.js --username ailab3 --bundle out/ailab3.bundle.json');
  console.log('      node server/ailab/export.js --all --out out/');
  console.log('');
  console.log('  --username U      要导出的 ailab 账号用户名（ailab1 / ailab2 / ailab3 …）');
  console.log('  --all             导出 ailab 存档里的全部账号（配合 --out 目录）');
  console.log('  --bundle FILE     单个账号的 bundle 输出路径');
  console.log('  --out DIR         --all 时的输出目录（文件名 <username>.bundle.json）');
  console.log('  --ai-lab-dir DIR  ailab 存档目录（默认 runtime/ailab，可用 DL_AI_LAB_DIR 覆盖）');
  console.log('  --slot / --name   写进 bundle 的目标配置槽与配置名（默认 slot1 / AI 试验配置（<username>））');
  console.log('  --minimal         bundle 只带本套配装引用到的物品（默认带 ailab 标准层全量）');
  console.log('  --no-autoplace    只复刻 ailab 已落位的插件，不补空槽');
  console.log('  --repair root-loop 程序缺根循环时，把它包进「无限循环」（保语义迁移；不改训练环境存档）');
  console.log('  --dry-run         只打印计划，不写 bundle 文件');
  console.log('  --json FILE       额外把导出摘要写一份 JSON');
  console.log('');
  console.log('本命令**不需要停正式服**：它不打开 store、不联网（导入在 server/ailab/import.js）。');
}

/* ================= 积木树（#/ai 编辑器格式） ================= */
// `public/ui/ai-model.js` 是浏览器 IIFE（末尾 `window.AiModel = AiModel`），用 vm 给它一个 window 即可在
// Node 里拿到**同一份**实现 —— 反编译结果与 #/ai 编辑器逐字段同源，不会出现"树编不回程序"。
function loadAiModel() {
  const file = path.join(REPO, 'public', 'ui', 'ai-model.js');
  const src = fs.readFileSync(file, 'utf8');
  const sandbox = { window: {}, console: { log() {}, warn() {}, error() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'public/ui/ai-model.js' });
  return sandbox.window.AiModel || null;
}

// 确定性节点 id（编辑器只要求唯一）：深度优先，含 cond 里的条件节点与它们各自的 slots 子树
function stableIds(list) {
  let seq = 0;
  const walk = (nodes) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node || typeof node !== 'object') continue;
      seq += 1;
      node.id = `u${seq}`;
      if (node.slots && typeof node.slots === 'object') {
        for (const key of Object.keys(node.slots)) walk(node.slots[key]);
      }
      if (node.cond && Array.isArray(node.cond.items)) {
        for (const item of node.cond.items) {
          if (item && item.node) walk([item.node]);
        }
      }
    }
  };
  walk(list);
  return list;
}

function countTreeNodes(list) {
  let n = 0;
  const walk = (arr) => {
    for (const node of Array.isArray(arr) ? arr : []) {
      if (!node || typeof node !== 'object') continue;
      n += 1;
      const slots = node.slots && typeof node.slots === 'object' ? node.slots : null;
      if (slots) for (const key of Object.keys(slots)) walk(slots[key]);
      if (node.cond && Array.isArray(node.cond.items)) {
        for (const item of node.cond.items) {
          if (item && item.node) { n += 1; if (item.node.slots) for (const k of Object.keys(item.node.slots)) walk(item.node.slots[k]); }
        }
      }
    }
  };
  walk(list);
  return n;
}

// 树的结构级比较（忽略编辑器随机生成的节点 id）：类型 / 参数 / 条件 / 槽子树
function canonTree(list) {
  return (Array.isArray(list) ? list : []).map((n) => ({
    t: n && n.t,
    p: n && n.p ? Object.keys(n.p).sort().reduce((a, k) => { a[k] = n.p[k]; return a; }, {}) : {},
    cond: n && n.cond && Array.isArray(n.cond.items)
      ? n.cond.items.map((it) => ({ op: it.op, node: canonTree([it.node])[0] }))
      : undefined,
    slots: n && n.slots ? Object.keys(n.slots).sort().reduce((a, k) => { a[k] = canonTree(n.slots[k]); return a; }, {}) : undefined,
  }));
}

// program → `program.ui = {version:1, root:[…]}`（编辑器 treeFromProgram 直接吃这一份）
function attachUiTree(program) {
  const out = {
    info: {
      ok: false, nodes: 0, warnings: [], reason: null,
      // ① 编辑器载入方向：treeFromProgram(program) 是否原样还原我们写进去的 ui 树
      uiRestore: false,
      // ② 编译回路：ui 树 → program 后 AST 是否与来源程序等价（反编译器保真度的度量，不参与判定）
      compileRoundTrip: false,
    },
  };
  let model = null;
  try {
    model = loadAiModel();
  } catch (err) {
    out.info.reason = `加载 ai-model.js 失败: ${err && err.message ? err.message : err}`;
    out.program = clone(program);
    return out;
  }
  if (!model || typeof model.fromProgram !== 'function') {
    out.info.reason = 'ai-model.js 未导出 fromProgram';
    out.program = clone(program);
    return out;
  }
  const dec = model.fromProgram(clone(program));
  // 节点 id 由编辑器模型随机生成 → 这里按遍历序重命名成确定性 id，
  //   否则每次导出都写出"同一棵树、不同 id"的 program（hash 漂移 + 幂等判定失效）。
  const root = stableIds(dec.root);
  const next = clone(program);
  next.ui = { version: 1, root };
  out.program = next;
  out.info.ok = true;
  out.info.nodes = countTreeNodes(root);
  out.info.warnings = dec.warnings || [];
  // ① 还原验证：treeFromProgram 优先吃 program.ui（与 #/ai 编辑器载入同一函数）。
  //    比较走**结构级**（忽略节点 id：编辑器载入时会给每个积木重新发 id，那不是"还原失败"）。
  try {
    const back = typeof model.treeFromProgram === 'function' ? model.treeFromProgram(clone(next)) : null;
    out.info.uiRestore = !!back
      && JSON.stringify(canonTree(back.root)) === JSON.stringify(canonTree(next.ui.root));
  } catch (err) {
    out.info.uiRestore = false;
    out.info.restoreError = err && err.message ? err.message : String(err);
  }
  // ② 编译回路（信息性：反编译器有损时这里为 false，但 bundle 里同时带权威 AST，信息不会丢）
  try {
    const built = model.compile(clone(root));
    out.info.compileRoundTrip = canonical.contentHash(built.program.body) === canonical.contentHash(program.body);
  } catch (err) {
    out.info.compileRoundTrip = false;
  }
  return out;
}

/* ================= ailab 存档（只读） ================= */

function aiLabDirOf(opts) {
  const mod = require('./state.js');
  return mod.resolveDir(opts.aiLabDir || undefined);
}

function loadLabState(dir) {
  const file = path.join(dir, 'state.json');
  if (!fs.existsSync(file)) throw new Error(`找不到 ailab 存档 ${file}`);
  const text = fs.readFileSync(file, 'utf8');
  const raw = JSON.parse(text);
  if (!raw || raw.version !== 1 || !raw.accounts) throw new Error(`ailab 存档格式不认识（${file}）`);
  return { file, dir, state: raw, hash: sha256(text) };
}

// 用户名 → 账号条目：优先 accounts.local.json（ailab/seed.js 写的映射）；否则退化为"库内唯一匹配"
function resolveLabAccount(state, file, username) {
  const byPublic = (pid) => (pid && state.accounts[pid]) || null;
  const localFile = path.join(path.dirname(file), 'accounts.local.json');
  if (fs.existsSync(localFile)) {
    const local = JSON.parse(fs.readFileSync(localFile, 'utf8'));
    const hit = ((local && local.accounts) || []).find((a) => a && a.username === username);
    if (hit && byPublic(hit.publicId)) return { account: byPublic(hit.publicId), source: 'accounts.local.json', meta: hit };
  }
  const all = Object.values(state.accounts).filter((a) => a && a.username === username);
  if (all.length === 1) return { account: all[0], source: 'state.accounts[].username', meta: null };
  return { account: null, source: null, meta: null };
}

// 全部账号（--all）：username 优先取 accounts.local.json，退回 state 条目的 username，再退回 publicId
function listLabAccounts(state, file) {
  const localFile = path.join(path.dirname(file), 'accounts.local.json');
  let local = { accounts: [] };
  if (fs.existsSync(localFile)) {
    try { local = JSON.parse(fs.readFileSync(localFile, 'utf8')) || { accounts: [] }; } catch (err) { local = { accounts: [] }; }
  }
  const nameOf = new Map(((local && local.accounts) || []).map((a) => [a.publicId, a.username]));
  return Object.entries(state.accounts).map(([publicId, acc]) => ({
    publicId,
    username: nameOf.get(publicId) || (acc && acc.username) || publicId,
    account: acc,
    meta: ((local && local.accounts) || []).find((a) => a.publicId === publicId) || null,
  }));
}

/* ================= AI 程序来源（bug ①的修复） ================= */

function isProgram(p) {
  return !!p && typeof p === 'object' && !Array.isArray(p) && p.body !== undefined && typeof p.type === 'string';
}

function hashOfProgram(p) {
  try { return astMod.programHash(p); } catch (err) { return null; }
}

/* ---- 程序严格校验（2026-11-19）----
 * 用户实测：模型编造「强制释放」动作能过校验、ailab2 的程序把最外层「无限循环」整段删掉也过校验。
 * 现在 lab / 导入两侧都用 `ast.validate(..., {strict:true})`；导出侧先跑一次，不合法就不产出 bundle
 * （否则等于把非法程序运到正式服）。
 * `--repair root-loop` 提供一个**保语义**的迁移：把缺根循环的 body 顺序语句包进 `while(true){…}`，
 * 这正是 #/ai 编辑器 compile() 一直在做的包装（顶层 N 个积木 → 一个 forever 循环）。
 */
function rootLoopOf(program) {
  const body = program && program.body;
  const stmts = body && body.type === 'seq' && Array.isArray(body.statements) ? body.statements : null;
  const first = stmts ? stmts[0] : null;
  const isForever = !!first && first.type === 'loop' && first.kind === 'while'
    && first.cond && first.cond.type === 'literal' && first.cond.value === true;
  return { stmts, first, isForever, loopBody: isForever && first.body ? first.body : null };
}

function repairRootLoop(program, repairs) {
  const out = clone(program);
  const { stmts, isForever, loopBody } = rootLoopOf(out);
  if (isForever) {
    const inner = loopBody && loopBody.type === 'seq' && Array.isArray(loopBody.statements) ? loopBody.statements : null;
    if (!inner || inner.length === 0) {
      out.body.statements[0].body = { type: 'seq', statements: [{ type: 'action', name: 'wait' }] };
      repairs.push({ code: 'root_loop_body_wait', message: '根循环的循环体是空的：已补一个「等待」（否则服务端报 empty_root_loop）' });
    }
    return out;
  }
  const seq = (stmts || []).slice();
  const wrapped = {
    type: 'loop', kind: 'while', cond: { type: 'literal', value: true },
    body: { type: 'seq', statements: seq.length > 0 ? seq : [{ type: 'action', name: 'wait' }] },
  };
  out.body = { type: 'seq', statements: [wrapped] };
  repairs.push({
    code: 'root_loop_wrapped',
    message: `程序缺根循环（body 首条语句是 ${(stmts && stmts[0] && stmts[0].type) || '空'}）：已把 body 的 ${seq.length} 条语句包进「无限循环」`
      + '（与 #/ai 编辑器 compile() 的包装一致；顺序/分支语义不变）',
  });
  return out;
}

function checkProgram(program, opts) {
  const repairs = [];
  const strict0 = astMod.validate(program, TIER, { strict: true });
  let next = program;
  let strict = strict0;
  if (!strict0.ok && opts && opts.repairRootLoop) {
    const onlyRootIssue = strict0.errors.every((e) => e.code === 'missing_root_loop' || e.code === 'empty_root_loop');
    if (onlyRootIssue) {
      next = repairRootLoop(program, repairs);
      strict = astMod.validate(next, TIER, { strict: true });
    }
  }
  return {
    program: next,
    ok: strict.ok,
    firstPass: { ok: strict0.ok, errors: (strict0.errors || []).slice(0, 8) },
    errors: (strict.errors || []).slice(0, 8),
    warnings: strict.warnings || [],
    repairs,
  };
}

function pickProgram(acc) {
  const loadoutAi = acc && acc.loadout ? acc.loadout.ai : null;
  const aiProgram = acc && acc.ai ? acc.ai.program : null;
  const declared = acc && acc.ai ? acc.ai.programHash : null;
  const candidates = [
    { source: 'ai.program', program: aiProgram },
    { source: 'loadout.ai', program: loadoutAi },
    { source: 'standard.default', program: standard.defaultProgram() },
  ];
  let chosen = null;
  for (const c of candidates) {
    if (isProgram(c.program)) { chosen = c; break; }
  }
  const loadoutHash = isProgram(loadoutAi) ? hashOfProgram(loadoutAi) : null;
  const chosenHash = chosen ? hashOfProgram(chosen.program) : null;
  return {
    program: chosen ? chosen.program : null,
    source: chosen ? chosen.source : 'none',
    detail: {
      source: chosen ? chosen.source : 'none',   // 程序来源（ai.program / loadout.ai / standard.default）
      declaredHash: declared,             // ailab 侧 acc.ai.programHash（唯一权威的"我训练出来的是这个"）
      loadoutAiHash: loadoutHash,         // 旧实现用的那一份
      chosenHash,
      loadoutAiPresent: isProgram(loadoutAi),
      diverged: !!(loadoutHash && chosenHash && loadoutHash !== chosenHash),
      declaredMatchesChosen: !!(declared && chosenHash && declared === chosenHash),
    },
  };
}

/* ================= bundle 构建 ================= */

function standardWarehouseBuckets() {
  const wh = standard.standardWarehouse();
  return {
    role: wh.buckets.role || [],
    skill: wh.buckets.skill || [],
    rolePlugin: wh.buckets.rolePlugin || [],
    skillPlugin: wh.buckets.skillPlugin || [],
  };
}

function bucketOfItem(item) {
  switch (item && item.kind) {
    case 'role': return 'role';
    case 'skill': return 'skill';
    case 'rolePlugin': return 'rolePlugin';
    case 'skillPlugin': return 'skillPlugin';
    case 'aiNode': return 'aiNode';
    case 'package': return 'package';
    default: return 'misc';
  }
}

/**
 * 纯函数：给定 ailab 账号条目 → bundle（不写盘、不读 store）
 */
function buildBundle(input) {
  const o = input || {};
  const acc = o.account;
  if (!acc) throw new Error('buildBundle 需要 account');
  const username = o.username;

  /* ① 程序（权威顺序：acc.ai.program > loadout.ai > 默认）+ 严格校验（可 --repair root-loop） */
  const picked = pickProgram(acc);
  if (!picked.program) throw new Error('该账号既没有 acc.ai.program 也没有 loadout.ai（无可导出的 AI 程序）');
  const pc = checkProgram(picked.program, { repairRootLoop: o.repairRootLoop === true });
  if (!pc.ok) {
    const detail = pc.errors.map((e) => `${e.code} @ ${e.path}: ${e.message}`).join('\n  ');
    throw new Error(`AI 程序未通过严格校验（不产出 bundle；如只是缺根循环可加 --repair root-loop）：\n  ${detail}`);
  }
  const aiInfo = attachUiTree(pc.program);
  const program = aiInfo.program;
  const aiName = (acc.ai && acc.ai.name) || `${username} AI`;

  /* ② 配装目标：角色 1 + 技能 3（顺序即出战顺序），并对每个槽收集 ailab 的引脚 */
  const labLoadout = clone(acc.loadout) || {};
  if (!labLoadout.role || !labLoadout.role.uid) throw new Error('ailab 配装缺少角色（loadout.role.uid）');
  const skillList = Array.isArray(labLoadout.skills) ? labLoadout.skills : [];
  if (skillList.length !== 3) throw new Error(`ailab 配装技能必须恰 3 个（实际 ${skillList.length}）`);

  const targets = [{ uid: labLoadout.role.uid, kind: 'role', where: 'role' }];
  skillList.forEach((sk, i) => {
    if (!sk || !sk.uid) throw new Error(`ailab 配装缺少 skills[${i}].uid`);
    targets.push({ uid: sk.uid, kind: 'skill', where: `skills[${i}]` });
  });

  const pins = [];
  const pushPins = (src, where) => {
    const slots = src && Array.isArray(src.slots) ? src.slots : [];
    slots.forEach((s, i) => {
      const uid = s && typeof s.pluginUid === 'string' && s.pluginUid !== '' ? s.pluginUid : null;
      if (!uid) return;
      pins.push({ targetUid: src.uid, slotIndex: i, pluginUid: uid, where: `${where}.slots[${i}]` });
    });
  };
  pushPins(labLoadout.role, 'role');
  skillList.forEach((sk, i) => pushPins(sk, `skills[${i}]`));

  /* ③ 装配规划（全覆盖 + 逐条原因，绝不整体失败） */
  const buckets = standardWarehouseBuckets();
  const stdWh = itemsMod.emptyWarehouse();
  stdWh.buckets.role = clone(buckets.role);
  stdWh.buckets.skill = clone(buckets.skill);
  stdWh.buckets.rolePlugin = clone(buckets.rolePlugin);
  stdWh.buckets.skillPlugin = clone(buckets.skillPlugin);

  // 目标物品必须来自标准层（否则导入到正式服后引用的 uid 不存在）
  for (const t of targets) {
    const hit = [].concat(buckets.role, buckets.skill).some((it) => it && it.uid === t.uid);
    if (!hit) throw new Error(`ailab 配装引用的物品 ${t.uid} 不在 ailab 标准层清单里（无法导出）`);
  }

  const plan = planMod.planAssembly({
    warehouse: stdWh, targets, pins, autoplace: o.autoplace !== false, tier: TIER,
  });

  /* ④ 出装清单（默认全量标准层；--minimal 只带引用到的） */
  const neededUids = new Set();
  neededUids.add(targets[0].uid);
  for (const t of targets.slice(1)) neededUids.add(t.uid);
  for (const p of plan.placements) neededUids.add(p.pluginUid);
  const grantGroups = ['role', 'skill', 'rolePlugin', 'skillPlugin'];
  const items = [];
  for (const key of grantGroups) {
    for (const it of buckets[key]) {
      if (o.minimal === true && !neededUids.has(it.uid)) continue;
      items.push({ bucket: key, item: clone(it) });
    }
  }

  /* ⑤ 计划结果里的 loadout（真值来自规划仓库：槽引用与插件 equipped 一一对应） */
  const itemOf = (uid) => {
    for (const key of grantGroups) {
      const hit = plan.warehouse.buckets[key].find((x) => x && x.uid === uid);
      if (hit) return clone(hit);
    }
    return null;
  };
  const loadout = {
    role: itemOf(targets[0].uid),
    skills: targets.slice(1).map((t) => itemOf(t.uid)),
    ai: clone(program),
    aiId: AI_ID,
  };
  // 兜底：直接作用于规划仓库的防御性剔除（plan 已做过；这里再确认一次，保证 bundle 里的 loadout 合法）
  const pruned = loadoutMod.pruneDanglingPluginRefs
    ? loadoutMod.pruneDanglingPluginRefs(loadout, plan.warehouse)
    : { loadout, removed: [] };

  /* ⑥ 校验：正式校验器 + 对局实例化（"抽得到就打得了"） */
  const verification = verifyLoadout(pruned.loadout, plan.warehouse);
  // 积木树往返（验收口径）：treeFromProgram(program) 必须原样还原 program.ui
  verification.uiNodes = aiInfo.info.nodes;
  verification.uiRestore = aiInfo.info.uiRestore;
  verification.compileRoundTrip = aiInfo.info.compileRoundTrip;
  verification.uiWarnings = aiInfo.info.warnings;
  verification.programSource = picked.source;
  verification.programRepairs = pc.repairs;

  const now = o.now || nowIso();
  const bundle = {
    bundleVersion: BUNDLE_VERSION,
    kind: BUNDLE_KIND,
    meta: {
      createdAt: now,
      generator: { name: GENERATOR, bundleVersion: BUNDLE_VERSION },
      // 目标账号标识（playerId 允许为空：导入侧可用 publicId/username 定位，或 --create-if-missing 建号）
      account: {
        username,
        publicId: acc.publicId || null,
        playerId: acc.playerId || null,
        nickname: o.nickname || username,
        tier: o.tier || null,
        points: Number.isInteger(o.points) ? o.points : null,
      },
      source: {
        kind: 'ailab-state',
        // 只留文件名与内容 hash —— **不放绝对路径**（bundle 必须与目标机器无关）
        file: 'state.json',
        stateVersion: o.stateVersion === undefined ? null : o.stateVersion,
        stateUpdatedAt: o.stateUpdatedAt === undefined ? null : o.stateUpdatedAt,
        stateHash: o.stateHash || null,
        accountKey: acc.publicId || null,
        resolveVia: o.resolveVia || null,
        program: picked.detail,
        programCheck: {
          strictOk: pc.ok,
          repaired: pc.repairs,
          firstPassErrors: pc.firstPass.ok ? [] : pc.firstPass.errors.map((e) => ({ code: e.code, path: e.path, message: e.message })),
        },
        hashes: {
          programStored: astMod.programHash(program),          // 存档内那份（含 ui 树）的 hash
          programPureAst: hashOfProgram(picked.program),        // 纯 AST（去掉 ui）的 hash
          loadout: canonical.contentHash(pruned.loadout),
        },
      },
      counts: {
        items: items.length,
        placements: plan.placements.length,
        dropped: plan.dropped.length,
        unplaced: plan.unplaced.length,
        bySource: plan.stats.bySource,
      },
      options: {
        autoplace: o.autoplace !== false,
        minimal: o.minimal === true,
        tier: TIER,
        repairRootLoop: o.repairRootLoop === true,
      },
    },
    account: {
      username,
      publicId: acc.publicId || null,
      playerId: acc.playerId || null,
      nickname: o.nickname || username,
    },
    items,
    placements: plan.placements,
    dropped: plan.dropped.concat(pruned.removed.map((r) => ({
      where: r.where, pluginUid: r.uid, code: r.reason, message: 'loadout 悬空引用剔除（pruneDanglingPluginRefs）',
    }))),
    unplaced: plan.unplaced,
    warehousePlan: plan.targets,
    loadout: pruned.loadout,
    ai: {
      aiId: AI_ID,
      name: aiName,
      program,
      programHash: astMod.programHash(program),
      uiNodes: aiInfo.info.nodes,
      ui: program.ui || null,
    },
    config: {
      slotId: o.slot || DEFAULT_SLOT,
      name: o.name || `AI 试验配置（${username}）`,
      activate: true,
    },
    verification,
  };
  return bundle;
}

// 与服务端同一套校验：loadout.js 校验 + core/items 展开 + battle 实例化（"抽得到就打得了"）
function verifyLoadout(loadout, warehouse) {
  const v = loadoutMod.validateLoadout(loadout, { warehouse, tier: TIER });
  const out = { ok: false, loadoutOk: v.ok, loadoutErrors: (v.errors || []).slice(0, 8), instantiateOk: false, instantiateErrors: [] };
  if (!v.ok) return out;
  try {
    const battle = require('../battle.js');
    const built = battle.buildPlayer('p1', loadout, warehouse, TIER);
    out.instantiateOk = !!built.ok;
    out.instantiateErrors = (built.errors || []).slice(0, 8);
    if (built.ok) {
      try { require('../ai/runtime.js').destroyContext(built.ctx); } catch (e) { /* 释放失败不影响结论 */ }
    }
  } catch (err) {
    out.instantiateOk = false;
    out.instantiateErrors = [{ code: 'instantiate_threw', message: err && err.message ? err.message : String(err) }];
  }
  out.ok = out.loadoutOk && out.instantiateOk;
  return out;
}

/* ================= 导出一个账号 ================= */

function exportOne(opts, lab, resolved) {
  const acc = resolved.account;
  const bundle = buildBundle({
    account: acc, username: opts.username || resolved.username,
    slot: opts.slot, name: opts.name, minimal: opts.minimal, autoplace: opts.autoplace,
    repairRootLoop: opts.repairRootLoop === true,
    stateVersion: lab.state.version, stateUpdatedAt: lab.state.updatedAt,
    stateHash: lab.hash, resolveVia: resolved.source,
    tier: resolved.meta && resolved.meta.tier ? resolved.meta.tier : null,
  });
  const summary = summarize(bundle);
  summary.aiLab = { dir: 'runtime/ailab', file: 'state.json', stateHash: lab.hash, resolveVia: resolved.source };
  return { bundle, summary };
}

function summarize(b) {
  const s = {
    ok: b.verification.ok,
    bundleVersion: b.bundleVersion,
    kind: b.kind,
    createdAt: b.meta.createdAt,
    account: b.account,
    program: {
      source: b.meta.source.program.source,
      hash: b.ai.programHash,
      declared: b.meta.source.program.declaredHash,
      loadoutAiHash: b.meta.source.program.loadoutAiHash,
      diverged: b.meta.source.program.diverged,
      strictOk: b.meta.source.programCheck.strictOk,
      repairs: b.meta.source.programCheck.repaired,
      uiNodes: b.ai.uiNodes,
      uiRestore: b.verification.uiRestore,
      compileRoundTrip: b.verification.compileRoundTrip,
    },
    counts: b.meta.counts,
    placements: b.placements.map((p) => `${p.where} <- ${p.pluginId}（${p.source}）`),
    dropped: b.dropped.map((d) => `${d.where} ✗ ${d.pluginUid}：${d.code} ${d.message}`),
    unplacedTotal: b.unplaced.length,
    unplacedByCode: b.unplaced.reduce((acc, u) => { acc[u.code] = (acc[u.code] || 0) + 1; return acc; }, {}),
    loadout: {
      role: b.loadout.role && { uid: b.loadout.role.uid, templateId: b.loadout.role.templateId, plugins: (b.loadout.role.slots || []).filter((x) => x && x.pluginUid).length },
      skills: b.loadout.skills.map((sk) => ({ uid: sk.uid, templateId: sk.templateId, plugins: (sk.slots || []).filter((x) => x && x.pluginUid).length })),
      aiId: b.loadout.aiId,
    },
    verification: b.verification,
  };
  return s;
}

/* ================= 摘要打印 ================= */

function printSummary(s, opts, file) {
  const L = [];
  const p = (x) => L.push(x);
  p(`[export] 账号    ${s.account.username}（publicId=${s.account.publicId || '-'} / playerId=${s.account.playerId || '-'}）`);
  p(`[export] 程序    ${s.program.source}  hash=${s.program.hash}`);
  if (s.program.diverged) {
    p(`[export]         ⚠ loadout.ai（旧实现用的那份）与权威程序不一致：loadout.ai=${s.program.loadoutAiHash}`);
    p('[export]           已按 acc.ai.program 导出（这正是 ailab3 导出错误程序的根因）');
  }
  p(`[export] 积木树  ${s.program.uiNodes} 个节点 · treeFromProgram 原样还原=${s.program.uiRestore}`
    + ` · 编译回路一致=${s.program.compileRoundTrip}`);
  if (s.program.repairs && s.program.repairs.length > 0) {
    for (const r of s.program.repairs) p(`[export] 程序修复 ${r.code}：${r.message}`);
  }
  p(`[export] 物品    ${s.counts.items} 件（装配 ${s.counts.placements} / 剔除 ${s.counts.dropped} / 未落位 ${s.counts.unplaced}）`);
  p(`[export] 装配明细（${s.counts.placements}）：`);
  for (const line of s.placements) p(`            ${line}`);
  if (s.dropped.length > 0) {
    p(`[export] 从 loadout 剔除（${s.dropped.length}）：`);
    for (const line of s.dropped) p(`            ${line}`);
  }
  const byCode = s.unplacedByCode;
  const keys = Object.keys(byCode);
  if (keys.length > 0) {
    p(`[export] 未落位（${s.unplacedTotal}）按原因：${keys.map((k) => `${k}=${byCode[k]}`).join(' / ')}`);
  }
  p(`[export] 出战配置 ${s.loadout.role.templateId}（${s.loadout.role.plugins} 插件）+ `
    + s.loadout.skills.map((x) => `${x.templateId}(${x.plugins})`).join(' / '));
  p(`[export] 计划校验 ${s.verification.ok ? '通过' : '未通过'}`
    + (s.verification.ok ? '（loadout 合法 + 可实例化）' : ` loadoutOk=${s.verification.loadoutOk} instantiateOk=${s.verification.instantiateOk}`));
  if (!s.verification.ok) {
    for (const e of (s.verification.loadoutErrors || []).slice(0, 4)) p(`            loadout: ${e.code} ${e.message}`);
    for (const e of (s.verification.instantiateErrors || []).slice(0, 4)) p(`            instantiate: ${e.code} ${e.message}`);
  }
  if (file) p(`[export] bundle   ${file}`);
  else p('[export] （未写 bundle：--dry-run 或未给 --bundle/--out）');
  p('');
  p('[export] 下一步（在正式服机器上，先停服务再导入 —— store 是单进程锁）：');
  p(`  node server/ailab/import.js --bundle ${file || '<bundle>'} --dry-run`);
  p(`  node server/ailab/import.js --bundle ${file || '<bundle>'}`);
  return L.join('\n');
}

/* ================= CLI ================= */

function defaultBundlePath(username) {
  return path.join('out', `${username}.bundle.json`);
}

async function cliAction(argv) {
  const opts = parseArgs(argv);
  if (opts.help) { usage(); return 0; }
  if (!opts.username && !opts.all) throw new Error('缺少 --username（或 --all 批量导出）');

  const labDir = aiLabDirOf(opts);
  const lab = loadLabState(labDir);

  const jobs = [];
  if (opts.all) {
    for (const entry of listLabAccounts(lab.state, lab.file)) {
      jobs.push({ username: entry.username, account: entry.account, source: opts.aiLabDir ? 'state.accounts' : 'accounts.local.json', meta: entry.meta });
    }
  } else {
    const r = resolveLabAccount(lab.state, lab.file, opts.username);
    if (!r.account) throw new Error(`ailab 存档里找不到用户名 ${opts.username}（${path.basename(lab.file)}）`);
    jobs.push({ username: opts.username, account: r.account, source: r.source, meta: r.meta });
  }

  const results = [];
  for (const job of jobs) {
    const { bundle, summary } = exportOne(opts, lab, job);
    summary.ok = summary.ok && true;
    let file = null;
    if (!opts.dryRun) {
      if (opts.all) {
        const dir = opts.out || path.join('out');
        file = path.join(dir, `${job.username}.bundle.json`);
      } else {
        file = opts.bundle || opts.out || defaultBundlePath(job.username);
      }
      fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
    }
    results.push({ summary, file });
    console.log(printSummary(summary, opts, file ? path.resolve(file) : null));
    if (jobs.length > 1) console.log('');
  }

  if (opts.json) {
    fs.mkdirSync(path.dirname(path.resolve(opts.json)), { recursive: true });
    fs.writeFileSync(opts.json, `${JSON.stringify(results.map((r) => ({ file: r.file, summary: r.summary })), null, 2)}\n`, 'utf8');
    console.log(`[export] 摘要已写入 ${path.resolve(opts.json)}`);
  }
  const bad = results.filter((r) => !r.summary.ok);
  if (bad.length > 0) {
    console.error(`[export] ${bad.length}/${results.length} 个账号的"计划校验"未通过（bundle 仍写出，但导入会被拒）：`
      + bad.map((r) => r.summary.account.username).join(', '));
    return 1;
  }
  return 0;
}

if (require.main === module) {
  cliAction(process.argv).then((code) => {
    if (code) process.exitCode = code;
  }).catch((err) => {
    console.error(`[export] 失败：${err && err.message ? err.message : String(err)}`);
    if (err && err.code === 'store_locked') {
      console.error('[export] 提示：本命令不需要 store。若看到这条，说明有人把它接回了存储路径（不该发生）。');
    }
    process.exitCode = 1;
  });
}

module.exports = {
  buildBundle, summarize, pickProgram, attachUiTree, loadAiModel, loadLabState,
  resolveLabAccount, listLabAccounts, verifyLoadout, exportOne,
  BUNDLE_VERSION, BUNDLE_KIND, AI_ID, TIER, DEFAULT_SLOT, bucketOfItem,
};
