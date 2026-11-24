'use strict';
/* server/version.js —— 发布版本信息（Beta 标识）的唯一读取口。
 *
 * 唯一真源：server/data/version.json  { version, channel, buildAt }
 *   · version  = 发布版本号（例 3.1.0-beta.1），/api/v1/health 与 /api/v1/version 都读这里
 *   · channel  = 'beta'（前端横幅据此显示 Beta 提示）
 *   · buildAt  = 构建时间（ISO 8601 UTC）。deploy.ps1 打包时把**包内副本**重写为打包时刻，
 *                仓库里保留的是上一次发布的基线值。
 *
 * 注意与 `ENGINE_VERSION` 的区别（server/index.js）：
 *   引擎版本参与回放兼容判定（journal/snapshot 里记录，用于 engine_mismatch → 410），
 *   发布版本只用于展示与运维健康检查。两者刻意分开，避免换 Beta 号把旧回放全部判过期。
 *
 * 读取失败（文件缺失/JSON 坏）不阻断启动：退回 0.0.0 / dev，并在 health 里体现。
 */
const fs = require('node:fs');
const path = require('node:path');

const VERSION_FILE = path.join(__dirname, 'data', 'version.json');
const FALLBACK = Object.freeze({ version: '0.0.0', channel: 'dev', buildAt: null });

function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const version = typeof src.version === 'string' && src.version.trim() !== '' ? src.version.trim() : FALLBACK.version;
  const channel = typeof src.channel === 'string' && src.channel.trim() !== '' ? src.channel.trim() : FALLBACK.channel;
  const buildAt = typeof src.buildAt === 'string' && src.buildAt.trim() !== '' ? src.buildAt.trim() : null;
  return Object.freeze({ version, channel, buildAt });
}

function readVersion(file) {
  const target = file || VERSION_FILE;
  try {
    // BOM 容错：Windows 打包工具（PowerShell 5.1 的 Set-Content -Encoding UTF8）会写 U+FEFF，
    //   直接 JSON.parse 会抛错 → 版本退回 0.0.0。这里先剥掉再解析。
    const text = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
    return normalize(JSON.parse(text));
  } catch (err) {
    return Object.assign({}, FALLBACK, { error: err && err.message ? err.message : String(err) });
  }
}

const info = readVersion();

module.exports = {
  info,
  readVersion,
  normalize,
  VERSION_FILE,
  FALLBACK,
};
