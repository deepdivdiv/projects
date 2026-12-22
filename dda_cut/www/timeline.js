'use strict';
// 타임라인: 위쪽 전체 보기 띠, 눈금, 조각(클립), 자른 곳 표시, 파형, 키프레임/프레임 표시, 재생 위치.
// 휠 = 마우스 위치 기준 확대/축소, Shift+휠 = 좌우 이동, 조각 끝/자른 곳을 끌면 시간 조절, 위 띠를 끌면 보는 곳 이동.

const OV = 12, RULER = 20, EDGE_PX = 7;
const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];

function floorIndex(arr, v) {
  let lo = 0, hi = arr.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}

class Timeline {
  // host: { state(), seek(t), selectAt(t), beginEdge(seg, which), moveEdge(seg, which, t, alt), endEdge() }
  constructor(canvas, host) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.host = host;
    this.duration = 0;
    this.start = 0;
    this.len = 1;
    this.hoverX = null;
    this.drag = null;
    this.w = 0; this.h = 0;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    canvas.addEventListener('mousedown', e => this.onDown(e));
    window.addEventListener('mousemove', e => this.onMove(e));
    window.addEventListener('mouseup', () => this.onUp());
    canvas.addEventListener('mouseleave', () => { this.hoverX = null; this.draw(); });
    this.hatch = this.makeHatch();
    this.resize();
  }

  makeHatch() {
    const p = document.createElement('canvas');
    p.width = p.height = 8;
    const g = p.getContext('2d');
    g.strokeStyle = 'rgba(255,255,255,.10)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, 8); g.lineTo(8, 0); g.stroke();
    return this.ctx.createPattern(p, 'repeat');
  }

  resize() {
    const r = this.c.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.c.width = Math.round(this.w * dpr); this.c.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  get trackTop() { return OV + RULER + 6; }
  get trackBot() { return this.h - 12; }

  setDuration(d) { this.duration = d; this.start = 0; this.len = d || 1; this.draw(); }
  t2x(t) { return (t - this.start) / this.len * this.w; }
  x2t(x) { return Math.min(this.duration, Math.max(0, this.start + x / this.w * this.len)); }
  get minLen() { return Math.min(this.duration || 1, 0.05); }

  setView(start, len) {
    len = Math.min(this.duration || 1, Math.max(this.minLen, len));
    start = Math.min(Math.max(0, start), Math.max(0, this.duration - len));
    this.start = start; this.len = len;
    this.draw();
  }
  zoom(factor, anchor) {
    if (anchor == null) anchor = this.host.state().time;
    const len = Math.min(this.duration, Math.max(this.minLen, this.len * factor));
    const ratio = this.len ? (anchor - this.start) / this.len : 0.5;
    this.setView(anchor - ratio * len, len);
  }
  fit() { this.setView(0, this.duration); }
  follow(t) {
    if (this.len >= this.duration) return;
    if (t < this.start || t > this.start + this.len) this.setView(t - this.len * 0.1, this.len);
  }
  zoomTo(a, b) { const pad = (b - a) * 0.08 + 0.02; this.setView(a - pad, b - a + pad * 2); }

  // ---- 마우스 ----
  pos(e) { const r = this.c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  onWheel(e) {
    e.preventDefault();
    if (!this.duration) return;
    const { x } = this.pos(e);
    const d = e.deltaY || e.deltaX;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.setView(this.start + Math.sign(d) * this.len * 0.12, this.len);
    else this.zoom(d > 0 ? 1.3 : 1 / 1.3, this.x2t(x));
  }

  edgeAt(x) {
    const s = this.host.state();
    let best = null, bestD = EDGE_PX + 1;
    const segs = [...s.segs].sort((a, b) => (b.id === s.cur) - (a.id === s.cur));
    for (const seg of segs) {
      for (const which of ['start', 'end']) {
        const d = Math.abs(this.t2x(seg[which]) - x);
        if (d < bestD - (seg.id === s.cur ? 0.5 : 0)) { best = { seg, which }; bestD = d; }
      }
    }
    return best;
  }

  onDown(e) {
    if (!this.duration || e.button !== 0) return;
    const { x, y } = this.pos(e);
    if (y < OV) { this.drag = { type: 'overview' }; this.panTo(x); return; }
    const edge = y >= this.trackTop - 4 ? this.edgeAt(x) : null;
    if (edge) { this.drag = { type: 'edge', ...edge }; this.host.beginEdge(edge.seg, edge.which); return; }
    this.drag = { type: 'seek' };
    const t = this.x2t(x);
    if (y >= this.trackTop) this.host.selectAt(t);
    this.host.seek(t);
  }

  onMove(e) {
    if (!this.duration) return;
    const { x, y } = this.pos(e);
    const inside = x >= 0 && x <= this.w && y >= 0 && y <= this.h;
    this.hoverX = inside || this.drag ? x : null;
    if (!this.drag) {
      const edge = inside && y >= this.trackTop - 4 ? this.edgeAt(x) : null;
      this.c.style.cursor = edge ? 'ew-resize' : y < OV ? 'grab' : 'crosshair';
      this.draw();
      return;
    }
    if (this.drag.type === 'overview') return this.panTo(x);
    if (x < 0) this.setView(this.start - this.len * 0.02, this.len);
    if (x > this.w) this.setView(this.start + this.len * 0.02, this.len);
    const t = this.x2t(Math.min(this.w, Math.max(0, x)));
    if (this.drag.type === 'edge') this.host.moveEdge(this.drag.seg, this.drag.which, t, e.altKey);
    else this.host.seek(t);
  }

  onUp() {
    if (!this.drag) return;
    if (this.drag.type === 'edge') this.host.endEdge();
    this.drag = null;
  }

  panTo(x) { this.setView(x / this.w * this.duration - this.len / 2, this.len); }

  // ---- 그리기 ----
  draw() {
    const g = this.ctx, w = this.w, h = this.h;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#0a0b0f'; g.fillRect(0, 0, w, h);
    if (!this.duration) return;
    const s = this.host.state();
    const top = this.trackTop, bot = this.trackBot, th = bot - top;
    const pxPerSec = w / this.len;

    // 전체 보기 띠
    const k = w / this.duration;
    g.fillStyle = '#121419'; g.fillRect(0, 0, w, OV);
    for (const seg of s.segs) {
      g.fillStyle = seg.enabled === false ? 'rgba(255,255,255,.12)' : seg.color;
      g.globalAlpha = seg.enabled === false ? 1 : 0.75;
      g.fillRect(seg.start * k, 3, Math.max(1, (seg.end - seg.start) * k - 1), OV - 6);
    }
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(139,92,246,.18)'; g.fillRect(this.start * k, 0, Math.max(3, this.len * k), OV);
    g.strokeStyle = '#a78bfa'; g.strokeRect(this.start * k + 0.5, 0.5, Math.max(3, this.len * k) - 1, OV - 1);
    g.fillStyle = '#2dd4bf'; g.fillRect(s.time * k - 0.5, 0, 2, OV);

    // 눈금
    const step = STEPS.find(v => v * pxPerSec >= 100) || STEPS[STEPS.length - 1];
    const ry = OV;
    g.fillStyle = '#0f1116'; g.fillRect(0, ry, w, RULER);
    g.font = '10px Consolas, monospace'; g.textBaseline = 'middle';
    const first = Math.floor(this.start / step) * step;
    for (let t = first; t <= this.start + this.len + step; t += step) {
      const x = Math.round(this.t2x(t)) + 0.5;
      g.fillStyle = '#4a5263'; g.fillRect(x - 0.5, ry + RULER - 8, 1, 8);
      g.fillStyle = 'rgba(255,255,255,.035)'; g.fillRect(x - 0.5, top, 1, th);
      g.fillStyle = '#7c8596'; g.fillText(Naming.formatShort(Math.max(0, t), step), x + 4, ry + 8);
      for (let n = 1; n < 4; n++) {
        const sx = Math.round(this.t2x(t + step * n / 4)) + 0.5;
        g.fillStyle = '#2b303b'; g.fillRect(sx - 0.5, ry + RULER - 4, 1, 4);
      }
    }

    // 프레임 눈금 (아주 확대했을 때)
    const frames = s.frames;
    if (frames && frames.length) {
      const a = Math.max(0, floorIndex(frames, this.start)), b = floorIndex(frames, this.start + this.len);
      if (b - a < w / 6) {
        g.fillStyle = 'rgba(255,255,255,.22)';
        for (let i = a; i <= b; i++) g.fillRect(Math.round(this.t2x(frames[i])), ry + RULER - 3, 1, 3);
      }
    }

    // 조각 (클립)
    s.segs.forEach((seg, i) => {
      const x1 = this.t2x(seg.start), x2 = this.t2x(seg.end);
      if (x2 < -4 || x1 > w + 4) return;
      const isCur = seg.id === s.cur, off = seg.enabled === false;
      const cx = x1 + 1, cw = Math.max(1, x2 - x1 - 2);
      g.beginPath(); g.roundRect(cx, top, cw, th, Math.min(7, cw / 2));
      if (off) {
        g.fillStyle = '#15171d'; g.fill();
        g.fillStyle = this.hatch; g.fill();
        g.strokeStyle = 'rgba(255,255,255,.18)'; g.setLineDash([4, 3]); g.lineWidth = 1; g.stroke(); g.setLineDash([]);
      } else {
        const grad = g.createLinearGradient(0, top, 0, bot);
        grad.addColorStop(0, hexA(seg.color, isCur ? 0.42 : 0.28));
        grad.addColorStop(1, hexA(seg.color, isCur ? 0.18 : 0.1));
        g.fillStyle = grad; g.fill();
        g.strokeStyle = isCur ? '#ffffff' : hexA(seg.color, 0.85); g.lineWidth = isCur ? 2 : 1.2; g.stroke(); g.lineWidth = 1;
      }
      // 무손실 자르기에서 실제로 앞 키프레임부터 잘리는 부분
      if (s.actualStart && !off) {
        const real = s.actualStart(seg);
        if (real < seg.start - 1e-4) {
          const rx = this.t2x(real);
          g.fillStyle = 'rgba(251,191,36,.16)'; g.fillRect(rx, top, x1 - rx, th);
          g.strokeStyle = 'rgba(251,191,36,.85)'; g.setLineDash([3, 3]);
          g.beginPath(); g.moveTo(Math.round(rx) + 0.5, top); g.lineTo(Math.round(rx) + 0.5, bot); g.stroke(); g.setLineDash([]);
        }
      }
      // 이름표
      if (cw > 26) {
        g.save(); g.beginPath(); g.rect(cx, top, cw, th); g.clip();
        const label = `${i + 1}${seg.label ? '  ' + seg.label : ''}${off ? '  (제외)' : ''}`;
        g.font = 'bold 11px "Malgun Gothic", sans-serif';
        const tw = g.measureText(label).width + 12;
        const lx = Math.max(cx, 0) + 5;
        g.fillStyle = off ? 'rgba(255,255,255,.12)' : seg.color;
        g.beginPath(); g.roundRect(lx, top + 5, tw, 17, 5); g.fill();
        g.fillStyle = off ? '#aab1bf' : '#0b0c10'; g.textBaseline = 'middle';
        g.fillText(label, lx + 6, top + 14);
        g.restore();
      }
      // 끝 손잡이
      if (cw > 10) {
        g.fillStyle = isCur ? '#fff' : 'rgba(255,255,255,.45)';
        const my = top + th / 2 + 6;
        g.beginPath(); g.roundRect(cx + 3, my - 8, 3, 16, 1.5); g.fill();
        g.beginPath(); g.roundRect(cx + cw - 6, my - 8, 3, 16, 1.5); g.fill();
      }
    });

    // 파형 (조각 위에 그린다)
    const wf = s.waveform;
    if (wf && wf.peaks.length) {
      const mid = top + 26 + (th - 26) / 2, amp = (th - 26) / 2 - 3;
      g.fillStyle = 'rgba(221,214,254,.42)';
      for (let x = 0; x < w; x++) {
        const a = Math.floor(this.x2t(x) * wf.pps), b = Math.max(a + 1, Math.floor(this.x2t(x + 1) * wf.pps));
        let m = 0;
        for (let i = a; i < b && i < wf.peaks.length; i++) if (wf.peaks[i] > m) m = wf.peaks[i];
        if (m) { const v = Math.max(0.5, m / 255 * amp); g.fillRect(x, mid - v, 1, v * 2); }
      }
    }

    // 자른 곳 (이웃한 두 조각이 맞닿은 곳)
    for (let i = 0; i + 1 < s.segs.length; i++) {
      const a = s.segs[i], b = s.segs[i + 1];
      if (Math.abs(a.end - b.start) > 1e-4) continue;
      const x = Math.round(this.t2x(b.start)) + 0.5;
      if (x < -10 || x > w + 10) continue;
      g.strokeStyle = '#2dd4bf'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, top - 4); g.lineTo(x, bot + 4); g.stroke(); g.lineWidth = 1;
      g.fillStyle = '#2dd4bf';
      g.beginPath(); g.arc(x, top - 2, 7, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#0b0c10'; g.font = 'bold 9px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('✂', x, top - 2); g.textAlign = 'left';
    }

    // 키프레임 (아래쪽 작은 마름모)
    const kf = s.keyframes;
    if (kf && kf.length) {
      const a = Math.max(0, floorIndex(kf, this.start)), b = floorIndex(kf, this.start + this.len);
      if (b - a < w / 4) {
        g.fillStyle = '#5eead4';
        for (let i = a; i <= b; i++) {
          const x = Math.round(this.t2x(kf[i])), y = bot + 6;
          g.beginPath(); g.moveTo(x, y - 3); g.lineTo(x + 3, y); g.lineTo(x, y + 3); g.lineTo(x - 3, y); g.fill();
        }
      }
    }

    // 마우스 위치
    if (this.hoverX != null && this.hoverX >= 0 && this.hoverX <= w && !this.drag) {
      g.fillStyle = 'rgba(255,255,255,.3)'; g.fillRect(Math.round(this.hoverX), ry, 1, bot - ry);
    }
    if (this.hoverX != null && this.hoverX >= 0 && this.hoverX <= w) {
      const t = this.x2t(this.hoverX);
      bubble(g, Naming.formatTime(t), this.hoverX, bot - 12, w, 'rgba(20,22,28,.92)', '#e8eaf0');
    }

    // 재생 위치
    const px = Math.round(this.t2x(s.time)) + 0.5;
    if (px >= -1 && px <= w + 1) {
      g.strokeStyle = '#f8fafc'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(px, ry); g.lineTo(px, bot + 10); g.stroke(); g.lineWidth = 1;
      bubble(g, Naming.formatTime(s.time), px, ry + RULER / 2, w, '#f8fafc', '#0b0c10');
    }
  }
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}
function bubble(g, text, x, y, w, bg, fg) {
  g.font = 'bold 10.5px Consolas, monospace';
  const tw = g.measureText(text).width + 12;
  const lx = Math.min(w - tw - 1, Math.max(1, x - tw / 2));
  g.fillStyle = bg; g.beginPath(); g.roundRect(lx, y - 8, tw, 16, 8); g.fill();
  g.fillStyle = fg; g.textBaseline = 'middle'; g.fillText(text, lx + 6, y + 0.5);
}

window.Timeline = Timeline;
window.floorIndex = floorIndex;
