const MAX_QUEUE = 500; // верхний лимит очереди
// если сайт на GitHub Pages — обращаемся к внешнему бэкенду
const API = location.hostname.includes('github.io') ? 'https://ТВОЙ-БЭКЕНД.onrender.com' : '';

let queue = [];   // {id, url, title, status, jobId}
let timeline = []; // порядок id
let dragId = null;

const $ = s => document.querySelector(s);

// ---------- парсинг ссылок ----------
// Поддерживаемые платформы: YouTube (вкл. Shorts), Twitch (видео/клипы), VK (видео/клипы), Rutube (видео/shorts)
function parseUrl(raw) {
  const url = raw.trim();
  if (!url) return null;
  let m;
  if ((m = url.match(/(?:youtube\.com\/watch\?[^#]*v=|youtu\.be\/|youtube\.com\/(?:shorts|live|embed)\/)([A-Za-z0-9_-]{11})/)))
    return { platform: 'yt', id: m[1], key: 'yt:' + m[1], url: 'https://www.youtube.com/watch?v=' + m[1] };
  if ((m = url.match(/twitch\.tv\/videos\/(\d+)/)))
    return { platform: 'twitch', id: 'v' + m[1], key: 'tw:v' + m[1], url };
  if ((m = url.match(/(?:clips\.twitch\.tv\/|twitch\.tv\/[\w-]+\/clip\/)([\w-]+)/)))
    return { platform: 'twitch', id: 'clip-' + m[1], key: 'tw:clip-' + m[1], url };
  if ((m = url.match(/(?:vk\.com|vkvideo\.(?:ru|live))\/(?:video|clip|clips)(-?\d+_\d+)/)))
    return { platform: 'vk', id: m[1], key: 'vk:' + m[1], url };
  if ((m = url.match(/rutube\.ru\/(?:video(?:\/private)?|shorts)\/([a-f0-9]{32})/)))
    return { platform: 'rutube', id: m[1], key: 'rt:' + m[1], url };
  if ((m = url.match(/tiktok\.com\/(?:@[\w.]+\/)?video\/(\d+)/)))
    return { platform: 'tiktok', id: m[1], key: 'tt:' + m[1], url };
  if ((m = url.match(/vimeo\.com\/(\d{6,})/)))
    return { platform: 'vimeo', id: m[1], key: 'vi:' + m[1], url };
  if ((m = url.match(/dzen\.ru\/(?:video\/watch\?id=|short-video\/)([\w-]+)/)))
    return { platform: 'zen', id: m[1], key: 'dz:' + m[1], url };
  if ((m = url.match(/coub\.com\/view\/([\w-]+)/)))
    return { platform: 'coub', id: m[1], key: 'cb:' + m[1], url };
  return null;
}

const PLATFORMS = {
  yt:     { name: 'YouTube',  color: '#ff4444', icon: 'yt.svg' },
  twitch: { name: 'Twitch',   color: '#9146ff', icon: 'twitch.svg' },
  vk:     { name: 'VK Видео', color: '#0077ff', icon: 'vk.svg' },
  rutube: { name: 'Rutube',   color: '#0fd47a', icon: 'rutube.svg' },
  tiktok: { name: 'TikTok',   color: '#25f4ee', icon: 'tiktok.svg' },
  vimeo:  { name: 'Vimeo',    color: '#17b3e8', icon: 'vimeo.svg' },
  zen:    { name: 'Дзен',     color: '#c9c9d4', icon: 'zen.svg' },
  coub:   { name: 'Coub',     color: '#9a9aa5', icon: 'coub.svg' },
};

function plIcon(v, size = 20) {
  const pl = PLATFORMS[v.platform];
  return `<img class="pl-icon" src="${pl.icon}" width="${size}" height="${size}" title="${pl.name}" alt="${pl.name}">`;
}

function thumbFor(v) {
  if (v.platform === 'yt') return `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
  if (v.platform === 'demo') return `demo${v.id}.jpg`;
  return PLATFORMS[v.platform].icon;
}

function openPlayer(v) {
  const host = location.hostname;
  let src = null;
  if (v.platform === 'yt') src = `https://www.youtube-nocookie.com/embed/${v.id}?rel=0&autoplay=1`;
  else if (v.platform === 'twitch' && v.id.startsWith('clip-')) src = `https://clips.twitch.tv/embed?clip=${v.id.slice(5)}&parent=${host}&autoplay=true`;
  else if (v.platform === 'twitch') src = `https://player.twitch.tv/?video=${v.id}&parent=${host}&autoplay=true`;
  else if (v.platform === 'rutube') src = `https://rutube.ru/play/embed/${v.id}`;
  else if (v.platform === 'tiktok') src = `https://www.tiktok.com/embed/${v.id}`;
  else if (v.platform === 'vimeo') src = `https://player.vimeo.com/video/${v.id}`;
  else if (v.platform === 'coub') src = `https://coub.com/embed/${v.id}`;
  else if (v.platform === 'demo') src = `demo${v.id}.mp4`;
  if (src) {
    $('#playerModal').classList.add('open');
    $('#playerFrame').src = src;
  } else {
    window.open(v.url, '_blank'); // VK не даёт простого embed — открываем оригинал
  }
}

// ---------- рендер ----------
function render() {
  renderQueue(); renderTimeline(); renderStats();
}
function diskLimitGB() {
  return parseFloat(document.querySelector('#diskLimit').value) || 100;
}
function diskUsedGB() {
  return queue.reduce((a, v) => a + (v.size || 0), 0) / 1e9;
}
function renderStats() {
  $('#statTotal').textContent = queue.length;
  $('#statReady').textContent = queue.filter(v => v.status === 'ready').length;
  $('#statTimeline').textContent = timeline.length;
  $('#queueCounter').textContent = queue.length ? `${queue.length} / ${MAX_QUEUE}` : '';
  const used = diskUsedGB(), limit = diskLimitGB();
  const du = $('#diskUsage');
  if (queue.length) {
    du.textContent = `Диск: ${used.toFixed(1)} / ${limit} ГБ`;
    du.className = 'disk' + (used > limit * 0.9 ? ' over' : '');
  } else { du.textContent = ''; du.className = 'disk'; }
}

function renderQueue() {
  const el = $('#queue');
  if (!queue.length) { el.innerHTML = '<div class="empty">Очередь пуста — вставь ссылки выше</div>'; return; }
  el.innerHTML = '';
  queue.forEach((v, i) => {
    const d = document.createElement('div');
    d.className = 'clip'; d.draggable = true; d.dataset.id = v.key;
    const badge = { queued: 'В очереди', downloading: 'Загрузка…', ready: 'Готово', error: 'Ошибка' }[v.status];
    const pl = PLATFORMS[v.platform];
    d.innerHTML = `
      <span class="idx">#${i + 1}</span>
      <img src="${thumbFor(v)}" onerror="this.style.opacity=.2">
      <div class="meta">
        <div class="title">${plIcon(v, 18)} ${esc(v.title)}</div>
        <div class="id">${v.platform}:${v.id}</div>
      </div>
      <span class="badge ${v.status}">${badge}</span>
      <div class="acts">
        <button class="mini add" title="Добавить в конец таймлайна">В монтаж</button>
        <button class="mini del" title="Убрать из очереди">✕</button>
      </div>`;
    d.addEventListener('dragstart', e => { dragId = v.key; e.dataTransfer.effectAllowed = 'copy'; });
    d.querySelector('.add').onclick = () => addToTimeline(v.key);
    d.querySelector('img').onclick = () => openPlayer(v);
    d.querySelector('.title').style.cursor = 'pointer';
    d.querySelector('.title').onclick = () => openPlayer(v);
    d.querySelector('.del').onclick = () => removeFromQueue(v.key);
    el.appendChild(d);
  });
}

function renderTimeline() {
  const el = $('#timeline');
  if (!timeline.length) { el.innerHTML = '<div class="empty">Таймлайн пуст — перетащи сюда видео из очереди</div>'; return; }
  el.innerHTML = '';
  timeline.forEach((key, i) => {
    const v = queue.find(q => q.key === key); if (!v) return;
    const d = document.createElement('div');
    d.className = 'clip'; d.draggable = true; d.dataset.id = key;
    d.innerHTML = `
      <span class="idx">${i + 1}</span>
      <img src="${thumbFor(v)}" onerror="this.style.opacity=.2">
      <div class="meta"><div class="title">${esc(v.title)}</div></div>
      <div class="acts"><button class="mini del" title="Убрать с таймлайна">✕</button></div>`;
    d.addEventListener('dragstart', e => { dragId = key; e.dataTransfer.effectAllowed = 'move'; });
    d.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); d.classList.add('insert-here'); });
    d.addEventListener('dragleave', () => d.classList.remove('insert-here'));
    d.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); d.classList.remove('insert-here'); moveInTimeline(dragId, key); });
    d.querySelector('img').onclick = () => openPlayer(v); // превью прямо с таймлайна
    d.querySelector('img').style.cursor = 'pointer';
    d.querySelector('.del').onclick = () => { timeline = timeline.filter(t => t !== key); render(); };
    el.appendChild(d);
  });
}

function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

// ---------- действия ----------
function addToTimeline(id) {
  if (!timeline.includes(id)) { timeline.push(id); render(); }
}
function moveInTimeline(dragId, targetId) {
  if (!dragId || dragId === targetId) return;
  const from = timeline.indexOf(dragId), to = timeline.indexOf(targetId);
  if (from < 0 || to < 0) return;
  timeline.splice(from, 1);
  timeline.splice(to, 0, dragId);
  render();
}
function removeFromQueue(key) {
  queue = queue.filter(v => v.key !== key);
  timeline = timeline.filter(t => t !== key);
  render();
}

// ---------- добавление ссылок ----------
$('#btnAdd').onclick = async () => {
  const lines = $('#linksInput').value.split('\n');
  const parsed = [...new Map(lines.map(parseUrl).filter(Boolean).map(p => [p.key, p])).values()];
  if (!parsed.length) { alert('Не нашёл ни одной валидной ссылки.\nПоддерживаются: YouTube (вкл. Shorts), Twitch (видео/клипы), VK (видео/клипы), Rutube.'); return; }
  const free = MAX_QUEUE - queue.length;
  const take = parsed.slice(0, free);
  if (parsed.length > free) alert(`Лимит очереди — ${MAX_QUEUE}. Лишние ${parsed.length - free} ссылок не добавлены.`);
  for (const p of take) {
    if (queue.some(v => v.key === p.key)) continue;
    queue.push({ key: p.key, platform: p.platform, id: p.id, url: p.url, title: `${PLATFORMS[p.platform].name} · ${p.id}`, status: 'queued', jobId: null });
  }
  $('#linksInput').value = '';
  render();
  fetchTitles(take.map(t => t.key));
  startDownloads();
};

const DEMO = ['dQw4w9WgXcQ','9bZkp7q19f0','kJQP7kiw5Fk','JGwWNGJdvx8','RgKAFK5djSk'];
$('#btnDemo').onclick = async () => {
  let added = 0;
  for (let i = 1; i <= 4; i++) {
    if (queue.some(v => v.key === 'demo:' + i)) continue;
    let size = 0;
    try { // узнаём размер файла прямо из репозитория
      const h = await fetch(`demo${i}.mp4`, { method: 'HEAD' });
      size = parseInt(h.headers.get('Content-Length') || '0');
    } catch (_) {}
    queue.push({ key: 'demo:' + i, platform: 'demo', id: '' + i, url: '',
                 title: 'Демо-ролик ' + i, status: 'ready', jobId: null, size });
    added++;
  }
  render();
  if (added) alert('Добавлено ' + added + ' демо-роликов. Перетаскивай их на таймлайн, кликай по картинкам для просмотра!');
};

async function fetchTitles(keys) {
  for (const key of keys) {
    const v = queue.find(q => q.key === key);
    if (!v) continue;
    try {
      const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(v.url)}`);
      const j = await r.json();
      if (j.title) { v.title = j.title; renderQueue(); }
    } catch (_) {}
  }
}

// ---------- бэкенд: загрузка ----------
async function api(path, opts) {
  const r = await fetch(API + path, opts && { ...opts, headers: { 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

async function checkBackend() {
  try { await api('/api/ping'); setBackend(true); } catch (_) { setBackend(false); }
}
function setBackend(ok) {
  const el = $('#backendStatus');
  el.className = 'backend-status ' + (ok ? 'ok' : 'err');
  el.textContent = ok
    ? 'Сервер подключён — видео реально скачиваются и склеиваются.'
    : 'Сервер не запущен. Запусти: pip install -r requirements.txt && uvicorn server:app --port 8000. Сайт работает без него, но склейка недоступна.';
}

async function startDownloads() {
  for (const v of queue.filter(q => q.status === 'queued')) {
    v.status = 'downloading'; renderQueue(); renderStats();
    try {
      const j = await api('/api/download', { method: 'POST', body: JSON.stringify({ url: v.url, key: v.key, quality: document.querySelector('#quality').value }) });
      v.jobId = j.job_id;
    } catch (_) { v.status = 'error'; }
  }
  pollJobs();
}

async function pollJobs() {
  const active = queue.filter(v => v.jobId && (v.status === 'downloading'));
  if (!active.length) return;
  try {
    const jobs = await api('/api/jobs');
    for (const v of active) {
      const j = jobs[v.jobId];
      if (!j) continue;
      v.status = j.status === 'finished' ? 'ready' : j.status === 'error' ? 'error' : 'downloading';
      if (j.size) v.size = j.size;
    }
    renderQueue(); renderStats();
  } catch (_) {}
  if (queue.some(v => v.jobId && v.status === 'downloading')) setTimeout(pollJobs, 2000);
}

// ---------- экспорт ----------
$('#btnExport').onclick = async () => {
  if (!timeline.length) { alert('Таймлайн пуст.'); return; }
  const notReady = timeline.filter(key => { const v = queue.find(q => q.key === key); return !v || v.status !== 'ready'; });
  if (notReady.length) { alert(`${notReady.length} видео ещё не загружено на сервер (статус не «Готово»). Дождись загрузки.`); return; }
  const tlUsed = timeline.reduce((a, key) => { const v = queue.find(q => q.key === key); return a + (v && v.size ? v.size : 0); }, 0) / 1e9;
  const limit = diskLimitGB();
  if (tlUsed * 1.7 > limit) {
    alert(`На сервере не хватит места:\nролики в монтаже занимают ~${tlUsed.toFixed(1)} ГБ,\nа с учётом итогового видео нужно ~${(tlUsed * 1.7).toFixed(1)} ГБ при лимите ${limit} ГБ.\n\nУменьши очередь, поставь 720p вместо 1080p или подними лимит диска.`);
    return;
  }
  const btn = $('#btnExport'); btn.disabled = true;
  const wrap = $('#exportProgressWrap'), bar = $('#exportBar'), st = $('#exportStatus');
  wrap.classList.remove('hidden'); bar.style.width = '5%'; st.textContent = 'Отправка задачи…';
  $('#renderWarn').classList.remove('hidden');
  // не даём случайно закрыть вкладку, пока рендерится
  window.onbeforeunload = e => { e.preventDefault(); e.returnValue = ''; };
  try {
    const j = await api('/api/merge', { method: 'POST', body: JSON.stringify({ ids: timeline, fast: document.querySelector('#fastMerge').checked }) });
    st.textContent = 'Склейка на сервере… это может занять долго для большого числа роликов.';
    let done = false;
    while (!done) {
      await new Promise(r => setTimeout(r, 3000));
      const s = await api('/api/merge/' + j.job_id + '/status');
      bar.style.width = Math.max(5, s.progress) + '%';
      st.textContent = `Склейка: ${Math.round(s.progress)}%`;
      if (s.status === 'finished') {
        done = true; bar.style.width = '100%';
        window.location = '/api/result/' + j.job_id;
        st.textContent = 'Готово! Файл скачивается.';
      } else if (s.status === 'error') { done = true; throw new Error(s.error || 'ошибка склейки'); }
    }
  } catch (e) { st.textContent = 'Ошибка: ' + e.message; }
  btn.disabled = false;
  $('#renderWarn').classList.add('hidden');
  window.onbeforeunload = null; // рендер закончился — вкладку можно закрывать
};

document.querySelector('#diskLimit').addEventListener('input', renderStats);
$('#btnClearQueue').onclick = () => { queue = []; timeline = []; render(); };
$('#btnClearTimeline').onclick = () => { timeline = []; render(); };

// drop на таймлайн (в конец)
const tl = $('#timeline');
tl.addEventListener('dragover', e => { e.preventDefault(); tl.classList.add('dragover'); });
tl.addEventListener('dragleave', () => tl.classList.remove('dragover'));
tl.addEventListener('drop', e => { e.preventDefault(); tl.classList.remove('dragover'); addToTimeline(dragId); });

// оффлайн-режим: сайт открывается без интернета после первого визита
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

function closePlayer() {
  $('#playerModal').classList.remove('open');
  $('#playerFrame').src = ''; // останавливаем воспроизведение
}
$('#modalClose').onclick = closePlayer;
$('#playerModal').addEventListener('click', e => { if (e.target.id === 'playerModal') closePlayer(); });

// звёздное небо
(function starfield() {
  const cv = document.getElementById('stars');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  let stars = [];
  function resize() {
    cv.width = innerWidth; cv.height = innerHeight;
    const n = Math.min(300, Math.floor(innerWidth * innerHeight / 4500));
    stars = Array.from({length: n}, () => ({
      x: Math.random() * cv.width, y: Math.random() * cv.height,
      r: Math.random() * 1.3 + .3, p: Math.random() * Math.PI * 2,
      s: .008 + Math.random() * .02, dx: -(Math.random() * .04 + .01)
    }));
  }
  addEventListener('resize', resize); resize();
  (function tick() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const st of stars) {
      st.p += st.s; st.x += st.dx;
      if (st.x < -2) st.x = cv.width + 2;
      const a = .25 + Math.abs(Math.sin(st.p)) * .75;
      ctx.globalAlpha = a;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(st.x, st.y, st.r, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(tick);
  })();
})();

checkBackend();
render();
