'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ff = require('./src/ffmpeg');

const APP_ID = 'com.dda.cut';
const MEDIA_EXT = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts', 'm2ts', 'mts', 'flv', 'wmv', 'mpg', 'mpeg', '3gp', 'ogv',
  'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'wma', 'mka'];

app.setAppUserModelId(APP_ID);
if (process.env.DDA_DATA_DIR) app.setPath('userData', process.env.DDA_DATA_DIR); // 시험용
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
// 지금 열린 파일의 상태. 화면 패킷 색인(index)은 무손실 자르기에 꼭 필요하다.
const cur = { info: null, index: null, scan: Promise.resolve(null), scanAbort: null, waveAbort: null, proxyAbort: null, exportAbort: null };

const send = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send('event', name, data); };
const dataPath = (...p) => path.join(app.getPath('userData'), ...p);
const keyOf = info => crypto.createHash('sha1').update(`${info.path.toLowerCase()}|${info.size}|${Math.round(info.mtime)}`).digest('hex').slice(0, 20);

function abort(name) {
  if (cur[name]) { cur[name].abort(); cur[name] = null; }
}

const api = {
  async pickFile() {
    const r = await dialog.showOpenDialog(win, {
      title: '파일 열기',
      properties: ['openFile'],
      filters: [{ name: '영상·음악 파일', extensions: MEDIA_EXT }, { name: '모든 파일', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  },

  async pickDir(defaultPath) {
    const r = await dialog.showOpenDialog(win, { title: '저장할 폴더', defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },

  async open(file) {
    abort('scanAbort'); abort('waveAbort'); abort('proxyAbort');
    const info = await ff.probe(file);
    info.url = pathToFileURL(file).href;
    cur.info = info;
    cur.index = null;
    if (info.video) {
      const ac = new AbortController();
      cur.scanAbort = ac;
      cur.scan = ff.scanVideo(file, info.video.index, info.startTime, {
        signal: ac.signal,
        onProgress: (count, time) => send('scan', { path: file, count, time }),
      }).then(index => {
        if (cur.info !== info) return null;
        cur.index = index;
        cur.scanAbort = null;
        send('index', { path: file, keyframes: index.keyframes, frames: index.frames });
        return index;
      }).catch(e => {
        if (!e.cancelled && cur.info === info) send('scanError', { path: file, error: e.message });
        return null;
      });
    } else {
      cur.scan = Promise.resolve(null);
    }
    let project = null;
    try { project = JSON.parse(fs.readFileSync(dataPath('projects', keyOf(info) + '.json'), 'utf8')); } catch { /* 처음 여는 파일 */ }
    return { info, project };
  },

  // 구간을 파일마다 자동 저장한다. 다시 열면 이어서 작업할 수 있다.
  async saveProject(file, data) {
    if (!cur.info || cur.info.path !== file) return false;
    fs.mkdirSync(dataPath('projects'), { recursive: true });
    const target = dataPath('projects', keyOf(cur.info) + '.json');
    fs.writeFileSync(target + '.tmp', JSON.stringify(data));
    fs.renameSync(target + '.tmp', target);
    return true;
  },

  async waveform(audioIndex) {
    abort('waveAbort');
    const info = cur.info;
    if (!info || !info.audio.length) return null;
    const ac = new AbortController();
    cur.waveAbort = ac;
    try {
      const w = await ff.waveform(info.path, audioIndex != null ? audioIndex : info.audio[0].index, info.duration, {
        signal: ac.signal,
        onProgress: p => send('waveform', { path: info.path, progress: p }),
      });
      return cur.info === info ? { path: info.path, ...w } : null;
    } catch (e) {
      if (e.cancelled) return null;
      throw e;
    } finally {
      if (cur.waveAbort === ac) cur.waveAbort = null;
    }
  },

  // 브라우저가 못 여는 코덱이면 화면 확인용 사본을 만든다. 자르기는 언제나 원본으로 한다.
  async makeProxy() {
    const info = cur.info;
    if (!info) return null;
    fs.mkdirSync(dataPath('proxy'), { recursive: true });
    const out = dataPath('proxy', keyOf(info) + '.mp4');
    if (!fs.existsSync(out)) {
      abort('proxyAbort');
      const ac = new AbortController();
      cur.proxyAbort = ac;
      const temp = out.replace(/\.mp4$/, '.part.mp4');
      try {
        await ff.makeProxy(info, temp, { signal: ac.signal, onProgress: p => send('proxy', { path: info.path, progress: p }) });
        fs.renameSync(temp, out);
      } catch (e) {
        if (e.cancelled) return null;
        throw e;
      } finally {
        if (cur.proxyAbort === ac) cur.proxyAbort = null;
      }
    }
    return cur.info === info ? pathToFileURL(out).href : null;
  },
  cancelProxy() { abort('proxyAbort'); },

  async export(job) {
    const info = cur.info;
    if (!info) throw new Error('열린 파일이 없습니다.');
    if (cur.exportAbort) throw new Error('이미 내보내는 중입니다.');
    const ac = new AbortController();
    cur.exportAbort = ac;
    try {
      let index = cur.index;
      if (info.video && job.format === 'copy') {
        if (!index) {
          send('export', { status: 'waiting' });
          index = await Promise.race([cur.scan, new Promise(res => ac.signal.addEventListener('abort', () => res(null)))]);
          if (ac.signal.aborted) return { cancelled: true };
        }
        if (!index) throw new Error('키프레임 분석에 실패해서 원본 형식으로 자를 수 없습니다. MP3/WAV로 내보내 보세요.');
      }
      const results = await ff.exportSegments({ ...job, info, index }, { signal: ac.signal, onProgress: p => send('export', p) });
      return { results };
    } catch (e) {
      if (e.cancelled) return { cancelled: true };
      throw e;
    } finally {
      cur.exportAbort = null;
    }
  },
  cancelExport() { abort('exportAbort'); },

  async saveSegments(data, defaultName) {
    const r = await dialog.showSaveDialog(win, {
      title: '구간 목록 저장',
      defaultPath: path.join(cur.info ? cur.info.dir : app.getPath('documents'), defaultName + '.ddacut.json'),
      filters: [{ name: 'DDA_CUT 구간 목록', extensions: ['json'] }],
    });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2), 'utf8');
    return r.filePath;
  },
  async loadSegments() {
    const r = await dialog.showOpenDialog(win, {
      title: '구간 목록 불러오기',
      defaultPath: cur.info ? cur.info.dir : undefined,
      properties: ['openFile'],
      filters: [{ name: 'DDA_CUT 구간 목록', extensions: ['json'] }],
    });
    if (r.canceled) return null;
    return JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
  },

  showItem(p) { shell.showItemInFolder(p); },
  openDir(p) { return shell.openPath(p); },
  devtools() { win.webContents.toggleDevTools(); },
};

ipcMain.handle('call', async (_, name, args) => {
  if (!Object.prototype.hasOwnProperty.call(api, name)) return { error: `없는 기능: ${name}` };
  try {
    return { value: await api[name](...args) };
  } catch (e) {
    return { error: e.message || String(e) };
  }
});
ipcMain.handle('version', () => app.getVersion());

// ---- 탐색기에서 연결 프로그램으로 열기, 실행 파일 위에 끌어다 놓기 ----
const pathsIn = argv => argv.slice(app.isPackaged ? 1 : 2).filter(a => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isFile());
let pending = pathsIn(process.argv);

app.on('second-instance', (_, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const files = pathsIn(argv);
  if (files.length) send('open', files);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 640,
    backgroundColor: '#17191d',
    title: 'DDA_CUT',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'www', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('did-finish-load', () => {
    if (pending.length) { send('open', pending); pending = []; }
  });
  win.on('close', e => {
    if (!cur.exportAbort) return;
    const r = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['내보내기 취소하고 닫기', '계속 작업'], defaultId: 1, cancelId: 1, title: 'DDA_CUT', message: '아직 내보내는 중입니다. 닫을까요?' });
    if (r === 1) e.preventDefault(); else abort('exportAbort');
  });
  win.on('closed', () => { win = null; });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  for (const k of ['scanAbort', 'waveAbort', 'proxyAbort', 'exportAbort']) abort(k);
  // 미리보기용 사본은 크기가 커서 끝날 때 지운다.
  try { fs.rmSync(dataPath('proxy'), { recursive: true, force: true }); } catch { /* 무시 */ }
  app.quit();
});
