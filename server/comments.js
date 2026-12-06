'use strict';

/**
 * 「评论区侦查」的解析、重复检测与提示词
 *
 * 五件工具的分工：
 * - 安检门：别人的一段内容值不值得信
 * - 同一件事：一个话题下几种说法摊开对照
 * - 发帖前体检：自己的稿子发出去会不会挨骂
 * - 热搜星空：今晚大家在看什么
 * - 这个：一条回答底下的评论区，谁在讨论、谁在吵、谁在复读
 *
 * 设计原则：
 * 1. 「复读/刷量」靠本地算法算，不靠模型猜。相似度是可以摆出来的硬证据，
 *    模型说「我觉得像水军」没有说服力，算出来「这 3 条相似度 0.87」才有。
 * 2. 模型只做它擅长的语义判断：这条是在讲道理还是在骂人。
 * 3. 没有模型 Key 时，本地规则仍然能给出重复簇和粗分类，如实标注降级。
 * 4. 不给任何人贴「水军」的结论。只说「这几条高度重复」，是不是水军由用户自己看。
 */

const MAX_COMMENTS = 80;        // 一次最多分析多少条
const MAX_ONE = 300;            // 单条评论截断长度
const MAX_TOTAL = 12000;        // 整体输入上限
const DUP_THRESHOLD = 0.62;     // 判定「高度相似」的 trigram Jaccard 阈值

const KINDS = ['discuss', 'fight', 'spam', 'chat'];

const KIND_LABEL = {
  discuss: '在讨论',
  fight: '在吵架',
  spam: '复读/刷量',
  chat: '闲聊'
};

// ── 解析粘贴进来的评论区 ────────────────────────────────

/**
 * 把粘贴的一大段文本拆成评论条目。
 *
 * 兼容几种常见的复制结果：
 *   张三：说了点什么
 *   张三 说了点什么
 *   李四\n说了点什么
 *   - 王五: 说了点什么
 * 拆不出作者就只留内容，不硬猜。
 */
function parsePasted(text) {
  const raw = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .slice(0, MAX_TOTAL);

  // 知乎复制出来的评论区是一行一样：作者名 / 内容 / 时间地点 / 「回复」 / 点赞数。
  // 这些行单独看都像「评论」，混进来就会把整页噪声当成发言——先认出来再跳过。
  const META_PATTERNS = [
    /^(赞同|回复|举报|展开|收起|分享|更多|点赞|踩|查看全部|作者|编辑|删除)\s*\d*$/,
    /^\d+\s*条回复$/,
    /^\d+\s*(人赞同|人赞|赞同|赞)$/,
    /^\d{1,5}$/,                                   // 纯点赞数
    /^\d{1,2}-\d{1,2}(\s*·\s*\S+)?$/,             // 11-13 · 四川
    /^\d{4}-\d{2}-\d{2}(\s*·\s*\S+)?$/,
    /^(刚刚|\d+\s*分钟前|\d+\s*小时前|昨天|前天)(\s*·\s*\S+)?$/,
    /^\d{1,2}月\d{1,2}日(\s*·\s*\S+)?$/,
    /^发布于\s*\S+$/,
    /^(IP\s*属地|来自)\s*[:：]?\s*\S+$/i
  ];

  const isMeta = (line) => META_PATTERNS.some((re) => re.test(line));

  // 短、无标点句的行，大概率是作者昵称，不是评论正文
  const looksLikeAuthor = (line) =>
    line.length <= 14 && !/[。！？，、；：,.!?;:]/.test(line) && !/^\d/.test(line);

  const out = [];
  let pendingAuthor = '';

  for (const rawLine of raw.split('\n')) {
    const line0 = rawLine.trim();
    if (!line0) continue;
    if (isMeta(line0)) continue;

    const line = line0.replace(/^(?:[-•·*]\s*|\d{1,3}[.、)]\s*)/, '').trim();
    if (!line) continue;
    if (isMeta(line)) continue;

    // 「昵称：内容」能一次拆开就直接用
    const m = line.match(/^([^：:]{1,20})[：:]\s*(.+)$/);
    if (m && !/^https?$/i.test(m[1])) {
      out.push({
        author: m[1].trim(),
        content: m[2].trim().slice(0, MAX_ONE),
        likes: null,
        createdAt: null
      });
      pendingAuthor = '';
      if (out.length >= MAX_COMMENTS) break;
      continue;
    }

    if (looksLikeAuthor(line)) {
      pendingAuthor = line;
      continue;
    }

    out.push({
      author: pendingAuthor,
      content: line.slice(0, MAX_ONE),
      likes: null,
      createdAt: null
    });
    pendingAuthor = '';
    if (out.length >= MAX_COMMENTS) break;
  }
  return out;
}

/** 把开放平台「本人内容评论」接口的返回整成同一个形状 */
function fromApiItems(items) {
  const out = [];
  const push = (c, isChild) => {
    if (!c || typeof c !== 'object') return;
    const content = String(c.Content || '').replace(/\s+/g, ' ').trim();
    if (!content) return;
    out.push({
      // ID 是大整数，全程按字符串处理，不要转 Number
      id: c.ID !== undefined && c.ID !== null ? String(c.ID) : '',
      author: String(c.AuthorToken || ''),
      content: content.slice(0, MAX_ONE),
      likes: Number.isFinite(Number(c.LikeCount)) ? Number(c.LikeCount) : null,
      createdAt: Number.isFinite(Number(c.CreatedAt)) ? Number(c.CreatedAt) : null,
      isReply: Boolean(isChild)
    });
  };

  for (const it of Array.isArray(items) ? items : []) {
    push(it && it.Comment, false);
    for (const ch of (it && Array.isArray(it.Children) ? it.Children : [])) {
      push(ch && ch.Comment ? ch.Comment : ch, true);
    }
    if (out.length >= MAX_COMMENTS) break;
  }
  return out.slice(0, MAX_COMMENTS);
}

// ── 本地重复检测 ────────────────────────────────────────

/** 规范化：抹掉标点、空白、表情、大小写与全角差异，只留下「意思的骨架」 */
function skeleton(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：“”‘’（）《》【】…—~,.!?;:'"()<>\[\]\-_+=*#@^&$%|\\/`]/g, '')
    .replace(/[0-9]+/g, '0');
}

function trigrams(s) {
  const t = skeleton(s);
  const set = new Set();
  if (t.length <= 3) {
    if (t) set.add(t);
    return set;
  }
  for (let i = 0; i + 3 <= t.length; i += 1) set.add(t.slice(i, i + 3));
  return set;
}

/** 相似度给用户看的写法：0.87 → 「87%」。直接写 0.87 或 1 都不好读 */
function simText(sim) {
  return `${Math.round(Number(sim) * 100)}%`;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/**
 * 找出高度相似的评论簇。
 *
 * 用并查集把两两相似的条目并到一起，簇大小 ≥ 2 才算。
 * 返回的 similarity 是簇内最高的那一对，方便页面直接展示证据。
 */
function findClusters(list) {
  const n = list.length;
  const grams = list.map((c) => trigrams(c.content));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const best = new Map(); // root -> 最高相似度
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      // 太短的评论（「同意」「+1」）不参与相似判定，否则全是误报
      if (skeleton(list[i].content).length < 6 || skeleton(list[j].content).length < 6) continue;
      const sim = jaccard(grams[i], grams[j]);
      if (sim >= DUP_THRESHOLD) {
        union(i, j);
        const r = find(i);
        best.set(r, Math.max(best.get(r) || 0, sim));
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  }

  const clusters = [];
  for (const [root, idxs] of groups) {
    if (idxs.length < 2) continue;
    clusters.push({
      idxs,
      size: idxs.length,
      similarity: Number((best.get(root) || DUP_THRESHOLD).toFixed(2)),
      sample: list[idxs[0]].content.slice(0, 120),
      authors: Array.from(new Set(idxs.map((i) => list[i].author).filter(Boolean))).slice(0, 6)
    });
  }
  clusters.sort((a, b) => b.size - a.size || b.similarity - a.similarity);
  return clusters;
}

// ── 提示词 ──────────────────────────────────────────────

const SYSTEM_PROMPT = `你是「评论区侦查」的分析员。
用户会给你一条知乎回答下面的评论区，每条评论前面有编号。请判断每条评论在做什么。

kind 只能用这四种：
- discuss：真的在讨论。提出了论据、补充了事实、给了反例、提了一个值得答的问题、或者指出了原文的具体问题。
- fight：在吵架。人身攻击、贴立场标签、嘲讽、情绪宣泄、阴阳怪气，不提供任何新信息。
- spam：像刷量的。模板化的吹捧或抹黑、与话题无关的推广、整段复读、空洞的「说得太好了」配合明显的引导。
- chat：闲聊。单纯表态「同意」「哈哈」、表情、问候，无信息量但也无恶意。

判断要求：
- 看内容本身，不要凭作者名字猜。
- 有观点分歧但讲理的，算 discuss，不要因为「态度冲」就判 fight。区别在于有没有提供理由。
- 只有在某条确实空洞且带明显引导痕迹时才用 spam。不确定就用 chat，不要为了凑数判 spam。
- why 要具体，引用这条评论里的话或指出它的问题，不超过 40 字。

另外给出：
- verdict：这个评论区整体是什么状态，一句话，不超过 20 字。例如「吵架为主，少数人在讲理」。
- focus：评论区真正在争的那一点是什么，一句话，不超过 40 字。没有明确争点就写空字符串。
- worthReading：最值得看的评论编号，最多 3 个，按价值排序。没有就给空数组。
- skippable：最可以直接跳过的评论编号，最多 3 个。没有就给空数组。

只输出 JSON，不要任何额外说明、不要 markdown 代码块。格式：
{
  "items": [ { "idx": 0, "kind": "discuss", "why": "为什么这么判" } ],
  "verdict": "整体状态一句话",
  "focus": "真正在争什么",
  "worthReading": [0, 3],
  "skippable": [5]
}`;

function buildUserPrompt(list, question) {
  const head = question
    ? `这是知乎上「${String(question).slice(0, 80)}」这条内容下面的评论区：\n\n`
    : '这是一条知乎回答下面的评论区：\n\n';
  const body = list
    .map((c, i) => {
      const who = c.author ? `[${c.author}] ` : '';
      const like = Number.isFinite(c.likes) && c.likes > 0 ? `（${c.likes} 赞）` : '';
      return `${i}. ${who}${c.content}${like}`;
    })
    .join('\n');
  return `${head}${body}\n\n请逐条判断。`;
}

// ── 结果归一化 ──────────────────────────────────────────

function pickString(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function pickIdxList(v, total, max) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of v) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n >= total || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 把模型返回整理成页面能直接用的结构。
 *
 * 模型漏判的条目一律落到 chat，不臆造；本地算出来的重复簇覆盖模型判断：
 * 相似度是实测的，比模型的语义猜测更可信。
 */
function normalize(raw, list) {
  const total = list.length;
  const byIdx = new Map();

  for (const it of Array.isArray(raw && raw.items) ? raw.items : []) {
    if (!it || typeof it !== 'object') continue;
    const idx = Number(it.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= total || byIdx.has(idx)) continue;
    const kind = KINDS.indexOf(it.kind) >= 0 ? it.kind : 'chat';
    byIdx.set(idx, { idx, kind, why: pickString(it.why, 80) });
  }

  const clusters = findClusters(list);
  const inCluster = new Map();
  clusters.forEach((cl, ci) => {
    for (const i of cl.idxs) inCluster.set(i, ci);
  });

  const items = list.map((c, i) => {
    const judged = byIdx.get(i) || { idx: i, kind: 'chat', why: '' };
    const ci = inCluster.has(i) ? inCluster.get(i) : null;
    // 本地检出重复的，直接按 spam 呈现，并给出可核对的理由
    if (ci !== null) {
      return {
        idx: i,
        author: c.author,
        content: c.content,
        likes: c.likes,
        kind: 'spam',
        why: `与另外 ${clusters[ci].size - 1} 条高度重复（相似度 ${simText(clusters[ci].similarity)}）`,
        cluster: ci,
        modelKind: judged.kind
      };
    }
    return {
      idx: i,
      author: c.author,
      content: c.content,
      likes: c.likes,
      kind: judged.kind,
      why: judged.why,
      cluster: null,
      modelKind: judged.kind
    };
  });

  const counts = { discuss: 0, fight: 0, spam: 0, chat: 0 };
  for (const it of items) counts[it.kind] += 1;

  return {
    items,
    counts,
    clusters: clusters.map((cl) => ({
      size: cl.size,
      similarity: cl.similarity,
      sample: cl.sample,
      authors: cl.authors,
      idxs: cl.idxs
    })),
    verdict: pickString(raw && raw.verdict, 40),
    focus: pickString(raw && raw.focus, 80),
    worthReading: pickIdxList(raw && raw.worthReading, total, 3),
    skippable: pickIdxList(raw && raw.skippable, total, 3)
  };
}

// ── 没有模型 Key 时的本地规则 ───────────────────────────

const FIGHT_HINT = /(傻|蠢|智障|脑子|滚|屁|垃圾|恶心|你算|懂个|键盘侠|杠精|阴阳|笑死|无脑|洗地|带节奏|居心|屌|操|妈)/;
const DISCUSS_HINT = /(因为|数据|来源|依据|其实|实际上|研究|案例|反例|前提|逻辑|证据|第一|第二|但是|不过|补充|纠正|原文|引用|口径|出处|统计|年鉴|论文|查了|查过|核实|样本|定义|怎么算|\d{2,})/;
const CHAT_HINT = /^(同意|赞同|说得好|有道理|学到了|哈哈|好的|谢谢|\+1|顶|收藏|mark)/i;

/**
 * 规则引擎：只在没有模型 Key 时用。
 * 它只敢做很保守的判断，判不准就归到 chat，并在页面上标明这是降级结果。
 */
function ruleBased(list) {
  const clusters = findClusters(list);
  const inCluster = new Map();
  clusters.forEach((cl, ci) => {
    for (const i of cl.idxs) inCluster.set(i, ci);
  });

  const items = list.map((c, i) => {
    if (inCluster.has(i)) {
      const ci = inCluster.get(i);
      return {
        idx: i,
        author: c.author,
        content: c.content,
        likes: c.likes,
        kind: 'spam',
        why: `与另外 ${clusters[ci].size - 1} 条高度重复（相似度 ${simText(clusters[ci].similarity)}）`,
        cluster: ci,
        modelKind: null
      };
    }
    const t = c.content;
    let kind = 'chat';
    let why = '';
    if (FIGHT_HINT.test(t)) {
      kind = 'fight';
      why = '含攻击性或情绪化措辞';
    } else if (DISCUSS_HINT.test(t) && skeleton(t).length >= 15) {
      kind = 'discuss';
      why = '给出了理由或具体信息';
    } else if (CHAT_HINT.test(t) || skeleton(t).length < 10) {
      kind = 'chat';
      why = '只是表态，没有信息量';
    }
    return { idx: i, author: c.author, content: c.content, likes: c.likes, kind, why, cluster: null, modelKind: null };
  });

  const counts = { discuss: 0, fight: 0, spam: 0, chat: 0 };
  for (const it of items) counts[it.kind] += 1;

  return {
    items,
    counts,
    clusters: clusters.map((cl) => ({
      size: cl.size,
      similarity: cl.similarity,
      sample: cl.sample,
      authors: cl.authors,
      idxs: cl.idxs
    })),
    verdict: '',
    focus: '',
    worthReading: [],
    skippable: []
  };
}

const { extractJson } = require('./prompt');

module.exports = {
  MAX_COMMENTS,
  MAX_ONE,
  MAX_TOTAL,
  DUP_THRESHOLD,
  KINDS,
  KIND_LABEL,
  parsePasted,
  fromApiItems,
  skeleton,
  trigrams,
  jaccard,
  findClusters,
  SYSTEM_PROMPT,
  buildUserPrompt,
  normalize,
  ruleBased,
  extractJson
};
