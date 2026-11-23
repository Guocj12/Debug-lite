/* shot.mjs —— 用 Edge headless + CDP 给真实页面（http://127.0.0.1:3000）截百科词条
   用法：node shot.mjs <entryId> <outPng> [scrollTop] */
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const [entry, out, scrollTop] = process.argv.slice(2);
const PORT = 9223;

const prof = process.env.TEMP + '\\edge-shot-' + Date.now();

const child = execFile(EDGE, [
  '--headless=new',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + prof,
  '--window-size=1400,880',
  '--hide-scrollbars',
  '--force-device-scale-factor=1',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank'
], () => {});

async function list() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const j = await r.json();
      const page = j.find((t) => t.type === 'page');
      if (page) return page;
    } catch (e) { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

const page = await list();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let seq = 0;
const waiters = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res) => waiters.set(id, res));
}
async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result && r.result.result ? r.result.result.value : undefined;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:3000/' });
await sleep(3500);

const ready = await evalJs('!!(window.Wiki && window.DL && window.WIKI)');
if (!ready) throw new Error('页面脚本未就绪：' + (await evalJs('document.title')));

await evalJs('Wiki.open(); true');
await sleep(600);
const picked = await evalJs(
  `(function(){var want=${JSON.stringify(entry)};var ss=(window.WIKI&&window.WIKI.sections)||[];
    for(var i=0;i<ss.length;i++){for(var j=0;j<ss[i].entries.length;j++){
      if(ss[i].entries[j].id===want){Wiki.select(ss[i].id, want);return ss[i].id;}}}
    return 'NOT-FOUND';})()`
);
console.log('section:', picked);
await sleep(1200);
if (scrollTop) {
  await evalJs(`(function(){var s=document.querySelector('.wg-scroll'); if(s){s.scrollTop=${Number(scrollTop)};} return true;})()`);
  await sleep(700);
}
const dbg = await evalJs('JSON.stringify(Wiki.debug())');
console.log('debug:', dbg);

const rect = await evalJs(
  `(function(){var m=document.getElementById('modal_wiki')||document.querySelector('.wg-panel')||document.body;
    var r=m.getBoundingClientRect();return JSON.stringify({x:Math.max(0,Math.round(r.left)),y:Math.max(0,Math.round(r.top)),width:Math.round(r.width),height:Math.round(r.height)});})()`
);
const clip = JSON.parse(rect);
const shot = await send('Page.captureScreenshot', {
  format: 'png',
  captureBeyondViewport: false,
  clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 }
});
fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log('saved', out, fs.statSync(out).size, 'bytes');

ws.close();
child.kill();
await sleep(300);
process.exit(0);
