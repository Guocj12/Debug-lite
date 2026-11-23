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
await send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/index.html' });
await sleep(2000);
await evl('Wiki.open(); 1'); await sleep(700);
const out = await evl(`(function(){
  var el = document.querySelector('.modal-card');
  var chain = [];
  while (el && chain.length < 6) {
    var cs = getComputedStyle(el);
    chain.push({cls: el.className, pos: cs.position, display: cs.display, alignItems: cs.alignItems,
      justify: cs.justifyContent, overflow: cs.overflow, h: cs.height, maxH: cs.maxHeight, top: Math.round(el.getBoundingClientRect().top)});
    el = el.parentElement;
  }
  return chain;
})()`);
console.log(JSON.stringify(out, null, 1));
ws.close();
