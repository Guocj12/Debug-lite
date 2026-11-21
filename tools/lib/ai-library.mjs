'use strict';
/* tools/lib/ai-library.mjs —— 账号 AI 库的**唯一入口**（ai-deploy / ai-arena / ai-prune 共用）
 *
 * 为什么要这一层：
 *   POST /api/v1/me/ai 是"纯新建"语义 —— 同一个程序跑两次就两条，"跑一轮迭代实际多两条"
 *   （ai-arena 内部又部署一次）。用户要的语义是「**每轮/每版本只留一条**，不同版本各留一条」，
 *   也就是库里的条目 = 版本链（v1 → v2 → v3…），而不是运行流水账。
 *
 * 所以这里把「条目身份」定死成两个键，顺序判定（都不猜字段，全用真实 GET /me/ai 的返回）：
 *   ① **同名**          → PUT /me/ai/:aiId（编辑保存，aiId 不变，不新增）
 *   ② **同程序哈希**    → 直接复用那条（打印 reuse aiId=…，一个字节都不写）
 *   ③ 都没有            → POST /me/ai（新建）
 * 默认名字 = `<程序文件名>-<程序哈希前6位>`（p2-bb7264），**名字即版本**，同一版本永远同名。
 *
 * 哈希口径与 server 完全同源：server/ai/ast.js 的 programHash（不是自己再造一套）。
 */
import { api } from './http.mjs';
import { cjs } from './cjs.mjs';

const ast = cjs('server/ai/ast.js');

/** 服务端 AI 名称上限（server/account.js: AI_NAME_MAX = 24） */
export const AI_NAME_MAX = 24;
/** 初始赠送条目名（永不删） */
export const STARTER_NAME = '新手AI';

/* ---------------- 真实 API 薄封装 ---------------- */

/** GET /me/ai → { items, count, max, usage, draftCount }（items 里每项都带完整 program，可直接哈希） */
export async function listAi(base, token) {
  const data = await api(base, 'GET', '/api/v1/me/ai', { token });
  const items = Array.isArray(data && data.items) ? data.items : [];
  return {
    items,
    count: data && data.count !== undefined ? data.count : items.length,
    max: data && data.max !== undefined ? data.max : null,
    usage: (data && data.usage) || {},
    draftCount: data && data.draftCount !== undefined ? data.draftCount : 0,
  };
}

/** POST /me/ai —— 纯新建（只有"名字/哈希都没命中"时才该走到这里） */
export async function createAi(base, token, { name, program }) {
  return api(base, 'POST', '/api/v1/me/ai', { token, body: { name, program, status: 'ready' } });
}

/** PUT /me/ai/:aiId —— 编辑保存（aiId 不变；部分更新） */
export async function updateAi(base, token, aiId, { name, program, status }) {
  const body = {};
  if (name !== undefined) body.name = name;
  if (program !== undefined) body.program = program;
  if (status !== undefined) body.status = status;
  return api(base, 'PUT', `/api/v1/me/ai/${encodeURIComponent(aiId)}`, { token, body });
}

/** DELETE /me/ai/:aiId —— 被出战配置引用时服务端 409 ai_in_use（本地也先挡一道） */
export async function deleteAi(base, token, aiId) {
  return api(base, 'DELETE', `/api/v1/me/ai/${encodeURIComponent(aiId)}`, { token });
}

/* ---------------- 条目 → 版本键 ---------------- */

/** 条目里的程序哈希（取不到返回 null，不抛） */
export function entryProgramHash(item) {
  if (!item || !item.program || typeof item.program !== 'object') return null;
  try { return ast.programHash(item.program); } catch (e) { return null; }
}

/** 程序对象哈希 */
export function programHashOf(program) { return ast.programHash(program); }

/** 是否初始赠送条目（名字或 aiId 前缀两种口径都认） */
export function isStarter(item) {
  if (!item) return false;
  return item.name === STARTER_NAME || /^ai_starter/i.test(String(item.aiId || ''));
}

/** 程序文件 → 名字前缀（`programs/p2.js` → `p2`） */
export function fileStem(file) {
  const base = String(file || '').replace(/\\/g, '/').split('/').pop() || 'program';
  return base.replace(/\.(js|mjs|cjs|json)$/i, '') || 'program';
}

/** 默认条目名：`<程序文件名>-<哈希前6位>`（截到 24 字符上限内） */
export function defaultAiName(file, hash) {
  const h = String(hash || '').slice(0, 6) || 'nohash';
  const stem = fileStem(file);
  const room = Math.max(1, AI_NAME_MAX - h.length - 1);
  return `${stem.slice(0, room)}-${h}`;
}

/* ---------------- 幂等解析：名字 → 哈希 → 新建 ---------------- */

/**
 * 把"这份程序"解析成库里的**唯一一条**条目。可能写库（PUT/POST），也可能是纯复用（不写）。
 *
 * @returns {Promise<{
 *   aiId:string, mode:'update'|'reuse'|'create',
 *   matchedBy:'name'|'hash'|'none',
 *   name:string, programHash:string, entry:object|null,
 *   before:{count:number, matchingName:number, matchingHash:number},
 *   response:object|null, warnings:string[],
 * }>}
 */
export async function resolveAi(base, token, { name, program, hash }) {
  const wantedName = String(name || '').trim();
  if (wantedName === '' || wantedName.length > AI_NAME_MAX) {
    throw new Error(`AI 名称需 1~${AI_NAME_MAX} 字符，收到 ${JSON.stringify(name)}`);
  }
  const wantedHash = hash || programHashOf(program);
  const lib = await listAi(base, token);
  const notes = [];

  // ① 同名：编辑保存（aiId 不变，库条目数不变）
  const byName = lib.items.find((x) => x && x.name === wantedName) || null;
  if (byName) {
    const oldHash = entryProgramHash(byName);
    if (oldHash && oldHash !== wantedHash) {
      notes.push(`同名条目 ${byName.aiId} 的程序哈希变了（${oldHash.slice(0, 12)} → ${wantedHash.slice(0, 12)}）：按 --name 语义原地更新（要保留旧版本请换个 --name）`);
    }
    const res = await updateAi(base, token, byName.aiId, { name: wantedName, program, status: 'ready' });
    return {
      aiId: byName.aiId,
      mode: 'update',
      matchedBy: 'name',
      name: (res && res.ai && res.ai.name) || wantedName,
      programHash: wantedHash,
      entry: (res && res.ai) || byName,
      before: {
        count: lib.count,
        matchingName: lib.items.filter((x) => x && x.name === wantedName).length,
        matchingHash: lib.items.filter((x) => entryProgramHash(x) === wantedHash).length,
      },
      response: res,
      warnings: (res && res.warnings) || [],
      notes,
    };
  }

  // ② 同程序哈希：直接复用（不新增、不改写）——"这个版本已经在库里了"
  const sameHash = lib.items
    .filter((x) => x && entryProgramHash(x) === wantedHash)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  if (sameHash.length > 0) {
    const hit = sameHash[0];
    if (sameHash.length > 1) {
      notes.push(`同哈希的条目有 ${sameHash.length} 条，复用最新的 ${hit.aiId}（其余可用 ai-prune 收敛）`);
    }
    return {
      aiId: hit.aiId,
      mode: 'reuse',
      matchedBy: 'hash',
      name: hit.name,
      programHash: wantedHash,
      entry: hit,
      before: { count: lib.count, matchingName: 0, matchingHash: sameHash.length },
      response: null,
      warnings: [],
      notes,
    };
  }

  // ③ 新建（一轮新版本的第一条）
  const res = await createAi(base, token, { name: wantedName, program });
  const aiId = res && res.aiId ? res.aiId : null;
  if (!aiId) throw new Error('POST /me/ai 未返回 aiId（响应形状异常）');
  return {
    aiId,
    mode: 'create',
    matchedBy: 'none',
    name: (res && res.ai && res.ai.name) || wantedName,
    programHash: wantedHash,
    entry: (res && res.ai) || null,
    before: { count: lib.count, matchingName: 0, matchingHash: 0 },
    response: res,
    warnings: (res && res.warnings) || [],
    notes,
  };
}

/* ---------------- 剪枝计划（纯函数，不碰网络） ---------------- */

/**
 * 计划：保留「新手AI」+ 最新 N 个**版本**（版本 = 程序哈希），且每条版本只留一条；
 * 永远不删当前出战配置正在用的那条（按 aiId + 程序哈希双口径认）。
 *
 * @param {Array} items        GET /me/ai 的 items
 * @param {object} opts
 * @param {number} opts.keepNewest      保留几个非初始版本（默认 2）
 * @param {?string} opts.activeAiId     当前出战槽的 loadout.aiId
 * @param {?string} opts.activeHash     当前出战槽 loadout.ai 的程序哈希
 * @param {object} opts.usage           GET /me/ai 的 usage（aiId → [slotId]），被别的槽引用也留
 * @returns {{keep:Array, del:Array, versions:Array, active:object|null, keepNewest:number}}
 */
export function planPrune(items, opts) {
  const o = opts || {};
  const keepNewest = Math.max(0, Number.isFinite(Number(o.keepNewest)) ? Number(o.keepNewest) : 2);
  const activeAiId = o.activeAiId || null;
  const activeHash = o.activeHash || null;
  const usage = o.usage || {};
  const all = Array.isArray(items) ? items.filter(Boolean) : [];
  const ts = (x) => Number(x && x.updatedAt) || 0;

  // 分组：初始条目各自成组；其余按程序哈希成组（哈希取不到时退化成按名字成组，保证不会误并）
  const groups = new Map();
  for (const it of all) {
    const hash = entryProgramHash(it);
    const starter = isStarter(it);
    const key = starter ? 'starter' : (hash ? `hash:${hash}` : `name:${it.name}`);
    if (!groups.has(key)) {
      groups.set(key, { key, starter, hash, items: [] });
    }
    groups.get(key).items.push(it);
  }
  for (const g of groups.values()) {
    g.items.sort((a, b) => ts(b) - ts(a)); // 新的在前
    g.latest = g.items[0];
    g.latestAt = ts(g.latest);
    // 出战保护（aiId 与哈希双口径）：这条**永远不删**
    g.protectedItems = g.items.filter((it) => {
      if (activeAiId && it.aiId === activeAiId) return true;
      if (activeHash && entryProgramHash(it) === activeHash) return true;
      return false;
    });
    // 被任意配置槽引用（GET /me/ai 的 usage）：删了会让槽里的 aiId 悬空，也留
    g.refItems = g.items.filter((it) => Array.isArray(usage[it.aiId]) && usage[it.aiId].length > 0);
  }

  const versionGroups = [...groups.values()].filter((g) => !g.starter);
  versionGroups.sort((a, b) => b.latestAt - a.latestAt);
  versionGroups.forEach((g, i) => { g.rank = i + 1; });

  const keep = [];
  const del = [];
  const add = (list, it, reason) => list.push({ aiId: it.aiId, name: it.name, status: it.status, updatedAt: it.updatedAt === undefined ? null : it.updatedAt, programHash: entryProgramHash(it), reason });

  // 初始条目：永远留（同组多条也全留 —— 那是账号自带资产，不属于"我的迭代"）
  for (const g of groups.values()) {
    if (!g.starter) continue;
    for (const it of g.items) add(keep, it, '初始AI（永不删）');
  }

  for (const g of versionGroups) {
    const keepGroup = g.rank <= keepNewest || g.protectedItems.length > 0 || g.refItems.length > 0;
    if (!keepGroup) {
      // 整版淘汰：组内全删（受保护/被引用的组不会走到这里）
      for (const it of g.items) add(del, it, `版本 #${g.rank}（${(g.hash || '').slice(0, 6)}）超出 keep-newest ${keepNewest}`);
      continue;
    }
    // 保留版：默认只留一条 —— 优先出战那条，其次被槽引用那条，最后组内最新
    const keeper = g.protectedItems[0] || g.refItems[0] || g.latest;
    const reasons = [];
    if (g.rank <= keepNewest) reasons.push(`最新 ${keepNewest} 个版本之内（#${g.rank}）`);
    if (keeper.aiId === activeAiId) reasons.push('当前出战配置在用');
    else if (activeHash && entryProgramHash(keeper) === activeHash) reasons.push('与当前出战配置同哈希');
    else if (g.refItems.some((x) => x.aiId === keeper.aiId)) reasons.push(`被配置槽 ${usage[keeper.aiId].join(',')} 引用`);
    add(keep, keeper, reasons.join(' + ') || '同版本仅留一条');
    for (const it of g.items) {
      if (it.aiId === keeper.aiId) continue;
      const slots = usage[it.aiId];
      if (Array.isArray(slots) && slots.length > 0) { add(keep, it, `被配置槽 ${slots.join(',')} 引用`); continue; }
      add(del, it, `同版本重复（版本 #${g.rank} 已留 ${keeper.aiId}）`);
    }
  }

  const active = (() => {
    if (!activeAiId && !activeHash) return null;
    const hit = all.find((it) => (activeAiId && it.aiId === activeAiId)
      || (activeHash && entryProgramHash(it) === activeHash)) || null;
    if (!hit) return activeAiId || activeHash ? { aiId: activeAiId, name: null, programHash: activeHash, missing: true } : null;
    return { aiId: hit.aiId, name: hit.name, programHash: entryProgramHash(hit), updatedAt: hit.updatedAt === undefined ? null : hit.updatedAt, missing: false };
  })();

  // 去重（同一条理论上只会进一个列表，这里保险）
  const uniq = (arr) => {
    const seen = new Set();
    return arr.filter((x) => (seen.has(x.aiId) ? false : (seen.add(x.aiId), true)));
  };

  return {
    keep: uniq(keep),
    del: uniq(del),
    versions: versionGroups.map((g) => ({
      key: g.key, hash: g.hash, rank: g.rank, count: g.items.length,
      latestAt: g.latestAt, latest: g.latest.aiId,
      protectedBy: g.protectedItems.map((x) => x.aiId),
      items: g.items.map((x) => ({ aiId: x.aiId, name: x.name, updatedAt: x.updatedAt === undefined ? null : x.updatedAt })),
    })),
    active,
    keepNewest,
    total: all.length,
  };
}
