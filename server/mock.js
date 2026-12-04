'use strict';

/**
 * 预置结果。
 *
 * 两个用途：
 * 1. 本地还没接 Key 时，让整条链路和页面都能完整跑通。
 * 2. 上线后接口失败时的兜底，保证评委不会看到白屏。
 *
 * 展示兜底结果时，响应里会带 fallback: true，页面必须明确标注这是样例，
 * 不允许让人误以为是实时分析结果。
 */

const { normalize } = require('./prompt');

const PRESET = {
  solid: {
    nature: '知识经验',
    evidence: '依据较充分',
    credibility: '可继续参考',
    reminder: '依据相对充分，可以继续参考，签约前仍看自己的合同。',
    reasons: [
      '引用了民法典第四百九十条、第七百零七条等具体条款，可自行核对',
      '给出可直接照做的催告模板和证据整理清单',
      '作者主动说明「这不是法律统一规定的退款期限」，标出了结论边界'
    ],
    signals: []
  },

  emotional: {
    nature: '情绪表达',
    evidence: '几乎无依据',
    credibility: '谨慎对待',
    reminder: '通篇没有说清是什么东西，先别被吓住，也别急着转发。',
    reasons: [
      '用「90% 的人都不知道」这类统计开头，但没有给出任何来源',
      '「悄悄毁掉你的身体」是恐惧诉求，不是可核验的结论',
      '「身边已经有三个人中招」以个例代替普遍证据',
      '全文没有说清「这个东西」具体指什么，无法核实',
      '「医生都不敢明说」是不可验证的权威暗示'
    ],
    signals: ['情绪强烈', '缺少来源', '以个例代整体', '诱导表达']
  },

  promo: {
    nature: '营销推广',
    evidence: '依据不足',
    credibility: '谨慎对待',
    reminder: '这更像在带你去某一家，当线索看，别当结论用。',
    reasons: [
      '通篇把读者引向具体机构与具体医生，而非通用判断方法',
      '用榜单名次与头衔作背书，这类信息无法独立核验',
      '涉及医疗项目的具体选择建议，需核实机构资质与医师执业信息'
    ],
    signals: ['营销意图', '诱导表达']
  }
};

const GENERIC = {
  nature: '无法判断',
  evidence: '无法判断',
  credibility: '无法判断',
  reminder: '这次没能完成分析，建议稍后重试，或自行核对来源。',
  reasons: ['分析服务暂时不可用，当前展示的是样例结果'],
  signals: []
};

/**
 * 根据输入文本猜测该用哪个预置结果。
 * 只在未接 Key 或接口失败时使用，不参与真实判断。
 */
function pickPreset(text) {
  const { SAMPLES } = require('./samples');
  const t = (text || '').replace(/\s/g, '').slice(0, 120);
  if (t) {
    for (const s of SAMPLES) {
      if (!s.text) continue;
      const head = s.text.replace(/\s/g, '').slice(0, 40);
      if (head && t.includes(head.slice(0, 20))) {
        return PRESET[s.id] || GENERIC;
      }
    }
  }
  return GENERIC;
}

function fallbackResult(text) {
  return normalize(pickPreset(text));
}

module.exports = { PRESET, GENERIC, fallbackResult };
