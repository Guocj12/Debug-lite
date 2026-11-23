const fs=require('fs'),vm=require('vm');
const ctx={window:{}};vm.createContext(ctx);
vm.runInContext(fs.readFileSync('public/wiki/data/items.js','utf8'),ctx);
const s=ctx.window.WIKI_SECTIONS[0];
const mask=html=>html.replace(/\{\{f:[^}]+\}\}/g,'\u0000');
for(const e of s.entries){
  const nums=(mask(e.body).match(/\d+(?:\.\d+)?/g)||[]);
  const cnt={}; for(const n of nums) cnt[n]=(cnt[n]||0)+1;
  console.log(e.id+' :: '+Object.entries(cnt).map(([k,v])=>k+(v>1?'×'+v:'')).join(' '));
}
