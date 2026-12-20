'use strict';
// 실제 ffmpeg로 시험 영상을 만들어 자르고, 결과를 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ff = require('../src/ffmpeg');
const N = require('../www/naming');

const TMP = path.join(__dirname, 'tmp');
const SRC = path.join(TMP, "시험 영상's.mp4"); // 한글, 공백, 작은따옴표가 든 이름도 되는지 본다.
const SRC_MKV = path.join(TMP, 'sample.mkv');
const FPS = 25;

async function framesOf(file) {
  const { stdout } = await ff.run(ff.FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]);
  return Number(stdout.trim());
}
// 복사한 화면 패킷의 해시 목록. 무손실이면 원본의 해당 부분과 똑같아야 한다.
async function packetHashes(file, extra = []) {
  const { stdout } = await ff.run(ff.FFMPEG, ['-v', 'error', ...extra, '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'framemd5', '-']);
  return stdout.split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(l => l.split(',').pop().trim());
}

test.before(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  // 10초, 25fps, 1초마다 키프레임, 사인파 소리
  await ff.run(ff.FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=duration=10:size=320x240:rate=${FPS}`, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
    '-c:v', 'libx264', '-g', String(FPS), '-keyint_min', String(FPS), '-sc_threshold', '0', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', SRC]);
  await ff.run(ff.FFMPEG, ['-v', 'error', '-i', SRC, '-c', 'copy', SRC_MKV]);
});

test('naming: 시간 표기와 읽기', () => {
  assert.strictEqual(N.formatTime(0), '00:00:00.000');
  assert.strictEqual(N.formatTime(150336.587), '41:45:36.587');
  assert.strictEqual(N.formatTime(83.4567), '00:01:23.457');
  assert.strictEqual(N.parseTime('1:02:03.5'), 3723.5);
  assert.strictEqual(N.parseTime('02:03'), 123);
  assert.strictEqual(N.parseTime('123,25'), 123.25);
  assert.strictEqual(N.parseTime('.5'), 0.5);
  assert.ok(Number.isNaN(N.parseTime('1:75')));
  assert.ok(Number.isNaN(N.parseTime('abc')));
});

test('naming: 템플릿', () => {
  const ctx = { name: '영상', index: 2, total: 12, label: '', start: 61.5, end: 70 };
  assert.strictEqual(N.renderName('{파일명}-{번호}-{구간이름}', ctx), '영상-03');
  assert.strictEqual(N.renderName('{파일명}-{번호}-{구간이름}', { ...ctx, label: '인트로' }), '영상-03-인트로');
  assert.strictEqual(N.renderName('{FILENAME}_{START}', ctx), '영상_00.01.01.500');
  assert.strictEqual(N.renderName('{구간이름}', ctx), '영상-03');
  assert.strictEqual(N.sanitize('a/b:c?'), 'a_b_c_');
  assert.strictEqual(N.sanitize('CON'), '_CON');
});

const opened = {};
async function open(file) {
  if (!opened[file]) {
    const info = await ff.probe(file);
    opened[file] = { info, index: await ff.scanVideo(file, info.video.index, info.startTime) };
  }
  return opened[file];
}

test('정보 읽기와 키프레임', async () => {
  const { info, index } = await open(SRC);
  assert.ok(Math.abs(info.duration - 10) < 0.1, `duration ${info.duration}`);
  assert.strictEqual(info.video.fps, FPS);
  assert.strictEqual(info.video.bFrames, 2);
  assert.strictEqual(info.audio.length, 1);
  assert.deepStrictEqual(Array.from(index.keyframes, t => Math.round(t * 1000) / 1000), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.strictEqual(index.frames.length, 10 * FPS);
  assert.strictEqual(ff.actualCopyStart(index, 2.5), 2);
  assert.strictEqual(ff.actualCopyStart(index, 3), 3);
});

for (const [label, file] of [['mp4', SRC], ['mkv', SRC_MKV]]) {
  test(`무손실 자르기(${label}): 키프레임 구간은 원본 패킷과 정확히 같다`, async () => {
    const { info, index } = await open(file);
    const ref = await packetHashes(SRC);
    // 키프레임 번호로 구간을 고른다 (mkv는 화면이 0.023초에서 시작해 키프레임 시각이 조금 다르다)
    for (const [ks, ke] of [[2, 5], [0, 3], [7, 10]]) {
      const s = index.keyframes[ks], e = ke < index.keyframes.length ? index.keyframes[ke] : info.duration;
      const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: true,
        segments: [{ start: s, end: e, name: `copy-${label}-${ks}` }] });
      assert.ok(res[0].ok, res[0].error);
      assert.strictEqual(path.extname(res[0].file), path.extname(file));
      const out = await packetHashes(res[0].file);
      const want = ref.slice(ks * FPS, ke * FPS);
      assert.strictEqual(out.length, want.length, `${ks}-${ke}`);
      assert.deepStrictEqual(out.slice().sort(), want.slice().sort(), `${ks}-${ke}`); // 순서만 B프레임 때문에 다를 수 있다
    }
  });
}

test('무손실 자르기: 키프레임이 아닌 시작은 앞 키프레임부터', async () => {
  const { info, index } = await open(SRC);
  const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: true,
    segments: [{ start: 2.5, end: 4, name: 'copy-2.5' }] });
  assert.strictEqual(await framesOf(res[0].file), 2 * FPS);
});

test('정확 자르기: 키프레임이 아닌 곳도 프레임 단위로 정확하다', async () => {
  const info = await ff.probe(SRC);
  const res = await ff.exportSegments({ info, format: 'copy', cutMode: 'exact', outDir: TMP, overwrite: true,
    segments: [{ start: 2.4, end: 3.0, name: 'exact' }] });
  assert.ok(res[0].ok, res[0].error);
  assert.strictEqual(await framesOf(res[0].file), 15); // 0.6초 × 25fps
});

test('프레임 정렬: 보이는 프레임부터, 끝 프레임은 빼고. 이어진 구간은 빈틈도 겹침도 없다', async () => {
  const { info, index } = await open(SRC);
  // 2.41초에는 2.40 프레임이, 2.73초에는 2.72 프레임이 보인다.
  assert.deepStrictEqual(ff.alignToFrames(info, index, { start: 2.41, end: 2.73 }), { start: 2.4, end: 2.72, toEnd: false });
  const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'exact', outDir: TMP, overwrite: true,
    segments: [{ start: 2.41, end: 2.73, name: 'tile-a' }, { start: 2.73, end: 3.01, name: 'tile-b' }] });
  assert.strictEqual(await framesOf(res[0].file), 8);
  assert.strictEqual(await framesOf(res[1].file), 7);
  // 무손실: 키프레임 2초부터, 3.5초에 보이는 3.48 프레임 직전까지 = 37장
  const res2 = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: true,
    segments: [{ start: 2, end: 3.5, name: 'copy-end-mid' }] });
  assert.strictEqual(await framesOf(res2[0].file), 37);
});

// 디코딩한 화면의 프레임별 해시 (보이는 순서)
async function decodedHashes(file) {
  const { stdout } = await ff.run(ff.FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-']);
  return stdout.split(/\r?\n/).filter(l => l && !l.startsWith('#')).map(l => l.split(',').pop().trim());
}
async function decodeErrors(file) {
  const { stderr } = await ff.run(ff.FFMPEG, ['-v', 'error', '-i', file, '-f', 'null', '-']);
  return stderr.trim();
}

for (const [label, file] of [['mp4', SRC], ['mkv', SRC_MKV]]) {
  test(`스마트 컷(${label}): 찍은 프레임 그대로 자르고, 다음 키프레임부터는 원본과 똑같다`, async () => {
    const { info, index } = await open(file);
    const kf = index.keyframes;
    const seg = { start: kf[2] + 0.4, end: kf[5], name: `smart-${label}` }; // 키프레임 2.0 + 0.4초에서 시작
    assert.strictEqual(ff.smartPlan(info, index, seg).mode, 'smart');
    const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'smart', outDir: TMP, overwrite: true, segments: [seg] });
    assert.ok(res[0].ok, res[0].error);
    const out = res[0].file;
    assert.strictEqual(path.extname(out), path.extname(file));
    assert.strictEqual(await decodeErrors(out), '');
    assert.strictEqual(await framesOf(out), 65); // 2.6초 × 25
    const o = await decodedHashes(out), r = await decodedHashes(SRC);
    assert.strictEqual(o.length, 65);
    assert.deepStrictEqual(o.slice(15), r.slice(75, 125)); // 3초(다음 키프레임)부터 끝까지 원본과 화면이 같다
    const p = await ff.probe(out);
    assert.strictEqual(p.audio.length, 1);
    assert.ok(Math.abs(p.duration - 2.6) < 0.1, `duration ${p.duration}`);
    // 화면과 소리가 같은 때 시작한다 (싱크)
    const { stdout } = await ff.run(ff.FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,start_time', '-of', 'csv=p=0', out]);
    const st = Object.fromEntries(stdout.trim().split(/\s+/).map(l => l.split(',')).map(([k, v]) => [k, parseFloat(v)]));
    assert.ok(Math.abs(st.video - st.audio) < 0.05, `start video ${st.video} audio ${st.audio}`);

    // 끝도 키프레임이 아니면(B프레임 영상): 앞뒤 몇 프레임만 다시 만들고 가운데는 원본 그대로
    const seg2 = { start: kf[2] + 0.4, end: kf[4] + 0.6, name: `smart2-${label}` };
    assert.deepStrictEqual(ff.smartPlan(info, index, seg2).pieces.map(p => p.type), ['enc', 'copy', 'enc']);
    const res2 = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'smart', outDir: TMP, overwrite: true, segments: [seg2] });
    assert.strictEqual(await decodeErrors(res2[0].file), '');
    const o2 = await decodedHashes(res2[0].file);
    assert.strictEqual(o2.length, 55); // 2.2초 × 25
    assert.deepStrictEqual(o2.slice(15, 40), r.slice(75, 100)); // 3~4초는 원본과 같다
  });
}

test('스마트 컷: 시작이 키프레임이면 그냥 복사, 키프레임 사이보다 짧으면 정확 모드', async () => {
  const { info, index } = await open(SRC);
  assert.strictEqual(ff.smartPlan(info, index, { start: 3, end: 5 }).mode, 'copy');
  assert.strictEqual(ff.smartPlan(info, index, { start: 2.4, end: 2.8 }).mode, 'exact');
  const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'smart', outDir: TMP, overwrite: true,
    segments: [{ start: 3, end: 5, name: 'smart-copy' }, { start: 2.4, end: 2.8, name: 'smart-short' }] });
  assert.deepStrictEqual(await packetHashes(res[0].file).then(h => h.sort()), (await packetHashes(SRC)).slice(75, 125).sort());
  assert.strictEqual(await framesOf(res[1].file), 10);
});

test('스마트 컷: 여러 조각을 하나로 합쳐도 깨지지 않는다', async () => {
  const { info, index } = await open(SRC);
  const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'smart', outDir: TMP, overwrite: true, merge: true, mergeName: 'smart-merged',
    segments: [{ start: 2.4, end: 5, name: 'a' }, { start: 6, end: 7.2, name: 'b' }, { start: 7.6, end: 9.2, name: 'c' }] });
  const out = res[0].file;
  assert.strictEqual(await decodeErrors(out), '');
  assert.strictEqual(await framesOf(out), 65 + 30 + 40);
  const o = await decodedHashes(out), r = await decodedHashes(SRC);
  assert.strictEqual(o.length, 135);
  assert.deepStrictEqual(o.slice(15, 65), r.slice(75, 125)); // 첫 조각의 3~5초는 원본과 같다
  assert.deepStrictEqual(o.slice(65, 90), r.slice(150, 175)); // 둘째 조각의 6~7초도 같다
  assert.deepStrictEqual(o.slice(105, 130), r.slice(200, 225)); // 셋째 조각의 8~9초도 같다
});

test('MP3와 WAV로 내보내기', async () => {
  const info = await ff.probe(SRC);
  const res = await ff.exportSegments({ info, format: 'mp3', mp3Bitrate: '320k', outDir: TMP, overwrite: true,
    segments: [{ start: 1.25, end: 4.25, name: 'sound' }] });
  const mp3 = await ff.probe(res[0].file);
  assert.strictEqual(mp3.ext, '.mp3');
  assert.strictEqual(mp3.audio[0].codec, 'mp3');
  assert.ok(Math.abs(mp3.duration - 3) < 0.06, `mp3 duration ${mp3.duration}`);
  const res2 = await ff.exportSegments({ info, format: 'wav', outDir: TMP, overwrite: true, segments: [{ start: 1.25, end: 4.25, name: 'sound' }] });
  const wav = await ff.probe(res2[0].file);
  assert.ok(Math.abs(wav.duration - 3) < 0.002, `wav duration ${wav.duration}`);
});

test('여러 구간을 하나로 합치기, 이름이 겹치면 번호 붙이기', async () => {
  const { info, index } = await open(SRC);
  const res = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: false, merge: true, mergeName: 'merged',
    segments: [{ start: 1, end: 3, name: 'a' }, { start: 6, end: 8, name: 'b' }] });
  assert.strictEqual(await framesOf(res[0].file), 4 * FPS);
  const res2 = await ff.exportSegments({ info, index, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: false,
    segments: [{ start: 0, end: 1, name: 'same' }, { start: 1, end: 2, name: 'same' }] });
  assert.deepStrictEqual(res2.map(r => path.basename(r.file)), ['same.mp4', 'same (1).mp4']);
  // MP3 합치기: 한 번에 인코딩하므로 이음매에 빈 소리가 끼지 않아 길이가 구간 합과 같다
  const res3 = await ff.exportSegments({ info, index, format: 'mp3', mp3Bitrate: '192k', outDir: TMP, overwrite: true, merge: true, mergeName: 'merged-mp3',
    segments: [{ start: 1, end: 2, name: 'a' }, { start: 3, end: 4.5, name: 'b' }, { start: 6, end: 8, name: 'c' }] });
  const m = await ff.probe(res3[0].file);
  assert.strictEqual(m.audio[0].codec, 'mp3');
  // MP3 한 번 인코딩의 기본 오차(약 0.05초)만 있고, 이음매마다 늘지 않는다.
  assert.ok(Math.abs(m.duration - 4.5) < 0.06, `merged mp3 ${m.duration}`);
});

test('원본 파일은 덮어쓰지 않는다', async () => {
  const info = await ff.probe(SRC);
  const res = await ff.exportSegments({ info, format: 'copy', cutMode: 'keyframe', outDir: TMP, overwrite: true,
    segments: [{ start: 0, end: 1, name: info.name }] });
  assert.notStrictEqual(path.resolve(res[0].file), path.resolve(SRC));
  assert.ok(Math.abs((await ff.probe(SRC)).duration - 10) < 0.1);
});

test('취소하면 만들던 파일을 지운다', async () => {
  const info = await ff.probe(SRC);
  const ac = new AbortController();
  const p = ff.exportSegments({ info, format: 'copy', cutMode: 'exact', outDir: TMP, overwrite: true, segments: [{ start: 0, end: 10, name: 'cancel-me' }] },
    { signal: ac.signal, onProgress: () => ac.abort() });
  await assert.rejects(p, e => e.cancelled);
  assert.ok(!fs.existsSync(path.join(TMP, 'cancel-me.mp4')));
});
