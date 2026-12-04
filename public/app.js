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
  ok: './kanshan/greet.gif',
  warn: './kanshan/idle.gif',
  alert: './kanshan/working.gif',
  unknown: './kanshan/sleep.gif'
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
  show(el.waiting, true);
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

function showError(msg) {
  stopWaiting();
  el.errorText.textContent = msg;
  show(el.error, true);
}

function render(result, fallback, related) {
  stopWaiting();
  show(el.fallbackNote, Boolean(fallback));

  const state = result.state || 'unknown';
  el.stateBadge.className = `state-badge ${state}`;
  el.stateBadge.textContent = STATE_TEXT[state] || '无法判断';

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
function renderRelated(result, related) {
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
    render(data.result, data.fallback, data.related);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      showError('分析超时了，请稍后重试。');
    } else {
      showError('分析失败，请稍后重试。');
    }
  } finally {
    clearTimeout(timer);
    el.analyze.disabled = false;
    el.analyze.textContent = '看看该不该信';
  }
}

el.analyze.addEventListener('click', analyze);

el.input.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') analyze();
});

updateCounter();
loadSamples();
