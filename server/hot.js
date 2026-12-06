'use strict';

/**
 * 知乎热榜（开放平台 hot_list 接口）
 *
 * 官方文档：https://developer.zhihu.com/api/v1/content/hot_list
 * 鉴权：Authorization: Bearer <AccessSecret> + X-Request-Timestamp（秒级）
 *
 * 热榜额度只有 100 次/天，所以缓存 10 分钟；失败不抛异常，交给上层降级。
 */

const API_URL = 'https://developer.zhihu.com/api/v1/content/hot_list';
const ACCESS_SECRET = String(process.env.ZHIHU_ACCESS_SECRET || '').trim();

const CACHE_TTL = 10 * 60 * 1000;
const FETCH_TIMEOUT = 12000;

let cache = { at: 0, items: [] };

function available() {
  return Boolean(ACCESS_SECRET);
}

function toItem(item, index) {
  const title = String(item.Title || '').replace(/\s*-\s*知乎$/u, '').trim();
  const summary = String(item.Summary || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
  return {
    rank: index + 1,
    title,
    summary,
    url: String(item.Url || ''),
    thumb: String(item.ThumbnailUrl || '')
  };
}

async function hotList(limit = 20, force = false) {
  if (!ACCESS_SECRET) return { ok: false, error: 'no_secret' };

  if (!force && cache.items.length && Date.now() - cache.at < CACHE_TTL) {
    return { ok: true, cached: true, items: cache.items };
  }

  const ts = Math.floor(Date.now() / 1000);
  const limitNum = Math.max(1, Math.min(Number(limit) || 20, 30));
  const url = `${API_URL}?Limit=${limitNum}`;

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

    const items = ((json.Data && json.Data.Items) || [])
      .map(toItem)
      .filter((item) => item.title && item.url);

    if (!items.length) return { ok: false, error: 'empty_result' };

    cache = { at: Date.now(), items };
    return { ok: true, cached: false, items };
  } catch (err) {
    return { ok: false, error: 'network', message: err && err.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { available, hotList };
