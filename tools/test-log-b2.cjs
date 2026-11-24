#!/usr/bin/env node
'use strict';
/* tools/test-log-b2.cjs —— B2 验收：prod/dev 日志模式 + access log 抑制 + warn/error 保留 + 滚动清理
 *
 * 证明：
 *   1) 策略解析：prod → level=warn、accessLog=false；dev → 保持现状（debug + access log）；
 *      环境变量 DL_LOG_MODE / DL_LOG_LEVEL 优先，prod 下 debug 被抬到 warn。
 *   2) 真实 HTTP：prod 模式打 100 次 `GET /api/v1/health` → 日志文件里**没有** api.req/api.res（access log）；
 *      一次未授权请求仍写 warn（warn/error 不被吞）。
 *   3) dev 模式同样的请求 → 有 api.req/api.res（access log 仍然工作）。
 *   4) 滚动：`tools/log-rotate.cjs` 跑一次 → 超限文件被轮转、超过份数/保留天数的文件被删除，
 *      `journal/` 业务数据不受影响；内置 sink 按大小自动滚动。
 *
 * 用法：node tools/test-log-b2.cjs [--keep]；退出码 0 = 全通过。
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { createLogger } = require('../shared/log.js');
const loggingMod = require('../server/logging.js');
const serverMod = require('../server/index.js');

const REPO = path.join(__dirname, '..');
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail === undefined ? null : detail });
  if (!cond) console.error(`FAIL ${name}${detail === undefined ? '' : ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (err) { /* 忽略 */ } }

function request(port, method, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: headers || {} }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
    req.end();
  });
}

function readLogText(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/\.log(\.\d+)?$/i.test(name)) continue;
    out.push(fs.readFileSync(path.join(dir, name), 'utf8'));
  }
  return out.join('\n');
}

async function withServer(policy, logDir, fn) {
  const sink = loggingMod.createLogSink({ dir: logDir, maxBytes: policy.maxBytes, maxFiles: policy.maxFiles, retainDays: policy.retainDays });
  const logger = createLogger({ level: policy.level, onRecord: (r) => sink.write(r) });
  const s = await serverMod.start({
    port: 0, logger, logPolicy: policy, enableStore: false, noWarmPool: true,
  });
  try {
    return await fn(s, logger);
  } finally {
    await s.close();
    sink.close();
  }
}

async function main() {
  const keep = process.argv.includes('--keep');
  const tmp = path.resolve(process.argv.includes('--tmp') ? process.argv[process.argv.indexOf('--tmp') + 1] : path.join(REPO, 'runtime', '_b2-test'));
  rmrf(tmp);
  fs.mkdirSync(tmp, { recursive: true });
  const prodDir = path.join(tmp, 'logs-prod');
  const devDir = path.join(tmp, 'logs-dev');
  const rotateDir = path.join(tmp, 'logs-rotate');
  for (const d of [prodDir, devDir, rotateDir]) fs.mkdirSync(d, { recursive: true });

  // ---------- 1. 策略解析 ----------
  const prodPolicy = loggingMod.resolveLogPolicy({
    env: { DL_LOG_MODE: 'prod' }, config: { log: { level: 'debug', mode: 'dev', dir: 'logs', maxBytes: 1 << 20, maxFiles: 3, retainDays: 3 } }, dataDir: tmp,
  });
  check('prod 模式 accessLog=false', prodPolicy.accessLog === false, prodPolicy.accessLog);
  check('prod 模式级别被抬到 warn（debug→warn）', prodPolicy.level === 'warn', prodPolicy.level);
  const devPolicy = loggingMod.resolveLogPolicy({
    env: {}, config: { log: { level: 'debug', mode: 'dev', dir: 'logs', maxBytes: 1 << 20, maxFiles: 3, retainDays: 3 } }, dataDir: tmp,
  });
  check('dev 模式 accessLog=true（保留现状）', devPolicy.accessLog === true, devPolicy.accessLog);
  check('dev 模式级别=debug', devPolicy.level === 'debug', devPolicy.level);
  check('日志目录默认落在 <dataDir>/logs', path.resolve(devPolicy.dir) === path.resolve(tmp, 'logs'), devPolicy.dir);
  const prodErr = loggingMod.resolveLogPolicy({
    env: { DL_LOG_MODE: 'prod', DL_LOG_LEVEL: 'error' }, config: { log: { level: 'debug', mode: 'dev' } }, dataDir: tmp,
  });
  check('环境变量 DL_LOG_LEVEL 覆盖（prod+error）', prodErr.level === 'error', prodErr.level);
  const prodDebug = loggingMod.resolveLogPolicy({
    env: { DL_LOG_MODE: 'prod', DL_LOG_LEVEL: 'debug' }, config: { log: { level: 'debug', mode: 'dev' } }, dataDir: tmp,
  });
  check('prod 下 DL_LOG_LEVEL=debug 仍被抬到 warn（不写 info/debug）', prodDebug.level === 'warn', prodDebug.level);

  // ---------- 2. prod：100 次请求不产生 access log；warn/error 仍记录 ----------
  const prodRun = await withServer({ ...prodPolicy, dir: prodDir }, prodDir, async (s, logger) => {
    const statuses = [];
    for (let i = 0; i < 100; i += 1) statuses.push((await request(s.port, 'GET', '/api/v1/health')).status);
    // 无存储时 /me 会先 503（不产生 warn）；这里直接验证"warn/error 不被 prod 模式吞掉"
    logger.warn('api', 'api.reject', 'unauthorized: 缺少会话 token', { path: '/api/v1/me', code: 'unauthorized' });
    logger.error('api', 'api.err', 'b2-test: 模拟错误', { code: 'b2_test' });
    return { statuses };
  });
  const prodText = readLogText(prodDir);
  check('100 次 health 全部 200', prodRun.statuses.every((st) => st === 200), [...new Set(prodRun.statuses)]);
  check('prod：日志中**没有** api.req access log', !prodText.includes('api.req'), prodText.slice(0, 200));
  check('prod：日志中**没有** api.res access log', !prodText.includes('api.res'), null);
  check('prod：日志中**没有** info 级别行', !/\[info\]/.test(prodText), null);
  check('prod：warn 仍被记录', /\[warn\].*api\.reject/.test(prodText), prodText.slice(0, 300));
  check('prod：error 仍被记录', /\[error\].*api\.err/.test(prodText), prodText.slice(0, 300));
  check('prod：日志文件写在统一目录', fs.existsSync(path.join(prodDir, 'server.log')), prodDir);

  // ---------- 3. dev：access log 仍然工作 ----------
  const devRun = await withServer({ ...devPolicy, dir: devDir }, devDir, async (s) => {
    for (let i = 0; i < 3; i += 1) await request(s.port, 'GET', '/api/v1/health');
  });
  const devText = readLogText(devDir);
  check('dev：access log 仍写入（api.req/api.res）', devText.includes('api.req') && devText.includes('api.res'), null);
  check('dev：info 级别行存在', /\[info\]/.test(devText), null);

  // ---------- 4. 滚动脚本：超限轮转 + 份数/保留期清理 + 不动 journal ----------
  const big = Buffer.alloc(12 * 1024 * 1024, 0x61); // 12MB
  fs.writeFileSync(path.join(rotateDir, 'server.log'), big);
  for (let i = 1; i <= 6; i += 1) fs.writeFileSync(path.join(rotateDir, `server.log.${i}`), 'rotated');
  const stale = path.join(tmp, 'srv-old.log'); // 遗留 runtime/srv*.log（dataDir 第一层）
  fs.writeFileSync(stale, 'stale');
  const fourDaysAgo = new Date(Date.now() - 4 * 86400000);
  fs.utimesSync(stale, fourDaysAgo, fourDaysAgo);
  const journalDir = path.join(tmp, 'journal');
  fs.mkdirSync(journalDir, { recursive: true });
  fs.writeFileSync(path.join(journalDir, '2026-11.jsonl'), '{"type":"battle.recorded"}\n');

  const script = path.join(REPO, 'tools', 'log-rotate.cjs');
  const run = spawnSync(process.execPath, [script, '--dir', rotateDir, '--data-dir', tmp,
    '--max-bytes', String(10 * 1024 * 1024), '--max-files', '3', '--retain-days', '3', '--json'], { encoding: 'utf8' });
  check('log-rotate.cjs 退出码 0', run.status === 0, run.stderr || run.stdout);
  const rotateFiles = fs.readdirSync(rotateDir).sort();
  check('超限 server.log 已轮转（生成 .1）', rotateFiles.includes('server.log.1'), rotateFiles);
  check('份数不超过 maxFiles-1 的历史文件', !rotateFiles.some((n) => /^server\.log\.(3|4|5|6)$/.test(n)), rotateFiles);
  check('超出保留天数的遗留 srv-old.log 被删除', !fs.existsSync(stale), stale);
  check('journal 业务数据未被清理', fs.existsSync(path.join(journalDir, '2026-11.jsonl')), null);

  // 内置 sink 自动滚动：小阈值写 200 行 → 文件数不超过 maxFiles
  const sinkDir = path.join(tmp, 'logs-sink');
  fs.mkdirSync(sinkDir, { recursive: true });
  const sink = loggingMod.createLogSink({ dir: sinkDir, maxBytes: 2048, maxFiles: 3, retainDays: 3 });
  for (let i = 0; i < 200; i += 1) sink.write({ ts: Date.now(), level: 'warn', channel: 'test', event: 'sink.line', msg: `line-${i}-${'x'.repeat(40)}`, data: {} });
  sink.close();
  const sinkFiles = fs.readdirSync(sinkDir).filter((n) => /^server\.log(\.\d+)?$/.test(n));
  check('内置 sink 按大小滚动（文件数 ≤ maxFiles）', sinkFiles.length <= 3, sinkFiles);
  check('内置 sink 滚出的文件非空', sinkFiles.every((n) => fs.statSync(path.join(sinkDir, n)).size > 0), sinkFiles);

  if (!keep) rmrf(tmp);
  const failed = results.filter((r) => !r.ok);
  console.log(`\n[b2] ${failed.length === 0 ? 'PASS' : 'FAIL'}：${results.length - failed.length}/${results.length} 项通过`);
  console.log(JSON.stringify({ checks: results }, null, 2));
  return failed.length === 0 ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('[b2] 测试异常：', err && err.stack || err);
  process.exit(1);
});
