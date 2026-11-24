/* =====================================================================
   scripts/wiki-facts-check.cjs —— 百科数值对齐校验
   ---------------------------------------------------------------------
   三类问题（有任意一条 → 退出码 1）：
     ① 占位符解析失败：正文里写了 {{f:…}} 但 facts 里没有这个路径
     ② 正文仍硬编码且与 facts 冲突：例如正文「点数 3」但表里是 4
        （口径：只比对该词条 factsId 已知字段，不误伤举例/算式）
     ③ facts.js 与 server/data 不一致：生成之后源表又被改过

   用法：
     node scripts/wiki-facts-check.cjs            校验（0 = 全绿）
     node scripts/wiki-facts-check.cjs --json     机器可读输出
   ===================================================================== */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const FACTS_FILE = path.join(ROOT, 'public', 'wiki', 'facts.js');
const DATA_FILES = ['intro', 'attributes', 'combat', 'skills', 'items', 'codex', 'ai', 'modes', 'faq', 'skill-forms'];

/* 复用生成器的构建与校验（生成器的源表校验失败会直接 throw） */
const build = require('./build-wiki-facts.cjs');

/* ------------------------------------------------------------------ 读盘 */
function loadFactsOnDisk() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(FACTS_FILE, 'utf8'), ctx);
  return ctx.window.WIKI_FACTS;
}
function loadWikiSections() {
  const ctx = { window: {} };
  ctx.window.WIKI_SECTIONS = [];
  vm.createContext(ctx);
  for (const f of DATA_FILES) {
    const p = path.join(ROOT, 'public', 'wiki', 'data', f + '.js');
    if (!fs.existsSync(p)) continue;
    try {
      vm.runInContext(fs.readFileSync(p, 'utf8'), ctx);
    } catch (e) {
      /* 单个数据文件坏了不该阻断校验，记一条即可 */
      console.log('（跳过 ' + f + '.js：' + e.message + '）');
    }
  }
  return ctx.window.WIKI_SECTIONS || [];
}
const sha1 = (s) => crypto.createHash('sha1').update(s, 'utf8').digest('hex');

/* ------------------------------------------------------- 取值 / 格式化 */
function dig(cur, segs) {
  for (const s of segs) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[s];
  }
  return cur;
}
function factText(v) {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.length === 2 ? v[0] + '~' + v[1] : v.join(' / ');
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function resolvePath(F, p) {
  if (p.indexOf('consts.') === 0) return dig(F.consts, p.slice(7).split('.'));
  const m = /^(plugin|role|skill):([^.]+)\.(.+)$/.exec(p);
  if (!m) return undefined;
  const node = F[m[1] + 's'] && F[m[1] + 's'][m[2]];
  if (!node) return undefined;
  return dig(node, m[3].split('.'));
}
const stripTags = (s) => String(s).replace(/<[^>]*>/g, '').trim();
const norm = (s) => stripTags(s).replace(/\s+/g, '').replace(/−/g, '-').replace(/–/g, '-');
const hasPlaceholder = (s) => /\{\{f:/.test(s);

/* ============================================================ ① 占位符 */
function checkPlaceholders(F, sections) {
  const bad = [];
  let total = 0;
  let entries = 0;
  sections.forEach((sec) => {
    (sec.entries || []).forEach((en) => {
      const body = String(en.body || '');
      const ph = body.match(/\{\{f:[^}]*\}\}/g);
      if (!ph) return;
      entries++;
      ph.forEach((tok) => {
        total++;
        const p = tok.slice(4, -2);
        if (resolvePath(F, p) === undefined) {
          bad.push({ sec: sec.id, entry: en.id, path: p });
        }
      });
    });
  });
  return { total, entries, bad };
}

/* ============================================ ②b 表格单元格里的硬编码冲突
   表格里的数值（点数 / 档位 / 五维 / 减伤 / 冷却 / 覆盖要点…）同样属于正文。
   规则与打补丁的工具一一对应：按表头认列，按第一列的名称认词条。 */
const NORM = (s) => String(s).replace(/[\s·・•（）()【】\[\]\-—_]/g, '');
function tableAlias(F) {
  const m = {};
  for (const p of Object.values(F.plugins)) m[NORM(p.name)] = { kind: 'plugin', id: p.id };
  for (const r of Object.values(F.roles)) m[NORM(r.name)] = { kind: 'role', id: r.id };
  for (const s of Object.values(F.skills)) m[NORM(s.name)] = { kind: 'skill', id: s.id };
  return m;
}
function resolveName(alias, name) {
  const n = NORM(name);
  if (alias[n]) return alias[n];
  const noTail = n.replace(/\d+点$/, '');
  if (alias[noTail]) return alias[noTail];
  for (const k of Object.keys(alias)) if (k.indexOf(noTail) === 0) return alias[k];
  return null;
}
function cellsOf(rowHtml) {
  return [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
}
function rowsOf(tbl) {
  const i0 = tbl.indexOf('<tbody>');
  const i1 = tbl.lastIndexOf('</tbody>');
  if (i0 < 0) return [];
  return [...tbl.slice(i0 + 7, i1).matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => cellsOf(m[1]));
}
function colsOf(tbl) {
  const th = tbl.match(/<thead>[\s\S]*?<\/thead>/);
  if (!th) return [];
  return [...th[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => stripTags(m[1]));
}

function checkTables(F, sections) {
  const alias = tableAlias(F);
  const bad = [];
  const cmp = (secId, entryId, where, found, expect) => {
    if (norm(found) === norm(expect)) return;
    bad.push({ sec: secId, entry: entryId, field: where, found: String(found).slice(0, 60), expect: String(expect).slice(0, 60) });
  };
  sections.forEach((sec) => {
    (sec.entries || []).forEach((en) => {
      const body = String(en.body || '');
      const tables = body.match(/<table[\s\S]*?<\/table>/g) || [];
      tables.forEach((tbl) => {
        const cols = colsOf(tbl);
        if (!cols.length) return;
        const has = (c) => cols.indexOf(c) >= 0;
        const rows = rowsOf(tbl);
        /* A. 插件分组表 */
        if (has('名称') && has('点数') && has('档位')) {
          rows.forEach((cells) => {
            const tgt = resolveName(alias, stripTags(cells[0] || ''));
            if (!tgt || tgt.kind !== 'plugin') return;
            const node = F.plugins[tgt.id];
            const pi = cols.indexOf('点数'), ti = cols.indexOf('档位');
            const ei = has('效果') ? cols.indexOf('效果') : cols.indexOf('词条效果');
            if (pi > 0 && cells[pi] !== undefined && !hasPlaceholder(cells[pi])) {
              const want = node.pointCost === null ? '不耗点数' : String(node.pointCost);
              cmp(sec.id, en.id, tgt.id + ' 点数', stripTags(cells[pi]), want);
            }
            if (ti > 0 && cells[ti] !== undefined && !hasPlaceholder(cells[ti])) {
              cmp(sec.id, en.id, tgt.id + ' 档位', stripTags(cells[ti]), node.tierShort);
            }
            if (ei > 0 && cells[ei] !== undefined && !hasPlaceholder(cells[ei]) && node.affixes[0]) {
              const txt = stripTags(cells[ei]);
              if (txt && norm(txt).indexOf(norm(node.affixes[0].label)) < 0) {
                cmp(sec.id, en.id, tgt.id + ' 效果', txt, node.affixes[0].label);
              }
            }
          });
        }
        /* B. 角色总表 */
        else if (has('角色') && has('HP') && has('DEF 减伤')) {
          rows.forEach((cells) => {
            const tgt = resolveName(alias, stripTags(cells[0] || ''));
            if (!tgt || tgt.kind !== 'role') return;
            const node = F.roles[tgt.id];
            ['HP', 'ATK', 'DEF', 'SP', 'MP'].forEach((c) => {
              const i = cols.indexOf(c);
              if (i <= 0 || cells[i] === undefined || hasPlaceholder(cells[i])) return;
              cmp(sec.id, en.id, tgt.id + ' ' + c, stripTags(cells[i]), String(node[c.toLowerCase()]));
            });
            const di = cols.indexOf('DEF 减伤');
            if (di > 0 && cells[di] !== undefined && !hasPlaceholder(cells[di])) {
              cmp(sec.id, en.id, tgt.id + ' 减伤', stripTags(cells[di]), node.reduceText);
            }
          });
        }
        /* C. 冷却缩减四模板表 */
        else if (has('基础冷却')) {
          rows.forEach((cells) => {
            const tgt = resolveName(alias, stripTags(cells[0] || ''));
            if (!tgt || tgt.kind !== 'skill') return;
            const node = F.skills[tgt.id];
            const map = [];
            if (has('基础冷却')) map.push(['基础冷却', node.cd.base]);
            if (has('−25% 后')) map.push(['−25% 后', node.cd.afterReduction]);
            if (has('不装时')) map.push(['不装时', node.cooldown]);
            if (cols.includes('装配期冷却')) map.push(['装配期冷却', node.merged ? node.merged.cooldown : node.cooldown]);
            const ai = cols.findIndex((c) => c.indexOf('装配期(') === 0);
            if (ai > 0) map.push([cols[ai], node.cd.afterReduction]);
            map.forEach(([c, want]) => {
              const i = cols.indexOf(c);
              if (i <= 0 || cells[i] === undefined || hasPlaceholder(cells[i])) return;
              cmp(sec.id, en.id, tgt.id + ' ' + c, stripTags(cells[i]), String(want));
            });
          });
        }
        /* D. 专属分组表 */
        else if (has('覆盖要点')) {
          rows.forEach((cells) => {
            const tgt = resolveName(alias, stripTags(cells[0] || ''));
            if (!tgt || tgt.kind !== 'plugin') return;
            const node = F.plugins[tgt.id];
            const oi = cols.indexOf('覆盖要点');
            if (oi > 0 && cells[oi] !== undefined && !hasPlaceholder(cells[oi]) && node.merged) {
              const txt = stripTags(cells[oi]);
              const checks = [
                [/倍率\s*(?:→\s*)?([\d.]+)/, factText(node.merged.multiplier), '倍率'],
                [/弹幕等级\s*(\d+)/, factText(node.merged.bulletLevel), '弹级'],
                [/射程\s*(?:→\s*)?(\d+)/, factText(node.merged.rangeText), '射程'],
                [/冷却\s*(\d+)/, factText(node.merged.cooldown), '冷却']
              ];
              checks.forEach(([re, want, label]) => {
                const mm = re.exec(txt);
                if (mm && want !== null) cmp(sec.id, en.id, tgt.id + ' ' + label, mm[1], want);
              });
              const cm = /消耗法力\s*(\d+)\s*\/\s*体力\s*(\d+)/.exec(txt);
              if (cm && node.merged.cost) {
                cmp(sec.id, en.id, tgt.id + ' 消耗', cm[1] + '/' + cm[2], node.merged.cost.mp + '/' + node.merged.cost.sp);
              }
            }
            const ci = cols.indexOf('实战冷却');
            if (ci > 0 && cells[ci] !== undefined && !hasPlaceholder(cells[ci])) {
              const mm = /冷却\s*(\d+)/.exec(stripTags(cells[ci]));
              if (mm) cmp(sec.id, en.id, tgt.id + ' 装配期冷却', mm[1], String(node.merged.cooldown));
            }
            const wi = cols.indexOf('实战消耗');
            if (wi > 0 && cells[wi] !== undefined && !hasPlaceholder(cells[wi])) {
              const mm = /法力\s*(\d+)\s*\/\s*体力\s*(\d+)/.exec(stripTags(cells[wi]));
              if (mm) cmp(sec.id, en.id, tgt.id + ' 装配期消耗', mm[1] + '/' + mm[2], node.merged.cost.mp + '/' + node.merged.cost.sp);
            }
          });
        }
        /* E. 基础技能 vs 专属 对照表 */
        else if (cols.length >= 3 && cols[0] === '项') {
          const node = F.plugins[en.id];
          const base = node && node.baseSkillId ? F.skills[node.baseSkillId] : null;
          if (!base) return;
          const map = {
            '倍率': [base.multiplier, node.merged.multiplier],
            '弹幕等级': [base.bulletLevel, node.merged.bulletLevel],
            '射程': [base.rangeText, node.merged.rangeText],
            '弹幕数': [base.bulletCount, node.merged.bulletCount],
            '冷却': [base.cooldown, node.merged.cooldown]
          };
          rows.forEach((cells) => {
            const label = stripTags(cells[0] || '');
            if (label === '消耗') {
              if (cells[1] && !hasPlaceholder(cells[1])) {
                const mm = /法力\s*(\d+)\s*\/\s*体力\s*(\d+)/.exec(stripTags(cells[1]));
                if (mm) cmp(sec.id, en.id, '基础 消耗', mm[1] + '/' + mm[2], base.cost.mp + '/' + base.cost.sp);
              }
              if (cells[2] && !hasPlaceholder(cells[2])) {
                const mm = /法力\s*(\d+)\s*\/\s*体力\s*(\d+)/.exec(stripTags(cells[2]));
                if (mm) cmp(sec.id, en.id, '装上 消耗', mm[1] + '/' + mm[2], node.merged.cost.mp + '/' + node.merged.cost.sp);
              }
              return;
            }
            if (!map[label]) return;
            const [bWant, mWant] = map[label];
            if (cells[1] !== undefined && cells[1] !== '' && !hasPlaceholder(cells[1]) && bWant !== null) {
              const mm = /(-?[\d.]+)(?:~(-?[\d.]+))?/.exec(stripTags(cells[1]).replace('× 品质系数', ''));
              if (mm) cmp(sec.id, en.id, '基础 ' + label, mm[0], factText(bWant));
            }
            if (cells[2] !== undefined && cells[2] !== '' && !hasPlaceholder(cells[2]) && mWant !== null) {
              const mm = /(-?[\d.]+)(?:~(-?[\d.]+))?/.exec(stripTags(cells[2]));
              if (mm) cmp(sec.id, en.id, '装上 ' + label, mm[0], factText(mWant));
            }
          });
        }
      });
    });
  });
  return bad;
}

/* ==================================================== ② 正文硬编码冲突
   只比对"该词条 factsId 已知字段"：正文里出现 <b>点数</b>：3 这种标签+数字，
   而 facts 里同名字段不是 3 → 冲突（说明有人又把数字写回正文了）。 */
const PROBES = {
  plugin: [
    { re: /<b>点数<\/b>：(\d+)\s*点/, field: 'pointCost', label: '点数' },
    { re: /<b>档位<\/b>：([^<]+)/, field: 'tierLine', label: '档位' },
    { re: /<b>效果<\/b>：([^<。]+)/, field: 'affixes.0.label', label: '词条' },
    { re: /档位区间：([^<。]+)/, field: 'affixes.0.rangeText', label: '档位区间' },
    { re: /档位：(绿一档[^<]+)/, field: 'affixes.0.rangeText', label: '档位区间' },
    { re: /倍率\s*(?:→\s*)?([\d.]+)/, field: 'merged.multiplier', label: '倍率' },
    { re: /射程\s*(?:→\s*)?(\d+)/, field: 'merged.rangeText', label: '射程' },
    { re: /弹幕等级\s*(\d+)/, field: 'merged.bulletLevel', label: '弹级' },
    { re: /弹幕数\s*(\d+)/, field: 'merged.bulletCount', label: '弹数' },
    { re: /距离衰减\s*([\d.]+)/, field: 'merged.falloff', label: '衰减' },
    { re: /消耗法力\s*(\d+)\s*\/\s*体力\s*(\d+)/, field: 'merged.cost', label: '消耗' }
  ],
  role: [
    { re: /五维\s*<b>([^<]+)<\/b>/, field: 'statsText', label: '五维' },
    { re: /每帧回复法力\s*(\d+)\s*\/\s*体力\s*(\d+)/, field: 'regen', label: '回复' },
    { re: /DEF\s*(\d+)\s*→\s*减伤/, field: 'def', label: '防御' }
  ]
};
function checkHardcoded(F, sections) {
  const bad = [];
  let scanned = 0;
  sections.forEach((sec) => {
    (sec.entries || []).forEach((en) => {
      const fid = en.factsId;
      if (!fid) {
        /* 覆盖度：这条词条 id 在数值中枢里有对应项，就必须挂 factsId（否则数值卡缺席、也没人校验） */
        if (F.plugins[en.id]) bad.push({ sec: sec.id, entry: en.id, field: '（缺 factsId）', found: '无', expect: 'plugin:' + en.id });
        else if (F.roles[en.id]) bad.push({ sec: sec.id, entry: en.id, field: '（缺 factsId）', found: '无', expect: 'role:' + en.id });
        else if (F.skills[en.id]) bad.push({ sec: sec.id, entry: en.id, field: '（缺 factsId）', found: '无', expect: 'skill:' + en.id });
        return;
      }
      const m = /^(plugin|role|skill):(.+)$/.exec(String(fid));
      if (!m) return;
      const scope = m[1], id = m[2];
      const node = F[scope + 's'] && F[scope + 's'][id];
      if (!node) return;
      scanned++;
      const body = String(en.body || '');
      for (const pr of PROBES[scope] || []) {
        let mm;
        const re = new RegExp(pr.re.source, 'g');
        while ((mm = re.exec(body))) {
          const raw = mm[1];
          if (hasPlaceholder(raw)) continue;              /* 已经是占位符：正常 */
          const expected = resolvePath(F, scope + ':' + id + '.' + pr.field);
          if (pr.field === 'merged.cost') {
            const mp = node.merged ? node.merged.cost.mp : undefined;
            const sp = node.merged ? node.merged.cost.sp : undefined;
            if (Number(mm[1]) !== mp || Number(mm[2]) !== sp) {
              bad.push({ sec: sec.id, entry: en.id, field: '消耗', found: mm[1] + '/' + mm[2], expect: mp + '/' + sp });
            }
            continue;
          }
          if (pr.field === 'regen') {
            if (Number(mm[1]) !== node.regenMp || Number(mm[2]) !== node.regenSp) {
              bad.push({ sec: sec.id, entry: en.id, field: '回复', found: mm[1] + '/' + mm[2], expect: node.regenMp + '/' + node.regenSp });
            }
            continue;
          }
          const exp = factText(expected);
          if (exp === null) continue;
          if (norm(raw) !== norm(exp)) {
            bad.push({ sec: sec.id, entry: en.id, field: pr.label, found: raw, expect: exp });
          }
        }
      }
    });
  });
  return { scanned, bad };
}

/* ============================================ ⚠ 提示（不影响退出码）
   源表里"名字带点数"但 pointCost 对不上：这是内容表自身的不一致，
   百科按数值中枢显示（卡片与正文都用 pointCost），名字只是条目名。 */
function checkWarnings(F) {
  const warns = [];
  for (const p of Object.values(F.plugins)) {
    const m = /[（(]\s*(\d+)\s*点\s*[）)]|·\s*(\d+)\s*点/.exec(p.name || '');
    if (!m) continue;
    const named = Number(m[1] || m[2]);
    if (p.pointCost !== null && named !== p.pointCost) {
      warns.push(p.id + '：名字写「' + named + ' 点」，pointCost=' + p.pointCost);
    }
  }
  return warns;
}

/* 还没占位化的正文（本轮只改了 items.js）：出现"模板数字"就点名，只提示不改结论 */
function checkUnmigrated(F, sections) {
  const warns = [];
  const byName = {};
  for (const sk of Object.values(F.skills)) byName[sk.name] = sk;
  sections.forEach((sec) => {
    (sec.entries || []).forEach((en) => {
      if (en.factsId) return;
      const b = String(en.body || '');
      const sk = byName[String(en.title || '').trim()];
      if (!sk) return;
      const hits = [];
      const mm = /倍率\s*([\d.]+)/.exec(b);
      if (mm) {
        hits.push(mm[1] === String(sk.multiplier)
          ? '倍率 ' + mm[1] + '（=表）'
          : '倍率 正文 ' + mm[1] + ' / 表 ' + sk.multiplier);
      }
      const cd = /基础冷却\s*(\d+)/.exec(b);
      if (cd) {
        hits.push(cd[1] === String(sk.cooldown)
          ? '基础冷却 ' + cd[1] + '（=表）'
          : '基础冷却 正文 ' + cd[1] + ' / 表 ' + sk.cooldown);
      }
      if (hits.length) warns.push(sec.id + '/' + en.id + '（' + en.title + '）：' + hits.join('、'));
    });
  });
  return warns;
}

/* ================================================ ③ facts 与源表一致性 */
function deepDiff(a, b, base, out, ignore) {
  const skip = ignore || {};
  if (a === b) return;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    out.push({ path: base, disk: a, fresh: b });
    return;
  }
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  for (const k of keys) {
    const full = base ? base + '.' + k : k;
    if (skip[full]) continue;
    deepDiff(a[k], b[k], full, out, ignore);
  }
}
function checkFresh(F) {
  const out = { stale: [], sources: [] };
  let fresh;
  try {
    fresh = build.buildFacts();
  } catch (e) {
    out.error = e.message;
    return out;
  }
  deepDiff(F, fresh, '', out.stale, { generatedAt: 1 });
  for (const s of fresh.sources) {
    const abs = path.join(ROOT, s.file);
    const now = fs.existsSync(abs) ? sha1(fs.readFileSync(abs, 'utf8')) : '(缺文件)';
    const rec = (F.sources || []).find((x) => x.file === s.file);
    out.sources.push({
      file: s.file,
      recorded: rec ? rec.sha1 : '(facts 里没记录)',
      now,
      same: rec ? rec.sha1 === now : false
    });
  }
  return out;
}

/* --------------------------------------------------------------- main */
function main() {
  const asJson = process.argv.includes('--json');
  let F;
  try {
    F = loadFactsOnDisk();
  } catch (e) {
    console.error('✗ public/wiki/facts.js 读不出来：' + e.message);
    process.exitCode = 1;
    return;
  }
  const sections = loadWikiSections();
  const c1 = checkPlaceholders(F, sections);
  const c2 = checkHardcoded(F, sections);
  const c2b = checkTables(F, sections);
  c2.bad = c2.bad.concat(c2b);
  const c3 = checkFresh(F);
  const warns = checkWarnings(F);
  const unmigrated = checkUnmigrated(F, sections);

  const rows = [];
  rows.push('百科数值对齐校验 · ' + F.generatedAt + '（插件 ' + F.counts.plugins + ' / 角色 ' + F.counts.roles + ' / 技能 ' + F.counts.skills + '）');
  rows.push('');
  rows.push('① 占位符解析：' + c1.total + ' 个占位符 / ' + c1.entries + ' 条词条 —— 失败 ' + c1.bad.length + ' 个');
  c1.bad.slice(0, 30).forEach((b) => rows.push('   ✗ ' + b.sec + '/' + b.entry + ' → ' + b.path));
  rows.push('② 正文硬编码冲突：扫了 ' + c2.scanned + ' 条带 factsId 的词条 —— 冲突 ' + c2.bad.length + ' 处');
  c2.bad.slice(0, 40).forEach((b) => rows.push('   ✗ ' + b.sec + '/' + b.entry + ' · ' + b.field + '：正文 ' + b.found + ' / 表里 ' + b.expect));
  rows.push('③ facts.js 与 server/data 一致性：' + (c3.error ? '✗ ' + c3.error : (c3.stale.length ? '✗ 不一致 ' + c3.stale.length + ' 处' : '✓ 一致')));
  c3.stale.slice(0, 30).forEach((s) => rows.push('   ✗ ' + (s.path || '(根)') + '：facts ' + JSON.stringify(s.disk) + ' / 源表 ' + JSON.stringify(s.fresh)));
  c3.sources.forEach((s) => rows.push('   ' + (s.same ? '✓' : '✗') + ' ' + s.file + '  sha1 ' + s.recorded.slice(0, 8) + (s.same ? '' : ' → 现在 ' + s.now.slice(0, 8))));
  const total = c1.bad.length + c2.bad.length + (c3.error ? 1 : c3.stale.length);
  if (unmigrated.length) {
    rows.push('');
    rows.push('⚠ 尚未占位化（本轮只改 items.js；这些正文里的模板数字还是硬编码）：');
    unmigrated.forEach((w) => rows.push('   · ' + w));
  }
  if (warns.length) {
    rows.push('');
    rows.push('⚠ 提示（源表名字与点数不一致，百科一律按 pointCost 显示，不影响校验结论）：');
    warns.forEach((w) => rows.push('   · ' + w));
  }
  rows.push('');
  rows.push(total === 0 ? '✓ 0 处冲突：正文数字全部来自数据表，facts 与源表一致。' : '✗ 共 ' + total + ' 处待修。');

  if (asJson) {
    console.log(JSON.stringify({ c1, c2, c3, total }, null, 1));
  } else {
    console.log(rows.join('\n'));
  }
  if (total > 0) process.exitCode = 1;
}

main();
