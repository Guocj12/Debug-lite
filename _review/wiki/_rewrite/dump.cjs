const fs=require('fs'),vm=require('vm');
const src=fs.readFileSync('public/wiki/data/items.js','utf8');
const ctx={window:{}}; vm.createContext(ctx); vm.runInContext(src,ctx);
const secs=ctx.window.WIKI_SECTIONS;
for(const s of secs){
  console.log('SECTION',s.id,s.title,'entries=',s.entries.length);
  s.entries.forEach((e,i)=>console.log(i, e.id, e.title, 'bodyLen='+(e.body||'').length, 'demo='+/data-demo/.test(e.body||'')));
}
