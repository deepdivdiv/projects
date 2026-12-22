'use strict';
// 실제 Electron 앱을 띄워 구간을 찍고 내보내기까지 해 본다. (먼저 npm test로 test/tmp 시험 영상을 만든다)
// node test/e2e.js   — puppeteer-core가 필요하다 (PUPPETEER_CORE 환경 변수로 경로 지정 가능)
const { spawn } = require('child_process');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core');
const ff = require('../src/ffmpeg');

const TMP = path.join(__dirname, 'tmp');
const SRC = path.join(TMP, "시험 영상's.mp4");
const OUT = path.join(TMP, 'e2e');
const SHOTS = path.join(TMP, 'shots');
const EXE = path.resolve(__dirname, '../node_modules/electron/dist/electron.exe');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  for (const d of [OUT, SHOTS, path.join(TMP, 'data')]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  const env = { ...process.env, DDA_DATA_DIR: path.join(TMP, 'data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(EXE, ['--remote-debugging-port=9333', path.resolve(__dirname, '..'), SRC], { env, stdio: 'ignore' });
  let browser, page;
  try {
    for (let n = 0; n < 80 && !browser; n++) { await sleep(250); browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }).catch(() => null); }
    for (let n = 0; n < 80 && !page; n++) { await sleep(250); page = (await browser.pages()).find(p => p.url().endsWith('index.html')); }
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const val = sel => page.$eval(sel, e => e.value);
    const txt = sel => page.$eval(sel, e => e.textContent);
    const until = async (fn, what) => { for (let n = 0; n < 120; n++) { if (await fn()) return; await sleep(250); } throw new Error('시간 초과: ' + what); };
    const goto = async t => { await page.click('#curTime', { clickCount: 3 }); await page.keyboard.type(t); await page.keyboard.press('Enter'); await sleep(150); };
    const press = async code => { await page.keyboard.press(code); await sleep(120); };

    await until(async () => (await txt('#fileInfo')).includes('시험 영상'), '파일 열기');
    await until(async () => (await txt('#status')).includes('키프레임 10개'), '키프레임 분석');
    await sleep(600);
    await page.screenshot({ path: path.join(SHOTS, '1-open.png') });

    // 처음에는 전체가 조각 1개
    assert.strictEqual(await page.$$eval('.seg', r => r.length), 1);
    // 2.5초에서 C → 키프레임 맞춤으로 2초에서 잘린다, 5초에서 또 C
    await goto('2.5'); await press('KeyC');
    assert.strictEqual(await val('#curTime'), '00:00:02.000');
    await goto('5'); await press('KeyC');
    assert.strictEqual(await page.$$eval('.seg', r => r.length), 3);
    assert.strictEqual(await val('#segStart'), '00:00:05.000');
    // 프레임 이동: → 두 번 = 0.08초, 다음 키프레임 (.)
    await press('ArrowRight'); await press('ArrowRight');
    assert.strictEqual(await val('#curTime'), '00:00:05.080');
    await press('Period');
    assert.strictEqual(await val('#curTime'), '00:00:06.000');
    // ] 로 마지막 조각 끝을 8.4초로, 이름 붙이기
    await goto('8.4'); await press('BracketRight');
    assert.strictEqual(await val('#segEnd'), '00:00:08.400');
    await page.click('.seg.cur .label'); await page.keyboard.type('인트로'); await page.keyboard.press('Enter');
    // 자르기와 되돌리기
    await goto('7'); await press('KeyC');
    assert.strictEqual(await page.$$eval('.seg', r => r.length), 4);
    await page.keyboard.down('Control'); await press('KeyZ'); await page.keyboard.up('Control');
    assert.strictEqual(await page.$$eval('.seg', r => r.length), 3);
    // 첫 조각은 빼기(E)
    await press('ArrowUp'); await press('ArrowUp'); await press('KeyE');
    assert.strictEqual(await page.$$eval('.seg.off', r => r.length), 1);
    // Shift+→ 는 설정한 단위(기본 1분)만큼, 파일 끝에서 멈춘다
    await press('Home'); await page.keyboard.down('Shift'); await press('ArrowRight'); await page.keyboard.up('Shift');
    assert.strictEqual(await val('#curTime'), '00:00:10.000');
    await page.screenshot({ path: path.join(SHOTS, '2-segments.png') });

    // 내보내기 대화상자: 원본 형식, 저장 폴더는 설정값으로 바꿔 둔다
    await page.evaluate(o => { Object.assign(settings, { outDirMode: 'custom', outDir: o }); }, OUT); // eslint-disable-line no-undef
    // 같은 파일을 다시 열면 자동 저장된 구간이 돌아와야 한다
    await sleep(900);
    await page.evaluate(f => { openFile(f); }, SRC); // eslint-disable-line no-undef
    await sleep(500);
    await until(async () => (await page.$$eval('.seg', r => r.length)) === 3, '자동 저장된 조각 복원');
    assert.strictEqual(await page.$eval('.seg:nth-child(3) .label', e => e.value), '인트로');
    await until(async () => (await txt('#status')).includes('키프레임 10개'), '키프레임 분석 2');

    await page.keyboard.down('Control'); await press('KeyE'); await page.keyboard.up('Control');
    await page.waitForSelector('.modal #xNames');
    const names = await page.$$eval('#xNames input', l => l.map(i => i.value));
    assert.deepStrictEqual(names, ["시험 영상's-1", "시험 영상's-2-인트로"].map(n => n.replace('-1', '-01').replace('-2-', '-02-')));
    await page.screenshot({ path: path.join(SHOTS, '3-export.png') });
    await page.click('.modal .foot button.primary');
    await until(async () => (await page.$('#pText')) && (await txt('#pText')).startsWith('완료'), '원본 형식 내보내기');
    await page.screenshot({ path: path.join(SHOTS, '4-done.png') });
    await page.click('#pCancel'); // 닫기

    // MP3로, 합치기
    await page.keyboard.down('Control'); await press('KeyE'); await page.keyboard.up('Control');
    await page.waitForSelector('.modal #xNames');
    await page.click('input[name=fmt][value=mp3]');
    await page.click('input[name=merge][value="1"]');
    await sleep(100);
    await page.screenshot({ path: path.join(SHOTS, '5-export-mp3.png') });
    await page.click('.modal .foot button.primary');
    await until(async () => (await page.$('#pText')) && (await txt('#pText')).startsWith('완료'), 'mp3 합치기');
    await page.click('#pCancel');

    const files = fs.readdirSync(OUT).sort();
    console.log('만든 파일:', files);
    assert.deepStrictEqual(files, ["시험 영상's-01.mp4", "시험 영상's-02-인트로.mp4", "시험 영상's-합본.mp3"]);
    const a = await ff.probe(path.join(OUT, files[0]));
    const b = await ff.probe(path.join(OUT, files[1]));
    const m = await ff.probe(path.join(OUT, files[2]));
    console.log('길이:', a.duration, b.duration, m.duration);
    assert.ok(Math.abs(a.duration - 3) < 0.15);
    assert.ok(Math.abs(b.duration - 3.4) < 0.15);
    assert.ok(Math.abs(m.duration - 6.4) < 0.1);
    // 소리 파일 열기: 파형이 나오고, [ 로 시작점을 찍으면 키프레임 맞춤 없이 그 자리
    await page.evaluate(f => { openFile(f); }, path.join(OUT, files[2])); // eslint-disable-line no-undef
    await until(async () => (await txt('#fileInfo')).includes('합본'), '소리 파일 열기');
    await until(async () => (await txt('#status')) === '', '파형');
    await goto('1.234'); await press('BracketLeft');
    assert.strictEqual(await val('#segStart'), '00:00:01.234');
    await page.screenshot({ path: path.join(SHOTS, '6-audio.png') });
    assert.deepStrictEqual(errors, []);
    console.log('E2E 통과');
  } finally {
    if (browser) await browser.disconnect().catch(() => {});
    child.kill();
  }
})().catch(e => { console.error('E2E 실패:', e); process.exitCode = 1; });
