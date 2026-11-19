#!/usr/bin/env node
/* tools/ai-player/play.mjs —— 让 LLM 当玩家跑平衡数据（工具调用循环）
 *
 * 用法：
 *   DEEPSEEK_API_KEY=sk-... node tools/ai-player/play.mjs --accounts 3 --rounds 2
 *   node tools/ai-player/play.mjs --accounts 3 --rounds 2 --dry-run     # 不调模型，用确定性假模型跑通链路
 *
 * 参数：
 *   --accounts N      参与账号数（默认 3；从 runtime/ailab/accounts.local.json 取）
 *   --rounds N        轮数（默认 2）
 *   --base URL        服务地址（默认 http://127.0.0.1:3000）
 *   --model NAME      模型（默认 deepseek-chat）
 *   --http-timeout MS 单次 HTTP 超时（默认 180000；**仅工程健壮性**，不是对模型的迭代约束）
 *   --out DIR         日志目录（默认 F:/Game/dny/_review/ailab/llm-<ts>）
 *   --dry-run         不调用外部 API，用确定性假模型验证链路（产物标 dry-run，不作为 LLM 数据）
 *
 * 环境变量：DEEPSEEK_API_KEY（**只从环境读，绝不写入仓库**）、AI_LAB_BASE、AI_LAB_ACCOUNTS_FILE
 *
 * 交互模型（用户口径）：**迭代次数不设限**——模型想改几次改几次，只有它自己调用 `finish` 才停。
 *   本脚本不设工具调用次数 / 墙钟 / token 上限；只有"单次 HTTP 超时"与"连续多次不使用工具"两种
 *   进程级保护（防止 socket 挂死），二者都不是对模型迭代次数的约束。
 *
 *   每轮的工具循环：
 *     loop { 模型返回工具调用 → 执行 → 把服务端返回原文回给模型 } 直到 finish
 *   工具（全部在服务端实现）：
 *     get_state()                        → GET  /api/v1/ai-lab/me
 *     list_plugins()                     → GET  /api/v1/ai-lab/plugins（63 件插件 + 当前可装空槽）
 *     preview_loadout({roleId,skills,plugins,autoPlace}) → POST /api/v1/ai-lab/loadout/preview（只校验不落库）
 *     set_loadout({...})                 → PUT  /api/v1/ai-lab/loadout?auto=1（落库）
 *     validate_program({program})        → POST /api/v1/ai-lab/validate（只校验）
 *     set_program({program})             → PUT  /api/v1/ai-lab/program（落库，与配装无关）
 *     spar({opponentId?,seed?})          → POST /api/v1/ai-lab/spar（真打一场，不写轮次/战绩）
 *     finish({reason})                   → 结束本轮
 *
 * 记录：每次工具调用与返回逐条落盘 `_review/ailab/<run>/trace-<account>.jsonl`。
 * 输出：只报事实（迭代了几次、每次改了什么、报错原文、最终状态、对局实际命中/伤害、token/耗时），
 *       不做"通过/不通过"判定。
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_BASE = process.env.AI_LAB_BASE || 'http://127.0.0.1:3000';
const DEFAULT_ACCOUNTS_FILE = process.env.AI_LAB_ACCOUNTS_FILE || 'runtime/ailab/accounts.local.json';
const DEFAULT_OUT = 'F:/Game/dny/_review/ailab';
const MODEL = 'deepseek-chat';
const API_URL = 'https://api.deepseek.com/chat/completions';
const SKILL_ROTATION = ['skill_melee', 'skill_straight', 'skill_vertical'];
const TOOL_RESULT_CLIP = 20000;   // 回给模型的单条工具结果上限（只防超大响应撑爆上下文）
const NO_TOOL_ABORT = 4;          // 连续 N 次不使用工具 → 进程级中止（防挂死，不是迭代上限）
const TRACE_CLIP = 12000;         // trace 里每条结果的留存长度

/* ---------------- 参数 ---------------- */
function parseArgs(argv) {
  const o = { accounts: 3, rounds: 2, base: DEFAULT_BASE, model: MODEL, httpTimeout: 180000, out: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => { i += 1; return argv[i]; };
    if (a === '--accounts') o.accounts = Number(next());
    else if (a === '--rounds') o.rounds = Number(next());
    else if (a === '--base') o.base = String(next());
    else if (a === '--model') o.model = String(next());
    else if (a === '--http-timeout') o.httpTimeout = Number(next());
    else if (a === '--out') o.out = String(next());
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  if (!Number.isInteger(o.accounts) || o.accounts < 2) o.accounts = 3;
  if (!Number.isInteger(o.rounds) || o.rounds < 1) o.rounds = 2;
  if (!Number.isFinite(o.httpTimeout) || o.httpTimeout < 1000) o.httpTimeout = 180000;
  o.base = o.base.replace(/\/+$/, '');
  o.out = path.resolve(o.out || path.join(DEFAULT_OUT, `llm-${new Date().toISOString().replace(/[:.]/g, '-')}`));
  return o;
}

/* ---------------- HTTP（带单次超时，纯工程保护） ---------------- */
async function api(base, method, urlPath, body, token, timeoutMs) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${urlPath}`, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || 60000),
  });
  let text = '';
  try { text = await res.text(); } catch { text = ''; }
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 账号 ---------------- */
function accountsFileOf() {
  const p = path.resolve(DEFAULT_ACCOUNTS_FILE);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

async function loginWithBackoff(o, username, password, log) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const r = await api(o.base, 'POST', '/api/v1/auth/login', { username, password }, undefined, 30000);
    const code = r.json && r.json.error ? r.json.error.code : (r.json && r.json.code);
    if (r.status === 429 || code === 'too_many_attempts' || code === 'rate_limited') {
      log(`[play] 登录 ${username} 被限速（${r.status}），20s 后重试（第 ${attempt}/4 次）`);
      await sleep(20000);
      continue;
    }
    return r;
  }
  return api(o.base, 'POST', '/api/v1/auth/login', { username, password }, undefined, 30000);
}

async function loginAll(o, log) {
  const file = accountsFileOf();
  if (!file || !Array.isArray(file.accounts) || file.accounts.length === 0) {
    throw new Error(`找不到账号清单 ${DEFAULT_ACCOUNTS_FILE}：请先跑 node server/ailab/seed.js --count ${o.accounts} --reset`);
  }
  const picked = file.accounts.slice(0, o.accounts);
  const out = [];
  for (const a of picked) {
    const r = await loginWithBackoff(o, a.username, a.password, log);
    if (!(r.status === 200 && r.json && r.json.ok)) {
      throw new Error(`登录失败 ${a.username}: ${r.status} ${JSON.stringify(r.json && r.json.error)}`);
    }
    out.push({ username: a.username, publicId: r.json.data.publicId, token: r.json.data.token, primarySkill: a.primarySkill || null });
    log(`登录 ${a.username} publicId=${r.json.data.publicId}${a.primarySkill ? ` skill1=${a.primarySkill}` : ''}`);
  }
  return out;
}

/* ---------------- 提示词 ---------------- */
function renderHandbook(mechanics) {
  const parts = [];
  for (const sec of mechanics) {
    parts.push(`## ${sec.title}`);
    for (const item of sec.items) parts.push(`- ${item.text}（来源：${item.source}）`);
    parts.push('');
  }
  return parts.join('\n');
}

// 角色/技能只给"挑东西必需"的一行摘要；63 件插件明细走 list_plugins 工具（省 prompt，且那里有"当前能装哪个槽"）
function renderActors(cat) {
  const L = [];
  L.push('### 角色（role；roleId 用 templateId）');
  for (const r of cat.roles) L.push(`- ${r.templateId}｜槽=[${r.slots.map((s) => s.type).join(',')}]｜点数=${r.pluginPoints}｜五维=${JSON.stringify(r.stats)}`);
  L.push('### 技能（skills；skills[0..2] = skill1..skill3 的动作槽）');
  for (const s of cat.skills) L.push(`- ${s.templateId}｜类型=${s.type}｜槽=[${s.slots.map((x) => x.type).join(',')}]｜参数=${JSON.stringify(s.params)}`);
  if (cat.slotSupply) {
    L.push('### 槽位供给实况（数据事实）');
    L.push(`- ${cat.slotSupply.skill.note}`);
    L.push(`- 角色：每角色 ${JSON.stringify(cat.slotSupply.role.slotsPerRole)} 槽 / 点数 ${JSON.stringify(cat.slotSupply.role.pluginPoints)}；角色插件 ${cat.slotSupply.role.rolePlugins} 件`);
  }
  L.push('### 插件明细请调用 list_plugins()');
  return L.join('\n');
}

function sysPrompt() {
  return [
    '你是一个战斗引擎的玩家，通过**工具调用**自主迭代，直到你觉得满意为止。',
    '',
    '## 可以反复试，不必一次做完',
    '没有次数限制：你想改几次就改几次，只有你调用 finish 才结束这一轮。',
    '典型的小步迭代：get_state() 看现状 → preview_loadout() 试一个改动（只校验不落库）→ 看 errors/unplaced 再改一点 →',
    '觉得可以就叫 set_loadout() 落库；程序同理 validate_program() → set_program()；想验证效果就 spar() 真打一场。',
    '每次工具调用都会把**服务端返回原文**（逐条错误、错误里的 slotReport 槽清单）回给你，照着改即可。一次只改一个插件或一个节目完全可以。',
    '',
    '## 语言约束（硬性；违反会被服务端**拒绝**，不是警告）',
    '程序是一个 AST：`{type:"program", version:2, body}`。**不允许发明节点类型、动作名或字段**——不在下面两张表里的，一律 400 拒绝。',
    '',
    '### 节点类型（唯一合法的 16 种 type）',
    '`seq` `literal` `get` `var` `set` `getVar` `arith` `cmp` `action` `if` `loop` `break` `random` `logic` `function` `call`',
    '（写 `{type:"forceCast"}` 这种编造类型 → `unknown_node` 错误。字段也只能用该类型规定的那些，多写一个字段 → `unknown_field`。）',
    '',
    '### 动作表（唯一合法的 action.name）',
    '`move_left` / `move_right` / `dodge_left` / `dodge_right` / `wait` / `defend` / `turn` / `skill:skill1` / `skill:skill2` / `skill:skill3`',
    '（写 `强制释放` 这种编造动作 → `unknown_action` 错误，报错里会带上这张完整表。注意是 `skill:skill1` 不是 `skill1`。）',
    '',
    '### 程序结构（固定形状，不可省略）',
    '根必须是**无限循环**，且不可删除、不可替换：',
    '```json',
    '{"type":"program","version":2,"body":{"type":"seq","statements":[',
    '  {"type":"loop","kind":"while","cond":{"type":"literal","value":true},',
    '   "body":{"type":"seq","statements":[ /* 你的逻辑写这里，不能为空 */ ]}}]}}',
    '```',
    '少了这个根循环 → `missing_root_loop` 错误（"程序根必须是无限循环（loop while true），不能被删除"）；循环体空 → `empty_root_loop`。',
    '',
    '## 工具与字段',
    '- get_state()：当前存档（角色/技能每个槽的类型与已装插件、角色剩余点数、当前 AI 程序与 programHash）。无参数。',
    '- list_plugins()：全部插件。rolePlugins[]: {id, slot（能进哪种角色槽）, cost（点数）, fits（当前角色能进的空槽下标）, affix}；',
    '  generalPlugins[]: {id, fits{skillN:[槽下标]}, affix}；exclusivePlugins[]: {id, for（适用的技能类型）, fits{...}, affix}。无参数。',
    '  提交时 plugins 里写 id。fits 为空/缺键 = 现在装不进去。',
    '- preview_loadout({roleId?, skills?, plugins?, autoPlace?})：只校验不落库。roleId=角色模板 id；skills=恰好 3 个技能模板 id（顺序即 skill1..3）；',
    '  plugins=插件 id 平铺列表；autoPlace=true 表示"服务端按槽类型自动分配，装不下的进 unplaced 且不影响其它部分"（推荐）。',
    '  返回 {ok, errors, unplaced, placed, effective}：effective 里能看到每个插件落在哪个槽（slotIndex/slotType）。',
    '- set_loadout(同 preview_loadout 的参数)：落库。只有这个调用才会改变存档里的配装。',
    '- validate_program({program})：只校验 AI 程序（AST v2，见手册第 14 节）。返回 {ok, errors, warnings, programHash, stats}。',
    '- set_program({program})：落库 AI 程序。它与配装完全无关（配装失败不影响程序，反之亦然）。',
    '- spar({opponentId?, seed?})：跟指定对手**真打一场**（不写轮次、不写战绩），返回胜负/帧数/双方伤害/事件计数/你方关键事件。',
    '  opponentId 用池内账号的 publicId 或 username；不给则默认池内第一个对手。seed 可复现同一场。',
    '  spar 用的是当前已落库的配装+程序（loadout/program 参数可做临时覆盖，覆盖不落库）。',
    '- finish({reason})：结束本轮并说明你最终提交了什么。',
    '',
    '## 规则',
    '- 只通过工具调用表达动作；不要在正文里写"我打算…"代替调用。',
    '- 想改配装就 set_loadout（或先 preview_loadout 试）；想改程序就 set_program（或先 validate_program 试）。',
    '- 遇到报错就把报错原文当输入继续改，不要重复提交完全相同的内容。',
    '- 满意后调用 finish。',
  ].join('\n');
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_state',
      description: '读取当前存档状态：角色/技能每个槽的类型与已装插件、角色剩余点数、当前 AI 程序与 programHash。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_plugins',
      description: '列出全部插件：id / 槽类型 / 点数 / 词条，以及在当前配装下能进角色与 3 个技能的哪些空槽。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_loadout',
      description: '只校验不落库：按 roleId/skills/plugins/autoPlace 预演配装，返回 ok/errors/unplaced/placed/effective。',
      parameters: {
        type: 'object',
        properties: {
          roleId: { type: 'string', description: '角色模板 id，如 role_bal、role_spc_atk' },
          skills: { type: 'array', items: { type: 'string' }, description: '恰好 3 个技能模板 id，顺序 = skill1/skill2/skill3' },
          plugins: { type: 'array', items: { type: 'string' }, description: '插件 id 的平铺列表（autoPlace=true 时由服务端按槽类型分配）' },
          autoPlace: { type: 'boolean', description: 'true = 服务端自动分配插件到合法空槽（推荐）；false/省略 = 严格模式' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_loadout',
      description: '落库配装（与 preview_loadout 同一套校验）。成功返回 effective（每个插件落在哪个槽）。',
      parameters: {
        type: 'object',
        properties: {
          roleId: { type: 'string', description: '角色模板 id' },
          skills: { type: 'array', items: { type: 'string' }, description: '恰好 3 个技能模板 id' },
          plugins: { type: 'array', items: { type: 'string' }, description: '插件 id 的平铺列表' },
          autoPlace: { type: 'boolean', description: 'true = 服务端自动分配（推荐）' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'validate_program',
      description: '只校验 AI 程序（AST v2），不落库。返回 ok/errors/warnings/programHash/stats。',
      parameters: {
        type: 'object',
        properties: { program: { type: 'object', description: 'AST v2：{"version":2,"type":"program","body":<seq>}' } },
        required: ['program'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_program',
      description: '落库 AI 程序（与配装完全无关）。返回 programHash。',
      parameters: {
        type: 'object',
        properties: { program: { type: 'object', description: 'AST v2 程序' }, name: { type: 'string', description: '这次改动的短说明' } },
        required: ['program'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'spar',
      description: '跟指定对手真打一场（不写轮次/战绩），返回胜负/帧数/伤害/事件计数/你方关键事件。'
        + '用的是**当前已落库**的配装与程序（本工具不接受 loadout/program 覆盖参数；要试新配置先 set_loadout / set_program 落库）。',
      parameters: {
        type: 'object',
        properties: {
          opponentId: { type: 'string', description: '池内对手的 publicId 或 username；省略=池内第一个对手' },
          seed: { type: 'integer', description: '随机种子（可复现同一场）' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish',
      description: '结束本轮，并说明最终提交状态。',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: '你这一轮做了什么、为什么在这里停' } },
        required: ['reason'],
        additionalProperties: false,
      },
    },
  },
];

function buildUserPrompt(o, ctx) {
  const me = ctx.me;
  const slotsOf = (item) => (item && Array.isArray(item.slots) ? item.slots.map((s, i) => `${i}:${s.type}${s.pluginUid ? `=${s.pluginUid}` : ''}`).join(', ') : '无');
  const user = [];
  user.push('# 引擎参考手册（全量机制，按固定顺序枚举；不含打法建议）');
  user.push(renderHandbook(ctx.manifest.mechanics));
  user.push('# 可用角色与技能（插件明细用 list_plugins()）');
  user.push(renderActors(ctx.catalog));
  user.push(`# 你的账号
publicId=${me.publicId}
当前配装：role=${me.loadout.role && me.loadout.role.templateId}；skills=${JSON.stringify(me.loadout.skills.map((s) => s.templateId))}
  角色槽：${slotsOf(me.loadout.role)}（点数 ${me.loadout.role ? `${me.loadout.role.pluginPoints}` : '?'}）
  技能槽：${JSON.stringify(me.loadout.skills.map((s, i) => `skill${i + 1}(${s.templateId}: ${slotsOf(s)})`))}
当前 AI programHash=${me.ai.programHash}
当前 AI 程序：${JSON.stringify(me.ai.program)}`);
  if (ctx.pool && ctx.pool.length > 0) {
    user.push(`# 池内对手（spar 可用）
${ctx.pool.map((p) => `- ${p.publicId}（${p.username || '?'}）role=${p.role} skills=${JSON.stringify(p.skills)} programHash=${(p.programHash || '').slice(0, 8)}`).join('\n')}`);
  }
  if (ctx.prev) {
    user.push('# 上一轮你打出来的结果（服务端事件流摘要）');
    user.push(ctx.prev.text);
  }
  user.push(`# 本轮任务
第 ${ctx.round} 轮 / 共 ${o.rounds} 轮。用工具自主迭代（次数不限）：可以只改一个插件或一个节目，反复 preview/validate/spar；满意后 set_loadout / set_program 落库，最后 finish(reason)。`);
  return user.join('\n\n');
}

/* ---------------- 模型调用（工具模式，带单次超时） ---------------- */
async function callModel(o, messages, stats) {
  if (o.dryRun) return callDryRun(o, messages, stats);
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error('缺少 DEEPSEEK_API_KEY（只从环境变量读取）');
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const t0 = Date.now();
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: o.model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.6, max_tokens: 8000, stream: false }),
        signal: AbortSignal.timeout(o.httpTimeout),
      });
      const ms = Date.now() - t0;
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) throw new Error(`DeepSeek 调用失败 ${res.status}: ${JSON.stringify(json).slice(0, 500)}`);
      const usage = json.usage || {};
      stats.calls += 1;
      stats.ms += ms;
      stats.promptTokens += usage.prompt_tokens || 0;
      stats.completionTokens += usage.completion_tokens || 0;
      const msg = (json.choices && json.choices[0] && json.choices[0].message) ? json.choices[0].message : {};
      return {
        ms,
        content: typeof msg.content === 'string' ? msg.content : '',
        toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
        usage: { prompt: usage.prompt_tokens || 0, completion: usage.completion_tokens || 0 },
        model: json.model || o.model,
      };
    } catch (e) {
      lastErr = e;
      const timedOut = e && (e.name === 'TimeoutError' || /aborted|timeout/i.test(String(e.message)));
      process.stderr.write(`[play] 模型调用异常（第 ${attempt}/2 次，耗时 ${Date.now() - t0}ms）：${e && e.message ? e.message : e}${timedOut ? '（单次请求超时）' : ''}\n`);
      if (attempt === 2) throw e;
      await sleep(3000);
    }
  }
  throw lastErr || new Error('模型调用失败');
}

// dry-run 假模型：脚本化的"小步迭代"，只用来验证工具循环链路（不是 LLM 数据）
let dryPlan = [];
function dryScriptFor(ctx) {
  const primary = ctx.me.loadout.skills[0].templateId;
  const others = SKILL_ROTATION.filter((x) => x !== primary);
  const even = ctx.round % 2 === 0;
  const plugins = even ? ['rp_atk_pct', 'rp_def_flat', 'sk_mult'] : ['rp_hp_flat', 'sk_cd_down'];
  const program = {
    version: 2,
    type: 'program',
    body: {
      type: 'seq',
      statements: [{
        type: 'loop', kind: 'while', cond: { type: 'literal', value: true },
        body: {
          type: 'seq',
          statements: [{
            type: 'if',
            cond: { type: 'cmp', op: '<=', left: { type: 'arith', op: '-', left: { type: 'get', path: 'enemy.x' }, right: { type: 'get', path: 'self.x' } }, right: { type: 'literal', value: even ? 2 : 1 } },
            then: { type: 'seq', statements: [{ type: 'action', name: 'skill:skill1' }] },
            else: { type: 'seq', statements: [{ type: 'action', name: even ? 'dodge_right' : 'move_right' }] },
          }],
        },
      }],
    },
  };
  return [
    { name: 'get_state', args: {} },
    { name: 'list_plugins', args: {} },
    { name: 'preview_loadout', args: { autoPlace: true, roleId: even ? 'role_spc_atk' : 'role_bal', skills: [primary, ...others], plugins } },
    { name: 'set_loadout', args: { autoPlace: true, roleId: even ? 'role_spc_atk' : 'role_bal', skills: [primary, ...others], plugins } },
    { name: 'validate_program', args: { program } },
    { name: 'set_program', args: { program, name: `dry-run R${ctx.round}` } },
    { name: 'spar', args: { seed: 1000 + ctx.round } },
    { name: 'finish', args: { reason: `dry-run round ${ctx.round}` } },
  ];
}

function callDryRun(o, messages, stats) {
  const done = messages.filter((m) => m.role === 'tool').length;
  stats.calls += 1;
  const step = dryPlan[done];
  if (!step) return { ms: 1, content: '（dry-run 脚本已结束）', toolCalls: [], usage: { prompt: 0, completion: 0 }, model: 'dry-run' };
  return {
    ms: 1, content: '',
    toolCalls: [{ id: `drycall_${done + 1}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.args) } }],
    usage: { prompt: 0, completion: 0 }, model: 'dry-run',
  };
}

/* ---------------- 工具执行（全部打到服务端端点） ---------------- */
function refOf(x) {
  if (typeof x === 'string' && x !== '') return x;
  if (x && typeof x === 'object') {
    if (typeof x.templateId === 'string' && x.templateId !== '') return x.templateId;
    if (typeof x.uid === 'string' && x.uid !== '') return x.uid;
    if (typeof x.id === 'string' && x.id !== '') return x.id;
  }
  return null;
}

function normalizeLoadoutArgs(args, baseline) {
  const a = args && typeof args === 'object' ? args : {};
  const roleId = refOf(a.roleId) || refOf(a.role) || (baseline ? baseline.roleId : 'role_bal');
  let skills = Array.isArray(a.skills) ? a.skills.map(refOf).filter(Boolean) : [];
  if (skills.length > 3) skills = skills.slice(0, 3);
  if (skills.length < 3 && baseline) {
    const fill = baseline.skills.filter((x) => !skills.includes(x));
    while (skills.length < 3 && fill.length > 0) skills.push(fill.shift());
  }
  const plugins = [];
  const push = (x) => { const r = refOf(x); if (r && !plugins.includes(r)) plugins.push(r); };
  if (Array.isArray(a.plugins)) a.plugins.forEach(push);
  if (Array.isArray(a.rolePlugins)) a.rolePlugins.forEach(push);
  if (Array.isArray(a.skillPlugins)) for (const g of a.skillPlugins) if (Array.isArray(g)) g.forEach(push);
  return { autoPlace: a.autoPlace !== false, roleId, skills, plugins };
}

function seedBaseline(acct) {
  const primary = SKILL_ROTATION.includes(acct.primarySkill) ? acct.primarySkill : 'skill_melee';
  return { autoPlace: true, roleId: 'role_bal', skills: [primary, ...SKILL_ROTATION.filter((x) => x !== primary)], plugins: [] };
}

const baselines = new Map();
function baselineOf(acct) {
  if (!baselines.has(acct.publicId)) baselines.set(acct.publicId, seedBaseline(acct));
  return baselines.get(acct.publicId);
}

function unplacedSummary(list) {
  const byCode = {};
  for (const u of list || []) byCode[u.code] = (byCode[u.code] || 0) + 1;
  return byCode;
}

async function executeTool(o, acct, ctx, commit, name, args) {
  const token = acct.token;
  const baseline = baselineOf(acct);
  switch (name) {
    case 'get_state': {
      const r = await api(o.base, 'GET', '/api/v1/ai-lab/me', undefined, token, 60000);
      if (!r.json || !r.json.ok) return { ok: false, text: r.text.slice(0, 2000) };
      const d = r.json.data;
      const slotLine = (item) => (item && Array.isArray(item.slots) ? item.slots.map((s, i) => `${i}:${s.type}${s.pluginUid ? `=${String(s.pluginUid).replace(/^lab_plugin_/, '')}` : '（空）'}`) : []);
      return {
        ok: true,
        text: JSON.stringify({
          publicId: d.publicId,
          role: d.loadout.role ? { templateId: d.loadout.role.templateId, pluginPoints: d.loadout.role.pluginPoints, slots: slotLine(d.loadout.role) } : null,
          skills: (d.loadout.skills || []).map((s) => ({ slot: s.slot, templateId: s.templateId, type: s.type, slots: slotLine(s) })),
          programHash: d.ai.programHash,
          program: d.ai.program,
          programStats: d.ai.stats,
        }),
      };
    }
    case 'list_plugins': {
      const r = await api(o.base, 'GET', '/api/v1/ai-lab/plugins', undefined, token, 60000);
      if (!r.json || !r.json.ok) return { ok: false, text: r.text.slice(0, 2000) };
      return { ok: true, text: JSON.stringify(r.json.data) };
    }
    case 'preview_loadout':
    case 'set_loadout': {
      const intent = normalizeLoadoutArgs(args, baseline);
      if (name === 'preview_loadout') {
        const r = await api(o.base, 'POST', '/api/v1/ai-lab/loadout/preview', intent, token, 60000);
        if (!r.json) return { ok: false, text: r.text.slice(0, 2000) };
        const d = r.json.data || {};
        const ok = r.json.ok === true && d.ok === true;
        commit.previewOk += 1;
        const out = {
          ok, stored: false, autoPlace: intent.autoPlace,
          errors: (d.errors || []).slice(0, 8),
          unplacedCount: (d.unplaced || []).length, unplacedByCode: unplacedSummary(d.unplaced),
          unplaced: (d.unplaced || []).slice(0, 10),
          placed: d.placed || [], effective: d.effective || null,
        };
        if (ok && intent.plugins.length > 0 && (d.placed || []).length === 0) {
          out.note = `你给的 ${intent.plugins.length} 个插件一个都没装进去（见 unplacedByCode）。先 list_plugins() 拿真实 id。`;
        }
        return { ok, text: JSON.stringify(out) };
      }
      const r = await api(o.base, 'PUT', '/api/v1/ai-lab/loadout?auto=1', intent, token, 60000);
      if (!r.json) return { ok: false, text: r.text.slice(0, 2000) };
      if (!(r.status === 200 && r.json.ok)) return { ok: false, text: r.text.slice(0, 6000) };
      commit.setLoadoutCount += 1;
      commit.loadoutSig = loadoutSig(r.json.data.effective);
      commit.loadoutHistory.push({ at: new Date().toISOString(), intent, effective: r.json.data.effective, unplacedByCode: unplacedSummary(r.json.data.unplaced) });
      return {
        ok: true,
        text: JSON.stringify({
          ok: true, stored: true,
          unplacedCount: (r.json.data.unplaced || []).length, unplacedByCode: unplacedSummary(r.json.data.unplaced),
          placed: r.json.data.placed || [], effective: r.json.data.effective,
        }),
      };
    }
    case 'validate_program': {
      let program = args && args.program;
      if (!program) {
        // 实测（2026-11-19 真 DeepSeek）：模型有时发来空参数 `{}`（想校验"当前程序"）→ 早期版本直接回
        // missing_program，白烧 11 次调用。这里改为**校验当前存档程序**并如实说明"你没给 program"。
        const me = await api(o.base, 'GET', '/api/v1/ai-lab/me', undefined, token, 60000);
        const stored = me.json && me.json.ok ? me.json.data.ai.program : null;
        if (!stored) return { ok: false, text: JSON.stringify({ ok: false, error: { code: 'missing_program', message: '缺少 program 参数（必须是 AST v2 对象），且存档里也没有程序' } }) };
        const r0 = await api(o.base, 'POST', '/api/v1/ai-lab/validate', { program: stored }, token, 60000);
        const d0 = (r0.json && r0.json.data) || {};
        const ok0 = r0.json && r0.json.ok === true && d0.ai && d0.ai.ok === true;
        return { ok: ok0, text: JSON.stringify({ ok: ok0, stored: false, note: '你没有给 program 参数，已改为校验**当前存档**里的程序（要校验新程序请在 program 参数里给出 AST）', ai: d0.ai || null }) };
      }
      const r = await api(o.base, 'POST', '/api/v1/ai-lab/validate', { program }, token, 60000);
      if (!r.json) return { ok: false, text: r.text.slice(0, 2000) };
      const d = r.json.data || {};
      const ok = r.json.ok === true && d.ai && d.ai.ok === true;
      return { ok, text: JSON.stringify({ ok, stored: false, ai: d.ai || null }) };
    }
    case 'set_program': {
      const program = args && args.program;
      if (!program) return { ok: false, text: JSON.stringify({ ok: false, error: { code: 'missing_program', message: '缺少 program 参数（必须是 AST v2 对象）' } }) };
      const r = await api(o.base, 'PUT', '/api/v1/ai-lab/program', { name: (args && args.name) || `R${ctx.round}`, program }, token, 60000);
      if (!r.json) return { ok: false, text: r.text.slice(0, 2000) };
      if (!(r.status === 200 && r.json.ok)) return { ok: false, text: r.text.slice(0, 6000) };
      commit.setProgramCount += 1;
      commit.programHash = r.json.data.programHash;
      commit.programHistory.push({ at: new Date().toISOString(), name: (args && args.name) || null, programHash: r.json.data.programHash, nodes: r.json.data.stats ? r.json.data.stats.nodes : null, program });
      return { ok: true, text: JSON.stringify({ ok: true, stored: true, programHash: r.json.data.programHash, stats: r.json.data.stats, warnings: r.json.data.warnings || [] }) };
    }
    case 'spar': {
      const body = {};
      if (args && typeof args.opponentId === 'string' && args.opponentId !== '') body.opponentId = args.opponentId;
      if (args && Number.isInteger(args.seed)) body.seed = args.seed;
      const r = await api(o.base, 'POST', '/api/v1/ai-lab/spar', body, token, 120000);
      if (!r.json) return { ok: false, text: r.text.slice(0, 2000) };
      if (!(r.status === 200 && r.json.ok)) return { ok: false, text: r.text.slice(0, 6000) };
      commit.spars += 1;
      commit.sparHistory.push({ opponent: r.json.data.opponent && r.json.data.opponent.publicId, winner: r.json.data.winner, ticks: r.json.data.ticks, damage: r.json.data.damage });
      return { ok: true, text: JSON.stringify(r.json.data) };
    }
    default:
      return { ok: false, text: JSON.stringify({ ok: false, error: { code: 'unknown_tool', message: `未知工具 ${name}；可用：get_state / list_plugins / preview_loadout / set_loadout / validate_program / set_program / spar / finish` } }) };
  }
}

/* ---------------- 签名 / diff ---------------- */
function loadoutSig(effective) {
  if (!effective) return null;
  const slotsOf = (item) => (item && Array.isArray(item.slots) ? item.slots.filter((s) => s.occupied).map((s) => `${s.type}:${s.pluginId}`) : []);
  return {
    role: effective.role ? `${effective.role.templateId} [${slotsOf(effective.role).join(', ')}]` : null,
    skills: (effective.skills || []).map((s) => `${s.templateId} [${slotsOf(s).join(', ')}]`),
    pluginsPlaced: effective.totals ? effective.totals.pluginsPlaced : null,
    pointsUsed: effective.totals ? effective.totals.pointsUsed : null,
  };
}

function diffOf(before, after) {
  if (!before || !after) return ['（缺一侧签名，无法对比）'];
  const out = [];
  if (before.role !== after.role) out.push(`role: ${before.role} → ${after.role}`);
  const n = Math.max(before.skills.length, after.skills.length);
  for (let i = 0; i < n; i += 1) if (before.skills[i] !== after.skills[i]) out.push(`skills[${i}]: ${before.skills[i]} → ${after.skills[i]}`);
  if (before.pluginsPlaced !== after.pluginsPlaced) out.push(`插件落位数: ${before.pluginsPlaced} → ${after.pluginsPlaced}`);
  if (before.pointsUsed !== after.pointsUsed) out.push(`角色点数占用: ${before.pointsUsed} → ${after.pointsUsed}`);
  return out;
}

function summarizeArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'set_loadout' || name === 'preview_loadout') {
    return `role=${args.roleId || args.role || '-'} skills=${JSON.stringify(args.skills || [])} plugins(${(args.plugins || []).length})=${JSON.stringify((args.plugins || []).slice(0, 8))} auto=${args.autoPlace !== false}`;
  }
  if (name === 'validate_program' || name === 'set_program') return args.program ? `program(${JSON.stringify(args.program).length}B)` : '（无 program）';
  if (name === 'spar') return `opponent=${args.opponentId || '(默认)'} seed=${args.seed === undefined ? '(随机)' : args.seed}`;
  if (name === 'finish') return String(args.reason || '').slice(0, 120);
  return JSON.stringify(args).slice(0, 120);
}

function appendTrace(tracePath, obj) {
  try {
    const copy = Object.assign({ ts: new Date().toISOString() }, obj);
    if (typeof copy.result === 'string') copy.result = copy.result.slice(0, TRACE_CLIP);
    fs.appendFileSync(tracePath, `${JSON.stringify(copy)}\n`, 'utf8');
  } catch { /* 追写失败不影响主流程 */ }
}

/* ---------------- 工具循环（不设迭代上限，只有 finish 才停） ---------------- */
async function agentLoop(o, acct, ctx, stats, log, tracePath, round) {
  const commit = {
    setLoadoutCount: 0, setProgramCount: 0, previewOk: 0, spars: 0,
    loadoutSig: null, programHash: null,
    loadoutHistory: [], programHistory: [], sparHistory: [],
  };
  const toolLog = [];
  dryPlan = dryScriptFor(ctx);
  const messages = [
    { role: 'system', content: sysPrompt() },
    { role: 'user', content: buildUserPrompt(o, ctx) },
  ];
  let finishReason = null;
  let stopReason = null;
  let noToolStreak = 0;
  let iterations = 0;

  while (true) {
    const resp = await callModel(o, messages, stats);
    iterations += 1;

    if (!resp.toolCalls || resp.toolCalls.length === 0) {
      messages.push({ role: 'assistant', content: resp.content || '（空）' });
      noToolStreak += 1;
      appendTrace(tracePath, { round, iter: iterations, kind: 'no-tool', content: (resp.content || '').slice(0, 1200), usage: resp.usage });
      if (noToolStreak >= NO_TOOL_ABORT) { stopReason = `模型连续 ${NO_TOOL_ABORT} 次未使用工具（进程级保护）`; break; }
      messages.push({
        role: 'user',
        content: `请继续通过工具调用推进（get_state / list_plugins / preview_loadout / set_loadout / validate_program / set_program / spar）；满意后调用 finish(reason)。`,
      });
      continue;
    }
    noToolStreak = 0;

    messages.push({
      role: 'assistant',
      content: resp.content || '',
      tool_calls: resp.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } })),
    });

    let finished = false;
    for (const tc of resp.toolCalls) {
      const name = tc.function && tc.function.name ? tc.function.name : 'unknown';
      let args = null;
      try { args = JSON.parse(tc.function && tc.function.arguments ? tc.function.arguments : '{}'); } catch { args = null; }
      if (name === 'finish') {
        finishReason = args && typeof args.reason === 'string' ? args.reason : '（未给理由）';
        messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ ok: true, finished: true, reason: finishReason }) });
        appendTrace(tracePath, { round, iter: iterations, tool: 'finish', args, ok: true });
        toolLog.push({ iter: iterations, tool: 'finish', args: summarizeArgs('finish', args), ok: true, result: finishReason.slice(0, 300) });
        finished = true;
        break;
      }
      let result;
      try {
        result = await executeTool(o, acct, ctx, commit, name, args);
      } catch (e) {
        result = { ok: false, text: JSON.stringify({ ok: false, error: { code: 'tool_exception', message: String(e && e.message ? e.message : e) } }) };
      }
      const clipped = result.text.slice(0, TOOL_RESULT_CLIP);
      messages.push({ role: 'tool', tool_call_id: tc.id, content: clipped });
      toolLog.push({ iter: iterations, tool: name, args: summarizeArgs(name, args), ok: result.ok, result: clipped.slice(0, 600) });
      appendTrace(tracePath, { round, iter: iterations, tool: name, args, ok: result.ok, result: clipped, usage: resp.usage });
      log(`[play] R${round} ${acct.username} #${iterations} ${name}(${summarizeArgs(name, args)}) → ${result.ok ? 'OK' : 'FAIL'}${result.ok ? '' : `：${clipped.slice(0, 200)}`}`);
    }
    if (finished) break;
  }

  /* 循环结束：以**服务端存档**为准做终局校验（不信模型自述） */
  const v = await api(o.base, 'POST', '/api/v1/ai-lab/validate', {}, acct.token, 60000);
  const vd = (v.json && v.json.data) || {};
  const loadoutValid = !!(vd.loadout && vd.loadout.ok);
  const programValid = !!(vd.ai && vd.ai.ok);
  const me = await api(o.base, 'GET', '/api/v1/ai-lab/me', undefined, acct.token, 60000);
  let finalState = null;
  if (me.json && me.json.ok) {
    const d = me.json.data;
    const slotOf = (item) => (item && Array.isArray(item.slots) ? item.slots.filter((s) => s.pluginUid).map((s) => `${s.type}:${String(s.pluginUid).replace(/^lab_plugin_/, '')}`) : []);
    finalState = {
      role: d.loadout.role ? `${d.loadout.role.templateId} [${slotOf(d.loadout.role).join(', ')}]` : null,
      skills: (d.loadout.skills || []).map((s) => `${s.templateId} [${slotOf(s).join(', ')}]`),
      programHash: d.ai.programHash,
      program: d.ai.program,
      loadoutSig: {
        role: d.loadout.role ? `${d.loadout.role.templateId} [${slotOf(d.loadout.role).join(', ')}]` : null,
        skills: (d.loadout.skills || []).map((s) => `${s.templateId} [${slotOf(s).join(', ')}]`),
        pluginsPlaced: null, pointsUsed: null,
      },
    };
  }
  commit.loadoutSig = commit.loadoutSig || (finalState ? finalState.loadoutSig : null);
  return {
    commit, toolLog, finishReason, stopReason, iterations,
    loadoutCommitted: commit.setLoadoutCount > 0,
    programCommitted: commit.setProgramCount > 0,
    loadoutValid, programValid, finalState,
    finalProgramHash: commit.programHash || (finalState ? finalState.programHash : null),
  };
}

/* ---------------- 事件摘要（给下一轮用；不拉 frames） ---------------- */
function summarizeEvents(events, selfSide) {
  const counts = {};
  const key = [];
  let dealtHits = 0;
  let takenHits = 0;
  let dealtDmg = 0;
  let takenDmg = 0;
  for (const e of events) {
    const k = `${e.type}${e.reason ? '/' + e.reason : ''}${e.outcome ? '/' + e.outcome : ''}`;
    counts[k] = (counts[k] || 0) + 1;
    if (['hit', 'base_hit', 'collision_damage', 'dot', 'thorns'].includes(e.type)) {
      if (e.side === selfSide) { dealtHits += 1; dealtDmg += e.damage || 0; }
      if (e.targetSide === selfSide) { takenHits += 1; takenDmg += e.damage || 0; }
    }
    if ((e.side === selfSide) && ['cast_attempt', 'cast', 'action_invalid'].includes(e.type) && key.length < 8) {
      key.push(`t${e.t} ${e.type}${e.reason ? ` reason=${e.reason}` : ''}${e.skill ? ` skill=${e.skill}` : ''}${e.action ? ` action=${e.action}` : ''}`);
    }
  }
  return { counts, key, dealtHits, takenHits, dealtDmg, takenDmg };
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const logLines = [];
  const log = (s) => { logLines.push(s); process.stdout.write(`${s}\n`); };
  if (o.help) {
    process.stdout.write('用法: DEEPSEEK_API_KEY=... node tools/ai-player/play.mjs --accounts 3 --rounds 2 [--dry-run] [--http-timeout 180000]\n');
    return 0;
  }
  fs.mkdirSync(o.out, { recursive: true });
  log(`[play] base=${o.base} accounts=${o.accounts} rounds=${o.rounds} model=${o.model} dryRun=${o.dryRun}`);
  log(`[play] 迭代不设上限（只有模型自己 finish 才停）；唯一保护：单次 HTTP 超时 ${o.httpTimeout}ms`);

  const health = await api(o.base, 'GET', '/api/v1/health', undefined, undefined, 30000);
  if (health.status !== 200) throw new Error(`服务不可用：${o.base}/api/v1/health → ${health.status}`);

  const accounts = await loginAll(o, log);
  const manifestRes = await api(o.base, 'GET', '/api/v1/ai-lab/manifest', undefined, accounts[0].token, 60000);
  const catalogRes = await api(o.base, 'GET', '/api/v1/ai-lab/catalog', undefined, accounts[0].token, 60000);
  if (!(manifestRes.status === 200 && catalogRes.status === 200)) throw new Error('拉取 manifest/catalog 失败');
  const manifest = manifestRes.json.data;
  const catalog = catalogRes.json.data;
  log(`[play] manifest v${manifest.version} dataVersion=${manifest.dataVersion} 手册 ${manifest.mechanics.length} 节；catalog 角色 ${catalog.counts.roles} / 技能 ${catalog.counts.skills} / 插件 ${catalog.counts.plugins}`);
  fs.writeFileSync(path.join(o.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(o.out, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

  const stats = { calls: 0, ms: 0, promptTokens: 0, completionTokens: 0 };
  const tracePaths = new Map(accounts.map((a) => [a.publicId, path.join(o.out, `trace-${a.username}.jsonl`)]));
  for (const p of tracePaths.values()) fs.writeFileSync(p, '', 'utf8');

  const per = new Map(accounts.map((a) => [a.publicId, { username: a.username, rounds: [] }]));
  const rounds = [];
  let prevByAccount = new Map();

  for (let round = 1; round <= o.rounds; round += 1) {
    const roundT0 = Date.now();
    for (const acct of accounts) {
      const meRes = await api(o.base, 'GET', '/api/v1/ai-lab/me', undefined, acct.token, 60000);
      const me = meRes.json.data;
      const poolRes = await api(o.base, 'GET', '/api/v1/ai-lab/pool', undefined, acct.token, 60000);
      const pool = ((poolRes.json && poolRes.json.data && poolRes.json.data.pool) || []).filter((p) => p.publicId !== acct.publicId);
      const ctx = { manifest, catalog, me, round, prev: prevByAccount.get(acct.publicId) || null, pool };
      const loopT0 = Date.now();
      const res = await agentLoop(o, acct, ctx, stats, log, tracePaths.get(acct.publicId), round);
      const rec = per.get(acct.publicId);
      rec.rounds.push({
        round,
        wallMs: Date.now() - loopT0,
        iterations: res.iterations,
        toolCalls: res.toolLog.length,
        previews: res.commit.previewOk,
        setLoadoutCount: res.commit.setLoadoutCount,
        setProgramCount: res.commit.setProgramCount,
        spars: res.commit.spars,
        loadoutCommitted: res.loadoutCommitted,
        programCommitted: res.programCommitted,
        loadoutValid: res.loadoutValid,
        programValid: res.programValid,
        finishReason: res.finishReason,
        stopReason: res.stopReason,
        loadoutHistory: res.commit.loadoutHistory,
        programHistory: res.commit.programHistory.map((h) => ({ at: h.at, name: h.name, programHash: h.programHash, nodes: h.nodes })),
        sparHistory: res.commit.sparHistory,
        finalState: res.finalState,
        loadoutSig: res.commit.loadoutSig,
        programHash: res.finalProgramHash,
        tools: res.toolLog,
        failedTools: res.toolLog.filter((x) => x.ok === false).map((x) => ({ tool: x.tool, args: x.args, error: x.result })),
      });
      log(`[play] R${round} ${acct.username} 循环结束：迭代 ${res.iterations} 次 / 工具调用 ${res.toolLog.length} 次 / set_loadout ${res.commit.setLoadoutCount} / set_program ${res.commit.setProgramCount} / spar ${res.commit.spars} / stop=${res.stopReason || 'finish'}`);
    }

    const rr = await api(o.base, 'POST', '/api/v1/ai-lab/round', {}, accounts[0].token, 120000);
    if (!(rr.status === 200 && rr.json && rr.json.ok)) throw new Error(`跑轮失败：${rr.text.slice(0, 800)}`);
    const roundData = rr.json.data;
    rounds.push({ round, roundId: roundData.roundId, seed: roundData.seed, durationMs: roundData.durationMs, matchCount: roundData.matchCount, matches: roundData.matches });
    log(`[play] R${round} roundId=${roundData.roundId} seed=${roundData.seed} 场次=${roundData.matchCount} 引擎耗时=${roundData.durationMs}ms 本轮墙钟=${Date.now() - roundT0}ms`);

    const nextPrev = new Map();
    const poolRes2 = await api(o.base, 'GET', '/api/v1/ai-lab/pool', undefined, accounts[0].token, 60000);
    const poolAll = (poolRes2.json && poolRes2.json.data && poolRes2.json.data.pool) || [];
    for (const acct of accounts) {
      const mine = roundData.matches.filter((m) => m.a === acct.publicId || m.b === acct.publicId);
      const lines = [];
      const fights = [];
      let wins = 0; let losses = 0; let draws = 0;
      for (const m of mine) {
        const selfSide = m.a === acct.publicId ? 'a' : 'b';
        const oppId = selfSide === 'a' ? m.b : m.a;
        const opp = poolAll.find((p) => p.publicId === oppId) || {};
        const ev = await api(o.base, 'GET', `/api/v1/ai-lab/match/${m.matchId}/events`, undefined, acct.token, 60000);
        const events = (ev.json && ev.json.data && ev.json.data.events) || [];
        const sum = summarizeEvents(events, selfSide);
        const outcome = m.winner === 'draw' ? 'draw' : (m.winner === selfSide ? 'win' : 'loss');
        if (outcome === 'win') wins += 1; else if (outcome === 'loss') losses += 1; else draws += 1;
        fights.push({
          matchId: m.matchId, opponent: opp.username || oppId, opponentRole: opp.role || null, opponentSkills: opp.skills || [],
          opponentProgramHash: opp.programHash || null,
          outcome, ticks: m.ticks,
          dealtHits: sum.dealtHits, dealtDmg: sum.dealtDmg, takenHits: sum.takenHits, takenDmg: sum.takenDmg,
          zeroHit: sum.dealtHits === 0, counts: sum.counts, keyEvents: sum.key,
        });
        lines.push([
          `- 对 ${opp.username || oppId}（对方 role=${opp.role || '?'} skills=${JSON.stringify(opp.skills || [])} programHash=${(opp.programHash || '').slice(0, 8)}）`,
          `  结果=${outcome} ticks=${m.ticks}；你方命中 ${sum.dealtHits} 次造成 ${sum.dealtDmg} 伤害；被命中 ${sum.takenHits} 次承受 ${sum.takenDmg}`,
          `  事件计数=${JSON.stringify(sum.counts)}`,
          `  你方关键事件=${JSON.stringify(sum.key)}`,
        ].join('\n'));
      }
      const rec = per.get(acct.publicId);
      const last = rec.rounds[rec.rounds.length - 1];
      last.results = { wins, losses, draws };
      last.fights = fights;
      nextPrev.set(acct.publicId, {
        text: `${lines.join('\n') || '（本轮无对局）'}
- 本轮你提交：set_loadout ${last.setLoadoutCount} 次 / set_program ${last.setProgramCount} 次 / spar ${last.spars} 次；终局服务端校验 loadout=${last.loadoutValid} program=${last.programValid}；programHash=${(last.programHash || '').slice(0, 8) || '-'}`,
      });
    }
    prevByAccount = nextPrev;
    fs.writeFileSync(path.join(o.out, `round-${round}.json`), `${JSON.stringify({ round, roundData, accounts: [...per.values()].map((v) => ({ username: v.username, round: v.rounds[v.rounds.length - 1] })) }, null, 2)}\n`, 'utf8');
  }

  /* ---------------- 事实汇总（不做通过/不通过判定） ---------------- */
  const changed = [];
  for (const acct of accounts) {
    const rec = per.get(acct.publicId);
    const first = rec.rounds[0] || {};
    const last = rec.rounds[rec.rounds.length - 1] || {};
    changed.push({
      username: acct.username,
      publicId: acct.publicId,
      perRound: rec.rounds.map((r) => ({
        round: r.round, wallMs: r.wallMs, iterations: r.iterations, toolCalls: r.toolCalls,
        previews: r.previews, setLoadoutCount: r.setLoadoutCount, setProgramCount: r.setProgramCount, spars: r.spars,
        loadoutCommitted: r.loadoutCommitted, programCommitted: r.programCommitted,
        loadoutValid: r.loadoutValid, programValid: r.programValid,
        finishReason: r.finishReason, stopReason: r.stopReason,
        finalLoadout: r.finalState ? { role: r.finalState.role, skills: r.finalState.skills } : null,
        finalProgramHash: r.finalState ? r.finalState.programHash : null,
        loadoutHistory: r.loadoutHistory.map((h) => ({ at: h.at, roleId: h.intent.roleId, skills: h.intent.skills, plugins: h.intent.plugins, unplacedByCode: h.unplacedByCode, effective: h.effective ? loadoutSig(h.effective) : null })),
        programHistory: r.programHistory,
        sparHistory: r.sparHistory,
        fights: r.fights || [],
        results: r.results || null,
        failedTools: r.failedTools,
        tools: r.tools,
      })),
      round1: first.loadoutSig || null,
      roundLast: last.loadoutSig || null,
      loadoutDiff: diffOf(first.loadoutSig, last.loadoutSig),
      programHashRound1: first.programHash || null,
      programHashRoundLast: last.programHash || null,
      tracePath: tracePaths.get(acct.publicId),
    });
  }
  const report = {
    mode: o.dryRun ? 'dry-run（假模型，仅验证链路，不是 LLM 数据）' : 'deepseek（工具调用循环）',
    base: o.base, model: o.model, rounds: o.rounds,
    accounts: accounts.map((a) => ({ username: a.username, publicId: a.publicId, primarySkill: a.primarySkill })),
    totals: {
      modelCalls: stats.calls,
      promptTokens: stats.promptTokens,
      completionTokens: stats.completionTokens,
      totalTokens: stats.promptTokens + stats.completionTokens,
      modelMs: stats.ms,
      wallMs: Date.now() - t0,
    },
    rounds_detail: rounds.map((r) => ({ round: r.round, roundId: r.roundId, seed: r.seed, matchCount: r.matchCount, engineMs: r.durationMs })),
    accounts_detail: changed,
  };
  fs.writeFileSync(path.join(o.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(o.out, 'play.log'), `${logLines.join('\n')}\n`, 'utf8');

  const p = (s) => process.stdout.write(`${s}\n`);
  p('\n===== 事实汇总（不做通过/不通过判定） =====');
  p(`模式=${report.mode} 模型=${o.model}`);
  p(`模型调用=${stats.calls} prompt_tokens=${stats.promptTokens} completion_tokens=${stats.completionTokens} total=${report.totals.totalTokens} 模型耗时=${stats.ms}ms 墙钟=${report.totals.wallMs}ms`);
  for (const c of changed) {
    p(`\n${c.username}（${c.publicId}）`);
    for (const r of c.perRound) {
      p(`  R${r.round}：迭代 ${r.iterations} 次（模型调用）／工具调用 ${r.toolCalls} 次／preview ${r.previews}／set_loadout ${r.setLoadoutCount}／set_program ${r.setProgramCount}／spar ${r.spars}；墙钟 ${r.wallMs}ms；stop=${r.stopReason || 'finish'}`);
      if (r.finishReason) p(`     finish 原话：${String(r.finishReason).replace(/\s+/g, ' ').slice(0, 500)}`);
      if (r.loadoutHistory.length > 0) {
        for (const h of r.loadoutHistory) p(`     set_loadout OK ← role=${h.roleId} skills=${JSON.stringify(h.skills)} plugins(${h.plugins.length})=${JSON.stringify(h.plugins)}${Object.keys(h.unplacedByCode).length ? ` unplaced=${JSON.stringify(h.unplacedByCode)}` : ''}`);
      } else p('     set_loadout：本轮没有成功落库过配装');
      if (r.programHistory.length > 0) {
        for (const h of r.programHistory) p(`     set_program OK ← ${h.name || '(无名)'} hash=${String(h.programHash).slice(0, 12)} nodes=${h.nodes}`);
      } else p('     set_program：本轮没有成功落库过程序');
      if (r.finalLoadout) p(`     终局服务端状态：role=${r.finalLoadout.role}；skills=${JSON.stringify(r.finalLoadout.skills)}；programHash=${String(r.finalProgramHash || '').slice(0, 12)}；校验 loadout=${r.loadoutValid} program=${r.programValid}`);
      if (r.sparHistory.length > 0) p(`     spar 记录：${r.sparHistory.map((s) => `${s.opponent}→${s.winner}(t${s.ticks},造成${s.damage ? s.damage.youDealt : '?'}/承受${s.damage ? s.damage.youTaken : '?'})`).join('; ')}`);
      for (const f of r.fights) {
        p(`     对局 ${f.matchId} vs ${f.opponent}（${f.opponentRole}）：${f.outcome} ticks=${f.ticks}；命中 ${f.dealtHits} 次/${f.dealtDmg} 伤害；被命中 ${f.takenHits} 次/${f.takenDmg} 伤害；零命中=${f.zeroHit}`);
      }
      if (r.failedTools.length > 0) {
        p(`     本轮失败的工具调用 ${r.failedTools.length} 次（前 6 条原文）：`);
        for (const f of r.failedTools.slice(0, 6)) p(`       ${f.tool}(${f.args}) → ${String(f.error).replace(/\s+/g, ' ').slice(0, 260)}`);
      }
    }
    p(`  第1轮 vs 最后一轮 配装差异：${c.loadoutDiff.join('；')}`);
    p(`  第1轮 vs 最后一轮 程序 hash：${String(c.programHashRound1 || '-').slice(0, 12)} → ${String(c.programHashRoundLast || '-').slice(0, 12)}`);
    p(`  trace：${c.tracePath}`);
  }
  p(`\n报告：${path.join(o.out, 'report.json')}`);
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  process.stderr.write(`[play] 失败：${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
