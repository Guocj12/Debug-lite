'use strict';
/* tools/lib/http.mjs —— 给 ai-deploy / ai-arena 用的极简 HTTP 客户端（Node 内置 fetch）
 *
 * 只做三件事：
 *   ① 统一发请求 + 解析 {ok,data}/{ok:false,code,message,details} 信封
 *   ② 登录 / 注册拿 token
 *   ③ 把服务端错误原样抛成 ApiError（保留 status/code/details，便于打印"服务端到底说了什么"）
 */
const DEFAULT_BASE = process.env.DL_BASE_URL || 'http://127.0.0.1:3000';

export class ApiError extends Error {
  constructor({ status, path, code, message, details }) {
    super(`${status} ${code || ''}${message ? ` ${message}` : ''} @ ${path}`.trim());
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
    this.code = code || null;
    this.details = details || [];
  }
}

function baseOf(base) {
  return String(base || DEFAULT_BASE).replace(/\/+$/, '');
}

/**
 * 发一个 API 请求。
 * @returns {Promise<{status:number, json:any, raw:string}>}
 */
export async function request(base, method, apiPath, opts) {
  const o = opts || {};
  const url = `${baseOf(base)}${apiPath}`;
  const headers = { accept: 'application/json' };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  let body;
  if (o.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(o.body);
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(o.timeoutMs || 120000) });
  } catch (e) {
    const err = new Error(`连不上 ${url}：${e && e.message ? e.message : e}`);
    err.code = 'network';
    err.cause = e;
    throw err;
  }
  const raw = await res.text();
  let json = null;
  try { json = raw === '' ? null : JSON.parse(raw); } catch (e) { /* 非 JSON：保留 raw */ }
  return { status: res.status, json, raw };
}

/** 取信封里的 data；失败抛 ApiError（把服务端 code/message/details 带出来）
 *  服务端错误信封有两种既有形状，都吃：
 *    { ok:false, error:{ code, message, details } }   ← errEnvelope（主路径）
 *    { ok:false, code, message, details }             ← 少量旧端点
 */
export function unwrap(res, apiPath) {
  const j = res.json;
  if (res.status >= 200 && res.status < 300 && j && j.ok === true) return j.data;
  const errObj = j && j.error && typeof j.error === 'object' ? j.error : null;
  const code = (errObj && errObj.code) || (j && j.code) || null;
  const message = (errObj && errObj.message) || (j && j.message) || (res.raw || '').slice(0, 300);
  const details = (errObj && errObj.details) || (j && (j.details || (j.data && j.data.details))) || [];
  throw new ApiError({ status: res.status, path: apiPath, code, message, details });
}

/** 调一次 API 并返回 data（失败抛 ApiError） */
export async function api(base, method, apiPath, opts) {
  const res = await request(base, method, apiPath, opts);
  return unwrap(res, apiPath);
}

/* ---------------- 账号 ---------------- */

export async function login(base, username, password) {
  const data = await api(base, 'POST', '/api/v1/auth/login', { body: { username, password } });
  if (!data || typeof data.token !== 'string') throw new Error('登录响应里没有 token');
  return data;
}

export async function register(base, { username, password, nickname }) {
  const data = await api(base, 'POST', '/api/v1/auth/register', { body: { username, password, nickname } });
  if (!data || typeof data.token !== 'string') throw new Error('注册响应里没有 token');
  return data;
}

/** 'user:pass' → {username, password}（用第一个冒号切；密码里可含冒号） */
export function parseAccount(spec) {
  const raw = String(spec || '');
  const i = raw.indexOf(':');
  if (i <= 0) throw new Error(`--account 需要 user:pass 形态，收到 ${JSON.stringify(raw)}`);
  return { username: raw.slice(0, i), password: raw.slice(i + 1) };
}

/* ---------------- 服务探测 ---------------- */

export async function health(base) {
  try {
    const res = await request(base, 'GET', '/api/v1/health', { timeoutMs: 5000 });
    if (res.status !== 200) return { up: false, status: res.status, detail: res.raw.slice(0, 200) };
    return { up: true, status: 200, data: res.json && res.json.data ? res.json.data : res.json };
  } catch (e) {
    return { up: false, status: 0, detail: e.message };
  }
}

/**
 * 探测 dev/match 是否挂载（需要 DL_DEV_ROSTER=1）。
 * 判据：故意发一个缺 a/b 的空体 → 挂载时返回 400 bad_request；未挂载时返回 404 unknown_endpoint。
 */
export async function probeDevMatch(base) {
  try {
    const res = await request(base, 'POST', '/api/v1/dev/match', { body: {}, timeoutMs: 8000 });
    const code = res.json && res.json.code ? res.json.code : null;
    if (res.status === 404) return { available: false, reason: `404 ${code || ''}（DL_DEV_ROSTER 未开启）` };
    if (res.status === 400) return { available: true };
    return { available: res.status !== 404, reason: `status ${res.status} ${code || ''}` };
  } catch (e) {
    return { available: false, reason: e.message };
  }
}

export { DEFAULT_BASE };
