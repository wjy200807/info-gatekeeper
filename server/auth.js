'use strict';

/**
 * 登录相关路由
 *
 *   GET  /api/auth/login     发起授权
 *   GET  /api/auth/callback  接收回调，换 token，建会话
 *   POST /api/auth/logout    退出
 *   GET  /api/auth/me        当前登录态
 *   GET  /api/records        我的记录（列表）
 *   POST /api/records        写入一条记录
 *   POST /api/records/delete 删除一条记录
 *
 * 统一约定：浏览器永远拿不到 Access Secret 和 OAuth token。
 */

const session = require('./session');
const oauth = require('./oauth');
const records = require('./records');

function sendJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(obj));
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function readBody(req, limitBytes = 100_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 只允许站内相对路径，防止 open redirect */
function safeNext(next) {
  if (typeof next !== 'string' || !next) return '/tools.html';
  if (!next.startsWith('/') || next.startsWith('//')) return '/tools.html';
  return next;
}

function withQuery(pathname, params) {
  const q = new URLSearchParams(params).toString();
  return q ? `${pathname}?${q}` : pathname;
}

// ── 发起授权 ──────────────────────────────────────────────
function handleLogin(req, res, url) {
  const next = safeNext(url.searchParams.get('next'));
  const state = session.issueState(res, req);

  // mock 模式下把 next 也带进回调，方便回跳到原页面
  const target = oauth.buildAuthorizeUrl(state);
  if (oauth.MOCK) {
    return redirect(res, withQuery('/api/auth/callback', {
      authorization_code: 'mock_code',
      state,
      next
    }));
  }
  return redirect(res, target);
}

// ── 回调 ──────────────────────────────────────────────────
async function handleCallback(req, res, url) {
  // 实测回调参数是 authorization_code；同时兼容 code，便于协议微调
  const code = url.searchParams.get('authorization_code') || url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const next = safeNext(url.searchParams.get('next'));

  const stateCheck = session.checkState(req, state);
  session.clearState(res, req);

  if (!stateCheck.ok) {
    return redirect(res, withQuery('/tools.html', { login_error: stateCheck.reason }));
  }
  if (!code) {
    return redirect(res, withQuery('/tools.html', { login_error: 'missing_code' }));
  }

  try {
    const token = await oauth.exchangeCode(code);
    const user = await oauth.fetchUser(token.access_token);
    // expires_in 必须带上：会话不能比知乎 token 活得更久
    session.create(res, req, {
      token: token.access_token,
      user,
      expiresIn: token.expires_in
    });
    return redirect(res, withQuery(next, { login: 'ok' }));
  } catch (err) {
    // 不把第三方返回的原文透给浏览器，避免带出内部信息
    console.error('[auth] callback failed:', err && err.message);
    return redirect(res, withQuery('/tools.html', { login_error: 'exchange_failed' }));
  }
}

// ── 退出 ──────────────────────────────────────────────────
function handleLogout(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  session.destroy(res, req);
  return sendJson(res, 200, { ok: true });
}

// ── 当前登录态 ────────────────────────────────────────────
function handleMe(req, res) {
  const s = session.read(req);
  if (!s) return sendJson(res, 200, { ok: true, loggedIn: false });

  // 只回展示需要的信息，不回 token
  return sendJson(res, 200, {
    ok: true,
    loggedIn: true,
    user: { name: s.name, avatar: s.avatar || '', uid: String(s.user && s.user.uid ? s.user.uid : '') },
    mock: oauth.MOCK
  });
}

// ── 我的记录 ──────────────────────────────────────────────
async function handleRecords(req, res, url) {
  const s = session.read(req);
  if (!s) return sendJson(res, 401, { ok: false, message: '请先登录' });

  const uid = String(s.user.uid);

  if (req.method === 'GET') {
    const data = records.list(uid, {
      offset: url.searchParams.get('offset'),
      limit: url.searchParams.get('limit')
    });
    return sendJson(res, 200, { ok: true, ...data });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = JSON.parse((await readBody(req)) || '{}');
    } catch (_) {
      return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
    }
    if (!body.text && !body.result) {
      return sendJson(res, 400, { ok: false, message: '没有可保存的内容' });
    }
    records.add(uid, {
      text: body.text,
      result: body.result,
      fallback: body.fallback
    });
    return sendJson(res, 200, { ok: true, saved: true });
  }

  return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
}

async function handleRecordDelete(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  const s = session.read(req);
  if (!s) return sendJson(res, 401, { ok: false, message: '请先登录' });

  let body;
  try {
    body = JSON.parse((await readBody(req)) || '{}');
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }

  const removed = records.remove(String(s.user.uid), String(body.id || ''));
  return sendJson(res, 200, { ok: true, removed });
}

module.exports = {
  handleLogin,
  handleCallback,
  handleLogout,
  handleMe,
  handleRecords,
  handleRecordDelete
};
