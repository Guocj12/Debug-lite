'use strict';
/* tools/ai-deploy.mjs —— 把 DSL 程序部署成账号的出战 AI（真 3000 端口）
 *
 *   node tools/ai-deploy.mjs programs/kite.js --account user:pass
 *   node tools/ai-deploy.mjs programs/kite.js --account user:pass --config slot1
 *   node tools/ai-deploy.mjs programs/kite.js --account user:pass --config active --activate
 *   node tools/ai-deploy.mjs programs/p2.js  --account user:pass --name p2-v2   # 名字即版本
 *
 * 链路（每一步都以**真实响应**为准，不猜字段）：
 *   ① 读 programs/xxx.js → DSL 加载（server/ai/dsl.js 构造的 AST）→ ast.validateProgram
 *   ② POST /api/v1/auth/login        {username,password}            → token
 *   ③ **幂等解析 AI 条目**（tools/lib/ai-library.mjs，本轮迭代只留一条）：
 *        GET  /api/v1/me/ai  →  同名      ? PUT  /api/v1/me/ai/:aiId   （更新，不新增）
 *                            →  同程序哈希 ? reuse 那条               （一个字节都不写）
 *                            →  都没有     ? POST /api/v1/me/ai       （新建 = 新版本）
 *      默认名字 = `<程序文件名>-<程序哈希前6位>`（p2-bb7264），所以"同一个程序跑两次"永远同一名。
 *   ④ GET  /api/v1/me/configs                                       → 真实槽结构（slotId/name/updatedAt/loadout）
 *   ⑤ PUT  /api/v1/me/configs/:slotId {loadout,baseUpdatedAt,...}   只换 loadout.ai / loadout.aiId
 *   ⑥ 回读 GET /me/configs（该槽 aiId + 程序哈希比对）+ GET /me/ai（AI 名/状态/库条目数变化）
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadProgram, summarizeProgram } from './lib/program.mjs';
import { deployProgram, meSummary, listConfigs, defaultAiName, listAi } from './lib/deploy.mjs';
import { AI_NAME_MAX } from './lib/ai-library.mjs';
import * as http from './lib/http.mjs';

const { login, parseAccount, health } = http;

const USAGE = `用法: node tools/ai-deploy.mjs <program> --account user:pass [选项]

参数:
  <program>            DSL 程序文件（programs/xxx.js；也接受 tools/samples/*）
  --account user:pass  账号（必填）

选项:
  --config SLOT        目标配置槽：active（默认，= 当前出战槽）| slot1 | slot2 | <配置名> | 序号 1..3
  --name NAME          AI 条目名（1~${AI_NAME_MAX} 字符；默认 <程序文件名>-<程序哈希前6位>，如 p2-bb7264）
  --activate           写完把该槽设为出战（POST 前的 PUT 里带 activate:true）
  --out FILE           把部署结果写成 JSON
  --base URL           服务地址（默认 http://127.0.0.1:3000）
  --list               只列出该账号的配置槽 / AI 库（不部署）
  --help               帮助

幂等语义（本轮迭代只留一条）:
  同名条目 → PUT 更新；同程序哈希 → 直接复用；都没有 → 新建（= 新版本，如 v1 → v2）。
  所以对**同一个程序**连跑两次，库条目数不变。`;

function parseArgs(argv) {
  const out = { _: [] };
  const valued = ['account', 'config', 'name', 'out', 'base'];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (valued.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      out[key] = v; i += 1;
    } else out[key] = true;
  }
  return out;
}

function log(s) { process.stdout.write(`${s}\n`); }

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(USAGE); return 0; }
  // --list 不需要程序文件；部署才需要
  if (!args.account || (args.list !== true && args._.length === 0)) { log(USAGE); return 2; }
  const base = args.base || http.DEFAULT_BASE;

  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`服务   ${base}  status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);

  const cred = parseAccount(args.account);
  const session = await login(base, cred.username, cred.password);
  const me = await meSummary(base, session.token);
  log(`账号   ${session.nickname || cred.username}  publicId=${session.publicId || me.publicId || '?'}  tier=${me.tier || '?'}  points=${me.points === null || me.points === undefined ? '?' : me.points}  token=${String(session.token).slice(0, 8)}…`);

  if (args.list) {
    const configs = await listConfigs(base, session.token);
    log(`配置槽（active=${configs.activeSlotId}，上限 ${configs.maxSlots}）：`);
    for (const s of configs.slots) {
      const ld = s.loadout || null;
      log(`  ${String(s.slotId).padEnd(7)} ${s.slotId === configs.activeSlotId ? '[出战]' : '      '} name=${s.name === undefined ? '-' : s.name}  role=${ld && ld.role ? ld.role.templateId : '(空槽)'}  aiId=${ld ? ld.aiId || '-' : '-'}  updatedAt=${s.updatedAt}`);
    }
    const lib = await listAi(base, session.token);
    log(`AI 库（${lib.count}/${lib.max}）：`);
    for (const it of lib.items) log(`  ${it.aiId}  name=${it.name}  status=${it.status}  updatedAt=${it.updatedAt}`);
    return 0;
  }

  const loaded = await loadProgram(args._[0]);
  const sum = summarizeProgram(loaded.program);
  log(`程序   ${loaded.file}`);
  log(`        hash=${loaded.hash}  version=${loaded.version}  form=${loaded.form}  nodes=${sum.nodes}  actions=${[...new Set(sum.actions)].join(',')}`);
  if (loaded.migrated) log('        注意：程序版本较低，已按 ast.migrateProgram 迁移到当前版本');
  for (const w of loaded.warnings.slice(0, 5)) log(`        warning[${w.code}] ${w.message}${w.path ? ` @ ${w.path}` : ''}`);

  // 名字即版本：默认 <程序文件名>-<哈希前6位>，同一个程序永远同名 → 天然幂等
  const name = args.name === undefined ? defaultAiName(loaded.file, loaded.hash) : String(args.name);
  if (name.length > AI_NAME_MAX) throw new Error(`--name 太长（${name.length} > ${AI_NAME_MAX}）：${JSON.stringify(name)}`);
  log(`条目名 ${name}${args.name === undefined ? '（默认：程序文件名-程序哈希前6位）' : '（--name 覆盖）'}`);

  const slotSpec = args.config === undefined ? 'active' : args.config;
  const dep = await deployProgram({
    base, token: session.token, program: loaded.program, name, hash: loaded.hash,
    slotSpec, activate: args.activate === true,
  });

  const modeLine = {
    create: `POST /api/v1/me/ai           → 新建 aiId=${dep.aiId}（新版本入库）`,
    update: `PUT  /api/v1/me/ai/${dep.aiId}  → 更新（同名，未新增）`,
    reuse: `复用已有条目                 → reuse aiId=${dep.aiId}（同程序哈希，未新增）`,
  }[dep.ai.mode] || `aiId=${dep.aiId}  mode=${dep.ai.mode}`;

  log('');
  log(`① ${modeLine}`);
  log(`   name=${dep.created.name}  status=${dep.created.status}${dep.created.warnings && dep.created.warnings.length ? `  warnings=${dep.created.warnings.length}` : ''}  库条目数 ${dep.ai.libBefore}${dep.ai.added === null ? ' → ?' : ` → ${dep.ai.libAfter}（${dep.ai.added === 0 ? '未变' : `+${dep.ai.added}`}）`}`);
  for (const n of dep.ai.notes || []) log(`   注意  ${n}`);
  log(`② 写入配置 ${dep.slot.slotId}${dep.slot.name ? `「${dep.slot.name}」` : ''}${dep.slot.wasActive ? '（原本就是出战槽）' : ''}`);
  log(`   snapshot=${dep.snapshot ? dep.snapshot.hash : '(服务端未返回)'}  configHash=${dep.snapshot && dep.snapshot.configHash ? dep.snapshot.configHash : '-'}  complete=${dep.complete === null ? '?' : dep.complete}`);
  log(`③ 回读 GET /api/v1/me/configs → 槽 ${dep.readback.slotId}  loadout.aiId=${dep.readback.aiId}`);
  log(`   程序哈希 期望=${dep.readback.expectedHash.slice(0, 16)}…  实得=${dep.readback.programHash ? `${dep.readback.programHash.slice(0, 16)}…` : 'null'}  匹配=${dep.readback.hashMatches ? 'YES' : 'NO'}`);
  log(`   GET /api/v1/me/ai → ${dep.readback.aiLibrary ? `name=${dep.readback.aiLibrary.name}  status=${dep.readback.aiLibrary.status}` : '(未读到该条目)'}`);
  log(`   该槽 role=${dep.readback.roleTemplate || '-'}  skills=${dep.readback.skills.join(',') || '-'}  出战槽=${dep.slot.targetActive || '-'}`);

  const payload = {
    tool: 'ai-deploy',
    version: 2,
    generatedAt: new Date().toISOString(),
    base,
    account: { nickname: session.nickname || cred.username, publicId: session.publicId || me.publicId, tier: me.tier },
    program: { file: loaded.file, hash: loaded.hash, version: loaded.version, nodes: sum.nodes, actions: sum.actions, warnings: loaded.warnings },
    ai: dep.ai,
    aiId: dep.aiId,
    slot: dep.slot,
    snapshot: dep.snapshot,
    complete: dep.complete,
    readback: dep.readback,
  };
  if (args.out) {
    const outFile = path.isAbsolute(args.out) ? args.out : path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    log(`JSON   ${outFile}`);
  }
  return dep.readback.hashMatches ? 0 : 1;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-deploy] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 10)) process.stderr.write(`  - ${d.path || d.where || ''} ${d.code || ''}: ${d.message || ''}\n`);
    }
    if (process.env.AI_DEPLOY_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  });
