'use strict';
/* tools/lib/deploy.mjs —— 把一份程序 AST 部署成"账号的出战 AI"（ai-deploy / ai-arena 共用）
 *
 * 流程（**字段全部以真实响应为准，不猜**）：
 *   ① 解析 AI 库条目（幂等）—— 见 lib/ai-library.mjs：同名 PUT → 同哈希 reuse → 都没有才 POST
 *      · 这一层就是为了解决"每跑一次就往账号 AI 库塞一条"：一轮迭代只留一条，不同版本各一条
 *   ② GET  /api/v1/me/configs   → { slots:[{slotId,name,updatedAt,loadout:{role,skills,ai,aiId}}, …], activeSlotId }
 *   ③ 选槽（--config：active | slot1 | slot2… | <配置名> | 序号）
 *   ④ loadout = 该槽现有 loadout 原样 + 只换 ai / aiId（role 与 3 个技能保持服务端解析后的正文，
 *      这样 PUT 的 uid 引用一定能被权威仓库解析）
 *   ⑤ PUT  /api/v1/me/configs/:slotId { loadout, baseUpdatedAt: 该槽 updatedAt, activate? }
 *   ⑥ GET  /api/v1/me/configs 回读该槽 → aiId + ai 程序哈希比对；GET /api/v1/me/ai 回读 AI 名/状态
 */
import { api } from './http.mjs';
import { cjs } from './cjs.mjs';
import { listAi, resolveAi, entryProgramHash, programHashOf, defaultAiName, createAi, updateAi, deleteAi } from './ai-library.mjs';

const ast = cjs('server/ai/ast.js');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// 兼容旧调用方（ai-deploy 早先直接 import createAi）
export { createAi, updateAi, deleteAi, listAi, resolveAi, entryProgramHash, programHashOf, defaultAiName };

/** 该账号的配置槽列表（GET /me/configs 的真实形状） */
export async function listConfigs(base, token) {
  const data = await api(base, 'GET', '/api/v1/me/configs', { token });
  return {
    slots: Array.isArray(data && data.slots) ? data.slots : [],
    activeSlotId: data ? data.activeSlotId : null,
    maxSlots: data ? data.maxSlots : null,
    unverifiedLoadout: !!(data && data.unverifiedLoadout),
  };
}

/** --config 说明 → 真实槽对象（找不到 → 抛错并列出可用槽） */
export function pickSlot(configs, spec) {
  const slots = configs.slots || [];
  const key = String(spec === undefined || spec === null || spec === '' ? 'active' : spec);
  let hit = null;
  if (key === 'active') {
    hit = slots.find((s) => s.slotId === configs.activeSlotId) || null;
  } else {
    hit = slots.find((s) => s.slotId === key) || null;
    if (!hit) {
      const m = /^slot[-_]?(\d+)$/i.exec(key);
      if (m) {
        const n = Number(m[1]);
        hit = slots.find((s) => s.slotId === `slot${n}`) || slots[n - 1] || null;
      }
    }
    if (!hit) hit = slots.find((s) => s.name === key) || null;
  }
  if (!hit) {
    const list = slots.map((s) => `${s.slotId}${s.slotId === configs.activeSlotId ? '(出战)' : ''}${s.name ? `「${s.name}」` : ''}`).join(' / ');
    throw new Error(`找不到配置槽 ${JSON.stringify(key)}；可用槽：${list || '(该账号没有配置槽)'}`);
  }
  return hit;
}

/**
 * 只读：当前出战（或指定槽）里**已经生效**的那条 AI —— 不写库、不碰配置。
 * ai-arena 的默认模式（--no-deploy）与 --expect-hash 校验都用它。
 *
 * @returns {Promise<{slotId, slotName, wasActive, aiId, programHash, entry, hasProgram, configUpdatedAt}>}
 */
export async function readDeployedAi(base, token, slotSpec) {
  const configs = await listConfigs(base, token);
  const slot = pickSlot(configs, slotSpec);
  const loadout = slot.loadout && typeof slot.loadout === 'object' ? slot.loadout : null;
  if (!loadout) throw new Error(`配置槽 ${slot.slotId} 是空槽（没有 loadout 正文）：先部署一次或在客户端保存一份配置`);
  const aiId = typeof loadout.aiId === 'string' && loadout.aiId !== '' ? loadout.aiId : null;
  const configHash = loadout.ai && typeof loadout.ai === 'object' ? programHashOf(loadout.ai) : null;
  let entry = null;
  let libError = null;
  try {
    const lib = await listAi(base, token);
    entry = (aiId ? lib.items.find((x) => x && x.aiId === aiId) : null) || null;
  } catch (e) { libError = e.message; }
  return {
    slotId: slot.slotId,
    slotName: slot.name === undefined ? null : slot.name,
    wasActive: slot.slotId === configs.activeSlotId,
    activeSlotId: configs.activeSlotId,
    aiId,
    programHash: configHash || (entry ? entryProgramHash(entry) : null),
    entry: entry ? { aiId: entry.aiId, name: entry.name, status: entry.status, updatedAt: entry.updatedAt } : null,
    entryProgramHash: entry ? entryProgramHash(entry) : null,
    hasProgram: !!configHash,
    configUpdatedAt: slot.updatedAt === undefined ? null : slot.updatedAt,
    libError,
  };
}

/**
 * 部署：**幂等**解析 AI 条目 → 写入指定配置槽 → 回读确认。
 * @returns {Promise<{aiId, ai, created, slot, before, after, readback, snapshot}>}
 */
export async function deployProgram({ base, token, program, name, hash, slotSpec, activate }) {
  const configsBefore = await listConfigs(base, token);
  const slot = pickSlot(configsBefore, slotSpec);
  if (!slot.loadout || typeof slot.loadout !== 'object') {
    throw new Error(`配置槽 ${slot.slotId} 是空槽（没有 loadout 正文）：请先在该槽保存一份完整出战配置，或改用 --config active`);
  }
  const wantedHash = hash || programHashOf(program);
  // ① 幂等解析：同名 PUT / 同哈希 reuse / 都没有才 POST
  const resolved = await resolveAi(base, token, { name, program, hash: wantedHash });
  const aiId = resolved.aiId;

  const loadout = clone(slot.loadout);
  loadout.ai = clone(program);
  loadout.aiId = aiId;
  // 蓝图相关字段属于"编辑器源"，程序是手写 AST 时一并清空，避免前端显示成旧蓝图
  for (const k of ['aiBlueprint', 'aiTraceMap', 'aiCompilerVersion']) {
    if (Object.prototype.hasOwnProperty.call(loadout, k)) loadout[k] = null;
  }

  const putBody = { loadout, baseUpdatedAt: slot.updatedAt === undefined ? null : slot.updatedAt };
  if (activate === true) putBody.activate = true;
  const put = await api(base, 'PUT', `/api/v1/me/configs/${encodeURIComponent(slot.slotId)}`, { token, body: putBody });

  // ---- 回读（以服务端返回为准）----
  const configsAfter = await listConfigs(base, token);
  const after = (configsAfter.slots || []).find((s) => s.slotId === slot.slotId) || null;
  const gotHash = after && after.loadout && after.loadout.ai ? ast.programHash(after.loadout.ai) : null;
  let aiLibrary = null;
  let libCount = null;
  try {
    const lib = await api(base, 'GET', '/api/v1/me/ai', { token });
    const items = (lib && lib.items) || [];
    libCount = items.length;
    aiLibrary = items.find((x) => x.aiId === aiId) || null;
  } catch (e) { /* 回读 AI 库失败不视为部署失败（配置回读已能证明写入） */ }

  return {
    aiId,
    ai: {
      mode: resolved.mode,          // create | update | reuse
      matchedBy: resolved.matchedBy, // none | name | hash
      name: resolved.name,
      programHash: wantedHash,
      notes: resolved.notes || [],
      libBefore: resolved.before.count,
      libAfter: libCount,
      added: libCount === null || resolved.before.count === null ? null : libCount - resolved.before.count,
    },
    created: {
      name: (aiLibrary && aiLibrary.name) || resolved.name,
      status: (aiLibrary && aiLibrary.status) || 'ready',
      warnings: resolved.warnings || [],
    },
    slot: {
      slotId: slot.slotId,
      name: slot.name === undefined ? null : slot.name,
      wasActive: slot.slotId === configsBefore.activeSlotId,
      targetActive: configsAfter.activeSlotId,
    },
    snapshot: put && put.snapshot ? put.snapshot : null,
    complete: put && put.complete !== undefined ? put.complete : null,
    readback: {
      slotId: after ? after.slotId : null,
      aiId: after && after.loadout ? (after.loadout.aiId || (after.loadout.ai && after.loadout.ai.aiId) || null) : null,
      aiIdMatches: !!((after && after.loadout && (after.loadout.aiId || (after.loadout.ai && after.loadout.ai.aiId))) === aiId),
      programHash: gotHash,
      expectedHash: wantedHash,
      hashMatches: gotHash === wantedHash,
      aiLibrary: aiLibrary ? { aiId: aiLibrary.aiId, name: aiLibrary.name, status: aiLibrary.status } : null,
      roleTemplate: after && after.loadout && after.loadout.role ? after.loadout.role.templateId : null,
      skills: after && after.loadout && Array.isArray(after.loadout.skills)
        ? after.loadout.skills.map((s) => s && s.templateId) : [],
      updatedAt: after ? after.updatedAt : null,
    },
  };
}

/** 账号身份（GET /me 摘要；回带 nickname/tier 便于打印） */
export async function meSummary(base, token) {
  try {
    const data = await api(base, 'GET', '/api/v1/me', { token });
    return {
      nickname: data && data.nickname !== undefined ? data.nickname : null,
      publicId: data && data.publicId !== undefined ? data.publicId : null,
      tier: data && data.progress ? data.progress.tier : null,
      points: data && data.rating ? data.rating.points : null,
    };
  } catch (e) {
    return { nickname: null, publicId: null, tier: null, points: null, error: e.message };
  }
}
