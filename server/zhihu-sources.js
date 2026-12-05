'use strict';

/**
 * 知乎开放能力：预存的对照讨论。
 *
 * 数据来源：知乎开放平台「知乎搜索」接口（经官方 zhihu-cli 调用）。
 * 采集时间：2026-12-04。
 *
 * ── 为什么只绑定固定样本 ──────────────────────────────
 * 这批数据是针对三个固定演示样本的话题预先采集的，不是全局检索能力。
 * 如果对用户任意输入都展示，就会出现「贴一段健身内容、底下冒出租房押金讨论」
 * 这类错配。对一个主打判断可信度的产品，错配比不展示更糟。
 *
 * 因此只在用户点击三个固定样本按钮时，按 sampleId 返回该样本话题对应的讨论；
 * 用户自行输入的内容一律不展示。页面文案同步标注为「预存示例」。
 *
 * ── 如实说明的限制 ───────────────────────────────────
 * 这不是实时检索，是采集当日针对特定话题的结果快照。
 */

const fs = require('fs');
const path = require('path');

let CACHE = null;

function load() {
  if (CACHE) return CACHE;
  try {
    const file = path.join(__dirname, '..', 'data', 'zhihu-sources.json');
    CACHE = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    CACHE = {};
  }
  return CACHE;
}

/**
 * 样本 ID → 预存讨论的话题分组。
 * 只有这里显式登记过的样本才会展示对照区。
 */
const SAMPLE_TOPIC = {
  solid: 'pay',       // 租房押金维权
  promo: 'yimei',     // 医美项目讨论
  emotional: 'rumor'  // 养生谣言识别与辟谣
};

/**
 * 按固定样本 ID 取对照讨论。
 * 传入非固定样本（用户自行输入）时返回空数组。
 */
function forSample(sampleId) {
  if (!sampleId || !SAMPLE_TOPIC[sampleId]) return [];
  const data = load();
  const group = data[SAMPLE_TOPIC[sampleId]];
  return Array.isArray(group) ? group.slice(0, 3) : [];
}

function meta() {
  const data = load();
  return {
    source: data._source || '',
    captured: data._captured || '',
    note: data._note || ''
  };
}

// ── 「同一件事，谁在怎么说」用的话题 ──────────────────────
// 每个话题对应 data/zhihu-sources.json 里的一个分组，
// 分组里是同一问题下不同人的真实回答。
const TOPICS = {
  pay: {
    label: '房东不退押金',
    question: '房东死活不退押金，到底该怎么办？'
  },
  yimei: {
    label: '热玛吉值不值得做',
    question: '热玛吉这类项目，到底值不值得做？'
  },
  rumor: {
    label: '养生谣言怎么辨',
    question: '家里转发的养生说法，怎么分辨真假？'
  }
};

/** 列出有数据的可分析话题 */
function topics() {
  const data = load();
  return Object.keys(TOPICS)
    .filter((id) => Array.isArray(data[id]) && data[id].length)
    .map((id) => ({
      id,
      label: TOPICS[id].label,
      question: TOPICS[id].question,
      count: data[id].length
    }));
}

/** 取某个话题下的全部回答；话题不存在返回 null */
function answersFor(topicId) {
  if (!Object.prototype.hasOwnProperty.call(TOPICS, topicId)) return null;
  const data = load();
  return Array.isArray(data[topicId]) ? data[topicId] : null;
}

module.exports = { forSample, meta, SAMPLE_TOPIC, TOPICS, topics, answersFor };
