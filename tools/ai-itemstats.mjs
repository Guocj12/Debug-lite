'use strict';
/* tools/ai-itemstats.mjs —— 配装物品使用率 / 胜率统计（角色 / 技能 / 技能插件 / 角色插件）
 *
 *   node tools/ai-itemstats.mjs \
 *        --loadouts "runs/pA/03-loadouts.json,runs/pB/03-loadouts.json" \
 *        --results runs/round2_10x45.json \
 *        --out runs/itemstats.json --md runs/itemstats.md --emit-html public/stats.html
 *
 *   --emit-html 产出**自包含**单文件可视化页面（数据内联 window.ITEMSTATS，零外部依赖/零 CDN），
 *   每个物品附 mythic（青）标准数值：角色五维+回复+插槽/点数、技能 type/倍率/消耗/冷却/射程/弹级/范围、
 *   插件 词条 id + 数值 + 点数 + 适用槽类型。数值由 server/data/*.json 模板按「青标准系数 1.80」现算，
 *   不改 server/**、public/ui/**。
 *
 *   （不传参数时默认 --loadouts "runs/<player>/03-loadouts.json"、--results "runs/round_*.json"）
 *
 * 口径（与 05-battles / ai-report 一致，纯静态汇总，不跑对局）：
 *   使用率 = 该物品出现在几套配装里 / 总套数
 *   胜率   = 含该物品的配装的全部对局里，赢了几场 / 打了几场
 *   同场双方都含同一物品 → 该物品记 2 次参与，各自按自己的胜负记
 *
 * 抗小样本指标（v1.2.0 起，v1.3.0 加聚集校正；items[] / itemInstances[] 每一行都带）：
 *   n         = 该物品参与的对局数（平局计入 n）
 *   rawWin    = (wins + 0.5×draws) / n                 平局算半胜
 *   net       = wins - losses                          曝光×强度，只作参考，**永不作默认排序**
 *   shrunkWin = (wins + s×prior) / (n + s)             贝叶斯收缩到全局胜率
 *               prior = 全局胜率（所有物品行合并后的 rawWin）
 *               s     = 先验强度，默认 10 场（--prior-strength 可调）
 *   low95     = Wilson score interval 的 95% 置信下界（p̂ = rawWin，n = n，z = 1.96）
 *   high95    = 同一区间的上界
 *   lift      = shrunkWin - prior                      相对全局胜率的增量
 *   builds    = 用到该行的配装套数（= 使用率的分子）
 *   low95Adj  = 0.5 + (low95 - 0.5) × min(1, builds/3) 聚集校正后的置信下界
 *               Wilson 假设每场独立，但「只有 1 套配装在用」的物品 19 场其实只等于 1 个独立样本；
 *               故把高于 50% 的那部分超额置信度按 builds/3 打折，builds ≥ 3 不打折
 *   clusterWarn = builds < 3（样本聚集警告）
 *   nEff      = n × sqrt(builds / 总套数)              有效独立样本量（诊断用，不进排序）
 *   默认排序  = JSON/MD 仍按 low95Adj ↓ → low95 ↓ → n ↓（最稳口径，兼容既有消费者）；
 *               页面（--emit-html）只保留 名称 / 使用率 / 胜率 / 强度 四列，默认按强度（shrunkWin）↓，
 *               表头只对这四列可切
 *
 * 变体键（v1.4.0 起，用户口径：不同插槽数 / 不同点数 = 不同物品）：
 *   聚合键不再只用 templateId，而是「模板 + 结构参数」：
 *     角色     templateId + slotCount + pluginPoints    例 role_bal|slots5|pts13
 *     技能     templateId + slotCount(专属+通用槽数)     例 skill_straight|slots5
 *     插件     templateId + tier                       例 ex_pierce|t3
 *   结构参数来源（真实值，不是青区间中值）：
 *     --fetch-meta 时按账号清单重新拉 GET /api/v1/me/warehouse，按 uid 对齐，
 *     role → slotCount / pluginPoints / slots[].type，skill → slotCount / slots[] / params，
 *     plugin → tier / pointCost。
 *     这些参数由 ai-grant --standard 按 uid 种子随机，故同名物品在不同账号上可能是不同变体 ——
 *     这正是「物品种类明显多于 64」的来源；配装文件本身没有这些字段时退回旧口径（只按 templateId）。
 *   名称列显示为「均衡 · 5槽 · 13点 / 平射 · 5槽 / 穿甲 · T3」；详情里的插槽与点数写该变体的真实值。
 *
 * 输入容错：
 *   配装文件：顶层数组，或 {builds[]|accounts[]|loadouts[]}；单套也可能直接是根对象
 *             物品 uid 可能叫 uid / itemUid / itemId / id / templateId / template
 *             物品名可能叫 name / label / displayName；没有结构化物品时按纯文本里
 *             出现的 `item_xxxx` 抓取（现有 runs/pA、runs/pB 就是这种写法）
 *             build 名可能是 account(pX-b1) / build(B1) / name，均与结果文件的 a、b 对齐
 *   结果文件：matches[]，字段 a/b/winner/ticks/verdict/replayId；winner 为空或 draw 视为平局
 *             （兼容 ai-arena 的 battles[] + account 旧形态）
 *             buildsSummary[]（ai-roundrobin 的逐套汇总）只用来交叉核对配置排名，不一致就 warn，
 *             排名口径仍以 matches[] 为准（只有 matches[] 带 replayId，页面连播要用）
 *
 * 输出：
 *   JSON —— { tool, version, generatedAt, inputs, totals, metrics, items[], skillTemplateCoverage[],
 *             builds[], buildRows[], warnings[] }
 *           items[] 每项 { kind, templateId, name, builds, buildsTotal, usage,
 *                          matches, wins, losses, draws, winRate,
 *                          n, rawWin, net, shrunkWin, low95, high95, lift,
 *                          low95Adj, clusterWarn, clusterFactor, nEff }
 *           builds[]     = 配置战绩（v1.5.0 起，页面底部「配置排名」的数据源，已按胜率 ↓ 排名）：
 *                          { rank, name, wins, losses, draws, record, played, winRate, avgTicks,
 *                            replays, summaryMatch, matches:[{opponent,result,ticks,replayId,...}] }
 *           buildRows[]  = 逐套配装的物品明细（v1.4.0 及以前叫 builds[]，字段没变，只是让位给排名数据）
 *           metrics = { defaultSort, prior, priorStrength, z, clusterMinBuilds, formulas{}, note }
 *   MD   —— 按 角色 / 技能 / 技能插件 / 角色插件 分段，段内按 low95Adj 降序；样本 < --min-sample 标 ⚠️；
 *           表尾给指标定义、总配装数、总对局数、四种技能模板（近战/平射/定点/位移）的覆盖检查，
 *           以及「配置排名」表（胜-负-平 / 胜率 / 平均帧 / 回放数）
 *   HTML —— --emit-html：全物品主表只有 名称 / 使用率（x/N）/ 胜率（rawWin）/ 强度（shrunkWin）
 *           四列，默认 强度 ↓，表头只对这四列可切；分组（全部/角色/技能/技能插件/角色插件）
 *           与「按模板 / 按实例」切换按钮各只渲染一次，切组只改状态与计数，不再追加 DOM；
 *           行内展开详情只列具体数值与词条（键值行，一行一项）+「使用它的配装」（最多 6 条）
 *           ；支持深链 #open=<templateId> 直接展开某一行
 *   HTML 底部「配置排名」（v1.5.0）：排名 / 配置 / 战绩 / 胜率 / 平均帧，默认胜率 ↓（同胜率胜场多者优先），
 *           点整行开全屏连播浮层：<iframe src="/battle.html?replay=<id>&embed=1"> 逐场播放，
 *           battle:end → 自动下一场；上一场 / 下一场 / 自动连播开关；关掉即销毁 iframe。
 *           ；鉴权：有会话就把 localStorage['dl.ui.token'] 镜像到 localStorage['dl.battle.token']；
 *           **没有令牌也能连播**（2026-11-21：回放端点 `GET /api/v1/replay/:id` 在服务端
 *           `DL_DEV_ROSTER=1` 时放行匿名读取，页面顶部只留一条浅色「免登录预览」说明，不拦截）。
 *
 * 只读输入，不改 server/ public/ programs/。
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/cjs.mjs';

const USAGE = `用法: node tools/ai-itemstats.mjs [选项]

选项:
  --loadouts GLOB     配装文件（可重复 / 可逗号分隔），默认 runs/*/03-loadouts.json
  --results GLOB      结果文件（可重复 / 可逗号分隔），默认 runs/round_*.json
  --out FILE          统计 JSON 输出路径，默认 runs/itemstats.json
  --md FILE           Markdown 输出路径，默认 runs/itemstats.md
  --emit-html FILE    自包含可视化页面输出路径（数据内联 window.ITEMSTATS），不给则不生成
  --min-sample N      样本少于此场次在 md 里标 ⚠️（默认 5）
  --fetch-meta        登录账号清单重新拉 GET /api/v1/me/warehouse，补全 slotCount / pluginPoints /
                      tier / pointCost / params 等结构字段（变体键要用它才能区分同模板不同结构）
  --accounts FILE     账号清单（[{name,account,password}] 或 {accounts[]}），默认 runs/arena20.json
  --base URL          服务端基址，默认 $env:DL_BASE_URL 或 http://127.0.0.1:3000
  --prior-strength N  贝叶斯收缩的先验强度 s（场次，默认 10）：
                      shrunkWin = (wins + N × 全局胜率) / (n + N)，N 越大越保守
  --quiet             只写文件，不往 stdout 打摘要（含默认的前 10 行榜）
  --help              本帮助

口径:
  使用率 = 该物品出现在几套配装里 / 总套数（20 套 → 3/20）
  胜率   = 含该物品的配装的全部对局中 赢 / 打（总对局 N → x/N）
  同一场里双方配装都含该物品 → 记 2 次参与，各自按自己胜负记
  物品   = 「模板 + 结构」的变体：角色 role_bal|slots5|pts13、技能 skill_straight|slots5、
           插件 ex_pierce|t3（不同插槽数 / 不同点数 / 不同档位算不同物品）

抗小样本指标（每行都写进 JSON / MD / HTML）:
  n         = 参与对局数（平局计入 n）
  rawWin    = (wins + 0.5×draws) / n                 平局算半胜
  net       = wins - losses                          曝光×强度，只作参考，不作默认排序
  shrunkWin = (wins + s×prior) / (n + s)             先验强度 s 默认 10 场
              prior = 全局胜率 = 所有物品行合并后的 rawWin
  low95     = Wilson score interval 95% 下界（p̂ = rawWin，n = n，z = 1.959963985）
  high95    = 同区间上界
  lift      = shrunkWin - prior
  builds    = 用到该行的配装套数
  low95Adj  = 聚集校正下界 = 0.5 + (low95 - 0.5) × min(1, builds / 3)
              只有 1 套配装在用的物品，19 场其实只是 1 个独立样本 → 超额置信度按 builds/3 打折
  clusterWarn = builds < 3（样本聚集警告）
  nEff      = n × sqrt(builds / 总套数)              有效独立样本量（诊断用，不进排序）
  默认排序  = low95Adj ↓ → low95 ↓ → n ↓ → shrunkWin ↓ → usage ↓ → templateId ↑

示例:
  node tools/ai-itemstats.mjs --loadouts "runs/*/03-loadouts.json" --results "runs/round_*.json" \\
       --out runs/itemstats.json --md runs/itemstats.md --emit-html public/stats.html
  node tools/ai-itemstats.mjs --loadouts runs/loadouts20.json --results runs/round3_20x190.json \\
       --out runs/itemstats-r3.json --md runs/itemstats-r3.md --emit-html public/stats.html
  node tools/ai-itemstats.mjs --loadouts runs/pA/03-loadouts.json,runs/pB/03-loadouts.json \\
       --results runs/round2_10x45.json --md runs/itemstats.md`;

const TOOL = 'ai-itemstats';
const VERSION = '1.5.0';

/** 95% 双侧正态分位（Wilson score interval 用） */
const Z95 = 1.959963984540054;

/** 聚集校正的最小配装套数：builds ≥ 3 视为样本独立性可接受，不打折 */
const CLUSTER_MIN_BUILDS = 3;

const KINDS = ['角色', '技能', '技能插件', '角色插件'];
const KIND_FALLBACK = '技能插件';

/** 类别短标签（HTML 用，保持 4 类不新增） */
const KIND_SHORT = { '角色': '角色', '技能': '技能', '技能插件': '技能插件', '角色插件': '角色插件' };

const SKILL_TEMPLATES = [
  { key: '近战', template: 'skill_melee' },
  { key: '平射', template: 'skill_straight' },
  { key: '定点', template: 'skill_vertical' },
  { key: '位移', template: 'skill_displace' },
];

const VALUED = ['loadouts', 'results', 'out', 'md', 'emit-html', 'min-sample', 'prior-strength', 'accounts', 'base'];

const WARN = [];

function log(s) { process.stdout.write(`${s === undefined ? '' : s}\n`); }
function warn(s) { WARN.push(s); }

/* ---------------- 参数 ---------------- */

function parseArgs(argv) {
  const out = { _: [] };
  const multi = { loadouts: [], results: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a || !a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (VALUED.includes(key)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${key} 需要一个值`);
      if (multi[key]) multi[key].push(v); else out[key] = v;
      i += 1;
    } else out[key] = true;
  }
  if (multi.loadouts.length) out.loadouts = multi.loadouts;
  if (multi.results.length) out.results = multi.results;
  return out;
}

/** 一个参数可能带逗号 / 分号分隔的多个 glob */
function specList(value, fallback) {
  const raw = value === undefined ? [fallback] : (Array.isArray(value) ? value : [value]);
  const list = [];
  for (const item of raw) {
    for (const piece of String(item).split(/[,;]/)) {
      const p = piece.trim();
      if (p) list.push(p);
    }
  }
  return list.length ? list : [fallback];
}

/* ---------------- 极简 glob（不引第三方依赖） ---------------- */

function segRe(seg) {
  const body = seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\*/g, '[^\\\\/]*')
    .replace(/\\\?/g, '[^\\\\/]');
  return new RegExp(`^${body}$`);
}

function safeList(dir) {
  try { return fs.readdirSync(dir); } catch (e) { return []; }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

function walkDirs(dir) {
  const out = [dir];
  for (const name of safeList(dir)) {
    const p = path.join(dir, name);
    try { if (fs.statSync(p).isDirectory()) out.push(...walkDirs(p)); } catch (e) { /* 跳过 */ }
  }
  return out;
}

function globFiles(pattern, base) {
  const abs = path.isAbsolute(pattern) ? pattern : path.resolve(base, pattern);
  if (!/[*?]/.test(pattern)) return isFile(abs) ? [abs] : [];
  const segs = abs.split(/[\\/]+/).filter((s, i) => s !== '' || i === 0);
  let i = 0;
  const fixed = [];
  while (i < segs.length && !/[*?]/.test(segs[i])) { fixed.push(segs[i]); i += 1; }
  let cur = [fixed.join(path.sep)];
  for (; i < segs.length; i += 1) {
    const seg = segs[i];
    const next = [];
    for (const dir of cur) {
      if (seg === '**') next.push(...walkDirs(dir));
      else if (/[*?]/.test(seg)) {
        const re = segRe(seg);
        for (const name of safeList(dir)) if (re.test(name)) next.push(path.join(dir, name));
      } else next.push(path.join(dir, seg));
    }
    cur = next;
  }
  return cur.filter(isFile);
}

function expandAll(patterns) {
  const out = [];
  for (const pat of patterns) {
    const bases = [process.cwd()];
    if (path.resolve(ROOT) !== path.resolve(process.cwd())) bases.push(ROOT);
    let hits = [];
    for (const base of bases) {
      hits = globFiles(pat, base);
      if (hits.length) break;
    }
    if (!hits.length) warn(`没有匹配到文件：${pat}`);
    for (const h of hits) if (!out.includes(h)) out.push(h);
  }
  out.sort();
  return out;
}

function rel(p) {
  const r = path.relative(ROOT, p);
  return r && !r.startsWith('..') ? r.split(path.sep).join('/') : p;
}

/* ---------------- 名称归一（build 与结果文件对齐用） ---------------- */

const norm = (s) => String(s === undefined || s === null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
const STRONG = /^[a-z0-9_]+-b\d+$/;

function readJson(file) {
  // 容忍 UTF-8 BOM 与 CRLF（Windows 上常见的编辑产物）
  const body = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(body);
}

/* ---------------- 仓库结构参数（--fetch-meta） ----------------
 * 配装文件里每件装备只有 uid / templateId / name；插槽数、点数、档位在仓库条目上。
 * 这里按账号清单登录后回读 /api/v1/me/warehouse，建两张索引：
 *   META_BY_ACCOUNT  账号 → (uid → 仓库条目)  ← 起始物品（item_251 之类）各号同名但插槽/点数不同，必须按账号查
 *   META_BY_UID      uid → 条目[]             ← 兜底：账号不在清单里时用（同 uid 结构一致才可信）
 * 结构参数这些值由 ai-grant --standard 按 uid 种子随机，故「同名不同结构」是真的存在。
 */
let META_BY_ACCOUNT = new Map();
let META_BY_UID = new Map();
let META_SOURCE = null;

async function httpJson(base, apiPath, opts) {
  const o = opts || {};
  const headers = { accept: 'application/json' };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  let body;
  if (o.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(o.body);
  }
  const res = await fetch(`${String(base).replace(/\/+$/, '')}${apiPath}`, {
    method: o.method || 'GET', headers, body, signal: AbortSignal.timeout(o.timeoutMs || 60000),
  });
  const raw = await res.text();
  let json = null;
  try { json = raw === '' ? null : JSON.parse(raw); } catch (e) { json = null; }
  if (!json || json.ok !== true) {
    const err = json && json.error && typeof json.error === 'object' ? json.error : (json || {});
    const msg = `${res.status} ${err.code || ''} ${err.message || raw.slice(0, 160)} @ ${apiPath}`;
    throw new Error(msg.replace(/\s+/g, ' ').trim());
  }
  return json.data;
}

function rosterOf(file) {
  const body = readJson(file);
  if (Array.isArray(body)) return body;
  for (const k of ['accounts', 'builds', 'loadouts', 'list']) {
    if (Array.isArray(body[k])) return body[k];
  }
  return [];
}

/** 账号清单 → 逐号 GET /me/warehouse，索引 uid → 仓库条目（结构字段全在这里） */
async function fetchWarehouseMeta(rosterFile, base) {
  const abs = path.resolve(rosterFile);
  const roster = rosterOf(abs);
  if (!roster.length) throw new Error(`账号清单 ${rel(abs)} 里没读到账号（要 [{name,account,password}]）`);
  const byAccount = new Map();
  const byUid = new Map();
  const fails = [];
  let okAccounts = 0;
  let okItems = 0;
  for (const acc of roster) {
    const username = acc && (acc.account || acc.name || acc.username);
    const password = acc && (acc.password || acc.pass);
    if (!username || !password) { fails.push(`${JSON.stringify(acc)}（缺账号或密码）`); continue; }
    try {
      const auth = await httpJson(base, '/api/v1/auth/login', { method: 'POST', body: { username, password } });
      if (!auth || typeof auth.token !== 'string') throw new Error('登录响应里没有 token');
      const wh = await httpJson(base, '/api/v1/me/warehouse', { token: auth.token });
      const buckets = (wh && wh.buckets) || {};
      const mine = new Map();
      let n = 0;
      for (const arr of Object.values(buckets)) {
        if (!Array.isArray(arr)) continue;
        for (const it of arr) {
          if (!it || !it.uid) continue;
          const uid = String(it.uid);
          mine.set(uid, it);
          if (!byUid.has(uid)) byUid.set(uid, []);
          byUid.get(uid).push(it);
          n += 1;
        }
      }
      byAccount.set(norm(username), mine);
      okAccounts += 1;
      okItems += n;
      process.stderr.write(`  · fetch-meta ${username} 回读 ${n} 件\n`);
    } catch (e) {
      fails.push(`${username}：${e && e.message ? e.message : e}`);
    }
  }
  if (fails.length) warn(`--fetch-meta 有 ${fails.length} 个账号没拉到（${fails.slice(0, 3).join('；')}${fails.length > 3 ? ' …' : ''}）`);
  if (!okAccounts) throw new Error(`--fetch-meta 一个账号都没拉到（${rel(abs)} → ${base}）`);
  META_BY_ACCOUNT = byAccount;
  META_BY_UID = byUid;
  META_SOURCE = {
    roster: rel(abs), base: String(base), accounts: okAccounts, failed: fails.length,
    items: okItems, endpoint: '/api/v1/me/warehouse',
  };
  return META_SOURCE;
}

/** 账号 + uid → 仓库条目；先按账号查（起始物品 uid 各号同名不同结构），再按 uid 兜底 */
function metaOf(account, uid) {
  if (!uid) return null;
  const id = String(uid);
  const key = norm(account);
  if (key) {
    const mine = META_BY_ACCOUNT.get(key);
    if (mine && mine.has(id)) return mine.get(id);
  }
  const list = META_BY_UID.get(id);
  return list && list.length ? list[0] : null;
}

/* ---- 结构参数抽取 ---- */

function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** slots[] → ['atk','any','mp',…]（角色插槽 / 技能槽） */
function slotTypesOf(obj) {
  const arr = obj && Array.isArray(obj.slots) ? obj.slots : null;
  if (!arr) return null;
  const types = arr.map((s) => (s && typeof s.type === 'string' && s.type ? s.type : '?'));
  return types.length ? types : null;
}

/** 结构参数（变体维度）。优先仓库回读（--fetch-meta），其次配装文件自带；都没有 → null（退回纯 templateId） */
function structureOf(kind, node, metaEntry) {
  const a = metaEntry && typeof metaEntry === 'object' ? metaEntry : {};
  const b = node && typeof node === 'object' ? node : {};
  const pick = (f) => (a[f] !== undefined && a[f] !== null ? a[f] : b[f]);
  const obj = (f) => ((a[f] && typeof a[f] === 'object') ? a[f] : ((b[f] && typeof b[f] === 'object') ? b[f] : null));
  const v = {
    slotCount: numOrNull(pick('slotCount')),
    points: numOrNull(pick('pluginPoints')),
    tier: numOrNull(pick('tier')),
    pointCost: numOrNull(pick('pointCost')),
    slotTypes: slotTypesOf(a) || slotTypesOf(b) || null,
    params: obj('params'),
    stats: obj('stats'),
    regen: obj('regen'),
    from: metaEntry ? 'warehouse' : 'loadout',
  };
  if (kind === '角色') {
    v.totalSlots = v.slotCount;
    return (v.slotCount === null && v.points === null) ? null : v;
  }
  if (kind === '技能') {
    // 真实总槽数 = slots[] 长度（= 1 专属 + slotCount 个通用）；只有 slotCount 时补上专属槽
    v.totalSlots = v.slotTypes ? v.slotTypes.length : (v.slotCount === null ? null : v.slotCount + 1);
    return v.totalSlots === null ? null : v;
  }
  return (v.tier === null && v.pointCost === null) ? null : v;
}

/** 变体键：同一个聚合函数，三类各用各的结构参数 */
function variantKeyOf(baseKey, kind, v) {
  if (!v) return baseKey;
  if (kind === '角色') {
    if (v.slotCount !== null && v.points !== null) return `${baseKey}|slots${v.slotCount}|pts${v.points}`;
    return baseKey;
  }
  if (kind === '技能') return v.totalSlots === null ? baseKey : `${baseKey}|slots${v.totalSlots}`;
  return v.tier === null ? baseKey : `${baseKey}|t${v.tier}`;
}

/** 变体短标签：5槽 · 13点 / 5槽 / T3 */
function variantLabelOf(kind, v) {
  if (!v) return '';
  if (kind === '角色') {
    const parts = [];
    if (v.slotCount !== null) parts.push(`${v.slotCount}槽`);
    if (v.points !== null) parts.push(`${v.points}点`);
    return parts.join(' · ');
  }
  if (kind === '技能') return v.totalSlots === null ? '' : `${v.totalSlots}槽`;
  return v.tier === null ? '' : `T${v.tier}`;
}

/** 名称列：均衡 · 5槽 · 13点 / 平射 · 5槽 / 穿甲 · T3 */
function variantNameOf(baseName, kind, v) {
  const lab = variantLabelOf(kind, v);
  return lab ? `${baseName} · ${lab}` : baseName;
}


/* ---------------- 物品抽取 ---------------- */

const ITEM_ID_RE = /\bitem_[0-9A-Za-z_]+/g;
const NAME_FIELDS = ['name', 'label', 'displayName', 'title'];
const TEMPLATE_FIELDS = ['templateId', 'template', 'skillTemplate', 'skillType', 'class', 'category', 'type'];

/* 类别判定 = **显式 id 前缀规则**（2026-11-21 修订：不再靠 role/skill/plugin 字样猜，
 * 因为标准化数据里 `rp_dodge_c3` 不含 "role"、`sk_mult` 不含 "plugin"）：
 *   role_  → 角色        skill_ → 技能
 *   rp_    → 角色插件    sk_    → 技能插件
 *   ex_    → 技能插件（专属技能插件，专属插件都是技能侧）
 * 前缀认不出时的顺序：显式 kind 字段 → 文本关键词（旧 runs 的 `rolePlugin …` 写法）→ 路径线索。
 */
const KIND_PREFIX_RULES = [
  { re: /^role_/i, kind: '角色' },
  { re: /^skill_/i, kind: '技能' },
  { re: /^rp_/i, kind: '角色插件' },
  { re: /^sk_/i, kind: '技能插件' },
  { re: /^ex_/i, kind: '技能插件' },
];

const KIND_FIELD_MAP = {
  role: '角色', roleItem: '角色', roles: '角色',
  skill: '技能', skillItem: '技能', skills: '技能',
  roleplugin: '角色插件', roleplugins: '角色插件',
  skillplugin: '技能插件', skillplugins: '技能插件',
};

/** 按 id 前缀判定类别（认不出返回 null） */
function kindOfId(id) {
  const s = String(id === undefined || id === null ? '' : id);
  if (!s) return null;
  for (const r of KIND_PREFIX_RULES) if (r.re.test(s)) return r.kind;
  return null;
}

/** 数据里的显式类别字段（前缀认不出时才用） */
function kindOfField(node) {
  if (!node || typeof node !== 'object') return null;
  for (const f of ['kind', 'itemKind', 'type']) {
    const v = node[f];
    if (typeof v !== 'string') continue;
    if (KINDS.includes(v)) return v;
    const k = KIND_FIELD_MAP[v.toLowerCase()];
    if (k) return k;
  }
  return null;
}

function textKind(s) {
  const t = String(s);
  if (/\bskillPlugin\b/i.test(t)) return '技能插件';
  if (/\bskill_[a-z]/i.test(t)) return '技能';
  if (/\brolePlugin\b/i.test(t)) return '角色插件';
  if (/\brole_[a-z]/i.test(t)) return '角色';
  if (/\bsk_[a-z]/i.test(t)) return '技能插件';
  if (/\bex_[a-z]/i.test(t)) return '技能插件';
  return null;
}

function pathKind(pathKeys) {
  const joined = pathKeys.join('.').toLowerCase();
  if (/detached/.test(joined)) return 'skip';
  if (/skillplugins?|plugins\.skill/.test(joined)) return '技能插件';
  if (/roleplugins?|plugins\.role/.test(joined)) return '角色插件';
  if (/\brole[s]?(item|info|equip)\b|character/.test(joined)) return '角色';
  if (/skill/.test(joined)) return '技能';
  return null;
}

/** 从一段文本里切出可读名字（去掉 item id / 括号补充 / 效果尾） */
function cleanLabel(segment, id) {
  let t = String(segment || '');
  if (id) t = t.split(id).join(' ');
  t = t.split(/[（(]/)[0];
  t = t.split(' → ')[0];
  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[·:：,，\-–—]+\s*/, '').trim();
  if (!t) return '';
  const toks = t.split(' ');
  const head = toks[0].includes('/') ? toks[0] : toks.slice(0, 2).join(' ');
  return head.length > 42 ? `${head.slice(0, 42)}…` : head;
}

function templateOf(obj, raw) {
  if (obj && typeof obj === 'object') {
    for (const f of TEMPLATE_FIELDS) {
      const v = obj[f];
      if (typeof v === 'string' && kindOfId(v)) return v;
    }
  }
  const m = /\b((?:role|skill)_[a-z_]+)\b/i.exec(String(raw || ''));
  return m ? m[1] : null;
}

/** 一套配装 → [{kind, templateId(实例), template(模板/词条 id), name, quality, structure}]（同套内去重）
 *  实例 id 优先 itemUid（标准化数据里 uid 与 templateId 同名，itemUid 才是每账号唯一的那件），
 *  没有 itemUid 时退回 uid / templateId。
 *  account = 该套配装所属账号（起始物品 uid 各号同名不同结构，结构参数要按账号查仓库条目） */
function harvestBuild(entry, account) {
  const out = new Map();
  const push = (kind, instId, tplId, name, raw, quality, structure) => {
    if (!kind || !instId) return;
    const k = `${kind}::${instId}`;
    const prev = out.get(k);
    if (prev) {
      if (!prev.name && name) prev.name = name;
      if (!prev.template && tplId) prev.template = tplId;
      if (!prev.quality && quality) prev.quality = quality;
      if (!prev.structure && structure) prev.structure = structure;
      return;
    }
    out.set(k, {
      kind,
      templateId: String(instId),
      name: name || tplId || String(instId),
      template: tplId || null,
      quality: quality || null,
      structure: structure || null,
      raw: String(raw || ''),
    });
  };

  const visit = (node, pathKeys) => {
    if (node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const v of node) visit(v, pathKeys);
      return;
    }
    if (typeof node === 'string') {
      // 旧 runs 的纯文本形态：一条字符串 = 一件装备；只认第一处 item_ 实例
      const text = node;
      const hit = ITEM_ID_RE.exec(text);
      ITEM_ID_RE.lastIndex = 0;
      if (!hit) return;
      const kindPath = pathKind(pathKeys);
      if (kindPath === 'skip') return;
      const tpl = templateOf(null, text);
      const kind = kindOfId(tpl) || textKind(text) || kindPath || KIND_FALLBACK;
      const seg = text.slice(hit.index + hit[0].length);
      push(kind, hit[0], tpl, cleanLabel(seg, hit[0]), text, observedQuality(text));
      return;
    }
    if (typeof node !== 'object') return;

    const kindPath = pathKind(pathKeys);
    if (kindPath === 'skip') return;

    // 结构化物品：templateId / uid / itemUid 能被前缀规则认出，或带显式 kind 字段
    const tplId = [node.templateId, node.template, node.skillTemplate]
      .find((v) => typeof v === 'string' && v) || null;
    const uid = [node.itemUid, node.uid, node.itemId, node.id]
      .find((v) => typeof v === 'string' && v) || null;
    const kind = kindOfId(tplId) || kindOfId(node.uid) || kindOfId(uid) || kindOfField(node) || null;
    // 容器（配装表 / 账号表）不当物品：没有自身类别、且带子集合
    const isContainer = !kind && (Array.isArray(node.skills) || Array.isArray(node.plugins)
      || Array.isArray(node.builds) || Array.isArray(node.accounts) || Array.isArray(node.loadouts));

    if (kind && !isContainer) {
      const nameField = NAME_FIELDS.map((f) => node[f]).find((v) => typeof v === 'string' && v);
      const quality = typeof node.quality === 'string' && node.quality ? node.quality.toLowerCase() : null;
      const instId = uid || tplId;
      // 结构参数：仓库条目（--fetch-meta）优先，配装文件自带字段次之
      const structure = structureOf(kind, node, metaOf(account, instId));
      push(kind, instId, tplId, nameField || null, JSON.stringify(node), quality, structure);
      // 角色 / 技能对象内嵌的 plugins[] 继续往下抓（uid 与 templateId 同名的重复项由 out 去重）
      for (const [k, v] of Object.entries(node)) {
        if (/plugins?$/i.test(k)) visit(v, [...pathKeys, k]);
      }
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      if (/^(program|programHash|aiId|ai|snapshot|snapshotHash|panel|verified|hash|note|complete|_)/i.test(k)) continue;
      visit(v, [...pathKeys, k]);
    }
  };

  visit(entry, []);
  return [...out.values()];
}

/* ---------------- 模板层：mythic（青）标准数值 ----------------
 * 口径（单一来源 = server/data/*.json，只读）：
 *   青标准系数 k = mythic.statRange 中值 = 1.80（青区间 1.60–2.00 的代表值）
 *   角色  = 模板 baseStats → 类型修饰（typeModifiers，固定套用）→ ×k → 取整（下限 1）
 *           插槽数 = mythic.roleSlotRange 中值；插件点数 = mythic.pluginPointsRange 中值
 *   技能  = 倍率 baseMultiplier×k（保留 3 位）、冷却 round(cooldown×k)（下限 0）；
 *           消耗 / 射程 / 范围 / 弹级 / 位移 / 弹幕数 = 模板原样拷贝（生成器不随品质浮动）
 *           插槽 = 1 专属 + mythic.skillSlotRange 中值 个通用
 *   插件  = 词条基础值 ×k（affix-registry.roll：int → 取整，stat → 保留 3 位）+ 点数 + 适用槽类型
 *           slot:exclusive 的覆盖型字段不随品质浮动，按模板原样展示
 *   本轮所有账号都是「发装 mythic 标准装备」，故页面品质列统一按 青（mythic）展示，
 *   配装文本里登记的旧品质（common/rare/epic/legendary）只放到详情里作参考。
 */

const DATA_DIR = path.join(ROOT, 'server', 'data');

function dataDoc(name, fallback) {
  const abs = path.join(DATA_DIR, name);
  try { return readJson(abs); } catch (e) {
    warn(`读不到模板 ${rel(abs)}（${e && e.message ? e.message : e}）→ 该段青标准值留空`);
    return fallback;
  }
}

const QUAL_DOC = dataDoc('qualities.json', { qualities: [], typeModifiers: {} });
const ROLE_DOC = dataDoc('role-templates.json', { roleTemplates: [], typeModifiers: {} });
const SKILL_DOC = dataDoc('skill-templates.json', { skillTemplates: [] });
const PLUGIN_DOC = dataDoc('plugins.json', { plugins: [] });
const AFFIX_DOC = dataDoc('affix-registry.json', { affixes: {} });

const QUALITY_LIST = Array.isArray(QUAL_DOC.qualities) ? QUAL_DOC.qualities : [];
const QUALITY_BY_ID = Object.fromEntries(QUALITY_LIST.map((q) => [q.id, q]));
const MYTH = QUALITY_BY_ID.mythic
  || { id: 'mythic', name: '青', color: '#1abc9c', statRange: [1.6, 2], roleSlotRange: [4, 6], skillSlotRange: [3, 4], pluginPointsRange: [10, 15] };
const ROLE_BY_ID = Object.fromEntries((ROLE_DOC.roleTemplates || []).map((t) => [t.id, t]));
const SKILL_BY_ID = Object.fromEntries((SKILL_DOC.skillTemplates || []).map((t) => [t.id, t]));
const PLUGIN_LIST = Array.isArray(PLUGIN_DOC.plugins) ? PLUGIN_DOC.plugins : [];
const PLUGIN_BY_ID = Object.fromEntries(PLUGIN_LIST.map((p) => [p.id, p]));
const AFFIXES = AFFIX_DOC.affixes || {};
const STAT_DIMS = ['hp', 'atk', 'def', 'sp', 'mp'];
const COST_DIMS = ['hp', 'mp', 'sp'];

/* ---- 页面「展开详情」用的极简键值行：一行一项，只放具体数值，不放任何派生指标 ----
 *   2026-11-21 用户口径：属性名统一成英文缩写 HP / ATK / DEF / SP / MP（原来写 生命/攻击/防御/体力/法力）。
 *   插槽类型（atk/def/hp/sp/mp/special/any）本来就是小写 id，保持原样不动。
 */
const STAT_CN = { hp: 'HP', atk: 'ATK', def: 'DEF', sp: 'SP', mp: 'MP' };
const SPECIAL_CN = {
  dodgeChance: '闪避率', critChance: '暴击率', lifesteal: '吸血',
  thorns: '反伤', critMul: '暴击倍率', lowHpAtk: '残血加攻',
};
const ROLE_SLOT_POOL = ['atk', 'sp', 'def', 'mp', 'special'];
const OVERRIDE_CN = {
  multiplier: '倍率', cooldown: '冷却', cost: '消耗', range: '射程', bulletLevel: '弹级',
  bulletCount: '弹幕数', distance: '位移', area: '范围', passThroughEnemy: '穿透',
  dealDamage: '造成伤害', fullDodgeDuring: '全程闪避',
};
const FX_CN = { control: '控制', continuous: '持续', flatTrueDamage: '真实伤害' };
const AFFIX_CN = {
  atk_pct: 'ATK·百分比', atk_flat: 'ATK·数值', def_pct: 'DEF·百分比', def_flat: 'DEF·数值',
  hp_pct: 'HP·百分比', hp_flat: 'HP·数值', sp_cap: 'SP上限·百分比', mp_cap: 'MP上限·百分比',
  sp_flat: 'SP·数值', mp_flat: 'MP·数值',
  sp_regen: 'SP回复', mp_regen: 'MP回复', hp_regen: 'HP回复',
  dodge_chance: '闪避', crit_chance: '暴击率', lifesteal: '吸血', thorns: '反伤',
  critMul: '暴击倍率', lowHpAtk: '残血加攻',
  mult_up: '倍率提升', cooldown_down: '冷却缩减', range_plus: '射程', bullet_plus: '弹幕数',
  level_up: '穿甲（弹级）', distance_plus: '位移', cost_down: '消耗缩减',
  cost_down_sp: 'SP消耗缩减', cost_down_mp: 'MP消耗缩减', true_convert: '真伤转换',
  stun: '眩晕', knockback: '击退', pull: '拉拽', dot: '持续伤害',
  true_dmg: '真实伤害', cast_buff: '施放增益',
};

/** 词条的一句话效果（只用词条注册表里的机制字段，不编造数值）
 *  v 传的是「实际生效值」= 词条注册表 / 插件表里的基础值（ai-grant --standard 写入的就是它） */
function affixEffect(id, v) {
  if (id === 'true_convert') return '改为真实伤害';
  const reg = AFFIXES[id] || {};
  const labelOf = (f) => OVERRIDE_CN[f] || f;
  if (reg.agg) return `${STAT_CN[reg.agg.target] || reg.agg.target} ${affixText(id, v)}`;
  if (reg.special) return `${SPECIAL_CN[reg.special] || reg.special} ${affixText(id, v)}`;
  const op = reg.skillOp;
  if (op) {
    if (op.op === 'add') return `${labelOf(op.field)} +${trimNum(v)}`;
    if (op.op === 'sub') return `${labelOf(op.field)} −${trimNum(Math.abs(Number(v)))}`;
    if (op.op === 'scalePct' || op.op === 'scaleCooldownPct') return `${labelOf(op.field)} ${affixText(id, v)}`;
    if (op.op === 'scaleCostCeil') return `消耗 ${affixText(id, v)}`;
    if (op.op === 'scaleCostCeilByDim') return `${STAT_CN[op.dim] || String(op.dim).toUpperCase()} 消耗 ${affixText(id, v)}`;
    if (op.op === 'setTrueDamage') return '改为真实伤害';
    if (op.op === 'addSlot') return `${labelOf(op.slot)} 槽 +${trimNum(v)}`;
    if (op.op === 'addSpecial') return `${SPECIAL_CN[op.field] || op.field} +${trimNum(v)}`;
  }
  if (reg.regen) return affixText(id, v);
  if (reg.hitEffect) return `命中 ${FX_CN[reg.hitEffect.kind] || reg.hitEffect.kind}`;
  if (reg.castEffect) return `施放 ${FX_CN[reg.castEffect.kind] || reg.castEffect.kind}`;
  return '';
}

const midOf = (range, fallback) => (Array.isArray(range) && range.length === 2
  && Number.isFinite(Number(range[0])) && Number.isFinite(Number(range[1]))
  ? (Number(range[0]) + Number(range[1])) / 2 : fallback);
const r3 = (x) => Math.round(Number(x) * 1000) / 1000;

const MYTH_FACTOR = r3(midOf(MYTH.statRange, 1.8));
const MYTH_ROLE_SLOTS = Math.round(midOf(MYTH.roleSlotRange, 5));
const MYTH_SKILL_SLOTS = Math.round(midOf(MYTH.skillSlotRange, 3.5));
const MYTH_POINTS = Math.round(midOf(MYTH.pluginPointsRange, 12.5));
const MYTH_COLOR = MYTH.color || '#1abc9c';

const QUALITY_RE = new RegExp(`\\b(${QUALITY_LIST.map((q) => q.id).join('|') || 'mythic'})\\b`, 'i');

/** 配装文本里登记的（旧）品质——只作参考，不参与标准值计算 */
function observedQuality(raw) {
  const m = QUALITY_RE.exec(String(raw || ''));
  return m ? m[1].toLowerCase() : null;
}

const fmtRange = (v) => {
  if (Array.isArray(v)) return `[${v.join(', ')}]`;
  if (v === undefined || v === null) return '—';
  return String(v);
};

/** 品质区间：4–6（闭区间简写） */
const fmtSpan = (r) => (Array.isArray(r) && r.length === 2 ? `${r[0]}–${r[1]}` : fmtRange(r));

const trimNum = (v) => {
  const n = r3(v);
  return Number.isInteger(n) ? String(n) : String(n);
};

/* ---- 结构参数的模板级聚合展示（各变体不同 → 写区间） ---- */

/** 若干个「数值 / 列表 / null」→ 去重升序数字数组 */
function numsOf(...args) {
  const out = [];
  for (const a of args) {
    if (a === null || a === undefined) continue;
    const list = Array.isArray(a) ? a : [a];
    for (const x of list) {
      const n = Number(x);
      if (Number.isFinite(n)) out.push(n);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** 一组数字 → '5' / '4–6'（没有 → null） */
function spanOf(nums) {
  const list = numsOf(nums);
  if (!list.length) return null;
  return list.length === 1 ? String(list[0]) : `${list[0]}–${list[list.length - 1]}`;
}

/** 插槽排布：只有一种写死它，多种写「N 种排布，例 …」 */
function slotMixText(mixes, poolFallback) {
  const list = (mixes || []).filter((m) => Array.isArray(m) && m.length);
  if (!list.length) return poolFallback || null;
  const seen = [];
  for (const m of list) {
    const s = m.join('·');
    if (!seen.includes(s)) seen.push(s);
  }
  const first = seen[0].split('·').join(' / ');
  return seen.length > 1 ? `${seen.length} 种排布，例 ${first}` : first;
}

/** 词条数值的展示文本（stat 型小数值 = 百分比；flat 型 = 数值；含语义特例） */
function affixText(id, v) {
  if (id === 'true_convert') return '改为真实伤害';
  if (id === 'critMul') return `+${Number(v).toFixed(2)}（暴击倍率）`;
  const n = Number(v);
  const body = Math.abs(n) < 1 ? `${(n * 100).toFixed(1)}%` : trimNum(n);
  return n >= 0 ? `+${body}` : body;
}

function roleStd(templateId, v, agg) {
  const t = ROLE_BY_ID[templateId];
  if (!t) return null;
  const base = t.baseStats || {};
  const mod = {};
  for (const k of STAT_DIMS) mod[k] = Number(base[k]) || 0;
  const mods = ROLE_DOC.typeModifiers || {};
  const notes = [];
  const sortByBase = (a, b) => (mod[b] - mod[a]) || (STAT_DIMS.indexOf(a) - STAT_DIMS.indexOf(b));
  if (t.type === 'specialized' && t.highStat) {
    const high = (mods.specialized && mods.specialized.high) || 1.3;
    const low = (mods.specialized && mods.specialized.low) || 0.7692307692307693;
    mod[t.highStat] = base[t.highStat] * high;
    const others = STAT_DIMS.filter((k) => k !== t.highStat).sort(sortByBase);
    mod[others[0]] = base[others[0]] * low;
    notes.push(`特化口径：${t.highStat} ×${high.toFixed(2)}；${others[0]} ×${low.toFixed(4)}（取基数最高的其余维，固定不随机）`);
  } else if (t.type === 'expert' && t.highStat) {
    const high = (mods.expert && mods.expert.high) || 1.5;
    const spread = (mods.expert && Array.isArray(mods.expert.spread) && mods.expert.spread.length)
      ? mods.expert.spread.map(Number) : [1.2, 0.6666666666666666, 0.8333333333333334, 1];
    const geo = Math.pow(spread.reduce((a, b) => a * b, 1), 1 / spread.length);
    mod[t.highStat] = base[t.highStat] * high;
    for (const k of STAT_DIMS) if (k !== t.highStat) mod[k] = base[k] * geo;
    notes.push(`专家口径：${t.highStat} ×${high.toFixed(2)}；其余四维各 ×${geo.toFixed(4)}（spread 几何均摊，乘积守恒）`);
  }
  const stats = {};
  for (const k of STAT_DIMS) stats[k] = Math.max(1, Math.round(mod[k] * MYTH_FACTOR));
  /* 实际生效值：ai-grant --standard=true 的 standardizeItem 直接写模板 baseStats（不乘类别修饰、不乘品质系数） */
  const liveStats = {};
  for (const k of STAT_DIMS) liveStats[k] = Math.max(1, Math.round(Number(base[k]) || 0));
  const regen = t.regen || {};
  /* 结构参数：模板级取各变体的并集（→ 区间），实例级取该件的真实值 */
  const slotNums = numsOf(agg && agg.slotCounts, v && v.slotCount);
  const pointNums = numsOf(agg && agg.pointsList, v && v.points);
  const mixes = (agg && agg.slotMixes) || (v && v.slotTypes ? [v.slotTypes] : []);
  const slotText = spanOf(slotNums);
  const pointsText = spanOf(pointNums);
  const mixText = slotMixText(mixes, ROLE_SLOT_POOL.join(' / '));
  const liveOf = (dim) => spanOf(numsOf(agg && agg.stats && agg.stats[dim], v && v.stats && v.stats[dim])) || String(liveStats[dim]);
  const regenOf = (dim) => spanOf(numsOf(agg && agg.regen && agg.regen[dim], v && v.regen && v.regen[dim])) || String(Number(regen[dim]) || 0);
  const rows = [
    ['HP', stats.hp],
    ['ATK', stats.atk],
    ['DEF', stats.def],
    ['SP', stats.sp],
    ['MP', stats.mp],
    ['回复 / tick', `mp +${regenOf('mp')} · sp +${regenOf('sp')}`],
    ['插槽数', slotText ? `${slotText} 槽` : `${MYTH_ROLE_SLOTS}（青区间 ${fmtSpan(MYTH.roleSlotRange)}）`],
    ['插件点数', pointsText ? `${pointsText} 点` : `${MYTH_POINTS} 点（青区间 ${fmtSpan(MYTH.pluginPointsRange)}）`],
  ];
  const brief = [
    // 主值 = 实际生效值（standard 发装写的就是模板 baseStats）→ 一行五维：`HP 120 · ATK 19 · DEF 11 · SP 90 · MP 80`
    //   （2026-11-21 用户口径：属性名统一 HP / ATK / DEF / SP / MP）
    ['五维', STAT_DIMS.map((k) => `${STAT_CN[k]} ${liveOf(k)}`).join(' · ')],
    // 参考行：青上限（模板 baseStats × 青系数），同样只用缩写，四维一一对应
    ['青上限', STAT_DIMS.map((k) => `${STAT_CN[k]} ${Math.round(Number(base[k] || 0) * MYTH_FACTOR)}`).join(' · ')],
    ['插槽', slotText ? `${slotText}（${mixText}）` : `${MYTH_ROLE_SLOTS}（${ROLE_SLOT_POOL.join('/')}）`],
    ['点数', pointsText || String(MYTH_POINTS)],
  ];
  return {
    quality: 'mythic', qualityName: MYTH.name || '青', color: MYTH_COLOR, factor: MYTH_FACTOR,
    kind: 'role', template: t.id, templateName: t.name || t.id, roleType: t.type,
    stats, liveStats, regen: { mp: Number(regen.mp) || 0, sp: Number(regen.sp) || 0 }, rows, brief, notes,
    slotText, pointsText, mixText,
    variant: {
      slotCount: slotText, points: pointsText, totalSlots: slotText,
      slotMixes: mixes.map((m) => m.join('/')),
    },
  };
}

function skillStd(templateId, v, agg) {
  const t = SKILL_BY_ID[templateId];
  if (!t) return null;
  const k = MYTH_FACTOR;
  const mul = r3((Number(t.baseMultiplier) || 0) * k);
  const cd = Math.max(0, Math.round((Number(t.cooldown) || 0) * k));
  const cost = t.baseCost || {};
  /* 结构参数：真实槽数 / 真实 params（standard 发装写入的就是这些值） */
  const paramsList = (agg && Array.isArray(agg.paramsList) && agg.paramsList.length)
    ? agg.paramsList
    : (v && v.params ? [v.params] : []);
  const slotNums = numsOf(agg && agg.slotCounts, v && v.totalSlots);
  const slotText = spanOf(slotNums);
  const universal = () => {
    const gens = [];
    for (const n of numsOf(slotNums)) gens.push(Math.max(0, n - 1));
    return spanOf(gens);
  };
  const paramSpan = (f) => spanOf(paramsList.map((p) => (p && p[f] !== undefined ? p[f] : null)));
  const costSpan = (d) => spanOf(paramsList.map((p) => (p && p.cost ? p.cost[d] : null)));
  const mulText = paramSpan('multiplier');
  const cdText = paramSpan('cooldown');
  const rows = [
    ['类型', `${t.type}（${t.name || t.id}）`],
    ['倍率', `×${mul.toFixed(3)}${mulText ? `（实际 ×${mulText}）` : ''}`],
    ['消耗', COST_DIMS.map((d) => {
      const real = costSpan(d);
      return `${d.toUpperCase()} ${real === null ? (Number(cost[d]) || 0) : real}`;
    }).join(' · ')],
    ['冷却', `${cdText === null ? cd : cdText} tick${cdText === null ? '' : `（青上限 ${cd}）`}`],
    ['弹级', String(t.bulletLevel === undefined ? '—' : t.bulletLevel)],
    ['射程', fmtRange(t.range)],
  ];
  if (t.area !== undefined) rows.push(['范围', fmtRange(t.area)]);
  if (t.bulletCount !== undefined) rows.push(['弹幕数', String(t.bulletCount)]);
  if (t.distance !== undefined) rows.push(['位移', `${t.distance} 格`]);
  if (t.falloff !== undefined) rows.push(['衰减', `${Math.round((Number(t.falloff) || 0) * 100)}%`]);
  rows.push(['插槽', slotText
    ? `${slotText}（1 专属 + ${universal()} 通用）`
    : `1 专属 + ${MYTH_SKILL_SLOTS} 通用（青区间 ${fmtSpan(MYTH.skillSlotRange)}）`]);
  const brief = [
    ['类型', String(t.type)],
    // 实际生效值 = 该件实例的 params（standard 发装写入 round2(baseMultiplier) / 模板 cooldown）；青上限作参考
    ['倍率', mulText === null ? String(r3(Number(t.baseMultiplier) || 0)) : mulText, `青上限 ${r3((Number(t.baseMultiplier) || 0) * k)}`],
    ['冷却', cdText === null ? String(Number(t.cooldown) || 0) : `${cdText} tick`],
    ['射程', fmtRange(t.range)],
    ['弹级', String(t.bulletLevel === undefined ? '—' : t.bulletLevel)],
  ];
  if (t.area !== undefined) brief.push(['范围', fmtRange(t.area)]);
  if (t.bulletCount !== undefined) brief.push(['弹幕数', String(t.bulletCount)]);
  if (t.distance !== undefined) brief.push(['位移', `${t.distance} 格`]);
  brief.push(['消耗', COST_DIMS.map((d) => {
    const real = costSpan(d);
    return `${STAT_CN[d] || d.toUpperCase()} ${real === null ? (Number(cost[d]) || 0) : real}`;
  }).join(' / ')]);
  brief.push(['插槽', slotText
    ? `${slotText}（1 专属 + ${universal()} 通用）`
    : `1 专属 + ${MYTH_SKILL_SLOTS} 通用（青区间 ${fmtSpan(MYTH.skillSlotRange)}）`]);
  return {
    quality: 'mythic', qualityName: MYTH.name || '青', color: MYTH_COLOR, factor: MYTH_FACTOR,
    kind: 'skill', template: t.id, templateName: t.name || t.id, skillType: t.type,
    multiplier: mul, cooldown: cd, cost: { mp: Number(cost.mp) || 0, sp: Number(cost.sp) || 0, hp: Number(cost.hp) || 0 },
    bulletLevel: t.bulletLevel === undefined ? null : t.bulletLevel, range: t.range,
    rows, brief, notes: [`倍率/冷却青上限随品质（×${k}）；消耗/射程/范围/弹级/位移按模板原样拷贝`],
    slotText,
    variant: { totalSlots: slotText, slotCount: slotText, multiplier: mulText, cooldown: cdText },
  };
}

/** 从配装文本里认出插件实体：先插件 id（sk_/ex_/rp_），再词条 id（取最长匹配），最后别名 */
const AFFIX_ALIAS = { crit: 'crit_chance', dodge: 'dodge_chance' };

function pluginResolve(item) {
  const wantedKind = item.kind === '角色插件' ? 'rolePlugin' : 'skillPlugin';
  const pool = PLUGIN_LIST.filter((p) => p.kind === wantedKind);
  if (!pool.length) return null;
  const raw = String(item.raw || item.name || '');
  const slotHint = ((/[\s（(]([a-z]+)\s*槽/.exec(raw) || [])[1] || '').toLowerCase();

  // ① 标准化数据：template 就是插件定义 id（rp_dodge_c3 / sk_mult / ex_dagger）
  const tplId = item.template ? String(item.template) : '';
  if (tplId && PLUGIN_BY_ID[tplId] && PLUGIN_BY_ID[tplId].kind === wantedKind) {
    return { def: PLUGIN_BY_ID[tplId], via: 'templateId', slotHint };
  }
  // ② 文本里出现插件 id（旧 runs）
  const ids = (raw.match(/\b(?:sk|ex|rp)_[A-Za-z0-9_]+/g) || []);
  for (const id of ids) {
    const hit = PLUGIN_BY_ID[id];
    if (hit && hit.kind === wantedKind) return { def: hit, via: 'pluginId', slotHint };
  }
  const words = Object.keys(AFFIXES)
    .filter((a) => new RegExp(`(^|[^A-Za-z0-9_])${a}([^A-Za-z0-9_]|$)`).test(raw))
    .sort((a, b) => b.length - a.length);
  let affixId = words[0] || '';
  if (!affixId) {
    const alias = Object.keys(AFFIX_ALIAS)
      .filter((a) => new RegExp(`(^|[^A-Za-z0-9_])${a}([^A-Za-z0-9_]|$)`).test(raw))
      .sort((a, b) => b.length - a.length);
    if (alias.length) affixId = AFFIX_ALIAS[alias[0]];
  }
  if (!affixId) return null;
  const family = pool.filter((p) => (p.affixes || []).some((a) => a.id === affixId));
  if (!family.length) return null;
  const bySlot = slotHint ? family.filter((p) => p.slot === slotHint) : family;
  const cands = bySlot.length ? bySlot : family;
  // 基础档 = 无 _c1/_c3 后缀的那条（同族里点数的基准行）
  const def = cands.find((p) => !/_c\d+$/.test(p.id)) || cands[0];
  return { def, via: 'affix', affixId, slotHint };
}

function pluginStd(item, v, agg) {
  const res = pluginResolve(item);
  if (!res || !res.def) return null;
  const def = res.def;
  const k = MYTH_FACTOR;
  /* 结构参数（真实值）：档位 tier / 点数 pointCost —— 同名插件在不同账号上档位可能不同 */
  const tiers = numsOf(agg && agg.tierList, v && v.tier);
  const costs = numsOf(agg && agg.pointCostList, v && v.pointCost);
  const tierText = spanOf(tiers);
  const costText = spanOf(costs);
  const rows = [];
  const variants = [];
  const affixParts = [];

  for (const a of (def.affixes || [])) {
    const reg = AFFIXES[a.id] || {};
    const baseV = a.params && a.params.v !== undefined ? Number(a.params.v) : 0;
    const v = reg.roll === 'int' ? Math.round(baseV * k) : r3(baseV * k);
    const baseNote = a.id === 'true_convert' ? '' : `（青标准，基础值 ${affixText(a.id, baseV)}）`;
    rows.push([`词条 ${a.id}`, `${affixText(a.id, v)}${baseNote}`]);
    // 详情用实际生效值：standard=true 直接把 affixes[].params.v 写成插件表里的基础值
    const vLive = reg.roll === 'int' ? Math.round(baseV) : r3(baseV);
    const eff = affixEffect(a.id, vLive) || affixText(a.id, vLive);
    affixParts.push(`${AFFIX_CN[a.id] || a.id}（${eff}）`);
  }
  const isRole = def.kind === 'rolePlugin';
  const pointText = costText !== null
    ? `${costText} 点`
    : (def.pointCost === undefined ? (def.slot === 'exclusive' ? '—' : '0 点（通用槽，设计上不耗点）') : `${def.pointCost} 点`);
  if (isRole) {
    rows.push(['点数', pointText]);
    const slot = def.slot || '—';
    rows.push(['适用槽类型', STAT_DIMS.includes(slot) ? `角色 ${slot} 槽（any 万能槽也接受）` : `角色 ${slot} 槽`]);
  } else if (def.slot === 'exclusive') {
    rows.push(['点数', '专属槽（每个技能至多 1 个）']);
    rows.push(['适用槽类型', '技能 exclusive 专属槽']);
  } else {
    rows.push(['点数', costText !== null ? pointText : '0 点（通用词条加成）']);
    rows.push(['适用槽类型', '技能 general 通用槽']);
  }
  if (tierText) rows.push(['档位', `T${tierText}`]);
  if (Array.isArray(def.forTypes) && def.forTypes.length) rows.push(['适用技能类型', def.forTypes.join(' / ')]);
  if (def.category) rows.push(['分类', def.category]);

  const ex = def.exclusive;
  if (ex && typeof ex === 'object') {
    const ov = ex.overrides || {};
    const labelOf = {
      multiplier: '覆盖·倍率', cooldown: '覆盖·冷却', cost: '覆盖·消耗', range: '覆盖·射程',
      bulletLevel: '覆盖·弹级', bulletCount: '覆盖·弹幕数', distance: '覆盖·位移',
      area: '覆盖·范围', passThroughEnemy: '覆盖·穿人', dealDamage: '覆盖·造成伤害',
      fullDodgeDuring: '覆盖·全程闪避',
    };
    for (const [key, val] of Object.entries(ov)) {
      const name = labelOf[key] || `覆盖·${key}`;
      if (key === 'cost') rows.push([name, COST_DIMS.map((d) => `${d.toUpperCase()} ${Number(val[d]) || 0}`).join(' · ')]);
      else if (key === 'cooldown') rows.push([name, `${Number(val) || 0} tick`]);
      else if (typeof val === 'boolean') rows.push([name, val ? '是' : '否']);
      else rows.push([name, fmtRange(val)]);
    }
    const sp = ex.specials || {};
    for (const [key, val] of Object.entries(sp)) {
      if (key === 'critMul') rows.push(['特殊·暴击倍率', `+${Number(val).toFixed(2)}`]);
      else if (Math.abs(Number(val)) < 1) rows.push([`特殊·${key}`, `+${(Number(val) * 100).toFixed(1)}%`]);
      else rows.push([`特殊·${key}`, trimNum(val)]);
    }
  }

  // 展开详情：只留键值行（槽位 / 点数 / 品质 / 词条），一行一项
  // 点数：数据里没有 pointCost 就写「—」，不写 0（0 会被读成免费）；通用槽的 0 点是设计口径（纯词条加成）
  const brief = [
    ['槽位', def.slot || '—'],
    ['点数', pointText],
  ];
  if (tierText) brief.push(['档位', `T${tierText}`]);
  brief.push(['品质', 'mythic']);
  if (affixParts.length) brief.push(['词条', affixParts.join('、')]);
  if (ex && typeof ex === 'object') {
    const ovParts = [];
    for (const [key, val] of Object.entries(ex.overrides || {})) {
      const label = OVERRIDE_CN[key] || key;
      if (key === 'cost') ovParts.push(`消耗 MP ${Number(val.mp) || 0} / SP ${Number(val.sp) || 0} / HP ${Number(val.hp) || 0}`);
      else if (typeof val === 'boolean') ovParts.push(`${label} ${val ? '有' : '无'}`);
      else ovParts.push(`${label} → ${fmtRange(val)}`);
    }
    for (const h of (ex.hitEffects || [])) {
      ovParts.push(`命中 ${FX_CN[h.kind] || h.kind}${h.params && h.params.v !== undefined ? ` ${h.params.v}` : ''}${h.remaining !== undefined ? ` × ${h.remaining} tick` : ''}`);
    }
    for (const c of (ex.castEffects || [])) {
      const delta = c.delta === undefined ? '' : ` ${Number(c.delta) > 0 ? '+' : ''}${c.delta}`;
      ovParts.push(`施放 ${STAT_CN[c.stat] || c.stat || ''}${delta}${c.remaining !== undefined ? ` × ${c.remaining} tick` : ''}`.replace(/\s+/g, ' ').trim());
    }
    if (ovParts.length) brief.push(['词条', `${def.name || def.id}（${ovParts.join('、')}）`]);
  }

  // 同族档位（同词条、不同点数）也给青标准值，方便对照
  const primary = (def.affixes || []).map((a) => a.id).sort().join('|');
  if (primary) {
    for (const p of PLUGIN_LIST) {
      if (p === def || p.kind !== def.kind) continue;
      if ((p.affixes || []).map((a) => a.id).sort().join('|') !== primary) continue;
      const first = (p.affixes || [])[0];
      const reg = AFFIXES[first.id] || {};
      const baseV = first.params && first.params.v !== undefined ? Number(first.params.v) : 0;
      const v = reg.roll === 'int' ? Math.round(baseV * k) : r3(baseV * k);
      variants.push({
        id: p.id,
        points: p.pointCost === undefined ? 0 : p.pointCost,
        text: affixText(first.id, v),
      });
    }
  }
  variants.sort((a, b) => a.points - b.points || a.id.localeCompare(b.id));

  return {
    quality: 'mythic', qualityName: MYTH.name || '青', color: MYTH_COLOR, factor: MYTH_FACTOR,
    kind: 'plugin', pluginId: def.id, pluginName: def.name || def.id, pluginKind: def.kind,
    slot: def.slot, via: res.via, affixId: res.affixId || null, rows, brief, variants,
    tierText, costText,
    variant: { tier: tierText === null ? null : `T${tierText}`, pointCost: costText },
    notes: def.slot === 'exclusive'
      ? ['专属插件的覆盖型字段不随品质浮动（模板原样）']
      : [`词条数值 ×青标准系数 ${k}（int 取整 / stat 保留 3 位）`],
  };
}

/** 物品 → 青（mythic）标准值 + 展示名
 *  v = 该件的结构参数（实例级）；agg = 该模板下全部变体的聚合（模板级，用来写 4–6 / 10–15 区间） */
function stdOf(item, agg) {
  if (item.kind === '角色') return roleStd(item.template, item.structure, agg);
  if (item.kind === '技能') return skillStd(item.template, item.structure, agg);
  return pluginStd(item, item.structure, agg);
}

function displayNameOf(item, std) {
  if (std && std.templateName) return std.templateName;
  if (std && std.pluginName) return std.pluginName;
  const n = String(item.name || '').replace(/\s+/g, ' ').trim();
  return n || item.templateId;
}

/** 模板/词条族：优先按 templateId（标准化数据里就是 role_exp_def / skill_melee / rp_dodge_c3 / sk_mult），
 *  旧数据没有 templateId 时退回「词条 id → 专属插件 id」的推断结果。 */
function familyKeyOf(item, std) {
  const tpl = item.template ? String(item.template) : '';
  if (tpl && kindOfId(tpl)) return tpl;
  if (std && std.template) return std.template;
  if (std && std.affixId) return std.affixId;
  if (std && std.pluginId) return std.pluginId;
  return (std && (std.pluginName || std.templateName)) || item.name || item.templateId;
}

/** 页面展开详情：标题 + 键值行（一行一项，只有具体数值/词条，不放任何派生指标） */
function briefOf(kind, displayName, templateId, std) {
  return {
    title: `${kind}：${displayName}（${templateId}）`,
    lines: (std && Array.isArray(std.brief)) ? std.brief : [],
  };
}

/* ---------------- 配装文件 ---------------- */
function pickArray(body) {
  if (Array.isArray(body)) return { list: body, keyed: false };
  for (const k of ['builds', 'accounts', 'loadouts', 'buildsList', 'list']) {
    if (Array.isArray(body[k])) return { list: body[k], keyed: true };
  }
  return { list: null, keyed: false };
}

function readLoadoutFile(file) {
  const abs = path.resolve(file);
  const body = readJson(abs);
  const dirName = path.basename(path.dirname(abs));
  const prefix = /^runs$/i.test(dirName) ? '' : dirName;
  const picked = pickArray(body);
  const list = picked.list || [body];

  const builds = [];
  list.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const aliases = [];
    for (const f of ['account', 'name', 'build', 'buildName', 'nickname', 'publicId', 'id', 'label']) {
      if (typeof entry[f] === 'string' && entry[f]) aliases.push(entry[f]);
    }
    const strong = aliases.find((a) => STRONG.test(String(a).toLowerCase()));
    const labelAlias = [entry.build, entry.name, entry.buildName, entry.id].find((v) => typeof v === 'string' && v);
    const key = strong || (prefix && labelAlias ? `${prefix}-${labelAlias}` : (labelAlias || `${prefix || 'b'}-${idx + 1}`));
    const extra = [];
    if (strong && strong !== key) extra.push(strong);
    if (prefix && labelAlias) extra.push(`${prefix}-${labelAlias}`);
    const account = [entry.account, entry.name, entry.build, strong].find((v) => typeof v === 'string' && v) || key;
    const items = harvestBuild(entry, account);
    builds.push({
      key,
      account,
      aliases: [...new Set([key, ...aliases, ...extra])],
      source: abs,
      label: entry.build || entry.name || entry.account || key,
      items,
    });
  });
  return builds;
}

/* ---------------- 结果文件 ---------------- */

function winnerSide(m) {
  const w = m.winner === undefined || m.winner === null ? '' : String(m.winner).trim().toLowerCase();
  if (w === 'p1' || w === 'a' || w === '1') return 'a';
  if (w === 'p2' || w === 'b' || w === '2') return 'b';
  if (w === '' || w === 'draw' || w === 'd' || w === 'tie' || w === '-') return 'draw';
  if (m.resultOfA === 'W') return 'a';
  if (m.resultOfA === 'L') return 'b';
  return 'draw';
}

function readResultFile(file) {
  const abs = path.resolve(file);
  const body = readJson(abs);
  if (Array.isArray(body.matches)) {
    return {
      abs,
      matches: body.matches,
      buildsMeta: Array.isArray(body.builds) ? body.builds : [],
      // 结果文件自带的逐套汇总（ai-roundrobin 的 buildsSummary）：只用来交叉核对配置排名，
      // 排名本身仍按 matches[] 现算（口径与物品行同源，且只有 matches[] 带 replayId）。
      buildsSummary: Array.isArray(body.buildsSummary) ? body.buildsSummary : [],
    };
  }
  if (Array.isArray(body.battles) && body.account) {
    const self = body.account.nickname || body.account.username || body.account.publicId;
    const matches = body.battles.map((b) => ({
      a: self,
      b: (b.opponent && (b.opponent.nickname || b.opponent.publicId || b.opponent.username)) || '?',
      winner: b.winner,
      resultOfA: b.result,
      ticks: b.ticks,
      verdict: b.verdict,
    }));
    return { abs, matches, buildsMeta: [body.account], buildsSummary: [] };
  }
  warn(`${rel(abs)} 既没有 matches[] 也不是 ai-arena 的 battles[]，已跳过`);
  return { abs, matches: [], buildsMeta: [], buildsSummary: [] };
}

/* ---------------- 主流程 ---------------- */

function buildResolver(builds) {
  const strong = new Map();
  const weak = new Map();
  const byPublicId = new Map();
  for (const b of builds) {
    for (const a of b.aliases) {
      const n = norm(a);
      if (!n) continue;
      if (STRONG.test(String(a).toLowerCase())) strong.set(n, b);
      else if (!weak.has(n)) weak.set(n, [b]);
      else if (!weak.get(n).includes(b)) weak.get(n).push(b);
    }
  }
  return {
    addPublicId(pid, b) { if (pid) byPublicId.set(String(pid).trim().toLowerCase(), b); },
    resolve(name, publicId) {
      const n = norm(name);
      if (n && strong.has(n)) return strong.get(n);
      if (n && weak.has(n) && weak.get(n).length === 1) return weak.get(n)[0];
      const pid = publicId ? String(publicId).trim().toLowerCase() : '';
      if (pid && byPublicId.has(pid)) return byPublicId.get(pid);
      return null;
    },
  };
}

function emptyRec() { return { played: 0, W: 0, L: 0, D: 0, log: [] }; }

/* ---------------- 配置战绩（页面底部「配置排名」+ 连播） ----------------
 * 一份数据，两组字段：
 *   · 汇总：name / wins / losses / draws / record（"15-4-0"）/ played / winRate（百分数，1 位小数）/
 *           avgTicks（平均帧数，1 位小数）/ replays（带 replayId 的场次数）
 *   · 逐场：matches[] = { opponent, result('W'|'L'|'D'), ticks, replayId, token, phase, seed, source }
 * 口径与 items / buildRows 完全一致（同一个 recOf，不另算一遍），所以三处数字永远对得上。
 * 排序：胜率 ↓ → 胜场 ↓ → 名称（页面与 JSON 同序，rank 从 1 起）。
 */
function buildStandings(builds, recOf, summaryOf) {
  const rows = builds.map((b) => {
    const rec = recOf.get(b);
    const ticks = rec.log
      .map((m) => m.ticks)
      .filter((v) => typeof v === 'number' && Number.isFinite(v));
    const avgTicks = ticks.length
      ? Math.round((ticks.reduce((a, v) => a + v, 0) / ticks.length) * 10) / 10
      : null;
    const winRate = rec.played ? Math.round((rec.W / rec.played) * 1000) / 10 : null;
    const matches = rec.log.map((m) => ({
      opponent: m.opponent,
      result: m.result,
      ticks: m.ticks,
      replayId: m.replayId || null,
      token: m.token,
      phase: m.phase,
      seed: m.seed,
      /* 2026-11-21：这一场该配置坐哪一侧（'a' → p1，'b' → p2；服务端 dev/match 的固定口径）。
         连播要用它决定 iframe 的 p1/p2 名字顺序与 view= —— 之前一律把被点配置当 p1，
         回放里真实阵营一翻，HUD 上挂的名字和血量就全错了（"看不出在看谁 / 总血量每次都不一样"）。 */
      side: m.side === 'a' || m.side === 'b' ? m.side : null,
      source: m.file,
    }));
    const replays = matches.filter((m) => !!m.replayId).length;
    // 交叉核对：结果文件的 buildsSummary 若给了同一套的 W/L/D，就记下是否一致（不一致只警告，不改口径）
    const sum = summaryOf.get(b) || null;
    const summaryMatch = sum
      ? (sum.played === rec.played && sum.W === rec.W && sum.L === rec.L && sum.D === rec.D)
      : null;
    if (sum && summaryMatch === false) {
      warn(`配置 ${b.key} 的 matches[] 战绩 ${rec.W}-${rec.L}-${rec.D}/${rec.played} 与 buildsSummary ${sum.W}-${sum.L}-${sum.D}/${sum.played} 不一致（排名按 matches[]）`);
    }
    return {
      name: b.key,
      label: b.label || b.key,
      wins: rec.W,
      losses: rec.L,
      draws: rec.D,
      record: `${rec.W}-${rec.L}-${rec.D}`,
      played: rec.played,
      winRate,
      avgTicks,
      replays,
      summaryMatch,
      ...(sum && typeof sum.avgTicks === 'number' ? { summaryAvgTicks: sum.avgTicks } : {}),
      matches,
    };
  });
  rows.sort((x, y) => {
    const rx = x.winRate === null ? -1 : x.winRate;
    const ry = y.winRate === null ? -1 : y.winRate;
    if (ry !== rx) return ry - rx;                 // 胜率 ↓
    if (y.wins !== x.wins) return y.wins - x.wins;  // 同胜率 → 胜场多者优先
    return x.name.localeCompare(y.name);           // 再不行按名称，保证稳定
  });
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

/* ---------------- 抗小样本指标（v1.2.0 + v1.3.0 聚集校正） ----------------
 * 解决"1/20 使用率的物品因运气冲到榜首"：
 *   1) 样本 n 直接进公式：shrunkWin 把少样本往全局胜率方向拉（先验强度 s 场 = 虚拟场次）
 *   2) Wilson score interval 给 95% 置信下界 low95，样本越少区间越宽、下界越低
 *   3) net = wins - losses 只当"曝光×强度"看：使用率高的物品场次多、net 天然大，不能横比
 *   4) 【聚集校正】同一物品的场次常来自同一套配装（Wilson 假设独立试验，实际不成立）：
 *      low95Adj = 0.5 + (low95 - 0.5) × min(1, builds / 3)，builds = 用它的配装套数
 *      builds < 3 标 clusterWarn；默认排序改按 low95Adj ↓（low95 只作次级键）
 */

const r6 = (x) => Math.round(Number(x) * 1e6) / 1e6;

/** 全局胜率 prior = 所有物品行合并后的 rawWin（平局算半胜，按场次加权） */
function pooledPrior(rows) {
  let w = 0;
  let n = 0;
  for (const r of rows) {
    const nn = Number(r.matches || r.n || 0);
    if (!nn) continue;
    w += (Number(r.wins) || 0) + 0.5 * (Number(r.draws) || 0);
    n += nn;
  }
  return n > 0 ? w / n : 0.5;
}

/** Wilson score interval（p̂ 在 [0,1]，n = 场次，z = 1.96 即 95%） */
function wilson(p, n, z = Z95) {
  const nn = Number(n) || 0;
  if (nn <= 0) return { low: 0, high: 1, center: 0.5, half: 0.5 };
  const ph = Math.min(1, Math.max(0, Number(p) || 0));
  const z2 = z * z;
  const denom = 1 + z2 / nn;
  const center = (ph + z2 / (2 * nn)) / denom;
  const half = (z * Math.sqrt((ph * (1 - ph)) / nn + z2 / (4 * nn * nn))) / denom;
  return {
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
    center, half,
  };
}

/** 给一行（须含 matches/wins/losses/draws/builds）补上
 *  n / rawWin / net / shrunkWin / low95 / high95 / lift + 聚集校正 low95Adj / clusterWarn / nEff */
function withMetrics(row, prior, strength, buildsTotal) {
  const n = Number(row.matches || 0);
  const wins = Number(row.wins) || 0;
  const losses = Number(row.losses) || 0;
  const draws = Number(row.draws) || 0;
  const builds = Number(row.builds) || 0;
  const total = Number(buildsTotal) || 0;
  const rawWin = n > 0 ? (wins + 0.5 * draws) / n : null;
  const wil = wilson(rawWin === null ? prior : rawWin, n);
  const shrunkWin = (wins + strength * prior) / (n + strength);
  /* ---- 聚集校正（v1.3.0）----
   * Wilson 假设每场都是独立试验；但一件物品的 n 场常常全部来自同一套配装
   * （例：rp_dodge_c3 的 19 场全在 pW-b5 里），此时它测的是「那套 build 打得好」，不是「这件物品好」。
   * 只有 builds 套配装在用时，样本独立性只够 builds/3，于是把「高于 50% 的那部分置信度」按比例打折：
   *   low95Adj = 0.5 + (low95 - 0.5) × min(1, builds / 3)
   * builds ≥ 3 → 不打折；builds = 1 → 超额置信度只算 1/3。
   * nEff = n × sqrt(builds / 总套数)：有效独立样本量（诊断用，不进排序）
   */
  const factor = Math.min(1, builds / CLUSTER_MIN_BUILDS);
  const low95Adj = 0.5 + (wil.low - 0.5) * factor;
  const nEff = total > 0 ? n * Math.sqrt(builds / total) : 0;
  return {
    ...row,
    n,
    rawWin: rawWin === null ? null : r6(rawWin),
    net: wins - losses,
    shrunkWin: r6(shrunkWin),
    low95: r6(wil.low),
    high95: r6(wil.high),
    lift: r6(shrunkWin - prior),
    builds,
    low95Adj: r6(low95Adj),
    clusterWarn: builds > 0 && builds < CLUSTER_MIN_BUILDS,
    clusterFactor: r6(factor),
    nEff: r6(nEff),
    // 旧字段 winRate 保留原口径（平局不计胜）供旧消费者使用；页面新列一律用 rawWin
    winRateHalf: rawWin === null ? null : Math.round(rawWin * 1000) / 10,
  };
}

/** 默认排序：low95Adj ↓ → low95 ↓ → n ↓ → shrunkWin ↓ → usage ↓ → templateId ↑ */
function byLow95Adj(x, y) {
  return (y.low95Adj - x.low95Adj)
    || (y.low95 - x.low95)
    || (y.n - x.n)
    || (y.shrunkWin - x.shrunkWin)
    || ((y.usage || 0) - (x.usage || 0))
    || String(x.templateId).localeCompare(String(y.templateId));
}

/** 排序链（页面表头与 JSON 的 sort 元数据共用同一份说明） */
const SORT_CHAIN = 'low95Adj desc → low95 desc → n desc → shrunkWin desc → usage desc → templateId asc';

function computeStats(builds, resultFiles, minSample, buildsTotal, priorStrength) {
  const resolver = buildResolver(builds);
  const recOf = new Map(builds.map((b) => [b, emptyRec()]));

  // 结果文件里的 publicId → 配装，便于 a/b 只写了昵称/ID 时也能对上
  const allMatches = [];
  for (const rf of resultFiles) {
    for (const meta of rf.buildsMeta) {
      if (!meta) continue;
      const b = resolver.resolve(meta.name || meta.nickname || meta.account, meta.publicId);
      if (b) resolver.addPublicId(meta.publicId, b);
    }
    for (const m of rf.matches) allMatches.push({ m, file: rf.abs });
  }

  let used = 0;
  let unresolved = 0;
  for (const wrap of allMatches) {
    const m = wrap.m;
    const side = winnerSide(m);
    const a = resolver.resolve(m.a, m.aPublicId);
    const b = resolver.resolve(m.b, m.bPublicId);
    if (!a || !b) {
      unresolved += 1;
      if (unresolved <= 3) warn(`对局无法对齐配装：a=${m.a}${m.aPublicId ? `(${m.aPublicId})` : ''} b=${m.b}${m.bPublicId ? `(${m.bPublicId})` : ''}（已跳过）`);
      continue;
    }
    used += 1;
    const ra = recOf.get(a);
    const rb = recOf.get(b);
    ra.played += 1; rb.played += 1;
    if (side === 'a') { ra.W += 1; rb.L += 1; } else if (side === 'b') { ra.L += 1; rb.W += 1; } else { ra.D += 1; rb.D += 1; }
    // 逐场战绩（页面展开详情用：某物品所属 build 的每一场）
    const verdict = m.verdict && typeof m.verdict === 'object' ? m.verdict : {};
    const mk = (self, opp, result, tick, s) => ({
      build: self.key, opponent: opp.key, result, ticks: tick === undefined || tick === null ? null : Number(tick),
      token: typeof verdict.token === 'string' ? verdict.token : null,
      phase: typeof verdict.phase === 'string' ? verdict.phase : null,
      seed: m.seed === undefined || m.seed === null ? null : m.seed,
      // 回放 id（页面连播用）：ai-roundrobin 每场都记 replayId，老的 arena 结果文件可能没有
      replayId: typeof m.replayId === 'string' && m.replayId !== '' ? m.replayId : null,
      side: s, file: rel(wrap.file),
    });
    const tick = m.ticks;
    ra.log.push(mk(a, b, side === 'a' ? 'W' : (side === 'b' ? 'L' : 'D'), tick, 'a'));
    rb.log.push(mk(b, a, side === 'b' ? 'W' : (side === 'a' ? 'L' : 'D'), tick, 'b'));
  }
  if (unresolved > 3) warn(`另有 ${unresolved - 3} 场无法对齐配装，已跳过`);

  // 结果文件自带的 buildsSummary（逐套 W/L/D/胜率/平均帧）→ 只做交叉核对；排名口径以 matches[] 为准
  const summaryOf = new Map();
  for (const rf of resultFiles) {
    for (const s of rf.buildsSummary || []) {
      if (!s) continue;
      const b = resolver.resolve(s.name || s.account || s.nickname, s.publicId);
      if (!b) continue;
      summaryOf.set(b, {
        played: Number(s.played) || 0,
        W: Number(s.W) || 0,
        L: Number(s.L) || 0,
        D: Number(s.D) || 0,
        winRate: typeof s.winRate === 'number' ? s.winRate : null,
        avgTicks: typeof s.avgTicks === 'number' ? s.avgTicks : null,
      });
    }
  }

  // 物品聚合
  const items = new Map();
  for (const b of builds) {
    for (const it of b.items) {
      const k = `${it.kind}::${it.templateId}`;
      let agg = items.get(k);
      if (!agg) {
        agg = {
          kind: it.kind, templateId: it.templateId, name: it.name,
          template: it.template || null, raw: '', quality: null,
          structure: it.structure || null,
          buildSet: new Set(), matches: 0, wins: 0, losses: 0, draws: 0,
        };
        items.set(k, agg);
      }
      if (!agg.template && it.template) agg.template = it.template;
      if (!agg.raw && it.raw) agg.raw = it.raw;
      if (!agg.quality && it.quality) agg.quality = it.quality;
      if (!agg.structure && it.structure) agg.structure = it.structure;
      if (agg.name === agg.templateId && it.name && it.name !== it.templateId) agg.name = it.name;
      if (agg.buildSet.has(b)) continue;
      agg.buildSet.add(b);
      const rec = recOf.get(b);
      agg.matches += rec.played;
      agg.wins += rec.W;
      agg.losses += rec.L;
      agg.draws += rec.D;
    }
  }

  const totalMatches = used;

  /* ---- 两层聚合（v1.4.0）----
   * 第一层 fams     = 模板（templateId / 词条族）→ 主表一行，各变体合并
   * 第二层 variants = 变体（模板 + 插槽数 / 点数 / 档位）→ 展开后的明细行
   * 变体的 builds/matches 与模板行同口径：同一套配装只记一次，变体多套则各自累加。
   */
  const fams = new Map();
  const bump = (A, key, val) => {
    if (val === undefined || val === null) return;
    if (!Array.isArray(A[key])) A[key] = [];
    A[key].push(val);
  };
  for (const b of builds) {
    const rec = recOf.get(b);
    for (const it of b.items) {
      const std = stdOf(it);
      const fid = familyKeyOf(it, std);
      const v = it.structure || null;
      const vkey = variantKeyOf(fid, it.kind, v);
      let f = fams.get(fid);
      if (!f) {
        f = {
          kind: it.kind, familyId: fid, name: it.name, template: it.template || null, std,
          displayName: displayNameOf(it, std), buildSet: new Set(), instances: [], observed: new Set(),
          matches: 0, wins: 0, losses: 0, draws: 0,
          variants: new Map(),
          agg: { slotCounts: [], pointsList: [], tierList: [], pointCostList: [], slotMixes: [], paramsList: [], stats: {}, regen: {} },
        };
        fams.set(fid, f);
      }
      if (!f.template && it.template) f.template = it.template;
      // 模板级结构聚合（各变体不同 → 详情里写 4–6 / 10–15 这样的区间）
      if (v) {
        const A = f.agg;
        if (it.kind === '技能') bump(A, 'slotCounts', v.totalSlots);
        else bump(A, 'slotCounts', v.slotCount);
        bump(A, 'pointsList', v.points);
        bump(A, 'tierList', v.tier);
        bump(A, 'pointCostList', v.pointCost);
        if (Array.isArray(v.slotTypes) && v.slotTypes.length) A.slotMixes.push(v.slotTypes);
        if (v.params && typeof v.params === 'object') A.paramsList.push(v.params);
        for (const [dim, val] of Object.entries(v.stats || {})) bump(A.stats, dim, val);
        for (const [dim, val] of Object.entries(v.regen || {})) bump(A.regen, dim, val);
      }
      if (!f.instances.some((x) => x.templateId === it.templateId)) {
        const oq = it.quality || observedQuality(it.raw);
        const iid = it.instanceId || it.templateId;
        f.instances.push({ templateId: iid, name: it.name, observedQuality: oq, variantKey: vkey });
        if (oq) f.observed.add(oq);
      }
      // ---- 第二层：变体 ----
      let vr = f.variants.get(vkey);
      if (!vr) {
        vr = {
          key: vkey, label: variantLabelOf(it.kind, v),
          structure: v ? {
            slotCount: v.slotCount, points: v.points, totalSlots: v.totalSlots,
            tier: v.tier, pointCost: v.pointCost, slotTypes: v.slotTypes,
          } : null,
          buildSet: new Set(), matches: 0, wins: 0, losses: 0, draws: 0, instanceCount: 0,
        };
        f.variants.set(vkey, vr);
      }
      vr.instanceCount += 1;
      if (!vr.buildSet.has(b)) {
        vr.buildSet.add(b);
        vr.matches += rec.played;
        vr.wins += rec.W;
        vr.losses += rec.L;
        vr.draws += rec.D;
      }
      // ---- 第一层：模板（同一套只记一次，与变体口径一致）----
      if (f.buildSet.has(b)) continue;
      f.buildSet.add(b);
      f.matches += rec.played;
      f.wins += rec.W;
      f.losses += rec.L;
      f.draws += rec.D;
    }
  }

  // 全局胜率 prior：所有物品行合并后的 rawWin（先验，收缩与 lift 都用它）
  const prior = r6(pooledPrior([...fams.values()]));

  // 明细：逐实例（itemUid）行，页面「按物品实例」视图用
  const list = [...items.values()].map((a) => {
    const buildsHit = a.buildSet.size;
    const usage = buildsTotal ? Math.round((buildsHit / buildsTotal) * 10000) / 10000 : 0;
    const winRate = a.matches ? Math.round((a.wins / a.matches) * 1000) / 10 : null;
    const std = stdOf({ kind: a.kind, template: a.template, name: a.name, raw: a.raw, structure: a.structure });
    const baseName = displayNameOf(a, std);
    const dn = variantNameOf(baseName, a.kind, a.structure);
    return withMetrics({
      kind: a.kind,
      templateId: a.templateId,
      name: a.name,
      displayName: dn,
      variantKey: variantKeyOf(familyKeyOf(a, std), a.kind, a.structure),
      ...(a.structure ? { structure: a.structure } : {}),
      brief: briefOf(a.kind, dn, a.templateId, std),
      builds: buildsHit,
      buildsTotal,
      usage,
      matches: a.matches,
      wins: a.wins,
      losses: a.losses,
      draws: a.draws,
      winRate,
      lowSample: a.matches < minSample,
      ...(a.template ? { template: a.template } : {}),
      ...(std ? { std } : {}),
      observedQuality: a.quality || observedQuality(a.raw),
      usedBy: [...a.buildSet].map((b) => b.key).sort(),
    }, prior, priorStrength, buildsTotal);
  }).sort((x, y) => byLow95Adj(x, y));

  // 第一层：模板行（主表一行一件，各变体合并）；std 用模板级聚合 → 插槽/点数写区间
  const familyList = [...fams.values()].map((f) => {
    const buildsHit = f.buildSet.size;
    const usage = buildsTotal ? Math.round((buildsHit / buildsTotal) * 10000) / 10000 : 0;
    const winRate = f.matches ? Math.round((f.wins / f.matches) * 1000) / 10 : null;
    const observedList = [...f.observed].sort();
    const std = stdOf({ kind: f.kind, template: f.template, name: f.name, raw: '' }, f.agg);
    const dn = displayNameOf(f, std);
    // 第二层：变体行（结构 + 使用率 + 胜率 + 强度），按强度（shrunkWin）降序
    const variants = [...f.variants.values()].map((vr) => {
      const vb = vr.buildSet.size;
      const vusage = buildsTotal ? Math.round((vb / buildsTotal) * 10000) / 10000 : 0;
      return withMetrics({
        kind: f.kind,
        variantKey: vr.key,
        templateId: vr.key,
        label: vr.label || vr.key,
        template: f.template || null,
        name: f.name,
        displayName: variantNameOf(dn, f.kind, vr.structure),
        ...(vr.structure ? { structure: vr.structure } : {}),
        builds: vb,
        buildsTotal,
        usage: vusage,
        matches: vr.matches,
        wins: vr.wins,
        losses: vr.losses,
        draws: vr.draws,
        winRate: vr.matches ? Math.round((vr.wins / vr.matches) * 1000) / 10 : null,
        lowSample: vr.matches < minSample,
        instanceCount: vr.instanceCount,
      }, prior, priorStrength, buildsTotal);
    }).sort((x, y) => (y.shrunkWin - x.shrunkWin) || ((y.usage || 0) - (x.usage || 0))
      || String(x.variantKey).localeCompare(String(y.variantKey)));
    return withMetrics({
      kind: f.kind,
      templateId: f.familyId,
      familyId: f.familyId,
      name: f.name,
      displayName: dn,
      brief: briefOf(f.kind, dn, f.familyId, std),
      builds: buildsHit,
      buildsTotal,
      usage,
      matches: f.matches,
      wins: f.wins,
      losses: f.losses,
      draws: f.draws,
      winRate,
      lowSample: f.matches < minSample,
      ...(f.template ? { template: f.template } : {}),
      ...(std ? { std } : {}),
      observedQuality: observedList.length === 1 ? observedList[0] : (observedList.length > 1 ? 'mixed' : null),
      observedList,
      instanceCount: f.instances.length,
      instances: f.instances.slice().sort((a, b) => a.templateId.localeCompare(b.templateId)),
      variantCount: variants.length,
      variants,
      usedBy: [...f.buildSet].map((b) => b.key).sort(),
    }, prior, priorStrength, buildsTotal);
  }).sort(byLow95Adj);

  // 技能模板覆盖：近战 / 平射 / 定点 / 位移 各出现在多少套
  const coverage = SKILL_TEMPLATES.map(({ key, template }) => {
    const set = new Set();
    for (const b of builds) {
      for (const it of b.items) {
        if (it.kind !== '技能') continue;
        if ((it.template || '') === template) set.add(b);
      }
    }
    return {
      key, template,
      builds: set.size,
      buildsTotal,
      usage: buildsTotal ? Math.round((set.size / buildsTotal) * 10000) / 10000 : 0,
      buildsList: [...set].map((b) => b.key).sort(),
    };
  });

  return {
    totalMatches,
    // 第一层（主口径）：按 templateId 聚合的一行一件（同 skill_melee 在 20 个号上是不同 uid → 合成一行），
    // 每行带 variants[]（该模板下的全部变体，按强度降序）
    items: familyList,
    // 第二层：变体平铺（页面/报告做汇总用；顺序 = 模板顺序 → 变体强度降序）
    variantRows: familyList.flatMap((r) => (r.variants || []).map((v) => ({
      ...v, parent: r.templateId, parentName: r.displayName,
    }))),
    // 明细：逐实例（itemUid）行，页面「按物品实例」视图用（同样按 low95 ↓）
    itemInstances: list,
    coverage,
    recOf,
    metaSource: META_SOURCE,
    minSample,
    prior,
    priorStrength,
    z: Z95,
    sortChain: SORT_CHAIN,
    usedBuilds: builds.filter((b) => recOf.get(b).played > 0).length,
    // 配装 → 逐场战绩（页面展开详情时按 build 分组渲染；一份数据，不随物品重复）
    buildRows: builds.map((b) => {
      const rec = recOf.get(b);
      return {
        key: b.key,
        label: b.label || b.key,
        source: rel(b.source),
        played: rec.played,
        wins: rec.W,
        losses: rec.L,
        draws: rec.D,
        items: b.items.length,
        matches: rec.log.map((m) => ({
          opponent: m.opponent, result: m.result, ticks: m.ticks,
          token: m.token, phase: m.phase, seed: m.seed, file: m.file,
        })),
      };
    }).sort((x, y) => x.key.localeCompare(y.key)),
    // 配置战绩（页面底部「配置排名」+ 连播）：胜率 ↓、同胜率胜场多者优先
    standings: buildStandings(builds, recOf, summaryOf),
  };
}

/* ---------------- Markdown ---------------- */

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/\|/g, '\\|');

/** 0..1 的比率 → 一位小数百分比文本（null → —） */
const pct1 = (v) => (v === null || v === undefined ? '—' : `${(Math.round(Number(v) * 1000) / 10).toFixed(1)}%`);

function localStamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

function renderMd(ctx) {
  const { generatedAt, loadoutFiles, resultFiles, stats, buildsTotal, minSample } = ctx;
  const lines = [];
  lines.push('# 物品统计 · ai-itemstats');
  lines.push('');
  lines.push(`- 生成时间 ${generatedAt}（本地 ${localStamp(generatedAt)}）`);
  lines.push(`- 配装输入 ${loadoutFiles.map(rel).join('、')}`);
  lines.push(`- 结果输入 ${resultFiles.map(rel).join('、')}`);
  lines.push(`- 总配装 **${buildsTotal}** 套 · 总对局 **${stats.totalMatches}** 场 · 物品行 **${stats.items.length}** 个（按 templateId 聚合）· 变体 **${stats.variantRows.length}** 个（模板 + 插槽数/点数/档位）· 物品实例 **${stats.itemInstances.length}** 个（itemUid）· 参与过对局的配装 ${stats.usedBuilds} 套`);
  lines.push('- 两层口径：主表一行 = 一个模板（各变体合并算使用率/胜率/强度）；展开看变体明细（`均衡 5槽 · 13点` 这类结构不同的同名物品算不同变体）');
  lines.push(`- 结构参数来源：${stats.metaSource ? `--fetch-meta 回读 ${stats.metaSource.endpoint}（账号清单 ${stats.metaSource.roster}，${stats.metaSource.accounts} 个号 / ${stats.metaSource.items} 件）` : '配装文件自带字段（没有 --fetch-meta，缺结构时退回纯 templateId）'}`);
  lines.push('- 类别判定：role_ 前缀 → 角色、skill_ → 技能、rp_ → 角色插件、sk_ / ex_ → 技能插件（前缀优先，认不出才看显式 kind 字段）');
  lines.push(`- 使用率 = 出现在几套 / 总套数；胜率 rawWin = 含该物品的配装的全部对局（同场双方都含 → 各记 1 次参与）的 (胜 + 0.5×平)/场次；样本 < ${minSample} 场标 ⚠️`);
  lines.push(`- 抗小样本口径：**段内按 low95Adj ↓ 排序**（聚集校正后的置信下界；不是 net，也不是裸胜率）；先验强度 s = ${stats.priorStrength} 场 · 全局胜率 prior = ${pct1(stats.prior)} · z = ${stats.z.toFixed(4)} · 聚集校正 builds 阈值 = ${CLUSTER_MIN_BUILDS}`);
  lines.push('');

  for (const kind of KINDS) {
    // stats.items 已按 low95Adj ↓ 全局排好，过滤后段内顺序即 low95Adj ↓
    const rows = stats.items.filter((i) => i.kind === kind);
    const nv = rows.reduce((n, r) => n + (r.variantCount || 0), 0);
    lines.push(`## ${kind}（${rows.length} 个模板 / ${nv} 个变体）`);
    lines.push('');
    lines.push('| 物品 | 名称 | 使用率 | 场次 n | 胜-负-平 | 胜率 raw | 收缩胜率 | 低95 | 低95(校正) | 净胜 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    if (!rows.length) {
      lines.push('| — | （无） | — | — | — | — | — | — | — | — |');
    } else {
      for (const r of rows) {
        const mark = r.matches > 0 && r.matches < minSample ? ' ⚠️' : '';
        const cw = r.clusterWarn ? ' 🔗' : '';
        const nm = (r.displayName && r.displayName !== r.templateId ? r.displayName : '—')
          + (r.variantCount > 1 ? `（${r.variantCount} 变体）` : '');
        lines.push(`| \`${esc(r.templateId)}\` | ${esc(nm)} | ${r.builds}/${r.buildsTotal} | ${r.n}${mark} | ${r.wins}-${r.losses}-${r.draws} | ${pct1(r.rawWin)} | ${pct1(r.shrunkWin)} | ${pct1(r.low95)} | **${pct1(r.low95Adj)}**${cw} | ${r.net > 0 ? `+${r.net}` : r.net} |`);
      }
    }
    lines.push('');
  }

  lines.push('## 变体明细（模板 + 结构，按强度降序）');
  lines.push('');
  for (const kind of KINDS) {
    const rows = stats.items.filter((i) => i.kind === kind);
    if (!rows.length) continue;
    lines.push(`### ${kind}`);
    lines.push('');
    lines.push('| 模板 | 变体 | 使用率 | 场次 n | 胜-负-平 | 胜率 raw | 收缩胜率 | 强度名次 |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const r of rows) {
      const vs = r.variants || [];
      vs.forEach((v, i) => {
        const mark = v.matches > 0 && v.matches < minSample ? ' ⚠️' : '';
        lines.push(`| \`${esc(r.templateId)}\` | ${esc(v.label || v.variantKey)}（\`${esc(v.variantKey)}\`） | ${v.builds}/${v.buildsTotal} | ${v.n}${mark} | ${v.wins}-${v.losses}-${v.draws} | ${pct1(v.rawWin)} | **${pct1(v.shrunkWin)}** | ${i + 1}/${vs.length} |`);
      });
    }
    lines.push('');
  }

  lines.push('## 指标定义（抗小样本）');
  lines.push('');
  lines.push(`- \`n\` —— 该物品参与的对局数（平局计入 n）`);
  lines.push('- `rawWin` —— `(wins + 0.5×draws) / n`，平局算半胜');
  lines.push('- `net` —— `wins - losses`，即"胜 +1 负 -1"，**标注为「曝光×强度」，不作默认排序**（使用率高的物品场次多，net 天然更大，横向不可比）');
  lines.push(`- \`shrunkWin\` —— 贝叶斯收缩 \`(wins + s×prior) / (n + s)\`，s = ${stats.priorStrength} 场，prior = 全局胜率 ${pct1(stats.prior)}（所有物品行合并的 rawWin，可用 --prior-strength 调 s）`);
  lines.push(`- \`low95\` / \`high95\` —— 胜率 95% 置信区间（Wilson score interval，p̂ = rawWin，n = n，z = ${stats.z.toFixed(4)}）；下界越小表示样本越不足以支撑高胜率`);
  lines.push('- `lift` —— `shrunkWin - prior`，相对全局胜率的增量（JSON 里每行都有，表格里省略以省宽度）');
  lines.push(`- \`builds\` —— 用到该行的配装套数（= 使用率的分子）；\`low95Adj\` = \`0.5 + (low95 - 0.5) × min(1, builds / ${CLUSTER_MIN_BUILDS})\` —— **聚集校正**：Wilson 假设每场独立，但只有 1 套配装在用的物品，它的 n 场其实只等于 1 个独立样本，故把高于 50% 的超额置信度按 builds/${CLUSTER_MIN_BUILDS} 打折（builds ≥ ${CLUSTER_MIN_BUILDS} 不打折）`);
  lines.push('- `clusterWarn` —— `builds < ' + CLUSTER_MIN_BUILDS + '`，样本聚集警告（表格里标 🔗）；`nEff` = `n × sqrt(builds / 总套数)`，有效独立样本量（诊断用，不进排序）');
  lines.push(`- 默认排序 —— \`${stats.sortChain}\`（最稳口径：先压聚集、再压少样本）`);
  lines.push('');
  if (WARN.length) {
    lines.push('## 警告');
    lines.push('');
    for (const w of WARN) lines.push(`- ${w}`);
    lines.push('');
  }

  lines.push('## 技能模板覆盖检查');
  lines.push('');
  lines.push('| 技能模板 | 出现套数 | 覆盖率 | 命中配装 |');
  lines.push('|---|---|---|---|');
  for (const c of stats.coverage) {
    const gap = c.builds === 0 ? ' ❗覆盖缺口' : '';
    lines.push(`| ${c.key}（\`${c.template}\`） | ${c.builds}/${c.buildsTotal} | ${(c.usage * 100).toFixed(1)}%${gap} | ${esc(c.buildsList.join('、') || '—')} |`);
  }
  lines.push('');

  lines.push('## 总览');
  lines.push('');
  lines.push(`- 总配装数 **${buildsTotal}** 套（来自 ${loadoutFiles.length} 个配装文件）`);
  lines.push(`- 总对局数 **${stats.totalMatches}** 场（来自 ${resultFiles.length} 个结果文件；参与记录 ${stats.totalMatches * 2} 条）`);
  const zero = stats.coverage.filter((c) => c.builds === 0).map((c) => c.key);
  lines.push(`- 技能模板覆盖：${stats.coverage.map((c) => `${c.key} ${c.builds}/${c.buildsTotal}`).join(' · ')}`
    + `${zero.length ? `；缺口：${zero.join('、')}` : '；四种模板均有配装覆盖'}`);

  // 配置排名：与页面底部同一份数据（胜率 ↓，同胜率胜场多者优先）
  const stand = stats.standings || [];
  if (stand.length) {
    const uniq = new Set();
    for (const r of stand) for (const m of r.matches || []) if (m.replayId) uniq.add(m.replayId);
    const perBuild = stand.reduce((n, r) => Math.max(n, r.played || 0), 0);
    lines.push('');
    lines.push('## 配置排名（胜率 ↓，同胜率胜场多者优先）');
    lines.push('');
    lines.push(`- ${stand.length} 套配置 · 每套 ${perBuild} 场 · 回放去重 **${uniq.size}** 场（页面「配置排名」点整行 → 连播 /battle.html?replay=&lt;id&gt;&amp;embed=1）`);
    lines.push('');
    lines.push('| 排名 | 配置 | 胜-负-平 | 场次 | 胜率 | 平均帧 | 回放 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const r of stand) {
      lines.push(`| ${r.rank} | \`${esc(r.name)}\` | ${r.wins}-${r.losses}-${r.draws} | ${r.played} | ${r.winRate === null ? '—' : `${r.winRate.toFixed(1)}%`} | ${r.avgTicks === null ? '—' : r.avgTicks.toFixed(1)} | ${r.replays}/${r.played} |`);
    }
  }
  if (WARN.length) {
    lines.push('');
    lines.push('## 警告');
    lines.push('');
    for (const w of WARN) lines.push(`- ${w}`);
  }
  return `${lines.join('\n')}\n`;
}
/* ---------------- 自包含 HTML（--emit-html） ----------------
 * 单文件：数据内联 window.ITEMSTATS，零外部依赖 / 零 CDN / 零图标引擎 / 零动效。
 * 颜色取自 public/ui/palette.css 的 :root 同名同值（此处就地复制，保证页面单文件可离线打开）。
 * 主表只留三列数据：使用率 / 胜率 / 强度；展开详情只列具体数值与词条，不放任何派生指标。
 */

const PAGE_CSS = `
:root{--bg:#04050b;--panel:#080c14;--line:#12202e;--line2:#1d3648;
  --cyan:#3ef2ff;--acid:#a6ff2e;--violet:#8a5cff;--amber:#ffb020;--red:#ff3b54;
  --txt:#cfe9f5;--dim:#5e7f92;--white:#f2feff;--q-mythic:#1abc9c;}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--txt);
  font:13px/1.5 ui-monospace,Consolas,"Courier New",monospace;-webkit-font-smoothing:antialiased}
body{padding:18px 22px 34px}
#app{max-width:1120px;margin:0 auto}
h1{font-size:17px;margin:0;color:var(--white);letter-spacing:.12em}
h1 em{font-style:normal;color:var(--q-mythic)}
.sub{color:var(--dim);margin:4px 0 12px;font-size:12px}
.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 10px}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{background:var(--panel);border:1px solid var(--line);color:var(--dim);padding:3px 10px;
  cursor:pointer;font:inherit;font-size:12px}
.chip:hover{border-color:var(--line2);color:var(--txt)}
.chip.on{border-color:var(--cyan);color:var(--cyan)}
.chip i{font-style:normal;color:var(--dim);margin-left:6px}
.chip.on i{color:var(--cyan)}
.grantools{margin-left:auto;display:flex;gap:6px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
thead th{position:sticky;top:0;z-index:2;background:#0a1220;color:var(--dim);font-weight:400;
  text-align:left;padding:8px 10px;border-bottom:1px solid var(--line2);font-size:11px;letter-spacing:.06em}
thead th.num{text-align:right}
thead th.s{cursor:pointer;user-select:none}
thead th.s:hover{color:var(--txt)}
thead th.act{color:var(--cyan)}
thead th .arw{color:var(--cyan)}
col.c-name{width:46%}
col.c-use{width:18%}
col.c-raw{width:18%}
col.c-shr{width:18%}
tbody tr.row{cursor:pointer;border-bottom:1px solid var(--line)}
tbody tr.row:hover{background:#0b1524}
tbody tr.row.open{background:#0d1a29}
tbody td{padding:6px 10px;vertical-align:middle}
td.c0 .car{display:inline-block;width:12px;color:var(--dim)}
td.c0 b{font-weight:400;color:var(--white)}
td.c0 code{color:var(--dim);font-size:11px;margin-left:8px}
td.num,th.num{text-align:right;white-space:nowrap}
.usecell .n{color:var(--white)}
.bar{display:inline-block;width:52px;height:4px;background:var(--line);margin-left:8px;vertical-align:middle}
.bar i{display:block;height:100%;background:var(--cyan)}
.rate{color:var(--white)}
.rate.w-hi{color:var(--acid)}
.rate.w-mid{color:var(--cyan)}
.rate.w-low{color:var(--amber)}
.rate.w-bad{color:var(--red)}
tr.detail td{padding:0;background:#060a12;border-bottom:1px solid var(--line2)}
.detail-wrap{padding:10px 16px 14px}
.dtitle{color:var(--white);margin-bottom:8px;font-size:13px}
.vsec{margin:0 0 10px}
.vhead{color:var(--dim);font-size:11px;letter-spacing:.06em;margin:0 0 3px}
table.vtab{width:auto;table-layout:auto;border-collapse:collapse}
table.vtab th{position:static;background:none;padding:2px 0 2px 0;font-size:11px;color:var(--dim);
  border-bottom:1px solid var(--line);font-weight:400;letter-spacing:.04em}
table.vtab td{padding:2px 0;font-size:12px;border:0;white-space:nowrap}
table.vtab th.num,table.vtab td.num{text-align:right;padding-left:30px}
table.vtab td.vname b{font-weight:400;color:var(--txt)}
table.vtab td.vname code{color:#2c4a5e;font-size:11px;margin-left:8px}
table.vtab tr.vwarn td.vname b{color:var(--dim)}
td.c0 .vn{color:#2c4a5e;font-size:11px;margin-left:6px}
.kv{display:flex;gap:14px;padding:1px 0;font-size:12px;text-align:left}
.kv span{color:var(--dim);min-width:4.5em;flex:0 0 auto;text-align:left}
.kv b{color:var(--txt);font-weight:400;flex:1 1 auto;text-align:left}
.kv b em.up{font-style:normal;color:#1d3648;font-size:11px;margin-left:8px}
.dempty{color:var(--dim);font-size:12px}
.dused{margin-top:9px;color:var(--dim);font-size:12px}
.dused b{color:var(--cyan);font-weight:400}
footer{margin-top:16px;color:var(--dim);font-size:11px;border-top:1px solid var(--line);padding-top:8px}
`;

/* ---- 配置排名 + 连播浮层（页面底部）：同一套颜色变量，零外部依赖 ---- */
const RANK_CSS = `
#rank{margin-top:28px;border-top:1px solid var(--line2);padding-top:12px}
.rhead{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:0 0 4px}
.rhead h2{font-size:14px;margin:0;color:var(--white);letter-spacing:.1em}
.rhead em{font-style:normal;color:var(--cyan);font-size:12px}
.rhead .rn{margin-left:auto;color:var(--dim);font-size:11px}
.rsub{color:var(--dim);font-size:11px;margin:0 0 8px}
.rsub b{font-weight:400;color:var(--cyan)}
#authbar{border:1px solid var(--line2);background:#070d16;color:var(--dim);
  padding:6px 10px;font-size:12px;margin:0 0 10px;line-height:1.55}
#authbar code{color:var(--dim)}
#authbar[hidden]{display:none}
table#rtbl{table-layout:auto;width:100%;border-collapse:collapse}
table#rtbl thead th{position:static;background:#0a1220;white-space:nowrap}
table#rtbl thead th.num,table#rtbl td.num{text-align:right;padding-left:24px}
#rrows tr.rk{cursor:pointer;border-bottom:1px solid var(--line)}
#rrows tr.rk:hover{background:#0b1524}
#rrows tr.rk.sel{background:#0d1a29}
#rrows td{padding:5px 10px;white-space:nowrap}
#rrows td.rank{color:var(--dim);width:58px}
#rrows tr.rk:nth-child(1) td.rank,#rrows tr.rk:nth-child(2) td.rank,#rrows tr.rk:nth-child(3) td.rank{color:var(--cyan)}
#rrows tr.top1 td.rank{color:var(--acid)}
#rrows td.bname b{font-weight:400;color:var(--white)}
#rrows td.bname code{color:var(--dim);font-size:11px;margin-left:8px}
#rrows td.rec{color:var(--txt)}
#rrows td.rec b{font-weight:400;color:var(--acid)}
#rrows td.rec i{font-style:normal;color:var(--dim);font-size:11px;margin-left:10px}
#rrows td.num{color:var(--white)}
#rrows td .rbar{display:inline-block;width:64px;height:4px;background:var(--line);margin-left:10px;
  vertical-align:middle;overflow:hidden}
#rrows td .rbar i{display:block;height:100%;background:var(--cyan)}
#rfoot{color:var(--dim);font-size:11px;margin:8px 0 0}
.pl{position:fixed;inset:0;z-index:70;background:rgba(2,4,9,.95);
  display:flex;align-items:center;justify-content:center;padding:14px}
.pl[hidden]{display:none}
.plbox{width:min(1780px,96vw);height:min(1010px,95vh);display:flex;flex-direction:column;
  background:#05080f;border:1px solid var(--line2);box-shadow:0 0 40px rgba(0,0,0,.8)}
.plhead{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line2);flex:0 0 auto}
.plhead .plname{color:var(--white);font-size:13px}
.plhead .plnow{color:var(--cyan);font-size:13px}
.plhead .plvs{color:var(--dim);font-size:12px}
.plhead .plrid{color:#2c4a5e;font-size:11px;margin-left:4px}
.plhead .pres{margin-left:auto;color:var(--dim);font-size:12px}
.plhead .pres b{font-weight:400}
.plhead .pres b.w{color:var(--acid)}
.plhead .pres b.l{color:var(--red)}
.plhead .pres b.d{color:var(--amber)}
.plhead .plclose{margin-left:12px;background:var(--panel);border:1px solid var(--line2);color:var(--txt);
  font:inherit;font-size:12px;padding:4px 12px;cursor:pointer}
.plhead .plclose:hover{border-color:var(--red);color:var(--red)}
.plframe{flex:1 1 auto;min-height:0;background:#000;position:relative;overflow:hidden}
/* 战斗屏按 dpr 做整数缩放（canvas = 逻辑尺寸 × 整数倍）：把 iframe 撑到 2 倍再缩放回来，
   画布真正吃满浮层（不靠改 battle.html） */
.plframe iframe{position:absolute;top:0;left:0;width:200%;height:200%;border:0;background:#000;
  transform:scale(.5);transform-origin:0 0}
.plframe .plblank{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  color:var(--dim);font-size:12px}
.pldock{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--line2);flex:0 0 auto}
.pldock button{background:var(--panel);border:1px solid var(--line2);color:var(--txt);
  font:inherit;font-size:12px;padding:4px 12px;cursor:pointer}
.pldock button:hover:not(:disabled){border-color:var(--cyan);color:var(--cyan)}
.pldock button:disabled{color:#25404f;border-color:var(--line);cursor:default}
.pldock label{display:flex;align-items:center;gap:5px;color:var(--dim);font-size:12px;cursor:pointer;user-select:none}
.pldock label input{accent-color:#3ef2ff}
.pldock .psrc{margin-left:auto;color:#2c4a5e;font-size:11px}
.plend{border:1px solid var(--acid);color:var(--acid);padding:3px 10px;font-size:12px;margin-left:10px}
.plend[hidden]{display:none}
body.pl-lock{overflow:hidden}
`;

const PAGE_JS = `
(function () {
  'use strict';
  var D = window.ITEMSTATS || { items: [], itemInstances: [], builds: [], totals: {}, minSample: 5 };
  var FAMILIES = D.items || [];
  var ITEMS = (D.itemInstances && D.itemInstances.length) ? D.itemInstances : FAMILIES;
  var KINDS = ['角色', '技能', '技能插件', '角色插件'];
  var USED_LIMIT = 6;

  /* 默认排序：强度（收缩胜率）↓ —— 页面只有这一套默认口径 */
  var state = { key: 'shrunkWin', dir: -1, kind: '', gran: 'family' };
  var openMap = {};
  var chipNodes = [];
  var granNodes = [];

  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== undefined && txt !== null) n.textContent = String(txt);
    return n;
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    return (Math.round(Number(v) * 1000) / 10).toFixed(1) + '%';
  }
  function rateClass(p) {
    if (p === null || p === undefined) return 'w-bad';
    if (p >= 60) return 'w-hi';
    if (p >= 45) return 'w-mid';
    if (p >= 30) return 'w-low';
    return 'w-bad';
  }
  function rowsSource() {
    return state.gran === 'item' ? ITEMS : FAMILIES;
  }
  function valueOf(it, k) {
    if (k === 'name') return String(it.displayName || it.templateId);
    if (k === 'usage') return Number(it.usage) || 0;
    if (k === 'rawWin') return (it.rawWin === null || it.rawWin === undefined) ? -1 : it.rawWin;
    if (k === 'shrunkWin') return (it.shrunkWin === null || it.shrunkWin === undefined) ? -1 : it.shrunkWin;
    return 0;
  }
  function compareItems(a, b) {
    var chain = [[state.key, state.dir], ['shrunkWin', -1], ['usage', -1], ['id', 1]];
    for (var i = 0; i < chain.length; i += 1) {
      var k = chain[i][0];
      var d = chain[i][1];
      if (i > 0 && k === state.key) continue;
      var r = 0;
      if (k === 'id') r = String(a.templateId).localeCompare(String(b.templateId));
      else if (k === 'name') r = String(valueOf(a, k)).localeCompare(String(valueOf(b, k)), 'zh-Hans-CN');
      else r = (Number(valueOf(a, k)) || 0) - (Number(valueOf(b, k)) || 0);
      if (r !== 0) return r * d;
    }
    return 0;
  }

  /* ---------- 分组按钮：只在启动时建一次，之后只同步状态与计数（绝不再往容器里追加） ---------- */
  function buildChips() {
    var box = document.getElementById('kinds');
    box.textContent = '';
    chipNodes = [];
    var all = [{ k: '', label: '全部' }];
    for (var i = 0; i < KINDS.length; i += 1) all.push({ k: KINDS[i], label: KINDS[i] });
    for (var j = 0; j < all.length; j += 1) {
      var b = el('button', 'chip', all[j].label);
      b.setAttribute('data-k', all[j].k);
      b.appendChild(el('i', '', '0'));
      b.addEventListener('click', (function (kk) {
        return function () { state.kind = kk; syncChips(); render(); };
      }(all[j].k)));
      box.appendChild(b);
      chipNodes.push({ k: all[j].k, node: b });
    }
  }
  function syncChips() {
    var src = rowsSource();
    for (var i = 0; i < chipNodes.length; i += 1) {
      var k = chipNodes[i].k;
      var n = 0;
      for (var q = 0; q < src.length; q += 1) if (!k || src[q].kind === k) n += 1;
      chipNodes[i].node.className = 'chip' + (state.kind === k ? ' on' : '');
      chipNodes[i].node.querySelector('i').textContent = String(n);
    }
  }

  function buildGran() {
    var box = document.getElementById('gran');
    box.textContent = '';
    granNodes = [];
    var modes = [{ k: 'family', label: '按模板' }, { k: 'item', label: '按实例' }];
    for (var g = 0; g < modes.length; g += 1) {
      var gb = el('button', 'chip' + (state.gran === modes[g].k ? ' on' : ''), modes[g].label);
      gb.addEventListener('click', (function (mk) {
        return function () { state.gran = mk; syncGran(); syncChips(); render(); };
      }(modes[g].k)));
      box.appendChild(gb);
      granNodes.push({ k: modes[g].k, node: gb });
    }
  }
  function syncGran() {
    for (var i = 0; i < granNodes.length; i += 1) {
      granNodes[i].node.className = 'chip' + (state.gran === granNodes[i].k ? ' on' : '');
    }
  }

  function updateHead() {
    var ths = document.querySelectorAll('#tbl thead th.s');
    for (var i = 0; i < ths.length; i += 1) {
      var th = ths[i];
      var k = th.getAttribute('data-k');
      th.className = 's' + (th.getAttribute('data-num') === '1' ? ' num' : '') + (k === state.key ? ' act' : '');
      var a = th.querySelector('.arw');
      if (!a) { a = el('span', 'arw'); th.appendChild(a); }
      a.textContent = k === state.key ? (state.dir < 0 ? ' ▼' : ' ▲') : '';
    }
  }

  function rowFor(it) {
    var tr = el('tr', 'row' + (openMap[it.templateId] ? ' open' : ''));
    var c0 = el('td', 'c0');
    c0.appendChild(el('span', 'car', openMap[it.templateId] ? '▾' : '▸'));
    c0.appendChild(el('b', '', it.displayName || it.templateId));
    if (it.variantCount > 1) c0.appendChild(el('span', 'vn', '（' + it.variantCount + ' 变体）'));
    c0.appendChild(el('code', '', it.templateId));
    tr.appendChild(c0);

    var c1 = el('td', 'num usecell');
    c1.appendChild(el('span', 'n', it.builds + '/' + it.buildsTotal));
    var bar = el('span', 'bar');
    var fill = el('i');
    fill.style.width = Math.round((it.usage || 0) * 100) + '%';
    bar.appendChild(fill);
    c1.appendChild(bar);
    tr.appendChild(c1);

    var c2 = el('td', 'num');
    c2.appendChild(el('span', 'rate ' + rateClass(it.rawWin === null ? null : it.rawWin * 100), pct(it.rawWin)));
    tr.appendChild(c2);

    var c3 = el('td', 'num');
    c3.appendChild(el('span', 'rate ' + rateClass(it.shrunkWin === null ? null : it.shrunkWin * 100), pct(it.shrunkWin)));
    tr.appendChild(c3);

    tr.addEventListener('click', function () { toggle(it); });
    return tr;
  }

  function toggle(it) {
    openMap[it.templateId] = !openMap[it.templateId];
    render();
  }

  /* 展开详情：标题 → 变体表（按强度降序）→ 数值（键值行，一行一项） → 使用它的配装 */
  var VHEAD = ['变体', '使用率', '胜率', '强度'];
  function variantTable(vs) {
    var sec = el('div', 'vsec');
    sec.appendChild(el('div', 'vhead', '变体（按强度降序）'));
    var tb = el('table', 'vtab');
    var head = el('thead');
    var hr = el('tr');
    for (var h = 0; h < VHEAD.length; h += 1) hr.appendChild(el('th', h ? 'num' : '', VHEAD[h]));
    head.appendChild(hr);
    tb.appendChild(head);
    var body = el('tbody');
    for (var i = 0; i < vs.length; i += 1) {
      var v = vs[i];
      var tr = el('tr', (v.matches || 0) < (D.minSample || 5) ? 'vwarn' : '');
      var c0 = el('td', 'vname');
      c0.appendChild(el('b', '', v.label || v.variantKey));
      c0.appendChild(el('code', '', v.variantKey));
      tr.appendChild(c0);
      tr.appendChild(el('td', 'num', v.builds + '/' + v.buildsTotal));
      var c2 = el('td', 'num');
      c2.appendChild(el('span', 'rate ' + rateClass(v.rawWin === null ? null : v.rawWin * 100), pct(v.rawWin)));
      tr.appendChild(c2);
      var c3 = el('td', 'num');
      c3.appendChild(el('span', 'rate ' + rateClass(v.shrunkWin === null ? null : v.shrunkWin * 100), pct(v.shrunkWin)));
      tr.appendChild(c3);
      body.appendChild(tr);
    }
    tb.appendChild(body);
    sec.appendChild(tb);
    return sec;
  }

  function detailFor(it) {
    var wrap = el('div', 'detail-wrap');
    var brief = it.brief || {
      title: it.kind + '：' + (it.displayName || it.templateId) + '（' + it.templateId + '）',
      lines: []
    };
    wrap.appendChild(el('div', 'dtitle', brief.title));
    if (it.variants && it.variants.length) wrap.appendChild(variantTable(it.variants));
    var lines = brief.lines || [];
    if (lines.length) {
      for (var i = 0; i < lines.length; i += 1) {
        var kv = el('div', 'kv');
        kv.appendChild(el('span', '', lines[i][0]));
        var vb = el('b', '', lines[i][1]);
        if (lines[i][2]) vb.appendChild(el('em', 'up', '（' + lines[i][2] + '）'));
        kv.appendChild(vb);
        wrap.appendChild(kv);
      }
    } else {
      wrap.appendChild(el('div', 'dempty', '（模板里没有对应数据）'));
    }

    var keys = it.usedBy || [];
    var used = el('div', 'dused');
    used.appendChild(document.createTextNode('使用它的配装：'));
    if (!keys.length) {
      used.appendChild(el('span', '', '—'));
    } else {
      used.appendChild(el('b', '', keys.slice(0, USED_LIMIT).join('、')));
      if (keys.length > USED_LIMIT) used.appendChild(document.createTextNode(' +' + (keys.length - USED_LIMIT)));
    }
    wrap.appendChild(used);
    return wrap;
  }

  function render() {
    var tb = document.getElementById('rows');
    tb.textContent = '';
    var src = rowsSource();
    var list = [];
    for (var i = 0; i < src.length; i += 1) {
      if (state.kind && src[i].kind !== state.kind) continue;
      list.push(src[i]);
    }
    list.sort(compareItems);
    for (var j = 0; j < list.length; j += 1) {
      var it = list[j];
      tb.appendChild(rowFor(it));
      if (openMap[it.templateId]) {
        var dtr = el('tr', 'detail');
        var td = el('td');
        td.colSpan = 4;
        td.appendChild(detailFor(it));
        dtr.appendChild(td);
        tb.appendChild(dtr);
      }
    }
    updateHead();
  }

  /* 表头：只有这四列可排序（名称 / 使用率 / 胜率 / 强度） */
  var ths = document.querySelectorAll('#tbl thead th.s');
  for (var t = 0; t < ths.length; t += 1) {
    var th = ths[t];
    if (th.classList.contains('num')) th.setAttribute('data-num', '1');
    th.addEventListener('click', (function (key) {
      return function () {
        if (state.key === key) state.dir = -state.dir;
        else { state.key = key; state.dir = (key === 'name') ? 1 : -1; }
        render();
      };
    }(th.getAttribute('data-k'))));
  }

  buildChips();
  buildGran();
  syncChips();
  syncGran();

  /* 深链：#open=<templateId> 直接展开该行（截图 / 分享用） */
  var deep = (location.hash || '').replace(/^#/, '');
  if (/^open=/.test(deep)) {
    var want = decodeURIComponent(deep.slice(5));
    var pool = FAMILIES.concat(ITEMS);
    for (var di = 0; di < pool.length; di += 1) {
      if (pool[di].templateId === want) { openMap[want] = true; break; }
    }
  }

  render();
}());
`;

/* ---------------- 配置排名 + 连播播放器（页面底部） ----------------
 * 数据 = window.ITEMSTATS.builds（上面 buildStandings 产出的配置战绩，每场带 replayId）。
 * 连播 = 同一个 iframe 换 src（/battle.html?replay=<id>&embed=1），换一场就换一次 src；
 *        播完由战斗屏 postMessage({type:'battle:end'}) 通知，自动进下一场；
 *        关浮层 = 直接销毁 iframe（播放立即停，不留后台计时器）。
 * 鉴权 = 同源 localStorage：把 dl.ui.token / dl.ui.publicId 镜像到 dl.battle.*（战斗屏只认这套）。
 */
const RANK_JS = `
(function () {
  'use strict';
  var D = window.ITEMSTATS || {};
  var LS_UI = 'dl.ui.token', LS_UI_PUB = 'dl.ui.publicId';
  var LS_BT = 'dl.battle.token', LS_BT_PUB = 'dl.battle.publicId';
  var ROWS = Array.isArray(D.builds) ? D.builds.slice() : [];
  var CUR = null;    /* 浮层里正在播的配置行 */
  var IDX = 0;       /* 当前场次（0 基） */
  var AUTO = true;   /* 自动连播 */
  var ENDED = -1;    /* 已播完到第几场（-1 = 一场都没播完） */

  function $(id) { return document.getElementById(id); }
  function setTxt(id, s) { var n = $(id); if (n) n.textContent = s; }
  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== undefined && txt !== null) n.textContent = String(txt);
    return n;
  }
  function pct1(v) { return (v === null || v === undefined) ? '—' : (Math.round(Number(v) * 10) / 10).toFixed(1) + '%'; }
  function num1(v) { return (v === null || v === undefined) ? '—' : (Math.round(Number(v) * 10) / 10).toFixed(1); }
  function rateClass(v) {
    if (v === null || v === undefined) return 'w-bad';
    if (v >= 60) return 'w-hi';
    if (v >= 45) return 'w-mid';
    if (v >= 30) return 'w-low';
    return 'w-bad';
  }
  function resCN(r) { return r === 'W' ? '胜' : (r === 'L' ? '负' : (r === 'D' ? '平' : '—')); }
  function resCls(r) { return r === 'W' ? 'w' : (r === 'L' ? 'l' : 'd'); }

  /* ---------- 鉴权镜像（同源 localStorage 直读，不走接口、不落 query） ----------
     2026-11-21：不再拦截未登录。回放端点 GET /api/v1/replay/:id 在开发环境
     （服务端 DL_DEV_ROSTER=1）放行匿名读取 → 没有令牌也能连播；这里只留一条浅色说明。 */
  function mirrorSession() {
    var t = null, p = null;
    try { t = localStorage.getItem(LS_UI); p = localStorage.getItem(LS_UI_PUB); } catch (e) { t = null; }
    if (t) { try { localStorage.setItem(LS_BT, t); } catch (e2) { } }
    if (p) { try { localStorage.setItem(LS_BT_PUB, p); } catch (e3) { } }
    var bar = $('authbar');
    if (!t) {
      if (bar) {
        bar.hidden = false;
        bar.className = 'note';
        bar.innerHTML = '免登录预览：连播走 <code>/battle.html?replay=&lt;id&gt;&amp;embed=1</code>，'
          + '回放端点已放行匿名读取（开发环境 <code>DL_DEV_ROSTER=1</code>），不登录也能看画面。';
      }
      return true;
    }
    if (bar) { bar.hidden = true; bar.className = ''; bar.textContent = ''; }
    return true;
  }

  /* ---------- 排名表（胜率 ↓，同胜率胜场多者优先） ---------- */
  function sortRows(src) {
    var rows = src.slice();
    rows.sort(function (a, b) {
      var ra = (a.winRate === null || a.winRate === undefined) ? -1 : a.winRate;
      var rb = (b.winRate === null || b.winRate === undefined) ? -1 : b.winRate;
      if (rb !== ra) return rb - ra;
      if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
      return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    });
    return rows;
  }

  function renderTable() {
    var body = $('rrows');
    if (!body) return;
    body.textContent = '';
    ROWS = sortRows(ROWS);
    for (var i = 0; i < ROWS.length; i += 1) {
      var b = ROWS[i];
      var tr = el('tr', 'rk' + (i === 0 ? ' top1' : ''));
      tr.setAttribute('data-i', String(i));
      tr.setAttribute('title', '点整行：连播 ' + (b.name || '') + ' 的 ' + (b.played || 0) + ' 场（回放 ' + (b.replays || 0) + ' 场）');
      tr.appendChild(el('td', 'rank', String(i + 1)));
      var c2 = el('td', 'bname');
      c2.appendChild(el('b', '', b.name || ('#' + (i + 1))));
      tr.appendChild(c2);
      var c3 = el('td', 'rec');
      c3.appendChild(el('b', '', String(b.wins || 0)));
      c3.appendChild(document.createTextNode('-' + String(b.losses || 0) + '-' + String(b.draws || 0)));
      c3.appendChild(el('i', '', (b.played || 0) + ' 场 · ' + (b.replays || 0) + ' 回放'));
      tr.appendChild(c3);
      var c4 = el('td', 'num');
      c4.appendChild(el('span', 'rate ' + rateClass(b.winRate), pct1(b.winRate)));
      var bar = el('span', 'rbar');
      var fill = el('i');
      fill.style.width = Math.max(0, Math.min(100, Number(b.winRate) || 0)) + '%';
      bar.appendChild(fill);
      c4.appendChild(bar);
      tr.appendChild(c4);
      tr.appendChild(el('td', 'num', num1(b.avgTicks)));
      body.appendChild(tr);
    }
  }

  function onRowClick(ev) {
    var t = ev.target;
    while (t && t !== document.body && !(t.tagName === 'TR')) t = t.parentNode;
    if (!t || t.tagName !== 'TR' || String(t.className).indexOf('rk') < 0) return;
    var i = Number(t.getAttribute('data-i'));
    if (!(i >= 0)) return;
    openPlayer(i);
  }

  /* ---------- 连播浮层 ---------- */
  function ms() { return (CUR && CUR.matches) ? CUR.matches : []; }

  function battleSrc(replayId, p1, p2, view) {
    var base = (location.protocol === 'file:') ? 'battle.html' : '/battle.html';
    var u = base + '?replay=' + encodeURIComponent(String(replayId || '')) + '&embed=1';
    /* 双方昵称：战斗屏 HUD 用（回放帧里没有昵称，不带就只剩「你 / 对手」）
       2026-11-21：顺序必须是**回放里的真实阵营**（p1/p2），不是"被点的那套在前" */
    if (p1) u += '&p1=' + encodeURIComponent(String(p1));
    if (p2) u += '&p2=' + encodeURIComponent(String(p2));
    /* view = 我在看哪一侧（战斗屏据此标 ▸ 并淡化另一侧） */
    if (view === 'p1' || view === 'p2') u += '&view=' + view;
    return u;
  }
  /* 这一场被点开的配置坐哪一侧：matches[].side 'a' → p1、'b' → p2（旧数据无 side → 沿用历史默认 p1） */
  function sideOf(cur) { return (cur && cur.side === 'b') ? 'p2' : 'p1'; }

  function frameNode() { return document.getElementById('plframe_i'); }

  function ensureFrame() {
    var host = $('plframe');
    if (!host) return null;
    var fr = frameNode();
    if (fr) return fr;
    var blank = host.querySelector('.plblank');
    if (blank && blank.parentNode) blank.parentNode.removeChild(blank);
    fr = document.createElement('iframe');
    fr.id = 'plframe_i';
    fr.title = '战斗画面';
    fr.setAttribute('scrolling', 'no');
    host.appendChild(fr);
    return fr;
  }

  function killFrame() {
    var host = $('plframe');
    if (!host) return;
    var fr = frameNode();
    if (fr) { try { fr.src = 'about:blank'; } catch (e) { } }
    host.textContent = '';   /* 销毁 iframe → 播放立即停 */
  }

  /* ---------- 失效回放兜底（2026-11-21）----------
     · 预检：range 只取 1 帧（?from=1&to=1）。服务端顺带把这一场的帧算进缓存 → 点开即开。
     · 失效（404 unknown_replay / 410 replay_index_pruned / 410 replay_expired）→ 记进 SKIP、
       提示"该场回放已失效（code），已跳过"，自动进下一场；上一场/下一场也会跨过它。
     · 兜底：预检过了但 iframe 里仍报 battle:error（重算失败）→ 同样记 SKIP 并前进。 */
  var SKIP = {};
  function markInvalid(id, code) { if (id) SKIP[id] = code || 'invalid'; }
  function notice(txt) {
    var pres = $('pres');
    if (pres) pres.innerHTML = '<b class="l">' + txt + '</b>';
  }
  function nextValid(from) {
    var list = ms();
    for (var k = from; k < list.length; k += 1) {
      var id = list[k] && list[k].replayId;
      if (id && !SKIP[id]) return k;
    }
    return -1;
  }
  function preflight(id) {
    return fetch('/api/v1/replay/' + encodeURIComponent(id) + '?from=1&to=1', { headers: { accept: 'application/json' } })
      .then(function (r) {
        if (r.status === 200) return null;
        return r.json().then(function (j) { return (j && j.error && j.error.code) || ('HTTP ' + r.status); },
          function () { return 'HTTP ' + r.status; });
      })
      .catch(function () { return 'network'; });
  }

  function load() {
    if (!CUR) return;
    var list = ms();
    var cur = list[IDX] || {};
    var fr = ensureFrame();
    /* 阵营：被点开的这套配置在这一场是 p1 还是 p2 —— 决定名字顺序与 view */
    var view = sideOf(cur);
    var n1 = view === 'p2' ? (cur.opponent || '?') : (CUR.name || '?');
    var n2 = view === 'p2' ? (CUR.name || '?') : (cur.opponent || '?');
    setTxt('plname', CUR.name || '—');
    setTxt('plnow', '第 ' + (IDX + 1) + ' / ' + list.length + ' 场');
    setTxt('plvs', 'vs ' + (cur.opponent || '?') + ' · 本配置 = ' + (view === 'p2' ? 'P2（右）' : 'P1（左）'));
    setTxt('plrid', cur.replayId ? ('replay ' + cur.replayId + (SKIP[cur.replayId] ? '（已失效：' + SKIP[cur.replayId] + '）' : '')) : '无回放 id');
    setTxt('psrc', cur.replayId ? ('iframe src: ' + battleSrc(cur.replayId, n1, n2, view)) : '没有回放 id');
    var pres = $('pres');
    if (pres) {
      pres.innerHTML = '结果：<b class="' + resCls(cur.result) + '">' + resCN(cur.result) + '</b>'
        + ' · ' + (cur.ticks === null || cur.ticks === undefined ? '—' : String(cur.ticks) + ' 帧');
    }
    var prev = $('plprev'), next = $('plnext');
    if (prev) prev.disabled = IDX <= 0;
    if (next) next.disabled = IDX >= list.length - 1;
    var badge = $('plend');
    if (badge) {
      badge.hidden = !(ENDED >= list.length - 1 && IDX >= list.length - 1);
      badge.textContent = list.length + ' 场播完';
    }
    if (!cur.replayId) {
      notice('该场没有回放 id（跳过）');
      if (fr) { try { fr.src = 'about:blank'; } catch (e) { } }
      var nk0 = nextValid(IDX + 1);
      if (nk0 >= 0 && AUTO) { IDX = nk0; window.setTimeout(load, 450); }
      return;
    }
    if (SKIP[cur.replayId]) {
      notice('该场回放已失效（' + SKIP[cur.replayId] + '），已跳过');
      if (fr) { try { fr.src = 'about:blank'; } catch (e) { } }
      var nk1 = nextValid(IDX + 1);
      if (nk1 >= 0 && AUTO) { IDX = nk1; window.setTimeout(load, 450); }
      return;
    }
    preflight(cur.replayId).then(function (bad) {
      if (bad) {
        markInvalid(cur.replayId, bad);
        setTxt('plrid', 'replay ' + cur.replayId + '（已失效：' + bad + '）');
        notice('该场回放已失效（' + bad + '），已跳过');
        if (fr) { try { fr.src = 'about:blank'; } catch (e) { } }
        var nk = nextValid(IDX + 1);
        if (nk >= 0 && AUTO) { IDX = nk; window.setTimeout(load, 450); }
        return;
      }
      if (fr) { fr.src = battleSrc(cur.replayId, n1, n2, view); }
    });
  }

  function openPlayer(i) {
    if (!ROWS.length) return;
    var ov = $('pl');
    if (!ov) return;
    CUR = ROWS[i];
    IDX = 0;
    ENDED = -1;
    mirrorSession();
    var trs = document.querySelectorAll('#rrows tr.rk');
    for (var k = 0; k < trs.length; k += 1) {
      trs[k].className = 'rk' + (k === 0 ? ' top1' : '') + (k === i ? ' sel' : '');
    }
    ov.hidden = false;
    document.body.classList.add('pl-lock');
    killFrame();
    ensureFrame();
    load();
  }

  function closePlayer() {
    killFrame();
    var ov = $('pl');
    if (ov) ov.hidden = true;
    document.body.classList.remove('pl-lock');
    var trs = document.querySelectorAll('#rrows tr.rk');
    for (var k = 0; k < trs.length; k += 1) {
      trs[k].className = 'rk' + (k === 0 ? ' top1' : '');
    }
    CUR = null;
    IDX = 0;
    ENDED = -1;
  }

  function nextMatch() { if (CUR && IDX < ms().length - 1) { IDX += 1; load(); } }
  function prevMatch() { if (CUR && IDX > 0) { IDX -= 1; load(); } }

  /* 战斗屏 → 父页面：只认当前 iframe 的 window（换场/销毁后旧窗口的消息一律忽略） */
  function onMsg(e) {
    var fr = frameNode();
    if (!fr || e.source !== fr.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
    if (d.type === 'battle:end') {
      ENDED = Math.max(ENDED, IDX);
      var list = ms();
      if (IDX < list.length - 1) {
        if (AUTO) { IDX += 1; window.setTimeout(load, 650); }
      } else {
        var badge = $('plend');
        if (badge) { badge.hidden = false; badge.textContent = list.length + ' 场播完'; }
      }
    } else if (d.type === 'battle:error') {
      /* 预检过了但重算失败（例如快照/blob 缺失）→ 同样记失效并前进，别卡死连播 */
      markInvalid(ms()[IDX] && ms()[IDX].replayId, String(d.code || 'error'));
      var pres = $('pres');
      if (pres) {
        pres.innerHTML = '该场回放已失效（<b class="l">' + String(d.code || 'error') + '</b>），已跳过'
          + (AUTO && IDX < ms().length - 1 ? '（自动进下一场）' : '');
      }
      if (AUTO && IDX < ms().length - 1) { IDX += 1; window.setTimeout(load, 900); }
    } else if (d.type === 'battle:exit') {
      closePlayer();
    }
  }

  function init() {
    mirrorSession();
    renderTable();
    var body = $('rrows');
    if (body) body.addEventListener('click', onRowClick);
    var close = $('plclose');
    if (close) close.addEventListener('click', closePlayer);
    var prev = $('plprev');
    if (prev) prev.addEventListener('click', prevMatch);
    var next = $('plnext');
    if (next) next.addEventListener('click', nextMatch);
    var auto = $('plauto');
    if (auto) {
      auto.checked = AUTO;
      auto.addEventListener('change', function () { AUTO = !!auto.checked; });
    }
    window.addEventListener('message', onMsg);
    document.addEventListener('keydown', function (e) {
      if (!CUR) return;
      if (e.key === 'Escape') { e.preventDefault(); closePlayer(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prevMatch(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); nextMatch(); }
    });
    var n = $('rhead_n');
    if (n) {
      var uniq = {}, perBuild = 0, plays = 0;
      for (var i = 0; i < ROWS.length; i += 1) {
        var bb = ROWS[i];
        if (bb.played) perBuild = Math.max(perBuild, bb.played);
        var mm = bb.matches || [];
        for (var k = 0; k < mm.length; k += 1) {
          plays += 1;
          if (mm[k].replayId) uniq[mm[k].replayId] = 1;
        }
      }
      var uc = 0;
      for (var key in uniq) if (Object.prototype.hasOwnProperty.call(uniq, key)) uc += 1;
      n.textContent = ROWS.length + ' 套配置 · 每套 ' + perBuild + ' 场 · 回放 ' + uc + ' 场（参与 ' + plays + ' 条）';
    }
  }
  init();
}());
`;

function renderHtml(payload) {
  const dataJson = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const title = '物品统计 · ai-itemstats';
  const total = payload.totals || {};
  const nItems = total.items === undefined ? '—' : total.items;
  const nVariants = total.variants === undefined ? '—' : total.variants;
  const nBuilds = total.builds === undefined ? '—' : total.builds;
  const nMatches = total.matches === undefined ? '—' : total.matches;
  const nReplays = total.replays === undefined ? '—' : total.replays;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<title>${title}</title>
<style>${PAGE_CSS}${RANK_CSS}</style>
</head>
<body>
<div id="app">
  <header>
    <h1>物品统计 <em>/ itemstats</em></h1>
    <div class="sub">${nItems} 个物品 · ${nVariants} 个变体 · ${nBuilds} 套配装 · ${nMatches} 场对局 · ${nReplays} 场回放</div>
  </header>
  <div id="authbar" hidden></div>
  <div class="toolbar">
    <div class="chips" id="kinds"></div>
    <div class="chips grantools" id="gran"></div>
  </div>
  <table id="tbl">
    <colgroup><col class="c-name"><col class="c-use"><col class="c-raw"><col class="c-shr"></colgroup>
    <thead>
      <tr>
        <th class="s" data-k="name">名称</th>
        <th class="s num" data-k="usage" title="使用率 = 用到它的配装套数 / 总套数">使用率 x/${nBuilds}</th>
        <th class="s num" data-k="rawWin" title="原始胜率（平局算半胜）">胜率</th>
        <th class="s num" data-k="shrunkWin" title="按样本量收缩后的胜率（默认排序）">强度</th>
      </tr>
    </thead>
    <tbody id="rows"></tbody>
  </table>
  <footer>强度 = 按样本量收缩后的胜率（样本少会被拉向全局平均）· 点名称展开可看该模板的各变体（插槽数 / 点数 / 档位）· 页面底部是「配置排名」，点整行连播该配置的每一场</footer>

  <section id="rank">
    <div class="rhead">
      <h2>配置排名</h2><em>/ build standings</em>
      <span class="rn" id="rhead_n"></span>
    </div>
    <div class="rsub">默认 <b>胜率降序</b>，胜率相同按胜场多者优先 · 点整行打开连播（该配置的每一场依次播放，接战斗画面）</div>
    <table id="rtbl">
      <thead>
        <tr>
          <th class="r">排名</th>
          <th>配置</th>
          <th>战绩</th>
          <th class="num">胜率</th>
          <th class="num">平均帧</th>
        </tr>
      </thead>
      <tbody id="rrows"></tbody>
    </table>
    <div id="rfoot">战绩 = 胜-负-平；平均帧 = 该配置每场 ticks 的平均值。回放走 <code>/battle.html?replay=&lt;id&gt;&amp;embed=1</code>；<b>免登录也能播</b>（回放端点开发环境放行匿名读取，登录后行为不变）。</div>
  </section>
</div>

<div class="pl" id="pl" hidden>
  <div class="plbox">
    <div class="plhead">
      <span class="plname" id="plname">—</span>
      <span class="plnow" id="plnow">第 1 / 1 场</span>
      <span class="plvs" id="plvs">vs —</span>
      <span class="plrid" id="plrid"></span>
      <span class="pres" id="pres">结果：—</span>
      <button class="plclose" id="plclose" type="button">✕ 关闭</button>
    </div>
    <div class="plframe" id="plframe"></div>
    <div class="pldock">
      <button type="button" id="plprev">上一场</button>
      <button type="button" id="plnext">下一场</button>
      <label><input type="checkbox" id="plauto" checked> 自动连播 ✓</label>
      <span class="psrc" id="psrc">battle.html?replay=&lt;id&gt;&amp;embed=1</span>
      <span class="plend" id="plend" hidden>播完</span>
    </div>
  </div>
</div>
<script>window.ITEMSTATS=${dataJson};</script>
<script>${PAGE_JS}</script>
<script>${RANK_JS}</script>
</body>
</html>
`;
}

/* ---------------- main ---------------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { log(USAGE); return 0; }
  WARN.length = 0;

  const loadoutPats = specList(args.loadouts, 'runs/*/03-loadouts.json');
  const resultPats = specList(args.results, 'runs/round_*.json');
  const outFile = path.resolve(args.out === undefined ? 'runs/itemstats.json' : String(args.out));
  const mdFile = path.resolve(args.md === undefined ? 'runs/itemstats.md' : String(args.md));
  const htmlFile = args['emit-html'] === undefined || args['emit-html'] === true ? null : path.resolve(String(args['emit-html']));
  const minSample = Math.max(1, Number.parseInt(args['min-sample'] === undefined ? '5' : String(args['min-sample']), 10) || 5);
  const priorStrengthRaw = Number(args['prior-strength'] === undefined ? '10' : String(args['prior-strength']));
  const priorStrength = Number.isFinite(priorStrengthRaw) && priorStrengthRaw > 0
    ? Math.round(priorStrengthRaw * 1000) / 1000
    : 10;

  const loadoutFiles = expandAll(loadoutPats);
  const resultFiles = expandAll(resultPats);
  if (!loadoutFiles.length) throw new Error(`没有匹配到配装文件：${loadoutPats.join(', ')}`);
  if (!resultFiles.length) throw new Error(`没有匹配到结果文件：${resultPats.join(', ')}`);

  // --fetch-meta：登录账号清单回读 /me/warehouse，把 slotCount / pluginPoints / tier / pointCost / params
  // 补到每件装备上（必须先于读配装文件，harvestBuild 才能按 uid 对上结构参数）
  let metaSource = null;
  if (args['fetch-meta']) {
    const rosterFile = path.resolve(args.accounts === undefined ? 'runs/arena20.json' : String(args.accounts));
    const base = args.base === undefined
      ? (process.env.DL_BASE_URL || 'http://127.0.0.1:3000')
      : String(args.base);
    if (!args.quiet) log(`fetch-meta 账号清单 ${rel(rosterFile)} → ${base}`);
    metaSource = await fetchWarehouseMeta(rosterFile, base);
  }

  const builds = [];
  for (const f of loadoutFiles) {
    const got = readLoadoutFile(f);
    if (!got.length) warn(`${rel(f)} 里没解析出配装`);
    builds.push(...got);
  }
  // 同名 build 去重（同一套在多个文件重复出现时后到者覆盖物品）
  const byKey = new Map();
  for (const b of builds) {
    const k = norm(b.key);
    if (byKey.has(k)) {
      const prev = byKey.get(k);
      const seen = new Set(prev.items.map((i) => `${i.kind}::${i.templateId}`));
      for (const it of b.items) if (!seen.has(`${it.kind}::${it.templateId}`)) prev.items.push(it);
    } else byKey.set(k, b);
  }
  const buildList = [...byKey.values()];
  const buildsTotal = buildList.length;

  const results = resultFiles.map(readResultFile);
  const stats = computeStats(buildList, results, minSample, buildsTotal, priorStrength);
  const generatedAt = new Date().toISOString();
  // 回放计数两个口径：去重 = 一共有多少场可播（190）；参与 = 各配置侧相加（380 = 20 套 × 19 场）
  const replayIdSet = new Set();
  for (const b of stats.standings) {
    for (const m of b.matches) if (m.replayId) replayIdSet.add(m.replayId);
  }
  const replayCount = replayIdSet.size;
  const buildReplayCount = stats.standings.reduce((n, b) => n + b.replays, 0);

  const payload = {
    tool: TOOL,
    version: VERSION,
    generatedAt,
    inputs: {
      loadouts: loadoutFiles.map(rel),
      results: resultFiles.map(rel),
      ...(metaSource ? { meta: metaSource } : {}),
    },
    totals: {
      builds: buildsTotal,
      matches: stats.totalMatches,
      participations: stats.totalMatches * 2,
      items: stats.items.length,
      variants: stats.variantRows.length,
      itemInstances: stats.itemInstances.length,
      buildsWithMatches: stats.usedBuilds,
      replays: replayCount,
      buildReplays: buildReplayCount,
      buildsWithReplays: stats.standings.filter((b) => b.replays > 0).length,
    },
    items: stats.items,
    variantRows: stats.variantRows,
    itemInstances: stats.itemInstances,
    skillTemplateCoverage: stats.coverage.map(({ buildsList, ...rest }) => ({ ...rest, buildsHit: buildsList })),
    // 页面底部「配置排名」+ 连播：window.ITEMSTATS.builds = 配置战绩（含每场 replayId）。
    // 逐套物品明细改挂 buildRows（旧 JSON 里叫 builds，语义没变，只是让位给排名数据）。
    builds: stats.standings,
    buildRows: stats.buildRows,
    minSample,
    qualityDoc: {
      id: MYTH.id || 'mythic',
      name: MYTH.name || '青',
      color: MYTH_COLOR,
      factor: MYTH_FACTOR,
      statRange: MYTH.statRange || null,
      roleSlotRange: MYTH.roleSlotRange || null,
      skillSlotRange: MYTH.skillSlotRange || null,
      pluginPointsRange: MYTH.pluginPointsRange || null,
      roleSlots: MYTH_ROLE_SLOTS,
      skillSlots: MYTH_SKILL_SLOTS,
      points: MYTH_POINTS,
    },
    sort: {
      default: stats.sortChain,
      note: '默认按 low95（Wilson 95% 置信下界）降序；net = 曝光×强度不加权排序；页面表头可切 rawWin / shrunkWin / low95 / net / usage / n',
    },
    metrics: {
      defaultSort: 'low95Adj desc',
      prior: stats.prior,
      priorStrength,
      z: stats.z,
      clusterMinBuilds: CLUSTER_MIN_BUILDS,
      formulas: {
        n: '该物品参与的对局数（平局计入 n）',
        rawWin: '(wins + 0.5*draws) / n',
        net: 'wins - losses（曝光×强度，不作默认排序）',
        shrunkWin: '(wins + priorStrength*prior) / (n + priorStrength)',
        low95: 'wilson_low(rawWin, n, z) 的 95% 下界',
        high95: 'wilson_high(rawWin, n, z) 的 95% 上界',
        lift: 'shrunkWin - prior',
        builds: '用到该行的配装套数',
        low95Adj: '0.5 + (low95 - 0.5) * min(1, builds/clusterMinBuilds)  聚集校正：只有少数配装在用的样本，超额置信度按 builds/clusterMinBuilds 打折',
        clusterWarn: 'builds < clusterMinBuilds',
        nEff: 'n * sqrt(builds/buildsTotal)  有效独立样本量（诊断，不进排序）',
      },
      sortChain: stats.sortChain,
      note: 'net 是"胜 +1 负 -1"，但使用率高的物品场次多、net 天然更大，跨物品不可比，只作参考；默认排序用 low95Adj（先压聚集、再压少样本）',
    },
    warnings: [...WARN],
  };

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  const md = renderMd({ generatedAt, loadoutFiles, resultFiles, stats, buildsTotal, minSample });
  fs.mkdirSync(path.dirname(mdFile), { recursive: true });
  fs.writeFileSync(mdFile, md, 'utf8');

  let html = '';
  if (htmlFile) {
    html = renderHtml(payload);
    fs.mkdirSync(path.dirname(htmlFile), { recursive: true });
    fs.writeFileSync(htmlFile, html, 'utf8');
  }

  if (!args.quiet) {
    log(`${TOOL} v${VERSION}`);
    log(`配装 ${loadoutFiles.map(rel).join(' + ')} → ${buildsTotal} 套`);
    log(`结果 ${resultFiles.map(rel).join(' + ')} → ${stats.totalMatches} 场（参与记录 ${stats.totalMatches * 2} 条）`);
    if (metaSource) log(`结构参数 fetch-meta：${metaSource.roster} → ${metaSource.endpoint}（${metaSource.accounts} 个号 / ${metaSource.items} 件）`);
    const kindsLine = KINDS.map((k) => {
      const rows = stats.items.filter((i) => i.kind === k);
      const nv = rows.reduce((n, r) => n + (r.variantCount || 0), 0);
      return `${k} ${rows.length} 模板/${nv} 变体`;
    }).join(' / ');
    log(`物品行 ${stats.items.length} 个（模板）· 变体 ${stats.variantRows.length} 个：${kindsLine}`);
    const multi = stats.items.filter((i) => (i.variantCount || 0) > 1).sort((a, b) => b.variantCount - a.variantCount);
    if (multi.length) {
      log(`多变体模板 ${multi.length} 个（前 6）：${multi.slice(0, 6).map((i) => `${i.templateId}×${i.variantCount}`).join(' · ')}`);
    }
    log(`模板覆盖 ${stats.coverage.map((c) => `${c.key} ${c.builds}/${c.buildsTotal}`).join(' · ')}`);
    log(`青标准值 系数 ${MYTH_FACTOR}（${MYTH.name || '青'}）· 角色插槽 ${MYTH_ROLE_SLOTS} · 技能通用槽 ${MYTH_SKILL_SLOTS} · 插件点数 ${MYTH_POINTS}`);
    log(`抗小样本 全局胜率 prior ${pct1(stats.prior)} · 先验强度 s ${priorStrength} 场 · z ${Z95.toFixed(4)} · 聚集阈值 builds ≥ ${CLUSTER_MIN_BUILDS} · 默认排序 ${stats.sortChain}`);
    // 页面口径前 10 行（名称 / 使用率 / 胜率 / 强度，按强度 shrunkWin ↓）
    const TOPN = 10;
    log(`按强度（收缩胜率）↓ 前 ${TOPN} 行（名称 / 使用率 / 胜率 / 强度）：`);
    const pad = (s, w) => {
      const t = String(s);
      const len = [...t].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
      return t + ' '.repeat(Math.max(0, w - len));
    };
    const head = ['#', '名称', '类别', '使用率', '胜率', '强度'];
    const w = [3, 22, 10, 8, 8, 8];
    log(`  ${head.map((h, i) => pad(h, w[i])).join(' ')}`);
    stats.items.slice().sort((x, y) => (y.shrunkWin - x.shrunkWin) || ((y.usage || 0) - (x.usage || 0))
      || String(x.templateId).localeCompare(String(y.templateId))).slice(0, TOPN).forEach((r, i) => {
      const nm = `${r.displayName}${r.variantCount > 1 ? `（${r.variantCount}变体）` : ''}`;
      const cells = [String(i + 1), nm, r.kind, `${r.builds}/${r.buildsTotal}`, pct1(r.rawWin), pct1(r.shrunkWin)];
      log(`  ${cells.map((c, j) => pad(c, (w[j] || 8))).join(' ')}`);
    });
    for (const w of WARN) log(`警告  ${w}`);
    log(`JSON ${outFile}（${md.length} 字节 md）`);
    log(`MD   ${mdFile}`);
    if (htmlFile) log(`HTML ${htmlFile}（${html.length} 字节，自包含）`);
  }
  return 0;
}

try {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(`[${TOOL}] ${e && e.message ? e.message : e}\n`);
    if (process.env.AI_ITEMSTATS_DEBUG === '1' && e && e.stack) process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  });
} catch (e) {
  process.stderr.write(`[${TOOL}] ${e && e.message ? e.message : e}\n`);
  process.exitCode = 1;
}
