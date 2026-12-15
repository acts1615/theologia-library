'use strict';
// 서재 저장소: data/library.json 에 폴더·작품·파일을 저장합니다 (MySQL 대체).
const fs = require('fs');
const path = require('path');
const CLS = require('./classify.js');
const L = require('./logic');

const VERSION = 2;
const STATUSES = ['unread', 'reading', 'finished'];
const key = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const isUnder = (file, folder) => key(file).startsWith(key(folder) + '/');

function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'library.json');
  let state = { version: VERSION, nextId: 1, folders: [], works: [], files: [] };

  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.version === VERSION) state = raw;
    else { try { fs.copyFileSync(file, path.join(dataDir, 'library.v1.json')); } catch {} }
  } catch {}

  let dirty = false, timer = null, backedUp = false, lastCost = 0;
  function flush() {
    if (!dirty) return;
    const t0 = Date.now();
    try {
      if (!backedUp && fs.existsSync(file)) { try { fs.copyFileSync(file, path.join(dataDir, 'library.bak.json')); } catch {} backedUp = true; }
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
      dirty = false;
    } catch (e) { console.error('library save failed:', e); }
    lastCost = Date.now() - t0;
  }
  // 서재가 크면 저장 한 번이 0.1초 넘게 앱을 멈추므로, 저장에 걸린 시간의 열다섯 배(최대 5초)만큼 모아서 저장한다
  function touch() { dirty = true; clearTimeout(timer); timer = setTimeout(flush, Math.min(5000, Math.max(250, lastCost * 15))); }
  const nid = (p) => `${p}${state.nextId++}`;
  const workById = (id) => state.works.find((w) => w.id === id);
  const filesOf = (wid) => state.files.filter((f) => f.workId === wid);

  function newWork(title, firstFile, extra = {}) {
    const w = {
      id: nid('w'), title, titleKey: L.normalized(title), author: '', publisher: '', year: '', isbn: '',
      category: '', categories: [], bibleBooks: [], tags: [], status: 'unread', currentPage: 0, totalPages: 0,
      note: '', coverUrl: '', storeUrl: '', source: '', review: false, inList: false, createdAt: new Date().toISOString(), ...extra,
    };
    state.works.push(w);
    return w;
  }

  // 이름이 다른 파일이 한 작품에 섞여 있으면 파일마다 따로 작품으로 가른다 (같은 이름의 복사본끼리만 묶어 둔다). 작품마다 한 번만 한다.
  const stem = (n) => String(n).normalize('NFC').replace(/\.(?:pdf|epub|md|markdown)$/i, '');
  const nameKey = (n) => L.normalized(stem(L.canonName(n)));
  function splitVolumes() {
    let made = 0;
    for (const w of state.works.slice()) {
      if (w.volSplit) continue;
      const fs = state.files.filter((f) => f.workId === w.id); if (fs.length < 2) continue;
      w.volSplit = true;
      const by = new Map(); for (const f of fs) { const k = nameKey(f.name); if (!by.has(k)) by.set(k, []); by.get(k).push(f); }
      if (by.size < 2) continue;
      const keys = [...by.keys()]; const keep = keys.includes(w.titleKey) ? w.titleKey : keys[0];
      const edited = !fs.some((f) => w.title === L.displayTitle(f.name));
      for (const k of keys) {
        const list = by.get(k); if (k === keep) continue;
        const nw = newWork(stem(list[0].name), list[0], { author: w.author, category: w.category, categories: (w.categories || []).slice(), bibleBooks: (w.bibleBooks || []).slice(), tags: (w.tags || []).slice(), volSplit: true });
        nw.titleKey = k; for (const f of list) f.workId = nw.id; recompute(nw); made++;
      }
      if (!edited) w.title = stem(by.get(keep)[0].name);
      w.titleKey = keep; w.review = false; recompute(w);
    }
    if (made) touch();
    return made;
  }
  // 파일 이름만 바뀐 경우를 알아본다: 크기·수정 시각이 같은 '없어진 파일' 하나와 '새 파일' 하나를 같은 파일로 보고,
  // 기록(읽은 쪽·형광펜·메모·서점 정보)이 붙은 옛 작품을 그대로 두고 새 이름·경로만 옮긴다. 제목이 파일 이름 그대로였다면 제목도 새 이름으로 바꾼다.
  // 이미 만들어진 제목에서 SJ·SH 이니셜을 뺀다(제목만 바꾸고 파일 이름은 그대로 둔다).
  function cleanTitles() {
    let n = 0;
    for (const w of state.works) {   // 현대성서주석인데 출판사가 한국장로교출판사가 아니면 다른 책이 붙었을 수 있으니 다시 확인한다
      if (/현대성서주석/.test(w.title) && w.isbn && w.publisher && !/한국장로교출판사/.test(w.publisher) && !w.recheck) { w.recheck = true; n++; }
    }
    for (const w of state.works) {
      const t = L.stripInitials(w.title);
      if (t && t !== w.title) {
        w.title = t; w.titleKey = L.normalized(L.stripInitials(w.titleKey || '')) || L.normalized(t); n++;
        if (!w.isbn && w.fillState === 'nomatch') { delete w.fillState; delete w.fillVer; delete w.fillCands; }
      }
    }
    return n;
  }
  function reconcileRenames() {
    const sig = (f) => (f.size != null && f.size > 0 ? `${f.size}|${(String(f.name || f.path || '').match(/\.([A-Za-z0-9]+)$/) || [, ''])[1].toLowerCase()}|${f.modifiedAt || ''}` : null);   // kind 는 옛 기록에 없으므로 확장자로 본다
    const miss = new Map(), pres = new Map();
    for (const f of state.files) { const g = sig(f); if (!g) continue; const m = f.missing ? miss : pres; if (!m.has(g)) m.set(g, []); m.get(g).push(f); }
    let n = 0;
    for (const [g, ms] of miss) {
      const ps = pres.get(g); if (ms.length !== 1 || !ps || ps.length !== 1) continue;
      const M = ms[0], N = ps[0]; if (M === N || N.lastReadAt || N.lastPage) continue;   // 새 파일에 이미 읽은 기록이 있으면 건드리지 않는다
      const wa = workById(M.workId), wb = workById(N.workId); if (!wa) continue;
      const oldStem = stem(M.name);
      M.path = N.path; M.name = N.name; M.missing = false;
      state.files = state.files.filter((f) => f !== N);
      if (wb && wb !== wa && !filesOf(wb.id).length) state.works = state.works.filter((x) => x.id !== wb.id);
      if (filesOf(wa.id).length === 1 && wa.title === oldStem && stem(N.name) !== oldStem) {
        wa.title = L.stripInitials(stem(N.name)); wa.titleKey = L.normalized(L.canonName(wa.title)) || L.normalized(wa.title);
        if (!wa.isbn && wa.fillState === 'nomatch') { delete wa.fillState; delete wa.fillVer; delete wa.fillCands; }   // 새 이름으로 서점 정보를 다시 찾게 한다
        else if (wa.isbn || wa.fillState === 'done') wa.recheck = true;   // 이미 채워진 정보도 새 제목으로 다시 확인한다(‘서점 정보로 채우기’를 누르면)
      }
      n++;
    }
    return n;
  }

  function scan(folderPath, scanned, opts = {}) {
    const now = new Date().toISOString();
    let folder = state.folders.find((f) => key(f.path) === key(folderPath));
    if (!folder) { folder = { path: folderPath, addedAt: now }; state.folders.push(folder); }
    if (opts.unavailable) { // 폴더/드라이브를 지금 읽을 수 없음: 파일은 '없음'으로만 표시하고 기록은 보존
      folder.missing = true;
      let miss = 0; for (const f of state.files) if (isUnder(f.path, folderPath) && !f.missing) { f.missing = true; miss++; }
      touch(); return { added: 0, newWorks: 0, grouped: 0, missing: miss, total: 0 };
    }
    folder.lastScanAt = now; folder.missing = false;

    const byPath = new Map(state.files.map((f) => [key(f.path), f]));
    const seen = new Set();
    const fresh = [];
    for (const f of scanned) {
      const k = key(f.path); seen.add(k);
      const ex = byPath.get(k);
      if (ex) { ex.size = f.size; ex.modifiedAt = f.modifiedAt; ex.missing = false; ex.path = f.path; const tw = state.works.find((x) => x.id === ex.workId); if (tw && tw.temp) delete tw.temp; }
      else fresh.push(f);
    }
    let missing = 0;
    for (const f of state.files) if (isUnder(f.path, folderPath) && !seen.has(key(f.path)) && !f.missing) { f.missing = true; missing++; }

    let addedWorks = 0, grouped = 0;
    if (fresh.length) {
      const canon = fresh.map((f) => ({ ...f, origName: f.name, name: L.canonName(f.name) }));
      const byTitleKey = new Map(); for (const x of state.works) if (!byTitleKey.has(x.titleKey)) byTitleKey.set(x.titleKey, x);
      for (const g of L.groupPdfFiles(canon)) {
        const first = g.files[0];
        const title = L.stripInitials(stem(first.origName));
        const tkey = L.normalized(L.stripInitials(g.title)) || L.normalized(title);
        let w = byTitleKey.get(tkey);
        if (!w) { w = newWork(title, first, { review: g.files.length > 1 }); w.titleKey = tkey; byTitleKey.set(tkey, w); addedWorks++; }
        else if (g.files.length > 0 && filesOf(w.id).length > 0) w.review = w.review || false;
        for (const gf of g.files) {
          state.files.push({
            id: nid('f'), workId: w.id, path: gf.path, name: gf.origName, size: gf.size ?? null,
            modifiedAt: gf.modifiedAt ?? null, partNumber: gf.partNumber ?? null, missing: false, addedAt: now,
            kind: /\.epub$/i.test(gf.path) ? 'epub' : /\.(?:md|markdown)$/i.test(gf.path) ? 'md' : 'pdf',
            pages: /\.(?:epub|md|markdown)$/i.test(gf.path) ? 1000 : null, lastPage: 0, lastReadAt: null,   // EPUB 은 책 전체를 0~1000 의 가상 '쪽'으로 본다
          });
        }
        if (g.files.length > 1) grouped += g.files.length;
      }
    }
    const renamed = reconcileRenames();
    cleanTitles();
    for (const w of state.works) if (w.autoProgress) recompute(w);
    folder.fileCount = state.files.filter((f) => isUnder(f.path, folderPath) && !f.missing).length;
    touch();
    return { added: fresh.length - renamed, newWorks: Math.max(0, addedWorks - renamed), grouped, missing: Math.max(0, missing - renamed), renamed, total: scanned.length };
  }

  // ---- 읽기 기록: 파일별 쪽수/마지막 쪽 → 작품 진행률 자동 계산 ----
  function recompute(w) {
    if (!w) return;
    const fs_ = filesOf(w.id);
    const known = fs_.filter((f) => f.pages > 0);
    w.lastReadAt = fs_.reduce((m, f) => (f.lastReadAt && (!m || f.lastReadAt > m) ? f.lastReadAt : m), null);
    if (!known.length) { w.autoProgress = false; return; }
    w.autoProgress = true;
    w.progressPartial = known.length < fs_.length; // 아직 쪽수를 모르는 파일이 있음
    w.totalPages = known.reduce((a, f) => a + f.pages, 0);
    w.currentPage = known.reduce((a, f) => a + Math.min(f.lastPage || 0, f.pages), 0);
  }
  function setFilePages(fid, pages) {
    const f = state.files.find((x) => x.id === fid); const n = Math.round(Number(pages));
    if (!f || !(n > 0) || n > 100000) return null;
    f.pages = n; const w = workById(f.workId); recompute(w); touch(); return { file: f, work: w };
  }
  function setFileProgress(fid, page, pages) {
    const f = state.files.find((x) => x.id === fid); if (!f) return null;
    const total = Math.round(Number(pages)); if (total > 0 && total <= 100000) f.pages = total;
    let p = Math.round(Number(page)); if (!(p >= 1)) return null;
    if (f.pages > 0) p = Math.min(p, f.pages);
    f.lastPage = p; f.lastReadAt = new Date().toISOString();
    const w = workById(f.workId); recompute(w);
    if (w) {
      if (w.status === 'unread' && !w.noAuto) w.status = 'reading';
      const all = filesOf(w.id);
      if (w.status === 'reading' && all.every((x) => x.pages > 0) && all.every((x) => x.lastPage >= x.pages)) w.status = 'finished';
    }
    touch(); return { file: f, work: w };
  }
  // 책갈피(목차): 파일별 [{id,page,title,level}]. PDF 쪽(1부터) 기준이라 파일이 바뀌면 따로 가진다.
  function cleanMarks(list, pages) {
    const out = []; const seen = new Set(); const max = pages > 0 ? pages : 100000;
    for (const m of Array.isArray(list) ? list : []) {
      if (!m || typeof m !== 'object') continue;
      const page = Math.round(Number(m.page)); if (!(page >= 1) || page > max) continue;
      let id = typeof m.id === 'string' && /^[\w-]{1,24}$/.test(m.id) ? m.id : ''; if (!id || seen.has(id)) id = 'm' + Math.random().toString(36).slice(2, 9);
      seen.add(id);
      const level = Math.min(3, Math.max(0, Math.round(Number(m.level)) || 0));
      out.push({ id, page, title: String(m.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), level });
      if (out.length >= 1500) break;
    }
    return out.sort((a, b) => a.page - b.page);   // 같은 쪽은 입력한 순서를 유지(안정 정렬)
  }
  function setFileMarks(fid, marks) {
    const f = state.files.find((x) => x.id === fid); if (!f) return null;
    const m = cleanMarks(marks, f.pages);
    if (m.length) f.marks = m; else delete f.marks;
    touch(); return { file: f, work: workById(f.workId) };
  }
  // 책갈피(읽던 쪽 표시)는 ‘내 목차’(marks)와 따로 둔다.
  function setFileBookmarks(fid, list) {
    const f = state.files.find((x) => x.id === fid); if (!f) return null;
    const max = f.pages > 0 ? f.pages : 100000; const seen = new Set(); const out = [];
    for (const b of Array.isArray(list) ? list : []) {
      if (!b || typeof b !== 'object') continue;
      const page = Math.round(Number(b.page)); if (!(page >= 1) || page > max || seen.has(page)) continue; seen.add(page);
      let id = typeof b.id === 'string' && /^[\w-]{1,24}$/.test(b.id) ? b.id : 'b' + Math.random().toString(36).slice(2, 9);
      const at = typeof b.at === 'string' && !isNaN(Date.parse(b.at)) ? b.at : new Date().toISOString();
      out.push({ id, page, at }); if (out.length >= 500) break;
    }
    out.sort((x, y) => x.page - y.page);
    // 지운 책갈피는 ‘지운 시각’을 남긴다(동기화할 때 다른 컴퓨터에서 되살아나지 않게)
    const now = new Date().toISOString(); const del = Object.assign({}, f.bmDel);
    for (const o of f.bookmarks || []) if (!out.some((x) => x.page === o.page)) del[o.page] = now;
    for (const x of out) delete del[x.page];
    if (Object.keys(del).length) f.bmDel = del; else delete f.bmDel;
    if (out.length) f.bookmarks = out; else delete f.bookmarks;
    touch(); return { file: f, work: workById(f.workId) };
  }
  const fileById = (id) => state.files.find((f) => f.id === id);
  // 동기화(sync.js)용
  const syncFiles = () => state.files;
  const workOf = (fid) => { const f = state.files.find((x) => x.id === fid); return f ? workById(f.workId) : null; };
  function setFps(map) { let n = 0; for (const f of state.files) { const m = map.get(f.id); if (m) { f.fp = m.fp; f.fpSig = m.sig; n++; } } if (n) touch(); }
  function applySync(fid, rec) {
    const f = state.files.find((x) => x.id === fid); if (!f) return false; let ch = false;
    if (rec.resetAt && (!f.readReset || rec.resetAt > f.readReset)) {
      f.readReset = rec.resetAt; ch = true;
      if (f.lastReadAt && f.lastReadAt <= rec.resetAt) { delete f.lastPage; delete f.lastReadAt; const w0 = workById(f.workId); recompute(w0); if (w0) { if (!w0.autoProgress) w0.currentPage = 0; if (w0.status === 'reading') { w0.status = 'unread'; w0.noAuto = true; } } }
    }
    if (rec.lastReadAt && (!f.lastReadAt || rec.lastReadAt > f.lastReadAt)) {
      if (!(f.pages > 0) && rec.pages > 0) f.pages = rec.pages;
      f.lastPage = f.pages > 0 ? Math.min(rec.lastPage, f.pages) : rec.lastPage; f.lastReadAt = rec.lastReadAt; ch = true;
      const w = workById(f.workId); recompute(w);
      if (w) { if (w.status === 'unread' && !w.noAuto) w.status = 'reading'; const all = filesOf(w.id); if (w.status === 'reading' && all.every((x) => x.pages > 0) && all.every((x) => x.lastPage >= x.pages)) w.status = 'finished'; }
    }
    const max = f.pages > 0 ? f.pages : 100000;
    const bm = (rec.bm || []).filter((x) => x.page >= 1 && x.page <= max).map((x) => ({ id: (f.bookmarks || []).find((o) => o.page === x.page)?.id || 'b' + Math.random().toString(36).slice(2, 9), page: x.page, at: x.at }));
    const same = (p, q) => JSON.stringify((p || []).map((x) => [x.page, x.at])) === JSON.stringify(q.map((x) => [x.page, x.at]));
    if (!same(f.bookmarks, bm)) { if (bm.length) f.bookmarks = bm; else delete f.bookmarks; ch = true; }
    const dels = rec.del || {};
    if (JSON.stringify(f.bmDel || {}) !== JSON.stringify(dels)) { if (Object.keys(dels).length) f.bmDel = dels; else delete f.bmDel; ch = true; }
    if (ch) touch(); return ch;
  }

  const EDITABLE = {
    title: 's', author: 's', publisher: 's', year: 's', isbn: 's', category: 's', kind: 's', note: 's', coverUrl: 's', storeUrl: 's', source: 's',
    status: 'status', currentPage: 'n', totalPages: 'n', review: 'b', inList: 'b', bibleBooks: 'a', tags: 'a', categories: 'a',
  };
  // ‘읽는 중에서 빼기’: 읽던 쪽 기록을 지우고 읽을 예정으로 돌린다. 열어 보기만 해서는 다시 읽는 중이 되지 않는다.
  function resetReading(w) {
    const now = new Date().toISOString();
    for (const f of filesOf(w.id)) { delete f.lastPage; delete f.lastReadAt; f.readReset = now; }
    recompute(w); if (!w.autoProgress) w.currentPage = 0;
    w.status = 'unread'; w.noAuto = true; w.lastReadAt = null;
  }
  function updateWork(id, patch) {
    const w = workById(id); if (!w) return null;
    if (patch && patch.resetReading) { resetReading(w); touch(); return w; }
    for (const [k, v] of Object.entries(patch || {})) {
      const t = EDITABLE[k]; if (!t) continue;
      if (t === 's' && typeof v === 'string') w[k] = v.slice(0, k === 'note' ? 20000 : 1000);
      else if (t === 'status' && STATUSES.includes(v)) { w.status = v; if (v === 'unread') w.noAuto = true; else delete w.noAuto; }   // 직접 ‘읽을 예정’으로 돌려 놓았으면 열어 보기만 해서는 다시 읽는 중이 되지 않는다
      else if (t === 'n' && Number.isFinite(Number(v))) { if (!w.autoProgress) w[k] = Math.max(0, Math.min(1e6, Math.round(Number(v)))); }
      else if (t === 'b') w[k] = !!v;
      else if (t === 'a' && Array.isArray(v)) w[k] = v.map(String).map((x) => x.trim()).filter(Boolean).slice(0, 100);
    }
    if ('category' in patch) { w.classSource = 'manual'; w.classConf = ''; w.classReason = ''; }
    if ('bibleBooks' in patch) w.bibleSource = 'manual';
    if (typeof patch.title === 'string') w.titleKey = L.normalized(w.title);
    if (w.totalPages > 0 && w.currentPage > w.totalPages) w.currentPage = w.totalPages;
    if (w.totalPages > 0 && w.currentPage >= w.totalPages && w.status !== 'finished' && 'currentPage' in patch) w.status = 'finished';
    touch();
    return w;
  }

  function mergeWorks(ids, intoId) {
    const target = workById(intoId); if (!target) return null;
    for (const id of ids) {
      if (id === intoId) continue;
      const w = workById(id); if (!w) continue;
      for (const f of state.files) if (f.workId === id) f.workId = intoId;
      target.bibleBooks = [...new Set([...target.bibleBooks, ...w.bibleBooks])];
      target.tags = [...new Set([...target.tags, ...w.tags])];
      target.categories = [...new Set([...(target.categories || []), ...(w.categories || []), ...(w.category && w.category !== target.category ? [w.category] : [])])].filter((c) => c !== target.category);
      if (!target.author && w.author) target.author = w.author;
      if (!target.note && w.note) target.note = w.note;
      state.works = state.works.filter((x) => x.id !== id);
    }
    target.review = false; target.volSplit = true;   // 손으로 합친 것은 다시 가르지 않는다
    recompute(target);
    touch();
    return target;
  }

  function dropIfEmpty(wid) {
    if (!filesOf(wid).length) state.works = state.works.filter((w) => w.id !== wid);
  }
  function detachFile(fid) {
    const f = state.files.find((x) => x.id === fid); if (!f) return null;
    const old = f.workId;
    const w = newWork(L.displayTitle(f.name), f);
    f.workId = w.id; dropIfEmpty(old);
    const src = workById(old); if (src) { src.review = false; recompute(src); }
    recompute(w);
    touch();
    return w;
  }
  function moveFile(fid, wid) {
    const f = state.files.find((x) => x.id === fid); if (!f || !workById(wid)) return null;
    const old = f.workId; f.workId = wid; dropIfEmpty(old);
    recompute(workById(old)); recompute(workById(wid)); touch();
    return workById(wid);
  }
  function deleteWork(id) {
    state.files = state.files.filter((f) => f.workId !== id);
    state.works = state.works.filter((w) => w.id !== id);
    touch();
  }
  // 끌어다 놓은 파일을 임시로 열기: 서재 목록에는 보이지 않는 작품(temp)으로 등록한다. '서재에 추가'를 누르면 일반 작품이 된다.
  function addAdhoc(fp, st) {
    const k = key(fp); const ex = state.files.find((f) => key(f.path) === k);
    if (ex) { ex.missing = false; touch(); return ex; }
    const name = path.basename(fp);
    const w = newWork(stem(name), null, { temp: true });
    const f = { id: nid('f'), workId: w.id, path: fp, name, size: st.size, modifiedAt: st.mtime ? new Date(st.mtime).toISOString() : null, partNumber: null, missing: false, addedAt: new Date().toISOString(),
      kind: /\.epub$/i.test(fp) ? 'epub' : /\.(?:md|markdown)$/i.test(fp) ? 'md' : 'pdf', pages: /\.(?:epub|md|markdown)$/i.test(fp) ? 1000 : null, lastPage: 0, lastReadAt: null };
    state.files.push(f); touch(); return f;
  }
  // 임시 작품 정리: 마지막으로 연 지(없으면 등록한 지) 7일이 지난 것. 형광펜이 있는 파일(keep)은 남긴다.
  function pruneTemp(days, keep) {
    const lim = Date.now() - (days || 7) * 864e5; let n = 0;
    for (const w of state.works.filter((x) => x.temp)) {
      const fs_ = state.files.filter((f) => f.workId === w.id);
      if (fs_.some((f) => keep && keep(f.id))) continue;
      const t = fs_.reduce((m, f) => Math.max(m, Date.parse(f.lastReadAt || f.addedAt) || 0), Date.parse(w.lastReadAt) || 0);
      if (t && t < lim) { deleteWork(w.id); n++; }
    }
    return n;
  }
  function removeAdhoc(wid) { const w = workById(wid); if (!w || !w.temp) return null; deleteWork(wid); return true; }
  function keepAdhoc(wid) { const w = workById(wid); if (!w) return null; delete w.temp; touch(); return w; }
  function removeFolder(p) {
    state.folders = state.folders.filter((f) => key(f.path) !== key(p));
    const gone = state.files.filter((f) => isUnder(f.path, p));
    const ids = new Set(gone.map((f) => f.workId));
    state.files = state.files.filter((f) => !isUnder(f.path, p));
    for (const wid of ids) dropIfEmpty(wid);
    touch();
  }
  function applyCandidate(wid, c) {
    { const w0 = workById(wid); if (w0) { delete w0.fillCands; w0.fillState = 'done'; } }
    return updateWork(wid, {
      title: c.title, author: c.author || '', publisher: c.publisher || '', isbn: c.isbn || '', coverUrl: c.coverUrl || '',
      storeUrl: c.productUrl || '', source: c.providerLabel || c.provider || '', year: c.publishedAt ? String(c.publishedAt).slice(0, 4) : undefined,
    });
  }
  // 서점 자동 채우기: 비어 있는 항목만 채우고, 이미 입력된 값은 건드리지 않는다.
  function fillEmpty(wid, c, cands) {
    const w = workById(wid); if (!w) return null;
    w.fillState = c ? 'done' : 'nomatch'; w.fillVer = 6;
    if (!c && Array.isArray(cands) && cands.length) w.fillCands = cands.slice(0, 3); else delete w.fillCands;   // 자동 저장 기준에는 못 미치는 후보: 사람이 확인 w.fillAt = new Date().toISOString();
    if (c) {
      if (!w.author && c.author && c.author !== '저자 미상') w.author = c.author;
      if (!w.publisher && c.publisher) w.publisher = c.publisher;
      if (!w.isbn && c.isbn) w.isbn = c.isbn;
      if (!w.year && c.publishedAt) w.year = String(c.publishedAt).slice(0, 4);
      if (!w.coverUrl && c.coverUrl) w.coverUrl = c.coverUrl;
      if (!w.storeUrl && c.productUrl) w.storeUrl = c.productUrl;
      if (!w.source) w.source = c.providerLabel || c.provider || '';
      if (!w.blurb && c.description) w.blurb = String(c.description).slice(0, 400);
    }
    touch(); return w;
  }
  // 이름이 바뀐 책의 서점 정보를 새 제목 검색 결과로 바꾼다(제목·메모·읽기 기록은 그대로).
  function replaceBookstore(wid, c) {
    const w = workById(wid); if (!w) return null;
    delete w.recheck; w.fillState = 'done'; w.fillVer = 6; delete w.fillCands;
    if (c) {
      w.author = c.author && c.author !== '저자 미상' ? c.author : ''; w.publisher = c.publisher || ''; w.isbn = c.isbn || '';
      w.coverUrl = c.coverUrl || ''; w.storeUrl = c.productUrl || ''; w.source = c.providerLabel || c.provider || '';
      w.year = c.publishedAt ? String(c.publishedAt).slice(0, 4) : ''; w.blurb = c.description ? String(c.description).slice(0, 400) : '';
    }
    touch(); return w;
  }
  function clearRecheck(wid) { const w = workById(wid); if (w) { delete w.recheck; touch(); } return w; }
  function filesOfWork(wid) { return state.files.filter((f) => f.workId === wid); }
  // 자동 분류: 사용자가 직접 지정한 값(classSource/bibleSource === 'manual')은 건드리지 않는다.
  const CLS_VER = 8;
  function classifyAll(opts = {}) {
    let changed = 0, cat = 0, bible = 0;
    const byWork = new Map(); for (const f of state.files) { let a = byWork.get(f.workId); if (!a) byWork.set(f.workId, (a = [])); a.push(f.name); }
    // 폴더 신호: [서재 폴더 이름, 하위 폴더…] — 파일이 들어 있는 폴더 이름도 분류 근거로 쓴다
    const firstFile = new Map(); for (const x of state.files) { const c = firstFile.get(x.workId); if (!c || (c.missing && !x.missing)) firstFile.set(x.workId, x); }
    const dirsOf = (wid) => {
      const f = firstFile.get(wid);
      if (!f) return [];
      const fp = key(f.path); let best = null;
      for (const fo of state.folders) { const k = key(fo.path); if (fp.startsWith(k + '/') && (!best || k.length > key(best.path).length)) best = fo; }
      if (!best) return [];
      const root = String(best.path).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
      const rel = f.path.replace(/\\/g, '/').slice(String(best.path).replace(/\\/g, '/').replace(/\/+$/, '').length + 1).split('/');
      rel.pop();
      return [root, ...rel.filter(Boolean)];
    };
    for (const w of state.works) {
      if (!w.seriesTagged) {   // 시리즈 이름(올재·WBC·LAB·HOW·EM·BST)을 태그로 한 번만 붙인다. 지운 태그는 다시 붙이지 않는다.
        const st = L.seriesTags(w.title, byWork.get(w.id) || []); w.seriesTagged = true; changed++;
        if (st.length) w.tags = [...new Set([...(w.tags || []), ...st])];
      }
      if (!opts.force && w.classVer === CLS_VER) continue;
      if (w.category && !w.classSource) w.classSource = 'manual';
      if (w.bibleBooks && w.bibleBooks.length && !w.bibleSource) w.bibleSource = 'manual';
      // 마크다운(.md) 파일만으로 된 작품은 제목·폴더와 상관없이 'MD 파일' 분류 하나로 모은다 (직접 고른 분류는 그대로 둔다)
      { const ns = byWork.get(w.id) || [];
        if (ns.length && ns.every((n) => /\.(?:md|markdown)$/i.test(n))) {
          if (w.classSource !== 'manual') { w.category = 'MD 파일'; w.classSource = 'auto'; w.classConf = 100; w.classReason = 'md 파일'; cat++; }
          w.classVer = CLS_VER; changed++; continue;
        } }
      // EPUB 파일만으로 된 작품은 'EPUB' 분류 하나로 모은다 (직접 고른 분류는 그대로 둔다)
      { const ns = byWork.get(w.id) || [];
        if (ns.length && ns.every((n) => /\.epub$/i.test(n))) {
          if (w.classSource !== 'manual') { w.category = 'EPUB'; w.classSource = 'auto'; w.classConf = 100; w.classReason = 'epub 파일'; cat++; }
          w.classVer = CLS_VER; changed++; continue;
        } }
      const mg = L.magazineInfo(w.title, byWork.get(w.id) || []);
      if (mg && !w.isbn && w.fillState !== 'skip') { w.fillState = 'skip'; w.fillVer = 4; if (!w.year && mg.year) w.year = mg.year; }
      const hint = L.fileHint(byWork.get(w.id) || []);
      const r = CLS.classify({ title: hint ? hint.title : w.title, author: (hint && hint.author) || w.author, extra: w.blurb, dirs: dirsOf(w.id) });
      w.classVer = CLS_VER; changed++;
      if (w.classSource !== 'manual') {
        if (r.category) { w.category = r.category; w.classSource = 'auto'; w.classConf = r.confidence; w.classReason = r.reasons.join(' / '); cat++; }
        else if (w.classSource === 'auto') { w.category = ''; w.classSource = ''; w.classConf = ''; w.classReason = ''; }
      }
      if (w.bibleSource !== 'manual') { w.bibleBooks = r.bibleBooks; if (r.bibleBooks.length) bible++; }
    }
    if (changed) touch();
    return { changed, cat, bible };
  }
  // 서점 도서가 아닌 작품(월간지 등): 조회 대상에서 빼고, 연도가 비어 있으면 이름에서 채운다
  function markSkip(wid, info) {
    const w = workById(wid); if (!w) return null;
    w.fillState = 'skip'; w.fillVer = 4; w.fillAt = new Date().toISOString();
    if (info && info.year && !w.year) w.year = info.year;
    touch(); return w;
  }
  function confirmClass(wid) { const w = workById(wid); if (!w) return null; w.classSource = 'manual'; w.classConf = ''; touch(); return w; }
  function raw() { return state; }
  function restore(obj) {
    if (!obj || obj.version !== VERSION || !Array.isArray(obj.works) || !Array.isArray(obj.files) || !Array.isArray(obj.folders)) throw new Error('이 앱의 백업 파일이 아니거나 버전이 맞지 않습니다.');
    flush();
    try { if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dataDir, 'library.before-restore.json')); } catch {}
    state = { version: VERSION, nextId: Math.max(+obj.nextId || 1, 1), folders: obj.folders, works: obj.works, files: obj.files };
    dirty = true; flush();
    return snapshot();
  }
  function snapshot() { return { version: VERSION, folders: state.folders, works: state.works, files: state.files }; }

  try { splitVolumes(); } catch {}
  try { if (cleanTitles()) touch(); } catch {}
  return { syncFiles, workOf, setFps, applySync, addAdhoc, keepAdhoc, pruneTemp, removeAdhoc, fileById, setFilePages, setFileProgress, setFileMarks, setFileBookmarks, scan, updateWork, mergeWorks, detachFile, moveFile, deleteWork, removeFolder, applyCandidate, fillEmpty, replaceBookstore, clearRecheck, markSkip, classifyAll, confirmClass, filesOfWork, snapshot, raw, restore, flush, workById };
}

module.exports = { createStore };
