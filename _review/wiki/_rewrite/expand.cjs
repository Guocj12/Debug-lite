/* batch/*.txt → new/<id>.html  （分段格式：===ID <id> 换行 正文，空行结束到下一个 ===ID） */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, 'batch');
const OUT = path.join(__dirname, 'new');
fs.mkdirSync(OUT, { recursive: true });
let n = 0;
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.txt')).sort()) {
  const txt = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/\r\n/g, '\n');
  const parts = txt.split(/^===ID /m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf('\n');
    const id = p.slice(0, nl).trim();
    const body = p.slice(nl + 1).trim();
    fs.writeFileSync(path.join(OUT, id + '.html'), body, 'utf8');
    n++;
  }
}
console.log('展开 ' + n + ' 条 → new/');
