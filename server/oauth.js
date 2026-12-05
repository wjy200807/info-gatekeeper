'use strict';

/**
 * 知乎 OAuth 客户端
 *
 * 两条链路：
 *   1. 登录 + 基础信息：只要 app_id / app_key，不需要 Access Secret
 *   2. 读用户数据（创作、关注）：额外需要开放平台 Access Secret，
 *      请求时同时带 Authorization(Access Secret) 和 X-OAuth-Token(用户 token)
 *
 * 未配置凭证时自动进入 mock 模式，保证本地与演示能跑通整条登录链路。
 * mock 只影响「换 token」和「读用户信息」，真实环境下走同一份代码路径。
 */

const OAUTH_AUTHORIZE = 'https://openapi.zhihu.com/authorize';
const OAUTH_TOKEN = 'https://openapi.zhihu.com/access_token';
const OAUTH_USER = 'https://openapi.zhihu.com/user';
const OPEN_API = 'https://developer.zhihu.com/api/v1';

const APP_ID = process.env.ZHIHU_OAUTH_APP_ID || '';
const APP_KEY = process.env.ZHIHU_OAUTH_APP_KEY || '';
const REDIRECT_URI = process.env.ZHIHU_OAUTH_REDIRECT_URI || '';
const ACCESS_SECRET = process.env.ZHIHU_ACCESS_SECRET || '';

// 显式 mock 开关：没配 app_id/key 时默认开，也可用环境变量强制开/关
const MOCK = process.env.ZHIHU_OAUTH_MOCK === '1'
  || process.env.ZHIHU_OAUTH_MOCK === 'true'
  || !(APP_ID && APP_KEY && REDIRECT_URI);

function configSummary() {
  return {
    mock: MOCK,
    // App ID 可以作为公开配置展示；Key 和 Secret 一律只回布尔值
    appIdConfigured: Boolean(APP_ID),
    appKeyConfigured: Boolean(APP_KEY),
    redirectUriConfigured: Boolean(REDIRECT_URI),
    redirectUri: REDIRECT_URI || '',
    accessSecretConfigured: Boolean(ACCESS_SECRET)
  };
}

function buildAuthorizeUrl(state) {
  if (MOCK) {
    // mock 模式下跳到本地回调，跳过真实授权页
    const u = new URL('/api/auth/callback', 'http://placeholder.local');
    u.searchParams.set('authorization_code', 'mock_code');
    u.searchParams.set('state', state);
    return u.pathname + u.search;
  }

  const u = new URL(OAUTH_AUTHORIZE);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('app_id', APP_ID);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  return u.toString();
}

async function exchangeCode(code) {
  if (MOCK) {
    return { access_token: 'mock_access_token', token_type: 'Bearer', expires_in: 3600 };
  }

  const body = new URLSearchParams({
    app_id: APP_ID,
    app_key: APP_KEY,
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT_URI,
    code
  });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const resp = await fetch(OAUTH_TOKEN, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const text = await resp.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error(`换 token 返回的不是 JSON（HTTP ${resp.status}）`);
    }
    if (!resp.ok || !data.access_token) {
      throw new Error(`换 token 失败（HTTP ${resp.status}）：${data.error || text.slice(0, 120)}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从原始 JSON 文本里无损取出 uid。
 *
 * uid 是 int64，可能超过 Number.MAX_SAFE_INTEGER。
 * 先 JSON.parse 再取会把末几位改掉，所以这里用正则从原文抓数字串。
 */
function extractUid(text) {
  const m = text.match(/"uid"\s*:\s*(?:"(\d+)"|(\d+))/);
  if (!m) return '';
  return m[1] || m[2] || '';
}

async function fetchUser(accessToken) {
  if (MOCK) {
    return { uid: '9999999999999999999', name: '看山（演示登录）', avatar: '', headline: '这是一次 mock 登录，用于验证链路' };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const resp = await fetch(OAUTH_USER, {
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`取用户信息失败（HTTP ${resp.status}）`);
    }

    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error('用户信息返回的不是 JSON');
    }

    // 知乎可能用 code 表达错误，20000 在历史实测里是成功
    if (data.code !== undefined && Number(data.code) !== 0 && Number(data.code) !== 20000) {
      throw new Error(`用户信息错误 code=${data.code}`);
    }

    const uid = extractUid(text);
    if (!uid) throw new Error('用户信息缺少 uid，拒绝建立会话');

    return {
      uid,
      name: data.fullname || '',
      avatar: data.avatar_path || '',
      headline: data.headline || ''
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 读授权用户数据。没有 Access Secret 时直接说明不可用，不静默降级 */
async function fetchUserData(path, accessToken, params) {
  if (!ACCESS_SECRET) {
    const e = new Error('未配置 ZHIHU_ACCESS_SECRET，无法读取知乎用户数据');
    e.code = 'NO_ACCESS_SECRET';
    throw e;
  }
  if (MOCK) {
    return mockUserData(path, params);
  }

  const u = new URL(OPEN_API + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const resp = await fetch(u, {
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${ACCESS_SECRET}`,
        'X-OAuth-Token': accessToken,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
      }
    });
    const text = await resp.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error(`请求 ${path} 返回的不是 JSON（HTTP ${resp.status}）`);
    }
    if (data.Code !== 0) {
      const e = new Error(`请求 ${path} 失败：Code=${data.Code} ${data.Message || ''}`);
      e.code = data.Code === 20001 ? 'AUTH_FAILED' : 'UPSTREAM_ERROR';
      throw e;
    }
    return data.Data || {};
  } finally {
    clearTimeout(timer);
  }
}

// ── mock 数据 ────────────────────────────────────────────
function mockUserData(path, params) {
  const offset = Number(params.Offset || 0);
  const limit = Number(params.Limit || 10);

  if (path === '/user/followees') {
    const all = Array.from({ length: 23 }, (_, i) => ({
      Fullname: `演示关注对象 ${i + 1}`,
      UrlToken: `demo-followee-${i + 1}`,
      Url: 'https://www.zhihu.com/people/demo',
      AvatarUrl: '',
      Headline: '这是一条 mock 数据，用于验证分页与渲染',
      Gender: 0,
      FollowerCount: 1000 + i * 137
    }));
    return {
      Items: all.slice(offset, offset + limit),
      Paging: { IsEnd: offset + limit >= all.length, NextOffset: String(offset + limit), Totals: all.length }
    };
  }

  const all = Array.from({ length: 31 }, (_, i) => ({
    ContentType: i % 3 === 0 ? 'answer' : i % 3 === 1 ? 'article' : 'pin',
    Url: 'https://www.zhihu.com/question/123456789',
    CreatedAt: Math.floor(Date.now() / 1000) - i * 86400,
    LikeCount: 120 - i * 2,
    CommentCount: 40 - i,
    FavoriteCount: 15,
    Title: `演示内容标题 ${i + 1}：这是一条 mock 记录`,
    Summary: '这条数据由本地 mock 生成，用来验证登录后的分页列表能正常工作。'
  }));
  return {
    Items: all.slice(offset, offset + limit),
    Paging: { IsEnd: offset + limit >= all.length, NextOffset: String(offset + limit), Totals: all.length }
  };
}

module.exports = {
  MOCK,
  configSummary,
  buildAuthorizeUrl,
  exchangeCode,
  fetchUser,
  fetchUserData,
  extractUid
};
