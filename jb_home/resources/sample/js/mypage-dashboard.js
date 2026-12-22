// 마이페이지 — 나의 학습(대시보드).
//
// 화면의 기준 자료는 수강 현황의 과정 한 줄(.cs_item)과 그 data-* 하나뿐이다. 탭 건수·D-day·할 일·달력·의무교육은
// 모두 거기서 읽어 refresh() 가 한 번에 다시 맞춘다 — 같은 정보를 여러 곳에 따로 적어 두면 서로 어긋난다.
//   data-state  ing(수강 중) | plan(수강 예정) | done(수료) | fail(미수료)
//   data-type   on(온라인) | off(오프라인)
//   data-duty   의무교육이면 붙인다
//   data-start / data-end  학습기간(YYYY-MM-DD)     data-last  최근 학습일     data-done  수료일
//   data-lesson / data-lesson-name / data-position  보던 차시와 위치     data-need  수료 기준까지 남은 차시     data-thumb  썸네일
// 버튼은 data-act 로 동작을 고른다. 할 일·의무교육의 버튼은 data-for="과정 id" 로 같은 동작을 부른다.
// 모달·토스트는 common.js(sstModal / sstDialog / sstToast)를 쓴다.
// 목록 조건은 탭을 닫을 때까지(sessionStorage), 맨 위 고정은 계속(localStorage) 기억한다.
// [개발 연동] "연동:" 표시가 있는 자리에 실제 화면 이동·저장 요청을 넣는다.
document.addEventListener('DOMContentLoaded', () => {
    const dash = document.querySelector('.my_dash');
    if (!dash) return;

    const $ = (sel, root = dash) => root.querySelector(sel);
    const $$ = (sel, root = dash) => [...root.querySelectorAll(sel)];
    const PAGE = 5; // 처음에 보여 줄 과정 수
    const DAY = 86400000;

    const toDate = (text) => {
        const [y, m, d] = text.split('-').map(Number);
        return new Date(y, m - 1, d);
    };
    const toKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map(n => String(n).padStart(2, '0')).join('-');
    const dot = (text) => text.replaceAll('-', '.');

    // 오늘 — 서버가 data-today 를 주면 그 날짜를, 없으면 사용자 PC 날짜를 쓴다.
    const today = toDate(dash.dataset.today || toKey(new Date()));
    // 챙겨야 할 날짜 — 온라인은 학습 마감일, 오프라인은 교육일
    const dueOf = (row) => row.dataset.type === 'off' ? row.dataset.start : row.dataset.end;
    const leftOf = (row) => Math.round((toDate(dueOf(row)) - today) / DAY);
    const nameOf = (row) => $('.tit', row).textContent;
    const isOpen = (row) => row.dataset.state === 'ing' || row.dataset.state === 'plan';

    const shortDate = (text) => `${toDate(text).getMonth() + 1}.${toDate(text).getDate()}`;
    const weekDate = (text) => `${shortDate(text)} (${'일월화수목금토'[toDate(text).getDay()]})`;

    // 저장소를 막아 둔 브라우저에서도 화면은 그대로 동작해야 한다.
    const load = (store, key, base) => {
        try { return JSON.parse(window[store].getItem(key)) ?? base; } catch { return base; }
    };
    const save = (store, key, value) => {
        try { window[store].setItem(key, JSON.stringify(value)); } catch { /* 기억하지 못할 뿐이다 */ }
    };
    const download = (name, type, text) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([text], { type }));
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };

    const list = $('.cs_list');
    const courses = () => $$('.cs_item', list);
    const tabs = $$('.sec_tabmenu li');


    /* 수강 현황 — 탭·유형·검색·정렬·고정·더보기 */
    let { filter = 'all', showAll = false, type = 'all', sort = 'due', word = '' } = load('sessionStorage', 'myDash', {});
    let pins = load('localStorage', 'myDashPin', []);

    const sorters = {
        // 진행 중인 과정을 마감이 가까운 순으로, 끝난 과정은 그 뒤에 최근 순으로
        due: (a, b) => isOpen(b) - isOpen(a)
            || (isOpen(a) ? leftOf(a) - leftOf(b) : b.dataset.end.localeCompare(a.dataset.end)),
        last: (a, b) => b.dataset.last.localeCompare(a.dataset.last),
        name: (a, b) => nameOf(a).localeCompare(nameOf(b), 'ko'),
    };

    const isType = (row) => type === 'all' || (type === 'duty' ? 'duty' in row.dataset : row.dataset.type === type);

    const renderList = () => {
        const isPin = (row) => pins.includes(row.id);
        const rows = courses().sort((a, b) => isPin(b) - isPin(a) || sorters[sort](a, b));
        const hits = rows.filter(row => (filter === 'all' || row.dataset.state === filter) && isType(row)
            && nameOf(row).toLowerCase().includes(word.trim().toLowerCase()));

        rows.forEach(row => {
            const index = hits.indexOf(row);
            row.hidden = index < 0 || (!showAll && index >= PAGE);
            row.classList.toggle('pin', isPin(row));
            list.append(row);
        });
        tabs.forEach(li => {
            const on = li.dataset.filter === filter;
            li.classList.toggle('on', on);
            $('button', li).setAttribute('aria-pressed', String(on));
        });
        $('#csType').value = type;
        $('#csSort').value = sort;
        if ($('#csSearch').value !== word) $('#csSearch').value = word;

        const more = $('.cs_all');
        more.hidden = showAll || hits.length <= PAGE;
        more.textContent = `${hits.length - PAGE}개 과정 더보기`;
        $('.emptyBox').hidden = hits.length > 0;
        save('sessionStorage', 'myDash', { filter, showAll, type, sort, word });
    };
    const resetList = () => {
        filter = 'all';
        type = 'all';
        word = '';
        renderList();
    };

    tabs.forEach(tab => $('button', tab).addEventListener('click', () => {
        filter = tab.dataset.filter;
        showAll = false;
        renderList();
    }));
    $('#csSearch').addEventListener('input', (e) => { word = e.target.value; renderList(); });
    $('#csSort').addEventListener('change', (e) => { sort = e.target.value; renderList(); });
    $('#csType').addEventListener('change', (e) => { type = e.target.value; renderList(); });
    $('.cs_all').addEventListener('click', () => { showAll = true; renderList(); });
    $('.cs_reset').addEventListener('click', () => { resetList(); $('#csSearch').focus(); });

    // 일정에서 과정을 누르면 목록의 그 줄로 데려간다.
    const goCourse = (row) => {
        showAll = true;
        resetList();
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row.classList.remove('find');
        void row.offsetWidth; // 같은 줄을 다시 눌러도 강조가 처음부터 돌게 한다
        row.classList.add('find');
        $('.cs_btn button', row).focus({ preventScroll: true });
    };


    /* 보던 강의 — 이어볼 수 있는 과정을 최근 순으로 넘겨 본다 */
    let nowIndex = 0;

    // 마감까지 어떤 속도로 들으면 되는지
    const paceOf = (row) => {
        const need = Number(row.dataset.need);
        const left = leftOf(row);
        if (need <= 1) return '1차시만 더 들으면 시험을 볼 수 있습니다';
        if (left <= need) return `하루 ${Math.ceil(need / Math.max(left, 1))}차시씩 들으면 마감 전에 마칩니다`;
        return `${Math.floor(left / need)}일에 1차시씩 들으면 마감 전에 마칩니다`;
    };
    const renderNow = () => {
        const rows = courses().filter(row => row.dataset.state === 'ing' && row.dataset.lesson).sort(sorters.last);
        const area = $('.now_learn');
        area.hidden = !rows.length;
        if (!rows.length) return;

        nowIndex = (nowIndex + rows.length) % rows.length;
        const row = rows[nowIndex];
        const rate = $('[data-cond="rate"] progress', row).value;
        const ago = Math.round((today - toDate(row.dataset.last)) / DAY);
        const fill = (key, text) => { $(`[data-now="${key}"]`, area).textContent = text; };
        fill('last', ago < 1 ? '오늘 학습' : ago === 1 ? '어제 학습' : `${ago}일 전 학습`);
        fill('index', `${nowIndex + 1} / ${rows.length}`);
        fill('name', nameOf(row));
        fill('lesson', `${row.dataset.lesson} ${row.dataset.lessonName}, ${row.dataset.position}부터`);
        fill('pace', paceOf(row));
        fill('rate', `${rate}%`);
        $('progress', area).value = rate;
        $('.now_nav', area).hidden = rows.length < 2;

        // 썸네일이 없는 과정은 차시를 대신 보여 준다.
        const thumb = $('.thumb', area);
        const image = $('img', thumb);
        image.hidden = !row.dataset.thumb;
        if (row.dataset.thumb) image.src = row.dataset.thumb;
        $('b', thumb).textContent = row.dataset.thumb ? '' : row.dataset.lesson;
        thumb.setAttribute('aria-label', `${nameOf(row)} 이어보기`);
        $$('[data-act]', area).forEach(button => { button.dataset.for = row.id; });
    };
    $('.now_nav .prev').addEventListener('click', () => { nowIndex--; renderNow(); });
    $('.now_nav .next').addEventListener('click', () => { nowIndex++; renderNow(); });


    /* 달력 — 진행 중인 과정의 마감일·교육일을 찍는다 */
    let month = new Date(today.getFullYear(), today.getMonth(), 1);
    let picked = '';

    const agendaItem = (key, row) => {
        const off = row.dataset.type === 'off';
        const li = document.createElement('li');
        const button = document.createElement('button');
        const time = document.createElement('time');
        const name = document.createElement('p');
        const note = document.createElement('span');
        button.type = 'button';
        time.dateTime = key;
        time.textContent = weekDate(key);
        note.textContent = off ? `교육일, ${row.dataset.place}` : '학습 마감';
        name.append(nameOf(row), note);
        button.append(time, name);
        button.addEventListener('click', () => goCourse(row));
        li.append(button);
        return li;
    };

    const renderCalendar = () => {
        const year = month.getFullYear();
        const mon = month.getMonth();
        const due = new Map();
        courses().filter(isOpen).forEach(row => {
            const key = dueOf(row);
            due.set(key, [...(due.get(key) || []), row]);
        });

        $('.cal_nav p').textContent = `${year}년 ${mon + 1}월`;
        const body = $('.cal_tb tbody');
        body.replaceChildren();
        const last = new Date(year, mon + 1, 0).getDate();
        const blank = month.getDay();
        for (let i = 0; i < Math.ceil((blank + last) / 7) * 7; i++) {
            if (i % 7 === 0) body.insertRow();
            const cell = body.lastElementChild.insertCell();
            const day = i - blank + 1;
            if (day < 1 || day > last) continue;

            const key = toKey(new Date(year, mon, day));
            const count = due.get(key)?.length || 0;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = day;
            button.dataset.date = key;
            button.setAttribute('aria-pressed', String(key === picked));
            button.setAttribute('aria-label', `${mon + 1}월 ${day}일${count ? `, 일정 ${count}건` : ''}`);
            button.classList.toggle('has', count > 0);
            if (key === toKey(today)) button.setAttribute('aria-current', 'date');
            cell.append(button);
        }

        // 아래 목록 — 고른 날이 있으면 그날, 없으면 이 달 전체
        const prefix = picked || toKey(month).slice(0, 7);
        const agenda = [...due.keys()].filter(key => key.startsWith(prefix)).sort()
            .flatMap(key => due.get(key).map(row => agendaItem(key, row)));
        if (!agenda.length) {
            const none = document.createElement('li');
            none.className = 'none_item';
            none.textContent = picked ? '이 날은 일정이 없습니다.' : '이 달은 일정이 없습니다.';
            agenda.push(none);
        }
        $('.cal_list').replaceChildren(...agenda);
        $('.cal_plan > p').textContent = `${picked ? weekDate(picked) : `${mon + 1}월`} 일정`;
    };

    const showMonth = (date) => {
        month = new Date(date.getFullYear(), date.getMonth(), 1);
        picked = '';
        renderCalendar();
    };
    $('.cal_prev').addEventListener('click', () => showMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)));
    $('.cal_next').addEventListener('click', () => showMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)));
    $('.cal_today').addEventListener('click', () => showMonth(today));
    $('.cal_tb').addEventListener('click', (e) => {
        const date = e.target.closest('button')?.dataset.date;
        if (!date) return;
        // 같은 날을 한 번 더 누르면 선택을 풀고 이 달 전체로 돌아간다.
        picked = picked === date ? '' : date;
        renderCalendar();
        $(`[data-date="${date}"]`).focus();
    });


    /* 과정 자료가 바뀌면 화면 전체를 다시 맞춘다 */
    const refresh = () => {
        const rows = courses();

        tabs.forEach(tab => {
            const key = tab.dataset.filter;
            $('b', tab).textContent = key === 'all' ? rows.length : rows.filter(row => row.dataset.state === key).length;
        });

        // 끝났거나 취소한 과정의 할 일은 뺀다.
        $$('.now_todo li').forEach(li => {
            const row = document.getElementById($('button', li).dataset.for);
            if (!row || !isOpen(row)) li.remove();
        });
        const todos = $$('.now_todo li').length;
        $('.now_todo .now_tit b').textContent = todos;
        $('.todo_none').hidden = todos > 0;

        // D-day — 사흘 안이면 빨강으로 올린다.
        $$('[data-dday]').forEach(label => {
            const left = leftOf(document.getElementById(label.dataset.dday));
            label.textContent = left > 0 ? `D-${left}` : left === 0 ? '오늘' : '마감';
            label.classList.toggle('de', left <= 3);
            label.classList.toggle('po', left > 3);
        });

        $$('[data-count]').forEach(text => {
            const count = rows.filter(row => text.dataset.count === 'done' ? row.dataset.state === 'done' : isOpen(row)).length;
            text.textContent = `${count}건`;
        });

        const thisMonth = toKey(today).slice(0, 7);
        document.querySelector('[data-month-count]').textContent =
            `${rows.filter(row => isOpen(row) && dueOf(row).startsWith(thisMonth)).length}건`;

        // 의무교육 — 연결된 과정이 수료되면 이수로 바꾼다.
        const duties = $$('.duty_list li');
        duties.forEach(li => {
            const row = document.getElementById(li.dataset.course);
            if (row?.dataset.state !== 'done' || li.classList.contains('done')) return;
            const button = $('button', li);
            button.className = 'bt-b-s';
            button.dataset.act = 'cert';
            button.textContent = '수료증';
            $('span', li).textContent = `${dot(row.dataset.done)} 수료`;
            li.classList.add('done');
        });
        const passed = duties.filter(li => li.classList.contains('done')).length;
        $('.duty_sum dd').textContent = `${passed} / ${duties.length}과목`;
        $('.duty_sum progress').value = passed;

        renderNow();
        renderList();
        renderCalendar();
    };

    // 마지막 조건을 채운 과정을 수료로 바꾼다.
    const complete = (row) => {
        row.dataset.state = 'done';
        row.dataset.done = toKey(today);
        const survey = $('[data-cond="survey"]', row);
        survey.className = 'ok';
        $('b', survey).textContent = '완료';
        $('span', survey).textContent = '필수 참여';
        $('progress', survey).value = 1;

        const due = document.createElement('strong');
        const date = document.createElement('span');
        due.textContent = '수료';
        date.textContent = shortDate(row.dataset.done);
        $('.cs_due', row).replaceChildren(due, date);

        const button = $('.cs_btn [data-act]', row);
        button.dataset.act = 'cert';
        button.className = 'bt-b-m po';
        button.textContent = '수료증 보기';
        refresh();
    };


    /* 수료증 레이어 */
    const layer = document.getElementById('certLayer');
    let opener = null;

    const openCerts = (rows, button) => {
        const base = $('.cert', layer);
        const sheets = rows.map(row => {
            const sheet = base.cloneNode(true);
            const fill = (key, text) => { $(`[data-cert="${key}"]`, sheet).textContent = text; };
            const done = toDate(row.dataset.done);
            fill('no', row.dataset.certNo);
            fill('name', nameOf(row));
            fill('period', `${dot(row.dataset.start)} ~ ${dot(row.dataset.end)}`);
            fill('hours', `${row.dataset.hours}시간`);
            fill('date', `${done.getFullYear()}년 ${done.getMonth() + 1}월 ${done.getDate()}일`);
            return sheet;
        });
        $('.cert_list', layer).replaceChildren(...sheets);
        $('#certTit', layer).textContent = rows.length > 1 ? `수료증 ${rows.length}장` : '수료증 미리보기';
        opener = button;
        layer.classList.add('open');
        $('.layerItem', layer).scrollTop = 0;
        $('.layerClose', layer).focus();
    };
    const closeCert = () => {
        layer.classList.remove('open');
        opener?.focus();
    };

    layer.addEventListener('click', (e) => {
        if (!e.target.closest('.layerItem') || e.target.closest('.layerClose, [data-layer-cancel]')) closeCert();
    });
    $('[data-print]', layer).addEventListener('click', () => window.print());
    document.addEventListener('keydown', (e) => {
        if (!layer.classList.contains('open')) return;
        if (e.key === 'Escape') closeCert();
        if (e.key !== 'Tab') return;
        // 열려 있는 동안 Tab 을 팝업 안에 가둔다.
        const buttons = $$('button', layer);
        const [from, to] = e.shiftKey ? [buttons[0], buttons.at(-1)] : [buttons.at(-1), buttons[0]];
        if (document.activeElement !== from) return;
        e.preventDefault();
        to.focus();
    });


    /* 바로 처리 */
    // 캘린더 파일(.ics) — 하루짜리 일정에 하루 전 알림을 붙인다. 휴대폰·구글·아웃룩 캘린더가 모두 읽는다.
    const saveCalendar = (rows) => {
        const escape = (text) => text.replace(/[\\;,]/g, '\\$&');
        const stamp = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
        const events = rows.flatMap(row => {
            const off = row.dataset.type === 'off';
            const next = toDate(dueOf(row));
            next.setDate(next.getDate() + 1);
            const title = `${off ? '[교육]' : '[학습 마감]'} ${nameOf(row)}`;
            return ['BEGIN:VEVENT', `UID:${row.id}-${dueOf(row)}@mypage`, `DTSTAMP:${stamp}`,
                `DTSTART;VALUE=DATE:${dueOf(row).replaceAll('-', '')}`, `DTEND;VALUE=DATE:${toKey(next).replaceAll('-', '')}`,
                `SUMMARY:${escape(title)}`,
                ...(off ? [`LOCATION:${escape(row.dataset.place)}`, `DESCRIPTION:${escape(row.dataset.when)}`] : []),
                'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escape(title)}`, 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT'];
        });
        download('학습일정.ics', 'text/calendar;charset=utf-8',
            ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//mypage//learning//KO', ...events, 'END:VCALENDAR', ''].join('\r\n'));
        sstToast({ icon: 'comple', title: '일정 파일을 저장했습니다', text: '파일을 열면 캘린더에 추가됩니다.' });
    };
    // 이수내역 — 맨 앞의 BOM 이 있어야 엑셀이 한글을 깨뜨리지 않는다.
    const saveHistory = (rows) => {
        const table = [['과정명', '구분', '학습 시작일', '학습 종료일', '수료일', '교육시간', '수료증 번호'],
            ...rows.map(row => [nameOf(row), 'duty' in row.dataset ? '의무교육' : '일반', row.dataset.start, row.dataset.end,
                row.dataset.done, row.dataset.hours, row.dataset.certNo])];
        const text = table.map(line => line.map(cell => `"${String(cell).replaceAll('"', '""')}"`).join(',')).join('\r\n');
        download(`이수내역_${toKey(today)}.csv`, 'text/csv;charset=utf-8', `\uFEFF${text}`);
        sstToast({ icon: 'comple', title: '이수내역을 내려받았습니다', text: `수료한 과정 ${rows.length}건` });
    };
    $$('[data-tool]').forEach(button => button.addEventListener('click', () => {
        const tool = button.dataset.tool;
        const rows = courses().filter(row => tool === 'ics' ? isOpen(row) : row.dataset.state === 'done');
        if (!rows.length) {
            sstToast({ icon: 'info', title: tool === 'ics' ? '저장할 일정이 없습니다' : '아직 수료한 과정이 없습니다' });
            return;
        }
        ({ ics: saveCalendar, csv: saveHistory, certs: openCerts })[tool](rows, button);
    }));


    /* 버튼 동작 */

    const actions = {
        // 연동: 학습창 열기 — 확인창 없이 보던 위치에서 바로 시작한다
        resume: (row) => sstToast({ icon: 'info', title: '학습창을 엽니다', text: `${row.dataset.lesson} ${row.dataset.position}부터` }),
        // 연동: 강의 목록 화면 이동
        lessons: (row) => sstToast({ icon: 'info', title: '강의 목록으로 이동합니다', text: nameOf(row) }),
        pin: (row) => {
            pins = pins.includes(row.id) ? pins.filter(id => id !== row.id) : [...pins, row.id];
            save('localStorage', 'myDashPin', pins);
            renderList();
            $('.cs_more', row).focus();
        },
        ics: (row) => saveCalendar([row]),
        // 연동: 강의자료 내려받기
        file: (row) => sstToast({ icon: 'info', title: '강의자료를 내려받습니다', text: nameOf(row) }),
        // 연동: 과정이 선택된 문의 작성 화면 이동
        ask: (row) => sstToast({ icon: 'info', title: '문의 작성으로 이동합니다', text: nameOf(row) }),
        exam: (row) => sstModal({
            icon: 'warning', title: '시험을 시작할까요?',
            text: '제한시간은 30분이고 60점 이상이면 합격입니다. 시작하면 응시 기회 3회 중 1회를 사용합니다.',
            showCancel: true, cancelText: '나중에', confirmText: '시험 시작',
            // 연동: 시험 화면 이동
            onConfirm: () => sstToast({ icon: 'info', title: '시험 화면으로 이동합니다', text: nameOf(row) }),
        }),
        survey: (row) => sstDialog({
            icon: 'quest', title: '만족도 설문', text: `${nameOf(row)}, 어떠셨나요?`,
            form: `<div>
                    <select aria-label="만족도">
                        <option value="">만족도를 선택해 주세요</option>
                        <option value="5">매우 만족</option>
                        <option value="4">만족</option>
                        <option value="3">보통</option>
                        <option value="2">불만족</option>
                        <option value="1">매우 불만족</option>
                    </select>
                    <p class="cau-m er" role="alert"><i></i><span>만족도를 선택해야 제출할 수 있습니다.</span></p>
                </div>`,
            confirmText: '제출', cancelText: '나중에',
            onConfirm: (form) => {
                if (!$('select', form).value) {
                    form.firstElementChild.classList.add('set__er');
                    return false;
                }
                // 연동: 설문 저장에 성공했을 때 아래를 실행한다
                complete(row);
                sstToast({ icon: 'comple', title: '수료했습니다', text: `${nameOf(row)} 수료증을 바로 받을 수 있습니다.` });
            },
        }),
        guide: (row) => sstModal({
            icon: 'info', title: nameOf(row),
            text: `${row.dataset.when}, ${row.dataset.place}. 준비물은 ${row.dataset.bring}입니다.`,
        }),
        cancel: (row) => sstModal({
            icon: 'warning', title: '수강을 취소할까요?',
            text: '취소한 뒤 정원이 차면 다시 신청할 수 없습니다.',
            showCancel: true, cancelText: '그대로 두기', confirmText: '수강 취소',
            onConfirm: () => {
                // 연동: 수강 취소에 성공했을 때 아래를 실행한다
                const name = nameOf(row);
                row.remove();
                refresh();
                sstToast({ icon: 'comple', title: '수강을 취소했습니다', text: name });
            },
        }),
        retry: (row) => sstModal({
            icon: 'quest', title: '다시 수강할까요?',
            text: '진도와 시험 점수는 처음부터 새로 시작합니다.',
            showCancel: true, confirmText: '재수강 신청',
            // 연동: 재수강 신청
            onConfirm: () => sstToast({ icon: 'comple', title: '재수강을 신청했습니다', text: nameOf(row) }),
        }),
        cert: (row, button) => openCerts([row], button),
    };

    // 과정별 메뉴 — 상태에 맞는 항목만 담아 누른 줄에 하나만 연다.
    const closeMenu = () => {
        $('.cs_menu')?.remove();
        $('.cs_more[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
    };
    const openMenu = (row, more) => {
        const items = [
            ['pin', pins.includes(row.id) ? '맨 위 고정 해제' : '맨 위에 고정'],
            ['file', '강의자료 내려받기'],
            ['ask', '이 과정 문의하기'],
            ...(isOpen(row) ? [['ics', '캘린더에 저장'], ['cancel', '수강 취소']] : []),
        ];
        const menu = document.createElement('ul');
        menu.className = 'cs_menu';
        menu.append(...items.map(([act, text]) => {
            const li = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.act = act;
            button.textContent = text;
            li.append(button);
            return li;
        }));
        more.after(menu);
        more.setAttribute('aria-expanded', 'true');
        $('button', menu).focus();
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.cs_more')) closeMenu(); });
    list.addEventListener('keydown', (e) => {
        const menu = $('.cs_menu');
        if (!menu) return;
        const buttons = $$('button', menu);
        const index = buttons.indexOf(document.activeElement);
        if (e.key === 'Escape') {
            const more = menu.previousElementSibling;
            closeMenu();
            more.focus();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            buttons.at((index + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length).focus();
        } else if (e.key === 'Tab') closeMenu();
    });

    dash.addEventListener('click', (e) => {
        const more = e.target.closest('.cs_more');
        if (more) {
            const opened = more.getAttribute('aria-expanded') === 'true';
            closeMenu();
            if (!opened) openMenu(more.closest('.cs_item'), more);
            return;
        }
        const button = e.target.closest('[data-act]');
        if (!button) return;
        const row = button.closest('.cs_item') || document.getElementById(button.dataset.for);
        actions[button.dataset.act](row, button);
    });

    refresh();
});
