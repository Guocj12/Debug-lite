#!/usr/bin/env node
/* tools/ai-check.mjs —— 战斗 AI 程序离线校验器
 *
 * 用法：
 *   node tools/ai-check.mjs programs/kite.js                  # 校验并打印 1 行结论 + 错误（带节点路径/行号）
 *   node tools/ai-check.mjs programs/kite.js --tier rare      # 按指定段位校验节点门控（默认 common）
 *   node tools/ai-check.mjs programs/kite.js --emit out.json  # 额外写出 program JSON
 *
 * --tier（2026-11-22 增补）：ast.validate(program, tier) 的段位门控按账号实际段位判定。
 *   缺省 common 与既有行为逐字节一致；蓝段及以上的程序（hp_self/hp_foe/loop/break/random…）
 *   必须显式给 --tier，否则会被判 node_locked（服务端 deploy 一直按账号段位校验，口径一致）。
 *
 * 做三件事（全部离线，不连 3000 端口、不 require 服务器）：
 *   1. 加载用户文件：CJS（module.exports）与 ESM（export default）都支持；
 *   2. ast.validate(program) —— 结构白名单 + 合法性（分支含 action / break 位置 / 路径白名单 …）；
 *   3. runner.compileAi(program) —— 与服务端同一编译入口（版本迁移 + programHash + 统计）。
 *
 * 退出码：0 = 通过；1 = 有错误（含加载/构造期异常）。
 */
import { readFileSync, writeFileSync, copyFileSync, unlinkSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ast = require(path.join(ROOT, 'server/ai/ast.js'));
const runner = require(path.join(ROOT, 'server/runner.js'));

/* ---------- 错误码 → 修复建议（报错要精确且带修复建议） ---------- */
const HINTS = {
  not_program: '导出 program(...) 的结果，别导出裸 body 或数组',
  bad_root: '用 program(body) 包一层：根 body 必须是 seq',
  bad_version: 'program() 已固定 version=2，不要手写 version',
  ai_version_unsupported: 'program() 已固定 version=2',
  unknown_node: '节点类型不在 ai-nodes.json：改用 dsl 构造器（act.* / if_ / loop / skill）',
  bad_field: '字段缺失或类型不对：用 dsl 构造器生成，别手写节点对象',
  bad_enum: "枚举取值非法：用函数参数表达（act.move('closer')、loopN(3, …)），别写枚举字面量",
  bad_path: '不要手写快照路径字符串：用 cond.hpOf / cond.gap().lte(n) / cond.skillReady(n) / cond.canCast(n)',
  branch_without_action: '循环体内 if 的每个分支都要含 action：补 act.wait（DSL 的 if_ 缺省 else 会自动补）',
  break_outside_loop: 'break_() 只能写在 loop / loopN / loopUntil 的体内',
  unknown_call: 'DSL 不生成 function/call：把逻辑内联展开',
  duplicate_function: '函数重名：DSL 不生成 function，内联展开即可',
  undefined_var: 'DSL 不暴露 var/set：用 cond.* 直接读快照或内联表达式',
  not_expression: '表达式位只能放条件：用 cond.* / and / or / not（不要放 action/if/loop）',
  no_action_program: '程序里至少要有一个 act.*（否则整局只会 wait）',
  ai_too_large: '程序太大：拆小或用 loopN 复用同一段',
  ai_too_deep: '嵌套太深：把分支拍平成 seq 顺序语句',
  ai_cycle: '节点对象被复用：用 DSL 构造器（已内置深拷贝），别手写共享节点',
  forbidden_key: '__proto__/constructor/prototype 不是合法字段',
  dsl: 'DSL 参数写错：对照 ai-spec 的签名表（例如 gap().lte(3)、act.move(\'closer\')、skill(1, { outOfRange: [...] })）',
};

/* ---------- 加载用户程序（ESM / CJS 双支持） ---------- */
async function loadProgram(absFile) {
  const src = readFileSync(absFile, 'utf8');
  const looksEsm = /(^|\n)\s*(export\s+default|export\s*\{|import\s+(?:[\w*{]|['"]))/m.test(src);
  if (!looksEsm) {
    const req = createRequire(absFile);
    return unwrap(req(absFile));
  }
  if (absFile.endsWith('.mjs')) return unwrap(await import(pathToFileURL(absFile).href));
  // .js 在 commonjs 包里不能被 import：复制成同目录 .mjs（相对 require/import 路径保持可解析），用完即删
  const tmp = path.join(path.dirname(absFile), `.ai-check-${process.pid}-${Date.now()}.mjs`);
  try {
    copyFileSync(absFile, tmp);
    return unwrap(await import(pathToFileURL(tmp).href));
  } finally {
    try { unlinkSync(tmp); } catch { /* 忽略清理失败 */ }
  }
}

// 导出形态：export default / module.exports / {program|ai} / 工厂函数
function unwrap(exp) {
  let p = exp;
  if (p && typeof p === 'object' && p.default !== undefined) p = p.default;
  if (typeof p === 'function') p = p();
  if (p && typeof p === 'object' && p.type === 'program') return p;
  if (p && typeof p === 'object') {
    for (const k of ['program', 'ai']) {
      if (p[k] && typeof p[k] === 'object' && p[k].type === 'program') return p[k];
    }
  }
  return p;
}

/* ---------- 输出 ---------- */
// 构造期异常（DSL 参数写错）→ 从 stack 里取出用户文件的行列号
function filePos(err, absFile) {
  const frames = String((err && err.stack) || '').split('\n');
  for (const f of frames) {
    const hit = f.match(/\((.*):(\d+):(\d+)\)\s*$/) || f.match(/at (.*):(\d+):(\d+)\s*$/);
    if (hit && path.resolve(hit[1]) === absFile) return ` @ ${path.relative(process.cwd(), absFile)}:${hit[2]}:${hit[3]}`;
  }
  return '';
}

function formatError(e) {
  const hint = HINTS[e.code];
  let line = `- [${e.code}] ${e.message || ''}`.trimEnd();
  if (hint) line += `（修复：${hint}）`;
  if (e.path) line += ` @ ${e.path}`;
  return line;
}

/* ---------- 参数 ---------- */
const argv = process.argv.slice(2);
let target = null;
let emitTo = null;
let tier = 'common';
const TIERS = ['common', 'rare', 'epic', 'legendary', 'mythic'];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--emit') {
    emitTo = argv[++i] || null;
    continue;
  }
  if (argv[i] === '--tier') {
    tier = String(argv[++i] || '');
    continue;
  }
  if (!argv[i].startsWith('--') && !target) target = argv[i];
}

if (!target) {
  console.log('用法: node tools/ai-check.mjs <programs/xxx.js> [--tier common|rare|epic|legendary|mythic] [--emit out.json]');
  process.exit(1);
}

if (!TIERS.includes(tier)) {
  console.log(`--tier 取值非法：${JSON.stringify(tier)}（可选 ${TIERS.join(' / ')}）`);
  process.exit(1);
}

const absFile = path.resolve(process.cwd(), target);
if (!existsSync(absFile)) {
  console.log(`FAIL ${target}（文件不存在）`);
  process.exit(1);
}

/* ---------- 加载 → 校验 ---------- */
let program;
try {
  program = await loadProgram(absFile);
} catch (e) {
  console.log(`FAIL ${target}（加载/构造失败）`);
  const msg = e && e.message ? e.message : String(e);
  console.log(`- [dsl] ${msg}（修复：${HINTS.dsl}）${filePos(e, absFile)}`);
  process.exit(1);
}

let validate;
let compiled;
try {
  validate = ast.validate(program, tier);
  compiled = runner.compileAi(program);
} catch (e) {
  console.log(`FAIL ${target}（校验器异常）`);
  console.log(`- [internal] ${e && e.message ? e.message : String(e)}`);
  process.exit(1);
}

const errors = [];
const seen = new Set();
const push = (e) => {
  const key = `${e.code}|${e.path}|${e.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  errors.push(e);
};
for (const e of validate.errors || []) push(e);
if (validate.ok && compiled.status !== 200) for (const e of compiled.details || []) push(e);
// ast.validate 在"结构不 ok"时会跳过合法性检查（checkLegality 只对结构合法的程序跑）。
// 这里补跑一次，让"乱写路径 + 循环体 if 缺 else"这类多重错误一次报全（只看输出，不改判定）。
if (!validate.ok) {
  try {
    for (const e of (ast.checkLegality(program).errors || [])) push(e);
  } catch { /* 结构过于畸形时跳过：以结构错误为准 */ }
}

if (errors.length > 0) {
  console.log(`FAIL ${target} errors=${errors.length}`);
  for (const e of errors) console.log(formatError(e));
  if (emitTo) console.log(`emit ×（有错误，未写出 ${emitTo}）`);
  process.exit(1);
}

const stats = (compiled.data && compiled.data.stats) || { nodes: '?', depth: '?' };
const hash = String((compiled.data && compiled.data.programHash) || '').slice(0, 12);
console.log(`OK nodes=${stats.nodes} depth=${stats.depth} hash=${hash} tier=${tier}`);
for (const w of (validate.warnings || []).concat((compiled.data && compiled.data.warnings) || [])) {
  if (!w || !w.code) continue;
  console.log(`! [${w.code}] ${w.message}${w.path ? ` @ ${w.path}` : ''}`);
}

if (emitTo) {
  const out = path.resolve(process.cwd(), emitTo);
  writeFileSync(out, `${JSON.stringify(program, null, 2)}\n`, 'utf8');
  console.log(`emit → ${path.relative(process.cwd(), out)}`);
}
process.exit(0);
