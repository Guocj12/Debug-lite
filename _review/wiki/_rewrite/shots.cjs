'use strict';
/* 用 Edge headless + CDP 截图：6 张验收图写到 _review/wiki/rewrite/ */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const OUT = path.join(__dirname, '..', '..', '..', '_review', 'wiki', 'rewrite');
const PROFILE = path.join(__dirname, 'dump', 'edge-profile');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
const BASE = 'http://127.0.0.1:3000/';
const TOKEN = process.env.WIKI_REVIEW_TOKEN || '';
const PUBID = process.env.WIKI_REVIEW_PUBID || '';

fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPort() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return true;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools 端口未就绪');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description));
    return r.result.value;
  }
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  let target = list.find((t) => t.type === 'page');
  if (!target) {
    target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(BASE)}`, { method: 'PUT' })).json();
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return new Cdp(ws);
}

async function shot(cdp, file) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(r.data, 'base64'));
  console.log('saved', file);
}

(async () => {
  const child = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--window-size=1440,920',
    '--hide-scrollbars',
    '--no-first-run',
    '--disable-gpu',
    BASE,
  ], { stdio: 'ignore', detached: false });

  try {
    await waitPort();
    await sleep(1200);
    const cdp = await connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });

    /* --- 百科四张：不需要登录态 --- */
    await cdp.evaluate(`location.href = ${JSON.stringify(BASE)}`);
    await sleep(2500);
    const ready = await cdp.evaluate(`!!(window.Wiki && window.DL && window.WIKI && window.WIKI.sections.length)`);
    console.log('wiki ready', ready);
    if (!ready) throw new Error('百科未就绪');

    const wikiShots = [
      ['ai', 'what-is-tactic', 'shot-01-ai-entry.png'],
      ['mode', 'promote', 'shot-02-mode-entry.png'],
      ['faq', 'why-cant-hurt', 'shot-03-faq-entry.png'],
      ['mode', 'tier-unlocks', 'shot-05-tier-table.png'],
    ];
    for (const [sec, entry, file] of wikiShots) {
      await cdp.evaluate(`(function(){ Wiki.open(); return 1; })()`);
      await sleep(600);
      await cdp.evaluate(`(function(){ Wiki.select(${JSON.stringify(sec)}, ${JSON.stringify(entry)}); return 1; })()`);
      await sleep(900);
      const info = await cdp.evaluate(`(function(){ var d = Wiki.debug(); return d.sec + '/' + d.entry; })()`);
      console.log('wiki at', info, '→', file);
      await shot(cdp, file);
    }
    await cdp.evaluate(`(function(){ Wiki.close(); return 1; })()`);
    await sleep(400);

    /* --- 积木演示页与排名页：需要会话 --- */
    if (TOKEN) {
      await cdp.evaluate(`(function(){
        localStorage.setItem('dl.ui.token', ${JSON.stringify(TOKEN)});
        localStorage.setItem('dl.ui.publicId', ${JSON.stringify(PUBID)});
        return 1;
      })()`);
    }
    await cdp.evaluate(`location.hash = '#/ai'; location.reload(); 1`);
    await sleep(4000);
    const aiInfo = await cdp.evaluate(`(function(){
      var v = document.getElementById('view');
      return location.hash + ' | ' + (v ? v.innerText.slice(0, 60).replace(/\\s+/g,' ') : 'no view');
    })()`);
    console.log('ai page:', aiInfo);
    await shot(cdp, 'shot-04-blocks-demo.png');

    await cdp.evaluate(`location.hash = '#/leaderboard'; 1`);
    await sleep(3500);
    const boardInfo = await cdp.evaluate(`(function(){
      var v = document.getElementById('view');
      return location.hash + ' | rows=' + document.querySelectorAll('#view tbody tr').length + ' | ' + (v ? v.innerText.slice(0, 60).replace(/\\s+/g,' ') : '');
    })()`);
    console.log('board page:', boardInfo);
    await shot(cdp, 'shot-06-leaderboard.png');

    const d = await cdp.evaluate(`(function(){ var d = Wiki.debug(); return JSON.stringify({demo:d.demo, boot:!!d.boot}); })()`);
    console.log('demo engine', d);
  } finally {
    try { child.kill(); } catch (e) {}
  }
})();
