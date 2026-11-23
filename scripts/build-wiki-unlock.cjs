/* =====================================================================
   scripts/build-wiki-unlock.cjs —— 百科「段位门控表」生成器
   ---------------------------------------------------------------------
   用户口径（2026-11-22）：
     百科也按段位门控：当前段位未解锁的内容先隐藏，升段后自动出现。

   输入（**只读**，绝不写 server/）：
     server/data/plugins.json          63 个插件（每个带 unlockTier）
     server/data/role-templates.json   11 个角色模板（unlockTier）
     server/data/skill-templates.json  4 个技能模板（unlockTier）
     server/data/ai-nodes.json         base 节点 + 全部真实节点（无 unlockTier）
     server/data/unlock.json           段位解锁表（aiNodes 按段位给出，前端拿它算节点段位）
     server/data/qualities.json        5 档品质 = 段位序（单一来源，勿在脚本里另写一份）

   输出：
     public/wiki/unlock-map.js         window.WIKI_UNLOCK = { order, items, skills, nodes, sections }
                                      **纯数据、无函数**（前端只读不解析）

   算分口径（重要）：
     ① 段位序 order = qualities.json 的 qualities[].id 顺序（common→mythic）。
     ② 每件「内容」先取它自己的 unlockTier（内容段位）。
     ③ 再看它出现在哪个百科大类，取**大类段位**；最终段位 = max(内容段位, 大类段位)。
        原因：大类本身被门控（整类隐藏）时，类里的词条不该因为自身段位低而漏出来。
     ④ 图鉴/物品两类的数据源都是 `items`（角色 + 插件），所以 items 的下限 = 'rare'；
        技能模板下限 = 'skill' 大类 = 'common'；AI 节点下限 = 'ai' 大类 = 'common'。
     ⑤ AI 节点没有 unlockTier 字段：段位取 unlock.json 里的 unlocks[].aiNodes 首次出现的那一档
        （累计语义：低段位包含高段位，故"首次出现"就是它的开放段位）；base 节点恒 common。

   用法：
     node scripts/build-wiki-unlock.cjs            生成并落盘 + 自校验
     node scripts/build-wiki-unlock.cjs --check    只自校验，不落盘
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'wiki', 'unlock-map.js');
const WIKI_DATA_DIR = path.join(ROOT, 'public', 'wiki', 'data');

const SRC = {
  plugins: 'server/data/plugins.json',
  roles: 'server/data/role-templates.json',
  skills: 'server/data/skill-templates.json',
  nodes: 'server/data/ai-nodes.json',
  unlock: 'server/data/unlock.json',
  qualities: 'server/data/qualities.json',
};

/* 百科大类 → 默认段位（用户 2026-11-22 口径）。
   键 = **运行期**的 canonical 大类 id（public/wiki/wiki-data.js 的 ORDER / ALIAS：
        数据文件里写 items/modes/skills 会被归一到 item/mode/skill）：
     入门 intro / 基础属性 attr / 战斗机制 combat / 技能与弹幕 skill / AI 编辑 ai / 模式与段位 mode  → common
     技能形态 forms / 物品与插件 item / 图鉴 codex / 常见误解与排错 faq                              → rare */
const SECTION_TIER_DEFAULT = {
  intro: 'common',
  attr: 'common',
  combat: 'common',
  skill: 'common',
  ai: 'common',
  mode: 'common',
  forms: 'rare',
  item: 'rare',
  codex: 'rare',
  faq: 'rare',
};

/* ---------------------------------------------------------------- 工具 */

function readJson(rel) {
  const abs = path.join(ROOT, rel);
  const raw = fs.readFileSync(abs, 'utf8');
  /* 少数表（ai-nodes.json 等）带 UTF-8 BOM：解析前剥掉，sha1 仍按原始字节算 */
  const body = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return { raw, json: JSON.parse(body), sha1: sha1(raw) };
}
function sha1(s) {
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex');
}
function sortObj(o) {
  const out = {};
  Object.keys(o).sort().forEach((k) => { out[k] = o[k]; });
  return out;
}

/* 读百科数据文件 + 聚合器，拿**运行期真实**的大类 id 清单：
   数据文件是纯浏览器脚本（window.WIKI_SECTIONS.push({...})），wiki-data.js 再把
   items/modes/skills 这类复数 id 归一到 item/mode/skill 并排序 —— 前端认的是归一后的 id，
   所以这里也在沙箱里跑一遍，用 window.WIKI.sections[].id 校验 SECTION_TIER_DEFAULT 没漏项/没死键 */
function wikiSectionIds() {
  if (!fs.existsSync(WIKI_DATA_DIR)) return [];
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  const files = fs.readdirSync(WIKI_DATA_DIR).filter((f) => f.endsWith('.js')).sort();
  for (const f of files) {
    try {
      vm.runInContext(fs.readFileSync(path.join(WIKI_DATA_DIR, f), 'utf8'), ctx, { filename: f });
    } catch (err) {
      /* 单个数据文件跑不起来（例如依赖画布/图标的脚本）不影响大类清单：跳过 */
    }
  }
  const agg = path.join(ROOT, 'public', 'wiki', 'wiki-data.js');
  if (fs.existsSync(agg)) vm.runInContext(fs.readFileSync(agg, 'utf8'), ctx, { filename: 'wiki-data.js' });
  const secs = (sandbox.WIKI && Array.isArray(sandbox.WIKI.sections)) ? sandbox.WIKI.sections
    : (Array.isArray(sandbox.WIKI_SECTIONS) ? sandbox.WIKI_SECTIONS : []);
  return secs.map((s) => s && s.id).filter((x) => typeof x === 'string');
}

/* ------------------------------------------------------------ 生成映射 */

function buildUnlockMap() {
  const src = {};
  for (const key of Object.keys(SRC)) src[key] = readJson(SRC[key]);

  /* ① 段位序 = 品质表顺序 */
  const order = (src.qualities.json.qualities || []).map((q) => q.id).filter(Boolean);
  if (order.length !== 5 || order[0] !== 'common' || order[order.length - 1] !== 'mythic') {
    throw new Error('qualities.json 的段位序异常：' + JSON.stringify(order));
  }
  const idx = new Map(order.map((t, i) => [t, i]));
  const tierOf = (t, fallback) => (typeof t === 'string' && idx.has(t) ? t : fallback);
  const higher = (a, b) => (idx.get(b) > idx.get(a) ? b : a);

  /* ② 大类段位 */
  const sections = {};
  for (const id of Object.keys(SECTION_TIER_DEFAULT)) {
    sections[id] = tierOf(SECTION_TIER_DEFAULT[id], 'common');
  }
  const dataSecIds = wikiSectionIds();
  const missing = dataSecIds.filter((id) => !(id in sections));
  if (missing.length) throw new Error('sections 缺大类段位：' + missing.join(', '));

  /* ③ 物品：插件 63 + 角色 11（都出现在「物品与插件」与「图鉴」两类下） */
  const secOf = (id) => (typeof sections[id] === 'string' ? sections[id] : 'common');
  const itemFloor = higher(secOf('item'), secOf('codex')); /* 两类的较高者（当前都是 rare） */
  const items = {};
  for (const p of src.plugins.json.plugins || []) {
    items[p.id] = higher(tierOf(p.unlockTier, 'common'), itemFloor);
  }
  for (const r of src.roles.json.roleTemplates || []) {
    items[r.id] = higher(tierOf(r.unlockTier, 'common'), itemFloor);
  }

  /* ④ 技能模板：只出现在「技能与弹幕」大类下 */
  const skillFloor = sections.skill || 'common';
  const skills = {};
  for (const s of src.skills.json.skillTemplates || []) {
    skills[s.id] = higher(tierOf(s.unlockTier, 'common'), skillFloor);
  }

  /* ⑤ AI 积木：unlock.json 的 unlocks[].aiNodes（首次出现即开放段位）+ base 节点
       注意 unlocks[].aiNodes 里混着「动作名」（move/defend/wait…）与「权限名」（while/arith_ext…），
       它们都不是节点类型：经 unlock.json 的 nodePermissions 展开成真实节点类型后再入表
       （与 server/core/unlock.js 的 grantsOf 同口径），映射不出来的（动作名/未实现权限）跳过。 */
  const nodeFloor = sections.ai || 'common';
  const realNodes = new Set(src.nodes.json.nodes || []);
  const perms = src.unlock.json.nodePermissions || {};
  const nodeOfPerm = (perm) => {
    const decl = perms[perm];
    if (decl && decl.implemented === false) return [];
    if (decl && Array.isArray(decl.grants)) return decl.grants;
    return realNodes.has(perm) ? [perm] : [];
  };
  const nodes = {};
  for (const b of src.nodes.json.base || []) nodes[b] = higher('common', nodeFloor);
  for (const u of src.unlock.json.unlocks || []) {
    const tier = tierOf(u && u.tier, 'common');
    for (const perm of (u && u.aiNodes) || []) {
      for (const n of nodeOfPerm(perm)) {
        if (!(n in nodes)) nodes[n] = higher(tier, nodeFloor);
      }
    }
  }
  for (const n of src.nodes.json.nodes || []) {
    if (!(n in nodes)) nodes[n] = higher('common', nodeFloor);
  }

  const counts = {
    items: Object.keys(items).length,
    plugins: (src.plugins.json.plugins || []).length,
    roles: (src.roles.json.roleTemplates || []).length,
    skills: Object.keys(skills).length,
    nodes: Object.keys(nodes).length,
    sections: Object.keys(sections).length,
    byTier: {},
  };
  for (const t of order) counts.byTier[t] = 0;
  for (const id of Object.keys(items)) counts.byTier[items[id]] += 1;

  return {
    map: {
      generatedAt: new Date().toISOString(),
      _note: '自动生成，勿手改。段位 = max(内容 unlockTier, 所属大类段位)；百科按它隐藏未解锁内容。',
      order,
      items: sortObj(items),
      skills: sortObj(skills),
      nodes: sortObj(nodes),
      sections: sortObj(sections),
      counts,
    },
    sources: Object.keys(SRC).map((k) => ({ file: SRC[k], sha1: src[k].sha1 })),
    order,
  };
}

/* -------------------------------------------------------------- 落盘 */

function render(map, sources) {
  const head = [
    '/* 自动生成：node scripts/build-wiki-unlock.cjs（来源 server/data/*.json，勿手改） */',
    '/*',
    ' * 百科段位门控表：window.WIKI_UNLOCK = { order, items, skills, nodes, sections }',
    ' *   order    段位序（= qualities.json 品质表顺序）',
    ' *   items    74 件物品（插件 63 + 角色 11）→ 段位 = max(自身 unlockTier, 物品/图鉴大类段位)',
    ' *   skills   技能模板 → 段位 = max(自身 unlockTier, 技能大类段位)',
    ' *   nodes    AI 积木（16 块节点类型；base 节点恒可用是其中子集）→ 段位 = unlock.json 里首次出现的那一档',
    ' *            （unlocks[].aiNodes 混着动作名/权限名，这里经 nodePermissions 展开成节点类型再入表）',
    ' *   sections 百科大类默认段位（入门/基础属性/战斗机制/技能与弹幕/AI 编辑/模式与段位 = common；',
    ' *            技能形态/物品与插件/图鉴/常见误解与排错 = rare）',
    ' * 前端用法（public/ui/wiki.js）：词条段位 > 当前段位 → 不出现在目录/搜索/图鉴里。',
    ' * 字段口径变更时改本脚本重跑，勿手改本文件。',
    ' */',
  ];
  const body = 'window.WIKI_UNLOCK = ' + JSON.stringify(map, null, 1) + ';\n';
  return head.join('\n') + '\n' + body;
}

function writeOut(text) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text, 'utf8');
  return { file: OUT, bytes: Buffer.byteLength(text, 'utf8') };
}

/* -------------------------------------------------------------- 自校验 */

function assertMap(map, where) {
  const order = map.order;
  const idx = new Map(order.map((t, i) => [t, i]));
  const bad = (cond, msg) => { if (!cond) throw new Error('[' + where + '] ' + msg); };

  bad(order.length === 5, '段位序应为 5 档：' + order.join('/'));
  bad(Object.keys(map.items).length === 74, 'items 应为 74 件（插件 63 + 角色 11），实际 ' + Object.keys(map.items).length);
  bad(Object.keys(map.nodes).length >= 16, 'nodes 至少 16 块积木，实际 ' + Object.keys(map.nodes).length);

  for (const [name, tbl] of [['items', map.items], ['skills', map.skills], ['nodes', map.nodes], ['sections', map.sections]]) {
    for (const id of Object.keys(tbl)) bad(idx.has(tbl[id]), name + '.' + id + ' 段位非法：' + tbl[id]);
  }
  /* 未提到的高段位内容必须真的存在（否则门控就是空转） */
  const tiers = new Set(Object.values(map.items));
  bad(tiers.has('rare') || tiers.has('epic') || tiers.has('legendary') || tiers.has('mythic'),
    'items 里没有任何高段位内容，门控无意义');
  bad(Object.keys(map.sections).length === 10, 'sections 应为 10 个大类，实际 ' + Object.keys(map.sections).length);
}

/* ---------------------------------------------------------------- main */

function main() {
  const checkOnly = process.argv.indexOf('--check') >= 0;
  const built = buildUnlockMap();
  assertMap(built.map, 'build');
  const text = render(built.map, built.sources);

  if (!checkOnly) {
    const res = writeOut(text);
    console.log('✔ 段位门控表已生成：' + path.relative(ROOT, res.file) + '（' + (res.bytes / 1024).toFixed(1) + ' KB）');
  } else {
    console.log('✔ 段位门控表自校验通过（未落盘）');
  }
  const c = built.map.counts;
  console.log('  计数：物品 ' + c.items + '（插件 ' + c.plugins + ' + 角色 ' + c.roles + '）/ 技能 ' + c.skills +
    ' / 积木 ' + c.nodes + ' / 大类 ' + c.sections);
  console.log('  物品段位分布：' + Object.keys(c.byTier).map((t) => t + ' ' + c.byTier[t]).join(' · '));
  console.log('  大类段位：' + Object.keys(built.map.sections).map((k) => k + '=' + built.map.sections[k]).join(' '));
}

module.exports = { buildUnlockMap, assertMap, render, writeOut, SRC, OUT, ROOT, SECTION_TIER_DEFAULT };

if (require.main === module) main();
