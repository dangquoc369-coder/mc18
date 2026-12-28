/**
 * ai-positions.js
 * SỔ LỆNH ĐANG CHẠY - do CODE quản lý, không tốn token, AI không sửa được.
 *  - Lệnh AI đồng ý (take / take_small) được khoá: entry, SL gốc, TP.
 *  - Mỗi mã chỉ 1 lệnh mỗi chiều. Tín hiệu cùng chiều về sau KHÔNG thay lệnh cũ;
 *    nếu giá vào đẹp hơn thì ghi lại ở "entry đẹp nhất".
 *  - Chỉ đóng khi chạm TP (mốc xa nhất) hoặc SL (đã dời theo cấu trúc khung trailing, chỉ siết).
 *  - Duyệt nến M5 theo thứ tự thời gian; cùng nến chạm cả SL và TP thì tính SL.
 * Phụ thuộc: LocalStore, fetchKlines, AiIndicators.trailSteps.
 */
const AiPositions = (function () {
  const KEY = 'ai_positions';
  const BAR = 300; // M5
  const PENDING_TTL = 3 * 86400; // lệnh chờ limit quá 3 ngày thì huỷ
  const TF_SEC = { M5: 300, M10: 600, M15: 900, M30: 1800, H1: 3600, H2: 7200, H4: 14400, H6: 21600, H8: 28800, H12: 43200, D1: 86400 };

  let book = null;
  const all = () => book || (book = LocalStore.read(KEY, {}) || {});
  const save = () => LocalStore.write(KEY, all());
  const of = (id) => all()[id] || (all()[id] = { open: [], closed: [], seeded: false });

  const dirOf = (p) => (p.side === 'buy' ? 1 : -1);
  const riskOf = (p) => Math.abs(p.entry - p.sl0);
  const rAt = (p, price) => Number(((dirOf(p) * (price - p.entry)) / riskOf(p)).toFixed(2));

  // Thời gian trong câu cược: đếm số nến M5 đã chạy sau khi khớp (không tính giờ nghỉ). Chỉ cảnh báo, KHÔNG đóng lệnh.
  const STALL = { bars: 12, mfe: 0.5 }; // giá trị khởi điểm, tự kiểm lại bằng kết quả thật
  const heldBars = (p) => Math.floor(((p.m5 || 0) * BAR) / (TF_SEC[p.tf] || 3600));
  const stalled = (p) => !!p.filled && heldBars(p) >= STALL.bars && p.mfe < STALL.mfe;

  /** Nhận các setup của một lần phân tích. Trả về lệnh vừa mở. */
  function register(id, orders, atMs) {
    const b = of(id);
    const at = Math.floor(atMs / 1000);
    const opened = [];
    (orders || []).forEach((o) => {
      if (o.verdict !== 'take' && o.verdict !== 'take_small') return;
      const tps = (o.targets || []).slice().sort((x, y) => x.r - y.r);
      if (!tps.length || !o.entry || !o.sl || o.entry === o.sl) return;
      const cur = b.open.find((p) => p.side === o.side);
      if (cur) {
        const better = o.side === 'buy' ? o.entry < cur.best.entry : o.entry > cur.best.entry;
        const sameSide = o.side === 'buy' ? o.entry > cur.sl : o.entry < cur.sl;
        if (better && sameSide) cur.best = { entry: o.entry, at };
        return;
      }
      // setup y hệt vừa đóng (cùng SL gốc) thì không mở lại
      if (b.closed.some((p) => p.setup === o.id && p.sl0 === o.sl)) return;
      const pos = {
        key: `${o.id}@${at}`, setup: o.id, side: o.side, tf: o.entry_tf, grade: o.grade,
        entry: o.entry, sl0: o.sl, sl: o.sl, tps: tps.map((t) => ({ price: t.price, r: t.r })),
        tp: tps[tps.length - 1].price, trailTf: (o.trail && o.trail.tf) || o.entry_tf,
        openedAt: at, filled: o.type !== 'limit', checkedTo: Math.ceil(at / BAR) * BAR, trailTo: at,
        best: { entry: o.entry, at }, last: o.entry, mfe: 0,
      };
      b.open.push(pos);
      opened.push(pos);
    });
    return opened;
  }

  /**
   * Cho 1 lệnh chạy qua các nến M5 mới. steps = [{t, level}] mức trailing theo nến khung trail đã đóng.
   * Trả về null nếu còn chạy, ngược lại { res, exit, closedAt }.
   */
  function advance(p, bars, steps) {
    const d = dirOf(p);
    const queue = (steps || []).slice().sort((a, b) => a.t - b.t);
    for (const bar of bars) {
      if (bar.time < p.checkedTo) continue;
      while (queue.length && queue[0].t <= bar.time) {
        const s = queue.shift();
        if (p.filled && d * (s.level - p.sl) > 0) p.sl = Number(s.level.toFixed(2)); // chỉ siết, không nới
      }
      const worst = d === 1 ? bar.low : bar.high;
      const best = d === 1 ? bar.high : bar.low;
      p.checkedTo = bar.time;
      p.last = bar.close;
      if (p.filled && bar.time > (p.counted || 0)) { p.m5 = (p.m5 || 0) + 1; p.counted = bar.time; }
      if (!p.filled) {
        if (bar.low <= p.entry && bar.high >= p.entry) p.filled = true;
        else if (d * (best - p.tp) >= 0 || bar.time - p.openedAt > PENDING_TTL) return { res: 'huy', exit: null, closedAt: bar.time };
        else continue;
        if (d * (worst - p.sl) <= 0) return { res: 'sl', exit: p.sl, closedAt: bar.time };
        continue; // nến khớp lệnh: chưa tính lãi vì không biết thứ tự trong nến
      }
      if (d * (worst - p.sl) <= 0) return { res: 'sl', exit: p.sl, closedAt: bar.time };
      p.mfe = Math.max(p.mfe, rAt(p, best));
      if (d * (best - p.tp) >= 0) return { res: 'tp', exit: p.tp, closedAt: bar.time };
    }
    // mức trailing mới nhất (nến khung trail vừa đóng, chưa có nến M5 sau đó)
    queue.forEach((s) => { if (p.filled && d * (s.level - p.sl) > 0 && d * (p.last - s.level) > 0) p.sl = Number(s.level.toFixed(2)); });
    return null;
  }

  const busy = {};
  /** Cập nhật mọi lệnh đang mở của 1 mã. Trả về { closed: [...], moved: [...] }. */
  async function update(id) {
    const symbol = id.split('#')[0]; // 'XAUUSD#som' = sổ Vào sớm của XAUUSD
    const out = { closed: [], moved: [] };
    if (busy[id]) return out;
    busy[id] = true;
    try {
      const b = of(id);
      for (const p of b.open.slice()) {
        const now = Math.floor(Date.now() / 1000);
        const need = Math.min(5000, Math.max(100, Math.ceil((now - p.checkedTo) / BAR) + 10));
        let bars;
        try { bars = await fetchKlines(symbol, '5m', need); } catch (e) { continue; }
        let steps = [];
        if (now - p.trailTo >= (TF_SEC[p.trailTf] || 3600)) {
          try {
            const t = await AiIndicators.trailSteps(symbol, p.trailTf, p.side, p.trailTo);
            if (!t) continue;
            steps = t.steps;
            p.trailTo = t.last;
          } catch (e) { continue; } // thiếu dữ liệu trailing: để lần sau, không chấm vội
        }
        const before = p.sl;
        const end = advance(p, bars, steps);
        if (!b.open.includes(p)) continue;
        if (end) {
          b.open.splice(b.open.indexOf(p), 1);
          const done = { ...p, ...end, r: end.exit === null ? 0 : rAt(p, end.exit) };
          b.closed = [...b.closed, done].slice(-300);
          out.closed.push(done);
        } else if (p.sl !== before) out.moved.push(p);
      }
      save();
    } finally {
      busy[id] = false;
    }
    return out;
  }

  /** Lần đầu cài: dựng lại sổ từ lịch sử nhận định đã lưu (cũ -> mới). */
  async function seed(id, history) {
    const b = of(id);
    if (b.seeded) return;
    const list = (history || []).slice().reverse();
    for (const h of list) {
      register(id, h.result && h.result.orders, h.at);
    }
    b.seeded = true;
    save();
    if (b.open.length) await update(id);
  }

  /** Sổ "Vào sớm 2 khung": nhận kết quả chạy lại. Chỉ thêm lệnh CÒN CHẠY; lệnh ghi muộn được đánh dấu hist. */
  function syncBuilt(id, signals, nowSec) {
    const b = of(id);
    const added = [];
    const closed = signals.filter((s) => s.res);
    b.replay = summary(closed);
    signals.filter((s) => !s.res).forEach((s) => {
      const known = (p) => p.key === s.key;
      if (b.open.some(known) || b.closed.some(known) || (b.dismissed || []).includes(s.key)) return;
      if (b.open.some((p) => p.side === s.side && p.tf === s.tf)) return; // mỗi chiều 1 lệnh cho mỗi khung entry
      const sec = TF_SEC[s.tf] || 3600;
      const pos = { ...s, hist: nowSec - s.openedAt > Math.max(2 * sec, 7200), m5: Math.floor((s.bars * sec) / BAR) };
      delete pos.bars;
      b.open.push(pos);
      added.push(pos);
    });
    save();
    return added;
  }

  function remove(id, key) {
    const b = of(id);
    b.dismissed = [...(b.dismissed || []), key].slice(-100);
    b.open = b.open.filter((p) => p.key !== key);
    save();
  }

  function stats(id) {
    return summary(of(id).closed.filter((p) => !p.hist)); // lệnh dựng lại từ lịch sử không tính vào số liệu thật
  }

  function summary(list) {
    const done = list.filter((p) => p.res !== 'huy');
    const avg = (a) => (a.length ? Number((a.reduce((s, p) => s + p.r, 0) / a.length).toFixed(2)) : 0);
    const wins = done.filter((p) => p.r > 0);
    const losses = done.filter((p) => p.r <= 0);
    return {
      n: done.length,
      win: wins.length,
      loss: losses.length,
      totalR: Number(done.reduce((s, p) => s + p.r, 0).toFixed(2)),
      expR: avg(done),
      avgWin: avg(wins),
      avgLoss: avg(losses),
    };
  }

  /** Dữ liệu gọn gửi AI. */
  function promptText(id) {
    const open = of(id).open.map((p) => ({ side: p.side, entry_tf: p.tf, entry: p.entry, sl_goc: p.sl0, sl_hien_tai: p.sl, tp: p.tp, da_khop: p.filled, R_hien_tai: p.filled ? rAt(p, p.last) : null, R_cao_nhat: p.mfe, so_nen_da_giu: heldBars(p), dung_im: stalled(p) }));
    const s = stats(id);
    let text = '';
    if (open.length) {
      text += `\n\nLỆNH ĐANG CHẠY (code khoá và quản lý, chỉ đóng khi chạm TP hoặc SL trailing): ${JSON.stringify(open)}\nKHÔNG đề xuất vào lại hay đổi entry/SL của chiều đã có lệnh. Setup cùng chiều chỉ là xác nhận xu hướng. Trong day_plan hãy nói về việc giữ và quản lý lệnh này. dung_im = true nghĩa là đã lâu mà giá chưa lấy thêm đất: nói rõ, nhưng không tự đóng hay sửa lệnh.`;
    }
    if (s.n) text += `\n\nKết quả lệnh đã đóng (mẫu dưới 10 lệnh thì chưa kết luận gì): ${JSON.stringify(s)}`;
    return text;
  }

  const get = (id) => of(id);
  return { register, advance, update, seed, remove, get, stats, promptText, rAt, heldBars, stalled, syncBuilt };
})();