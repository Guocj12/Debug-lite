const fs=require('fs'),vm=require('vm');
const ctx={window:{}};vm.createContext(ctx);
vm.runInContext(fs.readFileSync('public/wiki/data/items.js','utf8'),ctx);
const s=ctx.window.WIKI_SECTIONS[0];
for(const e of s.entries){
  const d=[...e.body.matchAll(/<div[^>]*data-demo[\s\S]*?<\/div>/g)].map(m=>m[0]);
  if(d.length) console.log(e.id, '=>', d.length, JSON.stringify(d));
}
console.log('--- entries with factsId:', s.entries.filter(e=>e.factsId).map(e=>e.id+':'+e.factsId).join(' '));
console.log('--- keys of first entry:', Object.keys(s.entries[0]));
