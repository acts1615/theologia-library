#!/usr/bin/env node
// 서점 재매칭 도구 — 정리한 검색어 CSV를 읽어 카카오 → 예스24 → 국립중앙도서관 순으로 찾고,
// 등급(A 승인 권장 / B 확인 필요 / C 후보 중 선택 / D 기각 권장)을 붙인 CSV를 만든다.
// 앱 데이터(library.json 등)는 건드리지 않는다. 키는 <data>/settings.json 에서 읽는다.
//
//   node tools/rematch.js --in 서점_재검색_대상.csv --out 서점_재검색_결과.csv --data "<포터블 폴더>\data" [--limit 3000] [--probe]
//
// --probe : 첫 행으로 세 서점의 원본 응답을 probe-*.json 으로 저장하고 끝낸다(응답 모양 확인용).
// 이미 결과 파일에 있는 앱 책 ID는 건너뛴다(중단했다 다시 돌려도 이어서 진행).
'use strict';
const fs = require('fs'), path = require('path');
const L = require('../logic.js');

// ---------- CSV ----------
function parseCsv(t) {
  t = t.replace(/^﻿/, ''); const rows = []; let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { r.push(c); c = ''; }
    else if (ch === '\n') { r.push(c.replace(/\r$/, '')); rows.push(r); r = []; c = ''; } else c += ch;
  }
  if (c || r.length) { r.push(c.replace(/\r$/, '')); rows.push(r); }
  return rows.filter((x) => x.length > 1 || x[0]);
}
const esc = (v) => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };

// ---------- 채점 (분류 결과 CSV를 만들 때 쓴 규칙과 같다) ----------
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const nums = (s) => (String(s || '').normalize('NFKC').replace(/(\d+)\s*[~\-–]\s*(\d+)/g, '$1-$2').match(/\d+(?:-\d+)?/g) || []);
const toks = (s) => (String(s || '').normalize('NFKC').toLowerCase().match(/[가-힣a-z]{2,}/g) || []);
function ratio(a, b) { // 순서 있는 부분 일치 비율(difflib 비슷)
  if (!a || !b) return 0; const m = a.length, n = b.length; let prev = new Array(n + 1).fill(0), best = 0, matched = 0;
  // 최장 공통 부분열 대신 간단히 LCS 길이로 2*lcs/(m+n)
  for (let i = 1; i <= m; i++) { const cur = new Array(n + 1).fill(0); for (let j = 1; j <= n; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); prev = cur; }
  matched = prev[n]; return (2 * matched) / (m + n);
}
function score(q, ct) {
  const a = norm(q), b = norm(ct); let r = ratio(a, b);
  const tc = toks(ct), tq = toks(q);
  if (tc.length >= 2 && tc.every((t) => a.includes(t))) r = Math.max(r, 0.93);
  if (tq.length >= 2 && tq.every((t) => b.includes(t)) && b.length <= a.length * 1.6) r = Math.max(r, 0.9);
  return r;
}
const sameAuth = (x, y) => { const f = (z) => String(z || '').replace(/[^\p{L}\p{N}]+/gu, ''); const a = f(x), b = f(y); return a === b || (a && b && (a.includes(b) || b.includes(a))); };
function judge(q, cands) {
  cands = cands.filter((c) => c && c.title);
  if (!cands.length) return null;
  const L2 = cands.map((c) => { const nq = nums(q), nc = nums(c.title); const ok = JSON.stringify(nq) === JSON.stringify(nc) || (nq.length > 0 && nq.every((x) => nc.includes(x))) || (!nq.length && !nc.length); return { c, s: score(q, c.title), ok }; })
    .sort((x, y) => (y.s + 0.1 * y.ok) - (x.s + 0.1 * x.ok));
  const b = L2[0], fl = [], nq = norm(q);
  const amb = L2.slice(1).filter((e) => e.s >= b.s - 0.03 && e.ok && !sameAuth(e.c.author, b.c.author));
  if (/[぀-ヿ]/.test(b.c.title) && !/[぀-ヿ]/.test(q)) fl.push('일본어 책');
  if (nq.length <= 4) fl.push('제목 짧음'); if (!b.ok) fl.push('권수 불일치'); if (amb.length) fl.push('저자 다른 같은 제목 후보');
  let t;
  if (fl.includes('일본어 책') || b.s < 0.45) t = 'D 기각 권장'; else if (amb.length) t = 'C 후보 중 선택';
  else if (b.s >= 0.88 && b.ok && nq.length > 4) t = 'A 승인 권장'; else if (b.s >= 0.45 && b.ok) t = 'B 확인 필요'; else t = 'D 기각 권장';
  return { tier: t, best: b, flags: fl, others: L2.slice(1, 3) };
}

// ---------- 서점 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function kakao(q) {
  const f = await L.searchBookstores({ query: { query: q } });
  if (f.errors.length && !f.candidates.some((c) => c.sourceStatus === 'live')) throw new Error(f.errors[0]);
  return f.candidates.filter((c) => c.provider === 'kakao' && c.sourceStatus === 'live').map((c) => ({ ...c, src: '카카오' }));
}
function pickArr(payload, keys) { // 응답 모양을 몰라도, 제목 비슷한 키를 가진 객체 배열을 찾는다
  const seen = new Set(), qu = [payload];
  while (qu.length) { const x = qu.shift(); if (!x || typeof x !== 'object' || seen.has(x)) continue; seen.add(x);
    if (Array.isArray(x)) { const f = x.find((r) => r && typeof r === 'object' && keys.some((k) => k in r)); if (f) return x; }
    for (const v of Object.values(x)) qu.push(v); }
  return [];
}
const first = (o, ks) => { for (const k of ks) if (o[k] != null && String(o[k]).trim()) return String(o[k]).replace(/<[^>]+>/g, '').trim(); return ''; };
async function yes24(q, probe) {
  const key = process.env.YES24_API_KEY; if (!key) return [];
  const url = (process.env.YES24_API_BASE_URL || 'https://apis.yes24.com') + '/v1/goods/itemList?query=' + encodeURIComponent(q) + '&pageSize=5';
  const r = await fetch(url, { headers: { 'X-Api-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (r.status === 429) { await sleep(+(r.headers.get('retry-after') || 2) * 1000); throw new Error('예스24 429'); }
  if (r.status === 404) return [];
  if (!r.ok) { const b = await r.text().catch(() => ''); if (/SEARCH_001/.test(b)) return []; throw new Error('예스24 ' + r.status); }
  const j = await r.json(); if (probe) probe.yes24 = j;
  return pickArr(j, ['goodsName', 'title', 'itemName', 'name']).map((o) => ({ src: '예스24', title: first(o, ['goodsName', 'title', 'itemName', 'name']), author: first(o, ['author', 'authors', 'authorName']), publisher: first(o, ['publisher', 'pubName', 'company', 'publisherName']), isbn: first(o, ['isbn13', 'isbn', 'ISBN']), productUrl: first(o, ['url', 'link', 'goodsUrl', 'productUrl']) }));
}
async function nl(q, probe) {
  const key = process.env.NL_CERT_KEY; if (!key) return [];
  const u = new URL('https://www.nl.go.kr/seoji/SearchApi.do');
  u.searchParams.set('cert_key', key); u.searchParams.set('result_style', 'json'); u.searchParams.set('page_no', '1'); u.searchParams.set('page_size', '5'); u.searchParams.set('title', q);
  const r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('국립중앙도서관 ' + r.status);
  let j; try { j = await r.json(); } catch { return []; } if (probe) probe.nl = j;
  return pickArr(j, ['TITLE', 'EA_ISBN']).map((o) => ({ src: '국립중앙도서관', title: first(o, ['TITLE']), author: first(o, ['AUTHOR']), publisher: first(o, ['PUBLISHER']), isbn: first(o, ['EA_ISBN']), productUrl: '' }));
}
const dedupe = (a) => { const s = new Set(); return a.filter((c) => { const k = (c.isbn || c.title) + '|' + c.src; if (s.has(k)) return false; s.add(k); return true; }); };

async function matchOne(q, probe) {
  const log = []; let pool = [], res = null;
  const stages = [['카카오', () => kakao(q)], ['예스24', () => yes24(q, probe)], ['국립중앙도서관', () => nl(q, probe)]];
  for (const [name, fn] of stages) {
    try { pool = dedupe(pool.concat(await fn())); } catch (e) { log.push(name + ': ' + e.message); if (/한도|429/.test(e.message) && name === '카카오') throw e; }
    await sleep(220);
    res = judge(q, pool);
    if (res && res.tier.startsWith('A')) break;
  }
  return { res, log };
}

function loadKeys(dataDir) {
  for (const d of [path.dirname(dataDir), dataDir]) { try { const o = JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8'));
    for (const k of ['KAKAO_REST_API_KEY', 'YES24_API_KEY', 'NL_CERT_KEY']) if (typeof o[k] === 'string' && o[k].trim()) process.env[k] = o[k].trim(); } catch {} }
}

async function main() {
  const a = process.argv.slice(2), arg = (n, d) => { const i = a.indexOf('--' + n); return i < 0 ? d : (a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : true); };
  const inF = arg('in'), outF = arg('out', 'rematch-result.csv'), data = arg('data'), limit = +arg('limit', 1e9), probeMode = !!arg('probe', false);
  if (!inF) { console.error('사용법: node tools/rematch.js --in 입력.csv --out 결과.csv --data <data 폴더> [--limit N] [--probe]'); process.exit(1); }
  if (data && data !== true) loadKeys(data);
  console.log('키:', ['KAKAO_REST_API_KEY', 'YES24_API_KEY', 'NL_CERT_KEY'].map((k) => k.split('_')[0] + (process.env[k] ? ' 있음' : ' 없음')).join(', '));
  const rows = parseCsv(fs.readFileSync(inF, 'utf8')); const H = rows[0], idx = (n) => H.indexOf(n);
  const iId = idx('앱 책 ID'), iQ = idx('정리한 검색어'), iAu = idx('저자 단서'), iCat = idx('분류'), iPath = idx('현재 경로');
  const data2 = rows.slice(1);
  if (probeMode) { const pr = {}; const q = data2[0][iQ]; const k = await kakao(q).catch((e) => e.message); pr.kakao = k; await yes24(q, pr).catch((e) => (pr.yes24err = e.message)); await nl(q, pr).catch((e) => (pr.nlerr = e.message)); fs.writeFileSync('probe.json', JSON.stringify({ q, ...pr }, null, 1)); console.log('probe.json 저장 (검색어:', q + ')'); return; }
  const done = new Set(); const header = ['등급', '앱 책 ID', '검색어', '저자 단서', '분류', '현재 경로', '출처', '서점 제목', '서점 저자', '서점 출판사', 'ISBN', '링크', '제목 유사도', '주의 표시', '다른 후보', '오류'];
  if (fs.existsSync(outF)) { for (const r of parseCsv(fs.readFileSync(outF, 'utf8')).slice(1)) done.add(r[1]); } else fs.writeFileSync(outF, '﻿' + header.map(esc).join(',') + '\n');
  let n = 0, cnt = {};
  for (const r of data2) {
    const id = r[iId]; if (done.has(id)) continue; if (n >= limit) break; n++;
    let q = r[iQ]; let out;
    { const m = /^(\d+)\s/.exec(r[iAu] || ''); if (m && !/\d/.test(q)) q += ' ' + m[1]; }   // '기독교 강요 -1 문병호' 처럼 권 번호가 저자 칸으로 밀린 경우
    if ((q.match(/\(/g) || []).length !== (q.match(/\)/g) || []).length) q = q.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    try {
      const { res, log } = await matchOne(q);
      if (!res) out = ['D 기각 권장', id, q, r[iAu], r[iCat], r[iPath], '', '', '', '', '', '', '', '결과 없음', '', log.join(' / ')];
      else { const b = res.best.c; out = [res.tier, id, q, r[iAu], r[iCat], r[iPath], b.src, b.title, b.author, b.publisher, b.isbn, b.productUrl, res.best.s.toFixed(2), res.flags.join(' · '), res.others.map((e) => `${e.c.title} / ${e.c.author} / ${e.c.publisher} / ${e.c.isbn}`).join(' || '), log.join(' / ')]; }
    } catch (e) { console.error('중단:', e.message, '— 결과는 저장됐으니 다시 실행하면 이어서 합니다.'); break; }
    fs.appendFileSync(outF, out.map(esc).join(',') + '\n'); cnt[out[0]] = (cnt[out[0]] || 0) + 1;
    if (n % 25 === 0) console.log(n, JSON.stringify(cnt));
  }
  console.log('끝:', n, '건 처리', JSON.stringify(cnt), '→', outF);
}
module.exports = { judge, score, parseCsv, matchOne };
if (require.main === module || process.env.REMATCH_FORCE) main();
