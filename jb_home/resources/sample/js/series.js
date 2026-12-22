// 시리즈 목록.
//
// 화면의 기준 자료는 시리즈(.sr_item) 안의 과정 한 칸(.sr_track li)과 그 data-* 하나뿐이다.
// 과정 수·총 시간·수료 수·버튼 문구·듣던 시리즈는 모두 거기서 읽어 render() 가 맞춘다.
//   data-state  done(수료) | ing(수강 중) | wait(신청 완료) | none(신청 전)     data-hours  교육시간
// 분야는 주소의 # 뒤 값(#care 등)으로 고른다 — 뒤로 가기와 링크 공유가 그대로 된다.
// 모달·토스트는 common.js(sstModal / sstToast)를 쓴다. [개발 연동] "연동:" 자리에 실제 이동·저장 요청을 넣는다.
document.addEventListener('DOMContentLoaded', () => {
    const wrap = document.querySelector('.sr_wrap');
    if (!wrap) return;

    const $ = (sel, root = wrap) => root.querySelector(sel);
    const $$ = (sel, root = wrap) => [...root.querySelectorAll(sel)];
    const list = $('.sr_list');
    const items = $$('.sr_item'); // 처음 순서가 추천순이다
    const links = [...document.querySelectorAll('.my_lnb [data-cate]')];
    const STATE = { done: '수료', ing: '수강 중', wait: '신청 완료', none: '' };

    const steps = (item) => $$('.sr_track li', item);
    const stepsOf = (item, state) => steps(item).filter(li => li.dataset.state === state);
    const nameOf = (root) => $('h3, strong', root).textContent;
    const hoursOf = (rows) => rows.reduce((sum, li) => sum + Number(li.dataset.hours), 0);
    const started = (item) => steps(item).some(li => li.dataset.state !== 'none');
    // 이어서 볼 과정 — 듣는 중인 것, 없으면 신청해 둔 것 중 앞선 것
    const nextOf = (item) => stepsOf(item, 'ing')[0] || stepsOf(item, 'wait')[0];

    // 관심 시리즈는 이 브라우저에 기억한다. 연동: 회원 정보에 저장하려면 이 두 곳을 바꾼다.
    let likes = [];
    try { likes = JSON.parse(localStorage.getItem('seriesLike')) || []; } catch { /* 저장소를 막아 둔 브라우저 */ }
    const saveLikes = () => { try { localStorage.setItem('seriesLike', JSON.stringify(likes)); } catch { /* 기억하지 못할 뿐이다 */ } };

    const renderItem = (item) => {
        const rows = steps(item);
        const none = stepsOf(item, 'none');
        const done = stepsOf(item, 'done').length;

        rows.forEach(li => {
            const note = $('span', li);
            note.textContent = `${li.dataset.hours}시간`;
            if (!STATE[li.dataset.state]) return;
            const state = document.createElement('em');
            state.textContent = STATE[li.dataset.state];
            note.append(state);
        });

        const total = document.createElement('b');
        total.textContent = `${rows.length}과정, ${hoursOf(rows)}시간`;
        $('[data-sum]', item).replaceChildren(total, done ? `${done}과정 수료` : started(item) ? '수강 중' : '');

        const button = $('[data-act]', item);
        const act = none.length ? 'apply' : nextOf(item) ? 'go' : 'done';
        button.dataset.act = act;
        button.className = act === 'apply' && started(item) ? 'bt-b-m po' : 'bt-a-m po';
        button.textContent = act === 'go' ? '이어보기' : act === 'done' ? '모두 수료'
            : none.length === rows.length ? '시리즈 신청' : `남은 ${none.length}과정 신청`;
        button.disabled = act === 'done';
        $('.like', item).setAttribute('aria-pressed', String(likes.includes(item.id)));
    };

    const renderNow = () => {
        const rate = (item) => stepsOf(item, 'done').length / steps(item).length;
        const item = items.filter(item => nextOf(item) && rate(item) > 0).sort((a, b) => rate(b) - rate(a))[0];
        const area = $('.sr_now');
        area.hidden = !item;
        if (!item) return;
        const next = nextOf(item);
        const done = stepsOf(item, 'done').length;
        $('[data-now="name"]').textContent = nameOf(item);
        $('[data-now="next"]').textContent = `${steps(item).indexOf(next) + 1}번째 과정 ${nameOf(next)}`;
        $('[data-now="count"]').textContent = `${done} / ${steps(item).length}과정`;
        $('progress', area).max = steps(item).length;
        $('progress', area).value = done;
        $('[data-now="go"]').onclick = () => go(item);
    };

    const sorters = {
        pick: () => 0,
        date: (a, b) => b.dataset.date.localeCompare(a.dataset.date),
        hours: (a, b) => hoursOf(steps(a)) - hoursOf(steps(b)),
    };
    const renderList = () => {
        const hash = location.hash.slice(1);
        const cate = links.some(link => link.dataset.cate === hash) ? hash : 'all';
        const view = $('#srView').value;
        const word = $('#srSearch').value.trim().toLowerCase();

        const hits = [...items].sort(sorters[$('#srSort').value]).filter(item =>
            (cate === 'all' || item.dataset.cate === cate)
            && (view === 'all' || (view === 'like' ? likes.includes(item.id) : started(item)))
            && [nameOf(item), ...steps(item).map(nameOf)].some(name => name.toLowerCase().includes(word)));
        items.forEach(item => { item.hidden = !hits.includes(item); });
        list.append(...hits);

        links.forEach(link => {
            const on = link.dataset.cate === cate;
            link.parentElement.classList.toggle('on', on);
            if (on) {
                link.setAttribute('aria-current', 'page');
                document.querySelectorAll('[data-cate-name]').forEach(text => { text.textContent = link.textContent; });
            } else link.removeAttribute('aria-current');
        });
        $('.sr_count b').textContent = `${hits.length}개`;
        $('.emptyBox').hidden = hits.length > 0;
    };
    const render = () => {
        items.forEach(renderItem);
        renderNow();
        renderList();
    };

    // 연동: 학습창 열기
    const go = (item) => sstToast({ icon: 'info', title: '학습창을 엽니다', text: nameOf(nextOf(item)) });

    // 이미 듣거나 수료한 과정은 빼고 나머지만 한 번에 신청한다.
    const apply = (item) => {
        const rows = stepsOf(item, 'none');
        const skip = steps(item).length - rows.length;
        sstModal({
            icon: 'quest', title: `${rows.length}과정을 신청할까요?`,
            text: `${nameOf(item)}, 모두 ${hoursOf(rows)}시간입니다.${skip ? ` 이미 신청한 ${skip}과정은 빼고 신청합니다.` : ''}`,
            showCancel: true, cancelText: '취소', confirmText: '신청',
            onConfirm: () => {
                // 연동: 수강신청에 성공했을 때 아래를 실행한다
                rows.forEach(li => { li.dataset.state = 'wait'; });
                render();
                sstToast({ icon: 'comple', title: '시리즈를 신청했습니다', text: `${nameOf(rows[0])}부터 시작해 보세요.` });
            },
        });
    };

    list.addEventListener('click', (e) => {
        const item = e.target.closest('.sr_item');
        const like = e.target.closest('.like');
        const act = e.target.closest('[data-act]')?.dataset.act;
        const course = e.target.closest('.sr_track a');
        if (like) {
            likes = likes.includes(item.id) ? likes.filter(id => id !== item.id) : [...likes, item.id];
            saveLikes();
            renderItem(item);
            if ($('#srView').value === 'like') renderList();
        }
        if (act === 'apply') apply(item);
        if (act === 'go') go(item);
        if (course) {
            // 연동: href 에 과정 상세 주소를 넣으면 이 안내는 지운다
            e.preventDefault();
            sstToast({ icon: 'info', title: '과정 상세로 이동합니다', text: nameOf(course) });
        }
    });
    $('#srView').addEventListener('change', renderList);
    $('#srSort').addEventListener('change', renderList);
    $('#srSearch').addEventListener('input', renderList);
    $('.sr_reset').addEventListener('click', () => {
        $('#srView').value = 'all';
        $('#srSearch').value = '';
        if (location.hash) location.hash = 'all'; // hashchange 가 목록을 다시 그린다
        renderList();
        $('#srSearch').focus();
    });
    window.addEventListener('hashchange', renderList);

    render();
});
