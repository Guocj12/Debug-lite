'use strict';
/* tools/ai-prune.mjs —— 收敛账号 AI 库：只留「新手AI + 最新 N 个版本」，每版本留一条
 *
 *   node tools/ai-prune.mjs --account user:pass --keep-newest 2 --dry-run
 *   node tools/ai-prune.mjs --account user:pass --keep-newest 2
 *
 * 语义（与"每轮落盘一个 AI / 版本链"对齐）：
 *   · **版本 = 程序哈希**（同一份程序反复部署，哈希相同 → 同一版本）
 *   · 保留「新手AI」+ 按 updatedAt 最新的 N 个**版本**（默认 2），每个版本只留一条（组内最新那条）
 *   · **永远不删当前出战配置正在用的那条**：先读 GET /me/configs 拿 loadout.aiId 与程序哈希，
 *     按 aiId + 哈希双口径保护；被其它配置槽引用的条目也一并留下（避免槽里 aiId 悬空）
 *   · --dry-run 只打印计划；实际删除走 DELETE /api/v1/me/ai/:aiId（被出战配置引用时服务端还会 409 ai_in_use 兜底）
 */
import fs from 'node:fs';
import path from 'node:path';
import { listAi, planPrune, deleteAi, entryProgramHash, STARTER_NAME } from './lib/ai-library.mjs';
import { listConfigs, pickSlot, readDeployedAi, meSummary } from './lib/deploy.mjs';
import * as http from './lib/http.mjs';

const { login, parseAccount, health } = http;

const USAGE = `用法: node tools/ai-prune.mjs --account user:pass [选项]

选项:
  --account user:pass  账号（必填）
  --keep-newest N      保留最新的 N 个版本（默认 2；版本 = 程序哈希）
  --dry-run            只打印计划，不删除
  --config SLOT        以哪个槽作为"当前出战"（默认 active；slot1 | slot2 | <配置名>）
  --out FILE           把计划/结果写成 JSON
  --base URL           服务地址（默认 http://127.0.0.1:3000）
  --help               帮助

保留规则:
  「${STARTER_NAME}」永远保留；当前出战配置在用的条目永远保留（aiId + 程序哈希双口径保护）；
  被其它配置槽引用的条目也保留；其余按版本收敛为「每个版本一条、最多 N 个版本」。`;

function parseArgs(argv) {
  const out = { _: [] };
  const valued = ['account', 'keep-newest', 'config', 'out', 'base'];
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
const short = (h, n = 12) => (h ? `${String(h).replace(/^sha256:/, '').slice(0, n)}…` : '-');
const pad = (s, n) => String(s === undefined || s === null ? '-' : s).padEnd(n);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.account) { log(USAGE); return args.help ? 0 : 2; }
  const base = args.base || http.DEFAULT_BASE;
  const keepNewest = Number.parseInt(args['keep-newest'] === undefined ? '2' : args['keep-newest'], 10);
  if (!Number.isFinite(keepNewest) || keepNewest < 0) throw new Error(`--keep-newest 需要非负整数，收到 ${JSON.stringify(args['keep-newest'])}`);
  const dryRun = args['dry-run'] === true;
  const slotSpec = args.config === undefined ? 'active' : args.config;

  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`服务   ${base}  status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);

  const cred = parseAccount(args.account);
  const session = await login(base, cred.username, cred.password);
  const me = await meSummary(base, session.token);
  log(`账号   ${session.nickname || cred.username}  publicId=${session.publicId || me.publicId || '?'}  tier=${me.tier || '?'}`);

  // ① 当前出战（先读配置，再决定；不猜）
  const configs = await listConfigs(base, session.token);
  const slot = pickSlot(configs, slotSpec);
  const deployed = await readDeployedAi(base, session.token, slotSpec);
  log(`出战   槽 ${deployed.slotId}${deployed.slotName ? `「${deployed.slotName}」` : ''}${deployed.wasActive ? '（当前出战槽）' : ''}  aiId=${deployed.aiId || '-'}${deployed.entry ? `  name=${deployed.entry.name}` : ''}`);
  log(`       程序哈希 ${short(deployed.programHash, 16)}  （这条永远不删；槽 updatedAt=${deployed.configUpdatedAt}`);
  if (!deployed.programHash) log('       注意：该槽没有程序哈希，只能按 aiId 保护出战条目');
  if (deployed.aiId && !deployed.entry) log(`       注意：出战 aiId=${deployed.aiId} 在库里已不存在（槽引用悬空）`);

  // ② 库现状
  const lib = await listAi(base, session.token);
  log(`库     GET /api/v1/me/ai → ${lib.count} 条（上限 ${lib.max}）  引用=${JSON.stringify(lib.usage)}`);
  const slotsAll = (configs.slots || []).map((s) => `${s.slotId}=${s.loadout && s.loadout.aiId ? s.loadout.aiId : '-'}`).join(' ');
  log(`       配置槽 aiId 分布：${slotsAll || '(无)'}`);

  // ③ 计划（纯函数）
  const plan = planPrune(lib.items, {
    keepNewest,
    activeAiId: deployed.aiId,
    activeHash: deployed.programHash,
    usage: lib.usage,
  });

  log('');
  log(`版本   ${plan.versions.length} 个（不含「${STARTER_NAME}」；版本 = 程序哈希，按 updatedAt 倒序）`);
  for (const v of plan.versions) {
    log(`  #${String(v.rank).padEnd(2)} hash=${pad(short(v.hash, 8), 11)} 条目=${String(v.count).padStart(2)}  最新 updatedAt=${v.latestAt}  aiId=${v.latest}${v.protectedBy.length ? `  [保护 ${v.protectedBy.join(',')}]` : ''}`);
    if (v.count > 1) log(`      同版本多条：${v.items.map((x) => x.aiId).join(', ')}`);
  }

  log('');
  log(`计划   --keep-newest ${keepNewest}  →  保留 ${plan.keep.length} 条 / 删除 ${plan.del.length} 条${dryRun ? '（--dry-run：只打印，不落盘）' : ''}`);
  log(`保留（${plan.keep.length}）：`);
  for (const k of plan.keep) log(`  + ${pad(k.aiId, 20)} ${pad(k.name, 26)} ${pad(k.programHash ? k.programHash.slice(0, 6) : '-', 8)} ${k.reason}`);
  log(`删除（${plan.del.length}）：`);
  for (const d of plan.del) log(`  - ${pad(d.aiId, 20)} ${pad(d.name, 26)} ${pad(d.programHash ? d.programHash.slice(0, 6) : '-', 8)} ${d.reason}`);

  const out = {
    tool: 'ai-prune',
    version: 1,
    generatedAt: new Date().toISOString(),
    base,
    dryRun,
    account: { nickname: session.nickname || cred.username, publicId: session.publicId || me.publicId },
    active: deployed,
    before: { count: lib.count, max: lib.max, items: lib.items.map((x) => ({ aiId: x.aiId, name: x.name, programHash: entryProgramHash(x), updatedAt: x.updatedAt })) },
    plan: { keepNewest, keep: plan.keep, del: plan.del, versions: plan.versions },
    results: [],
    after: null,
  };

  // ④ 执行
  if (dryRun) {
    log('');
    log('完成   dry-run：未删除任何条目。去掉 --dry-run 即按上面的计划落盘。');
  } else {
    log('');
    let ok = 0;
    for (const d of plan.del) {
      try {
        await deleteAi(base, session.token, d.aiId);
        ok += 1;
        out.results.push({ aiId: d.aiId, name: d.name, deleted: true });
        log(`删除   OK   ${pad(d.aiId, 20)} ${d.name}`);
      } catch (e) {
        out.results.push({ aiId: d.aiId, name: d.name, deleted: false, code: e.code || null, message: e.message });
        log(`删除   失败 ${pad(d.aiId, 20)} ${d.name}  ${e.code || ''} ${e.message}`);
      }
    }
    const after = await listAi(base, session.token);
    out.after = { count: after.count, items: after.items.map((x) => ({ aiId: x.aiId, name: x.name, programHash: entryProgramHash(x), updatedAt: x.updatedAt })) };
    log('');
    log(`完成   删除 ${ok}/${plan.del.length} 条 → 库 ${lib.count} → ${after.count} 条`);
    log(`库（${after.count} 条，按 updatedAt 倒序）：`);
    const sorted = [...after.items].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    for (const it of sorted) {
      const isActive = deployed.aiId && it.aiId === deployed.aiId;
      log(`  ${pad(it.aiId, 20)} ${pad(it.name, 26)} hash=${pad(entryProgramHash(it) ? entryProgramHash(it).slice(0, 6) : '-', 8)} updatedAt=${it.updatedAt}${isActive ? '  ← 当前出战' : ''}`);
    }
  }

  if (args.out) {
    const outFile = path.isAbsolute(args.out) ? args.out : path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
    log(`JSON   ${outFile}`);
  }
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-prune] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 10)) process.stderr.write(`  - ${d.path || d.where || ''} ${d.code || ''}: ${d.message || ''}\n`);
    }
    if (process.env.AI_PRUNE_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  });
