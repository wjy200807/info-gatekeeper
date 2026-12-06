'use strict';

/**
 * 评论区侦查 —— 前端
 *
 * 和其它工具一样：所有判断都在服务端做，这里只负责提交和渲染。
 * 一条原则：模型没给出的东西不要在页面上编出来，该空就空着。
 */

(function () {
  const $ = (id) => document.getElementById(id);

  const KIND_LABEL = {
    discuss: '在讨论',
    fight: '在吵架',
    spam: '复读/刷量',
    chat: '闲聊'
  };
  const KIND_ORDER = ['discuss', 'fight', 'spam', 'chat'];

  let lastData = null;
  let filter = 'all';
  let busy = false;

  // ── 输入方式切换 ──────────────────────────────────────
  function selectTab(which) {
    const paste = which === 'paste';
    $('tab-paste').setAttribute('aria-selected', String(paste));
    $('tab-url').setAttribute('aria-selected', String(!paste));
    $('pane-paste').hidden = !paste;
    $('pane-url').hidden = paste;
    updateCount();
  }

  function activeTab() {
    return $('tab-paste').getAttribute('aria-selected') === 'true' ? 'paste' : 'url';
  }

  // ── 提示条 ────────────────────────────────────────────
  function note(message, isError) {
    const box = $('cm-note');
    if (!message) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.textContent = message;
    box.classList.toggle('is-error', Boolean(isError));
    box.hidden = false;
  }

  // ── 本地估算条数，给用户一个即时反馈 ──────────────────
  function roughCount(text) {
    return String(text || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^(赞同|回复|举报|展开|收起|分享|更多|点赞|踩|查看全部|作者|编辑|删除)\s*\d*$/.test(l))
      .filter((l) => !/^\d+\s*条回复$/.test(l))
      .filter((l) => !/^\d+\s*(人赞同|人赞|赞同|赞)$/.test(l)).length;
  }

  function updateCount() {
    const el = $('cm-count');
    if (activeTab() !== 'paste') {
      el.textContent = '';
      return;
    }
    const n = roughCount($('cm-text').value);
    el.textContent = n ? `大约 ${n} 条` : '';
  }

  // ── 渲染：总览 ────────────────────────────────────────
  
  function renderPlaza(data) {
    const plaza = $('cm-plaza');
    if (!plaza) return;
    plaza.innerHTML = '';
    const groups = {};
    for (const it of data.items) {
      const k = it.kind || 'chat';
      (groups[k] = groups[k] || []).push(it);
    }
    const labels = { discuss: '在讨论', fight: '在吵架', spam: '复读刷量', chat: '闲聊' };
    for (const k of KIND_ORDER) {
      const items = groups[k] || [];
      if (!items.length) continue;
      const zone = document.createElement('div');
      zone.className = 'cm-zone k-' + k;
      const dots = document.createElement('div');
      dots.className = 'cm-dots';
      for (const it of items) {
        const d = document.createElement('i');
        d.className = 'cm-dot';
        d.style.left = (10 + Math.random() * 80) + '%';
        d.style.top = (14 + Math.random() * 62) + '%';
        d.title = (it.content || '').slice(0, 40);
        dots.appendChild(d);
      }
      const label = document.createElement('span');
      label.className = 'cm-zone-label';
      label.textContent = (labels[k] || k) + ' · ' + items.length;
      zone.appendChild(dots);
      zone.appendChild(label);
      plaza.appendChild(zone);
    }
  }

function renderOverview(data, fallback, fallbackReason) {
    const total = data.items.length;
    $('cm-head').textContent = data.verdict || (fallback ? '只做了重复检测' : '分析完成');

    const focus = $('cm-focus');
    if (data.focus) {
      focus.textContent = '争的是：' + data.focus;
      focus.hidden = false;
    } else if (fallback) {
      const why = {
        no_key: '这个版本还没接上模型，分类用的是本地规则，只能做粗判。重复检测不受影响。',
        upstream_error: '模型这次没返回，分类用的是本地规则。重复检测不受影响。'
      };
      focus.textContent = why[fallbackReason] || '分类用的是本地规则，只能做粗判。';
      focus.hidden = false;
    } else {
      focus.hidden = true;
    }

    renderPlaza(data);

    const bar = $('cm-bar');
    const legend = $('cm-legend');
    bar.innerHTML = '';
    legend.innerHTML = '';

    for (const k of KIND_ORDER) {
      const n = data.counts[k] || 0;
      if (n > 0) {
        const seg = document.createElement('span');
        seg.className = 'k-' + k;
        seg.style.width = (n / total * 100).toFixed(2) + '%';
        bar.appendChild(seg);
      }
      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.className = 'cm-dot k-' + k;
      li.appendChild(dot);
      li.appendChild(document.createTextNode(
        `${KIND_LABEL[k]} ${n} 条（${total ? Math.round(n / total * 100) : 0}%）`
      ));
      legend.appendChild(li);
    }
  }

  // ── 渲染：重复簇 ──────────────────────────────────────
  function renderClusters(clusters) {
    const wrap = $('cm-clusters');
    const list = $('cm-cluster-list');
    list.innerHTML = '';

    if (!clusters || !clusters.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    for (const cl of clusters) {
      const box = document.createElement('div');
      box.className = 'cm-cluster';

      const head = document.createElement('div');
      head.className = 'cm-cluster-head';

      const size = document.createElement('span');
      size.className = 'cm-cluster-size';
      size.textContent = `${cl.size} 条高度相似`;
      head.appendChild(size);

      const sim = document.createElement('span');
      sim.className = 'cm-sim';
      sim.textContent = `相似度 ${Math.round(cl.similarity * 100)}%`;
      head.appendChild(sim);

      const where = document.createElement('span');
      where.className = 'cm-cluster-authors';
      where.textContent = '第 ' + cl.idxs.map((i) => i + 1).join('、') + ' 条';
      head.appendChild(where);

      box.appendChild(head);

      const sample = document.createElement('p');
      sample.className = 'cm-cluster-sample';
      sample.textContent = '「' + cl.sample + '」';
      box.appendChild(sample);

      if (cl.authors && cl.authors.length) {
        const au = document.createElement('p');
        au.className = 'cm-cluster-authors';
        au.textContent = '涉及：' + cl.authors.join('、');
        box.appendChild(au);
      }

      list.appendChild(box);
    }
  }

  // ── 渲染：逐条 ────────────────────────────────────────
  function renderList(data) {
    const ul = $('cm-list');
    const empty = $('cm-list-empty');
    ul.innerHTML = '';

    const worth = new Set(data.worthReading || []);
    const skip = new Set(data.skippable || []);
    const shown = data.items.filter((it) => filter === 'all' || it.kind === filter);

    empty.hidden = shown.length > 0;

    for (const it of shown) {
      const li = document.createElement('li');
      li.className = 'cm-item';

      const kind = document.createElement('span');
      kind.className = 'cm-kind k-' + it.kind;
      kind.textContent = KIND_LABEL[it.kind] || it.kind;
      li.appendChild(kind);

      const body = document.createElement('div');

      const text = document.createElement('p');
      text.className = 'cm-body-text';
      text.textContent = it.content;
      if (worth.has(it.idx)) {
        const f = document.createElement('span');
        f.className = 'cm-flag';
        f.textContent = '值得看';
        text.appendChild(f);
      }
      if (skip.has(it.idx)) {
        const f = document.createElement('span');
        f.className = 'cm-flag';
        f.textContent = '可跳过';
        text.appendChild(f);
      }
      body.appendChild(text);

      const metaBits = [];
      metaBits.push('第 ' + (it.idx + 1) + ' 条');
      if (it.author) metaBits.push(it.author);
      if (Number.isFinite(it.likes) && it.likes > 0) metaBits.push(it.likes + ' 赞');
      const meta = document.createElement('p');
      meta.className = 'cm-meta';
      meta.textContent = metaBits.join(' · ');
      body.appendChild(meta);

      if (it.why) {
        const why = document.createElement('p');
        why.className = 'cm-why';
        // 本地重复检测覆盖了模型判断时，把模型原本的判断一并说明，便于对照
        const overridden =
          it.cluster !== null && it.modelKind && it.modelKind !== 'spam'
            ? `${it.why}（模型原判「${KIND_LABEL[it.modelKind]}」，以本地重复检测为准）`
            : it.why;
        why.textContent = overridden;
        body.appendChild(why);
      }

      li.appendChild(body);
      ul.appendChild(li);
    }
  }

  function render(payload) {
    const data = payload.data;
    lastData = data;

    if (!data || !data.items || !data.items.length) {
      $('cm-result').hidden = true;
      return;
    }

    renderOverview(data, payload.fallback, payload.fallbackReason);
    renderClusters(data.clusters);

    const sub = [];
    sub.push(`共 ${data.items.length} 条`);
    if (payload.source === 'api') sub.push('来自开放平台「本人内容评论」接口');
    else sub.push('来自粘贴内容');
    $('cm-list-sub').textContent = sub.join(' · ');

    renderList(data);
    $('cm-result').hidden = false;
  }

  // ── 提交 ──────────────────────────────────────────────
  async function run() {
    if (busy) return;

    const body = {};
    if (activeTab() === 'paste') {
      const text = $('cm-text').value.trim();
      if (roughCount(text) < 3) {
        note('至少要 3 条评论才看得出门道，一行一条贴进来。', true);
        return;
      }
      body.text = text;
    } else {
      const url = $('cm-url').value.trim();
      if (!url) {
        note('把你自己那条内容的知乎链接贴进来。', true);
        return;
      }
      body.url = url;
    }

    busy = true;
    note('');
    $('cm-go').disabled = true;
    $('cm-go').textContent = '侦查中…';

    try {
      const res = await fetch('/api/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body)
      });
      const payload = await res.json();

      if (!payload.ok) {
        note(payload.message || '这次没分析成功，稍后再试。', true);
        $('cm-result').hidden = true;
        return;
      }

      if (payload.message) note(payload.message, false);
      if (!payload.data) {
        $('cm-result').hidden = true;
        return;
      }
      render(payload);
    } catch (_) {
      note('网络没通，稍后再试一次。', true);
    } finally {
      busy = false;
      $('cm-go').disabled = false;
      $('cm-go').textContent = '开始侦查';
    }
  }

  // ── 示例：一段构造的评论区，用来说明四类长什么样 ───────
  const SAMPLE = [
    '陈路：这个数字的口径是什么？我在统计局年鉴里没找到同样的分类',
    '沈翊：楼上问得对。我查了，2023 版把这一项拆成了两项，所以对不上',
    '赵时予：原文第三段和第五段互相矛盾，前面说样本 1200，后面又说 800',
    '孟昭：你懂个屁，看都没看懂就来杠，键盘侠',
    '周奉：笑死，一股民科味，建议先去读个本科',
    '林晚：这个工具真的太好用了，强烈推荐大家都去试试！',
    '顾青：这个工具真的太好用了，强烈推荐大家都去试试',
    '韩叙：这个工具真的太好用了！强烈推荐大家去试试',
    '苏棠：同意',
    '叶知：哈哈哈哈',
    '裴宴：补充一个反例，去年某地的数据反而是下降的，和这个结论相反',
    '程砚：虽然不同意结论，但作者给的三条依据里第二条确实站得住'
  ].join('\n');

  // ── 绑定 ──────────────────────────────────────────────
  function bind() {
    $('tab-paste').addEventListener('click', () => selectTab('paste'));
    $('tab-url').addEventListener('click', () => selectTab('url'));
    $('cm-go').addEventListener('click', run);
    $('cm-text').addEventListener('input', updateCount);

    $('cm-sample').addEventListener('click', () => {
      selectTab('paste');
      $('cm-text').value = SAMPLE;
      updateCount();
      note('');
      $('cm-text').focus();
    });

    for (const btn of $('cm-filters').querySelectorAll('.cm-filter')) {
      btn.addEventListener('click', () => {
        filter = btn.getAttribute('data-k');
        for (const other of $('cm-filters').querySelectorAll('.cm-filter')) {
          other.setAttribute('aria-pressed', String(other === btn));
        }
        if (lastData) renderList(lastData);
      });
    }

    $('cm-url').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
