/**
 * two-signal.js
 * Chế độ tín hiệu BUY/SELL "2 Khung": khung chart = khung entry, khung quyết định tự tải.
 * Điểm VÀO lấy từ AiIndicators.twoFrame (cùng luật với "Vào sớm 2 khung" của AI).
 * SL theo ATR, chỉ thoát bằng trailing tính trên nến đã đóng (không TP).
 * API: create(paneId) -> { init, run, setVisible, setOnNewSignal, getTrades, destroy }
 * Phụ thuộc lúc chạy: AiIndicators, AiPositions, StructureModule, BacktestModule (tuỳ chọn).
 */
const TwoSignalModule = (function () {
  const TF_NAME = { '5m': 'M5', '10m': 'M10', '15m': 'M15', '30m': 'M30', '1h': 'H1', '2h': 'H2', '4h': 'H4' };
  const COLOR = { buy: '#26a69a', sell: '#ef5350', sl: '#ef5350', tp: '#26a69a', entry: '#787b86' };
  const FONT = 'Inter, -apple-system, "Segoe UI", sans-serif';
  const RETRY_MS = 60000;
  const AI_BARS = 999;         // số nến đóng AI dùng để quét
  const ATR_LEN = 14;
  const SL_ATR = 1.5;          // SL ban đầu = 1.5 ATR
  const TRAIL_ATR = 2;         // trailing = giá đóng -/+ 2 ATR
  const EXIT_ON_CLOSE = false; // true: chỉ thoát khi nến ĐÓNG qua SL (râu không tính)

  /** ATR Wilder, cùng công thức với AiIndicators. */
  function atrOf(c) {
    let a = 0;
    return c.map((x, i) => {
      const p = i ? c[i - 1].close : x.open;
      const tr = Math.max(x.high - x.low, Math.abs(x.high - p), Math.abs(x.low - p));
      a = i < ATR_LEN ? a + tr / ATR_LEN : (a * (ATR_LEN - 1) + tr) / ATR_LEN;
      return i < ATR_LEN - 1 ? null : a;
    });
  }

  /**
   * Điểm vào giữ nguyên của engine AI; SL và thoát lệnh do chart tính:
   * SL đầu = entry -/+ SL_ATR x ATR nến tín hiệu; mỗi nến đóng kéo SL theo close (chỉ siết, không nới).
   */
  function toTrades(signals, candles) {
    const idxAt = (t) => { // nến đầu tiên có time >= t
      let lo = 0;
      let hi = candles.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (candles[m].time < t) lo = m + 1; else hi = m; }
      return lo;
    };
    const atr = atrOf(candles);
    const last = candles.length - 1; // nến đang chạy, không dùng để chấm lệnh
    const trades = [];
    signals.forEach((s) => {
      const dir = s.side === 'buy' ? 1 : -1;
      const after = idxAt(s.openedAt);
      const signalIdx = Math.max(0, after - 1);
      if (!atr[signalIdx]) return;
      const risk = SL_ATR * atr[signalIdx];
      const sl0 = s.entry - dir * risk;
      const entryIdx = Math.min(after, last);
      const t = {
        dir, entry: s.entry, sl0, sl: sl0, tp: null, risk,
        decisionTf: s.decision_tf, struct: s.struct, signalTime: s.openedAt, entryIdx, signalIdx,
        exitIdx: null, exitPrice: null, reason: null, r: null,
        slPath: [{ idx: entryIdx, sl: sl0 }],
      };
      for (let k = after; k < last; k++) {
        const bar = candles[k];
        const probe = EXIT_ON_CLOSE ? bar.close : dir === 1 ? bar.low : bar.high;
        if (dir * (probe - t.sl) <= 0) {
          // mở cửa nhảy qua SL thì khớp ở giá mở
          const exit = EXIT_ON_CLOSE ? bar.close : dir * (bar.open - t.sl) < 0 ? bar.open : t.sl;
          Object.assign(t, { exitIdx: k, exitPrice: exit, reason: 'sl', r: (dir * (exit - t.entry)) / risk });
          break;
        }
        const lvl = bar.close - dir * TRAIL_ATR * atr[k];
        if (dir * (lvl - t.sl) > 0) { t.sl = lvl; t.slPath.push({ idx: k + 1, sl: lvl }); }
      }
      trades.push(t);
    });
    return trades;
  }

  class Primitive {
    constructor(getState) {
      this._get = getState;
      this._views = [{ zOrder: () => 'top', renderer: () => ({ draw: (t) => this._draw(t) }) }];
    }
    attached(p) { this._chart = p.chart; this._series = p.series; this._update = p.requestUpdate; }
    detached() { this._chart = this._series = this._update = null; }
    updateAllViews() {}
    paneViews() { return this._views; }
    requestRedraw() { if (this._update) this._update(); }

    _draw(target) {
      const chart = this._chart;
      const series = this._series;
      const { candles, trades, note, backtest } = this._get();
      if (!chart || !series || !candles) return;
      const ts = chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      if (!range) return;
      target.useBitmapCoordinateSpace((scope) => {
        const ctx = scope.context;
        const hr = scope.horizontalPixelRatio;
        const vr = scope.verticalPixelRatio;
        const X = (i) => { const x = ts.logicalToCoordinate(i); return x === null ? null : Math.round(x * hr); };
        const Y = (p) => { const y = series.priceToCoordinate(p); return y === null ? null : Math.round(y * vr) + 0.5; };
        const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
        ctx.save();
        ctx.lineWidth = Math.max(1, Math.round(hr));
        trades.forEach((t) => {
          const end = t.exitIdx !== null ? t.exitIdx : candles.length - 1;
          if (t.entryIdx > range.to + 2 || end < range.from - 2) return;
          const x0 = X(t.entryIdx);
          let x1 = X(end);
          const yE = Y(t.entry);
          const yS = Y(t.sl0);
          if (x0 === null || x1 === null || yE === null || yS === null) return;
          x1 = Math.max(x1, x0 + 6 * hr);
          ctx.fillStyle = 'rgba(239,83,80,.08)';
          ctx.fillRect(x0, Math.min(yE, yS), x1 - x0, Math.abs(yS - yE));
          ctx.setLineDash([4 * hr, 4 * hr]);
          ctx.strokeStyle = COLOR.entry;
          line(x0, yE, x1, yE);
          ctx.setLineDash([]);
          // SL bậc thang theo các lần dời
          ctx.strokeStyle = t.dir * (t.sl - t.entry) > 0 ? COLOR.tp : COLOR.sl;
          ctx.beginPath();
          let prev = null;
          t.slPath.forEach((p) => {
            const px = X(p.idx);
            const py = Y(p.sl);
            if (px === null || py === null) return;
            if (prev === null) ctx.moveTo(px, py);
            else { ctx.lineTo(px, prev); ctx.lineTo(px, py); }
            prev = py;
          });
          if (prev !== null) { ctx.lineTo(x1, prev); ctx.stroke(); }

          if (t.exitIdx !== null) {
            const yX = Y(t.exitPrice);
            if (yX !== null) {
              ctx.fillStyle = t.r > 0 ? COLOR.tp : COLOR.sl;
              ctx.beginPath();
              ctx.arc(x1, yX, 3.5 * hr, 0, Math.PI * 2);
              ctx.fill();
              ctx.font = `600 ${Math.round(10 * vr)}px ${FONT}`;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.fillText(`${t.r > 0 ? '+' : ''}${t.r.toFixed(2)}R`, x1 + 7 * hr, yX);
            }
          }

          // nhãn BUY/SELL + khung quyết định, đặt tại nến tín hiệu
          const bar = candles[t.signalIdx];
          const buy = t.dir === 1;
          const xS = X(t.signalIdx);
          const yB = Y(buy ? bar.low : bar.high);
          if (xS === null || yB === null) return;
          const text = `${buy ? 'BUY' : 'SELL'} ${t.decisionTf}`;
          ctx.font = `700 ${Math.round(10 * vr)}px ${FONT}`;
          const w = ctx.measureText(text).width + 8 * hr;
          const h = 14 * vr;
          const y = buy ? yB + 8 * vr : yB - 8 * vr - h;
          ctx.fillStyle = buy ? COLOR.buy : COLOR.sell;
          ctx.fillRect(xS - w / 2, y, w, h);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, xS, y + h / 2);
        });
        if (note) { // trạng thái: đang tải / khung không hỗ trợ / lỗi
          ctx.font = `600 ${Math.round(11 * vr)}px ${FONT}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = COLOR.entry;
          ctx.fillText(note, 10 * hr, scope.bitmapSize.height - 10 * vr);
        }
        ctx.restore();
        if (backtest && typeof BacktestModule !== 'undefined') {
          try { BacktestModule.drawPanel(scope, BacktestModule.computeStats(trades, candles)); }
          catch (e) { console.warn('[2 Khung] không vẽ được bảng backtest', e); }
        }
      });
    }
  }

  function create() {
    let series = null;
    let prim = null;
    let visible = false;
    let state = { candles: null, trades: [], note: '', backtest: false };
    let data = null; // { key: 'symbol|M15', closed: {tf: nến}, at }
    let loading = null;
    let last = null; // tham số lần run gần nhất
    let doneKey = '';
    let cb = null;
    let baseline = null; // signalTime mới nhất đã biết

    function show(candles, trades, note, backtest) {
      state = { candles, trades, note, backtest };
      if (prim) prim.requestRedraw();
    }

    function load(key, symbol, entry) {
      if (loading === key) return;
      loading = key;
      AiIndicators.twoFrame.load(symbol, entry)
        .then((closed) => { data = { key, closed, at: Date.now() }; })
        .catch((e) => { console.warn('[2 Khung] tải khung quyết định lỗi', e); data = { key, closed: null, at: Date.now() }; })
        .then(() => {
          if (loading === key) loading = null;
          doneKey = '';
          if (last) run(last);
        });
    }

    /** run({ entryCandles, timeframe, symbol, backtest }) */
    function run(params) {
      last = params;
      if (!series || !visible) return;
      const candles = (params && params.entryCandles) || [];
      const entry = TF_NAME[params && params.timeframe];
      if (candles.length < 100) return show(null, [], '', false);
      if (!entry) return show(candles, [], '2 Khung chỉ chạy ở M5, M10, M15, M30, H1, H2, H4', false);
      if (typeof AiIndicators === 'undefined' || !AiIndicators.twoFrame) return show(candles, [], '2 Khung: cần file ai-indicators.js bản mới', false);

      const key = `${params.symbol}|${entry}`;
      // khung quyết định đã đóng thêm nến mới -> tải lại (giãn tối thiểu 60 giây)
      const due = data && data.key === key && Date.now() - data.at > RETRY_MS &&
        (!data.closed || AiIndicators.twoFrame.expired(data.closed, Date.now() / 1000));
      if (!data || data.key !== key || due) {
        load(key, params.symbol, entry);
        if (!data || data.key !== key) return show(candles, [], '2 Khung: đang tải khung quyết định...', false);
      }
      if (!data.closed) return show(candles, [], '2 Khung: không tải được khung quyết định', false);

      const lastClosed = candles[candles.length - 2];
      const run1 = `${key}|${candles[0].time}|${lastClosed.time}|${data.at}`;
      if (run1 === doneKey) { // chỉ tick giá: không tính lại
        show(candles, state.trades, state.note, !!params.backtest);
        return;
      }
      let signals;
      try { signals = AiIndicators.twoFrame.scan(entry, candles.slice(0, -1).slice(-AI_BARS), data.closed); }
      catch (e) { console.warn('[2 Khung] lỗi tính', e); return show(candles, [], '2 Khung: lỗi tính tín hiệu (xem console)', false); }
      doneKey = run1;
      show(candles, toTrades(signals, candles), '', !!params.backtest);

      // báo tín hiệu MỚI ở nến đã đóng gần nhất (lần đầu chỉ ghi mốc)
      const newest = signals.length ? signals[signals.length - 1] : null;
      const t = newest ? newest.openedAt : 0;
      if (baseline && baseline.key === key && newest && t > baseline.t && t >= candles[candles.length - 1].time && cb) {
        cb(newest.side === 'buy' ? 1 : -1, lastClosed.time);
      }
      baseline = { key, t: Math.max(t, baseline && baseline.key === key ? baseline.t : 0) };
    }

    return {
      init(chart, candleSeries) {
        series = candleSeries;
        prim = new Primitive(() => state);
        candleSeries.attachPrimitive(prim);
      },
      run,
      setVisible(v) {
        visible = !!v;
        if (!visible) { doneKey = ''; baseline = null; show(null, [], '', false); }
      },
      setOnNewSignal(f) { cb = f; },
      getTrades: () => state.trades.slice(),
      destroy() {
        visible = false;
        if (series && prim) { try { series.detachPrimitive(prim); } catch (e) { /* series đã huỷ */ } }
        series = prim = last = null;
      },
    };
  }

  return { create, _test: { toTrades } };
})();