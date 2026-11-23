'use strict';
const fs = require('fs');
const p = require('path').join(__dirname, 'new/combat.A.js');
let s = fs.readFileSync(p, 'utf8');
const rep = (a, b) => { if (!s.includes(a)) throw new Error('未找到: ' + a.slice(0, 40)); s = s.split(a).join(b); };

rep('<li>常数 40 是减伤常数，不随任何属性变化。</li>', '<li>常数 40 是减伤常数。</li>');
rep('<li>受击方处于防御动作时，DEF 先 ×1.6 再代入公式。</li>', '<li>防御动作中 DEF 先 ×1.6 再代入公式。</li>');
rep('<li>真实伤害按 100% 穿透，减伤对之不生效；减伤率与穿透率之和仍为 100%。</li>',
  '<li>真实伤害按 100% 穿透，减伤对之不生效，两率之和仍为 100%。</li>');
rep('<li>DEF 每点收益递减：DEF 由 0 加到 40，减伤率由 0% 升到 50%；再加 40 点只到 66.7%。</li>',
  '<li>DEF 每点收益递减：由 0 加到 40，减伤率由 0% 升到 50%；再加 40 点只到 66.7%。</li>');
rep('DEF 15 时减伤率为 15/55 = 27.273%，穿透率为 40/55 = 72.727%。ATK 19 与倍率 1 的一发为 19 × 0.727273 = 13.818，压缩后 10 点。',
  'DEF 15 时减伤率 15/55 = 27.273%，穿透率 40/55 = 72.727%。ATK 19、倍率 1 的一发为 19 × 0.727273 = 13.818，压缩后 10 点。');
fs.writeFileSync(p, s, 'utf8');
console.log('ok');
