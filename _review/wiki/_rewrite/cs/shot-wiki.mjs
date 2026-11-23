/* 拍 6 张验收图：Edge headless + CDP，打开百科逐条截图
   用法：node shot-wiki.mjs （先起 Edge --headless=new --remote-debugging-port=9333） */
import fs from 'node:fs';
import path from 'node:path';

const DBG = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:3000';
const OUT = path.resolve(import.meta.dirname, '../../wiki/rewrite');
fs.mkdirSync(OUT, { recursive: true });

const SHOTS = [
  ['01-def-formula.png', 'combat', 'e3-1-3'],
  ['02-bullet-level.png', 'skill', 'e4-2-7'],
  ['03-clash-matrix.png', 'skill', 'e4-4-6'],
  ['04-frame-one-action.png', 'combat', 'e3-4-1'],
  ['05-melee-skill.png', 'skill', 'e4-1-1'],
  ['06-straight-skill.png', 'skill', 'e4-1-2']
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listPages() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(DBG + '/json/list');
      const j = await r.json();
      const p = j.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (p) return p;
    } catch (e) {}
    await sleep(300);
  }
  throw new Error('CDP 页面没起来');
}

const page = await listPages();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let seq = 0;
const waiting = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && waiting.has(msg.id)) {
    const { res, rej } = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) rej(new Error(msg.method + ' ' + JSON.stringify(msg.error)));
    else res(msg.result);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((res, rej) => { waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
}
async function evl(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
  console.log('写出 ' + name);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/index.html' });
await sleep(2600);

const ready = await evl(`({wiki: !!(window.Wiki && Wiki.open), sections: window.WIKI ? WIKI.sections.length : 0,
  entries: window.WIKI ? WIKI.sections.reduce((a,s)=>a+s.entries.length,0) : 0,
  combat: window.WIKI ? (WIKI.sections.find(s=>s.id==='combat')||{entries:[]}).entries.length : 0,
  skill: window.WIKI ? (WIKI.sections.find(s=>s.id==='skill')||{entries:[]}).entries.length : 0})`);
console.log('页面状态', JSON.stringify(ready));
if (!ready.wiki) throw new Error('Wiki 未就绪');

await evl('Wiki.open(); 1');
await sleep(900);

for (const [name, sec, id] of SHOTS) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  const ok = await evl(`(function(){
    var b = document.querySelector('.wg-item[data-sec="${sec}"][data-entry="${id}"]');
    if (!b) return 'no-item';
    b.click(); return 'ok';
  })()`);
  if (ok !== 'ok') throw new Error(name + ' 找不到词条 ' + sec + '/' + id);
  await sleep(700);
  const h = await evl(`(function(){
    var sc = document.querySelector('.wg-scroll');
    if (!sc) return 0;
    return Math.min(3300, sc.scrollHeight + 200);
  })()`);
  const vh = Math.max(900, Math.round(h));
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: vh, deviceScaleFactor: 1, mobile: false });
  await sleep(1600);
  const info = await evl(`(function(){
    var sc = document.querySelector('.wg-scroll');
    return {h: sc.scrollHeight, demoTotal: document.querySelectorAll('.wd').length,
            demoReady: document.querySelectorAll('.wd[data-state="ready"]').length};
  })()`);
  console.log(name, 'viewport=' + vh, JSON.stringify(info));
  await shot(name);
}

ws.close();
console.log('完成');
