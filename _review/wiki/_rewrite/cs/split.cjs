'use strict';
const fs = require('fs'), path = require('path');
const HERE = __dirname;
function textOf(html) {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
const strip = (s) => s.replace(/\s/g, '').length;
for (const f of ['combat', 'skills']) {
  const doc = JSON.parse(fs.readFileSync(path.join(HERE, 'src', f + '.json'), 'utf8'));
  let tt = 0, tp = 0, tRaw = 0, tTable = 0;
  const rows = [];
  for (const e of doc.entries) {
    const tables = e.body.match(/<table[\s\S]*?<\/table>/g) || [];
    const tableText = tables.join(' ');
    const tLen = strip(textOf(e.body));
    const tblLen = strip(textOf(tableText));
    const demoLen = strip(textOf((e.body.match(/<div data-demo[^>]*><\/div>/g) || []).join(' ')));
    tt += tLen; tp += tLen - tblLen - demoLen; tRaw += e.body.length; tTable += tblLen;
    rows.push(`${e.id} all=${tLen} tbl=${tblLen} prose=${tLen - tblLen - demoLen} demos=${e.demos.length} ${e.demos.map(d => d).join('|')}`);
  }
  console.log('== ' + f + ' text=' + tt + ' tableText=' + tTable + ' prose=' + tp + ' raw=' + tRaw);
  console.log(rows.join('\n'));
}
