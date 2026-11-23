const fs=require('fs'),vm=require('vm');
const ctx={window:{}};vm.createContext(ctx);
vm.runInContext(fs.readFileSync('public/wiki/data/items.js','utf8'),ctx);
const s=ctx.window.WIKI_SECTIONS[0];
for(const e of s.entries){
  const t=e.body.replace(/<[^>]*>/g,'\u0001').replace(/\{\{f:[^}]+\}\}/g,'\u0002');
  const nums=(t.match(/\d+(?:\.\d+)?/g)||[]);
  const cnt={}; for(const n of nums) cnt[n]=(cnt[n]||0)+1;
  console.log(e.id+' :: '+Object.entries(cnt).map(([k,v])=>k+(v>1?'×'+v:'')).join(' '));
}
