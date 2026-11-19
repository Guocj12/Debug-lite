'use strict';
/* server/ailab/index.js —— AI 试验环境（ailab）模块入口（L6）
 *
 * 目的（用户口径）：让"只会发 HTTP 的 LLM"能 读机制 → 配装 → 写 AI → 打一整轮 → 读结果 → 再改，
 * 全程不靠人解释规则。所有接口走 **Bearer 鉴权**（复用正式账号体系），首次调用即把该账号登记为
 * `ailab: true` 的试验账号（全物品 / 绿品质标准属性 / 无限节点 / 默认 loop{wait} AI）。
 *
 * 数据隔离：本模块只写 runtime/ailab/state.json（server/ailab/state.js），
 * **不调用** quickmatch / ranked / account 的任何写路径（不写战绩、积分、掉落）。
 * 战斗路径 = battle.buildPlayer + runner.makeAiDriver + core/engine —— 与正式环境同一份引擎。
 *
 * 端点（server/index.js 挂载）：
 *   GET  /api/v1/ai-lab/manifest
 *   GET  /api/v1/ai-lab/catalog
 *   GET  /api/v1/ai-lab/me
 *   PUT  /api/v1/ai-lab/loadout          （严格模式 = 老行为；?auto=1 或 body.autoPlace=true = 意图模式）
 *   POST /api/v1/ai-lab/loadout/preview  （只校验不落库；同一套校验，永远 200 + data.ok）
 *   PUT  /api/v1/ai-lab/ai
 *   PUT  /api/v1/ai-lab/program          （只写 AI 程序，与 loadout 完全解耦）
 *   POST /api/v1/ai-lab/validate
 *   POST /api/v1/ai-lab/round            （权限分层：只有池内 ailab 账号可触发）
 *   GET  /api/v1/ai-lab/round/:id
 *   GET  /api/v1/ai-lab/match/:id/events
 *   GET  /api/v1/ai-lab/match/:id/frames
 *   POST /api/v1/ai-lab/counterfactual
 *   POST /api/v1/ai-lab/seed           （seed.js 用：把调用方账号初始化/重置）
 */
const crypto = require('node:crypto');
const astMod = require('../ai/ast.js');
const blueprintMod = require('../ai/blueprint.js');
const loadoutMod = require('../loadout.js');
const itemsMod = require('../core/items.js');
const standard = require('./standard.js');
const manifestMod = require('./manifest.js');
const catalogMod = require('./catalog.js');
const stateMod = require('./state.js');
const replayMod = require('./replay.js');
const placement = require('./placement.js');
const SKILL_TYPE_BY_ID = Object.fromEntries(require('../data/skill-templates.json').skillTemplates.map((s) => [s.id, s.type]));

const ACTION_RE = /^(move_left|move_right|dodge_left|dodge_right|wait|defend|turn|skill:skill[1-3])$/;

function bad(status, code, message, details) {
  return { status, code, message, details: details || [] };
}

function okData(data) {
  return { ok: true, status: 200, data };
}

function errPathOf(e) {
  // 装配器/校验器的 where → 统一成 path（LLM 定位用）；同时保留原文
  return { path: e && e.where !== undefined ? e.where : (e && e.path !== undefined ? e.path : ''), code: (e && e.code) || 'error', message: (e && e.message) || '', where: e && e.where !== undefined ? e.where : null };
}

function createAiLab(options) {
  const opts = options || {};
  const logger = opts.logger || null;
  const state = stateMod.createState({ logger, now: opts.now, dir: opts.dir });

  // E2：POST /round 的权限分层开关（默认开启 = 只有池内 ailab 账号能触发；
  //   DL_AI_LAB_ROUND_GATE=0 或 createAiLab({roundGate:false}) 关闭，供离线自测/排障）
  const ROUND_GATE = (opts.roundGate === undefined || opts.roundGate === null)
    ? String(process.env.DL_AI_LAB_ROUND_GATE === undefined ? '1' : process.env.DL_AI_LAB_ROUND_GATE) !== '0'
    : opts.roundGate !== false;

  const ctxOf = (player) => ({ publicId: player && player.publicId, playerId: player && player.playerId, username: player && player.username });

  function accountOfPlayer(player) {
    return state.ensureAccount(ctxOf(player));
  }

  /* ---------- 配装：id/uid → 仓库物品 ---------- */
  function pickItem(wh, ref, kind) {
    const list = kind === 'role' ? wh.buckets.role : wh.buckets.skill;
    if (typeof ref !== 'string' || ref === '') return { error: `缺少${kind === 'role' ? '角色' : '技能'}引用` };
    const byUid = list.find((x) => x.uid === ref);
    if (byUid) return { item: byUid };
    const byTpl = list.find((x) => x.templateId === ref);
    if (byTpl) return { item: byTpl };
    return { error: `未知${kind === 'role' ? '角色' : '技能'} ${ref}（可用模板 id 或 uid，见 /ai-lab/catalog）` };
  }

  function pickPlugin(wh, ref) {
    if (typeof ref !== 'string' || ref === '') return { error: '插件引用为空' };
    const all = wh.buckets.rolePlugin.concat(wh.buckets.skillPlugin);
    const byUid = all.find((x) => x.uid === ref);
    if (byUid) return { item: byUid };
    const byId = all.find((x) => x.id === ref);
    if (byId) return { item: byId };
    return { error: `未知插件 ${ref}（可用插件 id 或 uid，见 /ai-lab/catalog.plugins）` };
  }

  // 组装请求体 → 真实装配（items.assemble：槽类型/点数预算/唯一性）
  //   body: { role, skills[3], rolePlugins[], skillPlugins[3][] }                     ← 严格模式（默认，行为不变）
  //   body: { roleId?, role?, skills[3], plugins[], rolePlugins?, skillPlugins? }      ← 意图模式（opts.auto=true）
  //     意图模式下服务端按槽类型自动分配插件（placement.autoPlace：贪心+回溯，最大化落位数）；
  //     装不下的插件进 unplaced[]（带原因），**不影响其它部分落库**（用户 2026-11-19 口径 A）。
  function assembleLoadout(body, program, options) {
    const opts = options || {};
    const auto = opts.auto === true;
    const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const errors = [];
    const unplaced = [];
    const placements = [];
    let wh = standard.standardWarehouse();
    const roleRef = (src.role !== undefined && src.role !== null && src.role !== '') ? src.role : src.roleId;
    const roleRes = pickItem(wh, roleRef, 'role');
    if (roleRes.error) errors.push({ path: 'role', code: 'unknown_item', message: roleRes.error });
    const skillsIn = Array.isArray(src.skills) ? src.skills : [];
    if (skillsIn.length !== 3) {
      errors.push({ path: 'skills', code: 'bad_skills', message: `技能必须恰 3 个（实际 ${skillsIn.length}）` });
    }
    const skillItems = [];
    for (let i = 0; i < 3; i += 1) {
      const r = pickItem(wh, skillsIn[i], 'skill');
      if (r.error) errors.push({ path: `skills[${i}]`, code: 'unknown_item', message: r.error });
      else skillItems.push({ index: i, item: r.item });
    }
    // 错误上下文必须用**当前仓库**（items.assemble 返回的是新克隆）重建物品引用：
    //   否则 slotReport 会拿装配前的"空槽"快照去描述装配后的状态（实测会误导模型）。
    const contextOf = () => ({
      wh,
      role: roleRes.item ? standard.findWarehouseItem(wh, roleRes.item.uid) : null,
      skills: skillItems.map((s) => standard.findWarehouseItem(wh, s.item.uid)).filter(Boolean),
    });
    if (errors.length > 0) return { ok: false, errors, unplaced, placements, context: contextOf() };

    /* ---------- 意图模式：插件 → 合法空槽（自动分配） ---------- */
    if (auto) {
      const queues = [0, 1, 2].map((i) => (Array.isArray(src.skillPlugins) && Array.isArray(src.skillPlugins[i]) ? src.skillPlugins[i].slice() : []));
      const roleRefs = Array.isArray(src.rolePlugins) ? src.rolePlugins.slice() : [];

      // 扁平 plugins[]：按 kind 分流 —— rolePlugin → 角色；skillPlugin → 第一个装得下的技能
      const freeTypesOf = (item, queue) => {
        const counts = {};
        for (const s of (Array.isArray(item.slots) ? item.slots : [])) {
          if (!s || s.pluginUid) continue;
          counts[s.type] = (counts[s.type] || 0) + 1;
        }
        for (const ref of queue) {
          const p = pickPlugin(wh, ref);
          if (!p.item) continue;
          for (const t of Object.keys(counts)) {
            if (counts[t] > 0 && placement.pluginFitsSlot(p.item, t, item)) { counts[t] -= 1; break; }
          }
        }
        return counts;
      };
      const reserveSkillFor = (plugin) => {
        for (const sk of skillItems) {
          const counts = freeTypesOf(sk.item, queues[sk.index]);
          for (const t of Object.keys(counts)) {
            if (counts[t] > 0 && placement.pluginFitsSlot(plugin, t, sk.item)) return sk.index;
          }
        }
        return -1;
      };
      const flat = Array.isArray(src.plugins) ? src.plugins : [];
      flat.forEach((ref, i) => {
        const p = pickPlugin(wh, ref);
        if (p.error) { unplaced.push({ path: `plugins[${i}]`, ref: String(ref), code: 'unknown_item', message: p.error }); return; }
        if (p.item.kind === 'rolePlugin') { roleRefs.push(ref); return; }
        const k = reserveSkillFor(p.item);
        if (k < 0) {
          unplaced.push({
            path: `plugins[${i}]`, ref: String(ref), pluginId: placement.pluginIdOf(p.item), pluginSlot: p.item.slot,
            code: 'no_fit_slot',
            message: `技能插件 ${placement.pluginIdOf(p.item)}（slot=${p.item.slot}${p.item.slot === 'exclusive' ? ` forTypes=${JSON.stringify(p.item.forTypes || [])}` : ''}）在 3 个技能的剩余空槽里没有可用位置（专属插件要求 forTypes 含该技能类型；通用插件要求还有空 general 槽）`,
          });
          return;
        }
        queues[k].push(ref);
      });

      // 角色
      const roleOut = placement.autoPlace({
        wh, target: roleRes.item, refs: roleRefs, whereBase: 'rolePlugins',
        resolve: (r) => pickPlugin(wh, r), tier: standard.TIER,
      });
      wh = roleOut.wh;
      for (const p of roleOut.placements) placements.push(Object.assign({ target: 'role' }, p));
      for (const u of roleOut.unplaced) unplaced.push(Object.assign({ target: 'role' }, u));

      // 3 个技能
      for (const sk of skillItems) {
        const refs = queues[sk.index] || [];
        if (refs.length === 0) continue;
        const out = placement.autoPlace({
          wh, target: sk.item, refs, whereBase: `skillPlugins[${sk.index}]`,
          resolve: (r) => pickPlugin(wh, r), tier: standard.TIER,
        });
        wh = out.wh;
        for (const p of out.placements) placements.push(Object.assign({ target: `skill${sk.index + 1}` }, p));
        for (const u of out.unplaced) unplaced.push(Object.assign({ target: `skill${sk.index + 1}` }, u));
      }

      const resolvedAuto = {
        role: JSON.parse(JSON.stringify(standard.findWarehouseItem(wh, roleRes.item.uid))),
        skills: skillItems.map((sk) => JSON.parse(JSON.stringify(standard.findWarehouseItem(wh, sk.item.uid)))),
        ai: program,
        aiId: 'lab_current',
      };
      return {
        ok: true, loadout: resolvedAuto, warehouse: wh, unplaced, placements, auto: true,
        context: { wh, role: standard.findWarehouseItem(wh, roleRes.item.uid), skills: skillItems.map((sk) => standard.findWarehouseItem(wh, sk.item.uid)) },
      };
    }


    // 角色插件（按声明顺序 → 第一个"类型匹配且空闲"的槽）
    const rolePlugins = Array.isArray(src.rolePlugins) ? src.rolePlugins : [];
    const skillPluginGroups = Array.isArray(src.skillPlugins) ? src.skillPlugins : [];

    const assembleInto = (targetUid, pluginRef, where) => {
      const p = pickPlugin(wh, pluginRef);
      if (p.error) { errors.push({ path: where, code: 'unknown_item', message: p.error }); return false; }
      // 找第一个类型匹配的空槽（槽位匹配语义与 items.slotMatches 完全同源：placement.pluginFitsSlot）
      const live = standard.findWarehouseItem(wh, targetUid);
      if (!live) { errors.push({ path: where, code: 'internal', message: `目标物品不在仓库: ${targetUid}` }); return false; }
      const slots = Array.isArray(live.slots) ? live.slots : [];
      let slotIndex = -1;
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        if (!s) continue;
        if (s.pluginUid !== null && s.pluginUid !== undefined) continue;
        if (!placement.pluginFitsSlot(p.item, s.type, live)) continue;
        slotIndex = i;
        break;
      }
      if (slotIndex < 0) {
        const slotTypes = slots.map((s) => s.type);
        const fitsSomeType = slotTypes.some((t) => placement.pluginFitsSlot(p.item, t, live));
        errors.push({
          path: where, code: 'slot_type_mismatch',
          pluginId: placement.pluginIdOf(p.item), pluginSlot: p.item.slot,
          message: `插件 ${pluginRef}（slot=${p.item.slot}${p.item.slot === 'exclusive' ? ` forTypes=${JSON.stringify(p.item.forTypes || [])}` : ''}）装不进 ${live.templateId} 的任何空槽（槽类型=[${slotTypes.join(',')}]，已装=[${slots.map((s) => s.pluginUid || '-').join(',')}]）`,
          hint: fitsSomeType
            ? '该目标存在类型匹配的槽，但都已被本轮其它插件占用 —— 减少该目标的插件件数，或改用 autoPlace 模式（服务端自动分配，装不下的进 unplaced 且不影响其它部分）'
            : `该目标不接受 slot=${p.item.slot} 的插件；${live.kind === 'role' ? '角色槽只接受 atk/def/hp/mp/sp/special（万能槽 any 接受五维 atk/def/hp/mp/sp）' : '技能槽只接受 general 或 exclusive（exclusive 的 forTypes 须含该技能类型）'}`,
        });
        return false;
      }
      const res = itemsMod.assemble(wh, { targetUid, pluginUid: p.item.uid, slotIndex, tier: standard.TIER });
      if (!res.ok) {
        errors.push({ path: where, code: res.code || 'assemble_failed', message: `${res.code}: ${res.message}`, pluginId: placement.pluginIdOf(p.item), pluginSlot: p.item.slot });
        return false;
      }
      wh = res.warehouse;
      placements.push({ target: live.kind === 'role' ? 'role' : 'skill', path: where, ref: pluginRef, pluginId: placement.pluginIdOf(p.item), pluginUid: p.item.uid, pluginSlot: p.item.slot, slotIndex, slotType: slots[slotIndex].type, pointCost: Number.isFinite(p.item.pointCost) ? p.item.pointCost : 0 });
      return true;
    };

    rolePlugins.forEach((ref, i) => assembleInto(roleRes.item.uid, ref, `rolePlugins[${i}]`));
    skillItems.forEach((sk) => {
      const group = Array.isArray(skillPluginGroups[sk.index]) ? skillPluginGroups[sk.index] : [];
      group.forEach((ref, i) => assembleInto(sk.item.uid, ref, `skillPlugins[${sk.index}][${i}]`));
    });
    if (errors.length > 0) return { ok: false, errors, unplaced, placements, context: contextOf() };

    // 用**仓库真值**重建 loadout（物品身份/数值一律以仓库为准；含已装配的 slots[].pluginUid）
    //   skills 顺序 = 请求里 skills[] 的下标（= skill1/skill2/skill3 槽位）
    const resolved = {
      role: JSON.parse(JSON.stringify(standard.findWarehouseItem(wh, roleRes.item.uid))),
      skills: skillItems.map((sk) => JSON.parse(JSON.stringify(standard.findWarehouseItem(wh, sk.item.uid)))),
      ai: program,
      aiId: 'lab_current',
    };
    return { ok: true, loadout: resolved, warehouse: wh, unplaced, placements, auto: false, context: contextOf() };
  }

  function panelOf(loadout) {
    const wh = replayMod.warehouseForLoadout(loadout);
    const r = loadoutMod.buildPanel(Object.assign({}, loadout, { ai: loadout.ai || standard.defaultProgram() }), { warehouse: wh, tier: standard.TIER });
    if (!r.ok) return { ok: false, errors: r.errors, warehouse: wh };
    return { ok: true, panel: r.panel, warehouse: wh };
  }

  function loadoutSummary(acc) {
    const p = panelOf(acc.loadout);
    const ld = acc.loadout || {};
    return {
      role: ld.role ? {
        uid: ld.role.uid, templateId: ld.role.templateId, name: ld.role.name, quality: ld.role.quality,
        stats: ld.role.stats, slots: ld.role.slots, pluginPoints: ld.role.pluginPoints,
      } : null,
      skills: (Array.isArray(ld.skills) ? ld.skills : []).map((sk, i) => ({
        slot: `skill${i + 1}`, uid: sk.uid, templateId: sk.templateId, name: sk.name, type: sk.type,
        params: sk.params, slots: sk.slots,
      })),
      panel: p.ok ? p.panel : null,
      panelErrors: p.ok ? [] : p.errors,
    };
  }

  function aiSummary(acc) {
    const ai = acc.ai || {};
    const program = ai.program || null;
    const stats = program ? astMod.statsOf(program) : null;
    return {
      name: ai.name || null,
      programHash: ai.programHash || null,
      version: ai.version === undefined ? (program ? program.version : null) : ai.version,
      updatedAt: ai.updatedAt || null,
      stats,
      program,
      ui: ai.ui || null,
    };
  }

  function accountView(acc) {
    return {
      publicId: acc.publicId,
      ailab: acc.ailab === true,
      createdAt: acc.createdAt,
      updatedAt: acc.updatedAt,
      stats: acc.stats || { rounds: 0, wins: 0, losses: 0, draws: 0 },
      aiHistory: (acc.aiHistory || []).map((h) => ({ programHash: h.programHash, replacedAt: h.replacedAt })),
      loadout: loadoutSummary(acc),
      ai: aiSummary(acc),
      warehouseCounts: (() => {
        const wh = replayMod.warehouseForLoadout(acc.loadout);
        const out = {};
        for (const [k, list] of Object.entries(wh.buckets)) out[k] = Array.isArray(list) ? list.length : 0;
        return out;
      })(),
    };
  }

  /* ---------- 各端点 ---------- */

  function manifest() {
    return okData(manifestMod.build());
  }

  function catalog() {
    return okData(catalogMod.build());
  }

  function me(player) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    return okData(accountView(acc));
  }

  /* ---------- 工具用端点：插件可装性清单（list_plugins） ----------
   * 紧凑形状（2026-11-19 实测修正）：早前版本每件插件带 uid/tier/fitsSkillSlots 全量键，整表 ~15KB，
   * 被工具调用链一截断，模型只看到半张表就开始**编造插件 id**（sk_mult_up / sp_mult_up …）。
   * 现在按 kind 分组、只留"提交必须知道"的字段：id / slot / 点数 / 词条 / 当前能进哪些空槽。 */
  function listPlugins(player) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const wh = standard.standardWarehouse();
    const ld = acc.loadout || {};
    const roleTplId = ld.role && ld.role.templateId ? ld.role.templateId : null;
    const roleBase = roleTplId ? standard.findWarehouseItem(wh, `lab_role_${roleTplId}`) : null;
    const roleView = roleBase ? Object.assign({}, roleBase, { slots: Array.isArray(ld.role && ld.role.slots) ? ld.role.slots : roleBase.slots }) : null;
    const skillViews = (Array.isArray(ld.skills) ? ld.skills : []).map((sk, i) => {
      const base = sk && sk.templateId ? standard.findWarehouseItem(wh, `lab_skill_${sk.templateId}`) : null;
      if (!base) return { index: i, item: null };
      return { index: i, item: Object.assign({}, base, { slots: Array.isArray(sk.slots) ? sk.slots : base.slots }) };
    });
    const slotStr = (item) => (item && Array.isArray(item.slots) ? item.slots.map((s, i) => `${i}:${s.type}${s && s.pluginUid ? `=${placement.pluginIdOf(placement.findIn(wh, s.pluginUid) || {})}` : ''}`) : []);
    const fitsOf = (p, item) => {
      if (!item) return [];
      const out = [];
      (Array.isArray(item.slots) ? item.slots : []).forEach((s, i) => {
        if (!s || s.pluginUid) return;
        if (placement.pluginFitsSlot(p, s.type, item)) out.push(i);
      });
      return out;
    };
    const affixStr = (p) => (p.affixes || []).map((a) => `${a.id}:${a.params && a.params.v}`).join(',');
    const rolePlugins = [];
    const generalPlugins = [];
    const exclusivePlugins = [];
    for (const p of wh.buckets.rolePlugin.concat(wh.buckets.skillPlugin)) {
      const id = placement.pluginIdOf(p);
      if (p.kind === 'rolePlugin') {
        rolePlugins.push({ id, slot: p.slot, cost: Number.isFinite(p.pointCost) ? p.pointCost : null, fits: fitsOf(p, roleView), affix: affixStr(p) });
      } else if (p.slot === 'general') {
        const fits = {};
        for (const sk of skillViews) if (sk.item) { const f = fitsOf(p, sk.item); if (f.length > 0) fits[`skill${sk.index + 1}`] = f; }
        generalPlugins.push({ id, fits, affix: affixStr(p) });
      } else {
        const fits = {};
        for (const sk of skillViews) if (sk.item) { const f = fitsOf(p, sk.item); if (f.length > 0) fits[`skill${sk.index + 1}`] = f; }
        exclusivePlugins.push({ id, for: p.forTypes || [], fits, affix: affixStr(p) });
      }
    }
    const roleUsed = roleView ? (roleView.slots || []).reduce((a, s) => {
      const pl = s && s.pluginUid ? placement.findIn(wh, s.pluginUid) : null;
      return a + (pl && Number.isFinite(pl.pointCost) ? pl.pointCost : 0);
    }, 0) : 0;
    return okData({
      role: roleView ? { templateId: roleView.templateId, pluginPoints: roleView.pluginPoints, pointsLeft: (roleView.pluginPoints || 0) - roleUsed, slots: slotStr(roleView) } : null,
      skills: skillViews.map((sk) => (sk.item ? { slot: `skill${sk.index + 1}`, templateId: sk.item.templateId, type: SKILL_TYPE_BY_ID[sk.item.templateId] || null, slots: slotStr(sk.item) } : { slot: `skill${sk.index + 1}`, missing: true })),
      rolePlugins,
      generalPlugins,
      exclusivePlugins,
      hint: 'fits = 这件插件在**当前存档配装**下能进的空槽下标（0 起；角色看 role.slots，技能看 skills[].slots）；空数组/缺键 = 现在装不进去。'
        + 'exclusivePlugins.for = 该专属插件适用的技能类型。提交时 plugins 里写 id（不是 uid）。',
    });
  }

  /* ---------- 工具用端点：与指定对手真打一场（spar，不写轮次/战绩） ---------- */
  //   用户口径（工具循环 spar({opponentId, seed})）：改完先自己试一场，看胜负与事件流。
  //   可选 body.loadout / body.program = **临时覆盖**（不落库，只用于这一场），便于"改完先试再提交"。
  function spar(player, body) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const gate = roundGateOf(acc);
    if (gate) return gate;
    const others = state.listAccounts().filter((x) => x.publicId !== acc.publicId);
    if (others.length === 0) return bad(409, 'pool_too_small', `池内没有别的账号可当对手（需要 ≥2 个 ailab 账号）`);
    const want = body && body.opponentId;
    let opp = null;
    if (typeof want === 'string' && want !== '') {
      opp = others.find((x) => x.publicId === want || x.username === want);
      if (!opp) {
        return bad(404, 'unknown_opponent', `对手 ${want} 不在本期试验池内（可选：${others.map((x) => `${x.publicId}(${x.username})`).join(', ')}）`);
      }
    } else {
      opp = others[0];
    }

    // 自己一侧：存档值，允许 body 临时覆盖（覆盖不落库）
    let selfLoadout = acc.loadout;
    if (body && body.loadout !== undefined && body.loadout !== null) {
      const run = runAssembly(acc, { loadout: body.loadout, autoPlace: body.autoPlace === true }, null);
      if (run.error) return run.error;
      selfLoadout = run.asm.loadout;
    }
    let selfProgram = (acc.ai && acc.ai.program) || standard.defaultProgram();
    if (body && body.program !== undefined && body.program !== null) {
      // 临时程序（spar 覆盖）同样走严格口径：编造的节点不许"先打了再说"
      const v = validateAi(body.program);
      if (!v.ok) return bad(400, 'ai_invalid', '临时程序不合法（未落库，仅供 spar；严格口径）', aiErrorsOf(v.errors));
      selfProgram = body.program;
    }
    const oppLoadout = opp.loadout;
    const oppProgram = (opp.ai && opp.ai.program) || standard.defaultProgram();

    let seed = body && body.seed;
    if (seed === undefined || seed === null) seed = crypto.randomInt(1, 0x7fffffff);
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1 || seed > 0x7fffffff) {
      return bad(400, 'bad_seed', `非法 seed ${seed}（正整数 1..0x7fffffff）`);
    }

    const res = replayMod.runMatch({
      seed,
      a: { publicId: acc.publicId, loadout: Object.assign({}, selfLoadout, { ai: selfProgram }), program: selfProgram },
      b: { publicId: opp.publicId, loadout: Object.assign({}, oppLoadout, { ai: oppProgram }), program: oppProgram },
    });
    if (!res.ok) return bad(500, 'match_failed', '试打执行失败（配装/程序不可执行？）', (res.errors || []).map(errPathOf));

    const selfSide = 'a';
    const counts = {};
    let dealt = 0;
    let taken = 0;
    const key = [];
    for (const e of res.events) {
      const k = `${e.type}${e.reason ? `/${e.reason}` : ''}${e.outcome ? `/${e.outcome}` : ''}`;
      counts[k] = (counts[k] || 0) + 1;
      if (e.type === 'hit' || e.type === 'base_hit' || e.type === 'collision_damage' || e.type === 'dot' || e.type === 'thorns') {
        if (e.side === selfSide) dealt += e.damage || 0;
        if (e.targetSide === selfSide) taken += e.damage || 0;
      }
      if ((e.side === selfSide) && ['cast_attempt', 'action_invalid'].includes(e.type) && key.length < 8) {
        key.push(`t${e.t} ${e.type}${e.reason ? ` reason=${e.reason}` : ''}${e.slot ? ` slot=${e.slot}` : ''}${e.action ? ` action=${e.action}` : ''}`);
      }
    }
    return okData({
      stored: false,
      matchId: null,
      seed,
      you: 'a（你在本场是 a 侧；引擎对 b 侧做镜像）',
      opponent: {
        publicId: opp.publicId, username: opp.username,
        role: oppLoadout && oppLoadout.role ? oppLoadout.role.templateId : null,
        skills: (oppLoadout && oppLoadout.skills ? oppLoadout.skills : []).map((s) => s.templateId),
        programHash: opp.ai ? opp.ai.programHash : null,
      },
      winner: res.winner === 'p1' ? 'you' : res.winner === 'p2' ? 'opponent' : 'draw',
      ticks: res.ticks,
      phase: res.phase || null,
      damage: { youDealt: dealt, youTaken: taken },
      events: { total: res.events.length, counts, yourKeyEvents: key },
      override: {
        loadout: !!(body && body.loadout), program: !!(body && body.program),
        note: 'override 只用于这一场，未落库；要落库用 set_loadout / set_program',
      },
      note: 'spar 不写轮次记录、不写试验战绩（纯试打）。',
    });
  }

  /* ---------- 配装提交（严格模式 / 意图模式） + 预演 ---------- */
  // 意图模式判定：query `?auto=1` / body.autoPlace=true / body.loadout.autoPlace=true（三者任一）
  function autoOf(body, query) {
    const q = query || {};
    const qAuto = String(q.auto === undefined ? '' : q.auto) === '1' || String(q.auto === undefined ? '' : q.auto) === 'true';
    if (qAuto) return true;
    if (body && body.autoPlace === true) return true;
    if (body && body.loadout && typeof body.loadout === 'object' && body.loadout.autoPlace === true) return true;
    return false;
  }

  function loadoutSourceOf(body) {
    const src = body && typeof body.loadout === 'object' && body.loadout !== null ? body.loadout : body;
    return src && typeof src === 'object' && !Array.isArray(src) ? src : null;
  }

  // 错误自愈上下文（D）：把"当前槽清单 + 每件候选插件的 slot + 哪些插件能进哪个槽"作为一条 detail 回带
  function withSlotContext(errors, asm) {
    const list = (errors || []).slice();
    const ctx = asm && asm.context;
    if (ctx) {
      try {
        list.push({ path: '', code: 'slot_context', message: '当前配装的槽清单与可装配矩阵（据此直接修正，或改用 autoPlace 模式让服务端分配）', slotReport: placement.buildSlotReport(ctx.wh, ctx.role, ctx.skills) });
      } catch (e) {
        list.push({ path: '', code: 'slot_context_failed', message: `槽上下文生成失败: ${e && e.message ? e.message : e}` });
      }
    }
    return list;
  }

  function runAssembly(acc, body, query) {
    const auto = autoOf(body, query);
    const src = loadoutSourceOf(body);
    if (!src) {
      return { asm: null, auto, error: bad(400, 'bad_request', '请求体必须是 {role, skills, rolePlugins?, skillPlugins?}（严格模式）或 {autoPlace:true, roleId, skills, plugins}（意图模式）') };
    }
    const program = (acc.ai && acc.ai.program) || standard.defaultProgram();
    const asm = assembleLoadout(src, program, { auto });
    if (!asm.ok) {
      return { asm, auto, error: bad(409, 'loadout_invalid', '配装不可执行（错误来自真实装配器/校验器）；可改用 autoPlace 模式让服务端按槽类型自动分配', withSlotContext(asm.errors.map(errPathOf), asm)) };
    }
    const panel = panelOf(asm.loadout);
    if (!panel.ok) {
      const detail = (panel.errors || []).map(errPathOf);
      return { asm, auto, panel, error: bad(409, 'loadout_invalid', '配装通过装配但面板校验不通过', withSlotContext(detail, asm)) };
    }
    return { asm, auto, panel, error: null };
  }

  function effectiveOfAsm(asm) {
    const wh = asm.warehouse || replayMod.warehouseForLoadout(asm.loadout);
    return placement.effectiveOf(asm.loadout, wh);
  }

  function putLoadout(player, body, query) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const run = runAssembly(acc, body, query);
    if (run.error) return run.error;
    state.saveLoadout(acc.publicId, run.asm.loadout);
    const fresh = state.accountOf(acc.publicId);
    return okData({
      autoPlace: run.auto === true,
      loadout: loadoutSummary(fresh),
      programHash: fresh.ai ? fresh.ai.programHash : null,
      // 意图模式：装不下的插件如实回带（不影响已落库的部分）
      placed: run.asm.placements || [],
      unplaced: run.asm.unplaced || [],
      effective: effectiveOfAsm(run.asm),
      stored: true,
    });
  }

  // 预演：只校验不落库（同一套校验），永远 200 + data.ok 便于模型"先试再提"
  function previewLoadout(player, body, query) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const run = runAssembly(acc, body, query);
    if (run.error) {
      return okData({
        ok: false, stored: false, autoPlace: run.auto === true,
        errors: (run.error.details || []).slice(),
        unplaced: run.asm ? (run.asm.unplaced || []) : [],
        placed: run.asm ? (run.asm.placements || []) : [],
        effective: null,
        message: run.error.message,
      });
    }
    return okData({
      ok: true, stored: false, autoPlace: run.auto === true,
      errors: [],
      unplaced: run.asm.unplaced || [],
      placed: run.asm.placements || [],
      effective: effectiveOfAsm(run.asm),
      message: '预演通过（未落库）。要落库用同一 body 调 PUT /api/v1/ai-lab/loadout。',
    });
  }

  function normalizeAi(body) {
    // 支持三种入参：program（AST）/ blueprint（积木树，本模块编译）/ 两者都给（要求同源）
    let program = null;
    let ui = null;
    const errors = [];
    if (body && body.program && typeof body.program === 'object') {
      const mig = astMod.migrateProgram(body.program);
      if (mig.error) errors.push({ path: '', code: mig.error, message: '程序版本无法迁移' });
      else program = mig.migrated ? mig.program : body.program;
    }
    if (body && body.blueprint && typeof body.blueprint === 'object') {
      const c = blueprintMod.compileBlueprint(body.blueprint);
      if (!c.ok) {
        for (const e of c.errors || []) errors.push({ path: e.path, code: e.code, message: e.message });
      } else {
        ui = body.blueprint;
        if (!program) program = c.program;
      }
    }
    if (body && body.ui && typeof body.ui === 'object') ui = body.ui;
    if (!program) {
      errors.push({ path: '', code: 'bad_ai', message: '缺少 program（AST）或 blueprint（积木树）' });
    }
    return { program, ui, errors };
  }

  function validateAi(program) {
    // 2026-11-19：AI 试验环境用**严格口径**（用户实测：模型编造「强制释放」动作 / 整段删掉根循环，
    //   都能过校验并被存进账号）。严格口径 = unknown_action 从 warning 升级为 error（消息带完整合法动作表）
    //   + 未知字段/非法字面量 + 根必须是「无限循环」。
    //   注：正式端点（/ai/validate、/battle、回放）仍是宽松口径 —— 那里可能留有历史程序，不一刀切。
    const v = astMod.validate(program, standard.TIER, { strict: true });
    return v;
  }

  // 错误明细：unknown_action 存在时追加一条完整的合法动作表（模型据此自愈，而不是再编一个名字）
  function aiErrorsOf(errors) {
    const list = (errors || []).map(errPathOf);
    if (list.some((e) => e.code === 'unknown_action')) {
      list.push({
        path: '', code: 'legal_actions',
        message: `唯一合法的动作表（action.name 只能取这些，不允许发明）：${astMod.ACTION_LEGAL.join(' / ')}`,
      });
    }
    if (list.some((e) => e.code === 'missing_root_loop' || e.code === 'empty_root_loop')) {
      list.push({
        path: '', code: 'root_shape',
        message: '程序结构固定为 `无限循环 { … }`：body 必须是 seq，且首条语句必须是 loop{kind:"while", cond:{type:"literal", value:true}}，'
          + '根循环不可删除、不可替换，循环体必须非空。',
      });
    }
    return list;
  }

  function putAi(player, body) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const n = normalizeAi(body);
    if (n.errors.length > 0) return bad(400, 'ai_invalid', 'AI 程序不合法', n.errors.map(errPathOf));
    const v = validateAi(n.program);
    if (!v.ok) return bad(400, 'ai_invalid', 'AI 程序不合法（严格口径：不允许编造节点/动作，根必须是无限循环）', aiErrorsOf(v.errors));
    const programHash = astMod.programHash(n.program);
    const ai = {
      name: (body && typeof body.name === 'string' && body.name !== '') ? body.name : (acc.ai && acc.ai.name) || 'lab AI',
      program: n.program,
      ui: n.ui || (acc.ai && acc.ai.ui) || null,
      programHash,
      version: n.program.version,
      stats: astMod.statsOf(n.program),
      updatedAt: state.nowIso(),
    };
    state.saveAi(acc.publicId, ai);
    const fresh = state.accountOf(acc.publicId);
    return okData({
      programHash,
      version: ai.version,
      stats: ai.stats,
      warnings: Array.isArray(v.warnings) ? v.warnings : [],
      ai: aiSummary(fresh),
    });
  }

  // 独立提交 AI 程序（B：与 loadout 完全解耦）——只写 AI，不读也不校验配装，
  //   因此"配装不可执行"永远不会连坐程序提交。行为等同 PUT /ai（同一实现，保留两条路径）。
  function putProgram(player, body) {
    return putAi(player, body);
  }

  function validate(player, body) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const out = { ai: null, loadout: null };
    const hasAi = body && (body.program || body.blueprint);
    const hasLoadout = body && (body.loadout || body.role || body.skills);
    if (!hasAi && !hasLoadout) {
      // 只给账号现状：把"当前存档能不能跑"如实回带
      const program = acc.ai && acc.ai.program;
      const v = program ? validateAi(program) : { ok: false, errors: [{ path: '', code: 'bad_ai', message: '账号还没有 AI 程序' }] };
      out.ai = { ok: v.ok, errors: (v.errors || []).map(errPathOf), warnings: v.warnings || [] };
      const p = panelOf(acc.loadout);
      out.loadout = { ok: p.ok, errors: (p.errors || []).map(errPathOf), panel: p.ok ? p.panel : null };
      return okData({ ok: out.ai.ok && out.loadout.ok, ...out });
    }
    if (hasAi) {
      const n = normalizeAi(body);
      if (n.errors.length > 0) out.ai = { ok: false, errors: n.errors.map(errPathOf), warnings: [] };
      else {
        const v = validateAi(n.program);
        out.ai = {
          ok: v.ok, errors: v.ok ? [] : aiErrorsOf(v.errors), warnings: v.warnings || [],
          programHash: v.ok ? astMod.programHash(n.program) : null,
          stats: v.ok ? astMod.statsOf(n.program) : null,
          legalActions: astMod.ACTION_LEGAL,
        };
      }
    }
    if (hasLoadout) {
      const src = body && typeof body.loadout === 'object' && body.loadout !== null ? body.loadout : body;
      const program = (acc.ai && acc.ai.program) || standard.defaultProgram();
      const asm = assembleLoadout(src, program, { auto: autoOf(body, null) });
      if (!asm.ok) out.loadout = { ok: false, errors: withSlotContext(asm.errors.map(errPathOf), asm), unplaced: asm.unplaced || [] };
      else {
        const p = panelOf(asm.loadout);
        out.loadout = {
          ok: p.ok, errors: (p.errors || []).map(errPathOf), panel: p.ok ? p.panel : null,
          unplaced: asm.unplaced || [], placed: asm.placements || [],
        };
      }
    }
    return okData({ ok: (!out.ai || out.ai.ok) && (!out.loadout || out.loadout.ok), ...out });
  }

  // 一轮：池内两两各打一场（同 seed 组）
  //   E2（用户 2026-11-19）：无权限分层 → 只有**池内账号**且 `ailab:true` 才能触发。
  //   开关：createAiLab({ roundGate:false }) 或环境变量 DL_AI_LAB_ROUND_GATE=0 关闭（自测/排障用）。
  function roundGateOf(acc) {
    if (!ROUND_GATE) return null;
    if (!acc || acc.ailab !== true) {
      return bad(403, 'not_ailab_account', `账号 ${acc ? acc.publicId : '?'} 不是 ailab 试验账号（ailab:false）`);
    }
    const inPool = state.poolOf();
    if (inPool.length > 0 && !inPool.includes(acc.publicId)) {
      const members = state.listAccounts().map((a) => a.publicId);
      return bad(403, 'not_in_pool', `账号 ${acc.publicId} 不在本期试验池内（池：${inPool.join(', ')}；可用账号：${members.join(', ')}）—— 让池内账号（如 ${members[0] || 'seed 出来的 ailab1'}）发起 POST /round`);
    }
    return null;
  }

  function round(player, body) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const gate = roundGateOf(acc);
    if (gate) return gate;
    const pool = state.listAccounts();
    if (pool.length < 2) return bad(409, 'pool_too_small', `池内至少需要 2 个 ailab 账号（当前 ${pool.length}）`);

    // 冻结参与者（配装 + 程序）→ 失败原因如实回带
    const frozen = [];
    const problems = [];
    for (const p of pool) {
      const ld = Object.assign({}, p.loadout, { ai: p.ai ? p.ai.program : standard.defaultProgram() });
      const panel = loadoutMod.buildPanel(ld, { warehouse: replayMod.warehouseForLoadout(p.loadout), tier: standard.TIER });
      if (!panel.ok) {
        problems.push({ publicId: p.publicId, errors: (panel.errors || []).map(errPathOf) });
        continue;
      }
      frozen.push({ publicId: p.publicId, loadout: ld, program: ld.ai });
    }
    if (problems.length > 0) {
      return bad(409, 'pool_has_invalid_loadout', '池内有账号的配装/程序不可执行（先修正这些账号）', problems);
    }

    let seed = body && body.seed;
    if (seed === undefined || seed === null) seed = crypto.randomInt(1, 0x7fffffff);
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1 || seed > 0x7fffffff) {
      return bad(400, 'bad_seed', `非法 seed ${seed}（正整数 1..0x7fffffff）`);
    }

    const roundSeq = state.nextSeq('labr');
    const roundId = `labr${roundSeq}`;
    const startedAt = Date.now();
    const matches = [];
    let k = 0;
    for (let i = 0; i < frozen.length; i += 1) {
      for (let j = i + 1; j < frozen.length; j += 1) {
        k += 1;
        const a = frozen[i];
        const b = frozen[j];
        const matchId = `${roundId}m${k}`;
        const res = replayMod.runMatch({ seed, a: { publicId: a.publicId, loadout: a.loadout, program: a.program }, b: { publicId: b.publicId, loadout: b.loadout, program: b.program } });
        if (!res.ok) {
          return bad(500, 'match_failed', `对局执行失败（${a.publicId} vs ${b.publicId}）`, (res.errors || []).map(errPathOf));
        }
        const winnerSide = res.winner === 'p1' ? 'a' : res.winner === 'p2' ? 'b' : 'draw';
        const entry = { matchId, a: a.publicId, b: b.publicId, winner: winnerSide, ticks: res.ticks, seed };
        matches.push(entry);
        state.putMatch({
          id: matchId, roundId, a: a.publicId, b: b.publicId, seed, createdAt: state.nowIso(),
          winner: winnerSide, ticks: res.ticks, phase: res.phase || null,
          sides: {
            a: { publicId: a.publicId, loadout: a.loadout, program: a.program, programHash: res.programHashes.a },
            b: { publicId: b.publicId, loadout: b.loadout, program: b.program, programHash: res.programHashes.b },
          },
        });
        // 试验统计（不是正式战绩）
        for (const [side, pid] of [['a', a.publicId], ['b', b.publicId]]) {
          const won = winnerSide === side;
          const drew = winnerSide === 'draw';
          state.bumpStats(pid, drew ? 'draw' : (won ? 'win' : 'loss'));
        }
      }
    }
    const durationMs = Date.now() - startedAt;
    const roundRec = {
      id: roundId,
      createdAt: state.nowIso(),
      seed,
      seedGroup: `seed=${seed}（本轮所有对局共用）`,
      durationMs,
      pool: frozen.map((f) => f.publicId),
      matches,
      requestedBy: acc.publicId,
    };
    state.putRound(roundRec);
    return okData({
      roundId,
      seed,
      pool: roundRec.pool,
      matchCount: matches.length,
      durationMs,
      matches,
      nextStep: `GET /api/v1/ai-lab/round/${roundId} 取索引；GET /api/v1/ai-lab/match/<matchId>/events 读每一场的事件流（含失败原因）`,
    });
  }

  function getRound(id) {
    const r = state.roundOf(String(id || ''));
    if (!r) return bad(404, 'unknown_round', `未知轮次 ${id}（只保留最近 20 轮）`);
    return okData(r);
  }

  function matchSides(m) {
    return {
      a: { publicId: m.sides.a.publicId, loadout: m.sides.a.loadout, program: m.sides.a.program },
      b: { publicId: m.sides.b.publicId, loadout: m.sides.b.loadout, program: m.sides.b.program },
    };
  }

  function replayOf(m, force) {
    const s = matchSides(m);
    return replayMod.runMatch({ seed: m.seed, a: s.a, b: s.b, force });
  }

  function matchEvents(id) {
    const m = state.matchOf(String(id || ''));
    if (!m) return bad(404, 'unknown_match', `未知对局 ${id}`);
    const res = replayOf(m);
    if (!res.ok) return bad(500, 'match_failed', '对局重放失败', (res.errors || []).map(errPathOf));
    return okData({
      matchId: m.id, roundId: m.roundId, seed: m.seed,
      a: m.a, b: m.b,
      winner: res.winner === 'p1' ? 'a' : res.winner === 'p2' ? 'b' : 'draw',
      phase: res.phase, ticks: res.ticks,
      programHashes: res.programHashes,
      events: res.events,
      note: 'events 只含事件（不含逐帧坐标）；reason 全部来自引擎自己的判定/记账。逐帧数据用 /match/:id/frames。',
    });
  }

  function matchFrames(id) {
    const m = state.matchOf(String(id || ''));
    if (!m) return bad(404, 'unknown_match', `未知对局 ${id}`);
    const res = replayOf(m);
    if (!res.ok) return bad(500, 'match_failed', '对局重放失败', (res.errors || []).map(errPathOf));
    return okData({
      matchId: m.id, roundId: m.roundId, seed: m.seed, a: m.a, b: m.b,
      winner: res.winner === 'p1' ? 'a' : res.winner === 'p2' ? 'b' : 'draw',
      ticks: res.ticks, frames: res.frames,
      note: 'frames 不落盘：每次按 seed + 双方 loadout + 程序 重放生成（确定性）。',
    });
  }

  function counterfactual(player, body) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const matchId = body && body.matchId;
    const m = state.matchOf(String(matchId || ''));
    if (!m) return bad(404, 'unknown_match', `未知对局 ${matchId}`);
    const tick = body && body.tick;
    if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 1) return bad(400, 'bad_tick', `非法 tick ${tick}（正整数）`);
    const side = body && body.side;
    if (side !== 'a' && side !== 'b') return bad(400, 'bad_side', `side 必须是 'a' 或 'b'（实得 ${JSON.stringify(side)}）`);
    const action = body && body.action;
    if (typeof action !== 'string' || !ACTION_RE.test(action)) {
      return bad(400, 'bad_action', `action 必须是引擎动作名（${ACTION_RE.source}）`, [{ path: 'action', code: 'bad_action', message: `实得 ${JSON.stringify(action)}` }]);
    }
    const base = replayOf(m);
    if (!base.ok) return bad(500, 'match_failed', '基线重放失败', (base.errors || []).map(errPathOf));
    if (tick > base.ticks) return bad(400, 'bad_tick', `tick ${tick} 超过本场总 tick 数 ${base.ticks}`);
    const cf = replayOf(m, { side, tick, action });
    if (!cf.ok) return bad(500, 'match_failed', '反事实重放失败', (cf.errors || []).map(errPathOf));
    const baseWinner = base.winner === 'p1' ? 'a' : base.winner === 'p2' ? 'b' : 'draw';
    const cfWinner = cf.winner === 'p1' ? 'a' : cf.winner === 'p2' ? 'b' : 'draw';
    return okData({
      matchId: m.id, seed: m.seed,
      override: { side, tick, action, note: 'action 是**引擎收到的真实动作名**（真实世界口径；side=b 时不是镜像口径）' },
      baseline: { winner: baseWinner, ticks: base.ticks, phase: base.phase },
      counterfactual: { winner: cfWinner, ticks: cf.ticks, phase: cf.phase },
      changed: baseWinner !== cfWinner || base.ticks !== cf.ticks,
      winnerChanged: baseWinner !== cfWinner,
      events: cf.events,
    });
  }

  // seed：初始化/重置调用方账号（seed.js 用）
  function seed(player, body) {
    const pub = player && player.publicId;
    if (!pub) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    // 池维护（可重复执行）：replacePool=true → 先清空旧池（用户口径"账号可随时清空重建"）；
    //   旧的 ailab 账号会从本存档里移除，但**正式账号本体不动**（不删账号、不碰战绩）。
    if (Array.isArray(body && body.pool)) {
      state.setPool(body.pool, body.replacePool === true);
    }
    const reset = !!(body && body.reset === true);
    let acc = reset ? (state.resetAccount(pub) || accountOfPlayer(player)) : accountOfPlayer(player);
    // 初始配装（可选）：{role, skills[3], rolePlugins[], skillPlugins[3][]}
    //   用户 2026-11-19 口径：3 个试验账号的 skill1 必须打散（近战/平射/定点各一），其余自选。
    if (body && body.loadout && typeof body.loadout === 'object') {
      const asm = assembleLoadout(body.loadout, (acc.ai && acc.ai.program) || standard.defaultProgram());
      if (!asm.ok) return bad(409, 'loadout_invalid', '初始配装不可执行', asm.errors.map(errPathOf));
      const panel = panelOf(asm.loadout);
      if (!panel.ok) return bad(409, 'loadout_invalid', '初始配装未通过面板校验', (panel.errors || []).map(errPathOf));
      state.saveLoadout(pub, asm.loadout);
      acc = state.accountOf(pub);
    }
    const view = accountView(acc);
    return okData({
      publicId: view.publicId,
      ailab: true,
      reset,
      pool: state.poolOf(),
      loadout: view.loadout,
      ai: { name: view.ai.name, programHash: view.ai.programHash, stats: view.ai.stats },
      warehouseCounts: view.warehouseCounts,
    });
  }

  function pool(player) {
    const acc = accountOfPlayer(player);
    if (!acc) return bad(400, 'bad_identity', '缺少玩家身份（Bearer token）');
    const list = state.listAccounts().map((a) => ({
      publicId: a.publicId, username: a.username, ailab: true, createdAt: a.createdAt,
      programHash: a.ai ? a.ai.programHash : null,
      role: a.loadout && a.loadout.role ? a.loadout.role.templateId : null,
      skills: (a.loadout && a.loadout.skills ? a.loadout.skills : []).map((s) => s.templateId),
      stats: a.stats,
    }));
    return okData({ count: list.length, pool: list, expectedMatches: list.length * (list.length - 1) / 2 });
  }

  return {
    dir: state.dir,
    manifest, catalog, me,
    putLoadout, previewLoadout, putAi, putProgram, validate,
    listPlugins, spar,
    round, getRound, matchEvents, matchFrames, counterfactual, seed, pool,
    // 供自测/排查
    state,
    roundGate: () => ROUND_GATE,
    _internals: { assembleLoadout, panelOf, accountView, autoOf, withSlotContext, placement },
  };
}

module.exports = { createAiLab, ACTION_RE };
