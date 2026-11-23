'use strict';
/* 列出每条词条正文里的数字 token 多重集合，重写时逐条对齐 */
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const BAN = ['你', '您', '注意', '记得', '务必', '建议', '也就是说', '换句话说', '即', '相当于', '这里', '这条', '本文', '下面', '如上', '算例', '辟谣', '举例', '示例', '界面长什么样', '什么时候该用', '参数含义', '干什么', '常见错法', '应该', '别', '请', '——', '！', '？', '最佳实践'];

function stripTags(html) {
  return String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

for (const f of ['ai', 'modes', 'faq']) {
  const data = JSON.parse(fs.readFileSync(path.join(DIR, 'dump', f + '.json'), 'utf8'));
  for (const e of data.entries) {
    const text = stripTags(e.body);
    const nums = text.match(/\d+(?:\.\d+)?%?/g) || [];
    const hits = BAN.filter((w) => text.includes(w));
    console.log(`[${f}] ${e.id} cjk=${e.cjk} nums=${JSON.stringify(nums)} banned=${hits.join(',')}`);
  }
}
