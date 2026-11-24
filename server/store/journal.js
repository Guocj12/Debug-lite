'use strict';
/* server/store/journal.js —— append-only 领域事件日志（D-129 §6.1/§6.2/§6.3/§6.7；真源）
 * 职责：
 *   - 分段 `journal/<YYYY-MM>.jsonl`（按月；§6.7 的 `2026-09.jsonl` 具体形式，段名可字典序 = 时间序）
 *   - group commit：同一事件循环内的多次 append 合并为一次 write + 一次 fsync（默认 fsyncMode=batch）
 *   - seq 分配（全局单调）+ 重放 + 末行半写截断 + 按月压缩检查点（checkpoint）
 * 依赖：node:fs/path（本目录是唯一允许 fs 的目录）、shared/log.js（注入 logger）、同层 fsatomic。
 * 事件（docs/interfaces.md §6，通道 store）：store.journal.append(debug) / store.journal.flush(trace)
 *   / store.journal.truncate(warn) / store.journal.compact(info) / store.error(error)。
 *
 * B1 性能改造（2026-11-24，2C2G 目标 RSS ≤400MB / 启动 ≤15s）：
 *   - load() 不再 `readText` 整段（旧：82MB 字符串 + split 数组 + 全量 parsed 数组同时驻留），
 *     改为 `scanSegmentFile()` **定长块流式逐行**解析（默认 1MB 块），解析后的记录交给
 *     onRecord 后即可回收；内存只保留"当前行"缓冲。
 *   - `battles` 内存索引**有界**（journal.battleIndexSize，默认 5000，淘汰最旧的）。battleId 幂等
 *     仍由 `battleFingerprints`（每个 battleId 的 53 位内容指纹，8 字节量级）保证"是否出现过"；
 *     指纹命中但记录已被挤出时**回查磁盘段**（findBattle → findRecordInSegment），不会重复结算。
 *   - readAll()/replay() 改为流式：sync 侧 `forEachRecord()` 边读边喂，async 侧 `segmentLines()` +
 *     createReadStream 边读边 await，不先把全部记录堆成数组再排序。
 */
const fs = require('node:fs');
const { StringDecoder } = require('node:string_decoder');
const path = require('node:path');
const { nullLogger } = require('../../shared/log.js');
const { StoreError } = require('./errors.js');
const { deepClone } = require('./canonical.js');
const { NON_COMPACTABLE } = require('./archive.js');
const fsatomic = require('./fsatomic.js');

const RECORD_VERSION = 1;
const SEGMENT_RE = /^(\d{4})-(\d{2})\.jsonl$/;
const CHECKPOINT_RE = /^(\d{4})-(\d{2})\.checkpoint\.json$/;
const MS_PER_DAY = 86400000;
const DEFAULT_BUFFER = 1048576;
// B1：battles Map 的默认上限（配置键 journal.battleIndexSize）
const DEFAULT_BATTLE_INDEX_SIZE = 5000;
// 流式扫描的块大小（1MB）：峰值额外内存 ≈ 块 + 当前行
const DEFAULT_SCAN_CHUNK = 1048576;
// 单行上限：正常记录 ~1KB；超过即视为损坏（防止"没有换行的巨大文件"把行缓冲撑爆）
const MAX_LINE_BYTES = 8 * 1048576;

function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// battleId → 53 位内容指纹（Number 可精确表示）。
//   **只用做"曾经出现过"的成员判定**：命中但内存记录已被挤出 → 回查磁盘；指纹碰撞只会多一次磁盘扫描，
//   不会漏判（不会把旧对局当新对局）——正确性由磁盘回查兜底。
function battleFingerprint(battleId) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < battleId.length; i += 1) {
    const c = battleId.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  // 21 位 + 32 位 = 53 位（< 2^53，Number 精确）
  return (h1 & 0x1fffff) * 4294967296 + h2;
}

// 解析一段 journal 文本：返回 {records, truncated, badLine}
//   - 末行无结尾换行 → 半写，丢弃（§6.4 步骤 4）
//   - 中间行 JSON 解析失败 → 不可自动修复的损坏（badLine）
// 注：仅为兼容旧导出保留；运行期路径已全部走 scanSegmentFile()（流式）。
function parseSegmentText(text) {
  const records = [];
  if (text === '') return { records, truncated: false, badLine: null };
  const parts = text.split('\n');
  let lines;
  let truncated = false;
  if (parts[parts.length - 1] === '') {
    lines = parts.slice(0, -1);
  } else {
    lines = parts.slice(0, -1); // 丢弃缺结尾换行的末行
    truncated = true;
  }
  let badLine = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch (err) {
      badLine = i;
      break;
    }
    records.push(rec);
  }
  if (badLine !== null && badLine >= lines.length - 1) {
    return { records, truncated: true, badLine: null }; // 只有坏尾行 → 截断即可
  }
  return { records, truncated, badLine };
}

function serializeRecords(records) {
  if (records.length === 0) return '';
  return `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

// 流式扫描一个段（**同步、定长块**）：逐行 JSON.parse → onRecord(rec)。
//   不在内部保留记录数组（内存 = 1 块 + 当前行）；onRecord 返回 false 可提前停止。
// 返回 {records, truncated, badLine, lastValidEnd, bytes, stopped}
//   - lastValidEnd：最后一条**有效**记录（或空行）之后的字节偏移 → 截断半写尾行时用它
//   - truncated：末尾半写行 / 最后一条完整行不可解析（旧实现同样按"截断"处理）
//   - badLine：**非末尾**行解析失败 → 不可自动修复，调用方抛 store_corrupt
function scanSegmentFile(file, onRecord, opts) {
  const o = opts || {};
  const chunkBytes = Number.isInteger(o.chunkBytes) && o.chunkBytes > 0 ? o.chunkBytes : DEFAULT_SCAN_CHUNK;
  const result = { records: 0, truncated: false, badLine: null, lastValidEnd: 0, bytes: 0, stopped: false };
  if (!fsatomic.pathExists(file)) return result;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(chunkBytes);
  let pending = null;   // 上一块末尾未成行的字节
  let offset = 0;       // 当前块的起始文件偏移
  let badIndex = -1;    // 坏行的序号（0 基）
  let badHasNext = false; // 坏行之后是否还有完整行（有 → 真损坏；没有 → 视为半写尾行可截断）
  let stop = false;
  try {
    outer: for (;;) {
      const n = fs.readSync(fd, buf, 0, chunkBytes, null);
      if (n === 0) break;
      result.bytes += n;
      const view = buf.subarray(0, n);
      let start = 0;
      for (;;) {
        const nl = view.indexOf(0x0a, start);
        if (nl === -1) break;
        const endInFile = offset + nl;
        if (badIndex >= 0) {
          badHasNext = true; // 坏行之后还有完整行 → 不可截断
          start = nl + 1;
          continue;
        }
        const lineBytes = pending === null
          ? view.subarray(start, nl)
          : Buffer.concat([pending, view.subarray(start, nl)]);
        pending = null;
        start = nl + 1;
        const lineEnd = endInFile + 1;
        if (lineBytes.length > MAX_LINE_BYTES) {
          badIndex = result.records;
          continue;
        }
        const text = lineBytes.toString('utf8');
        if (text.trim() === '') { result.lastValidEnd = lineEnd; continue; }
        let rec;
        try {
          rec = JSON.parse(text);
        } catch (err) {
          badIndex = result.records;
          continue;
        }
        result.records += 1;
        result.lastValidEnd = lineEnd;
        if (onRecord && onRecord(rec) === false) {
          result.stopped = true;
          stop = true;
          break outer;
        }
      }
      if (start < n && badIndex < 0) {
        const tail = view.subarray(start, n);
        pending = pending === null ? Buffer.from(tail) : Buffer.concat([pending, tail]);
        if (pending.length > MAX_LINE_BYTES) {
          pending = null;
          badIndex = result.records;
          badHasNext = true;
        }
      }
      offset += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (stop) return result;
  if (badIndex >= 0) {
    if (badHasNext) result.badLine = badIndex;
    else result.truncated = true; // 只有坏尾行 → 截断即可（与旧行为一致）
  } else if (pending !== null && pending.length > 0) {
    result.truncated = true; // 末行半写（缺结尾换行）
  }
  return result;
}

// 把段截断到 keepBytes（只删尾部半写/坏行，不重写正文）
function truncateSegmentFile(file, keepBytes) {
  const stat = fsatomic.statSafe(file);
  if (!stat || keepBytes >= stat.size) return false;
  const fd = fs.openSync(file, 'r+');
  try {
    fs.ftruncateSync(fd, keepBytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

// 异步流式逐行（replay 用）：createReadStream + StringDecoder，块边界不会切坏多字节字符。
//   - 只产出**以换行结尾**的完整行；末尾无换行的半写行直接丢弃（与 load 的截断口径一致）
async function* segmentLines(file) {
  const stream = fs.createReadStream(file, { highWaterMark: DEFAULT_SCAN_CHUNK });
  const decoder = new StringDecoder('utf8');
  let carry = '';
  try {
    for await (const chunk of stream) {
      const text = carry + decoder.write(chunk);
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl === -1) break;
        yield text.slice(start, nl);
        start = nl + 1;
      }
      carry = text.slice(start);
      if (carry.length > MAX_LINE_BYTES) {
        throw new StoreError('store_corrupt', `journal 段 ${path.basename(file)} 存在超长行（>${MAX_LINE_BYTES} 字节）`,
          [{ path: file, code: 'store_corrupt', message: 'line too long' }]);
      }
    }
    carry += decoder.end();
  } finally {
    stream.destroy();
  }
}

function createJournal(options) {
  const opts = options || {};
  const dir = opts.dir;
  if (!dir) throw new StoreError('store_internal', 'journal 需要 dir');
  const log = opts.logger || nullLogger;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const cfg = opts.config || {};
  const fsyncMode = cfg.fsyncMode === 'sync' ? 'sync' : 'batch';
  const bufferBytes = Number.isInteger(cfg.bufferBytes) && cfg.bufferBytes > 0 ? cfg.bufferBytes : DEFAULT_BUFFER;
  const battleIndexSize = Number.isInteger(cfg.battleIndexSize) && cfg.battleIndexSize > 0
    ? cfg.battleIndexSize : DEFAULT_BATTLE_INDEX_SIZE;

  let seq = 0;
  let opened = false;
  let pending = [];      // [{record, line, bytes}]
  let pendingBytes = 0;
  let waiters = [];      // [{resolve, reject, record}]
  let scheduled = null;  // setImmediate 句柄
  let segments = [];     // [{key, file, maxSeq, count, bytes}]
  let checkpoints = [];  // [{key, file, seq, at, perPlayer}]
  const battles = new Map(); // battleId → record（**有界**：最近 battleIndexSize 条，用于快速回放定位）
  // 全量 battleId 指纹（53 位/条）：只回答"是否出现过"；
  //   命中但 battles 已被挤出 → 回查磁盘（见 findBattle）。这让 Map 有界的同时保持 battleId 幂等。
  const battleFingerprints = new Set();
  let fullyIndexed = false;  // load() 是否已把**全部段**的 battleId 收进指纹集合
  const stats = { diskLookups: 0, diskLookupHits: 0 };

  const segmentFileOf = (key) => path.join(dir, `${key}.jsonl`);
  const checkpointFileOf = (key) => path.join(dir, `${key}.checkpoint.json`);

  function listKeys(re) {
    const keys = [];
    for (const entry of fsatomic.listDirFiles(dir)) {
      if (!entry.isFile()) continue;
      const m = re.exec(entry.name);
      if (m) keys.push(`${m[1]}-${m[2]}`);
    }
    return keys.sort();
  }

  function corruptionOf(key, lineIndex) {
    const file = segmentFileOf(key);
    return new StoreError('store_corrupt',
      `journal 段 ${key}.jsonl 第 ${lineIndex + 1} 行损坏且不是末行（无法自动截断）`,
      [{ path: file, code: 'store_corrupt', message: `第 ${lineIndex + 1} 行` }]);
  }

  // 读整段记录数组（**仅维护路径**：按月压缩需要整段聚合；启动/重放/查重都不走这里）
  function readSegmentRecords(key) {
    const file = segmentFileOf(key);
    if (!fsatomic.pathExists(file)) return [];
    const records = [];
    const scan = scanSegmentFile(file, (rec) => { records.push(rec); });
    if (scan.badLine !== null) throw corruptionOf(key, scan.badLine);
    return records;
  }

  // 在单个段里流式查找 battleId（找到即停，不保留其余记录）
  function findRecordInSegment(key, battleId) {
    const file = segmentFileOf(key);
    if (!fsatomic.pathExists(file)) return null;
    let hit = null;
    const scan = scanSegmentFile(file, (rec) => {
      if (rec && rec.type === 'battle.recorded' && rec.battleId === battleId) {
        hit = rec;
        return false; // 提前停止
      }
      return undefined;
    });
    if (scan.badLine !== null) throw corruptionOf(key, scan.badLine);
    return hit;
  }

  function trimBattles() {
    while (battles.size > battleIndexSize) {
      const oldest = battles.keys().next().value;
      battles.delete(oldest);
    }
  }

  // 内存 battle 索引：**存深拷贝**（P7-6 修复的防御项）。
  // 理由：append 会把调用方的记录对象交回调用方（settleBattle 的返回值），若索引共享该引用，
  //   调用方改写返回值就会污染进程内 `findBattle` 的结果（回放/参与者校验读到被改的记录），
  //   直到重启才消失。这里存副本、取出时也给副本，杜绝双向污染。
  // load()（fromLoad=true）里记录是刚解析出来的、未与任何调用方共享 → 不拷贝，避免 3.5 万次深拷贝的
  //   CPU/垃圾开销（反正 Map 只保留最近 battleIndexSize 条）。
  function trackRecord(rec, fromLoad) {
    if (Number.isInteger(rec.seq) && rec.seq > seq) seq = rec.seq;
    if (typeof rec.battleId === 'string' && rec.type === 'battle.recorded') {
      battleFingerprints.add(battleFingerprint(rec.battleId));
      battles.set(rec.battleId, fromLoad ? rec : deepClone(rec));
      trimBattles();
    }
  }

  // 启动加载：扫全部分段与检查点 → 计算 maxSeq（seq 的**唯一权威来源**）→ 截断半写尾行
  //   B1：**流式**扫描（1MB 块），不把整段读成字符串/数组；battles 只留最近 battleIndexSize 条。
  function load() {
    fsatomic.ensureDir(dir);
    segments = [];
    checkpoints = [];
    seq = 0;
    battles.clear();
    battleFingerprints.clear();
    stats.diskLookups = 0;
    stats.diskLookupHits = 0;
    let truncatedSegments = 0;
    for (const key of listKeys(SEGMENT_RE)) {
      const file = segmentFileOf(key);
      let maxSeq = 0;
      const scan = scanSegmentFile(file, (rec) => {
        trackRecord(rec, true);
        if (Number.isInteger(rec.seq) && rec.seq > maxSeq) maxSeq = rec.seq;
      });
      if (scan.badLine !== null) throw corruptionOf(key, scan.badLine);
      if (scan.truncated) {
        truncatedSegments += 1;
        truncateSegmentFile(file, scan.lastValidEnd);
        log.warn('store', 'store.journal.truncate', `journal 段 ${key}.jsonl 存在半写尾行，已截断到最后一条完整记录`, {
          segment: key, kept: scan.records,
        });
      }
      const stat = fsatomic.statSafe(file);
      segments.push({ key, file, maxSeq, count: scan.records, bytes: stat ? stat.size : 0 });
    }
    for (const key of listKeys(CHECKPOINT_RE)) {
      const file = checkpointFileOf(key);
      const cp = fsatomic.readJsonSync(file, null);
      if (!cp || !Number.isInteger(cp.seq)) {
        throw new StoreError('store_corrupt', `journal 检查点 ${key}.checkpoint.json 损坏`, [
          { path: file, code: 'store_corrupt', message: '检查点不可解析或缺少 seq' },
        ]);
      }
      if (cp.seq > seq) seq = cp.seq;
      checkpoints.push({ key, file, seq: cp.seq, at: cp.at || null, perPlayer: cp.perPlayer || {} });
    }
    opened = true;
    fullyIndexed = true; // 全量段已扫完：此后"指纹未命中"即"磁盘上也不存在"
    return { seq, segments: segments.length, checkpoints: checkpoints.length, truncatedSegments, battles: battles.size };
  }

  function flushSync() {
    if (scheduled !== null) {
      clearImmediate(scheduled);
      scheduled = null;
    }
    const batch = pending;
    pending = [];
    pendingBytes = 0;
    const ws = waiters;
    waiters = [];
    if (batch.length === 0) {
      for (const w of ws) w.resolve(w.record);
      return;
    }
    const key = monthKey(batch[0].record.at);
    const file = segmentFileOf(key);
    let bytes = 0;
    try {
      const fd = fs.openSync(file, 'a');
      try {
        for (const item of batch) {
          fs.writeSync(fd, item.line);
          bytes += item.bytes;
        }
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      log.error('store', 'store.error', `journal 写入失败（${key}）: ${err.code || err.message}`, {
        segment: key, count: batch.length, code: err.code || null,
      });
      const werr = new StoreError('store_write_failed', `journal 写入失败: ${err.code || err.message}`, [
        { path: file, code: 'store_write_failed', message: err.code || err.message },
      ], { cause: err });
      for (const w of ws) w.reject(werr);
      return;
    }
    let maxSeq = 0;
    for (const item of batch) {
      trackRecord(item.record, false);
      if (Number.isInteger(item.record.seq) && item.record.seq > maxSeq) maxSeq = item.record.seq;
    }
    let seg = segments.find((s) => s.key === key);
    if (!seg) {
      seg = { key, file, maxSeq: 0, count: 0, bytes: 0 };
      segments.push(seg);
      segments.sort((a, b) => (a.key < b.key ? -1 : 1));
    }
    seg.maxSeq = Math.max(seg.maxSeq, maxSeq);
    seg.count += batch.length;
    seg.bytes += bytes;
    log.trace('store', 'store.journal.flush', `journal flush ${batch.length} 条 → ${key}.jsonl`, {
      segment: key, count: batch.length, bytes,
    });
    for (const item of batch) {
      log.debug('store', 'store.journal.append', `journal append #${item.record.seq} ${item.record.type}`, {
        seq: item.record.seq, type: item.record.type, battleId: item.record.battleId || null,
      });
    }
    for (const w of ws) w.resolve(w.record);
  }

  function schedule() {
    if (scheduled !== null) return;
    scheduled = setImmediate(() => {
      scheduled = null;
      flushSync();
    });
  }

  // async：校验失败以 rejection 形式返回（调用方统一 try/catch/await，不混用同步抛错）
  async function append(record) {
    if (!opened) throw new StoreError('store_internal', 'journal 未 load 即 append');
    if (!record || typeof record !== 'object' || typeof record.type !== 'string') {
      throw new StoreError('bad_request', 'journal 记录必须是含 type 的对象');
    }
    // D-134/§9.1：battle.recorded 必须带 battleId（内容寻址），且同一 battleId 只能出现一次
    if (record.type === 'battle.recorded') {
      if (typeof record.battleId !== 'string' || record.battleId === '') {
        throw new StoreError('bad_request', 'battle.recorded 必须带 battleId（内容寻址，§9.1）', [
          { path: 'battleId', code: 'bad_request', message: '缺少 battleId；请用 store.settleBattle 或 ledger.buildBattleRecord 构造' },
        ]);
      }
      if (hasBattle(record.battleId)) {
        throw new StoreError('bad_request', `battleId ${record.battleId} 已存在于 journal（内容寻址幂等，不得重复记账）`, [
          { path: 'battleId', code: 'bad_request', message: '重复的 battleId' },
        ]);
      }
    }
    const rec = { ...record };
    if (Number.isInteger(rec.seq)) {
      // 显式 seq 仅用于导入/迁移：必须严格大于当前水位
      if (rec.seq <= seq) throw new StoreError('bad_request', `journal 显式 seq ${rec.seq} 不大于当前水位 ${seq}`);
      seq = rec.seq;
    } else {
      seq += 1;
      rec.seq = seq;
    }
    if (!Number.isInteger(rec.at)) rec.at = nowFn();
    if (!Number.isInteger(rec.v)) rec.v = RECORD_VERSION;
    const line = `${JSON.stringify(rec)}\n`;
    const bytes = Buffer.byteLength(line);
    pending.push({ record: rec, line, bytes });
    pendingBytes += bytes;
    const promise = new Promise((resolve, reject) => {
      waiters.push({ resolve, reject, record: rec });
    });
    if (fsyncMode === 'sync' || pendingBytes >= bufferBytes) flushSync();
    else schedule();
    return promise;
  }

  // 批量入缓冲（同一同步块内 → 触发 group commit：一次 write + 一次 fsync）
  async function appendMany(records) {
    return Promise.all(records.map((record) => append(record)));
  }

  async function flush() {
    flushSync();
  }

  async function close() {
    if (!opened) return;
    flushSync();
    opened = false;
  }

  // 读取顺序：检查点与同月分段合并后按 seq（检查点 seq = 该月段末 seq）；跨月按 key 字典序 = 时间序。
  // B1：默认**流式**喂给 fn（不堆数组）；只有"检查点与分段共存"的少见情况才在该月内临时排序。
  function forEachRecord(readOpts, fn) {
    const o = readOpts || {};
    const from = Number.isInteger(o.fromSeq) ? o.fromSeq : 0;
    const to = Number.isInteger(o.toSeq) ? o.toSeq : Number.MAX_SAFE_INTEGER;
    const includeCheckpoints = o.includeCheckpoints !== false;
    const keys = [...new Set([...segments.map((s) => s.key), ...checkpoints.map((c) => c.key)])].sort();
    const take = (rec) => {
      if (rec && rec.seq > from && rec.seq <= to) fn(rec);
    };
    for (const key of keys) {
      const cp = checkpoints.find((c) => c.key === key);
      const seg = segments.find((s) => s.key === key);
      const wantCp = includeCheckpoints && cp && cp.seq > from && cp.seq <= to;
      if (wantCp && seg && seg.maxSeq > from) {
        // 少见：同月既有检查点又有新段 → 段内合并排序（该月记录量级，非全量）
        const body = fsatomic.readJsonSync(cp.file, null);
        const records = [];
        for (const rec of readSegmentRecords(key)) if (rec.seq > from && rec.seq <= to) records.push(rec);
        if (body && body.seq > from && body.seq <= to) records.push(body);
        records.sort((a, b) => a.seq - b.seq);
        for (const rec of records) fn(rec);
        continue;
      }
      if (seg && seg.maxSeq > from) {
        const file = segmentFileOf(key);
        const scan = scanSegmentFile(file, (rec) => {
          if (rec.seq > from && rec.seq <= to) fn(rec);
        });
        if (scan.badLine !== null) throw corruptionOf(key, scan.badLine);
      }
      if (wantCp) {
        const body = fsatomic.readJsonSync(cp.file, null);
        take(body);
      }
    }
  }

  // 数组形态（对外契约：store.readRecords / 工具）；启动/重放路径不再用它
  function readAll(readOpts) {
    const out = [];
    forEachRecord(readOpts, (rec) => out.push(rec));
    return out;
  }

  async function* segmentRecordsAsync(key, from, to) {
    let lineNo = 0;
    for await (const line of segmentLines(segmentFileOf(key))) {
      lineNo += 1;
      if (line.trim() === '') continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch (err) {
        throw new StoreError('store_corrupt',
          `journal 段 ${key}.jsonl 第 ${lineNo} 行损坏（重放时无法解析）`,
          [{ path: segmentFileOf(key), code: 'store_corrupt', message: `第 ${lineNo} 行` }]);
      }
      if (rec && rec.seq > from && rec.seq <= to) yield rec;
    }
  }

  // 异步流式重放：边读边 await fn（不先 readAll 堆数组）
  async function replay(replayOpts, fn) {
    const o = replayOpts || {};
    const from = Number.isInteger(o.fromSeq) ? o.fromSeq : 0;
    const to = Number.isInteger(o.toSeq) ? o.toSeq : Number.MAX_SAFE_INTEGER;
    const includeCheckpoints = o.includeCheckpoints !== false;
    const keys = [...new Set([...segments.map((s) => s.key), ...checkpoints.map((c) => c.key)])].sort();
    let n = 0;
    for (const key of keys) {
      const cp = checkpoints.find((c) => c.key === key);
      const seg = segments.find((s) => s.key === key);
      const wantCp = includeCheckpoints && cp && cp.seq > from && cp.seq <= to;
      if (wantCp && seg && seg.maxSeq > from) {
        const body = fsatomic.readJsonSync(cp.file, null);
        const records = [];
        for (const rec of readSegmentRecords(key)) if (rec.seq > from && rec.seq <= to) records.push(rec);
        if (body && body.seq > from && body.seq <= to) records.push(body);
        records.sort((a, b) => a.seq - b.seq);
        for (const rec of records) { await fn(rec); n += 1; }
        continue;
      }
      if (seg && seg.maxSeq > from) {
        for await (const rec of segmentRecordsAsync(key, from, to)) {
          await fn(rec);
          n += 1;
        }
      }
      if (wantCp) {
        const body = fsatomic.readJsonSync(cp.file, null);
        if (body && body.seq > from && body.seq <= to) { await fn(body); n += 1; }
      }
    }
    return n;
  }

  function hasBattle(battleId) {
    if (battles.has(battleId)) return true;
    if (fullyIndexed && battleFingerprints.has(battleFingerprint(battleId))) return true;
    for (const item of pending) {
      if (item.record.type === 'battle.recorded' && item.record.battleId === battleId) return true;
    }
    return false;
  }

  function findBattle(battleId) {
    const hit = battles.get(battleId);
    if (hit) return deepClone(hit);
    // B1：`battles` 有界 → 指纹未命中 = journal 里从未出现过（新对局热路径，O(1)）。
    if (fullyIndexed && !battleFingerprints.has(battleFingerprint(battleId))) return null;
    // 指纹命中但记录已被挤出内存（或尚未建立全量索引）→ **回查磁盘**（新段优先）。
    stats.diskLookups += 1;
    for (const seg of [...segments].sort((a, b) => (a.key < b.key ? 1 : -1))) {
      const rec = findRecordInSegment(seg.key, battleId);
      if (rec) {
        stats.diskLookupHits += 1;
        battles.set(rec.battleId, rec); // 刚解析、未共享 → 直接入索引（取出时仍给副本）
        trimBattles();
        return deepClone(rec);
      }
    }
    if (!fullyIndexed) {
      // 建索引前（未 load）的保守路径：找不到就是不存在
      return null;
    }
    return null; // 指纹碰撞（概率 ~2^-53/对）→ 视为新对局（不会漏判旧对局）
  }

  // 按月压缩：段内全部记录都已物化（maxSeq ≤ appliedSeq）且早于 retentionDays → 写检查点后删段
  function compact(compactOpts) {
    const o = compactOpts || {};
    const appliedSeq = Number.isInteger(o.appliedSeq) ? o.appliedSeq : seq;
    const retentionDays = Number.isInteger(o.retentionDays) ? o.retentionDays : 30;
    const aggregate = typeof o.aggregate === 'function' ? o.aggregate : null;
    const at = Number.isInteger(o.at) ? o.at : nowFn();
    const cutoffKey = monthKey(at - retentionDays * MS_PER_DAY);
    const compacted = [];
    const droppedSegments = [];
    for (const seg of [...segments]) {
      if (seg.key >= cutoffKey) continue;
      if (seg.maxSeq > appliedSeq) continue; // 仍有未物化记录 → 保留该段
      const records = readSegmentRecords(seg.key);
      // D-159/D-161：含仓库/AI 状态变更的段**保留不压缩**——这些记录承载的是状态量
      //   （开箱发放 / 装配拆卸 / AI 库），无法由段内增量无损重建，必须留在 journal 真源里。
      if (records.some((r) => r && NON_COMPACTABLE.includes(r.type))) {
        log.info('store', 'store.journal.compact.skip',
          `journal 段 ${seg.key} 含仓库/AI 变更（${records.length} 条），保留不压缩`,
          { segment: seg.key, records: records.length, reason: 'non_compactable_types' });
        continue;
      }
      const perPlayer = aggregate ? aggregate(records) : {};
      const checkpoint = {
        type: 'checkpoint', v: RECORD_VERSION, seq: seg.maxSeq, at,
        key: seg.key, records: records.length, perPlayer,
      };
      fsatomic.writeJsonAtomicSync(checkpointFileOf(seg.key), checkpoint, { logger: log, pretty: true });
      fsatomic.removeFile(seg.file);
      segments = segments.filter((s) => s.key !== seg.key);
      checkpoints.push({ key: seg.key, file: checkpointFileOf(seg.key), seq: seg.maxSeq, at, perPlayer });
      compacted.push(seg.key);
      droppedSegments.push(seg.key);
      log.info('store', 'store.journal.compact', `journal 段 ${seg.key} 已生成检查点并删除（${records.length} 条）`, {
        segment: seg.key, records: records.length, seq: seg.maxSeq,
      });
    }
    return { compacted, droppedSegments };
  }

  function statsOf() {
    return {
      seq,
      open: opened,
      fsyncMode,
      pending: pending.length,
      pendingBytes,
      segments: segments.map((s) => ({ key: s.key, count: s.count, maxSeq: s.maxSeq, bytes: s.bytes })),
      checkpoints: checkpoints.map((c) => ({ key: c.key, seq: c.seq, players: Object.keys(c.perPlayer).length })),
      battles: battles.size,
      battleIndexSize,
      battleFingerprints: battleFingerprints.size,
      battleDiskLookups: stats.diskLookups,
      battleDiskLookupHits: stats.diskLookupHits,
    };
  }

  return {
    dir,
    load,
    append,
    appendMany,
    flush,
    close,
    maxSeq: () => seq,
    isOpen: () => opened,
    readAll,
    forEachRecord,
    replay,
    hasBattle,
    findBattle,
    compact,
    stats: statsOf,
    segments: () => segments.map((s) => ({ ...s })),
    checkpoints: () => checkpoints.map((c) => ({ ...c })),
  };
}

module.exports = {
  RECORD_VERSION,
  SEGMENT_RE,
  CHECKPOINT_RE,
  MS_PER_DAY,
  DEFAULT_BATTLE_INDEX_SIZE,
  monthKey,
  battleFingerprint,
  parseSegmentText,
  serializeRecords,
  scanSegmentFile,
  truncateSegmentFile,
  createJournal,
};
