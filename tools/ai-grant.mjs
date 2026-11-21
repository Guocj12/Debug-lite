'use strict';
/* tools/ai-grant.mjs —— 给一个（AI）账号发装：模板直发最强结构 + 插件全 tier
 *
 *   node tools/ai-grant.mjs --account pA-b1 --password XXXX --copies 2
 *
 * 做三件事（全部走真 3000 端口，不猜字段）：
 *   ① POST /api/v1/dev/grant-items {account, quality, all:true, copies, standard:true, variants}
 *        —— 服务端实现在 server/dev/grant.js（幂等：uid 内容寻址到 (playerId,kind,template,quality,变体,序号)）
 *        —— `variants:'max'`（默认 = `all` 的同义词，用户 2026-11-21 收窄后的口径）：
 *             角色 = 每模板 1 种结构（slotCount 取该品质上界 + pluginPoints 取上界）
 *             技能 = 每模板 1 种结构（通用槽数取上界，专属槽固定 1）
 *             插件 = **全部**（每个插件 × 每个 tier，不同 tier 数值不同）
 *           区间/档位全部从 server/data/qualities.json 现算（本工具不写死）
 *        —— `variants:full` = 完整笛卡尔积（旧版，保留备用）；`variants:none` = 每模板 N 份、结构按种子掷
 *        —— 端点只在 `DL_DEV_ROSTER=1` 或 `DL_AI_PLAYER=1` 时挂载，否则 404（本工具会提示）
 *   ② GET /me/warehouse —— 回读各桶件数（证明仓库计数真的变了）
 *   ③ 打印 uid 清单（各类前 20 条）+ **结构证据**
 *        （同一模板只有 1 种结构且等于品质上限；同一插件 ≥2 个 tier）
 *
 * 用户口径：AI 号的全部 mythic 物品**不限量**，同一件可以同时装多个位置 / 多份配置；
 *   普通玩家（无 `DL_AI_PLAYER=1` + 无 `flags.aiPlayer`）行为完全不变。
 *
 * 退出码：0 = 发放/回读成功；1 = 业务失败；3 = 仓库回读件数为 0（服务端没落档）；4 = 登录被限速
 */
import { api, login, health, ApiError } from './lib/http.mjs';

const USAGE = `用法: node tools/ai-grant.mjs --account NAME --password PASS [选项]

选项:
  --account NAME         账号用户名（也接受 --name）
  --password PASS        账号密码（8~72 字符）
  --copies N             每套结构发 N 份（1..10，默认 2；每份一个独立 uid → 才能同时装多个相同物品）
  --variants max         模板发**最强结构**（槽最多 / 点最多），插件**全 tier** —— 默认
                         max = all（同义词）；full = 结构变体完整笛卡尔积（旧版，备用）；none = 每模板 N 份
  --quality Q            品质（默认 mythic = 青色）
  --no-standard          数值按正常掉落随机浮动（默认 standard=true：取模板标准值，不浮动）
  --no-mark-ai           不打 flags.aiPlayer 标记（默认打：该号随即成为"AI 号"）
  --base URL             服务地址（默认 http://127.0.0.1:3000，或环境变量 DL_BASE_URL）
  --login-retries N      登录命中「10 次/分钟/IP」限速时的重试次数（默认 2，每次等 20s）
  --out FILE             把结果写成 JSON（可选）
  --help                 本帮助

示例:
  node tools/ai-grant.mjs --account pA-b1 --password Build_2026                      # 最强结构 + 全 tier，2 份
  node tools/ai-grant.mjs --account pA-b1 --password Build_2026 --copies 1
  node tools/ai-grant.mjs --account pA-b1 --password Build_2026 --variants none      # 旧行为（结构随机）
  node tools/ai-grant.mjs --account pA-b1 --password Build_2026 --variants full      # 完整笛卡尔积（备用）
`;

const VALUED = ['account', 'name', 'password', 'copies', 'quality', 'base', 'login-retries', 'out', 'variants'];
const VARIANT_CHOICES = ['max', 'all', 'full', 'none'];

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

const log = (s) => process.stdout.write(`${s === undefined ? '' : s}\n`);

function isRateLimited(e) {
  return e instanceof ApiError && (e.status === 429 || e.code === 'too_many_attempts' || e.code === 'rate_limited');
}

async function withRateRetry(label, fn, retries, retryMs) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!isRateLimited(e)) throw e;
      if (attempt === retries) break;
      log(`${label}   被限速：${e.message} → 等 ${Math.round(retryMs / 1000)}s 重试（${attempt + 1}/${retries}）`);
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  const err = new Error(`${label}被限速且重试用尽：${last && last.message ? last.message : last}`);
  err.exitCode = 4;
  throw err;
}

/** GET /me/warehouse → {buckets, counts, usage, caps}（兼容被包一层 warehouse 的形状） */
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
    buckets, byUid,
    counts: (root && root.counts) || {},
    usage: (root && root.usage) || {},
    caps: (root && root.caps) || {},
  };
}

function countsLine(counts) {
  const keys = Object.keys(counts || {});
  if (keys.length === 0) return '(无)';
  return keys.map((k) => `${k}=${counts[k]}`).join('  ');
}

/* ---------------- 计划打印 ---------------- */

function printPlan(plan) {
  if (!plan) { log('计划   (服务端未回带 plan)'); return; }
  log(`计划   模式 variants=${plan.mode}  copies=${plan.copies}  品质=${plan.quality || ''}`);
  // 2026-11-21：每个插件按自己的 tiers 字段（插件不带 tiers 才 = 全档位）→ 不能再用 模板数×档数 估算
  const pluginByKind = Object.entries(plan.plugin.perKind)
    .map(([k, v]) => `${k} ${v.templates} 模板×各自档位=${v.perCopy}`).join('，');
  if (plan.mode === 'none') {
    log(`  角色 ${plan.role.templates} 模板 × ${plan.copies} 份 = ${plan.role.total} 件`
      + `（结构按种子掷，非最强；加 --variants max 才发最强结构）`);
    log(`  技能 ${plan.skill.templates} 模板 × ${plan.copies} 份 = ${plan.skill.total} 件（同上）`);
    log(`  插件 ${pluginByKind}（按种子掷档位）  → 本次 ${plan.plugin.total} 件`);
  } else if (plan.mode === 'max') {
    log(`  角色 ${plan.role.templates} 模板 × 1 结构（slotCount=${plan.role.slotCounts[0]}、pluginPoints=${plan.role.pluginPoints[0]}`
      + `，均取品质上界）× ${plan.copies} 份 = ${plan.role.total} 件`);
    log(`  技能 ${plan.skill.templates} 模板 × 1 结构（通用槽=${plan.skill.slotCounts[0]} 取上界 + 专属槽 ${plan.skill.exclusiveSlots}）`
      + ` × ${plan.copies} 份 = ${plan.skill.total} 件`);
    log(`  插件 ${pluginByKind}（每插件按自身 tiers，缺省 = 全 tier ${JSON.stringify(plan.plugin.tiers)}）  → 本次 ${plan.plugin.total} 件`);
  } else {
    log(`  角色 变体 ${plan.role.variants} 种 = ${plan.role.templates} 模板 × slotCount ${JSON.stringify(plan.role.slotCounts)}`
      + ` × pluginPoints ${JSON.stringify(plan.role.pluginPoints)}  → 本次 ${plan.role.total} 件`);
    log(`  技能 变体 ${plan.skill.variants} 种 = ${plan.skill.templates} 模板 × 通用槽 ${JSON.stringify(plan.skill.slotCounts)}`
      + `（+${plan.skill.exclusiveSlots} 专属槽）  → 本次 ${plan.skill.total} 件`);
    log(`  插件 变体 ${plan.plugin.variants} 种（每插件按自身 tiers，缺省 = 全 tier ${JSON.stringify(plan.plugin.tiers)}）  → 本次 ${plan.plugin.total} 件`);
  }
  log(`  合计 本次请求 ${plan.total} 件  桶明细 ${countsLine(plan.byBucket)}`);
}

/* ---------------- 结构证据 ---------------- */

const MAX_LIST = 20;

/** 只挑**dev 发放**的实例（uid 前缀 `gi_`）：starter 自带件（`item_`）结构不代表本次发装。
 *  发放集合为空时回落全量桶（兼容 --variants none 之外的旧档案）。 */
function grantedOnly(list) {
  const g = list.filter((it) => it && typeof it.uid === 'string' && it.uid.startsWith('gi_'));
  return g.length > 0 ? g : list.filter(Boolean);
}

function pickTemplate(map, wanted) {
  if (map.has(wanted)) return wanted;
  const first = map.keys().next();
  return first.done ? null : first.value;
}

function groupBy(list, keyOf) {
  const m = new Map();
  for (const it of list) {
    const k = keyOf(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return m;
}

/** 结构证据：同一模板的结构种类 / 同一插件的 tier 覆盖 */
function evidenceOf(wh, expected) {
  const out = { role: null, skill: null, plugin: null };

  // 角色：同一 templateId 下 (slotCount, pluginPoints) 的种类
  const roles = groupBy(grantedOnly(wh.buckets.role || []).filter((it) => it.kind === 'role'), (it) => it.templateId);
  const roleTpl = pickTemplate(roles, 'role_bal');
  if (roleTpl) {
    const list = roles.get(roleTpl);
    const structures = [...groupBy(list, (it) => `${it.slotCount}|${it.pluginPoints}`).entries()]
      .map(([sig, group]) => {
        const [slotCount, pluginPoints] = sig.split('|').map(Number);
        return { slotCount, pluginPoints, count: group.length, sample: group[0] };
      });
    out.role = {
      templateId: roleTpl, total: list.length, distinct: structures.length, structures,
      expected: expected && expected.roleSlotCount !== undefined
        ? { slotCount: expected.roleSlotCount, pluginPoints: expected.rolePluginPoints } : null,
    };
  }

  // 技能：同一 templateId 下通用槽数（slotCount）的种类
  const skills = groupBy(grantedOnly(wh.buckets.skill || []).filter((it) => it.kind === 'skill'), (it) => it.templateId);
  const skillTpl = pickTemplate(skills, 'skill_straight');
  if (skillTpl) {
    const list = skills.get(skillTpl);
    const structures = [...groupBy(list, (it) => String(it.slotCount)).entries()]
      .map(([sig, group]) => ({ slotCount: Number(sig), count: group.length, sample: group[0] }));
    out.skill = {
      templateId: skillTpl, total: list.length, distinct: structures.length, structures,
      expected: expected && expected.skillSlotCount !== undefined ? expected.skillSlotCount : null,
    };
  }

  // 插件：同一插件 id 下 tier 的覆盖
  const pluginLists = [
    ...grantedOnly(wh.buckets.rolePlugin || []).filter((it) => it.kind === 'rolePlugin'),
    ...grantedOnly(wh.buckets.skillPlugin || []).filter((it) => it.kind === 'skillPlugin'),
  ];
  const plugins = groupBy(pluginLists, (it) => it.templateId || it.id);
  let best = null;
  for (const [tpl, list] of plugins) {
    const tiers = [...groupBy(list, (it) => String(it.tier)).entries()]
      .map(([sig, group]) => ({ tier: Number(sig), count: group.length, sample: group[0] }));
    if (!best || tiers.length > best.tiers.length || (tiers.length === best.tiers.length && list.length > best.total)) {
      best = { templateId: tpl, total: list.length, tiers };
    }
  }
  if (best) out.plugin = best;
  return out;
}

function printEvidence(ev) {
  log('证据   (结构：模板只有 1 种且等于品质上界；插件 tier 覆盖)');
  if (ev.role) {
    const ok = ev.role.distinct === 1
      && (!ev.role.expected || (ev.role.structures[0].slotCount === ev.role.expected.slotCount
        && ev.role.structures[0].pluginPoints === ev.role.expected.pluginPoints));
    log(`  角色 ${ev.role.templateId}: 共 ${ev.role.total} 件，结构 ${ev.role.distinct} 种`
      + (ev.role.distinct === 1 ? '（唯一结构）' : '（多结构！）')
      + (ev.role.expected ? `  期望上限 slotCount=${ev.role.expected.slotCount}/pluginPoints=${ev.role.expected.pluginPoints} → ${ok ? '一致 ✓' : '不一致 ✗'}` : ''));
    for (const s of ev.role.structures) {
      log(`        结构 slotCount=${s.slotCount} pluginPoints=${s.pluginPoints}  ×${s.count} 件`
        + `  例 ${s.sample.uid}  slots=[${(s.sample.slots || []).map((x) => x.type).join(',')}]`);
    }
  } else log('  角色 未找到发放实例');
  if (ev.skill) {
    const ok = ev.skill.distinct === 1
      && (ev.skill.expected === null || ev.skill.structures[0].slotCount === ev.skill.expected);
    log(`  技能 ${ev.skill.templateId}: 共 ${ev.skill.total} 件，结构 ${ev.skill.distinct} 种`
      + (ev.skill.distinct === 1 ? '（唯一结构）' : '（多结构！）')
      + (ev.skill.expected !== null ? `  期望通用槽上限=${ev.skill.expected} → ${ok ? '一致 ✓' : '不一致 ✗'}` : ''));
    for (const s of ev.skill.structures) {
      log(`        结构 通用槽=${s.slotCount}  ×${s.count} 件  例 ${s.sample.uid}`
        + `  slots=[${(s.sample.slots || []).map((x) => x.type).join(',')}]`);
    }
  } else log('  技能 未找到发放实例');
  if (ev.plugin) {
    log(`  插件 ${ev.plugin.templateId}: 共 ${ev.plugin.total} 件，tier ${ev.plugin.tiers.length} 种`
      + (ev.plugin.tiers.length >= 2 ? ' ≥2 ✓' : ' <2 ✗'));
    for (const t of ev.plugin.tiers) {
      const a0 = Array.isArray(t.sample.affixes) && t.sample.affixes.length ? t.sample.affixes[0] : null;
      log(`        tier=${t.tier}  ×${t.count} 件  例 ${t.sample.uid}`
        + `${t.sample.pointCost === undefined ? '' : `  点=${t.sample.pointCost}`}`
        + `  词条 ${a0 ? `${a0.id}=${a0.params && a0.params.v !== undefined ? a0.params.v : '?'}` : '(无)'}`);
    }
  } else log('  插件 未找到发放实例');
  return ev;
}

/* ---------------- uid 清单 ---------------- */

function printUidList(wh, bucket, label) {
  const list = Array.isArray(wh.buckets[bucket]) ? wh.buckets[bucket] : [];
  log(`  ${label.padEnd(4)} ${list.length === 0 ? '(空)' : `${list.length} 件`}`);
  for (const it of list.slice(0, MAX_LIST)) {
    const name = it.templateId || it.id || it.nodeId || it.packageKind || '?';
    const extra = it.kind === 'role'
      ? `slot=${it.slotCount} pp=${it.pluginPoints} stats=${it.stats ? Object.entries(it.stats).map(([k, v]) => `${k}${v}`).join('/') : '?'}`
      : (it.kind === 'skill'
        ? `slot=${it.slotCount} mult=${it.params ? it.params.multiplier : '?'}`
        : `t=${it.tier === undefined ? '?' : it.tier}${it.pointCost === undefined ? '' : ` 点=${it.pointCost}`}`);
    log(`         ${it.uid}  ${name}/${it.quality || '?'}  ${extra}`);
  }
  if (list.length > MAX_LIST) log(`         …共 ${list.length} 件（只列前 ${MAX_LIST}）`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(USAGE); return 0; }
  const account = args.account === undefined ? args.name : args.account;
  if (account === undefined) { log(USAGE); throw new Error('需要 --account <用户名>'); }
  if (!args.password) throw new Error('需要 --password <密码>');
  const copies = args.copies === undefined ? 2 : Number.parseInt(String(args.copies), 10);
  if (!Number.isInteger(copies) || copies < 1 || copies > 10) throw new Error('--copies 必须是 1..10 的整数');
  const variants = args.variants === undefined ? 'max' : String(args.variants);
  if (!VARIANT_CHOICES.includes(variants)) throw new Error(`--variants 只接受 ${VARIANT_CHOICES.join(' / ')}`);
  const quality = args.quality === undefined ? 'mythic' : String(args.quality);
  const base = args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000';
  const retries = Math.max(0, Number.parseInt(args['login-retries'] === undefined ? '2' : String(args['login-retries']), 10) || 0);

  const h = await health(base);
  if (!h.up) throw new Error(`服务不可用（${base}）：${h.detail || h.status}。请先启动 3000（node server/index.js）`);
  log(`服务   ${base}  status=${h.status}  version=${h.data && h.data.version ? h.data.version : '?'}`);

  const session = await withRateRetry(`登录（${account}）`, () => login(base, String(account), args.password), retries, 20000);
  const token = session.token;
  log(`账号   ${session.nickname || account}  publicId=${session.publicId || '?'}`);

  const before = await getWarehouse(base, token);
  log(`仓库前 ${countsLine(before.counts)}`);

  // ① 发装（端点未挂载 → 404，给出开关提示）
  let granted = null;
  try {
    granted = await api(base, 'POST', '/api/v1/dev/grant-items', {
      body: {
        account: String(account),
        quality,
        all: true,
        copies,
        standard: args['no-standard'] !== true,
        markAi: args['no-mark-ai'] !== true,
        variants,
      },
    });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      const err = new Error('dev/grant-items 未挂载（404 unknown_endpoint）：'
        + '用 `DL_DEV_ROSTER=1`（或 `DL_AI_PLAYER=1`）重启服务后再跑本工具');
      err.exitCode = 1;
      throw err;
    }
    throw e;
  }

  // ①' 计划（服务端按数据现算）
  if (granted.plan) granted.plan.quality = granted.quality;
  printPlan(granted.plan);

  log(`发放   ${granted.quality} × ${granted.copies} 份  variants=${granted.variants}  新发 ${granted.granted} 件`
    + `（请求 ${granted.requested}，已存在/跳过 ${granted.skipped}，standard=${granted.standard}）`);
  log(`       账号标记 aiPlayer=${granted.aiMarked === true ? 'true' : 'false'}`
    + `${granted.grantId ? `  grantId=${granted.grantId}` : ''}`);
  if (granted.caps) log(`       桶上限 maxPerBucket=${granted.caps.maxPerBucket}（service-config.json；本次未改动）`);
  log(`本次桶 ${countsLine(granted.byBucket || granted.buckets)}`);
  const sk = granted.skippedByBucket || {};
  const skKeys = Object.keys(sk).filter((k) => sk[k] > 0);
  if (skKeys.length > 0) {
    log(`容量截断 跳过 ${countsLine(sk)}  例：${(granted.skippedSample || []).join('，')}`);
  } else {
    log('容量截断 无（全部件都在 maxPerBucket 以内）');
  }

  // ② 回读仓库
  const after = await getWarehouse(base, token);
  log(`仓库后 ${countsLine(after.counts)}`);
  const delta = {};
  for (const k of Object.keys(after.counts)) delta[k] = (after.counts[k] || 0) - (before.counts[k] || 0);
  log(`变化   ${countsLine(delta)}`);

  // ③ 结构证据
  const expected = granted.plan
    ? { roleSlotCount: granted.plan.role.slotCounts[0], rolePluginPoints: granted.plan.role.pluginPoints[0], skillSlotCount: granted.plan.skill.slotCounts[0] }
    : null;
  const ev = printEvidence(evidenceOf(after, expected));

  // ④ uid 清单（各类前 20 条）
  log(`uid 清单（每类前 ${MAX_LIST} 条，直接用于 ai-build loadout --items）`);
  printUidList(after, 'role', '角色');
  printUidList(after, 'skill', '技能');
  printUidList(after, 'rolePlugin', '角色插件');
  printUidList(after, 'skillPlugin', '技能插件');

  const total = Object.values(after.counts).reduce((a, b) => a + b, 0);
  if (args.out) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const abs = path.isAbsolute(String(args.out)) ? String(args.out) : path.resolve(process.cwd(), String(args.out));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${JSON.stringify({
      base, account, variants, granted, before: before.counts, after: after.counts, delta, evidence: ev,
    }, null, 2)}\n`, 'utf8');
    log(`JSON   ${abs}`);
  }
  return total > 0 ? 0 : 3;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    process.stderr.write(`[ai-grant] ${e && e.message ? e.message : e}\n`);
    if (e && Array.isArray(e.details) && e.details.length) {
      for (const d of e.details.slice(0, 10)) {
        process.stderr.write(`  - ${d.where || d.path || ''} ${d.code || ''}: ${d.message || ''}\n`);
      }
    }
    process.exitCode = e && e.exitCode ? e.exitCode : 1;
  });
