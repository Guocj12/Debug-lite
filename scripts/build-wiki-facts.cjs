/* =====================================================================
   scripts/build-wiki-facts.cjs —— 百科「数值中枢」生成器
   ---------------------------------------------------------------------
   用户口径（2026-11-22）：
     物品数值会改，公式与机制不会改 → 只把**数值**自动化。
     以后调数值只改 server/data/*.json → 重跑本脚本 → 百科全部对齐。

   输入（只读，绝不写 server/）：
     server/data/plugins.json        63 个插件（点数 / 档位 / 词条 / 专属覆盖值 / 专属特效）
     server/data/role-templates.json 11 个角色模板（五维 / 回复 / 段位）
     server/data/skill-templates.json 4 个技能模板（倍率 / 冷却 / 消耗 / 射程 / 弹级）
     server/data/skill-mechanics.json 技能机制表（冷却下限 bounds.minCooldown）
     server/data/qualities.json      5 档品质（档位区间 / 插槽区间 / 点数区间）
     server/data/battle-config.json  战斗常数（defK / 防御加成 / 超时比例 / basesByTier…）
     server/data/affix-registry.json 词条注册表（只用来校验词条 id 已登记）
     server/data/rating-config.json  积分表（1500 平衡点倾斜 Elo / 连胜奖励）

   输出：
     public/wiki/facts.js           window.WIKI_FACTS = { … } 纯数据、无函数

   「机制」在这里只是**常量与算式**（减伤 defK、防御 ×1.6、基地按段位取血防、
     积分平衡点与连胜奖励）；技能冷却/消耗/倍率直接读模板，
     装备不再有 +2 帧 / ×1.5 的装配期换算层，伤害也不再走分段压缩。

   用法：
     node scripts/build-wiki-facts.cjs           生成 + 自校验（不一致直接 throw）
     node scripts/build-wiki-facts.cjs --check    只校验，不落盘
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'wiki', 'facts.js');

const SRC = {
  plugins: 'server/data/plugins.json',
  roles: 'server/data/role-templates.json',
  skills: 'server/data/skill-templates.json',
  qualities: 'server/data/qualities.json',
  battle: 'server/data/battle-config.json',
  affixRegistry: 'server/data/affix-registry.json',
  mechanics: 'server/data/skill-mechanics.json',
  rating: 'server/data/rating-config.json'
};

/* ------------------------------------------------------------------ 工具 */

function readJson(rel) {
  const abs = path.join(ROOT, rel);
  const raw = fs.readFileSync(abs, 'utf8');
  return { raw, json: JSON.parse(raw), sha1: sha1(raw) };
}
function sha1(s) {
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex');
}
/* 数值文本：最多 dp 位小数、去掉尾随 0（1.275 → "1.275"，15.80 → "15.8"，2.00 → "2"） */
function num(v, dp) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const d = dp === undefined ? 3 : dp;
  let s = Number(v).toFixed(d);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}
/* 百分比文本：档位区间用 1 位（11.6%），词条标准值用 3 位（14.53%） */
function pct(v, dp) {
  return num(v * 100, dp === undefined ? 3 : dp) + '%';
}
function signed(text, positive) {
  return (positive ? '+' : '−') + text;
}
const MINUS = '−';

/* ------------------------------------------------------- 词条 → 人话渲染
   只描述"这个词条叫什么、怎么显示"，不再新造数值。
   kind：pct 百分比 / num 数值 / int 整数 / flag 开关 */
const AFFIX_FMT = {
  atk_pct: { key: '攻击', kind: 'pct' },
  atk_flat: { key: '攻击', kind: 'num' },
  def_pct: { key: '防御', kind: 'pct' },
  def_flat: { key: '防御', kind: 'num' },
  hp_pct: { key: '生命', kind: 'pct' },
  hp_flat: { key: '生命', kind: 'num' },
  sp_cap: { key: 'SP 上限', kind: 'pct' },
  mp_cap: { key: 'MP 上限', kind: 'pct' },
  sp_flat: { key: 'SP', kind: 'num' },
  mp_flat: { key: 'MP', kind: 'num' },
  hp_regen: { key: '每帧生命', kind: 'int' },
  sp_regen: { key: '每帧体力', kind: 'int' },
  mp_regen: { key: '每帧法力', kind: 'int' },
  dodge_chance: { key: '闪避率', kind: 'pct' },
  crit_chance: { key: '暴击率', kind: 'pct' },
  lifesteal: { key: '吸血', kind: 'pct' },
  thorns: { key: '受击反弹：攻击者攻击力 ×', kind: 'pct', sign: 'none' },
  critMul: { key: '暴击倍率', kind: 'num' },
  lowHpAtk: { key: '生命低于 {lowHp}% 时攻击', kind: 'pct' },
  mult_up: { key: '技能倍率', kind: 'pct' },
  cooldown_down: { key: '冷却', kind: 'pct', reduce: true },
  cost_down_sp: { key: 'SP 消耗', kind: 'pct', reduce: true },
  cost_down_mp: { key: 'MP 消耗', kind: 'pct', reduce: true },
  true_convert: { key: '整次命中改真伤', kind: 'flag' }
};

/* 槽位 / 类型 / 技能绑定 的中文标签（面向玩家，不出现字段名） */
const SLOT_CN = {
  atk: '攻击', hp: '生命', def: '防御', sp: '体力', mp: '法力',
  special: '特殊', general: '通用', exclusive: '专属'
};
const KIND_CN = { rolePlugin: '角色插件', skillPlugin: '技能插件' };
const SKILLTYPE_CN = { melee: '近战', straight: '平射', vertical: '定点', displacement: '位移' };
const ROLE_TYPE_CN = { balanced: '均衡', specialized: '特化', expert: '专家' };
const STAT_CN = { hp: '生命', atk: '攻击', def: '防御', sp: '体力', mp: '法力' };
const MOVE_CN = { backward: '向后', forward: '向前' };
const TIER_CN = ['一档', '二档', '三档'];

/* ------------------------------------------------------------ 主构建器 */

function buildFacts() {
  const plugins = readJson(SRC.plugins);
  const roles = readJson(SRC.roles);
  const skills = readJson(SRC.skills);
  const qualities = readJson(SRC.qualities);
  const battle = readJson(SRC.battle);
  const affixReg = readJson(SRC.affixRegistry);
  const mechanics = readJson(SRC.mechanics);
  const ratingCfg = readJson(SRC.rating);
  const RAW = {
    plugins, roles, skills, qualities, battle,
    affixRegistry: affixReg, mechanics, rating: ratingCfg
  };

  const B = battle.json;
  const Q = qualities.json.qualities;
  const qFirst = Q[0];                 /* 绿 */
  const qLast = Q[Q.length - 1];       /* 青 */
  const qFirstLowTier = qFirst.tiers[0];
  const qLastHighTier = qLast.tiers[qLast.tiers.length - 1];
  const tierName = (i) => TIER_CN[i] || (String(i) + ' 档');
  const qualityOf = (id) => Q.find((q) => q.id === id) || null;

  /* 词条标准值 → 人话 */
  function affixOf(a) {
    const fmt = AFFIX_FMT[a.id];
    const v = a.params && a.params.v !== undefined ? a.params.v : null;
    if (!fmt) {
      return { id: a.id, key: a.id, kind: 'unknown', v, value: String(v), label: String(a.desc || a.id), rangeText: '' };
    }
    if (fmt.kind === 'flag') {
      return { id: a.id, key: fmt.key, kind: 'flag', v, value: '是', label: fmt.key, rangeText: '' };
    }
    let mag;
    if (fmt.kind === 'pct') mag = pct(Math.abs(v));
    else if (fmt.kind === 'int') mag = num(Math.abs(v), 0);
    else mag = num(Math.abs(v), 3);
    const neg = v < 0;
    let value = mag;
    let signedValue;
    let text;
    if (fmt.sign === 'none') {
      signedValue = mag;
      text = fmt.key + mag;
    } else if (fmt.reduce) {
      signedValue = MINUS + mag;
      text = fmt.key + ' ' + signedValue;
    } else {
      signedValue = (neg ? MINUS : '+') + mag;
      text = fmt.key + ' ' + signedValue;
    }
    /* 区间文本（绿一档 / 青三档）——按品质档位系数浮动，系数来自 qualities.json。
       `noRoll:true` 的词条恒等于定义值，不随品质浮动，不生成区间。 */
    let rangeText = '';
    if (!a.noRoll && fmt.kind !== 'flag' && v !== null && v !== 0) {
      const lo = v * qFirstLowTier[0];
      const hi = v * qFirstLowTier[1];
      const lo2 = v * qLastHighTier[0];
      const hi2 = v * qLastHighTier[1];
      const f = (x) => (fmt.kind === 'pct' ? pct(Math.abs(x), 1) : num(Math.abs(x), 3));
      const negAll = v < 0;
      const dash = '–';
      rangeText = qFirst.name + '一档 ' + (negAll ? MINUS : '') + f(lo) + dash + f(hi) +
        ' · ' + qLast.name + '三档 ' + (negAll ? MINUS : '') + f(lo2) + dash + f(hi2);
    }
    const lowHp = num(B.lowHpThreshold * 100, 0);
    const key = fmt.key.replace('{lowHp}', lowHp);
    const out = { id: a.id, key, kind: fmt.kind, v, value, signedValue, label: text.replace('{lowHp}', lowHp), rangeText };
    if (a.noRoll) out.noRoll = true;
    return out;
  }

  /* 减伤 → 受击倍率（伤害用）与减伤率（玩家看的百分比） */
  /* 基地血防按段位取（battle-config.basesByTier，D-2026-11-23）；旧 bases.p1/p2 只是回退形状。 */
  const BASE_TIER_IDS = Q.map((q) => q.id);
  const baseTiers = BASE_TIER_IDS.map((id) => {
    const spec = (B.basesByTier || {})[id] || B.bases.p1;
    const q = qualityOf(id);
    return { tier: id, tierCn: q ? q.name : id, hp: spec.hp, def: spec.def };
  });
  const baseCommon = baseTiers[0];
  const baseHp = baseCommon.hp;
  const baseDef = baseCommon.def;
  const takeMul = (def) => 1 - def / (def + B.defK);   /* 受击倍率（伤害用） */
  const migRate = (def) => def / (def + B.defK);       /* 减伤率（玩家看的百分比） */

  /* 词条数值直接取插件表（减冷却 / 减耗），不用写死比例 */
  const affixValue = (id) => {
    for (const p of plugins.json.plugins) {
      for (const a of p.affixes || []) if (a.id === id) return a.params.v;
    }
    return 0;
  };
  const cdCut = affixValue('cooldown_down');
  const spCut = affixValue('cost_down_sp');
  const mpCut = affixValue('cost_down_mp');
  const minCooldown = mechanics.json.bounds.minCooldown;
  /* 通用增伤 sk_mult 的 +8.5%（专属之后叠加，用于「装上后倍率」示例） */
  const multUpPct = (() => {
    const p = plugins.json.plugins.find((x) => x.id === 'sk_mult');
    const a = p && (p.affixes || []).find((x) => x.id === 'mult_up');
    return a ? a.params.v : 0;
  })();

  /* ------------------------------------------------------------- 技能 */
  const skillOut = {};
  const skillById = {};
  for (const s of skills.json.skillTemplates) {
    skillById[s.id] = s;
    skillOut[s.id] = skillFacts(s);
  }
  function skillFacts(s) {
    const cost = s.baseCost || { hp: 0, mp: 0, sp: 0 };
    const costReduced = {
      hp: cost.hp || 0,
      mp: Math.ceil((cost.mp || 0) * (1 - mpCut)),
      sp: Math.ceil((cost.sp || 0) * (1 - spCut))
    };
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      typeCn: SKILLTYPE_CN[s.type] || s.type,
      multiplier: s.baseMultiplier,
      cooldown: s.cooldown,
      cost: { hp: cost.hp || 0, mp: cost.mp || 0, sp: cost.sp || 0 },
      costText: '法力 ' + num(cost.mp || 0, 0) + ' / 体力 ' + num(cost.sp || 0, 0),
      range: s.range === undefined ? null : s.range,
      rangeText: rangeText(s.range),
      bulletLevel: s.bulletLevel === undefined ? null : s.bulletLevel,
      bulletCount: s.bulletCount === undefined ? null : s.bulletCount,
      area: s.area === undefined ? null : s.area,
      distance: s.distance === undefined ? null : s.distance,
      falloff: s.falloff === undefined ? null : s.falloff,
      unlockTier: s.unlockTier || null,
      unlockTierCn: tierCn(s.unlockTier),
      /* 减冷却（sk_cd_down 的 −18%）落在模板冷却上：向下取整，下限取 mechanics.bounds.minCooldown */
      cd: {
        base: s.cooldown,
        afterReduction: Math.max(minCooldown, Math.floor(s.cooldown * (1 - cdCut))),
        reduction: cdCut,
        floor: minCooldown
      },
      /* 减耗（sk_sp_down / sk_mp_down 的 −20%）落在模板消耗上：向上取整 */
      spMinus: Math.ceil((cost.sp || 0) * (1 - spCut)),
      mpMinus: Math.ceil((cost.mp || 0) * (1 - mpCut)),
      costReduced
    };
  }
  function tierCn(id) {
    const q = qualityOf(id);
    return q ? q.name : '';
  }
  function rangeText(r) {
    if (r === null || r === undefined) return '—';
    if (Array.isArray(r)) return num(r[0], 0) + '~' + num(r[1], 0);
    return num(r, 0);
  }

  /* ------------------------------------------------------------- 插件 */
  const pluginOut = {};
  const byType = (type) => {
    const hit = Object.values(skillById).find((s) => s.type === type);
    return hit || null;
  };

  for (const p of plugins.json.plugins) {
    const affixes = (p.affixes || []).map(affixOf);
    const tiers = Array.isArray(p.tiers) && p.tiers.length ? p.tiers.slice() : [1, 2, 3];
    const tiersText = tiers.length === 1
      ? '仅' + tierName(tiers[0] - 1)
      : tiers.map((t) => tierName(t - 1)).join(' / ');
    const tierShort = tiers.length === 1
      ? '仅' + tierName(tiers[0] - 1)
      : tierName(tiers[0] - 1) + '–' + tierName(tiers[tiers.length - 1] - 1);
    const first = affixes[0] || null;
    const tierLine = first && first.rangeText
      ? tiersText + ' — ' + first.rangeText
      : tiersText;

    const out = {
      id: p.id,
      name: p.name,
      kind: p.kind || '',
      kindCn: KIND_CN[p.kind] || p.kind || '',
      slot: p.slot,
      slotCn: SLOT_CN[p.slot] || p.slot,
      category: p.category || '',
      desc: p.desc || '',
      pointCost: p.pointCost === undefined ? null : p.pointCost,
      costText: p.pointCost === undefined ? '不耗点数' : num(p.pointCost, 0) + ' 点',
      tiers,
      tiersText,
      tierShort,
      tierLine,
      unlockTier: p.unlockTier || null,
      unlockTierCn: tierCn(p.unlockTier),
      affixes,
      forTypes: (p.forTypes || (p.exclusive && p.exclusive.forTypes) || []),
      forTypesCn: ((p.forTypes || (p.exclusive && p.exclusive.forTypes) || []).map((t) => SKILLTYPE_CN[t] || t))
    };

    const ex = p.exclusive;
    if (ex) {
      const ov = ex.overrides || {};
      const baseRaw = byType(out.forTypes[0]);
      const base = baseRaw ? skillOut[baseRaw.id] : null;   /* 用 facts 形状（multiplier/cost/rangeText…）参与合并 */
      out.overrides = ov;
      out.overrideList = overrideLines(ov);
      out.specials = ex.specials || null;
      out.specialsText = specialsText(ex.specials, ex.forTypes || out.forTypes);
      out.hitText = effectText(ex.hitEffects, '命中');
      out.castText = effectText(ex.castEffects, '释放时自身');
      /* 逐品质覆盖（如连射的弹幕数 3/3/4/4/5）*/
      if (ex.qualityOverrides) {
        out.qualityOverrides = ex.qualityOverrides;
        const bq = [];
        for (const q of Q) {
          const row = ex.qualityOverrides[q.id];
          if (row && row.bulletCount !== undefined) bq.push(num(row.bulletCount, 0));
        }
        if (bq.length) out.bulletCountByQualityText = bq.join('/');
      }
      if (base) {
        const merged = mergeSkill(base, ov);
        out.baseSkillId = base.id;
        out.baseSkillName = base.name;
        out.merged = merged;
        out.mergedText = mergedLines(merged);
        /* 减冷却（sk_cd_down）落在「装上专属插件后的冷却」上 */
        out.mergedCdReduced = Math.max(minCooldown, Math.floor(merged.cooldown * (1 - cdCut)));
        /* 再叠一道通用增伤（sk_mult）后的倍率 */
        out.multiplierWithMultUp = Math.round(merged.multiplier * (1 + multUpPct) * 1e6) / 1e6;
        out.multiplierWithMultUpText = num(out.multiplierWithMultUp, 3);
      }
    }
    /* 少量派生数（机制不变，只是把正文里已经在用的换算式落成数据）：
       · 闪避 + 闪避动作加成 = 一次判定的总闪避
       · 背水：1 + 加攻（残血倍率）、两件叠乘 */
    const dodge = affixes.find((a) => a.id === 'dodge_chance');
    if (dodge) {
      out.withDodgeAction = Math.round((dodge.v + B.dodgeChanceBonus) * 1e6) / 1e6;
      out.withDodgeActionText = pct(out.withDodgeAction, 2);
    }
    const critMulA = affixes.find((a) => a.id === 'critMul');
    if (critMulA) {
      critMulA.at50CritText = pct(critMulA.v * 0.5, 3);
      out.affixes = affixes;
    }
    const multA = affixes.find((a) => a.id === 'mult_up');
    if (multA && multA.v > 0) {
      multA.onePlusText = num(1 + multA.v, 3);
      multA.twoStacksText = num((1 + multA.v) * (1 + multA.v), 3);
      out.affixes = affixes;
    }
    const low = affixes.find((a) => a.id === 'lowHpAtk');
    if (low) {
      out.lowHpMul = Math.round((1 + low.v) * 1e6) / 1e6;
      out.lowHpMulText = num(out.lowHpMul, 3);
      out.twoStacksMul = Math.round((1 + 2 * low.v) * 1e6) / 1e6;
      out.twoStacksMulText = num(out.twoStacksMul, 3);
    }
    pluginOut[p.id] = out;
  }

  function mergeSkill(base, ov) {
    const m = {
      range: ov.range !== undefined ? ov.range : base.range,
      cost: ov.cost !== undefined ? { hp: ov.cost.hp || 0, mp: ov.cost.mp || 0, sp: ov.cost.sp || 0 } : base.cost,
      cooldown: ov.cooldown !== undefined ? ov.cooldown : base.cooldown,
      multiplier: ov.multiplier !== undefined ? ov.multiplier : base.multiplier,
      bulletLevel: ov.bulletLevel !== undefined ? ov.bulletLevel : base.bulletLevel,
      bulletCount: ov.bulletCount !== undefined ? ov.bulletCount : base.bulletCount,
      area: ov.area !== undefined ? ov.area : base.area,
      distance: ov.distance !== undefined ? ov.distance : base.distance,
      falloff: ov.falloff !== undefined ? ov.falloff : base.falloff,
      dealDamage: ov.dealDamage,
      passThroughEnemy: ov.passThroughEnemy,
      fullDodgeDuring: ov.fullDodgeDuring,
      moveDir: ov.moveDir
    };
    m.rangeText = rangeText(m.range);
    m.costText = '法力 ' + num(m.cost.mp, 0) + ' / 体力 ' + num(m.cost.sp, 0);
    m.areaText = m.area === null || m.area === undefined ? null : rangeText(m.area);
    return m;
  }

  /* 覆盖字段 → 展示行（顺序固定：射程 → 范围 → 距离 → 倍率 → 弹级 → 弹数 → 衰减 → 冷却 → 消耗 → 其它） */
  function overrideLines(ov) {
    const rows = [];
    const push = (key, label, value) => rows.push({ key, label, value });
    if (ov.range !== undefined) push('range', '射程', rangeText(ov.range));
    if (ov.area !== undefined) push('area', '覆盖范围', rangeText(ov.area));
    if (ov.distance !== undefined) push('distance', '位移距离', num(ov.distance, 0) + ' 格');
    if (ov.multiplier !== undefined) push('multiplier', '倍率', num(ov.multiplier, 3));
    if (ov.bulletLevel !== undefined) push('bulletLevel', '弹级', num(ov.bulletLevel, 0));
    if (ov.bulletCount !== undefined) push('bulletCount', '弹数', num(ov.bulletCount, 0));
    if (ov.falloff !== undefined) push('falloff', '距离衰减', num(ov.falloff, 3));
    if (ov.cooldown !== undefined) push('cooldown', '冷却', num(ov.cooldown, 0) + ' 帧');
    if (ov.cost !== undefined) push('cost', '消耗', '法力 ' + num(ov.cost.mp || 0, 0) + ' / 体力 ' + num(ov.cost.sp || 0, 0));
    if (ov.dealDamage !== undefined) push('dealDamage', '造成伤害', ov.dealDamage ? '是' : '否');
    if (ov.passThroughEnemy !== undefined) push('passThroughEnemy', '穿透敌人', ov.passThroughEnemy ? '是' : '否');
    if (ov.fullDodgeDuring !== undefined) push('fullDodgeDuring', '位移帧免疫', ov.fullDodgeDuring ? '是' : '否');
    if (ov.moveDir !== undefined) push('moveDir', '位移方向', MOVE_CN[ov.moveDir] || String(ov.moveDir));
    return rows;
  }
  /* 装上后技能变成 → 展示行 */
  function mergedLines(m) {
    const rows = [];
    const displacement = m.distance !== null && m.distance !== undefined;
    if (displacement) {
      rows.push({ key: 'distance', label: '距离', value: num(m.distance, 0) + ' 格' });
      if (m.moveDir) rows.push({ key: 'moveDir', label: '方向', value: MOVE_CN[m.moveDir] || String(m.moveDir) });
    } else {
      rows.push({ key: 'multiplier', label: '倍率', value: num(m.multiplier, 3) });
      rows.push({ key: 'bulletLevel', label: '弹级', value: m.bulletLevel === null ? '—' : num(m.bulletLevel, 0) });
      if (m.bulletCount !== null && m.bulletCount !== undefined) rows.push({ key: 'bulletCount', label: '弹数', value: num(m.bulletCount, 0) });
      rows.push({ key: 'range', label: '射程', value: m.rangeText });
      if (m.area !== null && m.area !== undefined) rows.push({ key: 'area', label: '覆盖', value: m.areaText });
      if (m.falloff !== null && m.falloff !== undefined) rows.push({ key: 'falloff', label: '距离衰减', value: num(m.falloff, 3) });
    }
    rows.push({ key: 'cooldown', label: '冷却', value: num(m.cooldown, 0) + ' 帧' });
    rows.push({ key: 'cost', label: '消耗', value: m.costText });
    return rows;
  }
  /* 专属插件的自附特例数值（暴击率 / 暴击倍率）*/
  function specialsText(sp, forTypes) {
    if (!sp) return '';
    const rows = [];
    if (sp.critChance !== undefined) rows.push('暴击率 +' + pct(sp.critChance));
    if (sp.critMul !== undefined) rows.push('暴击倍率 +' + num(sp.critMul, 3));
    return rows.join('、');
  }
  /* 内联命中 / 释放效果 → 人话 */
  function effectText(list, prefix) {
    if (!Array.isArray(list) || !list.length) return '';
    const rows = [];
    for (const spec of list) {
      const params = spec.params || {};
      const v = params.v !== undefined ? params.v : 1;
      const dur = spec.remaining === undefined ? 1 : spec.remaining;
      if (spec.kind === 'control') {
        if (spec.displacementFrom) {
          const dir = spec.sign === -1 ? '拉拽' : '击退';
          rows.push(prefix + dir + ' ' + num(v, 0) + ' 格');
        } else {
          rows.push(prefix + '眩晕 ' + num(dur, 0) + ' 帧');
        }
      } else if (spec.kind === 'continuous') {
        const stat = STAT_CN[spec.stat] || spec.stat;
        if (spec.multFrom) rows.push('持续伤害 ' + num(v, 3) + '×' + num(dur, 0) + ' 帧');
        else rows.push(prefix + stat + ' ' + (spec.delta > 0 ? '+' : MINUS) + num(Math.abs(spec.delta), 3) + ' × ' + num(dur, 0) + ' 帧');
      } else if (spec.kind === 'flatTrueDamage') {
        rows.push('附加真实伤害 ' + num(v, 0) + ' 点');
      }
    }
    return rows.join('、');
  }

  /* ------------------------------------------------------------- 角色 */
  const roleOut = {};
  const hitMult = skillById.skill_straight ? skillById.skill_straight.baseMultiplier : 1;
  for (const r of roles.json.roleTemplates) {
    const q = qualityOf(r.unlockTier);
    const st = r.baseStats;
    const regenMp = r.regen ? r.regen.mp : 0;
    const regenSp = r.regen ? r.regen.sp : 0;
    const reduce = migRate(st.def);
    const guardDef = st.def * B.defendDefMul;
    const guardReduce = migRate(guardDef);
    const rawHit = st.atk * hitMult * takeMul(8);    /* 例：倍率 1 打一个防御 8 的目标 */
    const hitDmg = Math.max(1, Math.floor(rawHit));
    const cut = Math.ceil(st.hp * B.overtimeRatio);

    /* 撞基地按「被撞基地」的段位血防结算（basesByTier，五段） */
    const baseByTier = {};
    for (const bt of baseTiers) {
      const raw = st.atk * B.baseHitMul * takeMul(bt.def);
      const dmg = Math.max(1, Math.floor(raw));
      const hits = Math.ceil(bt.hp / dmg);
      baseByTier[bt.tier] = {
        tier: bt.tier, tierCn: bt.tierCn, hp: bt.hp, def: bt.def,
        raw: Math.round(raw * 1e6) / 1e6, dmg, hits,
        text: '撞' + bt.tierCn + '段基地：' + num(st.atk, 0) + '×' + num(B.baseHitMul, 1) + '×' + num(takeMul(bt.def), 4) +
          ' = ' + num(raw, 3) + ' → ' + num(dmg, 0) + ' 点／次，' + num(hits, 0) + ' 次破家。'
      };
    }
    const greenBase = baseByTier[BASE_TIER_IDS[0]];

    roleOut[r.id] = {
      id: r.id,
      name: r.name,
      type: r.type || '',
      typeCn: ROLE_TYPE_CN[r.type] || r.type || '',
      highStat: r.highStat || null,
      highStatCn: r.highStat ? STAT_CN[r.highStat] : '',
      hp: st.hp, atk: st.atk, def: st.def, sp: st.sp, mp: st.mp,
      regenMp, regenSp,
      slotCount: r.slotCount === undefined ? null : r.slotCount,
      pluginPoints: r.pluginPoints === undefined ? null : r.pluginPoints,
      unlockTier: r.unlockTier || null,
      unlockTierCn: q ? q.name : '',
      slotRange: q ? q.roleSlotRange : null,
      slotRangeText: q ? rangeText(q.roleSlotRange) : '—',
      pointsRange: q ? q.pluginPointsRange : null,
      pointsRangeText: q ? rangeText(q.pluginPointsRange) : '—',
      statsText: [st.hp, st.atk, st.def, st.sp, st.mp].join('/'),
      reducePct: num(reduce * 100, 2),
      reduceText: num(reduce * 100, 2) + '%',
      guardPct: num(guardReduce * 100, 2),
      guardText: num(guardReduce * 100, 2) + '%',
      reduceLine: 'DEF ' + num(st.def, 0) + ' → 减伤 ' + num(reduce * 100, 2) + '%（' +
        num(st.def, 0) + ' ÷ (' + num(st.def, 0) + '+' + num(B.defK, 0) + ')）；防御行动时防御 ×' +
        num(B.defendDefMul, 1) + ' = ' + num(guardDef, 1) + ' → ' + num(guardReduce * 100, 2) + '%。',
      hitLine: '平砍：倍率 ' + num(hitMult, 2) + '、打一个防御 8 的目标：原始伤害 ' + num(rawHit, 3) + ' → ' + num(hitDmg, 0) + ' 点。',
      baseLine: greenBase.text,
      baseByTier,
      baseDmg: greenBase.dmg,
      baseHits: greenBase.hits,
      timeoutLine: '超时扣血：第 ' + num(B.overtimeStart, 0) + ' 帧起每帧向上取整(' + num(st.hp, 0) + '×' +
        num(B.overtimeRatio, 4) + ') = ' + num(cut, 0) + ' 点。',
      regenLine: '每帧回复法力 ' + num(regenMp, 0) + '/体力 ' + num(regenSp, 0)
    };
  }

  /* 概率类词条（dodgeChance / lifesteal）在 core/specials.js 里按**乘法**叠加 */
  const stack = {};
  {
    const vals = (id) => plugins.json.plugins.flatMap((p) =>
      (p.affixes || []).filter((a) => a.id === id).map((a) => a.params.v));
    const combine = (list) => list.reduce((acc, v) => 1 - (1 - acc) * (1 - v), 0);
    const r6 = (x) => Math.round(x * 1e6) / 1e6;
    const dodgeValues = vals('dodge_chance');
    const dodgeCombined = r6(combine(dodgeValues));
    const dodgeWithAction = r6(Math.min(1, dodgeCombined + B.dodgeChanceBonus));
    stack.dodge = {
      rule: 'multiplicative',
      values: dodgeValues,
      combined: dodgeCombined,
      combinedText: pct(dodgeCombined, 2),
      withAction: dodgeWithAction,
      withActionText: pct(dodgeWithAction, 2)
    };
    const lifestealValues = vals('lifesteal');
    const lifestealCombined = r6(combine(lifestealValues));
    stack.lifesteal = {
      rule: 'multiplicative',
      values: lifestealValues,
      combined: lifestealCombined,
      combinedText: pct(lifestealCombined, 2)
    };
  }

  /* 积分：以 balance 为平衡点的倾斜 Elo + 连胜奖励（rating-config.json 为单一来源） */
  const RG = ratingCfg.json;
  const rating = {
    base: RG.base,
    cap: RG.cap,
    scale: RG.scale,
    balance: RG.balance,
    slope: RG.slope,
    kBase: RG.kBase,
    drawFactor: RG.drawFactor,
    streakStep: RG.streakStep,
    streakMax: RG.streakMax,
    matchWindowStart: RG.matchWindowStart,
    matchWindowStep: RG.matchWindowStep,
    matchWindowMax: RG.matchWindowMax,
    opponentRecoveryHours: RG.opponentRecoveryHours,
    dailyBattleLimit: RG.dailyBattleLimit,
    promoteWins: RG.promoteWins,
    batchSize: RG.batchSize,
    rounding: RG.rounding,
    kGainMax: RG.kBase * (1 + RG.slope),
    kLossMax: RG.kBase * (1 + RG.slope),
    text: '以 ' + num(RG.balance, 0) + ' 分为平衡点的倾斜 Elo（K_base=' + num(RG.kBase, 0) +
      '、slope=' + num(RG.slope, 2) + '）；' +
      '连胜第 1 场起每场 +' + num(RG.streakStep, 0) + '、封顶 +' + num(RG.streakMax, 0) + '。'
  };

  /* ------------------------------------------------------------ 组装 */
  const facts = {
    version: 1,
    generatedAt: stampNow(),
    sources: Object.keys(SRC).map((k) => ({
      key: k,
      file: SRC[k],
      sha1: RAW[k].sha1
    })),
    counts: {
      plugins: Object.keys(pluginOut).length,
      roles: Object.keys(roleOut).length,
      skills: Object.keys(skillOut).length,
      qualities: Q.length
    },
    consts: {
      defK: B.defK,
      defendDefMul: B.defendDefMul,
      collisionDmgMul: B.collisionDmgMul,
      baseHitMul: B.baseHitMul,
      overtimeStart: B.overtimeStart,
      overtimeRatio: B.overtimeRatio,
      lowHpThreshold: B.lowHpThreshold,
      baseHp: baseHp,
      baseDef: baseDef,
      bases: baseTiers,
      baseTierDefault: BASE_TIER_IDS[0],
      dodgeChanceBonus: B.dodgeChanceBonus,
      minCooldown: minCooldown,
      cdReduction: cdCut,
      spCostReduction: spCut,
      mpCostReduction: mpCut,
      stacking: stack,
      rating: rating
    },
    enums: {
      slot: SLOT_CN,
      kind: KIND_CN,
      skillType: SKILLTYPE_CN,
      roleType: ROLE_TYPE_CN,
      stat: STAT_CN,
      tier: Q.reduce((acc, q) => { acc[q.id] = q.name; return acc; }, {})
    },
    plugins: pluginOut,
    roles: roleOut,
    skills: skillOut
  };

  /* ------------------------------------------------------- 生成即自校验
     逐项与源表比对：任何一处不一致直接 throw（不落盘） */
  assertFacts(facts, {
    plugins: plugins.json.plugins,
    roles: roles.json.roleTemplates,
    skills: skills.json.skillTemplates,
    qualities: Q,
    registry: affixReg.json.affixes,
    battle: B,
    mechanics: mechanics.json,
    rating: ratingCfg.json
  });

  return facts;
}

function stampNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/* --------------------------------------------------------- 校验函数集 */

function assertFacts(facts, src) {
  const bad = [];
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  if (facts.counts.plugins !== src.plugins.length) bad.push('插件条数 ' + facts.counts.plugins + ' ≠ ' + src.plugins.length);
  if (facts.counts.roles !== src.roles.length) bad.push('角色条数 ' + facts.counts.roles + ' ≠ ' + src.roles.length);
  if (facts.counts.skills !== src.skills.length) bad.push('技能条数 ' + facts.counts.skills + ' ≠ ' + src.skills.length);

  for (const p of src.plugins) {
    const f = facts.plugins[p.id];
    if (!f) { bad.push('缺插件 ' + p.id); continue; }
    if (p.pointCost !== undefined && f.pointCost !== p.pointCost) bad.push(p.id + ' 点数 ' + f.pointCost + ' ≠ ' + p.pointCost);
    const tiers = Array.isArray(p.tiers) && p.tiers.length ? p.tiers : [1, 2, 3];
    if (!eq(f.tiers, tiers)) bad.push(p.id + ' 档位 ' + JSON.stringify(f.tiers) + ' ≠ ' + JSON.stringify(tiers));
    const affixes = p.affixes || [];
    if (f.affixes.length !== affixes.length) bad.push(p.id + ' 词条数 ' + f.affixes.length + ' ≠ ' + affixes.length);
    affixes.forEach((a, i) => {
      const fa = f.affixes[i];
      if (!fa) { bad.push(p.id + ' 缺词条 #' + i); return; }
      if (fa.id !== a.id) bad.push(p.id + ' 词条 id #' + i + ' ' + fa.id + ' ≠ ' + a.id);
      const v = a.params ? a.params.v : null;
      if (fa.v !== v) bad.push(p.id + ' 词条 ' + a.id + ' v ' + fa.v + ' ≠ ' + v);
      if (src.registry && !src.registry[a.id]) bad.push(p.id + ' 词条 ' + a.id + ' 未在 affix-registry 登记');
    });
    const ex = p.exclusive || null;
    if (ex) {
      if (!eq(f.overrides, ex.overrides || {})) bad.push(p.id + ' 覆盖值不一致');
      if (!eq(f.forTypes, ex.forTypes || p.forTypes || [])) bad.push(p.id + ' 绑定类型不一致');
      if (f.baseSkillId) {
        const base = src.skills.find((s) => s.id === f.baseSkillId);
        const ov = ex.overrides || {};
        if (ov.cooldown !== undefined && f.merged.cooldown !== ov.cooldown) bad.push(p.id + ' 冷却覆盖不一致');
        if (ov.cost !== undefined && !eq(f.merged.cost, { hp: ov.cost.hp || 0, mp: ov.cost.mp || 0, sp: ov.cost.sp || 0 })) bad.push(p.id + ' 消耗覆盖不一致');
        if (ov.multiplier !== undefined && f.merged.multiplier !== ov.multiplier) bad.push(p.id + ' 倍率覆盖不一致');
        if (ov.range !== undefined && !eq(f.merged.range, ov.range)) bad.push(p.id + ' 射程覆盖不一致');
        if (ov.bulletLevel === undefined && base && f.merged.bulletLevel !== base.bulletLevel) bad.push(p.id + ' 弹级回落到基础值不一致');
      }
    }
  }
  for (const r of src.roles) {
    const f = facts.roles[r.id];
    if (!f) { bad.push('缺角色 ' + r.id); continue; }
    for (const k of ['hp', 'atk', 'def', 'sp', 'mp']) {
      if (f[k] !== r.baseStats[k]) bad.push(r.id + ' ' + k + ' ' + f[k] + ' ≠ ' + r.baseStats[k]);
    }
    if (f.regenMp !== (r.regen ? r.regen.mp : 0)) bad.push(r.id + ' regenMp 不一致');
    if (f.regenSp !== (r.regen ? r.regen.sp : 0)) bad.push(r.id + ' regenSp 不一致');
  }
  for (const s of src.skills) {
    const f = facts.skills[s.id];
    if (!f) { bad.push('缺技能 ' + s.id); continue; }
    if (f.multiplier !== s.baseMultiplier) bad.push(s.id + ' 倍率不一致');
    if (f.cooldown !== s.cooldown) bad.push(s.id + ' 冷却不一致');
    if (f.bulletLevel !== s.bulletLevel) bad.push(s.id + ' 弹级不一致');
    for (const dim of ['hp', 'mp', 'sp']) {
      if (f.cost[dim] !== (s.baseCost[dim] || 0)) bad.push(s.id + ' 消耗 ' + dim + ' 不一致');
    }
    if (!eq(f.range, s.range === undefined ? null : s.range)) bad.push(s.id + ' 射程不一致');
    /* 冷却/减耗的派生值与「模板 + 词条比例 + 机制下限」逐项复算 */
    const minCd = src.mechanics.bounds.minCooldown;
    const expectCd = Math.max(minCd, Math.floor(s.cooldown * (1 - facts.consts.cdReduction)));
    if (f.cd.base !== s.cooldown) bad.push(s.id + ' cd.base ≠ 模板冷却');
    if (f.cd.afterReduction !== expectCd) bad.push(s.id + ' 减冷却后 ' + f.cd.afterReduction + ' ≠ ' + expectCd);
    if (f.cd.floor !== minCd) bad.push(s.id + ' 冷却下限 ≠ ' + minCd);
    if (f.spMinus !== Math.ceil((s.baseCost.sp || 0) * (1 - facts.consts.spCostReduction))) bad.push(s.id + ' spMinus 不一致');
    if (f.mpMinus !== Math.ceil((s.baseCost.mp || 0) * (1 - facts.consts.mpCostReduction))) bad.push(s.id + ' mpMinus 不一致');
  }

  /* 基地五段：逐段与 battle-config.basesByTier 比对 */
  const tierIds = src.qualities.map((q) => q.id);
  if (facts.consts.bases.length !== tierIds.length) bad.push('基地段数 ' + facts.consts.bases.length + ' ≠ ' + tierIds.length);
  tierIds.forEach((id) => {
    const got = facts.consts.bases.find((b) => b.tier === id);
    const spec = (src.battle.basesByTier || {})[id];
    if (!got) { bad.push('缺基地段 ' + id); return; }
    if (!spec) { bad.push('battle-config.basesByTier 缺 ' + id); return; }
    if (got.hp !== spec.hp || got.def !== spec.def) bad.push('基地 ' + id + ' ' + got.hp + '/' + got.def + ' ≠ ' + spec.hp + '/' + spec.def);
  });

  /* 积分：平衡点 / 倾斜 / 连胜奖励逐值比对（不再有 kMin/kMax） */
  const RG = src.rating;
  ['balance', 'slope', 'kBase', 'drawFactor', 'streakStep', 'streakMax', 'cap', 'scale',
    'matchWindowStart', 'matchWindowStep', 'matchWindowMax', 'opponentRecoveryHours',
    'promoteWins', 'batchSize'].forEach((k) => {
    if (facts.consts.rating[k] !== RG[k]) bad.push('积分 ' + k + ' ' + facts.consts.rating[k] + ' ≠ ' + RG[k]);
  });

  /* noRoll 词条：值恒等于定义值，不能生成品质区间 */
  for (const p of src.plugins) {
    (p.affixes || []).forEach((a, i) => {
      if (a.noRoll !== true) return;
      const fa = facts.plugins[p.id].affixes[i];
      if (!fa || fa.noRoll !== true) bad.push(p.id + ' 词条 ' + a.id + ' 未标记 noRoll');
      if (fa && fa.rangeText) bad.push(p.id + ' 词条 ' + a.id + ' noRoll 仍有区间');
    });
  }

  /* 概率类词条按乘法叠加（dodgeChance / lifesteal） */
  const combineAll = (list) => list.reduce((acc, v) => 1 - (1 - acc) * (1 - v), 0);
  const dodgeVals = src.plugins.flatMap((p) => (p.affixes || []).filter((a) => a.id === 'dodge_chance').map((a) => a.params.v));
  const lsVals = src.plugins.flatMap((p) => (p.affixes || []).filter((a) => a.id === 'lifesteal').map((a) => a.params.v));
  if (Math.abs(facts.consts.stacking.dodge.combined - combineAll(dodgeVals)) > 1e-9) bad.push('闪避乘法叠加不一致');
  if (Math.abs(facts.consts.stacking.lifesteal.combined - combineAll(lsVals)) > 1e-9) bad.push('吸血乘法叠加不一致');
  if (bad.length) {
    const err = new Error('facts 与源表不一致（' + bad.length + ' 处）：\n  ' + bad.slice(0, 40).join('\n  '));
    err.details = bad;
    throw err;
  }
}

/* --------------------------------------------------------------- 落盘 */

function render(facts) {
  const body = JSON.stringify(facts, null, 1);
  return '/* 自动生成，请勿手改正文外的值：node scripts/build-wiki-facts.cjs\n' +
    '   来源：server/data/{plugins,role-templates,skill-templates,skill-mechanics,qualities,battle-config,affix-registry,rating-config}.json\n' +
    '   结构：window.WIKI_FACTS = { version, generatedAt, sources, counts, consts, enums, plugins, roles, skills }\n' +
    '   纯数据、无函数；百科的数值卡与 {{f:…}} 占位符都读这一份。 */\n' +
    'window.WIKI_FACTS = ' + body + ';\n';
}

function writeFacts(facts) {
  const text = render(facts);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text, 'utf8');
  return { file: OUT, bytes: Buffer.byteLength(text, 'utf8') };
}

/* --------------------------------------------------------------- main */

function main() {
  const checkOnly = process.argv.includes('--check');
  let facts;
  try {
    facts = buildFacts();
  } catch (e) {
    console.error('✗ 生成失败：' + e.message);
    process.exitCode = 1;
    return;
  }
  const res = checkOnly ? { file: OUT, bytes: 0 } : writeFacts(facts);
  const lines = [];
  lines.push('✓ 数值中枢' + (checkOnly ? '（只校验，未落盘）' : '已生成：' + path.relative(ROOT, res.file) + '（' + (res.bytes / 1024).toFixed(1) + ' KB）'));
  lines.push('  计数：插件 ' + facts.counts.plugins + ' / 角色 ' + facts.counts.roles +
    ' / 技能 ' + facts.counts.skills + ' / 品质 ' + facts.counts.qualities);
  const sample = ['rp_atk_pct', 'ex_longsword', 'role_bal', 'skill_melee'];
  lines.push('  抽样：');
  const p1 = facts.plugins['rp_atk_pct'];
  lines.push('    · 插件 ' + p1.name + '：点数 ' + p1.pointCost + '、' + p1.affixes[0].label + '、档位 ' + p1.tierShort);
  const p2 = facts.plugins['ex_longsword'];
  lines.push('    · 专属 ' + p2.name + '：装上后 射程 ' + p2.merged.rangeText + '、冷却 ' +
    p2.merged.cooldown + '、' + p2.merged.costText);
  const r1 = facts.roles['role_bal'];
  lines.push('    · 角色 ' + r1.name + '：五维 ' + r1.statsText + '、' + r1.regenLine + '、减伤 ' + r1.reduceText);
  const s1 = facts.skills['skill_melee'];
  lines.push('    · 技能 ' + s1.name + '：倍率 ' + s1.multiplier + '、冷却 ' + s1.cooldown + '（减 18% 后 ' +
    s1.cd.afterReduction + '）、' + s1.costText + '、弹级 ' + s1.bulletLevel);
  lines.push('    · 基地五段：' + facts.consts.bases.map((b) => b.tierCn + ' ' + b.hp + '/' + b.def).join('、'));
  lines.push('    · 积分：' + facts.consts.rating.text);
  lines.push('    · 概率叠加：闪避 ' + facts.consts.stacking.dodge.combinedText +
    '（带闪避动作 ' + facts.consts.stacking.dodge.withActionText + '）、吸血 ' + facts.consts.stacking.lifesteal.combinedText);
  lines.push('  自校验：与源表逐项一致（' + facts.sources.length + ' 张表已记录 sha1）');
  console.log(lines.join('\n'));
}

module.exports = { buildFacts, assertFacts, writeFacts, render, SRC, OUT, ROOT, num, pct };

if (require.main === module) main();
