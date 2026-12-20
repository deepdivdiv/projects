// 시간 표기와 파일 이름 규칙. 화면(window.Naming)과 테스트(require) 둘 다 쓴다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Naming = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad = (n, w = 2) => String(n).padStart(w, '0');

  // 초 → "HH:MM:SS.mmm"
  function formatTime(sec, sep = ':') {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const ms = Math.round(sec * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return `${pad(h)}${sep}${pad(m)}${sep}${pad(s)}.${pad(ms % 1000, 3)}`;
  }

  // 눈금용 짧은 표기
  function formatShort(sec, step) {
    const ms = Math.round(sec * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    let t = h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    if (step < 1) t += '.' + pad(ms % 1000, 3).slice(0, step < 0.01 ? 3 : step < 0.1 ? 2 : 1);
    return t;
  }

  // "1:02:03.5", "02:03", "123.25", "1,5" 같은 글을 초로. 못 읽으면 NaN.
  function parseTime(text) {
    const str = String(text == null ? '' : text).trim().replace(',', '.');
    if (!str) return NaN;
    if (!/^\d+(:\d+){0,2}(\.\d*)?$/.test(str) && !/^\d*\.\d+$/.test(str)) return NaN;
    const parts = str.split(':');
    let sec = 0;
    for (let i = 0; i < parts.length; i++) {
      const v = parseFloat(parts[i] || '0');
      if (i > 0 && i < parts.length - 1 && v >= 60) return NaN;
      sec = sec * 60 + v;
    }
    if (parts.length > 1 && parseFloat(parts[parts.length - 1]) >= 60) return NaN;
    return sec;
  }

  // 파일 이름에 쓸 수 없는 글자를 바꾼다.
  function sanitize(name) {
    let s = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
    s = s.replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
    if (s.length > 180) s = s.slice(0, 180).trim();
    return s;
  }

  const TOKENS = {
    '파일명': 'name', FILENAME: 'name',
    '번호': 'num', NUM: 'num',
    '구간이름': 'label', LABEL: 'label',
    '시작': 'start', START: 'start',
    '끝': 'end', END: 'end',
    '길이': 'dur', DURATION: 'dur',
  };

  // 템플릿에 값을 넣는다. 값이 비면 붙어 있던 구분자 하나도 함께 지운다.
  // ctx: { name, index(0부터), total, label, start, end }
  function renderName(template, ctx) {
    const digits = Math.max(2, String(ctx.total || 1).length);
    const values = {
      name: ctx.name || '',
      num: pad((ctx.index || 0) + 1, digits),
      label: ctx.label || '',
      start: formatTime(ctx.start, '.'),
      end: formatTime(ctx.end, '.'),
      dur: formatTime((ctx.end || 0) - (ctx.start || 0), '.'),
    };
    const re = /([-_ .]?)\{([^{}]+)\}/g;
    let out = String(template || '').replace(re, (all, sepBefore, key) => {
      const k = TOKENS[key] || TOKENS[key.toUpperCase()];
      if (!k) return all;
      const v = values[k];
      return v ? sepBefore + v : '';
    });
    out = out.replace(/^[-_ .]+/, '');
    out = sanitize(out);
    return out || sanitize(`${values.name}-${values.num}`) || `segment-${values.num}`;
  }

  return { formatTime, formatShort, parseTime, sanitize, renderName, TOKENS };
});
