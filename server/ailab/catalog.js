'use strict';
/* server/ailab/catalog.js —— `GET /api/v1/ai-lab/catalog`：AI 账号拿到的**全量**物品与节点（L6）
 *
 * 来源与 standard.js 同一套生成器（core/items 正式生成路径 + 绿品质标准系数 1.00），
 * 因此 catalog 里出现的每一件物品都能在战斗里被真正装配与执行（不是"文档里的物品"）。
 *
 * 数据表实况（2026-11-19 读取）：角色模板 11 条、技能模板 4 条（4 种类型）、插件 63 件、积木节点 54 个。
 */
const standard = require('./standard.js');

const PLUGIN_DEF_BY_ID = Object.fromEntries(require('../data/plugins.json').plugins.map((p) => [p.id, p]));
const ROLE_DEF_BY_ID = Object.fromEntries(require('../data/role-templates.json').roleTemplates.map((r) => [r.id, r]));
const SKILL_DEF_BY_ID = Object.fromEntries(require('../data/skill-templates.json').skillTemplates.map((s) => [s.id, s]));
const CATALOG = require('../data/ai-node-catalog.json');
const BATTLE_CFG = require('../data/battle-config.json');

let cached = null;

function build() {
  if (cached) return cached;
  const idx = standard.itemIndex();

  const roles = idx.roles.map((it) => {
    const t = ROLE_DEF_BY_ID[it.templateId] || {};
    return {
      uid: it.uid,
      templateId: it.templateId,
      name: it.name,
      quality: it.quality,
      type: t.type || null,
      stats: it.stats,
      regen: it.regen,
      slots: it.slots,
      pluginPoints: it.pluginPoints,
      note: `槽位：${it.slots.map((s) => s.type).join('/') || '无'}；角色插件共 ${it.pluginPoints} 点预算`,
    };
  });

  const skills = idx.skills.map((it) => {
    const t = SKILL_DEF_BY_ID[it.templateId] || {};
    const p = it.params || {};
    return {
      uid: it.uid,
      templateId: it.templateId,
      name: it.name,
      quality: it.quality,
      type: t.type || null,
      params: {
        multiplier: p.multiplier,
        cost: p.cost,
        cooldown: p.cooldown,
        bulletLevel: p.bulletLevel,
        range: p.range === undefined ? null : p.range,
        bulletCount: p.bulletCount === undefined ? null : p.bulletCount,
        area: p.area === undefined ? null : p.area,
        distance: p.distance === undefined ? null : p.distance,
        passThroughEnemy: p.passThroughEnemy === undefined ? null : p.passThroughEnemy,
        dealDamage: p.dealDamage === undefined ? null : p.dealDamage,
        fullDodgeDuring: p.fullDodgeDuring === undefined ? null : p.fullDodgeDuring,
        falloff: p.falloff,
      },
      slots: it.slots,
      note: `槽位：${it.slots.map((s) => s.type).join('/')}`,
    };
  });

  const plugins = idx.plugins.map((it) => {
    const def = PLUGIN_DEF_BY_ID[it.id] || {};
    return {
      uid: it.uid,
      id: it.id,
      name: it.name,
      kind: it.kind,
      slot: it.slot,
      category: it.category || null,
      quality: it.quality,
      tier: it.tier,
      pointCost: it.kind === 'rolePlugin' ? it.pointCost : null,
      affixes: it.affixes,
      forTypes: it.kind === 'skillPlugin' && it.slot === 'exclusive' ? (it.forTypes || []) : undefined,
      exclusive: it.slot === 'exclusive' ? (it.exclusive || {}) : undefined,
      note: def.slot === 'exclusive'
        ? `专属插件（只装进 ${(it.forTypes || []).join('/') || '（按 forTypes）'} 类型的技能；会改写技能形态）`
        : def.slot === 'special'
          ? '特殊槽插件（角色 special 槽）'
          : def.slot === 'general'
            ? '通用技能插件（只装进技能 general 槽）'
            : `只能装进 ${it.slot} 类型的槽`,
    };
  });

  /* ---------- 槽位供给实况（E1，2026-11-19 用户口径）----------
   * 数据事实（不改数据，只如实标注）：青品质技能 = 1 专属 + 4 通用 = 5 槽，
   * 但**全库通用技能插件只有 7 件**（每件只能装一处）⇒ 3 个技能共 12 个通用槽必然有空槽。
   * 不标注的话模型会"按槽数硬凑"，反复提交装不进去的插件。 */
  const rolePluginItems = idx.plugins.filter((p) => p.kind === 'rolePlugin');
  const skillPluginItems = idx.plugins.filter((p) => p.kind === 'skillPlugin');
  const generalSkillPlugins = skillPluginItems.filter((p) => p.slot === 'general');
  const exclusiveSkillPlugins = skillPluginItems.filter((p) => p.slot === 'exclusive');
  const roleSlotCounts = [...new Set(idx.roles.map((r) => r.slots.length))];
  const skillSlotTypes = idx.skills.length > 0 ? idx.skills[0].slots.map((s) => s.type) : [];
  const generalSlotsPerSkill = skillSlotTypes.filter((t) => t === 'general').length;
  const exclusiveSlotsPerSkill = skillSlotTypes.filter((t) => t === 'exclusive').length;
  const generalSlotsInLoadout = generalSlotsPerSkill * 3;
  const skillSlotSupply = {
    slotsPerSkill: skillSlotTypes.length,
    slotTypesPerSkill: skillSlotTypes,
    generalSlotsPerSkill,
    exclusiveSlotsPerSkill,
    generalSkillPlugins: generalSkillPlugins.length,
    exclusiveSkillPlugins: exclusiveSkillPlugins.length,
    generalSlotsInThreeSkills: generalSlotsInLoadout,
    note: generalSkillPlugins.length < generalSlotsInLoadout
      ? `可用插件数 < 槽数：3 个技能共 ${generalSlotsInLoadout} 个通用槽，但全库通用技能插件只有 ${generalSkillPlugins.length} 件（且同一插件只能装一处）`
        + ` ⇒ 通用槽必然装不满（最多 ${generalSkillPlugins.length} 件）。这是数据事实，不是错误：不要按槽数硬凑，装不下的插件服务端会放进 unplaced 并说明原因。`
      : `3 个技能共 ${generalSlotsInLoadout} 个通用槽，通用技能插件 ${generalSkillPlugins.length} 件。`,
  };
  const roleSlotSupply = {
    slotsPerRole: roleSlotCounts.length === 1 ? roleSlotCounts[0] : roleSlotCounts,
    rolePlugins: rolePluginItems.length,
    pluginPoints: [...new Set(idx.roles.map((r) => r.pluginPoints))],
    note: `每个角色 ${roleSlotCounts.join('/')} 个槽、${[...new Set(idx.roles.map((r) => r.pluginPoints))].join('/')} 点预算；角色插件 ${rolePluginItems.length} 件（slot 分布见 counts.pluginsBySlot.rolePlugin）。`,
  };

  const aiNodes = CATALOG.nodes.map((n) => ({
    id: n.id,
    name: n.name,
    category: n.category,
    quality: n.quality,
    kind: n.kind,
    compile: n.compile,
    inputs: n.inputs,
    params: n.params || [],
    desc: n.desc || null,
    action: n.action || null,
    path: n.path || null,
  }));

  cached = {
    quality: standard.QUALITY,
    counts: {
      roles: roles.length,
      skills: skills.length,
      plugins: plugins.length,
      pluginsByKind: plugins.reduce((a, p) => { a[p.kind] = (a[p.kind] || 0) + 1; return a; }, {}),
      pluginsBySlot: plugins.reduce((a, p) => {
        const k = `${p.kind}.${p.slot}`;
        a[k] = (a[k] || 0) + 1;
        return a;
      }, {}),
      aiNodes: aiNodes.length,
      aiNodesByQuality: aiNodes.reduce((a, n) => { a[n.quality] = (a[n.quality] || 0) + 1; return a; }, {}),
    },
    notes: [
      `全部物品 quality=${standard.QUALITY}（青），生成时品质系数取该品质区间的标准值（试验环境固定，不浮动）。`,
      '服务端按 uid 从**权威仓库**重建物品：请求里给的 stats/params 一律忽略（与正式环境同口径）。',
      '角色插件有点数预算（见 roles[].pluginPoints）；技能插件无消耗（正式口径）。',
      'AI 节点不限量：lab 不校验节点库存。',
      `世界：${BATTLE_CFG.cells} 格 × ${BATTLE_CFG.cellPx}px；起始 p1 x=${BATTLE_CFG.startX.p1}px(facing ${BATTLE_CFG.startFacing.p1}) / p2 x=${BATTLE_CFG.startX.p2}px(facing ${BATTLE_CFG.startFacing.p2})。`,
      `槽位供给实况（数据事实，按实测标注）：${skillSlotSupply.note}`,
      `角色槽位：${roleSlotSupply.note}`,
    ],
    slotSupply: { role: roleSlotSupply, skill: skillSlotSupply },
    loadoutContract: {
      // 严格模式（老行为，兼容保留）
      body: {
        role: '角色模板 id（如 "role_bal"）或角色物品 uid（"lab_role_role_bal"）',
        skills: ['技能模板 id 或 uid', '×3（顺序 = skill1/skill2/skill3）'],
        rolePlugins: ['角色插件 id 或 uid（按"第一个类型匹配的空槽"装配）'],
        skillPlugins: [['第 1 槽技能要装的插件 id'], ['第 2 槽'], ['第 3 槽']],
      },
      // 意图模式（推荐；服务端按槽类型自动分配）
      autoPlace: {
        how: 'PUT /api/v1/ai-lab/loadout?auto=1 或 body 里加 "autoPlace": true',
        body: {
          roleId: '角色模板 id 或 uid（也接受 role 字段）',
          skills: ['技能模板 id 或 uid', '×3'],
          plugins: ['插件 id 或 uid 的**平铺列表**：rolePlugin 进角色空槽，skillPlugin 进第一个装得下的技能空槽'],
          rolePlugins: ['（可选）只装角色的插件列表'],
          skillPlugins: [['（可选）第 1 槽技能插件'], ['第 2 槽'], ['第 3 槽']],
        },
        semantics: '槽类型匹配/专属插件 forTypes/角色点数预算全部由服务端判定；装不下的插件进 unplaced[]（带原因），不影响已落库部分。',
        response: 'ok=true + effective（每个插件落在哪个槽/槽类型/点数占用）+ placed[] + unplaced[]',
      },
      preview: {
        how: 'POST /api/v1/ai-lab/loadout/preview（body 同 PUT，支持 autoPlace）',
        returns: '永远 200：{ok, errors, unplaced, placed, effective}；不落库。先预演再 PUT 可避免无效提交。',
      },
      decoupled: {
        program: 'PUT /api/v1/ai-lab/program（或 /ai）只写 AI 程序，与配装完全无关 —— 配装失败不影响程序落库。',
      },
      errors: '装配失败回 409 loadout_invalid + details[]：逐条 {path, code, message, hint}；末尾另有一条 code=slot_context 的 detail，'
        + '带 slotReport（当前每个槽的类型 + 已装插件、每件候选插件的 slot、哪些插件能进哪个槽）——据此可直接修正，或改用 autoPlace。',
    },
    roles,
    skills: skills.map((s) => Object.assign({}, s, {
      note: `${s.note}；通用槽 ${generalSlotsPerSkill} 个 / 全库通用技能插件 ${generalSkillPlugins.length} 件`
        + (generalSkillPlugins.length < generalSlotsInLoadout ? '（可用插件数 < 槽数：通用槽装不满是数据事实，不要按槽数硬凑）' : ''),
    })),
    plugins,
    aiNodes,
  };
  return cached;
}

module.exports = { build };
