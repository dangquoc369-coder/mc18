/**
 * app.js
 * Entry point - khởi động app và điều phối luồng dữ liệu giữa các module.
 *
 * ĐỢT TỐI ƯU TỐC ĐỘ ĐỔI SYMBOL:
 *   - 4 pane khởi tạo SONG SONG (Promise.all) thay vì tuần tự.
 *   - loadPaneAll(): bắn song song nến chính + nến khung cao + ticker; vẽ chart
 *     NGAY khi có nến chính, không đợi các phần còn lại.
 *   - Chống race: response của symbol/timeframe cũ KHÔNG ghi đè dữ liệu mới
 *     (isPaneCurrent).
 *   - OANDA tải 500 nến lúc đầu (kéo trái sẽ tự tải thêm qua onNeedMoreHistory).
 *   - Giữ chart cũ hiển thị trong lúc tải; chỉ xoá khi dữ liệu mới về.
 *   - Trend tham khảo (7 khung) dời ra SAU 1.5s lúc khởi động, debounce 0.8s khi
 *     đổi symbol -> không tranh băng thông với chart chính.
 *
 * NẾN TRAILING (Breakout + MA Tự Co Giãn):
 *   - Khi khung trailing LỚN hơn khung vào lệnh thì tải nến khung trailing riêng.
 *   - Kéo chart sang trái -> tải thêm nến entry, rồi tải thêm nến trailing cho phủ
 *     tới nến entry cũ nhất (extendTrailHistory) để lệnh cũ vẫn hiện đủ trailing.
 *   - Làm mới mỗi 60s theo kiểu GỘP (merge): giữ phần lịch sử cũ đã nối thêm.
 *   - Đổi symbol / khung giờ: xoá nến trailing cũ ngay -> chưa load xong thì chưa hiện lệnh.
 *
 * Các phần cũ giữ nguyên: tải thêm lịch sử khi kéo trái, cảnh báo giá
 * ('price:update' -> Store -> 'pane:priceChanged' -> AlertsModule), thông báo
 * tín hiệu BUY/SELL mới ('pane:newSignal').
 */

(async function App() {
  const KLINES_LIMIT = 1000;
  const OANDA_INITIAL_LIMIT = 1000;

  const paneInstances = {}; // paneId -> ChartModule instance
  const trendRefInstances = {}; // paneId -> TrendReferenceModule instance
  const trendRefTimers = {}; // paneId -> timeout id (tải trend tham khảo trễ)
  const trailTimers = {}; // paneId -> interval id (làm mới nến khung trailing của chế độ MA)
  const trailKeys = {}; // paneId -> khoá cấu hình nến trailing MA đang tải
  const bkTrailTimers = {}; // paneId -> interval id (làm mới nến khung trailing của Breakout)
  const bkTrailKeys = {}; // paneId -> khoá cấu hình nến trailing Breakout đang tải
  const trailNoMore = {}; // `${paneId}|${symbol}|${trailTf}` -> true khi server hết nến trailing cũ

  window.PaneRegistry = {
    get(paneId) {
      return paneInstances[paneId];
    },
  };

  // Registry riêng cho trend tham khảo, marketstatus.js đọc từ đây.
  window.TrendRefRegistry = {
    get(paneId) {
      return trendRefInstances[paneId];
    },
  };

  try {
    await init();
  } catch (err) {
    console.warn('Cảnh báo khởi động app:', err.message || err);
  }

  async function init() {
    UI.init();
    CountdownModule.init();
    NotificationsModule.init();
    TasksModule.init();
    if (typeof AnalyticsModule !== 'undefined') {
      AnalyticsModule.init();
    }

    const state = Store.getState();

    // Đăng ký sự kiện TRƯỚC khi tải dữ liệu để không bỏ lỡ sự kiện nào.
    EventBus.on('pane:symbolChanged', onPaneSymbolOrTimeframeChanged);
    EventBus.on('pane:timeframeChanged', onPaneSymbolOrTimeframeChanged);
    EventBus.on('kline:update:htf', onHigherTFKlineUpdate);
    EventBus.on('kline:update:sl', onSLKlineUpdate);
    EventBus.on('kline:resync', onKlineResync);
    EventBus.on('pane:breakoutConfigChanged', onBreakoutConfigChanged);
    EventBus.on('layout:changed', onLayoutChanged);
    EventBus.on('pane:needMoreHistory', onNeedMoreHistory);
    EventBus.on('kline:update:trendref', onTrendRefKlineUpdate);
    // Trend tham khảo chỉ phụ thuộc SYMBOL, không phụ thuộc timeframe.
    EventBus.on('pane:symbolChanged', onPaneSymbolChangedForTrendRef);

    // Kiểm tra cảnh báo giá mỗi khi có giá mới của bất kỳ pane nào.
    EventBus.on('pane:priceChanged', onPricePotentiallyAlertable);
    // Giá ticker realtime (websocket.js) -> Store -> 'pane:priceChanged'.
    EventBus.on('price:update', onTickerPriceUpdate);
    // Thông báo hệ thống khi có tín hiệu BUY/SELL mới.
    EventBus.on('pane:newSignal', onPaneNewSignal);

    await Promise.all(state.panes.map((pane) => setupPane(pane.id)));

    UI.renderSharedDrawGroup();
  }

  function onLayoutChanged({ visiblePaneIds }) {
    let attempts = 0;
    const lastSizes = {};

    function tryResize() {
      attempts++;
      let allStable = true;

      visiblePaneIds.forEach((paneId) => {
        const instance = paneInstances[paneId];
        if (!instance) return;

        const container = document.getElementById(`${paneId}-container`);
        const w = container ? container.clientWidth : 0;
        const h = container ? container.clientHeight : 0;

        if (w === 0 || h === 0) {
          allStable = false;
        } else {
          const prev = lastSizes[paneId];
          if (!prev || prev.w !== w || prev.h !== h) {
            allStable = false;
          }
          lastSizes[paneId] = { w, h };
        }

        instance.resize();
      });

      if (!allStable && attempts < 40) {
        requestAnimationFrame(tryResize);
      }
    }

    requestAnimationFrame(() => requestAnimationFrame(tryResize));
  }

  /* ===================== TẢI DỮ LIỆU 1 PANE ===================== */

  /** OANDA (TradingView WS) tải ít nến hơn cho nhanh; Binance giữ 1000. */
  function getInitialLimit(symbol) {
    return getProviderFor(symbol) === 'oanda' ? OANDA_INITIAL_LIMIT : KLINES_LIMIT;
  }

  /** Pane còn đang ở đúng symbol/timeframe này không (chống race khi đổi liên tục)? */
  function isPaneCurrent(paneId, symbol, timeframe) {
    const p = Store.getPane(paneId);
    return !!p && p.symbol === symbol && p.timeframe === timeframe;
  }

  async function setupPane(paneId) {
    const container = document.getElementById(`${paneId}-container`);
    if (!container) {
      console.error(`Không tìm thấy container cho ${paneId}`);
      return;
    }

    const instance = ChartModule.create(paneId);
    instance.initChart(container);
    paneInstances[paneId] = instance;
    IndicatorLegend.render(paneId, instance);

    // Tạo instance trend tham khảo ngay (rẻ), nhưng TẢI dữ liệu trễ.
    setupTrendReference(paneId);

    await loadPaneAll(paneId, instance);
  }

  /** Dừng làm mới + xoá nến khung trailing (Breakout và MA) của pane. */
  function resetTrailState(paneId, instance) {
    clearInterval(bkTrailTimers[paneId]);
    delete bkTrailTimers[paneId];
    delete bkTrailKeys[paneId];
    clearInterval(trailTimers[paneId]);
    delete trailTimers[paneId];
    delete trailKeys[paneId];
    if (instance.setBreakoutTrailCandles) instance.setBreakoutTrailCandles(null);
    if (instance.setMaTrailCandles) instance.setMaTrailCandles(null);
  }

  async function onPaneSymbolOrTimeframeChanged({ paneId }) {
    const instance = paneInstances[paneId];
    if (!instance || !Store.getPane(paneId)) return;

    closePaneChartSockets(paneId);
    // Nến trailing của symbol/khung cũ không còn dùng được: xoá ngay để chưa load xong thì chưa hiện lệnh
    resetTrailState(paneId, instance);

    // KHÔNG clearData() ngay: giữ chart cũ hiển thị trong lúc tải (cảm giác
    // nhanh hơn). clearData() được gọi ngay trước khi nạp dữ liệu mới.
    const statusEl = document.getElementById(`${paneId}-status`);
    if (statusEl) {
      statusEl.className = 'connection-status connecting';
      statusEl.textContent = 'Đang tải...';
    }

    await loadPaneAll(paneId, instance);
  }

  /**
   * Bắn SONG SONG: nến chính + nến khung cao + ticker. Vẽ chart ngay khi có
   * nến chính; khung cao/ticker về sau sẽ cập nhật tiếp.
   */
  async function loadPaneAll(paneId, instance, attempt = 1) {
    const pane = Store.getPane(paneId);
    if (!pane) return;
    const { symbol, timeframe } = pane;
    const isOanda = getProviderFor(symbol) === 'oanda';
    const limit = getInitialLimit(symbol);
    const higherTF = ChartModule.getHigherTimeframeFor(timeframe);

    const mainP = fetchKlines(symbol, timeframe, limit);
    const htfP = higherTF
      ? fetchKlines(symbol, higherTF, limit).catch((err) => {
          console.error(`[${paneId}] Lỗi khi tải nến khung trend (${higherTF}):`, err);
          return null;
        })
      : null;
    // OANDA: connectOandaTickerStream() đã poll giá ngay khi kết nối -> khỏi tải thêm.
    const tickerP = isOanda ? null : fetch24hTicker(symbol).catch(() => null);

    let candles;
    try {
      candles = await mainP;
    } catch (err) {
      console.error(`[${paneId}] Lỗi khi tải dữ liệu:`, err);
      const statusEl = document.getElementById(`${paneId}-status`);
      if (statusEl && isPaneCurrent(paneId, symbol, timeframe)) {
        statusEl.className = 'connection-status disconnected';
        statusEl.textContent = attempt < 4 ? 'Lỗi tải dữ liệu, đang thử lại...' : 'Lỗi tải dữ liệu';
      }
      if (!isPaneCurrent(paneId, symbol, timeframe)) return;
      instance.clearData(); // không để chart cũ nằm dưới tên symbol/khung mới
      if (attempt < 4) {
        setTimeout(() => {
          // chỉ thử lại nếu vẫn đúng symbol/khung và chưa có lượt tải nào khác nạp được nến
          if (isPaneCurrent(paneId, symbol, timeframe) && !instance.getCandles().length) loadPaneAll(paneId, instance, attempt + 1);
        }, 3000 * attempt);
      }
      return;
    }
    if (!isPaneCurrent(paneId, symbol, timeframe)) return;

    instance.clearData(); // dọn chart cũ ngay trước khi nạp dữ liệu mới
    Store.setPaneCandles(paneId, candles);
    instance.loadInitialData(candles);
    IndicatorLegend.render(paneId, instance);
    connectSockets(paneId, symbol, timeframe);

    if (tickerP) {
      tickerP.then((t) => {
        if (t && isPaneCurrent(paneId, symbol, timeframe)) {
          Store.setPaneLastPrice(paneId, t.lastPrice, t.changePercent);
        }
      });
    }

    // Khung cao (đã tải song song từ trước).
    if (!higherTF) {
      instance.setHigherTFCandles([]);
    } else {
      const htfCandles = await htfP;
      if (!isPaneCurrent(paneId, symbol, timeframe)) return;
      if (htfCandles) instance.setHigherTFCandles(htfCandles);
      connectHigherTFKlineStream(paneId, symbol, higherTF);
    }

    if (!isPaneCurrent(paneId, symbol, timeframe)) return;
    await syncBreakoutConfig(paneId, instance, Store.getPane(paneId));
  }

  async function onNeedMoreHistory({ paneId }) {
    const instance = paneInstances[paneId];
    const pane = Store.getPane(paneId);
    if (!instance || !pane) return;
    if (instance.isLoadingOlder() || instance.isNoMoreOlder()) return;

    const existingCandles = instance.getCandles();
    const oldest = existingCandles[0];
    if (!oldest) return;

    const { symbol, timeframe } = pane;

    instance.setLoadingOlder(true);
    const statusEl = document.getElementById(`${paneId}-status`);
    const previousStatusText = statusEl ? statusEl.textContent : null;
    if (statusEl) statusEl.textContent = 'Đang tải thêm dữ liệu cũ...';

    try {
      const endTime = oldest.time * 1000 - 1;
      const older = await fetchKlines(symbol, timeframe, KLINES_LIMIT, endTime);

      // Đã đổi symbol/timeframe trong lúc chờ -> bỏ kết quả.
      if (!isPaneCurrent(paneId, symbol, timeframe)) return;
      // Chart đã được nạp lại trong lúc chờ -> ghép vào sẽ tạo lỗ hổng
      const first = instance.getCandles()[0];
      if (!first || first.time !== oldest.time) return;

      if (!older || older.length === 0) {
        instance.setNoMoreOlder(true);
      } else {
        const before = instance.getCandles().length;
        instance.prependCandles(older);
        const added = instance.getCandles().length - before;
        Store.setPaneCandles(paneId, instance.getCandles());
        // Một lần trả ít nến chưa chắc đã hết lịch sử (nguồn có thể trả cụt):
        // chỉ dừng khi không nối thêm được gì
        if (added === 0) instance.setNoMoreOlder(true);
        // Nến entry đã lùi xa hơn -> tải thêm nến trailing cho phủ tới đó
        await extendTrailHistory(paneId, instance, symbol, timeframe);
      }
    } catch (err) {
      console.error(`[${paneId}] Lỗi khi tải thêm nến cũ:`, err);
    } finally {
      instance.setLoadingOlder(false);
      if (statusEl && isPaneCurrent(paneId, symbol, timeframe)) {
        statusEl.textContent = previousStatusText || '';
      }
    }
  }

  /** Vừa tải bù nến chính -> tải lại cả khung cao, khung SL và trend tham khảo (cũng bị hụt nến). */
  async function onKlineResync({ paneId, symbol, interval }) {
    const instance = paneInstances[paneId];
    if (!instance || !isPaneCurrent(paneId, symbol, interval)) return;
    scheduleTrendRefLoad(paneId, 1500);

    const higherTF = ChartModule.getHigherTimeframeFor(interval);
    const pane = Store.getPane(paneId);
    const slTf = pane.slMode === 'custom' ? pane.slTimeframe : null;
    try {
      if (higherTF) {
        const htf = await fetchKlines(symbol, higherTF, getInitialLimit(symbol));
        if (!isPaneCurrent(paneId, symbol, interval)) return;
        instance.setHigherTFCandles(htf);
      }
      if (slTf) {
        const sl = await fetchKlines(symbol, slTf, KLINES_LIMIT);
        if (!isPaneCurrent(paneId, symbol, interval)) return;
        instance.setSLCandles(sl);
      }
    } catch (err) {
      console.warn(`[${paneId}] Lỗi tải bù khung cao / SL:`, err);
    }
  }

  function onHigherTFKlineUpdate({ paneId, candle }) {
    const instance = paneInstances[paneId];
    if (!instance) return;
    instance.upsertHigherTFCandle(candle);
  }

  /* ===================== TREND THAM KHẢO ===================== */
  /*
   * Danh sách khung được đọc ĐỘNG từ TrendReferenceModule.ROLE_INTERVAL
   * (m5, m15, m30, h2, h6, h12, d1). D2 do trend-reference.js tự ghép từ D1,
   * nên KHÔNG gọi REST/WebSocket riêng cho "d2".
   */

  function scheduleTrendRefLoad(paneId, delayMs) {
    clearTimeout(trendRefTimers[paneId]);
    trendRefTimers[paneId] = setTimeout(() => {
      const inst = trendRefInstances[paneId];
      const pane = Store.getPane(paneId);
      if (inst && pane) loadTrendReferenceData(paneId, inst, pane.symbol);
    }, delayMs);
  }

  function setupTrendReference(paneId) {
    trendRefInstances[paneId] = TrendReferenceModule.create(paneId);
    scheduleTrendRefLoad(paneId, 1500); // nhường băng thông cho chart chính trước
  }

  async function loadTrendReferenceData(paneId, instance, symbol) {
    closeAllTrendRefKlineSockets(paneId);
    const roles = Object.keys(TrendReferenceModule.ROLE_INTERVAL);
    const queue = roles.slice();

    const worker = async () => {
      while (queue.length) {
        const role = queue.shift();
        const pre = Store.getPane(paneId);
        if (!pre || pre.symbol !== symbol) return; // đã đổi symbol giữa chừng
        const interval = TrendReferenceModule.ROLE_INTERVAL[role];
        try {
          const candles = await fetchKlines(symbol, interval, 80);
          const cur = Store.getPane(paneId);
          if (!cur || cur.symbol !== symbol) return;
          instance.setCandles(role, candles);
        } catch (err) {
          console.error(`[${paneId}] Lỗi khi tải nến trend tham khảo (${role}):`, err);
        }
        const cur = Store.getPane(paneId);
        if (cur && cur.symbol === symbol) {
          connectTrendRefKlineStream(paneId, role, symbol, interval);
        }
      }
    };

    // Tối đa 2 khung tải cùng lúc (tránh dồn 7 request OANDA một lượt)
    await Promise.all([worker(), worker()]);
  }

  function onTrendRefKlineUpdate({ paneId, role, candle }) {
    const instance = trendRefInstances[paneId];
    if (!instance) return;
    instance.upsertCandle(role, candle);
  }

  /**
   * Đổi symbol: đóng socket trend cũ NGAY, nhưng debounce 800ms việc tải lại
   * (bấm lướt qua nhiều symbol không bắn 7 request mỗi lần). KHÔNG áp dụng khi
   * chỉ đổi timeframe.
   */
  function onPaneSymbolChangedForTrendRef({ paneId }) {
    if (!trendRefInstances[paneId]) return;
    closeAllTrendRefKlineSockets(paneId);
    scheduleTrendRefLoad(paneId, 800);
  }

  /* ===================== KHUNG SL / BREAKOUT ===================== */

  async function loadSLData(paneId, instance, symbol, slTimeframe) {
    try {
      const candles = await fetchKlines(symbol, slTimeframe, KLINES_LIMIT);
      const cur = Store.getPane(paneId);
      if (!cur || cur.symbol !== symbol) return;
      instance.setSLCandles(candles);
    } catch (err) {
      console.error(`[${paneId}] Lỗi khi tải nến khung SL (${slTimeframe}):`, err);
    }
    const cur = Store.getPane(paneId);
    if (cur && cur.symbol === symbol) connectSLKlineStream(paneId, symbol, slTimeframe);
  }

  function teardownSLData(paneId, instance) {
    closeSLKlineSocket(paneId);
    instance.setSLCandles(null);
  }

  function onSLKlineUpdate({ paneId, candle }) {
    const instance = paneInstances[paneId];
    if (!instance) return;
    instance.upsertSLCandle(candle);
  }

  async function syncBreakoutConfig(paneId, instance, pane) {
    instance.configureBreakout({
      slSource: pane.slMode,
      lookbackCandles: pane.breakoutLookback,
    });

    // Cập nhật trạng thái hiển thị của chỉ báo breakout theo cấu hình lưu trữ
    instance.setSignalState(pane.signalMode || 'breakout', !!pane.breakoutVisible);
    syncMaTrail(paneId, instance, pane); // tải nến khung trailing ở nền, không chặn luồng
    syncBreakoutTrail(paneId, instance, pane);

    if (pane.slMode === 'custom' && pane.slTimeframe) {
      await loadSLData(paneId, instance, pane.symbol, pane.slTimeframe);
    } else {
      teardownSLData(paneId, instance);
    }
  }

  /* ===================== NẾN KHUNG TRAILING ===================== */

  /**
   * Khung trailing là khung TỔNG HỢP (vd H6, H8) và là bội số của khung entry (vd entry H2)
   * -> không cần tải gì từ server: gộp thẳng từ nến entry đang có (cùng cách gộp tvAggregate ở server).
   * Trả về độ dài khung trailing (giây) nếu gộp được, ngược lại 0 (dùng cách tải như cũ).
   */
  function trailAggMult(entryTf, trailTf, Mod) {
    const a = Mod.tfSeconds(entryTf);
    const b = Mod.tfSeconds(trailTf);
    if (!a || !b || b <= a || b % a !== 0) return 0;
    return isSyntheticInterval(trailTf) ? b : 0;
  }

  /** Gộp nến entry thành nến khung lớn (mốc = floor(time / mult) * mult). Bỏ nến đầu nếu thiếu dữ liệu đầu nến. */
  function buildAggTrail(candles, mult) {
    if (!candles || !candles.length) return null;
    const groups = new Map();
    for (const c of candles) {
      const bucket = Math.floor(c.time / mult) * mult;
      const g = groups.get(bucket);
      if (!g) {
        groups.set(bucket, { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 });
      } else {
        if (c.high > g.high) g.high = c.high;
        if (c.low < g.low) g.low = c.low;
        g.close = c.close;
        g.volume += c.volume || 0;
      }
    }
    const arr = [...groups.values()].sort((x, y) => x.time - y.time);
    if (arr.length && candles[0].time > arr[0].time) arr.shift(); // nến gộp đầu tiên chưa đủ dữ liệu
    return arr.length ? arr : null;
  }

  /**
   * Chế độ "Breakout" + Trailing: cần nến của khung trailing khi khung đó LỚN hơn khung vào lệnh.
   * Tải 1 lần (thay hẳn) rồi làm mới mỗi 60 giây theo kiểu gộp (giữ phần lịch sử cũ đã nối thêm).
   */
  async function syncBreakoutTrail(paneId, instance, pane) {
    const cfg = instance.getBreakoutSettings();
    const active = (pane.signalMode || 'breakout') === 'breakout' && !!pane.breakoutVisible;
    if (!active || !BreakoutModule.needsExternalTrail(cfg, pane.timeframe)) {
      clearInterval(bkTrailTimers[paneId]);
      delete bkTrailTimers[paneId];
      delete bkTrailKeys[paneId];
      instance.setBreakoutTrailCandles(null);
      return;
    }

    const { symbol, timeframe } = pane;
    const trailTf = cfg.trailTf;
    const key = `${symbol}|${timeframe}|${trailTf}`;
    if (bkTrailKeys[paneId] === key) return; // đã/đang tải đúng cấu hình này
    bkTrailKeys[paneId] = key;
    clearInterval(bkTrailTimers[paneId]);
    instance.setBreakoutTrailCandles(null); // đổi khung trailing: bỏ nến khung cũ, chưa load xong thì chưa hiện

    // Khung tổng hợp là bội số của khung entry: gộp từ nến entry, không tải gì thêm
    const aggMult = trailAggMult(timeframe, trailTf, BreakoutModule);
    if (aggMult) {
      const refresh = () => {
        if (bkTrailKeys[paneId] !== key || !isPaneCurrent(paneId, symbol, timeframe)) return;
        instance.setBreakoutTrailCandles(buildAggTrail(instance.getCandles(), aggMult));
      };
      refresh();
      bkTrailTimers[paneId] = setInterval(refresh, 15000); // nến entry mới/nối thêm -> gộp lại (tính tại chỗ, rất nhẹ)
      return;
    }

    const load = async (merge) => {
      const cur = Store.getPane(paneId);
      if (!cur || cur.symbol !== symbol || cur.timeframe !== timeframe) return;
      if (bkTrailKeys[paneId] !== key) return; // cấu hình đã đổi trong lúc chờ
      try {
        const candles = await fetchKlines(symbol, trailTf, KLINES_LIMIT);
        const again = Store.getPane(paneId);
        if (!again || again.symbol !== symbol || again.timeframe !== timeframe) return;
        if (bkTrailKeys[paneId] !== key) return;
        if (merge) instance.mergeBreakoutTrailCandles(candles);
        else instance.setBreakoutTrailCandles(candles);
      } catch (err) {
        console.error(`[${paneId}] Lỗi khi tải nến khung trailing breakout (${trailTf}):`, err);
      }
    };

    await load(false); // lần đầu / đổi cấu hình: thay hẳn
    if (bkTrailKeys[paneId] !== key) return;

    // Kéo chart sang trái trước khi nến trailing về xong -> bù ngay
    await extendTrailHistory(paneId, instance, symbol, timeframe);
    if (bkTrailKeys[paneId] !== key) return;

    clearInterval(bkTrailTimers[paneId]);
    bkTrailTimers[paneId] = setInterval(() => load(true), 60000); // làm mới: gộp
  }

  /**
   * Chế độ "MA Tự Co Giãn" + Trailing: cần nến của khung trailing khi khung đó LỚN hơn khung vào lệnh.
   * Tải 1 lần (thay hẳn) rồi làm mới mỗi 60 giây theo kiểu gộp (chỉ dùng nến đã đóng nên không cần realtime).
   */
  async function syncMaTrail(paneId, instance, pane) {
    clearInterval(trailTimers[paneId]);
    delete trailTimers[paneId];

    const cfg = instance.getMaSignalConfig();
    const active = (pane.signalMode || 'breakout') === 'ma' && !!pane.breakoutVisible;
    if (!active || !MaSignalModule.needsExternalTrail(cfg, pane.timeframe)) {
      delete trailKeys[paneId];
      instance.setMaTrailCandles(null);
      return;
    }

    const { symbol, timeframe } = pane;
    const trailTf = cfg.trailTf;
    const key = `${symbol}|${timeframe}|${trailTf}`;
    const keyChanged = trailKeys[paneId] !== key;
    trailKeys[paneId] = key;
    if (keyChanged) instance.setMaTrailCandles(null); // đổi khung trailing: bỏ nến khung cũ

    // Khung tổng hợp là bội số của khung entry: gộp từ nến entry, không tải gì thêm
    const aggMult = trailAggMult(timeframe, trailTf, MaSignalModule);
    if (aggMult) {
      const refresh = () => {
        if (trailKeys[paneId] !== key || !isPaneCurrent(paneId, symbol, timeframe)) return;
        instance.setMaTrailCandles(buildAggTrail(instance.getCandles(), aggMult));
      };
      refresh();
      trailTimers[paneId] = setInterval(refresh, 15000);
      return;
    }

    const load = async (merge) => {
      const cur = Store.getPane(paneId);
      if (!cur || cur.symbol !== symbol || cur.timeframe !== timeframe) return;
      if (trailKeys[paneId] !== key) return;
      try {
        const candles = await fetchKlines(symbol, trailTf, KLINES_LIMIT);
        const again = Store.getPane(paneId);
        if (!again || again.symbol !== symbol || again.timeframe !== timeframe) return;
        if (trailKeys[paneId] !== key) return;
        if (merge) instance.mergeMaTrailCandles(candles);
        else instance.setMaTrailCandles(candles);
      } catch (err) {
        console.error(`[${paneId}] Lỗi khi tải nến khung trailing (${trailTf}):`, err);
      }
    };

    await load(keyChanged ? false : true); // cùng cấu hình: gộp để không mất lịch sử đã nối thêm
    if (trailKeys[paneId] !== key) return;

    await extendTrailHistory(paneId, instance, symbol, timeframe);
    if (trailKeys[paneId] !== key) return;

    clearInterval(trailTimers[paneId]);
    trailTimers[paneId] = setInterval(() => load(true), 60000);
  }

  /**
   * Sau khi nến entry được nối thêm: nếu nến trailing chưa phủ tới nến entry cũ nhất
   * thì tải thêm nến trailing cũ hơn (mỗi lần tối đa KLINES_LIMIT nến).
   */
  const trailExtending = {}; // `${paneId}|${symbol}|${trailTf}` -> đang có vòng tải thêm chạy
  const MAX_TRAIL_EXTEND_STEPS = 8; // số đợt tải tối đa cho mỗi lần gọi (khung gom ra ít nến mỗi đợt)

  /**
   * Tải 1 đợt nến trailing cũ hơn. Trả về:
   *   'more' = đã nối thêm nhưng vẫn chưa phủ tới nến entry cũ nhất -> nên tải tiếp
   *   'done' = đã phủ đủ / hết dữ liệu / bị huỷ
   */
  async function extendTrailOnce(paneId, instance, symbol, timeframe) {
    const pane = Store.getPane(paneId);
    if (!pane || !pane.breakoutVisible) return 'done';

    const isMa = (pane.signalMode || 'breakout') === 'ma';
    const cfg = isMa ? instance.getMaSignalConfig() : instance.getBreakoutSettings();
    const Mod = isMa ? MaSignalModule : BreakoutModule;
    if (!Mod.needsExternalTrail(cfg, timeframe)) return 'done';

    const trailTf = cfg.trailTf;
    const noMoreKey = `${paneId}|${symbol}|${trailTf}`;
    if (trailNoMore[noMoreKey]) return 'done';

    const trail = isMa ? instance.getMaTrailCandles() : instance.getBreakoutTrailCandles();
    const entry = instance.getCandles();
    if (!trail || !trail.length || !entry.length) return 'done'; // chưa tải lần đầu: syncXxxTrail lo

    // Đã phủ tới nến entry cũ nhất -> không cần tải
    if (trail[0].time + Mod.tfSeconds(trailTf) <= entry[0].time) return 'done';

    try {
      const older = await fetchKlines(symbol, trailTf, KLINES_LIMIT, trail[0].time * 1000 - 1);
      if (!isPaneCurrent(paneId, symbol, timeframe)) return 'done';
      // Đổi khung trailing trong lúc chờ -> bỏ kết quả
      const nowCfg = isMa ? instance.getMaSignalConfig() : instance.getBreakoutSettings();
      if (nowCfg.trailTf !== trailTf) return 'done';

      const added = isMa
        ? instance.prependMaTrailCandles(older)
        : instance.prependBreakoutTrailCandles(older);
      if (!older || !older.length || added === 0) {
        trailNoMore[noMoreKey] = true; // server không còn nến cũ hơn
        return 'done';
      }
      return 'more';
    } catch (err) {
      console.error(`[${paneId}] Lỗi khi tải thêm nến trailing (${trailTf}):`, err);
      return 'done';
    }
  }

  /**
   * Tải nến trailing cũ hơn LẶP LẠI cho tới khi phủ tới nến entry cũ nhất
   * (hoặc hết dữ liệu / đủ MAX_TRAIL_EXTEND_STEPS đợt).
   * Khung trailing phải gom từ nến nhỏ (vd H6, H8) mỗi đợt ra ít nến, 1 đợt không đủ phủ chart entry.
   */
  async function extendTrailHistory(paneId, instance, symbol, timeframe) {
    const pane = Store.getPane(paneId);
    if (!pane || !pane.breakoutVisible) return;
    const isMa = (pane.signalMode || 'breakout') === 'ma';
    const cfg = isMa ? instance.getMaSignalConfig() : instance.getBreakoutSettings();
    // Khung gộp được từ nến entry: nến entry vừa nối thêm -> gộp lại ngay, không gọi server
    const aggMult = trailAggMult(timeframe, cfg.trailTf, isMa ? MaSignalModule : BreakoutModule);
    if (aggMult) {
      const agg = buildAggTrail(instance.getCandles(), aggMult);
      if (isMa) instance.setMaTrailCandles(agg);
      else instance.setBreakoutTrailCandles(agg);
      return;
    }
    const guardKey = `${paneId}|${symbol}|${cfg.trailTf}`;
    if (trailExtending[guardKey]) return; // đã có 1 vòng tải đang chạy cho khung này
    trailExtending[guardKey] = true;
    try {
      for (let i = 0; i < MAX_TRAIL_EXTEND_STEPS; i++) {
        const r = await extendTrailOnce(paneId, instance, symbol, timeframe);
        if (r !== 'more') break;
      }
    } finally {
      delete trailExtending[guardKey];
    }
  }

  async function onBreakoutConfigChanged({ paneId }) {
    if (paneId) {
      const instance = paneInstances[paneId];
      const pane = Store.getPane(paneId);
      if (!instance || !pane) return;
      await syncBreakoutConfig(paneId, instance, pane);
    } else {
      for (const pId in paneInstances) {
        const instance = paneInstances[pId];
        const pane = Store.getPane(pId);
        if (instance && pane) {
          await syncBreakoutConfig(pId, instance, pane);
        }
      }
    }
  }

  /* ===================== GIÁ / CẢNH BÁO / TÍN HIỆU ===================== */

  /**
   * Mỗi khi 1 pane có giá mới (đã ghi vào Store), kiểm tra xem giá đó có vừa
   * vượt qua mức cảnh báo nào của đúng symbol đó không.
   */
  function onPricePotentiallyAlertable({ paneId, price }) {
    const pane = Store.getPane(paneId);
    if (!pane || price === null || price === undefined) return;
    AlertsModule.checkPrice(pane.symbol, price);
  }

  /**
   * Nhận giá ticker REALTIME (websocket.js, 'price:update') và ghi vào Store.
   * Store.setPaneLastPrice() tự bắn 'pane:priceChanged' -> cập nhật UI giá và
   * kiểm tra cảnh báo giá.
   */
  function onTickerPriceUpdate({ paneId, price, changePercent }) {
    Store.setPaneLastPrice(paneId, price, changePercent);
  }

  /**
   * Breakout.js (qua chart.js) vừa phát hiện 1 tín hiệu BUY/SELL MỚI ở 1 pane.
   * Chỉ gửi thông báo nếu pane đó hiển thị BUY/SELL và timeframe nằm trong
   * danh sách được chọn.
   */
  function onPaneNewSignal({ paneId, direction }) {
    // Vai trò khách: không phát cảnh báo tín hiệu
    if (typeof LoginModule !== 'undefined' && LoginModule.getStoredUsername && !LoginModule.getStoredUsername()) {
      return;
    }

    const pane = Store.getPane(paneId);
    if (!pane || !pane.breakoutVisible) return;

    const enabledTFs = Store.getEnabledSignalTimeframes() || [];
    if (!enabledTFs.includes(pane.timeframe)) return;

    const tfLabel = (TIMEFRAMES.find((t) => t.value === pane.timeframe) || {}).label || pane.timeframe;
    const dirLabel = direction === 1 ? 'BUY' : 'SELL';

    NotificationsModule.notify(`📊 ${pane.symbol} (${tfLabel})`, `${tfLabel} vào lệnh ${dirLabel}`);
  }
})();