'use strict';
/* tools/ai-bench.mjs —— 离线对战评测（AI 迭代用）
 *
 *   node tools/ai-bench.mjs tools/samples/kite.js --vs tank,walker,dodger --seeds 10
 *   node tools/ai-bench.mjs tools/samples/kite.js --trace 1 --out result.json
 *
 * 纯离线：进程内直接跑引擎（不碰 3000 端口、不读写 runtime/ 档案、不记账）。
 * 对手 = 内置集合（tank/walker/dodger + starter 真实阵容），见 tools/lib/opponents.mjs。
 * 默认只输出汇总表；--out 写 JSON；--trace SEED 额外导出该种子的逐 tick 快照/行动/决策链路。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProgram, summarizeProgram } from './lib/program.mjs';
import { selectOpponents, allOpponents } from './lib/opponents.mjs';
import { runOfflineBattle, verdictToken } from './lib/offline.mjs';
import { cjs, ROOT } from './lib/cjs.mjs';

const starterMod = cjs('server/starter.js');
const rankedMod = cjs('server/ranked.js');
const quickmatch = cjs('server/quickmatch.js');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/* ---------------- CLI ---------------- */

const USAGE = `用法: node tools/ai-bench.mjs <program> [选项]

参数:
  <program>            程序文件（AST / {program} / () => program / 蓝图 / JSON）；
                       也接受简名（如 kite → tools/samples/kite.js）

选项:
  --vs LIST            对手，逗号分隔或 all（默认 tank,walker,dodger）
  --seeds N            每个对手的种子数（默认 10）
  --seed-base N        起始种子（默认 1，种子 = base..base+N-1）
  --tier NAME          段位（默认 common）
  --self SPEC          我方"身体"（角色+技能+插件），程序只替换 AI：
                         starter（默认）| steady | aggressive | kite | <loadout.json>
  --lineups N          内置"真实阵容"对手数量（默认 2；仅在 --vs 含 starter-* 时生效）
  --out FILE           汇总 JSON 输出路径（默认只打表）
  --trace SEED         导出该种子的逐 tick 快照 + 行动 + 决策链路（默认写系统临时目录）
  --trace-out FILE     覆盖 trace 输出路径
  --print-json         把汇总 JSON 也打到 stdout
  --wide               表格增加 casts（成功/尝试）列
  --help               显示本帮助

内置对手: ${allOpponents().map((o) => o.id).join(' / ')}`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const needValue = ['vs', 'seeds', 'seed-base', 'tier', 'self', 'lineups', 'out', 'trace', 'trace-out'];
    if (needValue.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      out[key] = v;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

/* ---------------- 我方身体 ---------------- */

const SELF_IDENTITY = { publicId: 'u_ai_bench_self', playerId: 'pl_ai_bench_self' };

function buildSelf(spec, program) {
  const raw = String(spec === undefined || spec === null ? 'starter' : spec).trim();
  if (raw === '' || raw === 'starter') {
    const st = starterMod.buildStarter(SELF_IDENTITY);
    if (!st || st.ok !== true) throw new Error('构建 starter 身体失败（server/starter.js buildStarter）');
    const loadout = clone(st.loadout);
    loadout.ai = clone(program);
    loadout.aiId = 'ai_bench_self';
    return {
      source: 'starter', label: 'starter（role_bal + 3 技能 + 插件）',
      loadout, warehouse: st.warehouse,
      assembly: quickmatch.assemblyOf(loadout, st.warehouse),
    };
  }
  if (rankedMod.DEFAULT_AI_PRESETS.includes(raw)) {
    const loadout = rankedMod.buildDefaultLoadout(SELF_IDENTITY, { preset: raw });
    loadout.ai = clone(program);
    loadout.aiId = 'ai_bench_self';
    return {
      source: `ranked:${raw}`, label: `ranked 预设 ${raw}（role_bal + 3 技能）`,
      loadout, warehouse: null, assembly: quickmatch.assemblyOf(loadout, null),
    };
  }
  // 文件：{loadout, warehouse?} 或直接 loadout
  const file = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
  if (!fs.existsSync(file)) throw new Error(`--self 无法识别：${raw}（可用 starter|steady|aggressive|kite|<文件>）`);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const loadout = clone(parsed.loadout || parsed);
  loadout.ai = clone(program);
  loadout.aiId = 'ai_bench_self';
  return {
    source: `file:${file}`, label: `loadout 文件 ${path.basename(file)}`,
    loadout, warehouse: parsed.warehouse || null, assembly: quickmatch.assemblyOf(loadout, parsed.warehouse || null),
  };
}

/* ---------------- 汇总 ---------------- */

function pct(n, d) {
  if (!d) return '0%';
  return `${Math.round((n / d) * 100)}%`;
}

function fmtNum(n) {
  const v = Math.round(n * 10) / 10;
  return String(v);
}

function summarizeOpponent(oppId, runs) {
  const W = runs.filter((r) => r.result === 'W').length;
  const L = runs.filter((r) => r.result === 'L').length;
  const D = runs.filter((r) => r.result === 'D').length;
  const ticks = runs.reduce((a, r) => a + (r.ticks || 0), 0);
  const idle = runs.reduce((a, r) => a + (r.idleTicks || 0), 0);
  const totalTicks = runs.reduce((a, r) => a + (r.ticks || 0), 0);
  const sum = (f) => runs.reduce((a, r) => a + (f(r) || 0), 0);
  const verdicts = [...new Set(runs.map((r) => r.verdict))];
  const rejectReasons = {};
  for (const r of runs) for (const [k, v] of Object.entries(r.rejects || {})) rejectReasons[k] = (rejectReasons[k] || 0) + v;
  return {
    opponent: oppId,
    W, L, D, runs: runs.length,
    avgTicks: runs.length ? Math.round((ticks / runs.length) * 10) / 10 : 0,
    dmgDealt: sum((r) => r.dmgDealt),
    dmgTaken: sum((r) => r.dmgTaken),
    idlePct: totalTicks ? Math.round((idle / totalTicks) * 1000) / 10 : 0,
    outOfRangeCast: sum((r) => r.outOfRangeCast),
    castsAttempted: sum((r) => r.castsAttempted),
    castsSucceeded: sum((r) => r.castsSucceeded),
    verdicts,
    rejectReasons,
  };
}

function printTable(rows, wide) {
  const head = wide
    ? ['opponent', 'W/L/D', 'avgTicks', 'dmgDealt/Taken', 'idle%', 'outOfRangeCast', 'casts(ok/try)', 'verdicts']
    : ['opponent', 'W/L/D', 'avgTicks', 'dmgDealt/Taken', 'idle%', 'outOfRangeCast', 'verdicts'];
  const body = rows.map((r) => {
    const line = [
      r.opponent,
      `${r.W}/${r.L}/${r.D}`,
      fmtNum(r.avgTicks),
      `${r.dmgDealt}/${r.dmgTaken}`,
      `${r.idlePct}%`,
      String(r.outOfRangeCast),
    ];
    if (wide) line.push(`${r.castsSucceeded}/${r.castsAttempted}`);
    line.push(r.verdicts.join(',') || '-');
    return line;
  });
  const widths = head.map((h, i) => Math.max(strWidth(h), ...body.map((b) => strWidth(b[i]))));
  const pad = (s, w) => s + ' '.repeat(Math.max(0, w - strWidth(s)));
  log(head.map((h, i) => pad(h, widths[i])).join('  '));
  for (const line of body) log(line.map((c, i) => pad(c, widths[i])).join('  '));
}

// 中文字符按 2 列宽（表格对齐用；对手名/verdict 目前都是 ASCII，留作兜底）
function strWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  return w;
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) {
    log(USAGE);
    return args.help ? 0 : 2;
  }
  const programSpec = args._[0];
  const loaded = await loadProgram(programSpec);
  const seeds = Math.max(1, Number.parseInt(args.seeds === undefined ? '10' : args.seeds, 10) || 10);
  const seedBase = Number.parseInt(args['seed-base'] === undefined ? '1' : args['seed-base'], 10) || 1;
  const tier = args.tier || 'common';
  const wide = args.wide === true;
  const lineups = args.lineups === undefined ? 2 : Math.max(2, Number.parseInt(args.lineups, 10) || 2);
  const opponents = selectOpponents(args.vs === undefined ? 'tank,walker,dodger' : args.vs);
  const traceSeed = args.trace === undefined ? null : Number.parseInt(args.trace, 10);
  const self = buildSelf(args.self, loaded.program);
  const progSummary = summarizeProgram(loaded.program);

  log(`程序   ${loaded.file}`);
  log(`        hash=${loaded.hash}  version=${loaded.version}  form=${loaded.form}  nodes=${progSummary.nodes}  actions=${progSummary.actions.length}`);
  if (loaded.warnings.length > 0) {
    log(`        warnings=${loaded.warnings.length}（不阻断）: ${loaded.warnings.slice(0, 3).map((w) => w.code || w.message).join(', ')}`);
  }
  log(`我方   ${self.label}  role=${self.assembly && self.assembly.role ? self.assembly.role.templateId : '-'}  skills=${(self.assembly && self.assembly.skills ? self.assembly.skills.map((s) => s.templateId) : []).join(',')}`);
  log(`对手   ${opponents.map((o) => o.id).join(', ')}   seeds=${seeds}（${seedBase}..${seedBase + seeds - 1}）  tier=${tier}`);
  log('');

  const summary = [];
  const runRecords = [];
  const traceRuns = [];
  let traceFile = null;

  for (const opp of opponents) {
    const rows = [];
    for (let i = 0; i < seeds; i += 1) {
      const seed = seedBase + i;
      const wantTrace = traceSeed !== null && traceSeed === seed;
      const r = runOfflineBattle({
        p1: { loadout: self.loadout, warehouse: self.warehouse },
        p2: { loadout: opp.loadout, warehouse: opp.warehouse },
        tier, seed, trace: wantTrace,
      });
      if (!r.ok) {
        throw new Error(`对局无法实例化（opponent=${opp.id} seed=${seed} side=${r.side}）：${JSON.stringify((r.errors || []).slice(0, 3))}`);
      }
      const result = r.winner === 'p1' ? 'W' : r.winner === 'p2' ? 'L' : 'D';
      const record = {
        opponent: opp.id,
        seed,
        result,
        winner: r.winner,
        phase: r.phase,
        verdict: verdictToken(r),
        ticks: r.ticks,
        timeout: r.timeout,
        idleTicks: r.p1.idleTicks,
        idlePct: r.ticks ? Math.round((r.p1.idleTicks / r.ticks) * 1000) / 10 : 0,
        castsAttempted: r.p1.castsAttempted,
        castsSucceeded: r.p1.castsSucceeded,
        outOfRangeCast: r.p1.outOfRangeCast,
        dmgDealt: r.p1.dmgDealt,
        dmgTaken: r.p1.dmgTaken,
        roleDmgDealt: r.p1.roleDmgDealt,
        roleDmgTaken: r.p1.roleDmgTaken,
        baseDmgDealt: r.p1.baseDmgDealt,
        baseDmgTaken: r.p1.baseDmgTaken,
        hpLeft: r.p1.hpLeft,
        foeHpLeft: r.p2.hpLeft,
        baseHpLeft: r.p1.baseHpLeft,
        foeBaseHpLeft: r.p2.baseHpLeft,
        rejects: r.p1.rejects,
        invalidActions: r.p1.invalidActions,
        hits: r.p1.hits,                 // 每次受击：tick / 数量 / 原因（bullet/collision/dot/thorns）/ 暴击背击
        controls: r.p1.controls,          // 每次被控：tick / displacement / remaining
        deaths: r.p1.deaths,              // 死亡 tick 与原因
        foe: {
          idlePct: r.p2.ticks ? Math.round((r.p2.idleTicks / r.p2.ticks) * 1000) / 10 : 0,
          castsAttempted: r.p2.castsAttempted,
          castsSucceeded: r.p2.castsSucceeded,
          dmgDealt: r.p2.dmgDealt,
          rejects: r.p2.rejects,
        },
        actionCounts: r.p1.actionCounts,
      };
      runRecords.push(record);
      rows.push(record);

      if (wantTrace && r.trace) {
        traceRuns.push({ opponent: opp.id, seed, ticks: r.trace });
      }
    }
    summary.push(summarizeOpponent(opp.id, rows));
  }

  printTable(summary, wide);
  log('');
  const totalRuns = runRecords.length;
  const wins = runRecords.filter((r) => r.result === 'W').length;
  log(`总战绩 ${wins}/${totalRuns} 胜（${pct(wins, totalRuns)}）  平 ${runRecords.filter((r) => r.result === 'D').length}  负 ${runRecords.filter((r) => r.result === 'L').length}`);
  const castOk = runRecords.reduce((a, r) => a + r.castsSucceeded, 0);
  const castTry = runRecords.reduce((a, r) => a + r.castsAttempted, 0);
  log(`技能释放 成功 ${castOk} / 尝试 ${castTry}（${pct(castOk, castTry)}）  超射程 ${runRecords.reduce((a, r) => a + r.outOfRangeCast, 0)}  空闲帧 ${runRecords.reduce((a, r) => a + r.idleTicks, 0)}/${runRecords.reduce((a, r) => a + r.ticks, 0)}`);

  // ---- 输出 JSON ----
  const payload = {
    tool: 'ai-bench',
    version: 1,
    generatedAt: new Date().toISOString(),
    program: {
      spec: programSpec, file: loaded.file, hash: loaded.hash, version: loaded.version,
      form: loaded.form, migrated: loaded.migrated, warnings: loaded.warnings,
      nodes: progSummary.nodes, actions: progSummary.actions,
    },
    self: {
      source: self.source, label: self.label,
      role: self.assembly && self.assembly.role ? self.assembly.role.templateId : null,
      skills: self.assembly && self.assembly.skills ? self.assembly.skills.map((s) => s.templateId) : [],
      assembly: self.assembly,
    },
    config: { opponents: opponents.map((o) => o.id), seeds, seedBase, tier, lineupCount: lineups },
    opponents: opponents.map((o) => ({ id: o.id, label: o.label, source: o.source, meta: o.meta })),
    summary,
    runs: runRecords,
    traceFile: null,
  };

  if (traceRuns.length > 0) {
    const outFile = args['trace-out']
      ? (path.isAbsolute(args['trace-out']) ? args['trace-out'] : path.resolve(process.cwd(), args['trace-out']))
      : path.join(os.tmpdir(), `ai-bench-trace-${loaded.hash.slice(0, 8)}-seed${traceSeed}.json`);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const tracePayload = {
      tool: 'ai-bench',
      programFile: loaded.file,
      programHash: loaded.hash,
      seed: traceSeed,
      note: '每 tick：行动（驱动器产出的原始动作名）+ 双方快照 + damages + 决策链路（trace path 序列，末条 action 的 path = 行动来源节点）',
      runs: traceRuns,
    };
    fs.writeFileSync(outFile, `${JSON.stringify(tracePayload, null, 1)}\n`, 'utf8');
    traceFile = outFile;
    payload.traceFile = outFile;
    const span = traceRuns.reduce((a, x) => a + x.ticks.length, 0);
    const decisions = traceRuns.reduce((a, x) => a + x.ticks.filter((t) => t.decision && t.decision.p1 && t.decision.p1.actionSource).length, 0);
    log(`trace   ${outFile}（${traceRuns.length} 场 / ${span} tick，含行动来源节点 ${decisions} 条）`);
  }

  if (args.out) {
    const outFile = path.isAbsolute(args.out) ? args.out : path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    log(`JSON    ${outFile}`);
  }
  if (args['print-json']) log(JSON.stringify(payload, null, 2));
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-bench] ${e && e.message ? e.message : e}\n`);
    if (process.env.AI_BENCH_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  });
