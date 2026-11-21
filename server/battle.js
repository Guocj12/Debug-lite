'use strict';
/* server/battle.js —— 双方 loadout 对战编排与回放（P4 B22；契约 docs/interfaces.md §2 POST /api/v1/battle + GET /api/v1/replay/:id）
 * L6 组合：loadout 校验/构建玩家（面板聚合含 B20 插件词条）→ 引擎（双 AI 驱动器 + 整场事件缓冲）→ 回放帧。
 * 回放注册表为进程内存储（D-123 不落盘）：id = r<seq>；GET ?from=&to= 1-based 含端切分；未知 id → 404。
 * frame 契约（§4.3）：tick + diff{players[], bullets[], bases[], events[], aiTrace[]}——1px、事件带 cid。
 */
const engine = require('./core/engine.js');
const skills = require('./core/skills.js');
const runtime = require('./ai/runtime.js');
const loadout = require('./loadout.js');
const runner = require('./runner.js'); // projectSnapshot（D-107 投影）
const { createLogger } = require('../shared/log.js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STUB_RNG = { float: () => 1, int: () => 0, pick: () => 0 };

/* =====================================================================
   回放存储（2026-11-21 重构：索引 + 按需重算）
   ---------------------------------------------------------------------
   旧实现：`REPLAYS.set(id, {…, frames})` —— 整场帧常驻内存。两个后果：重启全丢、
     780 场 ≈ 上百 MB（帧里还有 aiTrace），5500 场直接不可行。
   新实现分两层：
     · REPLAY_INDEX（权威层）：id → { seed, tier, winner, phase, ticks, players 身份,
       双方 loadout / warehouse 的**驻留引用**（INTERN 去重）+ dupRefs + 命中计数 }
       —— 一场约 200B（loadout 按内容哈希去重，40 套配置只存 40 份）。
     · REPLAYS（帧缓存层，LRU，默认 32 场）：被点开过的场把帧缓存下来；
       未命中就**按索引现场重算**（同一 seed + 同一 loadout → 帧逐字节可复现，
       归档回放 b_ 路径早就依赖这条确定性）。
   好处：批量跑 780/5500 场只付索引的钱；用户点哪场算哪场（单场 ≈ 百毫秒）。
   ---------------------------------------------------------------------
   2026-11-21（晚，用户口径"回放全挂了"）：**索引落盘**，重启不再丢。
     · runtime/replay-index/
         shard-00.jsonl … shard-63.jsonl   索引行（按 id 数字 %64 分片，追加写）
         blobs/<hash>.json                 loadout / 精简仓的内容寻址副本（同内容只存一份）
     · 进程启动时**装载**（不是重建）：旧 id 仍然可取，统计页写死的 id 不会一重启就全废。
     · 一行约 300B（身份用数组 + blob 用 12 位哈希）；blob 内容寻址去重（40 套配置 = 40 份）。
     · prune 同时清内存与磁盘（重写分片 + 删孤儿 blob），默认保留最近 3000 条。
   ===================================================================== */
const REPLAYS = new Map();                 // 帧缓存（LRU）：id → frames[]（保持既有名字：index.js 按它淘汰）
const REPLAY_INDEX = new Map();            // 索引（权威）——启动时从磁盘装载
const PRUNED_IDS = new Set();              // 已清理的 id → 明确 410（不冒充"未知回放"）
const FRAME_CACHE_LIMIT = (() => {
  const v = Number(process.env.DL_REPLAY_FRAME_CACHE);
  return Number.isInteger(v) && v >= 0 ? v : 32;
})();
let replaySeq = 0;

/* ---------------- 索引持久化（runtime/replay-index/） ---------------- */
const INDEX_DIR = process.env.DL_REPLAY_INDEX_DIR
  ? path.resolve(String(process.env.DL_REPLAY_INDEX_DIR))
  : path.join(__dirname, '..', 'runtime', 'replay-index');
const BLOB_DIR = path.join(INDEX_DIR, 'blobs');
const SHARD_COUNT = 64;
const DISK = { loaded: false, loadMs: null, entries: 0, lines: 0, badLines: 0, bytes: 0, blobs: 0, blobBytes: 0, shards: 0, dir: INDEX_DIR };
const BLOB_MEM = new Map();                // hash → 对象
const BLOB_ON_DISK = new Set();            // 已写过盘的 hash
const PENDING = [];                        // 待落盘索引行 [{shard, line}]
const PENDING_BLOB = new Map();            // hash → {kind, obj}
const FLUSH_EVERY = 200;

function ensureDirs() {
  try { fs.mkdirSync(BLOB_DIR, { recursive: true }); } catch (e) { /* 只读盘：退化成纯内存 */ }
}
function blobHashOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  return crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 12);
}
/* blob：内容寻址。同一份 loadout / 精简仓被上千场共享 → 只落一份 */
function putBlob(kind, obj) {
  const h = blobHashOf(obj);
  if (!h) return null;
  if (!BLOB_MEM.has(h)) BLOB_MEM.set(h, obj);
  if (!BLOB_ON_DISK.has(h)) PENDING_BLOB.set(h, { kind, obj });
  return h;
}
function getBlob(h) {
  if (!h) return null;
  if (BLOB_MEM.has(h)) return BLOB_MEM.get(h);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(BLOB_DIR, `${h}.json`), 'utf8'));
    BLOB_MEM.set(h, j && j.v ? j.v : null);
  } catch (e) {
    BLOB_MEM.set(h, null);                 // 缺块 → 重算会返回 replay_recompute_failed
  }
  return BLOB_MEM.get(h);
}
/* 一行 = 一场：短键 + 身份数组 + 12 位 blob 哈希（目标 200~400B） */
function entryToLine(meta) {
  const sideRef = (s) => {
    const lo = putBlob('loadout', s.loadout);
    const wh = putBlob('warehouse', s.warehouse);
    return `${lo || '-'}:${wh || '-'}:${s.dupRefs ? 1 : 0}`;
  };
  const idn = (p) => (p ? [p.name || null, p.publicId || null, p.role || null, p.maxHp === undefined ? null : p.maxHp] : null);
  return JSON.stringify({
    i: meta.id, s: meta.seed, g: meta.tier,
    w: meta.winner === undefined ? null : meta.winner,
    ph: meta.phase === undefined ? null : meta.phase,
    t: meta.ticks,
    a: idn(meta.players && meta.players.p1), b: idn(meta.players && meta.players.p2),
    x: sideRef(meta.p1), y: sideRef(meta.p2),
    ts: meta.indexedAt, h: meta.hits || 0, o: meta.openedAt || 0,
  });
}
function lineToEntry(line) {
  const o = JSON.parse(line);
  if (!o || !o.i) return null;
  const ref = (s) => {
    const parts = String(s || '').split(':');
    return {
      loadout: parts[0] === '-' ? null : getBlob(parts[0]),
      warehouse: parts[1] === '-' ? null : getBlob(parts[1]),
      dupRefs: parts[2] === '1', name: null, publicId: null,
    };
  };
  const p1 = ref(o.x);
  const p2 = ref(o.y);
  const idn = (arr) => (Array.isArray(arr)
    ? { name: arr[0], publicId: arr[1], role: arr[2], roleId: null, skills: null, maxHp: arr[3] }
    : null);
  const players = { p1: idn(o.a), p2: idn(o.b) };
  for (const [p, side] of [[players.p1, p1], [players.p2, p2]]) {
    if (!p || !side.loadout) continue;
    side.name = p.name; side.publicId = p.publicId;
    p.roleId = side.loadout.role ? side.loadout.role.templateId : null;
    p.skills = (side.loadout.skills || []).map((s) => s && s.name).filter(Boolean).slice(0, 3);
  }
  return {
    id: o.i, seed: o.s, tier: o.g, winner: o.w, phase: o.ph, ticks: o.t,
    players, p1, p2, indexedAt: o.ts || 0, hits: o.h || 0, openedAt: o.o || 0,
  };
}
function shardPath(shard) { return path.join(INDEX_DIR, `shard-${String(shard).padStart(2, '0')}.jsonl`); }
function shardOf(id) {
  const m = /^r(\d+)$/.exec(String(id || ''));
  return m ? Number(m[1]) % SHARD_COUNT : 0;
}
function queuePersist(meta) {
  try {
    PENDING.push({ shard: shardOf(meta.id), line: entryToLine(meta) });
    if (PENDING.length >= FLUSH_EVERY) flushIndex();
  } catch (e) { /* 落盘失败不影响对局本身 */ }
}
/* 落盘：先写 blob（内容寻址），再按分片追加索引行。批量结束/进程退出都会调一次。 */
function flushIndex() {
  if (!PENDING.length && !PENDING_BLOB.size) return { lines: 0, blobs: 0 };
  ensureDirs();
  let blobs = 0;
  for (const [h, rec] of PENDING_BLOB) {
    try {
      const p = path.join(BLOB_DIR, `${h}.json`);
      if (!fs.existsSync(p)) { fs.writeFileSync(p, JSON.stringify({ k: rec.kind, v: rec.obj }), 'utf8'); blobs += 1; }
      BLOB_ON_DISK.add(h);
    } catch (e) { /* 单个 blob 失败不影响其它 */ }
  }
  PENDING_BLOB.clear();
  const byShard = new Map();
  for (const item of PENDING) {
    if (!byShard.has(item.shard)) byShard.set(item.shard, []);
    byShard.get(item.shard).push(item.line);
  }
  PENDING.length = 0;
  let lines = 0;
  for (const [shard, arr] of byShard) {
    try { fs.appendFileSync(shardPath(shard), `${arr.join('\n')}\n`, 'utf8'); lines += arr.length; } catch (e) { /* ignore */ }
  }
  return { lines, blobs };
}
/* 启动装载：读所有分片 → 重建索引（同 id 以最后一条为准，重复 append 无害） */
function loadIndexFromDisk() {
  if (DISK.loaded) return DISK;
  DISK.loaded = true;
  const t0 = Date.now();
  try {
    if (fs.existsSync(INDEX_DIR)) {
      const files = fs.readdirSync(INDEX_DIR).filter((f) => /^shard-\d+\.jsonl$/.test(f));
      DISK.shards = files.length;
      let maxSeq = 0;
      for (const f of files) {
        const abs = path.join(INDEX_DIR, f);
        try { DISK.bytes += fs.statSync(abs).size; } catch (e) { /* ignore */ }
        let txt = '';
        try { txt = fs.readFileSync(abs, 'utf8'); } catch (e) { continue; }
        for (const line of txt.split('\n')) {
          if (!line) continue;
          DISK.lines += 1;
          let meta = null;
          try { meta = lineToEntry(line); } catch (e) { DISK.badLines += 1; continue; }
          if (!meta) { DISK.badLines += 1; continue; }
          REPLAY_INDEX.set(meta.id, meta);
          const m = /^r(\d+)$/.exec(meta.id);
          if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
        }
      }
      try {
        const blobs = fs.existsSync(BLOB_DIR) ? fs.readdirSync(BLOB_DIR).filter((f) => f.endsWith('.json')) : [];
        DISK.blobs = blobs.length;
        for (const f of blobs) { try { DISK.blobBytes += fs.statSync(path.join(BLOB_DIR, f)).size; BLOB_ON_DISK.add(f.replace(/\.json$/, '')); } catch (e) { } }
      } catch (e) { /* ignore */ }
      REPLAY_INDEX.forEach((m) => { const set = new Set([m.p1.loadout, m.p1.warehouse, m.p2.loadout, m.p2.warehouse]); set.forEach((o) => { if (o) INTERN_REF.set(o, o); }); });
      replaySeq = Math.max(replaySeq, maxSeq);   // 新 id 接着磁盘最大号，避免撞号
    }
    DISK.entries = REPLAY_INDEX.size;
  } catch (e) {
    DISK.error = String(e && e.message ? e.message : e);
  }
  DISK.loadMs = Date.now() - t0;
  return DISK;
}
/* 进程退出/异常前把缓冲刷盘（批量通道末尾也会显式刷） */
let hookedExit = false;
function hookExitFlush() {
  if (hookedExit) return;
  hookedExit = true;
  const onExit = () => { try { flushIndex(); } catch (e) { } };
  process.on('exit', onExit);
  process.on('SIGINT', () => { onExit(); process.exit(130); });
  process.on('SIGTERM', () => { onExit(); process.exit(143); });
}
hookExitFlush();

/* 驻留对象去重：按**对象身份**（WeakMap），不做内容哈希。
 * 为什么不用 JSON.stringify 内容哈希：仓库镜像动辄 400KB，一场两侧 stringify 两遍 =
 *   780 场要白烧 2GB 的序列化（实测把单场从 32ms 抬到 45~66ms）。批量通道复用同一批
 *   loadout/warehouse 对象，身份去重即可命中；跨请求的新对象由索引持引用，随 prune 一起回收。 */
const INTERN_REF = new WeakMap();       // obj → obj（value 与 key 同引用，只为"是否见过"）
let internSeen = 0;
function intern(kind, obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (INTERN_REF.has(obj)) return INTERN_REF.get(obj);
  INTERN_REF.set(obj, obj);
  internSeen += 1;
  return obj;
}
/* 旧版按内容哈希回收；改成身份去重后由 GC 负责（保留函数名，避免调用点散落） */
function gcIntern() { return { intern: internSeen }; }

/* 仓库精简：只留 loadout 真正引用到的条目（角色 + 3 技能 + 各槽位插件）。
 * 目的：每场要克隆一份"干净输入"给引擎，克隆整仓（几百件）是纯浪费；精简后 ~10 件。 */
function referencedUidsOf(ld) {
  const uids = new Set();
  const put = (u) => { if (typeof u === 'string' && u) uids.add(u); };
  if (!ld || typeof ld !== 'object') return uids;
  put(ld.role && ld.role.uid);
  for (const p of (ld.role && ld.role.plugins) || []) put(p && (p.itemUid || p.uid));
  for (const sl of (ld.role && ld.role.slots) || []) put(sl && sl.pluginUid);
  for (const s of ld.skills || []) {
    put(s && s.uid);
    for (const p of (s && s.plugins) || []) put(p && (p.itemUid || p.uid));
    for (const sl of (s && s.slots) || []) put(sl && sl.pluginUid);
  }
  return uids;
}
function excerptOf(wh, uids) {
  if (!wh || typeof wh !== 'object' || !wh.buckets || !(uids && uids.size)) return wh;
  const buckets = {};
  for (const k of Object.keys(wh.buckets)) {
    const arr = Array.isArray(wh.buckets[k]) ? wh.buckets[k] : [];
    const keep = arr.filter((it) => it && uids.has(it.uid));
    if (keep.length) buckets[k] = keep;
  }
  const out = { buckets };
  if (wh.starterIssued !== undefined) out.starterIssued = wh.starterIssued;
  return out;
}
/* 精简仓按 (仓库对象, loadout 对象) 缓存：批量通道里这两者都是同一批对象 → 40 套配置只算 40 次。
 * 缓存下来的精简仓同时就是**索引里冻结的那份**（见 runBattle 的 index 写入）：
 * 仓库镜像以后被改（玩家拆装/配额变动）也不会让老回放重算失败或被算成另一场。 */
const EXCERPT_CACHE = new WeakMap();
function excerptFor(ld, wh) {
  if (!wh || typeof wh !== 'object') return wh;
  let per = EXCERPT_CACHE.get(wh);
  if (!per) { per = new WeakMap(); EXCERPT_CACHE.set(wh, per); }
  if (per.has(ld)) return per.get(ld);
  const ex = excerptOf(wh, referencedUidsOf(ld));
  per.set(ld, ex);
  return ex;
}

function cacheFrames(id, frames) {
  if (!(FRAME_CACHE_LIMIT > 0)) return;
  REPLAYS.set(id, frames);
  while (REPLAYS.size > FRAME_CACHE_LIMIT) {
    const oldest = REPLAYS.keys().next().value;
    if (oldest === id && REPLAYS.size === 1) break;
    REPLAYS.delete(oldest);
  }
}

/* ---------- 2026-11-21 第 18 轮平衡（用户裁定）：CD 管**前期爆发**、资源管**后期力竭** ----------
 * 位置：**装配期**（唯一钩子）。装备参数在发放那一刻就固化进仓库（items.params / skill.params），
 *   改模板/插件数据不会追溯已有装备 ⇒ 冷却/消耗/回复的上调只能在这里对**最终值**做一次，且只做一次。
 * 「最终值」= 专属插件 overrides（形态/倍率/消耗/冷却）→ 通用插件词条（sk_cd_down / sk_sp_down / …）之后
 *   合并到技能实例上的那份 s（battle.js 里 Object.assign(inst, agg) 的结果）。
 *
 * 顺序（冻结，本轮只改 ① 与 ④）：
 *   基础值 → 专属覆盖 → 通用词条（减 CD / 减耗）→ **冷却硬下限（最后一步）**
 *
 * ① 冷却（第 18 轮）：先抬一档 cd' = cd + 2，再**硬夹紧 cd ≥ 4**。
 *    夹紧必须在词条之后 —— 否则 sk_cd_down（−25%，向下取整）会把 4 又压回 3。
 *    每个技能至少 3~4 帧冷却：同时可装 3 个技能 + 减 CD 插件，只要有资源就能连放，
 *    所以低冷却技能必须靠硬下限兜住。
 * ② 消耗：维持第 17 轮 cost' = ceil(cost × 1.5)（总量不动）。mp/sp 口味按技能类型分：
 *    近战/位移 SP 75%、MP 25%；平射/定点 MP 75%、SP 25%（数据文件与装配期同一张表）。
 *    装配期还要再做一次「总量守恒的重分」——技能物品 params 在发放时冻结了 mp/sp 拆分，
 *    只改数据文件不会追溯老仓库；这一钩子让**老物品也吃到口味**。总量不变，只改拆分。 
 * ③ 伤害再压缩：server/core/engine.js 分段系数 ≤30 ×0.75 | 30–60 ×0.60 | 60–100 ×0.45 | >100 ×0.35
 * ④ 资源回复（本轮新增，同一处）：mp/sp 每帧回复 ×0.75 向下取整、最低 1；两侧同一系数 → 回复对称。
 *    目标：长局（>12 帧）出现「资源见底，只能走位或防御」；回复不再跟着冷却一起放松。
 * ⑤ 三者不能全占（硬约束，逐技能按 ① ② 之后的最终值检查）：
 *      每秒期望相对强度 power = multiplier / (cooldown × (mp + sp + hp 的总消耗 + 1))
 *      · multiplier ≥ 1.5 且 cooldown ≤ 2          → cooldown = 3            （低冷却取消）
 *      · multiplier ≥ 1.5 且 (mp + sp) ≤ 8         → (mp + sp) 至少 14       （差额加在 mp）
 *      · multiplier ≥ 2.0                          → cooldown = max(cd, 4) 且总消耗 ≥ 18（差额加在 mp）
 *    阈值集中在这里，调平衡只改这一处。
 */
const BALANCE17 = {
  COST_FACTOR: 1.5,                          // ②
  TRIPLE: {                                  // ⑤
    highMult: 1.5, lowCdMax: 2, cdFloor: 3,          // 高倍率 + 低冷却
    lowCostSum: 8, costFloorSum: 14,                 // 高倍率 + 低消耗（mp+sp 口径）
    heavyMult: 2.0, heavyCdFloor: 4, heavyCostSum: 18, // 超高倍率：冷却与总消耗双下限
  },
};
const BALANCE18 = {
  CD_BUMP: 2, CD_HARD_MIN: 4,                // ① 先 +2，再硬夹 ≥4（夹在词条之后）
  REGEN_FACTOR: 0.75, REGEN_MIN: 1,          // ④ mp/sp 每帧回复：×0.75 向下取整，最低 1
  // ② 资源口味（用户口径：SP/MP 本质相同，只是名字；体术偏 SP、法术偏 MP，总体对半开）
  //   mp 占比；缺省 0.5（未知类型不动）。**总量不变，只重分**。
  //   为什么装配期还要再做一遍：技能物品的 params 在发放那一刻就冻结了 mp/sp 拆分，
  //   改 skill-templates / plugins 只影响新生成的物品；老仓库里的技能仍是旧拆分。
  //   数据文件是口味的**源**，这里是让老物品也吃到口味的**唯一钩子**。
  SKILL_MP_SHARE: { melee: 0.25, displacement: 0.25, straight: 0.75, vertical: 0.75 },
};
function cdInflation(cd) {
  if (typeof cd !== 'number' || cd <= 0) return cd;
  return cd + BALANCE18.CD_BUMP;
}
function costInflation(v) {
  if (typeof v !== 'number' || v <= 0) return v;
  return Math.ceil(v * BALANCE17.COST_FACTOR);
}
const regenScale = (v) => (typeof v === 'number' && v > 0
  ? Math.max(BALANCE18.REGEN_MIN, Math.floor(v * BALANCE18.REGEN_FACTOR))
  : (v || 0));
// ② 资源口味重分（总量守恒）：按技能类型把 mp+sp 拆成目标占比。
//   放在 costInflation **之前**：先按口味分总量，再各自 ×1.5 取整，与数据文件里的
//   基础值一一对应；已知类型才动，未知类型保持原样。
function tasteCost(cost, type) {
  if (!cost) return cost;
  const share = BALANCE18.SKILL_MP_SHARE[type];
  if (typeof share !== 'number') return cost;
  const total = (cost.mp || 0) + (cost.sp || 0);
  if (total <= 0) return cost;
  const mp = Math.min(total, Math.round(total * share));
  return { ...cost, mp, sp: total - mp };
}
// ⑤ 硬约束：就地改 s（cooldown / cost.mp），返回本轮触发的子规则名（报表与日志用）
function tripleConstraint(s) {
  const T = BALANCE17.TRIPLE;
  const fired = [];
  if (!s || !s.cost) return fired;
  const mult = typeof s.multiplier === 'number' ? s.multiplier : 0;
  const sumAll = () => (s.cost.mp || 0) + (s.cost.sp || 0) + (s.cost.hp || 0);
  const sumMpSp = () => (s.cost.mp || 0) + (s.cost.sp || 0);
  const raiseTo = (target) => {
    const need = target - sumAll();
    if (need > 0) { s.cost.mp = (s.cost.mp || 0) + need; return true; }
    return false;
  };
  if (mult >= T.highMult && typeof s.cooldown === 'number' && s.cooldown <= T.lowCdMax) {
    s.cooldown = T.cdFloor;
    fired.push(`cd>=${T.cdFloor}`);
  }
  if (mult >= T.highMult && sumMpSp() <= T.lowCostSum) {
    if (raiseTo(T.costFloorSum)) fired.push(`mp+sp>=${T.costFloorSum}`);
  }
  if (mult >= T.heavyMult) {
    if (typeof s.cooldown === 'number' && s.cooldown < T.heavyCdFloor) {
      s.cooldown = T.heavyCdFloor;
      fired.push(`cd>=${T.heavyCdFloor}`);
    }
    if (raiseTo(T.heavyCostSum)) fired.push(`cost>=${T.heavyCostSum}`);
  }
  return fired;
}
// ①②⑤ + 第 18 轮硬夹紧合一（纯函数式就地变换；技能实例是 instantiateSkill 的新对象，可安全原地改）
//   **冷却夹紧放在最后一步**：costInflation → cd+2 → tripleConstraint → max(4, cd)。
//   这样减 CD 词条 / 专属覆盖 / 三者约束都不可能把最终冷却压到 4 以下。
function inflateSkill(s) {
  if (!s) return s;
  if (s.cost) {
    s.cost = tasteCost(s.cost, s.type);
    s.cost = { hp: costInflation(s.cost.hp), mp: costInflation(s.cost.mp), sp: costInflation(s.cost.sp) };
  }
  if (typeof s.cooldown === 'number') s.cooldown = cdInflation(s.cooldown);
  tripleConstraint(s);
  if (typeof s.cooldown === 'number') s.cooldown = Math.max(BALANCE18.CD_HARD_MIN, s.cooldown);
  return s;
}

// loadout → 战斗玩家运行时（面板聚合 = 最终数值；技能实例 = 模板基准 + 面板聚合参数）
// opts.allowDuplicateRefs（2026-11-21，AI 号专用）：允许同一件物品在**同一份配置内**占多个位置
//   —— 缺省 false，等于既有口径（普通玩家/排位/快速路径不受影响）。
function buildPlayer(owner, ld, wh, tier, opts) {
  const panel = loadout.buildPanel(ld, {
    warehouse: wh, tier, allowDuplicateRefs: !!(opts && opts.allowDuplicateRefs === true),
  });
  if (!panel.ok) return { ok: false, errors: panel.errors };
  const cfg = require('./data/battle-config.json');
  const role = panel.panel.role;
  const p = {
    id: owner === 'p1' ? 'A' : 'B', owner,
    x: cfg.startX[owner], facing: cfg.startFacing[owner],
    hp: role.stats.hp, maxHp: role.stats.hp, mp: role.stats.mp, maxMp: role.stats.mp, sp: role.stats.sp, maxSp: role.stats.sp,
    atk: role.stats.atk, def: role.stats.def,
    // 2026-11-21 第 18 轮（用户口径）：资源管后期 → mp/sp 每帧回复 ×0.75、向下取整、最低 1。
    //   两侧同一系数 ⇒ 回复保持对称（若不等，某种资源会永远先见底，资源约束就形同虚设）。
    regen: { ...role.regen, mp: regenScale(role.regen.mp), sp: regenScale(role.regen.sp) },
    special: role.special || {},
    cooldowns: {}, effects: [],
  };
  const ctx = runtime.createContext(ld.ai);
  ctx.programHash = require('./ai/ast.js').programHash(ld.ai);
  p.aiContext = ctx; // 冻结玩家运行时（§4.1）含 aiContext（P2-5 落实）
  p.skills = {};
  ld.skills.forEach((sk, i) => {
    const inst = skills.instantiateSkill(sk.templateId, sk.quality || 'common', STUB_RNG);
    const agg = panel.panel.skills[i].params; // B20 聚合（含插件词条/消耗补偿）
    // 槽位键 = 引擎的寻址键（`skill:skillN`）**且**是冷却键（P1-4 裁定：按槽位冷却）
    //   → 同一模板装两槽时两槽 CD 独立；`inst.sid` 仍是模板 id（身份/日志用，两者不再混同）
    // 2026-11-15：补 `exclusiveId`（装备的专属插件 id，如 ex_hammer）。
    //   前端要靠它切换专属技能动画；此前技能实例上没有这个字段，帧 action.exclusiveId 恒为 null。
    const exSlot = (sk.slots || []).find((s) => s && s.type === 'exclusive' && s.pluginUid);
    if (exSlot) {
      const bucket = (wh && wh.buckets && wh.buckets.skillPlugin) || [];
      const plug = bucket.find((x) => x && x.uid === exSlot.pluginUid);
      if (plug && plug.id) inst.exclusiveId = plug.id;
    }
    // 2026-11-21 第 18 轮：cd 抬升 + 硬下限、cost 上调、三者约束统一在模块级 inflateSkill 里做
    //   （阈值见本文件顶部 BALANCE17/BALANCE18；此处只调用，不再叠第二遍）。
    p.skills[`skill${i + 1}`] = inflateSkill(Object.assign(inst, agg));
  });
  return { ok: true, player: p, ctx };
}

// 逐侧仓库解析（P1 缺口 2）：优先级 = 逐侧显式值（p1Warehouse/p2Warehouse 或 {p1,p2} 形态）
//   → 兼容旧签名 `warehouse`（单仓库 = 双方共用）。
// 为什么需要逐侧：匹配路径（ranked.battleOne）双方是**不同玩家**，各自镜像独立；归档回放重算时
//   两侧的镜像来自各自快照（缺口 1 落盘的装配引用子集）。只接受单个 warehouse 会让含装配引用的
//   一侧拿不到镜像 → buildPanel 报 missing_warehouse → 回放 410（snapshot_gc/版本不匹配类）。
function sideWarehouses(opts) {
  const base = opts.warehouse && typeof opts.warehouse === 'object' ? opts.warehouse : null;
  if (base && base.buckets === undefined && (base.p1 !== undefined || base.p2 !== undefined)) {
    return { p1: base.p1 || null, p2: base.p2 || null };
  }
  const pick = (side, legacy) => (side === undefined || side === null ? (legacy || null) : side);
  return { p1: pick(opts.p1Warehouse, base), p2: pick(opts.p2Warehouse, base) };
}

/* ---------- 2026-11-21：回放身份投影（"看不出在看 p1 还是 p2" 的根因修复） ----------
 * 修前：REPLAYS 只存 {id,seed,tier,winner,phase,ticks,frames}，帧里只有数值 → 前端只能把两侧
 *   写死成 YOU/OPP，统计页再猜一个 p1/p2 顺序 → 谁是谁没有任何依据。
 * 修后：把这一场**实际出战的两侧身份**随回放一起存（只加字段，不动既有字段语义）：
 *   { name, publicId, role, roleId, skills[3], maxHp }
 *   · name/publicId：优先 opts.p1Name/opts.p1PublicId（调用方权威）；其次 loadout 自带的
 *     account/build/nickname/publicId（快照 loadout 通常没有昵称 → null，前端降级用接口名）。
 *   · role/roleId：loadout.role 的角色名与模板 id（HUD 用它说明"这是哪个角色"）。
 *   · skills：本场实际装上的三个技能名（槽位顺序与引擎一致）。
 *   · maxHp：buildPlayer 聚合后的最终面板值 = 帧里 maxHp 的源头，前端可拿它对账。
 * 旧回放（改动前已在进程里的）没有这个字段 → GET /replay 返回 players: null，前端降级 P1/P2。
 */
function sideIdentity(owner, ld, opts, built) {
  const o = opts || {};
  const pick = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  const role = (ld && ld.role) || {};
  const sk = ld && Array.isArray(ld.skills) ? ld.skills : [];
  return {
    name: pick(owner === 'p1' ? o.p1Name : o.p2Name) || pick(ld && ld.account) ||
      pick(ld && ld.build) || pick(ld && ld.nickname),
    publicId: pick(owner === 'p1' ? o.p1PublicId : o.p2PublicId) || pick(ld && ld.publicId),
    role: pick(role.name) || pick(role.templateId),
    roleId: pick(role.templateId),
    skills: sk.slice(0, 3).map((s) => pick(s && (s.name || s.templateId))).filter(Boolean),
    maxHp: built && built.player && typeof built.player.maxHp === 'number' ? built.player.maxHp : null,
  };
}

/* 每场深拷贝输入（2026-11-21，确定性修复）
 * 现象：同一 build 连续出战时，同一 seed 的结果会漂移（实测 A1-b1 vs B1-b3 seed=1012：
 *   进程第 13 场 8 帧 / 批量同一时刻 5 帧 / 之后稳定 6 帧）——说明 loadout / warehouse / 快照对象
 *   在某处被**跨场复用并累积修改**（store 侧的缓存对象被引擎/面板计算写脏）。
 * 这直接威胁「同 seed 必然复现」和「按需重算」，所以每场开打前把两侧输入各深拷贝一份：
 *   · 引擎只碰副本 → 上游对象永远保持干净；
 *   · 索引里驻留的仍是**原始对象**（intern 传入的是 opts.p1/opts.p2），重算时再拷一份 → 复现稳定。
 * 代价：一场两份 JSON 往返（<0.3ms），批量 780 场实测仍在 30s 量级。
 * 逃生阀：opts.cloneLoadout === false（老调用方想省这一次拷贝时）。 */
function cloneData(o) {
  if (o === null || typeof o !== 'object') return o;
  return JSON.parse(JSON.stringify(o));
}

// 跑一场（双方 loadout + AI + seed）：返回 {status, code?, data?}
function runBattle(opts) {
  const tier = opts.tier || 'mythic';
  if (!opts.p1 || !opts.p2 || typeof opts.p1 !== 'object' || typeof opts.p2 !== 'object') {
    return { status: 400, code: 'bad_request', message: '需要 p1/p2 loadout 对象' };
  }
  const seed = opts.seed === undefined || opts.seed === null ? crypto.randomInt(1, 0x7fffffff) : opts.seed;
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1 || seed > 0x7fffffff) {
    return { status: 400, code: 'bad_seed', message: `非法 seed ${seed}` };
  }
  const wh = sideWarehouses(opts);
  // AI 号专用（2026-11-21）：逐侧放开"同一物品占多个位置"；缺省/未给 → 既有严格口径
  const dupRefs = opts.allowDuplicateRefs && typeof opts.allowDuplicateRefs === 'object' ? opts.allowDuplicateRefs : {};
  // 输入隔离：引擎只吃深拷贝（见 cloneData 注释），原始 loadout/warehouse 留给索引驻留。
  // 仓库只拷"这台配置真正引用到的条目"（excerptOf）——整仓几百件、一场两侧各拷一遍是纯浪费。
  const isolate = opts.cloneLoadout !== false;
  const workP1 = isolate ? cloneData(opts.p1) : opts.p1;
  const workP2 = isolate ? cloneData(opts.p2) : opts.p2;
  const workWh1 = isolate ? cloneData(excerptFor(opts.p1, wh.p1)) : wh.p1;
  const workWh2 = isolate ? cloneData(excerptFor(opts.p2, wh.p2)) : wh.p2;
  const b1 = buildPlayer('p1', workP1, workWh1, tier, { allowDuplicateRefs: dupRefs.p1 === true });
  if (!b1.ok) return { status: 409, code: 'loadout_invalid', details: b1.errors, message: 'p1 出战配置不合法' };
  const b2 = buildPlayer('p2', workP2, workWh2, tier, { allowDuplicateRefs: dupRefs.p2 === true });
  if (!b2.ok) return { status: 409, code: 'loadout_invalid', details: b2.errors, message: 'p2 出战配置不合法' };

  // 整场事件缓冲（回放帧 events[] 契约：记录带 cid/tick；B22 P1-2：now 归零保证同 seed 帧字节级可复现）
  //   fast=true（批量通道）：不要引擎日志、不要 aiTrace —— 这两样是"给眼睛看的"，不影响推演结果；
  //   实测它们是单场耗时的大头（logger 每条记录 push + 每 tick 全量 trace 拷贝）。
  const fast = opts.fast === true;
  const battleEvents = fast ? null : [];
  const battleLogger = fast ? null
    : createLogger({ level: 'all', ringSize: 50000, now: () => 0, onRecord: (r) => battleEvents.push(r) });
  const b = engine.createBattle(undefined, { seed, players: { p1: b1.player, p2: b2.player }, logger: battleLogger });
  const aiTrace = fast ? null : [];
  // D-164：p2 走**守方镜像**——统一实现见 runner.makeAiDriver（p1 直通 / p2 镜像快照 + 反镜像动作）
  const driver = (bp) => {
    const step = runner.makeAiDriver(bp);
    if (fast) return step;                       // 批量：不收集 trace（帧里 aiTrace 留空）
    return (state) => {
      const action = step(state);
      // runtime 已改为**每 tick 重置** ctx.trace（单 tick 上限 2000）→ 必须取该 tick 全量，
      // 不能再用 slice(prevLen) 增量（否则第 2 tick 起 aiTrace 恒为空；2026-09-16 修复）。
      for (const e of runner.takeTrace(bp.ctx)) aiTrace.push(Object.assign({ tick: state.tick, owner: bp.player.owner }, e));
      return action;
    };
  };
  const result = b.runFull({ actions: { aiTrace, p1: driver(b1), p2: driver(b2) }, eventsBuf: battleEvents || undefined });
  runtime.destroyContext(b1.ctx);
  runtime.destroyContext(b2.ctx);

  // reuseId：按需重算时沿用原 id，不消耗 seq、不重复登记索引
  const reuseId = opts.reuseId === undefined || opts.reuseId === null ? null : String(opts.reuseId);
  const id = reuseId || `r${++replaySeq}`;
  const players = { p1: sideIdentity('p1', opts.p1, opts, b1), p2: sideIdentity('p2', opts.p2, opts, b2) };
  const summary = { id, seed, tier, winner: result.winner, phase: b.state.verdict ? b.state.verdict.phase : null, ticks: result.ticks, players };
  const frames = (!fast && opts.indexOnly !== true) ? toFrames(result.diffs, { keepEvents: opts.keepEvents === true }) : null;

  if (opts.recompute !== true) {
    // 索引：只留"能重算出这一场"的最小信息 + 身份（帧按需生成）
    const meta = {
      id, seed, tier,
      winner: summary.winner, phase: summary.phase, ticks: summary.ticks,
      players,
      p1: {
        /* 索引冻结的是**该场实际用到的精简仓**（excerptFor 缓存共享），不是活仓库引用：
           仓库镜像日后变动（拆装/换装/配额）不会让老回放重算失败，也不会算成另一场。 */
        loadout: intern('ld', opts.p1), warehouse: intern('wh', excerptFor(opts.p1, wh.p1)),
        dupRefs: (opts.allowDuplicateRefs && opts.allowDuplicateRefs.p1) === true,
        name: players.p1.name, publicId: players.p1.publicId,
      },
      p2: {
        loadout: intern('ld', opts.p2), warehouse: intern('wh', excerptFor(opts.p2, wh.p2)),
        dupRefs: (opts.allowDuplicateRefs && opts.allowDuplicateRefs.p2) === true,
        name: players.p2.name, publicId: players.p2.publicId,
      },
      indexedAt: Date.now(), hits: 0, openedAt: 0,
    };
    REPLAY_INDEX.set(id, meta);
    queuePersist(meta);          // 落盘（缓冲；批量末尾 flushIndex 统一刷）
    /* 交互路径（单场 /quick /ranked /dev/match：不带 fast）立刻刷盘：
       否则这一场的索引只在内存缓冲里，进程被强杀（SIGKILL）就丢了。批量路径仍按 200 条一批刷。 */
    if (!fast) flushIndex();
  }
  if (frames) cacheFrames(id, frames);
  return { status: 200, data: { ...summary, frames: frames || [] } };
}


/* ---------- D-167：对外帧投影（画面数据自足；日志只走管理员调试接口） ----------
 * · **默认剥掉 `events`**：`events` 是引擎的可观测性日志流（每 tick 14 条 `tick.step` 等），实测占整场
 *   76%~84% 的字节，与"表现战斗过程"无关；渲染所需的伤害数值/暴击背击标记已在 `diff.damages[]` 里。
 * · 其它字段**原样带出**（按 diff 自身的键遍历 ⇒ 引擎将来新增字段自动随行，不会漏字段）。
 * · `keepEvents: true` 供 `POST /api/v1/admin/replay-frames`（工程排查）使用。
 */
function toFrames(diffs, opts) {
  const keepEvents = !!(opts && opts.keepEvents);
  return (Array.isArray(diffs) ? diffs : []).map((d) => {
    const diff = {};
    for (const k of Object.keys(d)) {
      if (k === 'events' && !keepEvents) continue;
      diff[k] = d[k];
    }
    return { tick: d.tick, diff };
  });
}

/* ---------- 按需重算：用索引里的 loadout/warehouse/seed 现场再跑一遍 ----------
 * 确定性前提：引擎的全部随机都来自 seed（B22 P1-2 已把日志时间归零），同 seed + 同 loadout
 * → 帧逐字节一致。归档回放（b_ 前缀）本来就是这么做的，这里沿用同一条口径。
 */
function simulateFromIndex(meta) {
  const r = runBattle({
    p1: meta.p1.loadout, p2: meta.p2.loadout,
    p1Warehouse: meta.p1.warehouse, p2Warehouse: meta.p2.warehouse,
    warehouse: meta.p1.warehouse,
    tier: meta.tier, seed: meta.seed,
    allowDuplicateRefs: { p1: meta.p1.dupRefs, p2: meta.p2.dupRefs },
    p1Name: meta.p1.name, p1PublicId: meta.p1.publicId,
    p2Name: meta.p2.name, p2PublicId: meta.p2.publicId,
    reuseId: meta.id, recompute: true,
  });
  if (r.status !== 200) return { ok: false, result: r };
  return { ok: true, data: r.data };
}

// 取回放（?from=&to= 1-based 含端；默认全量）
//   索引命中 → 帧缓存命中就直接给，未命中就按需重算（并进 LRU）
//   索引缺失 → 已清理 410 replay_index_pruned / 从未存在 404 unknown_replay
function getReplay(id, from, to) {
  const key = String(id || '');
  loadIndexFromDisk();                       // 幂等：首次访问兜底装载（正常情况下启动时已装好）
  const meta = REPLAY_INDEX.get(key);
  if (!meta) {
    if (PRUNED_IDS.has(key)) {
      return { status: 410, code: 'replay_index_pruned', message: `回放索引 ${key} 已被清理（保留策略），请重新生成该轮结果` };
    }
    return { status: 404, code: 'unknown_replay', message: `未知回放 ${key}（索引里没有；统计页用过期的 id 时会看到这条）` };
  }
  let frames = REPLAYS.get(key) || null;
  if (!frames) {
    const sim = simulateFromIndex(meta);
    if (!sim.ok) {
      const rr = sim.result || {};
      return {
        status: 410, code: 'replay_recompute_failed',
        message: `回放 ${key} 重算失败：${rr.code || 'error'}（${rr.message || '快照/仓库不可用'}）`,
      };
    }
    frames = sim.data.frames || [];
    cacheFrames(key, frames);
  }
  meta.hits += 1;
  meta.openedAt = Date.now();
  const lo = Number.isInteger(from) && from >= 1 ? from : 1;
  const hi = Number.isInteger(to) && to >= lo ? to : frames.length;
  return {
    status: 200,
    data: {
      id: meta.id, seed: meta.seed, winner: meta.winner, phase: meta.phase, ticks: meta.ticks,
      players: meta.players || null,
      frames: frames.slice(lo - 1, hi),
    },
  };
}

/* ---------- 索引清理（tools/ai-replay-prune.mjs 的服务端实现） ----------
 * 保留策略：① 最近 keepRecent 条（按登记时间）② 被点开过的（hits > 0，keepOpened=true 时）
 * 其余整条删掉（索引 + 帧缓存），id 记进 PRUNED_IDS → 之后读它得到 410 replay_index_pruned，
 * 而不是含混的 404（"未知回放"要留给真正不存在的 id）。
 */
function statsOf() {
  loadIndexFromDisk();
  let diskEntries = 0;
  let diskBytes = 0;
  let diskBlobs = 0;
  let diskBlobBytes = 0;
  try {
    const files = fs.existsSync(INDEX_DIR) ? fs.readdirSync(INDEX_DIR).filter((f) => /^shard-\d+\.jsonl$/.test(f)) : [];
    for (const f of files) {
      const abs = path.join(INDEX_DIR, f);
      diskBytes += fs.statSync(abs).size;
      const txt = fs.readFileSync(abs, 'utf8');
      for (const line of txt.split('\n')) if (line) diskEntries += 1;
    }
    const blobs = fs.existsSync(BLOB_DIR) ? fs.readdirSync(BLOB_DIR).filter((f) => f.endsWith('.json')) : [];
    diskBlobs = blobs.length;
    for (const f of blobs) diskBlobBytes += fs.statSync(path.join(BLOB_DIR, f)).size;
  } catch (e) { /* 只读盘：给 0 */ }
  return {
    index: REPLAY_INDEX.size, frameCache: REPLAYS.size, frameCacheLimit: FRAME_CACHE_LIMIT,
    intern: internSeen, pruned: PRUNED_IDS.size, seq: replaySeq, pending: PENDING.length,
    opened: [...REPLAY_INDEX.values()].filter((m) => m.hits > 0).length,
    disk: {
      dir: INDEX_DIR, shards: (() => { try { return fs.readdirSync(INDEX_DIR).filter((f) => /^shard-\d+\.jsonl$/.test(f)).length; } catch (e) { return 0; } })(),
      entries: diskEntries, bytes: diskBytes,
      bytesPerEntry: diskEntries ? Math.round((diskBytes / diskEntries) * 10) / 10 : null,
      blobs: diskBlobs, blobBytes: diskBlobBytes,
      loadMs: DISK.loadMs, badLinesLoaded: DISK.badLines,
    },
  };
}

/* 清内存 + 清磁盘：重写分片（保留行）、删孤儿 blob。
 * 默认保留最近 3000 条（用户口径）+ 被点开过的（hits > 0）。 */
function pruneReplays(opts) {
  const o = opts || {};
  const keepRecent = Number.isInteger(o.keepRecent) && o.keepRecent >= 0 ? o.keepRecent : 3000;
  const keepOpened = o.keepOpened !== false;
  loadIndexFromDisk();
  const before = statsOf();
  const ordered = [...REPLAY_INDEX.values()].sort((a, b) => b.indexedAt - a.indexedAt);
  const keep = new Set();
  ordered.forEach((m, i) => {
    if (i < keepRecent || (keepOpened && m.hits > 0)) keep.add(m.id);
  });
  let removed = 0;
  for (const k of [...REPLAY_INDEX.keys()]) {
    if (keep.has(k)) continue;
    const m = REPLAY_INDEX.get(k);
    REPLAY_INDEX.delete(k);
    REPLAYS.delete(k);
    if (m) removed += 1;
    PRUNED_IDS.add(k);
  }
  while (PRUNED_IDS.size > 5000) {
    const first = PRUNED_IDS.values().next().value;
    PRUNED_IDS.delete(first);
  }
  gcIntern();
  // 帧缓存只留"索引还在"的场
  for (const k of [...REPLAYS.keys()]) if (!REPLAY_INDEX.has(k)) REPLAYS.delete(k);

  /* ---- 磁盘同步：先刷掉待写缓冲，再重写分片（只写保留的行），最后删孤儿 blob ---- */
  flushIndex();
  const disk = { rewrittenShards: 0, keptLines: 0, removedLines: 0, orphanBlobsRemoved: 0 };
  try {
    if (fs.existsSync(INDEX_DIR)) {
      for (const f of fs.readdirSync(INDEX_DIR).filter((x) => /^shard-\d+\.jsonl$/.test(x))) {
        const abs = path.join(INDEX_DIR, f);
        let kept = [];
        try {
          const txt = fs.readFileSync(abs, 'utf8');
          for (const line of txt.split('\n')) {
            if (!line) continue;
            let id = null;
            try { id = JSON.parse(line).i; } catch (e) { disk.removedLines += 1; continue; }
            if (id && REPLAY_INDEX.has(id)) kept.push(line);
            else disk.removedLines += 1;
          }
        } catch (e) { continue; }
        disk.keptLines += kept.length;
        if (kept.length) fs.writeFileSync(abs, `${kept.join('\n')}\n`, 'utf8');
        else { try { fs.unlinkSync(abs); } catch (e) { } }
        disk.rewrittenShards += 1;
      }
    }
    // 孤儿 blob：仍被索引引用的 hash 集合
    const live = new Set();
    for (const m of REPLAY_INDEX.values()) {
      for (const s of [m.p1, m.p2]) {
        const h1 = blobHashOf(s.loadout); if (h1) live.add(h1);
        const h2 = blobHashOf(s.warehouse); if (h2) live.add(h2);
      }
    }
    if (fs.existsSync(BLOB_DIR)) {
      for (const f of fs.readdirSync(BLOB_DIR).filter((x) => x.endsWith('.json'))) {
        const h = f.replace(/\.json$/, '');
        if (live.has(h)) continue;
        try { fs.unlinkSync(path.join(BLOB_DIR, f)); disk.orphanBlobsRemoved += 1; BLOB_MEM.delete(h); BLOB_ON_DISK.delete(h); } catch (e) { }
      }
    }
  } catch (e) { disk.error = String(e && e.message ? e.message : e); }

  const after = statsOf();
  return { before, after, removed, kept: REPLAY_INDEX.size, keepRecent, keepOpened, disk };
}

/* 批量通道的 verdict 口径与 tools/ai-roundrobin 的 verdictOf(frames, winner) 完全一致：
 *   终局有 verdict（winner + phase）→ base / kill；winner=draw → draw；其余 → timeout。
 * 这样批量结果与逐场 HTTP 结果在 buildsSummary.verdictDist 上可以直接对比。 */
function verdictTokenOf(winner, phase) {
  if (phase && winner) return { token: phase === 'base' ? 'base' : 'kill', winner, phase };
  if (winner === 'draw') return { token: 'draw', winner: 'draw', phase: null };
  return { token: 'timeout', winner: winner === undefined ? null : winner, phase: null };
}

/* ---------- 批量通道：一次装配，循环只调引擎（tools/ai-roundrobin.mjs --batch 用） ----------
 * 目标：780 场 ≤ 3 分钟、5500 场 ≤ 20 分钟。省掉的每一笔都是"每场一份"的固定开销：
 *   HTTP 往返 / 会话登录 / 仓库与配置重读 / 引擎日志与 aiTrace / 帧落内存。
 * 注意：**帧与身份没有砍** —— 索引照样带 players 身份，点开某场时按需重算得到同一批帧。
 */
function runBatch(opts) {
  const o = opts || {};
  const sides = Array.isArray(o.sides) ? o.sides : [];   // [{ loadout, warehouse, dupRefs, name, publicId, tier }]
  const pairs = Array.isArray(o.pairs) ? o.pairs : [];   // [[i, j], …]
  const seeds = Number.isInteger(o.seeds) && o.seeds >= 1 ? o.seeds : 1;
  const seedBase = Number.isInteger(o.seedBase) ? o.seedBase : 1000;
  const trace = o.trace === true;                        // 只在显式要求时产帧（默认不产）
  const t0 = Date.now();
  const matches = [];
  const failures = [];
  let runMs = 0;
  for (const pair of pairs) {
    const i = Array.isArray(pair) ? pair[0] : pair && pair.i;
    const j = Array.isArray(pair) ? pair[1] : pair && pair.j;
    const A = sides[i];
    const B = sides[j];
    if (!A || !B) { failures.push({ i, j, code: 'bad_pair', message: '索引越界或账号未解析' }); continue; }
    for (let k = 0; k < seeds; k += 1) {
      // seed 口径：单种子时与旧版逐字相同（seedBase + i*10 + j）；多 seed 时按块拉开，互不撞车
      const seed = seedBase + (i * 10 + j) * seeds + k;
      const t = Date.now();
      const r = runBattle({
        p1: A.loadout, p2: B.loadout,
        p1Warehouse: A.warehouse, p2Warehouse: B.warehouse, warehouse: A.warehouse,
        tier: A.tier || o.tier || 'mythic', seed,
        allowDuplicateRefs: { p1: A.dupRefs === true, p2: B.dupRefs === true },
        p1Name: A.name, p1PublicId: A.publicId,
        p2Name: B.name, p2PublicId: B.publicId,
        fast: !trace, indexOnly: !trace,
      });
      runMs += Date.now() - t;
      if (r.status !== 200) {
        failures.push({
          i, j, seed, code: r.code || 'battle_failed', message: r.message || '',
          details: Array.isArray(r.details) ? r.details.slice(0, 6) : [],
        });
        continue;
      }
      const d = r.data;
      matches.push({
        i, j, seed,
        a: A.name, b: B.name,
        aPublicId: A.publicId, bPublicId: B.publicId,
        winner: d.winner, ticks: d.ticks,
        verdict: verdictTokenOf(d.winner, d.phase),
        replayId: d.id,
        hashA: A.programHash || null, hashB: B.programHash || null,
        aiIdA: A.aiId || null, aiIdB: B.aiId || null,
        players: { p1: { nickname: d.players.p1.name, publicId: d.players.p1.publicId }, p2: { nickname: d.players.p2.name, publicId: d.players.p2.publicId } },
        identity: d.players,
      });
    }
  }
  /* 批量跑完立刻把索引刷盘：一次 flush 覆盖几百~几千行（不是每场一次 fs 调用），
     这样"跑完就断电/重启"也不会丢这一批的可点回放。 */
  const flushed = flushIndex();
  return {
    ok: true,
    matches, failures,
    timing: { totalMs: Date.now() - t0, runMs, matches: matches.length, perMatchMs: matches.length ? Math.round((runMs / matches.length) * 100) / 100 : null },
    flushed,
    index: statsOf(),
  };
}

/* 启动装载：把磁盘上的索引读回内存（旧 id 立刻可用，不依赖任何对局重跑） */
const BOOT = loadIndexFromDisk();

module.exports = {
  runBattle, getReplay, buildPlayer, sideWarehouses, sideIdentity, toFrames,
  simulateFromIndex, pruneReplays, statsOf, runBatch,
  loadIndexFromDisk, flushIndex, replayStoreBoot: BOOT,
  REPLAYS, REPLAY_INDEX, REPLAY_INDEX_DIR: INDEX_DIR,
  // 第 17/18 轮平衡口径外销（报表/自检用同一套阈值，避免两处漂移）
  BALANCE17, BALANCE18, cdInflation, costInflation, regenScale, tasteCost, tripleConstraint, inflateSkill,
};