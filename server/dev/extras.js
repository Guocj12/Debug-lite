'use strict';
/**
 * 三个特殊用途的测试账号（沙包 / 直线推进 / 向前闪避），复用 roster.js 的建号管线。
 *
 *   node server/dev/extras.js --seed     建/更新三个账号
 *   node server/dev/extras.js --list     打印三个账号的装配与 AI 摘要
 *
 * 需要停服（单进程锁）。建完重启服务即可在 quick/run 里被匹配到。
 */
const path = require('node:path');

const roster = require('./roster.js');
const storeMod = require(path.join(__dirname, '..', 'store', 'index.js'));
const { nullLogger } = require(path.join(__dirname, '..', '..', 'shared', 'log.js'));

const QUIET = { trace() {}, debug() {}, info() {}, warn() {}, error() {} };

// AI 程序片段（AST 与 /api/v1/me/ai 返回的真实形状一致）
function seq(statements) { return { type: 'seq', statements }; }
function act(name) { return { type: 'action', name }; }
function forever(body) {
  return {
    type: 'loop', kind: 'while',
    cond: { type: 'literal', value: true },
    body: seq(body),
  };
}
function programOf(body) {
  return { type: 'program', version: 2, body: seq([forever(body)]) };
}

const EXTRAS = [
  {
    index: 20, nickname: 'TANK', label: '沙包',
    note: '永远等待、血量极高（8 倍）',
    program: programOf([act('wait')]),
    tune: (entry) => {
      // 2026-11-23 派生改造：角色五维读取时由 rolls 现算，直接改 stats 不再生效 → 改 rolls.hp。
      const boost = (item) => {
        if (!item) return;
        if (item.rolls && Number.isFinite(item.rolls.hp)) {
          item.rolls.hp *= 8;
          if (item.stats) item.stats.hp = Math.round((item.stats.hp || 100) * 8); // 旧快照同步（展示用）
          return;
        }
        if (!item.stats) return;
        item.stats.hp = Math.round((item.stats.hp || 100) * 8);
      };
      (entry.warehouse.buckets.role || []).forEach(boost);
      boost(entry.loadout.role);
      entry.loadout.role.stats.hp = entry.warehouse.buckets.role[0].stats.hp;
    },
  },
  {
    index: 21, nickname: 'WALKER', label: '直线推进',
    note: '只会朝对手方向移动，不攻击',
    program: programOf([act('move_right')]),
  },
  {
    index: 22, nickname: 'DODGER', label: '向前闪避',
    note: '一直向前闪避（可穿过敌人，冲基地）',
    program: programOf([act('dodge_right')]),
  },
];

function buildEntry(spec) {
  const entry = roster.buildRosterEntry(spec.index);
  const program = spec.program;
  entry.meta.nickname = spec.nickname;
  entry.meta.username = `devextra${String(spec.index - 19).padStart(2, '0')}`;
  entry.meta.label = spec.label;
  entry.meta.note = spec.note;
  entry.meta.aiId = `ai_extra_${spec.nickname.toLowerCase()}`;
  entry.meta.aiName = `extra-ai-${spec.nickname.toLowerCase()}`;
  entry.program = program;
  entry.aiId = entry.meta.aiId;
  entry.aiName = entry.meta.aiName;
  entry.loadout.ai = JSON.parse(JSON.stringify(program));
  entry.loadout.aiId = entry.aiId;
  if (typeof spec.tune === 'function') spec.tune(entry);
  return entry;
}

async function main() {
  const argv = process.argv.slice(2);
  const seed = argv.includes('--seed');
  const list = argv.includes('--list') || !seed;
  const entries = EXTRAS.map(buildEntry);

  if (list) {
    entries.forEach((e) => {
      const role = e.loadout.role;
      console.log(`${e.meta.nickname.padEnd(8)} ${String(e.meta.label).padEnd(6)} role=${role.templateId} hp=${role.stats && role.stats.hp} skills=${(e.loadout.skills || []).length}`);
      console.log(`         AI: ${e.meta.note}  (${e.meta.aiName})`);
    });
    if (!seed) { console.log('\n（加 --seed 才会真的写盘；需要先停服）'); return; }
  }

  const store = await storeMod.openStore({ versions: { engine: '3.0.0' }, logger: QUIET });
  try {
    for (const entry of entries) {
      await roster.seedOne(store, entry, nullLogger);
      console.log(`已写入 ${entry.meta.nickname}（${entry.meta.label}）：hp=${entry.loadout.role.stats.hp} ai=${entry.aiId}`);
    }
  } finally {
    if (typeof store.close === 'function') await store.close();
  }
}

main().catch((e) => { console.error('ERR', e && e.stack ? e.stack.split('\n')[0] : e); process.exit(1); });
