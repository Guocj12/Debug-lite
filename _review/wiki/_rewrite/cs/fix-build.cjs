/* 一次性改造 build.cjs：支持 [[Dn]] 逐块演示、禁用词扫描跳过表格 */
'use strict';
const fs = require('fs');
const p = require('path').join(__dirname, 'build.cjs');
let s = fs.readFileSync(p, 'utf8');
const a = "        .replace('[[T]]', tables[0] || '')";
const b = "        .replace(/\\[\\[D(\\d+)\\]\\]/g, (m, i) => demos[+i] || '')\n        .replace('[[T]]', tables[0] || '')";
if (s.includes(a)) s = s.replace(a, b);
const c = '    const txt = textOf(body);';
const d = "    const txt = textOf(body.replace(/<table[\\s\\S]*?<\\/table>/g, ' '));";
if (s.includes(c)) s = s.replace(c, d);
fs.writeFileSync(p, s, 'utf8');
console.log('patched', s.includes('[[D(') , s.includes("replace(/<table"));
