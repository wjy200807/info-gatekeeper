'use strict';

/**
 * 登录态 + 我的记录
 *
 * 独立于 app.js，避免改动既有分析逻辑。
 * 通过 window.IGAuth 暴露给页面使用。
 */

(function () {
  const $ = (id) => document.getElementById(id);

  let current = null; // { name, avatar, uid } | null
  let mockMode = false;

  // ── 请求封装 ──────────────────────────────────────────
  async function api(path, options) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(options && options.body ? { 'Content-Type': 'application/json' } : {}),
        ...((options && options.headers) || {})
      }
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    return { ok: res.ok, status: res.status, data };
  }

  // ── 渲染顶栏 ──────────────────────────────────────────
  function renderSlot() {
    const slot = $('auth-slot');
    if (!slot) return;

    slot.innerHTML = '';

    if (!current) {
      const a = document.createElement('a');
      a.className = 'auth-login';
      a.href = `/api/auth/login?next=${encodeURIComponent(location.pathname)}`;
      a.textContent = '用知乎登录';
      slot.appendChild(a);
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'auth-user';

    const avatar = document.createElement('span');
    avatar.className = 'auth-avatar';
    if (current.avatar) {
      const img = document.createElement('img');
      img.src = current.avatar;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        img.remove();
        avatar.textContent = (current.name || '知')[0];
      };
      avatar.appendChild(img);
    } else {
      avatar.textContent = (current.name || '知')[0];
    }

    const name = document.createElement('span');
    name.className = 'auth-name';
    name.textContent = '已登录 · ' + (current.name || '知乎用户');

    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'auth-logout';
    out.textContent = '退出';
    out.addEventListener('click', async () => {
      out.disabled = true;
      await api('/api/auth/logout', { method: 'POST' });
      current = null;
      renderSlot();
      renderRecordsEntry();
      const modal = $('records-modal');
      if (modal) modal.hidden = true;

      // 知乎开放平台目前没有撤销/解绑接口，退出只结束本站会话，
      // 不代表已在知乎侧解除对本应用的授权。这里如实说明，避免误解。
      const box = $('auth-error');
      if (box) {
        box.textContent = '已退出本应用。如需解除对本应用的授权，请到知乎的账号设置中操作。';
        box.hidden = false;
      }
    });

    wrap.appendChild(avatar);
    wrap.appendChild(name);
    wrap.appendChild(out);
    slot.appendChild(wrap);
  }

  // ── 「我的记录」入口 ──────────────────────────────────
  function renderRecordsEntry() {
    const btn = $('records-open');
    if (!btn) return;
    btn.hidden = !current;
  }

  // ── 记录列表 ──────────────────────────────────────────
  const STATE_TEXT = {
    ok: '依据较充分',
    warn: '建议交叉核对',
    alert: '谨慎对待',
    unknown: '无法判断'
  };

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  async function loadRecords(offset) {
    const list = $('records-list');
    const more = $('records-more');
    if (!list) return;

    const { ok, data } = await api(`/api/records?offset=${offset || 0}&limit=10`);

    if (!ok) {
      if (offset === 0) {
        list.innerHTML = '<p class="records-empty">暂时取不到记录，稍后再试。</p>';
      }
      if (more) more.hidden = true;
      return;
    }

    if (offset === 0) list.innerHTML = '';

    if (!data.items || data.items.length === 0) {
      if (offset === 0) {
        list.innerHTML = '<p class="records-empty">还没有记录。在「信息守门员」里分析一段文字，登录状态下会自动存下来。</p>';
      }
      if (more) more.hidden = true;
      return;
    }

    for (const r of data.items) {
      const row = document.createElement('div');
      row.className = 'records-row';

      const main = document.createElement('div');
      main.className = 'records-main';

      const top = document.createElement('div');
      top.className = 'records-top';
      const badge = document.createElement('span');
      badge.className = 'records-badge';
      badge.textContent = STATE_TEXT[r.state] || '—';
      const time = document.createElement('span');
      time.className = 'records-time';
      time.textContent = fmtTime(r.at);
      top.appendChild(badge);
      top.appendChild(time);

      const excerpt = document.createElement('p');
      excerpt.className = 'records-excerpt';
      excerpt.textContent = r.excerpt || '（无摘要）';

      main.appendChild(top);
      main.appendChild(excerpt);

      if (r.reminder) {
        const rem = document.createElement('p');
        rem.className = 'records-reminder';
        rem.textContent = r.reminder;
        main.appendChild(rem);
      }

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'records-del';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        del.disabled = true;
        const r2 = await api('/api/records/delete', {
          method: 'POST',
          body: JSON.stringify({ id: r.id })
        });
        if (r2.ok) row.remove();
        else del.disabled = false;
      });

      row.appendChild(main);
      row.appendChild(del);
      list.appendChild(row);
    }

    if (more) {
      if (data.isEnd) {
        more.hidden = true;
      } else {
        more.hidden = false;
        more.dataset.offset = String(data.nextOffset);
      }
    }
  }

  // ── 保存一条分析结果 ──────────────────────────────────
  async function saveRecord(payload) {
    if (!current) return { ok: false, reason: 'not_logged_in' };
    return api('/api/records', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  // ── 初始化 ────────────────────────────────────────────
  async function init() {
    const { ok, data } = await api('/api/auth/me');
    if (ok && data.loggedIn) {
      current = data.user;
      mockMode = Boolean(data.mock);
    } else {
      current = null;
    }

    renderSlot();
    renderRecordsEntry();

    if (mockMode) {
      const tip = $('auth-mock-tip');
      if (tip) tip.hidden = false;
    }

    // 登录失败回跳时给出可见提示
    const params = new URLSearchParams(location.search);
    const err = params.get('login_error');
    if (err) {
      const box = $('auth-error');
      if (box) {
        const MAP = {
          state_mismatch: '登录校验没对上，请重新点一次登录。',
          state_cookie_missing: '登录超时了，请再点一次登录。',
          missing_code: '没有拿到授权码，请重新登录。',
          exchange_failed: '换取登录凭证失败，请重试；若反复失败可能是回调地址与登记值不一致。'
        };
        box.textContent = MAP[err] || '登录没有完成，请重试。';
        box.hidden = false;
      }
      // 清掉查询串，避免刷新时反复提示
      params.delete('login_error');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    }

    if (params.get('login') === 'ok') {
      params.delete('login');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    }

    // 打开记录面板
    const openBtn = $('records-open');
    const modal = $('records-modal');
    const closeBtn = $('records-close');
    const moreBtn = $('records-more');

    if (openBtn && modal) {
      openBtn.addEventListener('click', () => {
        modal.hidden = false;
        loadRecords(0);
      });
    }
    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.hidden = true;
      });
    }
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.hidden = true;
      });
    }
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        loadRecords(Number(moreBtn.dataset.offset || 0));
      });
    }
  }

  window.IGAuth = {
    saveRecord,
    get user() {
      return current;
    },
    get loggedIn() {
      return Boolean(current);
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
