/* =====================================================================
   wiki/wiki-data.js —— 百科（CODEX）兜底聚合器
   ---------------------------------------------------------------------
   2026-11-22（用户口径）：正文拆成一个大类一个文件，放到 wiki/data/：
       intro.js / attributes.js / combat.js / skills.js /
       items.js / ai.js / modes.js / faq.js
   每个数据文件只做一件事：
       window.WIKI_SECTIONS = window.WIKI_SECTIONS || [];
       window.WIKI_SECTIONS.push({ id, title, en, entries:[{ id, title, en, body }] })
   本文件在**所有 data/*.js 之后、ui/wiki.js 之前**执行，把它们收成
   ui/wiki.js 唯一认识的形状：
       window.WIKI = { version, updated, sections:[ ... ], health:{...} }

   容错（这是本文件存在的理由）：
     · 任何一个 data/*.js 404 / 语法错 → 那一大类整个缺席，其余大类照常出现
     · 一个都没载入 → 补一条「数据未载入」的兜底词条，弹窗照样能打开
     · 大类顺序按下面的 ORDER 排，与 script 标签的先后无关
     · 同一个大类 id 出现两次 → 只留第一份；同一大类内重复的词条 id → 只留第一条
   ===================================================================== */
'use strict';

(function () {
  /* 大类的固定顺序（缺席的直接跳过，不会留空位） */
  var ORDER = ['intro', 'attr', 'combat', 'skill', 'forms', 'item', 'codex', 'ai', 'mode', 'faq'];
  /* 别名：数据文件里写成复数/长名的，统一归到上面这套 canonical id
     （并行写作时有人用 items/skills/modes/attributes 也不会掉序） */
  var ALIAS = { items: 'item', skills: 'skill', modes: 'mode', attributes: 'attr', introduction: 'intro' };

  var pushed = (window.WIKI_SECTIONS && window.WIKI_SECTIONS.length)
    ? window.WIKI_SECTIONS.slice()
    : [];

  function normSec(sec, i) {
    if (!sec || typeof sec !== 'object') return null;
    if (!sec.id || !sec.title) return null;
    var entries = Array.isArray(sec.entries) ? sec.entries : [];
    var seen = {};
    var out = [];
    for (var k = 0; k < entries.length; k++) {
      var e = entries[k];
      if (!e || typeof e !== 'object' || !e.id || !e.title) continue;
      if (seen[e.id]) continue;             /* 同大类内重复 id：后者丢掉 */
      seen[e.id] = 1;
      out.push(e);
    }
    return {
      id: String(ALIAS[sec.id] || sec.id),
      title: String(sec.title),
      en: sec.en ? String(sec.en) : '',
      entries: out,
      _i: i
    };
  }

  var byId = {};
  var list = [];
  for (var i = 0; i < pushed.length; i++) {
    var s = normSec(pushed[i], i);
    if (!s) continue;
    if (byId[s.id]) continue;               /* 同一大类来了两次：先到先得 */
    byId[s.id] = s;
    list.push(s);
  }

  function rank(id) {
    var k = ORDER.indexOf(id);
    return k < 0 ? ORDER.length + 1 : k;
  }
  list.sort(function (a, b) {
    var d = rank(a.id) - rank(b.id);
    return d !== 0 ? d : (a._i - b._i);
  });
  list.forEach(function (s) { delete s._i; });

  var health = {
    expected: ORDER.slice(),
    loaded: list.map(function (s) { return s.id; }),
    missing: ORDER.filter(function (id) { return !byId[id]; }),
    sections: list.length,
    entries: 0,
    written: 0
  };
  list.forEach(function (s) {
    health.entries += s.entries.length;
    s.entries.forEach(function (e) { if (e.body) health.written++; });
  });

  /* 一个数据文件都没载入：留一条兜底词条，弹窗不至于空白 */
  if (!list.length) {
    list = [{
      id: 'system',
      title: '数据未载入',
      en: 'NO DATA',
      entries: [{
        id: 'no-data',
        title: '百科数据文件没载入',
        en: 'MISSING',
        body:
          '<p>百科的正文来自 <code>public/wiki/data/</code> 下的分文件，' +
          '由 <code>index.html</code> 在 <code>ui/wiki.js</code> 之前逐个引入：' +
          '<code>intro.js / attributes.js / combat.js / skills.js / items.js / ai.js / modes.js / faq.js</code>。</p>' +
          '<p>当前一个都没载入（全部 404 或被浏览器拦下）。百科本身仍可打开、目录仍可用，' +
          '补齐这些文件即可恢复。</p>' +
          '<p>排查：打开开发者工具的 Network 面板，筛 <code>wiki/data</code>，看是哪几个文件红了。</p>'
      }]
    }];
    health.note = 'no data file loaded';
  }

  window.WIKI = {
    version: 2,
    updated: '2026-11-22',
    sections: list,
    health: health
  };

  /* 便于验收脚本对表（不参与渲染） */
  window.WIKI_DATA_HEALTH = health;
})();
