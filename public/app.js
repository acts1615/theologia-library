(() => {
'use strict';
const D = window.theologiaDesktop; // Electron 연동 (브라우저에서 열면 없음)
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { unread: '읽을 예정', reading: '읽는 중', finished: '완독' };
const TONES = ['olive', 'rust', 'navy', 'plum', 'sand', 'char', 'blue', 'teal'];

const S = {
  lib: { folders: [], works: [], files: [] }, ref: { bibleBooks: [], categories: [] }, settings: {},
  sideOff: (() => { try { return localStorage.getItem('tl.sideOff') === '1'; } catch (e) { return false; } })(),
  nav: 'home', kind: '', category: '', bible: '', bibleOpen: {}, q: '', sort: 'read', mode: 'meta', tq: '', tscope: 'filter', tRan: false, noText: null, view: (() => { try { return localStorage.getItem('tl.view') || 'card'; } catch (e) { return 'card'; } })(), open: null, checked: new Set(), limit: 120,
  busy: '', refreshing: false, saveState: '',
};
let filesBy = new Map(); // workId -> files[]

// ---------- 유틸 ----------
async function api(path, method = 'GET', body, keepalive) {
  const r = await fetch(path, { method, keepalive: !!keepalive, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  if (!r.ok) throw new Error((j && j.error) || `요청 실패 (${r.status})`);
  return j;
}
function toast(msg, err) {
  let box = $('.toasts'); if (!box) { box = document.createElement('div'); box.className = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg; box.appendChild(t);
  setTimeout(() => t.remove(), err ? 6000 : 3800);
}
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const base = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const fmtSize = (n) => n == null ? '' : n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
const pct = (w) => w.totalPages > 0 ? Math.min(100, Math.round((w.currentPage / w.totalPages) * 100)) : (w.status === 'finished' ? 100 : 0);
const num = (n) => Number(n).toLocaleString('ko-KR');

function reindex() {
  filesBy = new Map();
  for (const f of S.lib.files) { if (!filesBy.has(f.workId)) filesBy.set(f.workId, []); filesBy.get(f.workId).push(f); }
  for (const arr of filesBy.values()) arr.sort((a, b) => (a.partNumber ?? 1e9) - (b.partNumber ?? 1e9) || a.name.localeCompare(b.name, 'ko', { numeric: true }));
  if (S.open && !S.lib.works.some((w) => w.id === S.open)) S.open = null;
  for (const id of [...S.checked]) if (!S.lib.works.some((w) => w.id === id)) S.checked.delete(id);
}
const work = (id) => S.lib.works.find((w) => w.id === id) || (S.tmpWorks || []).find((w) => w.id === id);
const PAPER_CATS = new Set(['학위 논문', '신학 논문']);
const kindOf = (w) => (w.kind === '논문' || w.kind === '책') ? w.kind : (PAPER_CATS.has(w.category) ? '논문' : '책');
const catsOf = (w) => [...new Set([w.category, ...(w.categories || [])].filter(Boolean))];
const filesOf = (w) => filesBy.get(w.id) || [];
const hasMissing = (w) => filesOf(w).some((f) => f.missing);
const needsCheck = (w) => w.review || hasMissing(w);

function setLib(lib) { S.tmpWorks = lib.works.filter((w) => w.temp); S.lib = { ...lib, works: lib.works.filter((w) => !w.temp) }; reindex(); }

// ---------- 필터/정렬 ----------
function visibleWorks(noQ) {
  const toks = noQ ? [] : S.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let list = S.lib.works.filter((w) => {
    if (S.nav === 'reading' && w.status !== 'reading') return false;
    if (S.nav === 'unread' && w.status !== 'unread') return false;
    if (S.nav === 'finished' && w.status !== 'finished') return false;
    if (S.nav === 'review' && !needsCheck(w)) return false;
    if (S.nav === 'readlist' && !w.inList) return false;
    if (S.nav === 'notext' && !(S.noText && S.noText.has(w.id))) return false;
    if (S.nav === 'unmatched' && (w.isbn || w.fillState === 'done')) return false;
    if (S.nav === 'fillcand' && !(w.fillState === 'nomatch' && !w.isbn && (w.fillCands || []).length)) return false;
    if (S.nav === 'lowclass' && !(w.classSource === 'auto' && w.classConf === 'low')) return false;
    if (S.kind && kindOf(w) !== S.kind) return false;
    if (S.category === '__none' ? catsOf(w).length : S.category && !catsOf(w).includes(S.category)) return false;
    if (S.bible && !w.bibleBooks.includes(S.bible)) return false;
    if (toks.length) {
      const hay = [w.title, w.author, w.publisher, w.isbn, w.year, catsOf(w).join(' '), w.note, w.tags.join(' '), w.bibleBooks.join(' '), filesOf(w).map((f) => f.name).join(' ')].join(' ').toLowerCase();
      if (!toks.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
  const ko = (a, b) => String(a).localeCompare(String(b), 'ko', { numeric: true });
  const idn = (w) => parseInt(w.id.slice(1), 10) || 0;
  if (S.sort === 'read') list.sort((a, b) => String(b.lastReadAt || '').localeCompare(String(a.lastReadAt || '')) || idn(b) - idn(a));
  else if (S.sort === 'recent') list.sort((a, b) => idn(b) - idn(a));
  else if (S.sort === 'title') list.sort((a, b) => ko(a.title, b.title));
  else if (S.sort === 'author') list.sort((a, b) => (a.author ? 0 : 1) - (b.author ? 0 : 1) || ko(a.author, b.author) || ko(a.title, b.title));
  else if (S.sort === 'progress') list.sort((a, b) => pct(b) - pct(a) || ko(a.title, b.title));
  return list;
}

// ---------- 렌더 ----------
// 왼쪽 사이드바 접기: 상태는 이 기기에 기억한다
function setSide(off) {
  S.sideOff = !!off; document.body.classList.toggle('side-off', S.sideOff);
  try { localStorage.setItem('tl.sideOff', S.sideOff ? '1' : '0'); } catch (e) {}
}
// 사이드바가 펼쳐져 있을 때 빈 곳을 누르면 접는다. 책을 보는 중에는 책 화면 아무 데나, 서재에서는 아무것도 없는 빈 바탕을 누를 때.
document.addEventListener('mousedown', (e) => {
  if (S.sideOff || document.body.classList.contains('pane') || isTopNav()) return;
  const t = e.target; if (!t || !t.closest || t.closest('.side') || t.closest('[data-act=side-toggle]')) return;
  if (document.querySelector('.reader')) { if (t.closest('.reader')) setSide(true); return; }
  if (t.matches && t.matches('.main,.bar,.content,.grid,#selbar')) setSide(true);
}, true);
// 메뉴 위치: 왼쪽 사이드바(기본) 또는 상단 메뉴. 이 기기에만 기억한다.
function isTopNav() { try { return localStorage.getItem('tl.nav') === 'top'; } catch (e) { return false; } }
function applyNav() { document.body.classList.toggle('nav-top', isTopNav()); }
// 상단 메뉴: 메뉴 밖을 누르거나 항목을 고르면 닫는다
document.addEventListener('click', (e) => {
  if (!S.tn) return; const t = e.target; if (!t || !t.closest) return;
  if (t.closest('[data-act=tn]')) return;
  const inside = t.closest('.tn-menu,.tn-panel'); const a = t.closest('[data-act]');
  if (inside && !a) return;
  if (inside && a && /^(rescan|rm-folder|rescan-all|fill-run|fill-stop|sync-pick|sync-new|sync-run)$/.test(a.dataset.act)) return;
  S.tn = ''; setTimeout(renderSide, 0);
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.tn) { S.tn = ''; renderSide(); } });
function renderShell() {
  $('#app').innerHTML = `
  <div class="shell">
    <aside class="side">
      <div class="brand" data-act="go-home" title="첫 화면으로" role="button" tabindex="0"><div class="brand-mark">T</div><div><b>Theologia Library</b><small>개인 신학 서재 <span class="ver" title="앱 버전">ver${esc((S.settings && S.settings.version) || '')}</span></small></div></div>
      <div class="side-scroll" id="side"></div>
      <div class="side-foot">
        <button class="btn primary" data-act="add-folder">＋ 폴더 연결</button>
        <button class="btn" data-act="settings">설정</button>
      </div>
    </aside>
    <section class="main">
      <div class="topnav" id="topnav" hidden></div>
      <div class="bar">
        <button class="icon-btn side-tg" data-act="side-toggle" title="사이드바 접기·펴기 (Ctrl+B)" aria-label="사이드바 접기·펴기">☰</button>
        <div class="seg modeseg" title="무엇을 찾을까요"><button data-act="mode" data-v="meta" class="on">제목·저자</button><button data-act="mode" data-v="text">본문</button></div>
        <div class="search"><input id="q" type="search" placeholder="전체 검색: 제목·저자·출판사·성경 책·태그   ( / )" autocomplete="off" /></div>
        <select id="scope" title="본문을 찾을 범위"></select>
        <select id="sort" title="정렬">
          <option value="read">최근 읽은순</option><option value="recent">최근 추가순</option><option value="title">제목순</option><option value="author">저자순</option><option value="progress">진행률순</option>
        </select>
        <div class="seg viewseg" title="보기 방식"><button data-act="view" data-v="card" class="${S.view === 'card' ? 'on' : ''}">카드</button><button data-act="view" data-v="list" class="${S.view === 'list' ? 'on' : ''}">목록</button></div>
        <button class="btn sm" id="split-open" title="여러 권을 나란히 놓고 보기 (2권·4권)">⫼ 분할</button>
        <span class="count" id="count"></span>
      </div>
      <div id="selbar" class="selbar" hidden></div>
      <div class="content" id="content"></div>
    </section>
    <aside class="drawer" id="drawer" hidden></aside>
  </div>`;
  $('#q').addEventListener('input', (e) => { if (S.mode === 'text') { S.tq = e.target.value; return; } sugInput(e.target.value); });
  $('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (S.mode === 'text') runText(true); else commitQuery($('#q').value); } else if (e.key === 'Escape') hideSug(); });
  $('#q').addEventListener('focus', () => { if (S.mode !== 'text') drawSug($('#q').value); });
  $('#q').addEventListener('blur', () => setTimeout(hideSug, 150));
  $('#scope').addEventListener('change', (e) => { S.tscope = e.target.value; if (S.tq) runText(true); });
  $('#sort').addEventListener('change', (e) => { S.sort = e.target.value; renderList(); });
  setSide(S.sideOff); applyNav();
}

// 구약·신약 묶음: 직접 펼치거나 접은 값이 우선, 정하지 않았으면 선택한 책이 있는 쪽만 펼친다
function isBibleOpen(t) {
  if (S.bibleOpen[t] !== undefined) return S.bibleOpen[t];
  return !!(S.bible && (S.ref.bibleBooks || []).some((b) => b.testament === t && b.name === S.bible));
}
function renderSide() {
  const w = S.lib.works;
  const cnt = { all: w.length, readlist: 0, reading: 0, unread: 0, finished: 0, review: 0 };
  const cats = new Map(); let none = 0, low = 0; const bcount = new Map(); const kcnt = { '책': 0, '논문': 0 };
  for (const x of w) {
    kcnt[kindOf(x)]++; cnt[x.status]++; if (x.inList) cnt.readlist++; if (needsCheck(x)) cnt.review++;
    const cs = catsOf(x); if (cs.length) for (const c of cs) cats.set(c, (cats.get(c) || 0) + 1); else none++;
    if (x.classSource === 'auto' && x.classConf === 'low') low++;
    for (const b of x.bibleBooks || []) bcount.set(b, (bcount.get(b) || 0) + 1);
  }
  const nav = (id, label, n, warn) => `<button class="nav ${S.nav === id && !S.category ? 'on' : ''} ${warn && n ? 'warn' : ''}" data-act="nav" data-v="${id}"><span>${label}</span><span class="n">${num(n)}</span></button>`;
  const GEN = new Set(['영어', '개발·IT', '수험서', '소설', '시·에세이', '동양 고전', '서양 고전·철학', '역사', '만화·학습만화', '과학·교양', '인문·사회', '자기계발']);
  const catBtn = ([c, n]) => `<button class="nav ${S.category === c ? 'on' : ''}" data-act="cat" data-v="${esc(c)}"><span>${esc(c)}</span><span class="n">${num(n)}</span></button>`;
  const catSorted = [...cats.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'));
  const catGen = catSorted.filter(([c]) => GEN.has(c)), catTheo = catSorted.filter(([c]) => !GEN.has(c));
  const catRows = catGen.length && catTheo.length
    ? `<div class="catgrp">신학</div>${catTheo.map(catBtn).join('')}<div class="catgrp">일반</div>${catGen.map(catBtn).join('')}`
    : catSorted.map(catBtn).join('');
  const folders = S.lib.folders.map((f) => `
    <div class="folder ${f.missing ? 'gone' : ''}" title="${esc(f.path)}">
      <div class="nm">${esc(base(f.path))}<small>${f.missing ? '폴더를 찾을 수 없음' : num(f.fileCount || 0) + '개 PDF'}</small></div>
      <button class="icon-btn" data-act="rescan" data-v="${esc(f.path)}" title="다시 스캔">↻</button>
      <button class="icon-btn" data-act="rm-folder" data-v="${esc(f.path)}" title="서재에서 폴더 빼기 (파일은 그대로)">✕</button>
    </div>`).join('');
  const bookRows = (t) => (S.ref.bibleBooks || []).filter((b) => b.testament === t).map((b) => { const n = bcount.get(b.name) || 0; return `<button class="nav sub ${S.bible === b.name ? 'on' : ''} ${n ? '' : 'zero'}" data-act="bbook" data-v="${esc(b.name)}"><span>${esc(b.name)}</span><span class="n">${num(n)}</span></button>`; }).join('');
  const bTotal = (t) => (S.ref.bibleBooks || []).filter((b) => b.testament === t).reduce((s, b) => s + (bcount.get(b.name) || 0), 0);
  const bHead = (t, label) => { const open = isBibleOpen(t); return `<button class="nav grp" data-act="btoggle" data-v="${t}"><span>${open ? '▾' : '▸'} ${label}</span><span class="n">${num((S.ref.bibleBooks || []).filter((b) => b.testament === t).length)}권</span></button>${open ? bookRows(t) : ''}`; };
  $('#side').innerHTML = `
    ${S.refreshing ? '<div class="busy"><i class="dot"></i>폴더 갱신 중…</div>' : ''}
    <h6>서재</h6>
    <button class="nav ${S.nav === 'home' && !S.category && !S.kind && !S.bible ? 'on' : ''}" data-act="go-home"><span>⌂ 홈</span></button>${nav('all', '전체 문헌', cnt.all)}${nav('readlist', '★ 읽기 목록', cnt.readlist)}${nav('reading', '읽는 중', cnt.reading)}${nav('unread', '읽을 예정', cnt.unread)}${nav('finished', '완독', cnt.finished)}${nav('review', '같은 책 묶음 확인', cnt.review, true)}
    <h6>기록</h6><button class="nav" data-act="hl-all"><span>▰ 형광펜 모아보기</span></button><button class="nav ${S.nav === 'log' && !S.category && !S.kind && !S.bible ? 'on' : ''}" data-act="nav" data-v="log"><span>▦ 독서 기록</span></button>
    <h6>종류</h6>
    <button class="nav ${S.kind === '책' ? 'on' : ''}" data-act="kind" data-v="책"><span>📚 책</span><span class="n">${num(kcnt['책'])}</span></button><button class="nav ${S.kind === '논문' ? 'on' : ''}" data-act="kind" data-v="논문"><span>📄 논문</span><span class="n">${num(kcnt['논문'])}</span></button>
    <h6>성경 66권</h6>
    ${bHead('old', '구약 39권')}${bHead('new', '신약 27권')}
    ${S.noText && S.noText.size ? `<h6>본문 검색</h6>${nav('notext', '본문 없음 (스캔본)', S.noText.size)}` : ''}
    ${low ? `<h6>자동 분류</h6>${nav('lowclass', '분류 확인 필요', low, true)}` : ''}
    ${cats.size || none ? '<h6>분류</h6>' + catRows + (none ? `<button class="nav ${S.category === '__none' ? 'on' : ''}" data-act="cat" data-v="__none"><span>미분류</span><span class="n">${num(none)}</span></button>` : '') : ''}
    ${S.settings.kakao || fillStats().ok ? `<h6>서점 정보</h6><div style="padding:2px 10px 6px">${fillStatsHtml()}</div>${fillJobHtml()}${nav('unmatched', '서점 정보 없음', fillStats().miss + fillStats().wait)}${fillStats().cand ? nav('fillcand', '서점 후보 확인', fillStats().cand) : ''}` : ''}
    <h6>연결된 폴더</h6>
    ${folders || '<div style="padding:4px 10px;color:var(--faint);font-size:12.5px">아직 연결된 폴더가 없습니다.</div>'}`;

  // ----- 상단 메뉴(메뉴 위치를 '상단 메뉴'로 골랐을 때) -----
  const tb = $('#topnav'); if (!tb) return;
  if (!isTopNav()) { tb.hidden = true; tb.innerHTML = ''; return; }
  tb.hidden = false;
  const isHome = S.nav === 'home' && !S.category && !S.kind && !S.bible;
  const on = (v) => (v ? ' on' : '');
  const menuNav = (id, label, n, warn) => `<button class="nav ${S.nav === id && !S.category && !S.kind && !S.bible ? 'on' : ''} ${warn && n ? 'warn' : ''}" data-act="nav" data-v="${id}"><span>${label}</span><span class="n">${num(n)}</span></button>`;
  const dd = (id, label, active, menu, badge, wide) => `<div class="tn-dd"><button class="tn-b${on(active || S.tn === id)}" data-act="tn" data-v="${id}">${label}${badge ? `<span class="tn-n">${badge}</span>` : ''}<i class="tn-ch">▾</i></button>${S.tn === id ? `<div class="tn-menu${wide ? ' wide' : ''}">${menu}</div>` : ''}</div>`;
  const onePool = !(catGen.length && catTheo.length);
  const catMenu = (arr, extra) => (arr.length ? arr.map(catBtn).join('') : '<div class="tn-empty">없습니다</div>') + (extra || '');
  const noneBtn = none ? `<button class="nav ${S.category === '__none' ? 'on' : ''}" data-act="cat" data-v="__none"><span>미분류</span><span class="n">${num(none)}</span></button>` : '';
  const lowBtn = low ? menuNav('lowclass', '분류 확인 필요', low, true) : '';
  const theoNames = new Set(catTheo.map((x) => x[0])), genNames = new Set(catGen.map((x) => x[0]));
  const grid = (t) => `<div class="tn-bk"><b>${t === 'old' ? '구약 39권' : '신약 27권'}</b><div class="tn-grid">${(S.ref.bibleBooks || []).filter((b) => b.testament === t).map((b) => { const n = bcount.get(b.name) || 0; return `<button class="tn-chip ${S.bible === b.name ? 'on' : ''} ${n ? '' : 'zero'}" data-act="bbook" data-v="${esc(b.name)}" title="${esc(b.name)} · ${num(n)}권">${esc(b.name)}</button>`; }).join('')}</div></div>`;
  const hasKey = !!S.settings.kakao;
  const colHead = (t, extra) => `<h6>${t}${extra ? ` <b>${extra}</b>` : ''}</h6>`;
  const folderCol = `<div class="tn-col">${colHead('서재 폴더', S.lib.folders.length + '개')}<div class="tn-fl">${folders || '<div class="tn-empty">아직 연결된 폴더가 없습니다.</div>'}</div><div class="tn-btns"><button class="btn primary sm" data-act="add-folder">＋ 추가</button>${S.lib.folders.length ? '<button class="btn sm" data-act="rescan-all">전체 다시 스캔</button>' : ''}</div></div>`;
  const fs_ = fillStats();
  const fillCol = `<div class="tn-col">${colHead('서점 정보')}${hasKey || fs_.ok ? `<div style="padding:0 2px 4px">${fillStatsHtml()}</div>${fillJobHtml()}${menuNav('unmatched', '서점 정보 없음', fs_.miss + fs_.wait, true)}${fs_.cand ? menuNav('fillcand', '서점 후보 확인', fs_.cand) : ''}` : '<div class="tn-empty">서점 키를 넣으면 제목·저자·표지를 자동으로 채웁니다.</div>'}<div class="tn-btns">${hasKey ? '<button class="btn primary sm" data-act="fill-run">정보 채우기</button>' : '<button class="btn sm" data-act="api-manage">키 넣기</button>'}</div></div>`;
  const si = S.syncInfo || {}; const sf = S.settings.syncFile || '';
  const when = si.at ? new Date(si.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const stLine = !sf ? '<span class="tn-dot"></span>설정 대기' : si.ok === true ? `<span class="tn-dot ok"></span>동기화됨 · ${esc(when)}` : si.ok === false ? `<span class="tn-dot bad"></span>${esc(si.reason || '동기화하지 못했습니다.')}` : '<span class="tn-dot"></span>아직 동기화 전';
  const canPick = !!(window.theologiaDesktop && window.theologiaDesktop.selectSyncFile);
  const syncCol = `<div class="tn-col">${colHead('기기 간 동기화')}<div class="tn-sub">읽던 페이지 · 책갈피</div><div class="tn-file" title="${esc(sf)}">${sf ? esc(base(sf)) : '기록 파일을 고르세요 (.md)'}</div><div class="tn-st">${stLine}</div><div class="tn-btns">${canPick ? '<button class="btn sm" data-act="sync-pick">파일 고르기</button><button class="btn sm" data-act="sync-new">새로 만들기</button>' : ''}<button class="btn primary sm" data-act="sync-run" ${sf ? '' : 'disabled'}>지금 동기화</button></div></div>`;
  const apiRow = (n, ok) => `<div class="tn-api"><span>${n}</span><i class="${ok ? 'ok' : ''}">${ok ? '설정됨' : '없음'}</i><button class="btn sm" data-act="api-manage">관리</button></div>`;
  const apiCol = `<div class="tn-col">${colHead('서지 정보 API')}${apiRow('카카오', S.settings.kakao)}${apiRow('예스24', S.settings.yes24)}${apiRow('국립중앙도서관', S.settings.nl)}</div>`;
  const panel = S.tn === 'conn' ? `<div class="tn-panel">${folderCol}${fillCol}${syncCol}${apiCol}</div>` : '';
  tb.innerHTML = `
    <button class="tn-pill${on(isHome)}" data-act="go-home" title="첫 화면으로">⌂ 서재</button>
    <div class="tn-strip">
      ${dd('cat', '분류', S.category && (onePool || genNames.has(S.category) || S.category === '__none'), catMenu(onePool ? catSorted : catGen, noneBtn + lowBtn))}
      ${onePool ? '' : dd('theo', '신학 분류', S.category && theoNames.has(S.category), catMenu(catTheo))}
      ${dd('bible', '성경', !!S.bible, grid('old') + grid('new'), '', true)}
      ${dd('state', '읽기 상태', ['all', 'readlist', 'reading', 'finished', 'review'].includes(S.nav) && !S.category && !S.kind && !S.bible, menuNav('all', '전체 문헌', cnt.all) + menuNav('readlist', '★ 읽기 목록', cnt.readlist) + menuNav('reading', '읽는 중', cnt.reading) + menuNav('finished', '완독', cnt.finished) + (cnt.review ? '<div class="tn-hr"></div>' + menuNav('review', '같은 책 묶음 확인', cnt.review, true) : ''), cnt.reading ? num(cnt.reading) : '')}
      ${dd('kind', '종류', !!S.kind, `<button class="nav ${S.kind === '책' ? 'on' : ''}" data-act="kind" data-v="책"><span>📚 책</span><span class="n">${num(kcnt['책'])}</span></button><button class="nav ${S.kind === '논문' ? 'on' : ''}" data-act="kind" data-v="논문"><span>📄 논문</span><span class="n">${num(kcnt['논문'])}</span></button>` + (S.noText && S.noText.size ? menuNav('notext', '본문 없음 (스캔본)', S.noText.size) : ''))}
      <i class="tn-sep"></i>
      <button class="tn-b" data-act="hl-all">▰ 형광펜</button>
      <button class="tn-b${on(S.nav === 'log' && !S.category && !S.kind && !S.bible)}" data-act="nav" data-v="log">▦ 독서 기록</button>
    </div>
    <div class="tn-dd"><button class="tn-conn${on(S.tn === 'conn')}" data-act="tn" data-v="conn">연결 관리 <i class="tn-ch">${S.tn === 'conn' ? '▴' : '▾'}</i></button>${panel}</div>
    <button class="btn" data-act="settings" title="설정">설정</button>`;
}

// 사이드바에서 고른 성경 책이 (자료 삭제 등으로) 더는 없으면 선택을 푼다.
function renderBibleSelect() {
  if (!S.bible) return;
  if (!S.lib.works.some((w) => w.bibleBooks.includes(S.bible))) S.bible = '';
}

function card(w) {
  const files = filesOf(w), p = pct(w), tone = TONES[hash(w.id) % TONES.length];
  const img = w.coverUrl && /^(https?:|\/api\/epub\/)/i.test(w.coverUrl);
  const chips = [`<span class="chip">PDF ${files.length}</span>`];
  if (w.status !== 'unread') chips.push(`<span class="chip ${w.status}">${STATUS[w.status]}</span>`);
  if (w.lastReadAt && w.status !== 'finished') { const rf = resumeFile(w); if (rf) chips.push(`<span class="chip reading">p.${rf.lastPage} 까지</span>`); }
  if (w.review) chips.push('<span class="chip warn">그룹 확인</span>');
  if (hasMissing(w)) chips.push('<span class="chip warn">파일 없음</span>');
  return `<div class="card ${S.open === w.id ? 'on' : ''}" data-act="open" data-v="${w.id}">
    <input class="chk" type="checkbox" data-act="check" data-v="${w.id}" ${S.checked.has(w.id) ? 'checked' : ''} aria-label="선택" />
    <button class="star ${w.inList ? 'on' : ''}" data-act="toggle-list" data-v="${w.id}" title="${w.inList ? '읽기 목록에서 빼기' : '읽기 목록에 넣기'}">${w.inList ? '★' : '☆'}</button>
    <div class="cover t-${tone} ${img ? 'img' : ''}" ${img ? `style="background-image:url('${esc(w.coverUrl)}')"` : ''}><span>${esc(w.title)}</span><i>${w.category ? esc(w.category.slice(0, 8)) : 'PDF'}</i></div>
    <div class="info"><h3>${esc(w.title)}</h3><div class="au">${esc(w.author || '저자 미상')}</div>
      ${locBtn(w)}
      <div class="chips">${chips.join('')}</div>
      ${w.totalPages > 0 ? `<div class="prog"><i style="width:${p}%"></i></div>` : ''}
      <div class="c-rd">${readBtn(w, 'rd')}</div></div>
  </div>`;
}

function row(w) {
  const files = filesOf(w), p = pct(w);
  return `<tr class="${S.open === w.id ? 'on' : ''}" data-act="open" data-v="${w.id}">
    <td class="c-chk"><input type="checkbox" data-act="check" data-v="${w.id}" ${S.checked.has(w.id) ? 'checked' : ''} aria-label="선택" /></td>
    <td class="c-star"><button class="star ${w.inList ? 'on' : ''}" data-act="toggle-list" data-v="${w.id}" title="${w.inList ? '읽기 목록에서 빼기' : '읽기 목록에 넣기'}">${w.inList ? '★' : '☆'}</button></td>
    <td class="c-title"><b>${esc(w.title)}</b>${hasMissing(w) ? ' <span class="chip warn">파일 없음</span>' : ''}${w.review ? ' <span class="chip warn">그룹 확인</span>' : ''}<div>${locBtn(w, 'sm')}</div></td>
    <td class="c-au">${esc(w.author || '')}</td><td class="c-cat">${esc(catsOf(w).join(' · '))}</td>
    <td class="c-st"><span class="chip ${w.status}">${STATUS[w.status]}</span></td>
    <td class="c-pg">${w.totalPages > 0 ? `<div class="prog"><i style="width:${p}%"></i></div><small>${p}%</small>` : ''}</td>
    <td class="c-n">${files.length}</td><td class="c-rdt">${readBtn(w, 'rd')}</td></tr>`;
}

const NAVLABEL = { reading: '읽는 중', unread: '읽을 예정', finished: '완독', review: '같은 책 묶음 확인', readlist: '★ 읽기 목록', unmatched: '서점 정보 없음', fillcand: '서점 후보 확인', lowclass: '분류 확인 필요', notext: '본문 없음(스캔본)' };
function scopeInfo() {
  const parts = [];
  if (S.nav !== 'all' && NAVLABEL[S.nav]) parts.push(NAVLABEL[S.nav]);
  if (S.kind) parts.push(S.kind);
  if (S.category) parts.push(S.category === '__none' ? '분류 없음' : S.category);
  if (S.bible) parts.push(S.bible);
  if (S.tscope === 'open' && S.open && work(S.open)) return { ids: [S.open], label: '이 책: ' + work(S.open).title, key: 'open:' + S.open };
  if (S.tscope === 'filter' && parts.length) { const ids = visibleWorks(true).map((w) => w.id); return { ids, label: `${parts.join(' · ')} (${num(ids.length)}권)`, key: 'f:' + parts.join('|') + ':' + ids.length, parts }; }
  return { ids: null, label: '전체 서재', key: 'all' };
}
let lastScopeKey = '';
function runText(force) {
  const q = S.tq.trim(); if (!q || !window.TLSearch) return;
  const sc = scopeInfo(); lastScopeKey = sc.key; S.tRan = true;
  window.TLSearch.mount($('#content')); window.TLSearch.run({ q, scope: sc });
}
function renderScopeSelect() {
  const el = $('#scope'); if (!el) return;
  const parts = scopeInfo(); const filt = S.tscope === 'filter' ? parts : (() => { const x = []; if (S.nav !== 'all' && NAVLABEL[S.nav]) x.push(NAVLABEL[S.nav]); if (S.category) x.push(S.category === '__none' ? '분류 없음' : S.category); if (S.bible) x.push(S.bible); return { parts: x }; })();
  const fp = filt.parts || [];
  el.innerHTML = `<option value="filter">${fp.length ? '범위: ' + esc(fp.join(' · ')) : '범위: 전체 서재'}</option>${fp.length ? '<option value="all">범위: 전체 서재</option>' : ''}${S.open && work(S.open) ? `<option value="open">범위: 이 책 (${esc(work(S.open).title.slice(0, 18))})</option>` : ''}`;
  el.value = [...el.options].some((o) => o.value === S.tscope) ? S.tscope : 'filter'; if (el.value !== S.tscope) S.tscope = el.value;
}
function setMode(m) {
  S.mode = m; hideSug(); const q = $('#q');
  document.body.classList.toggle('tmode', m === 'text');
  q.value = m === 'text' ? S.tq : S.q;
  q.placeholder = m === 'text' ? '본문 검색 — 낱말 · "문구" · 롬 8:28 · A OR B · -제외   (Enter)' : '제목·저자·파일명·태그 검색   ( / )';
  document.querySelectorAll('.modeseg button').forEach((b) => b.classList.toggle('on', b.dataset.v === m));
  if (m === 'text' && window.TLSearch) window.TLSearch.loadStatus();
  renderList(); q.focus();
}
window.TLSearchHost = {
  setQuery(q) { if (S.mode !== 'text') setMode('text'); S.tq = q; $('#q').value = q; runText(true); },
  showBook(id) { S.open = id; renderAll(); },
  showNoText() { S.nav = 'notext'; S.category = ''; S.bible = ''; setMode('meta'); },
};
async function loadSearchStatus() {
  try { const s = await api('/api/search/status'); if (s && s.available) { S.noText = new Set(s.noText || []); renderSide(); } } catch {}
}

function renderList() {
  renderSide(); renderBibleSelect();
  if (S.mode === 'text' && window.TLSearch) {
    renderScopeSelect(); $('#selbar').hidden = true; $('#count').textContent = '';
    window.TLSearch.mount($('#content'));
    if (S.tRan && S.tq.trim() && scopeInfo().key !== lastScopeKey) runText();
    return;
  }
  if (window.TLSearch) window.TLSearch.unmount();
  if (isLog()) { $('#selbar').hidden = true; $('#count').textContent = ''; renderLog(); return; }
  const list = visibleWorks();
  $('#count').textContent = `${num(list.length)} / ${num(S.lib.works.length)}`;
  if (isHome()) { $('#selbar').hidden = true; $('#count').textContent = ''; renderHome(); return; }
  const sb = $('#selbar');
  if (S.checked.size) {
    sb.hidden = false;
    sb.innerHTML = `<b>${S.checked.size}개 선택</b>
      ${S.nav === 'reading' ? '<button class="btn sm primary" data-act="bulk-unreading">읽는 중에서 빼기 (읽은 기록 지움)</button>' : ''}${S.nav === 'readlist' ? '<button class="btn sm primary" data-act="bulk-list" data-v="0">읽기 목록에서 빼기</button>' : ''}
      <button class="btn sm ${S.nav === 'reading' || S.nav === 'readlist' ? '' : 'primary'}" data-act="merge" ${S.checked.size < 2 ? 'disabled' : ''}>하나의 작품으로 합치기</button>
      <button class="btn sm" data-act="bulk-list" data-v="1">★ 읽기 목록에 넣기</button>
      ${S.nav === 'readlist' ? '' : '<button class="btn sm" data-act="bulk-list" data-v="0">읽기 목록에서 빼기</button>'}
      <span class="selsep"></span>
      <button class="btn sm" data-act="bulk-status" data-v="unread">읽을 예정으로</button>
      <button class="btn sm" data-act="bulk-status" data-v="reading">읽는 중으로</button>
      <button class="btn sm" data-act="bulk-status" data-v="finished">완독으로</button>
      <button class="btn sm" data-act="bulk-cat">분류 바꾸기…</button>
      <button class="btn sm" data-act="uncheck">선택 해제</button>
      <span style="color:var(--muted);font-size:12.5px">${S.checked.size < 2 ? '합치려면 2개 이상 선택하세요' : '같은 책의 분할 PDF를 하나로 묶습니다'}</span>`;
  } else sb.hidden = true;
  const c = $('#content');
  if (!S.lib.works.length) {
    c.innerHTML = `<div class="empty"><div class="big">서재를 시작해 볼까요?</div>
      <p>책이 있는 폴더를 연결하면 PDF·EPUB를 찾아 서재에 모읍니다.<br>파일은 제자리에 그대로 둡니다.</p>
      ${D ? '<button class="btn primary" data-act="add-folder">＋ 폴더 연결</button> <button class="btn" data-tour="start">둘러보기</button>' : '<p style="color:var(--danger)">폴더 연결은 Theologia Library 데스크톱 앱에서만 사용할 수 있습니다.</p>'}</div>`;
    return;
  }
  const openIdx = S.open ? list.findIndex((w) => w.id === S.open) : -1;
  const openGone = S.open && openIdx < 0 && work(S.open) ? `<div class="open-gone">수정 중인 「${esc(work(S.open).title)}」이(가) 지금 보는 목록의 조건에서 빠졌습니다. <button class="btn sm" data-act="nav" data-v="all">전체 문헌 보기</button></div>` : '';
  if (!list.length) { S.openPos = null; c.innerHTML = openGone + '<div class="empty"><div class="big">조건에 맞는 문헌이 없습니다</div><p>검색어나 필터를 바꿔 보세요.</p></div>'; return; }
  // 수정 중인 책(오른쪽에 열린 책)이 정렬·검색 때문에 밀려나도 목록에서 계속 보이게 한다
  if (openIdx >= S.limit) S.limit = openIdx + 1;
  const shown = list.slice(0, S.limit);
  c.innerHTML = openGone + (S.view === 'list'
    ? `<table class="ltable"><thead><tr><th></th><th></th><th>제목</th><th>저자</th><th>분류</th><th>상태</th><th>진행</th><th>PDF</th><th></th></tr></thead><tbody>${shown.map(row).join('')}</tbody></table>`
    : `<div class="grid ${S.checked.size ? 'sel-mode' : ''}">${shown.map(card).join('')}</div>`) + `
    ${list.length > shown.length ? `<button class="btn more" data-act="more">더 보기 (${num(list.length - shown.length)}개 남음)</button>` : ''}`;
  document.querySelectorAll('.viewseg button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.view));
  const prev = S.openPos; S.openPos = S.open ? { id: S.open, idx: openIdx } : null;
  if (S.open && openIdx >= 0 && prev && prev.id === S.open && prev.idx !== openIdx) {     // 같은 책인데 순서가 바뀐 경우에만 따라가 준다
    const el = c.querySelector(`[data-act="open"][data-v="${CSS.escape(S.open)}"]`);
    if (el) { const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect(); if (r.top < cr.top + 4 || r.bottom > cr.bottom - 4) el.scrollIntoView({ block: 'center' }); }
  }
}

function ago(iso) {
  const t = Date.parse(iso); if (!t) return '';
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return '방금'; if (m < 60) return m + '분 전'; if (m < 1440) return Math.floor(m / 60) + '시간 전';
  if (m < 43200) return Math.floor(m / 1440) + '일 전'; return new Date(t).toLocaleDateString('ko-KR');
}
// ---------- 책의 원본 위치 ----------
const normP = (s) => String(s || '').replace(/\\/g, '/');
const dirOf = (p) => normP(p).replace(/\/[^/]*$/, '');
function locLabel(filePath) {
  const dir = dirOf(filePath), low = dir.toLowerCase(); let best = null;
  for (const f of (S.lib.folders || [])) { const r = normP(f.path).replace(/\/$/, ''); if ((low === r.toLowerCase() || low.startsWith(r.toLowerCase() + '/')) && (!best || r.length > best.length)) best = r; }
  if (best) { const parts = [best.split('/').pop() || best, ...dir.slice(best.length).split('/').filter(Boolean)]; return parts.join(' › '); }
  return dir.split('/').filter(Boolean).slice(-3).join(' › ');
}
function locInfo(w) {
  const files = filesOf(w); if (!files.length) return null;
  const primary = files.find((f) => !f.missing) || files[0];
  const groups = new Map(); for (const f of files) { const d = dirOf(f.path).toLowerCase(); if (!groups.has(d)) groups.set(d, { file: f, label: locLabel(f.path), dir: dirOf(f.path) }); }
  const list = [...groups.values()]; const n = list.length;
  return { primary, list, text: list[0].label + (n > 1 ? ` 외 ${n - 1}곳` : ''), full: normP(primary.path), allMissing: files.every((f) => f.missing) };
}
function locBtn(w, cls) {
  const L = locInfo(w); if (!L) return '';
  return `<button class="loc ${cls || ''} ${L.allMissing ? 'warn' : ''}" data-act="show-pdf" data-v="${L.primary.id}" title="${esc(L.full)}&#10;눌러서 위치 보기">📁 <span>${esc(L.allMissing ? L.text + ' · 파일 없음' : L.text)}</span></button>`;
}
function resumeFile(w) {
  const fs = filesOf(w).filter((f) => !f.missing && f.lastPage > 0 && f.lastReadAt);
  if (!fs.length) return null;
  const done = (f) => f.pages > 0 && f.lastPage >= f.pages;
  const open = fs.filter((f) => !done(f)); const pool = open.length ? open : fs;
  return pool.sort((a, b) => String(b.lastReadAt).localeCompare(String(a.lastReadAt)))[0];
}
// 목록·카드에서 바로 읽기: 이어 읽을 파일이 있으면 거기서, 없으면 첫 파일을 연다
function readTarget(w) { const files = filesOf(w).filter((f) => !f.missing); if (!files.length) return null; const rf = resumeFile(w); return { file: rf || files[0], resume: !!rf }; }
function readBtn(w, cls) {
  const t = readTarget(w); if (!t) return `<button class="btn sm ${cls}" disabled title="열 수 있는 파일이 없습니다">읽기</button>`;
  return `<button class="btn sm primary ${cls}" data-act="read" data-v="${t.file.id}" title="${t.resume ? 'p.' + t.file.lastPage + '부터 이어 읽기' : '읽기 시작'}">${t.resume ? '이어 읽기' : '읽기'}</button>`;
}
function resumeBtn(w) {
  const files = filesOf(w).filter((f) => !f.missing); if (!files.length) return '';
  const rf = resumeFile(w);
  if (rf) return `<button class="btn primary resume-btn" data-act="read" data-v="${rf.id}">이어 읽기 · ${files.length > 1 ? esc(rf.name) + ' ' : ''}p.${rf.lastPage}</button>`;
  return `<button class="btn primary resume-btn" data-act="read" data-v="${files[0].id}">읽기 시작</button>`;
}
function renderDrawer() {
  const dr = $('#drawer'), w = S.open && work(S.open);
  if (!w) { dr.hidden = true; dr.innerHTML = ''; return; }
  dr.hidden = false;
  const files = filesOf(w), missing = files.filter((f) => f.missing).length;
  if (window.TLReader) setTimeout(() => window.TLReader.measure(files), 200);
  const catNames = [...new Set([...S.ref.categories.map((c) => c.name), ...S.lib.works.flatMap((x) => catsOf(x))])];
  dr.innerHTML = `
  <div class="d-head"><span id="savestate">${esc(S.saveState)}</span><span class="d-actions"><button class="btn sm primary" data-act="save-now" title="지금 저장 (Ctrl+S)">저장</button><button class="icon-btn" data-act="close" title="닫기 (Esc)">✕</button></span></div>
  <div class="d-body" data-id="${w.id}">
    <input class="d-title" data-f="title" value="${esc(w.title)}" aria-label="제목" />
    ${w.review ? `<div class="note-warn">파일 이름이 비슷해서 자동으로 묶었습니다. 같은 책이 맞는지 아래 파일을 확인해 주세요.<br><button class="btn sm" style="margin-top:6px" data-act="ok-review">맞습니다</button></div>` : ''}
    ${missing ? `<div class="note-warn">${missing}개 파일을 찾을 수 없습니다. 이동하거나 삭제됐을 수 있습니다. 폴더를 다시 스캔하면 새 위치의 파일이 새로 등록됩니다.</div>` : ''}
    <div class="sec"><button class="btn ${w.inList ? '' : 'primary'}" data-act="toggle-list" data-v="${w.id}">${w.inList ? '★ 읽기 목록에서 빼기' : '☆ 읽기 목록에 넣기'}</button></div>
    <div class="sec"><div class="seg">${Object.entries(STATUS).map(([k, v]) => `<button class="${w.status === k ? 'on' : ''}" data-act="status" data-v="${k}">${v}</button>`).join('')}</div></div>
    ${w.status === 'reading' ? `<div class="sec"><button class="btn" data-act="unreading" data-v="${w.id}">읽는 중에서 빼기 (읽은 기록 지움)</button></div>` : ''}
    <div class="sec"><h5>읽은 쪽</h5>${w.autoProgress ? `
      <div class="resume">${w.totalPages > 0 ? `<div class="prog big"><i style="width:${pct(w)}%"></i></div>` : ''}
        <div class="rtxt">${w.totalPages > 0 ? `${num(w.currentPage)} / ${num(w.totalPages)}쪽 · ${pct(w)}%${w.progressPartial ? ' (쪽수 확인 중)' : ''}` : '읽은 기록이 자동으로 쌓입니다'}${w.lastReadAt ? `<small>마지막 ${esc(ago(w.lastReadAt))}</small>` : ''}</div>
        ${resumeBtn(w)}</div>` : `<div class="pages">
      <input type="number" min="0" data-f="currentPage" value="${w.currentPage || ''}" placeholder="현재" /> <span>/</span>
      <input type="number" min="0" data-f="totalPages" value="${w.totalPages || ''}" placeholder="전체 쪽" />
      <span class="pct" id="pct">${w.totalPages > 0 ? pct(w) + '%' : ''}</span></div>${resumeBtn(w)}`}</div>
    <div class="sec"><h5>서지 정보</h5>
      <div class="field"><label>저자</label><input data-f="author" value="${esc(w.author)}" /></div>
      <div class="field"><label>출판사</label><input data-f="publisher" value="${esc(w.publisher)}" /></div>
      <div class="field"><label>출판연도</label><input data-f="year" value="${esc(w.year)}" /></div>
      <div class="field"><label>ISBN</label><input data-f="isbn" value="${esc(w.isbn)}" placeholder="978… (하이픈 있어도 됩니다)" /></div>
      <div class="isbnbar"><button class="btn sm" data-act="fill-isbn">ISBN으로 채우기</button><button class="btn sm" data-act="find-isbn">PDF에서 ISBN 찾기</button></div>
      <div class="field"><label>종류</label><select data-f="kind"><option value="책" ${kindOf(w) === '책' ? 'selected' : ''}>책</option><option value="논문" ${kindOf(w) === '논문' ? 'selected' : ''}>논문</option></select></div>
      <div class="field"><label>분류</label><input data-f="category" list="cats" value="${esc(w.category)}" placeholder="예: 조직신학" /><datalist id="cats">${catNames.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
      ${w.classSource === 'auto' && w.category ? `<div class="clsnote ${w.classConf === 'low' ? 'low' : ''}"><span>자동 분류 · 확신 ${w.classConf === 'low' ? '낮음' : '높음'}${w.classReason ? ' · ' + esc(w.classReason) : ''}</span><button class="btn sm" data-act="confirm-class">맞아요</button></div>` : w.classSource === 'manual' ? '<div class="clsnote ok"><span>직접 지정한 분류</span></div>' : ''}
      <div class="field" style="align-items:start"><label>추가 분류</label><div class="tags" id="xcats">${xcatsHtml(w)}</div></div>
      <p class="help" style="margin:-4px 0 8px">한 책을 여러 분류에 넣을 수 있습니다. 예: 조직신학 + 논문. 위 ‘분류’는 대표 분류이고, 추가 분류는 사이드바 분류 목록에도 함께 잡힙니다.</p>
      <button class="btn sm" data-act="bookstore">서점 정보로 채우기</button>
      ${w.fillState === 'nomatch' && !w.isbn && (w.fillCands || []).length ? `<p class="help" style="margin-top:8px">자동으로 저장하기에는 확실하지 않아 남겨 둔 서점 후보입니다. 같은 책이면 “적용”을 누르세요.</p>${w.fillCands.map((c, i) => `<div class="cand"><div class="ci"><b>${esc(c.title)}</b><small>${esc(c.author || '')} · ${esc(c.publisher || '')}${c.isbn ? ' · ' + esc(c.isbn) : ''} · ${esc(c.providerLabel || '')}</small></div><button class="btn sm" data-act="apply-fillcand" data-i="${i}">적용</button></div>`).join('')}` : (w.fillState === 'nomatch' ? '<p class="help" style="margin-top:6px">자동으로 같은 책을 확실히 찾지 못했습니다. 위 버튼으로 직접 골라 주세요.</p>' : '')}
    </div>
    <div class="sec"><h5>성경 연결 <button class="btn sm" data-act="bible">편집</button></h5>
      <div class="tags">${w.bibleBooks.length ? w.bibleBooks.map((b) => `<span class="tag">${esc(b)}</span>`).join('') : '<span style="color:var(--faint)">연결된 성경 책이 없습니다</span>'}</div></div>
    <div class="sec"><h5>태그</h5><div class="tags" id="tags">${tagsHtml(w)}</div></div>
    <div class="sec"><h5>메모 <small style="font-weight:400;color:var(--muted)">짧은 기록</small></h5><textarea data-f="note" placeholder="읽은 소감, 인용할 쪽, 참고할 점…">${esc(w.note)}</textarea></div>
    <div class="sec"><h5>위치</h5>${(locInfo(w) ? locInfo(w).list : []).map((g) => `
      <div class="locrow"><button class="loc ${g.file.missing ? 'warn' : ''}" data-act="show-pdf" data-v="${g.file.id}" title="눌러서 위치 보기">📁 <span>${esc(g.label)}</span></button>
        <div class="path">${esc(g.dir)}</div>
        <div class="btns"><button class="btn sm" data-act="show-pdf" data-v="${g.file.id}">위치 보기</button><button class="btn sm" data-act="copy-path" data-v="${g.file.id}">경로 복사</button></div></div>`).join('')}</div>
    <div class="sec"><h5>PDF 파일 ${files.length}개</h5>${files.map((f) => `
      <div class="file ${f.missing ? 'gone' : ''}">
        <div class="fn"><b title="${esc(f.name)}">${esc(f.name)}</b><small title="${esc(f.path)}">${f.missing ? '파일 없음 · ' : ''}${fmtSize(f.size)}${/\.(?:md|markdown)$/i.test(f.path) ? ` · MD${f.lastPage > 0 ? ` · ${Math.round(f.lastPage / 10)}% 읽음` : ''}` : /\.epub$/i.test(f.path) ? ` · EPUB${f.lastPage > 0 ? ` · ${Math.round(f.lastPage / 10)}% 읽음` : ''}` : f.pages > 0 ? ` · ${num(f.pages)}쪽${f.lastPage > 0 ? ` · ${f.lastPage}쪽까지 읽음` : ''}` : ''}</small></div>
        <div class="acts">
          <button class="btn sm primary" data-act="read" data-v="${f.id}" ${f.missing ? 'disabled' : ''}>${f.lastPage > 0 ? `이어 읽기 p.${f.lastPage}` : '읽기'}</button>
          <button class="icon-btn" data-act="open-pdf" data-v="${f.id}" title="기본 PDF 뷰어로 열기" ${f.missing ? 'disabled' : ''}>↗</button>
          <button class="icon-btn" data-act="show-pdf" data-v="${f.id}" title="위치 보기">📂</button>
          ${files.length > 1 ? `<button class="icon-btn" data-act="detach" data-v="${f.id}" title="이 파일을 별도 작품으로 분리">⤴</button>` : ''}
        </div></div>`).join('')}</div>
    <div class="d-actions"><button class="btn danger sm" data-act="del-work">서재에서 제거</button></div>
  </div>`;
}
const xcatsHtml = (w) => (w.categories || []).map((c, i) => `<span class="tag">${esc(c)}<button data-act="rm-xcat" data-v="${i}" title="삭제">✕</button></span>`).join('') + '<button class="tag-add" data-act="add-xcat">＋ 분류 추가</button>';
const tagsHtml = (w) => w.tags.map((t, i) => `<span class="tag">${esc(t)}<button data-act="rm-tag" data-v="${i}" title="삭제">✕</button></span>`).join('') + '<button class="tag-add" data-act="add-tag">＋ 태그</button>';

// ---------- 저장 ----------
const pending = new Map(); let saveTimer = null;
// 읽는 중에서 빼기: 서버가 읽은 쪽 기록을 지우고 읽을 예정으로 돌린다(화면에도 같은 값을 바로 반영)
function dropReading(ids) {
  for (const id of ids) { const w = work(id); if (!w) continue; queueSave(id, { resetReading: true }); delete w.resetReading; w.status = 'unread'; w.lastReadAt = null; w.currentPage = 0; for (const f of filesOf(id)) { delete f.lastPage; delete f.lastReadAt; } }
}
function queueSave(id, patch) {
  const w = work(id); if (!w) return;
  Object.assign(w, patch);
  pending.set(id, { ...(pending.get(id) || {}), ...patch });
  setSave('저장 중…'); clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 500);
}
async function flushSave() {
  clearTimeout(saveTimer);
  const jobs = [...pending.entries()]; pending.clear();
  try { for (const [id, patch] of jobs) await api('/api/library/works/' + encodeURIComponent(id), 'PATCH', patch); setSave('저장됨'); }
  catch (e) { setSave(''); toast('저장하지 못했습니다: ' + e.message, true); }
}
function setSave(t) { S.saveState = t; const el = $('#savestate'); if (el) el.textContent = t; }
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'b') { e.preventDefault(); setSide(!S.sideOff); return; }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 's') { e.preventDefault(); const b = document.querySelector('[data-act=save-now]'); if (b) b.click(); else if (pending.size) { clearTimeout(saveTimer); flushSave().then(() => toast('저장했습니다.')); } } });
window.addEventListener('beforeunload', () => { if (pending.size) { for (const [id, p] of pending) navigator.sendBeacon && fetch('/api/library/works/' + id, { method: 'PATCH', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }); } });

// ---------- 모달 ----------
function modal(title, bodyHtml, buttons, onMount) {
  closeModal();
  const m = document.createElement('div'); m.className = 'scrim'; m.id = 'modal';
  m.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><header><h2>${esc(title)}</h2><button class="icon-btn" data-m="close">✕</button></header><div class="mb">${bodyHtml}</div>
    <footer>${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-m="${i}">${esc(b.label)}</button>`).join('')}</footer></div>`;
  m.addEventListener('mousedown', (e) => { if (e.target === m) closeModal(); });
  m.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-m]'); if (!t) return;
    if (t.dataset.m === 'close') return closeModal();
    const b = buttons[+t.dataset.m]; if (!b) return; const keep = b.fn ? await b.fn(m) : false; if (!keep) closeModal();
  });
  document.body.appendChild(m); if (onMount) onMount(m); return m;
}
const closeModal = () => { const m = $('#modal'); if (m) m.remove(); };

function bibleModal(w) {
  const grp = (t) => S.ref.bibleBooks.filter((b) => b.testament === t).map((b) => `<label><input type="checkbox" value="${esc(b.name)}" ${w.bibleBooks.includes(b.name) ? 'checked' : ''}/>${esc(b.name)}</label>`).join('');
  modal('성경 연결', `<p class="help">이 문헌이 다루는 성경 책을 고르세요. 상단의 성경 필터로 모아 볼 수 있습니다.</p>
    <h5 style="margin:6px 0">구약</h5><div class="bible-grid">${grp('old')}</div><h5 style="margin:14px 0 6px">신약</h5><div class="bible-grid">${grp('new')}</div>`,
    [{ label: '취소' }, { label: '저장', cls: 'primary', fn: (m) => { const v = [...m.querySelectorAll('input:checked')].map((i) => i.value); queueSave(w.id, { bibleBooks: v }); renderDrawer(); renderList(); } }]);
}

function mergeModal() {
  const ws = [...S.checked].map(work).filter(Boolean).sort((a, b) => (parseInt(a.id.slice(1), 10) || 0) - (parseInt(b.id.slice(1), 10) || 0));
  modal('작품 합치기', `<p class="help">선택한 ${ws.length}개 작품의 PDF를 하나로 모읍니다. 남길 작품의 제목과 서지 정보를 고르세요.</p>
    ${ws.map((w, i) => `<label class="cand" style="cursor:pointer"><input type="radio" name="into" value="${w.id}" ${i === 0 ? 'checked' : ''}/><div class="ci"><b>${esc(w.title)}</b><small>${esc(w.author || '저자 미상')} · PDF ${filesOf(w).length}개</small></div></label>`).join('')}`,
    [{ label: '취소' }, { label: '합치기', cls: 'primary', fn: async (m) => {
      const into = m.querySelector('input:checked').value;
      try { setLib(await api('/api/library/works/merge', 'POST', { ids: ws.map((w) => w.id), into })); S.checked.clear(); S.open = into; renderAll(); toast('하나의 작품으로 합쳤습니다.'); }
      catch (e) { toast(e.message, true); }
    } }]);
}

// ISBN 하나로 비어 있는 서지 정보(저자·출판사·연도·표지·소개)를 채운다. 이미 적어 둔 값과 제목은 그대로 둔다.
async function fillByIsbn(wid, isbnArg) {
  const w = work(wid); if (!w) return;
  const inp = document.querySelector('#drawer [data-f="isbn"]');
  const isbn = (isbnArg || (inp ? inp.value : w.isbn) || '').trim();
  if (!isbn) { toast('ISBN을 먼저 입력해 주세요.', true); return; }
  busy('ISBN으로 찾는 중…');
  try {
    const r = await api(`/api/library/works/${encodeURIComponent(wid)}/fill-isbn`, 'POST', { isbn });
    Object.assign(work(wid), r.work);
    if (r.found) {
      const names = { author: '저자', publisher: '출판사', year: '출판연도', coverUrl: '표지', blurb: '소개' };
      const got = (r.filled || []).map((k) => names[k]).filter(Boolean);
      toast(`${r.candidate.providerLabel}에서 찾았습니다: ${r.candidate.title}${got.length ? ' · 채운 항목: ' + got.join(', ') : ' · 이미 채워져 있어 바꾼 항목은 없습니다'}`);
    } else {
      toast((r.errors && r.errors[0]) || '서점에서 이 ISBN을 찾지 못했습니다. ISBN은 저장했습니다. 전자책 ISBN은 종이책과 달라 검색되지 않는 경우가 많으니, “서점 정보로 채우기”에서 제목으로 찾아 보세요.', true);
    }
    renderAll();
  } catch (e) { toast(e.message, true); } finally { busy(''); }
}
// PDF 앞뒤 쪽(판권지)의 글자에서 ISBN을 찾아 넣는다. 스캔본이라 글자가 없으면 찾지 못한다.
async function findIsbnInPdf(wid) {
  const w = work(wid); if (!w) return;
  const fs_ = filesOf(w).filter((f) => !f.missing); if (!fs_.length) { toast('열 수 있는 PDF 파일이 없습니다.', true); return; }
  busy('PDF에서 ISBN을 찾는 중…');
  try {
    let found = [], textual = false;
    for (const f of fs_.slice(0, 3)) {
      let t; try { t = await window.TLReader.isbnTexts(f.id); } catch { continue; }
      if (t.texts.some((x) => x.trim().length > 20)) textual = true;
      const r = await api('/api/isbn/find', 'POST', { texts: t.texts });
      for (const i of r.isbns) if (!found.includes(i)) found.push(i);
      if (found.length) break;
    }
    busy('');
    if (!found.length) { toast(textual ? '앞뒤 쪽에서 ISBN을 찾지 못했습니다. 직접 입력해 주세요.' : '이 PDF는 글자가 없는 스캔본이라 ISBN을 읽을 수 없습니다. 직접 입력해 주세요.', true); return; }
    if (found.length === 1) { const inp = document.querySelector('#drawer [data-f="isbn"]'); if (inp) inp.value = found[0]; await fillByIsbn(wid, found[0]); return; }
    const m = modal('ISBN 고르기', `<p class="help">PDF에서 ISBN 후보를 ${found.length}개 찾았습니다. 이 책의 것을 고르세요. (세트 ISBN이 섞여 있을 수 있습니다)</p>${found.map((i, k) => `<div class="cand"><div class="ci"><b>${esc(i)}</b></div><button class="btn sm primary" data-i="${k}">이 ISBN으로 채우기</button></div>`).join('')}`, [{ label: '닫기' }]);
    m.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => { const v = found[+b.dataset.i]; closeModal(); fillByIsbn(wid, v); }));
  } catch (e) { busy(''); toast(e.message, true); }
}

async function bookstoreModal(w) {
  const m = modal('서점 정보 검색', `<div class="bs-q" style="display:grid;grid-template-columns:52px 1fr auto;gap:6px 8px;align-items:center;margin-bottom:8px">
      <label for="bs-title">제목</label><input id="bs-title" type="text" value="${esc(w.title)}" style="grid-column:2/4">
      <label for="bs-isbn">ISBN</label><input id="bs-isbn" type="text" inputmode="numeric" value="${esc(w.isbn || '')}" placeholder="ISBN을 붙여넣거나 입력 (예: 9788912345678)"><button class="btn sm primary" id="bs-go" type="button">검색</button>
    </div><div id="bs-res"><p class="help">검색 중…</p></div>`, [{ label: '닫기' }]);
  const titleEl = m.querySelector('#bs-title'), isbnEl = m.querySelector('#bs-isbn'), box = m.querySelector('#bs-res');
  let seq = 0;
  async function run() {
    const my = ++seq; const title = titleEl.value.trim(), isbn = isbnEl.value.replace(/[^0-9Xx]/g, '');
    if (!title && !isbn) { box.innerHTML = '<p class="help">제목이나 ISBN을 입력해 주세요.</p>'; return; }
    box.innerHTML = '<p class="help">검색 중…</p>';
    const q = new URLSearchParams({ query: title || isbn }); if (isbn) q.set('isbn', isbn);
    let r; try { r = await api('/api/bookstores/search?' + q); } catch (e) { r = { candidates: [], errors: [e.message] }; }
    if (my !== seq || !$('#modal')) return;
    const real = r.candidates.filter((c) => c.sourceStatus === 'live'), links = r.candidates.filter((c) => c.sourceStatus === 'search-link'), unconf = r.candidates.filter((c) => c.sourceStatus === 'unconfigured');
    box.innerHTML = `
      <p class="help">서점 검색 페이지에서 복사한 ISBN을 위 ISBN 칸에 붙여넣으면 바로 검색됩니다. 책이 나오면 “적용”을 누르세요.</p>
      ${isbn ? `<div class="cand"><div class="ci"><b>ISBN ${esc(isbn)}</b><small>찾은 책이 없거나 정보를 따로 채우고 싶을 때, 이 ISBN을 작품에 저장하고 서점에서 빈 항목만 채웁니다.</small></div><button class="btn sm" id="bs-save-isbn" type="button">이 ISBN 저장</button></div>` : ''}
      ${unconf.length ? `<div class="note-warn">${unconf.map((c) => esc(c.providerLabel)).join('·')} 검색을 쓰려면 설정에서 API 키를 입력해 주세요.</div>` : ''}
      ${(r.errors || []).map((e) => `<div class="note-warn">${esc(e)}</div>`).join('')}
      ${real.length ? real.map((c, i) => `<div class="cand">${c.coverUrl ? `<img src="${esc(c.coverUrl)}" alt="">` : '<img alt="">'}<div class="ci"><b>${esc(c.title)}</b><small>${esc(c.author || '')} · ${esc(c.publisher || '')} ${c.publishedAt ? '· ' + esc(String(c.publishedAt).slice(0, 10)) : ''}</small><small>${esc(c.providerLabel)}${c.isbn ? ' · ISBN ' + esc(c.isbn) : ''}</small></div><button class="btn sm primary" data-c="${i}">적용</button></div>`).join('') : '<p class="help">검색된 도서가 없습니다.</p>'}
      ${links.map((c) => `<div class="cand"><div class="ci"><b>${esc(c.providerLabel)}</b><small>공식 검색 API가 없어 검색 페이지로 연결합니다.</small></div><a class="btn sm" href="${esc(c.productUrl)}" target="tlstore" rel="noopener">검색 페이지 열기</a></div>`).join('')}`;
    const sv = box.querySelector('#bs-save-isbn'); if (sv) sv.addEventListener('click', () => { closeModal(); fillByIsbn(w.id, isbn); });
    box.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', async () => {
      try { const c = { ...real[+b.dataset.c] }; if (isbn && !c.isbn) c.isbn = isbn; const out = await api(`/api/library/works/${encodeURIComponent(w.id)}/apply-candidate`, 'POST', { candidate: c }); Object.assign(work(w.id), out.work); closeModal(); renderAll(); toast(`${c.providerLabel} 정보를 반영했습니다.`); }
      catch (e) { toast(e.message, true); }
    }));
  }
  m.querySelector('#bs-go').addEventListener('click', run);
  isbnEl.addEventListener('paste', () => setTimeout(() => { if (isbnEl.value.replace(/[^0-9Xx]/g, '').length >= 10) run(); }, 60));
  [titleEl, isbnEl].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } }));
  run();
}

async function settingsModal() {
  try { S.settings = await api('/api/settings'); } catch {}
  let sx = null; try { sx = await api('/api/search/status'); } catch {}
  const sxLine = !sx ? '' : sx.available
    ? `연결됨 · 색인 ${num(sx.books)}권 중 이 서재의 파일 ${num(sx.mapped)}개와 짝이 맞음${sx.byName ? ` (그중 ${num(sx.byName)}개는 이름·크기로 맞춤)` : ''}<br><small>${esc(sx.dbPath || '')}</small>`
    : esc(sx.error === 'index-not-found' ? '아직 연결된 색인이 없습니다. 아래에서 만들거나 위치를 지정해 주세요.' : (sx.error || '연결되지 않음'));
  modal('설정', `<p class="help">카카오(다음) 책 검색 REST API 키입니다. 키가 있으면 제목·저자·출판사·표지를 자동으로 채웁니다. 이 컴퓨터의 앱 폴더(data/settings.json)에만 저장됩니다. 비워 두고 저장하면 키가 지워집니다.</p>
    <div class="field" style="grid-template-columns:110px 1fr"><label>카카오 REST 키</label><input id="k-kakao" type="password" placeholder="${S.settings.kakao ? '설정됨 (바꾸려면 새로 입력)' : '입력하지 않음'}" autocomplete="off"></div>
    <div class="field" style="grid-template-columns:110px 1fr;margin-top:10px"><label>예스24 API 키</label><input id="k-yes24" type="password" placeholder="${S.settings.yes24 ? '설정됨 (바꾸려면 새로 입력)' : '입력하지 않음'}" autocomplete="off"></div>
    <p class="help" style="margin:2px 0 0 120px">예스24 Open API 키입니다. developers.yes24.com에 예스24 계정으로 로그인하면 바로 발급됩니다. <button class="btn sm" id="y24-test" type="button">연결 확인</button> <span id="y24-res"></span></p>
    <div class="field" style="grid-template-columns:110px 1fr;margin-top:10px"><label>국립중앙도서관 키</label><input id="k-nl" type="password" placeholder="${S.settings.nl ? '설정됨 (바꾸려면 새로 입력)' : '입력하지 않음 (선택)'}" autocomplete="off"></div>
    <p class="help" style="margin:2px 0 0 120px">ISBN으로 찾을 때 카카오에 없는 책을 국립중앙도서관 ISBN 서지정보로 한 번 더 찾습니다. 키는 nl.go.kr 로그인 후 Open API 인증키 신청에서 받습니다.</p>
    <div class="field" style="grid-template-columns:110px 1fr;margin-top:14px"><label>본문 검색 색인</label><input id="k-index" type="text" value="${esc(S.settings.searchIndex || '')}" placeholder="비워 두면 PDF 폴더 옆 _서재색인을 자동으로 찾습니다"></div>
    <p class="help" style="margin:2px 0 0 120px">${sxLine}<br>다른 곳에 둔 색인을 쓰려면 서재색인.db 파일 또는 그것이 든 폴더의 경로를 적으세요. 색인은 읽기만 하며 바꾸지 않습니다. 책 짝은 폴더 기준 경로로 찾고, 안 맞으면 파일 이름과 크기로 찾습니다.</p>
<h5 style="margin:18px 0 6px">본문 색인 만들기</h5>
    <p class="help">PDF에 글자가 들어 있는 책을 앱이 직접 읽어 본문 검색 색인에 보탭니다. 앱이 켜져 있는 동안 한 번에 한 쪽씩만 읽고, 읽은 시간만큼 쉬어서 컴퓨터에 부담을 적게 줍니다. 글자가 없는 스캔본은 읽지 못해 ‘없음’으로 기록됩니다. 한국어OCR 앱이 만든 색인이 있으면 그 색인에 이어서 보탭니다.</p>
    <div id="ix-box"></div>
${fillStatsHtml()}
    <h5 style="margin:18px 0 6px">화면</h5>
    <div class="field" style="grid-template-columns:110px 1fr"><label>메뉴 위치</label><select id="k-nav"><option value="side" ${isTopNav() ? '' : 'selected'}>왼쪽 사이드바</option><option value="top" ${isTopNav() ? 'selected' : ''}>상단 메뉴</option></select></div>
    <p class="help" style="margin:2px 0 0 120px">고르면 바로 바뀝니다. 이 컴퓨터에만 적용됩니다.</p>
    <div class="field" style="grid-template-columns:110px 1fr"><label>처음 안내</label><span><button class="btn sm" id="tour-again" type="button">둘러보기 다시 하기</button></span></div>
    <h5 style="margin:18px 0 6px">읽기 기록 동기화</h5>
    <div class="field" style="grid-template-columns:110px 1fr auto"><label>기록 파일</label><input id="k-sync" type="text" value="${esc(S.settings.syncFile || '')}" placeholder="드롭박스·구글 드라이브 안의 읽기기록.md">${window.theologiaDesktop && window.theologiaDesktop.selectSyncFile ? '<span style="display:flex;gap:6px"><button class="btn sm" id="k-sync-pick" type="button">파일 고르기…</button><button class="btn sm" id="k-sync-new" type="button">새로 만들기…</button></span>' : '<span></span>'}</div>
    <div class="field" style="grid-template-columns:110px 1fr auto"><label></label><span></span><button class="btn sm" id="k-sync-run" type="button">지금 동기화</button></div>
    <p class="help" style="margin:2px 0 0 120px" id="k-sync-msg">읽던 쪽과 책갈피를 이 md 파일 하나에 모읍니다. 파일은 드롭박스나 구글 드라이브처럼 두 컴퓨터가 함께 보는 폴더에 두고, 컴퓨터마다 같은 파일을 고르세요. 책 파일은 어디에 있어도 되고, 파일 내용이 같은 책끼리 이어집니다. 사람마다 다른 파일을 쓰면 기록이 따로입니다.</p>
    <h5 style="margin:18px 0 6px">백업과 되돌리기</h5>
    <p class="help">분류·메모·읽은 위치 같은 서재 기록을 파일 하나로 저장합니다. 책 파일(PDF·EPUB)은 들어 있지 않고, API 키도 담기지 않습니다. 다른 컴퓨터로 옮길 때도 이 파일을 쓰면 됩니다.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><a class="btn sm" id="bk-export" href="/api/backup/export" download>백업 파일 만들기</a><button class="btn sm" id="bk-import" type="button">백업에서 되돌리기…</button><input type="file" id="bk-file" accept=".json,application/json" hidden></div>
    <p class="help" style="margin-top:6px;color:#8a8e84">서재 기록 위치: ${esc(S.settings.dataDir || '')}</p>
    <p class="help" style="margin-top:14px">키가 없어도 서재는 모두 쓸 수 있습니다. 교보문고는 검색 페이지 링크만 제공합니다.</p><p class="help" style="margin-top:6px;color:#8a8e84">앱 버전 ver${esc(S.settings.version || '')} · ${esc(S.settings.build || '확인 안 됨(오래된 버전)')} <button class="btn sm" id="upd-check" style="margin-left:8px">업데이트 확인</button> <span id="upd-msg"></span></p><p class="help" style="margin-top:6px;color:#8a8e84">제작: 좋은군사 · MIT 라이선스 · <a href="https://github.com/acts1615/theologia-library" target="_blank" rel="noopener">github.com/acts1615/theologia-library</a> · <a href="https://github.com/acts1615/theologia-library/issues" target="_blank" rel="noopener">문제 알리기</a></p>`,
    [{ label: '닫기' }, { label: '자동 분류 다시 실행', fn: async () => { busy('분류하는 중…'); try { const r = await api('/api/library/classify', 'POST', { force: true }); setLib(r.library); renderAll(); renderSide(); toast(`자동 분류를 다시 실행했습니다. 분류 ${num(r.cat)}권, 성경 연결 ${num(r.bible)}권 (직접 지정한 값은 그대로 두었습니다).`); } catch (e) { toast(e.message, true); } finally { busy(''); } } }, { label: '서점 정보 자동 채우기', fn: async (m) => { const k = m.querySelector('#k-kakao').value; if (k) { try { S.settings = await api('/api/settings', 'PUT', { KAKAO_REST_API_KEY: k }); } catch (e) { toast(e.message, true); return true; } } if (!S.settings.kakao) { toast('먼저 카카오 REST API 키를 입력해 주세요.', true); return true; } setTimeout(() => autoFillAll(true), 200); } }, { label: '저장', cls: 'primary', fn: async (m) => {
      const body = {}; const k = m.querySelector('#k-kakao').value;
      if (k) body.KAKAO_REST_API_KEY = k;
      const nlk = m.querySelector('#k-nl').value; if (nlk) body.NL_CERT_KEY = nlk;
      const y24 = m.querySelector('#k-yes24').value; if (y24) body.YES24_API_KEY = y24;
      const ix = m.querySelector('#k-index').value.trim(); const indexChanged = ix !== (S.settings.searchIndex || '');
      if (indexChanged) body.SEARCH_INDEX_PATH = ix;
      const sf = m.querySelector('#k-sync').value.trim(); if (sf !== (S.settings.syncFile || '')) body.SYNC_FILE = sf;
      if (!Object.keys(body).length) return false;
      try { S.settings = await api('/api/settings', 'PUT', body); toast('저장했습니다.'); if (indexChanged) { try { await api('/api/search/reload', 'POST', {}); } catch {} loadSearchStatus(); } if (body.KAKAO_REST_API_KEY) setTimeout(() => autoFillAll(), 300); } catch (e) { toast(e.message, true); return true; }
    } }], (m) => { ixMount(m); const tb = m.querySelector('#y24-test'); if (tb) tb.addEventListener('click', async () => { const out = m.querySelector('#y24-res'); out.textContent = '확인하는 중…'; try { const r = await api('/api/yes24/test', 'POST', { key: m.querySelector('#k-yes24').value }); out.textContent = (r.ok ? '✔ ' : '✖ ') + r.message; out.style.color = r.ok ? '#3d7a3d' : 'var(--danger)'; } catch (e) { out.textContent = '✖ ' + e.message; out.style.color = 'var(--danger)'; } }); });
}

// ---------- 본문 색인 만들기 (설정 화면) ----------
let ixTimer = 0;
function ixMount(m) {
  const box = m.querySelector('#ix-box'); if (!box) return;
  const cats = [...new Set([...S.ref.categories.map((c) => c.name), ...S.lib.works.flatMap((x) => catsOf(x))])].filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko'));
  let last = null, pend = null;
  const MODES = [['new', '최근 추가한 책'], ['folder', '폴더 하나'], ['category', '분류 하나'], ['all', '색인 안 된 책 전부']];
  async function refreshCount() {
    const out = box.querySelector('#ix-cnt'); if (!out) return;
    const mode = box.querySelector('#ix-mode').value; const body = { mode, days: Number(box.querySelector('#ix-days').value) || 30, folderPath: box.querySelector('#ix-folder').value, category: box.querySelector('#ix-cat').value };
    try { const r = await api('/api/index/count', 'POST', body); out.textContent = `색인할 책 ${num(r.count)}권`; } catch { out.textContent = ''; }
  }
  function paint(s) {
    last = s; const run = s.state !== 'idle'; const j = s.job || {};
    const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
    if (!box.querySelector('#ix-mode')) {
      box.innerHTML = `<div class="ix-row"><b>색인할 범위</b>
        <select id="ix-mode">${MODES.map(([v, l]) => `<option value="${v}" ${j.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <span id="ix-w-new"><input id="ix-days" type="number" min="1" max="3650" value="${Number(j.days) || 30}" style="width:64px"> 일 이내</span>
        <select id="ix-folder" style="max-width:260px">${(s.folders || []).map((f) => `<option value="${esc(f)}" ${j.folderPath === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>
        <select id="ix-cat">${cats.map((c) => `<option ${j.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><span id="ix-cnt" class="help" style="margin:0"></span></div>
      <div class="ix-row"><b>작업 강도</b><select id="ix-level">${[['light', '가볍게 (컴퓨터에 부담 적음)'], ['normal', '보통'], ['fast', '빠르게']].map(([v, l]) => `<option value="${v}" ${j.level === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <label class="ix-chk"><input id="ix-auto" type="checkbox" ${j.auto ? 'checked' : ''}> 앱을 켤 때 이어서 자동으로 색인</label></div>
      <div class="ix-row"><b></b><button class="btn sm primary" id="ix-go" type="button">색인 시작</button><button class="btn sm" id="ix-pause" type="button">일시정지</button><button class="btn sm" id="ix-stop" type="button">중지</button></div>
      <div id="ix-prog" class="help" style="margin:4px 0 0 118px"></div>`;
      refreshCount();
    }
    const vis = (id, on) => { const e = box.querySelector(id); if (e) e.style.display = on ? '' : 'none'; };
    const md = box.querySelector('#ix-mode').value;
    vis('#ix-w-new', md === 'new'); vis('#ix-folder', md === 'folder'); vis('#ix-cat', md === 'category');
    box.querySelector('#ix-go').disabled = run; box.querySelector('#ix-pause').disabled = !run;
    box.querySelector('#ix-pause').textContent = s.state === 'paused' ? '다시 시작' : '일시정지';
    box.querySelector('#ix-stop').disabled = !run;
    for (const id of ['#ix-mode', '#ix-days', '#ix-folder', '#ix-cat']) box.querySelector(id).disabled = run;
    const by = Object.entries(s.byStatus || {}).map(([k, v]) => `${k} ${num(v)}`).join(' · ');
    let t = '';
    if (run) t = `${s.state === 'paused' ? '일시정지됨' : '색인 중'} · ${num(s.done)} / ${num(s.total)}권 (${pct}%)${s.current ? `<br><small>${esc(s.current)}</small>` : ''}`;
    else if (s.total && s.startedAt) t = `끝났습니다 · 새로 ${num(s.added)}권${s.have ? ` · 이미 있음 ${num(s.have)}권` : ''}${s.skipped ? ` · 건너뜀 ${num(s.skipped)}권` : ''}${s.failed ? ` · 실패 ${num(s.failed)}권` : ''}${by ? `<br><small>${esc(by)}</small>` : ''}`;
    if (s.error) t += `<br><span style="color:#b3402a">${esc(s.error)}</span>`;
    if ((s.skippedList || []).length) t += `<br><small>건너뛴 책: ${s.skippedList.slice(0, 5).map((x) => esc(x.name + ' — ' + x.why)).join(' / ')}${s.skippedList.length > 5 ? ' …' : ''}</small>`;
    t += `<br><small>색인 파일: ${esc(s.dbPath || '')}${s.dbExists ? '' : ' (처음 시작할 때 만들어집니다)'}</small>`;
    box.querySelector('#ix-prog').innerHTML = t;
  }
  async function poll() { if (!document.body.contains(box)) { clearTimeout(ixTimer); return; } try { paint(await api('/api/index/status')); } catch {} ixTimer = setTimeout(poll, last && last.state !== 'idle' ? 1500 : 5000); }
  box.addEventListener('change', async (e) => {
    const id = e.target.id;
    if (id === 'ix-level' || id === 'ix-auto') { try { paint(await api('/api/index/options', 'POST', id === 'ix-level' ? { level: e.target.value } : { auto: e.target.checked })); } catch (er) { toast(er.message, true); } }
    else { if (last) paint(last); refreshCount(); }
  });
  box.addEventListener('input', (e) => { if (e.target.id === 'ix-days') refreshCount(); });
  box.addEventListener('click', async (e) => {
    const id = e.target.id;
    try {
      if (id === 'ix-go') {
        const body = { mode: box.querySelector('#ix-mode').value, days: Number(box.querySelector('#ix-days').value) || 30, folderPath: box.querySelector('#ix-folder').value, category: box.querySelector('#ix-cat').value, level: box.querySelector('#ix-level').value, auto: box.querySelector('#ix-auto').checked };
        if (body.mode === 'folder' && !body.folderPath) { toast('폴더를 골라 주세요.', true); return; }
        if (body.mode === 'category' && !body.category) { toast('분류를 골라 주세요.', true); return; }
        await api('/api/index/options', 'POST', { auto: body.auto });
        const s = await api('/api/index/start', 'POST', body); paint(s); if (s.state === 'idle') toast('색인할 책이 없습니다.');
      } else if (id === 'ix-pause') paint(await api('/api/index/' + (last && last.state === 'paused' ? 'resume' : 'pause'), 'POST', {}));
      else if (id === 'ix-stop') paint(await api('/api/index/stop', 'POST', {}));
    } catch (er) { toast(er.message, true); }
  });
  clearTimeout(ixTimer); poll();
}

document.addEventListener('click', async (e) => {
  if (e.target.closest('#k-sync-pick') || e.target.closest('#k-sync-new')) { const r = await window.theologiaDesktop.selectSyncFile(e.target.closest('#k-sync-new') ? 'new' : 'open'); if (r && !r.canceled) $('#k-sync').value = r.file; return; }
  if (e.target.closest('#k-sync-run')) {
    const msg = $('#k-sync-msg'); const sf = $('#k-sync').value.trim();
    try {
      if (sf !== (S.settings.syncFile || '')) S.settings = await api('/api/settings', 'PUT', { SYNC_FILE: sf });
      msg.textContent = '동기화하는 중…'; const r = await api('/api/sync/run', 'POST', {}); const o = r.sync || {};
      if (r.library) { setLib(r.library); renderAll(); }
      msg.textContent = o.ok ? `동기화했습니다. 기록이 있는 책 ${o.books}권 · 이 컴퓨터에 새로 반영 ${o.pulled}권` : ('동기화하지 못했습니다. ' + (o.reason || ''));
    } catch (err) { msg.textContent = '동기화하지 못했습니다. ' + err.message; }
    return;
  }
}, true);

// ---------- 형광펜 모아보기 ----------
const HLC = { yellow: '노랑', green: '초록', pink: '분홍', blue: '하늘' };
function openHighlights() {
  let color = '';
  const m = modal('형광펜 모아보기', `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input id="hm-q" type="search" placeholder="칠한 글·메모·책 제목 검색" autocomplete="off" style="flex:1;min-width:180px"><span id="hm-c" style="display:flex;gap:6px;align-items:center"><button class="btn sm on" data-c="">전체</button>${Object.keys(HLC).map((c) => `<button class="hl-dot hl-${c}" data-c="${c}" title="${HLC[c]}"></button>`).join('')}</span></div><div id="hm-res" style="margin-top:10px"></div>`, [{ label: '복사(마크다운)', fn: async () => { try { await navigator.clipboard.writeText(m._md || ''); toast('복사했습니다.'); } catch {} return true; } }, { label: '닫기' }]);
  const q = m.querySelector('#hm-q'), box = m.querySelector('#hm-res'); let tm = 0, seq = 0;
  async function run() {
    const my = ++seq; let r;
    try { r = await api('/api/hl?q=' + encodeURIComponent(q.value.trim()) + '&color=' + color); } catch (e) { box.innerHTML = `<div class="note-warn">${esc(e.message)}</div>`; return; }
    if (my !== seq) return;
    const items = r.items || []; if (!items.length) { box.innerHTML = '<p class="help">아직 칠한 글이 없습니다. PDF를 열어 글을 드래그하고 색을 고르면 여기에 차곡차곡 모입니다.</p>'; m._md = ''; return; }
    const g = new Map(); for (const h of items) { const k = h.fileId; if (!g.has(k)) g.set(k, { h, list: [] }); g.get(k).list.push(h); }
    let md = '', html = `<p class="help">${items.length}개 · 책 ${g.size}권</p>`;
    for (const { h, list } of g.values()) {
      const t = h.title || h.fileName || '(이름 없음)'; list.sort((a, b) => a.page - b.page);
      html += `<div class="hm-bk">${esc(t)}${h.author ? ` <small style="font-weight:400;color:#777">${esc(h.author)}</small>` : ''}${h.exists === false ? ' <small style="color:#a55">(서재에서 빠진 책)</small>' : ''}</div>`;
      md += `## ${t}\n`;
      for (const x of list) { html += `<button class="hm-row${x.exists === false ? ' gone' : ''}" data-f="${esc(x.fileId)}" data-p="${x.page}"><span class="hl-dot hl-${x.color}" style="width:14px;height:14px;margin-top:4px"></span><span class="hm-t"><b>p.${x.page}</b> ${esc(x.text.slice(0, 300))}${x.note ? `<em>${esc(x.note)}</em>` : ''}</span></button>`; md += `- (p.${x.page}) ${x.text}${x.note ? ' — ' + x.note : ''}\n`; }
      md += '\n';
    }
    box.innerHTML = html; m._md = md;
  }
  q.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(run, 250); });
  m.querySelector('#hm-c').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (!b) return; color = b.dataset.c; m.querySelectorAll('#hm-c [data-c]').forEach((x) => x.classList.toggle('on', x === b)); run(); });
  box.addEventListener('click', async (e) => { const b = e.target.closest('.hm-row'); if (!b) return; if (b.classList.contains('gone')) { toast('서재에서 빠진 책이라 열 수 없습니다.', true); return; } closeModal(); await window.TLReader.open({ fileId: b.dataset.f, page: +b.dataset.p }); });
  run(); q.focus();
}
// ---------- 폴더 동작 ----------
function busy(msg) {
  S.busy = msg; let o = $('.overlay-busy');
  if (!msg) { if (o) o.remove(); return; }
  if (!o) { o = document.createElement('div'); o.className = 'overlay-busy'; document.body.appendChild(o); }
  o.textContent = msg;
}
async function ingest(folder, files, unavailable, more) {
  const r = await api('/api/library/scan', 'POST', { folderPath: folder, files, unavailable: !!unavailable, noLib: !!more });
  if (r.library) setLib(r.library); return r.summary;
}
async function addFolder() {
  if (!D) return toast('폴더 연결은 데스크톱 앱에서만 사용할 수 있습니다.', true);
  const r = await D.selectPdfFolder();
  if (!r || r.canceled) return;
  busy('PDF를 정리하는 중…');
  try {
    const s = await ingest(r.folder, r.files);
    renderAll();
    if (!r.files.length) toast('이 폴더에서 PDF를 찾지 못했습니다.', true);
    else { toast(`PDF ${num(r.files.length)}개 중 새 파일 ${num(s.added)}개, 새 작품 ${num(s.newWorks)}개를 서재에 추가했습니다.`); setTimeout(() => autoFillAll(), 400); }
  } catch (e) { toast('폴더를 등록하지 못했습니다: ' + e.message, true); }
  finally { busy(''); }
}
async function rescan(folder, silent, more) {
  if (!D) return;
  try {
    const r = await D.scanFolder(folder);
    const s = r.ok ? await ingest(folder, r.files, false, more) : await ingest(folder, [], true, more);
    if (!silent) { renderAll(); toast(!r.ok ? '폴더를 찾을 수 없습니다. 드라이브 연결을 확인해 주세요.' : s.added || s.missing ? `새 파일 ${num(s.added)}개, 사라진 파일 ${num(s.missing)}개를 반영했습니다.` : '변경된 내용이 없습니다.', !r.ok); }
    return s;
  } catch (e) { if (!silent) toast('스캔하지 못했습니다: ' + e.message, true); }
}
function fillStats() {
  const w = S.lib.works; let ok = 0, miss = 0, wait = 0, skip = 0;
  for (const x of w) { if (x.recheck) wait++; else if (x.isbn || x.fillState === 'done') ok++; else if (x.fillState === 'skip') skip++; else if (x.fillState === 'nomatch') miss++; else wait++; }
  const cand = w.filter((x) => x.fillState === 'nomatch' && !x.isbn && (x.fillCands || []).length).length;
  return { total: w.length - skip, ok, miss, wait, skip, cand };
}
function fillStatsHtml() {
  const t = fillStats(); if (!t.total) return '';
  const p = Math.round((t.ok / t.total) * 100);
  return `<div class="fillstat"><div class="prog big"><i style="width:${p}%"></i></div>
    <div class="rtxt">서점 정보 매칭 <b>${num(t.ok)}</b> / ${num(t.total)}권 (${p}%)<small>못 찾음 ${num(t.miss)}권${t.cand ? ` (그중 후보가 있어 확인할 책 ${num(t.cand)}권)` : ''}${t.wait ? ` · 아직 조회 전 ${num(t.wait)}권` : ''}${t.skip ? ` · 월간지 ${num(t.skip)}권은 조회 제외` : ''}</small></div></div>`;
}
let fillJob = { running: false, total: 0, done: 0, filled: 0, nomatch: 0, error: '' }, fillPoll = null;
async function syncFill(final) {
  try {
    const j = await api('/api/library/autofill/status'); const was = fillJob.running; fillJob = j;
    if (j.running || was) {
      if (!pending.size && !saveTimer) { setLib(await api('/api/library')); renderList(); if (S.open && !(document.activeElement && $('#drawer').contains(document.activeElement))) renderDrawer(); }
      else renderSide();
    }
    if (!j.running) {
      clearInterval(fillPoll); fillPoll = null;
      if (was || final) {
        if (j.error) toast(j.error, true);
        else if (j.total) { const t = fillStats(); toast(`서점 정보 가져오기를 마쳤습니다. 이번에 ${num(j.filled)}권을 채웠고, 전체 ${num(t.ok)} / ${num(t.total)}권이 매칭되었습니다.`); }
      }
    }
  } catch (e) { clearInterval(fillPoll); fillPoll = null; }
}
async function autoFillAll(force) {
  if (!S.settings.kakao || fillJob.running) return;
  const j = await api('/api/library/autofill/start', 'POST', { force: !!force }).catch((e) => ({ error: e.message }));
  if (j.error) { toast(j.error, true); return; }
  if (!j.total && !j.running) { if (force) toast('채울 작품이 없습니다.'); return; }
  fillJob = j; renderSide(); toast('서점 정보를 백그라운드에서 가져옵니다. 다른 작업은 그대로 하셔도 됩니다.');
  if (!fillPoll) fillPoll = setInterval(() => syncFill(), 2500);
}
function fillJobHtml() {
  if (!fillJob.running) return '';
  const pc = fillJob.total ? Math.round((fillJob.done / fillJob.total) * 100) : 0;
  return `<div class="fillrun"><div class="prog"><i style="width:${pc}%"></i></div><div class="rtxt">가져오는 중 ${num(fillJob.done)} / ${num(fillJob.total)} · 채움 ${num(fillJob.filled)}</div><button class="btn sm" data-act="fill-stop">중지</button></div>`;
}
async function refreshAll() {
  if (!D || !S.lib.folders.length) return;
  S.refreshing = true; renderSide();
  let added = 0;
  const fl = [...S.lib.folders];
  for (let i = 0; i < fl.length; i++) { const s = await rescan(fl[i].path, true, i < fl.length - 1); if (s) added += s.added; }
  S.refreshing = false; renderAll();
  if (added) toast(`폴더를 확인해서 새 PDF ${num(added)}개를 찾았습니다.`);
  autoFillAll();
}

// ---------- 이벤트 ----------
function renderAll() { renderList(); renderDrawer(); }
const fileById = (id) => S.lib.files.find((f) => f.id === id);

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]'); if (!t || $('#modal')?.contains(t)) return;
  const act = t.dataset.act, v = t.dataset.v;
  // 글자를 드래그해서 선택한 뒤 손을 뗀 것이면 카드 열기 등으로 처리하지 않는다(선택이 사라지지 않게)
  if ((act === 'open' || act === 'view') && !e.target.closest('button, input, a')) { const sel = window.getSelection(); if (sel && !sel.isCollapsed && String(sel).trim() && t.contains(sel.anchorNode)) return; }
  // 읽는 화면에서 왼쪽 목록을 누르면 읽는 화면을 닫고 그 목록으로 간다
  if (window.TLReader && window.TLReader.isOpen() && ['nav', 'cat', 'bbook'].includes(act) && t.closest('.side')) await window.TLReader.close();
  if (act === 'check') { e.stopPropagation(); v && (t.checked ? S.checked.add(v) : S.checked.delete(v)); renderList(); return; }
  switch (act) {
    case 'side-toggle': setSide(!S.sideOff); break;
    case 'tn': S.tn = S.tn === v ? '' : v; renderSide(); if (S.tn === 'conn') { try { S.settings = await api('/api/settings'); S.syncInfo = await api('/api/sync/status'); } catch (x) {} renderSide(); } break;
    case 'rescan-all': refreshAll(); break;
    case 'fill-run': autoFillAll(true); break;
    case 'api-manage': settingsModal(); break;
    case 'sync-pick': case 'sync-new': { try { const r = await window.theologiaDesktop.selectSyncFile(act === 'sync-new' ? 'new' : 'open'); if (r && !r.canceled) { S.settings = await api('/api/settings', 'PUT', { SYNC_FILE: r.file }); S.syncInfo = await api('/api/sync/run', 'POST', {}).then((o) => { if (o.library) { setLib(o.library); renderAll(); } return o.sync || {}; }); } } catch (x) { toast(x.message, true); } renderSide(); break; }
    case 'sync-run': { try { const o = await api('/api/sync/run', 'POST', {}); if (o.library) { setLib(o.library); renderAll(); } S.syncInfo = o.sync || {}; } catch (x) { toast(x.message, true); } renderSide(); break; }
    case 'log-day': LG.sel = v; drawLog(); break;
    case 'log-month': { const t = new Date(); if (v === '0') { LG.month = new Date(t.getFullYear(), t.getMonth(), 1); LG.sel = ymd(t); } else LG.month = new Date(LG.month.getFullYear(), LG.month.getMonth() + Number(v), 1); drawLog(); break; }
    case 'quote-next': Q.k++; drawQuote(); break;
    case 'quote-open': { const f = fileById(v); if (f && window.TLReader) { const w = work(f.workId); if (w && w.temp) showAdhocBar(w); window.TLReader.open({ fileId: v, page: Number(t.dataset.p) || 1 }); } break; }
    case 'pick-file': { const i = $('#home-pick'); if (i) i.click(); break; }
    case 'read-recent': { const f = fileById(v); if (f && window.TLReader) { const w = work(f.workId); if (w && w.temp) showAdhocBar(w); window.TLReader.open({ fileId: v }); } break; }
    case 'go-home': {
      if (window.TLReader && window.TLReader.isOpen()) window.TLReader.close(true);
      S.q = ''; S.qd = ''; S.tq = ''; S.kind = ''; S.category = ''; S.bible = ''; S.open = null; S.nav = 'home'; S.limit = 120; S.checked && S.checked.clear && S.checked.clear();
      if (S.mode === 'text') setMode('meta'); else { const q = $('#q'); if (q) q.value = ''; }
      renderAll(); renderSide(); window.scrollTo(0, 0); break;
    }
    case 'nav': if (v === 'log') LG.data = null; S.nav = v; S.category = ''; S.bible = ''; S.limit = 120; renderList(); renderSide(); break;
    case 'kind': S.kind = S.kind === v ? '' : v; S.limit = 120; renderList(); renderSide(); break;
    case 'cat': S.category = v; S.nav = 'all'; S.bible = ''; S.limit = 120; renderList(); renderSide(); break;
    case 'bbook': S.bible = S.bible === v ? '' : v; S.nav = 'all'; S.category = ''; S.limit = 120; renderBibleSelect(); renderList(); renderSide(); break;
    case 'btoggle': S.bibleOpen[v] = !isBibleOpen(v); renderSide(); break;
    case 'confirm-class': { const r = await api(`/api/library/works/${encodeURIComponent(S.open)}/confirm-class`, 'POST', {}); const k = S.lib.works.findIndex((x) => x.id === r.work.id); if (k >= 0) S.lib.works[k] = r.work; renderAll(); renderSide(); break; }
    case 'mode': setMode(v); break;
    case 'view': S.view = v; try { localStorage.setItem('tl.view', v); } catch (e) {} renderList(); break;
    case 'toggle-list': { e.stopPropagation(); const w = work(v); if (w) { queueSave(w.id, { inList: !w.inList }); renderList(); if (S.open === w.id) renderDrawer(); toast(w.inList ? '읽기 목록에 넣었습니다.' : '읽기 목록에서 뺐습니다.'); } break; }
    case 'unreading': { const w = work(v); if (w) { dropReading([w.id]); renderList(); renderSide(); renderDrawer(); toast('읽는 중에서 뺐습니다. 읽은 쪽 기록을 지웠습니다. (책갈피는 그대로입니다)'); } break; }
    case 'bulk-unreading': { const ids = [...S.checked]; dropReading(ids); S.checked.clear(); renderList(); renderSide(); toast(`${ids.length}권을 읽는 중에서 뺐습니다. 읽은 쪽 기록을 지웠습니다. (책갈피는 그대로입니다)`); break; }
    case 'bulk-list': { const on = v === '1'; for (const id of S.checked) queueSave(id, { inList: on }); toast(`${S.checked.size}권을 읽기 목록${on ? '에 넣었습니다' : '에서 뺐습니다. (읽는 중·읽을 예정 같은 읽기 상태는 그대로입니다)'}.`); S.checked.clear(); renderList(); renderSide(); break; }
    case 'bulk-cat': {
      const ids = [...S.checked]; if (!ids.length) break;
      const names = [...new Set([...S.ref.categories.map((c) => c.name), ...S.lib.works.flatMap((x) => catsOf(x))])].sort((a, b) => a.localeCompare(b, 'ko'));
      modal('분류 바꾸기', `<p>선택한 ${num(ids.length)}권의 분류를 한꺼번에 정합니다.</p><p style="margin:4px 0 8px"><label style="margin-right:14px"><input type="radio" name="bc-mode" value="set" checked> 대표 분류를 바꾸기</label><label style="margin-right:14px"><input type="radio" name="bc-mode" value="add"> 추가 분류로 더하기</label><label><input type="radio" name="bc-mode" value="kind"> 종류 정하기 (입력칸에 책 또는 논문)</label></p><div class="field" style="grid-template-columns:70px 1fr"><label>분류</label><input id="bc-in" list="bc-list" placeholder="목록에서 고르거나 직접 입력" autocomplete="off"><datalist id="bc-list">${names.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div><p class="help">직접 지정한 분류는 자동 분류를 다시 돌려도 바뀌지 않습니다. 비워 두고 누르면 분류를 지웁니다.</p>`,
        [{ label: '취소' }, { label: '바꾸기', cls: 'primary', fn: (m) => { const v = m.querySelector('#bc-in').value.trim(); const mode = m.querySelector('input[name=bc-mode]:checked').value; const addMode = mode === 'add'; if (mode === 'kind') { if (v !== '책' && v !== '논문') { toast('종류는 책 또는 논문으로 입력해 주세요.', true); return true; } for (const id of ids) queueSave(id, { kind: v }); toast(`${num(ids.length)}권의 종류를 '${v}'로 정했습니다.`); } else if (addMode) { if (!v) { toast('더할 분류를 입력해 주세요.', true); return true; } for (const id of ids) { const w = work(id); if (w && v !== w.category && !(w.categories || []).includes(v)) queueSave(id, { categories: [...(w.categories || []), v] }); } toast(`${num(ids.length)}권에 추가 분류 '${v}'를 더했습니다.`); } else { for (const id of ids) queueSave(id, { category: v }); toast(`${num(ids.length)}권의 분류를 ${v ? `'${v}'(으)로` : '비우는 것으로'} 바꿨습니다.`); } S.checked.clear(); renderList(); renderSide(); } }]);
      break;
    }
    case 'bulk-status': { const n = S.checked.size; const label = { unread: '읽을 예정', reading: '읽는 중', finished: '완독' }[v]; for (const id of S.checked) queueSave(id, { status: v }); toast(`${n}권을 '${label}'(으)로 옮겼습니다.`); S.checked.clear(); renderList(); renderSide(); break; }
    case 'save-now': { clearTimeout(saveTimer); if (pending.size) { setSave('저장 중…'); await flushSave(); } else setSave('저장됨'); if (S.saveState === '저장됨') toast('저장했습니다.'); break; }
    case 'fill-stop': await api('/api/library/autofill/stop', 'POST', {}); toast('중지합니다. 지금까지 가져온 정보는 그대로 저장됩니다.'); break;
    case 'more': S.limit += 120; renderList(); break;
    case 'open': S.open = v; renderAll(); break;
    case 'close': S.open = null; renderAll(); break;
    case 'uncheck': S.checked.clear(); renderList(); break;
    case 'merge': mergeModal(); break;
    case 'add-folder': addFolder(); break;
    case 'rescan': busy('폴더를 확인하는 중…'); await rescan(v); busy(''); break;
    case 'rm-folder':
      modal('폴더 빼기', `<p>“${esc(base(v))}” 폴더를 서재에서 뺄까요?</p><p class="help">서재에 기록된 이 폴더의 작품 정보(메모·분류·성경 연결 포함)가 함께 사라집니다. PDF 파일 자체는 지워지지 않습니다.</p>`,
        [{ label: '취소' }, { label: '폴더 빼기', cls: 'danger', fn: async () => { try { setLib(await api('/api/library/folders', 'DELETE', { path: v })); renderAll(); toast('서재에서 뺐습니다.'); } catch (er) { toast(er.message, true); } } }]);
      break;
    case 'settings': settingsModal(); break;
    case 'status': { const w = work(S.open); queueSave(w.id, { status: v }); renderDrawer(); renderList(); break; }
    case 'ok-review': queueSave(S.open, { review: false }); renderAll(); break;
    case 'bible': bibleModal(work(S.open)); break;
    case 'hl-all': openHighlights(); break;
    case 'bookstore': bookstoreModal(work(S.open)); break;
    case 'apply-fillcand': { const w = work(S.open); const c = w && (w.fillCands || [])[+t.dataset.i]; if (!c) break;
      try { const out = await api(`/api/library/works/${encodeURIComponent(w.id)}/apply-candidate`, 'POST', { candidate: c }); Object.assign(w, out.work); delete w.fillCands; toast('서점 정보를 적용했습니다.'); renderAll(); } catch (e) { toast(e.message, true); } break; }
    case 'fill-isbn': fillByIsbn(S.open); break;
    case 'find-isbn': findIsbnInPdf(S.open); break;
    case 'add-xcat': {
      t.outerHTML = '<input class="tag-in" id="xcatin" list="cats" placeholder="분류 입력 후 Enter (예: 논문)" />';
      const inp = $('#xcatin'); inp.focus();
      const commit = () => { const val = inp.value.trim(); const w = work(S.open); if (val && w && val !== w.category && !(w.categories || []).includes(val)) queueSave(w.id, { categories: [...(w.categories || []), val] }); renderDrawer(); renderList(); renderSide(); };
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } if (ev.key === 'Escape') renderDrawer(); });
      inp.addEventListener('blur', commit);
      break;
    }
    case 'rm-xcat': { const w = work(S.open); queueSave(w.id, { categories: (w.categories || []).filter((_, i) => i !== +v) }); renderDrawer(); renderList(); renderSide(); break; }
    case 'add-tag': {
      t.outerHTML = '<input class="tag-in" id="tagin" placeholder="태그 입력 후 Enter" />';
      const inp = $('#tagin'); inp.focus();
      const commit = () => { const val = inp.value.trim(); const w = work(S.open); if (val && w && !w.tags.includes(val)) queueSave(w.id, { tags: [...w.tags, val] }); renderDrawer(); renderList(); };
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } if (ev.key === 'Escape') renderDrawer(); });
      inp.addEventListener('blur', commit); break;
    }
    case 'rm-tag': { const w = work(S.open); queueSave(w.id, { tags: w.tags.filter((_, i) => i !== +v) }); renderDrawer(); renderList(); break; }
    case 'read': if (window.TLReader) window.TLReader.open({ fileId: v }); break;
    case 'open-pdf': { const f = fileById(v); const r = D && await D.openPdf(f.path); if (!r || !r.ok) toast('파일을 열 수 없습니다. 이동되었거나 삭제되었을 수 있습니다.', true); break; }
    case 'show-pdf': { const f = fileById(v); if (D && D.showInFolder) { const r = await D.showInFolder(f.path); if (r && !r.ok) toast('폴더를 찾을 수 없습니다. 이동되었거나 드라이브가 연결되어 있지 않을 수 있습니다.', true); else if (r && r.folderOnly) toast('파일은 없어서 폴더만 보여 드립니다.'); } else { try { await navigator.clipboard.writeText(f.path); toast('이 환경에서는 폴더를 열 수 없어 경로를 복사했습니다.'); } catch {} } break; }
    case 'copy-path': { const f = fileById(v); try { await navigator.clipboard.writeText(dirOf(f.path).replace(/\//g, /^[A-Za-z]:/.test(f.path) ? '\\' : '/')); toast('폴더 경로를 복사했습니다.'); } catch { toast('복사하지 못했습니다.', true); } break; }
    case 'detach':
      try { setLib(await api(`/api/library/files/${encodeURIComponent(v)}/detach`, 'POST')); renderAll(); toast('별도 작품으로 분리했습니다.'); } catch (er) { toast(er.message, true); } break;
    case 'del-work': { const w = work(S.open);
      modal('서재에서 제거', `<p>“${esc(w.title)}”을(를) 서재에서 제거할까요?</p><p class="help">서재의 기록만 지워지고 PDF 파일은 그대로 남습니다. 폴더를 다시 스캔하면 새 작품으로 다시 등록됩니다.</p>`,
        [{ label: '취소' }, { label: '제거', cls: 'danger', fn: async () => { try { setLib(await api('/api/library/works/' + encodeURIComponent(w.id), 'DELETE')); S.open = null; renderAll(); } catch (er) { toast(er.message, true); } } }]);
      break; }
  }
});
document.addEventListener('input', (e) => {
  const f = e.target.dataset && e.target.dataset.f; if (!f || !S.open) return;
  const w = work(S.open); let val = e.target.value;
  if (f === 'currentPage' || f === 'totalPages') {
    val = Math.max(0, parseInt(val, 10) || 0);
    queueSave(w.id, { [f]: val });
    if (w.totalPages > 0 && w.currentPage > w.totalPages) { w.currentPage = w.totalPages; }
    const p = $('#pct'); if (p) p.textContent = w.totalPages > 0 ? pct(w) + '%' : '';
    if (w.totalPages > 0 && w.currentPage >= w.totalPages && w.status !== 'finished') { queueSave(w.id, { status: 'finished' }); renderDrawer(); }
    else if (f === 'currentPage' && val > 0 && w.status === 'unread') { queueSave(w.id, { status: 'reading' }); renderDrawer(); }
  } else { queueSave(w.id, { [f]: val }); if (f === 'kind') { w.kind = val; renderSide(); } }
  clearTimeout(window.__lt); window.__lt = setTimeout(renderList, 300);
});
document.addEventListener('keydown', (e) => {
  const typing = /input|textarea|select/i.test(document.activeElement && document.activeElement.tagName);
  if (e.key === '/' && !typing) { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'Escape' && !(window.TLReader && window.TLReader.isOpen())) { if ($('#modal')) closeModal(); else if (S.open && !typing) { S.open = null; renderAll(); } }
});

// ---------- 리더 연동 ----------
// 분할 화면의 한 칸: /?pane=파일ID 로 열리면 서재 화면 없이 읽기 화면만 보인다
const PANE = new URLSearchParams(location.search).get('pane');
if (PANE) document.body.classList.add('pane');
window.TL = {
  api, esc, D, work, filesOf, fileById, toast,
  applyRecord(out) {
    if (!out || !out.work) return;
    const i = S.lib.works.findIndex((w) => w.id === out.work.id); if (i >= 0) S.lib.works[i] = out.work; else { const t = (S.tmpWorks || []).findIndex((w) => w.id === out.work.id); if (t >= 0) S.tmpWorks[t] = out.work; }
    if (out.file) { const j = S.lib.files.findIndex((f) => f.id === out.file.id); if (j >= 0) S.lib.files[j] = out.file; }
    reindex();
    if (window.TLReader && window.TLReader.isOpen()) return;
    const ae = document.activeElement;
    if (ae && /input|textarea/i.test(ae.tagName) && $('#drawer').contains(ae)) renderList(); else renderAll();
  },
  openHighlights,
  works: () => S.lib.works,
  checkedWorks: () => [...S.checked],
  afterReader() { if (PANE) { try { parent.postMessage({ tlPane: 'closed' }, location.origin); } catch {} return; } renderAll(); },
};

// ---------- 시작 ----------
// ---------- 온라인 업데이트 (알림·진행 모두 사이드바 안에서) ----------
function updCard(html, cls) {
  let el = document.querySelector('.upd');
  if (!el) { el = document.createElement('div'); el.className = 'upd'; document.body.appendChild(el); }
  el.className = 'upd ' + (cls || ''); el.innerHTML = html; return el;
}
async function checkUpdate(force, quiet) {
  let c; try { c = await api('/api/update/check' + (force ? '?force=1' : '')); } catch { c = { available: false, error: '확인하지 못했습니다.' }; }
  if (S.updating) return c;
  document.querySelector('.upd')?.remove();
  if (c.available && c.latest) {
    const el = updCard(`<b>새 버전 ver${esc(c.latest.version)}</b><small>지금은 ver${esc((c.current || {}).version || '')}${c.latest.notes ? ' · ' + esc(c.latest.notes.split('\n')[0].slice(0, 60)) : ''}</small><div><button class="btn sm primary" data-upd="go">업데이트</button><button class="btn sm" data-upd="later">나중에</button></div>`);
    el.onclick = (e) => { const b = e.target.closest('[data-upd]'); if (!b) return; if (b.dataset.upd === 'later') el.remove(); else startUpdate(c); };
  }
  return c;
}
async function startUpdate(c) {
  S.updating = true; const ver = esc(c.latest.version);
  const show = (msg, pct) => updCard(`<b>ver${ver} 업데이트</b><small>${msg}</small>${pct != null ? `<div class="upd-bar"><i style="width:${Math.round(pct * 100)}%"></i></div>` : ''}`, 'busy');
  show('내려받는 중…', 0);
  try {
    let st = await api('/api/update/apply', 'POST', {});
    while (st.state === 'downloading') { await new Promise((r) => setTimeout(r, 600)); st = await api('/api/update/status'); show(`내려받는 중… ${Math.round((st.progress || 0) * 100)}%`, st.progress || 0); }
    if (st.state === 'ready') { show(c.canRestart ? '잠시 후 앱이 다시 시작됩니다.' : '내려받았습니다. 앱을 끄고 다시 실행해 주세요.', 1); return; }
    S.updating = false;
    const el = updCard(`<b>업데이트하지 못했습니다</b><small>${esc(st.error || '잠시 후 다시 시도해 주세요.')}</small><div><button class="btn sm primary" data-upd="go">다시 시도</button><button class="btn sm" data-upd="later">닫기</button></div>`, 'err');
    el.onclick = (e) => { const b = e.target.closest('[data-upd]'); if (!b) return; if (b.dataset.upd === 'later') el.remove(); else startUpdate(c); };
  } catch { show('앱이 다시 시작되는 중입니다…', 1); }   // 앱이 닫히면서 연결이 끊긴 경우
}
document.addEventListener('click', async (e) => {
  const bi = e.target.closest('#bk-import'); if (bi) { const f = document.getElementById('bk-file'); if (f) f.click(); return; }
  const b = e.target.closest('#upd-check'); if (!b) return; b.disabled = true; const msg = document.getElementById('upd-msg'); if (msg) msg.textContent = '확인하는 중…';
  const c = await checkUpdate(true); b.disabled = false;
  if (msg) msg.textContent = c.error ? c.error : c.available ? `새 버전 ver${c.latest.version}이 있습니다. 왼쪽 아래에서 업데이트하세요.` : '최신 버전입니다.';
});
// ---------- 둘러보기: 말풍선이 처음 쓸 때 해야 할 일을 하나씩 짚어 준다 ----------
let TOUR = null;   // { i, t0, timer }
const tourDone = () => { try { return localStorage.getItem('tl.tour') === 'done'; } catch (e) { return false; } };
const tourMark = () => { try { localStorage.setItem('tl.tour', 'done'); } catch (e) {} };
function tourSteps() {
  const top = isTopNav();
  return [
    { text: '책이 있는 폴더를 연결하세요.', auto: true,
      target: () => (top ? $('.tn-panel [data-act=add-folder]') : $('.side-foot [data-act=add-folder]')),
      prep: () => { if (top) { if (S.tn !== 'conn') { S.tn = 'conn'; renderSide(); } } else if (S.sideOff) setSide(false); },
      done: () => S.lib.folders.length > 0, skipIf: () => S.lib.folders.length > 0, after: () => { if (S.tn) { S.tn = ''; renderSide(); } } },
    { text: '제목, 저자, 본문으로 책을 찾습니다.', target: () => $('#q') },
    { text: '분류와 성경 책별로 모아 봅니다.', target: () => (top ? $('.tn-strip') : $('#side')), prep: () => { if (!top && S.sideOff) setSide(false); } },
    { text: '책을 누르면 상세가 열리고, 읽기 버튼으로 읽습니다.', target: () => $('.card, .ltable tbody tr'), wait: 8000, prep: () => { if (isHome()) { S.nav = 'all'; S.category = ''; S.bible = ''; S.kind = ''; S.limit = 120; renderList(); renderSide(); } } },
    { text: '읽은 책은 여기에 모이고, 빼기도 됩니다.', target: () => (top ? $('.tn-b[data-v=state]') : $('#side [data-act=nav][data-v=reading]')) },
    { text: top ? '연결 관리에서 PC와 맥북의 읽던 쪽을 맞춥니다.' : '설정 아래쪽에서 PC와 맥북의 읽던 쪽을 맞춥니다.', target: () => (top ? $('.tn-conn') : $('.side-foot [data-act=settings]')), last: true },
  ];
}
function tourEl() { let el = $('#tour'); if (!el) { el = document.createElement('div'); el.id = 'tour'; el.className = 'tour'; document.body.appendChild(el); } return el; }
function tourEnd() { if (TOUR) clearInterval(TOUR.timer); TOUR = null; const el = $('#tour'); if (el) el.remove(); tourMark(); if (S.tn) { S.tn = ''; renderSide(); } }
function tourOffer() {
  if (tourDone() || TOUR || S.lib.folders.length || S.lib.works.length) return;
  const el = tourEl();
  el.innerHTML = '<div class="tour-dim"></div><div class="tour-bubble center"><div class="tb-t">처음이신가요?<br>하나씩 짚어 드릴게요.</div><div class="tb-f"><button data-tour="skip">건너뛰기</button><button class="primary" data-tour="start">시작</button></div></div>';
}
function tourStart() { const o = $('#tour'); if (o) o.remove(); TOUR = { i: -1, t0: 0, timer: setInterval(tourTick, 300) }; tourNext(); }
function tourNext() {
  const steps = tourSteps();
  let i = TOUR.i;
  const prev = steps[i]; if (prev && prev.after) prev.after();
  do { i++; } while (i < steps.length && steps[i].skipIf && steps[i].skipIf());
  if (i >= steps.length) { tourEnd(); return; }
  TOUR.i = i; TOUR.t0 = Date.now(); const st = steps[i]; if (st.prep) st.prep();
  tourTick();
}
function tourTick() {
  if (!TOUR) return;
  const steps = tourSteps(); const st = steps[TOUR.i]; if (!st) { tourEnd(); return; }
  const el = tourEl();
  if (window.TLReader && window.TLReader.isOpen()) { el.style.display = 'none'; return; }
  if (st.done && st.done()) { tourNext(); return; }
  if (st.prep && st.auto) st.prep();
  const t = st.target();
  if (!t || !t.getClientRects().length) {
    if (st.wait && Date.now() - TOUR.t0 < st.wait) { el.style.display = 'none'; return; }
    if (!st.auto) { tourNext(); return; }
    el.style.display = 'none'; return;
  }
  el.style.display = '';
  const r = t.getBoundingClientRect(); const pad = 6;
  const bw = 290; const below = r.bottom + 16 + 120 < innerHeight;
  const left = Math.max(12, Math.min(innerWidth - bw - 12, r.left + r.width / 2 - bw / 2));
  const top = below ? r.bottom + 16 : Math.max(12, r.top - 16 - 120);
  el.innerHTML = `<div class="tour-ring" style="left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px"></div>
    <div class="tour-bubble" style="left:${left}px;top:${top}px;width:${bw}px"><div class="tb-t">${esc(typeof st.text === 'function' ? st.text() : st.text)}</div>
    <div class="tb-f"><span>${TOUR.i + 1} / ${steps.length}</span><button data-tour="skip">건너뛰기</button>${st.auto ? '' : `<button class="primary" data-tour="next">${st.last ? '끝' : '다음'}</button>`}</div></div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-tour]'); if (b) {
    const a = b.dataset.tour; if (a === 'skip') tourEnd(); else if (a === 'start') tourStart(); else if (a === 'next') tourNext();
    return;
  }
  if (e.target.closest && e.target.closest('#tour-again')) { closeModal(); try { localStorage.removeItem('tl.tour'); } catch (x) {} setSide(false); tourStart(); }
}, true);

(async function init() {
  renderShell();
  try {
    const [lib, ref, st] = await Promise.all([api('/api/library'), api('/api/catalog/reference'), api('/api/settings').catch(() => ({}))]);
    S.ref = ref; S.settings = st; setLib(lib);
    { const v = document.querySelector('.brand .ver'); if (v) v.textContent = 'ver' + (st.version || ''); }
  } catch (e) { $('#content').innerHTML = `<div class="empty"><div class="big">서재를 불러오지 못했습니다</div><p>${esc(e.message)}</p></div>`; return; }
  if (PANE) { const pg = Number(new URLSearchParams(location.search).get('page')) || 0; if (window.TLReader) window.TLReader.open({ fileId: PANE, page: pg || undefined }); return; }
  renderAll(); tourOffer();
  refreshAll(); // 앱을 켤 때 연결된 폴더의 변경 사항을 조용히 반영
  setTimeout(loadSearchStatus, 1500);
  setTimeout(() => checkUpdate(false, true), 4000);
  syncFill().then(() => { if (fillJob.running && !fillPoll) fillPoll = setInterval(() => syncFill(), 2500); });
})();


// ---------- 검색창 드롭다운: 홈에서는 글자를 칠 때 아래에 추천만 뜨고, Enter나 ‘전체 검색 결과’를 눌러야 목록으로 넘어간다 ----------
const RQ_KEY = 'tl.recentQ';
const recentQ = () => { try { const a = JSON.parse(localStorage.getItem(RQ_KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 8) : []; } catch { return []; } };
const saveRecentQ = (a) => { try { localStorage.setItem(RQ_KEY, JSON.stringify(a.slice(0, 8))); } catch {} };
function pushRecentQ(v) { v = String(v || '').trim(); if (!v) return; saveRecentQ([v, ...recentQ().filter((x) => x !== v)]); }
let sugT = 0;
function hideSug() { const b = $('#sug'); if (b) b.remove(); clearTimeout(sugT); }
function sugInput(v) {
  if (isHome()) { S.qd = v; } else { S.q = v; S.qd = ''; S.limit = 120; renderList(); }
  clearTimeout(sugT); sugT = setTimeout(() => drawSug(v), 100);
}
function commitQuery(v) {
  v = String(v || ''); S.q = v; S.qd = ''; S.limit = 120; if (v.trim()) pushRecentQ(v);
  const q = $('#q'); if (q) q.value = v; hideSug(); renderList(); renderSide();
}
function drawSug(v) {
  if (S.mode === 'text') { hideSug(); return; }
  const host = $('.search'); if (!host) return;
  let box = $('#sug'); if (!box) { box = document.createElement('div'); box.id = 'sug'; box.className = 'sug'; host.appendChild(box); box.addEventListener('mousedown', (e) => e.preventDefault()); }
  const toks = String(v || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) {
    const r = recentQ(); if (!r.length) { hideSug(); return; }
    box.innerHTML = `<div class="sg-h"><span>최근 검색어</span><button type="button" data-sg="clear">모두 지우기</button></div>${r.map((x) => `<button type="button" class="sg-i" data-sg="q" data-v="${esc(x)}">${esc(x)}</button>`).join('')}`;
  } else {
    const has = (t) => toks.every((k) => String(t || '').toLowerCase().includes(k));
    const works = S.lib.works; const tit = []; const au = new Map();
    for (const w of works) {
      if (tit.length < 4 && has(w.title)) tit.push(w);
      if (w.author) for (const a of String(w.author).split(/\s*[,/·]\s*/)) { if (a && has(a)) au.set(a, (au.get(a) || 0) + 1); }
    }
    const aus = [...au.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const sv = S.q; S.q = v; const n = visibleWorks().length; S.q = sv;
    box.innerHTML = (tit.length ? `<div class="sg-h"><span>제목</span></div>${tit.map((w) => `<button type="button" class="sg-i" data-act="open" data-v="${esc(w.id)}"><b>${esc(w.title)}</b>${w.author ? `<small>${esc(w.author)}</small>` : ''}</button>`).join('')}` : '')
      + (aus.length ? `<div class="sg-h"><span>저자</span></div>${aus.map(([a, c]) => `<button type="button" class="sg-i" data-sg="q" data-v="${esc(a)}"><b>${esc(a)}</b><small>${num(c)}권</small></button>`).join('')}` : '')
      + `<div class="sg-f"><button type="button" data-sg="q" data-v="${esc(v.trim())}">${n ? `전체 검색 결과 보기 (${num(n)}건)` : '찾는 결과가 없습니다 — 그래도 목록에서 보기'}</button></div>`;
  }
}
document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('#sug [data-sg]');
  if (!t) { if (e.target.closest && e.target.closest('#sug')) setTimeout(hideSug, 0); return; }
  if (t.dataset.sg === 'clear') { saveRecentQ([]); hideSug(); return; }
  commitQuery(t.dataset.v);
});

// ---------- 독서 기록: 읽은 시간 재기(열려 있고, 창이 보이고, 90초 안에 조작이 있을 때만) ----------
(function readTracker() {
  let last = Date.now(), openedId = '', pend = 0;
  const bump = () => { last = Date.now(); };
  ['mousemove', 'keydown', 'scroll', 'wheel', 'pointerdown', 'touchstart'].forEach((ev) => window.addEventListener(ev, bump, { passive: true, capture: true }));
  const cur = () => { try {
    const m = window.TLMd && window.TLMd.isOpen() && window.TLMd.__state(); if (m && m.file) return m.file.id;
    const e = window.TLEpub && window.TLEpub.isOpen() && window.TLEpub.__state(); if (e && e.file) return e.file.id;
    const r = window.TLReader && window.TLReader.__state && window.TLReader.__state(); if (r && r.file) return r.file.id;
  } catch (er) {} return ''; };
  const send = (id, secs, ka) => { if (id && secs > 0) api('/api/readlog/tick', 'POST', { fileId: id, secs }, ka).catch(() => {}); };
  setInterval(() => {
    const id = cur();
    if (id !== openedId) { send(openedId, pend); pend = 0; openedId = id; if (id) api('/api/readlog/open', 'POST', { fileId: id }).catch(() => {}); return; }
    if (!id || document.visibilityState !== 'visible' || !document.hasFocus() || Date.now() - last > 90000) return;
    pend += 3; if (pend >= 15) { send(id, pend); pend = 0; }
  }, 3000);
  window.addEventListener('beforeunload', () => { send(openedId, pend, true); pend = 0; });
})();

// ---------- 독서 기록 화면: 달력, 통계, 1년 활동 ----------
const isLog = () => S.nav === 'log' && !S.q.trim() && !S.kind && !S.category && !S.bible;
const LG = { data: null, month: null, sel: '' };
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtSecs = (n) => { n = Math.round(n || 0); if (n < 60) return `${n}초`; if (n < 3600) return `${Math.round(n / 60)}분`; const h = Math.floor(n / 3600), m = Math.round((n % 3600) / 60); return m ? `${h}시간 ${m}분` : `${h}시간`; };
async function renderLog() {
  const box = $('#content'); if (!LG.month) { const t = new Date(); LG.month = new Date(t.getFullYear(), t.getMonth(), 1); LG.sel = ymd(t); }
  if (!LG.data) { box.innerHTML = '<div class="home"><p class="hm-hint">독서 기록을 불러오는 중…</p></div>'; try { LG.data = (await api('/api/readlog')).days || {}; } catch (e) { box.innerHTML = `<div class="home"><p class="hm-hint">${esc(e.message)}</p></div>`; return; } if (!isLog()) return; }
  drawLog();
}
function drawLog() {
  const box = $('#content'); if (!box || !isLog()) return;
  const D = LG.data || {}; const today = new Date(); const ty = today.getFullYear(); const tstr = ymd(today);
  const days = Object.keys(D).sort();
  // 통계(올해)
  const yd = days.filter((d) => d.startsWith(ty + '-'));
  const ySecs = yd.reduce((a, d) => a + D[d].reduce((x, it) => x + it.secs, 0), 0);
  const yWorks = new Set(yd.flatMap((d) => D[d].map((it) => it.workId || it.fileId))).size;
  let streak = 0; { const c = new Date(today); if (!D[ymd(c)]) c.setDate(c.getDate() - 1); while (D[ymd(c)]) { streak++; c.setDate(c.getDate() - 1); } }
  const stat = (k, v, sub) => `<div class="lg-st"><small>${k}</small><b>${v}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
  // 달력
  const y = LG.month.getFullYear(), m = LG.month.getMonth(); const first = new Date(y, m, 1); const nDays = new Date(y, m + 1, 0).getDate();
  const cover = (it, cls) => { const tone = TONES[hash(it.workId || it.fileId) % TONES.length]; const img = it.coverUrl && /^(https?:|\/api\/epub\/)/i.test(it.coverUrl); return `<i class="${cls} t-${tone}" ${img ? `style="background-image:url('${esc(it.coverUrl)}');background-size:cover"` : ''} title="${esc(it.title)}"></i>`; };
  let cells = ''; for (let i = 0; i < first.getDay(); i++) cells += '<div class="lg-c off"></div>';
  for (let d = 1; d <= nDays; d++) {
    const key = ymd(new Date(y, m, d)); const it = D[key] || []; const secs = it.reduce((a, x) => a + x.secs, 0);
    cells += `<button type="button" class="lg-c${key === tstr ? ' today' : ''}${key === LG.sel ? ' sel' : ''}${it.length ? ' has' : ''}" data-act="log-day" data-v="${key}"><span class="lg-d">${d}</span>${it.length ? `<span class="lg-cv">${it.slice(0, 3).map((x) => cover(x, 'lg-mc')).join('')}${it.length > 3 ? `<u>+${it.length - 3}</u>` : ''}</span>${secs ? `<span class="lg-t">${fmtSecs(secs)}</span>` : ''}` : ''}</button>`;
  }
  // 선택한 날
  const sel = D[LG.sel] || []; const sd = new Date(LG.sel + 'T00:00:00'); const selSecs = sel.reduce((a, x) => a + x.secs, 0);
  const detail = `<div class="lg-det"><h4>${sd.getMonth() + 1}월 ${sd.getDate()}일 <small>${sel.length ? `${sel.length}권${selSecs ? ' · ' + fmtSecs(selSecs) : ''}` : ''}</small></h4>${sel.length ? sel.map((it) => `<div class="lg-it" ${it.exists && it.workId ? `data-act="open" data-v="${esc(it.workId)}"` : ''}>${cover(it, 'lg-ic')}<div><b>${esc(it.title)}</b>${it.author ? `<small>${esc(it.author)}</small>` : ''}</div><span>${it.secs ? fmtSecs(it.secs) : '시간 미기록'}</span></div>`).join('') : '<p class="hm-hint" style="margin:6px 0 0">이 날은 읽은 기록이 없습니다.</p>'}</div>`;
  // 1년 활동(최근 53주)
  const end = new Date(today);
  const gstart = new Date(end); gstart.setDate(gstart.getDate() - end.getDay() - 52 * 7);
  let cols = ''; let lastM = -1; const mlab = [];
  for (let w = 0; w < 53; w++) {
    let col = '';
    for (let dow = 0; dow < 7; dow++) {
      const dt = new Date(gstart); dt.setDate(gstart.getDate() + w * 7 + dow);
      if (dt > end) { col += '<i class="lg-g fut"></i>'; continue; }
      const key = ymd(dt); const it = D[key]; const secs = it ? it.reduce((a, x) => a + x.secs, 0) : 0;
      const lv = !it ? 0 : secs >= 1800 ? 3 : secs > 0 ? 2 : 1;
      col += `<i class="lg-g l${lv}" title="${key}${it ? ' · ' + it.length + '권' + (secs ? ' · ' + fmtSecs(secs) : '') : ''}"></i>`;
      if (dow === 0 && dt.getMonth() !== lastM && dt.getDate() <= 7) { lastM = dt.getMonth(); mlab.push([w, dt.getMonth() + 1]); }
    }
    cols += `<div class="lg-gc">${col}</div>`;
  }
  const yearDays = Object.keys(D).filter((d) => d >= ymd(gstart)).length;
  box.innerHTML = `<div class="lg">
    <div class="lg-sts">${stat(`${ty}년 읽은 날`, `${num(yd.length)}<small>일</small>`)}${stat('독서 시간', ySecs ? fmtSecs(ySecs) : '—', ySecs ? '' : '시간은 지금부터 쌓입니다')}${stat('열어 본 책', `${num(yWorks)}<small>권</small>`)}${stat('연속 읽은 날', `${num(streak)}<small>일</small>`)}</div>
    <div class="lg-cal"><div class="lg-ch"><b>${y}년 ${m + 1}월</b><span><button class="btn sm" data-act="log-month" data-v="-1">‹</button> <button class="btn sm" data-act="log-month" data-v="0">오늘</button> <button class="btn sm" data-act="log-month" data-v="1">›</button></span></div>
      <div class="lg-w">${['일', '월', '화', '수', '목', '금', '토'].map((x) => `<span>${x}</span>`).join('')}</div><div class="lg-grid">${cells}</div></div>
    ${detail}
    <div class="lg-yr"><div class="lg-ch"><b>최근 1년 활동</b><small>${num(yearDays)}일</small></div>
      <div class="lg-ml">${mlab.map(([w, mm]) => `<span style="left:${w * 15}px">${mm}월</span>`).join('')}</div><div class="lg-gr">${cols}</div>
      <div class="lg-lg"><span><i class="lg-g l0"></i>활동 없음</span><span><i class="lg-g l1"></i>시간 미기록</span><span><i class="lg-g l2"></i>30분 미만</span><span><i class="lg-g l3"></i>30분 이상</span></div></div>
    <p class="hm-hint">읽은 시간은 책을 열어 두고 화면을 실제로 쓰는 동안만 잽니다. 이 기능을 넣기 전에 읽은 책은 마지막으로 연 날만 ‘시간 미기록’으로 표시됩니다.</p></div>`;
}

// ---------- 첫 화면(홈)과 파일 끌어다 놓기 ----------
const EXT_OK = /\.(?:pdf|epub|md|markdown)$/i;
const isHome = () => S.nav === 'home' && !S.q.trim() && !S.kind && !S.category && !S.bible;
function renderHome() {
  const all = [...S.lib.works, ...(S.tmpWorks || [])].filter((w) => w.lastReadAt).sort((a, b) => String(b.lastReadAt).localeCompare(String(a.lastReadAt))).slice(0, 10);
  const kindLab = { pdf: 'PDF', epub: 'EPUB', md: 'MD' };
  const recentFile = (w) => { const fs_ = filesOf(w).filter((f) => !f.missing); if (!fs_.length) return null; const rf = fs_.filter((f) => f.lastReadAt).sort((a, b) => String(b.lastReadAt).localeCompare(String(a.lastReadAt)))[0]; return rf || fs_[0]; };
  const progOf = (f) => { // {pct, label} 읽던 위치. 알 수 없으면 null
    if (!f || !(f.lastPage > 0)) return null;
    if (f.kind === 'pdf') return { pct: f.pages ? Math.min(100, Math.round((f.lastPage / f.pages) * 100)) : 0, label: `p.${f.lastPage}${f.pages ? ' / ' + f.pages : ''}` };
    if (f.kind === 'epub' && f.pages) { const p = Math.min(100, Math.round((f.lastPage / f.pages) * 100)); return { pct: p, label: `${p}%` }; }
    return null;
  };
  const big = (w) => {
    const rt = recentFile(w); if (!rt) return '';
    const tone = TONES[hash(w.id) % TONES.length]; const img = w.coverUrl && /^(https?:|\/api\/epub\/)/i.test(w.coverUrl); const pr = progOf(rt);
    return `<div class="hm-now" data-act="read-recent" data-v="${esc(rt.id)}"${w.temp ? ` data-tw="${esc(w.id)}"` : ''} role="button" tabindex="0">
      <div class="cover t-${tone} ${img ? 'img' : ''}" ${img ? `style="background-image:url('${esc(w.coverUrl)}')"` : ''}><span>${esc(w.title)}</span><i>${kindLab[rt.kind] || 'PDF'}</i></div>
      <div class="hm-nb"><b>${esc(w.title)}</b>${w.author ? `<small>${esc(w.author)}</small>` : ''}${w.temp ? '<span class="hm-tmp in">임시</span>' : ''}
        ${pr ? `<div class="hm-pr"><i style="width:${pr.pct}%"></i></div><div class="hm-pm"><span>${esc(pr.label)}</span><span>${pr.pct}%</span></div>` : `<div class="hm-pm"><span>${esc(kindLab[rt.kind] || 'PDF')} · 읽은 위치 기록 없음</span></div>`}
        <div class="hm-pf"><span>${esc(ago(w.lastReadAt))}</span><span class="btn sm primary">이어 읽기</span></div></div></div>`;
  };
  const card = (w) => {
    const rt = recentFile(w); if (!rt) return '';
    const sub = [kindLab[rt.kind] || 'PDF', rt.lastPage > 0 && rt.kind === 'pdf' ? `p.${rt.lastPage}${rt.pages ? ' / ' + rt.pages : ''}` : '', ago(w.lastReadAt)].filter(Boolean).join(' · ');
    return `<button class="hm-card" data-act="read-recent" data-v="${esc(rt.id)}"${w.temp ? ` data-tw="${esc(w.id)}"` : ''}><b>${esc(w.title)}</b><small>${esc(sub)}</small>${w.temp ? '<span class="hm-tmp">임시</span>' : ''}</button>`;
  };
  const nowL = all.slice(0, 2), restL = all.slice(2);
  $('#content').innerHTML = `<div class="home">
    <div class="hm-drop" id="hm-drop"><div class="hm-ic">⇩</div><b>PDF · MD · EPUB 파일을 여기에 끌어다 놓으세요</b>
      <p>서재에 있는 파일이면 서재의 것으로, 없으면 임시로 열어 읽습니다. 화면 어디에 놓아도 됩니다.</p>
      <button class="btn" data-act="pick-file">파일 고르기…</button><input type="file" id="home-pick" multiple accept=".pdf,.epub,.md,.markdown" hidden /></div>
    <p class="hm-hint">위 검색창에서 제목·저자·파일명을 찾거나, 위 ‘본문’ 탭으로 책 속 내용을 찾을 수 있습니다.</p>
    ${nowL.length ? `<h3 class="hm-h">이어 읽기</h3><div class="hm-nows">${nowL.map(big).join('')}</div>` : ''}
    ${restL.length ? `<h3 class="hm-h">최근에 연 문서</h3><div class="hm-recent">${restL.map(card).join('')}</div>` : ''}
    <div id="hm-quote"></div>
    <div class="hm-all">${S.lib.works.length ? `<button class="btn" data-act="nav" data-v="all">서재 전체 보기 (${num(S.lib.works.length)}권)</button>` : `<p class="hm-hint">서재가 비어 있습니다. 책이 들어 있는 폴더를 연결하면 PDF·EPUB·MD를 모두 찾아 올려 줍니다.</p>${D ? '<button class="btn primary" data-act="add-folder">＋ 폴더 연결</button>' : ''}`}</div></div>`;
  const pick = $('#home-pick'); if (pick) pick.addEventListener('change', (e) => { const fl = [...e.target.files]; e.target.value = ''; openDropped(fl); });
  loadQuote();
}
let adhocTimer = null;
function hideAdhocBar() { const b = $('#adhoc-bar'); if (b) b.remove(); clearInterval(adhocTimer); adhocTimer = null; }
// ---------- 다시 만나는 문장 (홈): 내가 친 형광펜 중 하나를 하루 한 번 바뀌게 보여 준다 ----------
const Q = { items: null, k: 0 };
async function loadQuote() {
  const box = $('#hm-quote'); if (!box) return;
  try { const j = await api('/api/hl'); Q.items = (j.items || []).filter((x) => x.exists && String(x.text || '').trim().length >= 12); } catch { Q.items = []; }
  drawQuote();
}
function drawQuote() {
  const box = $('#hm-quote'); if (!box) return;
  const L = Q.items || [];
  if (!L.length) { box.innerHTML = ''; return; }
  const d = new Date(); const day = d.getFullYear() * 400 + d.getMonth() * 31 + d.getDate();
  const it = L[(hash(String(day)) + Q.k) % L.length];
  const text = String(it.text).trim(); const long = text.length > 280;
  box.innerHTML = `<h3 class="hm-h">다시 만나는 문장</h3>
    <figure class="hm-quote c-${esc(it.color || 'yellow')}"><blockquote${long ? ' class="long"' : ''}>${esc(long ? text.slice(0, 280).replace(/\\s+\\S*$/, '') + ' …' : text)}</blockquote>
      <figcaption><span><b>${esc(it.title || it.fileName || '')}</b>${it.author ? ' · ' + esc(it.author) : ''}${it.page ? ' · ' + (it.page) + '쪽' : ''}</span>
        <span class="hm-qb"><button class="btn sm" data-act="quote-next">다른 문장</button><button class="btn sm primary" data-act="quote-open" data-v="${esc(it.fileId)}" data-p="${esc(it.page || 1)}">이 자리에서 열기</button></span></figcaption>
      ${it.note ? `<p class="hm-qn">${esc(it.note)}</p>` : ''}</figure>`;
}

function showAdhocBar(w) {
  hideAdhocBar();
  const b = document.createElement('div'); b.id = 'adhoc-bar'; b.className = 'adhoc-bar';
  b.innerHTML = `<span>임시로 열림 — ${esc(w.title)}</span><button class="btn sm primary" data-ad="keep">서재에 추가</button><button class="icon-btn" data-ad="x" aria-label="닫기">✕</button>`;
  document.body.appendChild(b);
  b.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-ad]'); if (!t) return;
    if (t.dataset.ad === 'x') { hideAdhocBar(); return; }
    try { setLib(await api('/api/library/adhoc/keep', 'POST', { workId: w.id })); toast('서재에 추가했습니다. 파일은 원래 위치에 그대로 있습니다.'); renderSide(); } catch (er) { toast(er.message, true); }
    hideAdhocBar();
  });
  adhocTimer = setInterval(() => { if (!(window.TLReader && window.TLReader.isOpen())) hideAdhocBar(); }, 1000);
}
async function openDropped(files) {
  if (!D || !D.pathOf) { toast('파일 끌어다 놓기는 데스크톱 앱에서만 쓸 수 있습니다.', true); return; }
  const paths = [...files].map((f) => D.pathOf(f)).filter(Boolean);
  const ok = paths.filter((p) => EXT_OK.test(p));
  if (!ok.length) { toast('PDF·EPUB·MD 파일만 열 수 있습니다.', true); return; }
  let first = null;
  for (const p of ok) {
    try { const r = await api('/api/library/adhoc', 'POST', { path: p }); setLib(r.library); if (!first) first = r; }
    catch (e) { toast(e.message, true); }
  }
  if (!first) return;
  renderList(); renderSide();
  const w = work(first.workId); if (w && w.temp) showAdhocBar(w); else hideAdhocBar();
  if (window.TLReader) await window.TLReader.open({ fileId: first.fileId });
  if (ok.length > 1) toast(`${ok.length}개 중 첫 파일을 열었습니다. 나머지는 홈의 ‘이어 읽기’에서 열 수 있습니다.`);
}
(function dropInit() {
  let depth = 0; const ov = document.createElement('div'); ov.id = 'drop-ov'; ov.className = 'drop-ov'; ov.hidden = true; ov.innerHTML = '<div><b>놓으면 열립니다</b><small>PDF · MD · EPUB</small></div>';
  document.body.appendChild(ov);
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; ov.hidden = false; });
  window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) ov.hidden = true; });
  window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; ov.hidden = true; if (e.dataTransfer.files.length) openDropped(e.dataTransfer.files); });
})();

// ---------- 백업에서 되돌리기 ----------
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'k-nav') { try { localStorage.setItem('tl.nav', e.target.value === 'top' ? 'top' : 'side'); } catch (x) {} S.tn = ''; applyNav(); renderSide(); }
});
document.addEventListener('change', async (e) => {
  const f = e.target; if (!f || f.id !== 'bk-file' || !f.files || !f.files[0]) return;
  const file = f.files[0]; let obj;
  try { obj = JSON.parse(await file.text()); } catch { toast('백업 파일을 읽지 못했습니다. 올바른 파일인지 확인해 주세요.', true); return; }
  const n = obj && obj.library && Array.isArray(obj.library.works) ? obj.library.works.length : -1;
  if (!obj || obj.app !== 'theologia-library' || n < 0) { toast('이 앱에서 만든 백업 파일이 아닙니다.', true); return; }
  modal('백업에서 되돌리기', `<p>“${esc(file.name)}”의 서재 기록(작품 ${num(n)}권)으로 되돌릴까요?</p><p class="help">지금의 기록은 데이터 폴더에 <b>library.before-restore.json</b>으로 한 번 남겨 둡니다. 책 파일은 건드리지 않습니다.</p>`,
    [{ label: '취소' }, { label: '되돌리기', cls: 'primary', fn: async () => {
      busy('되돌리는 중…');
      try { const r = await api('/api/backup/import', 'POST', obj); setLib(r.library); S.checked.clear(); S.open = null; renderAll(); renderSide(); toast(`백업에서 되돌렸습니다. 작품 ${num(r.library.works.length)}권.`); }
      catch (err) { toast(err.message, true); } finally { busy(''); }
    } }]);
});
// 임시 기록 우클릭 → 화면에서 제거 (7일 넘게 안 연 임시 기록은 서버가 알아서 정리한다)
(function tmpMenu() {
  const close = () => { const m = $('#tmp-menu'); if (m) m.remove(); };
  document.addEventListener('click', close); window.addEventListener('blur', close); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.addEventListener('contextmenu', (e) => {
    const c = e.target.closest && e.target.closest('.hm-card[data-tw], .hm-now[data-tw]'); if (!c) return;
    e.preventDefault(); close();
    const m = document.createElement('div'); m.id = 'tmp-menu'; m.className = 'tmp-menu';
    m.innerHTML = '<button type="button">화면에서 제거</button>';
    m.style.left = Math.min(e.clientX, innerWidth - 150) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 50) + 'px';
    document.body.appendChild(m);
    m.firstChild.addEventListener('click', async (ev) => {
      ev.stopPropagation(); close();
      const workId = c.dataset.tw;
      const call = (withHighlights) => fetch('/api/library/adhoc/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workId, withHighlights }) }).then(async (r) => ({ r, j: await r.json().catch(() => ({})) }));
      try {
        let { r, j } = await call(false);
        if (r.status === 409) {
          if (!window.confirm(`이 파일에 형광펜이 ${j.highlights}개 있습니다. 제거하면 형광펜도 함께 지워집니다. (원본 파일은 그대로입니다.) 제거할까요?`)) return;
          ({ r, j } = await call(true));
        }
        if (!r.ok) throw new Error(j.error || '제거하지 못했습니다.');
        hideAdhocBar(); setLib(j); renderAll(); renderSide(); toast('화면에서 제거했습니다. 원본 파일은 그대로입니다.');
      } catch (er) { toast(er.message, true); }
    });
  });
})();
})();
