const fs=require('fs'),vm=require('vm');
const src=fs.readFileSync('public/wiki/data/items.js','utf8');
const ctx={window:{}}; vm.createContext(ctx); vm.runInContext(src,ctx);
const s=ctx.window.WIKI_SECTIONS[0];
fs.mkdirSync('_review/wiki/_rewrite/orig',{recursive:true});
for(const e of s.entries){ fs.writeFileSync('_review/wiki/_rewrite/orig/'+e.id+'.html', e.body); fs.writeFileSync('_review/wiki/_rewrite/orig/'+e.id+'.txt', e.body.replace(/<[^>]+>/g,'\n').replace(/\n{2,}/g,'\n')); }
// plugin ids referenced
const all=s.entries.map(e=>e.body).join('\n');
const ids=new Set([...all.matchAll(/\{\{f:plugin:([a-zA-Z0-9_]+)\./g)].map(m=>m[1]));
console.log('distinct plugin refs:',ids.size);
console.log([...ids].sort().join(' '));
