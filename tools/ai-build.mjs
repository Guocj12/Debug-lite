'use strict';
/* tools/ai-build.mjs —— 一套「配置 + AI」的落地单元（真 3000 端口）
 *
 *   node tools/ai-build.mjs create  --name pA-b1 --password XXXX
 *   node tools/ai-build.mjs loadout --name pA-b1 --password XXXX --items role:item_245,skill1:item_247,skill2:item_246,skill3:item_248,plug:item_250
 *   node tools/ai-build.mjs deploy  --name pA-b1 --password XXXX --program programs/pA-b1.js
 *   node tools/ai-build.mjs show    --name pA-b1 --password XXXX
 *
 * 四个子命令都**幂等**，可重复执行：
 *   create  → 先 POST /auth/login（已存在则复用，不报错）；登录失败才 POST /auth/register 建号
 *   loadout → GET /me/warehouse 取真 uid → POST /me/warehouse/assemble 装配插件（已装则跳过）→
 *             PUT /me/configs/<slot> {loadout, baseUpdatedAt} → 回读，打印 complete / missing
 *   deploy  → 复用 tools/lib/deploy.mjs（同名 PUT / 同哈希 reuse / 都没有才 POST），把 DSL 程序写进该槽
 *   show    → 打印该号 slot1 的角色 / 技能 / 插件 / 程序哈希
 *
 * 字段全部以**真实响应**为准（不猜）：uid 形状是 `item_<n>`（core/items.js 的进程内计数器），
 *   所以 uid 会随进程重启变化 → 本工具一律按 uid "到该账号自己的仓库里查"，查不到就列出可用 uid。
 *
 * 装配口径（server/core/items.assemble 的规则，本工具只做"挑槽"，校验由服务端判定）：
 *   · 角色目标只吃 rolePlugin，技能目标只吃 skillPlugin
 *   · slot.type === plugin.slot，或 slot.type === 'any'(万能槽) 且插件是五维之一（atk/def/hp/sp/mp）
 *   · 同一插件不可同时装在两处；角色插件受 pluginPoints 点数预算约束
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, login, register, health, ApiError } from './lib/http.mjs';
import { listConfigs, pickSlot, meSummary, deployProgram, listAi } from './lib/deploy.mjs';
import { loadProgram, summarizeProgram } from './lib/program.mjs';
import { programHashOf, defaultAiName, AI_NAME_MAX } from './lib/ai-library.mjs';

const USAGE = `用法: node tools/ai-build.mjs <子命令> --name NAME --password PASS [选项]

子命令:
  create                 建号（已存在则直接登录复用；不会报错）
  loadout                按 --items 装配 slot1（角色 + 3 技能 + 插件），要求 complete=true
  deploy                 把 --program 的 DSL 程序写进 slot1（幂等，复用 lib/deploy.mjs）
  show                   回读该号 slot1 的角色 / 技能 / 插件 / 程序哈希

通用选项:
  --name NAME            账号用户名（create 时即新号用户名；3~24 字符）
  --password PASS        账号密码（8~72 字符）
  --nickname NICK        昵称（仅 create；默认 = --name）
  --base URL             服务地址（默认 http://127.0.0.1:3000）
  --login-retries N      登录/注册命中「10 次/分钟/IP」限速时的重试次数（默认 2，每次等 20s）
  --out FILE             把结果写成 JSON（可选）
  --help                 本帮助

loadout 选项:
  --items SPEC           role:<uid>,skill1:<uid>,skill2:<uid>,skill3:<uid>,plug:<uid>
                           role      角色物品 uid（必填）
                           skill1/2/3 三个技能物品 uid（缺省沿用该槽现有技能）
                           plug      角色插件 uid（装进角色第一个类型匹配的空槽）
                           plug:<槽下标>:<uid>   指定槽位下标
                           sk1/sk2/sk3[::<槽下标>] 技能插件：装到第 N 个技能的匹配槽
                           （uid 一律来自 GET /me/warehouse；写错会列出该桶可用 uid）
  --slot SLOT            目标配置槽（默认 slot1；也接受 active / slot2 / 配置名 / 序号）
  --activate             写完把该槽设为出战（默认否；slot1 通常本来就是出战槽）
  --no-replace           目标槽被别的插件占着时不自动拆卸，直接报错

deploy 选项:
  --program FILE         DSL 程序文件（programs/xxx.js；也接受 tools/samples/*）
  --ai-name NAME         AI 条目名（默认 <程序文件名>-<程序哈希前6位>，同名即幂等）
  --slot SLOT            目标配置槽（默认 slot1）
  --no-activate          不做成出战槽（默认 deploy 会把该槽设为出战）

示例:
  node tools/ai-build.mjs create  --name pA-b1 --password Build_2026
  node tools/ai-build.mjs show    --name pA-b1 --password Build_2026
  node tools/ai-build.mjs loadout --name pA-b1 --password Build_2026 --items role:item_244,skill1:item_245,skill2:item_246,skill3:item_247,plug:item_249
  node tools/ai-build.mjs deploy  --name pA-b1 --password Build_2026 --program programs/kite.js`;

/* ---------------- 参数 ---------------- */

const VALUED = ['name', 'password', 'nickname', 'base', 'out', 'items', 'slot', 'program', 'ai-name', 'login-retries'];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (VALUED.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      out[key] = v;
      i += 1;
    } else out[key] = true;
  }
  return out;
}

function log(s) { process.stdout.write(`${s === undefined ? '' : s}\n`); }

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function outFileOf(spec) {
  return path.isAbsolute(spec) ? spec : path.resolve(process.cwd(), spec);
}

function writeJson(file, payload) {
  const abs = outFileOf(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return abs;
}

/* ---------------- 仓库（uid → 物品） ---------------- */

const FLAT_STATS = ['atk', 'def', 'hp', 'sp', 'mp'];

function slotMatches(pluginSlot, slotType) {
  if (pluginSlot === slotType) return true;
  return slotType === 'any' && FLAT_STATS.includes(pluginSlot);
}

/** GET /me/warehouse → {buckets, usage, counts, caps, starterIssued}（兼容被包一层 warehouse 的形状） */
async function getWarehouse(base, token) {
  const data = await api(base, 'GET', '/api/v1/me/warehouse', { token });
  const root = data && data.warehouse && data.warehouse.buckets ? data.warehouse : data;
  const buckets = (root && root.buckets) || {};
  const byUid = new Map();
  for (const key of Object.keys(buckets)) {
    for (const it of Array.isArray(buckets[key]) ? buckets[key] : []) {
      if (it && typeof it.uid === 'string') byUid.set(it.uid, it);
    }
  }
  return {
    buckets,
    byUid,
    usage: (root && root.usage) || {},
    counts: (root && root.counts) || {},
    caps: (root && root.caps) || null,
    starterIssued: !!(root && root.starterIssued),
  };
}

/** 某个桶里的 uid 清单（报错时给人看；只列前 n 个 + 省略） */
function uidListOf(wh, bucket, n) {
  const list = Array.isArray(wh.buckets[bucket]) ? wh.buckets[bucket] : [];
  const max = n === undefined ? 12 : n;
  const head = list.slice(0, max).map((it) => {
    const tag = it.templateId || it.id || it.packageKind || it.nodeId || '?';
    return `${it.uid}(${tag})`;
  });
  return `${head.join(' ')}${list.length > max ? ` …共 ${list.length} 件` : ''}`;
}

/** 在仓库里按 uid 找物品，找不到抛错并列出可用 uid */
function requireItem(wh, uid, bucketHint) {
  const it = wh.byUid.get(uid);
  if (it) return it;
  const bucket = bucketHint && wh.buckets[bucketHint] ? bucketHint : null;
  const detail = bucket
    ? `仓库 ${bucket} 桶可用 uid：${uidListOf(wh, bucket)}`
    : `仓库各桶件数：${Object.keys(wh.buckets).map((k) => `${k}=${(wh.buckets[k] || []).length}`).join(' ')}`;
  const err = new Error(`仓库里没有 uid=${uid}（${detail}）`);
  err.code = 'uid_missing';
  throw err;
}

/**
 * 把插件装到目标物品上（幂等）。
 *   ① 目标上已装配该插件 → 跳过
 *   ② 有类型匹配的空槽 → 装进去
 *   ③ 没空槽但给了 --no-replace → 报错
 *   ④ 没空槽但该类型槽被别的插件占着 → 先 disassemble 再 assemble（替换）
 * @returns {Promise<{status:'already'|'assembled'|'replaced', slotIndex:number, replacedUid:string|null}>}
 */
async function ensureAssembled(base, token, { targetUid, pluginUid, wantSlotIndex, noReplace }) {
  const wh = await getWarehouse(base, token);
  const target = requireItem(wh, targetUid);
  const plugin = requireItem(wh, pluginUid);
  const slots = Array.isArray(target.slots) ? target.slots : [];
  const kindOf = (uid) => {
    const it = wh.byUid.get(uid);
    return it ? (it.id || it.templateId || it.uid) : uid;
  };

  // ① 已经装在这件目标的任意槽上
  const already = slots.findIndex((s) => s && s.pluginUid === pluginUid);
  if (already >= 0) return { status: 'already', slotIndex: already, replacedUid: null };

  const usable = [];
  for (let i = 0; i < slots.length; i += 1) {
    if (slots[i] && slotMatches(plugin.slot, slots[i].type)) usable.push(i);
  }
  if (usable.length === 0) {
    const types = slots.map((s, i) => `${i}:${s ? s.type : '?'}`).join(' ') || '(没有插槽)';
    const err = new Error(`目标 ${targetUid} 没有可装「${plugin.slot}」插件的槽（现有槽 ${types}）`);
    err.code = 'no_matching_slot';
    throw err;
  }

  let slotIndex;
  if (Number.isInteger(wantSlotIndex)) {
    if (!usable.includes(wantSlotIndex)) {
      const err = new Error(`指定槽下标 ${wantSlotIndex} 与插件类型 ${plugin.slot} 不匹配（可用：${usable.join(',')}）`);
      err.code = 'no_matching_slot';
      throw err;
    }
    slotIndex = wantSlotIndex;
  } else {
    slotIndex = usable.find((i) => !slots[i].pluginUid) === undefined
      ? usable[0]
      : usable.find((i) => !slots[i].pluginUid);
  }

  const occupied = slots[slotIndex] && slots[slotIndex].pluginUid ? slots[slotIndex].pluginUid : null;
  let replacedUid = null;
  if (occupied) {
    if (noReplace) {
      const err = new Error(`槽 ${targetUid}[${slotIndex}] 已被 ${occupied}（${kindOf(occupied)}）占用；`
        + '按当前参数不自动替换（去掉 --no-replace 允许替换）');
      err.code = 'slot_occupied';
      throw err;
    }
    await api(base, 'POST', '/api/v1/me/warehouse/disassemble', {
      token, body: { targetUid, slotIndex },
    });
    replacedUid = occupied;
  }
  try {
    await api(base, 'POST', '/api/v1/me/warehouse/assemble', {
      token, body: { targetUid, pluginUid, slotIndex },
    });
  } catch (e) {
    // 点数不足：点数按角色汇总，先卸掉同一角色其它槽的插件腾出点数，再重试一次
    if (e && (e.code === 'points_exceeded' || /points_exceeded/.test(String(e.message || '')))) {
      const whNow = await api(base, 'GET', '/api/v1/me/warehouse', { token });
      const arrNow = [];
      for (const arr of Object.values((whNow && whNow.buckets) || {})) for (const it of arr) arrNow.push(it);
      const tgt = arrNow.find((x) => x && x.uid === targetUid);
      const slotsNow = (tgt && tgt.slots) || [];
      for (let i = 0; i < slotsNow.length; i++) {
        const sl = slotsNow[i];
        if (!sl || !sl.pluginUid || i === slotIndex) continue;
        await api(base, 'POST', '/api/v1/me/warehouse/disassemble', { token, body: { targetUid, slotIndex: i } });
      }
      await api(base, 'POST', '/api/v1/me/warehouse/assemble', {
        token, body: { targetUid, pluginUid, slotIndex },
      });
    } else { throw e; }
  }
  return { status: replacedUid ? 'replaced' : 'assembled', slotIndex, replacedUid };
}

/* ---------------- --items 解析 ---------------- */

const ITEM_KEYS = 'role / skill1 / skill2 / skill3 / plug[::槽下标] / sk1|sk2|sk3[::槽下标]';

function parseItemsSpec(spec) {
  const raw = String(spec || '').trim();
  if (raw === '') throw new Error(`--items 不能为空（可用键：${ITEM_KEYS}）`);
  const out = {
    role: null,
    skills: [null, null, null],
    rolePlugins: [],   // [{uid, slotIndex|null}]
    skillPlugins: [],  // [{skill:0..2, uid, slotIndex|null}]
  };
  const pairs = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  for (const pair of pairs) {
    const i = pair.indexOf(':');
    if (i <= 0) throw new Error(`--items 里的 ${JSON.stringify(pair)} 不是 key:uid 形态（可用键：${ITEM_KEYS}）`);
    const key = pair.slice(0, i).trim().toLowerCase();
    let value = pair.slice(i + 1).trim();
    if (value === '') throw new Error(`--items 里的 ${JSON.stringify(pair)} 缺 uid`);
    // 允许 `plug:2:item_9` / `sk1:0:item_9` 指定槽下标
    let slotIndex = null;
    const m = /^(\d+):(.+)$/.exec(value);
    if (m) { slotIndex = Number(m[1]); value = m[2].trim(); }

    if (key === 'role') { out.role = value; continue; }
    const skillOrd = /^skill([123])$/.exec(key);
    if (skillOrd) { out.skills[Number(skillOrd[1]) - 1] = value; continue; }
    if (key === 'plug' || key === 'roleplugin' || key === 'rp') {
      out.rolePlugins.push({ uid: value, slotIndex });
      continue;
    }
    const skOrd = /^(?:sk|skillplug)([123])$/.exec(key);
    if (skOrd) {
      out.skillPlugins.push({ skill: Number(skOrd[1]) - 1, uid: value, slotIndex });
      continue;
    }
    throw new Error(`--items 里的键 ${JSON.stringify(key)} 不认识（可用键：${ITEM_KEYS}）`);
  }
  return out;
}

/* ---------------- 登录（限速感知） ---------------- */

function isRateLimited(e) {
  return e instanceof ApiError && (e.status === 429 || e.code === 'too_many_attempts' || e.code === 'rate_limited');
}

/**
 * 跑一个会打 /auth 的请求；命中「10 次/分钟/IP」限速时退避重试（默认 2 次，每次等 20s）。
 * 限速是登录/注册**尝试**计数（server/auth.js failureLimiter），所以批量跑多个账号时一定会撞上。
 */
async function withRateRetry(label, fn, retries, retryMs) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isRateLimited(e)) throw e;
      if (attempt === retries) break;
      log(`${label}   被限速：${e.message} → 等 ${Math.round(retryMs / 1000)}s 重试（${attempt + 1}/${retries}）`);
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  const err = new Error(`${label}被限速且重试用尽：${lastErr && lastErr.message ? lastErr.message : lastErr}。`
    + '同一 IP 每分钟最多 10 次登录/注册尝试，等一分钟再跑（子命令幂等，直接重跑即可）');
  err.exitCode = 4;
  throw err;
}

function loginWithRetry(base, name, password, retries) {
  return withRateRetry(`登录（${name}）`, () => login(base, name, password), retries, 20000);
}

/* ---------------- 子命令 ---------------- */

async function cmdCreate(ctx) {
  const { base, name, password } = ctx;
  let session = null;
  let mode = 'reuse';
  try {
    session = await loginWithRetry(base, name, password, ctx.loginRetries);
  } catch (e) {
    if (e && e.exitCode === 4) throw e;      // 限速：别再拿注册去撞
    if (!(e instanceof ApiError)) throw e;
    mode = 'create';
  }

  if (mode === 'create') {
    try {
      session = await withRateRetry('注册', () => register(base, {
        username: name, password, nickname: ctx.nickname || name,
      }), ctx.loginRetries, 20000);
      mode = 'created';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'username_taken') {
        const err = new Error(`账号 ${name} 已存在，但用给的密码登录失败（用户名被占用）。`
          + '请核对 --password，或换一个 --name。服务端原文：' + e.message);
        err.exitCode = 1;
        throw err;
      }
      throw e;
    }
  }

  const me = await meSummary(base, session.token);
  log(`账号   ${name}${mode === 'created' ? '（本次新建）' : '（已存在，登录复用）'}`);
  log(`       publicId=${session.publicId || me.publicId || '?'}  nickname=${session.nickname || ctx.nickname || name}`
    + `  tier=${me.tier || '?'}  points=${me.points === null || me.points === undefined ? '?' : me.points}`);
  const configs = await listConfigs(base, session.token);
  const slotNames = (configs.slots || []).map((s) => `${s.slotId}${s.slotId === configs.activeSlotId ? '(出战)' : ''}`);
  log(`配置槽 ${slotNames.join(' ') || '(无)'}  上限=${configs.maxSlots === null ? '?' : configs.maxSlots}`);
  return {
    exitCode: 0,
    payload: {
      tool: 'ai-build', sub: 'create', base, mode,
      account: { username: name, publicId: session.publicId || null, nickname: session.nickname || null, tier: me.tier || null },
      activeSlotId: configs.activeSlotId,
      slots: (configs.slots || []).map((s) => ({ slotId: s.slotId, name: s.name === undefined ? null : s.name })),
    },
  };
}

async function cmdLoadout(ctx) {
  const { base, token, slotSpec } = ctx;
  const items = parseItemsSpec(ctx.items);
  if (!items.role) throw new Error(`--items 必须给 role:<uid>（可用键：${ITEM_KEYS}）`);

  const configs = await listConfigs(base, token);
  const slot = pickSlot(configs, slotSpec);
  const prev = slot.loadout && typeof slot.loadout === 'object' ? clone(slot.loadout) : {};

  // ① 先按现有仓库校验 uid（错就早失败，别在 POST 半路炸）
  let wh = await getWarehouse(base, token);
  const role = requireItem(wh, items.role, 'role');
  if (role.kind !== 'role') throw new Error(`uid=${items.role} 不是角色物品（kind=${role.kind}）`);
  const skillUids = items.skills.map((uid, i) => {
    if (uid) {
      const it = requireItem(wh, uid, 'skill');
      if (it.kind !== 'skill') throw new Error(`uid=${uid} 不是技能物品（kind=${it.kind}）`);
      return uid;
    }
    const old = prev.skills && prev.skills[i] && prev.skills[i].uid;
    if (!old) throw new Error(`skill${i + 1} 未给 uid，且该槽原本没有第 ${i + 1} 个技能：请给 skill${i + 1}:<uid>`);
    return old;
  });
  for (const p of items.rolePlugins) requireItem(wh, p.uid, 'rolePlugin');
  for (const p of items.skillPlugins) requireItem(wh, p.uid, 'skillPlugin');
  log(`仓库   ${Object.keys(wh.buckets).map((k) => `${k}=${(wh.buckets[k] || []).length}`).join(' ')}`);

  // ② 装配（幂等：已装则跳过）
  const assembled = [];
  for (const p of items.rolePlugins) {
    const r = await ensureAssembled(base, token, {
      targetUid: items.role, pluginUid: p.uid, wantSlotIndex: p.slotIndex, noReplace: ctx.noReplace === true,
    });
    assembled.push({ target: items.role, pluginUid: p.uid, ...r });
    log(`装配   ${p.uid} → 角色 ${items.role}[${r.slotIndex}]  ${tagOf(r)}`);
  }
  for (const p of items.skillPlugins) {
    const targetUid = skillUids[p.skill];
    const r = await ensureAssembled(base, token, {
      targetUid, pluginUid: p.uid, wantSlotIndex: p.slotIndex, noReplace: ctx.noReplace === true,
    });
    assembled.push({ target: targetUid, pluginUid: p.uid, ...r });
    log(`装配   ${p.uid} → 技能${p.skill + 1} ${targetUid}[${r.slotIndex}]  ${tagOf(r)}`);
  }

  // ③ 装配后重读仓库，用**服务端解析后的正文**组 loadout（含 pluginUid / equipped）
  wh = await getWarehouse(base, token);
  const roleLive = clone(wh.byUid.get(items.role));
  const skillsLive = skillUids.map((uid) => clone(wh.byUid.get(uid)));

  const loadout = clone(prev);
  loadout.role = roleLive;
  loadout.skills = skillsLive;
  // AI 保持该槽原样（deploy 负责换程序）；槽里本来没有 AI 时明确提示
  if (!loadout.ai || !loadout.aiId) {
    log('注意   该槽原本没有 AI：本次保存会是「不完整配置」（complete=false）。先跑 deploy 才会完整。');
  }

  const putBody = { loadout, baseUpdatedAt: slot.updatedAt === undefined ? null : slot.updatedAt };
  if (ctx.activate === true) putBody.activate = true;
  const put = await api(base, 'PUT', `/api/v1/me/configs/${encodeURIComponent(slot.slotId)}`, { token, body: putBody });

  // ④ 回读
  const after = await listConfigs(base, token);
  const slotAfter = (after.slots || []).find((s) => s.slotId === slot.slotId) || null;
  const ld = slotAfter && slotAfter.loadout ? slotAfter.loadout : {};
  const snapHash = put && put.snapshot ? put.snapshot.hash : null;
  const complete = put && put.complete !== undefined ? put.complete === true : null;
  const missing = put && Array.isArray(put.missing) ? put.missing : [];

  log('');
  log(`配置   ${slot.slotId}${slot.name ? `「${slot.name}」` : ''}${after.activeSlotId === slot.slotId ? '（出战槽）' : ''}`
    + `  complete=${complete === null ? '?' : (complete ? 'true' : 'false')}`);
  log(`       snapshot=${snapHash || '(未冻结)'}  updatedAt=${slotAfter ? slotAfter.updatedAt : '?'}`);
  log(`角色   ${roleLive.templateId || '?'}/${roleLive.quality || '?'}  uid=${roleLive.uid}`
    + `  插槽=${(roleLive.slots || []).map((s, i) => `${i}:${s.type}${s.pluginUid ? `=${s.pluginUid}` : ''}`).join(' ') || '(无)'}`);
  skillsLive.forEach((s, i) => {
    const sl = (s.slots || []).map((x, j) => `${j}:${x.type}${x.pluginUid ? `=${x.pluginUid}` : ''}`).join(' ') || '(无插槽)';
    log(`技能${i + 1}  ${(s.templateId || '?').padEnd(16)} uid=${s.uid}  ${sl}`);
  });
  log(`回读   角色=${ld.role ? ld.role.uid : 'null'}  技能=${Array.isArray(ld.skills) ? ld.skills.map((x) => x && x.uid).join(',') : 'null'}`
    + `  aiId=${ld.aiId || 'null'}`);
  if (complete === false) {
    log(`缺项   ${missing.length ? missing.map((m) => `${m.where || m.path || '?'}`).join(' ') : '(服务端未列出)'}`);
  }
  return {
    exitCode: complete === false ? 3 : 0,
    payload: {
      tool: 'ai-build', sub: 'loadout', base, slotId: slot.slotId, slotName: slot.name === undefined ? null : slot.name,
      complete, missing, snapshot: put ? put.snapshot || null : null, assembled,
      loadout: {
        role: { uid: roleLive.uid, templateId: roleLive.templateId, quality: roleLive.quality, slots: roleLive.slots || [] },
        skills: skillsLive.map((s) => ({ uid: s.uid, templateId: s.templateId, quality: s.quality, slots: s.slots || [] })),
        aiId: ld.aiId || null,
      },
    },
  };
}

function tagOf(r) {
  if (r.status === 'already') return '（已装，跳过）';
  if (r.status === 'replaced') return `（替换了 ${r.replacedUid}）`;
  return '（新装）';
}

async function cmdDeploy(ctx) {
  const { base, token, slotSpec } = ctx;
  if (!ctx.program) throw new Error('deploy 需要 --program <程序文件>');
  const loaded = await loadProgram(ctx.program);
  const sum = summarizeProgram(loaded.program);
  log(`程序   ${loaded.file}`);
  log(`       hash=${loaded.hash}  version=${loaded.version}  nodes=${sum.nodes}  actions=${[...new Set(sum.actions)].join(',') || '-'}`
    + `  warnings=${loaded.warnings.length}`);

  const aiName = ctx.aiName === undefined ? defaultAiName(loaded.file, loaded.hash) : String(ctx.aiName);
  if (aiName.length > AI_NAME_MAX) throw new Error(`--ai-name 太长（${aiName.length} > ${AI_NAME_MAX}）`);

  const dep = await deployProgram({
    base, token, program: loaded.program, name: aiName, hash: loaded.hash,
    slotSpec, activate: ctx.activate !== false,
  });
  const modeLine = {
    create: `新建 aiId=${dep.aiId}（新版本入库）`,
    update: `更新 aiId=${dep.aiId}（同名，未新增）`,
    reuse: `复用 aiId=${dep.aiId}（同程序哈希，未新增）`,
  }[dep.ai.mode] || `aiId=${dep.aiId} mode=${dep.ai.mode}`;
  log(`AI     ${modeLine}  name=${aiName}  库条目 ${dep.ai.libBefore} → ${dep.ai.libAfter === null ? '?' : dep.ai.libAfter}`);
  for (const n of dep.ai.notes || []) log(`       注意  ${n}`);
  log(`槽     ${dep.slot.slotId}${dep.slot.name ? `「${dep.slot.name}」` : ''}  出战槽=${dep.slot.targetActive}`);
  log(`快照   ${dep.snapshot ? dep.snapshot.hash : '(未返回)'}  complete=${dep.complete === null ? '?' : dep.complete}`);
  log(`回读   aiId=${dep.readback.aiId} aiId匹配=${dep.readback.aiIdMatches === false ? 'NO' : 'YES'}  hash匹配=${dep.readback.hashMatches ? 'YES' : 'NO'}`
    + `  role=${dep.readback.roleTemplate || '-'}  skills=${(dep.readback.skills || []).join(',') || '-'}`);
  return {
    exitCode: dep.readback.hashMatches ? 0 : 1,
    payload: {
      tool: 'ai-build', sub: 'deploy', base,
      program: { file: loaded.file, hash: loaded.hash, version: loaded.version, nodes: sum.nodes, warnings: loaded.warnings },
      ai: dep.ai, aiId: dep.aiId, slot: dep.slot, snapshot: dep.snapshot, complete: dep.complete, readback: dep.readback,
    },
  };
}

async function cmdSetTier(ctx) {
  const tier = String(ctx.tier || '');
  if (!tier) throw new Error('set-tier 需要 --tier <common|rare|epic|legendary|mythic>');
  const res = await fetch(ctx.base + '/api/v1/dev/set-tier', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: ctx.name, tier }),
  });
  const j = await res.json().catch(() => null);
  if (!j || !j.ok) {
    const e = (j && j.error) || {};
    throw new Error(`set-tier 失败 ${res.status} ${e.code || ''}: ${e.message || ''}`);
  }
  log(`段位   ${ctx.name} → ${j.data && j.data.tier}`);
  return j;
}

async function cmdShow(ctx) {
  const { base, token, slotSpec } = ctx;
  const configs = await listConfigs(base, token);
  const slot = pickSlot(configs, slotSpec);
  const ld = slot.loadout && typeof slot.loadout === 'object' ? slot.loadout : null;
  if (!ld) throw new Error(`配置槽 ${slot.slotId} 是空槽（没有 loadout 正文）`);
  const wh = await getWarehouse(base, token);
  const nameOf = (uid) => {
    const it = uid ? wh.byUid.get(uid) : null;
    if (!it) return uid || '-';
    return `${it.id || it.templateId || it.uid}${it.pointCost !== undefined ? `(${it.pointCost}点)` : ''}[${it.uid}]`;
  };

  const role = ld.role || null;
  const skills = Array.isArray(ld.skills) ? ld.skills : [];
  const aiHash = ld.ai ? programHashOf(ld.ai) : null;
  let aiEntry = null;
  try {
    const lib = await listAi(base, token);
    aiEntry = ld.aiId ? (lib.items || []).find((x) => x && x.aiId === ld.aiId) || null : null;
  } catch (e) { /* AI 库回读失败不影响 show 主体 */ }

  const roleSlots = role && Array.isArray(role.slots) ? role.slots : [];
  log(`配置   ${slot.slotId}${slot.name ? `「${slot.name}」` : ''}${configs.activeSlotId === slot.slotId ? '（出战槽）' : ''}`
    + `  updatedAt=${slot.updatedAt}`);
  log(`角色   ${role ? `${role.templateId || '?'}/${role.quality || '?'}  uid=${role.uid}` : '(空)'}`
    + `  点数=${role && role.pluginPoints !== undefined ? role.pluginPoints : '?'}`);
  log(`      插件 ${roleSlots.length === 0 ? '(无插槽)' : roleSlots.map((s, i) => `${i}:${s.type}=${s.pluginUid ? nameOf(s.pluginUid) : '-'}`).join('  ')}`);
  skills.forEach((s, i) => {
    const sl = Array.isArray(s && s.slots) ? s.slots : [];
    log(`技能${i + 1}  ${s ? `${s.templateId || '?'}/${s.quality || '?'}  uid=${s.uid}` : '(空)'}`);
    log(`      插件 ${sl.length === 0 ? '(无插槽)' : sl.map((x, j) => `${j}:${x.type}=${x.pluginUid ? nameOf(x.pluginUid) : '-'}`).join('  ')}`);
  });
  log(`程序   aiId=${ld.aiId || '-'}${aiEntry ? `  name=${aiEntry.name}  status=${aiEntry.status}` : ''}`);
  log(`       hash=${aiHash ? `${aiHash.slice(0, 16)}…` : '(槽里没有 AI 程序)'}${aiHash ? `  (${aiHash})` : ''}`);
  const missing = [];
  if (!role) missing.push('role');
  if (skills.length !== 3 || skills.some((s) => !s)) missing.push('skills');
  if (!ld.ai || !ld.aiId) missing.push('ai');
  log(`完整   ${missing.length === 0 ? 'yes' : `no（缺 ${missing.join(',')}）`}`);
  return {
    exitCode: missing.length === 0 ? 0 : 3,
    payload: {
      tool: 'ai-build', sub: 'show', base,
      account: { username: ctx.name, publicId: ctx.publicId || null },
      slotId: slot.slotId, slotName: slot.name === undefined ? null : slot.name,
      activeSlotId: configs.activeSlotId, updatedAt: slot.updatedAt,
      role: role ? {
        uid: role.uid, templateId: role.templateId, quality: role.quality, pluginPoints: role.pluginPoints,
        slots: roleSlots.map((s) => ({ type: s.type, pluginUid: s.pluginUid || null, plugin: s.pluginUid ? nameOf(s.pluginUid) : null })),
      } : null,
      skills: skills.map((s) => (s ? {
        uid: s.uid, templateId: s.templateId, quality: s.quality,
        slots: (Array.isArray(s.slots) ? s.slots : []).map((x) => ({
          type: x.type, pluginUid: x.pluginUid || null, plugin: x.pluginUid ? nameOf(x.pluginUid) : null,
        })),
      } : null)),
      ai: { aiId: ld.aiId || null, name: aiEntry ? aiEntry.name : null, status: aiEntry ? aiEntry.status : null, programHash: aiHash },
      complete: missing.length === 0,
    },
  };
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) {
    log(USAGE);
    return args.help ? 0 : 2;
  }
  const sub = String(args._[0]).toLowerCase();
  if (!['create', 'loadout', 'deploy', 'show', 'set-tier'].includes(sub)) {
    log(`未知子命令 ${JSON.stringify(args._[0])}；可用：create / set-tier / loadout / deploy / show`);
    log('');
    log(USAGE);
    return 2;
  }
  if (!args.name) throw new Error('需要 --name <账号名>');
  if (!args.password && sub !== 'show') throw new Error('需要 --password <密码>');

  const base = args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000';
  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`服务   ${base}  status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);

  const ctx = {
    base,
    name: String(args.name),
    password: args.password === undefined ? '' : String(args.password),
    nickname: args.nickname === undefined ? null : String(args.nickname),
    items: args.items === undefined ? '' : String(args.items),
    program: args.program === undefined ? null : String(args.program),
    aiName: args['ai-name'],
    slotSpec: args.slot === undefined ? 'slot1' : String(args.slot),
    activate: sub === 'deploy' ? args['no-activate'] !== true : args.activate === true,
    noReplace: args['no-replace'] === true,
    tier: args.tier === undefined ? null : String(args.tier),
    loginRetries: Math.max(0, Number.parseInt(args['login-retries'] === undefined ? '2' : String(args['login-retries']), 10) || 0),
  };

  let result;
  if (sub === 'create') {
    result = await cmdCreate(ctx);
  } else {
    const session = await loginWithRetry(base, ctx.name, ctx.password, ctx.loginRetries);
    const me = await meSummary(base, session.token);
    ctx.token = session.token;
    ctx.publicId = session.publicId || me.publicId || null;
    log(`账号   ${session.nickname || ctx.name}  publicId=${ctx.publicId || '?'}  tier=${me.tier || '?'}`);
    if (sub === 'set-tier') result = await cmdSetTier(ctx);
    else if (sub === 'loadout') result = await cmdLoadout(ctx);
    else if (sub === 'deploy') result = await cmdDeploy(ctx);
    else result = await cmdShow(ctx);
  }

  if (args.out) log(`JSON   ${writeJson(String(args.out), result.payload)}`);
  return result.exitCode;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-build] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 10)) {
        process.stderr.write(`  - ${d.where || d.path || ''} ${d.code || ''}: ${d.message || ''}\n`);
      }
    }
    if (process.env.AI_BUILD_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = e && e.exitCode ? e.exitCode : 1;
  });
