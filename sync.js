'use strict';
// 읽기 기록 동기화: 읽던 쪽과 책갈피만, 동기화 폴더(드롭박스·구글 드라이브 등)의 이름별 파일 하나에 합쳐 둔다.
// 같은 책인지는 경로가 아니라 파일 ‘지문’(크기 + 앞뒤 64KB 해시)으로 알아본다.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const CH = 65536;
const DAY = 86400000;
const fileName = (name) => `theologia-읽기기록-${String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim() || '나'}.json`;

async function fingerprint(file, size) {
  const fh = await fsp.open(file, 'r');
  try {
    const h = crypto.createHash('sha1'); h.update(size + ':');
    const buf = Buffer.alloc(CH);
    let r = await fh.read(buf, 0, CH, 0); h.update(buf.subarray(0, r.bytesRead));
    if (size > CH) { const pos = Math.max(CH, size - CH); r = await fh.read(buf, 0, CH, pos); h.update(buf.subarray(0, r.bytesRead)); }
    return h.digest('hex').slice(0, 24);
  } finally { await fh.close(); }
}

// 두 기록(읽던 쪽 + 책갈피)을 합친다. 읽던 쪽은 나중에 읽은 것, 책갈피는 쪽마다 가장 나중 행동(만들기/지우기)이 이긴다.
function mergeRec(a, b) {
  a = a || {}; b = b || {};
  const newer = (b.lastReadAt || '') > (a.lastReadAt || '') ? b : a;
  const out = { lastPage: newer.lastPage || 0, lastReadAt: newer.lastReadAt || null, pages: Math.max(a.pages || 0, b.pages || 0) };
  const ev = new Map();
  const put = (page, at, on) => { const cur = ev.get(page); if (!cur || at > cur.at || (at === cur.at && on)) ev.set(page, { at, on }); };
  for (const r of [a, b]) {
    for (const x of r.bm || []) put(x.page, x.at || '', true);
    for (const [p, at] of Object.entries(r.del || {})) put(Number(p), at, false);
  }
  out.bm = []; out.del = {}; const limit = new Date(Date.now() - 180 * DAY).toISOString();
  for (const [page, e] of ev) { if (e.on) out.bm.push({ page, at: e.at }); else if (e.at > limit) out.del[page] = e.at; }
  out.bm.sort((x, y) => x.page - y.page);
  return out;
}
const empty = (r) => !r || (!r.lastReadAt && !(r.bm && r.bm.length) && !Object.keys(r.del || {}).length);

function createSync({ store, getDir, getName }) {
  let running = false, last = null, timer = null, poke_ = null;

  async function ensureFps() {
    const files = store.syncFiles(); const found = new Map();
    let n = 0;
    for (const f of files) {
      if (f.missing || !f.path) continue;
      try {
        const st = await fsp.stat(f.path); const sig = st.size + ':' + Math.round(st.mtimeMs);
        if (f.fp && f.fpSig === sig) continue;
        found.set(f.id, { fp: await fingerprint(f.path, st.size), sig });
      } catch {}
      if (++n % 40 === 0) await new Promise((r) => setImmediate(r));
    }
    if (found.size) store.setFps(found);
  }

  async function run() {
    if (running) return last;
    const dir = getDir(); if (!dir) return (last = { ok: false, reason: '동기화 폴더를 정하지 않았습니다.', at: new Date().toISOString() });
    running = true;
    try {
      await fsp.mkdir(dir, { recursive: true });
      const file = path.join(dir, fileName(getName()));
      let remote = { v: 1, books: {} };
      try { const j = JSON.parse(await fsp.readFile(file, 'utf8')); if (j && typeof j.books === 'object') remote = j; }
      catch (e) { if (e.code !== 'ENOENT') throw new Error('동기화 파일을 읽지 못했습니다. 건드리지 않고 멈춥니다. (' + e.message + ')'); }
      await ensureFps();
      const local = new Map();
      for (const f of store.syncFiles()) if (f.fp && !local.has(f.fp)) local.set(f.fp, f); else if (f.fp && local.get(f.fp).missing && !f.missing) local.set(f.fp, f);
      const books = remote.books; const before = JSON.stringify(books);
      let pulled = 0, pushed = 0;
      for (const [fp, f] of local) {
        const mine = { lastPage: f.lastPage || 0, lastReadAt: f.lastReadAt || null, pages: f.pages || 0, bm: (f.bookmarks || []).map((b) => ({ page: b.page, at: b.at })), del: f.bmDel || {} };
        if (empty(mine) && empty(books[fp])) continue;
        const merged = mergeRec(mine, books[fp]);
        if (store.applySync(f.id, merged)) pulled++;
        books[fp] = merged;
      }
      const after = JSON.stringify(books);
      if (after !== before) {
        remote.v = 1; remote.updatedAt = new Date().toISOString(); remote.books = books;
        const tmp = file + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(remote)); await fsp.rename(tmp, file); pushed = 1;
      }
      return (last = { ok: true, at: new Date().toISOString(), pulled, pushed: !!pushed, books: Object.keys(books).length, file: path.basename(file) });
    } catch (e) { return (last = { ok: false, reason: String(e.message || e), at: new Date().toISOString() }); }
    finally { running = false; }
  }

  return {
    run,
    status: () => last || { ok: null },
    poke() { clearTimeout(poke_); poke_ = setTimeout(() => { if (getDir()) run(); }, 15000); },
    start() { if (timer) return; setTimeout(() => { if (getDir()) run(); }, 8000); timer = setInterval(() => { if (getDir()) run(); }, 60000); if (timer.unref) timer.unref(); },
    stop() { clearInterval(timer); timer = null; clearTimeout(poke_); },
  };
}
module.exports = { createSync, mergeRec, fingerprint, fileName };
