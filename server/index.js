'use strict';

/**
 * 信息守门员 · 最小服务端
 *
 * 只做一件事：接收文本，在服务端调用模型，返回处理后的结果。
 * 前端永远不接触模型 Key，也不能修改提示词、模型和接口地址。
 *
 * 零第三方依赖，只用 Node 内置模块。需要 Node 18+（自带 fetch）。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const {
  SYSTEM_PROMPT,
  buildUserPrompt,
  normalize,
  extractJson
} = require('./prompt');
const { publicList } = require('./samples');
const { fallbackResult, GENERIC } = require('./mock');
const zhihuSources = require('./zhihu-sources');
const zhihuSearch = require('./zhihu-search');
const auth = require('./auth');
const oauth = require('./oauth');
const views = require('./views');
const draft = require('./draft');
const hot = require('./hot');
const quiz = require('./quiz');
const ask = require('./ask');
const comments = require('./comments');
const zhihuComments = require('./zhihu-comments');

// ── 读取 .env（仅本地开发；部署后环境变量由平台注入）──────
(function loadEnv() {
  // 生产环境不读 .env：CloudBase 等平台通过环境变量注入，
  // 同时避免误把本地 .env 打进镜像后被加载。
  if (process.env.NODE_ENV === 'production') return;

  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    let val = m[2].replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) process.env[key] = val;
  }
})();

const PORT = Number(process.env.PORT) || 3000;
// 部署到云平台（容器）时必须监听 0.0.0.0，否则平台健康检查连不进来。
// 本地运行时用 127.0.0.1 即可，但 0.0.0.0 在本地同样可用，统一用后者更省心。
const HOST = process.env.HOST || '0.0.0.0';
const MAX_INPUT_CHARS = Number(process.env.MAX_INPUT_CHARS) || 3000;
const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN) || 5;
const DAILY_TOTAL_LIMIT = Number(process.env.DAILY_TOTAL_LIMIT) || 500;

const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
// 当前模型名为 deepseek-flash（对应 DeepSeek-V4.1-Flash）。
// 旧名 deepseek-chat / deepseek-reasoner 已于 2026-07-24 停用，调用会直接报模型不存在。
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// ── 保护：按 IP 限频 + 全站每日总量熔断 ───────────────────
const ipHits = new Map();
let dailyCount = 0;
let dailyStamp = new Date().toDateString();

function overIpLimit(ip) {
  const now = Date.now();
  const arr = (ipHits.get(ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= RATE_LIMIT_PER_MIN) {
    ipHits.set(ip, arr);
    return true;
  }
  arr.push(now);
  ipHits.set(ip, arr);
  return false;
}

function overDailyLimit() {
  const today = new Date().toDateString();
  if (today !== dailyStamp) {
    dailyStamp = today;
    dailyCount = 0;
  }
  return dailyCount >= DAILY_TOTAL_LIMIT;
}

// ── 工具 ──────────────────────────────────────────────────
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(req, res) {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!target.startsWith(PUBLIC_DIR) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
}

function readBody(req, limitBytes = 200_000) {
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

// ── 调用模型 ──────────────────────────────────────────────
async function callModelRaw(systemPrompt, userPrompt) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45_000);
  try {
    const resp = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        // V4 系列默认开启思考模式，而思考模式下 temperature 不生效，
        // 且会先输出一段推理内容（在 reasoning_content 字段），拖慢响应。
        // 本产品只需要一次稳定的结构化判定，不需要多步推理，因此显式关闭。
        thinking: { type: 'disabled' },
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });
    if (!resp.ok) throw new Error(`upstream ${resp.status}`);
    const data = await resp.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    const parsed = extractJson(content);
    if (!parsed) throw new Error('unparsable');
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

async function callModel(text) {
  const parsed = await callModelRaw(SYSTEM_PROMPT, buildUserPrompt(text));
  return normalize(parsed);
}

// ── /api/analyze ──────────────────────────────────────────
async function handleAnalyze(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';

  if (overDailyLimit()) {
    return sendJson(res, 429, { ok: false, message: '今日体验名额已用完，明天再来看看。' });
  }
  if (overIpLimit(ip)) {
    return sendJson(res, 429, { ok: false, message: '慢一点，稍等一会儿再试。' });
  }

  let text = '';
  let sampleId = '';
  try {
    const raw = await readBody(req);
    const body = JSON.parse(raw || '{}');
    text = (body.text || '').toString();
    // sampleId 只接受已登记的固定样本标识，其余一律视为用户自行输入
    sampleId = typeof body.sampleId === 'string' ? body.sampleId : '';
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }

  text = text.trim();
  if (!text) {
    return sendJson(res, 400, { ok: false, message: '先贴一段文字再点分析。' });
  }
  if (text.length > MAX_INPUT_CHARS) {
    return sendJson(res, 400, {
      ok: false,
      message: `一次最多分析 ${MAX_INPUT_CHARS} 字，当前 ${text.length} 字。`
    });
  }

  // 固定样本用预存对照；用户自己贴的内容，用模型给出的关键词去知乎真搜一次
  let related = zhihuSources.forSample(sampleId);

  // 未配置 Key：走预置结果，保证本地与演示链路完整
  if (!API_KEY) {
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'no_key',
      result: fallbackResult(text),
      related
    });
  }

  dailyCount += 1;
  try {
    const result = await callModel(text);
    if (!related.length && result.searchKeyword) {
      try {
        const found = await zhihuSearch.search(result.searchKeyword, 3);
        if (found && found.ok && Array.isArray(found.answers) && found.answers.length) {
          related = found.answers.slice(0, 3).map((a) => ({
            title: a.title,
            type: a.contentType || '回答',
            author: a.author,
            authorBadge: a.authorBadge,
            votes: a.votes,
            url: a.url,
            excerpt: a.excerpt
          }));
        }
      } catch (_) {
        // 检索失败不影响主结果
      }
    }
    return sendJson(res, 200, { ok: true, fallback: false, result, related });
  } catch (err) {
    // 不透传第三方错误详情，只在服务端留一行简短记录，不记用户正文
    console.error('[analyze] failed:', err && err.message);
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'upstream_error',
      result: fallbackResult(text),
      related
    });
  }
}

// ── /api/hot：热搜守门 · 星空 ────────────────────────────
async function handleHot(req, res) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let force = false;
  try {
    const parsed = new URL(req.url, 'http://localhost');
    force = parsed.searchParams.get('refresh') === '1';
  } catch (_) {
    force = false;
  }

  const result = await hot.hotList(20, force);
  if (!result.ok) {
    const message = result.error === 'no_secret'
      ? '知乎热榜的访问凭证还没配置，先看看下面的示例。'
      : '热榜这会儿没拿到，稍后再点一次。';
    return sendJson(res, 200, { ok: false, message, items: [] });
  }

  return sendJson(res, 200, { ok: true, cached: result.cached, items: result.items });
}

// ── /api/hot/related：点开一颗星，看这个话题下面谁在说 ────
async function handleAsk(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let body = {};
  try {
    body = JSON.parse((await readBody(req)) || '{}') || {};
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }
  const raw = String((body && body.text) || '').trim();
  if (!raw) return sendJson(res, 400, { ok: false, message: '先写一句你想问的话。' });
  if (raw.length < ask.MIN_INPUT) return sendJson(res, 400, { ok: false, message: '太短了，再多写几个字。' });
  if (raw.length > ask.MAX_INPUT) return sendJson(res, 400, { ok: false, message: `一次最多 ${ask.MAX_INPUT} 字，先写核心的那句。` });
  if (!API_KEY) return sendJson(res, 503, { ok: false, error: 'no_key', message: '模型还没配置，暂时擦不亮。' });

  try {
    const out = await callModelRaw(ask.SYSTEM_PROMPT, ask.buildUserPrompt(raw));
    const data = ask.normalize(out);
    if (!data) return sendJson(res, 200, { ok: false, message: '这次没改写出来，再试一次。' });
    return sendJson(res, 200, { ok: true, data });
  } catch (err) {
    const message = err && err.message === 'aborted' ? '模型这次超时了，再试一次。' : '模型这次没返回，再试一次。';
    return sendJson(res, 200, { ok: false, message });
  }
}

async function handleQuiz(req, res) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let topic = '';
  try {
    const parsed = new URL(req.url, 'http://localhost');
    topic = String(parsed.searchParams.get('topic') || '').trim().slice(0, 60);
  } catch (_) {
    topic = '';
  }

  if (!topic) return sendJson(res, 400, { ok: false, message: '缺少话题。' });
  if (!API_KEY) return sendJson(res, 503, { ok: false, error: 'no_key', message: '模型还没配置，出不了题。' });

  const found = await zhihuSearch.search(topic, 10);
  if (!found.ok || !Array.isArray(found.answers) || found.answers.length < 3) {
    const message = found.error === 'no_secret'
      ? '知乎搜索凭证还没配，暂时出不了题。'
      : '这个话题下没捞到足够的回答，换一个试试。';
    return sendJson(res, 200, { ok: false, message });
  }

  try {
    const raw = await callModelRaw(quiz.SYSTEM_PROMPT, quiz.buildUserPrompt(topic, found.answers));
    const data = quiz.normalize(raw, found.answers.length);
    if (!data) return sendJson(res, 200, { ok: false, message: '这次的题没出好，再试一次。' });

    const questions = data.questions.map((q) => {
      const src = found.answers[q.sourceIndex] || found.answers[0] || {};
      return {
        stem: q.stem,
        options: q.options,
        answer: q.answer,
        why: q.why,
        source: {
          title: src.title || '',
          author: src.author || '',
          url: src.url || ''
        }
      };
    });

    return sendJson(res, 200, {
      ok: true,
      topic,
      questions,
      total: found.answers.length,
      cached: !!found.cached
    });
  } catch (err) {
    return sendJson(res, 200, { ok: false, message: '出题的时候卡住了，再试一次。' });
  }
}
async function handleHotRelated(req, res) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let title = '';
  let force = false;
  try {
    const parsed = new URL(req.url, 'http://localhost');
    title = String(parsed.searchParams.get('title') || '').trim();
    force = parsed.searchParams.get('refresh') === '1';
  } catch (_) {
    title = '';
  }

  if (!title) {
    return sendJson(res, 400, { ok: false, message: '缺少热搜标题。' });
  }

  const result = await zhihuSearch.search(title, 12, force);
  if (!result.ok) {
    const message = result.error === 'no_secret'
      ? '知乎搜索的访问凭证还没配置。'
      : '这个话题下面的回答这会儿没拿到。';
    return sendJson(res, 200, { ok: false, message, answers: [] });
  }

  return sendJson(res, 200, { ok: true, cached: result.cached, answers: result.answers });
}

// ── /api/views：同一件事，谁在怎么说 ──────────────────────
async function handleViews(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let body = {};
  try {
    const raw = await readBody(req);
    body = JSON.parse(raw || '{}') || {};
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }

  const topicId = String(body.topicId || '').trim();
  const customQuery = String(body.query || '').trim();

  if (!topicId && !customQuery) {
    return sendJson(res, 400, { ok: false, message: '请选一个话题，或者输入关键词。' });
  }

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';

  if (overDailyLimit()) {
    return sendJson(res, 429, { ok: false, message: '今日体验名额已用完，明天再来看看。' });
  }
  if (overIpLimit(ip)) {
    return sendJson(res, 429, { ok: false, message: '慢一点，稍等一会儿再试。' });
  }

  let answers = null;
  let topic = null;
  let fromSearch = false;

  if (topicId) {
    answers = zhihuSources.answersFor(topicId);
    topic = zhihuSources.TOPICS[topicId];
    if (!answers || !answers.length || !topic) {
      return sendJson(res, 404, { ok: false, message: '这个话题还没有可对照的回答。' });
    }
  } else {
    const keyword = zhihuSearch.normalizeQuery(customQuery);
    if (keyword.length < 2) {
      return sendJson(res, 400, { ok: false, message: '关键词太短了，换个具体点的说法。' });
    }
    const found = await zhihuSearch.search(keyword, 6);
    if (!found.ok) {
      const hints = {
        no_secret: '这个版本还没接上知乎搜索，先试试上面几个话题。',
        empty_result: '这个词没搜到合适的回答，换个说法再试。',
        empty_query: '换个具体点的关键词试试。',
        network: '搜索超时了，稍后再试一次。'
      };
      return sendJson(res, 200, {
        ok: true,
        fallback: true,
        fallbackReason: found.error,
        topic: { label: keyword, question: keyword },
        catalog: zhihuSources.topics(),
        sources: [],
        data: null,
        message: hints[found.error] || '这次没搜到可对照的回答，换个词试试。'
      });
    }
    answers = found.answers;
    topic = { label: keyword, question: keyword };
    fromSearch = true;
  }

  const catalog = zhihuSources.topics();
  const sources = answers.map((a) => ({
    title: a.title,
    author: a.author,
    authorBadge: a.authorBadge || '',
    votes: a.votes || 0,
    url: a.url || ''
  }));

  if (!API_KEY) {
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'no_key',
      search: fromSearch,
      topic,
      catalog,
      sources,
      data: null
    });
  }

  dailyCount += 1;
  try {
    const raw = await callModelRaw(
      views.SYSTEM_PROMPT,
      views.buildUserPrompt(topic.question, answers)
    );
    const data = views.normalize(raw, answers);
    if (!data) throw new Error('empty');
    return sendJson(res, 200, {
      ok: true,
      fallback: false,
      search: fromSearch,
      topic,
      catalog,
      sources,
      data
    });
  } catch (err) {
    console.error('[views] failed:', err && err.message);
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'upstream_error',
      search: fromSearch,
      topic,
      catalog,
      sources,
      data: null,
      message: '这一次没整理出来，稍后再试。'
    });
  }
}

// ── /api/draft-check：发帖前体检 ──────────────────────────
async function handleDraft(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let body = {};
  try {
    const raw = await readBody(req);
    body = JSON.parse(raw || '{}') || {};
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }

  const text = String(body.text || '').trim();

  if (text.length < 20) {
    return sendJson(res, 400, { ok: false, message: '太短了，把整段稿子贴进来再体检。' });
  }
  if (text.length > draft.MAX_INPUT) {
    return sendJson(res, 400, {
      ok: false,
      message: `太长了，先贴 ${draft.MAX_INPUT} 字以内的主体部分。`
    });
  }

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';

  if (overDailyLimit()) {
    return sendJson(res, 429, { ok: false, message: '今日体验名额已用完，明天再来看看。' });
  }
  if (overIpLimit(ip)) {
    return sendJson(res, 429, { ok: false, message: '慢一点，稍等一会儿再试。' });
  }

  if (!API_KEY) {
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'no_key',
      chars: text.length,
      data: null
    });
  }

  dailyCount += 1;
  try {
    const raw = await callModelRaw(draft.SYSTEM_PROMPT, draft.buildUserPrompt(text));
    const data = draft.normalize(raw);
    return sendJson(res, 200, { ok: true, fallback: false, chars: text.length, data });
  } catch (err) {
    const message = String((err && err.message) || '');
    console.error('[draft] failed:', message);
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'upstream_error',
      chars: text.length,
      data: null,
      message: message.indexOf('429') >= 0 ? '模型那边排队了，过一会儿再试。' : '这一次没体检出来，稍后再试。'
    });
  }
}

// ── 评论区侦查 ──────────────────────────────────────────
//
// 两种输入：
//   1. text —— 用户把评论区粘贴进来（主路径，任何回答都能用）
//   2. url  —— 自己内容的链接，走开放平台「本人内容评论」接口
//
// 开放平台没有「读任意一条回答评论区」的接口，所以 2 只对本人内容有效，
// 这一点在页面上如实写明，不含糊过去。
async function handleComments(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: '请求方式不支持' });
  }

  let body = {};
  try {
    body = JSON.parse((await readBody(req)) || '{}') || {};
  } catch (_) {
    return sendJson(res, 400, { ok: false, message: '请求格式不正确' });
  }

  const text = String(body.text || '').trim();
  const contentUrl = String(body.url || '').trim();
  const question = String(body.question || '').trim().slice(0, 80);

  let list = [];
  let source = 'paste';

  if (contentUrl) {
    const url = zhihuComments.normalizeUrl(contentUrl);
    if (!url) {
      return sendJson(res, 400, {
        ok: false,
        message: '这个链接认不出来。需要知乎的回答、文章、想法或视频链接。'
      });
    }
    const got = await zhihuComments.fetchComments(url, 50);
    if (!got.ok) {
      const hints = {
        no_secret: '这个版本还没接上开放平台，先用粘贴的方式试试。',
        not_mine: '开放平台只允许读你自己内容下面的评论。别人的回答请直接把评论区粘贴进来。',
        denied: '这个接口还没开通权限，先用粘贴的方式试试。',
        rate_limited: '请求太频繁了，稍等一会儿再试。',
        quota_used: '今天这个接口的额度用完了，先用粘贴的方式试试。',
        risk_rejected: '这次请求被风控拦了，稍后再试。',
        bad_json: '开放平台返回的内容读不出来，稍后再试。',
        network: '连开放平台超时了，稍后再试一次。'
      };
      return sendJson(res, 200, {
        ok: true,
        fallback: true,
        fallbackReason: got.error,
        source: 'api',
        count: 0,
        data: null,
        message: hints[got.error] || '这次没取到评论，换粘贴的方式试试。'
      });
    }
    list = comments.fromApiItems(got.items);
    source = 'api';
    if (!list.length) {
      return sendJson(res, 200, {
        ok: true,
        fallback: true,
        fallbackReason: 'empty_comments',
        source,
        count: 0,
        data: null,
        message: '这条内容下面还没有评论可以分析。'
      });
    }
  } else {
    if (text.length > comments.MAX_TOTAL) {
      return sendJson(res, 400, {
        ok: false,
        message: `一次最多贴 ${comments.MAX_TOTAL} 字，先贴评论区的主体部分。`
      });
    }
    list = comments.parsePasted(text);
    if (list.length < 3) {
      return sendJson(res, 400, {
        ok: false,
        message: '至少要 3 条评论才看得出门道，一行一条贴进来。'
      });
    }
  }

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';

  if (overDailyLimit()) {
    return sendJson(res, 429, { ok: false, message: '今日体验名额已用完，明天再来看看。' });
  }
  if (overIpLimit(ip)) {
    return sendJson(res, 429, { ok: false, message: '慢一点，稍等一会儿再试。' });
  }

  // 没有模型 Key 也不是全废：重复检测是本地算的，规则引擎还能给个粗分类
  if (!API_KEY) {
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'no_key',
      source,
      count: list.length,
      data: comments.ruleBased(list)
    });
  }

  dailyCount += 1;
  try {
    const raw = await callModelRaw(
      comments.SYSTEM_PROMPT,
      comments.buildUserPrompt(list, question)
    );
    const data = comments.normalize(raw, list);
    return sendJson(res, 200, { ok: true, fallback: false, source, count: list.length, data });
  } catch (err) {
    const message = String((err && err.message) || '');
    console.error('[comments] failed:', message);
    // 模型挂了也把本地算出来的重复簇交出去，不要让用户白等
    return sendJson(res, 200, {
      ok: true,
      fallback: true,
      fallbackReason: 'upstream_error',
      source,
      count: list.length,
      data: comments.ruleBased(list),
      message: message.indexOf('429') >= 0 ? '模型那边排队了，这次只给出重复检测结果。' : '模型这次没返回，先给出本地重复检测结果。'
    });
  }
}

// ── 登录路由分发：统一捕获异常，避免未处理的 Promise 崩掉进程 ──
function runAuth(req, res, url) {
  const parsed = new URL(req.url || '/', 'http://placeholder.local');
  let p;
  try {
    if (url === '/api/auth/login') p = auth.handleLogin(req, res, parsed);
    else if (url === '/api/auth/callback') p = auth.handleCallback(req, res, parsed);
    else if (url === '/api/auth/logout') p = auth.handleLogout(req, res, parsed);
    else if (url === '/api/auth/me') p = auth.handleMe(req, res, parsed);
    else if (url === '/api/records') p = auth.handleRecords(req, res, parsed);
    else if (url === '/api/records/delete') p = auth.handleRecordDelete(req, res, parsed);
    else return sendJson(res, 404, { ok: false, message: '接口不存在' });
  } catch (err) {
    console.error('[auth] sync error:', err && err.message);
    if (!res.headersSent) sendJson(res, 500, { ok: false, message: '服务器内部错误' });
    return undefined;
  }

  if (p && typeof p.catch === 'function') {
    p.catch((err) => {
      console.error('[auth] async error:', err && err.message);
      if (!res.headersSent) sendJson(res, 500, { ok: false, message: '服务器内部错误' });
    });
  }
  return undefined;
}

// ── 启动 ──────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const url = (req.url || '').split('?')[0];

  // 白名单来源允许跨域：浏览器扩展在知乎页面里会直接调这里
  const origin = String(req.headers.origin || '');
  const originAllowed =
    /^https:\/\/(?:[a-z0-9-]+\.)?zhihu\.com$/i.test(origin) ||
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin);
  if (originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url === '/api/analyze') return handleAnalyze(req, res);
  if (url === '/api/views') return handleViews(req, res);
  if (url === '/api/draft-check') return handleDraft(req, res);
  if (url === '/api/comments') return handleComments(req, res);
  if (url === '/api/hot') return handleHot(req, res);
  if (url === '/api/quiz') return handleQuiz(req, res);
  if (url === '/api/ask') return handleAsk(req, res);
  if (url.startsWith('/api/hot/related')) return handleHotRelated(req, res);
  if (url === '/api/views/topics') {
    return sendJson(res, 200, { ok: true, topics: zhihuSources.topics() });
  }
  if (url === '/api/samples') return sendJson(res, 200, { ok: true, samples: publicList() });
  if (url === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      keyConfigured: Boolean(API_KEY),
      model: MODEL,
      oauth: oauth.configSummary(),
      sessions: require('./session').count()
    });
  }

  // ── 登录相关：仅在原路由之后追加，不影响已有接口 ──────────
  if (url === '/api/auth/config') {
    return sendJson(res, 200, { ok: true, ...oauth.configSummary() });
  }
  if (url.startsWith('/api/auth/') || url === '/api/records' || url === '/api/records/delete') {
    return runAuth(req, res, url);
  }

  return serveStatic(req, res);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。`);
    console.error(`换一个端口再试，例如：  PORT=<换一个四位数端口> node server/index.js`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log(`信息守门员已启动：http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(API_KEY ? '模型 Key：已配置' : '模型 Key：未配置（将返回预置样例结果）');
});
