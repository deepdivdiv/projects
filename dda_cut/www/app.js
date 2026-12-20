'use strict';
/* global Naming, Timeline, floorIndex */
const $ = s => document.querySelector(s);
const api = window.dda;
const { formatTime, parseTime, renderName } = Naming;
const EPS = 0.0001;
const COLORS = ['#a78bfa', '#34d399', '#60a5fa', '#f472b6', '#fbbf24', '#22d3ee', '#fb923c', '#a3e635'];

const video = $('#video');

// ---- 상태 ----
const S = {
  info: null,
  segs: [],          // { id, start, end, label, enabled, outName, color }
  cur: null,         // 현재 구간 id
  time: 0,
  keyframes: new Float64Array(0),
  frames: null,
  scanning: false,
  waveform: null,
  showWave: true,
  history: [], future: [],
  playUntil: null,
  exporting: false,
  canPlay: false,
};
let nextId = 1;

const settings = Object.assign({
  format: 'copy', cutMode: 'smart', mp3Bitrate: '320k', template: '{파일명}-{번호}-{구간이름}', mergeName: '{파일명}-합본',
  merge: false, overwrite: false, outDirMode: 'same', outDir: '', snap: false, volume: 1, muted: false, rate: 1,
  stepAlt: 1, stepShift: 60, stepCtrl: 600, // 방향키 이동 단위 (초): Alt / Shift / Ctrl
}, JSON.parse(localStorage.getItem('dda.settings') || '{}'));
const saveSettings = () => localStorage.setItem('dda.settings', JSON.stringify(settings));
// 1.1: 자르는 곳을 키프레임으로 옮기지 않고(스마트 컷) 찍은 곳 그대로 자르는 것이 기본
if (!settings.v11) { Object.assign(settings, { cutMode: 'smart', snap: false, v11: true }); saveSettings(); }

// ---- 작은 도구 ----
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtDur = sec => {
  if (sec < 60) return `${sec.toFixed(3)}초`;
  return formatTime(sec).replace(/^00:/, '');
};
const fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(1) + ' MB';

function toast(msg, err = false, ms = 2600) {
  const d = document.createElement('div');
  d.textContent = msg;
  if (err) d.className = 'err';
  $('#toast').appendChild(d);
  setTimeout(() => d.remove(), err ? ms + 2000 : ms);
}
async function call(name, ...args) {
  try { return await api.call(name, ...args); } catch (e) { toast(e.message, true); throw e; }
}

// 대화상자. buttons: [{ label, value, primary, danger }] → 누른 버튼의 value (Esc는 null)
const modals = [];
function modal({ title, body, buttons = [{ label: '닫기', value: null }], small = false, onOpen }) {
  return new Promise(resolve => {
    const back = document.createElement('div');
    back.className = 'backdrop';
    back.innerHTML = `<div class="modal ${small ? 'small' : ''}"><h2>${esc(title)}</h2><div class="body"></div><div class="foot"></div></div>`;
    const m = back.firstChild;
    const b = m.querySelector('.body');
    if (typeof body === 'string') b.innerHTML = body; else b.appendChild(body);
    const close = v => { back.remove(); modals.splice(modals.indexOf(entry), 1); resolve(v); };
    const entry = { close, el: m };
    for (const btn of buttons) {
      const el = document.createElement('button');
      el.textContent = btn.label;
      if (btn.primary) el.className = 'primary';
      if (btn.danger) el.className = 'danger';
      if (btn.id) el.id = btn.id;
      el.onclick = () => { if (!btn.check || btn.check(m)) close(btn.value); };
      m.querySelector('.foot').appendChild(el);
    }
    modals.push(entry);
    $('#modalRoot').appendChild(back);
    if (onOpen) onOpen(m, close);
    const first = m.querySelector('input:not([type=radio]):not([type=checkbox]), .foot button.primary');
    if (first) first.focus();
  });
}
async function ask(title, text, yes = '확인', danger = false) {
  return await modal({ title, body: `<div>${text}</div>`, small: true, buttons: [{ label: '취소', value: false }, { label: yes, value: true, primary: !danger, danger }] });
}

// ---- 시간 도우미 ----
function frameAt(t) {
  const f = S.frames;
  if (!f || !f.length) return t;
  const i = floorIndex(f, t + EPS);
  return i < 0 ? 0 : f[i];
}
function keyAt(t) {
  const k = S.keyframes;
  if (!k.length) return t;
  const i = floorIndex(k, t + EPS);
  return i < 0 ? 0 : k[i];
}
const markTime = () => S.info ? Math.min(S.info.duration, frameAt(S.time)) : 0;
// '키프레임 무손실' 방식일 때만 시작이 앞 키프레임으로 당겨진다 (스마트 컷은 찍은 곳 그대로)
const lossless = () => S.info && S.info.video && settings.format === 'copy' && settings.cutMode === 'keyframe';
// 무손실 자르기에서 실제로 시작하는 곳 (앞 키프레임)
function actualStart(seg) {
  if (!lossless() || !S.keyframes.length) return seg.start;
  return keyAt(seg.start);
}
const curSeg = () => S.segs.find(s => s.id === S.cur) || null;
const fps = () => (S.info && S.info.video && S.info.video.fps) || 0;

// ---- 재생 ----
function seek(t, exactFrame = false) {
  if (!S.info) return;
  t = clamp(t, 0, S.info.duration);
  S.time = t;
  S.playUntil = null;
  // 프레임 시각에 정확히 두면 앞 프레임이 보일 수 있어 아주 조금 뒤로 간다.
  if (S.canPlay) video.currentTime = exactFrame ? Math.min(S.info.duration, t + 0.001) : t;
  refreshTime();
}
function stepFrame(n) {
  if (!S.info) return;
  video.pause();
  const f = S.frames;
  if (f && f.length) {
    const i = clamp(floorIndex(f, S.time + EPS) + n, 0, f.length - 1);
    seek(f[i], true);
  } else {
    seek(S.time + n * (fps() ? 1 / fps() : 0.01));
  }
}
function stepKey(dir) {
  const k = S.keyframes;
  if (!k.length) { toast(S.scanning ? '키프레임을 찾는 중입니다…' : '키프레임 정보가 없습니다.'); return; }
  video.pause();
  const i = floorIndex(k, S.time + EPS);
  const j = dir < 0 ? (k[i] < S.time - 0.002 ? i : i - 1) : i + 1;
  if (j < 0 || j >= k.length) return;
  seek(k[j], true);
}
function togglePlay() {
  if (!S.info) return;
  if (!S.canPlay) { toast('이 파일은 미리보기를 할 수 없습니다. 위의 [미리보기용 변환]을 눌러 보세요.', true); return; }
  if (video.paused) {
    if (S.time >= S.info.duration - 0.01) seek(0);
    video.play().catch(() => {});
  } else video.pause();
}
function playSegment() {
  const seg = curSeg();
  if (!seg || !S.canPlay) return;
  seek(seg.start, true);
  S.playUntil = seg.end;
  video.play().catch(() => {});
}

function loop() {
  if (S.info && !video.paused && !video.seeking) {
    S.time = video.currentTime;
    if (S.playUntil != null && S.time >= S.playUntil) {
      video.pause();
      S.time = S.playUntil;
      S.playUntil = null;
    }
    tl.follow(S.time);
    refreshTime();
  }
  requestAnimationFrame(loop);
}

video.addEventListener('play', () => $('#playIcon').setAttribute('d', 'M7 5h4v14H7zM13 5h4v14h-4z'));
video.addEventListener('pause', () => { $('#playIcon').setAttribute('d', 'M8 5v14l11-7z'); refreshTime(); });
video.addEventListener('ended', () => { S.time = S.info ? S.info.duration : 0; refreshTime(); });
video.addEventListener('loadedmetadata', () => {
  S.canPlay = true;
  if (S.info && S.info.video && !video.videoWidth) showBanner('이 영상의 화면 코덱은 미리보기가 안 됩니다. 자르기는 그대로 할 수 있습니다.');
  else if (S.info && S.info.video && S.info.audio.length && /^(ac3|eac3|dts|truehd|mp2|pcm_bluray|pcm_dvd)$/.test(S.info.audio[0].codec)) {
    showBanner(`소리 코덱(${S.info.audio[0].codec})은 미리듣기가 안 될 수 있습니다. 자르기는 원본 그대로 됩니다.`);
  }
  if (S.time) video.currentTime = S.time;
});
video.addEventListener('error', () => {
  if (!S.info || !video.getAttribute('src')) return;
  S.canPlay = false;
  showBanner('이 파일 형식은 미리보기가 안 됩니다. 구간 지정과 자르기는 그대로 할 수 있습니다.');
});

function showBanner(text) { $('#bannerText').textContent = text; $('#btnProxy').disabled = false; $('#btnProxy').textContent = '미리보기용 변환'; $('#banner').hidden = false; }

$('#btnProxy').onclick = async () => {
  const b = $('#btnProxy');
  if (b.dataset.busy) { await api.call('cancelProxy'); return; }
  b.dataset.busy = '1';
  b.textContent = '변환 취소';
  $('#bannerText').textContent = '미리보기용 사본을 만드는 중… (원본은 그대로 두고, 자르기는 원본으로 합니다)';
  try {
    const url = await call('makeProxy');
    if (url) {
      S.canPlay = false;
      video.src = url;
      $('#banner').hidden = true;
      toast('미리보기용 사본으로 재생합니다. 내보내기는 원본으로 합니다.');
    } else showBanner('변환을 취소했습니다.');
  } catch { showBanner('변환에 실패했습니다.'); }
  delete b.dataset.busy;
};

// ---- 파일 열기 ----
async function openFile(file) {
  if (!file) return;
  if (S.exporting) { toast('내보내는 중에는 다른 파일을 열 수 없습니다.', true); return; }
  $('#status').textContent = '여는 중…';
  let r;
  try { r = await call('open', file); } catch { $('#status').textContent = ''; return; }
  const info = r.info;
  video.pause();
  Object.assign(S, {
    info, segs: [], cur: null, time: 0, keyframes: new Float64Array(0), frames: null, scanning: !!info.video,
    waveform: null, history: [], future: [], playUntil: null, canPlay: false,
  });
  scanText = info.video ? '키프레임 분석 중…' : '';
  waveText = '';
  $('#btnWave').classList.remove('on');
  $('#banner').hidden = true;
  $('#empty').hidden = true;
  $('#audioCover').hidden = !!info.video;
  $('#audioName').textContent = info.name + info.ext;
  video.src = info.url;
  video.load();
  document.title = `${info.name}${info.ext} - DDA_CUT`;
  tl.setDuration(info.duration);
  if (r.project && Array.isArray(r.project.segs) && r.project.segs.length) {
    S.segs = r.project.segs.map(fromSaved).filter(Boolean);
    toast(`지난번에 작업한 조각 ${S.segs.length}개를 불러왔습니다. 처음부터 하려면 [초기화]`);
  }
  // 처음 여는 파일은 전체가 조각 1개. 여기서 C로 잘라 나간다.
  if (!S.segs.length) newSeg(0, info.duration);
  S.cur = S.segs[0].id;
  renderFileInfo();
  changed(false);
  refreshStatus();
  // 소리 파일이거나 짧은 영상이면 파형을 바로 만든다.
  if (info.audio.length && (!info.video || info.duration <= 1800)) loadWaveform();
}

function fromSaved(s) {
  const start = Number(s.start), end = Number(s.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const id = nextId++;
  return { id, start: clamp(start, 0, S.info.duration), end: clamp(end, 0, S.info.duration), label: String(s.label || ''), enabled: s.enabled !== false, outName: s.outName || '', color: COLORS[(id - 1) % COLORS.length] };
}
const toSaved = s => ({ start: s.start, end: s.end, label: s.label, enabled: s.enabled, outName: s.outName || undefined });

function renderFileInfo() {
  const i = S.info;
  if (!i) { $('#fileInfo').innerHTML = ''; return; }
  const parts = [];
  if (i.video) parts.push(`${i.video.codec} ${i.video.width}×${i.video.height} ${+i.video.fps.toFixed(3)}fps`);
  if (i.audio.length) parts.push(`${i.audio[0].codec}${i.audio.length > 1 ? ` 외 ${i.audio.length - 1}트랙` : ''}`);
  parts.push(fmtSize(i.size));
  $('#fileInfo').innerHTML = `<b>${esc(i.name + i.ext)}</b> · ${esc(parts.join(' · '))}`;
  $('#fileInfo').title = i.path;
  $('#durTime').textContent = formatTime(i.duration);
}

let scanText = '', waveText = '';
function refreshStatus() { $('#status').textContent = [scanText, waveText].filter(Boolean).join(' · '); }

api.on((name, d) => {
  if (name === 'open') return openFile(d[0]);
  if (!S.info || (d && d.path && d.path !== S.info.path)) return;
  switch (name) {
    case 'scan':
      scanText = `키프레임 분석 중 ${Math.round(clamp(d.time / S.info.duration, 0, 1) * 100)}%`;
      refreshStatus();
      break;
    case 'index':
      S.keyframes = d.keyframes;
      S.frames = d.frames;
      S.scanning = false;
      scanText = `키프레임 ${d.keyframes.length.toLocaleString()}개`;
      refreshStatus();
      changed(false);
      break;
    case 'scanError':
      S.scanning = false;
      scanText = '키프레임 분석 실패';
      refreshStatus();
      toast('키프레임 분석 실패: ' + d.error, true);
      break;
    case 'waveform':
      waveText = `파형 ${Math.round(d.progress * 100)}%`;
      refreshStatus();
      break;
    case 'proxy':
      $('#bannerText').textContent = `미리보기용 사본을 만드는 중… ${Math.round(d.progress * 100)}%`;
      break;
    case 'export':
      if (exportView) exportView(d);
      break;
  }
});

async function loadWaveform() {
  if (!S.info || !S.info.audio.length) { toast('소리 트랙이 없습니다.'); return; }
  const info = S.info;
  waveText = '파형 0%';
  refreshStatus();
  try {
    const w = await call('waveform', null);
    if (w && S.info === info) { S.waveform = w; S.showWave = true; }
  } catch { /* toast already */ }
  waveText = '';
  refreshStatus();
  $('#btnWave').classList.toggle('on', !!S.waveform && S.showWave);
  tl.draw();
}

// ---- 구간 편집 (되돌리기 지원) ----
const snapshot = () => JSON.stringify({ segs: S.segs, cur: S.cur });
function restore(snap) { const o = JSON.parse(snap); S.segs = o.segs; S.cur = o.cur; changed(); }
function commit(fn) {
  const before = snapshot();
  fn();
  normalize();
  if (snapshot() === before) return;
  S.history.push(before);
  if (S.history.length > 300) S.history.shift();
  S.future = [];
  changed();
}
function undo() { if (!S.history.length) return toast('되돌릴 작업이 없습니다.'); S.future.push(snapshot()); restore(S.history.pop()); }
function redo() { if (!S.future.length) return toast('다시 할 작업이 없습니다.'); S.history.push(snapshot()); restore(S.future.pop()); }

function normalize() {
  const d = S.info ? S.info.duration : 0;
  for (const s of S.segs) { s.start = clamp(s.start, 0, d); s.end = clamp(s.end, 0, d); }
  S.segs = S.segs.filter(s => s.end - s.start > 0.0005);
  S.segs.sort((a, b) => a.start - b.start || a.end - b.end);
  if (!S.segs.some(s => s.id === S.cur)) S.cur = S.segs.length ? S.segs[S.segs.length - 1].id : null;
}
function newSeg(start, end) {
  const id = nextId++;
  const seg = { id, start, end, label: '', enabled: true, outName: '', color: COLORS[(id - 1) % COLORS.length] };
  S.segs.push(seg);
  S.cur = id;
  return seg;
}

// 키프레임에 붙이기: 사용자가 켰을 때만 (기본은 꺼짐, 찍은 곳 그대로 자른다)
const snapOn = () => settings.snap && S.info && S.info.video && S.keyframes.length > 0;
// t가 들어 있는 조각. 현재 조각이 해당되면 그것을 고른다. side: 'in'이면 [start, end), 'out'이면 (start, end]
function segAt(t, side) {
  const hit = s => side === 'out' ? (s.start < t - 0.0005 && t <= s.end + EPS) : (s.start <= t + EPS && t < s.end - 0.0005);
  const c = curSeg();
  if (c && hit(c)) return c;
  return S.segs.find(hit) || null;
}

// C / | : 재생 위치에서 자른다 (찍은 곳 그대로). '키프레임에 붙이기'를 켠 경우에만 바로 앞 키프레임에서 자른다.
function cutHere() {
  if (!S.info) return;
  const t = markTime();
  const at = snapOn() ? keyAt(t) : t;
  if (at <= 0.0005) { toast('맨 앞에서는 자를 수 없습니다. 조금 뒤로 가서 자르세요.'); return; }
  const seg = S.segs.find(s => s.start < at - 0.0005 && s.end > at + 0.0005);
  if (!seg) {
    if (S.segs.some(s => Math.abs(s.start - at) < 0.0005)) toast(at < t - 0.0005 ? `바로 앞 키프레임(${formatTime(at)})은 이미 자른 곳입니다.` : '이미 자른 곳입니다.');
    else toast('여기는 조각이 없는 빈 곳입니다.');
    return;
  }
  commit(() => {
    const end = seg.end;
    seg.end = at;
    const n = newSeg(at, end);
    n.enabled = seg.enabled;
  });
  if (at < t - 0.0005) {
    seek(at, true);
    toast(`'키프레임에 붙이기'가 켜져 있어 바로 앞 키프레임 ${formatTime(at)}에서 잘랐습니다.`);
  }
}
// [ : 재생 위치를 조각 시작으로. 빈 곳이면 여기서 다음 조각 전까지 새 조각을 만든다.
function setStart() {
  if (!S.info) return;
  const t = snapOn() ? keyAt(markTime()) : markTime();
  const seg = segAt(t, 'in');
  commit(() => {
    if (seg) { seg.start = t; S.cur = seg.id; }
    else {
      const next = S.segs.find(s => s.start > t + 0.0005);
      newSeg(t, next ? next.start : S.info.duration);
    }
  });
}
// ] : 재생 위치를 조각 끝으로. 빈 곳이면 앞 조각 끝부터 여기까지 새 조각을 만든다.
function setEnd() {
  if (!S.info) return;
  const t = markTime();
  if (t <= 0.0005) return;
  const seg = segAt(t, 'out');
  commit(() => {
    if (seg) { seg.end = t; S.cur = seg.id; }
    else {
      const prev = [...S.segs].reverse().find(s => s.end <= t + EPS);
      newSeg(prev ? prev.end : 0, t);
    }
  });
}
// N: 빈 곳에 새 조각
function addSegment() {
  if (!S.info) return;
  const t = markTime();
  if (segAt(t, 'in')) { toast('여기는 이미 조각 안입니다. 나누려면 C(자르기)를 누르세요.'); return; }
  const next = S.segs.find(s => s.start > t + 0.0005);
  commit(() => newSeg(t, next ? next.start : S.info.duration));
}
// G: 현재 조각을 다음 조각과 합친다 (자른 곳 없애기)
function mergeNext() {
  const i = S.segs.findIndex(s => s.id === S.cur);
  if (i < 0 || i + 1 >= S.segs.length) { toast('합칠 다음 조각이 없습니다.'); return; }
  commit(() => {
    const a = S.segs[i], b = S.segs[i + 1];
    a.end = b.end;
    if (!a.label) a.label = b.label;
    S.segs.splice(i + 1, 1);
  });
}
function resetWhole() {
  if (!S.info) return;
  commit(() => { S.segs = []; newSeg(0, S.info.duration); });
}
function deleteSegment(id = S.cur) {
  const i = S.segs.findIndex(s => s.id === id);
  if (i < 0) return;
  commit(() => {
    S.segs.splice(i, 1);
    const n = S.segs[i] || S.segs[i - 1];
    S.cur = n ? n.id : null;
  });
}
function selectSeg(id, go = true) {
  const seg = S.segs.find(s => s.id === id);
  if (!seg) return;
  S.cur = id;
  if (go) seek(seg.start, true);
  changed(false);
  const row = document.querySelector(`.seg[data-id="${id}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });
}
function selectRelative(n) {
  if (!S.segs.length) return;
  const i = S.segs.findIndex(s => s.id === S.cur);
  selectSeg(S.segs[clamp((i < 0 ? 0 : i + n), 0, S.segs.length - 1)].id);
}
function toggleEnabled(id = S.cur) {
  const seg = S.segs.find(s => s.id === id);
  if (seg) commit(() => { seg.enabled = !seg.enabled; });
}
// 반전: 포함 ↔ 제외를 바꾸고, 조각이 없는 빈 곳은 포함된 새 조각이 된다.
function invertSegments() {
  if (!S.info) return;
  const cur = S.cur;
  commit(() => {
    const gaps = [];
    let t = 0;
    for (const s of S.segs) { if (s.start > t + 0.0005) gaps.push([t, s.start]); t = Math.max(t, s.end); }
    if (S.info.duration > t + 0.0005) gaps.push([t, S.info.duration]);
    for (const s of S.segs) s.enabled = s.enabled === false;
    for (const [a, b] of gaps) newSeg(a, b);
    S.cur = cur;
  });
}

// ---- 화면 그리기 ----
let saveTimer = null;
function changed(save = true) {
  renderSegList();
  refreshTime();
  if (save && S.info) {
    clearTimeout(saveTimer);
    const file = S.info.path, data = { version: 1, segs: S.segs.map(toSaved) };
    saveTimer = setTimeout(() => api.call('saveProject', file, data).catch(() => {}), 600);
  }
}

function refreshTime() {
  const seg = curSeg();
  const shown = video.paused ? markTime() : S.time;
  if (document.activeElement !== $('#curTime')) $('#curTime').value = formatTime(shown);
  for (const [el, v] of [[$('#segStart'), seg && seg.start], [$('#segEnd'), seg && seg.end]]) {
    el.disabled = !seg;
    if (document.activeElement !== el) el.value = seg ? formatTime(v) : '';
  }
  tl.draw();
}

function renderSegList() {
  const list = $('#segList');
  const on = S.segs.filter(s => s.enabled !== false);
  $('#segCount').textContent = S.segs.length ? `${S.segs.length}개` : '';
  if (!S.info) { list.innerHTML = '<div class="none">파일을 열면 여기에 조각이 나옵니다.</div>'; $('#segSummary').textContent = ''; return; }
  if (!S.segs.length) {
    list.innerHTML = `<div class="none">조각이 없습니다.<br><button data-act="reset">전체를 조각 1개로</button></div>`;
  } else {
    list.innerHTML = S.segs.map((s, i) => {
      const real = actualStart(s);
      const warn = real < s.start - 0.0005
        ? `<div class="warn" title="무손실(복사) 자르기는 키프레임에서만 시작할 수 있습니다.">⚠ 무손실로 자르면 ${formatTime(real)}부터 (${(s.start - real).toFixed(3)}초 앞 키프레임) <button class="lnk" data-act="snap">키프레임에 맞추기</button></div>` : '';
      return `<div class="seg ${s.id === S.cur ? 'cur' : ''} ${s.enabled === false ? 'off' : ''}" data-id="${s.id}" style="--c:${s.color}">
        <div class="no">${i + 1}</div>
        <input class="label" value="${esc(s.label)}" placeholder="이름 (파일명에 쓰임)" spellcheck="false">
        <div class="acts">
          <button class="inc" data-act="enable" title="내보내기에 포함/제외 (E)">${s.enabled !== false ? '✓ 포함' : '제외'}</button>
          <button data-act="zoom" title="이 조각 크게 보기 (Z)">확대</button>
          <button data-act="del" title="지우기 (Delete)">✕</button>
        </div>
        <div class="times"><span class="t" data-act="goStart" title="시작으로 이동">${formatTime(s.start)}</span>→<span class="t" data-act="goEnd" title="끝으로 이동">${formatTime(s.end)}</span><span class="d">${fmtDur(s.end - s.start)}</span></div>
        ${warn}
      </div>`;
    }).join('');
  }
  const total = on.reduce((a, s) => a + s.end - s.start, 0);
  const offCount = S.segs.length - on.length;
  $('#segSummary').textContent = S.segs.length ? `내보낼 조각 ${on.length}개 · 합계 ${fmtDur(total)}${offCount ? ` · 제외 ${offCount}개` : ''}` : '';
}

$('#segList').addEventListener('click', e => {
  if (e.target.dataset.act === 'reset') return resetWhole();
  const row = e.target.closest('.seg');
  if (!row) return;
  const id = Number(row.dataset.id);
  const seg = S.segs.find(s => s.id === id);
  const act = e.target.dataset.act;
  if (act === 'del') return deleteSegment(id);
  if (act === 'enable') return toggleEnabled(id);
  if (act === 'zoom') { selectSeg(id); tl.zoomTo(seg.start, seg.end); return; }
  if (act === 'goEnd') { S.cur = id; video.pause(); seek(seg.end, true); changed(false); return; }
  if (act === 'snap') return commit(() => { seg.start = keyAt(seg.start); });
  if (e.target.classList.contains('label')) { if (S.cur !== id) { S.cur = id; refreshTime(); markCurrentRow(); } return; }
  video.pause();
  selectSeg(id);
});
function markCurrentRow() { document.querySelectorAll('.seg').forEach(r => r.classList.toggle('cur', Number(r.dataset.id) === S.cur)); }
$('#segList').addEventListener('input', e => {
  if (!e.target.classList.contains('label')) return;
  const seg = S.segs.find(s => s.id === Number(e.target.closest('.seg').dataset.id));
  if (seg) { seg.label = e.target.value; tl.draw(); }
});
$('#segList').addEventListener('change', e => { if (e.target.classList.contains('label')) changed(); });
$('#segList').addEventListener('keydown', e => { if (e.target.classList.contains('label') && e.key === 'Enter') e.target.blur(); });

// ---- 시간 입력칸 ----
function bindTimeInput(el, apply) {
  const done = () => {
    const v = parseTime(el.value);
    if (Number.isFinite(v)) apply(v); else if (el.value.trim()) toast('시간 형식: 01:02:03.456 / 2:03.5 / 123.25', true);
    el.blur();
    refreshTime();
  };
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); done(); }
    if (e.key === 'Escape') { el.blur(); refreshTime(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      // 화살표로 미세 조정: 1프레임 (Shift 1초)
      e.preventDefault();
      const v = parseTime(el.value);
      if (!Number.isFinite(v)) return;
      const step = e.shiftKey ? 1 : (fps() ? 1 / fps() : 0.01);
      el.value = formatTime(Math.max(0, v + (e.key === 'ArrowUp' ? step : -step)));
    }
  });
  el.addEventListener('blur', () => setTimeout(refreshTime, 0));
  el.addEventListener('focus', () => el.select());
}
bindTimeInput($('#curTime'), v => { video.pause(); seek(v); });
bindTimeInput($('#segStart'), v => {
  const seg = curSeg();
  if (!seg) return;
  if (v >= seg.end) return toast('시작은 끝보다 앞이어야 합니다.', true);
  commit(() => { seg.start = v; });
});
bindTimeInput($('#segEnd'), v => {
  const seg = curSeg();
  if (!seg) return;
  if (v <= seg.start) return toast('끝은 시작보다 뒤여야 합니다.', true);
  commit(() => { seg.end = Math.min(v, S.info.duration); });
});

// ---- 타임라인 ----
let edgeBefore = null, edgeLink = null;
const tl = new Timeline($('#timeline'), {
  state: () => ({ segs: S.segs, cur: S.cur, time: S.time, keyframes: S.keyframes, frames: S.frames, waveform: S.showWave ? S.waveform : null, actualStart: lossless() ? actualStart : null }),
  seek: t => { if (!video.paused) video.pause(); seek(frameAt(t), true); },
  selectAt: t => {
    const inCur = curSeg() && curSeg().start <= t && curSeg().end >= t;
    if (inCur) return;
    const seg = S.segs.find(s => s.start <= t && s.end >= t);
    if (seg) { S.cur = seg.id; changed(false); }
  },
  // 자른 곳(두 조각이 맞닿은 곳)을 끌면 양쪽 조각이 함께 움직인다.
  beginEdge: (seg, which) => {
    edgeBefore = snapshot();
    S.cur = seg.id;
    edgeLink = which === 'start'
      ? S.segs.find(s => s !== seg && Math.abs(s.end - seg.start) < 1e-4) || null
      : S.segs.find(s => s !== seg && Math.abs(s.start - seg.end) < 1e-4) || null;
  },
  moveEdge: (seg, which, t, alt) => {
    t = frameAt(t);
    // 조각 시작(자른 곳 포함)은 키프레임에 붙인다 (Alt를 누르고 끌면 붙이지 않음)
    const isStart = which === 'start' || edgeLink;
    if (isStart && snapOn() && !alt) {
      const k = S.keyframes, i = floorIndex(k, t);
      const cands = [k[i], k[i + 1]].filter(v => v != null);
      const near = cands.sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
      if (near != null && Math.abs(tl.t2x(near) - tl.t2x(t)) < 14) t = near;
    }
    if (which === 'start') {
      t = Math.min(t, seg.end - 0.001);
      if (edgeLink) t = Math.max(t, edgeLink.start + 0.001);
      seg.start = t;
      if (edgeLink) edgeLink.end = t;
    } else {
      t = Math.max(t, seg.start + 0.001);
      if (edgeLink) t = Math.min(t, edgeLink.end - 0.001);
      seg.end = t;
      if (edgeLink) edgeLink.start = t;
    }
    S.time = clamp(t, 0, S.info.duration);
    if (S.canPlay) video.currentTime = S.time + 0.001;
    refreshTime();
  },
  endEdge: () => {
    normalize();
    if (edgeBefore && edgeBefore !== snapshot()) { S.history.push(edgeBefore); S.future = []; }
    edgeBefore = null;
    edgeLink = null;
    changed();
  },
});

// ---- 단추 ----
$('#btnOpen').onclick = async () => openFile(await call('pickFile'));
$('#play').onclick = togglePlay;
$('#framePrev').onclick = () => stepFrame(-1);
$('#frameNext').onclick = () => stepFrame(1);
$('#kfPrev').onclick = () => stepKey(-1);
$('#kfNext').onclick = () => stepKey(1);
$('#btnCut').onclick = cutHere;
$('#btnIn').onclick = setStart;
$('#btnOut').onclick = setEnd;
$('#btnNew').onclick = addSegment;
$('#btnMerge').onclick = mergeNext;
$('#btnToggle').onclick = () => toggleEnabled();
$('#btnDel').onclick = () => deleteSegment();
$('#btnPlaySeg').onclick = playSegment;
$('#btnInvert').onclick = invertSegments;
$('#btnClear').onclick = async () => {
  if (!S.info) return;
  if (await ask('초기화', '자른 곳과 이름을 모두 없애고 전체를 조각 1개로 되돌릴까요? (Ctrl+Z로 되돌릴 수 있습니다)', '초기화', true)) resetWhole();
};
$('#btnAuto').onclick = autoSplitDialog;
$('#btnSettings').onclick = settingsDialog;
// Shift/Ctrl 이동 단추
function jump(kind, dir) {
  if (!S.info) return;
  const sec = kind === 'ctrl' ? settings.stepCtrl : kind === 'shift' ? settings.stepShift : settings.stepAlt;
  video.pause();
  seek(S.time + dir * sec);
}
const fmtStep = sec => sec >= 3600 && sec % 3600 === 0 ? `${sec / 3600}시간` : sec >= 60 ? `${+(sec / 60).toFixed(2)}분` : `${+sec.toFixed(3)}초`;
function renderJumps() {
  document.querySelectorAll('[data-jump]').forEach(b => {
    const dir = b.dataset.jump[0] === '-' ? -1 : 1, kind = b.dataset.jump.slice(1);
    const sec = kind === 'ctrl' ? settings.stepCtrl : settings.stepShift;
    b.textContent = `${dir < 0 ? '−' : '+'}${fmtStep(sec)}`;
    b.title = `${dir < 0 ? '뒤로' : '앞으로'} ${fmtStep(sec)} (${kind === 'ctrl' ? 'Ctrl' : 'Shift'} + ${dir < 0 ? '←' : '→'})`;
    b.onclick = () => jump(kind, dir);
  });
}
renderJumps();
$('#btnExport').onclick = exportDialog;
$('#btnHelp').onclick = helpDialog;
$('#btnSaveSegs').onclick = saveSegmentsFile;
$('#btnLoadSegs').onclick = loadSegmentsFile;
$('#btnWave').onclick = () => {
  if (!S.info) return;
  if (!S.waveform) return loadWaveform();
  S.showWave = !S.showWave;
  $('#btnWave').classList.toggle('on', S.showWave);
  tl.draw();
};
$('#zoomIn').onclick = () => tl.zoom(1 / 1.6);
$('#zoomOut').onclick = () => tl.zoom(1.6);
$('#zoomFit').onclick = () => tl.fit();

$('#snap').checked = settings.snap;
$('#snap').onchange = e => { settings.snap = e.target.checked; saveSettings(); };
$('#rate').value = String(settings.rate);
video.playbackRate = settings.rate;
$('#rate').onchange = e => { settings.rate = Number(e.target.value); video.playbackRate = settings.rate; saveSettings(); e.target.blur(); };
$('#volume').value = settings.volume;
video.volume = settings.volume;
video.muted = settings.muted;
const showMute = () => { $('#mute').textContent = video.muted || video.volume === 0 ? '🔇' : '🔊'; };
showMute();
$('#volume').oninput = e => { video.volume = Number(e.target.value); video.muted = false; settings.volume = video.volume; settings.muted = false; showMute(); saveSettings(); };
$('#volume').onchange = e => e.target.blur();
$('#mute').onclick = () => { video.muted = !video.muted; settings.muted = video.muted; showMute(); saveSettings(); };
// 마우스로 누른 단추가 포커스를 가지면 Space가 그 단추를 또 누르므로 바로 놓는다.
document.addEventListener('click', e => {
  const b = e.target.closest('button, input[type=checkbox]');
  if (b && !b.closest('.modal')) b.blur();
});

// ---- 단축키 (한글 입력 상태에서도 되도록 e.code로 본다) ----
document.addEventListener('keydown', e => {
  if (modals.length) {
    if (e.key === 'Escape') modals[modals.length - 1].close(null);
    return;
  }
  const t = e.target;
  const typing = (t.tagName === 'INPUT' && !['checkbox', 'range', 'radio'].includes(t.type)) || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA';
  if (typing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const c = e.code;
  const handled = () => e.preventDefault();
  if (c === 'F1') { handled(); return helpDialog(); }
  if (c === 'F12') { handled(); return api.call('devtools'); }
  if (ctrl) {
    if (c === 'KeyO') { handled(); $('#btnOpen').click(); }
    else if (c === 'KeyE') { handled(); exportDialog(); }
    else if (c === 'KeyS') { handled(); saveSegmentsFile(); }
    else if (c === 'KeyZ') { handled(); e.shiftKey ? redo() : undo(); }
    else if (c === 'KeyY') { handled(); redo(); }
    else if (c === 'ArrowLeft') { handled(); jump('ctrl', -1); }
    else if (c === 'ArrowRight') { handled(); jump('ctrl', 1); }
    return;
  }
  if (!S.info) return;
  // Shift / Alt + 방향키: 설정한 단위만큼 이동
  if (c === 'ArrowLeft' || c === 'ArrowRight') {
    handled();
    const dir = c === 'ArrowLeft' ? -1 : 1;
    if (e.shiftKey) jump('shift', dir);
    else if (e.altKey) jump('alt', dir);
    else stepFrame(dir);
    return;
  }
  switch (c) {
    case 'Space': handled(); togglePlay(); break;
    case 'KeyC': case 'KeyS': case 'Backslash': case 'IntlYen': case 'IntlBackslash': handled(); cutHere(); break;
    case 'BracketLeft': {
      handled();
      if (e.shiftKey) { const s = curSeg(); if (s) { video.pause(); seek(s.start, true); } } else setStart();
      break;
    }
    case 'BracketRight': {
      handled();
      if (e.shiftKey) { const s = curSeg(); if (s) { video.pause(); seek(s.end, true); } } else setEnd();
      break;
    }
    case 'KeyI': handled(); setStart(); break;
    case 'KeyO': handled(); setEnd(); break;
    case 'KeyN': handled(); addSegment(); break;
    case 'KeyG': handled(); mergeNext(); break;
    case 'KeyP': handled(); playSegment(); break;
    case 'KeyE': handled(); toggleEnabled(); break;
    case 'KeyM': handled(); $('#mute').click(); break;
    case 'KeyZ': { handled(); const s = curSeg(); if (s) tl.zoomTo(s.start, s.end); break; }
    case 'Delete': case 'Backspace': handled(); deleteSegment(); break;
    case 'PageUp': handled(); video.pause(); seek(S.time - 10); break;
    case 'PageDown': handled(); video.pause(); seek(S.time + 10); break;
    case 'Comma': handled(); stepKey(-1); break;
    case 'Period': handled(); stepKey(1); break;
    case 'ArrowUp': handled(); video.pause(); selectRelative(-1); break;
    case 'ArrowDown': handled(); video.pause(); selectRelative(1); break;
    case 'Home': handled(); video.pause(); seek(0); break;
    case 'End': handled(); video.pause(); seek(S.info.duration); break;
    case 'Equal': case 'NumpadAdd': handled(); tl.zoom(1 / 1.6); break;
    case 'Minus': case 'NumpadSubtract': handled(); tl.zoom(1.6); break;
    case 'Digit0': case 'Numpad0': handled(); tl.fit(); break;
  }
});

// ---- 끌어다 놓기 ----
let dragDepth = 0;
document.addEventListener('dragenter', e => { e.preventDefault(); if (++dragDepth === 1) $('#dropHint').hidden = false; });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropHint').hidden = true; } });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropHint').hidden = true;
  const f = e.dataTransfer.files[0];
  if (f) openFile(api.pathOf(f));
});

// ---- 구간 목록 파일 ----
async function saveSegmentsFile() {
  if (!S.info || !S.segs.length) return toast('저장할 구간이 없습니다.');
  const p = await call('saveSegments', { app: 'DDA_CUT', file: S.info.name + S.info.ext, duration: S.info.duration, segs: S.segs.map(toSaved) }, S.info.name);
  if (p) toast('구간 목록을 저장했습니다.');
}
async function loadSegmentsFile() {
  if (!S.info) return toast('먼저 영상을 여세요.');
  const data = await call('loadSegments');
  if (!data) return;
  const list = (Array.isArray(data) ? data : data.segs || []).map(fromSaved).filter(Boolean);
  if (!list.length) return toast('불러올 구간이 없습니다.', true);
  commit(() => { S.segs = list; S.cur = list[0].id; });
  toast(`구간 ${list.length}개를 불러왔습니다.`);
}

// ---- 자동 분할 ----
async function autoSplitDialog() {
  if (!S.info) return toast('먼저 파일을 여세요.');
  const d = S.info.duration;
  const body = `
    <div class="row"><span class="key">나누는 방법</span>
      <div class="choice"><label><input type="radio" name="how" value="count" checked> 똑같이 N개로</label><label><input type="radio" name="how" value="every"> 일정 시간마다</label></div></div>
    <div class="row" id="rowCount"><span class="key">개수</span><input id="splitCount" value="2" style="width:80px"> 개 <span class="hint" id="countHint"></span></div>
    <div class="row" id="rowEvery" hidden><span class="key">간격</span><input id="splitEvery" class="mono" value="00:10:00.000" style="width:130px"> <span class="hint" id="everyHint"></span></div>
    <label class="row"><input type="checkbox" id="splitSnap" ${S.info.video && S.keyframes.length ? 'checked' : 'disabled'}> 나누는 곳을 가까운 키프레임에 맞추기 (무손실 자르기에 좋음)</label>
    <div class="hint">지금 자른 곳은 없애고 새로 자릅니다. (Ctrl+Z로 되돌릴 수 있습니다)</div>`;
  const ok = await modal({
    title: '자동 자르기', body, small: true,
    buttons: [{ label: '취소', value: false }, { label: '자르기', value: true, primary: true }],
    onOpen(m) {
      const upd = () => {
        const how = m.querySelector('input[name=how]:checked').value;
        m.querySelector('#rowCount').hidden = how !== 'count';
        m.querySelector('#rowEvery').hidden = how !== 'every';
        const n = parseInt(m.querySelector('#splitCount').value, 10);
        m.querySelector('#countHint').textContent = n > 0 ? `한 조각 약 ${fmtDur(d / n)}` : '';
        const ev = parseTime(m.querySelector('#splitEvery').value);
        m.querySelector('#everyHint').textContent = ev > 0 ? `약 ${Math.ceil(d / ev)}개` : '';
      };
      m.addEventListener('input', upd);
      m.addEventListener('change', upd);
      upd();
      m._read = () => ({ how: m.querySelector('input[name=how]:checked').value, n: parseInt(m.querySelector('#splitCount').value, 10), every: parseTime(m.querySelector('#splitEvery').value), snap: m.querySelector('#splitSnap').checked });
      autoSplitDialog.read = m._read;
    },
  });
  if (!ok) return;
  const o = autoSplitDialog.read();
  let cuts = [];
  if (o.how === 'count') {
    if (!(o.n >= 1 && o.n <= 10000)) return toast('개수는 1~10000 사이로 넣으세요.', true);
    for (let i = 1; i < o.n; i++) cuts.push(d * i / o.n);
  } else {
    if (!(o.every > 0.05)) return toast('간격을 01:00 / 90.5 처럼 넣으세요.', true);
    if (d / o.every > 10000) return toast('구간이 너무 많아집니다.', true);
    for (let t = o.every; t < d - 0.01; t += o.every) cuts.push(t);
  }
  if (o.snap) cuts = cuts.map(t => {
    const k = S.keyframes, i = floorIndex(k, t);
    return [k[i], k[i + 1]].filter(v => v != null).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0] ?? t;
  });
  else if (S.frames) cuts = cuts.map(frameAt);
  const pts = [0, ...cuts, d].filter((t, i, a) => i === 0 || t - a[i - 1] > 0.0005);
  commit(() => {
    S.segs = [];
    for (let i = 0; i < pts.length - 1; i++) newSeg(pts[i], pts[i + 1]);
    S.cur = S.segs.length ? S.segs[0].id : null;
  });
  toast(`조각 ${S.segs.length}개로 잘랐습니다.`);
}

// ---- 단축키 안내 ----
function helpDialog() {
  const keys = [
    ['C  또는  |', '여기서 자르기'], ['Space', '재생 / 멈춤'],
    ['[', '조각 시작을 여기로'], [']', '조각 끝을 여기로'],
    ['E', '조각 빼기 / 넣기'], ['G', '다음 조각과 합치기'],
    ['Delete', '조각 지우기'], ['N', '빈 곳에 새 조각'],
    ['P', '현재 조각만 재생'], ['Z', '현재 조각 크게 보기'],
    ['← / →', '1프레임 이동'], ['Alt + ← / →', `${fmtStep(settings.stepAlt)} 이동`],
    ['Shift + ← / →', `${fmtStep(settings.stepShift)} 이동`], ['Ctrl + ← / →', `${fmtStep(settings.stepCtrl)} 이동`],
    [', / .', '이전 / 다음 키프레임'], ['↑ / ↓', '이전 / 다음 조각'],
    ['Shift + [ / ]', '조각 시작 / 끝으로 가기'], ['Home / End', '파일 처음 / 끝'],
    ['+ / - / 0', '확대 / 축소 / 전체'], ['마우스 휠', '확대·축소 (Shift: 좌우)'],
    ['Ctrl + Z / Y', '되돌리기 / 다시'], ['Ctrl + E', '모두 내보내기'],
    ['Ctrl + O', '파일 열기'], ['Ctrl + S', '조각 목록 저장'],
  ];
  const body = `<div class="keys">${keys.map(([k, v]) => `<div><kbd>${esc(k)}</kbd></div><div>${esc(v)}</div>`).join('')}</div>
    <div class="hint">
    <b>기본 흐름</b>: 파일을 열면 전체가 조각 1개입니다 → 원하는 곳에서 <kbd>C</kbd>로 자릅니다 → 필요 없는 조각은 <kbd>E</kbd>로 빼거나 지웁니다 → <b>모두 내보내기</b>.<br>
    타임라인의 ✂ 표시(자른 곳)를 끌면 맞닿은 두 조각이 함께 움직입니다. Alt를 누른 채 끌면 키프레임에 붙지 않습니다.<br>
    <b>자르는 위치</b>: 찍은 곳 그대로 자릅니다. 내보내기의 기본 방식인 <b>스마트</b>는 자른 곳 근처 몇 프레임만 아주 높은 화질로 다시 만들고, 나머지 화면과 소리는 원본 그대로 복사합니다.
    100% 복사만 원하면 내보내기에서 "100% 복사"를 고르고 도구줄의 "키프레임에 붙이기"를 켜세요 (자르는 곳이 바로 앞 키프레임으로 옮겨집니다).<br>
    Shift/Ctrl/Alt 이동 단위는 <b>⚙ 설정</b>에서 바꿀 수 있습니다.</div>`;
  modal({ title: '단축키와 사용법', body });
}

// ---- 설정 ----
async function settingsDialog() {
  const body = `
    <div class="hint">방향키로 이동하는 단위를 정합니다. 소수도 됩니다 (예: 0.5분 = 30초).</div>
    <div class="row"><span class="key">Shift + ← / →</span><span class="field"><input id="sShift" value="${+(settings.stepShift / 60).toFixed(3)}"> 분</span></div>
    <div class="row"><span class="key">Ctrl + ← / →</span><span class="field"><input id="sCtrl" value="${+(settings.stepCtrl / 60).toFixed(3)}"> 분</span></div>
    <div class="row"><span class="key">Alt + ← / →</span><span class="field"><input id="sAlt" value="${+settings.stepAlt.toFixed(3)}"> 초</span></div>
    <div class="row"><span class="key">← / →</span><span class="hint">1프레임 (소리 파일은 0.01초)</span></div>`;
  let vals = null;
  const ok = await modal({
    title: '설정', body, small: true,
    buttons: [{ label: '기본값', value: 'reset' }, { label: '취소', value: false }, {
      label: '저장', value: true, primary: true,
      check: m => {
        const n = id => parseFloat(String(m.querySelector(id).value).replace(',', '.'));
        vals = { stepShift: n('#sShift') * 60, stepCtrl: n('#sCtrl') * 60, stepAlt: n('#sAlt') };
        if (Object.values(vals).some(v => !(v > 0 && v <= 86400))) { toast('0보다 큰 숫자를 넣으세요.', true); return false; }
        return true;
      },
    }],
  });
  if (ok === 'reset') Object.assign(settings, { stepShift: 60, stepCtrl: 600, stepAlt: 1 });
  else if (ok && vals) Object.assign(settings, vals);
  else return;
  saveSettings();
  renderJumps();
  toast(`이동 단위: Shift ${fmtStep(settings.stepShift)} · Ctrl ${fmtStep(settings.stepCtrl)} · Alt ${fmtStep(settings.stepAlt)}`);
}

// ---- 내보내기 ----
let exportView = null;
async function exportDialog() {
  if (!S.info) return toast('먼저 파일을 여세요.');
  if (S.exporting) return;
  const info = S.info;
  const segs = S.segs.filter(s => s.enabled !== false);
  if (!segs.length) return toast(S.segs.length ? '포함된 조각이 없습니다. 조각을 E로 넣으세요.' : '조각이 없습니다. [초기화]를 누르면 전체가 조각 1개가 됩니다.', true);
  const hasAudio = info.audio.length > 0;
  if (!hasAudio && settings.format !== 'copy') settings.format = 'copy';
  const outDir = () => settings.outDirMode === 'custom' && settings.outDir ? settings.outDir : info.dir;
  const tracks = info.audio.map((a, i) => `<option value="${a.index}">${i + 1}. ${esc(a.codec)} ${a.channels || ''}ch ${a.lang ? esc(a.lang) : ''} ${a.title ? esc(a.title) : ''}</option>`).join('');

  const body = document.createElement('div');
  body.style.cssText = 'display:flex;flex-direction:column;gap:12px';
  body.innerHTML = `
    <div class="row"><span class="key">저장할 폴더</span>
      <input id="xDir" class="grow" readonly>
      <button id="xDirPick">바꾸기…</button><button id="xDirSame">원본 폴더</button></div>
    <div class="row"><span class="key">형식</span>
      <div class="choice">
        <label><input type="radio" name="fmt" value="copy"> 원본 형식 그대로 (${esc(info.ext)}) · 무손실</label>
        <label><input type="radio" name="fmt" value="mp3" ${hasAudio ? '' : 'disabled'}> MP3 (소리만)</label>
        <label><input type="radio" name="fmt" value="wav" ${hasAudio ? '' : 'disabled'}> WAV (소리만 · 무손실)</label>
      </div></div>
    <div class="row" id="xCutRow"><span class="key">자르기 방식</span>
      <div class="choice">
        <label><input type="radio" name="cut" value="smart"> 스마트 (권장) · 찍은 곳 그대로</label>
        <label><input type="radio" name="cut" value="keyframe"> 100% 복사 · 키프레임에서 시작</label>
        <label><input type="radio" name="cut" value="exact"> 전체 다시 만들기</label>
      </div></div>
    <div class="hint" id="xCutHint"></div>
    <div class="row" id="xMp3Row"><span class="key">MP3 음질</span>
      <select id="xBitrate"><option value="320k">320 kbps (최고)</option><option value="256k">256 kbps</option><option value="192k">192 kbps</option><option value="128k">128 kbps</option><option value="v0">VBR V0 (가변 최고)</option></select></div>
    <div class="row" id="xTrackRow"><span class="key">소리 트랙</span><select id="xTrack">${tracks}</select></div>
    <div class="row"><span class="key">내보내기 방식</span>
      <div class="choice">
        <label><input type="radio" name="merge" value="0"> 조각마다 따로 (${segs.length}개 파일)</label>
        <label><input type="radio" name="merge" value="1" ${segs.length < 2 ? 'disabled' : ''}> 하나로 합치기</label>
      </div></div>
    <div class="row" id="xTplRow"><span class="key">파일 이름 규칙</span><input id="xTpl" class="grow" spellcheck="false"><button id="xReset" title="직접 고친 이름을 모두 규칙대로 되돌립니다">규칙대로</button></div>
    <div class="row" id="xTokRow"><span class="key"></span><div class="chips">
      ${['{파일명}', '{번호}', '{구간이름}', '{시작}', '{끝}', '{길이}'].map(t => `<button data-tok="${t}">${t}</button>`).join('')}
      <span class="hint">눌러서 넣기 · 구간이름이 비면 앞의 - 도 같이 빠집니다</span></div></div>
    <div class="row" id="xMergeRow"><span class="key">합친 파일 이름</span><input id="xMergeName" class="grow" spellcheck="false"><span class="mono xExt"></span></div>
    <div class="namesBox" id="xNamesBox"><table class="names"><thead><tr><th>#</th><th>구간</th><th style="width:55%">파일 이름 (직접 고칠 수 있음)</th><th></th></tr></thead><tbody id="xNames"></tbody></table></div>
    <div class="row"><span class="key">같은 이름이 있으면</span>
      <div class="choice"><label><input type="radio" name="ow" value="0"> 번호 붙이기 " (1)"</label><label><input type="radio" name="ow" value="1"> 덮어쓰기</label></div></div>`;

  const q = s => body.querySelector(s);
  const radio = (name, v) => { const el = body.querySelector(`input[name=${name}][value="${v}"]`); if (el && !el.disabled) el.checked = true; };
  radio('fmt', settings.format); radio('cut', settings.cutMode); radio('merge', settings.merge && segs.length > 1 ? '1' : '0'); radio('ow', settings.overwrite ? '1' : '0');
  q('#xBitrate').value = settings.mp3Bitrate;
  q('#xTpl').value = settings.template;
  q('#xMergeName').value = settings.mergeName;
  q('#xDir').value = outDir();

  const ext = () => settings.format === 'mp3' ? '.mp3' : settings.format === 'wav' ? '.wav' : info.ext;
  const nameOf = (s, i) => s.outName || renderName(settings.template, { name: info.name, index: i, total: segs.length, label: s.label, start: s.start, end: s.end });
  function renderNames() {
    q('#xNames').innerHTML = segs.map((s, i) => `<tr data-i="${i}">
      <td>${S.segs.indexOf(s) + 1}</td>
      <td class="mono">${formatTime(s.start)} → ${formatTime(s.end)}</td>
      <td><input value="${esc(nameOf(s, i))}" class="${s.outName ? 'custom' : ''}" spellcheck="false"></td>
      <td class="mono">${esc(ext())}</td></tr>`).join('');
  }
  function update() {
    settings.format = body.querySelector('input[name=fmt]:checked').value;
    settings.cutMode = body.querySelector('input[name=cut]:checked').value;
    settings.merge = body.querySelector('input[name=merge]:checked').value === '1';
    settings.overwrite = body.querySelector('input[name=ow]:checked').value === '1';
    settings.mp3Bitrate = q('#xBitrate').value;
    settings.template = q('#xTpl').value;
    settings.mergeName = q('#xMergeName').value;
    saveSettings();
    const isCopy = settings.format === 'copy';
    q('#xCutRow').hidden = !isCopy || !info.video;
    q('#xMp3Row').hidden = settings.format !== 'mp3';
    q('#xTrackRow').hidden = isCopy || info.audio.length < 2;
    q('#xMergeRow').hidden = !settings.merge;
    q('#xTplRow').hidden = q('#xTokRow').hidden = q('#xNamesBox').hidden = settings.merge;
    body.querySelectorAll('.xExt').forEach(e => { e.textContent = ext(); });
    let hint = '';
    if (isCopy && info.video) {
      const smartOk = /^(h264|hevc)$/.test(info.video.codec);
      if (settings.cutMode === 'smart') {
        hint = smartOk
          ? '찍은 프레임 그대로 자릅니다. 자른 곳 ~ 다음 키프레임 사이 몇 프레임만 같은 코덱으로 아주 높은 화질(CRF 10)로 다시 만들고, <b>나머지 화면과 소리·자막은 원본 그대로 복사</b>합니다.'
          : `<span class="hint warn">이 화면 코덱(${esc(info.video.codec)})은 스마트 컷을 지원하지 않아, 키프레임이 아닌 곳에서 시작하는 조각은 화면 전체를 아주 높은 화질로 다시 만듭니다.</span>`;
      } else if (settings.cutMode === 'exact') hint = '화면 전체를 아주 높은 화질(CRF 14)로 다시 만듭니다. 소리·자막은 원본 그대로 복사합니다. 시간이 가장 오래 걸립니다.';
      else {
        const off = segs.filter(s => keyAt(s.start) < s.start - 0.0005).length;
        hint = '화면·소리를 전혀 다시 만들지 않고 100% 복사합니다. 대신 영상은 키프레임에서만 시작할 수 있습니다.';
        if (off) hint = `<span class="hint warn">⚠ ${off}개 조각의 시작이 키프레임이 아니어서 조금 앞(키프레임)부터 잘립니다. 찍은 곳 그대로 자르려면 '스마트'를 고르세요.</span><br>` + hint;
      }
    } else if (isCopy) hint = '소리를 다시 만들지 않고 그대로 복사합니다 (손실 0%).';
    else if (settings.format === 'mp3') hint = 'MP3로 다시 만듭니다. 자르는 위치는 샘플 단위로 정확합니다.';
    else hint = '압축하지 않은 PCM WAV로 만듭니다. 자르는 위치는 샘플 단위로 정확합니다.';
    q('#xCutHint').innerHTML = hint;
    renderNames();
  }
  body.addEventListener('change', e => { if (!e.target.closest('#xNames')) update(); });
  q('#xTpl').addEventListener('input', update);
  q('#xMergeName').addEventListener('input', update);
  q('#xNames').addEventListener('input', e => {
    const s = segs[Number(e.target.closest('tr').dataset.i)];
    s.outName = e.target.value.trim() && e.target.value !== renderName(settings.template, { name: info.name, index: segs.indexOf(s), total: segs.length, label: s.label, start: s.start, end: s.end }) ? e.target.value : '';
    e.target.classList.toggle('custom', !!s.outName);
  });
  q('#xReset').onclick = () => { segs.forEach(s => { s.outName = ''; }); renderNames(); };
  body.querySelectorAll('[data-tok]').forEach(b => { b.onclick = () => {
    const inp = settings.merge ? q('#xMergeName') : q('#xTpl');
    const p = inp.selectionStart ?? inp.value.length;
    inp.value = inp.value.slice(0, p) + b.dataset.tok + inp.value.slice(inp.selectionEnd ?? p);
    inp.focus(); update();
  }; });
  q('#xDirPick').onclick = async () => {
    const d = await call('pickDir', outDir());
    if (d) { settings.outDir = d; settings.outDirMode = 'custom'; saveSettings(); q('#xDir').value = outDir(); }
  };
  q('#xDirSame').onclick = () => { settings.outDirMode = 'same'; saveSettings(); q('#xDir').value = outDir(); };
  update();

  const go = await modal({ title: `모두 내보내기 — 조각 ${segs.length}개 · ${info.name}${info.ext}`, body, buttons: [{ label: '취소', value: false }, { label: `${settings.merge && segs.length > 1 ? '하나로 합쳐' : `${segs.length}개`} 내보내기`, value: true, primary: true }] });
  changed(); // 고친 파일 이름 저장
  if (!go) return;

  const names = segs.map((s, i) => Naming.sanitize(nameOf(s, i)) || `${info.name}-${i + 1}`);
  const mergeName = Naming.sanitize(renderName(settings.mergeName, { name: info.name, index: 0, total: 1, label: '', start: segs[0].start, end: segs[segs.length - 1].end })) || `${info.name}-merged`;
  const job = {
    segments: segs.map((s, i) => ({ start: s.start, end: s.end, name: names[i] })),
    outDir: outDir(), format: settings.format, cutMode: settings.cutMode, mp3Bitrate: settings.mp3Bitrate,
    audioTrack: settings.format !== 'copy' && info.audio.length ? Number(q('#xTrack').value) : null,
    merge: settings.merge && segs.length > 1, mergeName, overwrite: settings.overwrite,
  };
  runExport(job, names);
}

async function runExport(job, names) {
  S.exporting = true;
  const rows = job.merge ? [`${job.mergeName} (구간 ${job.segments.length}개 합치기)`] : names;
  const body = document.createElement('div');
  body.style.cssText = 'display:flex;flex-direction:column;gap:10px';
  body.innerHTML = `
    <div class="row"><span id="pText" class="grow">준비 중…</span><span id="pPct" class="mono"></span></div>
    <div class="bar"><div id="pBar"></div></div>
    <div class="namesBox"><table class="names"><tbody>${rows.map((n, i) => `<tr><td>${i + 1}</td><td>${esc(n)}</td><td class="st" id="st${i}">대기</td></tr>`).join('')}</tbody></table></div>`;
  let finished = false;
  const p = modal({
    title: '내보내는 중', body,
    buttons: [{ label: '폴더 열기', value: 'open', id: 'pOpen' }, { label: '취소', value: 'cancel', id: 'pCancel', danger: true }],
    onOpen(m) { m.querySelector('#pOpen').hidden = true; },
  });
  const q = s => body.querySelector(s);
  exportView = d => {
    if (d.status === 'waiting') { q('#pText').textContent = '키프레임 분석이 끝나기를 기다리는 중…'; return; }
    if (d.overall != null) { q('#pBar').style.width = `${(d.overall * 100).toFixed(1)}%`; q('#pPct').textContent = `${Math.floor(d.overall * 100)}%`; }
    const i = job.merge ? 0 : d.index;
    const st = q(`#st${i}`);
    if (d.status === 'merging') { q('#pText').textContent = '구간을 하나로 합치는 중…'; return; }
    if (job.merge) { q('#pText').textContent = `구간 ${d.index + 1}/${job.segments.length} 자르는 중…`; if (st) { st.className = 'st run'; st.textContent = `${d.index + 1}/${job.segments.length}`; } return; }
    q('#pText').textContent = `${d.index + 1}/${job.segments.length} 내보내는 중…`;
    if (!st) return;
    if (d.status === 'running') { st.className = 'st run'; st.textContent = `${Math.floor((d.progress || 0) * 100)}%`; }
    if (d.status === 'done') { st.className = 'st ok'; st.textContent = '✓ 완료'; st.title = d.file; }
    if (d.status === 'error') { st.className = 'st err'; st.textContent = '✕ 실패'; st.title = d.error; }
  };
  const cancelBtn = () => document.querySelector('#pCancel');
  const finish = (text, ok) => {
    finished = true;
    q('#pText').textContent = text;
    const c = cancelBtn();
    if (c) { c.textContent = '닫기'; c.className = ''; }
    const o = document.querySelector('#pOpen');
    if (o && ok) { o.hidden = false; o.className = 'primary'; }
  };

  // 대화상자 단추 처리 (내보내는 중에는 닫히지 않게)
  const loopUntilClosed = async () => {
    for (let v = await p; ; v = await reopen()) {
      if (v === 'open') { api.call('openDir', job.outDir); if (!finished) continue; return; }
      if (finished) return;
      // 취소 단추만 멈춘다. Esc로 닫으려 하면 창을 다시 띄운다.
      if (v === 'cancel') api.call('cancelExport');
    }
  };
  // modal은 단추를 누르면 닫히므로, 끝나기 전에 눌렸으면 같은 내용을 다시 띄운다.
  const reopen = () => modal({ title: '내보내는 중', body, buttons: [{ label: '폴더 열기', value: 'open', id: 'pOpen' }, { label: finished ? '닫기' : '취소', value: 'cancel', id: 'pCancel', danger: !finished }], onOpen(m) { if (!finished) m.querySelector('#pOpen').hidden = true; else m.querySelector('#pOpen').className = 'primary'; } });
  const closing = loopUntilClosed();

  try {
    const r = await api.call('export', job);
    if (r.cancelled) finish('취소했습니다. 만들던 파일은 지웠습니다.', false);
    else {
      const ok = r.results.filter(x => x.ok).length, bad = r.results.length - ok;
      if (job.merge && ok) { const st = q('#st0'); st.className = 'st ok'; st.textContent = '✓ 완료'; st.title = r.results[0].file; }
      q('#pBar').style.width = '100%'; q('#pPct').textContent = '100%';
      finish(bad ? `${ok}개 완료, ${bad}개 실패 (실패한 줄에 마우스를 올리면 이유가 보입니다)` : `완료! ${job.merge ? '합친 파일 1개' : `${ok}개 파일`}를 만들었습니다.`, ok > 0);
      toast(bad ? `${bad}개 실패` : '내보내기 완료', !!bad);
    }
  } catch (e) {
    finish('실패: ' + e.message, false);
    toast('내보내기 실패: ' + e.message, true, 6000);
  } finally {
    S.exporting = false;
    exportView = null;
  }
  await closing;
}

// ---- 시작 ----
renderSegList();
refreshTime();
requestAnimationFrame(loop);
api.version().then(v => { $('#empty').querySelector('.muted').insertAdjacentHTML('afterend', `<p class="muted" style="margin-top:14px;font-size:11px">v${esc(v)}</p>`); });
