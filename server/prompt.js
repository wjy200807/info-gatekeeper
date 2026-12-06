'use strict';

/**
 * 「信息守门员」输出结构与提示词
 *
 * 设计原则：
 * 1. 四个展示字段，前三个取值固定枚举，不允许模型自由发挥，否则页面无法稳定渲染。
 * 2. 不输出百分数。模型给出的分数没有校准依据，经不起追问。
 * 3. 必须保留「无法判断」这个出口。模型被迫在几类之间硬选，遇到模糊内容必然乱猜。
 * 4. reasons 是可解释性的落点：每个判断都要说出依据，不能只给结论。
 */

// ── 字段一：内容性质 ──────────────────────────────────────
const NATURE = [
  '知识经验',   // 讲方法、原理、实际做法
  '观点评论',   // 有明确立场的分析
  '情绪表达',   // 主要在表达感受和态度
  '营销推广',   // 在推荐具体商品、机构或服务
  '资讯转述',   // 转述他处信息，自身少有判断
  '无法判断'
];

// ── 字段二：证据充分度 ────────────────────────────────────
const EVIDENCE = [
  '依据较充分',  // 有可核验的来源、数据或可复现的具体做法
  '依据不足',    // 有结论但支撑薄弱
  '几乎无依据',  // 基本只有断言
  '无法判断'
];

// ── 字段三：可信度建议 ────────────────────────────────────
// 这一项直接对应页面的三种状态，是用户唯一需要看懂的字段
const CREDIBILITY = [
  '可继续参考',      // 绿
  '建议交叉核对',    // 黄
  '谨慎对待',        // 红
  '无法判断'         // 灰
];

// 可信度 → 页面状态
const STATE_MAP = {
  '可继续参考': 'ok',
  '建议交叉核对': 'warn',
  '谨慎对待': 'alert',
  '无法判断': 'unknown'
};

// 可选信号标签，用于结果卡上的小标记
const SIGNALS = [
  '营销意图',
  '诱导表达',
  '情绪强烈',
  '缺少来源',
  '以个例代整体',
  '时效可疑',
  '观点与事实混杂'
];

const SYSTEM_PROMPT = `你是「信息守门员」，帮普通读者判断一段文字值不值得相信。

你的任务不是评价写得好不好，而是判断它的可信程度，并说清依据。

判断要点：
- 区分「有依据的结论」和「只有断言的结论」。看它是否给出可核验的来源、具体数据、可复现的做法。
- 识别营销意图。推荐具体商品、机构、医生、课程、链接，强调限时与名额，引导私信或下单，都是信号。
- 识别情绪与观点的混杂。用强烈措辞推动结论，而非用证据推动结论。
- 对专业领域（医疗、法律、投资）的具体建议，即使写得专业，也要提醒核实资质与来源。

重要约束：
- 不要编造文中没有的信息。
- 判断不确定时，必须使用「无法判断」，不要勉强归类。这比猜错更有价值。
- 不要给百分数或评分。
- reminder 必须是一句话，面向普通读者，直接说该怎么做，不超过 40 字。
- reasons 必须引用文中的实际特征，不能是空泛的套话。

只输出 JSON，不要任何额外说明、不要 markdown 代码块。格式：
{
  "nature": 从 [${NATURE.join('、')}] 中选一个,
  "evidence": 从 [${EVIDENCE.join('、')}] 中选一个,
  "credibility": 从 [${CREDIBILITY.join('、')}] 中选一个,
  "reminder": "一句话提醒，不超过 40 字",
  "reasons": ["依据一", "依据二", "依据三"],
  "signals": 从 [${SIGNALS.join('、')}] 中选 0 到 3 个,
  "searchKeyword": "能概括这段内容话题的知乎搜索词，8 到 16 字，只写关键词、不加标点，用于找相关讨论"
}`;

function buildUserPrompt(text) {
  return `请分析下面这段内容：\n\n---\n${text}\n---`;
}

/**
 * 校验并修正模型输出。
 * 模型偶尔会返回枚举外的值或缺字段，这里统一收口，保证前端拿到的一定是合法结构。
 */
function normalize(raw) {
  const pick = (val, allowed) =>
    allowed.includes(val) ? val : '无法判断';

  const out = {
    nature: pick(raw && raw.nature, NATURE),
    evidence: pick(raw && raw.evidence, EVIDENCE),
    credibility: pick(raw && raw.credibility, CREDIBILITY),
    reminder:
      typeof (raw && raw.reminder) === 'string' && raw.reminder.trim()
        ? raw.reminder.trim().slice(0, 60)
        : '这段内容暂时无法给出明确判断，建议自行核对来源。',
    reasons: Array.isArray(raw && raw.reasons)
      ? raw.reasons
          .filter((r) => typeof r === 'string' && r.trim())
          .slice(0, 4)
          .map((r) => r.trim().slice(0, 80))
      : [],
    signals: Array.isArray(raw && raw.signals)
      ? raw.signals.filter((s) => SIGNALS.includes(s)).slice(0, 3)
      : [],
    searchKeyword:
      typeof (raw && raw.searchKeyword) === 'string'
        ? raw.searchKeyword.trim().replace(/[\s"'，。！？、]+/g, ' ').slice(0, 30)
        : ''
  };

  out.state = STATE_MAP[out.credibility] || 'unknown';
  return out;
}

/** 从模型返回文本中提取 JSON。模型有时会裹上代码块或多余文字。 */
function extractJson(content) {
  if (typeof content !== 'string') return null;
  let s = content.trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}

module.exports = {
  NATURE,
  EVIDENCE,
  CREDIBILITY,
  SIGNALS,
  STATE_MAP,
  SYSTEM_PROMPT,
  buildUserPrompt,
  normalize,
  extractJson
};
