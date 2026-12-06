'use strict';

/**
 * 「读懂了吗」追问测验的提示词与结果清洗。
 *
 * 只做一件事：给一个热搜话题和它下面几条回答，出 3 道理解题。
 * 不考记忆细节，只考「读者有没有读懂这些回答在争什么」。
 */

const SYSTEM_PROMPT = `你在做一个中文「读懂测验」的出题人。

用户会给你一条知乎话题，以及这个话题下的若干条回答（作者、标题、摘要）。
你的任务：出 3 道选择题，用来检验读者是否真的读懂了这些回答在争论什么。

出题原则（必须遵守）：
1. 考理解，不考记忆。不要问「某位作者提到哪个数字」「谁说了哪句话」。
2. 三种题型各出一道，顺序不限：
   - 前提题：某个结论/建议要在什么条件下才成立；
   - 辨析题：两种看起来相反的说法，为什么其实可以同时成立；
   - 陷阱题：哪一句话最容易被读成普遍事实，或者被当成因果关系。
3. 每题 4 个选项，有且只有 1 个正确答案。
4. 3 个干扰项要像「读一半就会选」的答案：把单方经验当普遍事实、把相关性当因果、忽略某个前提、把个别案例推成整体。
5. 题目必须和这个话题强绑定，换一个话题就不成立。
6. why 用 1-2 句朴素的话解释为什么是这个答案，可以概括回答里的意思，但不要整句照抄。
7. sourceIndex 填最关键的那条回答的序号（从 0 开始）。

只返回 JSON，不要任何多余文字，结构如下：
{
  "questions": [
    {
      "stem": "题干",
      "options": ["选项A", "选项B", "选项C", "选项D"],
      "answer": 0,
      "why": "为什么是这个答案",
      "sourceIndex": 0
    }
  ]
}`;

function buildUserPrompt(topic, answers) {
  const lines = answers
    .map((a, i) => {
      const meta = [];
      if (a.author) meta.push('作者：' + a.author);
      if (a.votes) meta.push(a.votes + ' 赞');
      const head = `[${i}] ${meta.join('｜') || '匿名'}`;
      const title = a.title ? `标题：${a.title}` : '';
      const excerpt = a.excerpt ? `摘要：${String(a.excerpt).slice(0, 240)}` : '';
      return [head, title, excerpt].filter(Boolean).join('\n');
    })
    .join('\n\n');

  return `话题：${topic}

这是这个话题下的 ${answers.length} 条回答：

${lines}

请出 3 道题。`;
}

const TYPE_HINTS = ['前提题', '辨析题', '陷阱题'];

function normalize(raw, answerCount) {
  if (!raw || !Array.isArray(raw.questions)) return null;

  const out = [];
  for (const item of raw.questions) {
    if (!item || typeof item !== 'object') continue;

    const stem = typeof item.stem === 'string' ? item.stem.trim() : '';
    const why = typeof item.why === 'string' ? item.why.trim() : '';
    const options = Array.isArray(item.options)
      ? item.options.map((o) => (typeof o === 'string' ? o.trim() : '')).filter(Boolean)
      : [];

    const answer = Number(item.answer);
    const sourceIndex = Number(item.sourceIndex);

    if (!stem || options.length < 2) continue;
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) continue;

    out.push({
      stem,
      options,
      answer,
      why,
      sourceIndex: Number.isInteger(sourceIndex) && sourceIndex >= 0 && sourceIndex < answerCount
        ? sourceIndex
        : 0
    });

    if (out.length === 3) break;
  }

  if (out.length < 3) return null;
  return { questions: out, types: TYPE_HINTS };
}

module.exports = {
  SYSTEM_PROMPT,
  buildUserPrompt,
  normalize
};
