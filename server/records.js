'use strict';

/**
 * 「我的记录」：登录用户的分析历史
 *
 * 存储策略：按 uid 存进程内内存，单用户最多 50 条。
 *
 * 为什么不落盘：
 *   云托管容器的本地文件系统不保证持久，重启或重新发布会丢；
 *   写文件反而会给人「已经持久化」的错觉。这里明确只做内存，
 *   README 和页面上都如实说明「重启会清空」。
 *
 * 不保存原文全文，只存一段摘要（默认 80 字），降低隐私暴露面——
 * 与首页「服务端不保存原文」的承诺保持一致。
 */

const MAX_PER_USER = 50;
const SUMMARY_CHARS = 80;

// uid(string) -> Array<record>
const byUser = new Map();

let seq = 0;
function nextId() {
  seq += 1;
  return `r${Date.now().toString(36)}${seq.toString(36)}`;
}

function summarize(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= SUMMARY_CHARS) return t;
  return `${t.slice(0, SUMMARY_CHARS)}…`;
}

/**
 * 追加一条记录。uid 必须是字符串（int64 不能转 Number）。
 * 返回写入后的记录条数。
 */
function add(uid, { text, result, fallback }) {
  const key = String(uid || '');
  if (!key) return 0;

  const list = byUser.get(key) || [];
  list.unshift({
    id: nextId(),
    at: Date.now(),
    excerpt: summarize(text),
    chars: String(text || '').trim().length,
    state: result && result.state ? result.state : 'unknown',
    nature: result && result.nature ? result.nature : '',
    credibility: result && result.credibility ? result.credibility : '',
    reminder: result && result.reminder ? result.reminder : '',
    fallback: Boolean(fallback)
  });

  // 超出上限丢最旧的，避免长时间运行后内存无上限增长
  if (list.length > MAX_PER_USER) list.length = MAX_PER_USER;
  byUser.set(key, list);
  return list.length;
}

function list(uid, { offset = 0, limit = 10 } = {}) {
  const all = byUser.get(String(uid || '')) || [];
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.min(50, Math.max(1, Number(limit) || 10));
  const items = all.slice(start, start + size);
  return {
    items,
    total: all.length,
    isEnd: start + size >= all.length,
    nextOffset: start + size
  };
}

function remove(uid, id) {
  const key = String(uid || '');
  const all = byUser.get(key);
  if (!all) return false;
  const i = all.findIndex((r) => r.id === id);
  if (i < 0) return false;
  all.splice(i, 1);
  byUser.set(key, all);
  return true;
}

function clear(uid) {
  const key = String(uid || '');
  const n = (byUser.get(key) || []).length;
  byUser.delete(key);
  return n;
}

module.exports = { add, list, remove, clear, MAX_PER_USER };
