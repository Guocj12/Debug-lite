'use strict';
/* 尝试注册/登录一个截图用会话，失败时打印服务端返回，便于照契约调整 */
const BASE = 'http://127.0.0.1:3000/api/v1';

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, text };
}

(async () => {
  const name = 'WikiReview' + Math.floor(Math.random() * 900 + 100);
  console.log('register', name, await post('/auth/register', { username: name, password: 'wikiReview123' }));
})();
