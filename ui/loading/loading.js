(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = window.loadingApi;
  const LABEL = { files: 'CHECKING GAME FILES', prepare: 'PREPARING CONNECTION', game: 'LOADING GAME', server: 'CONNECTING TO SERVER' };
  const ORDER = ['files', 'prepare', 'game', 'server'];
  let startedAt = Date.now(), cur = null, finished = false;

  /* ---------- fit the 1280x720 layout to the window (full screen on any monitor) ---------- */
  const fit = () => document.documentElement.style.setProperty('--k', Math.min(window.innerWidth / 1280, window.innerHeight / 720).toFixed(4));
  fit(); window.addEventListener('resize', fit);

  /* ---------- real status (nothing here is simulated: every update comes from the main process) ---------- */
  setInterval(() => { $('elapsed').textContent = Math.floor((Date.now() - startedAt) / 1000) + 's elapsed'; }, 500);

  function paintSteps(step, status) {
    const idx = ORDER.indexOf(step);
    document.querySelectorAll('#steps li').forEach(li => {
      const i = ORDER.indexOf(li.dataset.step);
      li.className = i < idx ? 'done' : i === idx ? (status === 'done' ? 'done' : status === 'error' ? 'error' : 'active') : '';
    });
  }
  function onState(s) {
    if (finished || !LABEL[s.step]) return;
    if (cur !== s.step) {
      cur = s.step; $('stageTitle').textContent = LABEL[s.step];
      $('stageTitle').classList.remove('swap'); void $('stageTitle').offsetWidth; $('stageTitle').classList.add('swap');
    }
    paintSteps(s.step, s.status);
    $('stageDetail').textContent = s.detail || '';
    const bar = $('bar');
    if (typeof s.progress === 'number') {            // determinate only when the main process measured something real (bytes hashed/downloaded)
      bar.classList.remove('indet'); $('fill').style.width = Math.min(100, s.progress) + '%'; $('pct').textContent = Math.round(s.progress) + '%';
    } else { bar.classList.add('indet'); $('fill').style.width = ''; $('pct').textContent = ''; }
  }
  api.on('loading:state', onState);
  api.on('loading:reset', d => {
    finished = false; cur = null; startedAt = d && d.startedAt || Date.now();
    $('err').hidden = true; $('ok').hidden = true; paintSteps('none', ''); $('stageDetail').textContent = 'Starting…';
  });
  api.on('loading:error', e => {
    paintSteps(cur || 'files', 'error');
    $('errTitle').textContent = ({ SERVER_OFFLINE: 'SERVER OFFLINE', TIMEOUT: 'TIMED OUT', GAME_CRASHED: 'GAME CRASHED', GAME_EXITED: 'GAME CLOSED', GAME_RUNNING: 'GAME ALREADY RUNNING',
      MISSING_GTA: 'GTA FILES MISSING', MISSING_SAMP: 'SA-MP FILES MISSING', BAD_VERSION: 'UNSUPPORTED VERSION' })[e.code] || 'CONNECTION PROBLEM';
    $('errMsg').textContent = e.message; $('errCode').textContent = 'Error code: ' + e.code;
    $('btnRetry').hidden = !e.retryable; $('err').hidden = false; $('btnRetry').hidden ? $('btnCancel').focus() : $('btnRetry').focus();
  });
  api.on('loading:success', d => {
    finished = true; paintSteps('server', 'done');
    $('stageTitle').textContent = d.confirmed ? 'CONNECTED' : 'GAME STARTED';
    $('stageDetail').textContent = d.confirmed ? 'Have fun, ' + d.nickname + '!' : 'Connection could not be verified automatically.';
    $('bar').classList.remove('indet'); $('fill').style.width = '100%'; $('pct').textContent = '100%';
    $('okTitle').textContent = d.confirmed ? 'CONNECTED' : 'GAME STARTED';
    $('okText').textContent = d.confirmed ? 'Welcome to Project Samp Lanucher, ' + d.nickname + '.' : 'The game is running. The server hides its player list, so we cannot confirm the connection from here.';
    $('ok').hidden = false;
  });
  $('btnRetry').onclick = () => api.retry();
  $('btnCancel').onclick = () => api.cancel();
  $('close').onclick = () => api.cancel();
  $('min').onclick = () => api.minimize();

  /* ---------- information panel ---------- */
  function initInfo(content, nick) {
    $('welcome').textContent = (content.welcome || 'Welcome to Project Samp Lanucher.').replace('{name}', nick);
    const tabs = { ann: () => { const b = $('infoBody'); b.textContent = '';
        (content.announcements || []).slice(0, 4).forEach(a => { const h = document.createElement('h4'), p = document.createElement('p'); h.textContent = a.title || ''; p.textContent = a.text || ''; b.append(h, p); });
        if (!b.childNodes.length) b.textContent = 'No announcements right now.'; },
      rules: () => { const b = $('infoBody'); b.textContent = ''; const ul = document.createElement('ul');
        (content.rules || []).slice(0, 7).forEach(r => { const li = document.createElement('li'); li.textContent = r; ul.append(li); }); b.append(ul); },
      social: () => { const b = $('infoBody'); b.textContent = '';
        (content.social || []).slice(0, 6).forEach(s => { const a = document.createElement('a'); a.textContent = s.name; a.tabIndex = 0; a.role = 'link';
          const open = () => api.openLink(s.url); a.onclick = open; a.onkeydown = e => { if (e.key === 'Enter') open(); }; b.append(a); }); } };
    const names = Object.keys(tabs); let hover = false, i = 0;
    const show = n => { i = names.indexOf(n); document.querySelectorAll('.tabs button').forEach(t => t.classList.toggle('on', t.dataset.tab === n)); tabs[n](); };
    document.querySelectorAll('.tabs button').forEach(t => t.onclick = () => show(t.dataset.tab));
    document.querySelector('.info').onmouseenter = () => { hover = true; }; document.querySelector('.info').onmouseleave = () => { hover = false; };
    setInterval(() => { if (!hover) show(names[(i + 1) % names.length]); }, 9000);
    show('ann');
  }

  /* ---------- music player (preferences are saved by the main process) ---------- */
  function initMusic(m) {
    const audio = $('audio'), tracks = m.tracks || []; let prefs = { volume: 0.5, enabled: true, track: 0, time: 0, ...(m.prefs || {}) }, idx = 0, lastSave = 0, tm = null;
    const save = p => { Object.assign(prefs, p); clearTimeout(tm); tm = setTimeout(() => api.setMusic(p), 300); };
    const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    if (!tracks.length) {
      $('mEmpty').hidden = false; ['mPrev', 'mPlay', 'mNext', 'mList'].forEach(id => { $(id).disabled = true; }); $('mVol').disabled = true; return;
    }
    const setIcon = playing => { $('mPlay').innerHTML = playing ? '&#9208;' : '&#9654;'; $('mPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play'); };
    const paintList = () => { document.querySelectorAll('#mPlaylist li').forEach((li, k) => li.classList.toggle('on', k === idx)); };
    function load(i, play, time) {
      idx = (i + tracks.length) % tracks.length; const t = tracks[idx];
      audio.src = t.url; $('mTitle').textContent = t.title; $('mArtist').textContent = t.artist || ''; $('mFill').style.width = '0'; $('mCur').textContent = '0:00'; paintList();
      if (time) audio.addEventListener('loadedmetadata', () => { audio.currentTime = Math.min(time, audio.duration || time); }, { once: true });
      if (play) audio.play().then(() => setIcon(true), () => setIcon(false)); else setIcon(false);
      save({ track: idx, time: time || 0 });
    }
    tracks.forEach((t, k) => { const li = document.createElement('li'); const a = document.createElement('span'), b = document.createElement('span'); a.textContent = t.title; b.textContent = t.artist || ''; li.append(a, b); li.onclick = () => { load(k, true); save({ enabled: true }); }; $('mPlaylist').append(li); });
    audio.volume = Math.min(1, Math.max(0, prefs.volume)); $('mVol').value = Math.round(audio.volume * 100);
    audio.onerror = () => { if (tracks.length > 1) load(idx + 1, true); else { $('mTitle').textContent = 'Track unavailable'; setIcon(false); } };   // missing/broken file: skip
    audio.onended = () => load(idx + 1, true);                                                                                                       // automatic next track
    audio.onloadedmetadata = () => { $('mDur').textContent = fmt(audio.duration); };
    audio.ontimeupdate = () => {
      if (audio.duration) $('mFill').style.width = (audio.currentTime / audio.duration * 100) + '%';
      $('mCur').textContent = fmt(audio.currentTime);
      if (Date.now() - lastSave > 5000) { lastSave = Date.now(); save({ time: audio.currentTime }); }
    };
    $('mPlay').onclick = () => { if (audio.paused) { audio.play().then(() => setIcon(true), () => {}); save({ enabled: true }); } else { audio.pause(); setIcon(false); save({ enabled: false }); } };
    $('mPrev').onclick = () => load(idx - 1, !audio.paused || prefs.enabled);
    $('mNext').onclick = () => load(idx + 1, !audio.paused || prefs.enabled);
    $('mVol').oninput = () => { audio.volume = $('mVol').value / 100; save({ volume: audio.volume }); };
    const seek = r => { if (audio.duration) audio.currentTime = Math.min(1, Math.max(0, r)) * audio.duration; };
    $('mBar').onclick = e => { const b = $('mBar').getBoundingClientRect(); seek((e.clientX - b.left) / b.width); };
    $('mBar').onkeydown = e => { if (e.key === 'ArrowRight') audio.currentTime += 5; if (e.key === 'ArrowLeft') audio.currentTime -= 5; };
    $('mList').onclick = () => { $('mPlaylist').hidden = !$('mPlaylist').hidden; };
    load(Math.min(prefs.track, tracks.length - 1), prefs.enabled !== false, prefs.time);
  }

  /* ---------- trailer video + server logo/name animation ---------- */
  function initVideo(src, name) {
    const v = $('bgv'); if (!src) return;                                   // no video configured/found: the artwork stays
    const hero = $('hero'), nm = $('heroName');
    v.addEventListener('playing', () => {                                   // only when the video REALLY plays
      document.body.classList.add('vid');
      nm.textContent = ''; [...String(name || '').toUpperCase()].forEach((ch, i) => { const s = document.createElement('span'); s.textContent = ch === ' ' ? '\u00A0' : ch; s.style.animationDelay = (1 + i * 0.07) + 's'; nm.append(s); });
      hero.hidden = false;
    }, { once: true });
    v.addEventListener('error', () => { document.body.classList.remove('vid'); hero.hidden = true; });   // broken video: back to the artwork
    v.src = src; v.play().catch(() => {});
  }

  /* ---------- start ---------- */
  (async () => {
    const d = await api.init();
    if (!d) return;
    startedAt = d.startedAt || Date.now();
    $('srvName').textContent = d.server.name; $('srvAddr').textContent = d.server.ip + ':' + d.server.port;
    $('pNick').textContent = d.nickname; $('pDiscord').textContent = d.discord.username ? '@' + d.discord.username : '';
    if (d.discord.avatar) $('pAv').style.backgroundImage = 'url("' + d.discord.avatar + '")'; else $('pAv').textContent = (d.discord.username || d.nickname || '?')[0].toUpperCase();
    $('who').hidden = false;
    initInfo(d.content, d.nickname); initMusic(d.music);
    initVideo(d.video, d.server.name);
  })();
})();
