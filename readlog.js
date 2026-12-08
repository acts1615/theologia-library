// 독서 기록: 날짜별로 어떤 파일을 얼마나 읽었는지 data/readlog.json 에 쌓는다. (책 파일은 건드리지 않는다)
// days['YYYY-MM-DD'][fileId] = { s: 읽은 초, o: 연 횟수, w: 작품 id, t: 제목(작품이 지워져도 보이게), a: 저자, b: 처음 기록 방식('log'|'past') }
'use strict';
const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MAX_TICK = 120; // 한 번에 인정하는 최대 초(조작이 없을 때 시계만 가는 것을 막는다)

function createReadlog({ dataDir, store }) {
  const file = path.join(dataDir, 'readlog.json');
  let state = { v: 1, backfilled: false, days: {} };
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && j.days && typeof j.days === 'object') state = { v: 1, backfilled: !!j.backfilled, days: j.days }; } catch {}
  let timer = null;
  function flush() {
    clearTimeout(timer); timer = null;
    try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, file); } catch (e) { console.error('readlog save failed:', e.message); }
  }
  const touch = () => { clearTimeout(timer); timer = setTimeout(flush, 2000); };

  function entry(fid, day, how) {
    const f = store.fileById(fid); if (!f) return null;
    const w = store.workById(f.workId);
    const d = state.days[day] || (state.days[day] = {});
    const e = d[fid] || (d[fid] = { s: 0, o: 0, b: how || 'log' });
    e.w = f.workId; e.t = w ? w.title : (e.t || f.name); e.a = w ? w.author || '' : (e.a || '');
    return e;
  }
  // 파일을 열었다: 그날 '읽은 날'로 친다.
  function open(fid, now = new Date()) { const e = entry(fid, dayOf(now)); if (!e) return false; e.o = (e.o || 0) + 1; touch(); return true; }
  // 읽는 중이다: secs 초를 더한다.
  function tick(fid, secs, now = new Date()) {
    const s = Math.max(0, Math.min(MAX_TICK, Math.round(Number(secs) || 0))); if (!s) return false;
    const e = entry(fid, dayOf(now)); if (!e) return false; e.s = (e.s || 0) + s; touch(); return true;
  }
  // 기록을 시작하기 전에 읽은 흔적: 파일마다 마지막으로 연 날을 하루씩 적어 둔다. (시간은 모른다)
  function backfill() {
    if (state.backfilled) return 0; let n = 0;
    for (const f of store.raw().files || []) {
      if (!f.lastReadAt) continue; const d = new Date(f.lastReadAt); if (isNaN(d)) continue;
      const day = dayOf(d); if (state.days[day] && state.days[day][f.id]) continue;
      if (entry(f.id, day, 'past')) n++;
    }
    state.backfilled = true; touch(); return n;
  }
  // 기간을 모아서 돌려준다. from/to 는 'YYYY-MM-DD' (양끝 포함)
  function range(from, to) {
    const days = {};
    for (const [day, m] of Object.entries(state.days)) {
      if (from && day < from) continue; if (to && day > to) continue;
      const items = Object.entries(m).map(([fid, e]) => {
        const f = store.fileById(fid); const w = f ? store.workById(f.workId) : null;
        return { fileId: fid, workId: e.w, title: w ? w.title : e.t || '', author: w ? w.author || '' : e.a || '', coverUrl: w ? w.coverUrl || '' : '', secs: e.s || 0, opens: e.o || 0, past: e.b === 'past', exists: !!f };
      });
      // 같은 작품의 파일이 여럿이면 작품 하나로 합친다.
      const byW = new Map();
      for (const it of items) { const k = it.workId || it.fileId; const x = byW.get(k); if (x) { x.secs += it.secs; x.opens += it.opens; x.past = x.past && it.past; } else byW.set(k, { ...it }); }
      days[day] = [...byW.values()].sort((a, b) => b.secs - a.secs || b.opens - a.opens);
    }
    return { days };
  }
  return { open, tick, backfill, range, flush, dayOf };
}

module.exports = { createReadlog, dayOf };
