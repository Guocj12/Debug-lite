'use strict';
/* tools/ai-arena.mjs —— 真对局竞技场：拿账号**当前出战**的 AI 和池内 N 个账号逐一真打
 *
 *   node tools/ai-arena.mjs --account arena_xxx:pass --accounts 8 --out arena.json
 *   node tools/ai-arena.mjs programs/p2.js --account arena_xxx:pass --accounts 4 --expect-hash 177ee34865a3
 *   node tools/ai-arena.mjs programs/p2.js --account arena_xxx:pass --accounts 4 --deploy   # 需要时显式部署
 *
 * **默认不部署**（--no-deploy 是默认行为）：只打账号当前出战配置，**完全不动 AI 库**。
 *   —— 这是"每跑一次库就多一条"的根因之一（旧版每轮都内部部署一次，六步流程一轮实际 +2 条）。
 * 需要部署才加 --deploy：走 ai-deploy 同一套幂等实现（tools/lib/deploy.mjs → lib/ai-library.mjs），
 *   同名 PUT / 同哈希 reuse / 都没有才 POST，所以同一个程序重复跑也不会再加条目。
 * --expect-hash <前12位>：开打前校验当前出战 AI 的程序哈希，不匹配就报错退出（防止"打错了版本"）。
 *
 * 全部走 **真实 3000 端口**（不模拟）：
 *   ① 健康检查  GET  /api/v1/health
 *   ② 账号       --account user:pass 登录；不给就用 POST /auth/register 自建一个（只建一次，注意同 IP 限速）
 *   ③ 出战 AI    默认：GET /me/configs 读当前出战的 aiId + 程序哈希（只读，不写库）
 *                --deploy：幂等部署（见上）→ PUT /me/configs/:slotId
 *   ④ 对局       POST /api/v1/dev/match {a,b,seed}（DL_DEV_ROSTER=1 时可用，逐一点名对打）
 *                └ 不可用时退回 POST /api/v1/quick/run（随机匹配，只会随机抽对手）
 *   ⑤ 记录       对手 / 胜负平 / 帧数 / judge 结论（verdict）/ battleId（dev/match 给 replayId，
 *                quick/run 给 battleId）
 *   ⑥ --trace    把其中一场的**完整 frames 落盘**（每 tick 快照 + 本 tick 行动），供后续喂回 AI
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadProgram, summarizeProgram } from './lib/program.mjs';
import { deployProgram, meSummary, readDeployedAi, defaultAiName } from './lib/deploy.mjs';
import * as http from './lib/http.mjs';

const { api, login, register, parseAccount, health, probeDevMatch, ApiError } = http;

const USAGE = `用法: node tools/ai-arena.mjs [program] [选项]

参数:
  [program]            DSL 程序文件（programs/xxx.js；也接受 tools/samples/*）
                       · 默认模式（--no-deploy）可省略：直接打账号当前出战 AI
                       · --deploy 模式必填：要部署的就是它

选项:
  --accounts N         对打的池内账号数（默认 8）
  --account user:pass  用已有账号（不给则自建一个测试号，只建一次）
  --deploy             开打前部署（幂等：同名 PUT / 同哈希 reuse / 都没有才新建）
  --no-deploy          不部署，只打当前出战配置（**默认行为**，显式写出亦可）
  --expect-hash H      校验当前出战 AI 的程序哈希前 N 位，不匹配 → 报错退出（退出码 3）
  --config SLOT        用哪个配置槽（默认 active = 当前出战槽）
  --name NAME          --deploy 时的 AI 条目名（默认 <程序文件名>-<哈希前6位>）
  --mode MODE          auto（默认：优先 dev/match，退 quick/run）| devmatch | quick
  --pool REGEX         只对打昵称匹配该正则的池内账号（如 '^Roster'）
  --seed-base N        种子起点（默认 1000，第 i 场用 base+i）
  --trace              把一场的完整 frames 落盘（每 tick 快照 + 行动）
  --trace-match N      指定第几场落盘（默认 0 = 第一场）
  --trace-out FILE     frames 输出路径（默认系统临时目录）
  --out FILE           汇总 JSON 输出路径
  --base URL           服务地址（默认 http://127.0.0.1:3000）
  --help               帮助`;

function parseArgs(argv) {
  const out = { _: [] };
  const valued = ['accounts', 'account', 'config', 'name', 'mode', 'pool', 'seed-base', 'trace-match', 'trace-out', 'out', 'base', 'expect-hash'];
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

/* ---------- 结果归一 ---------- */

// 服务端 winner 是**绝对口径** 'p1'|'p2'|'draw'（p1 = 我），无判定 = undefined
function resultOf(winner) {
  if (winner === 'p1') return 'W';
  if (winner === 'p2') return 'L';
  return 'D';
}

function verdictOf(frames, winner) {
  const last = Array.isArray(frames) && frames.length > 0 ? frames[frames.length - 1] : null;
  const v = last && last.diff ? last.diff.verdict : null;
  if (v && v.winner) {
    // 引擎 phase：'role' = 角色阵亡（kill）/ 'base' = 基地被破
    return { token: v.phase === 'base' ? 'base' : 'kill', winner: v.winner, phase: v.phase || null, reason: null };
  }
  if (winner === 'draw') return { token: 'draw', winner: 'draw', phase: null, reason: null };
  return { token: 'timeout', winner: winner === undefined ? null : winner, phase: null, reason: 'no_verdict_at_hardcap' };
}

function hpOf(frames) {
  const last = Array.isArray(frames) && frames.length > 0 ? frames[frames.length - 1] : null;
  const pl = last && last.diff ? last.diff.players : null;
  if (!pl) return { self: null, foe: null };
  const f = (side) => (pl[side] ? { hp: pl[side].hp, maxHp: pl[side].maxHp, base: last.diff.bases && last.diff.bases[side] ? last.diff.bases[side].hp : null } : null);
  return { self: f('p1'), foe: f('p2') };
}

/* ---------- 主流程 ---------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const wantDeploy = args.deploy === true; // --no-deploy = 默认，不写库
  if (args.help) { log(USAGE); return 0; }
  if (args._.length === 0 && wantDeploy) {
    log('--deploy 需要给出程序文件：node tools/ai-arena.mjs <program> --account user:pass --deploy');
    log('');
    log(USAGE);
    return 2;
  }
  const base = args.base || http.DEFAULT_BASE;
  const wantAccounts = Math.max(1, Number.parseInt(args.accounts === undefined ? '8' : args.accounts, 10) || 8);
  const seedBase = Number.parseInt(args['seed-base'] === undefined ? '1000' : args['seed-base'], 10) || 1000;
  const traceEnabled = args.trace === true;
  const traceMatch = Number.parseInt(args['trace-match'] === undefined ? '0' : args['trace-match'], 10) || 0;
  const expectHash = args['expect-hash'] === undefined ? null : String(args['expect-hash']).replace(/^sha256:/i, '').toLowerCase();

  // 程序文件：--no-deploy 时可省略（只打当前出战）；给了就只用来显示/对照，不写库
  let loaded = null;
  let sum = null;
  if (args._[0] !== undefined) {
    loaded = await loadProgram(args._[0]);
    sum = summarizeProgram(loaded.program);
    log(`程序   ${loaded.file}`);
    log(`        hash=${loaded.hash.slice(0, 16)}…  version=${loaded.version}  nodes=${sum.nodes}  actions=${sum.actions.length}  warnings=${loaded.warnings.length}`);
  } else {
    log('程序   （未给程序文件：默认模式只打账号当前出战 AI，不读本地程序）');
  }

  // ① 健康检查
  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`服务   ${base}  status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);

  // ② 账号
  let account = null;
  if (args.account) {
    const cred = parseAccount(args.account);
    const l = await login(base, cred.username, cred.password);
    account = { username: cred.username, password: cred.password, token: l.token, nickname: l.nickname, publicId: l.publicId, created: false };
  } else {
    const tag = crypto.randomBytes(5).toString('hex');
    const username = `arena_${tag}`;
    const password = `Arena_${tag}_9f`;
    const nickname = `A${tag.slice(0, 7)}`;
    const r = await register(base, { username, password, nickname });
    account = { username, password, token: r.token, nickname: r.nickname || nickname, publicId: r.publicId, created: true };
  }
  const me = await meSummary(base, account.token);
  log(`账号   ${account.nickname || account.username}${account.created ? '（本次自建）' : ''}  tier=${me.tier || '?'}  points=${me.points === null || me.points === undefined ? '?' : me.points}`);
  if (account.created) log(`       账号密码：${account.username} / ${account.password}（下次可 --account ${account.username}:${account.password} 复用）`);

  // ③ 出战 AI：默认只读（不碰 AI 库）；--deploy 才走幂等部署
  const slotSpec = args.config === undefined ? 'active' : args.config;
  let dep = null;       // --deploy 时的部署结果
  let current = null;   // 当前出战（默认模式 / --expect-hash 用）
  let aiId = null;
  let aiName = null;
  let deployedHash = null;

  if (wantDeploy) {
    aiName = args.name === undefined ? defaultAiName(loaded.file, loaded.hash) : String(args.name);
    dep = await deployProgram({
      base, token: account.token, program: loaded.program, name: aiName, hash: loaded.hash,
      slotSpec, activate: true,
    });
    aiId = dep.aiId;
    aiName = dep.ai.name;
    deployedHash = dep.readback.expectedHash;
    const modeLine = {
      create: `新建 aiId=${dep.aiId}（新版本入库）`,
      update: `更新 aiId=${dep.aiId}（同名，未新增）`,
      reuse: `reuse aiId=${dep.aiId}（同程序哈希，未新增）`,
    }[dep.ai.mode] || `mode=${dep.ai.mode} aiId=${dep.aiId}`;
    log(`AI     --deploy：${modeLine}  name=${aiName}  库条目数 ${dep.ai.libBefore}${dep.ai.added === null ? ' → ?' : ` → ${dep.ai.libAfter}`}`);
    for (const n of dep.ai.notes || []) log(`       注意  ${n}`);
    log(`       → 槽 ${dep.slot.slotId}${dep.slot.name ? `「${dep.slot.name}」` : ''}  snapshot=${dep.snapshot ? dep.snapshot.hash.slice(0, 12) : '?'}`);
    log(`       回读 aiId=${dep.readback.aiId}  hash匹配=${dep.readback.hashMatches ? 'yes' : 'NO'}  skills=${dep.readback.skills.join(',')}`);
  } else {
    current = await readDeployedAi(base, account.token, slotSpec);
    aiId = current.aiId;
    deployedHash = current.programHash;
    aiName = current.entry ? current.entry.name : null;
    log(`AI     --no-deploy（默认）：打当前出战配置，不碰 AI 库`);
    log(`       槽 ${current.slotId}${current.slotName ? `「${current.slotName}」` : ''}  aiId=${current.aiId || '-'}${aiName ? `  name=${aiName}` : ''}`);
    log(`       程序哈希 ${current.programHash ? `${current.programHash.slice(0, 16)}…` : '(读不到)'}${current.entryProgramHash && current.programHash && current.entryProgramHash !== current.programHash ? '  ⚠ 与库条目哈希不一致（槽内程序与库条目已分叉）' : ''}${current.libError ? `  （AI 库回读失败：${current.libError}）` : ''}`);
    if (loaded) {
      const same = loaded.hash === current.programHash;
      log(`       本地程序对照 ${loaded.hash.slice(0, 16)}…  = ${same ? '一致' : '不一致（本地程序未部署，本次不打它）'}`);
    }
  }

  // ③b --expect-hash：防止"打错了版本"
  if (expectHash) {
    const got = String(deployedHash || '').replace(/^sha256:/i, '').toLowerCase();
    if (!got) throw Object.assign(new Error('--expect-hash 需要读到当前出战的程序哈希，但槽里没有程序（先 --deploy 一次）'), { exitCode: 3 });
    if (!got.startsWith(expectHash)) {
      const err = new Error(`--expect-hash 不匹配：期望前缀 ${expectHash}，当前出战是 ${got.slice(0, 12)}（${got.slice(0, 16)}…）${wantDeploy ? '' : '。要打新版本请加 --deploy'}`);
      err.exitCode = 3;
      throw err;
    }
    log(`校验   --expect-hash ${expectHash} → 命中 ${got.slice(0, 12)}`);
  }

  // ④ 对局模式
  let mode = args.mode === undefined ? 'auto' : String(args.mode);
  if (mode === 'auto') {
    const probe = await probeDevMatch(base);
    mode = probe.available ? 'devmatch' : 'quick';
    if (!probe.available) log(`探测   dev/match 不可用（${probe.reason}）→ 退回 quick/run（对手随机，不能点名）`);
    else log('探测   dev/match 可用（DL_DEV_ROSTER=1）→ 逐一点名对打');
  }

  // ④b 池
  let pool = [];
  if (mode === 'devmatch') {
    const roster = await api(base, 'GET', '/api/v1/dev/roster', {});
    const rows = Array.isArray(roster && roster.roster) ? roster.roster : [];
    const selfKeys = new Set([account.publicId, me.publicId, account.nickname].filter(Boolean));
    let re = null;
    if (args.pool) re = new RegExp(String(args.pool));
    pool = rows.filter((r) => r && r.nickname && !selfKeys.has(r.nickname) && !selfKeys.has(r.publicId))
      .filter((r) => (re ? re.test(r.nickname) : true));
    log(`池     ${rows.length} 个账号（过滤后 ${pool.length}，取前 ${Math.min(wantAccounts, pool.length)}）`);
  } else {
    log(`池     quick/run 模式：由服务端随机匹配对手（跑 ${wantAccounts} 场）`);
  }

  const battles = [];
  const failures = [];
  const tracePayloads = [];
  let traced = 0;

  for (let i = 0; i < wantAccounts; i += 1) {
    const seed = seedBase + i;
    const wanted = mode === 'devmatch' ? pool[i] : null;
    if (mode === 'devmatch' && !wanted) break;
    const shouldTrace = traceEnabled && traced === traceMatch;
    try {
      let data;
      if (mode === 'devmatch') {
        data = await api(base, 'POST', '/api/v1/dev/match', {
          body: { a: account.publicId || account.nickname, b: wanted.publicId, seed },
        });
      } else {
        data = await api(base, 'POST', '/api/v1/quick/run', { token: account.token, body: { seed } });
      }
      const frames = Array.isArray(data.frames) ? data.frames : null;
      const verdict = verdictOf(frames, data.winner);
      const rec = {
        index: battles.length,
        opponent: mode === 'devmatch'
          ? { nickname: wanted.nickname, publicId: wanted.publicId }
          : (data.opponent ? { nickname: data.opponent.nickname || null, publicId: data.opponent.publicId || null } : null),
        result: resultOf(data.winner),
        winner: data.winner === undefined ? null : data.winner,
        ticks: data.ticks,
        verdict,
        battleId: data.battleId || data.replayId || data.id || null,
        battleIdKind: data.battleId ? 'battleId' : (data.replayId || data.id ? 'replayId' : null),
        replayId: data.replayId || data.id || null,
        seed: data.seed,
        hp: hpOf(frames),
        points: data.self ? { before: data.self.pointsBefore, after: data.self.pointsAfter, delta: data.self.delta } : null,
      };
      battles.push(rec);
      if (shouldTrace && frames) {
        const outFile = args['trace-out']
          ? (path.isAbsolute(args['trace-out']) ? args['trace-out'] : path.resolve(process.cwd(), args['trace-out']))
          : path.join(os.tmpdir(), `ai-arena-frames-${(deployedHash || 'cur').slice(0, 8)}-${rec.opponent ? rec.opponent.nickname : 'foe'}-seed${rec.seed}.json`);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        const payload = {
          tool: 'ai-arena-trace',
          generatedAt: new Date().toISOString(),
          program: { file: loaded ? loaded.file : null, hash: deployedHash, aiId, name: aiName, localHash: loaded ? loaded.hash : null },
          self: { nickname: account.nickname, publicId: account.publicId, slotId: dep ? dep.slot.slotId : current.slotId },
          opponent: rec.opponent,
          battle: { battleId: rec.battleId, replayId: rec.replayId, seed: rec.seed, winner: rec.winner, ticks: rec.ticks, verdict: rec.verdict },
          note: '服务端原样帧（battle.toFrames 投影：剥掉 engine events，其余全带）。每 tick 的 diff：players[].{fromX,toX,x,hp,mp,sp,facing,action,effects} / bullets / bases / damages / verdict / **aiTrace**。'
            + 'frame.diff.players.p1.action = 本 tick 提交的行动（kind: move/dodge/cast/displacement/defend/turn/wait）；'
            + 'frame.diff.aiTrace[] = 该 tick 的决策链路（owner/path/nodeType/result），末条 action 条目的 path 即"行动来源节点"。',
          framesHaveAiTrace: frames.some((f) => f && f.diff && Array.isArray(f.diff.aiTrace) && f.diff.aiTrace.length > 0),
          frames,
        };
        fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 1)}\n`, 'utf8');
        tracePayloads.push(outFile);
        traced += 1;
        log(`trace  ${outFile}（${frames.length} 帧）`);
      }
      const line = `${String(battles.length).padStart(2)}  ${String(rec.opponent && rec.opponent.nickname ? rec.opponent.nickname : '?').padEnd(12)} ${rec.result}  ticks=${String(rec.ticks).padStart(3)}  verdict=${verdict.token}${verdict.phase ? `/${verdict.phase}` : ''}  id=${rec.battleId}`;
      log(line);
    } catch (e) {
      const code = e instanceof ApiError ? (e.code || String(e.status)) : (e.code || 'error');
      const detail = { index: i, opponent: wanted ? { nickname: wanted.nickname, publicId: wanted.publicId } : null, status: e.status || 0, code, message: e.message, details: e.details || [] };
      failures.push(detail);
      log(`    ${wanted ? wanted.nickname : `#${i}`}  失败 ${code}: ${e.message}`);
    }
  }

  // ⑤ 汇总
  const W = battles.filter((b) => b.result === 'W').length;
  const L = battles.filter((b) => b.result === 'L').length;
  const D = battles.filter((b) => b.result === 'D').length;
  const total = battles.length;
  const avgTicks = total ? Math.round((battles.reduce((a, b) => a + (b.ticks || 0), 0) / total) * 10) / 10 : 0;
  const verdictDist = {};
  for (const b of battles) verdictDist[b.verdict.token] = (verdictDist[b.verdict.token] || 0) + 1;
  const lossReasons = {};
  for (const b of battles) {
    if (b.result !== 'L') continue;
    const key = `${b.verdict.token}${b.verdict.phase ? `/${b.verdict.phase}` : ''}`;
    lossReasons[key] = (lossReasons[key] || 0) + 1;
  }
  const failReasons = {};
  for (const f of failures) failReasons[f.code] = (failReasons[f.code] || 0) + 1;

  log('');
  log('opponent      W/L/D  ticks  verdict       id');
  for (const b of battles) {
    log(`${String(b.opponent && b.opponent.nickname ? b.opponent.nickname : '?').padEnd(13)} ${`${b.result}`.padEnd(6)} ${String(b.ticks).padStart(5)}  ${b.verdict.token.padEnd(13)} ${b.battleId}（${b.battleIdKind}）`);
  }
  log('');
  log(`战绩 ${W}/${total} 胜（${total ? Math.round((W / total) * 100) : 0}%）  平 ${D}  负 ${L}   失败请求 ${failures.length}   平均 ${avgTicks} tick`);
  log(`verdict 分布 ${JSON.stringify(verdictDist)}`);
  log(`失败原因分布（对局判定） ${JSON.stringify(lossReasons)}`);
  if (failures.length) log(`失败原因分布（请求/匹配） ${JSON.stringify(failReasons)}`);

  const payload = {
    tool: 'ai-arena',
    version: 2,
    generatedAt: new Date().toISOString(),
    base,
    combatMode: wantDeploy ? 'deploy' : 'no-deploy',
    mode,
    program: loaded
      ? { file: loaded.file, hash: loaded.hash, version: loaded.version, nodes: sum.nodes, warnings: loaded.warnings, aiId, aiName, deployedHash }
      : { file: null, hash: null, version: null, nodes: null, warnings: [], aiId, aiName, deployedHash },
    account: { nickname: account.nickname, publicId: account.publicId, created: account.created, tier: me.tier },
    deploy: wantDeploy
      ? { slotId: dep.slot.slotId, snapshot: dep.snapshot, ai: dep.ai, readback: dep.readback }
      : { slotId: current.slotId, slotName: current.slotName, aiId: current.aiId, programHash: current.programHash, entry: current.entry, deployed: false },
    expectHash: expectHash || null,
    summary: {
      played: total, W, L, D,
      winRate: total ? Math.round((W / total) * 1000) / 10 : 0,
      avgTicks,
      verdictDist,
      lossReasons,
      failureReasons: failReasons,
    },
    battles,
    failures,
    traceFiles: tracePayloads,
  };

  if (args.out) {
    const outFile = path.isAbsolute(args.out) ? args.out : path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    log(`JSON   ${outFile}`);
  }
  return total > 0 ? 0 : 1;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-arena] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 8)) process.stderr.write(`  - ${d.path || d.where || ''} ${d.code || ''}: ${d.message || ''}\n`);
    }
    if (process.env.AI_ARENA_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = e && e.exitCode ? e.exitCode : 1;
  });
