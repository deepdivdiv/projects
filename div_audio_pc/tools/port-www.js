// 폰 앱의 화면(music_apk/www)을 가져와 PC에 맞게 고친다. 처음 한 번, 폰 화면이 바뀌었을 때 다시 돌린다.
// 폰은 폴더를 탐색하고 PC는 재생목록에 파일을 넣는다. 그래서 탐색과 라이브러리 부분은 잘라 내고 tools/pc-part.js를 넣는다.
// bridge.js는 PC 재생 엔진이라 덮어쓰지 않는다. 바뀐 내용 때문에 고칠 자리를 못 찾으면 멈춘다.
const fs = require('fs');
const path = require('path');

const FROM = path.resolve(__dirname, '../../music_apk/www');
const TO = path.resolve(__dirname, '../www');
// 깃 설정에 따라 폰 파일이 CRLF로 바뀌어 있을 수 있어서 LF로 맞춘다.
const DRY = !!process.env.PORT_DRY, misses = [];
const read = f => fs.readFileSync(path.join(FROM, f), 'utf8').replace(/\r\n/g, '\n');

function patcher(text) {
  // PORT_DRY=1이면 멈추지 않고 못 찾은 자리를 모두 보여 준 뒤 파일은 쓰지 않는다.
  const need = (found, what) => {
    if (found >= 0) return found;
    if (!DRY) throw new Error('고칠 자리를 찾지 못했습니다: ' + what);
    misses.push(String(what).slice(0, 160));
    return null;
  };
  return {
    put(a, b) {
      if (need(text.indexOf(a), a) == null) return this;
      text = text.replace(a, () => b);
      return this;
    },
    // from부터 until 바로 앞까지를 지우고 그 자리에 b를 넣는다.
    cut(from, until, b = '') {
      const start = need(text.indexOf(from), from);
      if (start == null) return this;
      const end = need(text.indexOf(until, start), until);
      if (end == null) return this;
      text = text.slice(0, start) + b + text.slice(end);
      return this;
    },
    text: () => text,
  };
}

const NOTE = w => `<path d="M9 18V5.5l11-2V16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="17.5" cy="16" r="2.5" fill="currentColor"/>`;
const DISC = w => `<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="${w}"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 6.4a5.6 5.6 0 0 1 5.6 5.6M12 17.6A5.6 5.6 0 0 1 6.4 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>`;

const ICON_PIN = '<svg viewBox="0 0 24 24"><path d="M9 3.5h6M10 3.5v6L6.5 13.5h11L14 9.5v-6M12 13.5v7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_MINI = '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="11.5" y="11.5" width="6.5" height="5" rx="1" fill="currentColor"/></svg>';
const TB = {
  plus: '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  save: '<path d="M12 4v10m0 0-4-4m4 4 4-4M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  sort: '<path d="M4 6h9M4 12h6M4 18h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M17.5 5v14m0 0-3-3m3 3 3-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  clear: '<path d="M4 6h11M4 11h11M4 16h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="m14.5 14.5 5 5m0-5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  caret: '<path d="m7 10 5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  file: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M14 3v5h5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.7c.7 0 1.3.3 1.8.8l1 1.2h6.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
};
const tb = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${TB[k]}</svg>`;
const PLAYLIST_ICON = '<svg viewBox="0 0 24 24"><path d="M3 6h12M3 11h12M3 16h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M15 12.5 21.5 16 15 19.5z" fill="currentColor"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

// ---- 화면 구조 ----
const source = read('index.html');
const settingsIcon = /<button id="btnSettings2"[\s\S]*?<\/button>/.exec(source)[0];
const searchIcon = /<button id="btnSearch"[\s\S]*?<\/button>/.exec(source)[0];
const html = patcher(source)
  .put('<title>DIV AUDIO APP</title>', `<title>DIV AUDIO APP</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'">`)
  .put('<link rel="stylesheet" href="theme.css">', '<link rel="stylesheet" href="theme.css">\n<link rel="stylesheet" href="pc.css">')
  // 제목 표시줄 없이 창 단추를 화면 안에 둔다. 미니 플레이어와 플로팅(항상 위) 화면도 넣는다.
  .put(/<div id="bg">.*<\/div>/.exec(source)[0], `${/<div id="bg">.*<\/div>/.exec(source)[0]}

<!-- 창 단추 -->
<div id="winbar" class="winbar">
  <span class="spacer"></span>
  <button id="winMini" class="wbtn" aria-label="미니 플레이어">${ICON_MINI}</button>
  <button id="winFloat" class="wbtn" aria-label="플로팅 (항상 위)">${ICON_PIN}</button>
  <button id="winMin" class="wbtn" aria-label="최소화"><svg viewBox="0 0 24 24"><path d="M6 12h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
  <button id="winMax" class="wbtn" aria-label="최대화"><svg viewBox="0 0 24 24"><rect class="maxIcon" x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><g class="restoreIcon" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5" y="8" width="11" height="11" rx="1.5"/><path d="M8 8V6.5A1.5 1.5 0 0 1 9.5 5h8A1.5 1.5 0 0 1 19 6.5v8a1.5 1.5 0 0 1-1.5 1.5H16"/></g></svg></button>
  <button id="winClose" class="wbtn close" aria-label="닫기">${ICON_CLOSE}</button>
</div>

<!-- 미니 플레이어 / 플로팅 -->
<div id="compact" class="compact">
  <div class="cpMain">
    <div class="cpArt"><svg viewBox="0 0 24 24" aria-hidden="true">${DISC('1.4')}</svg><img id="cpArt" alt="" hidden></div>
    <div class="cpBody">
      <div class="cpTop">
        <div class="cpText">
          <div id="cpTitle" class="name ellipsis"></div>
          <div id="cpSub" class="sub ellipsis"></div>
        </div>
        <label class="cpOpacity"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg><input id="cpOpacity" class="seek thin" type="range" min="5" max="100" value="100" aria-label="투명도"><span id="cpOpacityValue">100%</span></label>
        <button id="cpPin" class="wbtn" aria-label="항상 위에 고정">${ICON_PIN}</button>
        <button id="cpExpand" class="wbtn" aria-label="원래 크기로"><svg viewBox="0 0 24 24"><path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5 13.5 10.5M4.5 19.5l6-6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button id="cpClose" class="wbtn close" aria-label="닫기">${ICON_CLOSE}</button>
      </div>
      <div class="cpCtl">
        <span id="cpTime" class="cpTime">00:00 / 00:00</span>
        <span class="spacer"></span>
        <button id="cpPrev" class="cpBtn" aria-label="이전 트랙"><svg viewBox="0 0 24 24"><path d="M5 4h2.6v16H5zM20 4v16L8.6 12z" fill="currentColor"/></svg></button>
        <button id="cpBack" class="cpBtn" aria-label="뒤로 건너뛰기"><svg viewBox="0 0 24 24"><path d="M12 5V1.5L7 6l5 4.5V7a6.5 6.5 0 1 1-6.5 6.5H3.5A8.5 8.5 0 1 0 12 5z" fill="currentColor"/></svg></button>
        <button id="cpPlay" class="cpBtn main" aria-label="재생/정지"><svg viewBox="0 0 24 24"><path id="cpIcon" d="M7 4l13 8-13 8z" fill="currentColor"/></svg></button>
        <button id="cpFwd" class="cpBtn" aria-label="앞으로 건너뛰기"><svg viewBox="0 0 24 24"><path d="M12 5V1.5L17 6l-5 4.5V7a6.5 6.5 0 1 0 6.5 6.5h2A8.5 8.5 0 1 1 12 5z" fill="currentColor"/></svg></button>
        <button id="cpNext" class="cpBtn" aria-label="다음 트랙"><svg viewBox="0 0 24 24"><path d="M16.4 4H19v16h-2.6zM4 4v16l11.4-8z" fill="currentColor"/></svg></button>
        <button id="cpMark" class="cpBtn" aria-label="지금 위치에 북마크 (B)"><svg viewBox="0 0 24 24"><path d="M6.5 4h11v16L12 15.8 6.5 20z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg></button>
      </div>
    </div>
  </div>
  <input id="cpSeek" class="seek thin" type="range" min="0" max="1000" value="0" aria-label="현재 파일 위치">
</div>`)
  .cut('<!-- 파일 탐색 화면 -->', '<div id="mini"', `<!-- 재생목록 -->
<section id="folders" class="screen">
  <header class="bar icons">
    <h1 id="browseTitle" class="ellipsis">재생목록</h1>
    <span class="spacer"></span>
    ${searchIcon}
    ${settingsIcon}
    <button id="btnWiden" class="icon" aria-label="플레이어 펼치기 (P)"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 4v16" stroke="currentColor" stroke-width="2"/><path d="m16 9-3 3 3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  </header>
  <div id="searchBar" class="searchBar" hidden>
    <input id="searchInput" type="search" placeholder="곡, 앨범, 아티스트, 파일 이름" autocomplete="off" enterkeyhint="search">
    <button id="searchClose" class="textBtn">취소</button>
  </div>
  <div id="listTools" class="listTools" hidden>
    <span id="listInfo" class="sub"></span>
    <span class="spacer"></span>
    <button id="btnAddMenu" class="tbBtn" aria-haspopup="menu" title="파일이나 폴더 추가">${tb('plus')}<span>추가</span>${tb('caret')}</button>
    <button id="btnListsMenu" class="tbBtn" aria-haspopup="menu" title="재생목록 저장, 불러오기">${PLAYLIST_ICON}<span>재생목록</span>${tb('caret')}</button>
    <span class="tbDiv" aria-hidden="true"></span>
    <button id="btnSortList" class="tbBtn ic" aria-label="이름순 정렬">${tb('sort')}</button>
    <button id="btnClearList" class="tbBtn ic danger" aria-label="목록 비우기">${tb('clear')}</button>
  </div>
  <div id="addStatus" class="addStatus" hidden></div>
  <ul id="playlist" class="list" hidden></ul>
  <div id="listEmpty" class="listEmpty">
    <svg viewBox="0 0 24 24" aria-hidden="true">${DISC('1.2')}</svg>
    <h2>음악 파일이나 폴더를 끌어다 놓으세요</h2>
    <p>폴더는 안에 든 곡을 모두 넣고, ZIP은 풀지 않고 그대로 재생합니다.</p>
    <div class="listEmptyActions">
      <button id="btnAddFiles2" class="cta">파일 추가</button>
      <button id="btnAddFolder2" class="cta ghost">폴더 추가</button>
      <button id="btnLoadList2" class="cta ghost" hidden>재생목록 불러오기</button>
    </div>
  </div>
  `)
  .put('</section>\n\n<!-- 플레이어 화면 -->', `</section>

<div id="dropLine" class="dropLine" hidden></div>
<div id="marquee" class="marquee" hidden></div>
<div class="dropFrame" aria-hidden="true"><span>놓으면 재생목록에 넣습니다</span></div>
<div id="rowMenu" class="rowMenu" role="menu" hidden>
  <button id="rowPlay">재생</button>
  <button id="rowInfo">자세히 보기</button>
  <button id="rowTags">태그 편집</button>
  <button id="rowReveal">파일 위치 열기</button>
  <button id="rowMarks">북마크 내보내기</button>
  <button id="rowRemove" class="danger">목록에서 빼기</button>
</div>

<div id="addMenu" class="rowMenu tbMenu" role="menu" hidden>
  <button id="btnAddFiles">${tb('file')}<span>파일 추가</span><small>Ctrl+O</small></button>
  <button id="btnAddFolder">${tb('folder')}<span>폴더 추가</span></button>
</div>
<div id="listsMenu" class="rowMenu tbMenu" role="menu" hidden>
  <button id="btnSaveList">${tb('save')}<span>지금 목록 저장</span><small>Ctrl+S</small></button>
  <button id="btnLoadList">${PLAYLIST_ICON}<span>불러오기…</span><small>Ctrl+L</small></button>
  <div id="recentBox" hidden><hr><div class="tbCap">최근</div><div id="recentLists"></div></div>
</div>

<!-- 저장한 재생목록 불러오기 -->
<div id="plMenu" class="dim bottom" hidden>
  <div class="infoPanel plPanel" role="dialog" aria-label="저장한 재생목록">
    <div class="infoHead">
      <span class="tile playlist">${PLAYLIST_ICON}</span>
      <div class="text"><div class="name">저장한 재생목록</div><div id="plSub" class="sub ellipsis"></div></div>
      <button id="plClose" class="act" aria-label="닫기">${ICON_CLOSE}</button>
    </div>
    <ul id="plList" class="list noRail"></ul>
  </div>
</div>

<!-- 플레이어 화면 -->`)
  .put(`<span id="sleepLabel">취침</span></button>
  </div>`, `<span id="sleepLabel">취침</span></button>
    <label class="vol" title="음량 (위/아래 화살표)"><svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><input id="volume" class="seek thin" type="range" min="0" max="100" value="100" aria-label="음량"></label>
  </div>`)
  // 재생 화면의 빈 앨범아트 자리: 폰의 음표 대신 PC는 원판 그림을 쓴다.
  .put(/<div class="thumb noArt"><svg viewBox="0 0 24 24" aria-hidden="true">([\s\S]*?)<\/svg>/.exec(source)[1], DISC('1.4'))
  // 다이얼 디자인은 가운데 자리(spacer 안)에 폴더 이름을 쓴다.
  .cut('<span class="spacer"><span id="dialFolder"', '<button id="btnMarks"', `<button id="btnFold" class="icon" aria-label="플레이어 접기 (P)"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 4v16" stroke="currentColor" stroke-width="2"/><path d="m13 9 3 3-3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <span class="spacer"><span id="dialFolder" class="ellipsis"></span></span>
    `)
  .put('<button id="miniPlay"', `<button id="miniExpand" class="icon" aria-label="플레이어 펼치기 (P)"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 4v16" stroke="currentColor" stroke-width="2"/><path d="m16 9-3 3 3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <button id="miniPlay"`)
  .put('aria-label="폴더 전체 위치"', 'aria-label="재생목록 전체 위치"')
  .put('    <button id="btnPlayAll" class="pill" hidden>이어듣기</button>\n', '')
  .put('전체 백업 파일 저장 (Download)', '전체 백업 파일 저장')
  .put('      <button id="btnBackupShare" class="linkRow">전체 백업 파일 공유</button>\n', '')
  // 재생 기록(달력)은 PC에 없다.
  .cut('    <h2 class="sec">재생 기록</h2>', '    <div class="secRow">\n      <h2 class="sec">터치 동작</h2>')
  .put('<h2 class="sec">터치 동작</h2>', '<h2 class="sec">마우스 동작</h2>')
  .put('aria-label="터치 동작 사용"', 'aria-label="마우스 동작 사용"')
  .put(/<p class="setNote first">썸네일 한 번 터치[\s\S]*?<\/p>/.exec(source)[0], `<p class="setNote first">목록 클릭: 선택 (Ctrl, Shift로 여러 곡)<br>목록 더블클릭: 재생<br>고른 줄이나 폴더 제목 줄 끌기: 순서 변경<br>고르지 않은 줄이나 빈 곳 끌기: 범위 선택 (Ctrl: 더하기)<br>목록 오른쪽 클릭: 메뉴<br>썸네일 클릭: 재생/정지<br>썸네일 왼쪽/오른쪽 더블클릭: 뒤로/앞으로 건너뛰기<br>재생 화면 좌우로 끌기: 이전/다음 곡<br>북마크 왼쪽으로 끌기: 삭제<br>북마크 오른쪽 클릭: 여러 개 골라 이미지로<br>배속 버튼 좌우로 끌기: 속도 변경</p>
    </div>

    <h2 class="sec">키보드</h2>
    <div class="panel">
      <p class="setNote first">Space: 재생/정지<br>Enter: 고른 곡 재생<br>Delete: 고른 곡을 목록에서 빼기<br>Ctrl + A: 전체 선택<br>Ctrl + O: 파일 추가<br>Ctrl + S: 지금 목록을 재생목록으로 저장<br>Ctrl + L: 저장한 재생목록 불러오기<br>← →: 뒤로/앞으로 건너뛰기<br>Ctrl + ← →: 이전/다음 곡<br>↑ ↓: 음량<br>B: 북마크 추가 (미니 플레이어에서는 바로 저장)<br>S: 재생 속도 변경<br>P: 플레이어 접기/펼치기<br>Ctrl + F: 목록 검색, 북마크 리스트에서는 메모 검색<br>Esc: 뒤로 가기<br>키보드의 미디어 키도 사용할 수 있습니다.</p>`)
  .put('<button id="exportShare" class="cta ghost">텍스트 공유</button>', '<button id="exportShare" class="cta ghost">텍스트 복사</button>')
  .put('<button id="excerptShare" class="cta ghost">공유하기</button>', '<button id="excerptShare" class="cta ghost">이미지 복사</button>')
  // 북마크 이미지: 공유 대신 복사
  .put('<button id="guideShare" class="cta ghost">공유하기</button>', '<button id="guideShare" class="cta ghost">이미지 복사</button>')
  .put('<div id="busy" class="dim" hidden><p>불러오는 중…</p></div>\n', '')
  // compat.js는 옛 WebView용이라 PC에는 필요 없다.
  .put('<script src="compat.js"></script>\n', '')
  // 자동 백업, 전체 내보내기: 저장하는 자리와 담기는 내용이 폰과 다르다.
  .put(/<p class="setNote">북마크, 재생 기록, 재생목록, 설정을 파일 하나로 폰의[\s\S]*?<\/p>/.exec(source)[0], '<p class="setNote">북마크, 이어듣기 위치, 재생목록, 설정을 파일 하나로 다운로드 폴더의 \'DIV AUDIO APP 백업\'에 저장합니다. 프로그램을 켤 때와 켜 둔 동안 저장하고 최근 5개만 남깁니다. 아래 \'전체 들여오기\'로 되살립니다.</p>')
  .put('전체 내보내기 (Download)', '전체 내보내기')
  .put(/<p class="setNote">재생 기록\(달력·월말 정산\)[\s\S]*?<\/p>/.exec(source)[0], '<p class="setNote">이어듣기 위치와 들은 만큼, 북마크, 재생목록(지금 목록과 저장한 목록), 설정을 파일 하나로 저장합니다. 다른 PC로 옮길 때 씁니다. 들여오면 북마크는 지금 것에 합치고, 설정과 재생목록은 파일 것으로 바뀝니다.</p>')
  .text();

// ---- 동작 ----
// 북마크를 길게 누르거나 오른쪽 클릭해 여러 개 고르기: 폰의 파일 관리 부분에서 이 함수들만 가져온다.
const phoneJs = read('app.js');
const grab = (from, until) => {
  const i = phoneJs.indexOf(from), j = phoneJs.indexOf(until, i);
  if (i < 0 || j < 0) throw new Error('가져올 자리를 찾지 못했습니다: ' + from);
  return phoneJs.slice(i, j);
};
const LONG_PRESS = grab('  function dropReleaseClick() {', '  // kind: dir, zip, track,');
const app = patcher(read('app.js'))
  // browsing(보고 있는 폴더)은 PC에 없지만 폰 코드가 곳곳에서 확인하므로 늘 null로 둔다.
  .put('let storeMode = false, sheetColl = null, systemFontLoaded = false;', `let storeMode = false, sheetColl = null, systemFontLoaded = false;
  // 폰의 탐색·라이브러리 부분에서 선언하던 값. 그 부분은 잘라 내지만 남은 코드가 읽는다.
  let nowArtist = '', libTab = 'folder', libTagEdit = false, uiReady = false;
  // 재생 기록(달력)은 PC에 없다. 전체 내보내기·들여오기가 부르는 이름만 둔다.
  const L = window.LibUtil;
  const pullListens = async () => {}, flushLog = () => {}, logDirty = new Set(), logMonths = {};
  let logTimer = 0;`)
  // 이북리더기 화면은 폰에만 있다.
  .put(`let einkDevice = matchMedia('(update: slow)').matches || matchMedia('(monochrome)').matches;`, `let einkDevice = false;`)
  .put('let speed = 1, busyTimer = 0, toastTimer = 0,', 'let speed = 1, toastTimer = 0,')
  // 넓은 창에서는 왼쪽에 목록, 오른쪽에 플레이어를 함께 둔다.
  .put(`function show(id) {
    if (id === 'player') rememberReturn();
    for (const s of ['folders', 'player', 'sheet', 'settings']) $(s).hidden = s !== id;
    rememberUi();
    renderDial();
  }`,
    `const wideMq = matchMedia('(min-width: 860px)');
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
  wideMq.addEventListener('change', () => show(leftScreen));`)
  // 다이얼, 회전목마, 비트 물결은 플레이어가 보일 때만 움직인다. PC는 플레이어를 접고 펼 때 body의 클래스가 바뀐다.
  .put(`  new MutationObserver(renderCarousel).observe($('player'), { attributes: true, attributeFilter: ['hidden'] });`, `  new MutationObserver(renderCarousel).observe($('player'), { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(() => { renderCarousel(); renderDial(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });`)
  // 보던 화면 기억은 플립 폰이 화면을 다시 만들 때를 위한 것이라 PC는 쓰지 않는다.
  .cut('  // ---- 보던 화면 기억 ----', '  function setSeek(')
  .put(`settingsFrom = $('player').hidden ? 'folders' : 'player';`, `if (!$('settings').hidden) return; // 넓은 창에서는 설정이 열린 채로 톱니바퀴를 또 누를 수 있다.
    settingsFrom = isWide() ? leftScreen : $('player').hidden ? 'folders' : 'player';`)
  // 재생 표시. 앨범 태그가 없으면 곡이 들어 있는 폴더 이름을 보여 준다.
  .put(`$('trackAlbum').textContent = t.artist || '';`, `$('trackAlbum').textContent = t.artist || t.place || '';`)
  .put(`    B.getArt(t.uri).catch(() => null).then(url => { if (token === artToken) setArt(url); });
    tagsOf(t.uri).then(info => {
      const tag = label => { const x = info && info.tags.find(y => y.label === label); return x && x.value ? x.value : ''; };
      if (token === artToken) {
        $('trackAlbum').textContent = tag('아티스트') || t.artist || '';
        nowArtist = tag('아티스트') || t.artist || '';
        renderMini();
      }
      tagLog(t.uri, info);
    });`, `    const art = B.getArt(t.uri).catch(() => null);
    art.then(url => { if (token === artToken) setArt(url); });
    tagsOf(t.uri).then(async info => {
      const tag = label => { const x = info && info.tags.find(y => y.label === label); return x && x.value ? x.value : ''; };
      if (token !== artToken) return;
      // 아티스트가 없으면 앨범, 그것도 없으면 들어 있는 폴더 이름을 보여 준다.
      $('trackAlbum').textContent = tag('아티스트') || t.artist || tag('앨범') || t.place || '';
      nowArtist = tag('아티스트') || t.artist || '';
      renderMini();
      B.setMeta(t.title, tag('앨범') || t.place, await art);
    });`)
  .put(`$('miniFolder').textContent = nowArtist || (folder.virtual ? dirName : folder.name) || folder.name;`, `$('miniFolder').textContent = nowArtist || t.place || folder.name;`)
  .put(`  function renderMini() {\n`, `  function renderMini() {\n    renderCompact();\n`)
  // 폴더 탐색과 라이브러리는 PC에서 쓰지 않는다.
  .cut('  // ---- 폴더 즐겨찾기 ----', '  function fmtSize(n) {', `  function closeSheet() { show(isWide() ? 'folders' : 'player'); }\n`)
  .cut('  async function browse(path) {', '  function renderMini() {')
  // 북마크 들여오기가 원래 폴더를 확인할 때 쓴다. PC는 '불러오는 중' 창이 없다.
  // 폴더 아이콘 CD 돌리기와 배경 일렁임(tickWave)은 같은 타이머(tickDirs)가 움직인다. PC는 재생목록의 폴더 줄에 쓴다.
  .cut('  // 폴더를 읽는 동안 오래 걸리면', '  function renderMini() {', `  const listDir = path => B.listDir(path);\n` + LONG_PRESS + /  \/\/ 재생 중인 폴더의 CD 회전과[\s\S]*?\n  \}\n(?=  \/\/ 재생 중인 폴더의 CD에는)/.exec(read('app.js'))[0].replace(/\$\('browseList'\)/g, `$('playlist')`))
  // 폴더를 통째로 골라 태그를 고치는 것은 폰의 폴더 탐색용이다. PC는 재생목록에서 고른 곡을 고친다.
  .cut('  async function editFolderTags(item) {', '  async function openTagEditor(')
  // 파일 관리(길게 누르기, 삭제, 이름 바꾸기)는 빼고 태그 편집만 남긴다. PC는 쓰기 권한을 따로 받지 않는다.
  .cut('  // ---- 파일 관리 (길게 누르기) ----', '  // ---- 태그 편집 ----', `  const canManage = true;
  const writable = (path, op) => op();
`)
  // 태그를 저장한 뒤 재생목록의 제목·앨범아트를 새로 읽는다.
  .cut(`    if (!$('folders').hidden && browsing && libTab === 'folder') renderBrowser();`, `\n  };`, `    refreshTagged(job.tracks);`)
  .cut('  async function disconnect(d) {', '  // 위치 저장은 재생 서비스가')
  .cut('  // ---- 라이브러리: 트랙, 앨범', '  async function openFolder(f,')
  .put(`    folder = f;
    index = startIndex`, `    folder = f;
    document.body.classList.add('hasTrack');
    index = startIndex`)
  .put(`    save('lastFolder', f.path);\n`, '')
  .cut('  const sameTrack = ', '  function trackIndexOf(m, g = folder) {', `  // 폰 앱과 PC는 폴더 위치가 달라서, 곡 이름이 같고 들어 있는 폴더 이름도 같으면 같은 곡으로 본다.
  const folderName = p => shortPath(p).split('/').pop();
  const sameTrack = (t, m) => t.uri === m.uri || (t.title === m.title && !!t.dir && (shortPath(t.dir) === shortPath(m.folder) || t.place === folderName(m.label || m.folder)));
  const belongsTo = (m, f) => f.tracks.some(t => sameTrack(t, m));
`)
  // 자세히 보기의 태그 편집: ZIP 안의 곡은 고칠 수 없다. '폴더 전체'는 재생목록에서 같은 폴더에 든 곡들이다.
  .put(`  const tagEditable = t => canManage && /^(\\/|file:|content:\\/\\/com\\.android\\.externalstorage\\.documents\\/)/.test(t.uri);`,
    `  const tagEditable = t => !!t && String(t.uri).startsWith('file:');`)
  .cut('  function tagGroup(t) {', '  let infoTrack = null;', `  function tagGroup(t) {
    const tracks = folder ? folder.tracks.filter(x => x.dir === t.dir && tagEditable(x)) : [];
    return tracks.length ? { name: t.place, tracks } : null;
  }
`)
  .put(`  $('infoAddPl').onclick = () => { const t = infoTrack; if (!t) return; closeInfo(); addToPlaylist([snapTrack(t, sourceOf(t))]); };\n`, `  $('infoAddPl').hidden = true;\n`)
  // 저장은 위치를 사용자가 고른다.
  .put(`.replace(/^primary:/, '');`, `.replace(/^primary:/, '').replace(/^[A-Za-z]:\\/?/, '');`)
  // 내보낼 범위: 폴더 줄에서 열면 첫 범위를 '이 폴더'로 적는다(scopeLabel).
  .cut('  const scopesOf = ', '  const zipInfo = new Map();', `  const scopesOf = ({ base, track: t, trackLabel }) => [
    ...(t ? [['track', trackLabel]] : []),
    ...(base.only ? [] : [['here', base.scopeLabel || '재생목록']]),
    ['all', '전체'],
  ];
`)
  .cut('  function inScope(m, base, scope) {', '  function groupLabel(folderPath) {', `  const inScope = (m, base, scope) => scope === 'all' || (scope === 'track' ? sameTrack(exporting.track, m) : belongsTo(m, base));\n`)
  .put(`zip: g.zip, parent: g.parent, only: g.only };`, `scopeLabel: g.scopeLabel, only: g.only };`)
  .cut('  // 지금 재생 중인 트랙이 g 안에 있으면 그 트랙', `  $('exportSave').onclick`, `  // '지금 트랙'만 보고 있었으면 그대로 내보낸다.
  $('btnExport').onclick = () => openExport(folder, prefs.markFilter === 'track' ? 'track' : 'here', track());
`)
  .put(`      const r = await B.saveText(exportFileName(), exporting.text);
      $('exportMenu').hidden = true;
      toast(SAVED_TEXT);
      lastExport = r.path;`, `      const r = await B.saveText(exportFileName(), exporting.text);
      if (r.cancelled) return;
      $('exportMenu').hidden = true;
      savedToast(r.path);
      lastExport = r.path;`)
  .put(`$('exportShare').onclick = () => { B.shareText(\`\${exportTitle()} 북마크\`, exporting.text).catch(() => toast('공유하지 못했습니다.')); };`,
    `$('exportShare').onclick = () => { B.shareText('', exporting.text).then(() => toast('클립보드에 복사했습니다.'), () => toast('복사하지 못했습니다.')); };`)
  // 북마크 하나 이미지: 저장할 자리를 고르다 취소할 수 있고, 공유 대신 복사한다. 움짤(GIF)은 파일로 복사한다.
  .put(`    await B.saveImage(out.name, out.data);
    $('excerptMenu').hidden = true;
    toast(isIOS ? '사진 앱에 저장했습니다.' : '갤러리의 DAA 앨범에 저장했습니다.');`, `    const r = await B.saveImage(out.name, out.data);
    if (r.cancelled) return;
    $('excerptMenu').hidden = true;
    savedToast(r.path);`)
  .put(`$('excerptShare').onclick = () => exportExcerpt(out => B.shareFile(out.name, out.mime, { data: out.data }), '공유하지 못했습니다.');`,
    `$('excerptShare').onclick = () => exportExcerpt(async out => {
    if (out.mime === 'image/gif') { await B.copyFile(out.name, out.data); toast('움짤 파일을 클립보드에 복사했습니다.'); }
    else { await B.copyImage(out.data); toast('이미지를 클립보드에 복사했습니다.'); }
  }, '복사하지 못했습니다.');`)
  // 북마크 여러 개 이미지: 저장할 자리를 고르다 취소할 수 있고, 공유 대신 복사한다.
  .put(`    let saved = 0;
    try {
      for (const p of guide.pages) {`, `    let saved = 0, last = '';
    try {
      for (const p of guide.pages) {`)
  .put(`        await B.saveImage(guideName(p), canvas.jpeg);
        saved++;`, `        const r = await B.saveImage(guideName(p), canvas.jpeg);
        if (r.cancelled) break;
        last = r.path;
        saved++;`)
  .put(`      toast(\`이미지 \${saved}장을 \` + (isIOS ? '사진 앱에 저장했습니다.' : '갤러리의 DAA 앨범에 저장했습니다.'));`, `      if (saved) savedToast(last);`)
  .cut(`  $('guideShare').onclick = async () => {`, '\n  // ---- 북마크 이미지의 글자 고치기 ----', `  $('guideShare').onclick = async () => {
    const { pages, page } = guide, canvas = document.createElement('canvas');
    try {
      await drawGuide(canvas, pages[page]);
      await B.copyImage(canvas.jpeg);
      toast(pages.length > 1 ? \`이미지 \${pages.length}장 중 \${page + 1}번째를 클립보드에 복사했습니다.\` : '이미지를 클립보드에 복사했습니다.');
    } catch (e) { toast('복사하지 못했습니다.'); }
    canvas.width = canvas.height = 0;
  };
`)
  .put(`      await B.saveText(backupName(), await backupText());
      toast(SAVED_TEXT);`, `      const r = await B.saveText(backupName(), await backupText());
      if (!r.cancelled) savedToast(r.path);`)
  .put(`  $('btnBackupShare').onclick = async () => {
    if (!marks().length) { toast('저장된 북마크가 없습니다.'); return; }
    B.shareFile(backupName(), 'application/json', { text: await backupText() }).catch(() => toast('공유하지 못했습니다.'));
  };
`, '')
  // 전체 내보내기·들여오기: PC의 재생목록은 화면 저장소가 아니라 파일(playlist.json, playlists.json)에 있어서 pc 칸에 따로 담는다.
  .put("k === 'waves' || k === 'lastAuto';", "k === 'waves' || k === 'lastAuto' || k === 'nativeResume';")
  .put(`      await B.saveText(\`DAA_전체백업_\${stamp()}.json\`, await fullText());
      toast(SAVED_TEXT);`, `      const r = await B.saveText(\`DAA_전체백업_\${stamp()}.json\`, await fullText());
      if (!r.cancelled) savedToast(r.path);`)
  .put('exportedAt: new Date().toISOString(), storage, resume });', 'exportedAt: new Date().toISOString(), storage, resume, pc: { playlist: playlist.tracks, playlists: savedLists } });')
  .put(`      if (data.resume && typeof B.importResume`, `      if (data.pc && Array.isArray(data.pc.playlist) && Array.isArray(data.pc.playlists)) {
        await B.savePlaylists(data.pc.playlists);
        await B.savePlaylist(data.pc.playlist);
      }
      if (data.resume && typeof B.importResume`)
  .put('들여올까요?\\n(${(data.exportedAt || \'\').slice(0, 10)} 저장, 재생 기록 ${days}개월)\\n\\n재생 기록과 북마크는', '들여올까요?\\n(${(data.exportedAt || \'\').slice(0, 10)} 저장)\\n\\n북마크는')
  .put('들여왔습니다.\\n재생 기록 ${days}개월, 북마크', '들여왔습니다.\\n북마크')
  // 자동 백업: 저장한 자리를 바로 열 수 있게 한다.
  .put('      await B.autoBackup(`DAA', '      autoFile = await B.autoBackup(`DAA')
  .put('  let autoBusy = false;', "  let autoBusy = false, autoFile = '';")
  .put("$('autoNow').onclick = async () => { toast(await autoBackup(true) ? '백업했습니다. Download/DIV AUDIO APP 백업' : '백업하지 못했습니다.'); };", "$('autoNow').onclick = async () => { if (await autoBackup(true)) savedToast(autoFile); else toast('백업하지 못했습니다.'); };")
  // 북마크 들여오기: 폴더 표시가 없는 파일은 지금 듣는 곡의 폴더로 들어온다.
  .put(`fromText(text, folder && folder.path)`, `fromText(text, track() && track().dir)`)
  .put(`      if (browsing && !$('folders').hidden) renderBrowser();\n`, '')
  .put(`해당 폴더의 트랙을 연 뒤 들여와 주세요.`, `해당 폴더의 트랙을 재생한 뒤 들여와 주세요.`)
  // 시트는 북마크 리스트만 남는다.
  .cut(`    $('btnExport').hidden = $('btnImportSheet').hidden = $('btnPlayAll').hidden = $('btnAddAll').hidden = $('btnCollMarks').hidden = $('btnCollMenu').hidden = true;`, `    $('btnImportSheet').hidden = false;\n    drawMarks(folder,`, `    $('btnExport').hidden = $('btnImportSheet').hidden = true;
    $('markFilter').hidden = $('markTools').hidden = $('markPickBar').hidden = true;
    ul.classList.remove('picking');
    $('sheetTitle').textContent = '북마크 리스트';
    $('sheetPath').textContent = '';
`)
  .put("['all', `전체 ${all.length}`]", "['all', `재생목록 ${all.length}`]")
  // 다른 작품의 북마크: 재생목록에 있으면 그리로 옮기고, 없으면 그 파일(ZIP이면 ZIP째)을 넣고 재생한다.
  .put(`    save('lastMark', m.id);\n`, `    save('lastMark', m.id);\n    for (const li of $('sheetList').querySelectorAll('li[data-mark]')) li.classList.toggle('on', li.dataset.mark === m.id); // 넓은 창에서는 목록이 그대로 보인다\n`)
  .cut('  // 폴더를 찾아 열고, 없으면 라이브러리에서', `\n  $('timeDur').onclick`, `  async function jumpAny(m) {
    const at = () => playlist.tracks.findIndex(t => sameTrack(t, m));
    let i = at();
    if (i < 0) {
      const file = await B.trackPath(m.uri).catch(() => null);
      if (file) { await addPaths([file]); i = at(); }
    }
    if (i < 0) { toast('파일을 찾을 수 없습니다. 이 북마크의 트랙을 재생목록에 넣은 뒤 다시 눌러 주세요.'); return; }
    jumpIn(playlist, i, m);
  }
`)
  .put("    track: `<svg viewBox=\"0 0 24 24\"><path d=\"${NOTE}\" fill=\"currentColor\"/></svg>`,", `    track: '<svg viewBox="0 0 24 24">${DISC('1.9')}</svg>',`)
  // 홈 화면 위젯은 폰에만 있다.
  .cut(`  document.addEventListener('visibilitychange', () => { if (!document.hidden && uiReady) { takeWidget(); autoBackup(); } });`, '\n  function applyEq() {')
  // 조작
  .put(`  $('btnUp').onclick = () => { if (browsing && browsing.parent != null) browse(browsing.parent); };
  $('btnResume').onclick = () => openFolder(browsing, undefined, undefined, true);
`, '')
  .put(`$('mini').onclick = () => show('player');`, `$('mini').onclick = openPlayer;`)
  .put(`if (dir === 'y' && dy < -30) show('player');`, `if (dir === 'y' && dy < -30) openPlayer();`)
  .cut(`  B.onZipBusy(() => {`, `  // 배속 창:`)
  .put(`$('btnBack').onclick = () => toList();`, `$('btnBack').onclick = () => show('folders');`)
  .cut(`  $('btnPlayAll').onclick = `, `  $('btnMarks').onclick = `)
  .put(`  $('btnFavs').onclick = () => openSheet('favs');\n`, '')
  // 폰의 재생목록(여러 개) 메뉴는 PC에 없다.
  .cut(`  $('btnCollMenu').onclick = () => {`, `\n\n  // ---- 오른쪽 스크롤바 ----`)
  .put(`  function hideBusy() { clearTimeout(busyTimer); $('busy').hidden = true; }`, `  function savedToast(file) { toast('저장했습니다.', '폴더 열기', () => B.showInFolder(file)); }`)
  .put(`    hideBusy();\n  }
  function realPath`, `  }
  function realPath`)
  // 시스템 글꼴: 파일 대신 설치된 글꼴을 쓴다.
  .put("new FontFace('DAA System', `url(\"${f.url}\")`, {", "new FontFace('DAA System', f.src, {")
  .put(`$('appFont').textContent = \`적용된 글꼴: \${name || '기기 기본 글꼴'}\`;`, `$('appFont').textContent = \`적용된 글꼴: \${name || '윈도우 기본 글꼴'}\`;`)
  .put(`// 삼성 글꼴 설정은 WebView에 적용되지 않아서, 폰이 쓰는 글꼴 파일을 직접 불러온다.`, `// 윈도우에 설치된 기본 글꼴을 쓴다.`)
  // 터치 전용 동작 정리: 넓은 창에서 재생 화면은 위아래로 끌지 않는다.
  .put(`      if (dir === 'x') {
        const stuck =`, `      if (dir !== 'x' && isWide()) return;
      if (dir === 'x') {
        const stuck =`)
  .put(`      const reset = () => { $('player').style.transform = ''; };`, `      if (isWide()) return;
      const reset = () => { $('player').style.transform = ''; };`)
  .put(`() => { toList().finally(reset); }`, `() => { show('folders'); reset(); }`)
  .put(`      if (!cancelled && (dy < -90 || vy < -0.7)) { reset(); openSheet('files'); return; }\n`, '')
  // 목록 화면 좌우 밀기(탭 넘기기, 달 넘기기)와 당겨서 새로고침은 라이브러리용이라 뺀다.
  .cut(`  // 목록 화면을 좌우로 밀면 탭을 차례로 바꾼다. 끝에서`, `  swipeBack('sheet',`)
  // 재생 상태: 재생 기록은 PC에 없다.
  .put(`    logListen();\n`, '')
  // 폴더 탐색 줄의 진행률은 PC에 없다.
  .put(`    liveDirRows();\n`, '')
  .put(`    paintCollHeader();\n    if (browsing && browsing.path === folder.path)`, `    paintCollHeader();\n    paintGroupHeads();\n    if (browsing && browsing.path === folder.path)`)
  .put(`      if (!$('sheet').hidden && (sheetMode === 'files' || isMarkSheet())) {
        renderSheet();
        if (isMarkSheet() && prefs.markFilter === 'track') $('sheetList').scrollTop = 0; // 다른 트랙의 북마크로 바뀌었다.
      }
      if (!$('sheet').hidden && sheetMode === 'coll') markPlaying($('sheetList'));
      if (!$('folders').hidden && browsing) renderBrowser();
      shelfMarkPlaying();
`, `      if (!$('sheet').hidden && isMarkSheet()) redrawMarks();
      markRows();
      const now = $('playlist').querySelector('li.on');
      if (now) now.scrollIntoView({ block: 'nearest' });
`)
  // 안드로이드 뒤로 버튼 자리에 PC 조작과 재생목록을 넣는다.
  .put(/  \/\/ 안드로이드 뒤로가기 버튼[\s\S]*?nativeApp\.minimizeApp\(\);\n  \}\);\n/.exec(read('app.js'))[0], fs.readFileSync(path.join(__dirname, 'pc-part.js'), 'utf8'))
  // 시작: 지난 재생목록을 불러와 듣던 곡과 위치를 잡아 둔다.
  .cut('  async function start(restored) {', '})();', `  async function start() {
    migrateZipUris();
    playlist.tracks = groupedOrder(await B.loadPlaylist().catch(() => []));
    if (playlist.tracks.length) await openFolder(playlist);
    renderPlaylist();
    addPaths(await B.takeOpened(), { play: true });
    setTimeout(() => autoBackup(), 5000);
    setInterval(() => autoBackup(), 36e5); // 며칠씩 켜 두는 PC에서도 정한 날에 백업한다.
  }
  B.appVersion().then(version => { $('appVersion').textContent = \`DIV AUDIO APP 버전 \${version}\`; });
  start();
`)
  .text()
  .split(`!$('player').hidden`).join('playerShown()');

// ---- 복사 ----
if (DRY) {
  for (const m of misses) console.log('못 찾음:', m.split('\n').join('⏎'));
  console.log(misses.length ? `고칠 자리 ${misses.length}곳` : '모두 찾음');
  process.exit(misses.length ? 1 : 0);
}
fs.mkdirSync(TO, { recursive: true });
fs.writeFileSync(path.join(TO, 'index.html'), html);
fs.writeFileSync(path.join(TO, 'app.js'), app);
// libutil.js: 초성 검색, spell.js·spellmodel.js: 메모 띄어쓰기(모델은 단추를 처음 누를 때만 읽는다), dial.js: 다이얼 디자인, carousel.js·horse.js: 회전목마 디자인(horse.js는 처음 켤 때만 읽는다), gif.js: 움짤 내보내기, noise.png: 블랙 테마 배경 입자
for (const f of ['style.css', 'theme.css', 'gestures.js', 'playlog.js', 'gif.js', 'libutil.js', 'spell.js', 'spellmodel.js', 'dial.js', 'carousel.js', 'horse.js', 'noise.png']) fs.copyFileSync(path.join(FROM, f), path.join(TO, f));
// 북마크 이미지 글꼴(Pretendard, 리디바탕)
fs.cpSync(path.join(FROM, 'fonts'), path.join(TO, 'fonts'), { recursive: true });
console.log('완료');
