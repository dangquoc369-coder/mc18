/**
 * ai-indicators.js
 * Engine "HỆ THỐNG FOLLOW XU HƯỚNG ĐA KHUNG THỜI GIAN" + dựng snapshot thống nhất gửi cho AI.
 *
 * CODE quyết định (AI không được thay đổi):
 *   - Cấu trúc hệ thống: 3 nến mỗi bên + giá đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn (dùng cho setup, SL và Fibonacci)
 *   - Cấu trúc thông thường: đọc trực tiếp từ StructureModule (HH/HL/LH/LL, BOS/CHoCH, dải hỗ trợ/kháng cự)
 *   - Sóng tăng = cấu trúc tăng + RSI > WMA45
 *   - Sóng điều chỉnh, mở rộng / thu hẹp 3 đường RSI, vùng trọng yếu RSI 40 (chiều giảm: 60)
 *   - Bảng mapping toàn diện từ W1 -> D3 -> D1 -> H8-H12 -> H6-H8 -> H4-H6, checklist, giá vào, SL, dời SL
 * Chiều SELL = đúng logic BUY chạy trên chuỗi giá lật ngược (đối xứng tuyệt đối).
 *
 * Tất cả tính trên NẾN ĐÃ ĐÓNG. Nến đang chạy chỉ dùng để lấy giá hiện tại.
 * Phụ thuộc: fetchKlines(symbol, interval, limit), getProviderFor(symbol), StructureModule (tuỳ chọn).
 * Nến: { time (giây), open, high, low, close, volume }.
 */
const AiIndicators = (function () {
  // ===================== THAM SỐ (chỉnh tại đây) =====================
  const CFG = {
    ema: 21, rsi: 14, rsiEma: 9, rsiWma: 45, atr: 14,
    side: 3,                  // số nến thấp hơn/cao hơn mỗi bên đỉnh/đáy
    emaPierce: 'close',       // 'close' = phải ĐÓNG CỬA qua EMA21 (râu không tính); 'wick' = râu xuyên là đủ
    minLegAtr: 1.5,           // biên độ tối thiểu giữa đỉnh và đáy (x ATR) - mục VI
    firstRetraceMax: 0.618,   // chỉ cho cấu trúc đầu tiên - mục V
    fastLegAtr: 6,            // "tăng quá nhanh": sóng dài >= 6 ATR ...
    fastSpeed: 0.35,          // ... và đi >= 0.35 ATR mỗi nến
    fastRetraceMax: 0.5,      // mục VIII
    rsiKey: 40,               // vùng trọng yếu RSI (chiều giảm tự thành 60)
    rsiKeyTol: 2,             // cho phép thủng nhẹ
    corrLookback: 99,         // tìm pha điều chỉnh trong 99 nến
    corrDoneBars: 12,         // đã đóng trên WMA45 quá 12 nến -> pha điều chỉnh coi như xong
    minSpread: 8,             // 3 đường RSI mở rộng tối thiểu (điểm RSI) mới tính là điều chỉnh rõ
    pullbackSpread: 12,       // nhịp hồi "đủ mạnh" không cần chạm trọng yếu: độ mở 3 đường RSI tối thiểu ...
    pullbackRsiMove: 10,      // ... và RSI đã di chuyển ngược chiều tối thiểu (điểm RSI)
    narrowRatio: 0.7,         // thu hẹp: độ rộng hiện tại <= 70% lúc rộng nhất
    zoneAtr: 0.75,            // "về vùng hỗ trợ": cách mức <= 0.75 ATR
    slBufferAtr: 0.2,         // đệm SL sau đáy cấu trúc
    minSlAtr: 1.0,            // SL không hẹp hơn 1 ATR khung entry
    maxSlAtr: 4.0,            // SL rộng hơn 4 ATR = giá đã chạy quá xa
    sidewayScore: 65,         // điểm sideway >= mức này = khung sideway
    sidewayWatch: 45,         // >= mức này = nghi ngờ sideway
    erLen: 20,                // số nến đo hiệu suất giá / biên độ
    adxLen: 14,
    trailCap: 'D1',           // trần khung dời SL (>= H4 nghĩa là luôn dời theo đúng khung entry)
    trailCapCounter: 'H12',   // như trên, cho lệnh ngược xu hướng lớn
    waveLookback: 160,        // nhớ các nhịp RSI trong 160 nến
    waveMemory: 60,           // nhịp đã cắt lại WMA45 quá 60 nến thì không còn tính là "đang liên quan"
    chainBars: 30,            // pullback_chain: nhịp cắt lại trong 30 nến gần nhất của chính khung đó
  };
  const MIN_CANDLES = 100; // RSI14 + WMA45 cần tối thiểu ~60 nến

  const TF = {
    M5: { iv: '5m', sec: 300, bars: 60 },
    M10: { iv: '10m', sec: 600, base: 'M5', bars: 40 },
    M15: { iv: '15m', sec: 900, base: 'M5', bars: 60 },
    M30: { iv: '30m', sec: 1800, base: 'M15', bars: 50 },
    H1: { iv: '1h', sec: 3600, bars: 60 },
    H2: { iv: '2h', sec: 7200, base: 'H1', bars: 40 },
    H4: { iv: '4h', sec: 14400, base: 'H1', bars: 50 },
    H6: { iv: '6h', sec: 21600, base: 'H1', bars: 30 },
    H8: { iv: '8h', sec: 28800, base: 'H1', bars: 30 },
    H12: { iv: '12h', sec: 43200, base: 'H1', bars: 30 },
    D1: { iv: '1d', sec: 86400, bars: 60 },
    D3: { iv: '3d', sec: 259200, base: 'D1', bars: 60 },
    W1: { iv: '1w', sec: 604800, base: 'D1', bars: 104 }, // đủ ~2 năm để thấy vùng base tuần
    W2: { iv: '2w', sec: 1209600, base: 'W1', bars: 52 }, // đủ ~2 năm để thấy vùng base 2 tuần
    W3: { iv: '3w', sec: 1814400, base: 'W1', bars: 50 },
    MN: { iv: '1M', sec: 2592000, base: 'W1', bars: 60 },
  };
  const CONTEXT_TFS = ['MN', 'W3', 'W2']; // chỉ để xem bối cảnh, thiếu cũng không sao
  const ORDER = Object.keys(TF); // nhỏ -> lớn
  const rank = (tf) => ORDER.indexOf(tf);
  // Khung quyết định phải lớn hơn khung entry ÍT NHẤT MIN_TF_RATIO lần (áp cho cả setup chuẩn và vào sớm)
  const MIN_TF_RATIO = 4;
  const farEnough = (dTf, eTf) => !eTf || TF[dTf].sec >= MIN_TF_RATIO * TF[eTf].sec;
  const decisionTfs = (row, eTf) => row.decision.concat(midFrames(row)).filter((d) => farEnough(d, eTf));

  // Bảng mapping (mục IX)
  const MAP = [
    { id: 'W1', trend: ['W1'], decision: ['H12', 'D1'], entry: ['H2', 'H4'] },
    { id: 'D3', trend: ['D3'], decision: ['H8', 'H12'], entry: ['H1', 'H2'] },
    { id: 'D1', trend: ['D1'], decision: ['H2', 'H4', 'H6'], entry: ['M30', 'H1'] },
    { id: 'H8-H12', trend: ['H12', 'H8'], decision: ['H1', 'H2'], entry: ['M15', 'M30'] },
    { id: 'H6-H8', trend: ['H8', 'H6'], decision: ['M30', 'H1'], entry: ['M10', 'M15'] },
    { id: 'H4-H6', trend: ['H6', 'H4'], decision: ['M15', 'M30'], entry: ['M5', 'M10'] },
  ];
  const UNIFIED_MODE = {
    rows: ['W1', 'D3', 'D1', 'H8-H12', 'H6-H8', 'H4-H6'],
    anchor: 'W1',
    tfs: ['MN', 'W3', 'W2', 'W1', 'D3', 'D1', 'H12', 'H8', 'H6', 'H4', 'H2', 'H1', 'M30', 'M15', 'M10', 'M5'],
  };
  const MODES = { H: UNIFIED_MODE, D: UNIFIED_MODE, ALL: UNIFIED_MODE };

  // ===================== CHỈ BÁO =====================
  const num = (v) => v !== null && v !== undefined && Number.isFinite(v);

  // EMA khởi tạo bằng SMA; bỏ qua phần null ở đầu chuỗi
  function ema(values, len) {
    const out = new Array(values.length).fill(null);
    const k = 2 / (len + 1);
    let sum = 0;
    let cnt = 0;
    let prev = null;
    values.forEach((v, i) => {
      if (!num(v)) return;
      if (prev === null) {
        sum += v;
        if (++cnt === len) { prev = sum / len; out[i] = prev; }
      } else {
        prev = v * k + prev * (1 - k);
        out[i] = prev;
      }
    });
    return out;
  }

  function wma(values, len) {
    const out = new Array(values.length).fill(null);
    const den = (len * (len + 1)) / 2;
    for (let i = len - 1; i < values.length; i++) {
      let s = 0;
      let ok = true;
      for (let j = 0; j < len; j++) {
        const v = values[i - j];
        if (!num(v)) { ok = false; break; }
        s += v * (len - j);
      }
      if (ok) out[i] = s / den;
    }
    return out;
  }

  // RSI Wilder, trả kèm avgGain/avgLoss để quy đổi mức RSI ra giá
  function rsiCalc(c, len) {
    const rsi = new Array(c.length).fill(null);
    let g = 0;
    let l = 0;
    for (let i = 1; i < c.length; i++) {
      const d = c[i].close - c[i - 1].close;
      const up = Math.max(d, 0);
      const dn = Math.max(-d, 0);
      if (i <= len) { g += up / len; l += dn / len; }
      else { g = (g * (len - 1) + up) / len; l = (l * (len - 1) + dn) / len; }
      if (i >= len) rsi[i] = l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
    }
    return { rsi, avgGain: g, avgLoss: l };
  }

  function atrCalc(c, len) {
    const out = new Array(c.length).fill(null);
    let a = 0;
    for (let i = 0; i < c.length; i++) {
      const p = i ? c[i - 1].close : c[i].open;
      const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - p), Math.abs(c[i].low - p));
      if (i < len) { a += tr / len; if (i === len - 1) out[i] = a; }
      else { a = (a * (len - 1) + tr) / len; out[i] = a; }
    }
    return out;
  }

    const clamp01 = (x) => Math.max(0, Math.min(1, x));

  function adxCalc(c, len) {
    if (c.length < len * 2 + 2) return null;
    let trS = 0, pS = 0, mS = 0, pdi = 0, mdi = 0;
    const dx = [];
    for (let i = 1; i < c.length; i++) {
      const up = c[i].high - c[i - 1].high;
      const dn = c[i - 1].low - c[i].low;
      const pdm = up > dn && up > 0 ? up : 0;
      const mdm = dn > up && dn > 0 ? dn : 0;
      const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
      if (i <= len) { trS += tr; pS += pdm; mS += mdm; }
      else { trS += tr - trS / len; pS += pdm - pS / len; mS += mdm - mS / len; }
      if (i >= len) {
        pdi = trS ? (100 * pS) / trS : 0;
        mdi = trS ? (100 * mS) / trS : 0;
        dx.push(pdi + mdi ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0);
      }
    }
    if (dx.length < len) return null;
    let adx = dx.slice(0, len).reduce((a, b) => a + b, 0) / len;
    for (let k = len; k < dx.length; k++) adx = (adx * (len - 1) + dx[k]) / len;
    return { adx, pdi, mdi };
  }

  // Các thành phần đo sideway (chưa gồm "cấu trúc", vì cần cả 2 chiều -> tính ở finishSideway)
  function sidewayParts(c, e21, atr, rsi, w45) {
    const i = c.length - 1;
    const N = CFG.erLen;
    if (i < N + 12 || !atr[i] || e21[i] === null) return null;
    const a = atr[i];
    let path = 0;
    for (let k = i - N + 1; k <= i; k++) path += Math.abs(c[k].close - c[k - 1].close);
    const er = path > 0 ? Math.abs(c[i].close - c[i - N].close) / path : 0;
    const ax = adxCalc(c, CFG.adxLen);
    let inside = 0, tot = 0, xW = 0;
    for (let k = i - 29; k <= i; k++) {
      if (k < 1 || rsi[k] === null || rsi[k - 1] === null || w45[k] === null || w45[k - 1] === null) continue;
      tot++;
      if (rsi[k] >= 40 && rsi[k] <= 60) inside++;
      if ((rsi[k] - w45[k]) * (rsi[k - 1] - w45[k - 1]) < 0) xW++;
    }
    let xE = 0;
    for (let k = i - N + 1; k <= i; k++) {
      if (e21[k] === null || e21[k - 1] === null) continue;
      if ((c[k].close - e21[k]) * (c[k - 1].close - e21[k - 1]) < 0) xE++;
    }
    let hi = -Infinity, lo = Infinity, hiA = -Infinity, loA = Infinity, hiB = -Infinity, loB = Infinity;
    const half = Math.floor(N / 2);
    for (let k = i - N + 1; k <= i; k++) {
      hi = Math.max(hi, c[k].high); lo = Math.min(lo, c[k].low);
      if (k <= i - half) { hiA = Math.max(hiA, c[k].high); loA = Math.min(loA, c[k].low); }
      else { hiB = Math.max(hiB, c[k].high); loB = Math.min(loB, c[k].low); }
    }
    return {
      er,
      adx: ax ? ax.adx : null,
      inBand: tot ? inside / tot : 0,
      xW, xE,
      widthAtr: (hi - lo) / a,
      contracting: hiB - loB <= 0.7 * (hiA - loA),
      slope: e21[i - 10] !== null ? Math.abs(e21[i] - e21[i - 10]) / a : null,
      hi, lo,
      posPct: hi > lo ? ((c[i].close - lo) / (hi - lo)) * 100 : 50,
    };
  }

  function finishSideway(p, noStruct) {
    if (!p) return null;
    const parts = {
      er: clamp01((0.4 - p.er) / 0.3),
      adx: p.adx === null ? 0.5 : clamp01((25 - p.adx) / 10),
      rsi_band: clamp01((p.inBand - 0.5) / 0.4),
      rsi_cross: clamp01(p.xW / 4),
      ema_cross: clamp01(p.xE / 4),
      width: clamp01((9 - p.widthAtr) / 5),
      slope: p.slope === null ? 0.5 : clamp01((1.5 - p.slope) / 1.2),
      no_structure: noStruct ? 1 : 0,
    };
    const W = { er: 0.2, adx: 0.2, rsi_band: 0.15, rsi_cross: 0.1, ema_cross: 0.1, width: 0.1, slope: 0.05, no_structure: 0.1 };
    let s = 0;
    Object.keys(W).forEach((k) => { s += W[k] * parts[k]; });
    const score = Math.round(s * 100);
    const reasons = [];
    if (parts.adx >= 0.7) reasons.push(`ADX ${p.adx.toFixed(0)} thấp: lực xu hướng yếu`);
    if (parts.er >= 0.7) reasons.push(`giá đi vòng, hiệu suất ${p.er.toFixed(2)} (xu hướng thật > 0.4)`);
    if (parts.rsi_band >= 0.7) reasons.push(`RSI ${Math.round(p.inBand * 100)}% thời gian trong 40-60`);
    if (parts.rsi_cross >= 0.5) reasons.push(`RSI cắt WMA45 ${p.xW} lần/30 nến`);
    if (parts.ema_cross >= 0.5) reasons.push(`giá đóng cửa cắt EMA21 ${p.xE} lần/${CFG.erLen} nến`);
    if (parts.width >= 0.7) reasons.push(`biên độ chỉ ${p.widthAtr.toFixed(1)} ATR`);
    if (noStruct) reasons.push('chưa có cấu trúc hệ thống ở cả hai chiều');
    if (p.contracting && score >= CFG.sidewayWatch) reasons.push('biên độ đang co hẹp: chú ý nến phá biên');
    return {
      score,
      label: score >= CFG.sidewayScore ? 'sideway' : score >= CFG.sidewayWatch ? 'nghi_ngo' : 'co_xu_huong',
      adx: p.adx, er: p.er, inBand: p.inBand, xW: p.xW, xE: p.xE, widthAtr: p.widthAtr,
      contracting: p.contracting, hi: p.hi, lo: p.lo, posPct: p.posPct, reasons,
    };
  }

  // Giá đóng nến kế tiếp để RSI bằng mức `level`
  function priceAtRsi(level, close, g, l, len) {
    const rs = level / (100 - level);
    const down = (len - 1) * (g / rs - l);
    return down >= 0 ? close - down : close + (len - 1) * (rs * l - g);
  }

  // ===================== ĐỈNH/ĐÁY + CẤU TRÚC HỆ THỐNG =====================
  // 3 nến mỗi bên + giá đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn (>= 1.5 ATR). Duyệt tiến, không nhìn trước tương lai.
  function analyzeStructure(c, e21, atr) {
    const pivots = [];
    const events = [];
    let trend = 0;
    let key = null;            // đáy bảo vệ (chiều tăng) / đỉnh bảo vệ (chiều giảm)
    let trendOrigin = null;    // L0 (chiều tăng) / H0 (chiều giảm) nơi bắt đầu xu hướng hiện tại
    let firstRetrace = null;
    let seek = null;           // 'high' | 'low'
    let cand = -1;

    const pierced = (from, to, wantHigh) => {
      for (let k = from + 1; k <= to; k++) {
        if (e21[k] === null) continue;
        const v = CFG.emaPierce === 'close' ? c[k].close : wantHigh ? c[k].low : c[k].high;
        if (wantHigh ? v < e21[k] : v > e21[k]) return true;
      }
      return false;
    };
    const sideOk = (idx, isHigh) => {
      if (idx < CFG.side) return false;
      for (let j = 1; j <= CFG.side; j++) {
        if (isHigh ? c[idx - j].high > c[idx].high || c[idx + j].high > c[idx].high
          : c[idx - j].low < c[idx].low || c[idx + j].low < c[idx].low) return false;
      }
      return true;
    };
    const anyClose = (from, to, fn) => {
      for (let k = from + 1; k <= to; k++) if (fn(c[k].close)) return true;
      return false;
    };

    // Xác nhận cấu trúc ĐẦU TIÊN từ 5 đỉnh/đáy xen kẽ
    const tryConfirm = (j) => {
      if (pivots.length < 5) return;
      const [a0, b1, a1, , a2] = pivots.slice(-5);
      const dir = a2.high ? -1 : 1;
      const s = (v) => v * dir;
      const wave1 = s(b1.price) - s(a0.price);
      if (!(wave1 > 0)) return;
      const retr = (s(b1.price) - s(a1.price)) / wave1;
      if (retr > CFG.firstRetraceMax) return;
      if (!(s(a2.price) > s(a1.price))) return;
      // sóng 3 phải có THÂN NẾN ĐÓNG CỬA vượt đỉnh sóng 1 (mục VII)
      if (!anyClose(a1.idx, j, (x) => s(x) > s(b1.price))) return;
      if (anyClose(a2.idx, j, (x) => s(x) < s(a2.price))) return;
      trend = dir;
      key = a2;
      trendOrigin = { idx: a0.idx, price: a0.price, high: a0.high };
      firstRetrace = retr;
      events.push({ type: dir === 1 ? 'confirm_up' : 'confirm_down', level: b1.price, idx: j });
    };

    const confirm = (isHigh, j) => {
      pivots.push({ high: isHigh, idx: cand, price: isHigh ? c[cand].high : c[cand].low, confirmIdx: j });
      const p = pivots[pivots.length - 1];
      // đáy mới cao hơn -> dời mức trọng yếu (và ngược lại)
      if (trend === 1 && !isHigh && p.price > key.price) key = p;
      else if (trend === -1 && isHigh && p.price < key.price) key = p;
      else if (trend === 0) tryConfirm(j);
      // chuyển sang tìm cực trị ngược lại
      seek = isHigh ? 'low' : 'high';
      let best = p.idx + 1;
      for (let k = best + 1; k <= j; k++) {
        if (isHigh ? c[k].low < c[best].low : c[k].high > c[best].high) best = k;
      }
      cand = best;
    };

    for (let j = CFG.ema - 1; j < c.length; j++) {
      if (trend !== 0 && (trend === 1 ? c[j].close < key.price : c[j].close > key.price)) {
        events.push({ type: trend === 1 ? 'broken_up' : 'broken_down', level: key.price, idx: j });
        trend = 0;
        key = null;
        trendOrigin = null;
        firstRetrace = null;
      }
      if (seek === null) { seek = c[j].close >= e21[j] ? 'high' : 'low'; cand = j; continue; }
      const isHigh = seek === 'high';
      const last = pivots[pivots.length - 1];
      // đáy/đỉnh trước bị vượt khi chưa có cực trị đối diện -> dời nó ra điểm mới
      if (last && (isHigh ? c[j].low < last.price : c[j].high > last.price)) {
        last.idx = j;
        last.price = isHigh ? c[j].low : c[j].high;
        last.confirmIdx = j;
        cand = -1;
        continue;
      }
      if (cand < 0 || (isHigh ? c[j].high > c[cand].high : c[j].low < c[cand].low)) cand = j;
      if (j - cand < CFG.side) continue;
      if (!sideOk(cand, isHigh)) continue;
      if (!pierced(cand, j, isHigh)) continue;
      const price = isHigh ? c[cand].high : c[cand].low;
      if (last && Math.abs(price - last.price) < CFG.minLegAtr * (atr[cand] || atr[j] || 0)) continue;
      confirm(isHigh, j);
    }
    return { pivots, events, trend, key, trendOrigin, firstRetrace };
  }

  // Sóng gần nhất theo chiều tăng và mức hồi của nó (tính cả râu)
  function currentSwing(c, pivots, atr) {
    const i = c.length - 1;
    const lows = pivots.filter((p) => !p.high);
    for (let k = lows.length - 1; k >= 0; k--) {
      const L = lows[k];
      let peakIdx = L.idx;
      for (let j = L.idx + 1; j <= i; j++) if (c[j].high > c[peakIdx].high) peakIdx = j;
      const peak = c[peakIdx].high;
      const prevHigh = [...pivots].reverse().find((p) => p.high && p.idx < L.idx);
      if (prevHigh && peak <= prevHigh.price) continue; // vẫn nằm trong nhịp điều chỉnh của sóng cũ
      if (!(peak > L.price)) continue;
      let pull = peak;
      for (let j = peakIdx + 1; j <= i; j++) pull = Math.min(pull, c[j].low);
      const a = atr[peakIdx] || atr[i];
      const legAtr = (peak - L.price) / a;
      const bars = Math.max(1, peakIdx - L.idx);
      return {
        from: L.price, to: peak, pull,
        retrace: (peak - pull) / (peak - L.price),
        fast: legAtr >= CFG.fastLegAtr && legAtr / bars >= CFG.fastSpeed,
        legAtr,
      };
    }
    return null;
  }

    // Liệt kê MỌI nhịp "RSI dưới cả EMA9 và WMA45" trong waveLookback nến, gộp nhịp rời rạc.
  // Trong không gian lật, nhịp này chính là nhịp RSI THỰC vọt lên (hồi của xu hướng giảm).
  function rsiWaves(r, e, w) {
    const i = r.length - 1;
    const has = (k) => k >= 0 && r[k] !== null && e[k] !== null && w[k] !== null;
    const spread = (k) => Math.max(r[k], e[k], w[k]) - Math.min(r[k], e[k], w[k]);
    const aboveBoth = (k) => r[k] > e[k] && r[k] > w[k];
    const lo = Math.max(1, i - CFG.waveLookback);
    const gapAbove = (a, b) => { for (let m = a + 1; m < b; m++) if (has(m) && r[m] > w[m]) return true; return false; };

    const runs = [];
    let cur = null;
    for (let k = lo; k <= i; k++) {
      if (!has(k) || !(r[k] < e[k] && r[k] < w[k])) continue;
      // gộp: cách <= 4 nến, hoặc giữa chừng RSI chưa từng quay lên trên WMA45
      if (cur && (k - cur.last <= 4 || !gapAbove(cur.last, k))) cur.last = k;
      else { cur = { first: k, last: k }; runs.push(cur); }
    }

    return runs.map((run, n) => {
      const prevLast = n ? runs[n - 1].last : lo - 1;
      let start = run.first;
      while (start - 1 > prevLast && has(start - 1) && !aboveBoth(start - 1)) start--;
      let recrossIdx = null;
      for (let m = run.last + 1; m <= i; m++) if (has(m) && r[m] > w[m]) { recrossIdx = m; break; }
      const end = recrossIdx !== null ? recrossIdx : i;
      let minRsi = Infinity, maxSpread = 0, peakIdx = start;
      for (let k = start; k <= run.last; k++) {
        if (!has(k)) continue;
        minRsi = Math.min(minRsi, r[k]);
        if (spread(k) > maxSpread) { maxSpread = spread(k); peakIdx = k; }
      }
      let narrowedIdx = null;
      if (maxSpread >= CFG.minSpread) {
        for (let k = peakIdx; k <= end; k++) {
          if (has(k) && spread(k) <= CFG.narrowRatio * maxSpread) { narrowedIdx = k; break; }
        }
      }
      let preMax = r[start];
      for (let k = Math.max(0, start - 30); k < start; k++) if (has(k)) preMax = Math.max(preMax, r[k]);
      let wasUp = false;
      for (let k = Math.max(0, start - 60); k < start; k++) if (has(k) && r[k] > w[k]) { wasUp = true; break; }
      return { start, last: run.last, peakIdx, maxSpread, minRsi, rsiDrop: Math.max(0, preMax - minRsi), narrowedIdx, recrossIdx, wasUp };
    });
  }
  
  // ===================== MOMENTUM: RSI + EMA9 + WMA45 =====================
  function momentum(r, e, w) {
    const i = r.length - 1;
    const has = (k) => k >= 0 && r[k] !== null && e[k] !== null && w[k] !== null;
    if (!has(i)) return null;
    const spread = (k) => Math.max(r[k], e[k], w[k]) - Math.min(r[k], e[k], w[k]);
    let crossUp = null;
    for (let k = i; has(k - 1); k--) {
      if (r[k] > w[k] && r[k - 1] <= w[k - 1]) { crossUp = i - k; break; }
    }
    const out = {
      rsi: r[i], ema9: e[i], wma45: w[i], spread: spread(i),
      above: r[i] > w[i],
      crossUpBarsAgo: r[i] > w[i] ? crossUp : null,
      correction: null,
      sideway: false,
      lines: 'dan_xen',
    };
    // 3 đường RSI: mở rộng tăng / mở rộng giảm / thu hẹp / đan xen
    let widest = 0;
    for (let k = i - 14; k <= i; k++) if (has(k)) widest = Math.max(widest, spread(k));
    if (widest >= CFG.minSpread && spread(i) <= CFG.narrowRatio * widest) out.lines = 'thu_hep';
    else if (spread(i) >= CFG.minSpread && r[i] > e[i] && e[i] > w[i]) out.lines = 'mo_rong_tang';
    else if (spread(i) >= CFG.minSpread && r[i] < e[i] && e[i] < w[i]) out.lines = 'mo_rong_giam';

    // Sideway loại 1: 3 đường cắt qua lại liên tục trong 40-60
    let inside = 0;
    let total = 0;
    let xW = 0;
    let xE = 0;
    for (let k = i - 29; k <= i; k++) {
      if (!has(k) || !has(k - 1)) continue;
      total++;
      if (r[k] >= 40 && r[k] <= 60) inside++;
      if ((r[k] - w[k]) * (r[k - 1] - w[k - 1]) < 0) xW++;
      if ((r[k] - e[k]) * (r[k - 1] - e[k - 1]) < 0) xE++;
    }
    out.sideway = total >= 20 && inside / total >= 0.85 && xW >= 2 && xW + xE >= 6;

        // Nhớ nhiều nhịp: lấy nhịp ĐÁNG KỂ gần nhất (không để nhịp dip nhỏ mới xoá nhịp lớn trước đó)
    const waves = rsiWaves(r, e, w);
    out.waves = waves;
    const sig = waves.filter((x) => x.wasUp && x.maxSpread >= CFG.minSpread &&
      (x.recrossIdx === null || i - x.recrossIdx <= CFG.waveMemory));
    const wv = sig[sig.length - 1];
    if (!wv) return out;
    const finished = wv.recrossIdx !== null && i - wv.recrossIdx > CFG.corrDoneBars;
    const turning = r[i] > e[i] && r[i] > r[i - 2];
    out.correction = {
      start: wv.start,
      barsAgo: i - wv.start,
      minRsi: wv.minRsi,
      rsiDrop: wv.rsiDrop,
      maxSpread: wv.maxSpread,
      keyOk: wv.minRsi >= CFG.rsiKey - CFG.rsiKeyTol,
      finished,
      narrowedEver: wv.narrowedIdx !== null,
      narrowing: turning || wv.narrowedIdx !== null || (spread(i) <= CFG.narrowRatio * wv.maxSpread && r[i] >= r[i - 2]),
    };
    return out;
  }

  // ===================== CẤU TRÚC THÔNG THƯỜNG (từ StructureModule của app) =====================
  function readOrdinaryStructure(closed, px) {
    if (typeof StructureModule === 'undefined' || typeof StructureModule.compute !== 'function') return null;
    const cfg = typeof StructureModule.getDefaults === 'function'
      ? StructureModule.getDefaults()
      : { pivLen: 5, brkMode: 'close', wmaLen: 100, atrLen: 14, smoothLen: 21, bandMult: 2 };
    const i = closed.length - 1;
    if (i < 2 * cfg.pivLen + 2) return null;
    const ms = StructureModule.compute(closed, cfg);
    const tr = ms.trend[i] || 0;
    const lastBrk = ms.breaks.length ? ms.breaks[ms.breaks.length - 1] : null;
    const lastChoch = ms.chochs.length ? ms.chochs[ms.chochs.length - 1] : null;
    return {
      trend: tr === 1 ? 'up' : tr === -1 ? 'down' : 'none',
      last_break: lastBrk
        ? { type: lastBrk.text, direction: lastBrk.up ? 'up' : 'down', level: px(lastBrk.level), bars_ago: i - lastBrk.x1 }
        : null,
      last_choch: lastChoch
        ? { direction: lastChoch.up ? 'up' : 'down', bars_ago: i - lastChoch.idx }
        : null,
      recent_pivots: ms.pivots.slice(-6).map((p) => ({ label: p.text, price: px(p.price), bars_ago: i - p.idx })),
      support_band: tr === 1 && ms.lower[i] !== null ? px(ms.lower[i]) : null,
      resistance_band: tr === -1 && ms.upper[i] !== null ? px(ms.upper[i]) : null,
    };
  }

  // ===================== PHÂN TÍCH 1 CHUỖI NẾN =====================
  function analyze(closed, skipSw) {
    const closes = closed.map((x) => x.close);
    const e21 = ema(closes, CFG.ema);
    const atr = atrCalc(closed, CFG.atr);
    const rc = rsiCalc(closed, CFG.rsi);
    const e9 = ema(rc.rsi, CFG.rsiEma);
    const w45 = wma(rc.rsi, CFG.rsiWma);
    const i = closed.length - 1;
    const st = analyzeStructure(closed, e21, atr);
    return {
      c: closed, i,
      e21, rsiArr: rc.rsi,            // <-- thêm
      ema21: e21[i], atr: atr[i],
      st,
      swing: currentSwing(closed, st.pivots, atr),
      mom: momentum(rc.rsi, e9, w45),
      keyRsiPrice: priceAtRsi(CFG.rsiKey, closes[i], rc.avgGain, rc.avgLoss, CFG.rsi),
      swParts: skipSw ? null : sidewayParts(closed, e21, atr, rc.rsi, w45),
      sw: null,
    };
  }

  // Lật ngược giá: logic BUY áp trên chuỗi này chính là logic SELL
  const mirror = (c) => c.map((x) => ({ time: x.time, open: -x.open, high: -x.low, low: -x.high, close: -x.close, volume: x.volume }));

  function analyzeBoth(closed) {
    const up = analyze(closed);
    const dn = analyze(mirror(closed), true);
    const noStruct = up.st.trend !== 1 && dn.st.trend !== 1;
    up.sw = finishSideway(up.swParts, noStruct);
    dn.sw = up.sw; // dùng giá thật nên 2 chiều giống nhau
    return { up, dn };
  }
  const view = (A, tf, dir) => (A[tf] ? (dir === 1 ? A[tf].up : A[tf].dn) : null);

  const isSideway = (v) => !!v && !!v.mom && (v.mom.sideway || (v.sw && v.sw.score >= CFG.sidewayScore));
  // Trạng thái sóng của 1 khung (mục II, III, XIII, XIV)
  function waveState(both) {
    const m = both.up.mom;
    if (!m) return 'khong_du_du_lieu';
    for (const [v, name] of [[both.up, 'tang'], [both.dn, 'giam']]) {
      if (v.st.trend !== 1) continue;
      if (v.mom.correction && !v.mom.above) return `dieu_chinh_trong_xu_huong_${name}`;
      if (v.mom.above) return `song_${name}`;
      return `giu_cau_truc_${name}_momentum_yeu`;
    }
    if (isSideway(both.up)) return 'sideway_trong_khung';
    if (both.up.mom.crossUpBarsAgo !== null && both.up.mom.crossUpBarsAgo <= 3) return 'vao_song_tang_som_chua_co_cau_truc';
    if (both.dn.mom.crossUpBarsAgo !== null && both.dn.mom.crossUpBarsAgo <= 3) return 'vao_song_giam_som_chua_co_cau_truc';
    return 'chua_co_cau_truc';
  }

  // ===================== SETUP THEO CHECKLIST =====================
  const lastBroken = (v, price) => {
    // đỉnh gần nhất đã bị phá bằng giá đóng và đang nằm dưới giá
    for (let k = v.st.pivots.length - 1; k >= 0; k--) {
      const p = v.st.pivots[k];
      if (!p.high || p.price >= price) continue;
      for (let j = p.idx + 1; j <= v.i; j++) if (v.c[j].close > p.price) return p;
    }
    return null;
  };

    // SL = đáy (chiều tăng) / đỉnh (chiều giảm, trong không gian lật cũng là đáy) cấu trúc hệ thống
  // ĐÃ XÁC NHẬN GẦN NHẤT, thuộc xu hướng hiện tại và nằm dưới giá tham chiếu.
  function nearestStop(v, ref) {
    const from = v.st.trendOrigin ? v.st.trendOrigin.idx : 0;
    for (let k = v.st.pivots.length - 1; k >= 0; k--) {
      const p = v.st.pivots[k];
      if (!p.high && p.idx >= from && p.price < ref) return p;
    }
    return v.st.key;
  }

  function atZone(v) {
    const corr = v.mom.correction;
    let pull = Infinity;
    for (let k = corr.start; k <= v.i; k++) pull = Math.min(pull, v.c[k].low);
    const levels = v.st.pivots.filter((p) => p.idx < corr.start).slice(-8).map((p) => p.price);
    levels.push(v.keyRsiPrice);
    return corr.minRsi <= 50 || levels.some((l) => Math.abs(l - pull) <= CFG.zoneAtr * v.atr);
  }

  // Khung trung gian nằm giữa khung entry lớn nhất và khung quyết định nhỏ nhất của dòng (ví dụ dòng W1: H6, H8)
  function midFrames(row) {
    const lo = Math.max(...row.entry.map(rank));
    const hi = Math.min(...row.decision.map(rank));
    return ORDER.filter((tf) => rank(tf) > lo && rank(tf) < hi);
  }

  // Nhịp hồi đủ mạnh theo RSI (không cần chạm trọng yếu): 3 đường mở rộng đủ rộng và RSI đã đi đủ xa
  const strongPull = (k) => k.maxSpread >= CFG.pullbackSpread && k.rsiDrop >= CFG.pullbackRsiMove;

  // Chọn khung hồi: ưu tiên khung LỚN NHẤT có nhịp hồi "đủ" (giá về vùng HOẶC RSI hồi mở rộng mạnh) và chưa phá trọng yếu.
  function pickDecision(A, row, dir, onlyTf, entryTf) {
    const mk = (tf, mid) => ({ tf, mid, v: !onlyTf || tf === onlyTf ? view(A, tf, dir) : null });
    const cands = row.decision
      .map((tf) => mk(tf, false))
      .concat(midFrames(row).map((tf) => mk(tf, true)))
      .filter((x) => farEnough(x.tf, entryTf))
      .filter((x) => x.v && x.v.mom && x.v.mom.correction && x.v.st.trend !== -1)
      .map((x) => {
        const k = x.v.mom.correction;
        const zone = atZone(x.v);
        const strong = strongPull(k);
        return { ...x, zone, strong, ok: k.keyOk && (zone || strong) };
      });
    if (!cands.length) return null;
    const fin = (x) => (x.v.mom.correction.finished ? 1 : 0);
    const score = (x) => {
      const k = x.v.mom.correction;
      return (k.keyOk ? 100 : 0) + (k.narrowing ? 50 : 0) + Math.min(40, k.maxSpread) - (k.finished ? 30 : 0);
    };
    const okList = cands.filter((x) => x.ok).sort((a, b) => fin(a) - fin(b) || rank(b.tf) - rank(a.tf) || score(b) - score(a));
    if (okList.length) return okList[0];
    // chưa khung nào đủ: lấy khung quyết định chuẩn của dòng có điểm tốt nhất (để báo "đang hồi"), nếu không có thì khung trung gian lớn nhất
    const std = cands.filter((x) => !x.mid).sort((a, b) => score(b) - score(a));
    return std[0] || cands.sort((a, b) => rank(b.tf) - rank(a.tf))[0];
  }

  function pickEntry(A, row, dir, decision, onlyTf) {
    const since = decision ? decision.v.c[decision.v.mom.correction.start].time : null;
    const wantOrd = dir === 1 ? 'up' : 'down';
    const opts = row.entry
      .filter((tf) => !onlyTf || tf === onlyTf)
      .map((tf) => ({ tf, v: view(A, tf, dir) }))
      .filter((x) => x.v && x.v.mom)
      .map((x) => {
        const hasSt = x.v.st.trend === 1;
        const after = hasSt && since !== null && x.v.c[x.v.st.key.idx].time >= since;
        const ordOk = A[x.tf].ordTrend === wantOrd; // cấu trúc thông thường đã theo chiều lệnh
        return { ...x, hasSt, after, ordOk, rsiOk: x.v.mom.above };
      });
    const score = (x) => (x.hasSt ? 4 : 0) + (x.after ? 2 : 0) + (x.rsiOk ? 1 : 0) + (x.ordOk ? 1.5 : 0);
    return opts.sort((a, b) => score(b) - score(a))[0] || null;
  }
    function riskInfo(entryP, sl, atrV, px) {
    const d = entryP - sl; // không gian đã lật: luôn dương
    return { dist: px(d), pct: Number(((d / Math.abs(entryP)) * 100).toFixed(3)), atr_mult: Number((d / atrV).toFixed(2)) };
  }

  // TP: cấu trúc trước (tối đa 3), thiếu thì bù mốc tham chiếu 2R/3R. Mỗi TP kèm R và %.
  function calcTargets(entryP, risk, e, decision, trend, dir, px) {
    const out = [];
    [decision && decision.v, trend.v]
      .filter(Boolean)
      .flatMap((v) => v.st.pivots.filter((p) => p.high && p.price > entryP).map((p) => p.price))
      .concat(trend.v.swing && trend.v.swing.to > entryP ? [trend.v.swing.to] : [])
      .sort((a, b) => a - b)
      .forEach((t) => {
        if (out.length < 3 && !out.some((x) => Math.abs(x.raw - t) < e.atr)) out.push({ raw: t, kind: 'cấu trúc' });
      });
    [2, 3].forEach((r) => {
      const t = entryP + r * risk;
      if (out.length < 3 && !out.some((x) => Math.abs(x.raw - t) < e.atr)) out.push({ raw: t, kind: 'tham chiếu' });
    });
    return out
      .sort((a, b) => a.raw - b.raw)
      .map((x) => ({
        price: px(x.raw * dir),
        r: Number(((x.raw - entryP) / risk).toFixed(2)),
        pct: Number((((x.raw - entryP) / Math.abs(entryP)) * 100).toFixed(2)),
        kind: x.kind,
      }));
  }
  const MANAGE_DOWN = { H4: ['H2', 'H1'], H2: ['H1', 'M30'], H1: ['M30', 'M10-M15'], M30: ['M15', 'M5-M10'], M15: ['M10', 'M5'], M10: ['M5', 'M5'] };

function evaluateRow(A, row, dir, mode, price, px, opt = {}) {
    const trendOpts = row.trend
      .map((tf) => ({ tf, v: view(A, tf, dir) }))
      .filter((x) => x.v && x.v.mom && x.v.st.trend === 1)
      .sort((a, b) => Number(b.v.mom.above) - Number(a.v.mom.above));
    const trend = trendOpts[0];
    if (!trend) return null;

    const checks = [];
    // Mỗi điều kiện có 2 câu: câu khi ĐÃ đạt và câu khi CHƯA đạt (đang bị gì, cần thấy gì)
    const check = (okText, failText, ok, required) => checks.push({ label: ok ? okText : failText, ok: !!ok, required: required !== false });

    // Nếu khung W1 chưa có xu hướng rõ (sideway/đang dựng cấu trúc mới), các dòng intraday dùng D1 làm neo phụ
    const w1HasTrend = A.W1 && (A.W1.up.st.trend === 1 || A.W1.dn.st.trend === 1);
    const isIntradayRow = rank(row.trend[0]) < rank('D1');
    const anchorTf = !w1HasTrend && isIntradayRow && A.D1 ? 'D1' : mode.anchor;
    const anchor = view(A, anchorTf, dir);
    const anchorOpp = view(A, anchorTf, -dir);
    const isAnchorRow = row.trend.includes(anchorTf);
    const counter = !!anchor && !isAnchorRow && anchor.st.trend === -1;
    const side = dir === 1 ? 'buy' : 'sell';
    const word = dir === 1 ? 'tăng' : 'giảm';
    const above = dir === 1 ? 'trên' : 'dưới';
    const ext = dir === 1 ? 'đáy' : 'đỉnh';
    const rsiKeyLevel = dir === 1 ? 40 : 60;
    const zoneName = dir === 1 ? 'hỗ trợ' : 'kháng cự';

    check(`${trend.tf} vẫn đang trong xu hướng ${word}`, `${trend.tf} không còn xu hướng ${word}`, true);
    check(`Lực ${word} của ${trend.tf} còn giữ (RSI chưa qua mốc ${rsiKeyLevel})`, `Lực ${word} của ${trend.tf} đã gãy (RSI qua mốc ${rsiKeyLevel})`, trend.v.mom.rsi >= CFG.rsiKey - CFG.rsiKeyTol);
    check(`${trend.tf} đang có xu hướng rõ, không đi ngang`, `${trend.tf} đang đi ngang: chờ giá thoát khỏi vùng đi ngang`, !isSideway(trend.v));
    // Lệnh thuận: RSI khung lớn có thể đã quay ngược khi đang hồi (chỉ là thông tin, phụ). Lệnh đánh ngược: bắt buộc đủ sóng.
    check(`RSI ${trend.tf} đang ${above} đường WMA45 (đà ${word} đang chạy)`, `RSI ${trend.tf} chưa ở ${above} đường WMA45 (đà ${word} đang tạm nghỉ)`, trend.v.mom.above, counter);

    if (counter) {
      check(`Đánh ngược: ${anchorTf} đang có nhịp hồi`, `Đánh ngược: ${anchorTf} chưa có nhịp hồi nên chưa được đánh ngược`, anchorOpp.mom && anchorOpp.mom.correction && !anchorOpp.mom.correction.finished);
      check(`Đánh ngược: ${anchorTf} không đi ngang`, `Đánh ngược: ${anchorTf} đang đi ngang`, anchorOpp.mom && !isSideway(anchorOpp));
    } else if (anchor) {
      // phá trọng yếu mà chưa có cấu trúc mới -> ngừng follow (mục XVIII)
      const lastEv = anchor.st.events[anchor.st.events.length - 1];
      const strictBreak = isAnchorRow || rank(row.trend[0]) >= rank('D3');
      check(`Khung lớn ${anchorTf} chưa bị phá cấu trúc`, `Khung lớn ${anchorTf} vừa bị phá cấu trúc: chờ cấu trúc mới`, !lastEv || lastEv.type !== 'broken_up', strictBreak);
      if (!isAnchorRow) check(`Khung lớn ${anchorTf} cũng đang ${word}`, `Khung lớn ${anchorTf} chưa có xu hướng ${word}`, anchor.st.trend === 1, false);
    }

    const decision = pickDecision(A, row, dir, opt.decisionTf, opt.entryTf);
    check(`Đã có nhịp hồi để chờ vào lệnh`, `Chưa có nhịp hồi ở ${decisionTfs(row, opt.entryTf).join('/')}: chờ giá hồi ngược lại rồi mới tính`, decision);
    if (decision) {
      const k = decision.v.mom.correction;
      check(`Nhịp hồi ${decision.tf} chưa đi quá sâu (RSI chưa qua mốc ${rsiKeyLevel})`, `Nhịp hồi ${decision.tf} đã đi quá sâu (RSI qua mốc ${rsiKeyLevel}): có thể đang đảo chiều`, k.keyOk);
      check(`${decision.tf} đã hồi đủ (${decision.zone ? 'giá về vùng ' + zoneName : 'RSI đã hồi mạnh'})`, `${decision.tf} hồi chưa đủ: chờ giá về vùng ${zoneName} hoặc RSI hồi mạnh thêm`, decision.zone || decision.strong);
      check(`Lực hồi ${decision.tf} đang yếu dần (3 đường RSI đang chụm lại)`, `Lực hồi ${decision.tf} chưa yếu đi (3 đường RSI chưa chụm lại)`, k.narrowing, false);
    }

    // Nhịp hồi của sóng khung lớn
    const sw = trend.v.swing;
    const pct = sw ? (sw.retrace * 100).toFixed(0) : '';
    if (sw && sw.fast) check(`Sóng ${trend.tf} chạy rất nhanh nhưng mới hồi ${pct}% (trong mức 50%)`, `Sóng ${trend.tf} chạy rất nhanh và đã hồi ${pct}% (quá mức 50%): chưa nên vào theo`, sw.retrace <= CFG.fastRetraceMax);
    else if (sw) check(`${trend.tf} mới hồi ${pct}% sóng trước (nên không quá 61.8%)`, `${trend.tf} đã hồi ${pct}% sóng trước, sâu hơn mức nên có (61.8%)`, sw.retrace <= CFG.firstRetraceMax, false);

    const entry = pickEntry(A, row, dir, decision, opt.entryTf);
    if (!entry) return null;
    check(`${entry.tf} đã quay lại xu hướng ${word} (đã tạo cấu trúc)`, `${entry.tf} chưa quay lại xu hướng ${word}: chờ tạo cấu trúc ${word}`, entry.hasSt);
    check(`Cấu trúc ${entry.tf} được tạo trong nhịp hồi này`, `${entry.tf} chưa tạo cấu trúc mới kể từ khi nhịp hồi bắt đầu`, entry.after);
    check(`Nến ${entry.tf} đã đóng với RSI ${above} đường WMA45`, `Chờ nến ${entry.tf} đóng với RSI ${above} đường WMA45`, entry.rsiOk);
    check(`${entry.tf} không đi ngang`, `${entry.tf} đang đi ngang, tín hiệu dễ nhiễu`, !isSideway(entry.v), false);

    // ---------- Giá vào / SL theo CẤU TRÚC HỆ THỐNG khung entry (không nới SL ra ngoài cấu trúc) ----------
    const P = price * dir;
    const e = entry.v;
    let plan = null;
    const stopPv = entry.hasSt ? nearestStop(e, P) : null;
    if (entry.hasSt && P > e.st.key.price) {
      const structSl = stopPv.price - CFG.slBufferAtr * e.atr;
      const make = (type, at) =>
        at > structSl && at - structSl <= CFG.maxSlAtr * e.atr
          ? { type, entry: at, sl: structSl, tight: at - structSl < CFG.minSlAtr * e.atr }
          : null;
      plan = make('market', P);
      if (!plan) {
        const b = lastBroken(e, P);
        if (b && b.price > stopPv.price) plan = make('limit', b.price);
      }
      check(`Giá còn đủ gần ${ext} ${entry.tf}, đặt SL hợp lý`, `Giá đã đi quá xa ${ext} ${entry.tf} gần nhất, vào bây giờ thì SL quá rộng: chờ giá hồi lại gần ${ext}`, plan);
    } else if (entry.hasSt) {
      check('', `Giá đã đi qua ${ext} giữ cấu trúc ${entry.tf} (${px(e.st.key.price * dir)}): chờ cấu trúc mới`, false);
    }

    let targets = [];
    let risk = null;
    if (plan) {
      risk = riskInfo(plan.entry, plan.sl, e.atr, px);
      targets = calcTargets(plan.entry, plan.entry - plan.sl, e, decision, trend, dir, px);
      const st1 = targets.find((t) => t.kind === 'cấu trúc');
      if (st1) check(`Chốt lời gần nhất đủ xa (lãi ít nhất bằng mức lỗ nếu chạm SL)`, `Có ${dir === 1 ? 'kháng cự' : 'hỗ trợ'} quá gần: lãi tới đó nhỏ hơn mức lỗ nếu chạm SL`, st1.r >= 1, false);
    }

    const ready = !!plan && checks.every((x) => x.ok || !x.required);
    // dời SL theo cấu trúc đúng khung entry (trần xem CFG.trailCap)
    const cap = counter ? CFG.trailCapCounter : CFG.trailCap;
    const trail = rank(entry.tf) > rank(cap) ? cap : entry.tf;
    const down = MANAGE_DOWN[trail];
    // mức dời SL kế tiếp = đáy cấu trúc hệ thống gần nhất của khung trailing (chỉ khi cao hơn SL đang có)
    const tv = view(A, trail, dir);
    let trailLevel = null;
    if (plan && tv && tv.st.trend === 1) {
      const lvl = nearestStop(tv, tv.c[tv.i].close).price - CFG.slBufferAtr * tv.atr;
      if (lvl > plan.sl) trailLevel = px(lvl * dir);
    }
    const brokenPivot = e.st.pivots.filter((p) => p.high).slice(-1)[0];
    // ---- Tiến trình từng bước: 0 mất điều kiện | 1 chờ hồi | 2 đang hồi | 3 đã về vùng | 4 theo dõi sát | 5 sẵn sàng ----
    const dCorr = decision && decision.v.mom.correction;
    const lastLow = e.st.pivots.filter((p) => !p.high).slice(-1)[0];
    const lvl = lastLow ? px(lastLow.price * dir) : null;
    const hiWord = dir === 1 ? 'đáy cao hơn' : 'đỉnh thấp hơn';
    const closeWord = dir === 1 ? 'trên' : 'dưới';
    const extWord = dir === 1 ? 'đáy' : 'đỉnh';
    const trendBad = trend.v.mom.rsi < CFG.rsiKey - CFG.rsiKeyTol || isSideway(trend.v);
    let phase;
    let phaseLabel;
    let nextStep;
    if (trendBad || (dCorr && !dCorr.keyOk)) {
      phase = 0;
      phaseLabel = 'mat_dieu_kien';
      nextStep = trendBad
        ? `${trend.tf} đã mất đà hoặc đang đi ngang: ngừng đánh theo, chờ cấu trúc mới`
            : `Nhịp hồi ${decision.tf} đã đi quá sâu, có thể đang đảo chiều: không vào`;
    } else if (!dCorr) {
      phase = 1;
      phaseLabel = 'cho_hoi';
      nextStep = `Chờ ${decisionTfs(row, opt.entryTf).join('/')} hồi ngược lại (RSI cắt ${dir === 1 ? 'xuống dưới' : 'lên trên'} 2 đường trung bình của nó)`;
    } else if (!decision.ok) {
      phase = 2;
      phaseLabel = 'dang_hoi';
      nextStep = `${decision.tf} đang hồi nhưng chưa đủ: chờ giá về vùng ${dir === 1 ? 'hỗ trợ' : 'kháng cự'}, hoặc RSI hồi mạnh thêm`;
    } else if (!entry.hasSt) {
      phase = entry.ordOk ? 4 : 3;
      phaseLabel = entry.ordOk ? 'theo_doi_sat' : 'da_ve_vung';
      nextStep = entry.ordOk
        ? `${entry.tf} đã có dấu hiệu ${word} sớm, chờ xác nhận: giá tạo ${hiWord}${lvl ? ` ${lvl}` : ''} rồi đi tiếp` +
          (brokenPivot ? `. Nến đóng ${closeWord} ${px(brokenPivot.price * dir)} là xác nhận mạnh` : '')
        : `${decision.tf} đã hồi đủ. Chờ ${entry.tf} quay lại ${word}` +
          (brokenPivot ? `: nến đóng ${closeWord} ${px(brokenPivot.price * dir)}, sau đó hồi nhẹ và tạo ${hiWord}` : '');
    } else if (!ready) {
      phase = 4;
      phaseLabel = 'theo_doi_sat';
      const miss = checks.find((x) => x.required && !x.ok);
      nextStep = miss ? miss.label : 'Chờ giá về gần hơn để SL không quá rộng';
    } else {
      phase = 5;
      phaseLabel = 'san_sang';
      nextStep = null;
    }
    const waitFor = nextStep && !ready ? [nextStep] : [];

    // Dự kiến vào/SL/TP cho setup chưa đủ điều kiện (SL dự đoán theo cấu trúc khung entry)
    let preview = null;
    if (!ready && phase > 0) {
      let base;
      if (entry.hasSt) base = nearestStop(e, P).price;
      else {
        // chưa có cấu trúc: đáy nhịp hồi GẦN NHẤT của khung entry (từ đỉnh cấu trúc gần nhất, tối đa 30 nến)
        const lastHigh = e.st.pivots.filter((p) => p.high).slice(-1)[0];
        const from = Math.max(lastHigh ? lastHigh.idx : 0, e.i - 30);
        base = null;
        for (let k = e.i; k >= from; k--) if (base === null || e.c[k].low < base) base = e.c[k].low;
      }
      if (base !== null) {
        const pSl = base - CFG.slBufferAtr * e.atr;
        const pEntry = !entry.hasSt && brokenPivot && brokenPivot.price > P ? brokenPivot.price : P;
        if (pEntry > pSl) {
          preview = {
            entry: px(pEntry * dir),
            entry_basis: !entry.hasSt && brokenPivot && brokenPivot.price > P ? `giá đóng cửa vượt ${px(brokenPivot.price * dir)}` : 'giá hiện tại',
            sl: px(pSl * dir),
            sl_basis: entry.hasSt
              ? `${extWord} cấu trúc hệ thống ${entry.tf}`
              : `dự đoán: ${extWord} nhịp hồi ${entry.tf}`,
            risk: riskInfo(pEntry, pSl, e.atr, px),
            targets: calcTargets(pEntry, pEntry - pSl, e, decision, trend, dir, px),
            too_wide: pEntry - pSl > CFG.maxSlAtr * e.atr,
          };
        }
      }
    }

    // Hội tụ: càng nhiều yếu tố cùng chỉ một vùng càng tin cậy (dùng để AI cân nhắc "take" hay "take_small")
    const dk = decision && decision.v.mom.correction;
    const confluence = [];
    if (sw && sw.retrace >= 0.45 && sw.retrace <= 0.68) confluence.push(`hồi ${(sw.retrace * 100).toFixed(0)}% sóng ${trend.tf} (vùng Fibo 0.5-0.618)`);
    if (dk && dk.keyOk && dk.minRsi <= 45) confluence.push(`RSI ${decision.tf} về vùng trọng yếu ${dir === 1 ? 40 : 60}`);
    if (decision && decision.zone) confluence.push(`giá ${decision.tf} chạm đỉnh/đáy cũ hoặc vùng RSI trọng yếu`);
    if (decision && decision.strong) confluence.push(`RSI ${decision.tf} hồi mở rộng mạnh (độ mở ${f1(dk.maxSpread)}, RSI đi ${f1(dk.rsiDrop)} điểm)`);
    if (dk && dk.narrowing) confluence.push(`3 đường RSI ${decision.tf} thu hẹp`);
    if (entry.hasSt && entry.after) confluence.push(`${entry.tf} đã tạo cấu trúc mới trong nhịp điều chỉnh`);
    if (!counter && anchor && anchor.st.trend === 1) confluence.push(`${anchorTf} cùng pha ${word}`);
    const failedRequired = checks.filter((x) => x.required && !x.ok).length;
    const passRatio = checks.filter((x) => x.ok).length / checks.length;
    const score = Math.round(Math.max(0, Math.min(100, passRatio * 70 + Math.min(confluence.length, 5) * 6 - (counter ? 10 : 0))));

    // ---- VÀO SỚM (nếu có trực giác): đã hồi đủ + khung vào đã phản công và giữ được đất + RSI qua EMA9.
    // Không cần cấu trúc hệ thống. SL sau mốc giữ đất. Lưu sổ riêng để tính R, không phải setup chuẩn.
    let early = null;
    if (!ready && phase >= 3 && decision && decision.ok && e.mom.rsi > e.mom.ema9) {
      const c = controlRead(e.c, e.atr, 1, px); // e.c đã lật sẵn khi là SELL
      const since = decision.v.c[decision.v.mom.correction.start].time; // cú giữ đất phải thuộc nhịp hồi này
      if (c && c.phan_cong === 'da_giu_dat' && e.c[e.i - c.bars_since_extreme].time >= since) {
        const sl = c.moc_giu_dat - CFG.slBufferAtr * e.atr;
        if (P > sl && P - sl <= CFG.maxSlAtr * e.atr) {
          early = {
            id: `som-${side}-${row.id}-${entry.tf}`,
            side, type: 'market', verdict: 'take', grade: 'S',
            trend_tf: trend.tf, decision_tf: decision.tf, entry_tf: entry.tf,
            counter_trend: counter,
            entry: px(P * dir), sl: px(sl * dir), hold_level: px(c.moc_giu_dat * dir),
            sl_tight: P - sl < CFG.minSlAtr * e.atr,
            risk: riskInfo(P, sl, e.atr, px),
            targets: calcTargets(P, P - sl, e, decision, trend, dir, px).filter((t) => t.r > 0), // bỏ mốc trùng giá vào
          };
        }
      }
    }

    return {
      early,
      id: `${side}-${row.id}-${entry.tf}`,
      side,
      row: row.id,
      trend_tf: trend.tf,
      decision_tf: decision ? decision.tf : null,
      entry_tf: entry.tf,
      counter_trend: counter,
      status: ready ? 'ready' : phase >= 4 ? 'armed' : 'waiting',
      phase,
      phase_label: phaseLabel,
      pullback_basis: decision ? (decision.zone ? 'zone' : decision.strong ? 'rsi_expansion' : null) : null,
      decision_is_mid_frame: !!(decision && decision.mid),
      next_step: ready ? null : nextStep,
      trend_wave: trend.v.mom.above ? 'song' : 'hoi_nguoc',
      entry_ordinary_structure: !!entry.ordOk,
      grade: counter ? 'C' : checks.every((x) => x.ok) ? 'A' : 'B',
      // cách đơn giản ít lệnh: follow D trở lên, điều chỉnh từ H4 trở lên, vào theo H1-H2
      selective: !counter && rank(trend.tf) >= rank('D1') && !!decision && rank(decision.tf) >= rank('H4') && ['H1', 'H2'].includes(entry.tf),
      order: ready
        ? {
            type: plan.type,
            entry: px(plan.entry * dir),
            sl: px(plan.sl * dir),
            sl_basis: `CT ${entry.tf}`,
            sl_tight: plan.tight,
            risk,
            structure_level: px(stopPv.price * dir),
            targets,
            trail: { tf: trail, level: trailLevel },
          }
        : null,
      preview,
      management: ready
        ? [
            `Dời SL theo cấu trúc ${trail}; thấy ${trail} suy yếu thì đóng.`,
            down ? `Nếu nhịp hồi chưa tạo cấu trúc ${trail} nhưng đã làm ${down[0]} mở rộng: chuyển sang dời SL theo ${down[1]}.` : null,
            counter ? 'Lệnh ngược xu hướng lớn: giảm khối lượng so với lệnh thuận.' : null,
          ].filter(Boolean)
        : [],
      checklist: checks,
      wait_for: ready ? [] : waitFor.slice(0, 4),
      passed: `${checks.filter((x) => x.ok).length}/${checks.length}`,
      score,
      confluence,
      failed_required: failedRequired,
      trigger_level: !entry.hasSt && brokenPivot ? px(brokenPivot.price * dir) : null,
      blocking: ready ? [] : checks.filter((x) => !x.ok).sort((a, b) => Number(b.required) - Number(a.required)).slice(0, 4)
        .map((x) => `${x.required ? '' : '(phụ) '}${x.label}`),
    };
  }

  const ratioOf = (s) => s.checklist.filter((x) => x.ok).length / s.checklist.length;
  // a có tốt hơn b không: sẵn sàng > bước cao hơn > điểm/tỉ lệ đạt
  const betterThan = (a, b) => {
    if (!b) return true;
    const ra = a.status === 'ready' ? 1 : 0;
    const rb = b.status === 'ready' ? 1 : 0;
    if (ra !== rb) return ra > rb;
    if (a.phase !== b.phase) return a.phase > b.phase;
    return ra ? a.score > b.score : ratioOf(a) > ratioOf(b);
  };

  // Mỗi khung entry được chấm RIÊNG, thử với từng khung quyết định: khung nào đạt trước thì ra setup trước.
  function evaluateRowAll(A, row, dir, mode, price, px, earlyMap) {
    const perEntry = row.entry
      .filter((etf) => decisionTfs(row, etf).length) // khung entry không có khung quyết định đủ xa thì bỏ
      .map((etf) => {
        let best = null;
        const decTfs = [undefined].concat(decisionTfs(row, etf));
        decTfs.forEach((dtf) => {
          const s = evaluateRow(A, row, dir, mode, price, px, { entryTf: etf, decisionTf: dtf });
          if (s && s.early) earlyMap.set(`${s.side}-${s.entry_tf}`, s.early);
          if (s) delete s.early;
          if (s && betterThan(s, best)) best = s;
        });
        return best;
      })
      .filter(Boolean);
    const ready = perEntry.filter((s) => s.status === 'ready');
    if (ready.length) return ready; // nhiều khung entry cùng đạt thì ra cả hai
    return perEntry.sort((a, b) => (betterThan(a, b) ? -1 : 1)).slice(0, 1); // chưa khung nào đạt: giữ khung tiến xa nhất để theo dõi
  }

    // ===================== CẢNH BÁO ĐẢO CHIỀU SỚM / NHỊP HỒI LỚN (đọc cả khung nhỏ) =====================
  const WARN_TFS = ['M5', 'M10', 'M15', 'M30', 'H1', 'H2', 'H4', 'H6', 'H8', 'H12', 'D1', 'D3', 'W1'];
  const WARN_LABEL = ['khong', 'nhip_hoi_nho', 'nhip_hoi_trung', 'nhip_hoi_lon', 'dao_chieu_som'];
  // trọng số theo khung: 1 = M5-M15, 2 = M30-H1, 3 = H2-H4, 4 = H6-H8, 5 = H12-D1, 6 = D3 trở lên
  const warnWeight = (tf) =>
    rank(tf) <= rank('M15') ? 1 : rank(tf) <= rank('H1') ? 2 : rank(tf) <= rank('H4') ? 3 : rank(tf) <= rank('H8') ? 4 : rank(tf) <= rank('D1') ? 5 : 6;

  function earlyWarning(A, main, px) {
    if (!main) return { main_trend: 'none', level: 0, label: WARN_LABEL[0], frames: [], reasons: [], zone: null };
    const C = -main; // chiều hồi
    const ordWant = C === 1 ? 'up' : 'down';
    const frames = [];
    WARN_TFS.forEach((tf) => {
      if (!A[tf]) return;
      const v = view(A, tf, C);
      if (!v || !v.mom) return;
      const structure = v.st.trend === 1;
      const wave = structure && v.mom.above;
      const early = !structure && v.mom.crossUpBarsAgo !== null && v.mom.crossUpBarsAgo <= 3;
      const expanding = v.mom.lines === 'mo_rong_tang';
      const ordinary = A[tf].ordTrend === ordWant;
      if (structure || early || expanding || ordinary) {
        frames.push({ tf, w: warnWeight(tf), structure, wave, early, rsi_expanding: expanding, ordinary });
      }
    });

    // cấu trúc xu hướng chính bị phá gần đây ở khung lớn
    const brokenMain = ['D1', 'D3', 'W1'].filter((tf) => {
      const v = A[tf] && view(A, tf, main);
      const ev = v && v.st.events[v.st.events.length - 1];
      return ev && ev.type === 'broken_up' && v.i - ev.idx <= 10;
    });

    const has = (fn) => frames.some(fn);
    let level = 0;
    if (has((f) => f.w <= 2 && (f.wave || f.structure || f.ordinary))) level = 1;
    if (has((f) => f.w === 3 && (f.wave || f.structure))) level = 2;
    if (has((f) => f.w >= 4 && f.w <= 5 && (f.wave || f.structure || f.rsi_expanding))) level = 3;
    if (has((f) => f.w === 6 && (f.wave || f.structure)) || (brokenMain.length && has((f) => f.w >= 4 && (f.wave || f.structure)))) level = 4;
    const cascade = frames.filter((f) => f.structure && f.w >= 2 && f.w <= 3).length;
    const lifted = cascade >= 3 && level > 0 && level < 3;
    if (lifted) level += 1;

    const reasons = [];
    const top = frames.filter((f) => f.wave || f.structure).sort((a, b) => b.w - a.w || rank(b.tf) - rank(a.tf))[0];
    if (top) reasons.push(`${top.tf} đã có ${top.wave ? 'sóng' : 'cấu trúc'} ngược xu hướng chính`);
    const expTfs = frames.filter((f) => f.rsi_expanding && f.w >= 3).map((f) => f.tf);
    if (expTfs.length) reasons.push(`RSI ${expTfs.join('/')} đang mở rộng theo chiều hồi`);
    if (lifted) reasons.push('cấu trúc ngược xuất hiện liên tiếp ở nhiều khung M30-H4 (lan toả lên khung lớn)');
    if (brokenMain.length) reasons.push(`cấu trúc xu hướng chính bị phá ở ${brokenMain.join('/')}`);
    const ords = frames.filter((f) => f.ordinary && !f.structure).map((f) => f.tf);
    if (ords.length) reasons.push(`cấu trúc thông thường đã theo chiều hồi ở ${ords.join('/')}`);

    // vùng hồi dự kiến + mức đảo chiều, theo khung lớn nhất còn giữ xu hướng chính
    let zone = null;
    for (const tf of ['W1', 'D3', 'D1', 'H12']) {
      const v = A[tf] && view(A, tf, main);
      if (v && v.st.trend === 1 && v.swing) {
        const d = v.swing.to - v.swing.from;
        zone = {
          tf,
          current_retrace_pct: Number((v.swing.retrace * 100).toFixed(1)),
          levels: Object.fromEntries([0.382, 0.5, 0.618].map((r) => [r, px((v.swing.to - r * d) * main)])),
          reversal_level: px(v.st.key.price * main),
        };
        break;
      }
    }

    return {
      main_trend: main === 1 ? 'up' : 'down',
      level,
      label: WARN_LABEL[level],
      broken_main: brokenMain,
      frames: frames.map(({ w, ...f }) => f),
      reasons,
      zone,
    };
  }

    const SW_TFS = ['W1', 'D3', 'D1', 'H12', 'H8', 'H6', 'H4', 'H2', 'H1', 'M30', 'M15'];
  const SW_WEIGHT = { W1: 2, D3: 2, D1: 3, H12: 3, H8: 2, H6: 2, H4: 2, H2: 1.5, H1: 1.5, M30: 1, M15: 1 };
  const SW_DEGREE = ['khong_sideway', 'sideway_khung_nho', 'sideway_khung_trung', 'sideway_khung_lon'];

  function marketSideway(A, px, conflicting) {
    const frames = SW_TFS.filter((tf) => A[tf] && A[tf].up.sw).map((tf) => {
      const s = A[tf].up.sw;
      return {
        tf, score: s.score, label: s.label, adx: f1(s.adx), contracting: s.contracting,
        range: { high: px(s.hi), low: px(s.lo), pos_pct: f1(s.posPct) },
      };
    });
    const hot = frames.filter((f) => f.label === 'sideway');
    const big = hot.filter((f) => rank(f.tf) >= rank('H4'));
    const mid = hot.filter((f) => rank(f.tf) >= rank('H1') && rank(f.tf) < rank('H4'));
    let degree = 0;
    if (hot.length) degree = 1;
    if (mid.length >= 2 || big.length) degree = 2;
    if (big.length >= 2 || big.some((f) => rank(f.tf) >= rank('D1'))) degree = 3;
    let wsum = 0, wtot = 0;
    frames.forEach((f) => { wsum += f.score * SW_WEIGHT[f.tf]; wtot += SW_WEIGHT[f.tf]; });
    const primary = [...hot].sort((a, b) => rank(b.tf) - rank(a.tf))[0] || null;
    return {
      probability_pct: wtot ? Math.round(wsum / wtot) : null, // điểm sideway tổng hợp (D1/H12 nặng nhất)
      degree,
      label: SW_DEGREE[degree],
      type: degree === 0 ? null : conflicting ? 'loai_2_nghi_ngo_cac_khung_nguoc_pha' : 'loai_1_gia_nhap_nhang',
      frames,
      suspect: frames.filter((f) => f.label === 'nghi_ngo' && rank(f.tf) >= rank('H1')).map((f) => f.tf),
      primary_range: primary ? { tf: primary.tf, ...primary.range } : null,
    };
  }

    const CHAIN_TFS = ['D1', 'H12', 'H8', 'H6', 'H4', 'H2', 'H1', 'M30', 'M15', 'M10', 'M5'];
  // Với chiều xu hướng chính: khung nào đã trải qua mở rộng -> thu hẹp -> cắt lại WMA45 (nhịp hồi xong),
  // và khung nào đã có CT hệ thống theo xu hướng chính SAU nhịp hồi đó.
  function pullbackChain(A, main, px) {
    if (!main) return null;
    const want = main === 1 ? 'up' : 'down';
    const frames = [];
    CHAIN_TFS.forEach((tf) => {
      if (!A[tf]) return;
      const v = view(A, tf, main); // không gian của xu hướng chính: "RSI dưới 2 đường" = nhịp hồi NGƯỢC xu hướng chính
      if (!v || !v.mom || !v.mom.waves) return;
      const i = v.i;
      const sig = v.mom.waves.filter((x) => x.wasUp && x.maxSpread >= CFG.minSpread);
      const wv = sig[sig.length - 1];
      if (!wv || (wv.recrossIdx !== null && i - wv.recrossIdx > CFG.chainBars)) return;
      const conf = [...v.st.events].reverse().find((ev) => ev.type === 'confirm_up' && ev.idx >= wv.start);
      frames.push(strip({
        tf,
        stage: wv.recrossIdx !== null ? 'da_cat_tro_lai_WMA45' : wv.narrowedIdx !== null ? 'dang_thu_hep' : 'dang_mo_rong',
        started_bars_ago: i - wv.start,
        approx_hours_ago: Math.round(((i - wv.start) * TF[tf].sec) / 3600),
        peak_spread: f1(wv.maxSpread),
        narrowed_bars_ago: wv.narrowedIdx !== null ? i - wv.narrowedIdx : null,
        recross_bars_ago: wv.recrossIdx !== null ? i - wv.recrossIdx : null,
        rsi_extreme_real: f1(main === 1 ? wv.minRsi : 100 - wv.minRsi),
        key_zone_intact: wv.minRsi >= CFG.rsiKey - CFG.rsiKeyTol,
        main_structure_now: v.st.trend === 1,
        main_structure_after_pullback_bars_ago: conf ? i - conf.idx : null,
        ordinary_follows_main: A[tf].ordTrend === want,
      }));
    });
    const done = frames.filter((f) => f.stage === 'da_cat_tro_lai_WMA45');
    const bigDone = done.filter((f) => rank(f.tf) >= rank('H4'));
    const smallStruct = frames.filter((f) => f.main_structure_after_pullback_bars_ago !== undefined && rank(f.tf) <= rank('H1'));
    return {
      main_trend: want,
      frames,
      pullback_finished_tfs: done.map((f) => f.tf),
      entry_structure_tfs: smallStruct.map((f) => f.tf),
      reading: bigDone.length && smallStruct.length
        ? `Chuỗi hồi hoàn tất: ${bigDone.map((f) => f.tf).join('/')} đã mở rộng, thu hẹp rồi cắt lại; ${smallStruct.map((f) => f.tf).join('/')} đã có CT hệ thống theo xu hướng chính sau nhịp hồi`
        : bigDone.length ? `Nhịp hồi đã xong ở ${bigDone.map((f) => f.tf).join('/')}, chờ khung nhỏ tạo CT hệ thống`
        : frames.length ? 'Có nhịp hồi nhưng chưa hoàn tất ở khung H4 trở lên' : 'Không thấy nhịp hồi đáng kể gần đây',
    };
  }

  function evaluateSystem(A, kind, price, px) {
    const mode = MODES[kind] || UNIFIED_MODE;
    const all = [];
    const skipped = { buy: [], sell: [] };
    const earlyMap = new Map();
    mode.rows.forEach((id) => {
      const row = MAP.find((r) => r.id === id);
      [1, -1].forEach((dir) => {
        const res = evaluateRowAll(A, row, dir, mode, price, px, earlyMap);
        if (!res.length) skipped[dir === 1 ? 'buy' : 'sell'].push(id);
        res.forEach((s) => all.push(s));
      });
    });
    const ready = [];
    all.filter((s) => s.status === 'ready').forEach((s) => {
      if (!ready.some((x) => x.side === s.side && x.entry_tf === s.entry_tf && x.order.sl === s.order.sl)) ready.push(s);
    });
    ready.sort((a, b) => b.score - a.score);
    const ratio = (s) => s.checklist.filter((x) => x.ok).length / s.checklist.length;
    const watch = all
      .filter((s) => s.status !== 'ready' && s.phase > 0)
      .sort((a, b) => b.phase - a.phase || a.failed_required - b.failed_required || ratio(b) - ratio(a))
      .slice(0, 5);

    const trendOf = (tf) => (!A[tf] ? 0 : A[tf].up.st.trend === 1 ? 1 : A[tf].dn.st.trend === 1 ? -1 : 0);
    const labelOf = (t) => (t === 1 ? 'bullish' : t === -1 ? 'bearish' : 'neutral');
    const big = mode.tfs.filter((t) => rank(t) >= rank('H4') && !CONTEXT_TFS.includes(t));
    const ups = big.filter((t) => trendOf(t) === 1);
    const dns = big.filter((t) => trendOf(t) === -1);
    const a = trendOf(mode.anchor);
    const d = trendOf('D1');
    const opposite = a === 1 ? dns : a === -1 ? ups : [];
    return {
      anchor_tf: mode.anchor,
      early_warning: earlyWarning(A, a || d, px),
      pullback_chain: pullbackChain(A, a || d, px),
      bias: labelOf(a),
      daily_tf: 'D1',
      daily_bias: labelOf(d),
      alignment: ups.length && dns.length ? 'conflicting' : ups.length === big.length || dns.length === big.length ? 'aligned' : 'mixed',
      out_of_phase: opposite.length ? `${mode.anchor} ${a === 1 ? 'tăng' : 'giảm'} nhưng ${opposite.join(', ')} ngược pha` : null,
      setups: ready,
      watchlist: watch,
      // khung vào lớn xếp trước; sổ lệnh chỉ giữ 1 lệnh mỗi chiều
      early_entries: [...earlyMap.values()].sort((a, b) => rank(b.entry_tf) - rank(a.entry_tf)),
      rows_without_setup: skipped,
      sideway: marketSideway(A, px, !!(ups.length && dns.length)),
    };
  }

  // ===================== HÀNH ĐỘNG GIÁ (cho AI đọc) =====================
  function candlePatterns(c, p) {
    const range = c.high - c.low;
    if (!(range > 0)) return [];
    const top = Math.max(c.open, c.close);
    const bot = Math.min(c.open, c.close);
    const body = (top - bot) / range;
    const out = [];
    if (body < 0.1) out.push('doji');
    else if (body >= 0.85) out.push(c.close > c.open ? 'bull_marubozu' : 'bear_marubozu');
    if ((bot - c.low) / range >= 0.6 && body <= 0.3) out.push('bullish_pin_bar');
    if ((c.high - top) / range >= 0.6 && body <= 0.3) out.push('bearish_pin_bar');
    if (p) {
      if (c.high <= p.high && c.low >= p.low) out.push('inside_bar');
      if (c.close > c.open && p.close < p.open && c.close >= p.open && c.open <= p.close) out.push('bullish_engulfing');
      if (c.close < c.open && p.close > p.open && c.close <= p.open && c.open >= p.close) out.push('bearish_engulfing');
    }
    return out;
  }

    // Quét thanh khoản: râu vượt đỉnh/đáy 10 nến trước rồi đóng cửa quay lại bên trong (thường là bẫy)
  function sweeps(closed, i) {
    const out = [];
    for (let b = 0; b < 3; b++) {
      const k = i - b;
      if (k < 12) break;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = k - 10; j < k; j++) { hi = Math.max(hi, closed[j].high); lo = Math.min(lo, closed[j].low); }
      const c = closed[k];
      const tags = [];
      if (c.low < lo && c.close > lo) tags.push('sweep_low_reclaim');
      if (c.high > hi && c.close < hi) tags.push('sweep_high_reject');
      if (tags.length) out.push({ bars_ago: b, tags });
    }
    return out;
  }

  const makePx = (price) => {
    const a = Math.abs(price);
    const d = a >= 10 ? 2 : a >= 1 ? 4 : 6;
    return (v) => (num(v) ? Number(v.toFixed(d)) : null);
  };
  const f1 = (v) => (num(v) ? Number(v.toFixed(1)) : null);
  const iso = (t) => new Date(t * 1000).toISOString().slice(0, 16) + 'Z';

  // ===================== FIBONACCI THOÁI LUI THEO CẤU TRÚC =====================
  const FIB = [0.382, 0.5, 0.618, 0.786];
  // Mọi điểm đo Fibo lấy theo cấu trúc: 3 nến mỗi bên + giá đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn (>= 1.5 ATR).
  function fibonacci(c, structInfo, px) {
    const s = Array.isArray(structInfo) ? { trend: 0, pivots: structInfo, trendOrigin: null } : (structInfo || {});
    const pivots = s.pivots || [];
    if (pivots.length < 2) return { major: null, recent: null };
    const i = c.length - 1;
    const price = c[i].close;

    const make = (fromPrice, toIdx, toPrice) => {
      const d = toPrice - fromPrice;
      if (!d) return null;
      let pull = toPrice;
      for (let k = toIdx + 1; k <= i; k++) {
        pull = d > 0 ? Math.min(pull, c[k].low) : Math.max(pull, c[k].high);
      }
      return {
        direction: d > 0 ? 'up' : 'down',
        from: px(fromPrice),
        to: px(toPrice),
        retraced_pct: Number((((toPrice - price) / d) * 100).toFixed(1)),
        max_retraced_pct: Number((((toPrice - pull) / d) * 100).toFixed(1)),
        levels: Object.fromEntries(FIB.map((r) => [r, px(toPrice - r * d)])),
      };
    };

    // 1) Nhịp cấu trúc gần nhất [a -> b]
    const [a, b] = pivots.slice(-2);
    let far = b.price;
    let farIdx = b.idx;
    for (let k = b.idx + 1; k <= i; k++) {
      if (b.high ? c[k].low < far : c[k].high > far) {
        far = b.high ? c[k].low : c[k].high;
        farIdx = k;
      }
    }
    const brokeA = b.high ? far < a.price : far > a.price;
    const recent = brokeA ? make(b.price, farIdx, far) : make(a.price, b.idx, b.price);

    // 2) Sóng cấu trúc chính (major) dựa trên chuỗi pivot cấu trúc
    let major = null;
    if ((s.trend === 1 || s.trend === -1) && s.trendOrigin) {
      const up = s.trend === 1;
      const origin = s.trendOrigin;
      let best = null;
      for (let k = 0; k < pivots.length; k++) {
        const p = pivots[k];
        if (p.idx <= origin.idx || p.high !== up) continue;
        if (!best || (up ? p.price > best.price : p.price < best.price)) best = p;
      }
      if (best) {
        let extPrice = best.price;
        let extIdx = best.idx;
        for (let k = best.idx + 1; k <= i; k++) {
          if (up ? c[k].high > extPrice : c[k].low < extPrice) {
            extPrice = up ? c[k].high : c[k].low;
            extIdx = k;
          }
        }
        major = make(origin.price, extIdx, extPrice);
      }
    }

    if (!major) {
      const sub = pivots.slice(-12);
      let hiP = sub[0];
      let loP = sub[0];
      sub.forEach((p) => {
        if (p.price > hiP.price) hiP = p;
        if (p.price < loP.price) loP = p;
      });
      if (hiP.idx < loP.idx) {
        let extPrice = loP.price;
        let extIdx = loP.idx;
        for (let k = loP.idx + 1; k <= i; k++) {
          if (c[k].low < extPrice) { extPrice = c[k].low; extIdx = k; }
        }
        major = make(hiP.price, extIdx, extPrice);
      } else if (loP.idx < hiP.idx) {
        let extPrice = hiP.price;
        let extIdx = hiP.idx;
        for (let k = hiP.idx + 1; k <= i; k++) {
          if (c[k].high > extPrice) { extPrice = c[k].high; extIdx = k; }
        }
        major = make(loP.price, extIdx, extPrice);
      }
    }

    return { major, recent };
  }

    // Sự kiện cấu trúc gần nhất của cả hai chiều, quy về toạ độ giá thật
  const FLIP = { confirm_up: 'confirm_down', confirm_down: 'confirm_up', broken_up: 'broken_down', broken_down: 'broken_up' };
  function lastStructEvent(both) {
    const a = both.up.st.events[both.up.st.events.length - 1];
    const b = both.dn.st.events[both.dn.st.events.length - 1];
    if (!a && !b) return null;
    if (!b || (a && a.idx >= b.idx)) return a;
    return { type: FLIP[b.type], level: -b.level, idx: b.idx };
  }

  const strip = (o) => { Object.keys(o).forEach((k) => { if (o[k] === null || o[k] === undefined) delete o[k]; }); return o; };

  // 1) Lịch sử cấu trúc HỆ THỐNG của cả 2 chiều, quy về toạ độ giá thật
  function structHistory(both, i, px) {
    const evs = [];
    [[both.up, 1], [both.dn, -1]].forEach(([v, sign]) => v.st.events.forEach((ev) => {
      evs.push({ type: sign === 1 ? ev.type : FLIP[ev.type], level: ev.level * sign, idx: ev.idx });
    }));
    evs.sort((a, b) => a.idx - b.idx);
    const active = [];
    [[both.up, 1, 'up'], [both.dn, -1, 'down']].forEach(([v, sign, name]) => {
      if (v.st.trend !== 1) return;
      const conf = [...v.st.events].reverse().find((ev) => ev.type === 'confirm_up');
      const o = v.st.trendOrigin;
      active.push(strip({
        dir: name,
        confirmed_bars_ago: conf ? i - conf.idx : null,
        origin: o ? { price: px(o.price * sign), bars_ago: i - o.idx } : null,
        key_level: px(v.st.key.price * sign),
        key_bars_ago: i - v.st.key.idx,
        pivots_since_origin: o ? v.st.pivots.filter((p) => p.idx >= o.idx).length : null,
        first_retrace_pct: v.st.firstRetrace !== null ? f1(v.st.firstRetrace * 100) : null,
      }));
    });
    return {
      kind: 'he_thong',
      active, // xu hướng HỆ THỐNG đang còn hiệu lực (có thể rỗng)
      events: evs.slice(-5).map((e) => ({ type: e.type, level: px(e.level), bars_ago: i - e.idx })),
    };
  }

  // 2) Các nhịp RSI gần nhất (đã gộp), theo số liệu thực của RSI
  //    sign = 1: nhịp RSI THỰC rớt xuống dưới cả 2 đường (hồi của xu hướng tăng)
  //    sign = -1: nhịp RSI THỰC vọt lên trên cả 2 đường (hồi của xu hướng giảm)
  function waveStory(mom, i, sign) {
    if (!mom || !mom.waves) return [];
    return mom.waves
      .filter((x) => x.wasUp && x.maxSpread >= CFG.minSpread)
      .slice(-3)
      .map((x) => strip({
        started_bars_ago: i - x.start,
        peak_spread: f1(x.maxSpread),
        peak_bars_ago: i - x.peakIdx,
        narrowed_bars_ago: x.narrowedIdx !== null ? i - x.narrowedIdx : null,
        recross_bars_ago: x.recrossIdx !== null ? i - x.recrossIdx : null,
        extreme_rsi: f1(sign === 1 ? x.minRsi : 100 - x.minRsi),
        key_zone_intact: x.minRsi >= CFG.rsiKey - CFG.rsiKeyTol,
        stage: x.recrossIdx !== null ? 'da_cat_tro_lai_WMA45' : x.narrowedIdx !== null ? 'dang_thu_hep' : 'dang_mo_rong',
      }));
  }

  function ema21Info(c, e21, i, atr, px) {
    if (e21[i] === null) return null;
    const side = (k) => (c[k].close >= e21[k] ? 1 : -1);
    const s = side(i);
    let streak = 1;
    for (let k = i - 1; k >= 0 && e21[k] !== null && side(k) === s; k--) streak++;
    return strip({
      side: s === 1 ? 'close_above' : 'close_below',
      streak_bars: streak,
      slope_atr_10: e21[i - 10] !== null && atr ? f1((e21[i] - e21[i - 10]) / atr) : null,
    });
  }

  function longRange(c, px, n) {
    const i = c.length - 1;
    const from = Math.max(0, i - n + 1);
    let hi = -Infinity, lo = Infinity, hiI = from, loI = from;
    for (let k = from; k <= i; k++) {
      if (c[k].high > hi) { hi = c[k].high; hiI = k; }
      if (c[k].low < lo) { lo = c[k].low; loI = k; }
    }
    return { bars: i - from + 1, high: px(hi), high_bars_ago: i - hiI, low: px(lo), low_bars_ago: i - loI, pos_pct: hi > lo ? f1(((c[i].close - lo) / (hi - lo)) * 100) : null };
  }

  function snapshotTF(label, all, opts) {
    if (!Array.isArray(all) || all.length < MIN_CANDLES) return { tf: label, error: 'không đủ nến' };
    const o = opts || {};
    const closed = all.slice(0, -1);
    const both = o.analysis || analyzeBoth(closed);
    const v = both.up;
    const i = v.i;
    const last = closed[i];
    const forming = all[all.length - 1];
    const px = makePx(last.close);
    const m = v.mom;
    const trend = v.st.trend === 1 ? 1 : both.dn.st.trend === 1 ? -1 : 0;
    const side = trend === -1 ? both.dn : both.up;
    const sign = trend === -1 ? -1 : 1;
    const corr = side.mom && side.mom.correction;
    const lastEvent = lastStructEvent(both);
    const sw = side.swing;
    const ms = o.ordinary !== undefined ? o.ordinary : readOrdinaryStructure(closed, px);
    const sysName = trend === 1 ? 'up' : trend === -1 ? 'down' : 'none';
    const nRows = Math.min(o.bars || 40, closed.length);
    const baseRow = closed.length - nRows;
    const withInd = rank(label) >= rank('H1'); // cột ema21/rsi chỉ thêm từ H1 trở lên cho đỡ tốn token
    const candle = (c) => ({ time: iso(c.time), o: px(c.open), h: px(c.high), l: px(c.low), c: px(c.close) });

    const fibStruct = {
      trend,
      pivots: side.st.pivots.map((p) => ({
        idx: p.idx,
        price: p.price * sign,
        high: sign === 1 ? p.high : !p.high,
        confirmIdx: p.confirmIdx,
      })),
      trendOrigin: side.st.trendOrigin
        ? { idx: side.st.trendOrigin.idx, price: side.st.trendOrigin.price * sign, high: sign === 1 ? side.st.trendOrigin.high : !side.st.trendOrigin.high }
        : null,
    };

    const patterns = [];
    for (let b = 0; b < 3; b++) {
      const p = candlePatterns(closed[i - b], closed[i - b - 1]);
      if (p.length) patterns.push({ bars_ago: b, patterns: p });
    }

    const out = {
      tf: label,
      state: waveState(both),
      last_closed: candle(last),
      forming: candle(forming),
      atr14: px(v.atr),
      ema21: px(v.ema21),
      structure: {
        kind: 'he_thong',
        trend: sysName,
        key_level: side.st.trend === 1 ? px(side.st.key.price * sign) : null,
        sl_level: side.st.trend === 1 ? px(nearestStop(side, side.c[i].close).price * sign) : null,
        last_event: lastEvent ? { type: lastEvent.type, level: px(lastEvent.level), bars_ago: i - lastEvent.idx } : null,
        recent_pivots: fibStruct.pivots.slice(-8).map((p) => ({ type: p.high ? 'high' : 'low', price: px(p.price), bars_ago: i - p.idx })),
      },
      structure_history: structHistory(both, i, px),
      market_structure: ms ? { kind: 'thuong', ...ms } : null,
      struct_compare: ms
        ? { system: sysName, ordinary: ms.trend, agree: sysName === 'none' ? ms.trend === 'none' : sysName === ms.trend }
        : null,
      swing: sw
        ? { from: px(sw.from * sign), to: px(sw.to * sign), retrace_pct: f1(sw.retrace * 100), fast_move: sw.fast }
        : null,
      rsi: m
        ? { value: f1(m.rsi), ema9: f1(m.ema9), wma45: f1(m.wma45), spread: f1(m.spread), vs_wma45: m.above ? 'above' : 'below', three_lines: m.lines, sideway_40_60: m.sideway }
        : null,
      rsi_waves: {
        rsi_dip_waves: waveStory(both.up.mom, i, 1),
        rsi_rally_waves: waveStory(both.dn.mom, i, -1),
      },
      ema21_context: ema21Info(closed, v.e21, i, v.atr, px),
      range_120: longRange(closed, px, 120),
      sideway: both.up.sw
        ? {
            score: both.up.sw.score,
            label: both.up.sw.label,
            adx: f1(both.up.sw.adx),
            efficiency: Number(both.up.sw.er.toFixed(2)),
            rsi_in_40_60_pct: Math.round(both.up.sw.inBand * 100),
            rsi_wma45_cross_30: both.up.sw.xW,
            ema21_cross_20: both.up.sw.xE,
            width_atr: f1(both.up.sw.widthAtr),
            contracting: both.up.sw.contracting,
            range: { high: px(both.up.sw.hi), low: px(both.up.sw.lo), pos_pct: f1(both.up.sw.posPct) },
            reasons: both.up.sw.reasons,
          }
        : null,
      correction: corr
        ? {
            against: sign === 1 ? 'uptrend' : 'downtrend',
            bars_ago_started: corr.barsAgo,
            extreme_rsi: f1(sign === 1 ? corr.minRsi : 100 - corr.minRsi),
            key_zone_intact: corr.keyOk,
            finished: !!corr.finished,
            narrowing: corr.narrowing,
            price_retrace_pct: sw ? f1(sw.retrace * 100) : null,
            reading: !sw ? null
              : corr.rsiDrop >= 20 && sw.retrace <= 0.382 ? 'RSI chạy ngược mạnh, giá ngược yếu: nghiêng về chốt lời/nghỉ'
              : corr.rsiDrop >= 20 && sw.retrace >= 0.5 ? 'RSI và giá cùng ngược mạnh: lực đối nghịch có tham gia'
              : 'điều chỉnh vừa phải',
          }
        : null,
      fib: fibonacci(closed, fibStruct, px),
      patterns_last3: patterns,
      sweeps_last3: sweeps(closed, i),
      recent_candles: {
        cols: withInd ? ['time_utc', 'o', 'h', 'l', 'c', 'ema21', 'rsi'] : ['time_utc', 'o', 'h', 'l', 'c'],
        rows: closed.slice(-nRows).map((c, j) => {
          const row = [iso(c.time).slice(5, 16).replace('T', ' '), px(c.open), px(c.high), px(c.low), px(c.close)];
          if (withInd) row.push(px(v.e21[baseRow + j]), f1(v.rsiArr[baseRow + j]));
          return row;
        }),
      },
    };
    if (o.derived) out.derived_from = o.derived;
    return out;
  }

  // ===================== ĐỌC DIỄN BIẾN: ĐỢT ÉP -> HẤP THỤ / CẠN KIỆT -> PHẢN CÔNG -> GIỮ ĐẤT =====================
  // Chỉ đọc từ NẾN (không có sổ lệnh), nên là dấu hiệu gián tiếp. KHÔNG tham gia checklist/setup/SL/TP.
  // Các ngưỡng dưới đây là giá trị khởi điểm, chưa được kiểm định bằng thống kê.
  const CTRL = { bars: 60, piv: 2, sameAtr: 0.25, gainDrop: 0.6, effortHeld: 0.6, effortDrop: 0.6, staleBars: 30, bounceAtr: 1, zoneDistAtr: 1 };

  // dir = 1: đang xét kèo BUY (bên ép là bán). dir = -1: lật giá, cùng một logic cho kèo SELL.
  function controlRead(closed, atrV, dir, px) {
    if (!closed || closed.length < CTRL.bars || !(atrV > 0)) return null;
    const c = (dir === 1 ? closed : mirror(closed)).slice(-CTRL.bars);
    const n = c.length;
    const out = { ben_ep: dir === 1 ? 'ban' : 'mua', suc_ep: 'chua_ro', phan_cong: 'chua_phan_cong' };
    const price = (v) => px(v * dir);
    const isLow = (i) => {
      if (i < CTRL.piv || i + CTRL.piv >= n) return false;
      for (let j = 1; j <= CTRL.piv; j++) if (c[i - j].low <= c[i].low || c[i + j].low < c[i].low) return false;
      return true;
    };
    let e = 0;
    for (let i = 1; i < n; i++) if (c[i].low <= c[e].low) e = i;
    const floorLow = c[e].low;
    // đánh lại đúng đáy cũ (lệch không quá 0.1 ATR) cũng là một đợt ép: lấy lần chạm mới nhất
    for (let i = n - 1; i > e; i--) if (c[i].low <= floorLow + 0.1 * atrV) { e = i; break; }
    out.cuc_tri = price(floorLow);
    out.bars_since_extreme = n - 1 - e;

    // Các đợt ép: mỗi đáy lấy thêm đất (hoặc đánh lại đúng đáy cũ) là một đợt
    const lows = [];
    for (let i = 0; i <= e; i++) if (i === e || isLow(i)) lows.push(i);
    const waves = [];
    let floor = lows.length ? c[lows[0]].low : null;
    let prev = lows.length ? lows[0] : null;
    lows.slice(1).forEach((i) => {
      if (c[i].low > floor + CTRL.sameAtr * atrV) return; // đáy cao hơn hẳn: không phải đợt ép mới
      let top = prev;
      for (let k = prev + 1; k <= i; k++) if (c[k].high > c[top].high) top = k;
      let effort = 0;
      for (let k = top; k <= i; k++) effort += Math.max(0, c[k].open - c[k].close);
      const w = { idx: i, top, gain: Math.max(0, floor - c[i].low) / atrV, effort: effort / atrV };
      // giữa hai đáy không có nhịp hồi đủ rõ thì vẫn là MỘT đợt ép
      const last = waves[waves.length - 1];
      if (last && c[top].high - Math.max(c[i].low, c[prev].low) < CTRL.bounceAtr * atrV) {
        Object.assign(last, { idx: i, gain: last.gain + w.gain, effort: last.effort + w.effort });
      } else waves.push(w);
      floor = Math.min(floor, c[i].low);
      prev = i;
    });
    if (waves.length) out.cac_dot = waves.slice(-3).map((w) => ({ dat_them_atr: f1(w.gain), luc_ep_atr: f1(w.effort), bars_ago: n - 1 - w.idx }));
    if (waves.length >= 2 && out.bars_since_extreme <= CTRL.staleBars) {
      const a = waves[waves.length - 2];
      const b = waves[waves.length - 1];
      if (a.effort > 0) {
        if (b.effort <= CTRL.effortDrop * a.effort && b.gain <= a.gain) out.suc_ep = 'can_kiet';
        else if (b.gain <= CTRL.gainDrop * a.gain && b.effort >= CTRL.effortHeld * a.effort) out.suc_ep = 'hap_thu';
        else if (b.gain > CTRL.gainDrop * a.gain) out.suc_ep = 'con_lay_them_dat';
      }
    }

    // Phản công: giá ĐÓNG CỬA vượt đỉnh hồi ngay trước đợt ép cuối
    const last = waves[waves.length - 1];
    let refIdx = last ? last.top : null;
    if (refIdx === null) {
      for (let k = Math.max(0, e - 15); k < e; k++) if (refIdx === null || c[k].high > c[refIdx].high) refIdx = k;
    }
    if (refIdx === null) return out;
    const ref = c[refIdx].high;
    out.moc_phan_cong = price(ref);
    let k = -1;
    for (let i = e + 1; i < n; i++) if (c[i].close > ref) { k = i; break; }
    if (k < 0) return out;

    // Giữ đất: sau phản công, bên ép quay lại (một đáy hồi) và không lấy lại được
    out.phan_cong = 'da_phan_cong_chua_bi_thu';
    let t = -1;
    for (let i = k + 1; i < n; i++) if (isLow(i)) t = i;
    if (t < 0) {
      if (c[n - 1].close < ref) out.phan_cong = 'dang_bi_thu';
      return out;
    }
    out.moc_giu_dat = price(c[t].low);
    let broken = false;
    let held = false;
    for (let i = t + 1; i < n; i++) {
      if (c[i].close < c[t].low) broken = true;
      if (c[i].close > c[t].high) held = true;
    }
    out.phan_cong = broken ? 'giu_dat_bi_pha' : held ? 'da_giu_dat' : 'dang_bi_thu';
    return out;
  }

  // Bối cảnh cho 5 câu checklist: theo kèo đáng chú ý nhất (setup điểm cao nhất, không có thì dòng theo dõi tiến xa nhất)
  function buildContext(system, closedByTf, price, px) {
    const f = system.setups[0] || system.watchlist[0] || null;
    const main = system.bias !== 'neutral' ? system.bias : system.daily_bias;
    const side = f ? f.side : main === 'bullish' ? 'buy' : main === 'bearish' ? 'sell' : null;
    if (!side) return null;
    const dir = side === 'buy' ? 1 : -1;
    const tfs = [...new Set([f && f.decision_tf, f && f.entry_tf, 'H1', 'M30'].filter(Boolean))];
    const control = {};
    tfs.forEach((tf) => {
      const c = closedByTf[tf];
      if (!c) return;
      const r = controlRead(c, atrCalc(c, CFG.atr)[c.length - 1], dir, px);
      if (r) control[tf] = r;
    });

    const plan = f ? f.order || f.preview : null;
    const entry = plan ? plan.entry : price;
    const sl = plan ? plan.sl : null;
    const kz = system.key_zones;
    let room = null;
    let near = null;
    if (kz) {
      const solid = (z) => z.grade !== 'yeu';
      const ahead = (dir === 1 ? kz.resistance : kz.support).filter((z) => solid(z) && dir * (z.mid - entry) > 0)
        .sort((a, b) => dir * (a.mid - b.mid))[0];
      if (ahead) {
        room = { id: ahead.id, price: ahead.mid, grade: ahead.grade };
        if (sl !== null && Math.abs(entry - sl) > 0) room.r = Number((Math.abs(ahead.mid - entry) / Math.abs(entry - sl)).toFixed(2));
      }
      const behind = [...kz.inside, ...(dir === 1 ? kz.support : kz.resistance)].filter((z) => solid(z) && z.dist_atr <= CTRL.zoneDistAtr)
        .sort((a, b) => a.dist_atr - b.dist_atr)[0];
      if (behind) near = { id: behind.id, price: behind.mid, grade: behind.grade, dist_atr: behind.dist_atr };
    }
    const ctx = {
      side,
      setup_id: f ? f.id : null,
      status: f ? f.status : 'khong_co_keo',
      trend_tf: f ? f.trend_tf : null,
      decision_tf: f ? f.decision_tf : null,
      entry_tf: f ? f.entry_tf : null,
      counter_trend: f ? f.counter_trend : false,
      next_step: f ? f.next_step : null,
      entry,
      sl,
      zone_behind: near,
      room_ahead: room,
      control,
    };
    return strip(ctx);
  }

  // ===================== VÀO SỚM 2 KHUNG (khung quyết định + khung entry, KHÔNG xét khung xu hướng) =====================
  // Khung quyết định: 3 đường RSI mở rộng ngược chiều lệnh. Khung entry: tạo cấu trúc theo chiều lệnh
  // (hệ thống, HOẶC cấu trúc thường vừa phá CHoCH) sau khi nhịp mở rộng bắt đầu, làm khung quyết định thu hẹp -> vào luôn.
  // Chạy lại từng nến entry trong quá khứ, mỗi bước chỉ dùng dữ liệu đã đóng tại thời điểm đó.
  const TWO = { look: 300, window: 400 }; // số nến entry nhìn lại, số nến dùng để đọc cấu trúc

  function twoFramePairs() {
    const m = {};
    MAP.forEach((row) => row.entry.forEach((e) => {
      m[e] = m[e] || [];
      row.decision.forEach((d) => { if (farEnough(d, e) && !m[e].includes(d)) m[e].push(d); });
    }));
    Object.values(m).forEach((l) => l.sort((a, b) => rank(b) - rank(a))); // khung lớn xét trước
    return m;
  }

  function seriesOf(closed, dir) {
    const c = dir === 1 ? closed : mirror(closed);
    const rsi = rsiCalc(c, CFG.rsi).rsi;
    return { c, raw: closed, r: rsi, e: ema(rsi, CFG.rsiEma), w: wma(rsi, CFG.rsiWma), e21: ema(c.map((x) => x.close), CFG.ema), atr: atrCalc(c, CFG.atr), eps: new Map() };
  }

  // Nhịp mở rộng ngược chiều còn đang chạy và đã bắt đầu thu hẹp, tại nến j của khung quyết định
  function narrowingAt(s, j) {
    if (s.eps.has(j)) return s.eps.get(j);
    let out = null;
    const from = Math.max(0, j - 249);
    const r = s.r.slice(from, j + 1);
    const e = s.e.slice(from, j + 1);
    const w = s.w.slice(from, j + 1);
    const i = r.length - 1;
    if (i >= 2 && r[i] !== null && e[i] !== null && w[i] !== null && r[i - 2] !== null) {
      const wave = rsiWaves(r, e, w).filter((x) => x.maxSpread >= CFG.minSpread).pop();
      const running = wave && (wave.recrossIdx === null || i - wave.recrossIdx <= CFG.corrDoneBars);
      const spread = Math.max(r[i], e[i], w[i]) - Math.min(r[i], e[i], w[i]);
      if (running && (wave.narrowedIdx !== null || spread <= CFG.narrowRatio * wave.maxSpread) && r[i] > r[i - 2]) {
        out = { start: s.c[from + wave.start].time, maxSpread: wave.maxSpread };
      }
    }
    s.eps.set(j, out);
    return out;
  }

  function structAt(s, k) {
    const from = Math.max(0, k - TWO.window + 1);
    const c = s.c.slice(from, k + 1);
    return { c, i: c.length - 1, atr: s.atr[k], st: analyzeStructure(c, s.e21.slice(from, k + 1), s.atr.slice(from, k + 1)) };
  }

  // Cấu trúc thường của app: CHỈ CẦN PHÁ CHoCH đúng chiều lệnh, sau khi nhịp mở rộng bắt đầu.
  // Trả về đỉnh/đáy để đặt SL (trong không gian đã lật) hoặc null.
  function ordinaryStop(s, k, dir, since) {
    if (typeof StructureModule === 'undefined' || typeof StructureModule.compute !== 'function') return null;
    const cfg = typeof StructureModule.getDefaults === 'function'
      ? StructureModule.getDefaults()
      : { pivLen: 5, brkMode: 'close', wmaLen: 100, atrLen: 14, smoothLen: 21, bandMult: 2 };
    const from = Math.max(0, k - TWO.window + 1);
    const c = s.raw.slice(from, k + 1);
    if (c.length < 2 * cfg.pivLen + 2) return null;
    const ms = StructureModule.compute(c, cfg);
    const choch = ms.chochs[ms.chochs.length - 1];
    if (!choch || choch.up !== (dir === 1) || c[choch.idx].time < since) return null;
    // SL: từ đáy (đỉnh) đã xác nhận gần nhất trước CHoCH, lấy điểm xa nhất tới hiện tại
    const pv = ms.pivots.filter((x) => x.high === (dir !== 1) && x.idx <= choch.idx).pop();
    let stop = null;
    for (let i = from + (pv ? pv.idx : choch.idx); i <= k; i++) if (stop === null || s.c[i].low < stop) stop = s.c[i].low;
    return stop !== null && stop < s.c[k].close ? stop : null;
  }

  function twoFrameScan(closedByTf, price, px) {
    const signals = [];
    const cache = {};
    const series = (tf, dir) => cache[tf + dir] || (cache[tf + dir] = seriesOf(closedByTf[tf], dir));
    const pairs = twoFramePairs();
    Object.keys(pairs).forEach((etf) => {
      if (!closedByTf[etf]) return;
      [1, -1].forEach((dir) => {
        const es = series(etf, dir);
        const n = es.c.length;
        const decs = pairs[etf].filter((tf) => closedByTf[tf]).map((tf) => ({ tf, s: series(tf, dir), j: -1 }));
        const used = new Set();
        let open = null;
        for (let k = Math.max(60, n - TWO.look); k < n; k++) {
          const end = es.c[k].time + TF[etf].sec;
          if (open) { // đang giữ lệnh: chấm SL/TP rồi dời SL theo cấu trúc khung entry
            const bar = { time: es.raw[k].time, open: es.raw[k].open, high: es.raw[k].high, low: es.raw[k].low, close: es.raw[k].close };
            const res = AiPositions.advance(open, [bar], []);
            open.bars++;
            open.checkedTo = end; // nến này đã chấm xong, không chấm lại bằng nến M5
            open.trailTo = end;
            if (res) { Object.assign(open, res, { r: AiPositions.rAt(open, res.exit) }); open = null; }
            else {
              const v = structAt(es, k);
              if (v.st.trend === 1) {
                const lvl = (nearestStop(v, v.c[v.i].close).price - CFG.slBufferAtr * v.atr) * dir;
                if (dir * (lvl - open.sl) > 0 && dir * (es.raw[k].close - lvl) > 0) open.sl = px(lvl);
              }
            }
            continue;
          }
          let v = null;
          for (const d of decs) {
            while (d.j + 1 < d.s.c.length && d.s.c[d.j + 1].time + TF[d.tf].sec <= end) d.j++;
            if (d.j < 60) continue;
            const ep = narrowingAt(d.s, d.j);
            if (!ep || used.has(`${d.tf}:${ep.start}`)) continue;
            v = v || structAt(es, k);
            const P = es.c[k].close;
            let stop = null;
            let kind = null;
            if (v.st.trend === 1 && v.c[v.st.key.idx].time >= ep.start && P > v.st.key.price) { stop = nearestStop(v, P).price; kind = 'hệ thống'; }
            else { stop = ordinaryStop(es, k, dir, ep.start); kind = 'thường'; }
            if (stop === null) continue;
            const atr = es.atr[k];
            const sl = stop - CFG.slBufferAtr * atr;
            if (!(P > sl) || P - sl > CFG.maxSlAtr * atr) continue; // SL quá rộng: chờ nến sau
            
            const dv = structAt(d.s, d.j);
            const targets = calcTargets(P, P - sl, v, { v: dv }, { v: { st: { pivots: [] } } }, dir, px).filter((t) => t.r > 0);
            if (!targets.length) continue;
            used.add(`${d.tf}:${ep.start}`);
            const entry = px(P * dir);
            const stopPx = px(sl * dir);
            open = {
              key: `2k-${dir === 1 ? 'buy' : 'sell'}-${d.tf}-${etf}-${ep.start}`, setup: `2k-${d.tf}-${etf}`,
              side: dir === 1 ? 'buy' : 'sell', tf: etf, decision_tf: d.tf, struct: kind, grade: 'S',
              entry, sl0: stopPx, sl: stopPx, tps: targets.map((t) => ({ price: t.price, r: t.r })), tp: targets[targets.length - 1].price,
              trailTf: etf, openedAt: end, filled: true, checkedTo: end, trailTo: end, best: { entry, at: end }, last: entry, mfe: 0, bars: 0,
            };
            signals.push(open);
            break;
          }
        }
      });
    });
    return signals.sort((a, b) => a.openedAt - b.openedAt);
  }

  // ===================== TẢI NẾN =====================
  // Độ lệch (giây) của mốc đổi ngày: OANDA/vàng đóng ngày ~21:00 UTC -> +10800; Binance đổi ngày 00:00 UTC -> 0
  const OFFSET = { oanda: 10800, binance: 0 };
  const offsetFor = (provider) => (provider === 'oanda' ? OFFSET.oanda : OFFSET.binance);
  const dayIdx = (t, off = OFFSET.oanda) => Math.floor((t + off) / 86400);
  const monthKey = (t, off = OFFSET.oanda) => { const d = new Date((t + off) * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const bucketKey = (tf, off = OFFSET.oanda) => (t) =>
    tf === 'MN'
      ? monthKey(t, off)
      : tf === 'W3'
      ? Math.floor(Math.floor((dayIdx(t, off) + 3) / 7) / 3)
      : tf === 'W2'
      ? Math.floor(Math.floor((dayIdx(t, off) + 3) / 7) / 2)
      : tf === 'W1'
      ? Math.floor((dayIdx(t, off) + 3) / 7)
      : tf === 'D3'
      ? Math.floor(dayIdx(t, off) / 3)
      : Math.floor(t / TF[tf].sec);

  function aggregate(src, keyFn) {
    const out = [];
    let key = null;
    src.forEach((c) => {
      const k = keyFn(c.time);
      const cur = out[out.length - 1];
      if (k !== key) { out.push({ ...c, volume: c.volume || 0 }); key = k; }
      else {
        cur.high = Math.max(cur.high, c.high);
        cur.low = Math.min(cur.low, c.low);
        cur.close = c.close;
        cur.volume += c.volume || 0;
      }
    });
    return out.slice(1); // nến gộp đầu tiên thường thiếu
  }

  // Nguồn không hỗ trợ khung có thể trả nhầm khung khác -> kiểm tra khoảng cách nến
  function spacingOk(c, sec) {
    if (!Array.isArray(c) || c.length < MIN_CANDLES) return false;
    const d = c.slice(-30).map((x, k, a) => (k ? x.time - a[k - 1].time : null)).slice(1).sort((a, b) => a - b);
    const med = d[Math.floor(d.length / 2)];
    return med >= sec * 0.9 && med <= sec * 1.8;
  }

  function loader(symbol, off) {
    const cache = {};
    const raw = (tf, limit) => {
      const k = tf + ':' + limit;
      if (!cache[k]) {
        cache[k] = Promise.resolve()
          .then(() => fetchKlines(symbol, TF[tf].iv, limit))
          .catch((err) => { console.warn('[AI] tải nến lỗi', symbol, tf, err); return null; });
      }
      return cache[k];
    };
    return async (tf) => {
      const direct = await raw(tf, 1000); // nến chỉ để code tính, không tốn token
      if (spacingOk(direct, TF[tf].sec)) return { candles: direct };
      const base = TF[tf].base;
      if (!base) return { candles: null };
      const src = await raw(base, 3000); // api.js tự tải nhiều trang
      if (!src || !src.length) return { candles: null };
      const agg = aggregate(src, bucketKey(tf, off));
      return agg.length >= MIN_CANDLES ? { candles: agg, derived: base } : { candles: null };
    };
  }

  function referenceLevels(d1, px, off) {
    if (!d1 || d1.length < 15) return null;
    const w = aggregate(d1, bucketKey('W1', off));
    const hl = (c) => (c ? { high: px(c.high), low: px(c.low), close: px(c.close) } : null);
    return { prev_day: hl(d1[d1.length - 2]), prev_week: hl(w[w.length - 2]) };
  }

    // ===================== TREND THAM KHẢO (đọc từ trend-reference.js) =====================
  async function getTrendReference(symbol) {
    if (typeof TrendReferenceModule === 'undefined') return null;
    try {
      const ref = TrendReferenceModule.create('ai');
      const queue = Object.entries(TrendReferenceModule.ROLE_INTERVAL);
      const worker = async () => {
        while (queue.length) {
          const [role, interval] = queue.shift();
          try {
            ref.setCandles(role, await fetchKlines(symbol, interval, 80)); // 80 nến, giống app.js
          } catch (e) {
            console.warn('[AI] trend tham khảo: lỗi tải nến', symbol, interval, e);
          }
        }
      };
      await Promise.all([worker(), worker()]);
      const { swing, scalp } = ref.compute();
      return { swing_h1: swing.h1, swing_h4: swing.h4, swing_d1: swing.d1, scalp };
    } catch (e) {
      console.warn('[AI] trend tham khảo lỗi', e);
      return null;
    }
  }

  // ===================== HÀM CHÍNH =====================
  async function buildSnapshot(symbol, kindArg) {
    const mode = MODES[kindArg] || UNIFIED_MODE;
    const provider = getProviderFor(symbol);
    const off = offsetFor(provider);
    const load = loader(symbol, off);

    const data = {};
    let next = 0;
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (next < mode.tfs.length) {
          const tf = mode.tfs[next++];
          data[tf] = await load(tf);
        }
      })
    );

    const missing = mode.tfs.filter((t) => !data[t].candles);
    const fastest = mode.tfs[mode.tfs.length - 1];
    if (!data[mode.anchor].candles || missing.filter((t) => !CONTEXT_TFS.includes(t)).length > 4) {
      throw new Error(`Thiếu nến ${symbol}: ${missing.join(', ')}`);
    }
    const priceTf = [...mode.tfs].reverse().find((t) => data[t].candles);
    const priceSrc = data[priceTf].candles;
    const price = priceSrc[priceSrc.length - 1].close;
    const px = makePx(price);
    const age = data[fastest].candles
      ? Math.round((Date.now() / 1000 - priceSrc[priceSrc.length - 1].time) / 60)
      : null;

    const A = {};
    const closedByTf = {};
    const timeframes = {};
    mode.tfs.forEach((tf) => {
      const d = data[tf];
      if (!d.candles) { timeframes[tf] = { tf, error: 'không đủ nến' }; return; }
      const closedTf = d.candles.slice(0, -1);
      closedByTf[tf] = closedTf;
      A[tf] = analyzeBoth(closedTf);
      const ord = readOrdinaryStructure(closedTf, px);
      A[tf].ordTrend = ord ? ord.trend : 'none'; // 'up' | 'down' | 'none'
      timeframes[tf] = snapshotTF(tf, d.candles, { analysis: A[tf], bars: TF[tf].bars, derived: d.derived, ordinary: ord });
    });

    const system = evaluateSystem(A, 'ALL', price, px);
    const refLv = referenceLevels(data.D1 && data.D1.candles, px, off);
    try {
      system.key_zones = typeof AiKeyZones !== 'undefined'
        ? AiKeyZones.build({ symbol, price, px, timeframes, closed: closedByTf, ref: refLv })
        : null;
    } catch (e) { console.warn('[AI] key_zones lỗi', e); system.key_zones = null; }
    try { system.context = buildContext(system, closedByTf, price, px); }
    catch (e) { console.warn('[AI] context lỗi', e); system.context = null; }
    try { system.two_frame = twoFrameScan(closedByTf, price, px); }
    catch (e) { console.warn('[AI] vào sớm 2 khung lỗi', e); system.two_frame = null; }

    return {
      symbol,
      source: provider === 'oanda' ? 'OANDA (TradingView)' : provider === 'binance_futures' ? 'Binance Futures' : 'Binance Spot',
      mode: 'unified_daily',
      generated_at_utc: new Date().toISOString().slice(0, 16) + 'Z',
      current_price: price,
      data_freshness: { fastest_timeframe: fastest, forming_candle_age_minutes: age },
      missing_timeframes: missing,
      reference_levels: refLv,
      trend_reference: await getTrendReference(symbol),
      system,
      timeframes,
    };
  }

  const TF_SETS = {
    ALL: UNIFIED_MODE.tfs.map((t) => ({ label: t, interval: TF[t].iv })),
    H: UNIFIED_MODE.tfs.map((t) => ({ label: t, interval: TF[t].iv })),
    D: UNIFIED_MODE.tfs.map((t) => ({ label: t, interval: TF[t].iv })),
  };

  /** Mức dời SL sau mỗi nến khung trailing đã đóng kể từ sinceSec (cùng công thức với trail.level). */
  async function trailSteps(symbol, tf, side, sinceSec) {
    const d = await loader(symbol, offsetFor(getProviderFor(symbol)))(tf);
    if (!d.candles) return null;
    const closed = d.candles.slice(0, -1);
    const dir = side === 'buy' ? 1 : -1;
    const steps = [];
    let last = sinceSec;
    for (let k = Math.max(60, closed.length - 300); k < closed.length; k++) {
      const end = closed[k].time + TF[tf].sec;
      if (end <= sinceSec) continue;
      const v = view({ [tf]: analyzeBoth(closed.slice(Math.max(0, k - 999), k + 1)) }, tf, dir);
      if (v && v.st.trend === 1) {
        const lvl = nearestStop(v, v.c[v.i].close).price - CFG.slBufferAtr * v.atr;
        steps.push({ t: end, level: lvl * dir });
      }
      last = end;
    }
    return { steps, last };
  }

  return {
    trailSteps,
    buildSnapshot,
    snapshotTF,
    MAIN_TFS: TF_SETS.ALL,
    TF_SETS,
    CFG,
    MAP,
    _test: { twoFramePairs, ema, wma, rsiCalc, atrCalc, analyze, analyzeStructure, analyzeBoth, momentum, currentSwing, evaluateSystem, fibonacci, readOrdinaryStructure, aggregate, bucketKey, mirror, priceAtRsi, makePx, rsiWaves, pullbackChain, structHistory, controlRead, buildContext },
  };
})();