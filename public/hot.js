'use strict';

/* 热搜星空
   两级画布：
   1. 星空——每颗大星是一条热搜；
   2. 星团——点进去之后，这颗星挪到中间，四周长出小星（相关回答）和连线；
   点小星，从底下滑出「看山抱着星星」的列表。 */

const API_BASE = '';
const $ = (id) => document.getElementById(id);

const els = {
  canvas: $('sky'),
  skyView: $('sky-view'),
  clusterView: $('cluster-view'),
  hotStars: $('hot-stars'),
  topicStars: $('topic-stars'),
  branches: $('branches'),
  clusterCenter: $('cluster-center'),
  clusterTitle: $('cluster-title'),
  clusterBack: $('cluster-back'),
  clusterHint: $('cluster-hint'),
  panel: $('star-panel'),
  panelTitle: $('panel-title'),
  panelKicker: $('panel-kicker'),
  panelList: $('panel-list'),
  panelNote: $('panel-note'),
  panelClose: $('panel-close'),
  hint: $('hint'),
  status: $('status'),
  refreshHot: $('refresh-hot'),
  refreshTopics: $('refresh-topics')
};

const state = {
  hot: [],
  hotAll: [],
  topics: [],
  topicAll: [],
  currentItem: null,
  width: window.innerWidth,
  height: Math.max(window.innerHeight - 60, 420)
};

/* 从池子里随机挑 n 个：每次「换一批」都能看到不一样的东西 */
function pickRandom(list, n) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr.slice(0, Math.min(n, arr.length));
}

/* ── 夜空背景 ─────────────────────────────────────────── */

const sky = { ctx: null, raf: 0, stars: [], shooting: [] };

function resizeCanvas() {
  const canvas = els.canvas;
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(state.width * dpr);
  canvas.height = Math.floor(state.height * dpr);
  canvas.style.width = state.width + 'px';
  canvas.style.height = state.height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sky.ctx = ctx;
  buildStars();
}

function buildStars() {
  const area = state.width * state.height;
  const count = Math.max(90, Math.min(260, Math.round(area / 9000)));
  sky.stars = Array.from({ length: count }, () => ({
    x: Math.random() * state.width,
    y: Math.random() * state.height,
    r: Math.random() * 1.3 + 0.35,
    base: Math.random() * 0.55 + 0.25,
    speed: Math.random() * 0.0016 + 0.0006,
    phase: Math.random() * Math.PI * 2
  }));
  sky.shooting = [];
}

function spawnShooting() {
  if (Math.random() > 0.012) return;
  const fromLeft = Math.random() > 0.5;
  sky.shooting.push({
    x: fromLeft ? -60 : state.width + 60,
    y: Math.random() * state.height * 0.55,
    vx: (fromLeft ? 1 : -1) * (5 + Math.random() * 3),
    vy: 1.4 + Math.random() * 1.2,
    life: 1
  });
}

function drawSky(t) {
  const ctx = sky.ctx;
  if (!ctx) return;
  ctx.clearRect(0, 0, state.width, state.height);

  for (const s of sky.stars) {
    const tw = Math.sin(t * s.speed * 1000 + s.phase) * 0.35 + 0.65;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(214, 231, 255, ${(s.base * tw).toFixed(3)})`;
    ctx.fill();
  }

  spawnShooting();
  for (let i = sky.shooting.length - 1; i >= 0; i -= 1) {
    const m = sky.shooting[i];
    m.x += m.vx;
    m.y += m.vy;
    m.life -= 0.012;
    if (m.life <= 0) {
      sky.shooting.splice(i, 1);
      continue;
    }
    const grad = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * 12, m.y - m.vy * 12);
    grad.addColorStop(0, `rgba(255, 255, 255, ${m.life * 0.9})`);
    grad.addColorStop(1, 'rgba(150, 200, 255, 0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(m.x - m.vx * 12, m.y - m.vy * 12);
    ctx.stroke();
  }

  sky.raf = requestAnimationFrame(drawSky);
}

/* ── 布局 ─────────────────────────────────────────────── */

function ellipsePositions(count) {
  const cx = state.width / 2;
  const cy = state.height * 0.48;
  const rx = Math.min(state.width * 0.33, 560);
  const ry = Math.min(state.height * 0.32, 340);
  const start = -Math.PI / 2;
  return Array.from({ length: count }, (_, i) => {
    const angle = start + (Math.PI * 2 * i) / count;
    return {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
      angle
    };
  });
}

function clusterCenter() {
  return { x: state.width / 2, y: state.height * 0.42 };
}

/* ── 视图切换 ─────────────────────────────────────────── */

function showView(name) {
  const isCluster = name === 'cluster';
  els.skyView.classList.toggle('is-active', !isCluster);
  els.clusterView.classList.toggle('is-active', isCluster);
}

/* ── 大星：热搜 ───────────────────────────────────────── */

function shortTitle(title, max) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function renderHotStars() {
  const host = els.hotStars;
  host.innerHTML = '';
  state.hot = pickRandom(state.hotAll, 6);
  if (!state.hot.length) return;

  const positions = ellipsePositions(state.hot.length);

  state.hot.forEach((item, i) => {
    const pos = positions[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hot-star';
    btn.style.left = pos.x + 'px';
    btn.style.top = pos.y + 'px';
    btn.style.animationDelay = (i * 90 + 120) + 'ms';
    const scale = i === 0 ? 1.24 : 1.02;
    btn.style.setProperty('--halo', Math.round(84 * scale) + 'px');
    btn.style.setProperty('--core', Math.round(13 * scale) + 'px');
    btn.dataset.index = String(i);
    btn.setAttribute('aria-label', `热搜第 ${i + 1} 条：${item.title}`);

    const label = document.createElement('span');
    label.className = 'star-label';
    label.textContent = shortTitle(item.title, 26);
    btn.appendChild(label);

    btn.addEventListener('click', () => openHot(i));
    host.appendChild(btn);
  });
}

/* ── 点大星：换到星团视图 ─────────────────────────────── */

async function openHot(index) {
  const item = state.hot[index];
  if (!item) return;

  state.currentItem = item;
  state.topics = [];
  els.topicStars.innerHTML = '';
  els.branches.innerHTML = '';
  els.clusterTitle.textContent = item.title || '';
  closePanel();
  showView('cluster');
  await loadRelated(item, false);
}

async function loadRelated(item, force) {
  els.clusterHint.textContent = '正在把这条热搜下面的话捞出来…';
  if (els.refreshTopics) els.refreshTopics.disabled = true;

  try {
    const res = await fetch(
      `${API_BASE}/api/hot/related?title=${encodeURIComponent(item.title)}${force ? '&refresh=1' : ''}`,
      { headers: { Accept: 'application/json' } }
    );
    const data = await res.json();

    if (!data.ok || !Array.isArray(data.answers) || !data.answers.length) {
      els.clusterHint.textContent = data.message || '这条下面暂时没捞到回答，回星空换一颗';
      return;
    }

    state.topicAll = data.answers;
    renderTopics();
    els.clusterHint.textContent = data.cached
      ? `外面 ${data.answers.length} 条回答里挑了几颗小星 · 点一颗看`
      : `刚捞到 ${data.answers.length} 条回答 · 挑了几颗挂上去，点一颗看`;
  } catch (_) {
    els.clusterHint.textContent = '网络好像断了，再点一次试试';
  } finally {
    if (els.refreshTopics) els.refreshTopics.disabled = false;
  }
}

function renderTopics() {
  const center = clusterCenter();
  const host = els.topicStars;
  host.innerHTML = '';
  els.branches.innerHTML = '';

  // 一颗小星 = 一条回答，最多挂 8 颗
  state.topics = pickRandom(state.topicAll, 8);
  const answers = state.topics;
  const count = answers.length;
  if (!count) return;

  const base = -Math.PI / 2 + 0.26;
  const radius = Math.min(state.width * 0.33, 330) - Math.min(state.width * 0.015, 16);

  for (let i = 0; i < count; i += 1) {
    const angle = base + (Math.PI * 2 * i) / count;
    let x = center.x + Math.cos(angle) * radius;
    let y = center.y + Math.sin(angle) * radius;

    x = Math.max(108, Math.min(state.width - 108, x));
    y = Math.max(132, Math.min(center.y + 96, y));

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'topic-star';
    btn.style.left = x + 'px';
    btn.style.top = y + 'px';
    btn.style.animationDelay = (i * 70) + 'ms';
    btn.dataset.index = String(i);
    btn.setAttribute('aria-label', answers[i].title);

    const label = document.createElement('span');
    label.className = 'topic-label';
    const who = answers[i].author ? answers[i].author : '匿名';
    const what = shortTitle(answers[i].excerpt || answers[i].title || '', 14);
    label.textContent = who + '：' + what;
    btn.appendChild(label);

    btn.addEventListener('click', () => openTopic(i));
    host.appendChild(btn);

    drawBranch(center.x, center.y, x, y, i);
  }
}

function drawBranch(x1, y1, x2, y2, index) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const nx = -(y2 - y1) * 0.16;
  const ny = (x2 - x1) * 0.16;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', `M ${x1} ${y1} Q ${mx + nx} ${my + ny} ${x2} ${y2}`);
  path.style.animationDelay = (index * 80) + 'ms';
  els.branches.appendChild(path);
  try {
    path.style.setProperty('--len', Math.ceil(path.getTotalLength()) + 4);
  } catch (_) {
    path.style.setProperty('--len', 420);
  }
}

/* ── 点小星：看山抱着星星的列表 ───────────────────────── */

function openTopic(index) {
  const answer = state.topics[index];
  if (!answer) return;

  els.panelKicker.textContent = '这个话题下面 · 第 ' + (index + 1) + ' 颗小星';
  els.panelTitle.textContent = answer.title || '—';
  els.panelList.innerHTML = '';

  const rows = [answer].concat(state.topics.filter((_, i) => i !== index).slice(0, 4));

  rows.forEach((a, i) => {
    const li = document.createElement('li');
    li.style.animationDelay = (i * 60 + 40) + 'ms';

    const link = document.createElement('a');
    link.className = 'row-title';
    link.href = a.url || '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = a.title || '—';

    const meta = document.createElement('p');
    meta.className = 'row-meta';
    const bits = [];
    if (a.contentType) bits.push(a.contentType);
    if (a.author) bits.push(a.author);
    if (a.votes) bits.push(a.votes + ' 赞');
    meta.textContent = bits.join(' · ');

    const excerpt = document.createElement('p');
    excerpt.className = 'row-excerpt';
    excerpt.textContent = a.excerpt || '';

    li.appendChild(link);
    li.appendChild(meta);
    li.appendChild(excerpt);
    els.panelList.appendChild(li);
  });

  els.panelNote.textContent = '按「这件事下面谁在说」整理，不是按点赞排序；每条都挂着原回答，点标题回知乎看全文。';
  els.panel.hidden = false;
  els.panel.scrollTop = 0;
}

function closePanel() {
  els.panel.hidden = true;
}

function backToSky() {
  closePanel();
  state.topics = [];
  els.topicStars.innerHTML = '';
  els.branches.innerHTML = '';
  els.clusterTitle.textContent = '';
  showView('sky');
}

/* ── 启动 ─────────────────────────────────────────────── */

function applySize() {
  const wrap = document.querySelector('.sky-wrap');
  state.width = wrap ? wrap.clientWidth : window.innerWidth;
  state.height = Math.max((wrap ? wrap.clientHeight : window.innerHeight - 60), 420);
  resizeCanvas();
  if (state.hot.length) {
    renderHotStars();
    if (state.topics.length) renderTopics();
  }
}

async function loadHot(force) {
  els.status.textContent = '';
  if (els.refreshHot) els.refreshHot.disabled = true;
  try {
    const res = await fetch(
      `${API_BASE}/api/hot${force ? '?refresh=1' : ''}`,
      { headers: { Accept: 'application/json' } }
    );
    const data = await res.json();
    if (data.ok && Array.isArray(data.items) && data.items.length) {
      state.hotAll = data.items;
      renderHotStars();
      els.status.textContent = force && !data.cached ? '刚换了一批热搜' : '';
      return;
    }
    els.status.textContent = data.message || '热榜这会儿没拿到，稍后再点一次。';
  } catch (_) {
    els.status.textContent = '热榜这会儿没拿到，检查一下网络再试。';
  } finally {
    if (els.refreshHot) els.refreshHot.disabled = false;
  }
}

function bindGlobal() {
  els.panelClose.addEventListener('click', closePanel);
  els.clusterBack.addEventListener('click', backToSky);

  if (els.refreshHot) {
    els.refreshHot.addEventListener('click', () => {
      closePanel();
      loadHot(true);
    });
  }

  if (els.refreshTopics) {
    els.refreshTopics.addEventListener('click', () => {
      if (state.currentItem) {
        closePanel();
        loadRelated(state.currentItem, true);
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!els.panel.hidden) closePanel();
    else if (els.clusterView.classList.contains('is-active')) backToSky();
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(applySize, 180);
  });
}

function boot() {
  applySize();
  sky.raf = requestAnimationFrame(drawSky);
  bindGlobal();
  loadHot(false);
}

boot();
