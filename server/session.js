'use strict';

/**
 * 会话：签名 Cookie + 进程内 Token 保管
 *
 * 设计取舍（重要，别在这里想当然）：
 *   - 浏览器拿到的 Cookie 里只有「会话 ID + 昵称 + 头像 + 签名」，
 *     没有 OAuth access_token。Token 只留在服务端进程内存。
 *   - Cookie 用 HMAC-SHA256 签名，防止用户自己伪造登录态。
 *     签名只保证「这份内容是本服务发出的、没被改过」，不做加密，
 *     所以不要把任何敏感内容写进 Cookie。
 *   - 进程重启后 Token 表清空，用户需要重新登录。这是本项目明确
 *     接受的限制（单实例演示），不要假装它能横向扩容。
 *
 * 零第三方依赖，只用 Node 内置 crypto。
 */

const crypto = require('crypto');

const COOKIE_NAME = 'ig_session';
const STATE_COOKIE = 'ig_oauth_state';

// 会话有效期：7 天。Cookie 和服务端记录用同一个值，避免两头不一致。
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// state 只用于一次跳转，给 10 分钟足够慢的用户用
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * 签名密钥。
 * 生产必须由环境变量提供；没给就临时生成一个随机值——
 * 后果是重启后所有登录态失效，但绝不能退化成固定的硬编码密钥，
 * 否则任何人都能照着源码伪造登录 Cookie。
 */
const SECRET = (function resolveSecret() {
  const fromEnv = process.env.SESSION_SECRET;
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (fromEnv && fromEnv.length > 0) {
    console.warn('[session] SESSION_SECRET 太短（需 ≥16 字符），已忽略并改用随机密钥');
  }
  return crypto.randomBytes(32).toString('hex');
})();

// ── 服务端 Token 表：sid -> { token, expiresAt, user } ──────
const store = new Map();

function sweep() {
  const now = Date.now();
  for (const [sid, rec] of store) {
    if (rec.expiresAt <= now) store.delete(sid);
  }
}

// ── 签名 ──────────────────────────────────────────────────
function sign(payloadB64) {
  return crypto.createHmac('sha256', SECRET).update(payloadB64).digest('base64url');
}

function encode(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function decode(value) {
  if (typeof value !== 'string' || !value.includes('.')) return null;
  const idx = value.lastIndexOf('.');
  const payload = value.slice(0, idx);
  const mac = value.slice(idx + 1);
  if (!payload || !mac) return null;

  const expected = sign(payload);
  // 定长比较，避免因为比较耗时泄露信息
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.exp !== 'number' || obj.exp <= Date.now()) return null;
    return obj;
  } catch (_) {
    return null;
  }
}

// ── Cookie 读写 ───────────────────────────────────────────
function parseCookies(req) {
  const out = {};
  const raw = req.headers && req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Secure 标记必须跟实际协议走：
 * 线上是 HTTPS，必须加 Secure；本地 http://127.0.0.1 调试时加了
 * 浏览器会直接丢掉 Cookie，登录就永远不成功。
 */
function isHttps(req) {
  if (process.env.FORCE_SECURE_COOKIE === '1') return true;
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https';
  return Boolean(req.socket && req.socket.encrypted);
}

function buildCookie(name, value, req, maxAgeMs) {
  const bits = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax'
  ];
  // Max-Age 为 0 表示立即过期（用于退出登录）
  bits.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  if (isHttps(req)) bits.push('Secure');
  return bits.join('; ');
}

function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', [cookie]);
  else res.setHeader('Set-Cookie', (Array.isArray(prev) ? prev : [prev]).concat(cookie));
}

// ── 对外接口 ──────────────────────────────────────────────

/** 发起授权前：生成 state 并写入临时 Cookie */
function issueState(res, req) {
  const state = crypto.randomBytes(16).toString('base64url');
  appendCookie(res, buildCookie(STATE_COOKIE, encode({ s: state, exp: Date.now() + STATE_TTL_MS }), req, STATE_TTL_MS));
  return state;
}

/**
 * 回调时校验 state。
 *
 * 注意：知乎授权回调实测不一定回传 state。因此这里的策略是
 * 「回传了就必须对得上，没回传则放过」——这不是完整的 CSRF 防护，
 * 只是在平台支持时尽量用上。不要把它当成已经防住了。
 */
function checkState(req, returned) {
  const cookies = parseCookies(req);
  const rec = decode(cookies[STATE_COOKIE]);
  if (!returned) return { ok: true, enforced: false };
  if (!rec) return { ok: false, enforced: true, reason: 'state_cookie_missing' };
  if (rec.s !== returned) return { ok: false, enforced: true, reason: 'state_mismatch' };
  return { ok: true, enforced: true };
}

function clearState(res, req) {
  appendCookie(res, buildCookie(STATE_COOKIE, '', req, 0));
}

/**
 * 登录成功：把 Token 存服务端，只把会话 ID 和展示用信息发给浏览器
 *
 * expiresIn 是知乎换 token 时返回的 expires_in（秒）。实测文档给的是
 * 3600，也就是 1 小时，而且没有 refresh token。会话绝对不能比底层
 * 授权活得更久，否则页面显示「已登录」但 token 早就失效了。
 * 所以会话有效期取「7 天」和「token 剩余有效期」里更短的那个。
 */
function create(res, req, { token, user, expiresIn }) {
  sweep();
  const sid = crypto.randomBytes(24).toString('base64url');

  const tokenTtlMs = Number(expiresIn) > 0 ? Math.floor(Number(expiresIn) * 1000) : 0;
  const ttlMs = tokenTtlMs > 0 ? Math.min(SESSION_TTL_MS, tokenTtlMs) : SESSION_TTL_MS;
  const expiresAt = Date.now() + ttlMs;

  store.set(sid, { token, expiresAt, user });

  // uid 可能是 int64，超出 JS 安全整数范围，全程按字符串处理，不要转 Number
  const cookieValue = encode({
    sid,
    name: user && user.name ? String(user.name) : '知乎用户',
    avatar: user && user.avatar ? String(user.avatar) : '',
    exp: expiresAt
  });

  appendCookie(res, buildCookie(COOKIE_NAME, cookieValue, req, ttlMs));
  return sid;
}

/**
 * 上游返回鉴权失败（知乎 Code=20001）时清掉本地会话。
 *
 * 官方文档《OAuth》安全要求写明：token 过期或接口返回鉴权失败时必须
 * 停止访问，不能静默继续。调用 fetchUserData 的地方捕获到
 * err.code === 'AUTH_FAILED' 必须调一次本函数，再回 401，
 * 让前端切回未登录态并提示重新授权。
 */
function destroyOnAuthFailure(res, req) {
  destroy(res, req);
}

/** 读取当前会话。返回 null 表示未登录或已失效 */
function read(req) {
  const cookies = parseCookies(req);
  const data = decode(cookies[COOKIE_NAME]);
  if (!data || !data.sid) return null;

  const rec = store.get(data.sid);
  // Cookie 签名有效但服务端没记录：多数是进程重启了，按未登录处理
  if (!rec || rec.expiresAt <= Date.now()) {
    if (rec) store.delete(data.sid);
    return null;
  }

  return {
    sid: data.sid,
    token: rec.token,
    user: rec.user,
    name: data.name,
    avatar: data.avatar
  };
}

function destroy(res, req) {
  const cookies = parseCookies(req);
  const data = decode(cookies[COOKIE_NAME]);
  if (data && data.sid) store.delete(data.sid);
  appendCookie(res, buildCookie(COOKIE_NAME, '', req, 0));
}

function count() {
  sweep();
  return store.size;
}

module.exports = {
  COOKIE_NAME,
  issueState,
  checkState,
  clearState,
  create,
  read,
  destroy,
  destroyOnAuthFailure,
  count,
  // 导出供测试使用，不要在业务代码里直接用
  _encode: encode,
  _decode: decode
};
