#!/usr/bin/env node
'use strict';
/* tools/log-rotate.cjs —— 运行日志滚动 / 保留期清理（B2，2026-11-24）
 *
 * 规则（与 server/logging.js 内置 sink **同一套**）：
 *   · 单文件 ≥ maxBytes（默认 10MB）→ 滚成 `<name>.1/.2/…`，最多保留 maxFiles 份（默认 5，含当前）。
 *   · 轮转文件与遗留运行日志（`runtime/srv*.log`、`runtime/*.log`）超过 retainDays（默认 3 天）→ 删除。
 *   · `runtime/journal/` 是业务数据（真源），**永不**在此清理。
 *
 * 扫描目录：默认 `<dataDir>/logs`（runtime/logs，服务与启动脚本的统一日志目录）
 *           + `<dataDir>` 第一层（历史遗留的 srv*.log / *.log）。
 *
 * 用法：
 *   node tools/log-rotate.cjs                     # 按 service-config.log 的阈值清理
 *   node tools/log-rotate.cjs --dry-run --json    # 只报告，不删/不改
 *   node tools/log-rotate.cjs --dir runtime/logs --max-bytes 5242880 --max-files 3 --retain-days 7
 *   node tools/log-rotate.cjs --data-dir D:\dl\runtime
 *
 * 部署建议：随服务内置滚动即可（写入时自动滚）；本脚本用于**离线**巡检/清理，或给 Cron/计划任务
 *   每小时兜底跑一次（服务运行时轮转活动文件在 Windows 上可能被占用，失败会记在输出里，不影响服务）。
 */

const path = require('node:path');
const loggingMod = require('../server/logging.js');

function parseArgs(argv) {
  const out = { json: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      i += 1;
      return v;
    };
    if (a === '--dir') out.dir = next();
    else if (a === '--data-dir') out.dataDir = next();
    else if (a === '--max-bytes') out.maxBytes = Number(next());
    else if (a === '--max-files') out.maxFiles = Number(next());
    else if (a === '--retain-days') out.retainDays = Number(next());
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数 ${a}`);
  }
  return out;
}

function humanReport(result, extra) {
  const lines = [];
  lines.push(`[log-rotate] mode=${extra.mode} dirs=${result.dirs.join(', ')}`);
  lines.push(`[log-rotate] maxBytes=${result.maxBytes} maxFiles=${result.maxFiles} retainDays=${result.retainDays} dryRun=${result.dryRun}`);
  if (result.actions.length === 0) lines.push('[log-rotate] 无需处理（没有超限/过期文件）');
  for (const a of result.actions) {
    if (a.action.startsWith('rotate')) lines.push(`  rotate  ${a.file}  (${a.size} bytes${a.result && a.result.kept !== undefined ? `, keep ${a.result.kept}` : ''})`);
    else if (a.action.startsWith('drop-overflow')) lines.push(`  drop    ${a.file}  (index ${a.index} > maxFiles-1)`);
    else if (a.action.startsWith('purge-old')) lines.push(`  purge   ${a.file}  (older than ${result.retainDays}d)`);
  }
  lines.push(`[log-rotate] 动作 ${result.actions.length} 项`);
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('node tools/log-rotate.cjs [--dir <logs>] [--data-dir <runtime>] [--max-bytes N] [--max-files N] [--retain-days N] [--dry-run] [--json]\n');
    return 0;
  }
  const policy = loggingMod.resolveLogPolicy({ env: process.env });
  const dataDir = args.dataDir
    ? path.resolve(args.dataDir)
    : (process.env.DL_DATA_DIR ? path.resolve(process.env.DL_DATA_DIR) : path.join(__dirname, '..', 'runtime'));
  const logsDir = args.dir ? path.resolve(args.dir) : policy.dir;
  const dirs = [...new Set([logsDir, dataDir])];
  const result = loggingMod.rotateLogs({
    dirs,
    maxBytes: Number.isInteger(args.maxBytes) && args.maxBytes > 0 ? args.maxBytes : policy.maxBytes,
    maxFiles: Number.isInteger(args.maxFiles) && args.maxFiles >= 1 ? args.maxFiles : policy.maxFiles,
    retainDays: Number.isFinite(args.retainDays) && args.retainDays >= 0 ? args.retainDays : policy.retainDays,
    dryRun: args.dryRun,
    now: Date.now(),
  });
  if (args.json) process.stdout.write(`${JSON.stringify({ policy, dataDir, ...result }, null, 2)}\n`);
  else process.stdout.write(`${humanReport(result, { mode: policy.mode })}\n`);
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`[log-rotate] 失败：${err && err.message}`);
  process.exitCode = 1;
}
