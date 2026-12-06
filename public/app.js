'use strict';

const MAX_CHARS = 3000;
const TIMEOUT_MS = 40000;

const $ = (id) => document.getElementById(id);

const el = {
  input: $('input'),
  counter: $('counter'),
  analyze: $('analyze'),
  sampleButtons: $('sample-buttons'),
  waiting: $('waiting'),
  waitingText: $('waiting-text'),
  result: $('result'),
  error: $('error'),
  errorText: $('error-text'),
  fallbackNote: $('fallback-note'),
  stateBadge: $('state-badge'),
  reminder: $('reminder'),
  nature: $('f-nature'),
  evidence: $('f-evidence'),
  credibility: $('f-credibility'),
  signals: $('signals'),
  reasons: $('reasons')
};

const STATE_TEXT = {
  ok: '依据较充分',
  warn: '建议交叉核对',
  alert: '谨慎对待',
  unknown: '无法判断'
};

// 看山在不同结果下的表情。四种状态各用一个动作，便于一眼区分。
const STATE_GIF = {
  ok: './kanshan/greet320.webp',
  warn: './kanshan/idle320.webp',
  alert: './kanshan/computer320.webp',
  unknown: './kanshan/sleep320.webp'
};

const WAITING_LINES = [
  '正在读这段文字…',
  '正在找它的依据…',
  '正在看有没有营销痕迹…',
  '正在整理结论…'
];

// ── 字数 ──────────────────────────────────────────────
function updateCounter() {
  const n = el.input.value.trim().length;
  el.counter.textContent = `${n} / ${MAX_CHARS} 字`;
  el.counter.classList.toggle('over', n > MAX_CHARS);
}

el.input.addEventListener('input', () => {
  // 用户一旦自己改动内容，就不再算作固定样本
  activeSampleId = '';
  updateCounter();
});

// ── 三个样本按钮 ──────────────────────────────────────
// 记录当前输入是否来自某个固定样本。只有来自样本时，才会展示预存的对照讨论。
// 用户手动改动输入框即视为自行输入，立即失效。
let activeSampleId = '';

async function loadSamples() {
  try {
    const resp = await fetch('./api/samples');
    const data = await resp.json();
    if (!data.ok || !Array.isArray(data.samples)) return;
    el.sampleButtons.innerHTML = '';
    data.samples.forEach((s) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-sample';
      btn.textContent = s.buttonText || s.label;
      btn.addEventListener('click', () => {
        el.input.value = s.text;
        activeSampleId = s.id;
        updateCounter();
        el.input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      el.sampleButtons.appendChild(btn);
    });
  } catch (_) {
    el.sampleButtons.innerHTML =
      '<span class="try-label">样本加载失败，直接贴一段文字也可以。</span>';
  }
}

// ── 显示控制 ──────────────────────────────────────────
function show(node, visible) {
  node.hidden = !visible;
}

let waitingTimer = null;

function startWaiting() {
  show(el.result, false);
  show(el.error, false);
  show(el.verdict, false);
  show(el.waiting, false);
  if (el.gwCard) {
    show(el.gwCard, true);
    el.gwCard.classList.add('is-scanning');
  }
  if (el.gwLamp) el.gwLamp.className = 'gw-lamp is-scanning';
  if (el.gwStatus) el.gwStatus.textContent = '正在过安检…';
  let i = 0;
  el.waitingText.textContent = WAITING_LINES[0];
  waitingTimer = setInterval(() => {
    i = (i + 1) % WAITING_LINES.length;
    el.waitingText.textContent = WAITING_LINES[i];
  }, 1600);
}

function stopWaiting() {
  if (waitingTimer) clearInterval(waitingTimer);
  waitingTimer = null;
  show(el.waiting, false);
}

let errorTimer = null;

function showError(msg) {
  stopWaiting();
  el.errorText.textContent = msg;
  show(el.error, true);
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => show(el.error, false), 6000);
}

/* ── 安检门元素 ── */
el.gwCard = document.getElementById('gw-card');
el.gwCardText = document.getElementById('gw-card-text');
el.gwStatus = document.getElementById('gw-status');
el.gwLamp = document.getElementById('gw-lamp');
el.verdict = document.getElementById('verdict');
el.verdictBadge = document.getElementById('verdict-badge');
el.verdictLine = document.getElementById('verdict-line');
el.verdictMore = document.getElementById('verdict-more');

const VERDICT_MAP = {
  '可继续参考': { cls: 'is-ok', badge: '放行', lamp: 'is-ok', line: '这道过了。依据比较扎实，可以继续读。' },
  '建议交叉核对': { cls: 'is-warn', badge: '抽检', lamp: 'is-warn', line: '机器说：先别全信，去别处对一眼。' },
  '谨慎对待': { cls: 'is-alert', badge: '拦下', lamp: 'is-alert', line: '这道过不去。多半是情绪或推广，别急着信。' }
};

let pendingVerdict = null;

function showVerdict(data) {
  stopWaiting();
  pendingVerdict = data;
  el.gwCard.classList.remove('is-scanning');
  const r = data.result || {};
  const v = VERDICT_MAP[r.credibility] ||
    { cls: 'is-unknown', badge: '待定', lamp: '', line: '机器也拿不准，建议自己再看两眼。' };
  el.verdict.className = 'verdict ' + v.cls;
  el.verdictBadge.textContent = v.badge;
  el.verdictLine.textContent = r.note || v.line;
  if (el.gwLamp) el.gwLamp.className = 'gw-lamp ' + v.lamp;
  if (el.gwStatus) el.gwStatus.textContent = '判定：' + v.badge;
  show(el.verdict, true);
  el.verdict.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function render(result, fallback, related, fallbackReason) {
  stopWaiting();
  show(el.fallbackNote, Boolean(fallback));
  if (fallback) {
    el.fallbackNote.textContent = fallbackReason === 'no_key'
      ? '开发环境没有配置模型 Key，下面是一张预置的样例结果，不是本次实时分析。'
      : '网络打盹了，下面是预先准备的样例结果，不是本次实时分析。';
  }

  const state = result.state || 'unknown';
  el.stateBadge.className = `state-badge ${state}`;
  el.stateBadge.textContent = STATE_TEXT[state] || '无法判断';
  // 结果卡左侧竖条跟随结论等级（绿/黄/红），比只有小徽章更好扫
  if (el.result) el.result.className = `card result state-${state}`;

  const mascot = $('mascot');
  if (mascot && STATE_GIF[state]) mascot.src = STATE_GIF[state];

  el.reminder.textContent = result.reminder || '';
  el.nature.textContent = result.nature || '—';
  el.evidence.textContent = result.evidence || '—';
  el.credibility.textContent = result.credibility || '—';

  el.signals.innerHTML = '';
  (result.signals || []).forEach((s) => {
    const tag = document.createElement('span');
    tag.className = 'signal-tag';
    tag.textContent = s;
    el.signals.appendChild(tag);
  });

  el.reasons.innerHTML = '';
  (result.reasons || []).forEach((r) => {
    const li = document.createElement('li');
    li.textContent = r;
    el.reasons.appendChild(li);
  });

  renderRelated(result, related);

  show(el.result, true);
  el.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── 知乎对照讨论（只在使用固定示例时出现）────────────
function renderRelated(result, related, from) {
  const noteEl = $('related-note');
  if (noteEl) {
    const isPreset = from === 'preset' || Boolean(activeSampleId);
    noteEl.textContent = isPreset
      ? '以下为预存示例，用于展示对照能力；数据通过知乎开放平台搜索能力预先采集，非实时检索。'
      : '以下是知乎上围绕这个话题的其他讨论，点开能看全文。';
  }
  const block = $('related-block');
  const list = $('related');

  if (!Array.isArray(related) || !related.length) {
    block.hidden = true;
    list.innerHTML = '';
    return;
  }

  list.innerHTML = '';
  related.forEach((it) => {
    const li = document.createElement('li');

    const a = document.createElement('a');
    a.className = 'related-title';
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = it.title;

    const meta = document.createElement('div');
    meta.className = 'related-meta';
    const bits = [it.type, it.author];
    if (it.authorBadge) bits.push(it.authorBadge);
    if (it.votes) bits.push(`${it.votes} 赞`);
    meta.textContent = bits.filter(Boolean).join(' · ');

    const ex = document.createElement('div');
    ex.className = 'related-meta';
    ex.textContent = it.excerpt ? it.excerpt + '…' : '';

    li.appendChild(a);
    li.appendChild(meta);
    if (it.excerpt) li.appendChild(ex);
    list.appendChild(li);
  });

  block.hidden = false;
}

// ── 分析 ──────────────────────────────────────────────
async function analyze() {
  const text = el.input.value.trim();

  if (!text) {
    showError('先贴一段文字再点分析。');
    return;
  }
  if (text.length > MAX_CHARS) {
    showError(`一次最多分析 ${MAX_CHARS} 字，当前 ${text.length} 字。`);
    return;
  }

  el.analyze.disabled = true;
  el.analyze.textContent = '分析中…';
  const scanText = document.getElementById('scan-text');
  if (scanText) scanText.textContent = text.slice(0, 420);
  if (el.gwCardText) el.gwCardText.textContent = text.slice(0, 80);
  startWaiting();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

  try {
    const resp = await fetch('./api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, sampleId: activeSampleId }),
      signal: ctrl.signal
    });
    const data = await resp.json();

    if (!data.ok) {
      showError(data.message || '分析失败，请稍后重试。');
      return;
    }
    showVerdict(data);

    // 登录状态下把这次结果存进「我的记录」；没登录就静默跳过，
    // 不弹提示、不打断分析流程。保存失败也不影响结果展示。
    if (window.IGAuth && window.IGAuth.loggedIn) {
      window.IGAuth
        .saveRecord({ text: text, result: data.result, fallback: data.fallback })
        .catch(() => {});
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      showError('分析超时了，请稍后重试。');
    } else {
      showError('分析失败，请稍后重试。');
    }
  } finally {
    clearTimeout(timer);
    el.analyze.disabled = false;
    el.analyze.textContent = '送进安检门';
  }
}

el.analyze.addEventListener('click', analyze);

if (el.verdictMore) {
  el.verdictMore.addEventListener('click', () => {
    if (!pendingVerdict) return;
    show(el.verdict, false);
    render(pendingVerdict.result, pendingVerdict.fallback, pendingVerdict.related, pendingVerdict.fallbackReason);
  });
}

el.input.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') analyze();
});

updateCounter();
loadSamples();

// ── 标签页切换 ────────────────────────────────────────
// 三个工具在同一个页面里切换显示，不刷新、不跳转。
// 切换到当前已经激活的标签时不做任何事，避免无谓的滚动。
function initTabs() {
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const panels = Array.from(document.querySelectorAll('.tab-panel'));
  if (!tabs.length || !panels.length) return;

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const key = tab.dataset.tab;
      if (tab.classList.contains('active')) return;

      tabs.forEach((t) => {
        const on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      panels.forEach((p) => {
        p.hidden = p.dataset.panel !== key;
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

initTabs();
