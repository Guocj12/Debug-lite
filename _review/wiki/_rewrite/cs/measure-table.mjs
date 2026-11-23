/* 量一下 e4-4-6 的表格与容器宽度，判断需要多宽的视口 */
import fs from 'node:fs';

const DBG = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = await (await fetch(DBG + '/json/list')).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const waiting = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } };
const send = (method, params = {}) => { const id = ++seq; return new Promise((res, rej) => { waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }); };
const evl = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };

await send('Page.enable'); await send('Runtime.enable');
for (const W of [1440, 1800, 2200]) {
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE + '/index.html' });
  await sleep(2000);
  await evl('Wiki.open(); 1'); await sleep(700);
  await evl(`document.querySelector('.wg-item[data-sec="skill"][data-entry="e4-4-6"]').click(); 1`);
  await sleep(600);
  const info = await evl(`(function(){
    var sc = document.querySelector('.wg-scroll');
    var tb = sc.querySelector('table');
    var cs = getComputedStyle(tb);
    return {vw: innerWidth, scrollW: sc.clientWidth, tableW: Math.ceil(tb.getBoundingClientRect().width),
            tableScrollW: tb.scrollWidth, ws: cs.whiteSpace, modalW: Math.ceil(document.querySelector('.modal-card').getBoundingClientRect().width)};
  })()`);
  console.log(W, JSON.stringify(info));
}
ws.close();
