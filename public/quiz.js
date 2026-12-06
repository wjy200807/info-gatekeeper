'use strict';

/* 读懂了吗
   选话题 → 出三道题 → 点选 → 交卷 → 每题解析 + 出处。 */

const API_BASE = '';
const $ = (id) => document.getElementById(id);

const els = {
  topics: $('quiz-topics'),
  input: $('quiz-input'),
  go: $('quiz-go'),
  status: $('quiz-status'),
  setup: $('quiz-setup'),
  loading: $('quiz-loading'),
  form: $('quiz-form'),
  questions: $('quiz-questions'),
  submit: $('quiz-submit'),
  restart: $('quiz-restart'),
  result: $('quiz-result')
};

const TYPE_NAMES = ['前提', '辨析', '陷阱'];
const KEYS = ['A', 'B', 'C', 'D'];

const state = {
  topic: '',
  questions: [],
  picks: [],
  busy: false
};

function show(el) { if (el) el.hidden = false; }
function hide(el) { if (el) el.hidden = true; }

function setStatus(text) {
  els.status.textContent = text || '';
}

function resetPanels() {
  hide(els.loading);
  hide(els.form);
  hide(els.result);
  show(els.setup);
  els.questions.innerHTML = '';
  els.result.innerHTML = '';
  state.questions = [];
  state.picks = [];
  els.submit.disabled = true;
  els.submit.textContent = '交卷';
}

async function loadQuiz(topic) {
  if (state.busy) return;
  const t = String(topic || '').trim();
  if (!t) {
    setStatus('先选一个话题，或者自己写一个。');
    return;
  }

  state.busy = true;
  state.topic = t;
  setStatus('');
  hide(els.setup);
  show(els.loading);
  els.go.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/api/quiz?topic=${encodeURIComponent(t)}`, {
      headers: { Accept: 'application/json' }
    });
    const data = await res.json();

    if (!data.ok || !Array.isArray(data.questions) || !data.questions.length) {
      hide(els.loading);
      show(els.setup);
      setStatus(data.message || '这次没出成题，换一个话题再试。');
      return;
    }

    state.questions = data.questions;
    state.picks = new Array(data.questions.length).fill(-1);
    hide(els.loading);
    renderQuestions();
    show(els.form);
  } catch (_) {
    hide(els.loading);
    show(els.setup);
    setStatus('网络好像断了，再试一次。');
  } finally {
    state.busy = false;
    els.go.disabled = false;
  }
}

function renderQuestions() {
  els.questions.innerHTML = '';

  state.questions.forEach((q, qi) => {
    const card = document.createElement('article');
    card.className = 'question';

    const head = document.createElement('div');
    head.className = 'question-head';
    const no = document.createElement('span');
    no.className = 'question-no';
    no.textContent = '第 ' + (qi + 1) + ' 题';
    const type = document.createElement('span');
    type.className = 'question-type';
    type.textContent = TYPE_NAMES[qi] || '';
    head.appendChild(no);
    head.appendChild(type);

    const stem = document.createElement('h3');
    stem.className = 'question-stem';
    stem.textContent = q.stem;

    const opts = document.createElement('div');
    opts.className = 'options';

    q.options.forEach((text, oi) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'option';
      btn.dataset.q = String(qi);
      btn.dataset.o = String(oi);

      const key = document.createElement('span');
      key.className = 'option-key';
      key.textContent = KEYS[oi] || String(oi + 1);

      const label = document.createElement('span');
      label.textContent = text;

      btn.appendChild(key);
      btn.appendChild(label);
      btn.addEventListener('click', () => pick(qi, oi));
      opts.appendChild(btn);
    });

    card.appendChild(head);
    card.appendChild(stem);
    card.appendChild(opts);
    els.questions.appendChild(card);
  });

  els.submit.disabled = true;
}

function pick(qi, oi) {
  state.picks[qi] = oi;

  els.questions.querySelectorAll(`.option[data-q="${qi}"]`).forEach((el) => {
    el.classList.toggle('is-picked', Number(el.dataset.o) === oi);
  });

  const done = state.picks.every((p) => p >= 0);
  els.submit.disabled = !done;
}

function grade() {
  const total = state.questions.length;
  let right = 0;

  state.questions.forEach((q, qi) => {
    if (state.picks[qi] === q.answer) right += 1;
  });

  hide(els.form);
  els.result.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'result-summary';
  const score = document.createElement('div');
  score.className = 'score';
  score.innerHTML = `${right} / ${total}<span>题答对</span>`;
  const line = document.createElement('p');
  line.className = 'line';
  line.textContent = summaryLine(right, total);
  box.appendChild(score);
  box.appendChild(line);
  els.result.appendChild(box);

  state.questions.forEach((q, qi) => {
    const correct = state.picks[qi] === q.answer;
    const item = document.createElement('article');
    item.className = 'result-item ' + (correct ? 'is-right' : 'is-wrong');

    const head = document.createElement('div');
    head.className = 'result-head';
    const mark = document.createElement('span');
    mark.className = 'result-mark';
    mark.textContent = correct ? '答对了' : '这题没答对';
    const no = document.createElement('span');
    no.className = 'question-type';
    no.textContent = '第 ' + (qi + 1) + ' 题 · ' + (TYPE_NAMES[qi] || '');
    head.appendChild(mark);
    head.appendChild(no);

    const stem = document.createElement('p');
    stem.className = 'result-stem';
    stem.textContent = q.stem;

    item.appendChild(head);
    item.appendChild(stem);

    if (!correct) {
      const picked = document.createElement('p');
      picked.className = 'result-line';
      picked.innerHTML = `你选的是 <b>${KEYS[state.picks[qi]] || '-'}</b>：${escapeHtml(q.options[state.picks[qi]] || '')}`;
      item.appendChild(picked);
    }

    const ans = document.createElement('p');
    ans.className = 'result-line';
    ans.innerHTML = `正确答案 <b>${KEYS[q.answer] || '-'}</b>：${escapeHtml(q.options[q.answer] || '')}`;
    item.appendChild(ans);

    if (q.why) {
      const why = document.createElement('p');
      why.className = 'result-line';
      why.innerHTML = `<b>为什么：</b>${escapeHtml(q.why)}`;
      item.appendChild(why);
    }

    if (q.source && q.source.url) {
      const a = document.createElement('a');
      a.className = 'result-source';
      a.href = q.source.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = '回到原回答：' + (q.source.title || '查看').slice(0, 26) + ' ↗';
      item.appendChild(a);
    }

    els.result.appendChild(item);
  });

  const again = document.createElement('div');
  again.className = 'quiz-actions';
  const restart = document.createElement('button');
  restart.type = 'button';
  restart.className = 'btn-ghost';
  restart.textContent = '换一个话题再测';
  restart.addEventListener('click', () => {
    resetPanels();
    setStatus('');
    els.input.value = '';
    els.topics.querySelectorAll('.chip').forEach((c) => c.classList.remove('is-active'));
  });
  again.appendChild(restart);
  els.result.appendChild(again);

  show(els.result);
  els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function summaryLine(right, total) {
  if (right === total) return '三题全中。你不是在读字，你是真的在读观点——知道每条说法站在什么前提上。';
  if (right === total - 1) return '差一题。说明你抓住了大部分意思，但还有一处容易被「单方经验」或「个别案例」带走。';
  if (right >= 1) return '对了一半以上。这说明你读到了表面信息，但争论的前提和边界还不够清楚——这恰恰是多数人被标题骗的原因。';
  return '一题都没对。别灰心，这正说明这类内容的陷阱藏得深：它不是错，而是「只对一半」。回头看看每题的解释，比再读十遍答案有用。';
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function bind() {
  els.topics.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      els.topics.querySelectorAll('.chip').forEach((c) => c.classList.remove('is-active'));
      chip.classList.add('is-active');
      els.input.value = '';
      loadQuiz(chip.dataset.topic);
    });
  });

  els.go.addEventListener('click', () => loadQuiz(els.input.value));
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadQuiz(els.input.value);
  });

  els.submit.addEventListener('click', () => {
    if (els.submit.disabled) return;
    grade();
  });

  els.restart.addEventListener('click', () => {
    resetPanels();
    setStatus('');
  });
}

resetPanels();
bind();
