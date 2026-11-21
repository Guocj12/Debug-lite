#!/usr/bin/env node
'use strict';
/* tools/ai-replay-prune.mjs —— 回放索引清理（2026-11-21：回放改「索引 + 按需重算」后的配套工具）
 *
 * 背景：回放帧不再常驻内存，索引（id → seed + 双方 loadout/warehouse 引用 + 身份）才是常驻的那层。
 *   批量跑 780/5500 场后索引会攒到几千条，需要按保留策略清掉旧的。
 *
 * 用法:
 *   node tools/ai-replay-prune.mjs                     # 看现状（不删）
 *   node tools/ai-replay-prune.mjs --keep 200          # 保留最近 200 条（+ 被点开过的）
 *   node tools/ai-replay-prune.mjs --keep 0 --no-keep-opened   # 清空（只留帧缓存策略）
 *   node tools/ai-replay-prune.mjs --keep 200 --base http://127.0.0.1:3000
 *
 * 保留策略（服务端 server/battle.js pruneReplays）:
 *   ① 最近 --keep 条（按登记时间倒序）
 *   ② 被点开过的（hits > 0；--no-keep-opened 关闭）
 *   被清掉的 id 之后读 GET /api/v1/replay/<id> 会得到 **410 replay_index_pruned**（明确错误码），
 *   真正没存在过的 id 仍是 404 unknown_replay —— 两者不混。
 *
 * 前置：服务以 DL_DEV_ROSTER=1 启动（/api/v1/dev/replay-prune 与 /replay-stats 是开发端点）。
 */

const USAGE = `用法: node tools/ai-replay-prune.mjs [选项]

选项:
  --keep N            保留最近 N 条索引（默认 3000；另加"被点开过"的）
  --no-keep-opened    不额外保留"被点开过"的场次（默认保留）
  --base URL          服务地址（默认 http://127.0.0.1:3000 或 DL_BASE_URL）
  --stats-only        只看现状，不清理
  --help              本帮助
`;

const args = { _: [] };
for (let i = 0; i < process.argv.length - 2; i += 1) {
  const a = process.argv[i + 2];
  if (!a.startsWith('--')) { args._.push(a); continue; }
  const k = a.slice(2);
  if (['keep', 'base'].includes(k)) { args[k] = process.argv[i + 3]; i += 1; } else args[k] = true;
}
if (args.help) { process.stdout.write(USAGE); process.exit(0); }

const base = String(args.base || process.env.DL_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const keep = args.keep === undefined ? 3000 : Number.parseInt(String(args.keep), 10);
if (!Number.isInteger(keep) || keep < 0) { process.stderr.write(`--keep 需要 ≥0 的整数（拿到 ${args.keep}）\n`); process.exit(2); }
const keepOpened = args['no-keep-opened'] !== true;

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 非 JSON 原样给出 */ }
  if (!res.ok || (json && json.ok === false)) {
    const err = (json && json.error) || {};
    const e = new Error(`HTTP ${res.status} ${err.code || ''} ${err.message || text.slice(0, 200)}`.trim());
    e.status = res.status;
    throw e;
  }
  return json ? json.data : null;
}

const fmt = (s) => {
  const d = s.disk || {};
  return `索引 ${s.index} 条 · 帧缓存 ${s.frameCache}/${s.frameCacheLimit} 场 · 驻留对象 ${s.intern} 份 · 已清理 ${s.pruned} 个 id · 被点开过 ${s.opened} 场`
    + ` · 磁盘 ${d.entries === undefined ? '?' : d.entries} 行 / ${d.shards === undefined ? '?' : d.shards} 分片`
    + ` / ${d.bytes === undefined ? '?' : Math.round(d.bytes / 1024)} KB（${d.bytesPerEntry === undefined ? '?' : d.bytesPerEntry} B/条）`
    + ` · blob ${d.blobs === undefined ? '?' : d.blobs} 份 / ${d.blobBytes === undefined ? '?' : Math.round(d.blobBytes / 1024)} KB`;
};

try {
  const before = await call('GET', '/api/v1/dev/replay-stats');
  process.stdout.write(`服务   ${base}\n`);
  process.stdout.write(`清理前 ${fmt(before)}\n`);
  if (args['stats-only'] === true) process.exit(0);
  const r = await call('POST', '/api/v1/dev/replay-prune', { keepRecent: keep, keepOpened });
  process.stdout.write(`策略   保留最近 ${r.keepRecent} 条${r.keepOpened ? ' + 被点开过的' : ''}\n`);
  process.stdout.write(`清理后 ${fmt(r.after)}\n`);
  process.stdout.write(`结果   删除 ${r.removed} 条索引，保留 ${r.kept} 条（${r.before.index} → ${r.after.index}）\n`);
  if (r.after.frameCache !== undefined) {
    process.stdout.write(`       帧缓存 ${r.before.frameCache} → ${r.after.frameCache} 场（LRU 上限 ${r.after.frameCacheLimit}）\n`);
  }
  if (r.disk) {
    process.stdout.write(`       磁盘重写分片 ${r.disk.rewrittenShards} 个 · 保留行 ${r.disk.keptLines} · 删除行 ${r.disk.removedLines}`
      + ` · 删孤儿 blob ${r.disk.orphanBlobsRemoved}\n`);
    if (r.disk.error) process.stdout.write(`       磁盘同步告警：${r.disk.error}\n`);
  }
} catch (e) {
  if (e.status === 404) {
    process.stderr.write(`/api/v1/dev/replay-prune 不可用（404）：需要服务以 DL_DEV_ROSTER=1 启动\n`);
  } else {
    process.stderr.write(`失败：${e.message}\n`);
  }
  process.exit(1);
}
