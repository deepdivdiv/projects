(function () {
  const $ = id => document.getElementById(id);
  const B = window.Bridge;
  const PLAY = 'M7 4l13 8-13 8z', PAUSE = 'M6 4h4.5v16H6zM13.5 4H18v16h-4.5z';

  let browsing = null, folder = null, index = 0, position = 0, duration = 0, playing = false;
  // 버튼을 누르면 이 단계로 넘기고, 좌우로 밀면 0.05씩 세밀하게 바꾼다.
  const SPEEDS = [1, 1.25, 1.5, 1.75, 2], SPEED_MIN = 0.5, SPEED_MAX = 2, SPEED_STEP = 0.05;
  const roundSpeed = v => Math.round(v * 100) / 100;
  const speedText = v => roundSpeed(v) + "x";
  const isIOS = !!(window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'ios');
  const SAVED_TEXT = B.web ? '저장했습니다.' : isIOS ?'파일 앱 > DIV AUDIO APP > 내보내기에 저장했습니다.' : 'Download 폴더에 저장했습니다.';
  let storeMode = false, sheetColl = null, systemFontLoaded = false;
  // 폰의 탐색·라이브러리 부분에서 선언하던 값. 그 부분은 잘라 내지만 남은 코드가 읽는다.
  let nowArtist = '', libTab = 'folder', libTagEdit = false, uiReady = false;
  // 재생 기록(달력)은 PC에 없다. 전체 내보내기·들여오기가 부르는 이름만 둔다.
  const L = window.LibUtil;
  const pullListens = async () => {}, flushLog = () => {}, logDirty = new Set(), logMonths = {};
  let logTimer = 0;
  let speed = 1, toastTimer = 0, infoToken = null, lastExport = null;
  let dragging = false, sheetMode = null, editing = null, artToken = 0, currentArt = null;
  let sleepUntil = 0, sleepEnd = false;

  // ---- 저장 ----
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  // 앨범아트가 없는 트랙에 보여 줄 그림(설정에서 고른 이미지, data URL). 없으면 음표 그림.
  let noArtImage = load('noArtImage', null);
  // 다이얼 테마: 파형(트랙마다 한 번 재서 저장), 표지에서 뽑은 빛 색, 끌고 있는 위치
  const DIAL_POINTS = 150, DIAL_KEEP = 200;
  const dial = { waves: load('waves', {}), asked: new Set(), acc: 'hsl(35 14% 78%)', held: null, heldAll: null, drawn: '', knob: false, raw: null, uri: null, marks: [] };
  const marks = () => load('bookmarks', []);

  // ---- 시간 ----
  const pad = n => String(n).padStart(2, '0');
  function fmt(ms) {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return (h ? h + ':' + pad(m) : pad(m)) + ':' + pad(s % 60);
  }
  function parseTime(t) {
    const p = t.trim().split(':'), last = p.length - 1;
    if (p.length < 2 || p.length > 3 || !p.every((x, i) => (i === last ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(x))) return null;
    return Math.round(p.reduce((a, x) => a * 60 + Number(x), 0) * 1000);
  }
  // 북마크 입력용: 0.1초까지 보여 준다.
  const fmtFine = ms => fmt(ms) + '.' + Math.floor(Math.max(0, ms) % 1000 / 100);
  // 네이티브는 0.5초마다 위치를 알려 준다. 그 사이에 흐른 만큼 더해 지금 들리는 위치를 구한다.
  let positionAt = 0;
  const livePosition = () => Math.min(duration || Infinity, position + (playing ? Math.min(1500, performance.now() - positionAt) * (speed || 1) : 0));

  // ---- 폴더 계산 ----
  const track = () => folder && folder.tracks[index];
  const folderTotal = () => folder.tracks.reduce((a, t) => a + t.duration, 0);
  const folderPos = () => folder.tracks.slice(0, index).reduce((a, t) => a + t.duration, 0) + position;
  function locate(ms) {
    let left = ms;
    for (let i = 0; i < folder.tracks.length; i++) {
      if (left < folder.tracks[i].duration) return { index: i, position: left };
      left -= folder.tracks[i].duration;
    }
    const last = folder.tracks.length - 1;
    return { index: last, position: folder.tracks[last].duration };
  }

  // ---- 화면 전환 ----
  const BOTTOM_SHEETS = { info: () => closeInfo() };
  function closeBottom(id) { (BOTTOM_SHEETS[id] || (() => { $(id).hidden = true; }))(); }
  const wideMq = matchMedia('(min-width: 860px)');
  const isWide = () => wideMq.matches;
  let leftScreen = 'folders';
  // 넓은 창에서는 플레이어가 hidden이어도 목록 옆에 보인다(pc.css). 접으면(folded) 안 보인다.
  const playerShown = () => $('player').getClientRects().length > 0;
  function show(id) {
    if (id !== 'player') leftScreen = id;
    const shown = isWide() && id === 'player' ? leftScreen : id;
    for (const s of ['folders', 'player', 'sheet', 'settings']) $(s).hidden = s !== shown;
    renderDial();
  }
  wideMq.addEventListener('change', () => show(leftScreen));
  // 재생 화면에 들어오기 직전에 보던 목록. 재생 화면에서 나가면 그 목록으로 돌아간다.
  // 재생 화면에서 연 파일·북마크 리스트는 재생 화면의 일부라서 기억하지 않는다.
  let returnTo = null;
  function rememberReturn() {
    if (!uiReady) return;
    if (!$('folders').hidden) {
      returnTo = { screen: 'folders', scroll: { browseList: $('browseList').scrollTop, libList: $('libList').scrollTop } };
    } else if (!$('sheet').hidden && (sheetMode === 'coll' || sheetMode === 'collMarks') && sheetColl) {
      returnTo = { screen: 'sheet', mode: sheetMode, coll: sheetColl, scroll: $('sheetList').scrollTop };
    }
  }

  function setSeek(el, ratio) { el.value = Math.round(ratio * 1000); el.style.setProperty('--p', ratio * 100 + '%'); }

  function renderProgress() {
    if (!folder) return;
    const total = folderTotal(), fr = total ? folderPos() / total : 0, tr = duration ? position / duration : 0;
    $('folderPct').textContent = Math.floor(fr * 100) + '%';
    if (!dragging) {
      setSeek($('folderSeek'), fr); setSeek($('trackSeek'), tr);
      // 누르면 '들은 시간 / 전체' ↔ '들은 시간 / -남은 시간'(배속 반영)
      $('folderTime').textContent = `${fmt(folderPos())} / ${prefs.showFolderLeft ? '-' + fmt(Math.max(0, total - folderPos()) / (speed || 1)) : fmt(total)}`;
      $('folderTime').classList.toggle('left', !!prefs.showFolderLeft);
      $('timeCur').textContent = fmt(position);
    }
    // 오른쪽 시간을 누르면 전체 길이 ↔ 남은 시간. 남은 시간은 배속을 반영한 실제로 걸리는 시간이다.
    const left = Math.max(0, duration - position) / (speed || 1);
    $('timeDur').textContent = prefs.showLeft ? '-' + fmt(left) : fmt(duration);
    $('timeDur').classList.toggle('left', !!prefs.showLeft);
    $('playIcon').setAttribute('d', playing ? PAUSE : PLAY);
    renderMini();
    liveProgress();
    renderDial();
  }
  // 같은 앨범의 곡으로 넘어갈 때 깜빡이지 않도록 결과가 온 뒤에만 교체한다.
  let realArt = null; // 트랙에 실제로 들어 있는 앨범아트(없으면 null)
  function setArt(url) {
    realArt = url || null;
    url = url || noArtImage;
    if (url === currentArt) return;
    currentArt = url;
    $('art').hidden = !url;
    for (const box of [$('art').parentElement, $('art').parentElement.parentElement]) { box.classList.toggle('hasArt', !!url); box.classList.toggle('noArt', !url); }
    if (url) $('art').src = url;
    // 배경에는 트랙에 든 앨범아트만 쓴다. '앨범아트가 없을 때' 그림은 배경으로 깔지 않는다.
    $('bgArt').classList.toggle('on', !!realArt);
    $('bgWave').classList.toggle('on', !!realArt);
    if (realArt) $('bgArt').src = realArt;
    tintFromArt(realArt);
  }
  // LP 소리골: 진하기가 제각각인 가는 원호를 한 번만 그려 둔다. 검은 선은 곱하기처럼 표지를 어둡게, 흰 선은 살짝 밝게 한다.
  // 원을 다 잇지 않고 군데군데 끊어서, 판이 돌 때 결이 도는 것이 보인다.
  (function drawGrooves() {
    const cv = $('grooves'), cx = cv.getContext('2d'), c = cv.width / 2, R = c * .955;
    const line = (r, from, len, rgb, a, w) => {
      cx.beginPath(); cx.arc(c, c, r, from, from + len);
      cx.strokeStyle = `rgba(${rgb},${a.toFixed(3)})`; cx.lineWidth = w; cx.stroke();
    };
    const rnd = Math.random, TAU = Math.PI * 2;
    // 진하고 또렷한 선은 금이 간 것처럼 보이므로 쓰지 않는다. 넓고 옅은 띠로 결의 흐름을 만들고 그 위에 가는 결을 얹는다.
    for (let r = c * .12; r < R; r += 5) line(r, rnd() * TAU, 2.5 + rnd() * 3.5, rnd() < .6 ? '0,0,0' : '255,255,255', .005 + rnd() * .013, 4 + rnd() * 9);
    for (let r = c * .12; r < R; r += 1.6) {
      line(r, 0, TAU, '0,0,0', .02 + rnd() * .06, .9);
      line(r + .8, rnd() * TAU, 1.5 + rnd() * 2.5, rnd() < .55 ? '0,0,0' : '255,255,255', .02 + rnd() * .045, .8);
    }
    // 아주 옅은 입자. 판과 함께 돈다.
    const g = document.createElement('canvas'); g.width = g.height = cv.width;
    const gx = g.getContext('2d'), im = gx.createImageData(g.width, g.width), d = im.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = d[i + 1] = d[i + 2] = rnd() < .5 ? 0 : 255; d[i + 3] = rnd() * rnd() * 30; }
    gx.putImageData(im, 0, 0);
    cx.beginPath(); cx.arc(c, c, R, 0, TAU); cx.clip();
    cx.drawImage(g, 0, 0);
  })();
  // LP 광택: 결을 따라 부채꼴로 번지는 빛. 가장자리가 서서히 사라지고(날카로우면 촌스럽다), 가운데로 갈수록 옅어진다.
  (function drawSheen() {
    const cv = $('sheen'), cx = cv.getContext('2d'), c = cv.width / 2, R = c * .955, TAU = Math.PI * 2;
    if (!cx.createConicGradient) return;
    const cone = cx.createConicGradient(0, c, c);
    const glow = (d, at, k) => { // 각도 차이에 따라 매끄럽게 줄어드는 빛. 줄기(9도)와 번짐(20·42도)을 겹친다. 줄기만 세면 쏠려 보이고 번짐만 있으면 광택이 사라진다
      const x = Math.abs(((d - at + 540) % 360) - 180);
      return k * (.32 * Math.exp(-((x / 9) ** 2)) + .24 * Math.exp(-((x / 20) ** 2)) + .13 * Math.exp(-((x / 42) ** 2)));
    };
    for (let d = 0; d <= 360; d += 3) cone.addColorStop(d / 360, `rgba(255,255,255,${(.02 + glow(d, 225, 1) + glow(d, 45, .92)).toFixed(3)})`);
    cx.fillStyle = cone;
    cx.beginPath(); cx.arc(c, c, R, 0, TAU); cx.fill();
    // 결: 빛을 군데군데 덜어 내서 만든다. 빛이 없는 곳에는 아무것도 보이지 않는다.
    cx.globalCompositeOperation = 'destination-out';
    for (let r = c * .08; r < R; r += 1.7) {
      cx.beginPath(); cx.arc(c, c, r, 0, TAU);
      cx.strokeStyle = `rgba(0,0,0,${(Math.random() * .42).toFixed(3)})`; cx.lineWidth = 1.3; cx.stroke();
    }
    cx.globalCompositeOperation = 'destination-in';
    const fade = cx.createRadialGradient(c, c, 0, c, c, R);
    for (const [at, a] of [[0, 0], [.08, .3], [.25, .8], [.45, 1], [.9, 1], [1, .8]]) fade.addColorStop(at, `rgba(0,0,0,${a})`);
    cx.fillStyle = fade; cx.fillRect(0, 0, cv.width, cv.width);
  })();
  // ---- 일렁이는 배경 ----
  // 흐린 앨범아트를 아주 작은 그림(가로 60칸)으로 한 번만 만들어 두고, 재생 중에 그 그림을 물에 비친 것처럼 휘었다 폈다 하며 크게 늘려 깐다.
  // 큰 그림을 매번 다시 흐리지 않아서 가볍다. 밝은 테마와 앨범아트가 없을 때는 색 번짐(#bg::before)이 천천히 늘었다 줄었다 한다.
  const WAVE_W = 60, WAVE_PAD = 12;
  const wave = { im: null, dim: 1, w: 0, h: 0, to: null, from: null, mix: 1, out: null, cx: null, time: 0, fade: 0 };
  const waveOk = 'filter' in CanvasRenderingContext2D.prototype; // 없으면 예전처럼 흐린 <img>를 그대로 깐다.
  if (waveOk) $('bg').classList.add('waves');
  function setWave(im, dim) {
    if (!waveOk) return;
    const W = WAVE_W, H = Math.max(20, Math.round(W * window.innerHeight / window.innerWidth)), P = WAVE_PAD;
    const cv = document.createElement('canvas'), w = cv.width = W + P * 2, h = cv.height = H + P * 2;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    // 가장자리까지 꽉 차게(cover) 깔고 미리 흐리게·어둡게 한다. 값은 theme.css의 #bg img와 같다.
    // 화면 밖 여유(WAVE_PAD)는 더 크게 깐 같은 그림으로 채우고, 그 위에 제 크기로 덮는다.
    cx.filter = `blur(${(20 * W / window.innerWidth).toFixed(2)}px) brightness(${dim}) saturate(1.45)`;
    for (const [bw, bh] of [[w * 1.1, h * 1.1], [W * 1.14, H * 1.14]]) {
      const k = Math.max(bw / im.naturalWidth, bh / im.naturalHeight), iw = im.naturalWidth * k, ih = im.naturalHeight * k;
      cx.drawImage(im, (w - iw) / 2, (h - ih) / 2, iw, ih);
    }
    const to = cx.getImageData(0, 0, w, h).data, same = wave.to && wave.w === W && wave.h === H;
    if (!same) {
      const out = $('bgWave');
      out.width = W; out.height = H;
      wave.cx = out.getContext('2d');
      wave.out = wave.cx.createImageData(W, H);
      wave.out.data.fill(255);
    }
    wave.from = same ? waveNow() : null;
    Object.assign(wave, { im, dim, w: W, h: H, to, mix: same ? 0 : 1 });
    drawWave();
    // 트랙이 바뀌면 앞 그림에서 부드럽게 넘어간다. 멈춰 있을 때도 넘어가는 동안만 그린다.
    clearInterval(wave.fade);
    if (!same) return;
    wave.fade = setInterval(() => {
      wave.mix = Math.min(1, wave.mix + .06);
      drawWave();
      if (wave.mix >= 1) { wave.from = null; clearInterval(wave.fade); }
    }, 50);
  }
  // 넘어가는 중이면 지금 섞인 그림, 아니면 다 바뀐 그림
  function waveNow() {
    if (!wave.from || wave.mix >= 1) return wave.to;
    const a = wave.from, b = wave.to, m = wave.mix, r = new Uint8ClampedArray(b.length);
    for (let i = 0; i < b.length; i++) r[i] = a[i] + (b[i] - a[i]) * m;
    return r;
  }
  function drawWave() {
    if (!wave.to) return;
    const { w, h, time: t } = wave, src = waveNow(), row = (w + WAVE_PAD * 2) * 4, d = wave.out.data, sin = Math.sin;
    // 제자리에서 휘는 물결: 자리마다 휘는 방향은 정해져 있고(sin(자리)), 그 세기만 시간에 따라 왔다 갔다 한다(sin(시간), 8~13초).
    // sin(자리 + 시간)으로 하면 그림이 한쪽으로 흘러가는 것처럼 보인다. 움직이는 폭은 WAVE_PAD를 넘지 않는다.
    const a1 = 5.6 * sin(t * .8), a2 = 4.4 * sin(t * .57 + 1), b1 = 5.6 * sin(t * .68 + 2), b2 = 4.8 * sin(t * .5 + .7);
    const colX = [], colY = [];
    for (let x = 0; x < w; x++) { colX[x] = x + WAVE_PAD + a2 * sin(x * .15 + 1.3); colY[x] = b1 * sin(x * .13 + .8); }
    for (let y = 0, o = 0; y < h; y++) {
      const rowX = a1 * sin(y * .12), rowY = y + WAVE_PAD + b2 * sin(y * .11 + .4);
      for (let x = 0; x < w; x++, o += 4) {
        const sx = colX[x] + rowX, sy = rowY + colY[x];
        const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = y0 * row + x0 * 4;
        const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, e = fx * fy;
        for (let n = 0; n < 3; n++) d[o + n] = src[i + n] * a + src[i + 4 + n] * b + src[i + row + n] * c + src[i + row + 4 + n] * e + .5;
      }
    }
    wave.cx.putImageData(wave.out, 0, 0);
  }
  function tickWave(dt) {
    if (document.hidden) return;
    wave.time += dt / 1000;
    const root = document.documentElement, t = wave.time;
    if (waveOk && realArt && root.classList.contains('artTint') && !root.classList.contains('light')) { if (wave.mix >= 1) drawWave(); return; }
    // 색 번짐은 가운데를 잡고 늘었다 줄었다 비틀린다(옮겨 가지 않는다).
    $('bg').style.setProperty('--drift', `skew(${(Math.sin(t * .5) * 5).toFixed(2)}deg) scale(${(1.35 + Math.sin(t * .68) * .13).toFixed(3)}, ${(1.22 + Math.sin(t * .57 + 1.5) * .12).toFixed(3)})`);
  }
  window.addEventListener('resize', () => { if (wave.im && realArt) { wave.to = null; setWave(wave.im, wave.dim); } }); // 폴드·회전으로 화면 비율이 바뀐다.
  // 블랙 테마 배경: 앨범아트를 흐리게 깔고, 표지가 밝을수록 더 어둡게 해서 흰 글자가 늘 읽히게 한다.
  // 흐린 아트만 깔면 회색·살색이 섞여 탁해지므로, 대표 색 3가지를 뽑아 채도·밝기를 맞춰 옅게 덧씌운다.
  function tintFromArt(url) {
    const root = document.documentElement;
    if (!url) { root.classList.remove('artTint'); setDialColor(null); return; }
    const im = new Image();
    im.onload = () => {
      if (url !== realArt) return;
      let px;
      try {
        const N = 40, cv = document.createElement('canvas'); cv.width = cv.height = N;
        const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(im, 0, 0, N, N);
        px = cx.getImageData(0, 0, N, N).data;
      } catch { root.classList.remove('artTint'); return; } // 다른 출처 이미지면 기존 흐린 아트 배경을 쓴다.
      $('bg').style.setProperty('--artDim', artDim(px));
      const colors = artPalette(px);
      colors.forEach((c, i) => $('bg').style.setProperty('--art' + (i + 1), c));
      setDialColor(colors);
      root.classList.add('artTint');
      setWave(im, artDim(px));
    };
    im.onerror = () => root.classList.remove('artTint');
    im.src = url;
  }
  // 흐려진 뒤에도 밝게 남을 자리를 찾는다: 40x40을 5x5칸으로 뭉갠 것 가운데 가장 밝은 칸을 기준으로 어둡게 한다.
  function artDim(px) {
    const cells = new Array(25).fill(0);
    for (let i = 0; i < px.length; i += 4) {
      const n = i / 4, cell = Math.floor(n / 40 / 8) * 5 + Math.floor((n % 40) / 8);
      cells[cell] += (.2126 * px[i] + .7152 * px[i + 1] + .0722 * px[i + 2]) / 255 / 64;
    }
    return Math.min(.95, .5 / Math.max(.01, ...cells)).toFixed(2);
  }
  function artPalette(px) {
    // 색을 4비트씩 묶어 많이 쓰인 색 무리를 찾는다. 너무 검거나 흰 칸은 덜 친다.
    const box = new Map();
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const k = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4);
      const e = box.get(k) || { n: 0, r: 0, g: 0, b: 0 }; e.n++; e.r += r; e.g += g; e.b += b; box.set(k, e);
    }
    const list = [...box.values()].map(e => {
      const h = rgbHsl(e.r / e.n, e.g / e.n, e.b / e.n);
      const w = (h[2] < .08 || h[2] > .94) ? .15 : 1;
      return { h, score: e.n * w * (.08 + h[1]) * (.08 + h[1]) }; // 넓게 깔린 회색보다 적더라도 색이 있는 부분을 고른다.
    }).sort((x, y) => y.score - x.score);
    const pick = [];
    for (const c of list) {
      if (pick.every(p => hueGap(p.h, c.h) > 28 || Math.abs(p.h[2] - c.h[2]) > .25)) pick.push(c);
      if (pick.length === 3) break;
    }
    while (pick.length < 3) pick.push(pick[pick.length - 1] || { h: [0, 0, .3] });
    // 어두운 배경 위에서 색이 살도록: 채도는 조금 올리고, 밝기는 중간 아래로 맞춘다.
    return pick.map(({ h: [hh, ss, ll] }) => {
      // 흐릿한 색(회색에 가까운 살색·하늘색 등)도 어두운 배경에서 보이게 채도를 최소 40%로 올린다. 완전한 회색만 그대로 둔다.
      const S = Math.round((ss < .05 ? ss : Math.min(.85, Math.max(.4, ss * 1.4))) * 100), L = Math.round(Math.min(.48, Math.max(.34, ll * .75)) * 100);
      return 'hsl(' + Math.round(hh) + ' ' + S + '% ' + L + '% / .85)';
    });
  }
  // 다이얼의 빛 색: 블랙·화이트 테마는 표지 대표 색 가운데 색이 있는 첫 번째(네온처럼 튀지 않게 채도를 누른다. 흑백 표지면 회색), 핑크·연블루는 테마 색.
  function setDialColor(colors) {
    if (colors !== undefined) dial.hsl = (colors || []).map(c => c.match(/[\d.]+/g).map(Number)).find(c => c[1] >= 30) || null;
    const root = document.documentElement, light = root.classList.contains('light'), own = { pink: [332, 54, 50], blue: [212, 65, 47] }[root.dataset.theme];
    const [h, s, l] = own || (dial.hsl ? [dial.hsl[0], Math.min(60, dial.hsl[1]), light ? 42 : 66] : light ? [225, 6, 36] : [35, 14, 78]);
    dial.acc = `hsl(${h} ${s}% ${l}%)`;
    root.style.setProperty('--dialAcc', dial.acc);
    root.style.setProperty('--dialGlow', `hsl(${h} ${s}% 50% / ${light ? .12 : .17})`);
    renderDial();
  }
  function hueGap(a, b) {
    if (a[1] < .12 || b[1] < .12) return a[1] < .12 && b[1] < .12 ? 0 : 180;
    const d = Math.abs(a[0] - b[0]) % 360; return Math.min(d, 360 - d);
  }
  function rgbHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, s, l];
  }
  function renderTrack() {
    const t = track(); if (!t) return;
    $('folderName').textContent = folder.name;
    $('trackTitle').textContent = t.title;
    // 제목 아래 줄: 아티스트만. 태그를 읽기 전에는 목록에 있던 정보로 먼저 채운다. 아티스트가 없으면 비워 둔다.
    $('trackAlbum').textContent = t.artist || t.place || '';
    nowArtist = t.artist || '';
    renderMini();
    const token = ++artToken;
    const art = B.getArt(t.uri).catch(() => null);
    art.then(url => { if (token === artToken) setArt(url); });
    tagsOf(t.uri).then(async info => {
      const tag = label => { const x = info && info.tags.find(y => y.label === label); return x && x.value ? x.value : ''; };
      if (token !== artToken) return;
      // 아티스트가 없으면 앨범, 그것도 없으면 들어 있는 폴더 이름을 보여 준다.
      $('trackAlbum').textContent = tag('아티스트') || t.artist || tag('앨범') || t.place || '';
      nowArtist = tag('아티스트') || t.artist || '';
      renderMini();
      B.setMeta(t.title, tag('앨범') || t.place, await art);
    });
  }

  // ---- 리스트 공통 ----
  // 음표 하나. 목록·달력·재생 화면·정산 이미지에서 같이 쓴다. (위젯은 res/drawable/wg_note.xml)
  const NOTE = 'M10.9 2.4a1 1 0 0 1 2 0V19.3h-2zM3.3 19.3a4.8 3.4 0 1 1 9.6 0a4.8 3.4 0 1 1 -9.6 0zM11.5 1.9c.9 2.6 3.2 3.8 5.4 5.2c2.3 1.5 3.5 3.8 3.1 6.4c-.3 1.8-1.2 3.3-2.1 4.3c-.5.6-1.5.4-1.6-.4c0-.3.1-.6.3-.8c.8-1 1.3-2.3 1.1-3.5c-.4-2.1-2.4-3.6-5.2-3.8z';
  const ICONS = {
    // 유리 폴더: 뒷판(fdB) · CD(fdP) · 반투명한 앞판(fdF). 평소에는 닫혀 있고, 누르는 중·재생 중·선택됨이면 앞판이 앞으로 열리고 CD가 올라온다(theme.css '유리 폴더').
    folder: '<svg viewBox="0 0 48 48"><path class="fdB" d="M5 12.5A5.5 5.5 0 0 1 10.5 7h8.2c1.7 0 3.3.7 4.5 1.9l1.5 1.5c1 1 2.3 1.6 3.8 1.6h9A5.5 5.5 0 0 1 43 17.5V35.5A5.5 5.5 0 0 1 37.5 41h-27A5.5 5.5 0 0 1 5 35.5z" fill="url(#fdBack)"/><g class="fdP"><g class="fdSpin"><circle cx="25" cy="17.5" r="13" fill="url(#fdDisc)"/><g clip-path="url(#fdClip)"><image class="fdArt" x="12" y="4.5" width="26" height="26" preserveAspectRatio="xMidYMid slice"/></g></g><path d="M25 17.5L29.02 5.14A13 13 0 0 1 33.70 7.84z" fill="#fff" opacity="0.6"/><path d="M25 17.5L12.78 21.95A13 13 0 0 1 12.03 16.59z" fill="#fff" opacity="0.5"/><circle cx="25" cy="17.5" r="12.6" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width=".8"/><circle cx="25" cy="17.5" r="4.6" fill="#fff" fill-opacity=".75"/><circle cx="25" cy="17.5" r="2.1" fill="#6d7688"/></g><path class="fdF" d="M5 21.5C5 18.48 7.47 16 10.5 16L37.5 16C40.52 16 43 18.48 43 21.5L43 35.5C43 38.52 40.52 41 37.5 41L10.5 41C7.47 41 5 38.52 5 35.5Z" fill="url(#fdFront)" stroke="url(#fdEdge)" stroke-width="1"/></svg>',
    zip: '<svg viewBox="0 0 24 24"><path d="M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M10 4v2h2v2h-2v2h2v2h-2v3h2" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
    track: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.9"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 6.4a5.6 5.6 0 0 1 5.6 5.6M12 17.6A5.6 5.6 0 0 1 6.4 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    // 살짝 통통한 별: 꼭짓점을 둥글게 다듬는다.
    star: '<svg viewBox="0 0 24 24"><path d="M12 4.2l2.35 4.76 5.25.77-3.8 3.7.9 5.23L12 16.2l-4.7 2.46.9-5.23-3.8-3.7 5.25-.77z" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/></svg>',
    starOn: '<svg viewBox="0 0 24 24"><path d="M12 4.2l2.35 4.76 5.25.77-3.8 3.7.9 5.23L12 16.2l-4.7 2.46.9-5.23-3.8-3.7 5.25-.77z" fill="currentColor" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="7.6" r="1.3" fill="currentColor"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="19" cy="12" r="1.9" fill="currentColor"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',

    playlist: '<svg viewBox="0 0 24 24"><path d="M3 6h12M3 11h12M3 16h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M15 12.5 21.5 16 15 19.5z" fill="currentColor"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    listAdd: '<svg viewBox="0 0 24 24"><path d="M3 5h11M3 10h11M3 15h6M17.5 11v8M13.5 15h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    // 끌기 손잡이: 점 6개(2줄 × 3칸)
    grip: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };
  const CHEVRON = '<svg class="chev" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  // 화면에 보이는 항목만 작은 앨범아트를 불러온다.
  // 같은 앨범의 트랙은 그림 글자열(data URL)이 똑같으므로 하나만 두고 함께 쓴다. 긴 목록에서 같은 그림이 트랙 수만큼 쌓이지 않는다.
  // 서로 다른 그림이 THUMB_LIMIT(글자 수)보다 많아지면 비운다. 네이티브가 파일로 저장해 두므로 다시 읽어도 빠르다.
  const thumbCache = new Map(), thumbPool = new Map(), THUMB_LIMIT = 16e6;
  let thumbChars = 0;
  function clearThumbs() { thumbCache.clear(); thumbPool.clear(); thumbChars = 0; }
  function keepThumb(key, url) {
    if (url && !thumbPool.has(url)) {
      if (thumbChars + url.length > THUMB_LIMIT) clearThumbs();
      thumbPool.set(url, url);
      thumbChars += url.length;
    }
    const kept = url ? thumbPool.get(url) : url;
    thumbCache.set(key, kept);
    return kept;
  }
  const thumbWatcher = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbWatcher.unobserve(e.target);
      const { uri, size } = e.target.dataset;
      B.getThumb(uri, size ? Number(size) : undefined).catch(() => null).then(url => {
        showThumb(e.target, keepThumb(uri + '|' + size, url));
      });
    }
  }, { rootMargin: '200px' });
  function showThumb(tileEl, url) {
    url = url || noArtImage;
    if (!url) return;
    const img = el('img');
    img.alt = ''; img.src = url;
    tileEl.textContent = '';
    tileEl.append(img);
  }
  function watchThumb(tileEl, uri, size) {
    const key = uri + '|' + (size || '');
    if (thumbCache.has(key)) { showThumb(tileEl, thumbCache.get(key)); return; }
    tileEl.dataset.uri = uri;
    tileEl.dataset.size = size || '';
    thumbWatcher.observe(tileEl);
  }

  // tile: 아이콘 이름 또는 { text, cls }. thumb를 주면 앨범아트가 있을 때 아이콘을 대신한다.
  function row({ tile, name, sub, memo, onTap, chevron, thumb }) {
    const li = el('li'), b = el('button', 'main');
    b.onclick = onTap;
    const t = el('span', 'tile ' + (tile.cls || tile));
    if (tile.text !== undefined) t.textContent = tile.text; else t.innerHTML = ICONS[tile];
    if (thumb) watchThumb(t, thumb);
    const text = el('span', 'text');
    text.append(el('div', 'name ellipsis', name));
    if (sub) text.append(el('div', 'sub ellipsis', sub));
    if (memo) text.append(el('div', 'memo', memo));
    b.append(t, text);
    if (chevron) b.insertAdjacentHTML('beforeend', CHEVRON);
    li.append(b);
    return li;
  }
  function action(icon, label, onTap) {
    const b = el('button', 'act'); b.innerHTML = ICONS[icon]; b.setAttribute('aria-label', label); b.onclick = onTap;
    return b;
  }
  // ---- 트랙별 들은 만큼 ----
  // 재생 서비스가 저장한 이어듣기 위치와 '끝까지 들음' 표시로 계산한다. 다 들은 곡은 위치가 지워지므로 따로 표시해 둔다.
  // 목록을 그릴 때 trackProg로 표시해 두면 다음 프레임에 한꺼번에 읽어서 막대와 퍼센트를 붙인다.
  // 같은 파일도 폴더 탭과 앨범 탭에서 주소가 다르다. 네이티브가 알려 준 실제 파일 경로(keys)로 묶어 어디서나 같은 진행률을 보여 준다.
  const progPos = new Map(), progDone = new Set(), progKeys = new Map();
  const pk = uri => progKeys.get(uri) || uri;
  async function loadProgress(list) {
    if (!list.length) return;
    const now = track(), uris = now && !progKeys.has(now.uri) && !list.includes(now.uri) ? [...list, now.uri] : list;
    const r = await B.getResume('', uris).catch(() => null);
    if (!r) return;
    for (const [u, key] of Object.entries(r.keys || {})) progKeys.set(u, key);
    const cur = track(), done = new Set(r.done || []);
    for (const u of uris) {
      const key = pk(u);
      if (cur && key === pk(cur.uri) && progPos.has(key)) continue; // 재생 중인 곡은 화면의 위치가 더 새롭다.
      progPos.set(key, (r.positions || {})[u] || 0);
      if (done.has(u)) progDone.add(key); else progDone.delete(key);
    }
  }
  // 들은 시간(ms). 다시 듣는 중이면 그 위치를, 아니면 끝까지 들었을 때 전체 길이를.
  function heardOf(t) {
    const dur = t.duration || 0, p = progPos.get(pk(t.uri)) || 0;
    if (p > 0) return dur ? Math.min(p, dur) : p;
    return progDone.has(pk(t.uri)) ? dur : 0;
  }
  const pctOf = (h, total) => (!total || h <= 0 ? 0 : h >= total ? 100 : Math.min(99, Math.max(1, Math.floor(h / total * 100))));
  function progLine(host, ratio, label, done) {
    let line = host.querySelector(':scope > .progLine');
    if (!line) {
      line = el('div', 'progLine');
      const bar = el('span', 'progBar');
      bar.append(el('i'));
      line.append(bar, el('span', 'progTxt'));
      host.append(line);
    }
    line.hidden = label === null;
    line.classList.toggle('done', !!done);
    line.firstChild.firstChild.style.width = Math.min(100, Math.max(0, ratio) * 100) + '%';
    line.lastChild.textContent = label || '';
  }
  function paintTrack(li) {
    const t = { uri: li.dataset.prog, duration: Number(li.dataset.dur) || 0 }, h = heardOf(t);
    const done = progDone.has(pk(t.uri)) && !(progPos.get(pk(t.uri)) > 0);
    const text = li.querySelector('.text');
    if (!text) return;
    if (done) progLine(text, 1, '100%', true);
    else progLine(text, t.duration ? h / t.duration : 0, h > 0 ? pctOf(h, t.duration) + '%' : null, false);
  }
  function trackProg(li, t) {
    li.dataset.prog = t.uri;
    li.dataset.dur = t.duration || 0;
    scheduleProg();
    return li;
  }
  let progFrame = 0;
  function scheduleProg() {
    if (progFrame) return;
    progFrame = requestAnimationFrame(async () => {
      progFrame = 0;
      const rows = [...document.querySelectorAll('li[data-prog]:not([data-pp])')];
      if (!rows.length) return;
      for (const li of rows) li.dataset.pp = '1';
      await loadProgress([...new Set(rows.map(li => li.dataset.prog))]);
      for (const li of rows) { li.dataset.pk = pk(li.dataset.prog); paintTrack(li); }
      paintCollHeader();
    });
  }
  const progRows = uri => document.querySelectorAll(`li[data-pk="${CSS.escape(pk(uri))}"]`);
  // 재생 중인 곡의 위치를 목록에 바로 반영한다. 끝 가까이에서 다음 곡으로 넘어가면 다 들은 것으로 본다.
  let liveUri = null, liveAt = 0;
  function liveProgress() {
    const cur = track();
    if (liveUri && (!cur || cur.uri !== liveUri)) {
      const prev = liveUri;
      liveUri = null;
      for (const li of progRows(prev)) paintTrack(li);
    }
    if (!cur || !folder) return;
    const dur = duration || cur.duration || 0;
    if (dur && position >= dur - 3000) { progPos.set(pk(cur.uri), 0); progDone.add(pk(cur.uri)); }
    else if (position > 0) progPos.set(pk(cur.uri), position);
    liveUri = cur.uri;
    const now = Date.now();
    if (now - liveAt < 900) return;
    liveAt = now;
    for (const li of progRows(cur.uri)) paintTrack(li);
    paintCollHeader();
    paintGroupHeads();
    if (browsing && browsing.path === folder.path) { headLast = { path: folder.path, uri: cur.uri }; paintFolderHead(); }
  }
  // 재생목록: '들은 분량 | 전체 분량 (%)'
  function heardLabel(tracks) {
    const total = tracks.reduce((a, t) => a + (t.duration || 0), 0), h = tracks.reduce((a, t) => a + heardOf(t), 0);
    return { total, h, text: `${fmt(h)} | ${fmt(total)} (${pctOf(h, total)}%)` };
  }
  function paintCollHeader() {
    if ($('sheet').hidden || sheetMode !== 'coll' || !sheetColl || !sheetColl.playlist) return;
    const { total, h, text } = heardLabel(sheetColl.tracks);
    let box = $('sheetProg');
    if (!box) { box = el('div', 'sheetProg'); box.id = 'sheetProg'; $('sheetPath').after(box); }
    box.hidden = !sheetColl.tracks.length;
    progLine(box, total ? h / total : 0, text, total > 0 && h >= total);
  }

  // 연 폴더의 위쪽: 이 폴더를 들은 만큼 막대와 퍼센트, 그 아래에 마지막으로 들은 트랙
  let headLast = null; // { path, uri }
  function paintFolderHead() {
    const r = browsing, box = $('folderProg');
    if (!r || !r.tracks.length || $('folderHead').hidden || libTab !== 'folder') { box.hidden = true; return; }
    const total = r.tracks.reduce((a, t) => a + (t.duration || 0), 0), h = r.tracks.reduce((a, t) => a + heardOf(t), 0);
    const pct = pctOf(h, total);
    box.hidden = false;
    progLine(box, total ? h / total : 0, pct + '%', pct >= 100);
    const last = headLast && headLast.path === r.path ? r.tracks.find(t => t.uri === headLast.uri) : null;
    $('folderLast').hidden = !last;
    $('folderLast').textContent = last ? '마지막으로 들은 트랙 · ' + last.title : '';
  }
  async function refreshFolderHead() {
    const r = browsing;
    if (!r || !r.tracks.length) { paintFolderHead(); return; }
    if (headLast && headLast.path !== r.path) headLast = null;
    paintFolderHead();
    const [saved] = await Promise.all([B.getResume(r.path, []).catch(() => null), loadProgress(r.tracks.map(t => t.uri))]);
    if (browsing !== r) return;
    const cur = track();
    const uri = folder && folder.path === r.path && cur ? cur.uri : saved && saved.uri;
    if (uri) headLast = { path: r.path, uri };
    paintFolderHead();
  }

  function closeSheet() { show(isWide() ? 'folders' : 'player'); }
  function fmtSize(n) {
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + 'GB';
    if (n >= 1048576) return Math.round(n / 1048576) + 'MB';
    return Math.max(1, Math.round(n / 1024)) + 'KB';
  }

  // ---- 파일 탐색 ----
  function toast(text, actionLabel, onAction) {
    clearTimeout(toastTimer);
    const box = $('toast');
    box.textContent = '';
    box.append(el('span', '', text));
    if (actionLabel) {
      const b = el('button', '', actionLabel);
      b.onclick = () => { box.hidden = true; onAction(); };
      box.append(b);
    }
    box.hidden = false;
    toastTimer = setTimeout(() => { box.hidden = true; }, actionLabel ? 5000 : 3000);
  }
  function savedToast(file) { toast('저장했습니다.', '폴더 열기', () => B.showInFolder(file)); }
  const listDir = path => B.listDir(path);
  function dropReleaseClick() {
    const eat = e => { e.stopPropagation(); e.preventDefault(); off(); };
    const up = () => setTimeout(off, 400);
    const ends = ['pointerup', 'pointercancel'];
    function off() {
      window.removeEventListener('click', eat, true);
      window.removeEventListener('pointerdown', off, true);
      for (const t of ends) window.removeEventListener(t, up, true);
    }
    window.addEventListener('click', eat, true);
    window.addEventListener('pointerdown', off, true);
    for (const t of ends) window.addEventListener(t, up, true);
  }
  // 길게 누르면 handler를 부른다. 손가락이 움직이면 스크롤로 보고 취소한다.
  function onLongPress(li, handler) {
    let timer = 0, sx = 0, sy = 0, fired = false, down = false;
    const cancel = () => { clearTimeout(timer); timer = 0; li.classList.remove('pressing'); };
    const fire = () => { cancel(); fired = true; if (down) dropReleaseClick(); if (navigator.vibrate) navigator.vibrate(12); handler(); };
    li.addEventListener('pointerdown', e => {
      if (e.button > 0 || e.target.closest('.act')) return;
      fired = false; down = true; sx = e.clientX; sy = e.clientY;
      clearTimeout(timer);
      li.classList.add('pressing');
      timer = setTimeout(fire, 500);
    });
    li.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) li.addEventListener(t, () => { down = false; cancel(); });
    // 안드로이드 WebView는 길게 누르면 contextmenu도 보낸다. 시스템 메뉴 대신 우리 메뉴를 띄운다.
    li.addEventListener('contextmenu', e => { e.preventDefault(); if (!fired && !e.target.closest('.act')) fire(); });
    li.addEventListener('click', e => { if (fired) { fired = false; e.stopPropagation(); e.preventDefault(); } }, true);
  }
  // 재생 중인 폴더의 CD 회전과 이퀄라이저 막대를 1초에 20번만 움직인다.
  // CSS 애니메이션은 작은 그림 하나 때문에 화면 전체를 1초에 120번 다시 그려서 CPU를 많이 썼다. 안 보이거나 멈추면 쉰다.
  const DISC_MS = 9000, EQ_MS = 1400;
  let discAngle = 0, dirTimer = 0, dirTickAt = 0;
  function tickDirs() {
    const now = performance.now(), dt = Math.min(200, now - dirTickAt);
    dirTickAt = now;
    tickWave(dt); // 배경도 같은 박자로 움직여야 화면을 한 번만 다시 그린다.
    const list = $('playlist');
    if (document.hidden || !list.offsetParent) return;
    const seen = node => { const r = node.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight; };
    discAngle = (discAngle + dt / DISC_MS * 360) % 360;
    for (const g of list.querySelectorAll('li.on .fdSpin')) if (seen(g)) g.style.transform = `rotate(${discAngle.toFixed(1)}deg)`;
    const t = now % EQ_MS / EQ_MS, peak = t < .5 ? t * 4 : 4 - t * 4; // 0 → 2 → 0
    for (const icon of list.querySelectorAll('.dtIcon.live')) {
      if (!seen(icon)) continue;
      icon.querySelectorAll('rect').forEach((r, i) => {
        const near = Math.max(0, 1 - Math.abs(peak - i));
        r.style.transform = `scaleY(${(.3 + .7 * near * near * (3 - 2 * near)).toFixed(2)})`;
      });
    }
  }
  function moveDirs(on) {
    clearInterval(dirTimer);
    dirTimer = 0;
    if (!on || still()) return;
    dirTickAt = performance.now();
    dirTimer = setInterval(tickDirs, 50);
  }
  function renderMini() {
    renderCompact();
    const t = track();
    $('mini').hidden = !t;
    if (!t) return;
    const total = folderTotal();
    $('miniTitle').textContent = t.title;
    // 아랫줄: 아티스트명. 없으면 트랙이 들어 있는 폴더 이름(모르면 재생 중인 목록 이름)
    const dirName = (t.dir || '').split('/').filter(Boolean).pop();
    $('miniFolder').textContent = nowArtist || t.place || folder.name;
    $('miniBar').style.width = (total ? folderPos() / total * 100 : 0) + '%';
    $('miniIcon').setAttribute('d', playing ? PAUSE : PLAY);
  }
  const canManage = true;
  const writable = (path, op) => op();
  // ---- 태그 편집 ----
  // [키, 이름, 넓게, 여러 줄]. 키는 네이티브 FileOps.KEYS와 같다.
  const TAG_FIELDS = [
    ['title', '제목', true], ['artist', '아티스트'], ['albumArtist', '앨범 아티스트'], ['album', '앨범', true],
    ['genre', '장르'], ['year', '연도'], ['track', '트랙 (3 또는 3/12)'], ['disc', '디스크'],
    ['composer', '작곡가'], ['lyricist', '작사가'], ['comment', '코멘트', true, true],
  ];
  let tagJob = null;
  function buildTagFields(batch) {
    const box = $('tagFields');
    box.textContent = '';
    for (const [key, label, wide, multi] of TAG_FIELDS) {
      if (batch && (key === 'title' || key === 'track')) continue; // 여러 트랙은 아래 선택지로 채운다.
      const l = el('label', wide ? 'wide' : '', label);
      const input = el(multi ? 'textarea' : 'input');
      if (multi) input.rows = 2;
      input.dataset.key = key;
      input.spellcheck = false;
      if (key === 'year' || key === 'track' || key === 'disc') input.inputMode = 'numeric';
      if (batch) { input.placeholder = '읽는 중…'; input.disabled = true; }
      input.oninput = () => { input.dataset.dirty = '1'; input.classList.add('changed'); $('tagError').hidden = true; };
      l.append(input);
      box.append(l);
    }
  }
  // 여러 트랙의 지금 태그를 읽는다. 파일 앞부분만 읽는 빠른 방법(getTags)을 쓴다.
  const TAG_KEY_OF = { '제목': 'title', '아티스트': 'artist', '앨범 아티스트': 'albumArtist', '앨범': 'album', '장르': 'genre', '연도': 'year', '트랙': 'track', '디스크': 'disc', '작곡가': 'composer', '작사가': 'lyricist', '코멘트': 'comment' };
  async function readBatchTags(job) {
    const n = job.tracks.length, out = job.tracks.map(() => ({}));
    let next = 0, done = 0;
    const work = async () => {
      while (next < n && tagJob === job) {
        const i = next++;
        const info = await tagsOf(job.tracks[i].uri);
        for (const p of (info ? info.tags : [])) {
          const k = TAG_KEY_OF[p.label];
          if (k && !(k in out[i])) out[i][k] = String(p.value || '').trim();
        }
        done++;
        if (tagJob === job) $('tagSave').textContent = `태그 읽는 중 ${done}/${n}`;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, n) }, work));
    return out;
  }
  // 여러 트랙 편집: 값이 모두 같으면 그 값을 보여 주고, 다르면 고를 수 있게 목록으로 바꾼다. 모두 비어 있으면 빈칸.
  const KEEP = '#daa-keep#', CUSTOM = '#daa-custom#';
  function fillBatchFields(job, values) {
    for (const input of $('tagFields').querySelectorAll('[data-key]')) {
      const key = input.dataset.key, counts = new Map();
      for (const v of values) counts.set(v[key] || '', (counts.get(v[key] || '') || 0) + 1);
      input.disabled = false;
      input.placeholder = '';
      if (counts.size <= 1) {
        const only = counts.size ? [...counts.keys()][0] : '';
        input.value = job.original[key] = only;
        continue;
      }
      const sel = el('select', 'tagPick');
      const opt = (value, text) => { const o = el('option', '', text); o.value = value; sel.append(o); };
      opt(KEEP, `그대로 두기 (${counts.size}가지)`);
      for (const [v, c] of [...counts.entries()].sort((a, b) => b[1] - a[1])) opt(v, `${v || '(비어 있음)'} · 트랙 ${c}개`);
      opt(CUSTOM, '직접 입력…');
      input.hidden = true;
      input.placeholder = '모든 트랙에 넣을 값';
      sel.onchange = () => {
        const custom = sel.value === CUSTOM;
        input.hidden = !custom;
        sel.classList.toggle('changed', sel.value !== KEEP);
        $('tagError').hidden = true;
        if (custom) input.focus();
      };
      input.picker = sel;
      input.before(sel);
    }
  }
  // urls에 둘을 주면 반씩 나눠 보여 준다. null은 앨범아트 없음 칸이다.
  function showTagArt(url, second) {
    const box = $('tagArtBox');
    box.textContent = '';
    const split = second !== undefined;
    box.classList.toggle('split', split);
    const cell = u => {
      if (u) { const img = el('img'); img.alt = ''; img.src = u; return img; }
      const d = el('div', 'noArt'); d.innerHTML = ICONS.track; return d;
    };
    if (split) box.append(cell(url), cell(second));
    else if (url) box.append(cell(url));
    else box.innerHTML = ICONS.track;
  }
  // 여러 곡을 고치면 지금 들어 있는 앨범아트를 훑어 본다. 같은 그림은 같은 작은 그림으로 나온다.
  async function loadBatchArt(job) {
    const n = job.tracks.length;
    $('tagArtNote').textContent = '앨범아트 확인 중…';
    const urls = await Promise.all(job.tracks.map(t => B.getThumb(t.uri, 360).catch(() => null)));
    if (tagJob !== job || job.art || job.removeArt) return;
    const have = urls.filter(Boolean), kinds = [...new Set(have)];
    const tail = ' 넣은 그림은 모든 트랙에 들어갑니다.';
    $('tagArtRemove').hidden = !have.length;
    if (!have.length) { showTagArt(null); $('tagArtNote').textContent = '앨범아트가 없습니다.' + tail; return; }
    if (kinds.length === 1 && have.length === n) { showTagArt(kinds[0]); $('tagArtNote').textContent = '모든 트랙에 같은 앨범아트가 있습니다.' + tail; return; }
    if (kinds.length === 1) { showTagArt(kinds[0], null); $('tagArtNote').textContent = `트랙 ${n}개 중 ${have.length}개에만 앨범아트가 있습니다.` + tail; return; }
    showTagArt(kinds[0], kinds[1]);
    $('tagArtNote').textContent = `트랙마다 앨범아트가 다릅니다 (${kinds.length}종${have.length < n ? `, ${n - have.length}개는 없음` : ''}).` + tail;
  }
  function tagError(text) { $('tagError').textContent = text; $('tagError').hidden = false; }
  async function openTagEditor(tracks, folderName, numbers) {
    const batch = tracks.length > 1;
    const job = tagJob = { tracks, batch, numbers: numbers || null, original: {}, art: null, artUrl: null, removeArt: false, lib: libTagEdit };
    libTagEdit = false;
    buildTagFields(batch);
    $('tagTitle').textContent = batch ? '여러 트랙 태그 편집' : '태그 편집';
    $('tagSub').textContent = batch ? `${folderName} · 트랙 ${tracks.length}개` : tracks[0].title;
    $('tagBatch').hidden = !batch;
    $('tagNumber').checked = $('tagFromName').checked = false;
    $('tagError').hidden = true;
    $('tagArtNote').textContent = batch ? '넣은 그림은 모든 트랙에 들어갑니다.' : '';
    $('tagArtRemove').hidden = false;
    showTagArt(null);
    $('tagNumberText').textContent = job.numbers ? '트랙 번호를 폴더마다 파일 순서대로 매기기 (1/N, 2/N…)' : '트랙 번호를 파일 순서대로 매기기 (1/N, 2/N…)';
    $('tagSave').disabled = true;
    $('tagSave').textContent = '저장';
    $('tagEditor').hidden = false;
    $('tagForm').querySelector('.tagBody').scrollTop = 0;
    if (batch) {
      loadBatchArt(job);
      const values = await readBatchTags(job);
      if (tagJob !== job) return;
      fillBatchFields(job, values);
      $('tagSave').disabled = false;
      $('tagSave').textContent = '저장';
      return;
    }
    try {
      const r = await B.readTags(tracks[0].uri);
      if (tagJob !== job) return;
      job.original = r.fields || {};
      for (const input of $('tagFields').querySelectorAll('[data-key]')) input.value = job.original[input.dataset.key] || '';
      if (!job.art && !job.removeArt) showTagArt(r.art || null);
      $('tagArtRemove').hidden = !r.art;
      $('tagSub').textContent = `${tracks[0].title} · ${r.format}`;
      $('tagSave').disabled = false;
    } catch (e) {
      if (tagJob === job) tagError(e.message || '태그를 읽지 못했습니다.');
    }
  }
  function closeTagEditor() { tagJob = null; $('tagEditor').hidden = true; }
  BOTTOM_SHEETS.tagEditor = closeTagEditor;
  $('tagCancel').onclick = closeTagEditor;
  // 큰 그림은 앨범아트로 쓰기 알맞은 크기(1000px, JPEG)로 줄인다.
  function shrinkImage(file, max) {
    return new Promise((resolve, reject) => {
      const src = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(src);
        const url = c.toDataURL('image/jpeg', 0.9);
        resolve({ url, data: url.slice(url.indexOf(',') + 1) });
      };
      img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('그림을 읽지 못했습니다.')); };
      img.src = src;
    });
  }
  $('tagArtPick').onclick = () => $('tagArtFile').click();
  $('tagArtFile').onchange = async () => {
    const file = $('tagArtFile').files[0];
    $('tagArtFile').value = '';
    if (!file || !tagJob) return;
    try {
      const { url, data } = await shrinkImage(file, 1000);
      tagJob.art = data; tagJob.removeArt = false;
      showTagArt(url);
      $('tagArtRemove').hidden = false;
      $('tagArtNote').textContent = '저장하면 새 앨범아트가 들어갑니다.';
    } catch (e) { toast(e.message); }
  };
  $('tagArtRemove').onclick = () => {
    if (!tagJob) return;
    tagJob.art = null; tagJob.removeArt = true;
    showTagArt(null);
    $('tagArtNote').textContent = tagJob.batch ? '저장하면 모든 트랙의 앨범아트를 지웁니다.' : '저장하면 앨범아트를 지웁니다.';
  };
  $('tagForm').onsubmit = async e => {
    e.preventDefault();
    const job = tagJob;
    if (!job || $('tagSave').disabled) return;
    const fields = {};
    for (const input of $('tagFields').querySelectorAll('[data-key]')) {
      const k = input.dataset.key, v = input.value.trim(), pick = input.picker;
      if (pick) { // 트랙마다 값이 다른 칸: 고른 값이나 직접 입력한 값을 모든 트랙에 넣는다.
        if (pick.value === CUSTOM) fields[k] = v;
        else if (pick.value !== KEEP) fields[k] = pick.value;
      } else if (v !== (job.original[k] || '').trim()) fields[k] = v;
    }
    for (const k of ['track', 'disc']) {
      if (fields[k] && !/^\d+(\/\d+)?$/.test(fields[k])) { tagError('트랙·디스크 번호는 숫자로 입력해 주세요. (예: 3 또는 3/12)'); return; }
    }
    const numbering = job.batch && $('tagNumber').checked, fromName = job.batch && $('tagFromName').checked, libTag = job.lib;
    if (!Object.keys(fields).length && !job.art && !job.removeArt && !numbering && !fromName) { closeTagEditor(); return; }
    // 파일을 다시 쓰는 동안 재생 중인 곡은 잠깐 멈췄다가, 저장한 뒤 같은 자리에서 다시 불러온다.
    const cur = track(), touchesCur = !!cur && job.tracks.some(t => t.uri === cur.uri), resume = touchesCur && playing;
    if (resume) await B.pause().catch(() => {});
    $('tagSave').disabled = true;
    const failed = [];
    for (let i = 0; i < job.tracks.length; i++) {
      const t = job.tracks[i], f = { ...fields };
      if (numbering) f.track = job.numbers ? job.numbers[i].join('/') : `${i + 1}/${job.tracks.length}`;
      if (fromName) f.title = t.title;
      if (job.batch) $('tagSave').textContent = `저장 중 ${i + 1}/${job.tracks.length}`;
      try {
        await writable(t.uri, () => B.writeTags(t.uri, f, job.art, job.removeArt));
      } catch (err) {
        failed.push(err.message || '저장하지 못했습니다.');
        if (err.denied) { while (failed.length < job.tracks.length) failed.push(err.message); break; }
      }
      tagCache.delete(t.uri);
      for (const key of [...thumbCache.keys()]) if (key.startsWith(t.uri + '|')) thumbCache.delete(key);
    }
    $('tagSave').disabled = false;
    $('tagSave').textContent = '저장';
    if (failed.length === job.tracks.length) { if (resume) B.play().catch(() => {}); tagError(failed[0]); return; }
    closeTagEditor();
    toast(failed.length ? `트랙 ${job.tracks.length - failed.length}개 저장, ${failed.length}개 실패: ${failed[0]}` : '태그를 저장했습니다.');
    if (touchesCur && folder) {
      await B.setQueue(folder.tracks, index, position, resume, folder.path, folder.name).catch(() => {});
      renderTrack();
    }
    refreshTagged(job.tracks);
  };

  // 위치 저장은 재생 서비스가 맡는다. 화면이 꺼져 있어도 위치를 잃지 않게 하기 위해서다.
  async function savedPosition(path, uri) {
    const r = await B.getResume(path, [uri]).catch(() => null);
    return (r && r.positions[uri]) || 0;
  }
  // 리스트에서 곡을 고르면 들었던 곳부터 이어서 재생한다.
  async function playFrom(r, i) {
    const pos = await savedPosition(r.path, r.tracks[i].uri);
    if (folder && folder.path === r.path) { B.skipTo(i, pos); B.play(); show('player'); }
    else openFolder(r, i, pos, true);
  }
  async function openFolder(f, startIndex, startPos, autoplay) {
    if (folder && folder.path === f.path && startIndex === undefined) { show('player'); return; }
    const uris = f.tracks.map(t => t.uri);
    const saved = await B.getResume(f.path, uris).catch(() => ({ positions: {} }));
    const old = load('resume', {})[f.path]; // 이전 버전이 저장한 위치
    const uri = saved.uri || (old && old.uri);
    const found = uri ? uris.indexOf(uri) : -1;
    folder = f;
    document.body.classList.add('hasTrack');
    index = startIndex ?? Math.max(found, 0);
    position = startPos ?? (found < 0 ? 0 : saved.positions[uri] || (saved.uri ? 0 : old.position) || 0);
    duration = f.tracks[index].duration;
    renderTrack(); renderProgress(); show('player');
    await B.setQueue(f.tracks, index, position, !!autoplay, f.path, f.name);
    sendRepeat();
    adoptMarks();
  }

  // ---- 파일 / 북마크 리스트 ----
  // 다른 기기나 스토어 버전에서 가져온 북마크는 주소가 달라서 경로와 곡 이름으로도 찾는다.
  // 폰 앱과 PC는 폴더 위치가 달라서, 곡 이름이 같고 들어 있는 폴더 이름도 같으면 같은 곡으로 본다.
  const folderName = p => shortPath(p).split('/').pop();
  const sameTrack = (t, m) => t.uri === m.uri || (t.title === m.title && !!t.dir && (shortPath(t.dir) === shortPath(m.folder) || t.place === folderName(m.label || m.folder)));
  const belongsTo = (m, f) => f.tracks.some(t => sameTrack(t, m));
  function trackIndexOf(m, g = folder) {
    const i = g.tracks.findIndex(t => sameTrack(t, m));
    return i >= 0 ? i : g.tracks.findIndex(t => t.title === m.title);
  }
  // g: 폴더나 재생목록. 북마크를 트랙 순서, 같은 트랙이면 시간 순서로 늘어놓는다.
  function folderMarks(g = folder) {
    return marks().filter(m => belongsTo(m, g)).sort((a, b) => (trackIndexOf(a, g) - trackIndexOf(b, g)) || a.position - b.position);
  }
  // 북마크 리스트가 보여 주는 목록: 재생목록에서 연 것이면 그 재생목록, 아니면 재생 중인 폴더
  const marksScope = () => (sheetMode === 'collMarks' && sheetColl ? sheetColl : folder);

  // ---- 파일 자세히 보기 ----
  const tagCache = new Map();
  async function tagsOf(uri) {
    if (!tagCache.has(uri)) {
      const info = await B.getTags(uri).catch(() => null);
      if (!info) return null;
      tagCache.set(uri, info);
    }
    return tagCache.get(uri);
  }
  function fillPairs(dl, pairs) {
    dl.textContent = '';
    for (const p of pairs) {
      const line = el('div');
      line.append(el('dt', '', p.label), el('dd', '', p.value));
      dl.append(line);
    }
  }
  // 자세히 보기에서 태그를 고칠 때 쓸 폴더. 라이브러리 묶음·ZIP은 한 폴더가 아니라서 곡 하나만 고친다.
  const tagEditable = t => !!t && String(t.uri).startsWith('file:');
  function tagGroup(t) {
    const tracks = folder ? folder.tracks.filter(x => x.dir === t.dir && tagEditable(x)) : [];
    return tracks.length ? { name: t.place, tracks } : null;
  }
  let infoTrack = null;
  function editFromInfo() {
    const t = infoTrack;
    if (!t || !tagEditable(t)) return;
    const g = tagGroup(t);
    closeInfo();
    if (!g || g.tracks.length < 2) { openTagEditor([t]); return; }
    const tile = $('itemMenuTile');
    tile.className = 'tile track';
    tile.innerHTML = ICONS.track;
    watchThumb(tile, t.uri);
    $('itemMenuTitle').textContent = '태그 편집';
    $('itemMenuSub').textContent = t.title;
    const list = $('itemMenuList');
    list.textContent = '';
    const add = (label, fn) => { const b = el('button', '', label); b.onclick = () => { $('itemMenu').hidden = true; fn(); }; list.append(b); };
    add('이 트랙만 수정', () => openTagEditor([t]));
    add(`폴더 전체 수정 (트랙 ${g.tracks.length}개)`, () => openTagEditor(g.tracks.slice(), g.name));
    $('itemMenu').hidden = false;
  }
  $('infoEdit').onclick = editFromInfo;
  $('infoAddPl').hidden = true;
  $('infoTagsBox').onclick = () => { if (!$('infoEdit').hidden) editFromInfo(); };

  async function openInfo(t) {
    infoToken = t.uri;
    infoTrack = t;
    $('infoEdit').hidden = !tagEditable(t);
    $('infoTagsBox').classList.toggle('editable', tagEditable(t));
    const tile = $('infoTile');
    tile.innerHTML = ICONS.track;
    $('infoTitle').textContent = t.title;
    $('infoAlbum').textContent = '';
    fillPairs($('infoTags'), []);
    fillPairs($('infoTech'), [{ label: '길이', value: fmt(t.duration) }]);
    $('infoEmpty').hidden = true;
    $('info').hidden = false;
    B.getThumb(t.uri).catch(() => null).then(url => { if (infoToken === t.uri) showThumb(tile, url); });
    const info = await tagsOf(t.uri);
    if (infoToken !== t.uri) return;
    const tags = info ? info.tags : [];
    const tech = [{ label: '길이', value: fmt(t.duration) }, ...(info ? info.tech : [])];
    if (info && info.size) tech.push({ label: '크기', value: fmtSize(info.size) });
    if (info && info.path) tech.push({ label: '경로', value: info.path });
    const album = tags.find(x => x.label === '앨범');
    $('infoAlbum').textContent = album ? album.value : '';
    fillPairs($('infoTags'), tags);
    fillPairs($('infoTech'), tech);
    $('infoEmpty').hidden = tags.length > 0;
  }
  function closeInfo() { infoToken = null; $('info').hidden = true; }

  // ---- 북마크 내보내기 ----
  // 한 줄에 하나: 파일명(확장자 제외) / 분:초 / 메모. 폴더가 여러 개면 [폴더] 제목으로 묶는다.
  const pad2 = n => String(n).padStart(2, '0');
  function stamp() {
    const d = new Date();
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  }
  const naturally = (x, y) => x.localeCompare(y, 'ko', { numeric: true });
  // 스토어 버전의 경로는 문서 주소라서 읽을 수 있는 경로로 바꿔 비교한다.
  // iOS는 'bm:연결id/폴더/하위' 형태라 연결 id를 떼어 낸다.
  const plainPath = p => (p.startsWith('content:') ? decodeURIComponent(p.split('/document/').pop()) : p.startsWith('bm:') ? p.replace(/^bm:[^/]+\//, '') : p);
  const shortPath = p => plainPath(p).replace(/^\/storage\/emulated\/0\/?/, '').replace(/^primary:/, '').replace(/^[A-Za-z]:\/?/, '');
  // 내보낼 범위. 앨범·재생목록은 하위 폴더가 없고, 트랙 하나에서 열었으면 그 트랙과 전체만 고른다.
  const scopesOf = ({ base, track: t, trackLabel }) => [
    ...(t ? [['track', trackLabel]] : []),
    ...(base.only ? [] : [['here', base.scopeLabel || '재생목록']]),
    ['all', '전체'],
  ];
  const zipInfo = new Map();
  let exporting = null;

  // ZIP 북마크는 'zip:id'로 저장되어 있어서 실제 위치를 물어봐야 한다.
  async function locateZips(list) {
    const todo = [...new Set(list.map(m => m.folder))];
    for (const path of todo) {
      if (!path.startsWith('zip:') || zipInfo.has(path)) continue;
      const r = await listDir(path).catch(() => null);
      if (!r) continue;
      zipInfo.set(path, { parent: r.parent == null ? null : plainPath(r.parent), name: r.name });
      if (r.parent) todo.push(r.parent); // ZIP 안의 ZIP이면 바깥 ZIP의 위치도 알아야 한다.
    }
  }
  function realPath(folderPath) {
    // 일반 폴더는 그대로, ZIP은 들어 있는 폴더 아래의 경로로 본다.
    const z = zipInfo.get(folderPath);
    if (!folderPath.startsWith('zip:')) return folderPath;
    const parent = z && z.parent != null ? realPath(z.parent) : null;
    return parent != null ? parent + '/' + z.name : null;
  }
  const inScope = (m, base, scope) => scope === 'all' || (scope === 'track' ? sameTrack(exporting.track, m) : belongsTo(m, base));
  function groupLabel(folderPath) {
    const path = realPath(folderPath);
    if (path) return shortPath(path) || folderPath;
    return (zipInfo.get(folderPath) || {}).name || '위치를 알 수 없는 ZIP';
  }
  function exportLine(m) {
    const memo = (m.memo || '').replace(/\s*\n\s*/g, ' ').trim();
    return [m.title, fmt(m.position), ...(memo ? [memo] : [])].join(' / ');
  }
  // 폴더별로 묶어 폴더 이름순, 그 안은 파일명·시간순.
  // 같은 폴더라도 앨범에서 만든 북마크와 폴더에서 만든 북마크는 주소 모양이 달라서 읽을 수 있는 경로로 맞춰 묶는다.
  // coll: 앨범·재생목록에서 내보낼 때. 그 목록의 트랙 순서대로 늘어놓는다.
  function exportGroups(list, coll) {
    const groups = new Map();
    const nth = new Map(coll ? list.map(m => [m, trackIndexOf(m, coll)]) : []), at = m => nth.get(m) || 0;
    for (const m of list) {
      const real = realPath(m.folder), key = real === null ? m.folder : shortPath(real);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    }
    return [...groups.entries()]
      .map(([path, items]) => ({ path, label: groupLabel(items[0].folder), items: items.sort((x, y) => at(x) - at(y) || naturally(x.title, y.title) || x.position - y.position) }))
      .sort((x, y) => at(x.items[0]) - at(y.items[0]) || naturally(x.label, y.label));
  }
  const exportColl = () => (exporting.base && exporting.base.virtual && exporting.scope === 'here' ? exporting.base : null);
  function buildExport(list) {
    const sorted = exportGroups(list, exportColl());
    if (sorted.length <= 1) return sorted.length ? sorted[0].items.map(exportLine).join('\n') + '\n' : '';
    return sorted.map(g => `[${g.label}]\n${g.items.map(exportLine).join('\n')}`).join('\n\n') + '\n';
  }
  function exportFileName() { return `북마크_${exportTitle()}_${stamp()}.txt`; }
  const exportTitle = () => (exporting.single ? exporting.single.title : exporting.scope === 'track' ? exporting.track.title : exporting.scope === 'all' || exporting.scope === 'picked' ? '전체' : exporting.base.name);
  function renderExport() {
    const { base, scope } = exporting, all = marks();
    const list = all.filter(m => inScope(m, base, scope));
    const box = $('exportScopes'); box.textContent = '';
    for (const [key, label] of scopesOf(exporting)) {
      const count = all.filter(m => inScope(m, base, key)).length;
      const b = el('button', 'chip' + (key === scope ? ' on' : ''), `${label} ${count}`);
      b.onclick = () => { exporting.scope = key; renderExport(); };
      box.append(b);
    }
    exporting.text = buildExport(list);
    $('exportCount').textContent = `${exportTitle()} · ${list.length}개`;
    $('exportPreview').textContent = exporting.text || '내보낼 북마크가 없습니다.';
    $('exportSave').disabled = $('exportShare').disabled = $('exportImage').disabled = !list.length;
    $('exportImage').hidden = false;
    $('exportSave').classList.add('ghost');
    exporting.list = list;
  }
  // t: '트랙' 범위로 고를 수 있는 트랙. 없으면 그 단추가 나오지 않는다.
  async function openExport(g, scope, t, trackLabel = '지금 트랙') {
    await locateZips(marks());
    const base = { path: g.path, name: g.name, virtual: g.virtual, tracks: g.tracks, scopeLabel: g.scopeLabel, only: g.only };
    exporting = { base, scope, track: t || null, trackLabel };
    renderExport();
    $('exportMenu').hidden = false;
  }
  const markTrack = m => ({ uri: m.uri, title: m.title, dir: m.folder, duration: m.duration });
  const hasMarks = t => marks().some(m => sameTrack(t, m));
  // 트랙 하나의 북마크만 내보내기(트랙 메뉴, 북마크 메뉴)
  const exportTrack = t => openExport({ path: '', name: t.title, virtual: true, only: true, tracks: [t] }, 'track', t, '이 트랙');
  // '지금 트랙'만 보고 있었으면 그대로 내보낸다.
  $('btnExport').onclick = () => openExport(folder, prefs.markFilter === 'track' ? 'track' : 'here', track());
  $('exportSave').onclick = async () => {
    try {
      const r = await B.saveText(exportFileName(), exporting.text);
      if (r.cancelled) return;
      $('exportMenu').hidden = true;
      savedToast(r.path);
      lastExport = r.path;
    } catch (e) { toast('파일을 저장하지 못했습니다.'); }
  };
  $('exportShare').onclick = () => { B.shareText('', exporting.text).then(() => toast('클립보드에 복사했습니다.'), () => toast('복사하지 못했습니다.')); };
  // 아래쪽 창은 닫기 버튼, 바깥 터치로 닫는다.
  for (const [id, closeId] of [['info', 'infoClose'], ['exportMenu', 'exportClose'], ['guideMenu', 'guideClose'], ['licenses', 'licensesClose'], ['sleepMenu', 'sleepClose'], ['markMenu', 'markMenuClose'], ['excerptMenu', 'excerptClose'], ['recapMenu', 'recapClose'], ['itemMenu', 'itemMenuClose'], ['tagEditor', 'tagClose'], ['speedMenu', 'speedClose'], ['pickMenu', 'pickClose'], ['coverMenu', 'coverClose']]) {
    $(closeId).onclick = () => closeBottom(id);
    $(id).onclick = e => { if (e.target === $(id)) closeBottom(id); };
  }
  BOTTOM_SHEETS.info = closeInfo;

  // ---- 북마크 하나 내보내기 ----
  let menuMark = null;
  function singleText(m) {
    const memo = (m.memo || '').trim();
    return [`[${fmt(m.position)}]`, ...(memo ? [memo] : []), m.title].join('\n') + '\n';
  }
  function openMarkMenu(m) {
    menuMark = m;
    $('markMenuTitle').textContent = m.title;
    $('markMenuSub').textContent = fmt(m.position) + (m.memo ? ' · ' + m.memo.split('\n')[0] : '');
    $('markMenu').hidden = false;
  }
  $('markText').onclick = () => {
    const m = menuMark;
    $('markMenu').hidden = true;
    exporting = { single: m, text: singleText(m) };
    $('exportScopes').textContent = '';
    $('exportCount').textContent = `${m.title} · ${fmt(m.position)}`;
    $('exportPreview').textContent = exporting.text;
    $('exportSave').disabled = $('exportShare').disabled = false;
    $('exportImage').hidden = true;
    $('exportSave').classList.remove('ghost'); // 이미지 버튼이 없으면 텍스트 저장이 주된 버튼
    $('exportMenu').hidden = false;
  };
  $('markTrack').onclick = () => { $('markMenu').hidden = true; exportTrack(markTrack(menuMark)); };
  $('markImage').onclick = () => { $('markMenu').hidden = true; openExcerpt(menuMark); };
  $('markEdit').onclick = () => { $('markMenu').hidden = true; openDialog(menuMark); };
  $('markDelete').onclick = () => { $('markMenu').hidden = true; removeMark(menuMark); };
  function removeMark(m) {
    const before = marks();
    save('bookmarks', before.filter(x => x.id !== m.id));
    if (!$('sheet').hidden) renderSheet();
    toast('북마크를 삭제했습니다.', '되돌리기', () => { save('bookmarks', before); if (!$('sheet').hidden) renderSheet(); });
  }

  // 글자 수에 맞춰 크기를 줄이고 한국어는 글자 단위로도 줄바꿈한다.
  function wrapText(ctx, text, width) {
    const lines = [];
    for (const paragraph of text.split('\n')) {
      let line = '';
      for (const word of paragraph.split(/(\s+)/)) {
        if (ctx.measureText(line + word).width <= width) { line += word; continue; }
        if (line.trim()) { lines.push(line.trim()); line = ''; }
        for (const ch of word.trimStart()) {
          if (ctx.measureText(line + ch).width > width) { lines.push(line); line = ''; }
          line += ch;
        }
      }
      lines.push(line.trim());
    }
    return lines;
  }
  // 메모 줄바꿈. CSS text-wrap: balance처럼 문단마다 줄 수는 그대로 두고 모든 줄의 길이를 고르게 맞추되, 쉼표나 마침표 뒤에서 끊는 것을 먼저 고른다(breakCost).
  // 줄을 바꾸는 곳은 사용자가 넣은 줄바꿈과 폭이 모자란 곳뿐이다. 마침표가 있다고 새 줄로 내리지 않는다(사용자 요청).
  // maxLines를 넘으면 단어 단위로 자르고 '…'를 붙인 뒤, 남은 단어도 똑같이 고르게 나눈다.
  function wrapMemo(ctx, text, width, maxLines = Infinity) {
    const out = [];
    const paragraphs = text.split('\n');
    for (let p = 0; p < paragraphs.length; p++) {
      const left = maxLines - out.length;
      const words = paragraphs[p].trim().split(/\s+/).filter(Boolean);
      const base = wrapText(ctx, paragraphs[p], width);
      if (base.length <= left) {
        out.push(...(balanceWords(ctx, words, width, base.length) || base));
        // 다음 문단이 들어갈 자리가 없으면 여기서 끝을 줄인다.
        if (out.length >= maxLines && p < paragraphs.length - 1) out[out.length - 1] = fitLine(ctx, out[out.length - 1] + ' …', width);
        if (out.length >= maxLines) break;
        continue;
      }
      let c = words.length - 1;
      const cut = n => { const w = words.slice(0, n); w[n - 1] = w[n - 1].replace(/[\s,.·…]+$/, '') + '…'; return w; };
      while (c > 1 && wrapText(ctx, cut(c).join(' '), width).length > left) c--;
      const kept = cut(Math.max(1, c));
      const k = wrapText(ctx, kept.join(' '), width).length;
      out.push(...(k <= left && balanceWords(ctx, kept, width, k) || base.slice(0, left - 1).concat(fitLine(ctx, base.slice(left - 1).join(' ') + ' …', width))));
      break;
    }
    return out;
  }
  // 따옴표로 묶은 대사를 한 덩어리로 떼어 앞뒤에서 줄을 바꾼다("대사" 설명 → 두 줄). 사용자 요청.
  // 문장 가운데에 낀 따옴표(그는 "좋아" 하고, '천벌'이라는)는 떼지 않는다.
  function quoteBlocks(text) {
    return text.split('\n').map(p => {
      let out = '', at = 0;
      for (const m of p.matchAll(/"[^"]+"|“[^”]+”|'[^']+'|‘[^’]+’|「[^」]+」|『[^』]+』/g)) {
        const before = p.slice(at, m.index), after = p.slice(m.index + m[0].length), head = (out + before).trimEnd();
        const starts = !head || (/\s$/.test(before) || out.endsWith('\n') && !before) && /[.!?…~"”'’」』]$/.test(head);
        const ends = !after.trim() || /^\s/.test(after) && !LEANS.test(after.trim()) && !/^\s*(이?라[고며는면]|하[고며]|[은는이가을를도와과의](\s|$))/.test(after);
        out += (starts && head ? before.trimEnd() + (out.endsWith('\n') && !before.trim() ? '' : '\n') : before) + m[0];
        at = m.index + m[0].length;
        if (starts && ends && after.trim()) { out += '\n'; at += after.length - after.trimStart().length; }
      }
      return out + p.slice(at);
    }).join('\n');
  }
  // 줄을 끊기에 얼마나 나쁜 자리인지. 쉼표·마침표 뒤가 가장 좋고, 앞말에 기대는 말(그런 말 | 하면, 할 | 수) 앞은 가장 나쁘다.
  const LEANS = /^["'“‘(]?(하[다고는면며지니자게기려던]|한다|했|할|해[서도야요]?([^가-힣]|$)|되|된|될|돼|됐|있|없|않|못하|싶|같|수([가는도]|밖에)?([^가-힣]|$)|것|거([야지다]|예요|에요|[^가-힣]|$)|게([^가-힣]|$)|줄([은도]|[^가-힣]|$)|때문|만큼|뿐|듯|척|적[이도]?([^가-힣]|$)|버리|버려|버렸|주[고는면지]|줘|줬|마([^가-힣]|$)|말[고아]|봤|봐|아니|아닌|아닐)/;
  const LEADS = /^["'“‘(]?(이|그|저|내|네|제|한|두|세|몇|첫|안|못|더|다|잘|왜|참)$/; // 뒷말을 꾸미는 한 글자(그 | 죄책감)
  const breakCost = (before, after) => (/[,.!?…~]["'”’)]*$/.test(before) ? 0 : LEANS.test(after) || LEADS.test(before) ? 32 : 20);
  // 단어들을 K줄로 나눈다. 모든 줄이 (전체 길이 ÷ K)에 가까우면서 끊기 좋은 자리에서 끊기도록 고른다. 고를 수 없으면 null.
  function balanceWords(ctx, words, width, K) {
    const n = words.length;
    if (K <= 1 || n < 2) return [words.join(' ')];
    if (words.some(w => ctx.measureText(w).width > width)) return null;
    const lineW = new Map();
    const measure = (i, j) => {
      const key = i * 1000 + j;
      if (!lineW.has(key)) lineW.set(key, ctx.measureText(words.slice(i, j).join(' ')).width);
      return lineW.get(key);
    };
    const target = measure(0, n) / K;
    const cost = (i, j) => {
      const w = measure(i, j);
      if (w > width) return Infinity;
      const d = (w - target) / target;
      return d * d * 100 + (j < n ? breakCost(words[j - 1], words[j]) : 0);
    };
    // best[k][j]: 앞 j 단어를 k 줄로 나눈 최소 비용
    const best = Array.from({ length: K + 1 }, () => new Array(n + 1).fill(Infinity));
    const from = Array.from({ length: K + 1 }, () => new Array(n + 1).fill(-1));
    best[0][0] = 0;
    for (let k = 1; k <= K; k++) {
      for (let j = 1; j <= n; j++) {
        for (let i = j - 1; i >= 0; i--) {
          if (best[k - 1][i] === Infinity) continue;
          const c = cost(i, j);
          if (c === Infinity) break;
          if (best[k - 1][i] + c < best[k][j]) { best[k][j] = best[k - 1][i] + c; from[k][j] = i; }
        }
      }
    }
    if (best[K][n] === Infinity) return null;
    const lines = [];
    for (let k = K, j = n; k > 0; k--) { const i = from[k][j]; lines.unshift(words.slice(i, j).join(' ')); j = i; }
    return lines;
  }
  function fitLine(ctx, text, width) {
    if (ctx.measureText(text).width <= width) return text;
    let out = text;
    while (out && ctx.measureText(out + '…').width > width) out = out.slice(0, -1);
    return out.replace(/[\s,.·…]+$/, '') + '…';
  }
  const loadImage = url => new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  // 북마크 이미지 글꼴: 프리텐다드(가변, 굵기 자유)와 리디바탕(본문용 바탕체, 한 가지 굵기). 둘 다 SIL OFL 1.1로 앱에 넣어 두었다.
  // 아래 파일명·아티스트 줄은 늘 프리텐다드로 쓰고, 북마크 메모만 고른 글꼴로 쓴다.
  const EXCERPT_FONTS = { pretendard: '"DAA Pretendard", system-ui, sans-serif', ridi: '"DAA Ridi", "Noto Serif CJK KR", serif', system: '"DAA System", system-ui, sans-serif' };
  const fontReady = {};
  function loadFont(name, url, opts) {
    if (!fontReady[name]) {
      const face = new FontFace(name, url, opts);
      fontReady[name] = face.load().then(f => { document.fonts.add(f); }).catch(() => { fontReady[name] = null; });
    }
    return fontReady[name];
  }
  const loadPretendard = () => loadFont('DAA Pretendard', 'url("fonts/PretendardVariable.woff2") format("woff2")', { weight: '45 920' });
  const loadRidi = () => loadFont('DAA Ridi', 'url("fonts/RIDIBatang.woff") format("woff")', {});
  // 글자 크기 1~5단계(3이 기본)와 굵기. 북마크 메모에만 쓴다.
  const EXCERPT_SIZES = [0.7, 0.85, 1, 1.15, 1.3];
  const EXCERPT_WEIGHTS = [['얇게', 300], ['보통', 400], ['중간', 500], ['굵게', 600], ['아주 굵게', 800]];
  const EXCERPT_ALIGNS = [['왼쪽', 'left'], ['가운데', 'center'], ['오른쪽', 'right']];
  const excerptWeightIndex = () => { const i = EXCERPT_WEIGHTS.findIndex(w => w[1] === prefs.excerptWeight); return i < 0 ? 3 : i; };
  // 예전 선택(기본/시스템 글꼴)은 프리텐다드로 시작한다.
  const excerptFont = () => (prefs.exFont === 'ridi' ? 'ridi' : prefs.exFont === 'system' && systemFontLoaded ? 'system' : 'pretendard');
  const excerptAlign = () => (EXCERPT_ALIGNS.some(a => a[1] === prefs.exAlign) ? prefs.exAlign : 'left');
  const excerptStyle = () => ({
    family: EXCERPT_FONTS[excerptFont()],
    // 리디바탕은 굵기가 하나뿐이라 보통 굵기로 쓴다.
    weight: excerptFont() === 'ridi' ? 400 : EXCERPT_WEIGHTS[excerptWeightIndex()][1],
    scale: EXCERPT_SIZES[(prefs.excerptSize || 3) - 1] || 1,
    align: excerptAlign(),
  });

  // 구성(위에서 아래로): 북마크 메모(크게) → '파일명 | 00:00'(밝게) → 아티스트(흐리게). 묶음 전체를 세로 가운데에 둔다.
  // 배경: 그림을 가운데 맞춰 꽉 채우고 글자가 읽히게 어둡게 덮는다.
  function excerptBack(ctx, S, img, w, h) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, S, S);
    if (!img) return;
    const scale = Math.max(S / w, S / h);
    ctx.drawImage(img, (S - w * scale) / 2, (S - h * scale) / 2, w * scale, h * scale);
    ctx.fillStyle = 'rgba(0,0,0,.62)';
    ctx.fillRect(0, 0, S, S);
  }
  // textOnly: 움짤 배경일 때 프레임마다 얹을 글자만 투명한 바탕에 그린다.
  async function drawExcerpt(canvas, m, artUrl, st, artist, textOnly) {
    const F = st.family, k = st.scale, wt = st.weight, SANS = EXCERPT_FONTS.pretendard;
    const ctx = canvas.getContext('2d'), S = canvas.width, P = 96, W = S - P * 2;
    if (textOnly) ctx.clearRect(0, 0, S, S);
    else {
      const img = artUrl ? await loadImage(artUrl) : null;
      excerptBack(ctx, S, img, img && img.width, img && img.height);
    }
    const x = st.align === 'center' ? S / 2 : st.align === 'right' ? S - P : P;
    ctx.textAlign = st.align;
    ctx.textBaseline = 'top';
    // 아래 두 줄의 크기. 미리보기(폭 약 370px)에서 15px쯤으로 보이는 크기다. 자간은 살짝 좁힌다.
    const metaSize = 44, subSize = 44, metaGap = 16, gap = 64, TIGHT = '-1px';
    const metaH = metaSize * 1.25 + (artist ? metaGap + subSize * 1.25 : 0);
    const raw = (m.memo || '').trim();
    let memo = quoteBlocks(raw);
    const room = S - P * 2 - metaH - gap;
    // 크기 단계가 글자 크기를 정한다. 메모가 길면 조금(85%까지)만 줄이고, 그래도 넘치면 끝을 말줄임한다.
    const maxSize = Math.round(70 * k), minSize = Math.round(maxSize * 0.85);
    const fit = text => { // 들어가는 가장 큰 글자 크기. 가장 작게 해도 넘치면 0
      for (let s = maxSize; ; s = Math.max(s - 4, minSize)) {
        ctx.font = `${wt} ${s}px ${F}`;
        if (!text || wrapText(ctx, text, W).length * s * 1.5 <= room) return s;
        if (s <= minSize) return 0;
      }
    };
    let size = fit(memo);
    if (!size) { memo = raw; size = fit(raw) || minSize; } // 대사를 떼어 넘치면 붙여서 다 보여 주는 쪽을 고른다
    ctx.font = `${wt} ${size}px ${F}`;
    const lineHeight = size * 1.5, maxLines = Math.max(1, Math.floor(room / lineHeight));
    const lines = memo ? wrapMemo(ctx, memo, W, maxLines) : [];
    const block = (lines.length ? lines.length * lineHeight + gap : 0) + metaH;
    let y = (S - block) / 2;
    // 북마크 메모: 가장 진하게
    ctx.fillStyle = '#fff';
    for (const line of lines) { ctx.fillText(line, x, y); y += lineHeight; }
    if (lines.length) y += gap;
    // 파일명 │ 시간: 밝게, 보통보다 한 단계 굵게. 가운데 막대는 얇고 흐리게, 양옆에 여백을 둔다.
    ctx.letterSpacing = TIGHT;
    ctx.font = `500 ${metaSize}px ${SANS}`;
    ctx.textAlign = 'left';
    const time = fmt(m.position), barGap = 22, barW = 2;
    const timeW = ctx.measureText(time).width;
    const name = fitLine(ctx, m.title, W - timeW - barGap * 2 - barW);
    const nameW = ctx.measureText(name).width, total = nameW + barGap * 2 + barW + timeW;
    const lx = st.align === 'center' ? (S - total) / 2 : st.align === 'right' ? S - P - total : P;
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.fillText(name, lx, y);
    ctx.fillText(time, lx + nameW + barGap * 2 + barW, y);
    ctx.fillStyle = 'rgba(255,255,255,.32)';
    ctx.fillRect(lx + nameW + barGap, y + metaSize * 0.2, barW, metaSize * 0.74);
    y += metaSize * 1.25 + metaGap;
    // 아티스트: 흐리게, 얇게
    if (artist) {
      ctx.textAlign = st.align;
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.font = `400 ${subSize}px ${SANS}`;
      ctx.fillText(fitLine(ctx, artist, W), x, y);
    }
    ctx.letterSpacing = '0px';
    ctx.textAlign = 'left';
  }
  // 배경은 앨범아트가 기본이고, 고른 이미지는 이번 내보내기에만 쓴다.
  let excerptMark = null, excerptArt = null, excerptImage = null, excerptArtist = '';
  // 움짤을 고르면 미리보기가 움직이고 GIF로 내보낸다. excerptText는 프레임마다 얹는 글자 그림이다.
  let excerptAnim = null, excerptRun = 0, excerptMaking = false;
  const excerptText = document.createElement('canvas');
  excerptText.width = excerptText.height = 1080;
  async function paintExcerptFrame(ctx, S, anim, i) {
    let img = anim.frame(i);
    if (img.then) img = await img;
    excerptBack(ctx, S, img, anim.width, anim.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(excerptText, 0, 0, S, S);
    if (img.close) img.close();
  }
  async function playExcerpt() {
    const run = ++excerptRun, anim = excerptAnim, canvas = $('excerptCanvas');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    for (let i = 0; run === excerptRun; i = (i + 1) % anim.count) {
      if ($('excerptMenu').hidden) { setExcerptImage(null); return; } // 창을 닫으면 움짤을 놓는다
      const start = performance.now();
      try { await paintExcerptFrame(canvas.getContext('2d'), canvas.width, anim, i); } catch (e) { return; }
      await wait(Math.max(10, anim.delays[i] - (performance.now() - start)));
    }
  }
  // < 값 > 로 넘기는 단계 조절. 끝에 닿으면 그쪽 버튼을 끈다.
  function stepper(box, label, i, n, onStep) {
    const [down, val, up] = box.children;
    val.textContent = label;
    down.disabled = i <= 0; up.disabled = i >= n - 1;
    down.onclick = () => { if (i > 0) onStep(i - 1); };
    up.onclick = () => { if (i < n - 1) onStep(i + 1); };
  }
  function chipRow(box, items, current, onPick) {
    box.textContent = '';
    for (const [label, value] of items) {
      const b = el('button', 'chip' + (value === current ? ' on' : ''), label);
      b.onclick = () => onPick(value);
      box.append(b);
    }
    return box;
  }
  async function redrawExcerpt() {
    await Promise.all([loadPretendard(), loadRidi()]);
    if (excerptAnim) {
      await drawExcerpt(excerptText, excerptMark, null, excerptStyle(), excerptArtist, true);
      if (excerptAnim) playExcerpt();
    } else await drawExcerpt($('excerptCanvas'), excerptMark, excerptImage || excerptArt, excerptStyle(), excerptArtist);
    excerptButtons();
    // 글꼴 고르기. 시스템 글꼴은 폰 글꼴을 불러왔을 때만 고를 수 있다.
    const pick = $('excerptFont');
    pick.textContent = '';
    for (const [label, value] of [['프리텐다드', 'pretendard'], ['리디바탕', 'ridi'], [systemFontLoaded ? '시스템 글꼴' : '시스템 글꼴 (불러오지 못함)', 'system']]) {
      const o = el('option', '', label);
      o.value = value;
      o.disabled = value === 'system' && !systemFontLoaded;
      pick.append(o);
    }
    pick.value = excerptFont();
    pick.style.fontFamily = EXCERPT_FONTS[excerptFont()];
    pick.onchange = () => { prefs.exFont = pick.value; savePrefs(); redrawExcerpt(); };
    chipRow($('excerptAligns'), EXCERPT_ALIGNS, excerptAlign(), v => { prefs.exAlign = v; savePrefs(); redrawExcerpt(); });
    const size = prefs.excerptSize || 3, wi = excerptWeightIndex(), ridi = excerptFont() === 'ridi';
    stepper($('excerptSize'), String(size), size - 1, EXCERPT_SIZES.length, i => { prefs.excerptSize = i + 1; savePrefs(); redrawExcerpt(); });
    if (ridi) stepper($('excerptWeight'), '한 가지', 0, 1, () => {});
    else stepper($('excerptWeight'), EXCERPT_WEIGHTS[wi][0], wi, EXCERPT_WEIGHTS.length, i => { prefs.excerptWeight = EXCERPT_WEIGHTS[i][1]; savePrefs(); redrawExcerpt(); });
    const bgs = $('excerptBgs'); bgs.textContent = '';
    const art = el('button', 'chip' + (excerptImage ? '' : ' on'), excerptArt ? '앨범아트' : '기본 배경');
    art.onclick = () => { setExcerptImage(null); redrawExcerpt(); };
    const mine = el('button', 'chip' + (excerptImage ? ' on' : ''), excerptImage ? '다른 이미지' : '이미지 선택');
    mine.onclick = () => $('excerptFile').click();
    bgs.append(art, mine);
  }
  function setExcerptImage(url, anim) {
    if (excerptImage) URL.revokeObjectURL(excerptImage);
    if (excerptAnim && excerptAnim.close) excerptAnim.close();
    excerptImage = url;
    excerptAnim = anim || null;
    excerptRun++;
  }
  function excerptButtons(progress) {
    $('excerptSave').textContent = progress !== undefined ? `움짤 만드는 중 ${Math.round(progress * 100)}%` : excerptAnim ? '움짤로 저장하기' : '저장하기';
    $('excerptShare').textContent = excerptAnim ? '움짤로 공유하기' : '공유하기';
  }
  $('excerptFile').onchange = async () => {
    const file = $('excerptFile').files[0];
    $('excerptFile').value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    if (!await loadImage(url)) { URL.revokeObjectURL(url); toast('이 이미지는 열 수 없습니다.'); return; }
    setExcerptImage(url, await Gif.open(file).catch(() => null));
    redrawExcerpt();
  };
  async function openExcerpt(m) {
    excerptMark = m;
    setExcerptImage(null);
    const g = marksScope(), i = g ? trackIndexOf(m, g) : -1, t = i >= 0 ? g.tracks[i] : null;
    excerptArt = t ? await B.getArt(t.uri).catch(() => null) : null;
    // 아티스트: 트랙 정보에 있으면 그것을, 없으면 태그에서 읽는다.
    excerptArtist = (t && t.artist) || '';
    if (t && !excerptArtist) {
      const info = await tagsOf(t.uri);
      const a = info && info.tags.find(x => x.label === '아티스트');
      excerptArtist = a ? a.value : '';
    }
    await redrawExcerpt();
    $('excerptMenu').hidden = false;
  }
  /** 내보낼 파일 { name, mime, data }. 움짤을 만드는 중에 창을 닫으면 null. */
  async function excerptFileOut() {
    const anim = excerptAnim, base = `북마크_${excerptMark.title}_${fmt(excerptMark.position).replace(/:/g, '-')}`;
    if (!anim) return { name: base + '.jpg', mime: 'image/jpeg', data: $('excerptCanvas').toDataURL('image/jpeg', 0.92).split(',')[1] };
    excerptRun++; // 만드는 동안 미리보기를 멈춘다
    const frames = Gif.plan(anim.delays), size = Gif.sideFor(frames.length);
    const blob = await Gif.encode({
      size, frames,
      paint: (ctx, i) => paintExcerptFrame(ctx, size, anim, i),
      onStep: p => { if ($('excerptMenu').hidden || anim !== excerptAnim) return false; excerptButtons(p); },
    });
    if (!blob) return null;
    const url = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob); });
    return { name: base + '.gif', mime: 'image/gif', data: url.split(',')[1] };
  }
  // 움짤은 만드는 데 몇 초 걸린다. 그동안 설정을 바꾸거나 두 번 누르지 못하게 막고, 닫기는 된다.
  async function exportExcerpt(send, failText) {
    if (excerptMaking) return;
    excerptMaking = true;
    const controls = [...$('excerptMenu').querySelectorAll('button, select')].filter(b => b.id !== 'excerptClose' && !b.disabled);
    if (excerptAnim) for (const b of controls) b.disabled = true;
    try {
      const out = await excerptFileOut();
      if (out) await send(out);
    } catch (e) { toast(e.message || failText); }
    excerptMaking = false;
    for (const b of controls) b.disabled = false;
    excerptButtons();
    if ($('excerptMenu').hidden) setExcerptImage(null);
    else if (excerptAnim) playExcerpt();
  }
  $('excerptSave').onclick = () => exportExcerpt(async out => {
    const r = await B.saveImage(out.name, out.data);
    if (r.cancelled) return;
    $('excerptMenu').hidden = true;
    savedToast(r.path);
  }, '이미지를 저장하지 못했습니다.');
  $('excerptShare').onclick = () => exportExcerpt(async out => {
    if (out.mime === 'image/gif') { await B.copyFile(out.name, out.data); toast('움짤 파일을 클립보드에 복사했습니다.'); }
    else { await B.copyImage(out.data); toast('이미지를 클립보드에 복사했습니다.'); }
  }, '복사하지 못했습니다.');

  // ---- 북마크 여러 개를 이미지로 (트랙 가이드처럼) ----
  // 순서: 제목(직접 입력) → 부(1부·2부… 폴더 이름) → 트랙 → '00:00  북마크 내용'. 파일 경로는 넣지 않는다.
  // 위쪽 탭: '전체'는 모든 부를 한 이미지에, '1부'·'2부'는 그 부만. 폴더가 하나면 '전체'만 있다.
  // 이미지 길이는 내용만큼 늘어나고, 아무리 길어도 탭마다 한 장이다(나누지 않는다).
  // 배경: 색상(하나면 단색, 둘이면 위에서 아래로 그라데이션) / 앨범아트(첫 북마크의 앨범아트) / 고른 이미지(이번 내보내기에만).
  const GUIDE_W = 1080, GUIDE_P = 88, GUIDE_LIMIT = 65000, GUIDE_IW = GUIDE_W - GUIDE_P * 2;
  const GUIDE_COLORS = ['#141418', '#1f2a44', '#3a2a4f', '#24402f', '#5a2330', '#f4efe6', '#ffd6e7', '#e3effb'];
  let guide = null; // { groups, title, tabs, tab, pages, page, bg, image, arts }
  const guideColor = () => (/^#[0-9a-f]{6}$/i.test(prefs.guideColor || '') ? prefs.guideColor : GUIDE_COLORS[0]);
  // 아래 색. 고르지 않았으면 null이고 단색이다.
  const guideColor2 = () => (/^#[0-9a-f]{6}$/i.test(prefs.guideColor2 || '') ? prefs.guideColor2 : null);
  let colorSlot = 'top'; // 색 동그라미를 누르면 바뀌는 칸
  const rgbOf = hex => { const n = parseInt(hex.slice(1), 16); return [n >> 16, n >> 8 & 255, n & 255]; };
  const isLight = ([r, g, b]) => (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  const lastSeg = label => label.split('/').filter(Boolean).pop() || label;
  const gctx = document.createElement('canvas').getContext('2d');
  function gText(font, text, width, max) {
    gctx.font = font;
    let ls = wrapText(gctx, text, width).filter((l, i, a) => l || a.length === 1);
    if (max && ls.length > max) { ls = ls.slice(0, max); ls[max - 1] = fitLine(gctx, ls[max - 1] + '…', width); }
    return ls;
  }
  // 블록 = { h, items: [{ font, a(흐림), x, y, lines, lh } | { rule, x, y, w, a }] }. 줄은 블록 안의 y에서 시작한다.
  const trackCount = items => new Set(items.map(m => m.title)).size;
  // 맨 위: 직접 적은 제목과 '2부 · 트랙 12개 · 북마크 30개'
  function guideHead(tab) {
    const S = EXCERPT_FONTS.pretendard, items = [], all = tab.sections.flatMap(s => s.items);
    let y = 0;
    const t = gText(`800 66px ${S}`, guide.title || ' ', GUIDE_IW, 3);
    items.push({ font: `800 66px ${S}`, a: 1, x: GUIDE_P, y, lines: t, lh: 86, edit: { key: 'title', label: '제목', text: guide.title } }); y += t.length * 86 + 14;
    const count = guide.track ? '' : `트랙 ${trackCount(all)}개 · `;
    const parts = tab.sections.length > 1 ? `${tab.sections.length}부 · ` : '';
    items.push({ font: `400 32px ${S}`, a: 0.55, x: GUIDE_P, y, lines: [`${parts}${count}북마크 ${all.length}개`], lh: 44 }); y += 44 + 40;
    items.push({ rule: true, x: GUIDE_P, y, w: GUIDE_IW, a: 0.18 }); y += 10;
    return { h: y, items };
  }
  // 부 머리: 작은 '1부 · 트랙 5개' 아래에 폴더 이름(경로 없이 이름만)
  function guideSection(sec) {
    const S = EXCERPT_FONTS.pretendard, items = [];
    let y = 64;
    const tag = `${sec.no ? sec.no + '부 · ' : ''}트랙 ${trackCount(sec.items)}개`;
    items.push({ font: `700 30px ${S}`, a: 0.6, x: GUIDE_P, y, lines: [tag], lh: 40 }); y += 46;
    const lines = gText(`800 46px ${S}`, sec.name, GUIDE_IW, 2);
    items.push({ font: `800 46px ${S}`, a: 1, x: GUIDE_P, y, lines, lh: 60, edit: { key: sec.key, label: '폴더 이름', text: sec.name } }); y += lines.length * 60 + 16;
    items.push({ rule: true, x: GUIDE_P, y, w: GUIDE_IW, a: 0.12 });
    return { h: y + 10, items };
  }
  function guideTrack(title, first, key) {
    const S = EXCERPT_FONTS.pretendard, lines = gText(`700 38px ${S}`, title, GUIDE_IW, 2), y = first ? 40 : 56;
    return { h: y + lines.length * 52 + 16, items: [{ font: `700 38px ${S}`, a: 0.95, x: GUIDE_P, y, lines, lh: 52, edit: { key, label: '트랙 이름', text: title } }] };
  }
  function guideMark(m, tw) {
    const S = EXCERPT_FONTS.pretendard, memo = (m.memo || '').trim();
    const lines = memo ? gText(`400 34px ${S}`, memo, GUIDE_IW - tw) : [];
    return {
      h: Math.max(1, lines.length) * 51 + 14,
      items: [
        { font: `600 34px ${S}`, a: 0.62, x: GUIDE_P, y: 0, lines: [fmt(m.position)], lh: 51 },
        { font: `400 34px ${S}`, a: 1, x: GUIDE_P + tw, y: 0, lines, lh: 51 },
      ],
    };
  }
  function guideFoot() {
    const d = new Date();
    return { h: 64 + 36, items: [{ font: `500 26px ${EXCERPT_FONTS.pretendard}`, a: 0.35, x: GUIDE_P, y: 64, lines: [`DIV AUDIO APP · ${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`], lh: 36 }] };
  }
  // 탭 하나를 블록으로 쌓아 한 장으로 만든다.
  function paginate(tab) {
    const all = tab.sections.flatMap(s => s.items);
    gctx.font = `600 34px ${EXCERPT_FONTS.pretendard}`;
    const tw = Math.max(...all.map(m => gctx.measureText(fmt(m.position)).width)) + 36;
    const blocks = [guideHead(tab)];
    for (const sec of tab.sections) {
      // 폴더가 하나면 제목이 곧 폴더 이름이라 부 머리를 뺀다. 제목을 고쳐도 원래 이름이 아래에 다시 나오지 않는다.
      const head = guide.groups.length > 1;
      if (head) blocks.push(guideSection(sec));
      if (guide.track) blocks.push({ h: 34, items: [] }); // 트랙 이름 줄이 없는 만큼 선 아래를 띄운다.
      let last = guide.track ? sec.items[0].title : null, first = !head; // 트랙 하나만 내보내면 제목이 곧 트랙 이름이다.
      for (const m of sec.items) {
        if (m.title !== last) { const key = 't:' + sec.key + '/' + m.title; blocks.push(guideTrack(guide.names.get(key) || m.title, first, key)); last = m.title; first = false; }
        blocks.push(guideMark(m, tw));
      }
    }
    blocks.push(guideFoot());
    return [{ part: tab, blocks, height: Math.ceil(blocks.reduce((h, b) => h + b.h, 0) + GUIDE_P * 2) }];
  }
  // 탭: '전체'(모든 부) + 폴더가 둘 이상이면 '1부'·'2부'…
  function buildGuide() {
    const g = guide.groups, many = g.length > 1;
    const sections = g.map((x, i) => ({ no: many ? i + 1 : null, key: 's:' + x.path, name: guide.names.get('s:' + x.path) || lastSeg(x.label), items: x.items }));
    guide.tabs = [{ key: 'all', label: '전체', uri: g[0].items[0].uri, sections }];
    if (many) sections.forEach(s => guide.tabs.push({ key: 'p' + s.no, label: `${s.no}부`, uri: s.items[0].uri, sections: [s] }));
    if (!guide.tabs.some(t => t.key === guide.tab)) guide.tab = 'all';
    const tab = guide.tabs.find(t => t.key === guide.tab);
    guide.pages = paginate(tab);
    guide.page = Math.min(guide.page || 0, guide.pages.length - 1);
  }
  async function guideArts() {
    for (const p of guide.tabs) {
      if (!p.uri || guide.arts.has(p.uri)) continue;
      guide.arts.set(p.uri, await B.getArt(p.uri).catch(() => null));
    }
  }
  // 그리기 준비를 하고 { H, paint }를 돌려준다. paint는 top부터 rows줄을 scale배로 canvas에 그린다.
  async function guidePainter(page) {
    await loadPretendard();
    if (!guide) return null; // 글자를 고치다가 창을 닫은 경우
    const H = Math.max(GUIDE_W, page.height);
    const art = guide.bg === 'art' ? guide.arts.get(page.part.uri) : null, own = guide.bg === 'image' ? guide.images : {};
    const load = url => (url ? loadImage(url) : null);
    const top = await load(art || own.top), bottom = art ? top : await load(own.bottom);
    const back = top || bottom ? guideBack(top, bottom, H) : null, color = [guideColor(), guideColor2() || guideColor()];
    return { H, paint: (canvas, scale, top, rows) => paintGuide(canvas, page, H, back, color, scale, top, rows) };
  }
  // 배경 이미지: 폭에 맞춘 그림을 맨 위와 맨 아래에 하나씩 놓고, 가운데는 위 그림의 아래 끝 색에서 아래 그림의 위 끝 색으로 이어지는 그라데이션.
  // 사용자가 위·아래 그림을 따로 고른다. 한쪽만 고르면 그림을 폭에 꽉 채워 자르지 않고 다 보여 주고, 나머지는 끝 색으로 이어 채운다. 앨범아트는 위아래에 같은 그림을 쓴다.
  // 그림은 자기 끝 색으로 서서히 녹아들어 경계가 보이지 않는다. 같은 그림인데 내용이 그림보다 별로 길지 않으면 한 장으로 채운다.
  const mean = (img, y, h) => {
    const c = document.createElement('canvas'); c.width = 24; c.height = 8;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, y, img.width, Math.max(1, h), 0, 0, 24, 8);
    const d = x.getImageData(0, 0, 24, 8).data, s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) s[j] += d[i + j];
    return s.map(v => Math.round(v / (d.length / 4)));
  };
  function guideBack(top, bottom, H) {
    const tall = img => GUIDE_W * img.height / img.width;
    // 밝은 그림일수록 더 어둡게 덮어 흰 글자가 읽히게 한다. 둘 중 밝은 쪽에 맞춘다.
    const light = img => { const c = mean(img, 0, img.height); return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255; };
    const veil = 0.42 + 0.2 * Math.max(...[top, bottom].filter(Boolean).map(light));
    if (top === bottom && H <= tall(top) * 1.2) return { cover: top, veil };
    const part = (img, isTop) => {
      if (!img) return null;
      const h = Math.min(tall(img), top && bottom ? H * 0.45 : H), src = h * img.width / GUIDE_W, edge = Math.max(1, src * 0.06);
      return { img, h, src, color: mean(img, isTop ? src - edge : img.height - src, edge) };
    };
    return { veil, top: part(top, true), bottom: part(bottom, false), keep: top && bottom ? 0.4 : 0.7 }; // keep: 그림이 이만큼 지난 곳부터 녹아든다
  }
  function paintBack(ctx, b, H) {
    const W = GUIDE_W, { top, bottom } = b;
    if (b.cover) {
      const img = b.cover, s = Math.max(W / img.width, H / img.height), w = img.width * s, t = img.height * s;
      ctx.drawImage(img, (W - w) / 2, (H - t) / 2, w, t);
    } else {
      const mid = ctx.createLinearGradient(0, top ? top.h : 0, 0, H - (bottom ? bottom.h : 0));
      mid.addColorStop(0, `rgb(${(top || bottom).color})`); mid.addColorStop(1, `rgb(${(bottom || top).color})`);
      ctx.fillStyle = mid;
      ctx.fillRect(0, 0, W, H);
      if (top) ctx.drawImage(top.img, 0, 0, top.img.width, top.src, 0, 0, W, top.h);
      if (bottom) ctx.drawImage(bottom.img, 0, bottom.img.height - bottom.src, bottom.img.width, bottom.src, 0, H - bottom.h, W, bottom.h);
      // 안쪽(from)에서 끝(to)으로 갈수록 끝 색이 진해진다.
      const melt = (rgb, from, to) => {
        const g = ctx.createLinearGradient(0, from, 0, to);
        for (const [at, a] of [[0, 0], [0.25, 0.1], [0.5, 0.42], [0.75, 0.8], [0.92, 0.97], [1, 1]]) g.addColorStop(at, `rgba(${rgb},${a})`);
        ctx.fillStyle = g;
        ctx.fillRect(0, Math.min(from, to), W, Math.abs(to - from));
      };
      if (top && top.h < H) melt(top.color, top.h * b.keep, top.h + 1);
      if (bottom && bottom.h < H) melt(bottom.color, H - bottom.h * b.keep, H - bottom.h - 1);
    }
    ctx.fillStyle = `rgba(0,0,0,${b.veil})`;
    ctx.fillRect(0, 0, W, H);
  }
  function paintGuide(canvas, page, H, back, color, scale, top, rows) {
    canvas.width = Math.round(GUIDE_W * scale); canvas.height = Math.round(rows * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(canvas.width / GUIDE_W, canvas.height / rows);
    ctx.translate(0, -top);
    if (back) paintBack(ctx, back, H);
    else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, color[0]); g.addColorStop(1, color[1]);
      ctx.fillStyle = g;
      ctx.fillRect(0, top, GUIDE_W, rows);
    }
    // 글자는 그 자리의 바탕이 밝으면 검게, 어두우면 희게. 어두운 색에서 밝은 색으로 이어져도 읽힌다.
    const [c0, c1] = color.map(rgbOf);
    const inkAt = at => (!back && isLight(c0.map((v, i) => v + (c1[i] - v) * at / H)) ? '28,28,32' : '255,255,255');
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.letterSpacing = '-0.5px';
    // 내용이 정사각형보다 짧으면 세로 가운데에 둔다.
    let y = GUIDE_P + Math.max(0, (H - page.height) / 2);
    for (const b of page.blocks) {
      if (y + b.h + 60 < top || y - 60 > top + rows) { y += b.h; continue; } // 이 조각에 안 보이는 줄
      const ink = inkAt(y + b.h / 2);
      for (const it of b.items) {
        ctx.fillStyle = `rgba(${ink},${it.a})`;
        if (it.rule) { ctx.fillRect(it.x, y + it.y, it.w, 2); continue; }
        ctx.font = it.font;
        it.lines.forEach((line, i) => ctx.fillText(line, it.x, y + it.y + i * it.lh));
      }
      y += b.h;
    }
    ctx.letterSpacing = '0px';
  }
  // 저장·공유할 한 장. JPG는 높이 65535px까지라 더 길면 줄이고, 기기가 그 크기를 못 만들면(아이폰은 한도가 작다) 될 때까지 조금씩 줄인다.
  async function drawGuide(canvas, page) {
    const p = await guidePainter(page);
    if (!p) return;
    let scale = Math.min(1, GUIDE_LIMIT / p.H);
    for (let i = 0; i < 9; i++, scale *= 0.8) {
      try {
        p.paint(canvas, scale, 0, p.H);
        canvas.jpeg = guideData(canvas);
        if (canvas.jpeg) return;
      } catch (e) { /* 줄여서 다시 */ }
    }
    throw new Error('이미지가 너무 길어 만들지 못했습니다.');
  }
  // 미리보기. 폰은 긴 캔버스 하나를 화면에 못 그리기도 해서 조각으로 나눠 이어 붙인다. 아주 길면 메모리를 아끼려고 조금 흐리게 그린다.
  let guideDraw = 0;
  async function previewGuide(page) {
    const mine = ++guideDraw, p = await guidePainter(page);
    if (!p || mine !== guideDraw) return;
    const scale = Math.min(1, Math.sqrt(16e6 / (GUIDE_W * p.H))), step = Math.floor(2000 / scale), box = $('guideCanvas'), tiles = [];
    for (let top = 0; top < p.H; top += step) {
      const c = el('canvas');
      p.paint(c, scale, top, Math.min(step, p.H - top));
      tiles.push(c);
    }
    box.textContent = '';
    box.append(...tiles);
  }
  const guideName = p => `북마크_${guide.title.trim() || exportTitle()}_${p.part.label}.jpg`.replace(/[\\/:*?"<>|]/g, '_');
  async function redrawGuide() {
    const pages = guide.pages, cur = pages[guide.page], tab = cur.part;
    $('guideCount').textContent = `${tab.label} · 이름을 눌러 고치기`;
    // 위쪽 탭: 전체 / 1부 / 2부…
    const chips = guide.tabs.map(t => [t.label, t.key]);
    const tabs = $('guidePages');
    chipRow(tabs, chips, guide.tab, key => {
      if (key !== guide.tab) { guide.tab = key; buildGuide(); }
      $('guideView').scrollTop = 0;
      redrawGuide();
    });
    tabs.hidden = chips.length < 2;
    const bgs = $('guideBgs'); bgs.textContent = '';
    for (const [label, value] of [['색상', 'color'], ['앨범아트', 'art'], ['이미지', 'image']]) {
      const b = el('button', 'chip' + (guide.bg === value ? ' on' : ''), label);
      b.onclick = async () => {
        guide.bg = value;
        if (value !== 'image') { prefs.guideBg = value; savePrefs(); } // 고른 이미지는 이번 내보내기에만 쓴다.
        if (value === 'art') await guideArts();
        redrawGuide();
      };
      bgs.append(b);
    }
    drawGuideSlots();
    const colors = $('guideColors'); colors.textContent = '';
    colors.hidden = guide.bg !== 'color';
    if (!guideColor2()) colorSlot = 'top';
    const picked = colorSlot === 'bottom' ? guideColor2() : guideColor();
    const choose = c => { prefs[colorSlot === 'bottom' ? 'guideColor2' : 'guideColor'] = c; savePrefs(); redrawGuide(); };
    for (const c of GUIDE_COLORS) {
      const b = el('button', 'swatch' + (c === picked ? ' on' : ''));
      b.style.background = c;
      b.setAttribute('aria-label', '배경색 ' + c);
      b.onclick = () => choose(c);
      colors.append(b);
    }
    // 직접 고르기: 무지개 동그라미를 누르면 색 고르기 창이 열린다.
    const own = el('label', 'swatch custom' + (GUIDE_COLORS.includes(picked) ? '' : ' on'));
    own.setAttribute('aria-label', '배경색 직접 고르기');
    if (!GUIDE_COLORS.includes(picked)) own.style.setProperty('--own', picked);
    const input = el('input');
    input.type = 'color'; input.value = picked;
    input.oninput = () => choose(input.value);
    own.append(input);
    colors.append(own);
    await previewGuide(cur);
    if (guide && guide.pages[guide.page] === cur) placeGuideEdits(cur);
  }
  // 위 / 아래 칸. 이미지는 누르면 고르고, 색은 누른 칸을 아래 동그라미로 바꾼다. X로 뺀다.
  let guideSlot = 'top';
  function setGuideImage(slot, url) {
    if (guide.images[slot]) URL.revokeObjectURL(guide.images[slot]);
    guide.images[slot] = url;
  }
  function drawGuideSlots() {
    const box = $('guideSlots'), colors = guide.bg === 'color'; box.textContent = '';
    box.hidden = guide.bg === 'art';
    if (!guideColor2()) colorSlot = 'top';
    for (const [slot, where] of [['top', '위'], ['bottom', '아래']]) {
      const label = where + (colors ? ' 색' : ' 이미지');
      const value = colors ? (slot === 'top' ? guideColor() : guideColor2()) : guide.images[slot];
      const droppable = value && !(colors && slot === 'top'); // 위 색은 늘 있다. 아래 색을 빼면 단색이 된다.
      const cell = el('div', 'guideSlot' + (droppable ? ' set' : '') + (colors && guideColor2() && slot === colorSlot ? ' now' : ''));
      const pick = el('button', 'guidePick'), pic = el('i', '', value ? '' : '+');
      if (value && colors) pic.style.backgroundColor = value;
      else if (value) pic.style.backgroundImage = `url("${value}")`;
      pick.append(pic, el('span', '', label));
      pick.setAttribute('aria-label', label + (value ? ' 바꾸기' : ' 고르기'));
      pick.onclick = () => {
        if (!colors) { guideSlot = slot; $('guideFile').click(); return; }
        colorSlot = slot;
        // 처음 더하면 바로 그라데이션이 보이게 다음 색을 넣어 둔다.
        if (!value) { prefs.guideColor2 = GUIDE_COLORS[(GUIDE_COLORS.indexOf(guideColor()) + 1) % GUIDE_COLORS.length]; savePrefs(); }
        redrawGuide();
      };
      cell.append(pick);
      if (droppable) {
        const drop = el('button', 'guideDrop');
        drop.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
        drop.setAttribute('aria-label', label + ' 빼기');
        drop.onclick = () => {
          if (colors) { prefs.guideColor2 = ''; savePrefs(); } else setGuideImage(slot, null);
          redrawGuide();
        };
        cell.append(drop);
      }
      box.append(cell);
    }
  }
  $('guideFile').onchange = async () => {
    const file = $('guideFile').files[0], slot = guideSlot;
    $('guideFile').value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    if (!await loadImage(url)) { URL.revokeObjectURL(url); toast('이 이미지는 열 수 없습니다.'); return; }
    if (!guide) { URL.revokeObjectURL(url); return; }
    setGuideImage(slot, url); guide.bg = 'image';
    redrawGuide();
  };
  async function openGuide() {
    if (!exporting || !exporting.list || !exporting.list.length) return;
    const bg = prefs.guideBg === 'art' ? 'art' : 'color';
    const groups = exportGroups(exporting.list, exportColl());
    // 제목 기본값: 폴더 하나면 그 이름, 앨범·재생목록·트랙이나 여러 폴더면 내보내기 범위 이름. 사용자가 바꿀 수 있다.
    const named = exporting.scope === 'track' || !!exportColl();
    const title = groups.length === 1 && !named ? lastSeg(groups[0].label) : exportTitle() === '전체' ? '북마크 모음' : exportTitle();
    guide = { groups, title, track: exporting.scope === 'track', tab: 'all', page: 0, bg, images: { top: null, bottom: null }, arts: new Map(), names: new Map() };
    $('guideTitle').value = title;
    await loadPretendard(); // 줄바꿈을 재기 전에 글꼴이 있어야 한다.
    buildGuide();
    if (bg === 'art') await guideArts();
    $('exportMenu').hidden = true;
    $('guideMenu').hidden = false;
    $('guideView').scrollTop = 0;
    await redrawGuide();
  }
  BOTTOM_SHEETS.guideMenu = () => {
    $('guideMenu').hidden = true;
    if (guide) for (const slot of ['top', 'bottom']) setGuideImage(slot, null);
    guide = null;
    $('guideCanvas').textContent = '';
  };
  $('exportImage').onclick = openGuide;
  // 제목을 고치면 줄바꿈이 달라지니 장을 다시 나누고 그린다. 타자 치는 동안은 잠깐 기다린다.
  let guideTitleTimer = 0;
  $('guideTitle').oninput = () => {
    if (!guide) return;
    guide.title = $('guideTitle').value;
    clearTimeout(guideTitleTimer);
    guideTitleTimer = setTimeout(() => { if (guide) { buildGuide(); redrawGuide(); } }, 180);
  };
  $('guideTitle').onkeydown = e => { if (e.key === 'Enter') $('guideTitle').blur(); };
  const guideData = canvas => canvas.toDataURL('image/jpeg', 0.9).split(',')[1]; // 너무 커서 못 만들면 빈 글자
  $('guideSave').onclick = async () => {
    const btn = $('guideSave'), canvas = document.createElement('canvas');
    btn.disabled = true;
    let saved = 0, last = '';
    try {
      for (const p of guide.pages) {
        btn.textContent = `저장 중 ${saved + 1}/${guide.pages.length}`;
        await drawGuide(canvas, p);
        const r = await B.saveImage(guideName(p), canvas.jpeg);
        if (r.cancelled) break;
        last = r.path;
        saved++;
      }
      if (saved) savedToast(last);
    } catch (e) {
      toast(saved ? `${saved}장까지 저장하고 멈췄습니다.` : e.message || '이미지를 저장하지 못했습니다.');
    } finally {
      btn.disabled = false;
      btn.textContent = '저장하기';
      canvas.width = canvas.height = 0;
    }
  };
  $('guideShare').onclick = async () => {
    const { pages, page } = guide, canvas = document.createElement('canvas');
    try {
      await drawGuide(canvas, pages[page]);
      await B.copyImage(canvas.jpeg);
      toast(pages.length > 1 ? `이미지 ${pages.length}장 중 ${page + 1}번째를 클립보드에 복사했습니다.` : '이미지를 클립보드에 복사했습니다.');
    } catch (e) { toast('복사하지 못했습니다.'); }
    canvas.width = canvas.height = 0;
  };

  // ---- 북마크 이미지의 글자 고치기 ----
  // 미리보기의 제목, 폴더 이름, 트랙 이름을 누르면 그 자리에서 고친다. 고친 이름은 이 이미지에만 쓰고 북마크와 파일은 그대로 둔다.
  // 미리보기는 폭에 맞춰 줄어들므로 자리는 %, 글자 크기는 cqw(미리보기 폭의 %)로 잡는다. 폰에서는 너무 작아지므로 고칠 때는 15px보다 작게 하지 않는다.
  let nextEdit = null; // 글자를 고치다가 바로 누른 다른 글자. 다시 그린 뒤 이어서 연다.
  function placeGuideEdits(page) {
    const layer = $('guideEdits'), H = Math.max(GUIDE_W, page.height), cqw = px => px / GUIDE_W * 100 + 'cqw';
    layer.textContent = '';
    let y = GUIDE_P + Math.max(0, (H - page.height) / 2);
    for (const b of page.blocks) {
      for (const it of b.items) {
        if (!it.edit) continue;
        const spot = el('button', 'guideEdit');
        spot.dataset.key = it.edit.key;
        spot.title = `${it.edit.label} 고치기`;
        spot.setAttribute('aria-label', `${spot.title}: ${it.edit.text}`);
        const [, weight, size] = /^(\d+) (\d+)px/.exec(it.font);
        Object.assign(spot.style, { left: it.x / GUIDE_W * 100 + '%', top: (y + it.y) / H * 100 + '%', width: GUIDE_IW / GUIDE_W * 100 + '%', height: it.lines.length * it.lh / H * 100 + '%' });
        spot.onclick = () => editGuideText(spot, it.edit, { fontWeight: weight, fontSize: `max(15px, ${cqw(size)})`, lineHeight: String(it.lh / size) });
        layer.append(spot);
      }
      y += b.h;
    }
    const next = [...layer.children].find(x => x.dataset.key === nextEdit);
    nextEdit = null;
    if (next) next.click();
  }
  $('guideEdits').onmousedown = e => {
    const spot = e.target.closest('.guideEdit'), open = $('guideEdits').querySelector('.guideEditBox');
    if (!spot) return;
    e.preventDefault(); // 새로 여는 입력 칸에서 초점을 빼앗지 않게 한다.
    if (open) { nextEdit = spot.dataset.key; open.blur(); } else spot.click();
  };
  // 키보드가 올라와 미리보기가 낮아져도 고치는 칸이 보이게 한다.
  window.addEventListener('resize', () => { const box = $('guideEdits').querySelector('.guideEditBox'); if (box) box.scrollIntoView({ block: 'nearest' }); });
  function editGuideText(spot, edit, font) {
    const box = el('textarea', 'guideEditBox');
    let done = false;
    const finish = keep => {
      if (done) return;
      done = true;
      if (!guide) return;
      const text = box.value.replace(/\s+/g, ' ').trim();
      if (!keep || text === edit.text.trim()) { placeGuideEdits(guide.pages[guide.page]); return; }
      if (edit.key === 'title') $('guideTitle').value = guide.title = text;
      else if (text) guide.names.set(edit.key, text);
      else guide.names.delete(edit.key); // 비우면 원래 이름으로 돌아간다.
      buildGuide();
      redrawGuide();
    };
    box.value = edit.text;
    box.rows = 1;
    box.enterKeyHint = 'done';
    box.spellcheck = false;
    box.setAttribute('aria-label', edit.label);
    Object.assign(box.style, { left: spot.style.left, top: spot.style.top, width: spot.style.width, minHeight: spot.style.height }, font);
    box.onkeydown = e => {
      if (e.isComposing) return; // 한글을 조합하는 중의 Enter
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === 'Enter');
    };
    // 폰 키보드는 Enter를 keydown으로 알려 주지 않기도 해서 줄바꿈이 들어가려는 순간에도 끝낸다.
    box.onbeforeinput = e => { if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') { e.preventDefault(); finish(true); } };
    const grow = () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; };
    box.oninput = grow;
    box.onblur = () => finish(true);
    spot.replaceWith(box);
    grow();
    box.focus();
    box.select();
  }

  // ---- 북마크 백업과 들여오기 ----
  async function backupText() {
    const list = marks();
    await locateZips(list);
    return JSON.stringify({
      app: 'DIV AUDIO APP', type: 'bookmarks', version: 1, exportedAt: new Date().toISOString(),
      bookmarks: list.map(m => ({ ...m, label: m.label || groupLabel(m.folder) })),
    }, null, 2);
  }
  const backupName = () => `DAA_북마크백업_${stamp()}.json`;
  if (isIOS || B.web) $('btnBackupSave').textContent = '전체 백업 파일 저장 (파일 앱)';
  $('btnBackupSave').onclick = async () => {
    if (!marks().length) { toast('저장된 북마크가 없습니다.'); return; }
    try {
      const r = await B.saveText(backupName(), await backupText());
      if (!r.cancelled) savedToast(r.path);
    } catch (e) { toast('파일을 저장하지 못했습니다.'); }
  };
  const clean = v => (typeof v === 'string' ? v : '');
  function fromBackup(data) {
    if (!data || data.type !== 'bookmarks' || !Array.isArray(data.bookmarks)) throw new Error('format');
    return data.bookmarks
      .filter(m => m && clean(m.title) && Number.isFinite(m.position) && m.position >= 0)
      .map(m => ({ folder: clean(m.folder) || clean(m.label), label: clean(m.label), uri: clean(m.uri), title: m.title, position: m.position, memo: clean(m.memo), duration: Number.isFinite(m.duration) ? m.duration : 0 }));
  }
  // 내보낸 텍스트: [폴더] 제목 아래에 '파일명 / 분:초 / 메모', 또는 한 건짜리 '[분:초] 메모 파일명'
  function fromText(text, currentFolder) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const first = lines.find(l => l.trim());
    const single = first && first.trim().match(/^\[(\d+(?::\d+){1,2})\]$/);
    if (single) {
      const body = lines.map(l => l.trim()).filter(Boolean).slice(1);
      if (!body.length || !currentFolder) throw new Error('folder');
      return [{ folder: currentFolder, label: '', uri: '', title: body[body.length - 1], position: parseTime(single[1]), memo: body.slice(0, -1).join('\n') }];
    }
    const out = [];
    let group = null;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const header = line.match(/^\[(.+)\]$/);
      if (header) { group = header[1]; continue; }
      const m = line.match(/^(.+?) \/ (\d+(?::\d+){1,2})(?: \/ (.*))?$/);
      if (!m) throw new Error('format');
      const home = group || currentFolder;
      if (!home) throw new Error('folder');
      out.push({ folder: home, label: group || '', uri: '', title: m[1], position: parseTime(m[2]), memo: m[3] || '' });
    }
    return out;
  }
  function mergeMarks(incoming) {
    const all = marks();
    const key = m => [shortPath(m.label || m.folder), m.title, Math.round(m.position / 1000), (m.memo || '').trim()].join('\u0000');
    const seen = new Set(all.flatMap(m => [key(m), key({ ...m, label: '' })]));
    let added = 0;
    for (const m of incoming) {
      if (seen.has(key(m)) || seen.has(key({ ...m, label: '' }))) continue;
      seen.add(key(m));
      all.push({ ...m, id: Date.now() + '-' + Math.random().toString(36).slice(2, 9) });
      added++;
    }
    save('bookmarks', all);
    return added;
  }
  // 경로가 다른 곳에서 만든 북마크는 지금 목록에 보이지 않는다. 사용자가 허락하면 시간과 메모만 살려 곡에 다시 붙인다.
  // 흔한 파일 이름이 다른 폴더의 곡에 잘못 붙을 수 있어서 자동으로 붙이지 않고 묻는다.
  function attachMark(all, m, t) {
    const same = x => x !== m && x.uri === t.uri && Math.round(x.position / 1000) === Math.round(m.position / 1000) && (x.memo || '').trim() === (m.memo || '').trim();
    if (all.some(same)) { all.splice(all.indexOf(m), 1); return; }
    Object.assign(m, { folder: t.dir || folder.path, label: '', uri: t.uri, title: t.title, duration: t.duration });
  }
  // 폴더 이름을 바꾸면 경로가 달라져 북마크가 보이지 않는다. 원래 자리에서 곡이 사라졌고 이름과 길이가 같은 곡이 있으면 그 곡으로 옮긴다.
  // 원본이 남아 있으면 복사본이므로 옮기지 않는다.
  const LENGTH_SLACK_MS = 1500;
  async function adoptMarks() {
    const opened = folder;
    if (!opened) return;
    const places = new Map();
    // 폴더에 남아 있는 트랙 이름들. 확인할 수 없는 폴더면 null이고, 그 북마크는 옮기지 않는다.
    // 앨범에서 만든 북마크는 폴더가 파일 경로라서 스토어판에서는 연결한 폴더 아래에서 찾아야 한다(그대로 열면 없는 폴더로 보인다).
    const look = async path => {
      const plain = storeMode && path.startsWith('/');
      const r = plain ? await realDir(path) : await listDir(path, true).catch(() => null);
      if (r) return new Set((r.tracks || []).map(t => t.title));
      if (!plain) return new Set();
      const root = await listDir('', true).catch(() => null), rel = shortPath(path) + '/';
      return root && root.dirs.some(d => rel.startsWith(shortPath(d.path) + '/')) ? new Set() : null;
    };
    const titlesAt = path => {
      if (!places.has(path)) places.set(path, look(path));
      return places.get(path);
    };
    const sameLength = (m, t) => !m.duration || !t.duration || Math.abs(m.duration - t.duration) <= LENGTH_SLACK_MS;
    const moved = [];
    for (const m of marks()) {
      // 같은 곡이 여럿이면 나중에 넣은 쪽이 옮겨진 폴더다.
      const t = [...opened.tracks].reverse().find(x => x.title === m.title && sameLength(m, x) && !(x.uri === m.uri && belongsTo(m, opened)));
      const left = t ? await titlesAt(m.folder) : null;
      if (left && !left.has(m.title)) moved.push([m.id, t]);
    }
    if (!moved.length || folder !== opened) return;
    const all = marks();
    for (const [id, t] of moved) {
      const m = all.find(x => x.id === id);
      if (m) attachMark(all, m, t);
    }
    save('bookmarks', all);
    toast(`폴더가 바뀐 북마크 ${moved.length}개를 새 위치로 옮겼습니다.`);
    if (!$('sheet').hidden) renderSheet();
  }
  const fitsIn = (m, t) => !t.duration || m.position <= t.duration;
  function relinkMarks(incoming) {
    if (!folder) return { linked: 0, tooLong: 0 };
    const key = m => [m.title, Math.round(m.position / 1000), (m.memo || '').trim()].join('\u0000');
    const wanted = new Set(incoming.map(key)), all = marks();
    // 폴더 표시가 없는 파일은 지금 폴더 소속으로 들어오므로 곡까지 찾아야 찾은 것이다.
    const lost = all.filter(m => wanted.has(key(m)) && !(belongsTo(m, folder) && trackIndexOf(m) >= 0));
    const namesake = m => folder.tracks.find(t => t.title === m.title);
    const named = lost.filter(namesake), rest = lost.filter(m => !namesake(m));
    let linked = 0, tooLong = 0;
    const attachAll = (list, trackOf) => {
      for (const m of list) {
        const t = trackOf(m);
        if (fitsIn(m, t)) { attachMark(all, m, t); linked++; } else tooLong++;
      }
    };
    if (named.length && confirm(`경로가 달라 찾지 못한 북마크가 ${named.length}개 있습니다.\n파일 이름이 같은 트랙에 시간과 메모를 붙일까요?`)) attachAll(named, namesake);
    const now = track();
    if (rest.length && now && confirm(`파일 이름도 다른 북마크가 ${rest.length}개 있습니다.\n지금 트랙 '${now.title}'에 시간과 메모를 붙일까요?`)) attachAll(rest, () => now);
    save('bookmarks', all);
    return { linked, tooLong };
  }
  async function importMarks() {
    let picked;
    try { picked = await B.pickText(); } catch (e) { toast(e.message || '파일을 읽지 못했습니다.'); return; }
    if (picked.cancelled) return;
    const text = picked.text || '';
    try {
      const list = text.trim().startsWith('{') ? fromBackup(JSON.parse(text)) : fromText(text, track() && track().dir);
      if (!list.length) throw new Error('format');
      await locateZips(marks());
      const added = mergeMarks(list), skipped = list.length - added;
      const { linked, tooLong } = relinkMarks(list);
      toast(`북마크 ${added}개를 가져왔습니다.` + (skipped ? ` (중복 ${skipped}개 제외)` : '') + (linked ? ` ${linked}개는 트랙에 다시 연결했습니다.` : '') + (tooLong ? ` ${tooLong}개는 트랙 길이를 넘어서 연결하지 않았습니다.` : ''));
      if (!$('sheet').hidden) renderSheet();
    } catch (e) {
      toast(e.message === 'folder' ? '폴더 표시가 없는 파일입니다. 해당 폴더의 트랙을 재생한 뒤 들여와 주세요.' : '북마크 파일이 아닙니다.');
    }
  }
  $('btnImport').onclick = importMarks;
  $('btnImportSheet').onclick = importMarks;

  // ---- 전체 내보내기와 들여오기 ----
  // 앱 저장소(재생 기록, 북마크, 재생목록, 설정)와 네이티브 이어 듣기 기록(위치, 다 들음, 폴더별 마지막 트랙)을 파일 하나로.
  // 원스토어판에서 Play판으로, 또는 새 폰으로 옮길 때 쓴다.
  const FULL_SKIP = k => k.startsWith('__') || k === 'waves' || k === 'lastAuto' || k === 'nativeResume'; // 브라우저 미리보기·PWA의 이어 듣기는 exportResume이 따로 담는다.
  if (isIOS || B.web) $('btnFullExport').textContent = '전체 내보내기 (파일 앱)';
  $('btnFullExport').onclick = async () => {
    try {
      const r = await B.saveText(`DAA_전체백업_${stamp()}.json`, await fullText());
      if (!r.cancelled) savedToast(r.path);
    } catch (e) { toast('파일을 저장하지 못했습니다.'); }
  };
  async function fullText() {
    await pullListens();
    flushLog();
    const storage = {};
    for (const k of Object.keys(localStorage)) if (!FULL_SKIP(k)) storage[k] = localStorage.getItem(k);
    const resume = typeof B.exportResume === 'function' ? await B.exportResume() : null;
    return JSON.stringify({ app: 'DIV AUDIO APP', type: 'full', version: 1, exportedAt: new Date().toISOString(), storage, resume, pc: { playlist: playlist.tracks, playlists: savedLists } });
  }
  // ---- 자동 백업 ----
  // 앱을 열 때 정한 간격이 지났으면 전체 내보내기와 같은 파일을 조용히 저장한다. 처음에는 꺼져 있다(남의 눈에 띄는 Download 폴더에 묻지 않고 쓰지 않는다).
  const AUTO = { off: '끄기', day: '매일', week: '매주' }, AUTO_MS = { day: 864e5, week: 7 * 864e5 };
  let autoBusy = false, autoFile = '';
  function renderAuto() {
    $('autoBox').hidden = !B.autoBackup;
    if (!B.autoBackup) return;
    const now = prefs.autoBackup || 'off', last = load('lastAuto', null), box = $('autoChips');
    box.textContent = '';
    for (const [key, label] of Object.entries(AUTO)) {
      const b = el('button', 'chip' + (key === now ? ' on' : ''), label);
      b.onclick = () => { prefs.autoBackup = key; savePrefs(); renderAuto(); autoBackup(); };
      box.append(b);
    }
    const d = last && last.at ? new Date(last.at) : null;
    $('autoState').textContent = (last && last.fail ? '마지막 백업에 실패했습니다. 저장 공간이나 권한을 확인해 주세요. ' : '') + (d ? `마지막 백업: ${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '아직 백업한 적이 없습니다.');
  }
  async function autoBackup(force) {
    if (!B.autoBackup || autoBusy) return false;
    const every = AUTO_MS[prefs.autoBackup], last = load('lastAuto', {}) || {}, past = Date.now() - (last.at || 0);
    if (!force && (!every || (past >= 0 && past < every) || (last.fail && Math.abs(Date.now() - last.fail) < 36e5))) return false; // 실패하면 한 시간 뒤에 다시
    autoBusy = true;
    try {
      autoFile = await B.autoBackup(`DAA_자동백업_${stamp()}.json`, 'DAA_자동백업_', await fullText(), 5);
      save('lastAuto', { at: Date.now() });
      return true;
    } catch (e) {
      save('lastAuto', { ...last, fail: Date.now() });
      return false;
    } finally { autoBusy = false; renderAuto(); }
  }
  $('autoNow').onclick = async () => { if (await autoBackup(true)) savedToast(autoFile); else toast('백업하지 못했습니다.'); };
  // 북마크가 쌓였는데 백업을 모르고 있으면 한 번만 권한다.
  function suggestBackup() {
    if (!B.autoBackup || prefs.autoBackup || prefs.backupAsked || marks().length < 10) return;
    prefs.backupAsked = true; savePrefs();
    toast('북마크를 매주 자동으로 백업할까요?', '켜기', async () => { prefs.autoBackup = 'week'; savePrefs(); toast(await autoBackup() ? '자동 백업을 켰습니다. 설정에서 바꿀 수 있습니다.' : '백업하지 못했습니다. 설정에서 다시 해 주세요.'); });
  }
  // 같은 날 같은 트랙은 더 오래 들은 쪽을 남긴다. 같은 파일을 두 번 들여와도 시간이 두 배가 되지 않는다.
  function mergeMonth(cur, inc) {
    for (const [dd, day] of Object.entries(inc || {})) {
      const to = cur[dd] || (cur[dd] = {});
      for (const [uri, e] of Object.entries(day || {})) {
        const have = to[uri];
        if (!have || (Number(e.s) || 0) > (Number(have.s) || 0)) to[uri] = { ...e, n: Math.max(Number(e.n) || 0, have ? Number(have.n) || 0 : 0) };
      }
    }
    return cur;
  }
  $('btnFullImport').onclick = async () => {
    let picked;
    try { picked = await B.pickText(); } catch (e) { toast(e.message || '파일을 읽지 못했습니다.'); return; }
    if (picked.cancelled) return;
    let data;
    try { data = JSON.parse(picked.text || ''); } catch (e) { data = null; }
    if (!data || data.type !== 'full' || !data.storage || typeof data.storage !== 'object') {
      toast(data && data.type === 'bookmarks' ? '북마크 백업 파일입니다. 북마크 백업의 \'백업 파일 들여오기\'를 써 주세요.' : '전체 내보내기 파일이 아닙니다.');
      return;
    }
    const keys = Object.keys(data.storage), days = keys.filter(k => k.startsWith('hist:')).length;
    if (!confirm(`전체 내보내기 파일을 들여올까요?\n(${(data.exportedAt || '').slice(0, 10)} 저장)\n\n북마크는 지금 것에 합치고, 설정과 재생목록은 파일 것으로 바뀝니다.`)) return;
    try {
      await pullListens();
      flushLog();
      clearTimeout(logTimer); logTimer = 0; logDirty.clear();
      let marksAdded = 0;
      for (const k of keys) {
        const v = data.storage[k];
        if (typeof v !== 'string' || FULL_SKIP(k)) continue;
        if (k.startsWith('hist:')) {
          const merged = mergeMonth(load(k, {}), JSON.parse(v));
          localStorage.setItem(k, JSON.stringify(merged));
          delete logMonths[k.slice(5)]; // 화면이 들고 있던 달 기록은 다시 읽는다.
        } else if (k === 'bookmarks') {
          marksAdded = mergeMarks(fromBackup({ type: 'bookmarks', bookmarks: JSON.parse(v) }));
        } else {
          localStorage.setItem(k, v);
        }
      }
      let resumed = 0;
      if (data.pc && Array.isArray(data.pc.playlist) && Array.isArray(data.pc.playlists)) {
        await B.savePlaylists(data.pc.playlists);
        await B.savePlaylist(data.pc.playlist);
      }
      if (data.resume && typeof B.importResume === 'function') resumed = ((await B.importResume(data.resume)) || {}).added || 0;
      alert(`들여왔습니다.\n북마크 ${marksAdded}개, 이어 듣기 위치 ${resumed}개\n\n앱을 다시 불러옵니다.`);
      location.reload();
    } catch (e) {
      toast('들여오지 못했습니다. 저장 공간이 부족하거나 파일이 손상되었습니다.');
    }
  };

  // ---- 취침 예약 ----
  const SLEEP_CHOICES = [10, 15, 30, 45, 60, 90];
  function sleepText() {
    if (sleepEnd) return '트랙 끝';
    const left = sleepUntil - Date.now();
    return left > 0 ? fmt(left + 999) : '';
  }
  function renderSleepLabel() {
    const text = sleepText();
    $('sleepLabel').textContent = text || '취침';
    $('btnSleep').classList.toggle('on', !!text);
    if ($('sleepMenu').hidden) return;
    $('sleepStatus').textContent = sleepEnd ? '이 트랙이 끝나면 멈춥니다.' : text ? `${text} 뒤에 멈춥니다.` : '설정된 예약이 없습니다.';
  }
  setInterval(renderSleepLabel, 1000);
  function setSleep(minutes, endOfTrack) {
    B.setSleep(minutes * 60000, !!endOfTrack);
    $('sleepMenu').hidden = true;
    toast(endOfTrack ? '이 트랙이 끝나면 멈춥니다.' : minutes ? `${minutes}분 뒤에 멈춥니다.` : '취침 예약을 껐습니다.');
  }
  function openSleep() {
    const box = $('sleepChoices'); box.textContent = '';
    for (const min of SLEEP_CHOICES) {
      const b = el('button', 'chip', min + '분');
      b.onclick = () => setSleep(min);
      box.append(b);
    }
    const end = el('button', 'chip', '이 트랙 끝까지');
    end.onclick = () => setSleep(0, true);
    const custom = el('input', 'chip');
    custom.type = 'number'; custom.inputMode = 'numeric'; custom.placeholder = '직접(분)';
    custom.setAttribute('aria-label', '직접 입력(분)');
    custom.onchange = () => {
      const n = Math.round(Number(custom.value));
      if (n >= 1 && n <= 600) setSleep(n); else toast('1분에서 600분 사이로 입력해 주세요.');
    };
    const off = el('button', 'chip', '끄기');
    off.onclick = () => setSleep(0);
    box.append(end, custom, off);
    $('sleepMenu').hidden = false;
    renderSleepLabel();
  }
  $('btnSleep').onclick = openSleep;
  $('btnInfo').onclick = () => { if (track()) openInfo(track()); };

  function openSheet(mode) {
    if (mode !== sheetMode) { markQuery = $('markSearch').value = ''; markPick = null; }
    sheetMode = mode; renderSheet(); show('sheet');
    const ul = $('sheetList'), li = isMarkSheet() && ul.querySelector('li.on');
    ul.scrollTop = 0;
    // 북마크 리스트는 마지막에 골라 들은 북마크가 맨 위에 오게 연다.
    if (li) ul.scrollTop = li.getBoundingClientRect().top - ul.getBoundingClientRect().top;
    sheetBar();
  }
  // ---- 북마크 리스트 ----
  const isMarkSheet = () => sheetMode === 'marks' || sheetMode === 'collMarks';
  // 거르기: 목록 전체 / 지금 재생 중인 트랙. 지금 트랙이 이 목록에 없으면 단추 없이 전체를 보여 준다.
  function drawMarks(g, none) {
    const ul = $('sheetList'), all = folderMarks(g), t = track(), whole = marks(), q = markQuery.trim();
    const canFilter = all.length > 0 && !!t && g.tracks.some(x => x.uri === t.uri);
    const mine = canFilter ? all.filter(m => sameTrack(t, m)) : [];
    // 메모를 검색하거나 '모든 작품'을 고르면 다른 폴더의 북마크까지 작품별로 묶어 보여 준다.
    const every = !!q || prefs.markFilter === 'every';
    const only = !every && canFilter && prefs.markFilter === 'track';
    const box = $('markFilter');
    box.hidden = !!q || !whole.length;
    box.textContent = '';
    for (const [key, label] of [['all', `재생목록 ${all.length}`], ...(canFilter ? [['track', `지금 트랙 ${mine.length}`]] : []), ['every', `모든 작품 ${whole.length}`]]) {
      const b = el('button', 'chip' + (key === (every ? 'every' : only ? 'track' : 'all') ? ' on' : ''), label);
      b.onclick = () => { prefs.markFilter = key; savePrefs(); openSheet(sheetMode); };
      box.append(b);
    }
    let groups = [{ items: only ? mine : all }];
    if (every) {
      const hit = q ? L.matcher(q) : null;
      groups = exportGroups(q ? whole.filter(m => hit(m.memo) || hit(m.title) || hit(groupLabel(m.folder))) : whole);
      // ZIP은 이름을 물어봐야 안다. 처음 한 번 읽고 다시 그린다.
      if (whole.some(m => m.folder.startsWith('zip:') && !zipInfo.has(m.folder) && !zipAsked.has(m.folder))) {
        for (const m of whole) zipAsked.add(m.folder);
        locateZips(whole).then(() => { if (!$('sheet').hidden && isMarkSheet()) renderSheet(); });
      }
    }
    const list = markShown = groups.flatMap(x => x.items);
    $('markTools').hidden = !whole.length;
    $('btnExport').hidden = !all.length || every || !!markPick;
    $('btnImportSheet').hidden = $('btnImportSheet').hidden || every || !!markPick;
    if (every) $('sheetPath').textContent = q ? `'${q}' 검색 결과 ${list.length}개` : '모든 작품의 북마크';
    $('sheetEmpty').textContent = q ? '메모나 트랙 이름에서 찾지 못했습니다.' : only ? '지금 트랙에 저장된 북마크가 없습니다.' : none;
    $('sheetEmpty').hidden = list.length > 0;
    ul.classList.toggle('picking', !!markPick);
    const last = load('lastMark', null);
    let left = markMax;
    for (const x of groups) {
      if (left <= 0) break;
      if (every) ul.append(el('li', 'secTitle pickable', `${lastSeg(x.label)} ${x.items.length}`));
      for (const m of x.items.slice(0, left)) {
        const li = row({ tile: { text: fmt(m.position), cls: 'time' }, name: m.title, memo: m.memo, onTap: () => (markPick ? toggleMarkPick(m, li) : jumpTo(m)) });
        li.classList.toggle('on', !markPick && m.id === last);
        li.dataset.mark = m.id;
        if (markPick) {
          const c = el('span', 'pickMark');
          c.innerHTML = ICONS.check;
          li.append(c);
          li.classList.add('pickable');
          li.classList.toggle('picked', markPick.has(m.id));
        } else {
          onLongPress(li, () => startMarkPick(m));
          li.append(action('more', '북마크 메뉴', () => openMarkMenu(m)));
          swipeToDelete(li, m);
        }
        ul.append(li);
      }
      left -= x.items.length;
    }
    if (list.length > markMax) {
      const li = row({ tile: 'more', name: `북마크 ${list.length - markMax}개 더 보기`, onTap: () => { markMax += 400; const keep = ul.scrollTop; renderSheet(); ul.scrollTop = keep; } });
      li.classList.add('pickable');
      ul.append(li);
    }
    renderMarkPickBar();
  }
  let markQuery = '', markShown = [], markMax = 400; // 북마크가 아주 많아도 화면이 느려지지 않게 400개씩 그린다.
  const zipAsked = new Set();
  let searchTimer = 0;
  $('markSearch').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if ($('sheet').hidden || !isMarkSheet()) return;
      markQuery = $('markSearch').value; markMax = 400;
      renderSheet();
      $('sheetList').scrollTop = 0;
    }, 150);
  };
  $('markSearch').onkeydown = e => { if (e.key === 'Enter') $('markSearch').blur(); };

  // ---- 북마크 여러 개 골라 이미지로 ----
  // 꾹 누르거나 '선택'을 누르면 시작한다. 검색어나 거르기를 바꿔도 고른 것은 남아서 여러 작품에서 모을 수 있다.
  let markPick = null; // 고른 북마크 id: Set
  function redrawMarks() { const keep = $('sheetList').scrollTop; renderSheet(); $('sheetList').scrollTop = keep; }
  function startMarkPick(m) { markPick = new Set(m ? [m.id] : []); redrawMarks(); }
  function stopMarkPick() { markPick = null; redrawMarks(); }
  function toggleMarkPick(m, li) {
    if (markPick.has(m.id)) markPick.delete(m.id); else markPick.add(m.id);
    li.classList.toggle('picked', markPick.has(m.id));
    renderMarkPickBar();
  }
  const pickedAll = () => markShown.length > 0 && markShown.every(m => markPick.has(m.id));
  function renderMarkPickBar() {
    const on = !!markPick && isMarkSheet();
    $('markPickBar').hidden = !on;
    $('markPickOn').hidden = on;
    if (!on) return;
    $('markPickCount').textContent = markPick.size ? `${markPick.size}개 선택` : '북마크를 누르세요';
    $('markPickGo').disabled = !markPick.size;
    $('markPickAll').textContent = pickedAll() ? '선택 해제' : '모두 선택';
  }
  $('markPickOn').onclick = () => startMarkPick();
  $('markPickCancel').onclick = stopMarkPick;
  $('markPickAll').onclick = () => {
    const off = pickedAll();
    for (const m of markShown) if (off) markPick.delete(m.id); else markPick.add(m.id);
    redrawMarks();
  };
  $('markPickGo').onclick = async () => {
    const list = marks().filter(m => markPick.has(m.id));
    if (!list.length) return;
    if (list.length === 1) { openExcerpt(list[0]); return; } // 하나면 글자가 큰 한 장짜리로
    await locateZips(list);
    exporting = { scope: 'picked', list };
    openGuide();
  };
  // 목록을 다시 그린 뒤 오른쪽 스크롤바 길이를 맞춘다. 화면에 붙은 뒤에 재야 해서 한 박자 늦춘다.
  function renderSheet() {
    drawSheet();
    requestAnimationFrame(() => sheetBar());
  }
  function drawSheet() {
    const ul = $('sheetList'); ul.textContent = '';
    if ($('sheetProg')) $('sheetProg').hidden = true;
    $('btnExport').hidden = $('btnImportSheet').hidden = true;
    $('markFilter').hidden = $('markTools').hidden = $('markPickBar').hidden = true;
    ul.classList.remove('picking');
    $('sheetTitle').textContent = '북마크 리스트';
    $('sheetPath').textContent = '';
    $('btnImportSheet').hidden = false;
    drawMarks(folder, '저장된 북마크가 없습니다.');
  }
  // 재생목록의 북마크는 그 재생목록을 열어 해당 트랙의 위치부터 재생한다.
  function jumpTo(m) {
    const g = marksScope();
    if (!g || !belongsTo(m, g)) { jumpAny(m); return; } // 다른 작품의 북마크
    const i = trackIndexOf(m, g);
    if (i < 0) { alert('파일을 찾을 수 없습니다.'); return; }
    jumpIn(g, i, m);
  }
  async function jumpIn(g, i, m) {
    save('lastMark', m.id);
    for (const li of $('sheetList').querySelectorAll('li[data-mark]')) li.classList.toggle('on', li.dataset.mark === m.id); // 넓은 창에서는 목록이 그대로 보인다
    if (folder && folder.path === g.path) { const go = B.skipTo(i, m.position); B.play(); show('player'); await go; }
    else await openFolder(g, i, m.position, true);
  }
  async function jumpAny(m) {
    const at = () => playlist.tracks.findIndex(t => sameTrack(t, m));
    let i = at();
    if (i < 0) {
      const file = await B.trackPath(m.uri).catch(() => null);
      if (file) { await addPaths([file]); i = at(); }
    }
    if (i < 0) { toast('파일을 찾을 수 없습니다. 이 북마크의 트랙을 재생목록에 넣은 뒤 다시 눌러 주세요.'); return; }
    jumpIn(playlist, i, m);
  }

  $('timeDur').onclick = () => { prefs.showLeft = !prefs.showLeft; savePrefs(); renderProgress(); };
  $('folderTime').onclick = () => { prefs.showFolderLeft = !prefs.showFolderLeft; savePrefs(); renderProgress(); };
  $('btnCollMarks').onclick = () => { if (sheetColl && sheetColl.playlist) openSheet('collMarks'); };
  // 재생목록 메뉴(이름 바꾸기, 순서 변경, 삭제)는 목록의 … 버튼과 재생목록 안의 위쪽 바에 있다.
  $('btnCollMenu').innerHTML = ICONS.more;


  // ---- 오른쪽 스크롤바 ----
  // 목록이 길면 오른쪽 끝에 막대를 띄운다. 스크롤하는 동안 보이고, 잡고 끌면 그 위치로 바로 간다.
  function fastScroll(list, bar) {
    const thumb = bar.firstElementChild;
    let hideTimer = 0, grab = 0, held = null;
    const update = () => {
      const max = list.scrollHeight - list.clientHeight;
      bar.hidden = !list.clientHeight || max < list.clientHeight * 0.5;
      if (bar.hidden) return;
      const h = bar.clientHeight, th = Math.max(36, h * list.clientHeight / list.scrollHeight);
      thumb.style.height = th + 'px';
      thumb.style.top = (max ? list.scrollTop / max : 0) * (h - th) + 'px';
    };
    const flash = () => {
      update();
      bar.classList.add('show');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => bar.classList.remove('show'), 1500);
    };
    list.addEventListener('scroll', flash, { passive: true });
    const seek = e => {
      const r = bar.getBoundingClientRect(), th = thumb.offsetHeight;
      const ratio = Math.min(1, Math.max(0, (e.clientY - r.top - grab) / Math.max(1, r.height - th)));
      list.scrollTop = ratio * (list.scrollHeight - list.clientHeight);
    };
    bar.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      e.preventDefault(); e.stopPropagation();
      const t = thumb.getBoundingClientRect();
      grab = e.clientY >= t.top && e.clientY <= t.bottom ? e.clientY - t.top : t.height / 2;
      held = e.pointerId;
      try { bar.setPointerCapture(e.pointerId); } catch { /* 이미 끝난 터치 */ }
      bar.classList.add('drag');
      seek(e);
    });
    bar.addEventListener('pointermove', e => { if (e.pointerId === held) seek(e); });
    const end = e => { if (e.pointerId !== held) return; held = null; bar.classList.remove('drag'); flash(); };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    new ResizeObserver(update).observe(list);
    return update;
  }
  const sheetBar = fastScroll($('sheetList'), $('sheetScroll'));
  const pickScrollBar = fastScroll($('pickList'), $('pickScroll'));

  // ---- 북마크 입력 ----
  // 정확한 시각은 markMs에 ms로 들고 있고, 칸에는 0.1초까지 보여 준다. 칸을 직접 고치면 고친 값을 쓴다.
  let markMs = 0;
  const markLimit = () => (editing ? editing.duration : track() && track().duration) || Infinity;
  function setMarkMs(ms) {
    markMs = Math.round(Math.max(0, Math.min(markLimit(), ms)));
    $('markTime').value = fmtFine(markMs);
    $('markError').hidden = true;
  }
  const markValue = () => ($('markTime').value === fmtFine(markMs) ? markMs : parseTime($('markTime').value));
  for (const b of $('markSteps').querySelectorAll('[data-step]')) b.onclick = () => {
    setMarkMs((markValue() ?? markMs) + Number(b.dataset.step));
  };
  // 찍을 자리부터 바로 들어 본다.
  $('markListen').onclick = () => {
    const ms = markValue();
    if (ms === null || ms > markLimit()) { $('markError').hidden = false; return; }
    position = ms; positionAt = performance.now(); B.seekTo(ms); B.play();
  };
  function openDialog(m) {
    const now = livePosition();
    editing = m || null;
    const t = track();
    $('dialogTitle').textContent = m ? '북마크 수정' : '북마크 추가';
    $('dialogFile').textContent = m ? m.title : t.title;
    setMarkMs(m ? m.position : now);
    $('markListen').hidden = !!m && (!folder || trackIndexOf(m) !== index); // 다른 트랙의 북마크는 지금 듣는 것을 끊지 않는다
    $('markMemo').value = m ? m.memo : '';
    clearSpell();
    $('markError').hidden = true;
    $('dialog').hidden = false;
  }
  $('markTime').oninput = () => { $('markError').hidden = true; };
  // ---- 메모 띄어쓰기 고치기 ----
  // 누르면 설명이나 목록 없이 바로 고친다. spell.js가 기기 안에서 하고 메모를 밖으로 보내지 않는다. 되돌리기로 원래 글을 살린다.
  let memoBefore = null;
  function clearSpell(note) { $('spellNote').textContent = typeof note === 'string' ? note : ''; $('spellUndo').hidden = true; }
  $('markSpell').onclick = async () => {
    const memo = $('markMemo').value;
    if (!memo.trim()) { clearSpell('메모를 먼저 입력해 주세요.'); return; }
    clearSpell('고치는 중…');
    $('markSpell').disabled = true;
    const r = await Spell.space(memo).finally(() => { $('markSpell').disabled = false; });
    if ($('dialog').hidden || $('markMemo').value !== memo) return; // 그사이 창을 닫았거나 글을 고쳤으면 덮어쓰지 않는다
    if (r.text === memo) { clearSpell('고칠 곳을 찾지 못했습니다.'); return; }
    memoBefore = memo;
    $('markMemo').value = r.text;
    clearSpell(`${r.count}곳 고침`);
    $('spellUndo').hidden = false;
  };
  $('spellUndo').onclick = () => { $('markMemo').value = memoBefore; clearSpell('되돌렸습니다.'); };
  $('markMemo').oninput = clearSpell;
  $('markCancel').onclick = () => { $('dialog').hidden = true; };
  $('markForm').onsubmit = e => {
    e.preventDefault();
    const ref = editing ? (g => g && g.tracks[trackIndexOf(editing, g)])(marksScope()) : track();
    const ms = markValue();
    if (ms === null || (ref && ms > ref.duration)) { $('markError').hidden = false; return; }
    const all = marks(), memo = $('markMemo').value.trim();
    if (editing) {
      const m = all.find(x => x.id === editing.id);
      if (m) { m.position = ms; m.memo = memo; }
    } else {
      all.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), folder: ref.dir || folder.path, uri: ref.uri, title: ref.title, position: ms, memo, duration: ref.duration });
    }
    save('bookmarks', all);
    $('dialog').hidden = true;
    if (!editing) suggestBackup();
    if (!$('sheet').hidden) renderSheet();
    renderDial();
  };

  // ---- 설정 ----
  const SKIP_CHOICES = [5, 10, 15, 20, 30, 60];
  const EQ_PRESETS = {
    '기본': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    '음성·강의': [-6, -4, -2, 0, 2, 4, 4, 2, 0, -2],
    '저음 강화': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    '고음 강화': [0, 0, 0, 0, 0, 1, 3, 4, 5, 6],
    '보컬': [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
    '록': [4, 3, 2, 0, -1, 0, 2, 3, 4, 4],
    '팝': [-1, 0, 2, 3, 3, 1, 0, 0, 1, 2],
    '재즈': [3, 2, 0, 1, -1, -1, 0, 1, 2, 3],
    '클래식': [3, 2, 1, 0, 0, 0, -1, 0, 2, 3],
  };
  const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
  const EQ_RANGE = 12;
  const prefs = { gestures: true, skipBack: 10, skipFwd: 10, eqOn: false, eqPreset: '기본', eqGains: EQ_PRESETS['기본'].slice(), ...load('prefs', {}) };
  let settingsFrom = 'folders';

  function savePrefs() { save('prefs', prefs); }
  function applySkipLabels() {
    $('btnBack10').querySelector('b').textContent = prefs.skipBack;
    $('btnFwd10').querySelector('b').textContent = prefs.skipFwd;
    $('btnBack10').setAttribute('aria-label', prefs.skipBack + '초 뒤로');
    $('btnFwd10').setAttribute('aria-label', prefs.skipFwd + '초 앞으로');
  }
  function renderSkip(key, chipsId, valueId) {
    const box = $(chipsId), value = prefs[key];
    box.textContent = '';
    $(valueId).textContent = value + '초';
    for (const s of SKIP_CHOICES) {
      const b = el('button', 'chip' + (s === value ? ' on' : ''), s);
      b.onclick = () => setSkip(key, s, chipsId, valueId);
      box.append(b);
    }
    const custom = el('input', 'chip' + (SKIP_CHOICES.includes(value) ? '' : ' on'));
    custom.type = 'number'; custom.inputMode = 'numeric'; custom.min = 1; custom.max = 600;
    custom.placeholder = '직접';
    custom.setAttribute('aria-label', '직접 입력(초)');
    if (!SKIP_CHOICES.includes(value)) custom.value = value;
    custom.onchange = () => {
      const n = Math.round(Number(custom.value));
      if (n >= 1 && n <= 600) setSkip(key, n, chipsId, valueId);
      else { toast('1초에서 600초 사이로 입력해 주세요.'); renderSkip(key, chipsId, valueId); }
    };
    box.append(custom);
  }
  function setSkip(key, value, chipsId, valueId) {
    prefs[key] = value;
    savePrefs(); applySkipLabels(); renderSkip(key, chipsId, valueId); syncWidget();
  }
  // 홈 화면 위젯이 앱과 같은 테마 색과 건너뛰기 초를 쓰게 한다.
  function syncWidget() {
    if (B.widgetPrefs) B.widgetPrefs({ theme: prefs.theme, back: prefs.skipBack, fwd: prefs.skipFwd }).catch(() => {});
  }
  // 홈 화면에 놓을 위젯을 디자인별로 고른다(Android). LP는 레코드만, 다이얼은 다이얼만 나온다.
  const WIDGETS = [['lp', 'LP'], ['glow', '스노우볼'], ['dial', '다이얼'], ['small', '기본 1x1'], ['square', '기본 2x2'], ['wide', '기본 4x1'], ['large', '기본 4x2']];
  if (B.pinWidget) {
    $('widgetSec').hidden = $('widgetPanel').hidden = false;
    for (const [kind, name] of WIDGETS) {
      const b = el('button', 'chip', name);
      b.onclick = () => B.pinWidget(kind).catch(() => false).then(ok => { if (!ok) toast('홈 화면을 길게 눌러 위젯 목록에서 추가해 주세요.'); });
      $('widgetChips').append(b);
    }
  }
  // 위젯에서 누른 북마크를 가져와 합치고, 위젯의 재생 버튼으로 열렸으면 재생한다.
  async function takeWidget() {
    if (!B.takeWidget) return;
    const r = await B.takeWidget().catch(() => null);
    if (!r) return;
    const list = r.marks || [];
    if (list.length) {
      const all = marks();
      for (const w of list) {
        const t = folder && folder.tracks.find(x => x.uri === w.uri);
        all.push({
          id: w.at + '-' + Math.random().toString(36).slice(2, 7),
          folder: (t && t.dir) || w.folder || (folder && folder.path) || '',
          uri: w.uri, title: (t && t.title) || w.title, position: w.position, memo: '',
          duration: (t && t.duration) || w.duration || 0,
        });
      }
      save('bookmarks', all);
      toast(`위젯·알림창에서 추가한 북마크 ${list.length}개를 저장했습니다.`);
      if (!$('sheet').hidden) renderSheet();
    }
    if (r.play && folder && !playing) B.play();
    // 알림·퀵패널의 미디어 카드로 열었으면 재생 화면으로 간다.
    if (r.player && folder) {
      for (const id of ['guideMenu', 'excerptMenu', 'recapMenu', 'markMenu', 'sleepMenu', 'exportMenu', 'info', 'licenses', 'itemMenu', 'tagEditor', 'speedMenu', 'coverMenu']) if (!$(id).hidden) closeBottom(id);
      $('dialog').hidden = $('nameDialog').hidden = true;
      show('player');
    }
  }

  function applyEq() {
    B.setEq(prefs.eqOn, prefs.eqGains).catch(() => {});
    $('eqToggle').classList.toggle('on', prefs.eqOn);
    $('eqToggle').setAttribute('aria-checked', prefs.eqOn);
    $('eqPanel').classList.toggle('off', !prefs.eqOn);
    savePrefs();
  }
  function renderEqPresets() {
    const box = $('eqPresets'); box.textContent = '';
    for (const name of [...Object.keys(EQ_PRESETS), ...(prefs.eqPreset === '사용자' ? ['사용자'] : [])]) {
      const b = el('button', 'chip' + (name === prefs.eqPreset ? ' on' : ''), name);
      b.onclick = () => {
        if (name === '사용자' || !prefs.eqOn) return;
        prefs.eqPreset = name; prefs.eqGains = EQ_PRESETS[name].slice();
        renderEq();
      };
      box.append(b);
    }
  }
  function drawBand(i) {
    const band = $('eqBands').children[i], g = prefs.eqGains[i];
    const top = (EQ_RANGE - g) / (EQ_RANGE * 2) * 100;
    band.querySelector('.db').textContent = g > 0 ? '+' + g : g;
    band.querySelector('.knob').style.top = top + '%';
    const fill = band.querySelector('.fill');
    fill.style.top = Math.min(top, 50) + '%';
    fill.style.height = Math.abs(top - 50) + '%';
  }
  function renderEq() {
    const box = $('eqBands');
    if (!box.children.length) {
      EQ_LABELS.forEach((label, i) => {
        const band = el('div', 'band');
        band.append(el('div', 'db'));
        const track = el('div', 'track');
        track.append(el('div', 'fill'), el('div', 'knob'));
        band.append(track, el('div', 'hz', label));
        const move = e => {
          const r = track.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
          const g = Math.round(EQ_RANGE - ratio * EQ_RANGE * 2);
          if (g === prefs.eqGains[i]) return;
          prefs.eqGains[i] = g;
          if (prefs.eqPreset !== '사용자') { prefs.eqPreset = '사용자'; renderEqPresets(); }
          drawBand(i);
          applyEq();
        };
        // 꺼져 있으면 막대를 건드려도 아무 일도 하지 않는다. (스위치로 켠 뒤에 조절)
        band.onpointerdown = e => { if (!prefs.eqOn) return; band.setPointerCapture(e.pointerId); move(e); };
        band.onpointermove = e => { if (band.hasPointerCapture(e.pointerId)) move(e); };
        box.append(band);
      });
    }
    EQ_LABELS.forEach((_, i) => drawBand(i));
    renderEqPresets();
    applyEq();
  }
  function openSettings() {
    if (!$('settings').hidden) return; // 넓은 창에서는 설정이 열린 채로 톱니바퀴를 또 누를 수 있다.
    settingsFrom = isWide() ? leftScreen : $('player').hidden ? 'folders' : 'player';
    renderSkip('skipBack', 'skipBackChips', 'skipBackValue');
    renderSkip('skipFwd', 'skipFwdChips', 'skipFwdValue');
    renderEq();
    renderAuto();
    $('gestureToggle').classList.toggle('on', prefs.gestures);
    show('settings');
  }
  function closeSettings() { document.activeElement && document.activeElement.blur(); show(settingsFrom); }
  $('btnSettings').onclick = openSettings;
  $('btnLicenses').onclick = () => { $('licensesText').textContent = window.LICENSES; $('licenses').hidden = false; };
  $('btnSettings2').onclick = openSettings;
  $('btnSettingsClose').onclick = closeSettings;
  $('eqToggle').onclick = () => { prefs.eqOn = !prefs.eqOn; applyEq(); };
  $('gestureToggle').onclick = () => {
    prefs.gestures = !prefs.gestures;
    savePrefs();
    $('gestureToggle').classList.toggle('on', prefs.gestures);
  };
  $('eqReset').onclick = () => { if (!prefs.eqOn) return; prefs.eqPreset = '기본'; prefs.eqGains = EQ_PRESETS['기본'].slice(); renderEq(); };
  applySkipLabels();
  applyEq();

  // ---- 색상 테마 ----
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const THEMES = {
    white: { name: '화이트', bg: '#ffffff' }, black: { name: '블랙', bg: '#000000', dark: true },
    pink: { name: '핑크', bg: '#FFD6E7' }, blue: { name: '연블루', bg: '#eaf3fc' },
  };
  // 잠깐 있던 'CD' 색상 테마는 형태 설정으로 옮겼다.
  if (prefs.theme === 'cd') { prefs.theme = 'blue'; prefs.artShape = 'lp'; }
  if (prefs.artShape === 'cd') prefs.artShape = 'lp'; // CD 형태는 없앴다
  // ---- 디자인 테마: 기본(네모) / LP(턴테이블) / 다이얼 / 회전목마. 색상 테마와 따로 고른다. LP는 재생 중에만 돈다. ----
  const ART_SHAPES = [['square', '기본'], ['lp', 'LP'], ['dial', '다이얼'], ['carousel', '회전목마']];
  // 이북리더기 화면: 전자잉크 기기에서만 설정이 보이고, 끄지 않으면 켜져 있다. 일반 폰에서는 백업을 들여와도 켜지지 않는다(기기는 네이티브가 제조사를, 새 WebView는 화면이 느린지를 알려 준다).
  let einkDevice = false;
  const einkOn = () => einkDevice && prefs.eink !== false;
  const still = () => reduceMotion.matches || einkOn();
  // 지금 실제로 보여 줄 디자인 테마. 고른 값(prefs.artShape)은 그대로 둔다.
  const shapeNow = () => (einkOn() || (prefs.artShape === 'carousel' && window.__noCarousel) ? 'square' : prefs.artShape);
  function renderEink() {
    document.documentElement.classList.toggle('eink', einkOn());
    $('einkToggle').classList.toggle('on', einkOn());
    $('einkBox').hidden = !einkDevice;
    $('themeBox').hidden = einkOn();
    setArtShape(prefs.artShape);
    setTheme(prefs.theme);
    moveDirs(playing);
    renderCarousel();
  }
  $('einkToggle').onclick = () => { prefs.eink = !einkOn(); savePrefs(); renderEink(); };
  function setArtShape(wanted) {
    const key = ART_SHAPES.some(s => s[0] === wanted) ? wanted : 'square';
    prefs.artShape = key;
    savePrefs();
    document.documentElement.dataset.art = shapeNow();
    for (const b of $('artShapeChips').children) b.classList.toggle('on', b.dataset.shape === key);
    renderDial();
  }
  const dialTall = matchMedia('(min-height: 561px)');
  const dialOn = () => shapeNow() === 'dial' && dialTall.matches && playerShown();
  // 회전목마: 앨범아트가 담긴 스노우볼 둘레를 말이 돈다(carousel.js). 이 테마를 처음 켤 때 준비하고, 재생 화면이 보일 때만 움직인다.
  const carouselTall = matchMedia('(min-height: 641px)');
  let carousel = null;
  function renderCarousel() {
    const on = shapeNow() === 'carousel' && carouselTall.matches && playerShown() && !document.hidden;
    if (!carousel && on) carousel = Carousel.create($('carousel')) || { update() {}, redraw() {}, drag() {} };
    if (carousel) carousel.update({ on, playing: playing && !still(), theme: prefs.theme, art: $('art').hidden ? '' : $('art').src, hide: prefs.hideArt });
  }
  document.addEventListener('visibilitychange', renderCarousel);
  new MutationObserver(renderCarousel).observe($('player'), { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(() => { renderCarousel(); renderDial(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(renderCarousel).observe($('art'), { attributes: true, attributeFilter: ['src', 'hidden'] });
  new ResizeObserver(() => { renderCarousel(); if (carousel) carousel.redraw(); }).observe($('carousel'));
  // 파형은 네이티브가 트랙의 여러 지점에서 소리 크기를 재어 준다. ZIP 트랙과 iOS·웹은 없어서 고른 눈금으로 나온다.
  function dialWave(t) {
    const text = dial.waves[t.uri];
    if (text) return [...text].map(c => parseInt(c, 36) / 35);
    if (B.scanWave && !dial.asked.has(t.uri)) {
      dial.asked.add(t.uri);
      B.scanWave(t.uri, DIAL_POINTS).then(r => {
        if (!r || !r.levels) { dial.asked.delete(t.uri); return; } // 재는 사이에 다른 트랙으로 넘어갔다.
        dial.waves[t.uri] = r.levels.map(v => Math.round(v * 35).toString(36)).join('');
        const keys = Object.keys(dial.waves);
        for (const k of keys.slice(0, Math.max(0, keys.length - DIAL_KEEP))) delete dial.waves[k];
        try { save('waves', dial.waves); } catch (e) { /* 저장 공간이 모자라면 이번에만 쓴다 */ }
        dial.drawn = '';
        renderDial();
      }, () => {});
    }
    return null;
  }
  function dialMarks(t) {
    const raw = localStorage.getItem('bookmarks');
    if (raw !== dial.raw || t.uri !== dial.uri) {
      dial.raw = raw; dial.uri = t.uri;
      dial.marks = folderMarks().filter(m => trackIndexOf(m) === index);
    }
    return dial.marks;
  }
  // 기본·LP 디자인: 재생 막대 안에 북마크 자리를 점으로 찍는다(다이얼은 파형 바깥에 직접 그린다).
  // 지나온 쪽은 막대가 진하므로 점을 반대 색으로 한다. 가로 자리는 손잡이(15px)가 그 시각에 있을 때의 가운데와 맞춘다.
  function renderSeekMarks(t) {
    const list = t && duration && playerShown() ? dialMarks(t) : [], el = $('trackSeek'), now = el.value / 1000;
    const dots = list.map(m => {
      const f = Math.min(1, m.position / duration);
      return `radial-gradient(circle at calc(7.5px + (100% - 15px) * ${f.toFixed(4)}) 50%, ${f <= now ? 'var(--onSolid)' : 'var(--solid)'} 2px, transparent 2.5px)`;
    }).join(',') || 'none';
    if (dots === dial.seekDots) return;
    dial.seekDots = dots;
    el.style.setProperty('--marks', dots);
  }
  function renderDial() {
    renderCarousel();
    const t = track();
    renderSeekMarks(t);
    if (!t || !dialOn()) return;
    if (!dial.knob) {
      dial.knob = true;
      const css = getComputedStyle($('player')), root = document.documentElement;
      dial.ink = css.getPropertyValue('--ink'); dial.bg = css.getPropertyValue('--dialBg');
      window.Dial.knob($('dialKnob'), root.classList.contains('light'), { pink: [236, 130, 176], blue: [96, 160, 226] }[root.dataset.theme]);
    }
    const held = dial.held !== null, f = held ? dial.held : duration ? position / duration : 0, now = f * duration;
    const list = dialMarks(t), total = folderTotal();
    $('dialFolder').textContent = folder.name;
    const all = dial.heldAll, to = all === null ? null : locate(all * total); // 폴더 막대를 끄는 중이면 옮겨 갈 트랙과 폴더 시간을 보여 준다
    $('dialNo').textContent = `${(to ? to.index : index) + 1} / ${folder.tracks.length}`;
    if (to) { $('trackTitle').textContent = folder.tracks[to.index].title; $('timeCur').textContent = fmt(all * total); $('timeDur').textContent = fmt(total); }
    const past = list.filter(m => m.memo && m.position <= now + 300).pop(), q = $('dialQuote');
    // 5초 동안 보이고 흐려지며 사라진다(배속이면 그만큼 트랙이 더 흐른다). 흐려지는 동안만 잠깐 더 남겨 둔다.
    const age = past ? (now - past.position) / (speed || 1) : Infinity;
    q.hidden = age >= 5800;
    if (!q.hidden) {
      q.firstChild.textContent = past.memo; q.lastChild.textContent = '북마크 ' + fmt(past.position);
      q.classList.toggle('fresh', age < 5000);
    }
    const wave = dialWave(t), o = { f, folder: all !== null ? all : total ? folderPos() / total : null, grab: all !== null, wave, marks: duration ? list.map(m => m.position / duration) : [], acc: dial.acc, ink: dial.ink, bg: dial.bg };
    const key = [t.uri, f.toFixed(4), o.folder === null ? '' : o.folder.toFixed(4), o.grab, !!wave, o.marks.join(), o.acc, o.ink, $('dialRing').clientWidth].join('|');
    if (key === dial.drawn) return;
    dial.drawn = key;
    window.Dial.ring($('dialRing'), o);
  }
  // 파형을 끌면 트랙 안에서, 맨 바깥 줄을 끌면 폴더 전체에서 이동한다. 가운데 손잡이 면은 원래대로 넘기기·닫기 동작을 받는다.
  (function dialDrag() {
    const box = $('dial'); let id = null, all = false;
    const move = e => {
      const was = all ? dial.heldAll : dial.held;
      let f = window.Dial.hit(box, e).f;
      if (was !== null && Math.abs(f - was) > .5) f = was > .5 ? 1 : 0; // 아래쪽 빈 곳을 지나 반대쪽 끝으로 튀지 않게
      if (all) dial.heldAll = f; else { dial.held = f; $('timeCur').textContent = fmt(f * duration); }
      renderDial();
    };
    box.addEventListener('pointerdown', e => {
      const h = window.Dial.hit(box, e);
      if (id !== null || e.button > 0 || !h.inside || h.dist < .325 || h.dist > .56) return;
      all = h.dist > .435;
      if (!(all ? folderTotal() : duration)) return;
      e.stopPropagation();
      id = e.pointerId; dragging = true;
      try { box.setPointerCapture(id); } catch { /* 이미 끝난 터치 */ }
      move(e);
    });
    box.addEventListener('pointermove', e => { if (e.pointerId === id) move(e); });
    const end = (e, go) => {
      if (e.pointerId !== id) return;
      id = null; dragging = false;
      if (all) {
        const p = locate(dial.heldAll * folderTotal());
        dial.heldAll = null;
        if (go && p.index !== index) B.skipTo(p.index, p.position);
        else { $('trackTitle').textContent = track().title; if (go) { position = p.position; B.seekTo(position); } }
      } else if (go) { position = dial.held * duration; B.seekTo(position); }
      dial.held = null;
      renderProgress();
    };
    box.addEventListener('pointerup', e => end(e, true));
    box.addEventListener('pointercancel', e => end(e, false));
    $('dialQuote').onclick = () => $('btnMarks').click();
    window.addEventListener('resize', renderDial);
  })();
  for (const [key, name] of ART_SHAPES) {
    const b = el('button', 'chip', name);
    b.dataset.shape = key;
    b.hidden = key === 'carousel' && !!window.__noCarousel;
    b.onclick = () => setArtShape(key);
    $('artShapeChips').append(b);
  }
  setArtShape(prefs.artShape);
  // 앨범아트 숨기기: 남이 화면을 볼 때 표지가 드러나지 않게 흐리게 가린다. 모양은 theme.css의 html.hideArt.
  function setArtHidden(on) {
    prefs.hideArt = !!on;
    savePrefs();
    document.documentElement.classList.toggle('hideArt', prefs.hideArt);
    $('artHideToggle').classList.toggle('on', prefs.hideArt);
    // 알림·잠금화면 카드의 앨범아트도 함께 가린다. PC 프로그램의 브리지에는 아직 없다.
    if (Bridge.setHideArt) Bridge.setHideArt(prefs.hideArt).catch(() => {});
  }
  $('artHideToggle').onclick = () => setArtHidden(!prefs.hideArt);
  setArtHidden(prefs.hideArt);
  // 앨범아트가 없을 때 보여 줄 그림: 음표(기본) 또는 고른 이미지. 고른 이미지는 512px로 줄여 저장한다.
  function renderNoArtChips() {
    const box = $('noArtChips');
    box.textContent = '';
    const add = (label, on, tap) => { const b = el('button', 'chip' + (on ? ' on' : ''), label); b.onclick = tap; box.append(b); return b; };
    add('음표', !noArtImage, () => setNoArtImage(null));
    if (noArtImage) {
      const b = add('', true, () => $('noArtFile').click());
      b.classList.add('noArtPick');
      const img = el('img'); img.alt = ''; img.src = noArtImage;
      b.append(img, document.createTextNode('다른 이미지'));
    } else add('이미지 선택', false, () => $('noArtFile').click());
  }
  function setNoArtImage(url) {
    if (url) save('noArtImage', url); else localStorage.removeItem('noArtImage');
    noArtImage = url;
    renderNoArtChips();
    // 지금 보이는 화면에 바로 반영: 재생 화면은 다시 그리고, 목록 그림은 다시 불러온다.
    currentArt = undefined; setArt(realArt);
    clearThumbs();
    if (!$('folders').hidden && browsing) renderBrowser();
  }
  $('noArtFile').onchange = async () => {
    const file = $('noArtFile').files[0];
    $('noArtFile').value = '';
    if (!file) return;
    const src = URL.createObjectURL(file);
    const img = await loadImage(src);
    URL.revokeObjectURL(src);
    if (!img) { toast('이 이미지는 열 수 없습니다.'); return; }
    const n = 512, c = document.createElement('canvas');
    c.width = c.height = n;
    const k = Math.max(n / img.naturalWidth, n / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
    c.getContext('2d').drawImage(img, (n - w) / 2, (n - h) / 2, w, h); // 가운데를 정사각형으로 자른다.
    try { setNoArtImage(c.toDataURL('image/jpeg', .86)); } catch { toast('이미지를 저장할 공간이 부족합니다.'); }
  };
  renderNoArtChips();
  function setTheme(wanted) {
    const key = THEMES[wanted] ? wanted : 'black', shown = einkOn() ? 'white' : key, theme = THEMES[shown];
    prefs.theme = key;
    savePrefs();
    document.documentElement.dataset.theme = shown;
    document.documentElement.classList.toggle('light', !theme.dark);
    B.setTheme(!!theme.dark, theme.bg).catch(() => {});
    dial.knob = false; setDialColor();
    syncWidget();
    for (const b of $('themeChips').children) b.classList.toggle('on', b.dataset.theme === key);
  }
  for (const [key, theme] of Object.entries(THEMES)) {
    const b = el('button', 'chip themeChip', theme.name);
    b.dataset.theme = key;
    b.style.setProperty('--swatch', theme.bg);
    b.onclick = () => setTheme(key);
    $('themeChips').append(b);
  }
  renderEink();

  // ---- 조작 ----
  $('mini').onclick = openPlayer;
  $('miniPlay').onclick = e => { e.stopPropagation(); playing ? B.pause() : B.play(); };
  // 배속 창: 슬라이더를 좌우로 끌어 0.05 단위로 조정, -/+ 버튼, 자주 쓰는 배속 버튼
  const SPEED_PRESETS = [1, 1.5, 2];
  const presetText = v => (Number.isInteger(v) ? v.toFixed(1) : String(v)) + 'x';
  function setSpeedTo(v) {
    v = roundSpeed(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)));
    renderSpeedMenu(v);
    $('btnSpeed').textContent = speedText(v);
    $('btnSpeed').classList.toggle('on', v !== 1);
    if (v !== speed) { speed = v; B.setSpeed(v); }
  }
  function renderSpeedMenu(v) {
    if (v === undefined) v = speed;
    const s = $('speedSlider');
    s.value = v;
    s.style.setProperty('--p', (v - SPEED_MIN) / (SPEED_MAX - SPEED_MIN) * 100 + '%');
    $('speedValue').textContent = v.toFixed(2).replace(/0$/, '') + 'x';
    for (const b of $('speedPresets').children) b.classList.toggle('on', Number(b.dataset.v) === v);
  }
  for (const v of SPEED_PRESETS) {
    const b = el('button', 'chip', presetText(v));
    b.dataset.v = v;
    b.onclick = () => setSpeedTo(v);
    $('speedPresets').append(b);
  }
  $('speedSlider').addEventListener('input', () => setSpeedTo(Number($('speedSlider').value)));
  $('speedDown').onclick = () => setSpeedTo(speed - SPEED_STEP);
  $('speedUp').onclick = () => setSpeedTo(speed + SPEED_STEP);
  $('btnSpeed').onclick = () => { renderSpeedMenu(); $('speedMenu').hidden = false; };
  $('btnBack').onclick = () => show('folders');
  $('btnMarks').onclick = () => openSheet('marks');
  $('btnSheetClose').onclick = closeSheet;
  $('btnAddMark').onclick = () => openDialog();
  $('btnPlay').onclick = () => (playing ? B.pause() : B.play());
  const seekBack = () => { position = Math.max(0, position - prefs.skipBack * 1000); B.seekTo(position); };
  const seekForward = () => { position = Math.min(duration, position + prefs.skipFwd * 1000); B.seekTo(position); };
  const prevTrack = () => { if (index > 0) B.skipTo(index - 1, 0); else B.seekTo(0); };
  const nextTrack = () => {
    if (index < folder.tracks.length - 1) B.skipTo(index + 1, 0);
    else if (repeatMode === 'all' && folder.tracks.length > 1) B.skipTo(0, 0);
  };

  // ---- 반복 모드 ----
  // 버튼을 누를 때마다 순서대로 → 전체 반복 → 한 곡 반복 → 한 곡만 재생 순으로 바뀐다.
  const LOOP = 'M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4';
  const REPEAT = {
    off: { label: '순서대로', icon: 'M4 12h14M14 7l5 5-5 5', toast: '목록 끝까지 차례로 재생합니다.' },
    all: { label: '전체 반복', icon: LOOP, toast: '목록 전체를 반복합니다.' },
    one: { label: '한 트랙 반복', icon: LOOP, toast: '지금 트랙을 반복합니다.' },
    single: { label: '한 트랙만', icon: 'M4 12h11M11 7l5 5-5 5M20 6v12', toast: '지금 트랙만 듣고 멈춥니다.' },
  };
  const REPEAT_ORDER = ['off', 'all', 'one', 'single'];
  let repeatMode = REPEAT[prefs.repeat] ? prefs.repeat : 'off';
  function renderRepeat() {
    const r = REPEAT[repeatMode];
    $('repeatLabel').textContent = r.label;
    $('repeatIcon').setAttribute('d', r.icon);
    $('btnRepeat').classList.toggle('on', repeatMode !== 'off');
  }
  // 재생 서비스에 알린다. 목록을 새로 넣을 때마다 다시 보낸다.
  function sendRepeat() { if (B.setRepeat && folder) B.setRepeat(repeatMode).catch(() => {}); }
  $('btnRepeat').onclick = () => {
    repeatMode = REPEAT_ORDER[(REPEAT_ORDER.indexOf(repeatMode) + 1) % REPEAT_ORDER.length];
    prefs.repeat = repeatMode;
    savePrefs();
    renderRepeat();
    sendRepeat();
    toast(REPEAT[repeatMode].toast);
  };
  renderRepeat();
  $('btnPrev').onclick = prevTrack;
  $('btnNext').onclick = nextTrack;
  $('btnBack10').onclick = seekBack;
  $('btnFwd10').onclick = seekForward;

  // ---- 터치 동작 ----
  const thumbEl = document.querySelector('.thumb');
  function animateTo(node, transform, done) {
    node.classList.add('snap');
    node.style.transform = transform;
    setTimeout(() => {
      node.classList.remove('snap');
      if (done) done();
    }, 200);
  }
  function showHint(text, side) {
    const h = $('gestureHint');
    h.hidden = true;
    h.className = 'gestureHint' + (side ? ' ' + side : '');
    h.textContent = text;
    void h.offsetWidth; // 같은 힌트를 연달아 띄워도 애니메이션이 다시 돌게 한다.
    h.hidden = false;
    clearTimeout(showHint.timer);
    showHint.timer = setTimeout(() => { h.hidden = true; }, 700);
  }
  // 한 번 터치는 두 번 터치인지 잠깐 기다린다. 건너뛴 직후의 터치는 바로 이어서 건너뛴다.
  const DOUBLE_TAP_MS = 260, KEEP_SKIPPING_MS = 700;
  let tapTimer = 0, lastTapSide = null, lastSkipAt = 0;
  function skipBySide(side) {
    if (side === 'left') { seekBack(); showHint(`-${prefs.skipBack}초`, 'left'); }
    else { seekForward(); showHint(`+${prefs.skipFwd}초`, 'right'); }
    lastSkipAt = performance.now();
  }
  function artTap(e) {
    const r = $('player').getBoundingClientRect();
    const side = e.clientX - r.left < r.width / 2 ? 'left' : 'right';
    if (performance.now() - lastSkipAt < KEEP_SKIPPING_MS && side === lastTapSide) { skipBySide(side); return; }
    if (tapTimer && side === lastTapSide) {
      clearTimeout(tapTimer); tapTimer = 0;
      skipBySide(side);
      return;
    }
    clearTimeout(tapTimer);
    lastTapSide = side;
    tapTimer = setTimeout(() => {
      tapTimer = 0;
      showHint(playing ? '일시정지' : '재생');
      $('btnPlay').click();
    }, DOUBLE_TAP_MS);
  }
  const onLastTrack = () => index >= folder.tracks.length - 1 && !(repeatMode === 'all' && folder.tracks.length > 1);
  window.Gesture.drag($('player'), {
    canStart: e => prefs.gestures && !!folder && !e.target.closest('button, input'),
    onMove({ dir, dx, dy }) {
      if (dir !== 'x' && isWide()) return;
      if (dir === 'x') {
        const stuck = (dx > 0 && index === 0) || (dx < 0 && onLastTrack());
        thumbEl.style.transform = `translateX(${stuck ? dx * 0.25 : dx}px)`;
        if (carousel) carousel.drag(stuck ? dx * 0.25 : dx);
      } else {
        $('player').style.transform = `translateY(${dy > 0 ? dy : dy * 0.25}px)`;
      }
    },
    onEnd({ dir, dx, dy, vx, vy, cancelled }) {
      const width = $('player').clientWidth;
      if (dir === 'x') {
        if (carousel) carousel.drag(null, vx);
        const go = !cancelled && (Math.abs(dx) > width * 0.25 || Math.abs(vx) > 0.6);
        const toNext = dx < 0;
        if (!go || (toNext ? onLastTrack() : index === 0)) { animateTo(thumbEl, '', null); return; }
        animateTo(thumbEl, `translateX(${toNext ? -width : width}px)`, () => {
          (toNext ? nextTrack : prevTrack)();
          thumbEl.style.transform = `translateX(${toNext ? width : -width}px)`;
          void thumbEl.offsetWidth;
          animateTo(thumbEl, '', null);
        });
        return;
      }
      if (isWide()) return;
      const reset = () => { $('player').style.transform = ''; };
      if (!cancelled && (dy > 120 || vy > 0.7)) { animateTo($('player'), `translateY(${window.innerHeight}px)`, () => { show('folders'); reset(); }); return; }
      animateTo($('player'), '', null);
    },
    onTap: e => { if (e.target.closest('.artWrap')) artTap(e); },
  });

  // 목록 화면은 오른쪽으로 밀면 뒤로 간다.
  function swipeBack(id, canGoBack, goBack) {
    const node = $(id);
    window.Gesture.drag(node, {
      dirs: ['right'],
      canStart: e => prefs.gestures && canGoBack() && !e.target.closest('input, textarea, .band, .chips, .crumbs, .tabs, .fastScroll'),
      onMove: ({ dx }) => { node.style.transform = `translateX(${Math.max(0, dx)}px)`; },
      onEnd({ dx, vx, cancelled }) {
        if (!cancelled && (dx > node.clientWidth * 0.3 || vx > 0.7)) {
          animateTo(node, `translateX(${node.clientWidth}px)`, () => { goBack(); node.style.transform = ''; });
        } else animateTo(node, '', null);
      },
    });
  }
  swipeBack('sheet', () => true, closeSheet);
  swipeBack('settings', () => true, closeSettings);

  // 북마크는 왼쪽으로 밀면 삭제한다. 되돌리기가 있어서 바로 지운다.
  function swipeToDelete(li, m) {
    window.Gesture.drag(li, {
      dirs: ['left'],
      canStart: () => prefs.gestures,
      onStart: () => li.classList.add('swiping'),
      onMove: ({ dx }) => { li.style.transform = `translateX(${Math.min(0, dx)}px)`; },
      onEnd({ dx, vx, cancelled }) {
        li.classList.remove('swiping');
        if (!cancelled && (dx < -li.clientWidth * 0.4 || vx < -0.8)) {
          animateTo(li, `translateX(${-li.clientWidth}px)`, () => removeMark(m));
        } else animateTo(li, '', null);
      },
    });
  }

  // 미니 플레이어: 좌우로 곡 전환, 위로 재생 화면
  window.Gesture.drag($('mini'), {
    canStart: e => prefs.gestures && !e.target.closest('button'),
    onEnd({ dir, dx, dy, cancelled }) {
      if (cancelled || !folder) return;
      if (dir === 'x' && Math.abs(dx) > 50) (dx < 0 ? nextTrack : prevTrack)();
      if (dir === 'y' && dy < -30) openPlayer();
    },
  });

  // 배속 버튼은 좌우로 밀어서 0.05씩 세밀하게 바꾼다. (0.5x ~ 2x)
  (function speedDrag() {
    const PX = 9; // 0.05 한 칸에 손가락이 움직이는 거리
    let from = 1, last = 1;
    const btn = $('btnSpeed');
    window.Gesture.drag(btn, {
      dirs: ['left', 'right'],
      canStart: () => prefs.gestures,
      onStart: () => { from = last = speed; btn.classList.add('adjusting'); },
      onMove({ dx }) {
        const v = roundSpeed(Math.min(SPEED_MAX, Math.max(SPEED_MIN, from + Math.trunc(dx / PX) * SPEED_STEP)));
        if (v === last) return;
        last = v;
        btn.textContent = speedText(v);
        btn.classList.toggle('on', v !== 1);
        B.setSpeed(v);
      },
      onEnd() { btn.classList.remove('adjusting'); },
    });
  })();

  // 아래쪽 창은 위쪽을 잡고 내려서 닫는다.
  for (const id of ['info', 'exportMenu', 'guideMenu', 'licenses', 'sleepMenu', 'markMenu', 'excerptMenu', 'recapMenu', 'itemMenu', 'tagEditor', 'speedMenu', 'pickMenu', 'coverMenu']) {
    const panel = $(id).querySelector('.infoPanel');
    window.Gesture.drag(panel, {
      dirs: ['down'],
      canStart: e => !!e.target.closest('.infoHead') && !e.target.closest('button'),
      onMove: ({ dy }) => { panel.style.transform = `translateY(${Math.max(0, dy)}px)`; },
      onEnd({ dy, vy, cancelled }) {
        if (!cancelled && (dy > 90 || vy > 0.7)) {
          animateTo(panel, `translateY(${panel.offsetHeight}px)`, () => { closeBottom(id); panel.style.transform = ''; });
        } else animateTo(panel, '', null);
      },
    });
  }

  function bindSeek(el, onCommit, onPreview) {
    el.addEventListener('input', () => { dragging = true; el.style.setProperty('--p', el.value / 10 + '%'); onPreview(el.value / 1000); });
    el.addEventListener('change', () => { dragging = false; onCommit(el.value / 1000); });
  }
  bindSeek($('trackSeek'), r => B.seekTo(r * duration), r => { $('timeCur').textContent = fmt(r * duration); renderSeekMarks(track()); });
  bindSeek($('folderSeek'), r => {
    const p = locate(r * folderTotal());
    if (p.index === index) B.seekTo(p.position); else B.skipTo(p.index, p.position);
  }, r => { $('folderTime').textContent = `${fmt(r * folderTotal())} / ${fmt(folderTotal())}`; });

  // ---- 앨범아트 숨기기(기본): 트랙 소리의 비트마다 음표 원 둘레에 잔물결 ----
  // 네이티브가 트랙 구간(30초씩)을 미리 풀어 비트 시각(ms)을 주면, 재생 위치가 그 시각을 지날 때 물결을 띄운다.
  // 재생 위치를 기준으로 하므로 배속·이동·블루투스 지연과 상관없이 맞는다. 비트를 못 구하면(압축 파일, iOS 등) 일정한 박자로 대신한다.
  const BEAT_WIN = 30000;
  const beat = { uri: null, from: 0, to: 0, times: [], power: [], loading: false, failed: false, raf: 0, pos: 0, at: 0, last: -1, req: 0 };
  const beatOn = () => prefs.hideArt && shapeNow() !== 'lp' && shapeNow() !== 'carousel' && playing && playerShown() && !document.hidden && !!track() && !still();
  function beatLoad(from, len) {
    const uri = beat.uri, req = ++beat.req;
    const done = r => {
      if (req !== beat.req) return;
      beat.loading = false;
      const keep = beat.from <= from && from <= beat.to; // 이어지는 구간이면 붙이고, 아니면(이동) 새로 받는다.
      const cut = beat.pos - 2000;
      const old = keep ? beat.times.map((t, i) => [t, beat.power[i]]).filter(([t]) => t >= cut && t < r.from) : [];
      const add = r.times.map((t, i) => [t, r.power[i]]);
      beat.times = old.concat(add).map(x => x[0]); beat.power = old.concat(add).map(x => x[1]);
      beat.from = keep ? Math.max(beat.from, cut) : r.from; beat.to = Math.max(r.to, from + 1000);
    };
    beat.loading = true;
    if (beat.failed || !B.scanBeats) { done(beatGrid(from, from + len)); return; }
    B.scanBeats(uri, Math.round(from), Math.round(from + len)).then(done, () => { if (req === beat.req) { beat.failed = true; done(beatGrid(from, from + len)); } });
  }
  // 비트를 못 구할 때: 100BPM 둠-칫
  function beatGrid(from, to) {
    const times = [], power = [];
    for (let t = Math.ceil(from / 600) * 600; t <= to; t += 600) { times.push(t); power.push((t / 600) % 2 ? .45 : .85); }
    return { from, to, times, power };
  }
  function beatRipple(p) {
    const box = $('art').parentElement;
    if (box.querySelectorAll('.ripple').length > 5) return;
    const r = el('span', 'ripple');
    r.style.setProperty('--o', (.3 + .4 * p).toFixed(2));
    r.style.setProperty('--s', (1.7 + 1.1 * p).toFixed(2));
    r.style.setProperty('--d', `${(.9 + .5 * p).toFixed(2)}s`);
    r.addEventListener('animationend', () => r.remove());
    box.appendChild(r);
  }
  function beatTick(now) {
    beat.raf = 0;
    if (!beatOn()) { beat.last = -1; return; }
    const t = track();
    if (t.uri !== beat.uri) { beat.uri = t.uri; beat.failed = false; beat.times = []; beat.power = []; beat.from = beat.to = 0; beat.last = -1; beat.req++; beat.loading = false; }
    const pos = beat.pos + (now - beat.at) * speed;
    if (beat.last >= 0 && (pos < beat.last - 80 || pos > beat.last + 1500)) beat.last = -1; // 이동했으면 지난 비트를 한꺼번에 터뜨리지 않는다.
    if (beat.last >= 0) {
      let p = -1;
      for (let i = 0; i < beat.times.length; i++) if (beat.times[i] > beat.last && beat.times[i] <= pos) p = Math.max(p, beat.power[i]);
      if (p >= 0) beatRipple(p);
    }
    beat.last = pos;
    if (!beat.loading && (pos < beat.from || pos > beat.to - 8000)) {
      const ahead = pos >= beat.from && pos <= beat.to;
      beatLoad(ahead ? beat.to : Math.max(0, pos - 200), ahead ? BEAT_WIN : 12000); // 처음·이동 직후는 짧게 받아 빨리 시작한다.
    }
    beat.raf = requestAnimationFrame(beatTick);
  }
  function beatSync() {
    beat.pos = position; beat.at = performance.now();
    if (!beat.raf && beatOn()) beat.raf = requestAnimationFrame(beatTick);
  }

  B.onError(() => toast('이 파일은 재생할 수 없습니다.'));
  B.onState(s => {
    // 목록을 바꾸는 순간 이전 목록의 상태가 늦게 도착해도 새 폴더에 섞이지 않게 한다.
    if (folder && s.uri && (folder.tracks[s.index] || {}).uri !== s.uri) return;
    const changed = s.index !== index;
    sleepUntil = s.sleepLeft > 0 ? Date.now() + s.sleepLeft : 0;
    sleepEnd = !!s.sleepEnd;
    renderSleepLabel();
    index = s.index; position = s.position; playing = s.playing; positionAt = performance.now();
    document.documentElement.classList.toggle('isPlaying', !!playing); // CD 형태: 재생 중에만 돈다.
    if ((!!playing && !still()) !== !!dirTimer) moveDirs(playing);
    renderCarousel();
    if (s.speed && roundSpeed(s.speed) !== speed) {
      speed = roundSpeed(s.speed);
      $('btnSpeed').textContent = speedText(speed);
      $('btnSpeed').classList.toggle('on', speed !== 1);
      if (!$('speedMenu').hidden && document.activeElement !== $('speedSlider')) renderSpeedMenu();
    }
    duration = s.duration > 0 ? s.duration : (track() ? track().duration : 0);
    if (s.duration > 0 && track()) track().duration = s.duration;
    if (changed) {
      renderTrack();
      if (!$('sheet').hidden && isMarkSheet()) redrawMarks();
      markRows();
      const now = $('playlist').querySelector('li.on');
      if (now) now.scrollIntoView({ block: 'nearest' });
    }
    renderProgress();
    beatSync();
  });

  // ---- PC 조작 ----
  function goBack() {
    if (!$('nameDialog').hidden) { closeName(); return; }
    if (!$('addMenu').hidden || !$('listsMenu').hidden) { closeToolMenus(); return; }
    const open = ['guideMenu', 'excerptMenu', 'markMenu', 'sleepMenu', 'licenses', 'info', 'exportMenu', 'itemMenu', 'tagEditor', 'speedMenu', 'plMenu'].find(id => !$(id).hidden);
    if (open) closeBottom(open);
    else if (!$('rowMenu').hidden) closeRowMenu();
    else if (!$('dialog').hidden) $('dialog').hidden = true;
    else if (!$('settings').hidden) closeSettings();
    else if (!$('sheet').hidden) { if (markPick) stopMarkPick(); else closeSheet(); }
    else if (!isWide() && playerShown()) $('btnBack').click();
    else if (!$('searchBar').hidden) closeSearch();
    else selectOnly([]);
  }
  window.addEventListener('mouseup', e => { if (e.button === 3) goBack(); });

  function setVolume(value) {
    prefs.volume = Math.min(100, Math.max(0, Math.round(value)));
    savePrefs();
    B.setVolume(prefs.volume / 100);
    setSeek($('volume'), prefs.volume / 100);
    $('volume').value = prefs.volume;
  }
  $('volume').oninput = () => setVolume(Number($('volume').value));
  document.querySelector('.vol').addEventListener('wheel', e => { e.preventDefault(); setVolume(prefs.volume + (e.deltaY < 0 ? 5 : -5)); }, { passive: false });
  setVolume(prefs.volume ?? 100);

  // 플레이어 접기: 넓은 창에서 목록을 전체로 쓰고 아래 재생 바만 남긴다. 곡을 골라도 저절로 펼치지 않는다.
  function setFolded(on) {
    prefs.playerFolded = on;
    savePrefs();
    document.body.classList.toggle('folded', on);
  }
  function openPlayer() { if (isWide() && prefs.playerFolded) setFolded(false); else show('player'); }
  // 좁은 창의 '<<'는 창을 넓혀 목록과 플레이어를 나란히 보여 준다. 그렇게 넓힌 창은 '>>'로 원래 좁은 크기로 돌아간다.
  let widened = false;
  function expandPlayer() {
    if (isWide()) { setFolded(false); return; }
    if (prefs.playerFolded) setFolded(false);
    widened = true;
    show('folders');
    B.windowAction('widen');
  }
  function foldPlayer() {
    if (widened) { widened = false; B.windowAction('narrow'); return; }
    setFolded(true);
  }
  // 창을 직접 줄이면 '넓힌 창' 상태를 잊는다.
  wideMq.addEventListener('change', () => { if (!isWide()) widened = false; });
  $('miniExpand').onclick = e => { e.stopPropagation(); expandPlayer(); };
  $('btnWiden').onclick = expandPlayer;
  $('btnFold').onclick = foldPlayer;
  document.body.classList.toggle('folded', !!prefs.playerFolded);

  // ---- 창 ----
  // 제목 표시줄 없이 화면 위쪽 띠를 잡아 옮긴다. full: 보통 창, mini: 작은 플레이어, float: 작은 플레이어를 항상 위에 띄운다.
  // 작은 창 두 가지는 투명도를 5%까지 낮출 수 있다.
  // renderMini가 이 부분보다 먼저 불릴 수 있어서 var로 둔다.
  var winMode = 'full', compactArt, cpDragging = false;
  function compactOn() { return winMode === 'mini' || winMode === 'float'; }
  function showOpacity(value) {
    const pct = Math.round(value * 100);
    $('cpOpacity').value = pct;
    $('cpOpacity').style.setProperty('--p', (pct - 5) / 95 * 100 + '%');
    $('cpOpacityValue').textContent = '투명도 ' + pct + '%';
  }
  function applyWindow(s) {
    winMode = s.mode;
    document.body.classList.toggle('cpMode', s.mode !== 'full');
    document.body.classList.toggle('floating', s.mode === 'float');
    document.body.classList.toggle('maximized', !!s.maximized);
    $('winMax').setAttribute('aria-label', s.maximized ? '이전 크기로' : '최대화');
    $('winMax').title = $('winMax').getAttribute('aria-label');
    $('cpPin').classList.toggle('on', s.mode === 'float');
    $('cpPin').title = s.mode === 'float' ? '고정 풀기' : '항상 위에 고정';
    showOpacity(s.opacity);
    if (s.mode !== 'full') { closeRowMenu(); renderCompact(); }
  }
  const setMode = mode => B.setWindowMode(mode).then(applyWindow);
  $('winMini').onclick = () => setMode('mini');
  $('winFloat').onclick = () => setMode('float');
  $('winMin').onclick = () => B.windowAction('minimize');
  $('winMax').onclick = () => B.windowAction('maximize');
  for (const id of ['winClose', 'cpClose']) $(id).onclick = () => B.windowAction('close');
  $('cpExpand').onclick = () => setMode('full');
  $('cpPin').onclick = () => setMode(winMode === 'float' ? 'mini' : 'float');
  B.onWindow(applyWindow);
  B.windowState().then(applyWindow);

  function setOpacity(pct) {
    pct = Math.min(100, Math.max(5, Math.round(pct)));
    showOpacity(pct / 100);
    B.setOpacity(pct / 100);
  }
  $('cpOpacity').oninput = () => setOpacity(Number($('cpOpacity').value));
  document.querySelector('.cpOpacity').addEventListener('wheel', e => { e.preventDefault(); setOpacity(Number($('cpOpacity').value) + (e.deltaY < 0 ? 5 : -5)); }, { passive: false });

  // 미니 플레이어 표시. 재생 표시(renderMini)가 바뀔 때마다 같이 그린다.
  function renderCompact() {
    if (!compactOn()) return;
    const t = track();
    document.body.classList.toggle('cpEmpty', !t);
    $('cpTitle').textContent = t ? t.title : '재생할 곡이 없습니다';
    $('cpSub').textContent = t ? $('trackAlbum').textContent : '재생목록에 곡을 끌어다 놓으세요';
    $('cpIcon').setAttribute('d', playing ? PAUSE : PLAY);
    $('cpTime').textContent = t ? `${fmt(position)} / ${fmt(duration)}` : '';
    if (!cpDragging) setSeek($('cpSeek'), t && duration ? position / duration : 0);
    const art = t ? currentArt : null;
    if (art !== compactArt) {
      compactArt = art;
      $('cpArt').hidden = !art;
      if (art) $('cpArt').src = art;
    }
  }
  $('cpSeek').addEventListener('input', () => {
    cpDragging = true;
    $('cpSeek').style.setProperty('--p', $('cpSeek').value / 10 + '%');
    $('cpTime').textContent = `${fmt($('cpSeek').value / 1000 * duration)} / ${fmt(duration)}`;
  });
  $('cpSeek').addEventListener('change', () => { cpDragging = false; if (track()) B.seekTo($('cpSeek').value / 1000 * duration); });
  $('cpPlay').onclick = () => togglePlay();
  $('cpPrev').onclick = () => { if (folder) prevTrack(); };
  $('cpNext').onclick = () => { if (folder) nextTrack(); };
  $('cpBack').onclick = () => { if (folder) skipBySide('left'); };
  $('cpFwd').onclick = () => { if (folder) skipBySide('right'); };
  // 창을 키우지 않고 지금 위치에 바로 북마크를 찍는다. 메모는 나중에 북마크 리스트에서 쓴다. 폰의 알림창 북마크 단추와 같다.
  let markShownTimer = 0;
  function quickMark() {
    const t = track();
    if (!t) return;
    const all = marks();
    all.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), folder: t.dir || folder.path, uri: t.uri, title: t.title, position: Math.round(livePosition()), memo: '', duration: t.duration });
    save('bookmarks', all);
    $('cpMark').classList.add('done');
    clearTimeout(markShownTimer);
    markShownTimer = setTimeout(() => $('cpMark').classList.remove('done'), 1500);
    if (!$('sheet').hidden) redrawMarks();
    renderDial();
    suggestBackup();
  }
  $('cpMark').onclick = quickMark;
  // 앨범아트와 제목은 늦게 도착하기도 해서 바뀌는 대로 따라 그린다.
  new MutationObserver(renderCompact).observe($('trackAlbum'), { childList: true, characterData: true, subtree: true });
  new MutationObserver(renderCompact).observe($('art'), { attributes: true, attributeFilter: ['src', 'hidden'] });

  // ---- 재생목록 ----
  // 끌어다 놓거나 고른 곡을 모아 두는 목록 하나가 앱의 중심이다. 곡은 주소로 구분해서 같은 곡은 두 번 넣지 않는다.
  const playlist = { path: 'list:main', name: '재생목록', tracks: [], virtual: true };
  const selected = new Set();
  const EDGE_PX = 40, SCROLL_STEP = 14, DRAG_START_PX = 6;
  const foldedGroups = new Set(prefs.foldedGroups || []);
  let anchor = -1, query = '';

  const rowIndex = node => { const li = node.closest('#playlist li[data-i]'); return li ? Number(li.dataset.i) : -1; };
  const trackRows = () => [...$('playlist').querySelectorAll('li[data-i]')];
  const headOf = node => node.closest('#playlist li.groupRow');
  const tracksOfHead = li => playlist.tracks.slice(Number(li.dataset.at), Number(li.dataset.at) + Number(li.dataset.count));

  // 같은 폴더의 곡은 항상 붙어 있게 한다. 폴더 순서는 먼저 나온 곡을 따른다.
  // ZIP의 곡은 한데 붙어 있고, 그 안에서 다시 ZIP 안의 폴더별로 붙어 있게 한다.
  // ZIP 맨 위의 곡은 ZIP 줄 바로 아래, 안의 폴더들보다 앞에 둔다.
  const groupKey = t => (t.subdir ? `${t.dir}/${t.subdir}` : t.dir);
  function groupedOrder(list) {
    const dirs = new Map();
    for (const t of list) {
      if (!dirs.has(t.dir)) dirs.set(t.dir, new Map([[t.dir, []]]));
      const subs = dirs.get(t.dir), key = groupKey(t);
      if (!subs.has(key)) subs.set(key, []);
      subs.get(key).push(t);
    }
    return [...dirs.values()].flatMap(subs => [...subs.values()].flat());
  }
  function groupsOf(list) {
    const groups = [];
    list.forEach((t, i) => {
      const last = groups[groups.length - 1], key = groupKey(t);
      if (last && last.key === key) last.tracks.push(t);
      else groups.push({ key, dir: t.dir, subdir: t.subdir || '', place: t.place, start: i, tracks: [t] });
    });
    return groups;
  }
  const matches = (t, q) => [t.title, t.tag, t.artist, t.album, t.place].some(v => (v || '').toLowerCase().includes(q));
  function markRows() {
    const current = track(), nowDir = current && current.dir;
    for (const li of $('playlist').children) {
      const tracks = li.dataset.i === undefined ? tracksOfHead(li) : [playlist.tracks[li.dataset.i]];
      li.classList.toggle('on', tracks.includes(current));
      li.classList.toggle('picked', tracks.every(t => selected.has(t.uri)));
      li.classList.toggle('nowIn', !!nowDir && (li.classList.contains('inGroup') || li.classList.contains('subGroup')) && tracks[0].dir === nowDir);
    }
  }
  // depth 1은 ZIP 줄 아래에 한 단계 들여 쓴 ZIP 안의 폴더 줄이다.
  function groupRow(g, name, depth = 0) {
    const total = g.tracks.reduce((s, t) => s + t.duration, 0), zip = g.dir.startsWith('zip:');
    const li = row({ tile: zip && !g.subdir ? 'zip' : 'folder', name, sub: `${g.tracks.length}곡 · ${fmt(total)}` });
    li.classList.add('groupRow');
    // 재생 중인 폴더는 폴더 아이콘 자리가 강조색 동그라미 속 막대 세 개(오르내린다)로 바뀐다. 아랫줄 '재생 중 ·'은 CSS가 붙인다.
    // 이름 아래에는 들은 만큼을 붙인다. 값은 paintGroupHeads가 채운다.
    const eq = el('span', 'nowEq');
    eq.innerHTML = EQ_BARS;
    li.querySelector('.tile').append(eq);
    li.querySelector('.sub').append(el('span', 'gpPct'));
    const bar = el('span', 'progBar gpBar');
    bar.append(el('i'));
    li.querySelector('.text').append(bar);
    li.classList.toggle('subGroup', depth > 0);
    li.classList.toggle('closed', foldedGroups.has(g.key));
    li.dataset.at = g.start;
    li.dataset.count = g.tracks.length;
    li.title = zip ? [g.place, g.subdir].filter(Boolean).join('/') : g.dir;
    const fold = el('button', 'act foldBtn');
    fold.innerHTML = CHEVRON;
    fold.setAttribute('aria-label', '폴더 접기/펼치기');
    fold.onclick = () => toggleGroup(g.key);
    li.prepend(fold);
    li.append(action('trash', '폴더를 목록에서 빼기', () => removeTracks(g.tracks)));
    return li;
  }
  const EQ_BARS = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect class="eq1" x="4" y="4" width="4" height="16" rx="1.2"/><rect class="eq2" x="10" y="4" width="4" height="16" rx="1.2"/><rect class="eq3" x="16" y="4" width="4" height="16" rx="1.2"/></svg>';
  // 폴더 줄의 '들은 만큼'(퍼센트와 얇은 막대). 재생 중에는 liveProgress가 1초쯤마다 다시 부른다.
  function paintGroupHeads() {
    for (const li of $('playlist').querySelectorAll('li.groupRow')) {
      const tracks = tracksOfHead(li), pct = li.querySelector('.gpPct'), bar = li.querySelector('.gpBar');
      if (!pct || !bar) continue;
      const total = tracks.reduce((a, t) => a + (t.duration || 0), 0), h = tracks.reduce((a, t) => a + heardOf(t), 0), p = pctOf(h, total);
      pct.textContent = ` · ${p}%`;
      bar.firstChild.style.width = (total ? Math.min(100, h / total * 100) : 0) + '%';
      bar.classList.toggle('done', p >= 100);
    }
  }
  function toggleGroup(key) {
    if (!foldedGroups.delete(key)) foldedGroups.add(key);
    prefs.foldedGroups = [...foldedGroups];
    savePrefs();
    renderPlaylist();
  }
  // 이름이 같은 폴더는 상위 폴더까지 보여 구분한다.
  function groupNames(groups) {
    const seen = {};
    for (const g of groups) if (!g.subdir) seen[g.place] = (seen[g.place] || 0) + 1;
    return g => (seen[g.place] > 1 && !g.dir.startsWith('zip:') ? shortPath(g.dir).split('/').slice(-2).join('/') : g.place);
  }
  // depth 0: 묶음 없음, 1: 폴더나 ZIP 아래, 2: ZIP 안의 폴더 아래
  function playlistRow(t, i, depth) {
    const about = [t.artist, t.album].filter(Boolean).join(' · ') || (depth ? '' : t.place);
    const li = row({ tile: 'track', thumb: t.uri, name: t.tag || t.title, sub: about });
    li.dataset.i = li.dataset.at = i;
    li.classList.toggle('inGroup', depth > 0);
    li.classList.toggle('deep', depth > 1);
    li.querySelector('.main').prepend(el('span', 'idx', i + 1));
    li.append(el('span', 'dur', fmt(t.duration)), action('trash', '목록에서 빼기', () => removeTracks([t])));
    return li;
  }
  function renderPlaylist() {
    const ul = $('playlist'), list = playlist.tracks, q = query.trim().toLowerCase(), rows = document.createDocumentFragment();
    const groups = groupsOf(list), nameOf = groupNames(groups);
    const foundIn = g => g.tracks.map((t, n) => [t, g.start + n]).filter(([t]) => !q || matches(t, q));
    const folded = key => !q && foldedGroups.has(key);
    let shown = 0;
    for (let n = 0; n < groups.length;) {
      // 같은 폴더나 ZIP의 묶음은 붙어 있다. ZIP 안에 폴더가 있으면 ZIP 줄 아래에 폴더 줄을 둔다.
      let end = n + 1;
      while (end < groups.length && groups[end].dir === groups[n].dir) end++;
      const inner = groups.slice(n, end).map(g => [g, foundIn(g)]).filter(([, f]) => f.length);
      n = end;
      if (!inner.length) continue;
      const g = inner[0][0];
      if (inner.some(([s]) => s.subdir)) {
        const all = groups.filter(s => s.dir === g.dir);
        const zip = { key: g.dir, dir: g.dir, subdir: '', place: g.place, start: all[0].start, tracks: all.flatMap(s => s.tracks) };
        rows.append(groupRow(zip, g.place));
        for (const [, f] of inner) shown += f.length;
        if (folded(zip.key)) continue;
        for (const [s, f] of inner) {
          if (s.subdir) rows.append(groupRow(s, s.subdir.split('/').join(' › '), 1));
          if (s.subdir && folded(s.key)) continue;
          for (const [t, i] of f) rows.append(playlistRow(t, i, s.subdir ? 2 : 1));
        }
        continue;
      }
      for (const [s, f] of inner) {
        const inGroup = s.tracks.length > 1;
        if (inGroup) rows.append(groupRow(s, nameOf(s)));
        shown += f.length;
        if (inGroup && folded(s.key)) continue;
        for (const [t, i] of f) rows.append(playlistRow(t, i, inGroup ? 1 : 0));
      }
    }
    ul.textContent = '';
    ul.append(rows);
    ul.hidden = $('listTools').hidden = !list.length;
    $('listEmpty').hidden = list.length > 0;
    const total = list.reduce((s, t) => s + t.duration, 0);
    $('listInfo').textContent = q ? `'${query.trim()}' ${shown}곡` : `${list.length}곡 · ${fmt(total)}`;
    markRows();
    paintGroupHeads();
    loadProgress(list.map(t => t.uri)).then(paintGroupHeads);
  }
  function selectOnly(tracks) {
    selected.clear();
    for (const t of tracks) selected.add(t.uri);
    markRows();
  }
  const selectedTracks = () => playlist.tracks.filter(t => selected.has(t.uri));

  // 목록을 바꾼다. 듣고 있는 곡이 남아 있으면 끊지 않고, 빠졌으면 바로 다음 곡으로 넘어간다.
  async function applyTracks(changed) {
    const list = groupedOrder(changed), current = track(), before = playlist.tracks, wasPlaying = playing;
    const kept = new Set(list.map(t => t.uri));
    playlist.tracks = list;
    for (const uri of [...selected]) if (!kept.has(uri)) selected.delete(uri);
    B.savePlaylist(list).catch(() => toast('재생목록을 저장하지 못했습니다.'));
    if (!list.length) closePlaylist();
    else if (!folder) await openFolder(playlist);
    else if (kept.has(current.uri)) {
      index = list.findIndex(t => t.uri === current.uri);
      B.syncQueue(list, index);
    } else {
      const next = before.slice(index + 1).find(t => kept.has(t.uri)) || list[list.length - 1];
      index = list.findIndex(t => t.uri === next.uri); position = 0; duration = next.duration;
      renderTrack();
      await B.setQueue(list, index, 0, wasPlaying, playlist.path);
    }
    renderPlaylist();
    renderProgress();
    adoptMarks();
  }
  function closePlaylist() {
    B.stop();
    folder = null; index = 0; position = 0; duration = 0; playing = false; artToken++;
    setArt(null);
    document.body.classList.remove('hasTrack');
    renderMini();
    show('folders');
  }

  function addedText(fresh, repeated, r) {
    const parts = [];
    if (fresh) parts.push(`곡 ${fresh}개를 추가했습니다.`);
    if (repeated) parts.push(`이미 있는 곡 ${repeated}개는 건너뛰었습니다.`);
    const kinds = Object.keys(r.skipped);
    if (kinds.length) parts.push(`재생할 수 없는 파일 ${kinds.reduce((s, k) => s + r.skipped[k], 0)}개(${kinds.join(', ')})는 뺐습니다.`);
    if (r.errors.length) parts.push(r.errors[0] + (r.errors.length > 1 ? ` 외 ${r.errors.length - 1}개` : ''));
    return parts.join(' ') || '추가할 음악 파일이 없습니다.';
  }
  // 불러오는 동안에도 계속 넣을 수 있다. 넣은 순서대로 하나씩 처리한다.
  let addQueue = Promise.resolve(), adding = 0;
  function showLoading(text) {
    $('addStatus').textContent = text;
    $('addStatus').hidden = !text;
  }
  const loadingText = progress => `불러오는 중…${progress}${adding > 1 ? ` (대기 ${adding - 1}건)` : ''}`;
  // at: 넣을 자리(없으면 맨 뒤). play: 넣은 곡을 바로 재생한다. 목록이 비어 있었으면 재생을 시작한다.
  function addPaths(paths, options = {}) {
    if (!paths.length) return addQueue;
    adding++;
    showLoading(loadingText(''));
    addQueue = addQueue.then(() => addNow(paths, options)).finally(() => {
      adding--;
      showLoading(adding ? loadingText('') : '');
    });
    return addQueue;
  }
  async function addNow(paths, { at, play }) {
    let r;
    try {
      r = await B.collect(paths);
    } catch (e) {
      toast(e.message || '파일을 불러오지 못했습니다.');
      return;
    }
    const known = new Set(playlist.tracks.map(t => t.uri));
    const fresh = r.tracks.filter(t => !known.has(t.uri) && known.add(t.uri));
    const wasEmpty = !folder;
    // 이미 있는 폴더의 곡은 놓은 자리와 상관없이 그 폴더의 끝으로 들어간다. 묶음이 끌려오지 않게 한다.
    const dirs = new Set(playlist.tracks.map(groupKey)), list = playlist.tracks.slice();
    list.splice(at ?? list.length, 0, ...fresh.filter(t => !dirs.has(groupKey(t))));
    list.push(...fresh.filter(t => dirs.has(groupKey(t))));
    if (fresh.length) await applyTracks(list);
    toast(addedText(fresh.length, r.tracks.length - fresh.length, r));
    if (r.tracks.length && (play || wasEmpty)) playFrom(playlist, playlist.tracks.findIndex(t => t.uri === r.tracks[0].uri));
  }
  B.onAddProgress(({ done, total }) => showLoading(loadingText(` ${done} / ${total}`)));
  B.onOpen(paths => addPaths(paths, { play: true }));

  function removeTracks(tracks) {
    if (!tracks.length) return;
    const before = playlist.tracks, gone = new Set(tracks.map(t => t.uri));
    applyTracks(before.filter(t => !gone.has(t.uri)));
    toast(`곡 ${tracks.length}개를 목록에서 뺐습니다.`, '되돌리기', () => applyTracks(before));
  }
  function moveSelected(at) {
    const list = playlist.tracks, rest = list.filter(t => !selected.has(t.uri));
    const place = list.slice(0, at).filter(t => !selected.has(t.uri)).length;
    rest.splice(place, 0, ...selectedTracks());
    applyTracks(rest);
  }
  function sortTracks() {
    applyTracks(playlist.tracks.slice().sort((a, b) => naturally(a.dir, b.dir) || naturally(a.subdir || '', b.subdir || '') || naturally(a.title, b.title)));
  }
  const addFiles = async () => addPaths(await B.pickFiles());
  const addFolder = async () => addPaths(await B.pickFolder());
  for (const id of ['btnAddFiles', 'btnAddFiles2']) $(id).onclick = () => { closeToolMenus(); addFiles(); };
  for (const id of ['btnAddFolder', 'btnAddFolder2']) $(id).onclick = () => { closeToolMenus(); addFolder(); };
  // 도구줄의 '추가 ▾', '재생목록 ▾': 단추 바로 아래에 메뉴를 펼친다. 다시 누르거나 바깥을 누르면 닫는다.
  const TOOL_MENUS = { btnAddMenu: 'addMenu', btnListsMenu: 'listsMenu' };
  function closeToolMenus() {
    for (const [btn, menu] of Object.entries(TOOL_MENUS)) { $(menu).hidden = true; $(btn).classList.remove('open'); }
  }
  function openToolMenu(btn) {
    const menu = $(TOOL_MENUS[btn]), was = !menu.hidden;
    closeToolMenus();
    closeRowMenu();
    if (was) return;
    if (menu.id === 'listsMenu') renderRecent();
    menu.hidden = false;
    $(btn).classList.add('open');
    const r = $(btn).getBoundingClientRect();
    menu.style.top = r.bottom + 6 + 'px';
    menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  }
  for (const btn of Object.keys(TOOL_MENUS)) $(btn).onclick = () => openToolMenu(btn);
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.tbMenu, #btnAddMenu, #btnListsMenu')) closeToolMenus(); });
  window.addEventListener('resize', closeToolMenus);
  $('playlist').addEventListener('scroll', closeToolMenus);
  $('btnSortList').onclick = sortTracks;
  $('btnClearList').onclick = () => removeTracks(playlist.tracks);

  // ---- 저장한 재생목록: 지금 목록을 이름 붙여 저장하고 다시 불러온다 ----
  // 저장 형식: playlists.json = [{ id, name, saved(저장 시각), tracks: [곡 정보] }]. 순서는 불러오기 창에서 끌어서 바꾼다.
  let savedLists = [];
  B.loadPlaylists().then(list => { savedLists = list; showLoadButton(); }).catch(() => {});
  function storeLists(list) {
    savedLists = list;
    B.savePlaylists(list).catch(() => toast('재생목록을 저장하지 못했습니다.'));
    showLoadButton();
    if (!$('plMenu').hidden) renderSaved();
  }
  function showLoadButton() { $('btnLoadList2').hidden = !savedLists.length; }
  const copyTracks = tracks => tracks.map(t => ({ ...t }));
  const listTime = tracks => fmt(tracks.reduce((sum, t) => sum + (t.duration || 0), 0));
  const two = n => String(n).padStart(2, '0');
  const savedDate = ms => { const d = new Date(ms); return `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())}`; };

  // 이름 입력 창. job(name, sure)이 'exists'를 돌려주면 한 번 더 눌러야 덮어쓰고, 'taken'이면 다른 이름을 받는다.
  let nameJob = null, overwrite = null;
  function askName(title, value, okText, job) {
    nameJob = job; overwrite = null;
    $('nameTitle').textContent = title;
    $('nameOk').textContent = $('nameOk').dataset.text = okText;
    $('nameFrom').hidden = true;
    $('nameLabel').textContent = '이름';
    $('nameError').hidden = true;
    $('nameInput').value = value;
    $('nameDialog').hidden = false;
    $('nameInput').focus();
    $('nameInput').select();
  }
  function closeName() { $('nameDialog').hidden = true; nameJob = null; }
  function nameError(text) { $('nameError').textContent = text; $('nameError').hidden = false; }
  $('nameCancel').onclick = closeName;
  $('nameDialog').onclick = e => { if (e.target === $('nameDialog')) closeName(); };
  $('nameInput').oninput = () => { $('nameError').hidden = true; overwrite = null; $('nameOk').textContent = $('nameOk').dataset.text; };
  $('nameForm').onsubmit = e => {
    e.preventDefault();
    const name = $('nameInput').value.trim();
    if (!name) { nameError('이름을 입력해 주세요.'); return; }
    const r = nameJob && nameJob(name, overwrite === name);
    if (r === 'exists') {
      overwrite = name;
      nameError('같은 이름의 재생목록이 있습니다. 한 번 더 누르면 덮어씁니다.');
      $('nameOk').textContent = '덮어쓰기';
      return;
    }
    if (r === 'taken') { nameError('같은 이름의 재생목록이 있습니다.'); return; }
    closeName();
  };

  function saveCurrent() {
    if (!playlist.tracks.length) { toast('저장할 곡이 없습니다. 먼저 곡을 넣어 주세요.'); return; }
    const last = savedLists.find(p => p.id === prefs.lastPlaylist);
    askName('지금 목록을 재생목록으로 저장', last ? last.name : `재생목록 ${savedLists.length + 1}`, '저장', (name, sure) => {
      const same = savedLists.find(p => p.name === name);
      if (same && !sure) return 'exists';
      const entry = { id: same ? same.id : Date.now().toString(36), name, saved: Date.now(), used: Date.now(), tracks: copyTracks(playlist.tracks) };
      storeLists(same ? savedLists.map(p => (p === same ? entry : p)) : [...savedLists, entry]);
      prefs.lastPlaylist = entry.id;
      savePrefs();
      toast(same ? `'${name}'에 덮어썼습니다.` : `'${name}'(으)로 저장했습니다.`);
      return null;
    });
  }
  // 목록을 통째로 바꾼다. 듣던 곡이 새 목록에도 있으면 끊지 않는다. 없으면 새 목록에서 듣던 자리를 잡아 두고 재생은 하지 않는다.
  async function replaceList(tracks) {
    const cur = track();
    selected.clear();
    if (!(cur && tracks.some(t => t.uri === cur.uri)) && folder) closePlaylist();
    await applyTracks(tracks);
    if (!isWide()) show('folders');
  }
  async function loadSaved(p) {
    closeBottom('plMenu');
    const gone = new Set(await B.missingTracks(p.tracks).catch(() => []));
    const tracks = copyTracks(p.tracks.filter(t => !gone.has(t.uri)));
    if (!tracks.length) { toast(`'${p.name}'의 파일을 하나도 찾을 수 없습니다.`); return; }
    const before = playlist.tracks;
    await replaceList(tracks);
    storeLists(savedLists.map(x => (x.id === p.id ? { ...x, used: Date.now() } : x)));
    prefs.lastPlaylist = p.id;
    savePrefs();
    const text = `'${p.name}'을(를) 불러왔습니다.` + (gone.size ? ` 찾을 수 없는 파일 ${gone.size}개는 뺐습니다.` : '');
    if (before.length) toast(text, '되돌리기', () => replaceList(before)); else toast(text);
  }
  function renameSaved(p) {
    askName('이름 바꾸기', p.name, '바꾸기', name => {
      if (name === p.name) return null;
      if (savedLists.some(x => x !== p && x.name === name)) return 'taken';
      storeLists(savedLists.map(x => (x === p ? { ...x, name } : x)));
      return null;
    });
  }
  function deleteSaved(p) {
    const before = savedLists;
    storeLists(savedLists.filter(x => x !== p));
    toast(`'${p.name}'을(를) 지웠습니다.`, '되돌리기', () => storeLists(before));
  }
  // 손잡이(점 6개)를 끌어 순서를 바꾼다. 폰 앱의 재생목록 순서 바꾸기와 같다.
  function sortRows(li, grip, onDrop) {
    grip.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      e.preventDefault(); e.stopPropagation();
      const ul = li.parentNode, rows = [...ul.querySelectorAll('li.plRow')], from = rows.indexOf(li);
      const step = li.getBoundingClientRect().height + 2, startY = e.clientY, startScroll = ul.scrollTop;
      let to = from, raf = 0, lastY = e.clientY;
      grip.setPointerCapture(e.pointerId);
      li.classList.add('dragging');
      const layout = () => {
        const dy = lastY - startY + ul.scrollTop - startScroll;
        to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / step)));
        li.style.transform = `translateY(${dy}px)`;
        rows.forEach((r, k) => {
          if (r === li) return;
          r.style.transform = from < k && k <= to ? `translateY(${-step}px)` : to <= k && k < from ? `translateY(${step}px)` : '';
        });
      };
      const edge = () => {
        const r = ul.getBoundingClientRect();
        const v = lastY < r.top + 40 ? -10 : lastY > r.bottom - 40 ? 10 : 0;
        if (v) { ul.scrollTop += v; layout(); }
        raf = requestAnimationFrame(edge);
      };
      raf = requestAnimationFrame(edge);
      const move = ev => { lastY = ev.clientY; layout(); };
      const end = () => {
        cancelAnimationFrame(raf);
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', end);
        grip.removeEventListener('pointercancel', end);
        li.classList.remove('dragging');
        for (const r of rows) r.style.transform = '';
        if (to !== from) {
          const keep = ul.scrollTop;
          onDrop(from, to);
          $('plList').scrollTop = keep;
        }
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    });
  }
  function renderSaved() {
    const ul = $('plList'), n = savedLists.length;
    ul.textContent = '';
    $('plSub').textContent = n ? `${n}개 · 눌러서 불러오기${n > 1 ? ' · ⠿ 끌어서 순서 변경' : ''}` : '저장한 재생목록이 없습니다.';
    const add = row({ tile: 'plus', name: '지금 목록을 재생목록으로 저장', sub: playlist.tracks.length ? `${playlist.tracks.length}곡 · ${listTime(playlist.tracks)}` : '목록이 비어 있습니다', onTap: saveCurrent });
    add.classList.add('newRow');
    ul.append(add);
    for (const p of savedLists) {
      const li = row({ tile: 'playlist', name: p.name, sub: `${p.tracks.length}곡 · ${listTime(p.tracks)} · ${savedDate(p.saved)} 저장`, onTap: () => loadSaved(p) });
      li.classList.add('plRow');
      li.classList.toggle('on', p.id === prefs.lastPlaylist);
      li.append(action('edit', '이름 바꾸기', () => renameSaved(p)), action('trash', '재생목록 지우기', () => deleteSaved(p)));
      const grip = el('span', 'grip');
      grip.innerHTML = ICONS.grip;
      grip.title = '끌어서 순서 바꾸기';
      grip.setAttribute('aria-label', grip.title);
      li.append(grip);
      sortRows(li, grip, (from, to) => {
        const list = savedLists.slice(), [m] = list.splice(from, 1);
        list.splice(to, 0, m);
        storeLists(list);
      });
      ul.append(li);
    }
  }
  function openSaved() {
    if (compactOn()) return;
    renderSaved();
    $('plMenu').hidden = false;
    $('plList').scrollTop = 0;
  }
  // 재생목록 메뉴의 '최근': 저장하거나 불러온 때가 늦은 것부터 세 개
  function renderRecent() {
    const box = $('recentLists'), list = savedLists.slice().sort((a, b) => (b.used || b.saved) - (a.used || a.saved)).slice(0, 3);
    box.textContent = '';
    $('recentBox').hidden = !list.length;
    for (const p of list) {
      const b = el('button', 'recent');
      b.append(el('span', '', p.name), el('small', '', `${p.tracks.length}곡`));
      b.title = `'${p.name}' 불러오기`;
      b.onclick = () => { closeToolMenus(); loadSaved(p); };
      box.append(b);
    }
  }
  $('btnSaveList').onclick = () => { closeToolMenus(); saveCurrent(); };
  for (const id of ['btnLoadList', 'btnLoadList2']) $(id).onclick = () => { closeToolMenus(); openSaved(); };
  $('plClose').onclick = () => closeBottom('plMenu');
  $('plMenu').onclick = e => { if (e.target === $('plMenu')) closeBottom('plMenu'); };

  // 클릭은 선택, 더블클릭은 재생이다. Ctrl과 Shift로 여러 곡을 고른다.
  let justMoved = false;
  function pick(i, e) {
    const t = playlist.tracks[i];
    if (e.shiftKey && anchor >= 0) {
      const rows = trackRows().map(li => Number(li.dataset.i));
      const a = rows.indexOf(anchor), b = rows.indexOf(i);
      if (a >= 0) { selectOnly(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(n => playlist.tracks[n])); return; }
    }
    anchor = i;
    if (!e.ctrlKey) { selectOnly([t]); return; }
    if (selected.has(t.uri)) selected.delete(t.uri); else selected.add(t.uri);
    markRows();
  }
  $('playlist').addEventListener('click', e => {
    if (justMoved || e.target.closest('.act')) return;
    const head = headOf(e.target), i = rowIndex(e.target);
    if (head) selectOnly(tracksOfHead(head));
    else if (i >= 0) pick(i, e);
    else selectOnly([]);
  });
  $('playlist').addEventListener('dblclick', e => {
    const head = headOf(e.target), i = head ? Number(head.dataset.at) : rowIndex(e.target);
    if (i >= 0 && !e.target.closest('.act')) playFrom(playlist, i);
  });

  // 재생목록 안에서 넣을 자리를 찾아 표시한다. 줄은 위아래로 정렬되어 있어서 반씩 좁혀 찾는다.
  // 폴더 제목 줄과 곡 줄 모두 data-at에 그 자리의 곡 번호가 있다.
  const slotToIndex = slot => { const li = $('playlist').children[slot]; return li ? Number(li.dataset.at) : playlist.tracks.length; };
  function slotAt(y) {
    const rows = $('playlist').children;
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >> 1, r = rows[mid].getBoundingClientRect();
      if (y < r.top + r.height / 2) high = mid; else low = mid + 1;
    }
    return low;
  }
  function showSlot(slot) {
    const ul = $('playlist'), rows = ul.children, box = ul.getBoundingClientRect(), line = $('dropLine');
    const y = slot < rows.length ? rows[slot].getBoundingClientRect().top : rows[rows.length - 1].getBoundingClientRect().bottom;
    line.style.top = Math.min(box.bottom, Math.max(box.top, y)) - 1 + 'px';
    line.style.left = box.left + 12 + 'px';
    line.style.width = box.width - 24 + 'px';
    line.hidden = false;
  }
  function scrollNearEdge(y) {
    const ul = $('playlist'), box = ul.getBoundingClientRect();
    if (y < box.top + EDGE_PX) ul.scrollTop -= SCROLL_STEP;
    else if (y > box.bottom - EDGE_PX) ul.scrollTop += SCROLL_STEP;
  }

  // 끌기: 고른 줄이나 폴더 제목 줄을 끌면 순서를 바꾸고, 고르지 않은 줄이나 빈 곳에서 끌면 사각형으로 범위를 고른다.
  // Ctrl을 누르고 범위를 그리면 이미 고른 곡에 더한다. 검색 중에는 보이는 순서가 전체 순서와 달라서 순서를 바꾸지 않는다.
  let press = null, marqueeFrame = 0;
  $('playlist').addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('.act')) return;
    const head = headOf(e.target), i = rowIndex(e.target), ul = $('playlist');
    if (e.offsetX > ul.clientWidth && e.target === ul) return; // 스크롤바
    const pickedRow = i >= 0 && selected.has(playlist.tracks[i].uri) && !e.shiftKey && !e.ctrlKey;
    const move = !query.trim() && (head || pickedRow);
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, i, head, move, moving: false };
    if (!move) Object.assign(press, { top: e.clientY - ul.getBoundingClientRect().top + ul.scrollTop, base: e.ctrlKey ? new Set(selected) : new Set() });
  });
  $('playlist').addEventListener('pointermove', e => {
    if (!press || e.pointerId !== press.id) return;
    press.cx = e.clientX; press.cy = e.clientY;
    if (!press.moving) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_START_PX) return;
      press.moving = true;
      $('playlist').setPointerCapture(e.pointerId);
      closeRowMenu();
      if (press.head) selectOnly(tracksOfHead(press.head));
      if (!press.move) { $('marquee').hidden = false; marqueeLoop(); }
    }
    if (!press.move) { drawMarquee(); return; }
    scrollNearEdge(e.clientY);
    press.slot = slotAt(e.clientY);
    showSlot(press.slot);
  });
  // 범위 사각형. 끝에 대고 있으면 목록이 굴러가며 계속 넓어진다.
  function marqueeLoop() {
    if (!press || press.move || !press.moving) return;
    scrollNearEdge(press.cy);
    drawMarquee();
    marqueeFrame = requestAnimationFrame(marqueeLoop);
  }
  function drawMarquee() {
    const ul = $('playlist'), box = ul.getBoundingClientRect(), m = $('marquee');
    const y0 = box.top + press.top - ul.scrollTop, y1 = Math.min(box.bottom, Math.max(box.top, press.cy));
    const top = Math.max(box.top, Math.min(y0, y1)), bottom = Math.min(box.bottom, Math.max(y0, y1));
    const left = Math.max(box.left, Math.min(press.x, press.cx)), right = Math.min(box.right, Math.max(press.x, press.cx));
    Object.assign(m.style, { left: left + 'px', top: top + 'px', width: Math.max(0, right - left) + 'px', height: Math.max(0, bottom - top) + 'px' });
    // 줄은 위아래로 정렬되어 있어서 사각형 위쪽에 걸친 줄부터 아래로 훑는다.
    const rows = ul.children, chosen = new Set(press.base), from = Math.min(y0, y1), to = Math.max(y0, y1);
    let first = slotAt(from);
    if (first > 0 && rows[first - 1].getBoundingClientRect().bottom > from) first--;
    for (let n = first; n < rows.length; n++) {
      const li = rows[n], r = li.getBoundingClientRect();
      if (r.top >= to) break;
      if (r.bottom <= from) continue;
      // 접힌 폴더는 제목 줄에 걸치면 안의 곡을 모두 고른다.
      const tracks = li.dataset.i !== undefined ? [playlist.tracks[li.dataset.i]] : li.classList.contains('closed') ? tracksOfHead(li) : [];
      for (const t of tracks) chosen.add(t.uri);
    }
    selected.clear();
    for (const uri of chosen) selected.add(uri);
    markRows();
  }
  function endPress(e, cancelled) {
    if (!press || e.pointerId !== press.id) return;
    const done = press;
    press = null;
    if (!done.moving) return;
    $('dropLine').hidden = $('marquee').hidden = true;
    cancelAnimationFrame(marqueeFrame);
    justMoved = true;
    setTimeout(() => { justMoved = false; }, 60); // 끌기를 끝낸 자리의 클릭이 선택을 바꾸지 않게 한다.
    if (!done.move) { const first = playlist.tracks.findIndex(t => selected.has(t.uri)); if (first >= 0) anchor = first; return; }
    if (!cancelled) moveSelected(slotToIndex(done.slot));
  }
  $('playlist').addEventListener('pointerup', e => endPress(e, false));
  $('playlist').addEventListener('pointercancel', e => endPress(e, true));

  // 탐색기에서 끌어다 놓기. 목록 위에 놓으면 그 자리에, 다른 곳에 놓으면 맨 뒤에 넣는다.
  const carriesFiles = e => [...e.dataTransfer.types].includes('Files');
  function dropSlot(e) {
    const ul = $('playlist');
    return ul.contains(e.target) && !query.trim() && ul.children.length ? slotAt(e.clientY) : null;
  }
  function endDrag() { document.body.classList.remove('dropping'); $('dropLine').hidden = true; }
  document.addEventListener('dragover', e => {
    e.preventDefault();
    if (!carriesFiles(e)) return;
    e.dataTransfer.dropEffect = 'copy';
    document.body.classList.add('dropping');
    const slot = dropSlot(e);
    if (slot === null) { $('dropLine').hidden = true; return; }
    scrollNearEdge(e.clientY);
    showSlot(slot);
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) endDrag(); });
  document.addEventListener('drop', e => {
    e.preventDefault();
    const slot = dropSlot(e);
    endDrag();
    addPaths([...e.dataTransfer.files].map(f => B.pathOf(f)).filter(Boolean), { at: slot === null ? undefined : slotToIndex(slot) });
  });

  // 오른쪽 클릭 메뉴
  let menuTrack = null, menuFolder = null;
  function closeRowMenu() { $('rowMenu').hidden = true; }
  $('playlist').addEventListener('contextmenu', e => {
    const head = headOf(e.target), i = rowIndex(e.target);
    if (!head && i < 0) return;
    e.preventDefault();
    menuTrack = head ? tracksOfHead(head)[0] : playlist.tracks[i];
    if (head) selectOnly(tracksOfHead(head));
    else if (!selected.has(menuTrack.uri)) { anchor = i; selectOnly([menuTrack]); }
    // 폴더 줄에서는 그 폴더의 북마크, 폴더 안의 트랙 줄에서는 그 트랙의 북마크를 내보낸다. 트랙이 하나뿐인 폴더는 폴더 줄이 없어서 트랙 줄에서 연다.
    const alone = !head && !e.target.closest('li').classList.contains('inGroup');
    menuFolder = !head && !alone ? null : {
      name: head && head.classList.contains('subGroup') ? menuTrack.subdir.split('/').pop() : menuTrack.place,
      tracks: head ? tracksOfHead(head) : [menuTrack], scopeLabel: '이 폴더',
    };
    {
      const count = menuFolder ? folderMarks(menuFolder).length : marks().filter(m => sameTrack(menuTrack, m)).length;
      $('rowMarks').textContent = count ? `북마크 내보내기 (${count}개)` : '북마크 없음';
      $('rowMarks').disabled = !count;
    }
    const menu = $('rowMenu');
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 8) + 'px';
  });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#rowMenu')) closeRowMenu(); });
  $('playlist').addEventListener('scroll', closeRowMenu);
  const fromMenu = run => () => { closeRowMenu(); run(menuTrack); };
  $('rowPlay').onclick = fromMenu(t => playFrom(playlist, playlist.tracks.indexOf(t)));
  $('rowInfo').onclick = fromMenu(openInfo);
  $('rowReveal').onclick = fromMenu(t => B.revealTrack(t.uri).catch(() => toast('파일을 찾을 수 없습니다.')));
  $('rowMarks').onclick = fromMenu(t => (menuFolder ? openExport(menuFolder, 'here') : exportTrack(t)));
  $('rowRemove').onclick = fromMenu(() => removeTracks(selectedTracks()));
  $('rowTags').onclick = fromMenu(() => editSelectedTags());

  // ---- 태그 편집 ----
  // 고른 곡의 태그를 고친다. 여러 폴더의 곡을 함께 고르면 트랙 번호는 폴더마다 1부터 매긴다.
  // ZIP 안의 곡은 고칠 수 없어서 빼고 연다.
  function editSelectedTags() {
    const picked = selectedTracks(), tracks = picked.filter(tagEditable);
    if (!tracks.length) { toast('ZIP 안의 곡은 태그를 고칠 수 없습니다.'); return; }
    if (tracks.length < picked.length) toast(`ZIP 안의 곡 ${picked.length - tracks.length}개는 빼고 엽니다.`);
    const dirs = [...new Set(tracks.map(t => t.dir))];
    const numbers = dirs.length > 1 ? tracks.map(t => {
      const same = tracks.filter(x => x.dir === t.dir);
      return [same.indexOf(t) + 1, same.length];
    }) : null;
    openTagEditor(tracks, dirs.length > 1 ? `폴더 ${dirs.length}개` : tracks[0].place, numbers);
  }
  // 저장한 뒤 목록에 보이는 제목·아티스트·앨범을 새 태그로 바꾸고 재생목록 파일에도 적어 둔다.
  async function refreshTagged(tracks) {
    const uris = new Set(tracks.map(t => t.uri));
    for (const t of playlist.tracks) {
      if (!uris.has(t.uri)) continue;
      const info = await tagsOf(t.uri);
      const value = label => { const x = info && info.tags.find(p => p.label === label); return x ? String(x.value || '') : ''; };
      t.tag = value('제목'); t.artist = value('아티스트'); t.album = value('앨범');
    }
    B.savePlaylist(playlist.tracks).catch(() => {});
    renderPlaylist();
  }

  // 검색은 재생목록을 걸러서 보여 준다.
  function closeSearch() {
    $('searchBar').hidden = true;
    query = '';
    renderPlaylist();
  }
  $('btnSearch').onclick = () => {
    $('searchBar').hidden = false;
    $('searchInput').value = '';
    $('searchInput').focus();
  };
  $('searchClose').onclick = closeSearch;
  $('searchInput').oninput = () => { query = $('searchInput').value; renderPlaylist(); };

  const togglePlay = () => { if (folder) (playing ? B.pause() : B.play()); };
  function openSearch() {
    if (!folder || compactOn()) return;
    if (!$('sheet').hidden && !$('markTools').hidden) { $('markSearch').focus(); $('markSearch').select(); return; } // 북마크 리스트에서는 메모 검색
    show('folders');
    $('btnSearch').click();
  }
  // 재생목록이 보이고 위에 다른 창이 없을 때만 목록 키가 듣는다.
  const listActive = () => !$('folders').hidden && [...document.querySelectorAll('.dim')].every(d => d.hidden);
  const KEYS = {
    ' ': togglePlay,
    ArrowLeft: e => { if (!folder) return; if (e.ctrlKey) prevTrack(); else skipBySide('left'); },
    ArrowRight: e => { if (!folder) return; if (e.ctrlKey) nextTrack(); else skipBySide('right'); },
    ArrowUp: () => setVolume(prefs.volume + 5),
    ArrowDown: () => setVolume(prefs.volume - 5),
    Delete: () => { if (listActive()) removeTracks(selectedTracks()); },
    Enter: () => { const t = selectedTracks()[0]; if (t && listActive()) playFrom(playlist, playlist.tracks.indexOf(t)); },
    b: () => { if (!track()) return; if (compactOn()) quickMark(); else openDialog(); },
    s: () => { if (folder) $('btnSpeed').click(); },
    p: () => { if (!folder || compactOn()) return; if (!isWide() || prefs.playerFolded) expandPlayer(); else foldPlayer(); },
  };
  document.addEventListener('keydown', e => {
    const t = e.target, typing = t.matches('textarea, input:not([type=range])'), key = e.key.toLowerCase();
    if (e.key === 'Escape') { if (typing) t.blur(); goBack(); return; }
    if (e.ctrlKey && key === 'f') { e.preventDefault(); openSearch(); return; }
    if (e.ctrlKey && key === 'o') { e.preventDefault(); addFiles(); return; }
    if (typing || !$('dialog').hidden || !$('nameDialog').hidden || e.altKey || e.metaKey) return;
    if (e.ctrlKey && key === 's') { e.preventDefault(); if (!compactOn()) saveCurrent(); return; }
    if (e.ctrlKey && key === 'l') { e.preventDefault(); openSaved(); return; }
    if (e.ctrlKey && key === 'a') {
      e.preventDefault();
      if (listActive()) selectOnly(query.trim() ? trackRows().map(li => playlist.tracks[li.dataset.i]) : playlist.tracks);
      return;
    }
    if (e.key === 'Enter' && t.closest('button')) return;
    const run = KEYS[e.key.length === 1 ? key : e.key];
    if (!run) return;
    e.preventDefault();
    run(e);
  });
  // 버튼을 누른 뒤 Space가 그 버튼을 다시 누르지 않게 한다.
  document.addEventListener('click', e => { const b = e.target.closest('button, input[type=range]'); if (b) b.blur(); });
  // 아이콘 버튼에 마우스를 올리면 설명이 보인다.
  for (const b of document.querySelectorAll('button[aria-label]')) b.title = b.getAttribute('aria-label');

  B.onMedia(action => {
    if (action === 'play') B.play();
    else if (action === 'pause') B.pause();
    else if (!folder) return;
    else if (action === 'previoustrack') prevTrack();
    else nextTrack();
  });

  // ---- 시스템 글꼴 ----
  // 윈도우에 설치된 기본 글꼴을 쓴다.
  async function applySystemFont() {
    let name = '';
    try {
      const r = await B.getSystemFonts();
      const faces = r.fonts.map(f => new FontFace('DAA System', f.src, { weight: f.weight, unicodeRange: f.range || 'U+0-10FFFF' }));
      for (const face of await Promise.all(faces.map(f => f.load()))) document.fonts.add(face);
      if (faces.length) { name = r.name || ''; systemFontLoaded = true; }
    } catch (e) { name = ''; }
    $('appFont').textContent = `적용된 글꼴: ${name || '윈도우 기본 글꼴'}`;
  }
  applySystemFont();

  // ---- 시작 ----
  function migrateZipUris() {
    const fix = u => (u || '').replace(/^file:.*\/zips\/([0-9a-f]+)\/(\d+\.\w+)$/, 'zipentry://$1/$2');
    save('bookmarks', marks().map(m => ({ ...m, uri: fix(m.uri) })));
    const r = load('resume', {});
    for (const k in r) r[k].uri = fix(r[k].uri);
    save('resume', r);
  }
  async function start() {
    migrateZipUris();
    playlist.tracks = groupedOrder(await B.loadPlaylist().catch(() => []));
    if (playlist.tracks.length) await openFolder(playlist);
    renderPlaylist();
    addPaths(await B.takeOpened(), { play: true });
    setTimeout(() => autoBackup(), 5000);
    setInterval(() => autoBackup(), 36e5); // 며칠씩 켜 두는 PC에서도 정한 날에 백업한다.
  }
  B.appVersion().then(version => { $('appVersion').textContent = `DIV AUDIO APP 버전 ${version}`; });
  start();
})();
