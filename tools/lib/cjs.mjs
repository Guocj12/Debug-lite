'use strict';
/* tools/lib/cjs.mjs —— 在 ESM 工具里安全地 require 项目 CommonJS 源码
 * 工具（tools/*.mjs）是 ESM；server/** 全是 CommonJS。统一走 createRequire，避免
 * "import 一个 CJS 具名导出" 的兼容性坑（Node 的 CJS 静态分析并非所有文件都能识别）。
 * 只读使用：本文件不改任何项目源码。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** tools/ 目录绝对路径 */
export const TOOLS_DIR = path.resolve(here, '..');
/** 项目根（F:\Game\Debug-lite） */
export const ROOT = path.resolve(TOOLS_DIR, '..');

const requireFromHere = createRequire(import.meta.url);

/** require 项目内 CJS 模块（相对项目根；接受 'server/core/engine.js' 这种形态） */
export function cjs(relPath) {
  return requireFromHere(path.join(ROOT, relPath));
}

/** 解析项目内相对路径（命令行参数 → 绝对路径） */
export function rootPath(p) {
  return path.isAbsolute(p) ? p : path.resolve(ROOT, p);
}
