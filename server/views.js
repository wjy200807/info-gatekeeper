'use strict';

/**
 * 「同一件事，谁在怎么说」输出结构与提示词
 *
 * 和守门员的分工：
 * - 守门员管「这段字值不值得信」（输入是一段文本）
 * - 这个工具管「这件事有几种说法」（输入是一组真实回答）
 *
 * 设计原则：
 * 1. 说法必须挂在真实来源上，模型只能引用我给它的编号，不能自己编。
 * 2. 允许「只有一种说法」——如果几个回答其实在讲同一件事，如实说，不硬凑分歧。
 * 3. dispute / missing 是产品最值钱的两行：前者说清争的是什么，后者指出盲区。
 */

const MAX_CAMPS = 4;

const SYSTEM_PROMPT = `你是「同一件事，谁在怎么说」的整理者。

用户会给你几条知乎上关于同一个问题的真实回答（带编号）。请把这几条回答归纳成「几种说法」。

要求：
- 按「他们主张什么、怎么论证」归类，不要按作者身份或回答顺序归类。
- 每种说法给一个短标签（不超过 8 个字）、一句核心主张（不超过 30 字）、2 到 3 个要点。
- 每种说法必须挂在真实来源上，sources 填我给你的编号数组。不要引用我未提供的回答。
- dispute：大家真正在争的那一个点，一句话（不超过 40 字）。
- consensus：这几条回答共同提到的（1 到 2 条，每条不超过 30 字）。
- missing：这几条回答里都没有提到的角度，直接写缺的是什么（不超过 40 字），**不要用「几乎没人提到」这类开头**，也不要重复 dispute 的内容。这条最有价值，请认真找。
- 如果这几条回答其实在说同一件事、分不出差别，就只给 1 种说法，并在 dispute 里写「这批回答没有明显分歧，主要在补充同一个做法」。
- 不要编造这条问题下没有出现的观点。措辞要收窄到「这几条回答」，不要写成「大家都这样」「知乎上都这样」。

只输出 JSON，不要任何额外说明、不要 markdown 代码块。格式：
{
  "question": "这件事的核心问题，一句话",
  "camps": [
    { "label": "短标签", "claim": "核心主张", "points": ["要点1", "要点2"], "sources": [0, 2] }
  ],
  "dispute": "争的是什么",
  "consensus": ["共识1"],
  "missing": "没人提到的角度"
}`;

/**
 * 把一条回答压成提示词里的一段。
 * 摘录截到 260 字：够模型判断主张，又不至于把上下文撑爆。
 */
function formatAnswers(answers) {
  return answers
    .map((a, i) => {
      const excerpt = String(a.excerpt || '').replace(/\s+/g, ' ').trim().slice(0, 260);
      const badge = a.authorBadge ? `（${a.authorBadge}）` : '';
      return `[${i}] ${a.title}\n作者：${a.author}${badge}\n内容：${excerpt}`;
    })
    .join('\n\n');
}

function buildUserPrompt(topic, answers) {
  return `这件事是：${topic}\n\n下面是知乎上关于这件事的 ${answers.length} 条回答：\n\n${formatAnswers(
    answers
  )}\n\n请归纳成几种说法。`;
}

function normalize(raw, answers) {
  const pickNum = (v) =>
    Number.isInteger(v) && v >= 0 && v < answers.length ? v : null;

  const camps = Array.isArray(raw && raw.camps)
    ? raw.camps
        .filter((c) => c && typeof c === 'object')
        .slice(0, MAX_CAMPS)
        .map((c) => ({
          label: String(c.label || '一种说法').trim().slice(0, 12),
          claim: String(c.claim || '').trim().slice(0, 40),
          points: Array.isArray(c.points)
            ? c.points
                .filter((p) => typeof p === 'string' && p.trim())
                .slice(0, 3)
                .map((p) => p.trim().slice(0, 60))
            : [],
          sources: Array.isArray(c.sources)
            ? [...new Set(c.sources.map(pickNum).filter((n) => n !== null))]
            : []
        }))
        .filter((c) => c.claim)
    : [];

  // 没有可用的说法：不硬造，交给前端显示兜底
  if (!camps.length) return null;

  return {
    question: String((raw && raw.question) || '').trim().slice(0, 60),
    camps,
    dispute: String((raw && raw.dispute) || '').trim().slice(0, 80),
    consensus: Array.isArray(raw && raw.consensus)
      ? raw.consensus
          .filter((s) => typeof s === 'string' && s.trim())
          .slice(0, 2)
          .map((s) => s.trim().slice(0, 50))
      : [],
    missing: String((raw && raw.missing) || '').trim().slice(0, 80)
  };
}

const { extractJson } = require('./prompt');

module.exports = { SYSTEM_PROMPT, buildUserPrompt, normalize, extractJson };
