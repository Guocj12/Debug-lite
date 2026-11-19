'use strict';
/* server/ailab/seed.js —— AI 试验账号池的可重复种子脚本（用户口径：`node server/ailab/seed.js --count 8 --reset`）
 *
 * 只走 **HTTP**（不直接开存储）：因为正式服务在跑，单进程存储锁归它；脚本通过
 * `/api/v1/auth/{register,login}` + `/api/v1/ai-lab/seed` 完成开户与初始化。
 *
 * 用法：
 *   node server/ailab/seed.js --count 8 --reset
 *   node server/ailab/seed.js --count 8 --base http://127.0.0.1:3000 --password 'AilabPass123'
 *   node server/ailab/seed.js --count 0 --reset            # 只清空池（不建号）
 *
 * 参数：
 *   --count N        账号数（默认 8；0 = 只清空）
 *   --reset          先清空旧池（旧的 ailab 账号从试验存档移除；**正式账号本体不受影响**）
 *   --prefix P       用户名前缀（默认 ailab；账号名 = P + i）
 *   --password P     统一密码（默认 AilabPass123；也读环境变量 AI_LAB_PASSWORD）
 *   --base URL       服务地址（默认 http://127.0.0.1:3000；也读 AI_LAB_BASE）
 *   --out FILE       写出账号清单（默认 runtime/ailab/accounts.local.json；'none' = 不写）
 *
 * 每个账号的初始状态（用户口径）：
 *   · ailab: true 标记；全部物品（11 角色 / 4 技能 / 63 插件，绿品质标准属性）+ 无限 AI 节点；
 *   · 默认 AI = 无限循环【等待】；默认配装 = role_bal + 近战/平射/定点，无插件。
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BASE = process.env.AI_LAB_BASE || 'http://127.0.0.1:3000';
const DEFAULT_PASSWORD = process.env.AI_LAB_PASSWORD || 'AilabPass123';
const DEFAULT_PREFIX = 'ailab';
// 用户 2026-11-19 口径：账号数默认 3，且 skill1 **必须打散**（近战 / 平射 / 定点 各一个）
const PRIMARY_ROTATION = Object.freeze(['skill_melee', 'skill_straight', 'skill_vertical']);

function parseArgs(argv) {
  const out = { count: 3, reset: false, prefix: DEFAULT_PREFIX, password: DEFAULT_PASSWORD, base: DEFAULT_BASE, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      return argv[i];
    };
    if (a === '--count') out.count = Number(next());
    else if (a === '--reset') out.reset = true;
    else if (a === '--prefix') out.prefix = String(next());
    else if (a === '--password') out.password = String(next());
    else if (a === '--base') out.base = String(next());
    else if (a === '--out') out.out = String(next());
    else if (a === '--help' || a === '-h') out.help = true;
  }
  if (!Number.isInteger(out.count) || out.count < 0) out.count = 8;
  return out;
}

async function call(base, method, urlPath, body, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    json = null;
  }
  return { status: res.status, json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 正式 auth 有 IP 级限速（service-config.rateLimitPerMinute=10 次/分，register/login 都计数）。
// 种子脚本主动限速：每次 auth 调用后停 PACE_MS，保证 8 个号能稳定建完（约 60~100s）。
const PACE_MS = Number(process.env.AI_LAB_PACE_MS || 6200);
const RATE_RETRY_MS = 8000;
const MAX_ATTEMPTS = 14;

function codeOf(r) {
  if (!r || !r.json) return null;
  if (r.json.error && r.json.error.code) return r.json.error.code;
  return r.json.code || null;
}
function messageOf(r) {
  if (!r || !r.json) return '';
  if (r.json.error) return r.json.error.message || '';
  return '';
}
function isRateLimited(r) {
  const code = codeOf(r);
  return r.status === 429 || code === 'too_many_attempts' || code === 'rate_limited';
}

async function postAuth(base, urlPath, body) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const r = await call(base, 'POST', urlPath, body);
    if (isRateLimited(r)) {
      await sleep(RATE_RETRY_MS);
      continue;
    }
    await sleep(PACE_MS);
    return r;
  }
  return { status: 429, json: { error: { code: 'too_many_attempts', message: '重试多次仍被限速' } } };
}

async function loginOrRegister(base, username, password, nickname, preferLogin) {
  const tryLogin = async () => {
    const r = await postAuth(base, '/api/v1/auth/login', { username, password });
    if (r.status === 200 && r.json && r.json.ok) {
      return { ok: true, created: false, token: r.json.data.token, publicId: r.json.data.publicId };
    }
    return { ok: false, code: codeOf(r) || `http_${r.status}`, message: messageOf(r) };
  };
  const tryRegister = async () => {
    const r = await postAuth(base, '/api/v1/auth/register', { username, password, nickname });
    if (r.status === 200 && r.json && r.json.ok) {
      return { ok: true, created: true, token: r.json.data.token, publicId: r.json.data.publicId };
    }
    return { ok: false, code: codeOf(r) || `http_${r.status}`, message: messageOf(r) };
  };

  if (preferLogin) {
    const l = await tryLogin();
    if (l.ok) return l;
    if (l.code !== 'invalid_credentials') return l;
    return tryRegister();
  }
  const reg = await tryRegister();
  if (reg.ok) return reg;
  if (reg.code === 'username_taken') {
    const l = await tryLogin();
    if (l.ok) return l;
    return { ok: false, code: 'password_mismatch', message: `账号 ${username} 已存在但密码不匹配（用 --password 指定原密码，或换 --prefix）` };
  }
  return reg;
}

function defaultOutPath() {
  return path.join(__dirname, '..', '..', 'runtime', 'ailab', 'accounts.local.json');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`用法: node server/ailab/seed.js --count 8 --reset [--base URL] [--password PW] [--prefix P] [--out FILE]\n`);
    return 0;
  }
  const base = args.base.replace(/\/+$/, '');
  process.stdout.write(`[seed] base=${base} count=${args.count} reset=${args.reset} prefix=${args.prefix}\n`);

  const health = await call(base, 'GET', '/api/v1/health', undefined);
  if (health.status !== 200) {
    process.stderr.write(`[seed] 服务不可用：GET /api/v1/health → ${health.status}\n`);
    return 2;
  }

  const accounts = [];
  // 复用上次的账号清单（可重复执行）：已存在的用户名优先登录（少一次 auth 调用，少撞限速）
  const outFileEarly = args.out === 'none' ? null : path.resolve(args.out || defaultOutPath());
  let previous = null;
  try {
    previous = outFileEarly ? JSON.parse(fs.readFileSync(outFileEarly, 'utf8')) : null;
  } catch (e) {
    previous = null;
  }
  const known = new Set(((previous && previous.accounts) || []).map((a) => a.username));

  for (let i = 1; i <= args.count; i += 1) {
    const username = `${args.prefix}${i}`;
    const r = await loginOrRegister(base, username, args.password, username, known.has(username));
    if (!r.ok) {
      process.stderr.write(`[seed] ${username} 失败：${r.code} ${r.message || ''}\n`);
      return 3;
    }
    accounts.push({ index: i, username, password: args.password, publicId: r.publicId, token: r.token, created: r.created });
    process.stdout.write(`[seed] ${username} ${r.created ? '新建' : '既有'} publicId=${r.publicId}\n`);
  }

  const pool = accounts.map((a) => a.publicId);
  // 逐个账号调用 /ai-lab/seed：第一个请求带 replacePool=true → 先清空旧池（用户口径"账号可随时清空重建"）
  //   同时下发**初始配装**：skill1 按 近战/平射/定点 轮转（3 个账号正好各一个），其余两个技能槽放另两种。
  for (let i = 0; i < accounts.length; i += 1) {
    const a = accounts[i];
    const primary = PRIMARY_ROTATION[i % PRIMARY_ROTATION.length];
    const rest = PRIMARY_ROTATION.filter((x) => x !== primary);
    const body = {
      reset: true,
      loadout: {
        role: 'role_bal',
        skills: [primary, ...rest],
        rolePlugins: [],
        skillPlugins: [[], [], []],
      },
    };
    if (pool.length > 0) {
      body.pool = pool;
      if (i === 0) body.replacePool = true;
    }
    const r = await call(base, 'POST', '/api/v1/ai-lab/seed', body, a.token);
    if (!(r.status === 200 && r.json && r.json.ok)) {
      process.stderr.write(`[seed] 初始化 ${a.username} 失败：${r.status} ${JSON.stringify(r.json && r.json.error)}\n`);
      return 4;
    }
    a.primarySkill = primary;
    a.programHash = r.json.data.ai.programHash;
    a.warehouse = r.json.data.warehouseCounts;
    process.stdout.write(`[seed] ${a.username} 初始配装 skill1=${primary} skills=${JSON.stringify([primary, ...rest])}\n`);
  }
  // count=0 + reset：清空池（用一个临时账号不行，故单独提示）
  if (args.count === 0 && args.reset) {
    process.stdout.write('[seed] count=0：未建新号（清空池请至少保留 1 个账号调用 /ai-lab/seed?replacePool=true）\n');
  }

  const summary = {
    base,
    generatedAt: new Date().toISOString(),
    password: args.password,
    accounts: accounts.map((a) => ({ username: a.username, password: a.password, publicId: a.publicId, primarySkill: a.primarySkill, programHash: a.programHash, warehouse: a.warehouse })),
  };
  const outFile = outFileEarly;
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    process.stdout.write(`[seed] 账号清单已写：${outFile}\n`);
  }
  process.stdout.write(`[seed] 就绪：${accounts.length} 个账号在池内，一轮将对 ${accounts.length * (accounts.length - 1) / 2} 场\n`);
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  process.stderr.write(`[seed] 异常：${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
