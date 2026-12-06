'use strict';

/**
 * 「发帖前体检」的输出结构与提示词
 *
 * 三个工具的分工：
 * - 守门员：别人的内容值不值得信（输入一段文字）
 * - 同一件事：这件事有几种说法（输入一组回答）
 * - 这个：我自己写的东西发出去会不会挨骂（输入自己的草稿）
 *
 * 设计原则：
 * 1. 只挑问题，不重写全文——重写出来一股 AI 味，发出去更假。
 * 2. 每条问题必须锚定原文里的一句话，不能空泛地说「逻辑不清」。
 * 3. 允许「没什么大毛病」——不为显得有用硬挑刺。
 */

const MAX_ISSUES = 5;
const MAX_INPUT = 3000;

const ISSUE_TYPES = ['断言过满', '缺依据', '情绪化', '以偏概全', '前后矛盾', '表达歧义'];

const SYSTEM_PROMPT = `你是「发帖前体检」的检查员。
用户会给你一段他自己写的、准备发到知乎的稿子。请找出这段稿子发出去之后最可能被人挑刺的地方。

要求：
- 只挑真问题，不要凑数。如果这段稿子本身没什么大毛病，issues 就给一条或两条，如实说。
- 每条问题必须引用原文里的一句原话（quote），不能空泛地说「逻辑不清」「论证不足」。
- 每个问题说清楚：这句为什么会被挑（why）；再给 2 到 3 个可以直接替换原句的改写版本（fixes）。
  每个版本含 label 和 text：label 只能是「更稳」「更有态度」「更短」之一，按这句的毛病挑 2 到 3 个，不要三个都套同一个说法。
  text 是替换原句的新写法，不超 60 字，不要带引号，也不要把整段重写。
- type 只能用这几种：断言过满、缺依据、情绪化、以偏概全、前后矛盾、表达歧义。
- riskiest：整段里最容易被怼的那一句，直接写原话（不超过 60 字）。找不到明显危险的一句就写空字符串。
- rebuttal：换成看不惯这段文字的人，他最可能甩回来的一句反驳（不超过 50 字）。
- addOne：建议在文末或某处补一句什么限定，让整段更稳（不超过 40 字）。
- 不要重写用户的全文，不要评价用户的立场对不对，只看「表达上会不会被挑刺」。
- 措辞要具体，不要套话。

只输出 JSON，不要任何额外说明、不要 markdown 代码块。格式：
{
  "issues": [
    { "type": "断言过满", "quote": "原文里的一句", "why": "为什么会被挑",
      "fixes": [ { "label": "更稳", "text": "改写后的句子" }, { "label": "更有态度", "text": "另一种改写" } ] }
  ],
  "riskiest": "最容易挨骂的一句",
  "rebuttal": "对手会怎么反驳你",
  "addOne": "建议补的一句限定"
}`;

function buildUserPrompt(text) {
  const t = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, MAX_INPUT);
  return `下面这段是我准备发到知乎的稿子：\n\n${t}\n\n请体检。`;
}

function pickString(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

const FIX_LABELS = ['更稳', '更有态度', '更短'];

function pickFixes(it) {
  const list = Array.isArray(it && it.fixes) ? it.fixes : [];
  const out = list
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      label: FIX_LABELS.indexOf(pickString(f.label, 6)) >= 0 ? pickString(f.label, 6) : '更稳',
      text: pickString(f.text, 120)
    }))
    .filter((f) => f.text)
    .slice(0, 3);
  // 兼容旧格式：只有一条 fix
  if (!out.length) {
    const legacy = pickString(it && it.fix, 120);
    if (legacy) out.push({ label: '更稳', text: legacy });
  }
  return out;
}

function normalize(raw) {
  const issues = Array.isArray(raw && raw.issues)
    ? raw.issues
        .filter((it) => it && typeof it === 'object')
        .map((it) => ({
          type: pickString(it.type, 12) || '其他',
          quote: pickString(it.quote, 120),
          why: pickString(it.why, 120),
          fixes: pickFixes(it)
        }))
        // 没有原文引用的问题没有价值，直接丢掉
        .filter((it) => it.quote && it.why)
        .slice(0, MAX_ISSUES)
    : [];

  return {
    issues,
    riskiest: pickString(raw && raw.riskiest, 120),
    rebuttal: pickString(raw && raw.rebuttal, 100),
    addOne: pickString(raw && raw.addOne, 80)
  };
}

const { extractJson } = require('./prompt');

module.exports = { SYSTEM_PROMPT, buildUserPrompt, normalize, extractJson, ISSUE_TYPES, FIX_LABELS, MAX_INPUT };
