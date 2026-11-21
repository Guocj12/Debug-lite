'use strict';
/* tools/lib/program.mjs —— 程序文件加载（tools/*.mjs 共用）
 *
 * 目标：`node tools/ai-bench.mjs programs/kite.js` 这种命令行参数能被稳妥地变成
 * **已通过 ast.validateProgram 的 v2 program AST**。DSL（server/ai/dsl.js）尚未落地，
 * 故本文件直接兼容以下既有形态（都能被 server 的 /me/ai 接受，因为最终产物就是 AST）：
 *
 *   ① module.exports = <program AST>                 （type:'program'）
 *   ② module.exports = { program: <AST> }            （带元信息的包装）
 *   ③ module.exports = <AST> / ()=>AST 的工厂函数     （同步或 async 均可）
 *   ④ module.exports = <积木蓝图 blueprint>           （{body:[...], nodes…} → blueprint.compileBlueprint）
 *   ⑤ .json 文件                                      （JSON 里就是以上任一种）
 *   ⑥ ESM 程序（export default <AST>）
 *
 * 路径解析顺序（都不存在就报错，并在错误里列出试过的路径）：
 *   cwd 相对 → 项目根相对 → tools/samples/<basename> → 原名去扩展再补 .js/.mjs/.json
 * 第 3 条是为了让 `programs/kite.js` 在用户还没建 programs/ 时也能用内置样例跑通。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cjs, ROOT, TOOLS_DIR } from './cjs.mjs';

const ast = cjs('server/ai/ast.js');
const blueprint = cjs('server/ai/blueprint.js');

const EXT_TRIES = ['.js', '.mjs', '.cjs', '.json'];

/** 命令行给的 spec → 候选绝对路径列表（保序、去重） */
export function programCandidates(spec) {
  const raw = String(spec || '').trim();
  if (raw === '') return [];
  const out = [];
  const push = (p) => {
    const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(p);
    if (!out.includes(abs)) out.push(abs);
  };
  const base = path.basename(raw);
  const noExt = base.replace(/\.(js|mjs|cjs|json)$/i, '');
  // ① 原样（cwd 相对）
  push(raw);
  for (const ext of EXT_TRIES) if (!path.extname(raw)) push(raw + ext);
  // ② 项目根相对
  push(path.join(ROOT, raw));
  // ③ tools/samples/<basename>
  push(path.join(TOOLS_DIR, 'samples', base));
  push(path.join(TOOLS_DIR, 'samples', `${noExt}.js`));
  // ④ 只给名字（如 `kite`）
  if (!base.includes('.')) {
    for (const ext of EXT_TRIES) push(path.join(TOOLS_DIR, 'samples', base + ext));
  }
  return out;
}

/** spec → {file, tried}；找不到 → 抛错（错误里带全部尝试路径 + 可用样例清单） */
export function resolveProgramFile(spec) {
  const tried = programCandidates(spec);
  for (const p of tried) {
    try {
      if (fs.statSync(p).isFile()) return { file: p, tried };
    } catch (e) { /* 不存在：继续 */ }
  }
  const samples = listSamples();
  const err = new Error(
    `找不到程序文件：${spec}\n已尝试：\n  ${tried.join('\n  ')}\n`
    + `内置样例：${samples.length ? samples.join(' / ') : '(tools/samples 为空)'}`,
  );
  err.code = 'program_not_found';
  throw err;
}

/** tools/samples 下的样例名（用于错误提示与 --help） */
export function listSamples() {
  try {
    return fs.readdirSync(path.join(TOOLS_DIR, 'samples'))
      .filter((f) => /\.(js|mjs|cjs|json)$/i.test(f))
      .map((f) => `tools/samples/${f}`)
      .sort();
  } catch (e) {
    return [];
  }
}

// ---- 形态归一：任意导出 → program AST（或抛错） ----
function isProgram(v) {
  return !!v && typeof v === 'object' && v.type === 'program' && v.body && typeof v.body === 'object';
}

function looksBlueprint(v) {
  return !!v && typeof v === 'object' && !isProgram(v)
    && (Array.isArray(v.body) || Array.isArray(v.nodes) || typeof v.blueprintVersion === 'number');
}

async function normalizeExported(mod, file) {
  const seen = new Set();
  const walk = async (v) => {
    if (typeof v === 'function') return walk(await v());
    if (v && typeof v === 'object') {
      if (seen.has(v)) throw new Error('程序导出对象自引用');
      seen.add(v);
      if (isProgram(v)) return { program: v, form: 'program' };
      if (v.program !== undefined) {
        const r = await walk(v.program);
        return { program: r.program, form: `wrapped:${r.form}` };
      }
      if (v.default !== undefined) {
        const r = await walk(v.default);
        return { program: r.program, form: `esm:${r.form}` };
      }
      if (v.ast !== undefined) {
        const r = await walk(v.ast);
        return { program: r.program, form: `wrapped:ast:${r.form}` };
      }
      if (v.blueprint !== undefined) {
        const r = await walk(v.blueprint);
        return { program: r.program, form: `blueprint:${r.form}` };
      }
      if (looksBlueprint(v)) {
        const c = blueprint.compileBlueprint(v);
        if (!c.ok) {
          const msg = (c.errors || []).slice(0, 8).map((e) => `  ${e.path || ''} ${e.code}: ${e.message}`).join('\n');
          throw new Error(`积木蓝图编译失败（${file}）：\n${msg}`);
        }
        return { program: c.program, form: 'blueprint-compiled' };
      }
    }
    throw new Error(
      `无法识别的程序导出（${file}）：${Object.prototype.toString.call(v)}。`
      + '可接受：program AST / {program} / ()=>program / blueprint / JSON。',
    );
  };
  return walk(mod);
}

async function loadModuleFile(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.json') return JSON.parse(fs.readFileSync(file, 'utf8'));
  const src = fs.readFileSync(file, 'utf8');
  // 与 tools/ai-check.mjs 同一判据：源码里有 export/import 就当 ESM，否则按 CJS require。
  // .js 在 commonjs 包里不能被 import → 复制成同目录 .mjs 再 import（相对引用保持可解析），用完即删。
  const looksEsm = /(^|\n)\s*(export\s+default|export\s*\{|import\s+(?:[\w*{]|['"]))/m.test(src);
  if (!looksEsm) return cjs(path.relative(ROOT, file));
  if (ext === '.mjs') return import(pathToFileURL(file).href);
  const tmp = path.join(path.dirname(file), `.ai-tool-${process.pid}-${Date.now()}.mjs`);
  try {
    fs.copyFileSync(file, tmp);
    return await import(pathToFileURL(tmp).href);
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* 清理失败不影响结果 */ }
  }
}

/**
 * 加载 + 迁移 + 静态校验。
 * @returns {Promise<{program, hash, file, form, warnings, migrated, stats, version}>}
 */
export async function loadProgram(spec) {
  const { file, tried } = resolveProgramFile(spec);
  const mod = await loadModuleFile(file);
  const { program: rawProgram, form } = await normalizeExported(mod, file);
  const mig = ast.migrateProgram(rawProgram);
  if (mig.error) {
    throw new Error(`程序版本无法迁移（${file}）：${mig.error}`);
  }
  const program = mig.migrated ? mig.program : rawProgram;
  const v = ast.validateProgram(program);
  if (!v.ok) {
    const msg = (v.errors || []).slice(0, 10)
      .map((e) => `  ${e.path || '<root>'}  ${e.code}: ${e.message}`).join('\n');
    const err = new Error(`程序未通过 ast.validateProgram（${file}）：\n${msg}`);
    err.code = 'program_invalid';
    err.details = v.errors;
    throw err;
  }
  return {
    program,
    hash: ast.programHash(program),
    file,
    form,
    warnings: Array.isArray(v.warnings) ? v.warnings : [],
    migrated: !!mig.migrated,
    version: program.version,
    stats: ast.statsOf ? ast.statsOf(program) : null,
    tried,
  };
}

/** 程序哈希（与 server 同源：ast.programHash） */
export function programHash(program) {
  return ast.programHash(program);
}

/** 供 ai-deploy 打印的 AST 摘要（节点数 / 动作数） */
export function summarizeProgram(program) {
  let nodes = 0;
  const actions = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (typeof n.type === 'string') nodes += 1;
    if (n.type === 'action' && typeof n.name === 'string') actions.push(n.name);
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  })(program && program.body);
  return { nodes, actions };
}
