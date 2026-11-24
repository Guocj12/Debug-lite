'use strict';
/* server/logging.js —— 日志策略 + 文件落地 + 轮转（B2，2026-11-24）
 *
 * 为什么单独一层：`shared/log.js` 是零依赖的**纯过滤/环形缓冲**（契约：自身不得 IO）；
 *   真正的"写到哪、写多少、留多久"必须在 server 层决定。本模块是 server 层唯一的日志写盘实现，
 *   内置滚动（大小）+ 保留（天数），并与 `tools/log-rotate.cjs` 共用同一套规则。
 *
 * 配置（server/data/service-config.json 的 `log` 段；环境变量优先）：
 *   log: { level: 'debug', mode: 'dev', dir: 'logs', maxBytes: 10485760, maxFiles: 5, retainDays: 3 }
 *   环境变量：DL_LOG_MODE=prod|dev、DL_LOG_LEVEL=<silent|fatal|error|warn|info|debug|trace|all>、DL_LOG_DIR=<路径>
 *
 * 模式语义：
 *   dev  —— 保持旧行为：级别 = log.level / DL_LOG_LEVEL（默认 debug），**记录每请求 access log**。
 *   prod —— 面向 2C2G 部署：级别下限抬到 **warn**（debug/info 一律不写盘），且**不记录 access log**
 *           （api.req/api.res 是每请求两行的主要写放大来源）。
 *
 * 目录：默认 `<dataDir>/logs`（即 `runtime/logs/`）。`dir` 为相对路径时相对 dataDir 解析。
 *   启动脚本（scripts/start-server.ps1）把 stdout/stderr 也重定向到同一目录，运维只需看一个地方。
 */

const fs = require('node:fs');
const path = require('node:path');
const fsatomic = require('./store/fsatomic.js');

const DEFAULT_LOG_CONFIG = Object.freeze({
  level: 'debug',
  mode: 'dev',
  dir: 'logs',
  maxBytes: 10 * 1024 * 1024,
  maxFiles: 5,
  retainDays: 3,
});

// shared/log.js 的 LEVELS 数值（-1..99）；只为"prod 下限 warn"与级别名解析服务
const LEVEL_VALUES = Object.freeze({
  silent: -1, fatal: 0, error: 1, warn: 2, info: 3, debug: 4, trace: 5, all: 99,
});
const LEVEL_NAMES = Object.freeze(Object.fromEntries(Object.entries(LEVEL_VALUES).map(([k, v]) => [v, k])));
const ACCESS_EVENTS = Object.freeze(['api.req', 'api.res']);

function parseLevelName(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(LEVEL_VALUES, key) ? key : null;
}

function normalizeMode(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (v === 'prod' || v === 'production') return 'prod';
  if (v === 'dev' || v === 'development') return 'dev';
  return null;
}

function readFileLogConfig(configDir) {
  if (typeof configDir !== 'string' || configDir === '') return {};
  const body = fsatomic.readJsonSync(path.join(configDir, 'service-config.json'), null);
  return body && typeof body === 'object' && body.log && typeof body.log === 'object' ? body.log : {};
}

// 日志目录解析：绝对路径原样；相对路径相对 dataDir（默认 <repo>/runtime）
function resolveLogDir(dir, dataDir) {
  const root = typeof dataDir === 'string' && dataDir !== ''
    ? path.resolve(dataDir)
    : path.join(__dirname, '..', 'runtime');
  const d = typeof dir === 'string' && dir !== '' ? dir : DEFAULT_LOG_CONFIG.dir;
  return path.isAbsolute(d) ? path.resolve(d) : path.resolve(root, d);
}

// 解析最终策略；返回 { mode, level, levelValue, accessLog, dir, maxBytes, maxFiles, retainDays, sources }
//   - 环境变量 > 配置文件 > 内置默认值
//   - mode=prod 时 level 至少 warn（只写 warn/error）；accessLog 恒 false
function resolveLogPolicy(options) {
  const opts = options || {};
  const env = opts.env || process.env || {};
  const configDir = opts.configDir || path.join(__dirname, 'data');
  const fileCfg = opts.config && typeof opts.config === 'object' ? opts.config : readFileLogConfig(configDir);
  const cfg = { ...DEFAULT_LOG_CONFIG, ...fileCfg };
  const sources = [];

  let mode = normalizeMode(env.DL_LOG_MODE);
  if (mode) sources.push('env:DL_LOG_MODE');
  else {
    mode = normalizeMode(cfg.mode);
    if (mode) sources.push(fileCfg.mode !== undefined ? 'config' : 'default');
  }
  if (!mode) mode = 'dev';

  let levelName = parseLevelName(env.DL_LOG_LEVEL);
  if (levelName) sources.push('env:DL_LOG_LEVEL');
  else {
    levelName = parseLevelName(cfg.level);
    if (levelName) sources.push(fileCfg.level !== undefined ? 'config' : 'default');
  }
  if (!levelName) levelName = DEFAULT_LOG_CONFIG.level;
  let levelValue = LEVEL_VALUES[levelName];
  if (mode === 'prod' && levelValue > LEVEL_VALUES.warn) {
    levelName = 'warn';
    levelValue = LEVEL_VALUES.warn;
    sources.push('prod:clamp-warn');
  }

  const accessLog = mode !== 'prod';
  const maxBytes = Number.isInteger(cfg.maxBytes) && cfg.maxBytes > 0 ? cfg.maxBytes : DEFAULT_LOG_CONFIG.maxBytes;
  const maxFiles = Number.isInteger(cfg.maxFiles) && cfg.maxFiles >= 1 ? cfg.maxFiles : DEFAULT_LOG_CONFIG.maxFiles;
  const retainDays = Number.isFinite(cfg.retainDays) && cfg.retainDays >= 0 ? cfg.retainDays : DEFAULT_LOG_CONFIG.retainDays;
  return {
    mode,
    level: levelName,
    levelValue,
    accessLog,
    dir: resolveLogDir(env.DL_LOG_DIR || cfg.dir, opts.dataDir),
    maxBytes,
    maxFiles,
    retainDays,
    sources,
  };
}

// 一条日志记录的文本行（不含换行）：`<ISO> [level] channel event msg {json}`
function formatLogRecord(record) {
  const r = record || {};
  const ts = Number.isFinite(r.ts) ? new Date(r.ts).toISOString() : new Date().toISOString();
  const data = r.data && typeof r.data === 'object' && Object.keys(r.data).length > 0 ? ` ${JSON.stringify(r.data)}` : '';
  return `${ts} [${r.level || 'info'}] ${r.channel || '-'} ${r.event || '-'} ${r.msg === undefined ? '' : r.msg}${data}`;
}

function statSize(file) {
  try {
    return fs.statSync(file).size;
  } catch (err) {
    return 0;
  }
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch (err) {
    return false;
  }
}

function renameQuiet(from, to) {
  try {
    fs.renameSync(from, to);
    return true;
  } catch (err) {
    return false;
  }
}

function rotatedIndexOf(name) {
  const m = /\.log\.(\d+)$/i.exec(name);
  return m ? Number(m[1]) : 0;
}

// 把一个"活动日志文件"滚成 .1/.2/…（保留 maxFiles-1 份历史；最旧的丢弃）
function rotateFile(file, maxFiles) {
  const keep = Math.max(0, maxFiles - 1);
  const oldest = `${file}.${keep}`;
  if (keep === 0) {
    unlinkQuiet(file);
    return { rotated: true, dropped: oldest, kept: 0 };
  }
  unlinkQuiet(oldest); // 超出份数的最旧文件直接删
  for (let i = keep - 1; i >= 1; i -= 1) {
    const from = `${file}.${i}`;
    if (fs.existsSync(from)) renameQuiet(from, `${file}.${i + 1}`);
  }
  renameQuiet(file, `${file}.1`);
  return { rotated: true, dropped: null, kept: keep };
}

// 保留期清理：删除 dir 下 mtime 早于 retainDays 的日志（活动 *.log 与轮转 *.log.N 都算）。
//   reserved 里的文件（例如当前正在写的 server.log）不会被删。
function purgeOldLogs(dir, retainDays, now, reserved, dryRun) {
  const removed = [];
  if (!(retainDays >= 0)) return removed;
  const cutoff = (Number.isFinite(now) ? now : Date.now()) - retainDays * 86400000;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return removed;
  }
  const keep = reserved instanceof Set ? reserved : new Set();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.log(\.\d+)?$/i.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (keep.has(file)) continue;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (err) {
      continue;
    }
    if (stat.mtimeMs < cutoff) {
      if (dryRun) removed.push(file);
      else if (unlinkQuiet(file)) removed.push(file);
    }
  }
  return removed;
}

// 统一的"跑一次清理/滚动"：供 tools/log-rotate.cjs 与内置 sink 复用。
//   dirs：要扫描的目录数组（活动日志 = 这些目录第一层的 *.log）
//   opts.maxBytes/maxFiles/retainDays/now/dryRun；返回值是可打印/可断言的动作清单。
function rotateLogs(options) {
  const o = options || {};
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const maxBytes = Number.isInteger(o.maxBytes) && o.maxBytes > 0 ? o.maxBytes : DEFAULT_LOG_CONFIG.maxBytes;
  const maxFiles = Number.isInteger(o.maxFiles) && o.maxFiles >= 1 ? o.maxFiles : DEFAULT_LOG_CONFIG.maxFiles;
  const retainDays = Number.isFinite(o.retainDays) && o.retainDays >= 0 ? o.retainDays : DEFAULT_LOG_CONFIG.retainDays;
  const dryRun = o.dryRun === true;
  const dirs = [...new Set((o.dirs || [o.dir]).filter((d) => typeof d === 'string' && d !== '').map((d) => path.resolve(d)))];
  const actions = [];
  for (const dir of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      continue;
    }
    const active = entries
      .filter((e) => e.isFile() && /\.log$/i.test(e.name))
      .map((e) => path.join(dir, e.name))
      .sort();
    for (const file of active) {
      const size = statSize(file);
      if (size < maxBytes) continue;
      if (dryRun) {
        actions.push({ file, action: 'rotate(dry)', size, maxFiles });
        continue;
      }
      actions.push({ file, action: 'rotate', size, result: rotateFile(file, maxFiles) });
    }
    // 份数超限（历史遗留 .7/.8…）：直接删
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const idx = rotatedIndexOf(e.name);
        if (idx > Math.max(0, maxFiles - 1)) {
          const file = path.join(dir, e.name);
          if (dryRun) actions.push({ file, action: 'drop-overflow(dry)', index: idx });
          else if (unlinkQuiet(file)) actions.push({ file, action: 'drop-overflow', index: idx });
        }
      }
    } catch (err) { /* 目录不可读：忽略 */ }
    const reserved = o.protected instanceof Set ? o.protected : new Set();
    const removed = purgeOldLogs(dir, retainDays, now, reserved, dryRun);
    for (const file of removed) actions.push({ file, action: dryRun ? 'purge-old(dry)' : 'purge-old' });
  }
  return { dirs, maxBytes, maxFiles, retainDays, dryRun, actions };
}

// 文件日志 sink：同步追加（不丢日志），按 maxBytes 滚动，按 retainDays 清理。
//   write(record)：只被 logger 的 onRecord 调用（已按级别过滤）。
function createLogSink(options) {
  const o = options || {};
  const dir = o.dir;
  if (typeof dir !== 'string' || dir === '') throw new Error('createLogSink: 需要 dir');
  const baseName = typeof o.baseName === 'string' && o.baseName !== '' ? o.baseName : 'server.log';
  const maxBytes = Number.isInteger(o.maxBytes) && o.maxBytes > 0 ? o.maxBytes : DEFAULT_LOG_CONFIG.maxBytes;
  const maxFiles = Number.isInteger(o.maxFiles) && o.maxFiles >= 1 ? o.maxFiles : DEFAULT_LOG_CONFIG.maxFiles;
  const retainDays = Number.isFinite(o.retainDays) && o.retainDays >= 0 ? o.retainDays : DEFAULT_LOG_CONFIG.retainDays;
  const file = path.join(dir, baseName);
  let fd = null;
  let size = 0;

  function open() {
    fsatomic.ensureDir(dir);
    if (fd === null) {
      fd = fs.openSync(file, 'a');
      size = statSize(file);
    }
    purgeOldLogs(dir, retainDays, Date.now(), new Set([file]));
  }

  function rotate() {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (err) { /* 忽略 */ }
      fd = null;
    }
    rotateFile(file, maxFiles);
    fd = fs.openSync(file, 'a');
    size = statSize(file);
  }

  function write(record) {
    if (fd === null) open();
    const line = `${formatLogRecord(record)}\n`;
    const bytes = Buffer.byteLength(line);
    if (size > 0 && size + bytes > maxBytes) rotate();
    try {
      fs.writeSync(fd, line);
      size += bytes;
    } catch (err) {
      // 日志写失败不得影响业务：退回 stderr（也避免异常冒泡到请求处理）
      try { process.stderr.write(`[log-sink] 写日志失败: ${err && err.message}\n${line}`); } catch (e) { /* 忽略 */ }
    }
  }

  function close() {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (err) { /* 忽略 */ }
      fd = null;
    }
  }

  return { dir, file, maxBytes, maxFiles, retainDays, write, rotate, close, sizeOf: () => size };
}

// 判断一条记录是否是每请求 access log（prod 模式不写）
function isAccessRecord(record) {
  return !!record && ACCESS_EVENTS.includes(record.event);
}

module.exports = {
  DEFAULT_LOG_CONFIG,
  LEVEL_VALUES,
  ACCESS_EVENTS,
  parseLevelName,
  normalizeMode,
  resolveLogDir,
  resolveLogPolicy,
  formatLogRecord,
  rotateFile,
  purgeOldLogs,
  rotateLogs,
  createLogSink,
  isAccessRecord,
};
