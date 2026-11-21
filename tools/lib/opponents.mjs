'use strict';
/* tools/lib/opponents.mjs —— ai-bench 的内置对手集合（全部进程内构造，不读 3000、不读 runtime/ 档案）
 *
 * 两类对手：
 *  ① 三个特殊测试号 tank / walker / dodger
 *     —— 与 server/dev/extras.js **同一构造**（第 20/21/22 号 roster 账号 + 固定程序）：
 *        tank   = 永远 wait，角色 HP ×8（沙包）
 *        walker = 永远 move_right（直线推进）
 *        dodger = 永远 dodge_right（向前闪避，可穿人）
 *     （extras.js 一 require 就执行 main()，故这里按同样规则**重建**，不 require 它。）
 *  ② 真实阵容 starter-*
 *     —— 用 server/data 的 starter 物品拼出来的**合法 loadout**（server/starter.js 的 buildStarter：
 *        role_bal + 3 个技能模板 + 角色/技能插件装配 + 默认 AI 预设），身份哈希决定预设族。
 *        取两个不同预设族的身份 → 至少 2 个"真实阵容"对手。
 *
 * 每个对手都带 warehouse（插件引用要靠它聚合面板，与 /battle、ranked.battleOne 同源）。
 */
import { cjs } from './cjs.mjs';

const roster = cjs('server/dev/roster.js');
const starterMod = cjs('server/starter.js');
const ranked = cjs('server/ranked.js');
const quickmatch = cjs('server/quickmatch.js');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function seq(statements) { return { type: 'seq', statements }; }
function act(name) { return { type: 'action', name }; }
function forever(body) {
  return { type: 'loop', kind: 'while', cond: { type: 'literal', value: true }, body: seq(body) };
}
function programOf(body) {
  return { type: 'program', version: 2, body: seq([forever(body)]) };
}

// 与 server/dev/extras.js 的 EXTRAS 表逐项对应
const EXTRAS = [
  {
    id: 'tank',
    index: 20,
    nickname: 'TANK',
    label: '沙包：永远 wait，角色 HP ×8',
    program: programOf([act('wait')]),
    tune(entry) {
      const boost = (item) => {
        if (!item || !item.stats) return;
        item.stats.hp = Math.round((item.stats.hp || 100) * 8);
      };
      (entry.warehouse.buckets.role || []).forEach(boost);
      boost(entry.loadout.role);
      entry.loadout.role.stats.hp = entry.warehouse.buckets.role[0].stats.hp;
    },
  },
  {
    id: 'walker',
    index: 21,
    nickname: 'WALKER',
    label: '直线推进：永远 move_right，不攻击',
    program: programOf([act('move_right')]),
  },
  {
    id: 'dodger',
    index: 22,
    nickname: 'DODGER',
    label: '向前闪避：永远 dodge_right（可穿人）',
    program: programOf([act('dodge_right')]),
  },
];

// starter 身份的候选池（顺序固定 → 结果确定）
const STARTER_IDENTITIES = [
  { publicId: 'u_ai_bench_l1', playerId: 'pl_ai_bench_l1' },
  { publicId: 'u_ai_bench_l2', playerId: 'pl_ai_bench_l2' },
  { publicId: 'u_ai_bench_l3', playerId: 'pl_ai_bench_l3' },
  { publicId: 'u_ai_bench_l4', playerId: 'pl_ai_bench_l4' },
  { publicId: 'u_ai_bench_l5', playerId: 'pl_ai_bench_l5' },
  { publicId: 'u_ai_bench_l6', playerId: 'pl_ai_bench_l6' },
];

function buildExtras(spec) {
  const entry = roster.buildRosterEntry(spec.index);
  entry.meta.nickname = spec.nickname;
  entry.meta.label = spec.label;
  entry.program = spec.program;
  entry.loadout.ai = clone(spec.program);
  entry.loadout.aiId = `ai_extra_${spec.nickname.toLowerCase()}`;
  if (typeof spec.tune === 'function') spec.tune(entry);
  return {
    id: spec.id,
    label: spec.label,
    source: 'dev/extras',
    nickname: spec.nickname,
    loadout: entry.loadout,
    warehouse: entry.warehouse,
    program: entry.program,
    assembly: quickmatch.assemblyOf(entry.loadout, entry.warehouse),
    meta: {
      role: entry.loadout.role && entry.loadout.role.templateId,
      roleQuality: entry.loadout.role && entry.loadout.role.quality,
      hp: entry.loadout.role && entry.loadout.role.stats && entry.loadout.role.stats.hp,
      skills: (entry.loadout.skills || []).map((s) => s && s.templateId),
    },
  };
}

function buildStarterLineups(count) {
  const out = [];
  const seen = new Set();
  for (const ident of STARTER_IDENTITIES) {
    if (out.length >= count) break;
    const preset = ranked.presetOf(ident);
    if (seen.has(preset)) continue;
    const st = starterMod.buildStarter(ident);
    if (!st || st.ok !== true) continue;
    seen.add(preset);
    out.push({
      id: `starter-${preset}`,
      label: `真实阵容（starter 物品 + 预设 ${preset}）`,
      source: 'starter',
      nickname: `STARTER-${preset.toUpperCase()}`,
      loadout: st.loadout,
      warehouse: st.warehouse,
      program: st.loadout.ai,
      preset,
      assembly: quickmatch.assemblyOf(st.loadout, st.warehouse),
      meta: {
        role: st.loadout.role && st.loadout.role.templateId,
        roleQuality: st.loadout.role && st.loadout.role.quality,
        hp: st.loadout.role && st.loadout.role.stats && st.loadout.role.stats.hp,
        skills: (st.loadout.skills || []).map((s) => s && s.templateId),
        seed: st.seed,
      },
    });
  }
  return out;
}

let cache = null;

/** 全部内置对手（保序：tank, walker, dodger, starter-*） */
export function allOpponents(lineupCount) {
  const n = Number.isInteger(lineupCount) && lineupCount > 0 ? lineupCount : 2;
  if (cache && cache.lineupCount === n) return cache.list;
  const list = EXTRAS.map(buildExtras).concat(buildStarterLineups(n));
  cache = { lineupCount: n, list };
  return list;
}

export function opponentIds() {
  return allOpponents().map((o) => o.id);
}

/**
 * --vs 解析：'all' / 'tank,walker' / 简写数组。未知 id → 抛错并列出可选 id。
 */
export function selectOpponents(vsSpec) {
  const all = allOpponents();
  const raw = String(vsSpec === undefined || vsSpec === null ? '' : vsSpec).trim();
  if (raw === '' || raw.toLowerCase() === 'all') return all;
  const wanted = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const byId = new Map(all.map((o) => [o.id, o]));
  const picked = [];
  const unknown = [];
  for (const id of wanted) {
    const hit = byId.get(id);
    if (hit) picked.push(hit); else unknown.push(id);
  }
  if (unknown.length > 0) {
    throw new Error(`未知对手 ${unknown.join(', ')}；可选：${all.map((o) => o.id).join(' / ')}`);
  }
  return picked;
}

export { EXTRAS, STARTER_IDENTITIES };
