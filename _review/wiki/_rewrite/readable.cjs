const fs=require('fs'),vm=require('vm');
const src=fs.readFileSync('public/wiki/data/items.js','utf8');
const ctx={window:{}}; vm.createContext(ctx); vm.runInContext(src,ctx);
const s=ctx.window.WIKI_SECTIONS[0];
let out=[];
for(const e of s.entries){
  let b=e.body;
  b=b.replace(/<table[\s\S]*?<\/table>/g, m=>{
    const rows=[...m.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(r=>
      [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(c=>c[1].replace(/<[^>]+>/g,'').trim()).join(' | ')
    );
    return '\n[TABLE]\n'+rows.join('\n')+'\n[/TABLE]\n';
  });
  b=b.replace(/<li>/g,'\n- ').replace(/<\/(p|h[1-6]|ul|div|li)>/g,'\n').replace(/<(h[1-6])>/g,'\n## ');
  b=b.replace(/<[^>]+>/g,'').replace(/\n{3,}/g,'\n\n').trim();
  out.push('===== '+e.id+' | '+e.title+' | len='+e.body.length+'\n'+b+'\n');
}
fs.writeFileSync('_review/wiki/_rewrite/readable.txt',out.join('\n'));
console.log('written', out.join('\n').length);
