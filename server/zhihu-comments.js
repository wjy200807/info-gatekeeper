'use strict';

/**
 * 本人内容的评论（开放平台「本人创作能力」接口）
 *
 * GET /api/v1/user/content_comments
 * 鉴权：Authorization: Bearer <AccessSecret> + X-Request-Timestamp（秒级）
 *
 * 重要边界（官方限制，不是本项目偷懒）：
 *   这个接口只能读「属于 Access Secret 所属账号自己」的内容下面的评论。
 *   知乎开放平台没有提供「读任意一条回答的评论区」的接口，所以本工具的
 *   主路径是用户自己把评论区粘贴进来，这条 API 只是给「分析我自己回答下的
 *   评论区」用的额外通道。不要试图用它去读别人的内容，会被接口直接拒绝。
 *
 * 评论 ID 是大整数，全程按字符串处理，不转 Number。
 */

const API_URL = 'https://developer.zhihu.com/api/v1/user/content_comments';
const ACCESS_SECRET = String(process.env.ZHIHU_ACCESS_SECRET || '').trim();

const FETCH_TIMEOUT = 12000;
const CACHE_TTL = 5 * 60 * 1000;

const cache = new Map();

function available() {
  return Boolean(ACCESS_SECRET);
}

/** 只接受知乎内容链接，形状参照官方文档允许的几种 */
const URL_OK = [
  /^https:\/\/www\.zhihu\.com\/answer\/\d+/,
  /^https:\/\/www\.zhihu\.com\/question\/\d+\/answer\/\d+/,
  /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+/,
  /^https:\/\/www\.zhihu\.com\/pin\/\d+/,
  /^https:\/\/www\.zhihu\.com\/zvideo\/\d+/
];

function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // 去掉追踪参数，接口按内容链接匹配
  const clean = raw.split('#')[0].replace(/\?.*$/, '');
  return URL_OK.some((re) => re.test(clean)) ? clean : '';
}

/**
 * 拉一页评论。
 * 失败不抛异常，统一回 { ok:false, error }，由上层决定怎么跟用户说。
 */
async function fetchComments(contentUrl, limit = 50) {
  const url = normalizeUrl(contentUrl);
  if (!url) return { ok: false, error: 'bad_url' };
  if (!ACCESS_SECRET) return { ok: false, error: 'no_secret' };

  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    return { ok: true, cached: true, items: hit.items, isEnd: hit.isEnd };
  }

  const lim = Math.max(1, Math.min(Number(limit) || 50, 50));
  const target =
    `${API_URL}?ContentUrl=${encodeURIComponent(url)}` +
    `&Offset=0&Limit=${lim}&Order=score`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

  try {
    const res = await fetch(target, {
      headers: {
        Authorization: `Bearer ${ACCESS_SECRET}`,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
      },
      signal: controller.signal
    });

    const text = await res.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch (_) {
      return { ok: false, error: 'bad_json' };
    }

    if (json.Code !== 0) {
      // 10001 内容不可用或不是本人；20001 授权拒绝；30001/30002 额度
      const map = {
        10001: 'not_mine',
        20001: 'denied',
        30001: 'rate_limited',
        30002: 'quota_used',
        30003: 'risk_rejected'
      };
      return { ok: false, error: map[json.Code] || `api_${json.Code}`, message: json.Message };
    }

    const items = (json.Data && json.Data.Items) || [];
    const isEnd = Boolean(json.Data && json.Data.Paging && json.Data.Paging.IsEnd);
    cache.set(url, { at: Date.now(), items, isEnd });
    return { ok: true, cached: false, items, isEnd };
  } catch (err) {
    return { ok: false, error: 'network', message: err && err.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { available, normalizeUrl, fetchComments };
