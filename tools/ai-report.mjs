'use strict';
/* tools/ai-report.mjs —— 给玩家看的赛后报告（markdown，≤40 行）
 *
 *   node tools/ai-report.mjs --results runs/round1.json --for pA-b1 --out runs/pA/05-battles.md
 *
 * 输入：tools/ai-roundrobin.mjs 的 --out（也接受 ai-arena 的旧结果：只有 battles[] 时会退化处理）
 * 输出（markdown）：
 *   ① 该 build 的 N-1 场逐场结果（对手 / 胜负 / 帧数 / verdict）
 *   ② 汇总：胜率、平均帧、「输的场次共同点」（按 verdict + 帧段聚类：早死 / 久战被击杀 / 基地被拆 / 超时）
 *   ③ 每个对手的威胁度排序（赢过它的场次少 = 威胁大）
 *   ④ 末尾留一节 `## 可调整项`（空着，给玩家自己填）
 *
 * 帧段口径：hardCapTick 取自 server/data/battle-config.json（当前 64）；
 *   早死 = 被击杀且帧数 < hardCap/2；久战被击杀 = 被击杀且 ≥ hardCap/2。
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/cjs.mjs';

const USAGE = `用法: node tools/ai-report.mjs --results FILE --for BUILD [--out FILE] [选项]

必填:
  --results FILE      ai-roundrobin.mjs 的结果 JSON（runs/round1.json）
  --for BUILD         给哪个 build 出报告（名字 / account / publicId 三选一）

选项:
  --out FILE          写到 markdown 文件（不给则只打印到 stdout）
  --hard-cap N        帧段口径的硬上限（默认读 server/data/battle-config.json 的 hardCapTick，缺省 64）
  --max-lines N       报告行数上限（默认 40，超出会压缩逐场表）
  --help              本帮助

示例:
  node tools/ai-report.mjs --results runs/round1.json --for pA-b1 --out runs/pA/05-battles.md`;

const VALUED = ['results', 'for', 'out', 'hard-cap', 'max-lines'];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (VALUED.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      out[key] = v;
      i += 1;
    } else out[key] = true;
  }
  return out;
}

function log(s) { process.stdout.write(`${s === undefined ? '' : s}\n`); }

function absOf(spec) {
  return path.isAbsolute(spec) ? spec : path.resolve(process.cwd(), spec);
}

function hardCapDefault() {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/data/battle-config.json'), 'utf8'));
    return Number.isInteger(body.hardCapTick) && body.hardCapTick > 0 ? body.hardCapTick : 64;
  } catch (e) {
    return 64;
  }
}

/* ---------------- 输入归一 ---------------- */

/** 结果文件 → { builds:[{name,account,publicId,...}], matches:[{a,b,winner,resultOfA,ticks,verdict,...}] } */
function readResults(file) {
  const abs = absOf(file);
  if (!fs.existsSync(abs)) throw new Error(`结果文件不存在：${abs}`);
  const body = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const builds = Array.isArray(body.builds) ? body.builds : [];
  if (Array.isArray(body.matches)) {
    return {
      tool: body.tool || 'ai-roundrobin', abs, builds,
      matches: body.matches, summary: body.summary || null,
      buildsSummary: Array.isArray(body.buildsSummary) ? body.buildsSummary : [],
    };
  }
  // 兼容 ai-arena 的旧形态：单账号 vs 多名对手
  if (Array.isArray(body.battles) && body.account) {
    const self = { name: body.account.nickname || body.account.username, account: body.account.username, publicId: body.account.publicId };
    const matches = body.battles.map((b) => ({
      a: self.name,
      b: (b.opponent && (b.opponent.nickname || b.opponent.publicId)) || '?',
      winner: b.winner === 'p1' ? 'p1' : (b.winner === 'p2' ? 'p2' : 'draw'),
      resultOfA: b.result,
      ticks: b.ticks,
      verdict: b.verdict || { token: 'timeout', phase: null },
      seed: b.seed,
      replayId: b.battleId || b.replayId || null,
    }));
    return { tool: 'ai-arena', abs, builds: [self], matches, summary: null };
  }
  throw new Error(`${abs} 既不是 ai-roundrobin 的结果（matches[]），也不是 ai-arena 的结果（battles[]）`);
}

/* ---------------- 该 build 的视角 ---------------- */

function perspectiveOf(results, key) {
  const k = String(key);
  const hit = results.builds.find((b) => b && (b.name === k || b.account === k || b.publicId === k)) || null;
  const name = hit ? hit.name : k;
  const rows = [];
  for (const m of results.matches) {
    const asA = m.a === name || (hit && hit.publicId && m.aPublicId === hit.publicId);
    const asB = m.b === name || (hit && hit.publicId && m.bPublicId === hit.publicId);
    if (!asA && !asB) continue;
    const result = asA ? m.resultOfA : (m.resultOfA === 'W' ? 'L' : (m.resultOfA === 'L' ? 'W' : 'D'));
    rows.push({
      opponent: asA ? m.b : m.a,
      result,
      ticks: m.ticks === undefined ? null : m.ticks,
      verdict: m.verdict || { token: 'unknown', phase: null },
      seed: m.seed,
      replayId: m.replayId,
      hashSelf: asA ? m.hashA : m.hashB,
      hashFoe: asA ? m.hashB : m.hashA,
    });
  }
  if (!hit && rows.length === 0) {
    const names = results.builds.map((b) => b && b.name).filter(Boolean);
    throw new Error(`结果文件里没有 build ${JSON.stringify(k)}；可用：${names.join(' / ') || '(空)'}`);
  }
  return { build: hit || { name, account: name, publicId: null }, rows };
}

/* ---------------- 统计 ---------------- */

const PHASE_LABEL = { base: '基地被拆', role: '角色阵亡' };

function clauseOf(row, hardCap) {
  const token = row.verdict && row.verdict.token ? row.verdict.token : 'unknown';
  const ticks = row.ticks || 0;
  if (token === 'base') return { key: 'base', label: '基地被拆', bucket: 'base' };
  if (token === 'kill') {
    return ticks < hardCap / 2
      ? { key: 'kill_early', label: '早死（被击杀，短局）', bucket: 'kill_early' }
      : { key: 'kill_late', label: '久战被击杀', bucket: 'kill_late' };
  }
  if (token === 'timeout') return { key: 'timeout', label: '超时未分胜负', bucket: 'timeout' };
  if (token === 'draw') return { key: 'draw', label: '平局', bucket: 'draw' };
  return { key: token, label: token, bucket: token };
}

const avg = (list) => (list.length ? Math.round((list.reduce((s, v) => s + (v || 0), 0) / list.length) * 10) / 10 : 0);

function threatRanking(rows, winRateOf) {
  const byFoe = new Map();
  for (const r of rows) {
    const rec = byFoe.get(r.opponent) || { name: r.opponent, W: 0, L: 0, D: 0, ticks: [] };
    if (r.result === 'W') rec.W += 1; else if (r.result === 'L') rec.L += 1; else rec.D += 1;
    rec.ticks.push(r.ticks || 0);
    byFoe.set(r.opponent, rec);
  }
  const list = [...byFoe.values()].map((v) => ({
    ...v,
    avgTicks: avg(v.ticks),
    status: v.W === 0 ? '高' : (v.L === 0 && v.D === 0 ? '低' : '中'),
    foeWinRate: winRateOf.get(v.name) === undefined ? null : winRateOf.get(v.name),
  }));
  // 赢过它的场次少 = 威胁大；同档再按对手整体胜率高者靠前
  list.sort((a, b) => (a.W - b.W) || (b.L - a.L) || ((b.foeWinRate || 0) - (a.foeWinRate || 0)));
  return list;
}

/* ---------------- 报告 ---------------- */

function buildReport(results, name, opts) {
  const hardCap = opts.hardCap;
  const maxLines = opts.maxLines;
  const { build, rows } = perspectiveOf(results, name);
  const winRateOf = new Map((results.builds || []).map((b) => [b.name, b.winRate === undefined ? null : b.winRate]));
  // 结果文件里有 buildsSummary（带 winRate）就用它；否则现场算
  for (const s of Array.isArray(results.buildsSummary) ? results.buildsSummary : []) {
    if (s && s.name) winRateOf.set(s.name, s.winRate);
  }

  const W = rows.filter((r) => r.result === 'W').length;
  const L = rows.filter((r) => r.result === 'L').length;
  const D = rows.filter((r) => r.result === 'D').length;
  const played = rows.length;
  const winRate = played ? Math.round((W / played) * 1000) / 10 : 0;
  const avgTicks = avg(rows.map((r) => r.ticks));

  const lossRows = rows.filter((r) => r.result === 'L');
  const lossClauses = new Map();
  for (const r of lossRows) {
    const c = clauseOf(r, hardCap);
    const rec = lossClauses.get(c.bucket) || { ...c, count: 0, ticks: [], foes: [] };
    rec.count += 1;
    rec.ticks.push(r.ticks || 0);
    rec.foes.push(r.opponent);
    lossClauses.set(c.bucket, rec);
  }
  const lossList = [...lossClauses.values()].sort((a, b) => b.count - a.count);
  const winRows = rows.filter((r) => r.result === 'W');
  const winAvg = avg(winRows.map((r) => r.ticks));
  const lossAvg = avg(lossRows.map((r) => r.ticks));

  const lines = [];
  lines.push(`# ${build.name} 赛后报告`);
  lines.push('');
  lines.push(`- 战绩 **${W}胜${L}负${D}平**（胜率 ${winRate}%）｜平均 ${avgTicks} 帧｜${played} 场`
    + `｜程序 ${build.programHash ? `\`${String(build.programHash).slice(0, 12)}\`` : '(未知)'}`);
  lines.push('');
  lines.push('## 逐场结果');
  lines.push('');
  lines.push('| # | 对手 | 结果 | 帧数 | verdict |');
  lines.push('|---|---|---|---|---|');
  rows.forEach((r, i) => {
    const v = `${r.verdict.token}${r.verdict.phase ? `/${r.verdict.phase}` : ''}`;
    const mark = r.result === 'W' ? '胜' : (r.result === 'L' ? '负' : '平');
    lines.push(`| ${i + 1} | ${r.opponent} | ${mark} | ${r.ticks === null ? '?' : r.ticks} | ${v} |`);
  });
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push(`- 胜率 ${winRate}%（${W}/${played}），平均 ${avgTicks} 帧`
    + `${winRows.length > 0 && lossRows.length > 0 ? `；赢的场次平均 ${winAvg} 帧，输的 ${lossAvg} 帧` : ''}`);
  if (lossRows.length === 0) {
    lines.push('- 没有输的场次：暂无可聚类的败因');
  } else {
    const parts = lossList.map((c) => `${c.label} ${c.count} 场（平均 ${avg(c.ticks)} 帧：${c.foes.join('、')}）`);
    lines.push(`- 败因聚类：${parts.join('；')}`);
    const common = [];
    if (lossList.length === 1) common.push(`全部输在「${lossList[0].label}」`);
    if (winRows.length === 0) {
      common.push('整轮一场未胜 → 先查 AI 是否在射程内开火（空放/站着不动），再谈针对性调整');
    } else if (lossAvg > 0 && winAvg > 0 && lossAvg < winAvg * 0.8) {
      common.push(`输的场次明显更短（${lossAvg} 帧 vs 赢 ${winAvg} 帧）→ 前压/换血吃亏`);
    } else if (lossAvg > 0 && winAvg > 0 && lossAvg > winAvg * 1.2) {
      common.push(`输的场次拖得更久（${lossAvg} 帧 vs 赢 ${winAvg} 帧）→ 消耗/续航不足`);
    }
    if (L >= Math.ceil(played / 2)) common.push('输面过半，先修通用问题再谈针对');
    lines.push(`- 共同点：${common.length ? common.join('；') : '样本太散，暂无明显共性（看逐场 verdict 定位）'}`);
  }
  lines.push('');
  const ranking = threatRanking(rows, winRateOf);
  lines.push('## 对手威胁度（赢过的少 = 威胁大）');
  lines.push('');
  ranking.forEach((t, i) => {
    const foeRate = t.foeWinRate === null || t.foeWinRate === undefined ? '?' : `${t.foeWinRate}%`;
    lines.push(`${i + 1}. ${t.name} ▸ 威胁 ${t.status}（我对它 ${t.W}胜${t.L}负${t.D}平，平均 ${t.avgTicks} 帧；它整体胜率 ${foeRate}）`);
  });
  if (ranking.length === 0) lines.push('（没有对手记录）');
  lines.push('');
  lines.push('## 可调整项');
  lines.push('');

  // ≤ maxLines：先砍对手列表尾部，再把逐场表压成一行
  let out = lines;
  const rankHeader = '## 对手威胁度（赢过的少 = 威胁大）';
  const adjustHeader = '## 可调整项';
  while (out.length > maxLines) {
    const rankIdx = out.indexOf(rankHeader);
    const adjustIdx = out.indexOf(adjustHeader);
    const numbered = [];
    for (let k = rankIdx + 1; k < adjustIdx; k += 1) if (/^\d+\. /.test(out[k])) numbered.push(k);
    if (numbered.length > 1) {
      out.splice(numbered[numbered.length - 1], 1);
      continue;
    }
    const tableStart = out.indexOf('| # | 对手 | 结果 | 帧数 | verdict |');
    const tableEnd = out.indexOf('## 汇总');
    if (tableStart > 0 && tableEnd > tableStart) {
      const compact = `| ${rows.map((r, i) => `${i + 1}.${r.opponent} ${r.result}/${r.ticks === null ? '?' : r.ticks}f`).join(' · ')} |`;
      out = [...out.slice(0, tableStart), compact, ...out.slice(tableEnd)];
      continue;
    }
    break;
  }
  return { text: out.slice(0, maxLines).join('\n'), build, rows, stats: { W, L, D, played, winRate, avgTicks } };
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(USAGE); return 0; }
  if (!args.results || !args.for) { log('需要 --results 和 --for'); log(''); log(USAGE); return 2; }

  const hardCap = Number.parseInt(args['hard-cap'] === undefined ? String(hardCapDefault()) : String(args['hard-cap']), 10) || 64;
  const maxLines = Math.max(12, Number.parseInt(args['max-lines'] === undefined ? '40' : String(args['max-lines']), 10) || 40);
  const results = readResults(String(args.results));
  const report = buildReport(results, String(args.for), { hardCap, maxLines });

  log(`数据   ${results.abs}（${results.tool}，${results.matches.length} 场，${(results.builds || []).length} 个 build）`);
  log(`目标   ${report.build.name}  publicId=${report.build.publicId || '?'}  ${report.stats.played} 场`);
  log('');
  log(report.text);

  if (args.out) {
    const abs = absOf(String(args.out));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${report.text}\n`, 'utf8');
    const lineCount = fs.readFileSync(abs, 'utf8').split('\n').length - 1;
    log('');
    log(`MD     ${abs}（${lineCount} 行）`);
  }
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-report] ${e && e.message ? e.message : e}\n`);
    if (process.env.AI_REPORT_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  });
