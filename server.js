'use strict';
// Theologia Library 로컬 서버. 외부 패키지 없이 Node 내장 모듈만 사용합니다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const L = require('./logic');
const { createStore } = require('./store');
const EPUB = require('./epub');
const { createNotes } = require('./notes');
const { createBibleNotes } = require('./biblenote');
const { parseQuery: parseBibleQuery } = require('./bible');
const { createUpdater } = require('./updater');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json', '.mjs': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.icc': 'application/octet-stream' };

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function readBody(req, limit = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const t = Buffer.concat(chunks).toString('utf8'); resolve(t ? JSON.parse(t) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// 예스24 Open API 연결 확인: 검색 1건만 불러 키가 통하는지 본다. 키는 응답·로그에 싣지 않는다.
async function yes24Test(key) {
  if (!key) return { ok: false, message: '예스24 API 키가 없습니다. 먼저 키를 입력해 주세요.' };
  try {
    const r = await fetch((process.env.YES24_API_BASE_URL || 'https://apis.yes24.com') + '/v1/goods/itemList?query=' + encodeURIComponent('성경') + '&pageSize=1', { headers: { 'X-Api-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    let j = null; try { j = await r.json(); } catch {}
    const code = j && j.errorCode;
    if (r.ok || code === 'SEARCH_001') return { ok: true, message: '연결되었습니다. 키가 정상입니다.' + (j && j.data && j.data.totalCount != null ? ` (시험 검색 결과 ${j.data.totalCount}건)` : '') };
    if (r.status === 401) return { ok: false, message: code === 'AUTH_001' ? '키가 전달되지 않았습니다.' : '키가 올바르지 않습니다. developers.yes24.com의 API Keys에서 다시 복사해 주세요.' };
    if (r.status === 429) { const ra = r.headers.get('retry-after'); return { ok: false, message: '호출 한도(초당 5회·하루 5,000회)를 넘었습니다.' + (ra ? ` ${ra}초 뒤에 다시 시도해 주세요.` : ' 잠시 뒤 다시 시도해 주세요.') }; }
    if (r.status === 502 || r.status === 504) return { ok: false, message: '예스24 서버가 응답하지 않습니다. 잠시 뒤 다시 시도해 주세요.' };
    return { ok: false, message: `예스24가 ${r.status} 응답을 보냈습니다.${j && j.message ? ' ' + String(j.message).slice(0, 80) : ''}` };
  } catch (e) { return { ok: false, message: '예스24에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' }; }
}

// 서점 API 키: data/settings.json (exe 옆 settings.json 도 읽음)
function createSettings(dataDir, extraDirs = []) {
  const file = path.join(dataDir, 'settings.json');
  const KEYS = ['KAKAO_REST_API_KEY', 'YES24_API_KEY', 'SEARCH_INDEX_PATH', 'NL_CERT_KEY', 'NOTES_DIR', 'BIBLE_NOTES_DIR'];
  const apply = (obj) => { for (const k of KEYS) if (obj && typeof obj[k] === 'string' && obj[k].trim()) process.env[k] = obj[k].trim(); };
  for (const d of [...extraDirs, dataDir]) { try { apply(JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8'))); } catch {} }
  return {
    status: () => ({ dataDir, build: (() => { try { return require('./build.json').build; } catch { return ''; } })(), version: versionOf((() => { try { return require('./build.json').seq; } catch { return 0; } })()), kakao: !!process.env.KAKAO_REST_API_KEY, yes24: !!process.env.YES24_API_KEY, nl: !!process.env.NL_CERT_KEY, searchIndex: process.env.SEARCH_INDEX_PATH || '', notesDir: process.env.NOTES_DIR || '' }),
    save(input) {
      let cur = {}; try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      for (const k of KEYS) if (typeof input[k] === 'string') {
        const v = input[k].trim();
        if (v && (k === 'NOTES_DIR' || k === 'BIBLE_NOTES_DIR')) { try { fs.mkdirSync(v, { recursive: true }); if (!fs.statSync(v).isDirectory()) throw new Error('x'); } catch { throw new Error('노트 폴더를 만들거나 열 수 없습니다. 경로를 확인해 주세요.'); } }
        if (v) { cur[k] = v; process.env[k] = v; } else { delete cur[k]; delete process.env[k]; }
      }
      fs.writeFileSync(file, JSON.stringify(cur, null, 2));
    },
  };
}

const { versionOf } = require('./version');

function createServer({ publicDir, dataDir, settingsDirs = [], restart = null }) {
  const store = createStore(dataDir);
  try { store.classifyAll(); } catch (e) { console.error('classify failed', e.message); }
  // 월간지(묵상과 설교·생명의삶플러스)는 이름에서 출판사와 연도를 채운다. 비어 있는 칸만 채우고, 직접 쓴 값은 건드리지 않는다.
  function fillMagazines() {
    let n = 0;
    const snap = store.snapshot(); const names = new Map();   // 책마다 파일을 따로 훑으면 서재가 클수록 몇 초씩 멈추므로 한 번에 묶어 둔다
    for (const f of snap.files) { let a = names.get(f.workId); if (!a) names.set(f.workId, (a = [])); a.push(f.name); }
    for (const w of snap.works) {
      const mg = L.magazineInfo(w.title, names.get(w.id) || []); if (!mg) continue;
      const patch = {};
      if (mg.publisher && !w.publisher) patch.publisher = mg.publisher;
      if (mg.year && !w.year) patch.year = mg.year;
      if (Object.keys(patch).length) { store.updateWork(w.id, patch); n++; }
    }
    return n;
  }
  try { const n = fillMagazines(); if (n) console.log('월간지 정보 채움:', n); } catch (e) { console.error('magazine fill failed', e.message); }
  const settings = createSettings(dataDir, settingsDirs);
  const notes = createNotes(() => process.env.NOTES_DIR);
  const bnotes = createNotes(() => process.env.BIBLE_NOTES_DIR);          // 성경 노트는 일반 노트 폴더와 따로 정한 폴더를 쓴다
  const bibleNotes = createBibleNotes(bnotes);
  const cur = (() => { try { const b = require('./build.json'); return { seq: Number(b.seq) || 0, version: versionOf(b.seq) }; } catch { return { seq: 0, version: versionOf(0) }; } })();
  const updater = createUpdater({ dataDir, current: cur, restart });
  const search = require('./searchsvc.js').createSearch({ store, dataDir });
  const indexer = require('./indexsvc.js').createIndexer({ store, search, dataDir, publicDir });
  indexer.kick(45000);
  const hl = require('./highlights.js').createHighlights({ dataDir, store });
  const rlog = require('./readlog.js').createReadlog({ dataDir, store });
  try { rlog.backfill(); } catch {}
  const pruneTemp = () => { try { store.pruneTemp(7, (id) => hl.countFile(id) > 0); } catch {} };
  pruneTemp(); setInterval(pruneTemp, 6 * 36e5).unref();
  const indexHtml = path.join(publicDir, 'index.html');
  async function autofillOne(wid, force) {
    const w = store.workById(wid); if (!w) return { status: 'missing' };
        { const mg = L.magazineInfo(w.title, store.filesOfWork(wid).map((f) => f.name)); if (mg && !w.isbn) return ({ status: 'skipped', work: store.markSkip(wid, mg) }); }
        if (!process.env.KAKAO_REST_API_KEY && !(w.isbn && process.env.NL_CERT_KEY)) return ({ status: 'nokey', work: w });
        if (w.fillState && !force && !w.recheck && !(w.fillState === 'nomatch' && (w.fillVer || 1) < (/해리\s*포터/.test(w.title) ? 6 : 5))) return ({ status: 'skipped', work: w });
        try {
          let hit = null;
          // 제목으로 찾기: ISBN이 없거나, ISBN으로 서점에서 못 찾았을 때 쓴다.
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const byTitle = async () => {
            const fnames = store.filesOfWork(wid).map((f) => f.name);
            const hint0 = L.fileHint(fnames);
            const sh = [...L.seriesHints(w.title, fnames, hint0 || w), ...L.commentaryHints(w.title, fnames), ...L.bibleSeriesHints(w.title, fnames), ...L.harryPotterHints(w.title, fnames), ...L.mishnahHints(w.title, fnames), ...L.hyunseongHints(w.title, fnames)];
            const hints = [...sh, ...(hint0 ? [hint0] : []), ...(hint0 && hint0.alt ? [hint0.alt] : [])];
            const plan = hints.length ? hints.flatMap((h) => h.queries.map((q) => ({ q, h }))) : L.queryVariants(w.title).map((q) => ({ q, h: null }));
            const pool = [];
            // 카카오 → 예스24 → 국립중앙도서관 순으로 찾는다. 자동 저장은 확실한 것(일치도 0.9 이상, 같은 제목의 다른 책이 없을 때)만 한다.
            const stages = [
              ['kakao', async (q) => { const f = await L.searchBookstores({ query: { query: q }, only: 'kakao' }); if (f.errors.length && !f.candidates.some((c) => c.sourceStatus === 'live')) throw new Error(f.errors[0]); return f.candidates.filter((c) => c.provider === 'kakao'); }, plan.length],
              ['yes24', (q) => L.yes24Search(q), 3],
              ['nl', (q) => L.nlTitleSearch(q), 3],
            ];
            for (const [name, fn, max] of stages) {
              let n = 0;
              for (const { q, h } of plan) {
                if (n++ >= max) break;
                let kc; try { kc = await fn(q); } catch (e) { if (name === 'kakao') return { error: e.message }; break; }
                pool.push(...kc);
                const m = (h && (h.series ? L.pickMatchSeries(h, kc) : L.pickMatchHint(h, kc))) || L.pickMatch(w.title, kc, 0.9);
                if (m) return { hit: m };
                if (name !== 'kakao') await sleep(220);
              }
            }
            return { review: L.pickReview(w.title, pool) };
          };
          if (w.recheck) {   // 이름이 바뀐 책: 새 제목으로 다시 찾아 확실하면 서점 정보를 바꾸고, 못 찾으면 옛 정보를 그대로 둔다
            const t = await byTitle(); if (t.error) return ({ status: 'error', message: t.error, work: w });
            if (t.hit && t.hit.cand && !(w.isbn && t.hit.cand.isbn === w.isbn)) return ({ status: 'filled', work: store.replaceBookstore(wid, t.hit.cand) });
            return ({ status: t.hit ? 'filled' : 'nomatch', work: store.clearRecheck(wid) });
          }
          let review = null;
          if (w.isbn) {
            const found = await L.lookupIsbn(w.isbn);
            const c = found.candidate; if (c) hit = { cand: c, score: 1 };
            if (found.errors.length && !c) return ({ status: 'error', message: found.errors[0], work: w });
            // 전자책 ISBN은 종이책과 달라 서점에 없는 경우가 많다. 그럴 땐 제목으로 한 번 더 찾는다(ISBN은 그대로 둔다).
            if (!hit && process.env.KAKAO_REST_API_KEY) { const t = await byTitle(); if (t.error) return ({ status: 'error', message: t.error, work: w }); if (t.hit) hit = t.hit; else review = t.review; }
          } else {
            const t = await byTitle(); if (t.error) return ({ status: 'error', message: t.error, work: w }); if (t.hit) hit = t.hit; else review = t.review;
          }
          const out = store.fillEmpty(wid, hit && hit.cand, review);
          return ({ status: hit ? 'filled' : 'nomatch', work: out });
        } catch (e) { return ({ status: 'error', message: e.message, work: w }); }
  }
  const job = { running: false, total: 0, done: 0, filled: 0, nomatch: 0, error: '', stop: false };
  function startJob(force) {
    if (job.running) return;
    const todo = store.snapshot().works.filter((w) => w.recheck || ((!w.isbn || (!w.fillState && !(w.coverUrl && w.author && w.publisher))) && (force || !w.fillState || (w.fillState === 'nomatch' && (w.fillVer || 1) < (/해리\s*포터/.test(w.title) ? 6 : 5))))).map((w) => w.id);
    Object.assign(job, { running: true, total: todo.length, done: 0, filled: 0, nomatch: 0, error: '', stop: false });
    (async () => {
      for (const id of todo) {
        if (job.stop) break;
        const r = await autofillOne(id, force).catch((e) => ({ status: 'error', message: e.message }));
        if (r.status === 'error') { job.error = r.message || '서점 검색에 실패했습니다.'; break; }
        if (r.status === 'nokey') { job.error = '카카오 REST API 키가 필요합니다.'; break; }
        job.done++; if (r.status === 'filled') job.filled++; else if (r.status === 'nomatch') job.nomatch++;
        await new Promise((res) => setTimeout(res, 120));
      }
      job.running = false;
    })();
  }
  // 새로 들어온 EPUB 의 서지 정보(제목·저자·출판사·연도·ISBN·소개·표지)를 비어 있는 칸에만 채운다
  function epubMeta() {
    for (const f of store.snapshot().files) {
      if (!/\.epub$/i.test(f.path) || f.epubMeta || f.missing) continue;
      const rec = store.fileById(f.id); if (!rec) continue; rec.epubMeta = true;
      let md; try { md = EPUB.meta(rec.path); } catch { continue; }
      const w = store.workById(rec.workId); if (!w) continue;
      const keep = { fillState: w.fillState, fillVer: w.fillVer, fillAt: w.fillAt, source: w.source };
      store.fillEmpty(w.id, { ...md, coverUrl: md.hasCover ? `/api/epub/${encodeURIComponent(rec.id)}/cover` : '', providerLabel: 'EPUB 정보' });
      w.fillState = keep.fillState; w.fillVer = keep.fillVer; w.fillAt = keep.fillAt; if (keep.source) w.source = keep.source;
    }
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;
      const m = req.method;
      let r;

      if (p === '/api/health') return sendJson(res, 200, { status: 'ok' });
      if (p === '/api/catalog/reference') return sendJson(res, 200, { bibleBooks: L.bibleSeed, categories: L.categorySeed }, { 'Cache-Control': 'public, max-age=3600' });

      if (p === '/api/library' && m === 'GET') return sendJson(res, 200, store.snapshot());

      if (p === '/api/library/scan' && m === 'POST') {
        const b = await readBody(req);
        const folderPath = typeof b.folderPath === 'string' ? b.folderPath : '';
        const files = Array.isArray(b.files) ? b.files.filter((f) => f && typeof f.path === 'string' && typeof f.name === 'string') : [];
        if (!folderPath) return sendJson(res, 400, { error: 'folderPath가 필요합니다.' });
        const summary = store.scan(folderPath, files, { unavailable: b.unavailable === true }); try { store.classifyAll(); } catch {} try { fillMagazines(); } catch {}
        try { epubMeta(); } catch {}
        try { indexer.kick(60000); } catch {}
        if (b.noLib === true) return sendJson(res, 200, { summary });   // 시작할 때 폴더 여러 개를 연달아 확인할 때는 마지막에만 서재를 돌려준다
        return sendJson(res, 200, { summary, library: store.snapshot() });
      }
      if (p === '/api/library/folders' && m === 'DELETE') {
        const b = await readBody(req);
        if (typeof b.path !== 'string') return sendJson(res, 400, { error: 'path가 필요합니다.' });
        store.removeFolder(b.path);
        return sendJson(res, 200, store.snapshot());
      }
      if (p === '/api/library/adhoc' && m === 'POST') {
        const b = await readBody(req);
        const fp = typeof b.path === 'string' ? b.path : '';
        if (!/\.(?:pdf|epub|md|markdown)$/i.test(fp)) return sendJson(res, 400, { error: 'PDF·EPUB·MD 파일만 열 수 있습니다.' });
        let st; try { st = await fs.promises.stat(fp); } catch { return sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' }); }
        if (!st.isFile()) return sendJson(res, 400, { error: '파일이 아닙니다.' });
        const f = store.addAdhoc(fp, st);
        return sendJson(res, 200, { fileId: f.id, workId: f.workId, library: store.snapshot() });
      }
      if (p === '/api/library/adhoc/remove' && m === 'POST') {
        const b = await readBody(req);
        const wid = String(b.workId || ''); const fids = store.filesOfWork(wid).map((f) => f.id);
        const hn = fids.reduce((n, id) => n + hl.countFile(id), 0);
        if (hn && b.withHighlights !== true) return sendJson(res, 409, { error: '형광펜이 있습니다.', highlights: hn });
        if (!store.removeAdhoc(wid)) return sendJson(res, 404, { error: '임시 작품이 아닙니다.' });
        fids.forEach((id) => hl.removeFile(id));
        return sendJson(res, 200, store.snapshot());
      }
      if (p === '/api/library/adhoc/keep' && m === 'POST') {
        const b = await readBody(req);
        if (!store.keepAdhoc(String(b.workId || ''))) return sendJson(res, 404, { error: '작품이 없습니다.' });
        return sendJson(res, 200, store.snapshot());
      }
      if (p === '/api/library/works/merge' && m === 'POST') {
        const b = await readBody(req);
        if (!Array.isArray(b.ids) || typeof b.into !== 'string') return sendJson(res, 400, { error: 'ids와 into가 필요합니다.' });
        if (!store.mergeWorks(b.ids, b.into)) return sendJson(res, 404, { error: '대상 작품이 없습니다.' });
        return sendJson(res, 200, store.snapshot());
      }
      if ((r = p.match(/^\/api\/library\/works\/([^/]+)$/))) {
        const id = decodeURIComponent(r[1]);
        if (m === 'PATCH') {
          const b = await readBody(req);
          const w = store.updateWork(id, b);
          return w ? sendJson(res, 200, { work: w }) : sendJson(res, 404, { error: '작품을 찾을 수 없습니다.' });
        }
        if (m === 'DELETE') { store.deleteWork(id); return sendJson(res, 200, store.snapshot()); }
      }
      if ((r = p.match(/^\/api\/library\/works\/([^/]+)\/apply-candidate$/)) && m === 'POST') {
        const b = await readBody(req);
        if (!b.candidate || typeof b.candidate.title !== 'string') return sendJson(res, 400, { error: 'candidate가 필요합니다.' });
        const w = store.applyCandidate(decodeURIComponent(r[1]), b.candidate);
        return w ? sendJson(res, 200, { work: w }) : sendJson(res, 404, { error: '작품을 찾을 수 없습니다.' });
      }

      // ISBN 하나로 서지 정보 채우기: 비어 있는 항목만 채우고 입력해 둔 값은 건드리지 않는다(제목도 그대로).
      if ((r = p.match(/^\/api\/library\/works\/([^/]+)\/fill-isbn$/)) && m === 'POST') {
        const b = await readBody(req); const wid = decodeURIComponent(r[1]);
        const w0 = store.workById(wid); if (!w0) return sendJson(res, 404, { error: '작품을 찾을 수 없습니다.' });
        const found = await L.lookupIsbn(b.isbn);
        if (!found.isbn) return sendJson(res, 400, { error: found.errors[0] });
        store.updateWork(wid, { isbn: found.isbn });
        if (!found.candidate) return sendJson(res, 200, { found: false, work: store.workById(wid), errors: found.errors, tried: found.tried });
        const before = store.workById(wid), had = { author: before.author, publisher: before.publisher, year: before.year, coverUrl: before.coverUrl, blurb: before.blurb };
        const w = store.fillEmpty(wid, found.candidate);
        const filled = Object.keys(had).filter((k) => !had[k] && w[k]);
        return sendJson(res, 200, { found: true, work: w, filled, candidate: { title: found.candidate.title, author: found.candidate.author, publisher: found.candidate.publisher, providerLabel: found.candidate.providerLabel }, tried: found.tried });
      }

      // PDF 본문 글자에서 ISBN 찾기(글자는 앱 화면이 pdf.js로 꺼내 보낸다)
      if (p === '/api/isbn/find' && m === 'POST') {
        const b = await readBody(req); const texts = Array.isArray(b.texts) ? b.texts.map(String).slice(0, 60) : [];
        return sendJson(res, 200, { isbns: L.findIsbns(texts.join('\n')).slice(0, 8) });
      }

      // EPUB: 압축 안의 장·그림·목차를 꺼내 준다(스크립트는 CSP로 차단)
      if ((r = p.match(/^\/api\/epub\/([^/]+)\/(info|cover|search|r\/.+)$/)) && m === 'GET') {
        const host = String(req.headers.host || ''); const port = server.address().port;
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); return res.end(); }
        const f = store.fileById(decodeURIComponent(r[1]));
        if (!f || !/\.epub$/i.test(f.path)) return sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' });
        try {
          if (r[2] === 'info') { const b = EPUB.open(f.path); return sendJson(res, 200, b.info()); }
          if (r[2] === 'search') return sendJson(res, 200, EPUB.open(f.path).search(url.searchParams.get('q') || ''));
          if (r[2] === 'cover') { const c = EPUB.cover(f.path); if (!c) return sendJson(res, 404, { error: '표지 없음' }); res.writeHead(200, { 'Content-Type': c.type, 'Cache-Control': 'max-age=3600', 'Content-Security-Policy': EPUB.CSP }); return res.end(c.data); }
          const rel = decodeURIComponent(r[2].slice(2)); const x = EPUB.resource(f.path, rel, { html: url.searchParams.get('h') === '1' });
          if (!x) return sendJson(res, 404, { error: '없는 자원' });
          res.writeHead(200, { 'Content-Type': x.type, 'Cache-Control': 'no-store', 'Content-Security-Policy': x.csp, 'X-Content-Type-Options': 'nosniff' }); return res.end(x.data);
        } catch (e) { return sendJson(res, 500, { error: 'EPUB을 열 수 없습니다: ' + String(e && e.message || e) }); }
      }

      // 노트 폴더(.md): 책 노트·주제 노트, [[이름]] 연결, 백링크
      if (p.startsWith('/api/notes/')) {
        const host = String(req.headers.host || ''); const port = server.address().port;
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); return res.end(); }
        if (p === '/api/notes/bible/find' && m === 'GET') { const r = parseBibleQuery(url.searchParams.get('q')); if (!r) return sendJson(res, 200, { ok: false }); return sendJson(res, 200, { ok: true, book: r[0], chapter: Math.max(1, Math.floor(r[1] / 1000)), verse: r[1] % 1000 }); }
        if (p === '/api/notes/bible/meta' && m === 'GET') return sendJson(res, 200, { books: bibleNotes.meta(), notesDir: process.env.BIBLE_NOTES_DIR || '' });
        if (p.startsWith('/api/notes/bible') ? !bnotes.dir() : !notes.dir()) return sendJson(res, 400, { error: '설정에서 노트 폴더를 먼저 정해 주세요.' });
        try {
          // 성경 노트: 책·장·절 메모를 그 장 파일(없으면 새로 만듦)에 카드로 넣는다
          if (p === '/api/notes/bible' && m === 'POST') { const b = await readBody(req, 1024 * 1024); return sendJson(res, 200, await bibleNotes.add(b)); }
          if (p === '/api/notes/bible' && m === 'GET') return sendJson(res, 200, await bibleNotes.chapter(url.searchParams.get('book'), url.searchParams.get('chapter')));
          if (p === '/api/notes/bible/view' && m === 'GET') return sendJson(res, 200, await bibleNotes.view(url.searchParams.get('book'), url.searchParams.get('chapter')));
          if (p === '/api/notes/bible' && (m === 'PUT' || m === 'DELETE')) { const b = await readBody(req, 1024 * 1024); return sendJson(res, 200, await bibleNotes.changeCard({ ...b, action: m === 'DELETE' ? 'delete' : 'edit' })); }
          if (p === '/api/notes/note' && m === 'GET') {
            const name = String(url.searchParams.get('name') || '').trim(); if (!name) return sendJson(res, 400, { error: '이름이 필요합니다.' });
            const wk = (n) => { const k = L.normalized(notes.safeName(n)); const w = store.snapshot().works.find((x) => L.normalized(notes.safeName(x.title)) === k); return w ? w.id : ''; };
            return sendJson(res, 200, await notes.info(name, wk));
          }
          if (p === '/api/notes/note' && m === 'PUT') {
            const b = await readBody(req, 4 * 1024 * 1024); const name = String(b.name || '').trim(); if (!name) return sendJson(res, 400, { error: '이름이 필요합니다.' });
            return sendJson(res, 200, await notes.write(name, b.text, b.baseMtime));
          }
          if (p === '/api/notes/search' && m === 'GET') return sendJson(res, 200, { results: await notes.search(url.searchParams.get('q') || '') });
          if (p === '/api/notes/img' && m === 'GET') {
            const f = await notes.image(url.searchParams.get('note') || '', url.searchParams.get('src') || '');
            if (!f) { res.writeHead(404); return res.end(); }
            const ext = path.extname(f).toLowerCase(); const mt = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }[ext] || 'application/octet-stream';
            res.writeHead(200, { 'Content-Type': mt, 'Cache-Control': 'max-age=60', 'X-Content-Type-Options': 'nosniff' }); return fs.createReadStream(f).pipe(res);
          }
          if (p === '/api/notes/list' && m === 'GET') return sendJson(res, 200, { notes: (await notes.walk()).map((x) => x.name).sort((a, b) => a.localeCompare(b, 'ko')) });
        } catch (e) { return sendJson(res, e && e.status || 500, { error: String((e && e.message) || e) }); }
      }

      // 마크다운(.md): 본문 글자를 그대로 전달(화면에서 안전하게 변환)
      if ((r = p.match(/^\/api\/md\/([^/]+)$/)) && m === 'GET') {
        const host = String(req.headers.host || '');
        const port = server.address().port;
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); return res.end(); }
        const f = store.fileById(decodeURIComponent(r[1]));
        if (!f || !/\.(?:md|markdown)$/i.test(f.path)) return sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' });
        try {
          const st = await fs.promises.stat(f.path);
          if (st.size > 8 * 1024 * 1024) return sendJson(res, 413, { error: '파일이 너무 큽니다(8MB 초과).' });
          let t = await fs.promises.readFile(f.path, 'utf8'); if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
          return sendJson(res, 200, { text: t });
        } catch { return sendJson(res, 404, { error: '파일이 없습니다. 이동되었거나 삭제되었을 수 있습니다.' }); }
      }

      // 등록된 PDF를 쪽 단위(Range)로 전달 — 앱 안의 리더가 사용
      if ((r = p.match(/^\/api\/pdf\/([^/]+)$/)) && (m === 'GET' || m === 'HEAD')) {
        const host = String(req.headers.host || '');
        const port = server.address().port;
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); return res.end(); }
        const f = store.fileById(decodeURIComponent(r[1]));
        if (!f || !/\.pdf$/i.test(f.path)) return sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' });
        const fpath = url.searchParams.get('best') ? search.bestPath(f) : f.path;
        let st; try { st = await fs.promises.stat(fpath); } catch { return sendJson(res, 404, { error: '파일이 없습니다. 이동되었거나 삭제되었을 수 있습니다.' }); }
        if (!st.isFile()) return sendJson(res, 404, { error: '파일이 아닙니다.' });
        const size = st.size;
        const head = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Disposition': 'inline' };
        let start = 0, end = size - 1, status = 200;
        const rg = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
        if (rg && (rg[1] !== '' || rg[2] !== '')) {
          if (rg[1] === '') { start = Math.max(0, size - Number(rg[2])); }
          else { start = Number(rg[1]); if (rg[2] !== '') end = Math.min(end, Number(rg[2])); }
          if (!(start <= end) || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
          status = 206; head['Content-Range'] = `bytes ${start}-${end}/${size}`;
        }
        head['Content-Length'] = end - start + 1;
        res.writeHead(status, head);
        if (m === 'HEAD' || size === 0) return res.end();
        const rs = fs.createReadStream(fpath, { start, end });
        rs.on('error', () => res.destroy());
        res.on('close', () => rs.destroy());
        return rs.pipe(res);
      }
      if (p === '/api/library/classify' && m === 'POST') {
        const b = await readBody(req).catch(() => ({})); const out = store.classifyAll({ force: !!b.force });
        return sendJson(res, 200, { ...out, library: store.snapshot() });
      }
      if ((r = p.match(/^\/api\/library\/works\/([^/]+)\/confirm-class$/)) && m === 'POST') {
        const w = store.confirmClass(decodeURIComponent(r[1])); return w ? sendJson(res, 200, { work: w }) : sendJson(res, 404, { error: '작품을 찾을 수 없습니다.' });
      }
      if ((r = p.match(/^\/api\/library\/works\/([^/]+)\/autofill$/)) && m === 'POST') {
        const wid = decodeURIComponent(r[1]); const b = await readBody(req).catch(() => ({}));
        const out = await autofillOne(wid, !!b.force);
        return out.status === 'missing' ? sendJson(res, 404, { error: '작품을 찾을 수 없습니다.' }) : sendJson(res, 200, out);
      }
      if (p === '/api/library/autofill/status' && m === 'GET') return sendJson(res, 200, job);
      if (p === '/api/library/autofill/stop' && m === 'POST') { job.stop = true; return sendJson(res, 200, job); }
      if (p === '/api/library/autofill/start' && m === 'POST') {
        const b = await readBody(req).catch(() => ({}));
        if (!process.env.KAKAO_REST_API_KEY) return sendJson(res, 200, { ...job, error: '카카오 REST API 키가 필요합니다.' });
        startJob(!!b.force); return sendJson(res, 200, job);
      }
      if ((r = p.match(/^\/api\/library\/files\/([^/]+)\/(progress|pages)$/)) && m === 'POST') {
        const b = await readBody(req); const fid = decodeURIComponent(r[1]);
        const out = r[2] === 'progress' ? store.setFileProgress(fid, b.page, b.pages) : store.setFilePages(fid, b.pages);
        return out ? sendJson(res, 200, out) : sendJson(res, 400, { error: '기록하지 못했습니다.' });
      }
      if ((r = p.match(/^\/api\/library\/files\/([^/]+)\/bookmarks$/)) && m === 'PUT') {
        const b = await readBody(req); const out = store.setFileBookmarks(decodeURIComponent(r[1]), b.bookmarks);
        return out ? sendJson(res, 200, out) : sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' });
      }
      if ((r = p.match(/^\/api\/library\/files\/([^/]+)\/marks$/)) && m === 'PUT') {
        const b = await readBody(req); const out = store.setFileMarks(decodeURIComponent(r[1]), b.marks);
        return out ? sendJson(res, 200, out) : sendJson(res, 404, { error: '파일을 찾을 수 없습니다.' });
      }
      if (p === '/api/toc/parse' && m === 'POST') {
        const b = await readBody(req); return sendJson(res, 200, { items: L.parseTocText(String(b.text || '').slice(0, 200000)) });
      }
      if ((r = p.match(/^\/api\/library\/files\/([^/]+)\/(detach|move)$/)) && m === 'POST') {
        const fid = decodeURIComponent(r[1]);
        let out;
        if (r[2] === 'detach') out = store.detachFile(fid);
        else { const b = await readBody(req); out = typeof b.workId === 'string' ? store.moveFile(fid, b.workId) : null; }
        return out ? sendJson(res, 200, store.snapshot()) : sendJson(res, 404, { error: '파일 또는 작품을 찾을 수 없습니다.' });
      }

      if (p.startsWith('/api/hl')) {
        try {
          if (p === '/api/hl' && m === 'GET') return sendJson(res, 200, { items: url.searchParams.get('fileId') ? hl.forFile(url.searchParams.get('fileId')) : hl.all({ q: url.searchParams.get('q'), color: url.searchParams.get('color') }) });
          if (p === '/api/hl' && m === 'POST') return sendJson(res, 200, hl.add(await readBody(req, 2 * 1024 * 1024)));
          const mm = p.match(/^\/api\/hl\/([A-Za-z0-9_-]+)$/);
          if (mm && m === 'PUT') return sendJson(res, 200, hl.update(mm[1], await readBody(req, 1024 * 1024)));
          if (mm && m === 'DELETE') return sendJson(res, 200, hl.remove(mm[1]));
        } catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      if (p === '/api/index/status' && m === 'GET') return sendJson(res, 200, indexer.status());
      if (p === '/api/index/count' && m === 'POST') { const b = await readBody(req); return sendJson(res, 200, { count: await indexer.count(b) }); }
      if (p === '/api/index/start' && m === 'POST') { const b = await readBody(req); try { return sendJson(res, 200, await indexer.start(b)); } catch (e) { return sendJson(res, 400, { error: e.message }); } }
      if (p === '/api/index/pause' && m === 'POST') return sendJson(res, 200, indexer.pause());
      if (p === '/api/index/resume' && m === 'POST') return sendJson(res, 200, indexer.resume());
      if (p === '/api/index/stop' && m === 'POST') return sendJson(res, 200, indexer.stop());
      if (p === '/api/index/options' && m === 'POST') { const b = await readBody(req); if (b.level) indexer.setLevel(b.level); if (typeof b.auto === 'boolean') indexer.setAuto(b.auto); return sendJson(res, 200, indexer.status()); }
      if (p === '/api/search/status' && m === 'GET') { try { return sendJson(res, 200, await search.status()); } catch (e) { return sendJson(res, 200, { available: false, error: e.message }); } }
      if (p === '/api/search/pnum' && m === 'GET') { try { return sendJson(res, 200, { pnum: await search.pnum(url.searchParams.get('fileId') || '') }); } catch { return sendJson(res, 200, { pnum: [] }); } }
      if (p === '/api/search/reload' && m === 'POST') { try { await search.reload(); return sendJson(res, 200, await search.status()); } catch (e) { return sendJson(res, 200, { available: false, error: e.message }); } }
      if (p === '/api/search' && m === 'POST') {
        const b = await readBody(req).catch(() => ({}));
        try { return sendJson(res, 200, await search.search({ q: b.q, workIds: Array.isArray(b.workIds) ? b.workIds.filter((x) => typeof x === 'string') : null, limit: 1500 })); }
        catch (e) { return sendJson(res, 200, { error: '검색 중 오류가 났습니다: ' + e.message }); }
      }
      // 온라인 업데이트
      if (p === '/api/update/check' && m === 'GET') {
        try { const c = await updater.check(url.searchParams.get('force') === '1'); const { url: _u, sha256: _h, ...latest } = c.latest || {}; return sendJson(res, 200, { current: c.current, available: !!c.available, latest: c.latest ? latest : null, canRestart: updater.canRestart, note: c.note || '' }); }
        catch (e) { return sendJson(res, 200, { available: false, error: '업데이트를 확인하지 못했습니다(인터넷 연결을 확인해 주세요).' }); }
      }
      if (p === '/api/update/apply' && m === 'POST') { try { return sendJson(res, 200, await updater.apply()); } catch (e) { return sendJson(res, 200, { state: 'error', error: String((e && e.message) || e) }); } }
      if (p === '/api/update/status' && m === 'GET') return sendJson(res, 200, updater.status());
      if (p === '/api/backup/export' && m === 'GET') {
        store.flush();
        const d = new Date(), z = (n) => String(n).padStart(2, '0');
        const name = `theologia-backup-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.json`;
        const body = JSON.stringify({ app: 'theologia-library', exportedAt: d.toISOString(), build: (() => { try { return require('./build.json').build; } catch { return ''; } })(), library: store.raw() });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      if (p === '/api/backup/import' && m === 'POST') {
        const b = await readBody(req);
        if (!b || b.app !== 'theologia-library' || !b.library) return sendJson(res, 400, { error: '이 앱의 백업 파일이 아닙니다.' });
        try { return sendJson(res, 200, { library: store.restore(b.library) }); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      if (p === '/api/settings' && m === 'GET') return sendJson(res, 200, settings.status());
      if (p === '/api/settings' && m === 'PUT') { settings.save(await readBody(req)); return sendJson(res, 200, settings.status()); }

      if (p === '/api/readlog/open' && m === 'POST') { const b = await readBody(req); return sendJson(res, 200, { ok: rlog.open(String(b.fileId || '')) }); }
      if (p === '/api/readlog/tick' && m === 'POST') { const b = await readBody(req); return sendJson(res, 200, { ok: rlog.tick(String(b.fileId || ''), b.secs) }); }
      if (p === '/api/readlog' && m === 'GET') { const u = url.searchParams; return sendJson(res, 200, rlog.range(/^\d{4}-\d{2}-\d{2}$/.test(u.get('from') || '') ? u.get('from') : '', /^\d{4}-\d{2}-\d{2}$/.test(u.get('to') || '') ? u.get('to') : '')); }
      if (p === '/api/yes24/test' && m === 'POST') {
        const b = await readBody(req); const k = (typeof b.key === 'string' && b.key.trim()) || process.env.YES24_API_KEY || '';
        return sendJson(res, 200, await yes24Test(k));
      }
      if (p === '/api/bookstores/search' && m === 'GET') {
        try { return sendJson(res, 200, await L.searchBookstores({ query: Object.fromEntries(url.searchParams) })); }
        catch { return sendJson(res, 502, { query: url.searchParams.get('query') ?? '', candidates: [], errors: ['서점 검색 중 오류가 발생했습니다.'] }); }
      }

      if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });

      // 정적 파일 + SPA 폴백
      let target = path.join(publicDir, decodeURIComponent(p));
      if (!target.startsWith(publicDir)) { res.writeHead(403); return res.end(); }
      let stat = null; try { stat = fs.statSync(target); } catch {}
      if (!stat || !stat.isFile()) target = indexHtml;
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': p.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache' });
      fs.createReadStream(target).pipe(res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) sendJson(res, 500, { error: '서버 오류가 발생했습니다.' }); else res.end();
    }
  });
  server.on('close', () => { store.flush(); hl.flush(); rlog.flush(); indexer.close(); search.close(); });
  server.flushStore = () => store.flush();
  return server;
}

module.exports = { createServer };
