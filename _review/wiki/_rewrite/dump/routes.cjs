'use strict';
const fs = require('fs');
const s = fs.readFileSync('server/index.js', 'utf8');
const m = [...s.matchAll(/\/api\/v1\/[a-zA-Z0-9_/\-:.]*/g)].map((x) => x[0]);
console.log([...new Set(m)].sort().join('\n'));
