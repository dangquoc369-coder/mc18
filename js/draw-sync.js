/**
 * draw-sync.js - Đồng bộ bản vẽ giữa các thiết bị KHÔNG cần server.
 * Mã = JSON nén gzip + base64. Gộp theo id + updatedAt, có "bia mộ" cho hình đã xoá.
 */
const DrawSync = (function () {
  const TOMB_TTL = 90 * 24 * 3600 * 1000;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // ===== Phiên bản hình (PHẢI giống hệt worker) =====
const stable = (v) => {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined)
    .map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
};
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const hashOf = (d) => { const { updatedAt, ...r } = d; return hash(stable(r)); };
const verOf = (d) => (d.updatedAt || 0) + '.' + hashOf(d);
const isNewer = (r, l) => {
  const a = r.updatedAt || 0, b = l.updatedAt || 0;
  return a !== b ? a > b : hashOf(r) > hashOf(l);
};

// Hình cũ chưa có id: id XÁC ĐỊNH theo nội dung -> mọi máy ra cùng id, không bị nhân đôi
function fixLegacyIds(list) {
  let fixed = false;
  const seen = {};
  list.forEach((d) => {
    if (d && !d.id) {
      const base = 'L' + hashOf(d);
      const n = (seen[base] = (seen[base] || 0) + 1);
      d.id = n > 1 ? base + '_' + n : base;
      d.updatedAt = 1;
      fixed = true;
    }
  });
  return fixed;
}

  const b64 = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };

  async function pack(obj) {
    let bytes = new TextEncoder().encode(JSON.stringify(obj));
    let tag = 'DQD0:';
    if ('CompressionStream' in window) {
      const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
      bytes = new Uint8Array(await new Response(cs).arrayBuffer());
      tag = 'DQD1:';
    }
    return tag + b64(bytes);
  }

  async function unpack(text) {
    text = String(text || '').trim();
    const tag = text.slice(0, 5);
    if (tag !== 'DQD0:' && tag !== 'DQD1:') throw new Error('Mã không hợp lệ');
    let bytes = Uint8Array.from(atob(text.slice(5).replace(/\s/g, '')), (c) => c.charCodeAt(0));
    if (tag === 'DQD1:') {
      const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      bytes = new Uint8Array(await new Response(ds).arrayBuffer());
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function flushPanes() {
    window.dispatchEvent(new Event('pagehide')); // drawing.js lắng nghe sự kiện này để lưu ngay
  }

  function eachSymbol(fn) {
    const dp = `dqt:${LocalStore.ns()}:drawings:`;
    const tp = `dqt:${LocalStore.ns()}:drawings_del:`;
    const syms = new Set();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(dp)) syms.add(k.slice(dp.length));
      else if (k.startsWith(tp)) syms.add(k.slice(tp.length));
    }
    syms.forEach(fn);
  }

    function buildPayload() {
    flushPanes();
    const payload = { app: 'DQDraw', v: 1, ns: LocalStore.ns(), t: Date.now(), drawings: {}, deleted: {} };
    eachSymbol((sym) => {
      const list = LocalStore.read('drawings:' + sym, []) || [];
      if (fixLegacyIds(list)) LocalStore.write('drawings:' + sym, list);
      if (list.length) payload.drawings[sym] = list;
      const del = LocalStore.read('drawings_del:' + sym, {}) || {};
      if (Object.keys(del).length) payload.deleted[sym] = del;
    });
    return payload;
  }

  async function exportCode() {
    const payload = buildPayload();
    const count = Object.values(payload.drawings).reduce((n, a) => n + a.length, 0);
    return { code: await pack(payload), count };
  }

  function merge(payload, replace) {
    if (!payload || payload.app !== 'DQDraw') throw new Error('Mã không hợp lệ');
    const ns = LocalStore.ns();
    if (payload.ns !== ns) {
      throw new Error(`Mã này của tài khoản "${payload.ns}", máy này đang dùng "${ns}".`);
    }
    flushPanes();
    const stat = { added: 0, updated: 0, removed: 0 };
    const now = Date.now();
    const syms = new Set([...Object.keys(payload.drawings || {}), ...Object.keys(payload.deleted || {})]);
    if (replace) eachSymbol((s) => syms.add(s));

    syms.forEach((sym) => {
      const local = replace ? [] : (LocalStore.read('drawings:' + sym, []) || []);
      const del = replace ? {} : { ...(LocalStore.read('drawings_del:' + sym, {}) || {}) };
      const delR = (payload.deleted && payload.deleted[sym]) || {};
      Object.keys(delR).forEach((id) => { del[id] = Math.max(del[id] || 0, delR[id]); });

      const map = new Map();
      fixLegacyIds(local);
      local.forEach((d) => { if (d) map.set(d.id, d); });
      ((payload.drawings && payload.drawings[sym]) || []).forEach((r) => {
        if (!r || !r.id) return;
        const l = map.get(r.id);
        if (!l) {
          if ((del[r.id] || 0) < (r.updatedAt || 0) || !del[r.id]) { map.set(r.id, r); stat.added++; }
        } else if (isNewer(r, l)) {
          map.set(r.id, r); stat.updated++;
        }
      });
      // Hình nào có bia mộ mới hơn hoặc bằng bản sửa cuối thì bị xoá
      [...map.values()].forEach((d) => {
        if (del[d.id] && del[d.id] >= (d.updatedAt || 0)) { map.delete(d.id); stat.removed++; }
      });
      Object.keys(del).forEach((id) => { if (now - del[id] > TOMB_TTL) delete del[id]; });

    const sorted = [...map.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
      LocalStore.write('drawings:' + sym, sorted);
      LocalStore.write('drawings_del:' + sym, del);
    });
    return stat;
  }

    // ===== TỰ ĐỘNG ĐỒNG BỘ QUA WORKER (delta) =====
  const WORKER = 'https://dq-tracker-push.quocngyendanght.workers.dev';
  const AUTO_KEY = 'draw_autosync';
  const SHADOW_KEY = 'draw_sync_shadow'; // { d:{sym:{id:ver}}, t:{sym:{id:ts}} } = phần server đã xác nhận
  let syncing = false, lastSync = 0, pushTimer = null, changeCounter = 0;

  const autoOn = () => LocalStore.read(AUTO_KEY, true) !== false;
  const setStatus = (t) => { const el = document.getElementById('dsAutoMsg'); if (el) el.textContent = t; };
  const cl = (o) => JSON.parse(JSON.stringify(o));

  function localDigest() {
    const rows = [];
    eachSymbol((sym) => (LocalStore.read('drawings:' + sym, []) || []).forEach((d) => {
      if (d && d.id) rows.push(sym + '/' + d.id + ':' + verOf(d));
    }));
    rows.sort();
    return hash(rows.join('|')) + '.' + rows.length;
  }

  // known = trạng thái máy này đang có; push = chỉ phần khác với shadow
  function buildDelta(full) {
    flushPanes();
    const shadow = full ? { d: {}, t: {} } : (LocalStore.read(SHADOW_KEY, null) || { d: {}, t: {} });
    const knownLocal = { d: {}, t: {} };
    const push = { drawings: {}, deleted: {} };
    let pushed = 0;
    eachSymbol((sym) => {
      const list = LocalStore.read('drawings:' + sym, []) || [];
      if (fixLegacyIds(list)) LocalStore.write('drawings:' + sym, list);
      const sd = (shadow.d || {})[sym] || {};
      list.forEach((d) => {
        if (!d || !d.id) return;
        const v = verOf(d);
        (knownLocal.d[sym] = knownLocal.d[sym] || {})[d.id] = v;
        if (sd[d.id] !== v) { (push.drawings[sym] = push.drawings[sym] || []).push(d); pushed++; }
      });
      const del = LocalStore.read('drawings_del:' + sym, {}) || {};
      const st = (shadow.t || {})[sym] || {};
      Object.keys(del).forEach((id) => {
        (knownLocal.t[sym] = knownLocal.t[sym] || {})[id] = del[id];
        if (st[id] !== del[id]) { (push.deleted[sym] = push.deleted[sym] || {})[id] = del[id]; pushed++; }
      });
    });
    return { knownLocal, known: full ? { d: {}, t: {} } : knownLocal, push, pushed };
  }

  function saveShadow(knownLocal, data) {
    const sh = { d: cl(knownLocal.d), t: cl(knownLocal.t) };
    const up = data.upsert || {}, dl = data.deleted || {};
    Object.keys(up).forEach((sym) => {
      const m = new Map((LocalStore.read('drawings:' + sym, []) || []).filter(Boolean).map((x) => [x.id, verOf(x)]));
      up[sym].forEach((r) => {
        if (m.get(r.id) === verOf(r)) (sh.d[sym] = sh.d[sym] || {})[r.id] = m.get(r.id);
      });
    });
    Object.keys(dl).forEach((sym) => Object.keys(dl[sym]).forEach((id) => {
      if (sh.d[sym]) delete sh.d[sym][id];
      (sh.t[sym] = sh.t[sym] || {})[id] = dl[sym][id];
    }));
    LocalStore.write(SHADOW_KEY, sh);
  }

  async function syncNow({ silent, full } = {}) {
    const ns = LocalStore.ns();
    if (ns === 'guest') { if (!silent) setStatus('Cần đăng nhập tài khoản (👤) để đồng bộ.'); return null; }
    if (syncing) return null;
    syncing = true;
    const counterBefore = changeCounter;
    let result = null, retryFull = false;
    try {
      const { known, knownLocal, push, pushed } = buildDelta(!!full);
      const res = await fetch(`${WORKER}/api/drawings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: ns, v: 2, full: !!full, known, push }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
      if (data.v !== 2) throw new Error('Worker chưa được cập nhật (cần deploy bản mới)');

      const st = merge({ app: 'DQDraw', ns, drawings: data.upsert || {}, deleted: data.deleted || {} }, false);
      saveShadow(knownLocal, data);
      lastSync = Date.now();
      if (st.added || st.updated || st.removed) DrawingModule.reloadAll();

      // Kiểm chứng: sau sync, mã băm của máy phải = mã băm của server
      if (changeCounter === counterBefore && localDigest() !== data.digest) {
        if (!full) retryFull = true;                       // lệch -> đồng bộ đầy đủ 1 lần để sửa
        else setStatus('Cảnh báo: dữ liệu vẫn lệch so với máy chủ, hãy thử "Đồng bộ ngay" lần nữa.');
      }

      if (!retryFull) {
        setStatus('Đã đồng bộ lúc ' + new Date().toLocaleTimeString('vi-VN') +
          ` (↑${pushed} gửi, ↓+${st.added} mới, ${st.updated} sửa, ${st.removed} xoá)`);
      }
      result = st;
    } catch (e) {
      console.warn('[DrawSync]', e);
      if (!silent) setStatus('Lỗi đồng bộ: ' + (e.message || e));
    } finally {
      syncing = false;
    }
    if (retryFull) return syncNow({ silent, full: true });
    return result;
  }

  // Vẽ/sửa/xoá xong 20s -> tự đẩy lên (gộp nhiều thao tác thành 1 lần)
  window.addEventListener('drawing:changed', () => {
    changeCounter++;
    if (!autoOn()) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => syncNow({ silent: true }), 20000);
  });
  // Mở lại app / chuyển tab -> kéo bản mới; ẩn app -> đẩy lên
  document.addEventListener('visibilitychange', () => {
    if (!autoOn()) return;
    if (document.visibilityState === 'visible') {
      if (Date.now() - lastSync > 15000) syncNow({ silent: true });
    } else {
      clearTimeout(pushTimer);
      syncNow({ silent: true });
    }
  });
  // Vừa mở app
  setTimeout(() => { if (autoOn()) syncNow({ silent: true }); }, 2500);

  function mountUI() {
    const panel = document.getElementById('backupPanel');
    if (!panel) { setTimeout(mountUI, 300); return; }
    if (document.getElementById('dsCopyBtn')) return;

    const box = document.createElement('div');
    box.innerHTML = `
      <div class="ms-row" style="font-weight:600;margin-top:6px">Đồng bộ bản vẽ giữa các máy</div>
      <div class="ms-row ms-muted" style="line-height:1.5">
        Máy A: bấm <b>Sao chép mã</b>. Máy B (cùng tên đăng nhập): dán vào ô dưới rồi bấm <b>Gộp</b>.
        iPhone/iPad/Mac cùng Apple ID có thể copy ở máy này, dán thẳng ở máy kia.
      </div>
      <div class="ms-row" style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="alert-remove-btn" id="dsCopyBtn">Sao chép mã</button>
        <button type="button" class="alert-remove-btn" id="dsShareBtn">Chia sẻ</button>
      </div>
      <div class="ms-row">
        <textarea id="dsInput" placeholder="Dán mã bản vẽ vào đây..." style="width:100%;min-height:56px;box-sizing:border-box;border-radius:6px;padding:6px;background:transparent;color:inherit;border:1px solid rgba(128,128,128,.4)"></textarea>
      </div>
      <div class="ms-row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button type="button" class="alert-remove-btn" id="dsMergeBtn">Gộp</button>
        <label class="ms-muted" style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="dsReplace"> Thay thế hoàn toàn</label>
      </div>
      <div class="ms-row ms-muted" id="dsMsg"></div>`;
    panel.appendChild(box);

        const auto = document.createElement('div');
    auto.innerHTML = `
      <div class="ms-row" style="font-weight:600;margin-top:10px">Tự động đồng bộ (qua máy chủ)</div>
      <div class="ms-row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <label class="ms-muted" style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="dsAutoChk"> Tự động</label>
        <button type="button" class="alert-remove-btn" id="dsNowBtn">Đồng bộ ngay</button>
      </div>
      <div class="ms-row ms-muted" id="dsAutoMsg"></div>`;
    panel.appendChild(auto);
    const chk = auto.querySelector('#dsAutoChk');
    chk.checked = autoOn();
    chk.addEventListener('change', () => { LocalStore.write(AUTO_KEY, chk.checked); });
    auto.querySelector('#dsNowBtn').addEventListener('click', () => syncNow());

    const msg = (t) => { box.querySelector('#dsMsg').textContent = t; };

    box.querySelector('#dsCopyBtn').addEventListener('click', async () => {
      try {
        const { code, count } = await exportCode();
        try { await navigator.clipboard.writeText(code); msg(`Đã sao chép ${count} hình. Sang máy kia dán vào ô và bấm Gộp.`); }
        catch (e) { box.querySelector('#dsInput').value = code; msg('Không tự copy được: hãy chọn tất cả ô bên dưới rồi sao chép.'); }
      } catch (e) { msg('Lỗi: ' + (e.message || e)); }
    });

    box.querySelector('#dsShareBtn').addEventListener('click', async () => {
      try {
        const { code } = await exportCode();
        if (navigator.share) await navigator.share({ title: 'Bản vẽ TradingPro', text: code });
        else { await navigator.clipboard.writeText(code); msg('Thiết bị không hỗ trợ chia sẻ, đã sao chép mã.'); }
      } catch (e) { if (e && e.name !== 'AbortError') msg('Lỗi: ' + (e.message || e)); }
    });

    box.querySelector('#dsMergeBtn').addEventListener('click', async () => {
      try {
        const replace = box.querySelector('#dsReplace').checked;
        if (replace && !confirm('Xoá toàn bộ bản vẽ trên máy này và thay bằng bản từ mã?')) return;
        const st = merge(await unpack(box.querySelector('#dsInput').value), replace);
        alert(`Đã gộp: +${st.added} mới, ${st.updated} cập nhật, ${st.removed} xoá. Ứng dụng sẽ tải lại.`);
        location.reload();
      } catch (e) { msg('Lỗi: ' + (e.message || e)); }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountUI);
  else mountUI();

    return { exportCode, merge, syncNow, fixLegacyIds };
})();