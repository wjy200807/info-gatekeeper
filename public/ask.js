'use strict';

(function () {
  const MAX_CHARS = 200;

  const $ = (id) => document.getElementById(id);

  const el = {
    input: $('ask-input'),
    go: $('ask-go'),
    sample: $('ask-sample'),
    count: $('ask-count'),
    stage: $('ask-stage'),
    mirrorOrigin: $('mirror-origin'),
    mirrorAck: $('mirror-ack'),
    mirrorList: $('mirror-list'),
    mirrorInsight: $('mirror-insight'),
    note: $('ask-note'),
    loading: $('ask-loading'),
    error: $('ask-error'),
    errorText: $('ask-error-text')
  };

  const SAMPLES = [
    '我想知道 AI 到底会不会取代程序员',
    '为什么现在年轻人都不爱换工作了',
    '租房押金被扣了到底该不该去要'
  ];

  let busy = false;
  let sampleIndex = 0;

  function updateCount() {
    const n = el.input.value.trim().length;
    el.count.textContent = n + ' / ' + MAX_CHARS;
  }

  function show(node, on) {
    if (node) node.hidden = !on;
  }

  function reset() {
    show(el.stage, false);
    show(el.loading, false);
    show(el.error, false);
    show(el.note, false);
    show(el.mirrorInsight, false);
    el.mirrorList.innerHTML = '';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }


  function copyText(text, btn) {
    const done = () => {
      btn.textContent = '已复制';
      btn.classList.add('is-done');
      setTimeout(() => {
        btn.textContent = '复制';
        btn.classList.remove('is-done');
      }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) {}
    document.body.removeChild(ta);
  }

  function render(data) {
    el.mirrorOrigin.textContent = el.input.value.trim();
    el.mirrorAck.textContent = data.acknowledge || '';
    el.mirrorList.innerHTML = '';

    (data.questions || []).forEach((item, i) => {
      const li = document.createElement('li');
      li.className = 'mirror-item';
      li.style.animationDelay = (i * 110) + 'ms';

      const meta = [];
      if (item.where) meta.push('<span>' + escapeHtml(item.where) + '</span>');
      if (item.scene) meta.push('<span>' + escapeHtml(item.scene) + '</span>');

      li.innerHTML =
        '<div class="mirror-q"><span class="mirror-index">问法 ' + (i + 1) + '</span>' + escapeHtml(item.q) +
        '<button class="mirror-copy" type="button">复制</button></div>' +
        (meta.length ? '<div class="mirror-meta">' + meta.join('') + '</div>' : '');

      const copyBtn = li.querySelector('.mirror-copy');
      copyBtn.addEventListener('click', () => {
        copyText(item.q, copyBtn);
      });

      el.mirrorList.appendChild(li);
    });

    if (data.insight) {
      el.mirrorInsight.textContent = data.insight;
      show(el.mirrorInsight, true);
    } else {
      show(el.mirrorInsight, false);
    }

    show(el.stage, true);
  }

  async function run() {
    if (busy) return;
    const text = el.input.value.trim();
    if (!text) {
      el.input.focus();
      return;
    }
    if (text.length < 4) {
      showError('再多写几个字，让工具知道你想问什么。');
      return;
    }

    busy = true;
    el.go.disabled = true;
    el.go.textContent = '正在擦亮…';
    reset();
    show(el.loading, true);

    try {
      const resp = await fetch('./api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      const json = await resp.json();

      show(el.loading, false);

      if (!json || !json.ok) {
        showError((json && json.message) || '这次没改写出来，再试一次。');
        if (json && json.error === 'no_key') {
          show(el.note, true);
          el.note.textContent = '这个环境还没配置模型，改写功能要等服务端配好 Key。';
        }
        return;
      }
      render(json.data);
    } catch (err) {
      show(el.loading, false);
      showError('没连上服务，稍后再试。');
    } finally {
      busy = false;
      el.go.disabled = false;
      el.go.textContent = '把我的问题擦亮';
    }
  }

  function showError(msg) {
    el.errorText.textContent = msg;
    show(el.error, true);
  }

  el.go.addEventListener('click', run);

  el.sample.addEventListener('click', () => {
    el.input.value = SAMPLES[sampleIndex % SAMPLES.length];
    sampleIndex += 1;
    updateCount();
    el.input.focus();
  });

  el.input.addEventListener('input', updateCount);

  el.input.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      run();
    }
  });

  updateCount();
})();
