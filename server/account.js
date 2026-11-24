'use strict';
/* server/account.js —— 玩家档案门面（P7-2 / B29+B30；契约 docs/interfaces.md §1 `server/account.js` + §2 `/me*`）
 *
 * 权威：docs/systems/11-account-store.md §5.2（档案字段全表）/§5.3（配置槽规则 D-131）/§5.4（快照冻结）
 *      /§5.5（段位与积分字段）/§7.5（登录视图与未读）/§10.1（端点总表）；decisions.md D-129/D-130/D-131/D-134
 *
 * 定位：L6 门面——**只做业务规则 + 结果信封**，一切持久化都走注入的 `server/store` 适配器
 *      （A 类单玩家写 = adapter 内部原子写；B 类跨玩家写 = journal + 幂等 apply，D-134）。
 *      本文件**不碰 node:fs**（唯一允许 fs 的目录是 `server/store/*`）。
 *
 * 结果信封（P7-3/P7-4 直接映射 HTTP，参照 `server/box.js` 的 `{status, code, data, message}` 并补 `ok/details`）：
 *   成功：`{ ok:true, status:200, code:null, message:null, data:{…}, details:[] }`
 *   失败：`{ ok:false, status:<HTTP>, code:'<错误码>', message:'…', data:null, details:[{path,code,message}] }`
 *   错误码与状态见 §10.3；`ok`/`fail`/`statusOf` 由本文件导出，auth.js 复用（避免新开第三个文件）。
 *
 * 日志（通道 `store`，事件名取 interfaces.md §6 矩阵既有项，**不新增事件名**）：
 *   `store.write`(debug) 档案业务写入（data.op 标注具体操作）/ `store.read`(trace) 读视图。
 */
const { nullLogger } = require('../shared/log.js');
const crypto = require('node:crypto');
const { createRng } = require('./core/rng.js');
const { StoreError, STATUS_BY_CODE } = require('./store/errors.js');
const { deepClone, contentHash } = require('./store/canonical.js');
const archiveMod = require('./store/archive.js');
const loadoutMod = require('./loadout.js');
const astMod = require('./ai/ast.js');   // D-172：AI 程序完整校验（结构 + 合法性 + 段位门控）
const blueprintMod = require('./ai/blueprint.js'); // D-178：积木蓝图 → AST 编译 + 占用统计（服务端唯一编译点）
const starterMod = require('./starter.js');
const itemsMod = require('./core/items.js');
const unlockMod = require('./core/unlock.js'); // 2026-11-22：积木段位门控（availableBlocks）
// 2026-11-21：AI 玩家判定（`DL_AI_PLAYER=1` + 账号标记 `flags.aiPlayer`）——唯一入口，见该文件头注释
const aiPlayerMod = require('./ai-player.js');

const DEFAULT_SLOT_NAME = '默认配置';                 // §5.3 注册下发槽的展示名
const AI_NAME_MAX = 24;                               // AI 库条目名长度上限（本地校验常量，同 RECORDS_LIMIT_MAX 口径）
const DEFAULT_TIER_FOR_VALIDATION = 'mythic';         // 与 server/loadout.js 的缺省口径一致（门控关闭时无影响）
const MIRROR_CACHE_MAX = 200;                         // 仓库镜像缓存条数（非权威、不落盘，见 saveWarehouseMirror）
const RECORDS_LIMIT_DEFAULT = 50;                     // 2026-11-24：保留窗口 50 条 → 默认一次读满
const RECORDS_LIMIT_MAX = 100;                        // 参数上限（实际结果仍受 record.recent 50 条限制）
const DEFENSE_LIMIT_DEFAULT = 20;
const DEFENSE_LIMIT_MAX = 100;

/* ---------- 结果信封（§10.3 错误码 → HTTP 状态） ---------- */

// 本层（auth/account）新增码；其余回退 store/errors.js 的 STATUS_BY_CODE
// 说明：§10.3 的 `rate_limited`（全局限速 600 次/分/token）与 `forbidden` 的中间件判定属 P7-4（HTTP 层），
// 本层只保留自己会返回的码（避免"登记了却从不产生"的死码）。
const EXTRA_STATUS = Object.freeze({
  unauthorized: 401,
  session_expired: 401,
  invalid_credentials: 401,
  too_many_attempts: 429,
  weak_password: 400,
  username_taken: 409,
  forbidden: 403,
  banned: 403,
  warehouse_missing: 404,
  // D-177：开包（包不存在/已被消耗 → 409；与 404 区分：包曾经属于该玩家）
  package_invalid: 409,
  // D-187：分解（删除语义）—— "物品不存在"用**专属码**，不复用 `item_missing`
  //   （后者在 docs/interfaces.md §2 固定为 409，属装配/拆卸路径的既有契约）。
  item_not_found: 404,
  // 2026-11-22：积木数量配额（16 节点）—— 程序里某种积木的数量超过仓库拥有数
  node_quota: 409,
  // 2026-11-22：积木段位门控 —— 用了玩家段位还没解锁的积木
  node_tier_locked: 409,
});

function statusOf(code) {
  if (Object.prototype.hasOwnProperty.call(EXTRA_STATUS, code)) return EXTRA_STATUS[code];
  if (Object.prototype.hasOwnProperty.call(STATUS_BY_CODE, code)) return STATUS_BY_CODE[code];
  return 500;
}

function detailOf(code, message, path) {
  return { path: path === undefined ? '' : path, code, message: message === undefined ? code : message };
}

function ok(data) {
  return { ok: true, status: 200, code: null, message: null, data: data === undefined ? null : data, details: [] };
}

function fail(code, message, details) {
  return {
    ok: false,
    status: statusOf(code),
    code,
    message: message === undefined ? code : String(message),
    data: null,
    details: Array.isArray(details) ? details : [],
  };
}

// 异常 → 信封：StoreError 原样映射（code/status/details）；其余记 store.error 并按内部错误返回
function toFailure(err, log, op) {
  if (err && err.name === 'StoreError') {
    return fail(err.code, err.message, Array.isArray(err.details) ? err.details : []);
  }
  if (log) {
    log.error('store', 'store.error', `account.${op} 内部异常：${err && err.message ? err.message : String(err)}`, {
      op, code: (err && err.code) || null,
    });
  }
  return fail('store_internal', `内部错误（${op}）`);
}

/* ---------- 纯校验/视图工具 ---------- */

// 默认出战配置 = `ranked.buildBotLoadout()` 的构造（§5.3：role_bal + 3 个 common 技能 + 兜底 AI）
// 惰性 require：避免 server/account.js 在被 require 时即拉起引擎（P7-4 可先装配 store 再触发）
// B31（P7-3）把该构造改名 `buildDefaultLoadout` 并保留 `buildBotLoadout` 别名——两者取其一，保持兼容
function defaultLoadout() {
  const ranked = require('./ranked.js');
  const build = typeof ranked.buildDefaultLoadout === 'function' ? ranked.buildDefaultLoadout : ranked.buildBotLoadout;
  return deepClone(build());
}

// 校验 loadout（I-12 全案 + 引用完整性 + 门控）：统一把 loadout.js 的 {where,code,message} 映射成 details
function validateLoadoutOf(loadout, options) {
  const o = options || {};
  const tier = o.tier === undefined || o.tier === null ? DEFAULT_TIER_FOR_VALIDATION : o.tier;
  const warehouse = o.warehouse === undefined ? null : o.warehouse;
  // allowDuplicateRefs：仅 AI 号传 true（跳过"同一物品/插件在同一配置内只能占一个位置"）
  const res = loadoutMod.validateLoadout(loadout, { warehouse, tier, allowDuplicateRefs: o.allowDuplicateRefs === true });
  const errors = (res.errors || []).map((e) => detailOf(e.code, e.message, e.where));
  return { ok: res.ok === true, errors, warehouseVerified: res.ok === true && warehouse !== null };
}

// 仓库镜像形状校验（D-130：镜像非权威，只用于引用校验；不要求装配状态完整）
function validateWarehouseMirror(warehouse) {
  if (!warehouse || typeof warehouse !== 'object' || Array.isArray(warehouse)) {
    return { ok: false, details: [detailOf('bad_request', 'warehouse 必须是对象（{buckets:{…}}）', 'warehouse')] };
  }
  const buckets = warehouse.buckets;
  if (!buckets || typeof buckets !== 'object' || Array.isArray(buckets)) {
    return { ok: false, details: [detailOf('bad_request', 'warehouse.buckets 必须是对象', 'warehouse.buckets')] };
  }
  for (const key of Object.keys(buckets)) {
    if (!Array.isArray(buckets[key])) {
      return { ok: false, details: [detailOf('bad_request', `warehouse.buckets.${key} 必须是数组`, `warehouse.buckets.${key}`)] };
    }
  }
  return { ok: true, details: [] };
}

function bucketCounts(warehouse) {
  const out = {};
  for (const key of Object.keys((warehouse && warehouse.buckets) || {})) {
    out[key] = warehouse.buckets[key].filter((it) => it && typeof it === 'object').length;
  }
  return out;
}

function slotBrief(slot) {
  return {
    slotId: slot.slotId,
    name: slot.name,
    isDefault: !!slot.isDefault,
    createdAt: slot.createdAt,
    updatedAt: slot.updatedAt,
    snapshotHash: slot.snapshot ? slot.snapshot.hash : null,
  };
}

// 配置全文视图（GET /me/configs §10.1：3 套配置全文）
function configView(slot) {
  return {
    slotId: slot.slotId,
    name: slot.name,
    isDefault: !!slot.isDefault,
    createdAt: slot.createdAt,
    updatedAt: slot.updatedAt,
    loadout: deepClone(slot.loadout),
    snapshot: slot.snapshot === null || slot.snapshot === undefined ? null : {
      hash: slot.snapshot.hash,
      configHash: slot.snapshot.configHash === undefined ? null : slot.snapshot.configHash,
      engineVersion: slot.snapshot.engineVersion === undefined ? null : slot.snapshot.engineVersion,
      dataVersion: slot.snapshot.dataVersion === undefined ? null : slot.snapshot.dataVersion,
      frozenAt: slot.snapshot.frozenAt === undefined ? null : slot.snapshot.frozenAt,
      verifiedAgainstWarehouse: !!slot.snapshot.verifiedAgainstWarehouse,
    },
  };
}

// 快照视图（冻结回执；不含 loadout 正文——配置全文已在 slot.loadout 里，避免响应翻倍）
function snapshotView(snapshot) {
  if (!snapshot) return null;
  return {
    hash: snapshot.hash,
    configHash: snapshot.configHash === undefined ? null : snapshot.configHash,
    engineVersion: snapshot.engineVersion === undefined ? null : snapshot.engineVersion,
    dataVersion: snapshot.dataVersion === undefined ? null : snapshot.dataVersion,
    frozenAt: snapshot.frozenAt === undefined ? null : snapshot.frozenAt,
  };
}

function maxSlotsOf(store) {
  return archiveMod.maxSlotsOf(store.config || {});
}

// 昵称上界：config.auth.nicknameMax，但档案层不变量恒为 ≤16（archive.isValidNickname，§4.2/§5.2）
const ARCHIVE_NICKNAME_MAX = 16;

function nicknameMaxOf(store) {
  const raw = store && store.config && store.config.auth ? store.config.auth.nicknameMax : undefined;
  return Math.min(Number.isInteger(raw) && raw > 0 ? raw : ARCHIVE_NICKNAME_MAX, ARCHIVE_NICKNAME_MAX);
}

/* ---------- 门面工厂 ---------- */

/**
 * createAccount({ store, logger?, now?, buildDefaultLoadout? })
 *   store 必填（server/store 适配器，已 open）；其余为测试接缝。
 * 返回对象的方法全部 async，一律返回上面的结果信封（不抛异常）。
 */
function createAccount(options) {
  const opts = options || {};
  const store = opts.store;
  if (!store || typeof store.loadArchive !== 'function' || typeof store.updateArchive !== 'function') {
    throw new TypeError('createAccount 需要已装配的 store 适配器（server/store/index.js createStore/openStore）');
  }
  const log = opts.logger || nullLogger;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const versions = store.versions;
  const buildDefaultLoadout = typeof opts.buildDefaultLoadout === 'function' ? opts.buildDefaultLoadout : defaultLoadout;
  const mirrors = new Map(); // playerId → {warehouse, hash, savedAt}（非权威缓存：重启即失效，见 saveWarehouseMirror）

  // 2026-11-21：AI 号判定（`DL_AI_PLAYER=1` 且该档案带 `flags.aiPlayer`/开发阵容昵称）。
  //   只在**读档案后**调用；返回 false 时所有既有规则原样生效（普通玩家零影响）。
  const envOpt = opts.env && typeof opts.env === 'object' ? opts.env : null;
  const aiPlayerOf = (archive) => aiPlayerMod.aiPlayerOf(archive, envOpt ? { env: envOpt } : undefined);

  function logWrite(op, data) {
    log.debug('store', 'store.write', `account.${op}`, Object.assign({ op }, data || {}));
  }

  // 读档案（缺失/参数非法 → StoreError，由各方法的 try/catch 统一转成信封）
  async function requireArchive(playerId) {
    if (typeof playerId !== 'string' || playerId === '') {
      throw new StoreError('bad_request', '需要 playerId', [detailOf('bad_request', 'playerId 必须是非空字符串', 'playerId')]);
    }
    const archive = await store.loadArchive(playerId);
    if (!archive) throw new StoreError('store_not_found', `档案 ${playerId} 不存在`);
    return archive;
  }

  function tierFor(archive, input) {
    if (input && input.tier !== undefined && input.tier !== null) return input.tier;
    return (archive && archive.progress && archive.progress.tier) || DEFAULT_TIER_FOR_VALIDATION;
  }

  function mirrorSet(playerId, value) {
    mirrors.delete(playerId);
    mirrors.set(playerId, value);
    while (mirrors.size > MIRROR_CACHE_MAX) mirrors.delete(mirrors.keys().next().value);
  }

  // D-159：仓库为服务端权威 → 出战配置的引用校验**用服务端真源**。
  // D-163 热修（关键）：修前本函数**优先返回客户端提交的 `provided` 镜像** —— 而 resolveItems 正是用它
  //   解析物品身份/数值 ⇒ 作弊者只要在 PUT 配置时**同时提交一个"自带 buff 物品"的 warehouse 镜像**，
  //   解析就会从假镜像取数，"服务端权威"形同虚设。现在：服务端真源优先；仅当服务端存储不可用时才降级用
  //   客户端镜像（记 warn），彻底无仓库时返回 null（引用校验会如实报 missing_warehouse）。
  async function warehouseForValidation(playerId, provided) {
    try {
      const view = await store.getWarehouse(playerId);
      const server = view && view.warehouse ? view.warehouse : null;
      if (server) return server;
    } catch (err) {
      log.warn('store', 'store.read',
        `读取服务端仓库失败（引用校验降级）：${err && err.message ? err.message : err}`,
        { op: 'warehouseForValidation', playerId });
    }
    if (provided !== undefined && provided !== null) {
      log.warn('store', 'store.read', '服务端仓库不可用 → 降级用客户端提交的镜像做引用校验（不可作为权威）', {
        op: 'warehouseForValidation', playerId, reason: 'client_mirror_fallback',
      });
      return provided;
    }
    return null;
  }

  // D-163：客户端正文与仓库副本的"指纹"比对（只比身份/数值类字段，键序固定 → 不受 JSON 键序影响），
  //   不一致即记 warn —— 篡改尝试在日志里可见（正常路径两者逐字段相同）。
  function itemFingerprint(it) {
    if (!it || typeof it !== 'object') return '';
    return JSON.stringify({
      uid: it.uid, kind: it.kind, templateId: it.templateId, quality: it.quality,
      stats: it.stats || null, regen: it.regen || null, params: it.params || null,
      pluginPoints: it.pluginPoints === undefined ? null : it.pluginPoints,
      slots: (Array.isArray(it.slots) ? it.slots : []).map((s) => (s ? `${s.type}|${s.pluginUid === undefined ? '' : s.pluginUid}` : '')),
    });
  }

  function logDiscardedBodies(playerId, clientLoadout, resolvedLoadout, warehouse) {
    const pairs = [['role', clientLoadout && clientLoadout.role, resolvedLoadout && resolvedLoadout.role]];
    for (let i = 0; i < 3; i += 1) {
      pairs.push([`skills[${i}]`,
        clientLoadout && Array.isArray(clientLoadout.skills) ? clientLoadout.skills[i] : null,
        resolvedLoadout && Array.isArray(resolvedLoadout.skills) ? resolvedLoadout.skills[i] : null]);
    }
    for (const [where, sent, actual] of pairs) {
      if (!sent || !actual) continue;
      if (itemFingerprint(sent) === itemFingerprint(actual)) continue;
      log.warn('api', 'api.reject', `出战配置正文与仓库不一致，已按仓库真值落盘（${where} ${actual.uid}）`, {
        op: 'resolveLoadout', playerId, where, uid: actual.uid, reason: 'client_item_body_ignored',
        warehouseProvided: warehouse !== null && warehouse !== undefined,
      });
    }
  }

  // D-163（2026-09-25 热修）：把 loadout 的**物品**解析成服务端权威仓库里的那一件。
  //   客户端正文只用于指出 uid；数值/模板/品质一律取仓库副本（未知 uid / 类别不符 → 报错）。
  //   修前实测缺陷：可直接 PUT stats.hp=999999 的角色（甚至仓库里不存在的 uid）并 activate，
  //   快照冻结该正文 → quickmatch/ranked 用 snapshot.loadout 开打 → 作弊面成立。
  // opts.allowDuplicateRefs（2026-11-21，AI 号专用）：同一件物品可占同一配置内的多个位置。
  //   缺省 false → 既有去重判定不变（普通玩家仍报 `同一物品被多处引用`）。
  async function resolveLoadoutOf(playerId, loadout, providedWarehouse, aiPlayer) {
    const warehouse = await warehouseForValidation(playerId, providedWarehouse);
    const res = loadoutMod.resolveItems(loadout, warehouse, { allowDuplicateRefs: aiPlayer === true });
    if (res.ok === true) logDiscardedBodies(playerId, loadout, res.loadout, warehouse);
    return {
      warehouse,
      ok: res.ok === true,
      details: (res.errors || []).map((e) => detailOf(e.code, e.message, e.where)),
      loadout: res.loadout,
    };
  }

  // D-163：**一件物品同时只能被一份配置引用**（跨配置独占；仓库层已保证"一个槽只装一处"）。
  //   用户 2026-09-25 裁定：禁止跨配置共享（修前 usage 允许同一 uid 出现在 1/2/3 三份配置里）。
  //   判定用 archive.warehouseUsage（单一真源）→ 该 uid 的 slotIds 去掉**本槽**后还有别的即冲突。
  //   2026-11-21：AI 号（aiPlayer === true）跳过本判定 —— 用户裁定"AI 号物品不限量，可同时装多个相同物品"。
  function exclusivityDetails(archive, slotId, loadout, aiPlayer) {
    if (aiPlayer === true) return [];
    const usage = archiveMod.warehouseUsage(archive);
    const out = [];
    for (const uid of loadoutMod.referencedUidsOf(loadout)) {
      const entry = usage[uid];
      const others = (entry && Array.isArray(entry.slotIds) ? entry.slotIds : []).filter((id) => id !== slotId);
      if (others.length > 0) {
        out.push(detailOf('item_in_use',
          `物品 ${uid} 已被配置 ${others.join('、')} 使用：一件物品同时只能装配到一份配置（请先在那边替换或拆卸）`, uid));
      }
    }
    return out;
  }

  // D-160 的非出战槽"允许不完整"= 只容忍**缺失类**错误；引用类错误（悬挂引用/未装配/类别不符/
  //   未知模板…）在任何情况下都必须拒绝。判定不写死文案：直接用 loadoutMissingDetails 的 {path,message} 抵消。
  function hardErrorsOf(validationErrors, missing) {
    const tolerated = new Set(archiveMod.loadoutMissingDetails(missing).map((d) => `${d.path}|${d.message}`));
    return (validationErrors || []).filter((d) => !tolerated.has(`${d.path}|${d.message}`));
  }

  /* ---------- 注册事务（§5.3：注册即默认配置 + 必有出战） ---------- */

  // 冻结默认快照 → journal `account.created`（含 starter 仓库 + 三个槽）→ apply 档案。auth.register 调用本方法。
  // D-159（用户 2026-09-22 拍板）：注册即发 starter（服务端权威仓库 + 已装配配置写进 slot1），
  //   并**建满 3 个槽**（slot1 完整出战；slot2/slot3 空槽，无快照 —— D-160 非出战槽允许不完整）。
  //   显式传入 loadout（如管理端 bot 注入）时**不发放 starter**，退回旧的单槽路径。
  async function createPlayerArchive(input) {
    const o = input || {};
    try {
      const explicit = o.loadout !== undefined && o.loadout !== null;
      const useStarter = !explicit && o.isBot !== true;
      let starter = null;
      let loadout;
      if (useStarter) {
        starter = starterMod.buildStarter({ publicId: o.publicId, playerId: o.playerId, logger: log });
        if (!starter || !starter.ok) return fail('store_internal', '新手套装生成失败（starter 不可用）');
        loadout = starter.loadout;
      } else {
        loadout = explicit ? o.loadout : buildDefaultLoadout();
      }
      const warehouse = starter ? starter.warehouse : o.warehouse;
      const v = validateLoadoutOf(loadout, { warehouse, tier: o.tier });
      if (!v.ok) return fail('loadout_invalid', '默认出战配置不合法（服务端构造异常）', v.errors);
      // 缺口 1：带 warehouse 校验通过时，把该镜像中**本配置引用到的插件项**随快照一起冻结
      const snapshot = store.freezeSnapshot(loadout, versions, { warehouse });
      if (!snapshot || !snapshot.hash) return fail('store_internal', '默认出战配置冻结失败（快照库不可用）');
      const slotId = archiveMod.slotIdOf(store.config || {}, 1);
      const slotSpec = {
        slotId,
        name: o.slotName === undefined ? DEFAULT_SLOT_NAME : o.slotName,
        snapshotHash: snapshot.hash,
        configHash: snapshot.configHash,
        versions,
        warehouseVerified: v.warehouseVerified,
      };
      const archive = await store.createAccount({
        playerId: o.playerId,
        publicId: o.publicId,
        nickname: o.nickname,
        auth: o.auth,
        at: Number.isInteger(o.at) ? o.at : nowFn(),
        tier: o.tier,
        points: o.points,
        flags: o.flags,
        isBot: o.isBot,
        slot: starter ? undefined : slotSpec,
        // D-159/D-160：starter 路径建满 3 槽（空槽只带 loadout 正文，不带快照）
        slots: starter ? [
          slotSpec,
          { slotId: archiveMod.slotIdOf(store.config || {}, 2), name: '配置2', loadout: archiveMod.emptyIncompleteLoadout() },
          { slotId: archiveMod.slotIdOf(store.config || {}, 3), name: '配置3', loadout: archiveMod.emptyIncompleteLoadout() },
        ] : undefined,
        // D-159（独立审查 F-1 修复）：**校验所用仓库必须与落档仓库一致** ——
        //   starter 路径用 starter 的仓库；显式 loadout 路径用调用方传入的 `o.warehouse`
        //   （这是**服务端内部缝**：HTTP 注册路由从不传 loadout，故客户端无法借此注入物品）。
        //   修前只传 `starter.warehouse`，显式路径下入参 warehouse 被静默丢弃 → 档案仓库为空、
        //   该配置的插件引用在档案侧永久悬空（`GET /me/warehouse` 与 `usage` 自相矛盾）。
        warehouse: starter ? starter.warehouse : (o.warehouse || undefined),
        aiLibrary: starter ? starter.aiLibrary : undefined,
      });
      if (!archive) return fail('store_write_failed', '注册档案落盘失败');
      const active = archiveMod.activeSlot(archive);
      logWrite('createPlayerArchive', {
        playerId: archive.playerId, slotId: active ? active.slotId : null, snapshotHash: snapshot.hash,
        starter: !!starter, starterSeed: starter ? starter.seed : null,
      });
      return ok({
        archive,
        snapshot: snapshotView(snapshot),
        slot: active ? configView(active) : null,
        slots: archive.configs.slots.map(slotBrief),
        playerId: archive.playerId,
        publicId: archive.publicId,
        nickname: archive.nickname,
        tier: archive.progress.tier,
        points: archive.rating.points,
        activeSlotId: archive.configs.activeSlotId,
        starter: starter ? {
          issued: true,
          seed: starter.seed,
          counts: starter.stats.counts,
          roleSlotCount: starter.stats.roleSlotCount,
          plugins: starter.stats.plugins.map((p) => ({ id: p.id, targetUid: p.targetUid, slotIndex: p.slotIndex })),
          aiId: starter.stats.aiId,
        } : { issued: false },
      });
    } catch (err) {
      return toFailure(err, log, 'createPlayerArchive');
    }
  }

  /* ---------- 视图 ---------- */

  // GET /me：段位/积分/未读/槽位列表（§10.2）
  async function getSummary(playerId) {
    try {
      const archive = await requireArchive(playerId);
      log.trace('store', 'store.read', 'account.getSummary', { playerId });
      return ok(archiveMod.summaryOf(archive));
    } catch (err) {
      return toFailure(err, log, 'getSummary');
    }
  }

  // GET /me/configs：3 套配置全文 + 出战标记 + 槽位上限
  async function listConfigs(playerId) {
    try {
      const archive = await requireArchive(playerId);
      log.trace('store', 'store.read', 'account.listConfigs', { playerId });
      return ok({
        slots: archive.configs.slots.map(configView),
        activeSlotId: archive.configs.activeSlotId,
        activeSnapshotHash: archive.configs.activeSnapshotHash,
        maxSlots: maxSlotsOf(store),
        unverifiedLoadout: !!archive.flags.unverifiedLoadout,
      });
    } catch (err) {
      return toFailure(err, log, 'listConfigs');
    }
  }

  /* ---------- 配置槽（§5.3 / D-131） ---------- */

  // POST /me/configs：新建槽（**D-160 起默认建空槽**，不再复制出战配置；出战仍由 activate 决定）
  async function createSlot(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      const ai = aiPlayerOf(archive); // 2026-11-21：AI 号 → 跳过同配置去重 + 跨配置独占
      let loadout = null;
      let warehouseVerified = false;
      if (o.loadout !== undefined && o.loadout !== null) {
        // D-163：先按 uid 从权威仓库解析（身份/数值），再判结构；落盘的永远是**解析后**的正文
        const r = await resolveLoadoutOf(o.playerId, o.loadout, o.warehouse, ai);
        if (!r.ok) return fail('loadout_invalid', '出战配置含无效物品引用（物品必须来自本人仓库）', r.details);
        // D-172 ④：草稿 AI 不得被配置引用（窄规则）
        const draftDetails = draftAiDetails(archive, r.loadout);
        if (draftDetails.length > 0) return fail('ai_is_draft', '草稿 AI 不能被出战配置引用', draftDetails);
        const missing = archiveMod.loadoutMissingOf(r.loadout);
        if (missing.length > 0) {
          return fail('loadout_invalid', '新槽可留空（不传 loadout 即建空槽）；要写入的内容必须完整',
            archiveMod.loadoutMissingDetails(missing));
        }
        const v = validateLoadoutOf(r.loadout, { warehouse: r.warehouse, tier: tierFor(archive, o), allowDuplicateRefs: ai });
        const hard = hardErrorsOf(v.errors, missing);
        if (hard.length > 0) return fail('loadout_invalid', '出战配置不合法', hard);
        const dup = exclusivityDetails(archive, null, r.loadout, ai);
        if (dup.length > 0) return fail('item_in_use', '物品已被其它配置使用', dup);
        loadout = r.loadout;
        warehouseVerified = r.warehouse !== null;
      }
      const res = await store.createConfigSlot({
        playerId: o.playerId,
        loadout: loadout === null ? undefined : loadout,
        name: o.name,
        activate: false,
        versions,
        warehouseVerified,
        warehouse: o.warehouse, // 缺口 1：随快照冻结本配置引用到的插件项
      });
      logWrite('createSlot', { playerId: o.playerId, slotId: res.slot.slotId, empty: res.snapshot === null });
      return ok({
        slotId: res.slot.slotId,
        slot: configView(res.slot),
        slots: res.archive.configs.slots.map(slotBrief),
        activeSlotId: res.archive.configs.activeSlotId,
        snapshot: res.snapshot ? snapshotView(res.snapshot) : null,
      });
    } catch (err) {
      return toFailure(err, log, 'createSlot');
    }
  }

  // PUT /me/configs/:slotId：校验 → 冻结快照 → 落盘（乐观锁 baseUpdatedAt 冲突 → config_conflict）
  // D-160：**非出战槽允许不完整**（角色/技能/AI 可缺，插槽可空）——此时不冻结快照、loadout 正文随记录落盘；
  //   出战槽仍要求完整（不完整 → loadout_invalid + 逐位置 details）。
  async function saveConfig(input) {
    const o = input || {};
    try {
      if (!o.loadout || typeof o.loadout !== 'object' || Array.isArray(o.loadout)) {
        return fail('bad_request', '缺少 loadout（必须是对象 {role, skills[3], ai}）', [detailOf('bad_request', 'loadout 必须是对象', 'loadout')]);
      }
      const archive = await requireArchive(o.playerId);
      const ai = aiPlayerOf(archive); // 2026-11-21：AI 号 → 同配置去重 / 跨配置独占 均跳过
      const slot = archiveMod.findSlot(archive, o.slotId);
      if (!slot) return fail('slot_not_found', `槽 ${o.slotId} 不存在`);
      const isActive = archive.configs.activeSlotId === slot.slotId;
      // D-163：① 物品身份/数值一律解析自权威仓库；② 跨配置独占；③ 只容忍"缺失类"错误
      const r = await resolveLoadoutOf(o.playerId, o.loadout, o.warehouse, ai);
      if (!r.ok) return fail('loadout_invalid', '出战配置含无效物品引用（物品必须来自本人仓库）', r.details);
      const resolvedLoadout = r.loadout;
      // D-172 ④：草稿 AI 不得被配置引用（保存与出战两条路径都拦）
      const draftDetails = draftAiDetails(archive, resolvedLoadout);
      if (draftDetails.length > 0) return fail('ai_is_draft', '草稿 AI 不能被出战配置引用', draftDetails);
      const dup = exclusivityDetails(archive, slot.slotId, resolvedLoadout, ai);
      if (dup.length > 0) return fail('item_in_use', '物品已被其它配置使用', dup);
      const missing = archiveMod.loadoutMissingOf(resolvedLoadout);
      let warehouseVerified = false;
      if (missing.length > 0) {
        if (isActive) {
          return fail('loadout_invalid', '出战配置必须完整（角色 + 恰 3 技能 + AI；允许插槽为空）',
            archiveMod.loadoutMissingDetails(missing));
        }
        // 非出战槽：结构上允许不完整，但**引用类**错误仍必须拒绝（修前整段校验被跳过 → 悬挂插件引用可落盘）
        const vInc = validateLoadoutOf(resolvedLoadout, { warehouse: r.warehouse, tier: tierFor(archive, o), allowDuplicateRefs: ai });
        const hardInc = hardErrorsOf(vInc.errors, missing);
        if (hardInc.length > 0) return fail('loadout_invalid', '出战配置不合法', hardInc);
      } else {
        const v = validateLoadoutOf(resolvedLoadout, {
          warehouse: r.warehouse, tier: tierFor(archive, o), allowDuplicateRefs: ai,
        });
        if (!v.ok) return fail('loadout_invalid', '出战配置不合法', v.errors);
        warehouseVerified = v.warehouseVerified;
      }
      const res = await store.saveConfigSlot({
        playerId: o.playerId,
        slotId: slot.slotId,
        loadout: resolvedLoadout, // D-163：落盘/冻结的是**解析自权威仓库**的正文（客户端数值一律丢弃）
        name: o.name,
        baseUpdatedAt: o.baseUpdatedAt,
        activate: o.activate === true,
        versions,
        warehouseVerified,
        warehouse: o.warehouse, // 缺口 1：随快照冻结本配置引用到的插件项（重启/淘汰后不再依赖进程内镜像）
      });
      logWrite('saveConfig', {
        playerId: o.playerId, slotId: slot.slotId,
        snapshotHash: res.snapshot ? res.snapshot.hash : null, incomplete: missing.length > 0,
      });
      return ok({
        slotId: res.slot.slotId,
        slot: configView(res.slot),
        slotUpdatedAt: res.slot.updatedAt,
        slots: res.archive.configs.slots.map(slotBrief),
        activeSlotId: res.archive.configs.activeSlotId,
        activeSnapshotHash: res.archive.configs.activeSnapshotHash,
        snapshot: res.snapshot ? snapshotView(res.snapshot) : null,
        complete: missing.length === 0,
        missing,
        unverifiedLoadout: !!res.archive.flags.unverifiedLoadout,
      });
    } catch (err) {
      return toFailure(err, log, 'saveConfig');
    }
  }

  // POST /me/configs/:slotId/activate：唯一出战（同步 activeSnapshotHash）
  async function activateConfig(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      const ai = aiPlayerOf(archive); // 2026-11-21：AI 号出战时不判跨配置独占
      const slot = archiveMod.findSlot(archive, o.slotId);
      if (!slot) return fail('slot_not_found', `槽 ${o.slotId} 不存在`);
      // D-172 ④：出战前再判一次"引用了草稿 AI"（历史数据可能是在草稿态之前存下的）
      const draftDetails = draftAiDetails(archive, slot.loadout);
      if (draftDetails.length > 0) return fail('ai_is_draft', '草稿 AI 不能被设为出战', draftDetails);
      // D-163：出战前再判一次跨配置独占（历史数据可能是在独占规则生效前存下的）
      const dup = exclusivityDetails(archive, slot.slotId, slot.loadout, ai);
      if (dup.length > 0) return fail('item_in_use', '物品已被其它配置使用', dup);
      const res = await store.activateConfigSlot({ playerId: o.playerId, slotId: o.slotId });
      logWrite('activateConfig', { playerId: o.playerId, slotId: o.slotId, snapshotHash: res.archive.configs.activeSnapshotHash });
      return ok({
        activeSlotId: res.archive.configs.activeSlotId,
        activeSnapshotHash: res.archive.configs.activeSnapshotHash,
        slot: configView(res.slot),
        slots: res.archive.configs.slots.map(slotBrief),
      });
    } catch (err) {
      return toFailure(err, log, 'activateConfig');
    }
  }

  // DELETE /me/configs/:slotId：默认槽 / 出战槽 → slot_locked（§5.3）
  async function deleteSlot(input) {
    const o = input || {};
    try {
      // 先校验 playerId 与档案存在；默认槽/出战槽/不存在由 store 的写队列内判定
      await requireArchive(o.playerId);
      const res = await store.deleteConfigSlot({ playerId: o.playerId, slotId: o.slotId });
      logWrite('deleteSlot', { playerId: o.playerId, slotId: o.slotId });
      return ok({
        deleted: o.slotId,
        slots: res.archive.configs.slots.map(slotBrief),
        activeSlotId: res.archive.configs.activeSlotId,
        activeSnapshotHash: res.archive.configs.activeSnapshotHash,
      });
    } catch (err) {
      return toFailure(err, log, 'deleteSlot');
    }
  }

  /* ---------- D-159：服务端权威仓库（真源读取 + 装配/拆卸） ---------- */

  // GET /me/warehouse：**真源**（四桶 + usage「装配于配置几」+ caps + counts）
  //   2026-11-22：插件桶在出口补 `family` + `familyVersions`（同类型不同点数 = 同一件物品，
  //   名字里不再带点数 → 点数与各版数值差异只在详情面板里读；旧存档不需要回写）。
  async function getWarehouse(playerId) {
    try {
      const view = await store.getWarehouse(playerId);
      log.trace('store', 'store.read', 'account.getWarehouse', { playerId });
      // 2026-11-23：仓库出口也走读取时派生（角色五维 / 技能 params / 插件词条），
      //   使改 server/data/*.json 后仓库详情与面板/战斗同步变化；返回新对象，不回写存储层。
      //   插件桶同时补 family/familyVersions（decorateWarehouseBuckets 内调用 decoratePluginItem）。
      const buckets = itemsMod.decorateWarehouseBuckets(view.warehouse.buckets || {});
      return ok({
        buckets,
        usage: view.usage,
        caps: view.caps,
        counts: view.counts,
        starterIssued: view.starterIssued,
      });
    } catch (err) {
      return toFailure(err, log, 'getWarehouse');
    }
  }

  // 装配拒绝码 → 玩家可读文案（服务端原文进 details 供诊断；前端仍应做类型预过滤，R-5）
  function pluginRejectMessageOf(res) {
    const map = {
      slot_type_mismatch: '插件类型与插槽不匹配（只能装同类型插件）',
      slot_occupied: '该插槽已装配插件，请先拆卸',
      points_exceeded: '角色插件点数不足',
      plugin_equipped: '该插件已装配在其他位置',
      item_missing: '目标物品或插件不在仓库中',
      tier_locked: '物品解锁段位高于当前段位',
    };
    return map[res.code] || res.message || res.code;
  }

  // POST /me/warehouse/assemble：core/items 纯函数校验（单点真源）→ 落增量记录（journal 可重演）
  async function assemblePlugin(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      const view = await store.getWarehouse(o.playerId);
      // allowMultiSlot（2026-11-21，AI 号专用）：同一件插件可以同时装进多个槽 —— 跳过 `plugin_equipped`。
      //   普通玩家（false）行为不变；`slot_type_mismatch`/`slot_occupied`/`points_exceeded` 仍照旧拦。
      const res = itemsMod.assemble(view.warehouse, {
        targetUid: o.targetUid, pluginUid: o.pluginUid, slotIndex: o.slotIndex, tier: tierFor(archive, o),
        allowMultiSlot: aiPlayerOf(archive),
      });
      if (!res.ok) {
        return fail(res.code, pluginRejectMessageOf(res), [
          { path: 'slotIndex', code: res.code, message: res.message || res.code },
        ]);
      }
      const applied = await store.applyWarehouseChange({
        playerId: o.playerId, op: 'assemble',
        targetUid: o.targetUid, slotIndex: o.slotIndex, pluginUid: o.pluginUid,
      });
      logWrite('assemblePlugin', {
        playerId: o.playerId, targetUid: o.targetUid, pluginUid: o.pluginUid, slotIndex: o.slotIndex,
      });
      return ok({
        warehouse: applied.warehouse, usage: applied.usage, counts: applied.counts, caps: applied.caps,
      });
    } catch (err) {
      return toFailure(err, log, 'assemblePlugin');
    }
  }

  // POST /me/warehouse/disassemble：空槽/悬挂引用 → 404 slot_empty / plugin_missing（core 口径）
  async function disassemblePlugin(input) {
    const o = input || {};
    try {
      await requireArchive(o.playerId);
      const view = await store.getWarehouse(o.playerId);
      const res = itemsMod.disassemble(view.warehouse, { targetUid: o.targetUid, slotIndex: o.slotIndex });
      if (!res.ok) {
        return fail(res.code, pluginRejectMessageOf(res), [
          { path: 'slotIndex', code: res.code, message: res.message || res.code },
        ]);
      }
      const applied = await store.applyWarehouseChange({
        playerId: o.playerId, op: 'disassemble', targetUid: o.targetUid, slotIndex: o.slotIndex,
      });
      logWrite('disassemblePlugin', { playerId: o.playerId, targetUid: o.targetUid, slotIndex: o.slotIndex });
      return ok({
        warehouse: applied.warehouse, usage: applied.usage, counts: applied.counts, caps: applied.caps,
      });
    } catch (err) {
      return toFailure(err, log, 'disassemblePlugin');
    }
  }

  /* ---------- D-187：分解（删除仓库物品）；D-186：选定「当前显示哪份配置」 ---------- */

  // 单次分解的物品数上限（与开包同量级，纯请求防护常量）
  const DISMANTLE_MAX = 100;

  // POST /me/warehouse/dismantle：体 `{uids:[…]}`。
  //   **无产出**（用户 2026-10-05 裁定：「先只删除，产出待定」）——所以这里**不**生成任何物品，
  //   响应只回带删除后的仓库视图。三类拒绝（全部在**落盘之前**判完，保证"拒绝 = 零写入"）：
  //     ① 不可分解的桶（`aiNode`/`package`，用户 Q16）→ 409 `item_not_dismantlable`
  //     ② 被任何配置引用（D-163 的 `item_in_use` 同码同义）→ 409 `item_in_use`
  //     ③ 仍装配在别人插槽里（`equipped===true`）→ 409 `plugin_equipped`
  //   uid 不存在 → 404 `item_missing`。
  async function dismantleItems(input) {
    const o = input || {};
    try {
      await requireArchive(o.playerId);
      const uids = Array.isArray(o.uids) ? o.uids : null;
      if (!uids || uids.length === 0 || uids.length > DISMANTLE_MAX) {
        return fail('bad_request', `uids 必须是 1..${DISMANTLE_MAX} 个物品 uid 的数组`);
      }
      if (uids.some((u) => typeof u !== 'string' || u === '')) {
        return fail('bad_request', 'uids 每项必须是非空字符串');
      }
      if (new Set(uids).size !== uids.length) {
        return fail('bad_request', 'uids 存在重复 uid');
      }
      const view = await store.getWarehouse(o.playerId);
      // 逐条判定，**全部通过才落盘**（collect-then-apply：避免"删了一半才发现不合法"）
      const details = [];
      const usage = view.usage || {};
      for (const uid of uids) {
        const found = archiveMod.findWarehouseItem(view.warehouse, uid);
        if (!found) {
          // 删除语义下"没这件东西"是 **404**，故用**专属码** `item_not_found`
          //   （不复用装配路径的 `item_missing`：那个码在接口契约里固定是 409，
          //    改它会同时改掉装配/拆卸两个已文档化的端点 —— 见 docs/interfaces.md §2）。
          details.push(detailOf('item_not_found', `物品不在仓库: ${uid}`, 'uids'));
          continue;
        }
        if (!archiveMod.isDismantlableKind(found.item.kind)) {
          details.push(detailOf('item_not_dismantlable',
            `${found.item.kind} 不可分解（AI 节点与包不可分解）: ${uid}`, 'uids'));
          continue;
        }
        const usedBy = usage[uid] && Array.isArray(usage[uid].slotIds) ? usage[uid].slotIds : [];
        if (usedBy.length > 0) {
          details.push(detailOf('item_in_use', `物品被配置使用中（${usedBy.join('、')}）: ${uid}`, 'uids'));
          continue;
        }
        if (found.item.equipped === true) {
          details.push(detailOf('plugin_equipped', `插件仍装配中，请先拆卸: ${uid}`, 'uids'));
          continue;
        }
      }
      if (details.length > 0) {
        // 错误码取**首个**违规项的码（details 里逐条写清原因，前端按行展示）
        return fail(details[0].code, '分解被拒绝（详见 details）', details);
      }
      const applied = await store.dismantleItems({ playerId: o.playerId, uids });
      logWrite('dismantleItems', { playerId: o.playerId, count: uids.length });
      return ok({
        dismantled: applied.dismantled,
        warehouse: applied.warehouse, usage: applied.usage, counts: applied.counts, caps: applied.caps,
      });
    } catch (err) {
      return toFailure(err, log, 'dismantleItems');
    }
  }

  // POST /me/configs/:slotId/select（D-186）：只改「主界面当前显示哪份配置」。
  //   **与 activate 完全分开**：不校验完整性、不动快照、不改出战槽。
  //   槽不存在 → 404 `slot_not_found`（路径参数由 HTTP 层传入）。
  async function selectViewedSlot(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      if (!archiveMod.findSlot(archive, o.slotId)) {
        return fail('slot_not_found', `配置槽 ${o.slotId} 不存在`);
      }
      const res = await store.setViewedSlot({ playerId: o.playerId, slotId: o.slotId });
      logWrite('selectViewedSlot', { playerId: o.playerId, slotId: o.slotId });
      return ok({ viewedSlot: res.viewedSlot });
    } catch (err) {
      return toFailure(err, log, 'selectViewedSlot');
    }
  }

  /* ---------- D-177：开包（消耗包 → 产出物品；服务端独占随机性，同 D-162） ---------- */

  // 包 uids 的入参上限（单次开包数量；与 record.recent 同量级，纯请求防护常量）
  const PACKAGE_OPEN_MAX = 100;

  // 玩家当前段位的包（品质 = 段位，D-176）；越界/缺失 → 回落 common（保守）
  function packageTierOf(archive) {
    const tier = archive && archive.progress ? archive.progress.tier : null;
    return archiveMod.TIERS.includes(tier) ? tier : 'common';
  }

  // POST /me/warehouse/open-package：体 `{packageUids:[…]}`。
  //   随机性归服务端（接口不设 seed 入参）——seed 由注入的 seedFactory 或 crypto 生成并回带（仅审计）。
  //   AI 节点包（openable=false）= 保留包：**正常返回但零产出**，响应带 `notice:'package_reserved'`（前端提示）。
  async function openPackages(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      const uids = Array.isArray(o.packageUids) ? o.packageUids : null;
      if (!uids || uids.length === 0 || uids.length > PACKAGE_OPEN_MAX) {
        return fail('bad_request', `packageUids 必须是 1..${PACKAGE_OPEN_MAX} 个包 uid 的数组`);
      }
      if (uids.some((u) => typeof u !== 'string' || u === '')) {
        return fail('bad_request', 'packageUids 每项必须是非空字符串');
      }
      if (new Set(uids).size !== uids.length) {
        return fail('bad_request', 'packageUids 存在重复 uid（一次开包每个包只能开一次）');
      }
      const view = await store.getWarehouse(o.playerId);
      const bucket = (view.warehouse.buckets && view.warehouse.buckets.package) || [];
      const byUid = new Map(bucket.map((p) => [p.uid, p]));
      const missing = uids.filter((u) => !byUid.has(u));
      if (missing.length > 0) {
        return fail('package_invalid', '待开的包不在仓库中（可能已被消耗）', missing.map((u) => (
          detailOf('package_invalid', `包不存在: ${u}`, 'packageUids')
        )));
      }
      const seed = typeof o.seed === 'number' && Number.isInteger(o.seed) && o.seed >= 1
        ? o.seed
        : (typeof o.seedFactory === 'function' ? o.seedFactory() : crypto.randomInt(1, 0x7fffffff));
      const rng = createRng(seed);
      const opened = [];
      const allItems = [];
      let reservedSeen = false;
      for (let i = 0; i < uids.length; i += 1) {
        const pkg = byUid.get(uids[i]);
        const res = itemsMod.withLogger(log).openPackage(rng.deriveStream(i, 'package'), pkg);
        if (!res.ok) return fail(res.code || 'package_invalid', res.message || '开包失败');
        if (res.reserved === true) reservedSeen = true;
        for (const it of res.items) allItems.push(it);
        opened.push({
          packageUid: pkg.uid, packageKind: pkg.packageKind, quality: pkg.quality,
          qualityPercent: pkg.qualityPercent, count: res.items.length,
          ...(res.reserved === true ? { notice: 'package_reserved' } : {}),
        });
      }
      const applied = await store.openPackages({
        playerId: o.playerId, consume: uids, items: allItems, seed,
      });
      logWrite('openPackages', {
        playerId: o.playerId, count: uids.length, items: allItems.length,
        reserved: reservedSeen, seed,
      });
      // 落档后 uid 可能被重映射（allocateGrantUids）→ 用**最终** items 覆盖逐包的 items，
      //   保证"响应 = journal = 档案"（与 /me/box 的 D-163 口径一致）。applied.items 保持入参顺序 1:1。
      let offset = 0;
      for (const rec of opened) {
        rec.items = applied.items.slice(offset, offset + rec.count);
        offset += rec.count;
      }
      return ok({
        seed,
        opened,
        items: applied.items,
        warehouse: applied.warehouse, usage: applied.usage, counts: applied.counts, caps: applied.caps,
        ...(reservedSeen ? { notice: 'package_reserved' } : {}),
      });
    } catch (err) {
      return toFailure(err, log, 'openPackages');
    }
  }

  /* ---------- D-161：AI 库；D-172：可编辑 + 草稿态 + 双校验 ---------- */

  function aiBrief(ai) {
    const bp = ai.blueprint === undefined ? null : ai.blueprint;
    return {
      aiId: ai.aiId,
      name: ai.name,
      program: deepClone(ai.program),
      // D-178：积木蓝图（编辑器源）+ 高亮映射 + 编译器版本；`blueprint=null` = 旧版程序（编辑器视为不可编辑）
      blueprint: bp === null ? null : deepClone(bp),
      compilerVersion: ai.compilerVersion === undefined ? null : ai.compilerVersion,
      // D-178：AST 路径 → 积木节点 uid 的高亮映射（查看器据此把帧内 aiTrace 投影成积木层；管理员才看底层）
      traceMap: ai.traceMap === undefined || ai.traceMap === null ? null : deepClone(ai.traceMap),
      slotCount: bp ? blueprintMod.statsOf(bp).slots : null,
      createdAt: ai.createdAt === undefined ? null : ai.createdAt,
      updatedAt: ai.updatedAt === undefined ? null : ai.updatedAt,
      // D-172：`ready`（正式，可被配置选中）| `draft`（草稿，校验未通过时暂存；旧档案无该字段 → ready）
      status: archiveMod.aiStatusOf(ai),
    };
  }

  /* ---------- D-178：积木蓝图的编译 / 占用校验 / 节点库存 ---------- */

  // 编译蓝图（纯函数）→ { ok, program, traceMap, compilerVersion, slotCount, stats } | { ok:false, details }
  function compileBlueprintOf(blueprint) {
    const r = blueprintMod.compileBlueprint(blueprint);
    if (!r.ok) {
      return {
        ok: false,
        details: (r.errors || []).map((e) => detailOf(e.code, e.message, e.path)),
      };
    }
    return {
      ok: true, program: r.program, traceMap: r.traceMap,
      compilerVersion: blueprintMod.limits.blueprintVersion, slotCount: r.slotCount, stats: r.stats,
    };
  }

  // 仓库里的节点拥有量（nodeId → count）
  function ownedNodesOf(archive) {
    const out = {};
    const stacks = (archive && archive.warehouse && archive.warehouse.buckets && archive.warehouse.buckets.aiNode) || [];
    for (const st of Array.isArray(stacks) ? stacks : []) {
      if (!st || typeof st.nodeId !== 'string') continue;
      const c = Number.isInteger(st.count) && st.count > 0 ? st.count : 1;
      out[st.nodeId] = (out[st.nodeId] || 0) + c;
    }
    return out;
  }

  // 蓝图占用量（nodeId → count）：只统计 `ready` 条目（草稿不占用，D-178⑨）
  function usedNodesOf(ais) {
    const out = {};
    for (const ai of Array.isArray(ais) ? ais : []) {
      if (!ai || archiveMod.aiStatusOf(ai) !== 'ready' || !ai.blueprint) continue;
      const stats = blueprintMod.statsOf(ai.blueprint);
      for (const [nodeId, n] of Object.entries(stats.byNode || {})) out[nodeId] = (out[nodeId] || 0) + n;
    }
    return out;
  }

  /* ---------- 2026-11-22：16 积木的**数量配额**（node_quota） ----------
     口径（用户拍板）：AI 节点只限制玩家能写出什么样的 AI，所以**统计玩家实际使用的积木数量**，
     不统计后端编译产物的节点数。权威计数在编辑器（积木实例数），随 AI 一起提交 `nodeCounts`；
     `program.ui.nodeCounts` 是同一份数的持久化副本（编辑器每次保存都会写）。
     服务端做两件事：① 声明数 ≤ 仓库拥有数（主判定）；② 廉价健全性检查（防明显少报，见 astStructuralCounts）。 */
  const NODE_META = Object.create(null);
  for (const n of blueprintMod.catalog()) NODE_META[n.id] = n;   // 16 个节点（含 unlimited 标记）
  const NODE_COUNT_MAX = 128;                                    // 单类型计数上限（与积木总数上限同量级）
  // 健全性检查覆盖的类型：AST 里认得出、且"编译产物只会更多不会更少"的结构
  //   （mark/jump 编译期被重写成 PC 状态机 → AST 里认不出，故不在此列，见报告"局限"）
  const NODE_SANITY_KEYS = Object.freeze(['if', 'loop', 'ifloop', 'brk', 'random', 'facing', 'gap', 'hp_self', 'hp_foe']);

  // 请求/存档里的 nodeCounts 清洗：只收目录里"有数量"的类型，夹到上限，丢非法值
  function sanitizeNodeCounts(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
      const meta = NODE_META[k];
      if (!meta || meta.unlimited === true) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      out[k] = Math.min(NODE_COUNT_MAX, Math.floor(n));
    }
    return out;
  }

  // 声明数：请求体 nodeCounts ∪ 程序里持久化的 program.ui.nodeCounts（逐类型取大 → 挡"换一边少报"）
  function declaredNodeCounts(bodyCounts, program) {
    const out = sanitizeNodeCounts(program && program.ui ? program.ui.nodeCounts : null);
    const fromBody = sanitizeNodeCounts(bodyCounts);
    for (const [k, v] of Object.entries(fromBody)) out[k] = Math.max(out[k] || 0, v);
    return out;
  }

  /* 从**编辑器积木树**（program.ui.root）复算每种积木的实际个数 —— 服务端能拿到的最接近"玩家放了几个"的口径。
     规则与 public/ui/ai-model.js 的 countBlocks 一致：
       · hp 积木按 who 参数分 hp_self / hp_foe；
       · 根上一层的「无限循环」（mode=forever）是程序入口的固定外壳，不是玩家放的积木 → 不计；
       · 只认 16 个节点 id（原始语句/原始条件等只读节点没有配额）。 */
  function blocksFromUiTree(program) {
    const root = program && program.ui && Array.isArray(program.ui.root) ? program.ui.root : null;
    if (!root) return null;                       // 没有 UI 树（旧程序/机器人注入）→ 无法复算
    const out = {};
    const add = (id) => { if (id) out[id] = (out[id] || 0) + 1; };
    const idOf = (n) => {
      if (!n || typeof n.t !== 'string') return null;
      if (n.t === 'hp') return n.p && n.p.who === 'foe' ? 'hp_foe' : 'hp_self';
      return Object.prototype.hasOwnProperty.call(NODE_META, n.t) ? n.t : null;
    };
    const visit = (n, isRootChild) => {
      if (!n || typeof n !== 'object') return;
      // 根上一层的「无限循环」= 程序入口的固定外壳：**不计数，但里面的积木照常往下数**
      const shell = !!(isRootChild && n.t === 'loop' && n.p && n.p.mode === 'forever');
      if (!shell) add(idOf(n));
      if (n.cond && Array.isArray(n.cond.items)) for (const it of n.cond.items) visit(it && it.node, false);
      if (n.slots && typeof n.slots === 'object') {
        for (const k of Object.keys(n.slots)) for (const c of (n.slots[k] || [])) visit(c, false);
      }
    };
    for (const n of root) visit(n, true);
    return out;
  }

  // 表达式里出现过的快照路径（健全性检查用；只看 get 节点）
  function pathsOfExpr(e, out) {
    const acc = out || [];
    if (!e || typeof e !== 'object') return acc;
    if (Array.isArray(e)) { for (const x of e) pathsOfExpr(x, acc); return acc; }
    if (e.type === 'get' && typeof e.path === 'string') acc.push(e.path);
    for (const k of Object.keys(e)) {
      if (k === 'type' || k === 'path') continue;
      const v = e[k];
      if (v && typeof v === 'object') pathsOfExpr(v, acc);
    }
    return acc;
  }
  function isGapExpr(e) {
    return !!e && e.type === 'arith' && e.op === '-' && e.left && e.left.type === 'get' && e.left.path === 'enemy.x'
      && e.right && e.right.type === 'get' && e.right.path === 'self.x';
  }

  /* 编译产物里的结构节点计数（**廉价健全性检查**用，不是主判定）：
     · if / loop / brk / random 是结构语句，1 个积木至少产出 1 个（编辑器的 if 还可能被「释放技能」
       与标记状态机额外展开 → AST 只会更多）；
     · facing / gap / hp_self / hp_foe 按条件里出现的快照路径认（`self.hp` 也会出现在「技能可用」里 →
       同样只会更多）。
     因此判据只能是 `声明数 > AST 数` = 明显少报；反过来永远不误杀合法程序。 */
  function astStructuralCounts(program) {
    const c = { if: 0, loop: 0, ifloop: 0, brk: 0, random: 0, facing: 0, gap: 0, hp_self: 0, hp_foe: 0 };
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n.type === 'if') { c.if += 1; visit(n.cond); visit(n.then); visit(n.else); return; }
      if (n.type === 'loop') {
        c.loop += 1;
        if (!(n.cond && n.cond.type === 'literal' && n.cond.value === true)) c.ifloop += 1;
        visit(n.cond); visit(n.body); return;
      }
      if (n.type === 'random') { c.random += 1; visit(n.prob); visit(n.then); visit(n.else); return; }
      if (n.type === 'break') { c.brk += 1; return; }
      if (n.type === 'cmp') {
        const paths = pathsOfExpr(n);
        if (paths.includes('self.facing')) c.facing += 1;
        if (isGapExpr(n.left) || isGapExpr(n.right)) c.gap += 1;
        if (paths.includes('self.hp')) c.hp_self += 1;
        if (paths.includes('enemy.hp')) c.hp_foe += 1;
        return;
      }
      for (const k of Object.keys(n)) {
        if (k === 'type') continue;
        const v = n[k];
        if (v && typeof v === 'object') visit(v);
      }
    };
    visit(program && program.body);
    return c;
  }

  /* 配额判定：返回 { details, reasons }（reasons 只进服务端日志，玩家只看到「节点不足」）。
     判定链（主 → 辅）：
       ① 需要的数量 need = max(声明 nodeCounts, program.ui 树复算) —— 树复算挡住"只改计数不改树"；
       ② need ≤ 仓库拥有数（主判定，超了就是 node_quota）；
       ③ 廉价健全性检查：编译产物里的结构节点数**不应少于** need（声称 3 个 if，AST 里至少要有 3 个
          if 结构）。AST 侧只会比积木侧多（「释放技能」展开、标记状态机重写、根上主循环），
          所以这条只用来挡"明显多报/结构对不上"，不会误杀合法程序。 */
  function nodeQuotaOf(archive, program, bodyCounts) {
    const declared = declaredNodeCounts(bodyCounts, program);
    const tree = blocksFromUiTree(program) || {};
    const owned = ownedNodesOf(archive);
    const ast = astStructuralCounts(program);
    const need = { ...declared };
    for (const [k, v] of Object.entries(sanitizeNodeCounts(tree))) need[k] = Math.max(need[k] || 0, v);
    const details = [];
    const reasons = [];
    // 段位门控（2026-11-22）：积木有段位，玩家只能用自己段位及以下的积木。
    // 段位缺失（老档案/开发号）按最低段位算，不因缺字段而提权。
    const tier = (archive && archive.progress && archive.progress.tier) || 'common';
    const unlockedBlocks = new Set(unlockMod.availableBlocks(tier));
    for (const [nodeId, n] of Object.entries(need)) {
      if (!unlockedBlocks.has(nodeId)) {
        reasons.push(`${nodeId}: 段位 ${tier} 未解锁`);
        details.push(detailOf('node_tier_locked', '该节点未解锁', `node:${nodeId}`));
        continue;
      }
      const own = owned[nodeId] || 0;
      if (n > own) {
        reasons.push(`${nodeId}: 需要 ${n}（声明 ${declared[nodeId] || 0} / 树 ${tree[nodeId] || 0}） > 拥有 ${own}`);
        details.push(detailOf('node_quota', '节点不足', `node:${nodeId}`));
        continue;
      }
      if (NODE_SANITY_KEYS.includes(nodeId) && n > (ast[nodeId] || 0)) {
        reasons.push(`${nodeId}: 需要 ${n} > 编译产物里的结构数 ${ast[nodeId] || 0}（对不上）`);
        details.push(detailOf('node_quota', '节点不足', `node:${nodeId}`));
      }
    }
    return { details, reasons, declared, tree, need, owned, ast };
  }

  // 配额不通过 → 统一信封（错误码 node_quota，提示只有一句「节点不足」）
  function nodeQuotaFailure(quota, op, playerId) {
    log.warn('store', 'store.write', `account.${op} 积木数量不足：${quota.reasons.join('；')}`, {
      op, playerId, declared: quota.declared,
    });
    // 段位未解锁优先报它（否则玩家看到「节点不足」会以为是数量问题）
    const tierLocked = (quota.details || []).some((d) => d && d.code === 'node_tier_locked');
    const quotaShort = (quota.details || []).some((d) => d && d.code === 'node_quota');
    if (tierLocked && !quotaShort) return fail('node_tier_locked', '该节点未解锁', quota.details);
    return fail('node_quota', '节点不足', quota.details);
  }

  // 跨 AI 独占校验：给定"结果态蓝图用量"不得超仓库拥有量。`excludeAiId` 用于编辑场景（先扣掉自身旧占用）
  function occupancyDetails(archive, ais, excludeAiId) {
    const owned = ownedNodesOf(archive);
    const usable = (Array.isArray(ais) ? ais : []).filter((x) => x && x.aiId !== excludeAiId);
    const used = usedNodesOf(usable);
    const details = [];
    for (const [nodeId, n] of Object.entries(used)) {
      const have = owned[nodeId] || 0;
      if (n > have) {
        const cat = blueprintMod.nodeById(nodeId);
        details.push(detailOf('ai_node_shortage',
          `节点「${cat ? cat.name : nodeId}」不足：共需 ${n} 个（含其它 AI 的占用），仓库只有 ${have} 个`, `node:${nodeId}`));
      }
    }
    return details;
  }

  // GET /me/ai/nodes：节点目录（静态）+ 我的拥有/占用/空闲（空闲 = 拥有 − 占用；派生量，不落库）
  async function aiNodes(playerId) {
    try {
      const arc = await requireArchive(playerId);
      const archive = arc;
      const view = await store.listAi(playerId);
      const owned = ownedNodesOf(archive);
      const used = usedNodesOf(view.items || []);
      // 段位门控（2026-11-22）：只把玩家段位及以下的积木给编辑器——高段位积木整项不下发，
      //   编辑器据此隐藏；服务端在保存/校验时再拦一次（node_tier_locked）。
      // 段位缺失按最低段位算。
      const tier = (archive && archive.progress && archive.progress.tier) || 'common';
      const allowed = new Set(unlockMod.availableBlocks(tier));
      const catalog = blueprintMod.catalog().filter((n) => allowed.has(n.id));
      const inventory = catalog.map((n) => {
        const own = owned[n.id] || 0;
        const use = used[n.id] || 0;
        return { nodeId: n.id, quality: n.quality, category: n.category, owned: own, used: use, free: own - use };
      });
      return ok({
        tier,
        catalog,
        presets: blueprintMod.presets(), // D-178：一键套用的示例蓝图（只用绿档节点）
        limits: blueprintMod.limits,
        inventory,
        counts: {
          ownedKinds: Object.keys(owned).length,
          ownedTotal: Object.values(owned).reduce((a, b) => a + b, 0),
          usedTotal: Object.values(used).reduce((a, b) => a + b, 0),
        },
      });
    } catch (err) {
      return toFailure(err, log, 'aiNodes');
    }
  }

  // D-172：程序对象的最低结构检查（名称/type 之外的第一道）——完整校验见 validateProgramOf
  function programShapeDetails(program) {
    if (!program || typeof program !== 'object' || Array.isArray(program) || program.type !== 'program') {
      return [detailOf('bad_request', 'program 必须是 {type:"program", version, body}', 'program')];
    }
    return null;
  }
  function aiNameDetails(name) {
    if (typeof name !== 'string' || name.trim() === '' || name.trim().length > AI_NAME_MAX) {
      return [detailOf('bad_request', `AI 名称需 1~${AI_NAME_MAX} 字符`, 'name')];
    }
    return null;
  }

  // D-172：**服务端唯一判据**——结构 + 合法性 + 段位门控（tier 取调用者档案，不接受客户端传，防伪造门控）
  //   返回 { ok:true, warnings, stats, programHash } | { ok:false, warnings, details }
  function validateProgramOf(program, tier) {
    const v = astMod.validate(program, tier);
    const warnings = Array.isArray(v.warnings) ? v.warnings : [];
    if (!v.ok) {
      return { ok: false, warnings, details: (v.errors || []).map((e) => detailOf(e.code, e.message, e.path)) };
    }
    return { ok: true, warnings, stats: astMod.statsOf(program), programHash: astMod.programHash(program) };
  }

  // GET /me/ai：库内条目 + 上限 + 被哪些配置引用（usage: aiId → [slotId]）
  async function listAi(playerId) {
    try {
      const view = await store.listAi(playerId);
      log.trace('store', 'store.read', 'account.listAi', { playerId });
      const items = (view.items || []).map(aiBrief);
      return ok({
        items,
        count: items.length,
        max: view.max,
        usage: view.usage || {},
        draftCount: items.filter((x) => x.status === 'draft').length, // D-172：界面直接显示草稿数
      });
    } catch (err) {
      return toFailure(err, log, 'listAi');
    }
  }

  // POST /me/ai：命名保存（上限 100 → 409 ai_limit）。
  //   D-172 收紧：`status` 缺省 / `ready` 时**必须完整校验通过**（失败 400 ai_invalid + details），
  //   这样库里不可能存进"校验不通过却标成正式"的 AI；`status='draft'` 只做结构检查（供编辑器暂存）。
  async function createAi(input) {
    const o = input || {};
    try {
      const status = o.status === 'draft' ? 'draft' : 'ready';
      const nameDetails = aiNameDetails(o.name);
      if (nameDetails) return fail('bad_request', `AI 名称需 1~${AI_NAME_MAX} 字符`, nameDetails);
      // D-178：优先走积木蓝图（服务端编译 → 冻结 AST）；无蓝图时退回 program（旧路径/机器人注入）
      const hasBp = o.blueprint !== undefined && o.blueprint !== null;
      let compiled = null;
      if (hasBp) {
        compiled = compileBlueprintOf(o.blueprint);
        if (!compiled.ok) return fail('ai_invalid', '蓝图不合法，无法保存（可先「存为草稿」）', compiled.details);
      }
      const program = compiled ? compiled.program : o.program;
      const shapeDetails = programShapeDetails(program);
      if (shapeDetails) return fail('bad_request', 'program 必须是 AI 程序对象（type=program）', shapeDetails);
      const archive = await requireArchive(o.playerId);
      let check = null;
      if (status === 'ready') {
        check = validateProgramOf(program, archive.progress.tier);
        if (!check.ok) return fail('ai_invalid', 'AI 程序不合法，无法保存为正式条目（可先「存为草稿」）', check.details);
        // 2026-11-22：积木数量配额（16 节点）—— 主判定 = 编辑器提交的 nodeCounts vs 仓库拥有数
        const quota = nodeQuotaOf(archive, program, o.nodeCounts);
        if (quota.details.length > 0) return nodeQuotaFailure(quota, 'createAi', o.playerId);
        if (hasBp) {
          // D-178⑨：跨 AI 独占 —— 结果态（既有 ready 条目 + 本条目）不得超出仓库拥有量
          const ais = (await store.listAi(o.playerId)).items || [];
          const details = occupancyDetails(archive, ais.concat([{ aiId: '__new__', status: 'ready', blueprint: o.blueprint }]));
          if (details.length > 0) return fail('ai_node_shortage', '积木节点不足：请先开包获取更多节点，或减少其它 AI 的占用', details);
        }
      }
      const res = await store.createAi({
        playerId: o.playerId, name: o.name.trim(), program, status,
        blueprint: hasBp ? o.blueprint : undefined,
        traceMap: compiled ? compiled.traceMap : undefined,
        compilerVersion: compiled ? compiled.compilerVersion : undefined,
      });
      logWrite('createAi', { playerId: o.playerId, aiId: res.ai.aiId, status, blueprint: hasBp });
      const view = await store.listAi(o.playerId);
      return ok({
        aiId: res.ai.aiId, ai: aiBrief(res.ai), count: (view.items || []).length, max: view.max,
        warnings: check ? check.warnings : [],
        slots: compiled ? compiled.slotCount : null,
      });
    } catch (err) {
      return toFailure(err, log, 'createAi');
    }
  }

  // PUT /me/ai/:aiId：**编辑保存**（D-172）。`aiId` 不变；`{name?,program?,status?}` 至少给一项，缺省字段不改。
  //   判定"结果态"：把入参与档案现值合并后，若结果为 `ready` → 用**结果程序**做完整校验（保证库里 ready 恒合法）。
  async function updateAi(input) {
    const o = input || {};
    try {
      const hasName = o.name !== undefined;
      const hasProgram = o.program !== undefined;
      const hasStatus = o.status !== undefined;
      const hasBlueprint = o.blueprint !== undefined && o.blueprint !== null;
      if (!hasName && !hasProgram && !hasStatus && !hasBlueprint) {
        return fail('bad_request', '至少给出 name / blueprint / program / status 之一', [
          detailOf('bad_request', 'PUT /me/ai/:aiId 是部分更新，至少给一项', 'name|blueprint|program|status'),
        ]);
      }
      if (hasName) {
        const nameDetails = aiNameDetails(o.name);
        if (nameDetails) return fail('bad_request', `AI 名称需 1~${AI_NAME_MAX} 字符`, nameDetails);
      }
      let compiled = null;
      if (hasBlueprint) {
        compiled = compileBlueprintOf(o.blueprint);
        if (!compiled.ok) return fail('ai_invalid', '蓝图不合法，无法保存（可先「存为草稿」）', compiled.details);
      }
      if (hasProgram && !hasBlueprint) {
        const shapeDetails = programShapeDetails(o.program);
        if (shapeDetails) return fail('bad_request', 'program 必须是 AI 程序对象（type=program）', shapeDetails);
      }
      if (hasStatus && o.status !== 'ready' && o.status !== 'draft') {
        return fail('bad_request', "status 只能是 'ready' | 'draft'", [
          detailOf('bad_request', "status 只能是 'ready' | 'draft'", 'status'),
        ]);
      }
      const archive = await requireArchive(o.playerId);
      const current = archiveMod.findAi(archive, o.aiId);
      if (!current) return fail('store_not_found', `AI ${o.aiId} 不存在`, [detailOf('store_not_found', 'AI 不存在', 'aiId')]);
      const nextStatus = hasStatus ? o.status : archiveMod.aiStatusOf(current);
      const nextProgram = compiled ? compiled.program : (hasProgram ? o.program : current.program);
      const nextBlueprint = hasBlueprint ? o.blueprint : current.blueprint;
      let check = null;
      if (nextStatus === 'ready') {
        check = validateProgramOf(nextProgram, archive.progress.tier);
        if (!check.ok) return fail('ai_invalid', 'AI 程序不合法，无法保存为正式条目（可先「存为草稿」）', check.details);
        // 2026-11-22：积木数量配额（16 节点）—— 编辑保存同样按 nodeCounts 校验
        const quota = nodeQuotaOf(archive, nextProgram, o.nodeCounts);
        if (quota.details.length > 0) return nodeQuotaFailure(quota, 'updateAi', o.playerId);
        if (nextBlueprint) {
          const ais = (await store.listAi(o.playerId)).items || [];
          const details = occupancyDetails(archive, ais.concat([{ aiId: o.aiId, status: 'ready', blueprint: nextBlueprint }]), o.aiId);
          if (details.length > 0) return fail('ai_node_shortage', '积木节点不足：请先开包获取更多节点，或减少其它 AI 的占用', details);
        }
      }
      const res = await store.updateAi({
        playerId: o.playerId, aiId: o.aiId,
        name: hasName ? o.name.trim() : undefined,
        program: (compiled || hasProgram) ? nextProgram : undefined,
        status: hasStatus ? o.status : undefined,
        blueprint: hasBlueprint ? o.blueprint : undefined,
        traceMap: compiled ? compiled.traceMap : undefined,
        compilerVersion: compiled ? compiled.compilerVersion : undefined,
      });
      logWrite('updateAi', { playerId: o.playerId, aiId: o.aiId, status: nextStatus, fields: { name: hasName, blueprint: hasBlueprint, program: hasProgram, status: hasStatus } });
      return ok({
        aiId: o.aiId, ai: aiBrief(res.ai), count: (res.items || []).length, max: res.max,
        referencedBy: res.referencedBy || [], active: !!res.active,
        warnings: check ? check.warnings : [],
        slots: compiled ? compiled.slotCount : null,
      });
    } catch (err) {
      return toFailure(err, log, 'updateAi');
    }
  }

  // POST /me/ai/validate：**登录版实时校验**（D-172）。编辑器"改一下就校验一次"用它，
  //   从而**不依赖**任何遗留无状态端点（`/ai/validate`、`/ai/compile` 在 DL_LEGACY_STATELESS=0 时 410）。
  //   成功一并回带 `programHash` 与统计（前端不再需要 /ai/compile）。
  async function validateAi(input) {
    const o = input || {};
    try {
      // D-178：编辑器改一下就校验一次 → 直接送**蓝图**（前端无编译器，服务端编译并回带逐条中文错误）
      if (o.blueprint !== undefined && o.blueprint !== null) {
        const archive0 = await requireArchive(o.playerId);
        void archive0;
        const compiled = compileBlueprintOf(o.blueprint);
        if (!compiled.ok) return fail('ai_invalid', '蓝图不合法', compiled.details);
        const check0 = validateProgramOf(compiled.program, archive0.progress.tier);
        if (!check0.ok) return fail('ai_invalid', 'AI 程序不合法', check0.details);
        return ok({
          ok: true, warnings: check0.warnings, stats: compiled.stats, programHash: check0.programHash,
          slotCount: compiled.slotCount, compilerVersion: compiled.compilerVersion,
        });
      }
      const shapeDetails = programShapeDetails(o.program);
      if (shapeDetails) return fail('bad_request', 'program 必须是 AI 程序对象（type=program）', shapeDetails);
      const archive = await requireArchive(o.playerId);
      const check = validateProgramOf(o.program, archive.progress.tier);
      if (!check.ok) return fail('ai_invalid', 'AI 程序不合法', check.details);
      // 2026-11-22：实时校验也带配额判定（编辑器"改一下就校验一次"→ 超了就立刻显示「节点不足」）
      const quota = nodeQuotaOf(archive, o.program, o.nodeCounts);
      if (quota.details.length > 0) return nodeQuotaFailure(quota, 'validateAi', o.playerId);
      return ok({ ok: true, warnings: check.warnings, stats: check.stats, programHash: check.programHash });
    } catch (err) {
      return toFailure(err, log, 'validateAi');
    }
  }

  // DELETE /me/ai/:aiId：被**出战配置**引用 → 409 ai_in_use（非出战配置的引用只作提示）
  async function deleteAi(input) {
    const o = input || {};
    try {
      await requireArchive(o.playerId);
      const res = await store.deleteAi({ playerId: o.playerId, aiId: o.aiId });
      logWrite('deleteAi', { playerId: o.playerId, aiId: o.aiId, referencedBy: res.referencedBy });
      return ok({ deleted: o.aiId, referencedBy: res.referencedBy || [], count: (res.items || []).length, max: res.max });
    } catch (err) {
      return toFailure(err, log, 'deleteAi');
    }
  }

  // D-172 ④（**窄规则**）：出战配置不得引用**库内存在的草稿** AI。
  //   刻意不新增"loadout.aiId 必须存在于库中"的要求——服务端当前根本不校验 aiId 成员资格
  //   （resolveLoadoutOf 只解析物品），那是**既存缺口**，不在本批扩大（见 decisions.md D-172 ④）。
  function draftAiDetails(archive, loadout) {
    const aiId = loadout && typeof loadout.aiId === 'string' ? loadout.aiId : '';
    if (aiId === '') return [];
    const item = archiveMod.findAi(archive, aiId);
    if (!item || archiveMod.aiStatusOf(item) !== 'draft') return [];
    return [detailOf('ai_is_draft', `AI「${item.name}」还是草稿（校验未通过），不能被出战配置引用：请先编辑并通过校验`, 'aiId')];
  }

  /* ---------- 仓库镜像（D-130 遗留 / D-159 起已退役：服务端有真源） ---------- */

  // PUT /me/warehouse：**遗留兼容路径**。D-159 起仓库为服务端权威（`GET /me/warehouse` = 真源），
  //   本端点不再作为引用校验的判据，也不再拒绝请求：
  //   · 形状非法 → 400（保留原有防护）；
  //   · 引用不覆盖出战配置 → 200 + `verified:false` + warn（**旧客户端仍可继续**，见分册 K-3；
  //     修前为 409 loadout_invalid —— 那会让"服务端仓库已含真源、客户端镜像陈旧"的老流程直接卡死）。
  //   镜像正文仍只进进程内缓存（不落盘），仅作为 `loadWarehouse` 的兜底来源之一。
  async function saveWarehouseMirror(input) {
    const o = input || {};
    try {
      const archive = await requireArchive(o.playerId);
      const shape = validateWarehouseMirror(o.warehouse);
      if (!shape.ok) return fail('bad_request', '仓库镜像结构非法', shape.details);
      const active = archiveMod.activeSlot(archive);
      let verified = false;
      if (active && active.loadout) {
        const v = validateLoadoutOf(active.loadout, { warehouse: o.warehouse, tier: tierFor(archive, o) });
        if (!v.ok) {
          log.warn('store', 'store.write',
            `仓库镜像不覆盖出战配置引用（D-159 起不再拒绝，仅记 verified:false）：${(v.errors[0] || {}).message || ''}`,
            { playerId: o.playerId, op: 'saveWarehouseMirror', details: v.errors.slice(0, 3) });
        } else {
          verified = true;
        }
      }
      const hash = contentHash(o.warehouse);
      mirrorSet(o.playerId, { warehouse: deepClone(o.warehouse), hash, savedAt: nowFn() });
      // 缺口 1：把该镜像中出战配置**引用到的插件项**附到出战快照（同 hash → 只刷新该附加字段）。
      //   这样"只提交镜像、不再重存配置"的客户端在进程重启后同样能带着真实词条对局。
      let snapshotWarehouseRefreshed = false;
      if (verified && active && active.snapshot && active.snapshot.hash
        && archiveMod.loadoutRefs(active.loadout).length > 0 && typeof store.freezeSnapshot === 'function') {
        try {
          store.freezeSnapshot(active.loadout, versions, { warehouse: o.warehouse });
          snapshotWarehouseRefreshed = true;
        } catch (err) {
          log.warn('store', 'store.write',
            `仓库镜像未能附到出战快照（不影响本次校验）：${err && err.message ? err.message : err}`,
            { playerId: o.playerId, op: 'saveWarehouseMirror' });
        }
      }
      let applied = false;
      if (verified && archive.flags.unverifiedLoadout !== false) {
        await store.updateArchive(o.playerId, (a) => {
          a.flags.unverifiedLoadout = false;
          return null;
        });
        applied = true;
      }
      logWrite('saveWarehouseMirror', { playerId: o.playerId, verified, warehouseHash: hash });
      // ⚠️ 字段语义分叉（B29 遗留，D-159 后必须说清）：
      //   · `unverifiedLoadout` = **本次提交的镜像**是否覆盖出战配置引用（回执局部量，`!verified`）；
      //   · `archiveUnverifiedLoadout` = **档案真源**的标志位（`GET /me` 的 `flags.unverifiedLoadout` 同源）。
      //   D-159 起真源优先：镜像不覆盖**不再**把档案标志置 true，故两者可能一个 true 一个 false ——
      //   旧客户端若只看 `unverifiedLoadout` 会误判"配置未校验"，故**显式回带档案口径**（新增字段，不改旧字段）。
      return ok({
        saved: true,
        verified,
        warehouseHash: hash,
        unverifiedLoadout: !verified,
        archiveUnverifiedLoadout: !!archive.flags.unverifiedLoadout,
        applied,
        snapshotWarehouseRefreshed,
        buckets: bucketCounts(o.warehouse),
        warehouse: deepClone(o.warehouse),
      });
    } catch (err) {
      return toFailure(err, log, 'saveWarehouseMirror');
    }
  }

  // GET /me/warehouse-mirror 语义（**遗留**）：回读最近一次提交的进程内镜像；重启后为空 → warehouse_missing
  //   ⚠️ D-159 起仓库真源是 `GET /me/warehouse`（服务端权威）；本方法只服务退役中的镜像路径。
  async function getWarehouseMirror(playerId) {
    try {
      const archive = await requireArchive(playerId);
      const entry = mirrors.get(playerId);
      if (!entry) {
        return fail('warehouse_missing', '本进程内没有该玩家的仓库镜像（D-159 起仓库真源为 GET /me/warehouse，本镜像端点已退役）');
      }
      return ok({
        warehouse: deepClone(entry.warehouse),
        warehouseHash: entry.hash,
        savedAt: entry.savedAt,
        unverifiedLoadout: !!archive.flags.unverifiedLoadout,
        buckets: bucketCounts(entry.warehouse),
      });
    } catch (err) {
      return toFailure(err, log, 'getWarehouseMirror');
    }
  }

  /* ---------- 战绩 / 未读 / 防守战绩（§7.5 / B30） ---------- */

  function normalizeRecordsQuery(input) {
    const o = input || {};
    const out = { since: undefined, limit: RECORDS_LIMIT_DEFAULT, role: null };
    if (o.since !== undefined && o.since !== null) {
      if (!Number.isInteger(o.since) || o.since < 0) {
        return { ok: false, details: [detailOf('bad_request', 'since 必须是非负整数（journal seq）', 'since')] };
      }
      out.since = o.since;
    }
    if (o.limit !== undefined && o.limit !== null) {
      if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > RECORDS_LIMIT_MAX) {
        return { ok: false, details: [detailOf('bad_request', `limit 必须是 1..${RECORDS_LIMIT_MAX} 的整数`, 'limit')] };
      }
      out.limit = o.limit;
    }
    if (o.role !== undefined && o.role !== null && o.role !== '') {
      if (o.role !== 'attack' && o.role !== 'defense') {
        return { ok: false, details: [detailOf('bad_request', "role 只能是 'attack' | 'defense'", 'role')] };
      }
      out.role = o.role;
    }
    return { ok: true, query: out };
  }

  // GET /me/records?since=&limit=&role=：seq 增量读取（since 缺省 = 档案未读游标）
  // 游标推进**只由** POST /me/records/seen 负责；latestSeq 是"本次返回里最大的 seq"（展示/去重用途），
  // **不可当作 since 直接回传**——limit 截断时那样会跳过更早的未读战绩。
  async function records(input) {
    const o = input || {};
    try {
      const norm = normalizeRecordsQuery(o);
      if (!norm.ok) return fail('bad_request', '战绩查询参数非法', norm.details);
      const archive = await requireArchive(o.playerId);
      const list = await store.records(o.playerId, norm.query);
      const unread = archiveMod.unreadOf(archive);
      const base = norm.query.since === undefined ? unread.fromSeq : norm.query.since;
      let latestSeq = base;
      for (const entry of list) {
        if (Number.isInteger(entry.seq) && entry.seq > latestSeq) latestSeq = entry.seq;
      }
      log.trace('store', 'store.read', 'account.records', { playerId: o.playerId, count: list.length });
      return ok({
        records: list,
        since: base,
        latestSeq,
        limit: norm.query.limit,
        role: norm.query.role,
        unread,
        maxSeq: store.maxSeq(),
      });
    } catch (err) {
      return toFailure(err, log, 'records');
    }
  }

  // POST /me/records/seen { uptoSeq }：推进未读游标（A 类写，不入 journal）
  async function markSeen(input) {
    const o = input || {};
    try {
      if (!Number.isInteger(o.uptoSeq) || o.uptoSeq < 0) {
        return fail('bad_request', 'uptoSeq 必须是非负整数（journal seq）', [detailOf('bad_request', '非法 uptoSeq', 'uptoSeq')]);
      }
      // 先校验 playerId 与档案存在（缺失 → 400/404，早于 store 的队列路径）
      await requireArchive(o.playerId);
      const updated = await store.markRecordsSeen({ playerId: o.playerId, uptoSeq: o.uptoSeq });
      logWrite('markSeen', { playerId: o.playerId, uptoSeq: o.uptoSeq });
      return ok({ uptoSeq: o.uptoSeq, unread: archiveMod.unreadOf(updated), maxSeq: store.maxSeq() });
    } catch (err) {
      return toFailure(err, log, 'markSeen');
    }
  }

  // POST /me/records/:battleId/favorite { on: boolean } —— 收藏 / 取消收藏（2026-11-24）
  //   · 收藏时服务端把该场记录**快照**进 record.favorites（recent 滚动删除后仍永久可读）
  //   · 上限 30 条 → 409 favorites_full；battleId 不存在 → 404 battle_not_found
  //   · 返回最新收藏数（count）
  async function favoriteRecord(input) {
    const o = input || {};
    try {
      if (typeof o.battleId !== 'string' || o.battleId === '') {
        return fail('bad_request', 'battleId 必须是非空字符串', [detailOf('bad_request', '非法 battleId', 'battleId')]);
      }
      if (typeof o.on !== 'boolean') {
        return fail('bad_request', 'on 必须是布尔值 true|false', [detailOf('bad_request', '非法 on', 'on')]);
      }
      await requireArchive(o.playerId);
      const res = await store.setFavorite({ playerId: o.playerId, battleId: o.battleId, on: o.on });
      logWrite('favoriteRecord', { playerId: o.playerId, battleId: o.battleId, on: o.on, count: res.count });
      return ok({
        battleId: o.battleId,
        on: o.on,
        count: res.count,
        limit: archiveMod.FAVORITES_LIMIT,
      });
    } catch (err) {
      return toFailure(err, log, 'favoriteRecord');
    }
  }

  // GET /me/favorites —— 收藏列表（行结构与 /me/records 相同；最近收藏的在前）
  async function favorites(input) {
    const o = input || {};
    try {
      await requireArchive(o.playerId);
      const list = await store.favorites(o.playerId);
      log.trace('store', 'store.read', 'account.favorites', { playerId: o.playerId, count: list.length });
      return ok({
        favorites: list,
        // 与 /me/records 同名的别名：两者行结构一致，调用方可按同一套渲染
        records: list,
        count: list.length,
        limit: archiveMod.FAVORITES_LIMIT,
      });
    } catch (err) {
      return toFailure(err, log, 'favorites');
    }
  }

  // GET /me/defense：防守战绩汇总（被抽场次 / 胜负 / 最近列表 / 未读）
  async function defenseSummary(input) {
    const o = input || {};
    try {
      const limit = o.limit === undefined || o.limit === null ? DEFENSE_LIMIT_DEFAULT : o.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > DEFENSE_LIMIT_MAX) {
        return fail('bad_request', `limit 必须是 1..${DEFENSE_LIMIT_MAX} 的整数`, [detailOf('bad_request', '非法 limit', 'limit')]);
      }
      // 先校验 playerId 与档案存在（缺失 → 400/404，早于 store 的读路径）
      await requireArchive(o.playerId);
      const data = await store.defenseSummary(o.playerId, { limit });
      log.trace('store', 'store.read', 'account.defenseSummary', { playerId: o.playerId });
      return ok(data);
    } catch (err) {
      return toFailure(err, log, 'defenseSummary');
    }
  }

  /* ---------- 昵称（PUT /me/nickname，B29 附带项） ---------- */

  async function setNickname(input) {
    const o = input || {};
    try {
      const maxNick = nicknameMaxOf(store);
      if (!archiveMod.isValidNickname(o.nickname) || o.nickname.length > maxNick) {
        return fail('bad_request', `昵称需 1~${maxNick} 字符`, [detailOf('bad_request', '非法昵称', 'nickname')]);
      }
      // 先校验 playerId 与档案存在（缺失 → 400/404，早于 store 的写队列）
      await requireArchive(o.playerId);
      const updated = await store.setNickname({ playerId: o.playerId, nickname: o.nickname });
      logWrite('setNickname', { playerId: o.playerId });
      return ok({ nickname: updated.nickname, publicId: updated.publicId });
    } catch (err) {
      return toFailure(err, log, 'setNickname');
    }
  }

  return {
    store,
    versions,
    // 注册事务
    createPlayerArchive,
    // 视图
    getSummary,
    listConfigs,
    // 配置槽
    createSlot,
    saveConfig,
    activateConfig,
    deleteSlot,
    // D-159：服务端权威仓库（真源 + 装配/拆卸）；D-177：开包；D-187：分解
    getWarehouse,
    assemblePlugin,
    disassemblePlugin,
    openPackages,
    dismantleItems,
    // D-186：选定「当前显示哪份配置」（不是出战）
    selectViewedSlot,
    // D-161：AI 库
    listAi,
    createAi,
    updateAi,
    validateAi,
    deleteAi,
    // D-178：积木节点目录 + 拥有/占用/空闲（空闲为派生量）
    aiNodes,
    // 仓库镜像（D-130 遗留：只做引用校验）
    saveWarehouseMirror,
    getWarehouseMirror,
    // 战绩
    records,
    markSeen,
    // 2026-11-24：收藏
    favoriteRecord,
    favorites,
    defenseSummary,
    // 昵称
    setNickname,
    // 测试/诊断
    defaultLoadout: () => buildDefaultLoadout(),
    mirrorCacheSize: () => mirrors.size,
  };
}

module.exports = {
  createAccount,
  // 纯领域工具（P7-4 预校验 / 注册事务 / 文档核对；每个导出都有仓库内消费点或被测试直接覆盖）
  defaultLoadout,
  validateLoadoutOf,
  validateWarehouseMirror,
  // 结果信封（auth.js 复用；P7-4 用它统一错误响应）
  ok,
  fail,
  statusOf,
  detailOf,
  toFailure,
};
