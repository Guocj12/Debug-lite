const P = require('./server/data/plugins.json');
const list = P.plugins || [];
console.log('total plugins', list.length);
const ex = list.filter(p=>p.slot==='exclusive');
console.log('exclusive', ex.length);
for (const p of ex) {
  console.log('---', p.id, '|', p.name, '| q=', p.quality, '| types=', (p.exclusive&&p.exclusive.forTypes||[]).join(','), '| pts=', p.points);
  console.log('   overrides:', JSON.stringify(p.exclusive.overrides||{}));
  if (p.exclusive.qualityOverrides) console.log('   qOverrides:', JSON.stringify(p.exclusive.qualityOverrides));
  if (p.exclusive.specials) console.log('   specials:', JSON.stringify(p.exclusive.specials));
  if (p.exclusive.hitEffects) console.log('   hitEffects:', JSON.stringify(p.exclusive.hitEffects));
  if (p.exclusive.castEffects) console.log('   castEffects:', JSON.stringify(p.exclusive.castEffects));
}
