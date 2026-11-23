/* =====================================================================
   scripts/build-codex.cjs —— 生成「技能形态表」与「物品图鉴」数据
   ---------------------------------------------------------------------
   用法：node scripts/build-codex.cjs
   输入（全部来自服务端内容表，不手写数值）：
     server/data/skill-templates.json   4 条基础技能（射程/范围/消耗/冷却/倍率）
     server/data/plugins.json           63 条插件（40 角色 + 7 通用 + 16 专属）
     server/data/role-templates.json    11 个角色模板
     server/data/qualities.json         五档品质（含档位系数区间）
   产出：
     public/wiki/data/skill-forms.js    window.WIKI_SKILL_FORMS（20 个技能形态 + 场景坐标）
     public/wiki/data/codex.js          window.WIKI_CODEX（图鉴条目）+ 百科「物品图鉴」页
                                         角色插件按**家族**合并：40 个版本 → 18 个家族格
                                         （13 个多版本家族 + 5 个单版本），格子上不写点数
     F:/Game/dny/_review/wiki/demos/codex-counts.json   验收用的分类计数

   场景坐标是**按 battle.html buildG 的同一套规则**算出来的（不是拍脑袋摆的）：
     melee       覆盖格 = c1 + range 闭区间；命中格 = 覆盖末格
     straight    光束终点 = c1 + range；命中格 = 终点
     vertical    落点 T = 敌方所在格（impactAim='enemyCell'）；覆盖格 = T + area 闭区间
     displacement startX/landX = 真实起点/落点格心；被挡（不可穿人）就少走一格
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const D = path.join(ROOT, 'server', 'data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(D, f), 'utf8'));

const skillTpl = read('skill-templates.json').skillTemplates;
const plugins = read('plugins.json').plugins;
const roles = read('role-templates.json').roleTemplates;
const qualities = read('qualities.json').qualities;

const FAMILY_CN = { melee: '近战', straight: '平射', vertical: '定点', displacement: '位移' };
const FAMILY_EN = { melee: 'MELEE', straight: 'STRAIGHT', vertical: 'VERTICAL', displacement: 'DISPLACE' };
const TYPE_OF_BASE = { skill_melee: 'melee', skill_straight: 'straight', skill_vertical: 'vertical', skill_displace: 'displacement' };

/* ------------------------------------------------------------------ 场景 */
const C1 = 6;                                  /* 施法者所在格（演示统一，与战斗屏中场对位） */
const SCREEN = (cell) => Math.round((32 + 64 * cell) * 0.9375);   /* cell 格心 → 屏幕 px（X() 同式） */
const rng = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; };

/* 每个形态的舞台摆位：谁在哪一格、打哪、落到哪 */
function sceneOf(id, fam, v) {
  const sc = { c1: C1, enemy: C1 + 2, land: C1, dir: 1, moved: false, hitCells: [] };
  if (fam === 'melee') {
    const hi = Math.max(0, Array.isArray(v.range) ? v.range[1] : v.range);
    sc.enemy = Math.min(15, C1 + Math.max(1, hi));
    sc.hitCells = [sc.enemy];
    /* 旋风斩这类 [-1,1]：身后那一格也在覆盖里 → 追加一个背向命中点 */
    if (Array.isArray(v.range) && v.range[0] < 0) sc.hitCells.unshift(C1 + v.range[0]);
  } else if (fam === 'straight') {
    const n = typeof v.range === 'number' ? v.range : 5;
    sc.enemy = Math.min(15, C1 + n);
    sc.hitCells = [sc.enemy];
  } else if (fam === 'vertical') {
    sc.enemy = C1 + 2;                        /* 落点恒为敌方所在格（impactAim='enemyCell'） */
    sc.hitCells = [sc.enemy];
  } else {
    const dist = Math.abs(v.distance || 1);
    const back = v.moveDir === 'backward';
    const dir = back ? -1 : 1;
    /* 敌方站位：不可穿人的前冲会被它挡住（少走一格）；其余形态让它站在路径前方 */
    if (back) {
      sc.enemy = Math.min(15, C1 + 2);
      sc.land = C1 - dist;
    } else if (v.passThroughEnemy) {
      sc.enemy = C1 + Math.min(dist - 1, 1) + 1;   /* 突刺：从敌人身上穿过去 */
      sc.land = C1 + dist;
    } else if (v.dealDamage) {
      sc.enemy = C1 + 2;                            /* 盾突：被敌人挡住 → 只推进到前一格 */
      sc.land = C1 + 1;
    } else {
      sc.enemy = Math.min(15, C1 + dist + 2);
      sc.land = C1 + dist;
    }
    sc.dir = dir;
    sc.moved = sc.land !== C1;
    if (v.dealDamage) sc.hitCells = [sc.enemy];
  }
  sc.cells = fam === 'vertical'
    ? (() => {
        const a0 = Math.round(v.area ? v.area[0] : 0), a1 = Math.round(v.area ? v.area[1] : 0);
        return rng(sc.enemy + a0, sc.enemy + a1);
      })()
    : fam === 'displacement'
      ? rng(Math.min(C1, sc.land), Math.max(C1, sc.land))
      : fam === 'melee'
        ? rng(C1 + (Array.isArray(v.range) ? v.range[0] : 0), C1 + (Array.isArray(v.range) ? v.range[1] : v.range))
        : rng(C1 + 1, sc.enemy);
  sc.startX = SCREEN(C1);
  sc.landX = SCREEN(sc.land);
  sc.enemyX = SCREEN(sc.enemy);
  sc.mvPx = Math.abs(sc.landX - sc.startX);
  return sc;
}

/* ------------------------------------------------------------- 数值合并 */
function merged(base, ov) {
  const v = {
    range: base.range, area: base.area || [0, 0], distance: base.distance,
    bulletCount: base.bulletCount || 1, bulletLevel: base.bulletLevel,
    multiplier: base.baseMultiplier, cooldown: base.cooldown, cost: base.baseCost,
    falloff: base.falloff, passThroughEnemy: !!base.passThroughEnemy,
    dealDamage: !!base.dealDamage, fullDodgeDuring: !!base.fullDodgeDuring,
    moveDir: 'forward', specials: null, hitEffects: null, castEffects: null
  };
  if (ov) {
    Object.keys(ov).forEach((k) => {
      if (k === 'cost') v.cost = ov.cost;
      else if (k === 'cooldown') v.cooldown = ov.cooldown;
      else if (k === 'multiplier') v.multiplier = ov.multiplier;
      else v[k] = ov[k];
    });
  }
  return v;
}

/* ------------------------------------------------------- 特效 → 人话 */
function effectLines(v) {
  const out = [];
  (v.specials ? [v.specials] : []).forEach((s) => {
    if (typeof s.critChance === 'number') out.push('暴击率 +' + Math.round(s.critChance * 100) + '%');
    if (typeof s.critMul === 'number') out.push('暴击倍率 +' + s.critMul.toFixed(2));
  });
  (v.hitEffects || []).forEach((e) => {
    if (e.kind === 'control') {
      const n = e.remaining || 1;
      const d = (e.params && typeof e.params.v === 'number') ? e.params.v : e.displacement;
      out.push(d ? ('击退 ' + d + ' 格（' + n + ' 帧）') : ('眩晕 ' + n + ' 帧'));
    } else if (e.kind === 'continuous') {
      const n = e.remaining || 1;
      if (e.stat === 'hp') out.push('持续伤害 ' + Math.round((e.params ? e.params.v : 0) * 100) + '% 攻击力 × ' + n + ' 帧');
      else if (e.stat === 'def') out.push('目标防御 ' + e.delta + ' × ' + n + ' 帧');
      else out.push(e.stat + ' ' + e.delta + ' × ' + n + ' 帧');
    }
  });
  (v.castEffects || []).forEach((e) => {
    if (e.kind === 'continuous') out.push('自身' + (e.stat === 'atk' ? '攻击 +' : e.stat === 'def' ? '防御 +' : e.stat + ' ') + e.delta + ' × ' + (e.remaining || 1) + ' 帧');
  });
  return out;
}

/* ------------------------------------------------------- 元数据（中文） */
function metaOf(fam, v) {
  const m = [];
  if (fam === 'melee') m.push(['射程', (Array.isArray(v.range) ? v.range[0] + ' – ' + v.range[1] : '0 – ' + v.range) + ' 格']);
  else if (fam === 'straight') m.push(['射程', v.range + ' 格']);
  else if (fam === 'vertical') {
    m.push(['射程', v.range + ' 格']);
    m.push(['范围', ((v.area[1] - v.area[0]) + 1) + ' 格']);
  } else {
    m.push(['位移', (v.moveDir === 'backward' ? '背向 ' : '') + Math.abs(v.distance) + ' 格']);
    m.push(['穿人', v.passThroughEnemy ? '可' : '不可']);
  }
  if (fam === 'straight') m.push(['弹幕', '等级 ' + v.bulletLevel + ' · ' + v.bulletCount + ' 发']);
  else if (fam !== 'displacement') m.push(['等级', '弹幕 ' + v.bulletLevel]);
  const cost = v.cost || {};
  const parts = [];
  if (cost.hp) parts.push('HP ' + cost.hp);
  if (cost.mp) parts.push('MP ' + cost.mp);
  if (cost.sp) parts.push('SP ' + cost.sp);
  m.push(['消耗', parts.length ? parts.join(' · ') : '无']);
  m.push(['冷却', v.cooldown + ' 帧']);
  m.push(['倍率', v.multiplier ? '×' + Number(v.multiplier).toFixed(2) : '无']);
  if (fam === 'vertical') m.push(['衰减', v.falloff ? String(v.falloff) : '无']);
  const fx = effectLines(v);
  if (fx.length) m.push(['命中效果', fx.join(' / ')]);
  return m;
}

/* ------------------------------------------------------------- 形态表 */
const forms = [];
skillTpl.forEach((t) => {
  const fam = TYPE_OF_BASE[t.id];
  const v = merged(t, null);
  const sc = sceneOf(t.id, fam, v);
  forms.push({
    id: t.id, cn: t.name, en: FAMILY_EN[fam], family: fam, familyCn: FAMILY_CN[fam],
    art: t.animKey, base: t.id, from: 'base', plugin: null,
    values: v, meta: metaOf(fam, v), scene: sc
  });
});
plugins.filter((p) => p.slot === 'exclusive').forEach((p) => {
  const baseId = 'skill_' + ({ melee: 'melee', straight: 'straight', vertical: 'vertical', displacement: 'displace' })[p.forTypes[0]];
  const tpl = skillTpl.find((t) => t.id === baseId);
  const fam = TYPE_OF_BASE[baseId];
  const ov = p.exclusive.overrides || {};
  const v = merged(tpl, ov);
  if (p.exclusive.specials) v.specials = p.exclusive.specials;
  if (p.exclusive.hitEffects) v.hitEffects = p.exclusive.hitEffects;
  if (p.exclusive.castEffects) v.castEffects = p.exclusive.castEffects;
  const sc = sceneOf(p.id, fam, v);
  forms.push({
    id: p.id, cn: p.name, en: p.animKey.toUpperCase(), family: fam, familyCn: FAMILY_CN[fam],
    art: p.animKey, base: baseId, from: 'ex',
    plugin: { id: p.id, name: p.name, category: p.category, desc: p.desc },
    values: v, meta: metaOf(fam, v), scene: sc
  });
});

/* ------------------------------------------------------------- 图鉴条目 */
const QNAME = qualities.reduce((a, q) => { a[q.id] = q.name; a['_' + q.id] = q; return a; }, {});
const QUALITY_OF_POINTS = { 1: 'common', 2: 'rare', 3: 'epic' };   /* 只用于"图鉴图标配色"，不是掉落品质 */

/* ------------------------------------------------ 插件家族（2026-11-22）
   用户口径：同类型不同点数 = 同一件物品；点数不写进名字，进详情看版本表。
   家族键 = 去掉 _cN 的基名（数据表若已给 family 字段则优先用它）：
     rp_atk_pct_c1 / rp_atk_pct / rp_atk_pct_c3 → rp_atk_pct
   家族显示名 = 名字去掉「（N 点）/ · N 点」后缀：
     「攻击提升·百分比（1 点）」→「攻击提升·百分比」                            */
const POINTS_SUFFIX = /\s*[（(]\s*\d+\s*点\s*[）)]\s*$|\s*·\s*\d+\s*点\s*$/;
const familyKeyOf = (p) => p.family || String(p.id).replace(/_c\d+$/, '');
const familyNameOf = (p) => (String(p.name || '').replace(POINTS_SUFFIX, '').trim() || String(p.category || ''));

/* 一个版本 → 详情里的一行（点数 · 词条效果 + 档位） */
const SLOT_CN = {
  atk: '攻击槽', hp: '生命槽', def: '防御槽', sp: '体力槽', mp: '法力槽',
  special: '特殊槽', general: '通用槽', exclusive: '专属槽'
};
function versionOf(p) {
  const q = QUALITY_OF_POINTS[p.pointCost] || 'common';
  const eff = (p.affixes || []).map((a) => a.desc).filter(Boolean).join(' / ');
  const tiers = (p.tiers && p.tiers.length) ? p.tiers : [1, 2, 3];
  const v0 = (p.affixes && p.affixes[0] && p.affixes[0].params) ? Number(p.affixes[0].params.v) : NaN;
  return {
    id: p.id,
    points: p.pointCost === undefined ? null : p.pointCost,
    pointsText: p.pointCost === undefined ? '—' : (p.pointCost + ' 点'),
    effect: eff || (p.pointCost + ' 点版'),
    value: isNaN(v0) ? null : Math.abs(v0),          /* 同点数时按它排序：数值高的排前面 */
    quality: q, qualityCn: QNAME[q] || q,
    tiersText: tiers.join(' / '),
    line: '点数 ' + (p.pointCost === undefined ? '—' : p.pointCost) + ' · ' + (eff || '—'),
    note: p.desc || '',
    slotCn: SLOT_CN[p.slot] || p.slot,
    icon: {
      kind: p.kind, slot: p.slot, category: p.category, quality: q, name: p.name,
      affixes: p.affixes, pointCost: p.pointCost, pointCount: p.pointCost
    }
  };
}

/* 「适合」那句话：纯数据推出来（不手写点数，改表就跟着变） */
function pickLine(vers) {
  const pts = vers.map((v) => v.points);
  const uniq = pts.filter((v, i) => pts.indexOf(v) === i).sort((a, b) => a - b);
  const cheapest = vers[0];                              /* 版本已按 点数升序 / 同点数数值降序 排好 */
  const best = vers.slice().sort((a, b) =>
    ((b.value === null ? -1 : b.value) - (a.value === null ? -1 : a.value)) || (a.points - b.points))[0];
  if (vers.length <= 1) return '';
  const dup = uniq.filter((u) => pts.filter((x) => x === u).length > 1);
  if (uniq.length === 1) {
    return '适合：' + vers.length + ' 版都是 ' + uniq[0] + ' 点，同点数不用取舍，直接拿数值最高的那版（' + best.effect + '）。';
  }
  let s = '适合：点数预算紧就选 ' + cheapest.points + ' 点版（' + cheapest.effect + '），' +
    '吃满就选 ' + best.points + ' 点版（' + best.effect + '）';
  s += (!dup.length && vers.length > 2) ? '，中间那档是折中。' : '。';
  if (dup.length) s += ' 注意 ' + dup.join(' / ') + ' 点这档有不止一个版本：同点数取排在前面（数值更高）的那版。';
  return s;
}

/* 40 个角色插件 → 18 个家族格（13 个多版本 + 5 个单版本） */
function rolePluginFamilyEntries() {
  const order = [];
  const map = {};
  plugins.filter((p) => p.kind === 'rolePlugin').forEach((p) => {
    const k = familyKeyOf(p);
    if (!map[k]) { map[k] = []; order.push(k); }
    map[k].push(p);
  });
  return order.map((k) => {
    const vers = map[k].map(versionOf).sort((a, b) =>
      (a.points - b.points) ||
      ((b.value === null ? -1 : b.value) - (a.value === null ? -1 : a.value)) ||
      (String(a.id) < String(b.id) ? -1 : 1));
    const rep = vers[0];                                  /* 代表图标 = 最低点数那版 */
    const repP = map[k].find((p) => p.id === rep.id);
    const pts = vers.map((v) => v.points);
    const uniq = pts.filter((v, i) => pts.indexOf(v) === i).sort((a, b) => a - b);
    return {
      id: k,
      cat: 'rolePlugin',
      kind: 'rolePlugin',
      name: familyNameOf(repP),
      sub: repP.category || '',
      quality: rep.quality, qualityCn: rep.qualityCn,
      points: rep.points,
      pointsText: uniq.length > 1 ? (uniq.join(' / ') + ' 点') : rep.pointsText,
      tiers: [], tiersText: rep.tiersText,
      lines: vers.length === 1 && rep.note ? ['说明：' + rep.note] : [],
      kv: [['槽位', rep.slotCn], ['版本', vers.length + ' 个']],
      icon: rep.icon,
      family: true,
      members: vers.length,
      pick: pickLine(vers),
      versions: vers,
      skillId: null
    };
  });
}

function roleEntries() {
  return roles.map((r) => {
    const qr = qualities.find((q) => q.id === r.unlockTier);
    return {
      id: r.id, cat: 'role', kind: 'role', name: r.name,
      sub: r.type === 'balanced' ? '均衡型' : r.type === 'specialized' ? '特化型' : '专家型',
      quality: r.unlockTier, qualityCn: QNAME[r.unlockTier] || r.unlockTier,
      points: null,
      pointsText: '—',
      tiers: [], tiersText: '—',
      lines: ['回复 MP ' + r.regen.mp + ' / SP ' + r.regen.sp + ' 每帧'],
      kv: [['HP', r.baseStats.hp], ['ATK', r.baseStats.atk], ['DEF', r.baseStats.def], ['SP', r.baseStats.sp], ['MP', r.baseStats.mp]],
      icon: { kind: 'role', templateId: r.id, name: r.name, quality: r.unlockTier },
      skillId: null
    };
  });
}

function pluginEntry(p) {
  const isEx = p.slot === 'exclusive';
  const cat = p.kind === 'rolePlugin' ? 'rolePlugin' : (isEx ? 'skillEx' : 'skillGen');
  const q = p.kind === 'rolePlugin' ? (QUALITY_OF_POINTS[p.pointCost] || 'common') : (isEx ? 'legendary' : 'rare');
  const tiers = (p.tiers && p.tiers.length) ? p.tiers : (isEx ? [] : [1, 2, 3]);
  const lines = [];
  if (isEx) {
    /* 专属：真值一律从 overrides / hitEffects / castEffects 读（表里的 desc 是旧文案，只作说明） */
    const ov = p.exclusive.overrides || {};
    const baseId = 'skill_' + ({ melee: 'melee', straight: 'straight', vertical: 'vertical', displacement: 'displace' })[p.forTypes[0]];
    const v = merged(skillTpl.find((t) => t.id === baseId), ov);
    if (p.exclusive.specials) v.specials = p.exclusive.specials;
    if (p.exclusive.hitEffects) v.hitEffects = p.exclusive.hitEffects;
    if (p.exclusive.castEffects) v.castEffects = p.exclusive.castEffects;
    lines.push('归属：' + (FAMILY_CN[p.forTypes[0]] || '') + '技能（' + baseBaseName(baseId) + '）');
    lines.push('真实数值：' + metaOf(TYPE_OF_BASE[baseId], v).map((m) => m[0] + ' ' + m[1]).join(' · '));
    const fx = effectLines(v);
    if (fx.length) lines.push('命中/施放效果：' + fx.join(' / '));
  } else {
    (p.affixes || []).forEach((a) => { if (a.desc) lines.push('词条 · ' + a.desc); });
    if (p.desc) lines.push('说明：' + p.desc);
  }
  const dedup = [];
  lines.forEach((l) => { if (l && dedup.indexOf(l) < 0) dedup.push(l); });
  return {
    id: p.id, cat, kind: p.kind, name: p.name, sub: p.category,
    quality: q, qualityCn: QNAME[q] || q,
    points: p.pointCost === undefined ? null : p.pointCost,
    pointsText: p.pointCost === undefined ? '—' : p.pointCost + ' 点',
    tiers, tiersText: isEx ? '不浮动' : tiers.join(' / '),
    lines: dedup, kv: [['槽位', p.slot === 'exclusive' ? '专属' : p.slot]],
    icon: {
      kind: p.kind, slot: p.slot, category: p.category, quality: q, name: p.name,
      affixes: p.affixes, pointCost: p.pointCost, pointCount: p.pointCost
    },
    skillId: isEx ? p.id : null
  };
}

function baseBaseName(id) { const t = skillTpl.find((x) => x.id === id); return t ? t.name : id; }

const rolePluginEntries = rolePluginFamilyEntries();
const entries = [].concat(
  roleEntries(),
  rolePluginEntries,
  plugins.filter((p) => p.kind !== 'rolePlugin').map(pluginEntry)
);
const rolePluginMembers = plugins.filter((p) => p.kind === 'rolePlugin').length;
const counts = {
  all: entries.length,
  role: entries.filter((e) => e.cat === 'role').length,
  rolePlugin: rolePluginEntries.length,
  rolePluginMembers,
  rolePluginFamilies: rolePluginEntries.filter((e) => e.members > 1).length,
  skillGen: entries.filter((e) => e.cat === 'skillGen').length,
  skillEx: entries.filter((e) => e.cat === 'skillEx').length,
  forms: forms.length
};
counts.sum = counts.role + counts.rolePlugin + counts.skillGen + counts.skillEx;

/* --------------------------------------------------------------- 写出 */
const HEAD = '/* 自动生成：node scripts/build-codex.cjs（来源 server/data/*.json，勿手改） */\n';

const sf = HEAD + 'window.WIKI_SKILL_FORMS = ' + JSON.stringify(forms, null, 1) + ';\n';
fs.writeFileSync(path.join(ROOT, 'public', 'wiki', 'data', 'skill-forms.js'), sf, 'utf8');

/* ------------------------------------------------- 技能演示页的 16 块 */
const FORM_GROUPS = [
  ['近战 4', [
    ['ex_longsword', '双刀 · 刃带拉到 3 格 + 两道交叉斜斩'],
    ['ex_dagger', '匕首 · 只 1 格 + 两道极短快刺'],
    ['ex_whirl', '旋风斩 · 360° 双环，前后各一格'],
    ['ex_hammer', '重锤 · 天降锤 + 方框冲击波 + 眩晕星环']
  ]],
  ['平射 4', [
    ['ex_pierce', '穿甲 · 紫钻头贯穿 + 甲片碎开'],
    ['ex_rapid', '连射 · 三发错峰弹链'],
    ['ex_scatter', '霰弹 · 5 发扇形 + 击退'],
    ['ex_snipe', '狙击 · 长蓄 + 8 格白线 + 落点爆点']
  ]],
  ['定点 4', [
    ['ex_rain', '箭雨 · 5 格宽箭幕，逐支落下'],
    ['ex_vine', '藤蔓 · 从落点长出来缠住'],
    ['ex_fireball', '火球 · 抛物线飞行 + 灼烧火柱'],
    ['ex_curse', '诅咒 · 紫符环 + DEF−4']
  ]],
  ['位移 4', [
    ['ex_bash', '盾突 · 举盾冲撞 + 方框冲击波'],
    ['ex_blink', '瞬移 · 像素散开重组，无残影'],
    ['ex_thrust', '突刺 · 细针穿刺 + CRIT'],
    ['ex_retreat', '后撤 · 背向位移 + 落点符文光环']
  ]]
];
const FORM_LINES = [];
FORM_GROUPS.forEach(([title, items]) => {
  FORM_LINES.push("        '<h3>" + title + "</h3>' +");
  items.forEach(([id, cap]) => {
    FORM_LINES.push("        '<div data-demo=\"skill\" data-id=\"" + id + "\" data-title=\"" + cap + "\"></div>' +");
  });
});
FORM_LINES[FORM_LINES.length - 1] = FORM_LINES[FORM_LINES.length - 1].replace(/ \+$/, '');
const FORM_BLOCKS = FORM_LINES.join('\n');

const CODE = HEAD +
  'window.WIKI_CODEX = ' + JSON.stringify({
    version: 1,
    counts,
    qualities: qualities.map((q) => ({ id: q.id, name: q.name, color: q.color, tiers: q.tiers })),
    cats: [
      { id: 'role', title: '角色', en: 'ROLE' },
      { id: 'rolePlugin', title: '角色插件', en: 'ROLE PLUGIN' },
      { id: 'skillGen', title: '技能通用', en: 'SKILL · GENERAL' },
      { id: 'skillEx', title: '专属技能', en: 'SKILL · EXCLUSIVE' }
    ],
    entries
  }, null, 1) + ';\n' +
  `(function () {
  window.WIKI_SECTIONS = window.WIKI_SECTIONS || [];

  /* ---------------------------------------------------------------- 图鉴页 */
  window.WIKI_SECTIONS.push({
    id: 'codex',
    title: '图鉴',
    en: 'CODEX',
    entries: [{
      id: 'codex-item',
      title: '物品图鉴',
      en: 'ITEM CODEX',
      body:
        '<p><b>${counts.role} 个角色 + ${counts.rolePlugin} 个角色插件家族 + ' +
        '${counts.skillGen} 个技能通用 + ${counts.skillEx} 个专属技能</b>的一页图鉴：' +
        '左边是分类图标网格，点任意一格在右边看详情；点开<b>专属技能插件</b>时，详情里会直接插入' +
        '它把技能改成什么样的<b>实机演示</b>。</p>' +
        '<p><b>同类型不同点数算同一件物品</b>：角色插件按<b>家族</b>占一格（${rolePluginMembers} 个版本合并成 ' +
        '${counts.rolePlugin} 格，其中 ${counts.rolePluginFamilies} 个家族有多档），' +
        '格子上只写家族名，点开才看得到这一家的<b>版本表</b>——点数、词条数值、适合怎么选都在里面。</p>' +
        '<div data-demo="codex" data-id="codex"></div>'
    }]
  });

  /* ------------------------------------------------- 技能演示（20 个形态） */
  window.WIKI_SECTIONS.push({
    id: 'forms',
    title: '技能形态',
    en: 'SKILL FORMS',
    entries: [{
      id: 'skill-demos',
      title: '技能演示（20 形态）',
      en: 'SKILL DEMOS',
      body:
        '<p>四类技能各一段：近战、平射、定点、' +
        '位移。下面 4 块是默认形态，再往下 16 块是 16 个专属插件把技能改成的样子。</p>' +
        '<h3>默认形态 4</h3>' +
        '<div data-demo="skill" data-id="skill_melee" data-title="近战 · 三格扇刃"></div>' +
        '<div data-demo="skill" data-id="skill_straight" data-title="平射 · 单发光矛"></div>' +
        '<div data-demo="skill" data-id="skill_vertical" data-title="定点 · 天坠贯穿"></div>' +
        '<div data-demo="skill" data-id="skill_displace" data-title="位移 · 三格冲刺"></div>' +
${FORM_BLOCKS}
    }]
  });
})();
`;
fs.writeFileSync(path.join(ROOT, 'public', 'wiki', 'data', 'codex.js'), CODE, 'utf8');

const MANI = 'F:/Game/dny/_review/wiki/demos/codex-counts.json';
fs.mkdirSync(path.dirname(MANI), { recursive: true });
fs.writeFileSync(MANI, JSON.stringify({
  counts,
  families: rolePluginEntries.map((e) => ({
    id: e.id, name: e.name, members: e.members,
    versions: e.versions.map((v) => ({ id: v.id, points: v.points, effect: v.effect }))
  })),
  forms: forms.map((f) => ({ id: f.id, family: f.family, art: f.art, scene: f.scene }))
}, null, 1), 'utf8');

console.log('forms', forms.length, 'entries', entries.length, JSON.stringify(counts));
