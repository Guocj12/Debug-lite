/* 拍 6 张验收图：隐藏左侧目录、放宽弹窗，整条词条一次拍全；参数写 shots.json 供裁剪 */
import fs from 'node:fs';
import path from 'node:path';

const DBG = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:3000';
const OUT = path.resolve(import.meta.dirname, '../../rewrite');
const W = 1420;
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
      const j = await (await fetch(DBG + '/json/list')).json();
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
const send = (method, params = {}) => {
  const id = ++seq;
  return new Promise((res, rej) => { waiting.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
};
async function evl(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
  return r.result.value;
}

function pngSize(file) {
  const buf = fs.readFileSync(file);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

await send('Page.enable');
await send('Runtime.enable');
const record = [];

for (const [name, sec, id] of SHOTS) {
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE + '/index.html' });
  await sleep(2200);
  if (!(await evl('!!(window.Wiki && Wiki.open)'))) throw new Error('Wiki 未就绪');
  await evl('Wiki.open(); 1');
  await sleep(800);
  const ok = await evl(`(function(){
    var b = document.querySelector('.wg-item[data-sec="${sec}"][data-entry="${id}"]');
    if (!b) return 'no-item';
    b.click(); return 'ok';
  })()`);
  if (ok !== 'ok') throw new Error(name + ' 找不到词条 ' + sec + '/' + id);
  await sleep(700);

  const h = await evl(`(function(){
    function unclamp(el){
      if (!el || el === document.body || el === document.documentElement) return;
      var s = el.style;
      s.position = 'static'; s.height = 'auto'; s.maxHeight = 'none'; s.minHeight = '0';
      s.overflow = 'visible'; s.display = 'block'; s.transform = 'none'; s.margin = '0';
      s.padding = '0'; s.top = 'auto'; s.left = 'auto';
    }
    var card = document.querySelector('.modal-card');
    var modal = document.querySelector('.modal');
    unclamp(modal); unclamp(card);
    var el = modal;
    while (el && el.parentElement) { el = el.parentElement; unclamp(el); }
    /* 隐藏目录、放宽弹窗，让宽表完整显示 */
    var nav = document.querySelector('.wg-nav');
    if (nav) nav.style.display = 'none';
    if (card) { card.style.width = '1360px'; card.style.maxWidth = 'none'; }
    var list = document.querySelectorAll('.wg, .wg-body, .wg-doc, .wg-scroll');
    for (var i = 0; i < list.length; i++) {
      list[i].style.height = 'auto';
      list[i].style.maxHeight = 'none';
      list[i].style.overflow = 'visible';
      list[i].style.flex = '0 0 auto';
    }
    var wg = document.querySelector('.wg');
    return Math.min(3400, Math.ceil(wg.getBoundingClientRect().height) + 40);
  })()`);

  let vh = Math.max(900, h);
  for (let pass = 0; pass < 3; pass++) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: vh, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const box = await evl(`(function(){
      var r = document.querySelector('.wg').getBoundingClientRect();
      return {top: Math.ceil(r.top + window.scrollY), h: Math.ceil(r.height)};
    })()`);
    const need = Math.ceil(box.top + box.h + 32);
    if (Math.abs(need - vh) <= 8) break;
    vh = Math.min(3400, Math.max(900, need));
  }
  await sleep(1500);
  const info = await evl(`(function(){
    var r = document.querySelector('.wg').getBoundingClientRect();
    return {top: Math.ceil(r.top + window.scrollY), h: Math.ceil(r.height),
      demos: document.querySelectorAll('.wd').length,
      ready: document.querySelectorAll('.wd[data-state="ready"]').length};
  })()`);
  const p = path.join(OUT, name);
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
  const size = pngSize(p);
  console.log(name, 'viewport=' + W + 'x' + vh, JSON.stringify(info), 'png=' + size.w + 'x' + size.h);
  record.push({ name, top: info.top, h: info.h, vh, ...size });
}

fs.writeFileSync(path.join(import.meta.dirname, 'shots.json'), JSON.stringify(record, null, 1), 'utf8');
ws.close();
console.log('完成');
