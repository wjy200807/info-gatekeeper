'use strict';

// 提问助手：把一句糊的话，改成三个问得清楚的问法。
// 只做一件事——不给答案，只把问题擦亮。

const MAX_INPUT = 200;
const MIN_INPUT = 4;

const SYSTEM_PROMPT = `你是知乎上很会提问的人。用户会给你一句没想清楚的话（可能是抱怨、感叹、半截想法），你要把它改写成三个更精准的问法。

好问题的标准：
1. 具体：能让人知道从哪答起，不是"如何看待 AI"这种大而空
2. 可回答：真的有事实、经验、数据能回应它
3. 有边界：限定在某个场景、人群或时间段里

三个问法要分别占三个角度，不要三句同义反复：
- 第一个偏「事实」：这件事的实际情况是什么、数据怎么说
4. 第二个偏「机制」：为什么会这样、里面的因果链是什么
5. 第三个偏「选择」：站在我这种情况下，该怎么选、要看什么

如果用户原话很模糊，你可以先假定一个最可能的语境，但要在 insight 里说明你猜的是什么。

输出严格 JSON：
{
  "acknowledge": "先复述一句你从用户原话里读到了什么（不超过 30 字，不要评判）",
  "questions": [
    {
      "q": "新问法，一句话，不超过 40 字，像知乎标题那样具体",
      "where": "这样问能问到什么（不超过 30 字）",
      "scene": "适合什么场景下问（不超过 18 字）"
    }
  ],
  "insight": "用户原话里真正想知道的可能是 X（不超过 40 字，可以用"可能"）"
}`;

function buildUserPrompt(raw) {
  return [
    '用户原话：',
    raw,
    '',
    '请把它改写成三个更精准的问法。注意：',
    '- 不要回答用户的问题，只改写问题',
    '- 三个问法分别从事实、机制、选择三个角度切入',
    '- 保留用户原话里的具体对象（比如"程序员"、"押金"、"考研"），不要换成泛指'
  ].join('\n');
}

function pickString(v, max) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}

function normalize(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      data = JSON.parse(m[0]);
    } catch (e) {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;

  const list = Array.isArray(data.questions) ? data.questions : [];
  const questions = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const q = pickString(item.q, 60);
    if (!q) continue;
    questions.push({
      q,
      where: pickString(item.where, 48),
      scene: pickString(item.scene, 24)
    });
    if (questions.length >= 3) break;
  }
  if (!questions.length) return null;

  return {
    acknowledge: pickString(data.acknowledge, 48),
    questions,
    insight: pickString(data.insight, 64)
  };
}

module.exports = {
  SYSTEM_PROMPT,
  buildUserPrompt,
  normalize,
  MAX_INPUT,
  MIN_INPUT
};
