'use strict';
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:3000/api/v1/health');
  console.log(await page.textContent('body'));
  console.log('VERSION', browser.version());
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exitCode = 1; });
