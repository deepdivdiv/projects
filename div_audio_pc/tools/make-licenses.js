// 앱에 들어가는 오픈소스의 라이선스 문구를 모아 www/licenses.js로 만든다.
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const seen = new Map();
const readIf = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '');
function visit(name) {
  if (seen.has(name)) return;
  const dir = path.join(root, 'node_modules', name);
  if (!fs.existsSync(path.join(dir, 'package.json'))) return;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = fs.readdirSync(dir).find(f => /^licen[sc]e/i.test(f));
  // taglib-wasm처럼 안에 든 다른 라이브러리(TagLib, LGPL)의 고지와 전문을 따로 두는 경우도 함께 싣는다.
  const extra = [readIf(path.join(dir, 'NOTICE')), readIf(path.join(dir, 'legal', 'COPYING.LGPL'))].filter(Boolean);
  seen.set(name, [`${name} ${pkg.version} (${pkg.license || '라이선스 표기 없음'})\n${file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : ''}`, ...extra].join('\n\n'));
  Object.keys(pkg.dependencies || {}).forEach(visit);
}
const top = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
Object.keys(top.dependencies).forEach(visit);
visit('electron');

// 북마크 이미지 글꼴(Pretendard, 리디바탕)은 폰 앱에서 가져오므로 라이선스 문구도 폰 앱의 것을 쓴다.
const phone = {};
new Function('window', fs.readFileSync(path.resolve(root, '../music_apk/www/licenses.js'), 'utf8'))(phone);
const fonts = phone.LICENSES.split('────────────────────').map(s => s.trim()).find(s => s.startsWith('SIL Open Font License'));
if (!fonts) throw new Error('폰 앱 라이선스에서 글꼴 부분을 찾지 못했습니다.');

// 메모 띄어쓰기 모델(quickspacer)도 폰 앱에서 가져온다.
const spell = phone.LICENSES.split('────────────────────').map(s => s.trim()).find(s => s.includes('ParkSangJun'));
if (!spell) throw new Error('폰 앱 라이선스에서 quickspacer 부분을 찾지 못했습니다.');

const text = [...[...seen.keys()].sort().map(k => seen.get(k)), fonts, `quickspacer (띄어쓰기 모델)\n${spell}`].join('\n\n----------\n\n')
  + '\n\n----------\n\nChromium 및 함께 포함된 구성 요소의 라이선스는 설치 폴더의 LICENSES.chromium.html에 있습니다.\n';
fs.writeFileSync(path.join(root, 'www', 'licenses.js'), `window.LICENSES = ${JSON.stringify(text)};\n`);
console.log('완료', seen.size);
