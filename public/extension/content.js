/* 知乎信息守门员 · 查这句
 * 在知乎网页里选中一段话 → 浮出小按钮 → 调信息守门员接口 → 就地给结论。
 *
 * 用 Shadow DOM 包住所有 UI，避免被知乎页面的样式污染。
 */
(function () {
  'use strict';

  var API = 'https://gatekeeper-360108-14-1550850253.sh.run.tcloudbase.com/api/analyze';
  var COMMENT_API = API.replace('/analyze', '/comments');
  var MIN_CHARS = 20;
  var MAX_CHARS = 3000;

  var host = null;
  var root = null;
  var btnEl = null;
  var commentBtnEl = null;
  var scanBtnEl = null;
  var panelEl = null;
  var currentText = '';

  function buildUI() {
    if (host) return;

    host = document.createElement('div');
    host.id = 'kanshan-gatekeeper-ext';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;top:0;width:0;height:0;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = [
      '<style>',
      ':host{all:initial}',
      '.q-btn{position:fixed;display:none;align-items:center;gap:6px;padding:7px 13px;',
      '  background:#0f172a;color:#fff;border:none;border-radius:999px;cursor:pointer;',
      '  font:600 13px/1.2 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;',
      '  box-shadow:0 8px 24px rgba(2,6,23,.35);transform:translate(-50%,-100%);}',
      '.q-btn:hover{background:#1e293b}',
      '.q-btn.on{display:flex}',
      '.q-btn-scan{background:#4c1d95}',
      '.q-btn-scan:hover{background:#5b21b6}',
      '.q-btn-comments{background:#4c1d95}',
      '.q-btn-comments:hover{background:#5b21b6}',
      '.q-mark{width:18px;height:18px;border-radius:6px;background:#2563eb;display:flex;',
      '  align-items:center;justify-content:center;font-size:11px;font-weight:700}',
      '.q-panel{position:fixed;width:360px;max-height:70vh;overflow-y:auto;display:none;',
      '  background:#fff;color:#111827;border-radius:16px;padding:18px 18px 16px;',
      '  box-shadow:0 24px 60px rgba(15,23,42,.28);',
      '  font:400 13px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;}',
      '.q-panel.on{display:block}',
      '.q-close{position:absolute;right:12px;top:12px;width:24px;height:24px;border:none;',
      '  background:#f1f5f9;border-radius:8px;cursor:pointer;color:#64748b;font-size:14px;line-height:1}',
      '.q-badge{display:inline-block;padding:4px 11px;border-radius:999px;font-size:12px;font-weight:600}',
      '.q-badge.ok{background:#e8f6ee;color:#1f9254}',
      '.q-badge.warn{background:#fdf4e3;color:#9a6700}',
      '.q-badge.alert{background:#fdeceb;color:#c0392b}',
      '.q-badge.unknown{background:#eef0f2;color:#5c6269}',
      '.q-rem{margin:9px 0 14px;font-size:14px;font-weight:600;color:#111827;line-height:1.6}',
      '.q-row{display:flex;justify-content:space-between;padding:7px 0;border-top:1px solid #eef2f6;font-size:13px}',
      '.q-row b{font-weight:600;color:#111827}',
      '.q-note{margin-top:12px;font-size:11px;color:#94a3b8;line-height:1.6}',
      '.q-loading{padding:6px 0 2px;color:#5c6269}',
      '.q-tip{margin:8px 0 0;font-size:12px;color:#92400e;background:#fef3c7;border-radius:8px;padding:7px 10px}',
      '.q-actions{margin-top:10px}',
      '.q-more{font-size:12.5px;color:#2563eb;text-decoration:none}',
      '.q-err{padding:6px 0 2px;color:#b42318}',
      '.q-spin{display:inline-block;width:13px;height:13px;border:2px solid #cbd5e1;',
      '  border-top-color:#2563eb;border-radius:50%;animation:s .8s linear infinite;vertical-align:-2px;margin-right:7px}',
      '@keyframes s{to{transform:rotate(1turn)}}',
      '</style>',
      '<button class="q-btn q-btn-inspect" type="button"><span class="q-mark">守</span><span>查这句</span></button>',
      '<button class="q-btn q-btn-comments" type="button"><span class="q-mark">评</span><span>看评论</span></button>',
      '<button class="q-btn q-btn-scan" type="button"><span class="q-mark">扫</span><span>扫评论</span></button>',
      '<div class="q-panel">',
      '  <button class="q-close" type="button">✕</button>',
      '  <div class="q-body"></div>',
      '</div>'
    ].join('');

    document.documentElement.appendChild(host);
    btnEl = root.querySelector('.q-btn-inspect');
    commentBtnEl = root.querySelector('.q-btn-comments');
    panelEl = root.querySelector('.q-panel');
    root.querySelector('.q-close').addEventListener('click', hidePanel);
    btnEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
    btnEl.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      runAnalyze();
    });
    if (commentBtnEl) {
      commentBtnEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
      commentBtnEl.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        runComments();
      });
    }
    scanBtnEl = root.querySelector('.q-btn-scan');
    if (scanBtnEl) {
      scanBtnEl.addEventListener('mousedown', function (e) { e.preventDefault(); });
      scanBtnEl.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        runScan();
      });
    }
  }

  function hideButton() {
    if (btnEl) btnEl.classList.remove('on');
    if (commentBtnEl) commentBtnEl.classList.remove('on');
    if (scanBtnEl) scanBtnEl.classList.remove('on');
  }

  function hidePanel() {
    if (panelEl) panelEl.classList.remove('on');
  }

  function hostSize() {
    return { vw: window.innerWidth, vh: window.innerHeight };
  }

  function showButton(x, y) {
    var s = hostSize();
    var bx = Math.min(Math.max(x, 56), Math.max(56, s.vw - 246));
    var by = y - 12;
    if (by < 56) by = 56;
    btnEl.style.left = bx + 'px';
    btnEl.style.top = by + 'px';
    btnEl.classList.add('on');
    if (commentBtnEl) {
      commentBtnEl.style.left = (bx + 96) + 'px';
      commentBtnEl.style.top = by + 'px';
      commentBtnEl.classList.add('on');
    }
    if (scanBtnEl) {
      scanBtnEl.style.left = (bx + 192) + 'px';
      scanBtnEl.style.top = by + 'px';
      scanBtnEl.classList.add('on');
    }
  }

  function runComments() {
    hideButton();
    var sel = window.getSelection();
    var rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : { left: 200, top: 200, width: 0, bottom: 200 };
    var text = String(sel ? sel.toString() : '').trim();
    placePanel(rect.left + rect.width / 2, rect.bottom);
    panelEl.classList.add('on');
    if (text.length < MIN_CHARS) {
      panelEl.querySelector('.q-body').innerHTML =
        '<p class="q-err">选中的字太少（不到 ' + MIN_CHARS + ' 个字）。</p>' +
        '<p class="q-note">用鼠标把几条评论一起选上，再点「看评论」；或者直接点「扫评论」让它自己抓整页。</p>';
      return;
    }
    requestComments(text.slice(0, 8000));
  }

  function runScan() {
    hidePanel();
    var list = collectComments();
    var sel = window.getSelection();
    var rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    var cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    var cy = rect ? rect.bottom : Math.max(80, window.innerHeight / 2 - 140);
    placePanel(cx, cy);
    panelEl.classList.add('on');
    if (list.length < 3) {
      panelEl.querySelector('.q-body').innerHTML =
        '<p class="q-err">没在这个页面上找到评论区。</p>' +
        '<p class="q-note">先往下滚动让评论加载出来（必要时点一下「查看全部评论」或「展开更多回复」），再点一次「扫评论」。实在不行就手动选中几条评论复制。</p>';
      return;
    }
    requestComments(list.join('\n'));
  }

  function requestComments(text) {
    var body = panelEl.querySelector('.q-body');
    body.innerHTML = '<p class="q-loading"><span class="q-spin"></span>正在数这些人…</p>';

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 95000);

    fetch(COMMENT_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text }),
      signal: ctrl.signal
    })
      .then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
      .then(function (json) {
        clearTimeout(timer);
        if (!json || !json.ok || !json.data) throw new Error(json && json.message ? json.message : 'failed');
        renderComments(body, json.data, json.fallback);
      })
      .catch(function (err) {
        clearTimeout(timer);
        var why = err && err.name === 'AbortError'
          ? '这一次算得太慢（超过 95 秒），再点一次试试。'
          : '没连上服务：' + (err && err.message ? err.message : '网络错误');
        body.innerHTML = '<p class="q-err">' + esc(why) + '</p>';
      });
  }

  // 从当前页面里把评论区捞出来：多套选择器兜底，捞不到就空手返回
  function collectComments() {
    var selectors = [
      '[data-testid="comment-item"]',
      '.CommentItemV2',
      '.CommentItem',
      '[class*="CommentItem"]',
      '[class*="comment-item"]',
      '[class*="CommentList"] > div',
      '.CommentContent'
    ];
    var nodes = [];
    for (var s = 0; s < selectors.length; s += 1) {
      var found = document.querySelectorAll(selectors[s]);
      if (found.length >= 3) {
        nodes = Array.prototype.slice.call(found, 0, 90);
        break;
      }
    }
    var out = [];
    var seen = {};
    for (var i = 0; i < nodes.length && out.length < 80; i += 1) {
      var el = nodes[i];
      var textEl = el.querySelector('[class*="Content"], [class*="content"]') || el;
      var authorEl = el.querySelector('[class*="Author"], [class*="author"], [class*="Name"]');
      var text = String(textEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length < 4) continue;
      var author = authorEl ? String(authorEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 18) : '';
      if (author && text.indexOf(author) === 0) text = text.slice(author.length).trim();
      var key = text.slice(0, 40);
      if (seen[key]) continue;
      seen[key] = 1;
      out.push((author ? author + '：' : '') + text.slice(0, 220));
    }
    return out;
  }

  function renderComments(body, data, fallback) {
    var labels = { discuss: '在讨论', fight: '在吵架', spam: '复读刷量', chat: '闲聊' };
    var html = '';
    html += '<span class="q-badge ' + (fallback ? 'warn' : 'ok') + '">' + (fallback ? '本地粗判' : '分析完成') + '</span>';
    if (data.verdict) html += '<p class="q-rem">' + esc(data.verdict) + '</p>';
    if (data.focus) html += '<div class="q-row"><span>争的是</span><b>' + esc(data.focus) + '</b></div>';
    var order = ['discuss', 'fight', 'spam', 'chat'];
    var counts = data.counts || {};
    for (var i = 0; i < order.length; i += 1) {
      var k = order[i];
      var n = counts[k] || 0;
      if (!n) continue;
      html += '<div class="q-row"><span>' + labels[k] + '</span><b>' + n + ' 条</b></div>';
    }
    var cluster = (data.clusters && data.clusters[0]) || null;
    if (cluster) {
      var clSize = cluster.size || (cluster.idxs ? cluster.idxs.length : 0);
      html += '<p class="q-tip">有 ' + clSize + ' 条高度重复，相似度 ' + Math.round((cluster.similarity || 0) * 100) + '%</p>';
    }
    html += '<div class="q-actions"><a class="q-more" href="https://gatekeeper-360108-14-1550850253.sh.run.tcloudbase.com/comments.html" target="_blank" rel="noopener">看完整侦查 →</a></div>';
    body.innerHTML = html;
  }

  function placePanel(x, y) {
    var s = hostSize();
    var w = 360;
    var left = Math.min(Math.max(16, x - w / 2), s.vw - w - 16);
    var top = Math.min(Math.max(16, y + 18), s.vh - 260);
    panelEl.style.left = left + 'px';
    panelEl.style.top = top + 'px';
  }

  function readSelection() {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    var text = String(sel.toString() || '').trim();
    if (text.length < MIN_CHARS) return null;
    if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS);
    var rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;
    return { text: text, x: rect.left + rect.width / 2, y: rect.top };
  }

  function onMouseUp() {
    if (!btnEl) return;
    // 点自己家的浮层时不要重复触发
    setTimeout(function () {
      var picked = readSelection();
      if (!picked) { hideButton(); return; }
      currentText = picked.text;
      showButton(picked.x, picked.y);
    }, 10);
  }

  function runAnalyze() {
    hideButton();
    var sel = window.getSelection();
    var rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : { left: 200, top: 200 };
    placePanel(rect.left + rect.width / 2, rect.bottom);
    panelEl.classList.add('on');

    var body = panelEl.querySelector('.q-body');
    body.innerHTML = '<p class="q-loading"><span class="q-spin"></span>正在看这段字…</p>';

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 40000);

    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: currentText }),
      signal: ctrl.signal
    })
      .then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
      .then(function (json) {
        clearTimeout(timer);
        if (!json || !json.ok || !json.result) throw new Error(json && json.error ? json.error : 'failed');
        render(body, json.result, json.fallback);
      })
      .catch(function (err) {
        clearTimeout(timer);
        var msg = err && err.name === 'AbortError' ? '这次太慢了，没等到结果。' : '没连上服务，稍后再试。';
        body.innerHTML = '<p class="q-loading">' + msg + '</p>';
      });
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function render(body, data, fallback) {
    var state = data.state || 'unknown';
    var textMap = { ok: '依据较充分', warn: '建议交叉核对', alert: '谨慎对待', unknown: '无法判断' };
    var html = '';
    html += '<span class="q-badge ' + state + '">' + (textMap[state] || '无法判断') + '</span>';
    html += '<p class="q-rem">' + esc(data.reminder || '') + '</p>';
    html += '<div class="q-row"><span>内容性质</span><b>' + esc(data.nature || '—') + '</b></div>';
    html += '<div class="q-row"><span>证据充分度</span><b>' + esc(data.evidence || '—') + '</b></div>';
    html += '<div class="q-row"><span>可信度建议</span><b>' + esc(data.credibility || '—') + '</b></div>';
    html += '<p class="q-note">' + (fallback ? '服务暂时连不上，这是预置样例。' : '由 DeepSeek 分析，仅供参考。') + '</p>';
    body.innerHTML = html;
  }

  function onDocMouseDown(e) {
    if (!host) return;
    // 点在别处：收起按钮与面板（点浮层内部不算）
    if (e.composedPath && e.composedPath().indexOf(host) !== -1) return;
    hideButton();
  }

  function onKey(e) {
    if (e.key === 'Escape') { hideButton(); hidePanel(); }
  }

  function init() {
    buildUI();
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', hideButton, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
