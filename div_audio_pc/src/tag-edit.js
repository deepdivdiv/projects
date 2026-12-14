'use strict';
// 태그 편집. 폰 앱의 태그 편집 창과 같은 칸(키)으로 읽고 쓴다. 쓰기는 TagLib(taglib-wasm)이 한다.
// ZIP 안의 곡은 압축을 다시 만들어야 해서 고치지 않는다.
const { fileURLToPath } = require('url');
const { fixText } = require('./tags');

let loaded = null;
const taglib = () => (loaded ||= import('taglib-wasm').then(m => m.TagLib.initialize()));

// 화면의 칸 → TagLib 속성 이름
const KEYS = {
  title: 'title', artist: 'artist', albumArtist: 'albumArtist', album: 'album', genre: 'genre', year: 'date',
  track: 'trackNumber', disc: 'discNumber', composer: 'composer', lyricist: 'lyricist', comment: 'comment',
};
const FORMAT_NAMES = { MP4: 'M4A', OGG: 'OGG Vorbis', OPUS: 'Opus' };

function fileOf(uri) {
  if (!String(uri).startsWith('file:')) throw new Error('ZIP 안의 파일은 태그를 고칠 수 없습니다.');
  return fileURLToPath(uri);
}
async function withFile(uri, work) {
  const file = await (await taglib()).open(fileOf(uri));
  try {
    if (!file.isValid()) throw new Error('태그를 읽을 수 없는 파일입니다.');
    return await work(file);
  } finally {
    file.dispose();
  }
}
// 한글 태그가 Latin-1로 잘못 저장된 경우 목록과 같은 방식으로 되살려 보여 준다.
const valueOf = list => (list && list.length ? fixText(list.join(', ')) : '');

async function read(uri) {
  return withFile(uri, file => {
    const props = file.properties(), fields = {};
    for (const [key, name] of Object.entries(KEYS)) {
      const v = valueOf(props[name]);
      if (v) fields[key] = v;
    }
    const pic = file.getPictures()[0];
    const art = pic ? `data:${pic.mimeType || 'image/jpeg'};base64,${Buffer.from(pic.data).toString('base64')}` : null;
    const format = file.getFormat();
    return { fields, art, format: FORMAT_NAMES[format] || format };
  });
}

// fields: 바꾼 칸만 온다. 빈 값은 그 태그를 지운다. art: JPEG(base64). removeArt: 앨범아트를 모두 지운다.
async function write(uri, fields, art, removeArt) {
  return withFile(uri, async file => {
    const props = file.properties();
    // 깨져 보이던 한글 태그는 보이는 대로(되살린 값으로) 함께 저장한다.
    for (const name of Object.values(KEYS)) {
      const now = props[name];
      if (now && now.length) {
        const fixed = now.map(fixText);
        if (fixed.some((v, n) => v !== now[n])) props[name] = fixed;
      }
    }
    const removed = [];
    for (const [key, value] of Object.entries(fields || {})) {
      const name = KEYS[key];
      if (!name) continue;
      const v = String(value).trim();
      if (v) props[name] = [v];
      else { delete props[name]; removed.push(name); }
    }
    file.setProperties(props);
    // MP3는 속성 목록에서 빼는 것만으로는 지워지지 않아서 따로 지운다.
    for (const name of removed) file.removeProperty(name);
    if (removeArt) file.removePictures();
    else if (art) file.setPictures([{ mimeType: 'image/jpeg', data: new Uint8Array(Buffer.from(art, 'base64')), type: 'FrontCover', description: '' }]);
    await file.saveToFile();
  });
}

module.exports = { read, write, KEYS };
