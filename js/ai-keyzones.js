/**
 * ai-keyzones.js
 * Vùng giá trọng yếu dạng DẢI cho bản "Hàng ngày".
 *
 * CODE quyết định vùng (giá, dải, điểm, trạng thái). AI chỉ nhận xét theo id vùng:
 *   stance = giu | nang | ha | theo_doi | de_doa  (nâng/hạ hạng điểm ±8, không sửa giá).
 *
 * Nguồn tạo vùng (mỗi nguồn là một mốc/dải nhỏ, sau đó được gom thành cụm quanh nguồn mạnh nhất):
 *   - Cấu trúc hệ thống: key_level, sl_level, pivot, gốc xu hướng (W1, D3, D1, H12, H8, H4)
 *   - Fibo thoái lui theo cấu trúc (major/recent), 0.5-0.618 nặng hơn
 *   - Biên sideway (khung có điểm sideway >= 45)
 *   - Cấu trúc thường: dải hỗ trợ/kháng cự, pivot HH/HL/LH/LL
 *   - Ngày trước / tuần trước (reference_levels)
 *   - Kênh S/R theo logic Pine "Support Resistance Channels" (W1, D1, H4)
 *   - Đỉnh/đáy bằng nhau (thanh khoản)
 * Điểm cộng phụ (KHÔNG tự tạo vùng): EMA200, Keltner 50 (basis, +-1 ATR, +-3 ATR), số tròn.
 *
 * Phụ thuộc: không. Được gọi từ AiIndicators.buildSnapshot và AiAnalystModule.
 */
const AiKeyZones = (function () {
  const CFG = {
    // Độ rộng tối đa + ngưỡng gom theo KỲ HẠN của vùng (kỳ hạn = khung của nguồn mạnh nhất trong cụm).
    // Không có độ rộng tối thiểu: mốc giá đơn (low = high) vẫn là vùng hợp lệ.
    tiers: {
      ngan: { capAtrD1: 0.5, joinAtrD1: 0.2 },                       // H4-H12, đỉnh/đáy ngày trước
      trung: { capAtrD1: 0.9, joinAtrD1: 0.3 },                      // D1, D3
      dai: { capAtrW1: 0.6, capAtrD1Fallback: 1.7, joinAtrD1: 0.5 }, // W1 trở lên, đỉnh/đáy tuần trước
    },
    traderCapAtr: 1.8,   // dải trader nêu tối đa (x ATR D1)
    maxDistAtr: 30,      // bỏ nguồn cách giá quá 30 ATR D1
    nearAtr: 5,          // trong 5 ATR D1 = vùng gần
    minScore: 20,        // 2 vùng đầu mỗi phía chỉ cần đạt mức này
    showScore: 45,       // vùng gần thứ 3-5 cần điểm này
    farScore: 55,        // vùng xa (> nearAtr) cần điểm này
    minPerSide: 2,
    maxPerSide: 5,
    decay: 0.75,         // nguồn thứ i trong cụm chỉ đóng góp 0.75^i
    scale: 5,            // raw -> điểm 0-100
    auxCap: 3,
    equalAtr: 0.15,
    srLoop: 290, srWidthPct: 5, srMaxCh: 6, srMinStrength: 1,
    stanceDelta: 8,
    maxTrader: 3,
    anchorPadAtr: 0.1,   // đỉnh/đáy cách cụm tối đa 0.1 ATR D1 vẫn tính là nằm trong cụm
    mergeAtr: 0.15,      // hai mốc gần hơn mức này thì chỉ giữ mốc điểm cao hơn
  };
  const SRC_TFS = ['W1', 'D3', 'D1', 'H12', 'H8', 'H4'];
  const SR_TFS = { W1: 5, D1: 10, H4: 10 };                 // chu kỳ pivot Pine theo khung
  const TFW = { MN: 7, W3: 6, W2: 5.5, W1: 5, D3: 4, D1: 3, H12: 2.2, H8: 1.8, H6: 1.5, H4: 1.2, H2: 0.8, H1: 0.6 };
  const KW = { key: 1.5, origin: 1.2, pivot: 1, fib_golden: 1.4, fib: 0.9, range_edge: 1.3, ord_band: 0.8, ord_pivot: 0.7, ref_day: 0.8, ref_week: 1.2, sr: 1, equal: 1.2 };
  const FAM = { key: 'struct', origin: 'struct', pivot: 'struct', equal: 'struct', fib_golden: 'fib', fib: 'fib', range_edge: 'range', ord_band: 'ordinary', ord_pivot: 'ordinary', ref_day: 'ref', ref_week: 'ref', sr: 'sr' };
  const STANCES = ['giu', 'nang', 'ha', 'theo_doi', 'de_doa'];
  const STANCE_TEXT = { giu: 'AI giữ nguyên', nang: 'AI nâng hạng', ha: 'AI hạ hạng', theo_doi: 'AI: cần theo dõi', de_doa: 'AI: đang bị đe doạ phá' };
  const STATUS_TEXT = { moi: 'chưa bị thử', da_thu: 'đã thử, còn giữ', mon: 'đã bị thử nhiều lần', dang_test: 'giá đang ở mốc', vua_dao_vai_tro: 'vừa đảo vai trò' };

  const TF_ORDER = ['M5', 'M10', 'M15', 'M30', 'H1', 'H2', 'H4', 'H6', 'H8', 'H12', 'D1', 'D3', 'W1', 'W2', 'W3', 'MN'];
  const rankTf = (tf) => TF_ORDER.indexOf(tf);
  const TIER_TEXT = { ngan: 'ngắn hạn', trung: 'trung hạn', dai: 'dài hạn' };

  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const str = (v) => String(v === null || v === undefined ? '' : v);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (v) => str(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ===================== CHỈ BÁO PHỤ =====================
  function emaLast(vals, len) {
    if (vals.length < len) return null;
    const k = 2 / (len + 1);
    let prev = null;
    let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      if (i < len) { sum += vals[i]; if (i === len - 1) prev = sum / len; }
      else prev = vals[i] * k + prev * (1 - k);
    }
    return prev;
  }
  function rmaLast(vals, len) {
    if (vals.length < len) return null;
    let prev = null;
    let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      if (i < len) { sum += vals[i]; if (i === len - 1) prev = sum / len; }
      else prev = (prev * (len - 1) + vals[i]) / len;
    }
    return prev;
  }
  const trArr = (c) => c.map((x, i) => {
    const p = i ? c[i - 1].close : x.open;
    return Math.max(x.high - x.low, Math.abs(x.high - p), Math.abs(x.low - p));
  });

  // EMA200 và Keltner 50 (basis EMA50, ATR = RMA(TR,50); biên 1 = +-1 ATR, biên 2 = +-3 ATR) chỉ làm điểm cộng
  function auxLevels(c, tf) {
    if (!Array.isArray(c) || c.length < 60) return [];
    const closes = c.map((x) => x.close);
    const out = [];
    const e200 = emaLast(closes, 200);
    if (e200 !== null) out.push({ name: `EMA200 ${tf}`, price: e200, w: tf === 'D1' ? 1 : 0.8 });
    const basis = emaLast(closes, 50);
    const atr = rmaLast(trArr(c), 50);
    if (basis !== null && atr !== null) {
      [['giữa', basis, 0.4], ['biên trên 1', basis + atr, 0.5], ['biên dưới 1', basis - atr, 0.5],
        ['biên trên 3', basis + 3 * atr, 0.5], ['biên dưới 3', basis - 3 * atr, 0.5]]
        .forEach(([n, p, w]) => out.push({ name: `Keltner50 ${tf} ${n}`, price: p, w }));
    }
    return out;
  }

  function roundSteps(price) {
    const a = Math.abs(price);
    if (a >= 20000) return { minor: 1000, major: 5000 };
    if (a >= 1000) return { minor: 50, major: 100 };
    if (a >= 100) return { minor: 5, major: 10 };
    return null;
  }

  // ===================== PORT PINE: KÊNH S/R =====================
  function pivotsOf(c, prd) {
    const out = [];
    for (let i = prd; i < c.length - prd; i++) {
      let h = true;
      let l = true;
      for (let j = 1; j <= prd && (h || l); j++) {
        if (c[i - j].high >= c[i].high || c[i + j].high > c[i].high) h = false;
        if (c[i - j].low <= c[i].low || c[i + j].low < c[i].low) l = false;
      }
      if (h) out.push({ idx: i, price: c[i].high, type: 'high' });
      else if (l) out.push({ idx: i, price: c[i].low, type: 'low' });
    }
    return out;
  }

  // Giống Pine: pivot gom thành kênh khi nằm trong độ rộng tối đa (5% biên 300 nến),
  // strength = 20/pivot + số nến chạm kênh trong loopback; chọn kênh mạnh nhất rồi loại các kênh chồng.
  function srChannels(c, prd) {
    const n = c.length;
    if (n < prd * 2 + 20) return [];
    const look = Math.min(n, 300);
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = n - look; k < n; k++) { hi = Math.max(hi, c[k].high); lo = Math.min(lo, c[k].low); }
    const cw = ((hi - lo) * CFG.srWidthPct) / 100;
    const pv = pivotsOf(c, prd).filter((p) => p.idx >= n - 1 - CFG.srLoop).reverse(); // mới -> cũ
    if (!pv.length) return [];
    const from = Math.max(0, n - 1 - CFG.srLoop);
    const sup = pv.map((p) => {
      let l = p.price;
      let h = l;
      let cnt = 0;
      pv.forEach((q) => {
        const w = q.price <= h ? h - q.price : q.price - l;
        if (w <= cw) {
          if (q.price <= h) l = Math.min(l, q.price); else h = Math.max(h, q.price);
          cnt += 20;
        }
      });
      let s = 0;
      for (let k = from; k < n; k++) {
        if ((c[k].high <= h && c[k].high >= l) || (c[k].low <= h && c[k].low >= l)) s++;
      }
      return { hi: h, lo: l, strength: cnt + s };
    });
    const st = sup.map((x) => x.strength);
    const out = [];
    for (let r = 0; r < CFG.srMaxCh; r++) {
      let best = -1;
      let bv = -1;
      st.forEach((v, y) => { if (v > bv && v >= CFG.srMinStrength * 20) { bv = v; best = y; } });
      if (best < 0) break;
      const { hi: hh, lo: ll, strength } = sup[best];
      out.push({ hi: hh, lo: ll, strength });
      sup.forEach((x, y) => {
        if ((x.hi <= hh && x.hi >= ll) || (x.lo <= hh && x.lo >= ll)) st[y] = -1;
      });
    }
    return out;
  }

  // ===================== PHẢN ỨNG THẬT CỦA GIÁ (D1) =====================
  function reaction(c, lo, hi, role) {
    const n = c ? c.length : 0;
    if (n < 20) return { episodes: 0, rejects: 0, lastTouch: null, flipped: false };
    const from = Math.max(0, n - 120);
    let ep = 0;
    let rej = 0;
    let inEp = false;
    let epRej = false;
    let last = null;
    for (let k = from; k < n; k++) {
      const touch = c[k].high >= lo && c[k].low <= hi;
      if (!touch) { inEp = false; continue; }
      if (!inEp) { ep++; inEp = true; epRej = false; }
      last = n - 1 - k;
      if (!epRej) {
        const r = (role === 'resistance' && c[k].close < lo) || (role === 'support' && c[k].close > hi);
        if (r) { rej++; epRej = true; }
      }
    }
    let flipped = false;
    for (let k = Math.max(0, n - 10); k < n; k++) {
      if ((role === 'support' && c[k].close < lo) || (role === 'resistance' && c[k].close > hi)) flipped = true;
    }
    return { episodes: ep, rejects: rej, lastTouch: last, flipped };
  }

  // ===================== TÍNH VÙNG =====================
  function build(ctx) {
    const { symbol, price, px, timeframes: T, closed: C, ref } = ctx;
    if (!T || !num(price) || !px) return null;
    const atr = (T.D1 && T.D1.atr14) || (T.H4 && T.H4.atr14 * 2.4) || price * 0.01;
    if (!(atr > 0)) return null;
    const items = [];

    // Kỳ hạn của một nguồn: ngày trước = ngắn, tuần trước = dài, còn lại theo khung
    const atrW1 = T.W1 && T.W1.atr14;
    const tierOf = (tf, kind) => {
      if (kind === 'ref_day') return 'ngan';
      if (kind === 'ref_week') return 'dai';
      return rankTf(tf) >= rankTf('W1') ? 'dai' : rankTf(tf) >= rankTf('D1') ? 'trung' : 'ngan';
    };
    const tierCap = (tier) => {
      const t = CFG.tiers[tier];
      return tier === 'dai' ? (atrW1 ? t.capAtrW1 * atrW1 : t.capAtrD1Fallback * atr) : t.capAtrD1 * atr;
    };

    const add = (o) => {
      let lo = num(o.p) ? o.p : o.lo;
      let hi = num(o.p) ? o.p : o.hi;
      if (!num(lo) || !num(hi)) return;
      if (lo > hi) [lo, hi] = [hi, lo];
      const tier = tierOf(o.tf, o.kind);
      const capW = tierCap(tier);
      if (hi - lo > capW) { const m = (lo + hi) / 2; lo = m - capW / 2; hi = m + capW / 2; }
      const mid = (lo + hi) / 2;
      if (Math.abs(mid - price) > CFG.maxDistAtr * atr) return;
      const tfw = o.tfw !== undefined ? o.tfw : TFW[o.tf] || 1;
      items.push({ tf: o.tf, kind: o.kind, tier, lo, hi, mid, ptype: o.ptype || null, label: o.label, tfw, w: tfw * KW[o.kind] * (o.mult || 1) });
    };

    SRC_TFS.forEach((tf) => {
      const t = T[tf];
      if (!t || t.error) return;
      const s = t.structure;
      if (s) {
        const keyType = s.trend === 'up' ? 'low' : s.trend === 'down' ? 'high' : null;
        if (num(s.key_level)) add({ tf, kind: 'key', p: s.key_level, ptype: keyType, label: `mốc cấu trúc HT ${tf}` });
        if (num(s.sl_level) && s.sl_level !== s.key_level) add({ tf, kind: 'pivot', p: s.sl_level, ptype: keyType, label: `${keyType === 'high' ? 'đỉnh' : 'đáy'} HT ${tf}` });
        arr(s.recent_pivots).slice(-6).forEach((p) => add({ tf, kind: 'pivot', p: p.price, ptype: p.type, label: `${p.type === 'high' ? 'đỉnh' : 'đáy'} HT ${tf}` }));
      }
      arr(t.structure_history && t.structure_history.active).forEach((a) => {
        if (a.origin && num(a.origin.price)) add({ tf, kind: 'origin', p: a.origin.price, label: `gốc xu hướng ${a.dir === 'up' ? 'tăng' : 'giảm'} ${tf}` });
        if (num(a.key_level)) add({ tf, kind: 'key', p: a.key_level, ptype: a.dir === 'up' ? 'low' : 'high', label: `mốc cấu trúc HT ${a.dir === 'up' ? 'tăng' : 'giảm'} ${tf}` });
      });
      // Fibo
      ['major', 'recent'].forEach((which) => {
        const f = t.fib && t.fib[which];
        if (!f || !f.levels) return;
        Object.keys(f.levels).forEach((lv) => {
          const golden = lv === '0.5' || lv === '0.618';
          add({ tf, kind: golden ? 'fib_golden' : 'fib', p: f.levels[lv], mult: which === 'major' ? 1 : 0.8, label: `Fibo ${lv} ${which === 'major' ? 'sóng chính' : 'nhịp gần'} ${tf}` });
        });
      });
      // Biên sideway
      const sw = t.sideway;
      if (sw && sw.range && sw.label !== 'co_xu_huong') {
        const m = sw.label === 'sideway' ? 1 : 0.7;
        add({ tf, kind: 'range_edge', p: sw.range.high, mult: m, ptype: 'high', label: `biên trên sideway ${tf}` });
        add({ tf, kind: 'range_edge', p: sw.range.low, mult: m, ptype: 'low', label: `biên dưới sideway ${tf}` });
      }
      // Cấu trúc thường
      const ms = t.market_structure;
      if (ms) {
        if (num(ms.support_band)) add({ tf, kind: 'ord_band', p: ms.support_band, ptype: 'low', label: `dải hỗ trợ CT thường ${tf}` });
        if (num(ms.resistance_band)) add({ tf, kind: 'ord_band', p: ms.resistance_band, ptype: 'high', label: `dải kháng cự CT thường ${tf}` });
        arr(ms.recent_pivots).slice(-4).forEach((p) => {
          const hi = p.label === 'HH' || p.label === 'LH';
          add({ tf, kind: 'ord_pivot', p: p.price, ptype: hi ? 'high' : 'low', label: `${p.label} CT thường ${tf}` });
        });
      }
    });

    // Ngày trước / tuần trước
    if (ref) {
      [['prev_day', 'ref_day', 2.2, 'ngày trước'], ['prev_week', 'ref_week', 3.5, 'tuần trước']].forEach(([key, kind, tfw, name]) => {
        const r = ref[key];
        if (!r) return;
        add({ tf: 'D1', kind, tfw, p: r.high, ptype: 'high', label: `đỉnh ${name}` });
        add({ tf: 'D1', kind, tfw, p: r.low, ptype: 'low', label: `đáy ${name}` });
        add({ tf: 'D1', kind, tfw, p: r.close, mult: 0.6, label: `đóng cửa ${name}` });
      });
    }

    // Kênh S/R theo Pine + đỉnh/đáy bằng nhau
    Object.keys(SR_TFS).forEach((tf) => {
      const c = C && C[tf];
      if (!c) return;
      srChannels(c, SR_TFS[tf]).forEach((ch) => {
        add({ tf, kind: 'sr', lo: ch.lo, hi: ch.hi, mult: clamp(ch.strength / 150, 0.6, 1.5), label: `kênh S/R ${tf} (lực ${ch.strength})` });
      });
    });
    ['D1', 'H4'].forEach((tf) => {
      const c = C && C[tf];
      const tfAtr = T[tf] && T[tf].atr14;
      if (!c || !tfAtr) return;
      const pv = pivotsOf(c, 5).filter((p) => p.idx >= c.length - 200);
      ['high', 'low'].forEach((type) => {
        const list = pv.filter((p) => p.type === type).slice(-8);
        for (let a = 0; a < list.length; a++) {
          for (let b = a + 1; b < list.length; b++) {
            if (Math.abs(list[a].price - list[b].price) <= CFG.equalAtr * tfAtr) {
              add({ tf, kind: 'equal', lo: Math.min(list[a].price, list[b].price), hi: Math.max(list[a].price, list[b].price), ptype: type, label: `${type === 'high' ? 'đỉnh' : 'đáy'} bằng nhau ${tf} (thanh khoản)` });
            }
          }
        }
      });
    });

    if (!items.length) return null;

    // Ứng viên làm mốc: CHỈ đỉnh/đáy cấu trúc. Ưu tiên cấu trúc hệ thống > cấu trúc thường > swing 5 nến
    const SWING_CLASS = { key: 3, pivot: 3, origin: 3, ord_pivot: 2, equal: 2 };
    const swings = items.filter((it) => SWING_CLASS[it.kind]).map((it) => ({
      p: it.kind === 'equal' ? (it.ptype === 'high' ? it.hi : it.lo) : it.mid,
      cls: SWING_CLASS[it.kind], tfw: it.tfw, label: it.label,
    }));
    ['W1', 'D3', 'D1', 'H12', 'H4'].forEach((tf) => {
      const c = C && C[tf];
      if (!c) return;
      pivotsOf(c, 5).filter((p) => p.idx >= c.length - CFG.srLoop).forEach((p) => {
        swings.push({ p: p.price, cls: 1, tfw: TFW[tf], label: `${p.type === 'high' ? 'đỉnh' : 'đáy'} swing ${tf}` });
      });
    });

    // Gộp nguồn trùng cùng khung (ví dụ key_level cũng nằm trong recent_pivots)
    items.sort((a, b) => b.w - a.w);
    const uniq = [];
    items.forEach((it) => {
      if (!uniq.some((u) => u.tf === it.tf && u.kind === it.kind && Math.abs(u.mid - it.mid) < 0.05 * atr)
        && !uniq.some((u) => u.tf === it.tf && Math.abs(u.mid - it.mid) < 0.03 * atr)) uniq.push(it);
    });

    // Cụm: lấy nguồn mạnh nhất làm hạt giống, kéo các nguồn gần vào miễn bề rộng không vượt trần
    const used = new Set();
    const clusters = [];
    uniq.forEach((seed) => {
      if (used.has(seed)) return;
      used.add(seed);
      let lo = seed.lo;
      let hi = seed.hi;
      const members = [seed];
      const cap = tierCap(seed.tier);
      const join = CFG.tiers[seed.tier].joinAtrD1 * atr;
      uniq.filter((x) => !used.has(x))
        .sort((a, b) => Math.abs(a.mid - seed.mid) - Math.abs(b.mid - seed.mid))
        .forEach((x) => {
          const nlo = Math.min(lo, x.lo);
          const nhi = Math.max(hi, x.hi);
          const gap = Math.max(0, x.lo - hi, lo - x.hi);
          if (gap <= join && nhi - nlo <= cap) { lo = nlo; hi = nhi; members.push(x); used.add(x); }
        });
      clusters.push({ lo, hi, members, tier: seed.tier });
    });

    // Điểm phụ: EMA200 / Keltner 50 / số tròn
    const aux = [];
    ['D1', 'H4'].forEach((tf) => { if (C && C[tf]) aux.push(...auxLevels(C[tf], tf)); });
    const steps = roundSteps(price);
    const d1 = C && C.D1;

    const zones = clusters.map((cl) => {
      const lo = cl.lo;
      const hi = cl.hi;
      const mid = (lo + hi) / 2;
      const core = cl.members[0].mid; // nguồn mạnh nhất của cụm
      const tol = CFG.anchorPadAtr * atr;
      const best = swings.filter((s) => s.p >= lo - tol && s.p <= hi + tol)
        .sort((a, b) => b.cls - a.cls || b.tfw - a.tfw || Math.abs(a.p - core) - Math.abs(b.p - core))[0];
      if (!best) return null; // không có đỉnh/đáy cấu trúc thì không lập mốc
      const anchor = best.p;
      const inside = Math.abs(price - anchor) <= tol;
      const role = inside ? 'inside' : anchor < price ? 'support' : 'resistance';
      const react = reaction(d1, lo, hi, anchor < price ? 'support' : 'resistance');
      const fams = new Set(cl.members.map((m) => FAM[m.kind]));
      const ws = cl.members.map((m) => m.w).sort((a, b) => b - a);
      let raw = ws.reduce((s, w, i) => s + w * Math.pow(CFG.decay, i), 0);
      raw *= 1 + 0.12 * (fams.size - 1);

      let status;
      if (inside || react.lastTouch === 0) status = 'dang_test';
      else if (react.flipped) status = 'vua_dao_vai_tro';
      else if (react.episodes >= 4) status = 'mon';
      else if (react.episodes >= 2 && react.rejects >= 1) status = 'da_thu';
      else if (react.episodes <= 1 && (react.lastTouch === null || react.lastTouch > 20)) status = 'moi';
      else status = 'da_thu';
      raw *= { moi: 1.1, da_thu: 1.15, mon: 0.85, dang_test: 1, vua_dao_vai_tro: 1 }[status];

      const tags = [];
      const types = new Set(cl.members.map((m) => m.ptype).filter(Boolean));
      if ((role === 'support' && types.has('high')) || (role === 'resistance' && types.has('low')) || status === 'vua_dao_vai_tro') {
        tags.push(role === 'support' ? 'kháng cự cũ thành hỗ trợ' : role === 'resistance' ? 'hỗ trợ cũ thành kháng cự' : 'đảo vai trò');
        raw *= 1.1;
      }
      if (cl.members.some((m) => m.kind === 'equal')) tags.push('thanh khoản (đỉnh/đáy bằng nhau)');

      let auxScore = 0;
      const auxNames = [];
      const pad = 0.1 * atr;
      aux.forEach((a) => {
        if (a.price >= lo - pad && a.price <= hi + pad) { auxScore += a.w; auxNames.push(a.name); }
      });
      if (steps) {
        const inRange = (step) => { const k = Math.ceil((lo - pad) / step) * step; return k <= hi + pad ? k : null; };
        const maj = inRange(steps.major);
        const min = maj === null ? inRange(steps.minor) : null;
        if (maj !== null) { auxScore += 1.5; auxNames.push(`số tròn ${maj}`); }
        else if (min !== null) { auxScore += 0.5; auxNames.push(`số tròn ${min}`); }
      }
      raw += Math.min(CFG.auxCap, auxScore);

      const score = clamp(Math.round(raw * CFG.scale), 0, 100);
      const labels = [...new Set([best.label, ...cl.members.sort((a, b) => b.w - a.w).map((m) => m.label)])];
      const dist = role === 'inside' ? 0 : Math.abs(price - anchor);
      return {
        role,
        tier: cl.tier,
        lo: px(anchor), hi: px(anchor), mid: px(anchor), anchor: best.label,
        width_atr: 0,
        dist_atr: Number((dist / atr).toFixed(2)),
        score,
        grade: score >= 55 ? 'manh' : score >= 35 ? 'vua' : 'yeu',
        status,
        touches_d1: react.episodes,
        rejects_d1: react.rejects,
        confluence_n: fams.size,
        sources: labels.slice(0, 5).concat(labels.length > 5 ? [`+${labels.length - 5} nguồn khác`] : []),
        tags,
        aux: auxNames.slice(0, 3).concat(auxNames.length > 3 ? [`+${auxNames.length - 3}`] : []),
      };
    });

    const kept = [];
    zones.filter(Boolean).sort((a, b) => b.score - a.score).forEach((z) => {
      if (!kept.some((k) => Math.abs(k.mid - z.mid) <= CFG.mergeAtr * atr)) kept.push(z);
    });

    // Chọn 2-5 mốc mỗi phía: 2 vùng đầu cần >= minScore; vùng thứ 3-5 cần điểm cao hơn (gần: showScore, xa: farScore)
    const rel = (z) => z.score / (1 + Math.max(0, z.dist_atr - 1) / 6);
    const pickSide = (role) => {
      const out = [];
      const pool = kept.filter((z) => z.role === role).sort((a, b) => rel(b) - rel(a));
      pool.forEach((z) => {
        const need = out.length < CFG.minPerSide ? CFG.minScore : z.dist_atr <= CFG.nearAtr ? CFG.showScore : CFG.farScore;
        if (out.length < CFG.maxPerSide && z.score >= need) out.push(z);
      });
      // Giữ ít nhất 1 vùng ngắn hạn và 1 vùng dài hạn mỗi phía (nếu đạt điểm tối thiểu)
      ['ngan', 'dai'].forEach((tier) => {
        if (out.some((z) => z.tier === tier)) return;
        const cand = pool.find((z) => z.tier === tier && z.score >= CFG.minScore);
        if (!cand) return;
        if (out.length >= CFG.maxPerSide) {
          const victims = out.filter((z) => out.filter((y) => y.tier === z.tier).length > 1).sort((a, b) => rel(a) - rel(b));
          if (!victims.length) return;
          out.splice(out.indexOf(victims[0]), 1);
        }
        out.push(cand);
      });
      return out.sort((a, b) => a.dist_atr - b.dist_atr).map((z, i) => ({ id: `${role === 'support' ? 'S' : 'R'}${i + 1}`, ...z }));
    };
    const insideBest = kept.filter((z) => z.role === 'inside' && z.score >= CFG.minScore).sort((a, b) => b.score - a.score)[0];

    return {
      atr_d1: px(atr),
      note: 'mỗi mốc là 1 giá đỉnh/đáy cấu trúc (lo = hi); điểm 0-100; mốc gần giá trước',
      support: pickSide('support'),
      resistance: pickSide('resistance'),
      inside: insideBest ? [{ id: 'I1', ...insideBest }] : [],
    };
  }

  // ===================== HỢP NHẤT VỚI NHẬN XÉT AI / TRADER =====================
  // Mốc đơn (lo = hi) coi là trùng nếu nằm trong vùng kia
  const overlap = (a, b, tol = 0) => {
    const wa = a.hi - a.lo;
    const wb = b.hi - b.lo;
    if (wa === 0 && wb === 0) return Math.abs(a.mid - b.mid) <= tol ? 1 : 0;
    if (wa === 0 || wb === 0) {
      const p = wa === 0 ? a.mid : b.mid;
      const z = wa === 0 ? b : a;
      return p >= z.lo - tol && p <= z.hi + tol ? 1 : 0;
    }
    const len = Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
    return len <= 0 ? 0 : len / Math.min(wa, wb);
  };

  // Dải (vùng trader nêu, bản lưu cũ) -> 1 giá: hỗ trợ lấy đáy, kháng cự lấy đỉnh
  const toPoint = (z, price) => {
    if (z.lo === z.hi) return z;
    const p = z.hi < price ? z.lo : z.lo > price ? z.hi : Math.abs(price - z.lo) < Math.abs(price - z.hi) ? z.lo : z.hi;
    return { ...z, lo: p, hi: p, mid: p, width_atr: 0 };
  };

  function applyStance(z) {
    if (z.base_score === null || z.base_score === undefined) return;
    const d = z.stance === 'nang' ? CFG.stanceDelta : z.stance === 'ha' ? -CFG.stanceDelta : 0;
    z.score = clamp(z.base_score + d, 0, 100);
    z.grade = z.score >= 55 ? 'manh' : z.score >= 35 ? 'vua' : 'yeu';
  }

  // snapZones = system.key_zones của snapshot mới; reviews = AI zone_reviews; prevKz = key_zones của bản trước (kế thừa nhận xét + vùng trader)
  function finalize(snapZones, reviews, prevKz, price) {
    if (!snapZones) return null;
    const items = [...arr(snapZones.inside), ...arr(snapZones.support), ...arr(snapZones.resistance)]
      .map((z) => ({ ...z, base_score: z.score, source: 'code', stance: '', note: '' }));
    const prev = ((prevKz && prevKz.items) || []).map((o) => (o.source === 'trader' ? toPoint(o, price) : o));
    items.forEach((z) => {
      const old = prev.find((o) => o.source === 'code' && (o.stance || o.note) && overlap(o, z, 0.15 * snapZones.atr_d1) >= 0.5);
      if (old) { z.stance = old.stance; z.note = old.note; }
    });
    arr(reviews).forEach((r) => {
      const z = items.find((x) => x.id === (r && r.id));
      if (!z) return;
      z.stance = STANCES.includes(r.stance) ? r.stance : 'giu';
      z.note = str(r.note || r.why).trim().slice(0, 220);
    });
    items.forEach(applyStance);
    prev.filter((o) => o.source === 'trader' && Math.abs(o.mid - price) <= 8 * snapZones.atr_d1).forEach((o) => {
      if (!items.some((z) => overlap(z, o, 0.15 * snapZones.atr_d1) >= 0.5)) items.push({ ...o });
    });
    return { atr_d1: snapZones.atr_d1, price, items: items.sort((a, b) => b.mid - a.mid) };
  }

  // Giá trader nêu phải có thật trong dữ liệu hoặc trong tin nhắn (cùng quy tắc với parseLevels)
  function parseTraderZones(raw, known) {
    const real = (p) => known.some((k) => Math.abs(k - p) <= Math.abs(p) * 0.0005);
    return arr(raw).slice(0, CFG.maxTrader).map((z) => {
      const a = Number(z && z.low);
      const b = Number(z && z.high);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
      if (!real(a) || !real(b)) return null;
      return { lo: Math.min(a, b), hi: Math.max(a, b), why: str(z.why).trim().slice(0, 160) };
    }).filter(Boolean);
  }

  function applyUpdate(kz, notes, traders) {
    if (!kz) return kz;
    arr(notes).forEach((n) => {
      const z = kz.items.find((x) => x.id === (n && n.id));
      if (!z) return;
      z.stance = STANCES.includes(n.stance) ? n.stance : z.stance || 'giu';
      if (str(n.note).trim()) z.note = str(n.note).trim().slice(0, 220);
      applyStance(z);
    });
    arr(traders).forEach((t) => {
      if (t.hi - t.lo > CFG.traderCapAtr * kz.atr_d1) return; // dải quá rộng: không nhận
      const tol = 0.15 * kz.atr_d1;
      const hit = kz.items.find((z) => z.source === 'code' && z.mid >= t.lo - tol && z.mid <= t.hi + tol);
      // dòng cũ: kz.items.find((z) => z.source === 'code' && (overlap(z, t) >= 0.5 || (t.lo + t.hi) / 2 >= z.lo && (t.lo + t.hi) / 2 <= z.hi));
      if (hit) {
        hit.stance = 'nang';
        if (t.why) hit.note = t.why;
        if (!hit.tags.includes('Trader xác nhận')) hit.tags = [...hit.tags, 'Trader xác nhận'];
        applyStance(hit);
      } else if (!kz.items.some((z) => z.source === 'trader' && overlap(z, t) >= 0.5)) {
        const mid = (t.lo + t.hi) / 2;
        const n = kz.items.filter((z) => z.source === 'trader').length;
        if (n >= CFG.maxTrader) return;
        kz.items.push({
          id: `T${n + 1}`, source: 'trader', role: t.hi < kz.price ? 'support' : t.lo > kz.price ? 'resistance' : 'inside',
          lo: t.lo, hi: t.hi, mid, width_atr: Number(((t.hi - t.lo) / kz.atr_d1).toFixed(2)),
          dist_atr: Number((Math.max(0, t.lo > kz.price ? t.lo - kz.price : kz.price - t.hi) / kz.atr_d1).toFixed(2)),
          score: null, base_score: null, grade: '', status: '', sources: [t.why || 'vùng do trader nêu'], tags: ['Trader'], aux: [],
          stance: '', note: '',
        });
      }
    });
    kz.items = kz.items.map((z) => (z.source === 'trader' ? toPoint(z, kz.price) : z));
    kz.items.sort((a, b) => b.mid - a.mid);
    return kz;
  }

  // Tương thích với phần cũ (key_levels: {support, resistance})
  function toLevels(kz) {
    const out = { support: [], resistance: [] };
    if (!kz) return out;
    const lv = (z) => ({ price: z.mid, why: z.sources[0] || '' });
    out.support = kz.items.filter((z) => z.role === 'support').sort((a, b) => b.mid - a.mid).slice(0, 3).map(lv);
    out.resistance = kz.items.filter((z) => z.role === 'resistance').sort((a, b) => a.mid - b.mid).slice(0, 3).map(lv);
    return out;
  }

  // ===================== GIAO DIỆN =====================
  const CSS = `
.kz{border-left:3px solid var(--accent-blue);margin:0 0 2px;font-size:12px}
.kz.res{border-left-color:var(--red)} .kz.sup{border-left-color:var(--green)} .kz.inside{border-left-color:var(--yellow)}
.kz.weak>summary{opacity:.7}
.kz>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:6px;padding:2px 6px;line-height:1.3;user-select:none}
.kz>summary::-webkit-details-marker{display:none}
.kz>summary::after{content:'›';margin-left:auto;color:var(--text-secondary);font-size:13px;transition:transform .15s}
.kz[open]>summary::after{transform:rotate(90deg)}
.kz-band{font-family:var(--font-mono);font-weight:700;font-size:12.5px}
.kz.res .kz-band{color:var(--red)} .kz.sup .kz-band{color:var(--green)}
.kz-body{padding:2px 8px 6px 9px;font-size:11.5px;line-height:1.5;color:var(--text-secondary)}
.kz-body b{color:var(--text-primary);font-weight:600}
.kz-price{display:flex;align-items:center;gap:8px;margin:4px 0;font-size:11px;color:var(--text-secondary)}
.kz-price::before,.kz-price::after{content:'';flex:1;border-top:1px dashed var(--border-color)}
`;
  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('ai-keyzones-css')) return;
    const st = document.createElement('style');
    st.id = 'ai-keyzones-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // Mặc định mỗi vùng chỉ hiện 1 dòng giá; bấm vào mới mở lý do. Trạng thái mở được nhớ để lần vẽ lại không đóng mất.
  const OPEN = new Set();
  const zkey = (z) => `${z.source || 'code'}:${z.role}:${Math.round(z.mid)}`;
  function toggle(el) {
    const k = el.getAttribute('data-zk');
    if (!k) return;
    if (el.open) OPEN.add(k); else OPEN.delete(k);
  }

  function whyText(z) {
    if (z.note) return z.note;
    const src = (z.sources || []).filter((x) => !/^\+\d+ nguồn/.test(x)).slice(0, 3).join(' + ');
    return z.tags && z.tags.length ? `${src} · ${z.tags[0]}` : src;
  }

  function bodyHtml(z) {
    const g = z.grade === 'manh' ? 'mạnh' : z.grade === 'vua' ? 'vừa' : z.grade === 'yeu' ? 'yếu' : '';
    const role = z.role === 'resistance' ? 'kháng cự' : z.role === 'support' ? 'hỗ trợ' : 'giá đang ở mốc';
    const meta = [
      `${z.id} · ${role}`,
      z.tier ? TIER_TEXT[z.tier] : '',
      z.score !== null && z.score !== undefined ? `${g} ${z.score}/100` : 'vùng do trader nêu',
      z.status ? STATUS_TEXT[z.status] || z.status : '',
      z.dist_atr ? `cách ${z.dist_atr} ATR D1` : '',
    ].filter(Boolean).join(' · ');
    const lines = [
      z.note ? `<div><b>${esc(z.note)}</b></div>` : '',
      `<div>${esc(meta)}</div>`,
      z.anchor ? `<div>Mốc lấy theo: <b>${esc(z.anchor)}</b></div>` : '',
      (z.sources || []).length ? `<div>Nguồn: ${(z.sources || []).map(esc).join('; ')}</div>` : '',
      (z.tags || []).length ? `<div>${(z.tags || []).map(esc).join('; ')}</div>` : '',
      z.aux && z.aux.length ? `<div>Điểm cộng: ${z.aux.map(esc).join(', ')}</div>` : '',
      z.stance && z.stance !== 'giu' ? `<div><b>${esc(STANCE_TEXT[z.stance])}</b></div>` : '',
    ];
    return lines.filter(Boolean).join('');
  }

  function renderHtml(kz, opts) {
    injectCss();
    const items = (kz && kz.items) || [];
    if (!items.length) return '';
    const cls = (z) => (z.role === 'resistance' ? 'res' : z.role === 'support' ? 'sup' : 'inside');
    const row = (z) => {
      const k = zkey(z);
      return `<details class="kz ${cls(z)}${z.grade === 'yeu' ? ' weak' : ''}" data-zk="${esc(k)}" ontoggle="AiKeyZones.toggle(this)"${OPEN.has(k) ? ' open' : ''}>
      <summary><span class="kz-band">${z.lo === z.hi ? esc(z.lo) : `${esc(z.lo)} – ${esc(z.hi)}`}</span></summary>
      <div class="kz-body">${bodyHtml(z)}</div>
    </details>`;
    };
    const above = items.filter((z) => z.mid > kz.price);
    const below = items.filter((z) => z.mid <= kz.price);
    return `<div class="ai-sec">Mốc kháng cự / hỗ trợ${(opts && opts.mark) || ''}</div>
      ${above.map(row).join('')}
      <div class="kz-price">giá hiện tại ${esc(kz.price)}</div>
      ${below.map(row).join('')}`;
  }

  return { build, finalize, applyUpdate, parseTraderZones, toLevels, renderHtml, toggle, CFG, _test: { srChannels, pivotsOf, auxLevels, reaction, overlap } };
})();