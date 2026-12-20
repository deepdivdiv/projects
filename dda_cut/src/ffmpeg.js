'use strict';
// ffmpeg/ffprobe로 하는 일: 정보 읽기, 키프레임 찾기, 파형 만들기, 구간 내보내기, 미리보기용 변환.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 설치본에서는 실행 파일이 app.asar 밖(app.asar.unpacked)에 있다.
const unpacked = p => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const FFMPEG = process.env.DDA_FFMPEG || unpacked(require('ffmpeg-static'));
const FFPROBE = process.env.DDA_FFPROBE || unpacked(require('ffprobe-static').path);

const MP4_LIKE = new Set(['.mp4', '.m4v', '.mov', '.m4a', '.3gp']);
const MKV_LIKE = new Set(['.mkv', '.mka', '.webm']);

class Cancelled extends Error { constructor() { super('취소했습니다.'); this.cancelled = true; } }

// 프로세스를 실행한다. signal로 멈출 수 있다. stdout을 직접 받으려면 onStdout을 준다.
function run(bin, args, { onStdout, onLine, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Cancelled());
    const child = spawn(bin, args, { windowsHide: true });
    let out = '', err = '', rest = '';
    const abort = () => child.kill('SIGKILL');
    if (signal) signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => {
      if (onStdout) return onStdout(chunk);
      if (onLine) {
        const lines = (rest + chunk.toString('utf8')).split(/\r?\n/);
        rest = lines.pop();
        for (const line of lines) onLine(line);
        return;
      }
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => { err = (err + chunk.toString('utf8')).slice(-8000); });
    child.on('error', e => { if (signal) signal.removeEventListener('abort', abort); reject(e); });
    child.on('close', code => {
      if (signal) signal.removeEventListener('abort', abort);
      if (onLine && rest) onLine(rest);
      if (signal && signal.aborted) return reject(new Cancelled());
      if (code !== 0) {
        const msg = err.trim().split(/\r?\n/).slice(-6).join('\n') || `종료 코드 ${code}`;
        return reject(new Error(msg));
      }
      resolve({ stdout: out, stderr: err });
    });
  });
}

const rate = r => {
  if (!r) return 0;
  const [a, b] = String(r).split('/').map(Number);
  const v = b ? a / b : a;
  return Number.isFinite(v) && v > 0 && v < 1000 ? v : 0;
};

// ---- 정보 읽기 ----
async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(stdout);
  const fmt = j.format || {};
  const streams = j.streams || [];
  const v = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const durations = streams.map(s => parseFloat(s.duration)).filter(Number.isFinite);
  const duration = parseFloat(fmt.duration) || Math.max(0, ...durations);
  if (!duration) throw new Error('재생 시간을 알 수 없는 파일입니다.');
  const ext = path.extname(file).toLowerCase();
  const stat = fs.statSync(file);
  return {
    path: file,
    name: path.basename(file, path.extname(file)),
    dir: path.dirname(file),
    ext,
    size: stat.size,
    mtime: stat.mtimeMs,
    duration,
    startTime: parseFloat(fmt.start_time) || 0,
    format: fmt.format_name || '',
    formatLong: fmt.format_long_name || '',
    bitRate: Number(fmt.bit_rate) || 0,
    video: v ? {
      index: v.index,
      codec: v.codec_name,
      width: v.width,
      height: v.height,
      fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 30,
      pixFmt: v.pix_fmt,
      bFrames: Number(v.has_b_frames) || 0, // 표시 순서와 디코딩 순서가 다른 정도
    } : null,
    audio: streams.filter(s => s.codec_type === 'audio').map(a => ({
      index: a.index,
      codec: a.codec_name,
      channels: a.channels,
      sampleRate: Number(a.sample_rate) || 0,
      bits: Number(a.bits_per_raw_sample) || Number(a.bits_per_sample) || 0,
      sampleFmt: a.sample_fmt || '',
      lang: (a.tags && a.tags.language) || '',
      title: (a.tags && a.tags.title) || '',
    })),
    subtitles: streams.filter(s => s.codec_type === 'subtitle').length,
  };
}

// ---- 화면 패킷 색인: 패킷 정보만 읽으므로 디코딩보다 훨씬 빠르다. 시간은 파일 시작 기준(초). ----
// keyframes: 키프레임 표시 시각, keyDts: 그 키프레임의 디코딩 시각, frames: 모든 프레임의 표시 시각(정렬)
async function scanVideo(file, streamIndex, startTime, { signal, onProgress } = {}) {
  const keys = [], frames = [];
  let last = Date.now();
  await run(FFPROBE, ['-v', 'error', '-select_streams', String(streamIndex), '-show_entries', 'packet=pts_time,dts_time,flags', '-of', 'csv=p=0', file], {
    signal,
    onLine(line) {
      // 예: 12.345000,12.300000,K__
      if (!line) return;
      const parts = line.split(',');
      const pts = parseFloat(parts[0]), dts = parseFloat(parts[1]);
      const t = Number.isFinite(pts) ? pts : dts;
      if (!Number.isFinite(t)) return;
      frames.push(t - startTime);
      if (parts[parts.length - 1][0] === 'K') keys.push([t - startTime, Number.isFinite(dts) ? dts - startTime : NaN]);
      if (onProgress && Date.now() - last > 700) { last = Date.now(); onProgress(keys.length, t - startTime); }
    },
  });
  keys.sort((a, b) => a[0] - b[0]);
  const uniq = keys.filter((k, i) => i === 0 || k[0] - keys[i - 1][0] > 1e-6);
  return {
    keyframes: Float64Array.from(uniq, k => Math.max(0, k[0])),
    keyDts: Float64Array.from(uniq, k => k[1]),
    frames: Float64Array.from(frames).sort(),
  };
}

// 정렬된 배열에서 v 이하인 마지막 자리 (없으면 -1)
function floorIndex(arr, v) {
  let lo = 0, hi = arr.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) { r = m; lo = m + 1; } else hi = m - 1; }
  return r;
}

// ---- 파형: 소리를 낮은 샘플레이트로 풀어 구간마다 가장 큰 값을 0~255로 모은다. ----
async function waveform(file, streamIndex, duration, { signal, onProgress } = {}) {
  const SR = 8000;
  const pps = Math.max(1, Math.min(100, 3000000 / Math.max(duration, 1))); // 초당 봉우리 개수
  const bucket = Math.max(1, Math.round(SR / pps));
  const peaks = [];
  let count = 0, max = 0, carry = null, samples = 0, last = Date.now();
  await run(FFMPEG, ['-v', 'error', '-nostdin', '-i', file, '-map', `0:${streamIndex}`, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'], {
    signal,
    onStdout(chunk) {
      let buf = chunk;
      if (carry) { buf = Buffer.concat([carry, chunk]); carry = null; }
      const n = buf.length >> 1;
      if (buf.length & 1) carry = buf.subarray(buf.length - 1);
      for (let i = 0; i < n; i++) {
        const v = Math.abs(buf.readInt16LE(i << 1));
        if (v > max) max = v;
        if (++count >= bucket) { peaks.push(Math.min(255, Math.round(Math.sqrt(max / 32768) * 255))); count = 0; max = 0; }
      }
      samples += n;
      if (onProgress && Date.now() - last > 300) { last = Date.now(); onProgress(Math.min(1, samples / SR / duration)); }
    },
  });
  if (count) peaks.push(Math.min(255, Math.round(Math.sqrt(max / 32768) * 255)));
  return { pps: SR / bucket, peaks: Uint8Array.from(peaks) };
}

// ---- 미리보기용 변환: 브라우저가 못 여는 코덱일 때 화면 확인용으로만 쓴다. 자르기는 언제나 원본으로 한다. ----
async function makeProxy(info, out, { signal, onProgress } = {}) {
  const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-i', info.path];
  if (info.video) args.push('-map', `0:${info.video.index}`, '-vf', "scale=-2:'min(720,ih)'", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-g', '12', '-pix_fmt', 'yuv420p');
  if (info.audio.length) args.push('-map', `0:${info.audio[0].index}`, '-c:a', 'aac', '-b:a', '160k', '-ac', '2');
  args.push('-movflags', '+faststart', out);
  try {
    await run(FFMPEG, args, { signal, onLine: progressReader(info.duration, onProgress) });
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  }
  return out;
}

function progressReader(total, onProgress) {
  return line => {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
    if (m && onProgress && total > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / total));
  };
}

// ---- 내보내기 ----
const num = t => Math.max(0, t).toFixed(6);

// 다시 만드는 경우(정확 모드) 화면 코덱을 정한다. 소리와 자막은 그대로 복사한다.
function videoEncoder(ext, codec) {
  if (ext === '.webm') return ['-c:v', 'libvpx-vp9', '-crf', '18', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2'];
  if (codec === 'hevc') return ['-c:v', 'libx265', '-crf', '16', '-preset', 'medium', ...(MP4_LIKE.has(ext) ? ['-tag:v', 'hvc1'] : [])];
  if (ext === '.avi' && codec !== 'h264') return ['-c:v', 'libxvid', '-q:v', '2'];
  return ['-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p'];
}

const EPS = 0.0001;

// 정밀 탐색: 입력 탐색(-i 앞 -ss)은 형식에 따라 더 앞에 설 수 있어 조금 앞에서 읽기 시작하고,
// 출력 쪽 -ss로 ss 이전을 정확히 버린다. (복사하는 소리는 패킷 단위, 다시 만드는 화면은 프레임 단위로 정확)
function preciseInput(file, ss) {
  if (ss <= 0) return ['-i', file];
  const a = Math.max(0, ss - 5);
  return [...(a > 0 ? ['-ss', num(a)] : []), '-i', file, '-ss', num(ss - a)];
}

// 화면이 있는 파일의 구간을 프레임에 맞춘다.
// 시작 = 그 시각에 화면에 보이는 프레임(포함), 끝 = 그 시각에 보이는 프레임(포함하지 않음).
// 그래서 A-B, B-C 구간을 이어 붙이면 빠지거나 겹치는 프레임이 없다.
function alignToFrames(info, index, seg) {
  let start = seg.start, end = seg.end;
  const toEnd = end >= info.duration - 0.0005;
  const f = index && index.frames;
  if (info.video && f && f.length) {
    const si = floorIndex(f, start + EPS);
    start = si < 0 ? 0 : f[si];
    if (!toEnd) {
      const ei = floorIndex(f, end + EPS);
      if (ei >= f.length - 1) return { start, end: info.duration, toEnd: true };
      if (ei >= 0 && f[ei] > start) end = f[ei];
    }
  }
  return { start, end, toEnd };
}

// 무손실로 잘랐을 때 실제로 시작하는 시각 (그 앞의 키프레임). 화면이 없으면 그대로.
function actualCopyStart(index, start) {
  if (!index || !index.keyframes.length) return start;
  return index.keyframes[Math.max(0, floorIndex(index.keyframes, start + EPS))];
}

// 구간 하나를 만드는 ffmpeg 인자. 시간은 파일 시작 기준(초).
function segmentArgs(job, seg, out) {
  const { info, format, cutMode } = job;
  const fps = info.video ? info.video.fps : 0;
  const head = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats'];

  if (format === 'mp3' || format === 'wav') {
    const track = job.audioTrack != null ? job.audioTrack : info.audio[0].index;
    const a = info.audio.find(x => x.index === track) || info.audio[0];
    const codec = format === 'mp3'
      ? ['-c:a', 'libmp3lame', ...(job.mp3Bitrate === 'v0' ? ['-q:a', '0'] : ['-b:a', job.mp3Bitrate || '320k']), '-id3v2_version', '3', '-write_xing', '1']
      : ['-c:a', a.bits > 16 || /s32|flt|dbl/.test(a.sampleFmt) ? 'pcm_s24le' : 'pcm_s16le'];
    // 소리를 다시 만들 때 -ss는 샘플 단위로 정확하다.
    const toEnd = seg.end >= info.duration - 0.0005;
    return [...head, ...(seg.start > 0 ? ['-ss', num(seg.start)] : []), '-i', info.path, ...(toEnd ? [] : ['-t', num(seg.end - seg.start)]),
      '-map', `0:${a.index}`, '-vn', '-sn', '-dn', '-map_metadata', '0', ...codec, out];
  }

  const { start, end, toEnd } = alignToFrames(info, job.index, seg);
  const maps = ['-map', '0:v?', '-map', '0:a?', '-map', '0:s?'];
  if (MKV_LIKE.has(info.ext) && info.ext !== '.webm') maps.push('-map', '0:t?');
  const tail = ['-map_metadata', '0', '-map_chapters', '-1', ...(MP4_LIKE.has(info.ext) ? ['-movflags', '+faststart'] : []), out];

  if (cutMode === 'exact' && info.video) {
    // 정확: 화면만 다시 만든다. 1/4 프레임 앞에서 잘라 시작 프레임을 놓치지 않게 하고, 끝 프레임은 넣지 않는다.
    // 소리·자막은 그대로 복사한다.
    const q = fps ? 0.25 / fps : 0.001;
    const ss = Math.max(0, start - q);
    return [...head, ...preciseInput(info.path, ss), ...(toEnd ? [] : ['-t', num(end - q - ss)]), ...maps,
      ...videoEncoder(info.ext, info.video.codec), '-c:a', 'copy', '-c:s', 'copy', '-avoid_negative_ts', 'make_zero', ...tail];
  }

  // 무손실: 그대로 복사한다.
  const idx = job.index;
  if (!info.video || !idx || !idx.keyframes.length) {
    // 소리만 있는 파일: 소리 패킷은 모두 키프레임이라 그 시점에서 바로 잘린다.
    return [...head, ...preciseInput(info.path, start), ...(toEnd ? [] : ['-t', num(end - start)]),
      ...maps, '-c', 'copy', '-avoid_negative_ts', 'make_zero', ...tail];
  }
  return [...head, ...copyTiming(info, idx, start, end, toEnd), ...maps, '-c', 'copy', '-avoid_negative_ts', 'make_zero', ...tail];
}

// 화면을 그대로 복사할 때의 -ss/-i/-t/-frames 인자. 시작은 start 프레임이거나 바로 앞의 키프레임(K)이다.
// 입력 탐색(-i 앞의 -ss)은 형식에 따라 더 앞 키프레임에 설 수 있으므로 K보다 조금 앞에서 읽기 시작하고,
// 출력 쪽 -ss(디코딩 시각 기준)로 K 이전 패킷을 정확히 버린다.
function copyTiming(info, idx, start, end, toEnd) {
  const fps = info.video.fps;
  const ki = Math.max(0, floorIndex(idx.keyframes, start + EPS));
  const kPts = idx.keyframes[ki];
  let kDts = idx.keyDts[ki];
  if (!Number.isFinite(kDts)) kDts = kPts - (info.video.bFrames || 0) / (fps || 30);
  const a = Math.max(0, kDts - 1);
  const o = kDts - 0.0005 - a;
  const cutFrom = a + Math.max(0, o);
  const timing = [...(a > 0 ? ['-ss', num(a)] : []), '-i', info.path, ...(o > 0 ? ['-ss', num(o)] : [])];
  if (!toEnd) {
    timing.push('-t', num(end - cutFrom));
    // 끝: 디코딩 순서로 자르면 B프레임 때문에 몇 장이 더 붙는다. 표시 시각이 [K, 끝) 안인 프레임 수만큼만 복사한다.
    if (idx.frames && idx.frames.length) {
      const n = floorIndex(idx.frames, end - EPS) - floorIndex(idx.frames, kPts - EPS);
      if (n > 0) timing.push('-frames:v:0', String(n));
    }
  }
  return timing;
}

// ---- 스마트 컷: 찍은 곳 그대로 자르면서 거의 무손실 ----
// 자른 곳 ~ 다음 키프레임 사이 몇 프레임만 같은 코덱으로 아주 높은 화질로 다시 만들고,
// 다음 키프레임부터 끝까지는 원본을 그대로 복사해 이어 붙인다. 소리·자막은 원본 그대로 복사한다.
const SMART_PIX = new Set(['yuv420p', 'yuvj420p', 'yuv422p', 'yuv444p', 'yuv420p10le', 'yuv422p10le']);
function smartEncoder(v) {
  const pix = SMART_PIX.has(v.pixFmt) ? v.pixFmt : 'yuv420p';
  // 매개변수(SPS/PPS)를 프레임마다 넣어 두면 원본 부분과 이어 붙여도 디코더가 바뀐 설정을 읽는다.
  if (v.codec === 'h264') return { bsf: 'h264_mp4toannexb', args: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '10', '-pix_fmt', pix, '-bf', '0', '-x264-params', 'repeat-headers=1'] };
  if (v.codec === 'hevc') return { bsf: 'hevc_mp4toannexb', args: ['-c:v', 'libx265', '-preset', 'medium', '-crf', '12', '-pix_fmt', pix, '-x265-params', 'repeat-headers=1:bframes=0:log-level=error'] };
  return null;
}
// 스마트 컷 계획: 조각을 '다시 만들 부분(enc)'과 '원본 그대로 복사할 부분(copy)'으로 나눈다.
//  - 시작이 키프레임이 아니면: 시작 ~ 다음 키프레임 직전을 다시 만든다.
//  - B프레임이 있는 영상의 끝이 키프레임이 아니면: 마지막 키프레임 ~ 끝을 다시 만든다.
//    (복사로 끝을 자르면 디코딩 순서 때문에 마지막 프레임 하나가 다른 프레임과 뒤바뀔 수 있다)
//  - 그 사이는 원본을 그대로 복사한다.
// mode: 'copy'(전부 복사) | 'smart' | 'exact'(전부 다시 만듦: 키프레임 사이보다 짧거나 지원 안 되는 코덱)
function smartPlan(info, idx, seg) {
  const { start, end, toEnd } = alignToFrames(info, idx, seg);
  const v = info.video, kf = idx.keyframes;
  const whole = { mode: 'exact', start, end, toEnd, pieces: [{ type: 'enc', from: start, to: end, toEnd }] };
  const isKey = t => { const i = floorIndex(kf, t + EPS); return i >= 0 && Math.abs(kf[i] - t) < 0.0005; };
  const si = floorIndex(kf, start + EPS);
  const startKey = isKey(start);
  const headEnd = startKey ? start : kf[si + 1];
  const needTail = !toEnd && (v.bFrames || 0) > 0 && !isKey(end);
  const tailStart = needTail ? kf[floorIndex(kf, end - EPS)] : end;
  if (!smartEncoder(v)) return startKey && !needTail ? { mode: 'copy', start, end, toEnd, pieces: [{ type: 'copy', from: start, to: end, toEnd }] } : whole;
  if (headEnd == null || headEnd >= end - 0.0005 || tailStart <= headEnd + 0.0005) return whole;
  const pieces = [];
  if (!startKey) pieces.push({ type: 'enc', from: start, to: headEnd, toEnd: false });
  pieces.push({ type: 'copy', from: headEnd, to: tailStart, toEnd: !needTail && toEnd });
  if (needTail) pieces.push({ type: 'enc', from: tailStart, to: end, toEnd: false });
  return { mode: pieces.length === 1 ? 'copy' : 'smart', start, end, toEnd, pieces };
}

// 중간 조각(MPEG-TS)은 기본 지연(muxdelay) 없이 0초에서 시작하게 만든다. 안 그러면 화면이 소리보다 늦게 시작한다.
const TS_OUT = ['-avoid_negative_ts', 'make_zero', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts'];
const HEAD = ['-hide_banner', '-nostdin', '-y', '-v', 'error'];
const listLine = f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;

// 한 조각의 화면을 중간 파일(TS) 여러 개로 만든다. 모든 중간 파일은 디코딩 시각이 원본처럼 delay만큼 앞서도록 맞춘다
// (원본을 복사한 부분은 B프레임 때문에 원래 앞서 있다). 그래야 이어 붙인 곳에서 시각이 거꾸로 가지 않는다.
async function videoPieces(job, plan, dir, tag, { signal, onProgress = () => {} }) {
  const { info, index: idx } = job;
  const v = info.video, enc = smartEncoder(v);
  const q = 0.25 / (v.fps || 30);
  const k0 = Math.max(0, floorIndex(idx.keyframes, plan.start + EPS));
  let delay = idx.keyframes[k0] - idx.keyDts[k0];
  if (!Number.isFinite(delay)) delay = (v.bFrames || 0) / (v.fps || 30);
  delay = Math.max(0, Math.min(1, delay));
  const files = [];
  const total = plan.end - plan.start;
  let done = 0;
  for (let i = 0; i < plan.pieces.length; i++) {
    const p = plan.pieces[i];
    const file = path.join(dir, `${tag}-v${i}.ts`);
    const span = p.to - p.from;
    if (p.type === 'enc') {
      const ss = Math.max(0, p.from - q);
      await run(FFMPEG, [...HEAD, '-progress', 'pipe:1', '-nostats', ...preciseInput(info.path, ss), ...(p.toEnd ? [] : ['-t', num(p.to - q - ss)]),
        '-map', `0:${v.index}`, '-an', '-sn', '-dn', ...enc.args, '-fps_mode', 'passthrough',
        ...(delay > 0.0005 ? ['-bsf:v', `setts=dts=PTS-${delay.toFixed(6)}/TB`] : []), ...TS_OUT, file],
      { signal, onLine: progressReader(span, x => onProgress((done + x * span) / total)) });
    } else {
      await run(FFMPEG, [...HEAD, ...copyTiming(info, idx, p.from, p.to, p.toEnd), '-map', `0:${v.index}`, '-c', 'copy', '-bsf:v', enc.bsf, ...TS_OUT, file], { signal });
    }
    done += span;
    onProgress(done / total);
    files.push(file);
  }
  return files;
}

// 한 조각의 소리·자막을 원본 그대로 정밀하게 잘라 둔다 (원본과 같은 형식의 파일로). 없으면 null.
async function otherPiece(job, plan, dir, tag, signal) {
  const { info } = job;
  if (!info.audio.length && !info.subtitles) return null;
  const file = path.join(dir, `${tag}-c${info.ext}`);
  const maps = ['-map', '0:a?', '-map', '0:s?'];
  if (MKV_LIKE.has(info.ext) && info.ext !== '.webm') maps.push('-map', '0:t?');
  await run(FFMPEG, [...HEAD, ...preciseInput(info.path, plan.start), ...(plan.toEnd ? [] : ['-t', num(plan.end - plan.start)]), ...maps,
    '-vn', '-c', 'copy', '-avoid_negative_ts', 'make_zero', file], { signal });
  return file;
}

// 화면 중간 파일들과 소리·자막 파일들을 이어 붙여 out 하나로 묶는다.
async function muxPieces(job, dir, videoFiles, otherFiles, out, signal) {
  const { info } = job;
  const vlist = path.join(dir, 'video.txt');
  fs.writeFileSync(vlist, videoFiles.map(listLine).join('\n'), 'utf8');
  const inputs = ['-f', 'concat', '-safe', '0', '-i', vlist];
  const others = otherFiles.filter(Boolean);
  if (others.length) {
    const olist = path.join(dir, 'other.txt');
    fs.writeFileSync(olist, others.map(listLine).join('\n'), 'utf8');
    inputs.push('-f', 'concat', '-safe', '0', '-i', olist);
  }
  inputs.push('-i', info.path); // 제목 같은 정보만 가져온다
  await run(FFMPEG, [...HEAD, ...inputs, '-map', '0:v:0', ...(others.length ? ['-map', '1:a?', '-map', '1:s?', '-map', '1:t?'] : []),
    '-c', 'copy', '-map_metadata', others.length ? '2' : '1', '-map_chapters', '-1', '-avoid_negative_ts', 'make_zero',
    ...(MP4_LIKE.has(info.ext) ? ['-movflags', '+faststart'] : []), out], { signal });
}

// 조각 하나를 스마트 컷으로 내보낸다. 전부 복사거나 전부 다시 만드는 경우는 일반 방식으로 한다.
async function smartCut(job, seg, out, { signal, onProgress = () => {} }) {
  const plan = smartPlan(job.info, job.index, seg);
  if (plan.mode !== 'smart') {
    const args = segmentArgs({ ...job, cutMode: plan.mode === 'copy' ? 'keyframe' : 'exact' }, seg, out);
    return run(FFMPEG, args, { signal, onLine: progressReader(seg.end - seg.start, onProgress) });
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dda_smart_'));
  try {
    const vf = await videoPieces(job, plan, dir, 's', { signal, onProgress: p => onProgress(p * 0.85) });
    const of = await otherPiece(job, plan, dir, 's', signal);
    await muxPieces(job, dir, vf, [of], out, signal);
    onProgress(1);
  } finally {
    if (!process.env.DDA_KEEP_TEMP) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 스마트 컷으로 여러 조각을 하나로 합친다. 모든 조각을 같은 기준의 중간 파일로 만든 뒤 한 번에 이어 붙인다.
async function smartMerge(job, segs, out, { signal, onProgress = () => {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dda_smart_'));
  try {
    const total = segs.reduce((a, s) => a + (s.end - s.start), 0);
    let done = 0;
    const vf = [], of = [];
    for (let i = 0; i < segs.length; i++) {
      const plan = smartPlan(job.info, job.index, segs[i]);
      if (plan.mode === 'exact' && !smartEncoder(job.info.video)) throw new Error('이 화면 코덱은 스마트 합치기를 지원하지 않습니다. 무손실(키프레임) 방식으로 합치세요.');
      const dur = segs[i].end - segs[i].start;
      onProgress({ index: i, status: 'running', progress: 0, overall: done / total });
      vf.push(...await videoPieces(job, plan, dir, `p${i}`, { signal, onProgress: p => onProgress({ index: i, status: 'running', progress: p, overall: (done + p * dur) / total }) }));
      of.push(await otherPiece(job, plan, dir, `p${i}`, signal));
      done += dur;
      onProgress({ index: i, status: 'done', progress: 1, overall: done / total });
    }
    onProgress({ index: -1, status: 'merging', overall: 1, file: out });
    await muxPieces(job, dir, vf, of, out, signal);
  } finally {
    if (!process.env.DDA_KEEP_TEMP) fs.rmSync(dir, { recursive: true, force: true });
  }
}

const extFor = job => job.format === 'mp3' ? '.mp3' : job.format === 'wav' ? '.wav' : job.info.ext;

// 같은 이름이 있으면 " (1)"을 붙인다. 원본 파일은 어떤 경우에도 덮어쓰지 않는다.
function uniquePath(dir, base, ext, used, overwrite, input) {
  const norm = p => path.resolve(p).toLowerCase();
  for (let i = 0; ; i++) {
    const p = path.join(dir, (i ? `${base} (${i})` : base) + ext);
    const n = norm(p);
    if (used.has(n) || n === norm(input)) continue;
    if (!overwrite && fs.existsSync(p)) continue;
    used.add(n);
    return p;
  }
}

// job: { info, index(scanVideo 결과, 화면이 있으면 필요), segments:[{start,end,name}], outDir,
//        format:'copy'|'mp3'|'wav', cutMode:'smart'|'keyframe'|'exact', mp3Bitrate, audioTrack, merge, mergeName, overwrite }
// onProgress({ index, status, progress, overall, file, error })
async function exportSegments(job, { signal, onProgress = () => {} } = {}) {
  const ext = extFor(job);
  // MP3를 하나로 합칠 때는 구간을 WAV(무손실)로 잘라 이은 뒤 한 번만 MP3로 만든다.
  // 구간마다 MP3로 만들어 이으면 MP3 앞뒤의 빈 소리(인코더 지연) 때문에 이음매가 끊긴다.
  const partJob = job.merge && job.format === 'mp3' ? { ...job, format: 'wav' } : job;
  const partExt = extFor(partJob);
  const segs = job.segments.filter(s => s.end - s.start > 0.0005);
  if (!segs.length) throw new Error('내보낼 구간이 없습니다.');
  if ((job.format === 'mp3' || job.format === 'wav') && !job.info.audio.length) throw new Error('이 파일에는 소리 트랙이 없습니다.');
  fs.mkdirSync(job.outDir, { recursive: true });
  const total = segs.reduce((a, s) => a + (s.end - s.start), 0);
  const used = new Set();
  // 스마트 컷으로 하나로 합치기: 같은 기준의 중간 파일들을 한 번에 이어 붙인다.
  if (job.merge && segs.length > 1 && job.format === 'copy' && job.cutMode === 'smart' && job.info.video && job.index && smartEncoder(job.info.video)) {
    const out = uniquePath(job.outDir, job.mergeName, ext, used, job.overwrite, job.info.path);
    try {
      await smartMerge(job, segs, out, { signal, onProgress: p => onProgress({ ...p, file: out }) });
    } catch (e) {
      fs.rmSync(out, { force: true });
      throw e;
    }
    return [{ index: -1, ok: true, file: out }];
  }
  let workDir = null;
  if (job.merge) workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dda_cut_'));
  const results = [];
  let done = 0;
  try {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const dur = seg.end - seg.start;
      const out = job.merge
        ? path.join(workDir, `part${String(i).padStart(5, '0')}${partExt}`)
        : uniquePath(job.outDir, seg.name, ext, used, job.overwrite, job.info.path);
      onProgress({ index: i, status: 'running', progress: 0, overall: done / total, file: out });
      const report = p => onProgress({ index: i, status: 'running', progress: p, overall: (done + p * dur) / total, file: out });
      try {
        if (partJob.format === 'copy' && partJob.cutMode === 'smart' && job.info.video && job.index) {
          await smartCut(partJob, seg, out, { signal, onProgress: report });
        } else {
          await run(FFMPEG, segmentArgs(partJob, seg, out), { signal, onLine: progressReader(dur, report) });
        }
      } catch (e) {
        fs.rmSync(out, { force: true });
        if (e.cancelled) throw e;
        if (job.merge) throw e;
        results.push({ index: i, ok: false, error: e.message });
        onProgress({ index: i, status: 'error', error: e.message, overall: (done + dur) / total });
        done += dur;
        continue;
      }
      done += dur;
      results.push({ index: i, ok: true, file: out });
      onProgress({ index: i, status: 'done', progress: 1, overall: done / total, file: out });
    }
    if (job.merge) {
      const list = path.join(workDir, 'list.txt');
      fs.writeFileSync(list, results.map(r => `file '${r.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
      const out = uniquePath(job.outDir, job.mergeName, ext, used, job.overwrite, job.info.path);
      onProgress({ index: -1, status: 'merging', overall: 1, file: out });
      try {
        await run(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0',
          ...(job.format === 'mp3' ? ['-c:a', 'libmp3lame', ...(job.mp3Bitrate === 'v0' ? ['-q:a', '0'] : ['-b:a', job.mp3Bitrate || '320k']), '-id3v2_version', '3', '-write_xing', '1'] : ['-c', 'copy']),
          ...(MP4_LIKE.has(ext) ? ['-movflags', '+faststart'] : []), out], { signal });
      } catch (e) {
        fs.rmSync(out, { force: true });
        throw e;
      }
      return [{ index: -1, ok: true, file: out }];
    }
    return results;
  } finally {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { FFMPEG, FFPROBE, run, probe, scanVideo, floorIndex, alignToFrames, actualCopyStart, smartPlan, waveform, makeProxy, exportSegments, segmentArgs, uniquePath, Cancelled };
