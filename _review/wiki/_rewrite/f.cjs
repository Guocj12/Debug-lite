const fs=require('fs'),vm=require('vm');
const ctx={window:{}};vm.createContext(ctx);
vm.runInContext(fs.readFileSync('public/wiki/facts.js','utf8'),ctx);
const F=ctx.window.WIKI_FACTS;
console.log(Object.keys(F));
console.log(Object.keys(F.plugins).length, Object.keys(F.roles).length, Object.keys(F.skills).length, Object.keys(F.consts||{}).length);
console.log(JSON.stringify(F.plugins.rp_atk_pct).slice(0,600));
console.log(JSON.stringify(F.plugins.rp_regen.affixes));
