// 재생 엔진. 폰 앱의 재생 서비스가 하던 일을 PC에서는 여기서 한다.
// 소리 경로: audio -> 음량 보정 -> 10밴드 EQ -> 취침 페이드 -> 음량 -> 스피커
(function () {
  const N = window.daa;
  const FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const Q = 1.41;
  const END_MARGIN_MS = 3000, SAVE_EVERY_MS = 2000, TICK_MS = 250, SLEEP_FADE_MS = 15000;
  const RESUME_KEY = 'nativeResume';

  const audio = new Audio();
  audio.preload = 'auto';
  audio.preservesPitch = true;
  const ctx = new AudioContext({ latencyHint: 'playback' });
  const source = ctx.createMediaElementSource(audio);
  const preamp = ctx.createGain(), fade = ctx.createGain(), volume = ctx.createGain();
  const filters = FREQUENCIES.map(f => {
    const b = ctx.createBiquadFilter();
    b.type = 'peaking'; b.frequency.value = f; b.Q.value = Q; b.gain.value = 0;
    return b;
  });
  [source, preamp, ...filters, fade, volume, ctx.destination].reduce((a, b) => { a.connect(b); return b; });

  let q = [], i = 0, folder = null, wanted = false, speed = 1, pending = null, loaded = false;
  let sleepAt = 0, sleepEnd = false, lastSave = 0;
  let stateCb = () => {}, errorCb = () => {}, openCb = () => {}, addCb = () => {}, windowCb = () => {};

  // ---- 이어듣기 저장 ----
  const readResume = () => { try { return JSON.parse(localStorage.getItem(RESUME_KEY)) || { p: {}, f: {} }; } catch { return { p: {}, f: {} }; } };
  const resume = readResume();
  resume.d = resume.d || {}; // 끝까지 들은 곡. 폴더 줄의 '들은 만큼'에 쓴다.
  const writeResume = () => localStorage.setItem(RESUME_KEY, JSON.stringify(resume));
  const mediaUrl = uri => '/media/' + encodeURIComponent(uri);
  const position = () => (pending !== null ? pending : Math.round(audio.currentTime * 1000));
  const duration = () => (Number.isFinite(audio.duration) && loaded ? Math.round(audio.duration * 1000) : (q[i] ? q[i].duration : 0));

  function saveNow() {
    const t = q[i];
    if (!t) return;
    const pos = position(), dur = duration();
    const finished = dur > 0 && pos >= dur - END_MARGIN_MS;
    if (finished || pos <= 0) delete resume.p[t.uri]; else resume.p[t.uri] = pos;
    if (finished) resume.d[t.uri] = 1;
    if (folder !== null) {
      resume.f[folder] = finished && q[i + 1] ? q[i + 1].uri : t.uri;
      resume.last = folder;
    }
    writeResume();
    lastSave = performance.now();
  }

  function emit() {
    const t = q[i];
    stateCb({
      index: i, position: position(), duration: duration(), playing: wanted, speed, uri: t && t.uri,
      sleepLeft: sleepAt ? Math.max(0, sleepAt - Date.now()) : 0, sleepEnd,
    });
  }

  function start() {
    if (ctx.state === 'suspended') ctx.resume();
    audio.play().catch(() => {}); // 곡을 연달아 넘기면 앞선 재생 요청은 취소된다.
  }

  function load(index, pos, play) {
    i = index; pending = pos || 0; wanted = !!play; loaded = false;
    audio.src = mediaUrl(q[i].uri);
    audio.load();
    emit();
  }

  audio.addEventListener('loadedmetadata', () => {
    loaded = true;
    if (pending > 0 && pending < audio.duration * 1000) audio.currentTime = pending / 1000;
    pending = null;
    audio.playbackRate = speed;
    if (wanted) start();
    emit();
  });
  audio.addEventListener('ended', () => {
    const t = q[i];
    if (t) { delete resume.p[t.uri]; resume.d[t.uri] = 1; writeResume(); }
    if (sleepEnd) { sleepEnd = false; wanted = false; emit(); return; }
    if (i < q.length - 1) load(i + 1, 0, true);
    else { wanted = false; saveNow(); emit(); }
  });
  audio.addEventListener('error', () => {
    if (!audio.src) return;
    wanted = false;
    errorCb();
    emit();
  });
  audio.addEventListener('seeked', emit);

  setInterval(() => {
    if (sleepAt) {
      const left = sleepAt - Date.now();
      fade.gain.value = left >= SLEEP_FADE_MS ? 1 : Math.max(0, left / SLEEP_FADE_MS);
      if (left <= 0) { sleepAt = 0; wanted = false; audio.pause(); fade.gain.value = 1; saveNow(); emit(); }
    }
    if (!wanted) return;
    emit();
    if (performance.now() - lastSave >= SAVE_EVERY_MS) saveNow();
  }, TICK_MS);
  window.addEventListener('beforeunload', saveNow);

  // ---- 미디어 키, 윈도우 재생 표시 ----
  const session = navigator.mediaSession;
  let mediaCb = () => {};
  for (const action of ['play', 'pause', 'previoustrack', 'nexttrack']) session.setActionHandler(action, () => mediaCb(action));

  N.on((name, data) => {
    if (name === 'open') openCb(data);
    if (name === 'addProgress') addCb(data);
    if (name === 'window') windowCb(data);
  });

  // ---- 다이얼 파형, 비트 물결: 파일 조각을 풀어 소리 크기를 잰다 ----
  // 폰은 네이티브 디코더로 원하는 곳만 푼다. PC는 Chromium 디코더를 쓰는데 조각만 풀 수 있는 형식은 MP3다(프레임마다 다시 맞춘다).
  // 다른 형식은 작은 파일(SCAN_WHOLE_MAX)만 통째로 낮은 표본율로 푼다. 못 구하면 실패를 돌려주고, 앱이 고른 눈금·일정한 박자로 대신한다.
  const SCAN_RATE = 11025, SCAN_WHOLE_MAX = 40 * 1024 * 1024, WAVE_PIECE = 24 * 1024, WAVE_RANGE_DB = 30, BEAT_HOP_MS = 20, BEAT_GAP_MS = 180;
  const scanCtx = new OfflineAudioContext(1, 1, SCAN_RATE);
  const isMp3 = uri => /\.mp3$/i.test(decodeURIComponent(uri));
  let whole = { uri: null, pcm: null }; // 통째로 푼 트랙 하나(비트를 30초씩 다시 찾을 때 또 풀지 않는다)
  async function fetchBytes(uri, start, end) {
    const r = await fetch(mediaUrl(uri), { headers: { Range: `bytes=${start}-${end}` } });
    if (!r.ok) throw new Error('읽지 못했습니다.');
    const total = Number((/\/(\d+)$/.exec(r.headers.get('content-range') || '') || [])[1]) || 0;
    return { bytes: await r.arrayBuffer(), total };
  }
  const fileSize = async uri => (await fetchBytes(uri, 0, 0)).total;
  // 첫 채널만 쓴다(폰도 그렇다).
  const decode = bytes => scanCtx.decodeAudioData(bytes).then(b => b.getChannelData(0));
  async function wholePcm(uri, size) {
    if (whole.uri === uri) return whole.pcm;
    if (size > SCAN_WHOLE_MAX) return null;
    const pcm = await decode((await fetchBytes(uri, 0, size - 1)).bytes);
    whole = { uri, pcm };
    return pcm;
  }
  const energy = (pcm, from, to) => {
    let sum = 0;
    for (let k = from; k < to; k++) sum += pcm[k] * pcm[k];
    return to > from ? sum / (to - from) : 0;
  };
  async function scanWave(uri, points) {
    const stale = () => !q[i] || q[i].uri !== uri;
    const size = await fileSize(uri);
    if (!size) throw new Error('읽지 못했습니다.');
    const db = new Array(points).fill(-90);
    const pcm = isMp3(uri) ? null : await wholePcm(uri, size);
    if (pcm) {
      // 폰처럼 지점마다 0.15초를 잰다.
      const win = Math.round(SCAN_RATE * 0.15);
      for (let p = 0; p < points; p++) {
        const at = Math.floor((p + 0.5) * pcm.length / points);
        db[p] = 10 * Math.log10(energy(pcm, Math.max(0, at - win / 2), Math.min(pcm.length, at + win / 2)) + 1e-9);
      }
    } else if (isMp3(uri)) {
      for (let p = 0; p < points; p++) {
        if (stale()) return null;
        const at = Math.max(0, Math.floor((p + 0.5) * size / points) - WAVE_PIECE / 2);
        try {
          const part = await decode((await fetchBytes(uri, at, Math.min(size - 1, at + WAVE_PIECE - 1))).bytes);
          db[p] = 10 * Math.log10(energy(part, 0, part.length) + 1e-9);
        } catch { db[p] = p ? db[p - 1] : -90; } // 풀지 못한 조각은 앞 지점 값으로
      }
    } else throw new Error('조각을 풀 수 없는 형식입니다.');
    if (stale()) return null;
    const top = [...db].sort((a, b) => a - b)[Math.floor(points * 0.95)];
    return { levels: db.map(v => (top < -80 ? 0 : Math.max(0, Math.min(1, (v - top + WAVE_RANGE_DB) / WAVE_RANGE_DB)))) };
  }
  // 소리 크기(dB)가 바로 앞보다 확 커지는 순간을 비트로 본다. 폰의 BeatScanner.detect와 같은 계산이다.
  function detectBeats(pcm, startMs, from, to) {
    const hop = Math.round(SCAN_RATE * BEAT_HOP_MS / 1000), hops = [];
    for (let k = 0; k + hop <= pcm.length; k += hop) {
      const t = startMs + k * 1000 / SCAN_RATE;
      if (t >= from && t <= to) hops.push([Math.round(t), 10 * Math.log10(energy(pcm, k, k + hop) + 1e-9)]);
    }
    const n = hops.length, flux = new Array(n).fill(0);
    for (let k = 0; k < n; k++) {
      let prev = 0, c = 0;
      for (let j = Math.max(0, k - 8); j < k; j++) { prev += hops[j][1]; c++; }
      prev = c ? prev / c : hops[k][1];
      flux[k] = hops[k][1] > -50 ? Math.max(0, hops[k][1] - prev) : 0;
    }
    const mean = n ? flux.reduce((a, b) => a + b, 0) / n : 0;
    const std = n ? Math.sqrt(Math.max(0, flux.reduce((a, b) => a + b * b, 0) / n - mean * mean)) : 0;
    const threshold = Math.max(2.5, mean + std), top = Math.max(threshold, ...flux);
    const times = [], power = [];
    let last = -Infinity;
    for (let k = 1; k + 1 < n; k++) {
      if (flux[k] < threshold || flux[k] < flux[k - 1] || flux[k] < flux[k + 1]) continue;
      const t = hops[k][0];
      if (t - last < BEAT_GAP_MS) continue;
      last = t;
      times.push(t);
      power.push(Math.round(Math.min(1, 0.35 + 0.65 * (flux[k] - threshold) / Math.max(1e-6, top - threshold)) * 100) / 100);
    }
    return { from, to: n ? hops[n - 1][0] : to, times, power };
  }
  async function scanBeats(uri, from, to) {
    const size = await fileSize(uri);
    if (!size) throw new Error('읽지 못했습니다.');
    if (!isMp3(uri)) {
      const pcm = await wholePcm(uri, size);
      if (!pcm) throw new Error('조각을 풀 수 없는 형식입니다.');
      const a = Math.floor(from * SCAN_RATE / 1000), b = Math.min(pcm.length, Math.ceil(to * SCAN_RATE / 1000));
      return detectBeats(pcm.subarray(a, b), a * 1000 / SCAN_RATE, from, to);
    }
    // MP3: 시간에 맞는 바이트 자리를 비율로 잡는다(고정 비트레이트면 거의 맞다). 앞뒤로 조금 넉넉히 읽는다.
    const dur = (q[i] && q[i].uri === uri && duration()) || 0;
    if (!dur) throw new Error('길이를 모릅니다.');
    const pad = 1000, start = Math.max(0, from - pad), end = Math.min(dur, to + pad);
    const a = Math.floor(start / dur * size), b = Math.min(size - 1, Math.ceil(end / dur * size));
    const pcm = await decode((await fetchBytes(uri, a, b)).bytes);
    return detectBeats(pcm, a / size * dur, from, to);
  }

  // ---- 앨범아트 숨기기: 윈도우 재생 표시(미디어 카드)에도 흐린 그림을 보낸다 ----
  let hideArt = false, meta = null;
  function blurred(src) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = 256;
        const g = c.getContext('2d');
        g.filter = 'blur(10px) saturate(1.3)';
        g.drawImage(img, -24, -24, 304, 304); // 흐린 가장자리가 비치지 않게 조금 크게 그린다
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  async function applyMeta() {
    if (!meta) return;
    const m = meta;
    const art = m.art && hideArt ? await blurred(m.art) : m.art;
    if (m !== meta) return;
    session.metadata = new MediaMetadata({ title: m.title, artist: m.album, artwork: art ? [{ src: art, sizes: '512x512', type: 'image/jpeg' }] : [] });
  }

  window.Bridge = {
    appVersion: () => N.version(),
    scanWave,
    scanBeats,
    async setHideArt(hide) { hideArt = !!hide; applyMeta(); },
    copyFile: (name, data) => N.call('copyFile', name, data),
    collect: paths => N.call('collect', paths),
    pickFiles: () => N.call('pickFiles'),
    pickFolder: () => N.call('pickFolder'),
    loadPlaylist: () => N.call('loadPlaylist'),
    savePlaylist: tracks => N.call('savePlaylist', tracks),
    loadPlaylists: () => N.call('loadPlaylists'),
    savePlaylists: list => N.call('savePlaylists', list),
    missingTracks: tracks => N.call('missingTracks', tracks),
    takeOpened: () => N.call('takeOpened'),
    setTheme: (dark, background) => N.call('setTheme', dark, background),
    revealTrack: uri => N.call('revealTrack', uri),
    listDir: place => N.call('placeInfo', place),
    getArt: uri => N.call('getArt', uri),
    getThumb: (uri, size) => N.call('getThumb', uri, size),
    getTags: uri => N.call('getTags', uri),
    readTags: uri => N.call('readTags', uri),
    writeTags: (uri, fields, art, removeArt) => N.call('writeTags', uri, fields, art || null, !!removeArt),
    // 윈도우의 한글 기본 글꼴은 맑은 고딕, 영문은 Segoe UI다.
    getSystemFonts: async () => ({
      name: '맑은 고딕',
      fonts: [
        { src: 'local("Segoe UI")', weight: '400' }, { src: 'local("Segoe UI Bold")', weight: '700' },
        { src: 'local("Malgun Gothic")', weight: '400', range: 'U+1100-11FF, U+3130-318F, U+A960-A97F, U+AC00-D7FB' },
        { src: 'local("Malgun Gothic Bold")', weight: '700', range: 'U+1100-11FF, U+3130-318F, U+A960-A97F, U+AC00-D7FB' },
      ],
    }),
    saveText: (name, text) => N.call('saveText', name, text),
    autoBackup: (name, prefix, text, keep) => N.call('autoBackup', name, prefix, text, keep),
    trackPath: uri => N.call('trackPath', uri),
    saveImage: (name, data) => N.call('saveImage', name, data),
    shareText: (title, text) => N.call('copyText', text),
    copyImage: data => N.call('copyImage', data),
    showInFolder: file => N.call('showInFolder', file),
    pickText: () => N.call('pickText'),
    pathOf: file => N.pathOf(file),
    // 창: mode는 full(보통), mini(작은 플레이어), float(작은 플레이어를 항상 위에)
    windowState: () => N.call('windowState'),
    setWindowMode: mode => N.call('setWindowMode', mode),
    setOpacity: value => N.call('setOpacity', value),
    windowAction: action => N.call('windowAction', action),
    onWindow: f => { windowCb = f; },

    async setQueue(tracks, index, pos, play, folderPath) {
      saveNow();
      q = tracks; folder = folderPath;
      load(index, pos, play);
    },
    // 재생을 끊지 않고 목록만 바꾼다.
    syncQueue(tracks, index) { q = tracks; i = index; },
    stop() {
      saveNow();
      q = []; i = 0; wanted = false; loaded = false; pending = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      session.metadata = null; meta = null;
      document.title = 'DIV AUDIO APP';
    },
    async getResume(folderPath, uris) {
      const positions = {};
      for (const u of uris) if (resume.p[u]) positions[u] = resume.p[u];
      return { uri: resume.f[folderPath], positions, done: uris.filter(u => resume.d[u]), lastFolder: resume.last };
    },
    // 전체 내보내기·자동 백업에 담는 이어듣기 기록. 들여올 때는 없는 것만 채운다(폰과 같은 모양).
    exportResume: async () => { saveNow(); return { p: resume.p, d: Object.keys(resume.d), f: resume.f, last: resume.last }; },
    async importResume(data) {
      let added = 0;
      for (const [uri, pos] of Object.entries(data.p || {})) if (!resume.p[uri] && Number(pos) > 0) { resume.p[uri] = Number(pos); added++; }
      for (const uri of data.d || []) resume.d[uri] = 1;
      for (const [place, uri] of Object.entries(data.f || {})) if (!resume.f[place]) resume.f[place] = uri;
      writeResume();
      return { added };
    },
    async play() {
      if (!q[i]) return;
      wanted = true;
      if (loaded) start();
      emit();
    },
    async pause() { wanted = false; audio.pause(); saveNow(); emit(); },
    async seekTo(pos) {
      if (loaded) audio.currentTime = pos / 1000; else pending = pos;
      saveNow(); emit();
    },
    async skipTo(index, pos) {
      if (!q[index]) return;
      saveNow();
      if (index === i && loaded) { audio.currentTime = (pos || 0) / 1000; emit(); return; }
      load(index, pos, wanted);
    },
    async setSpeed(s) { speed = s; audio.defaultPlaybackRate = s; audio.playbackRate = s; emit(); },
    async setSleep(delay, endOfTrack) {
      sleepAt = delay ? Date.now() + delay : 0;
      sleepEnd = !!endOfTrack;
      fade.gain.value = 1;
      emit();
    },
    async setEq(enabled, gains) {
      let boost = 0;
      filters.forEach((f, n) => {
        const g = enabled ? gains[n] || 0 : 0;
        f.gain.value = g;
        boost = Math.max(boost, g);
      });
      preamp.gain.value = Math.pow(10, -boost / 20); // 키운 만큼 낮춰 소리가 찢어지지 않게 한다.
    },
    setVolume: v => { volume.gain.value = v * v; }, // 귀에 고르게 들리도록 곡선으로 준다.
    setMeta(title, album, art) {
      meta = { title, album, art };
      applyMeta();
      document.title = `${title} - DIV AUDIO APP`;
    },
    onMedia: f => { mediaCb = f; },
    onOpen: f => { openCb = f; },
    onAddProgress: f => { addCb = f; },
    onError: f => { errorCb = f; },
    onState: f => { stateCb = f; },
  };
  // 자동 시험에서 실제 소리가 나오는지 재기 위한 측정 지점.
  window.__daaMeter = () => { const a = ctx.createAnalyser(); volume.connect(a); return { analyser: a, audio, filters, fade, volume, preamp, ctx }; };
})();
