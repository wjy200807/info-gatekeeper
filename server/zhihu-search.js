'use strict';

/**
 * 知乎站内搜索（开放平台 zhihu_search 接口）
 *
 * 官方文档：https://developer.zhihu.com/api/v1/content/zhihu_search
 * 鉴权：Authorization: Bearer <AccessSecret> + X-Request-Timestamp（秒级）
 *
 * 这里只做三件事：带缓存地查一次、把结果整成「回答」的形状、失败时别抛异常。
 * 额度有限，所以同一个词 30 分钟内只请求一次。
 */

const API_URL = 'https://developer.zhihu.com/api/v1/content/zhihu_search';
const ACCESS_SECRET = String(process.env.ZHIHU_ACCESS_SECRET || '').trim();

const CACHE_TTL = 30 * 60 * 1000;
const MAX_QUERY = 40;
const FETCH_TIMEOUT = 12000;

const cache = new Map();

function available() {
  return Boolean(ACCESS_SECRET);
}

function normalizeQuery(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY);
}

function toAnswer(item) {
  const title = String(item.Title || '')
    .replace(/\s*-\s*知乎$/u, '')
    .trim();
  const excerpt = String(item.ContentText || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1600);
  return {
    title,
    author: String(item.AuthorName || ''),
    authorBadge: String(item.AuthorBadgeText || ''),
    votes: Number(item.VoteUpCount) || 0,
    url: String(item.Url || ''),
    excerpt,
    contentType: item.ContentType === 'Answer' ? '回答' : '文章'
  };
}

async function search(query, count = 12, force = false) {
  const q = normalizeQuery(query);
  if (!q) return { ok: false, error: 'empty_query' };
  if (!ACCESS_SECRET) return { ok: false, error: 'no_secret' };

  const hit = cache.get(q);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL) {
    return { ok: true, cached: true, answers: hit.answers };
  }

  const ts = Math.floor(Date.now() / 1000);
  const limit = Math.max(1, Math.min(Number(count) || 12, 20));
  const url = `${API_URL}?Query=${encodeURIComponent(q)}&Count=${limit}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${ACCESS_SECRET}`,
        'X-Request-Timestamp': String(ts),
        'Content-Type': 'application/json'
      },
      signal: controller.signal
    });

    if (!res.ok) return { ok: false, error: `http_${res.status}` };

    const json = await res.json();
    if (json.Code !== 0) {
      return { ok: false, error: `api_${json.Code}`, message: json.Message };
    }

    const items = (json.Data && json.Data.Items) || [];
    const answers = items.map(toAnswer).filter((a) => a.title && a.url && a.excerpt);
    if (!answers.length) return { ok: false, error: 'empty_result' };

    cache.set(q, { at: Date.now(), answers });
    return { ok: true, cached: false, answers };
  } catch (err) {
    return { ok: false, error: 'network', message: err && err.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { available, search, normalizeQuery };
