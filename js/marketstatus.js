/**
 * marketstatus.js
 * Nút "Phân Tích" - 1 nút duy nhất dùng chung cho cả 4 pane.
 * Panel có 2 tab: [Phân Tích] (trend tham khảo + lệnh đang theo dõi)
 *                 [AI] (nhận định Gemini: Hàng ngày | Trao đổi | Cài đặt) - vẽ bởi AiAnalystModule.
 */
(function () {
  const CSS = `
#marketStatusBtn{position:relative}
#marketStatusBtn.ai-new::after,.ms-tab.ai-new::after{content:'';position:absolute;top:3px;right:3px;width:7px;height:7px;border-radius:50%;background:var(--accent-blue)}
.ms-tabs{display:flex;gap:2px;padding:3px;margin-bottom:10px;background:var(--bg-main);border:1px solid var(--border-color);border-radius:var(--radius-md)}
.ms-tab{position:relative;flex:1;border:none;background:transparent;color:var(--text-secondary);border-radius:var(--radius-sm);padding:6px 8px;font-size:12px;font-weight:500;font-family:var(--font);cursor:pointer;transition:background-color .15s ease,color .15s ease}
.ms-tab:hover{color:var(--text-primary)}
.ms-tab.active{background:var(--accent-blue-soft);color:var(--accent-blue);font-weight:600;box-shadow:inset 0 0 0 1px var(--accent-blue-soft)}
@supports (color:color-mix(in srgb,red,blue)){.ms-tab.active{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent-blue) 28%,transparent)}}
#marketStatusPanel.ms-wide{width:400px;max-width:calc(100vw - 24px);max-height:calc(100vh - 80px)}
#marketStatusPanel .ms-header-actions .ms-gear{display:none}
#marketStatusPanel.ms-wide .ms-header-actions .ms-gear{display:inline-flex}
#msAiHost{display:none}
`;

  let tab = 'analysis';

  function injectCss() {
    if (document.getElementById('ms-tabs-css')) return;
    const st = document.createElement('style');
    st.id = 'ms-tabs-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const ai = () => (typeof AiAnalystModule !== 'undefined' ? AiAnalystModule : null);

  function formatPriceLocalMS(value) {
    if (value === null || value === undefined || Number.isNaN(value)) return '--';
    const digits = Math.abs(value) < 1 ? 6 : 2;
    return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function formatNowClock() {
    return new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function labelForSwing(v) {
    if (v === 'up') return { icon: 'trendUp', text: 'Tăng', cls: 'ms-trend-up' };
    if (v === 'down') return { icon: 'trendDown', text: 'Giảm', cls: 'ms-trend-down' };
    if (v === 'sideway') return { icon: 'sideway', text: 'Sideway', cls: 'ms-trend-side' };
    return { icon: 'clock', text: 'Đang xác định...', cls: 'ms-muted' };
  }

  function labelForScalp(v) {
    if (v === 'up') return { icon: 'trendUp', text: 'Xu hướng tăng', cls: 'ms-trend-up' };
    if (v === 'down') return { icon: 'trendDown', text: 'Xu hướng giảm', cls: 'ms-trend-down' };
    return { icon: 'clock', text: 'Đang xác định...', cls: 'ms-muted' };
  }

  function buildTrendReferenceHTML(trendRef) {
    if (!trendRef) {
      return `<div class="ms-row ms-muted">${iconInline('warning')} Chưa có dữ liệu trend tham khảo.</div>`;
    }
    const h1 = labelForSwing(trendRef.swing.h1);
    const h4 = labelForSwing(trendRef.swing.h4);
    const d1 = labelForSwing(trendRef.swing.d1);
    const scalp = labelForScalp(trendRef.scalp);
    return `
      <div class="ms-row ms-bold">${iconInline('compass')} TREND SWING (tham khảo)</div>
      <div class="ms-row ${h1.cls}">H1: ${iconInline(h1.icon)} ${h1.text}</div>
      <div class="ms-row ${h4.cls}">H4: ${iconInline(h4.icon)} ${h4.text}</div>
      <div class="ms-row ${d1.cls}">D1: ${iconInline(d1.icon)} ${d1.text}</div>
      <div class="ms-divider"></div>
      <div class="ms-row ms-bold">${iconInline('prioMedium')} TREND SCALP (tham khảo)</div>
      <div class="ms-row ${scalp.cls}">${iconInline(scalp.icon)} ${scalp.text}</div>
    `;
  }

  function buildStatusHTML(status, paneLabel, trendRef) {
    if (!status.ok) return `<div class="ms-row ms-muted">${status.reason}</div>`;
    const trendRefHTML = buildTrendReferenceHTML(trendRef);
    let tradeHTML = '';
    if (status.activeTradeOpen) {
      const isBuy = status.activeDirection === 1;
      const dirLabel = isBuy ? `<span class="ms-trend-up">BUY</span>` : `<span class="ms-trend-down">SELL</span>`;
      tradeHTML = `
        <div class="ms-divider"></div>
        <div class="ms-row ms-bold">${iconInline('pin')} ĐANG THEO DÕI LỆNH: ${dirLabel}</div>
        <div class="ms-row">Entry: ${formatPriceLocalMS(status.activeEntryPrice)}</div>
        <div class="ms-row">Stop Loss: ${formatPriceLocalMS(status.activeSLPrice)}</div>
        <div class="ms-row">Giá hiện tại: ${formatPriceLocalMS(status.currentPrice)}</div>
        <div class="ms-row">${iconInline('ruler')} Risk: ${formatPriceLocalMS(status.risk)}</div>
        <div class="ms-row ms-muted">${iconInline('target')} Sẽ cảnh báo khi chạm SL hoặc có đảo chiều</div>`;
    } else {
      tradeHTML = `
        <div class="ms-divider"></div>
        <div class="ms-row ms-bold">${iconInline('clock')} KHÔNG CÓ LỆNH NÀO ĐANG THEO DÕI</div>
        <div class="ms-row ms-muted">${iconInline('target')} Sẽ cảnh báo khi có tín hiệu breakout mới</div>`;
    }
    return `
      <div class="ms-row ms-bold">${paneLabel}</div>
      <div class="ms-divider"></div>
      ${trendRefHTML}
      ${tradeHTML}
    `;
  }

  function refreshAnalysis(panel) {
    const body = panel.querySelector('#marketStatusBody');
    const updatedEl = panel.querySelector('#msLastUpdated');
    try {
      const activePane = Store.getActivePane();
      const instance = window.PaneRegistry.get(activePane.id);
      const entryCandles = instance.getCandles();
      const higherTFCandles = typeof instance.getHigherTFCandles === 'function' ? instance.getHigherTFCandles() : [];
      const status = instance.getBreakout().getMarketStatus({ entryCandles, higherTFCandles });
      const trendRefInstance = window.TrendRefRegistry ? window.TrendRefRegistry.get(activePane.id) : null;
      const trendRef = trendRefInstance ? trendRefInstance.compute() : null;
      const paneLabel = `Pane đang xem: ${activePane.symbol} (${activePane.timeframe})`;
      body.innerHTML = buildStatusHTML(status, paneLabel, trendRef);
    } catch (err) {
      body.innerHTML = `<div class="ms-row ms-muted">Lỗi khi lấy trạng thái: ${err.message}</div>`;
      console.error('marketstatus.js error:', err);
    }
    if (updatedEl) updatedEl.innerHTML = `${iconInline('clock')} Cập nhật lúc ${formatNowClock()}`;
  }

  function applyTab(panel) {
    const open = panel.classList.contains('open');
    panel.classList.toggle('ms-wide', tab === 'ai');
    panel.querySelectorAll('.ms-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    panel.querySelector('#msAnalysisPane').style.display = tab === 'analysis' ? '' : 'none';
    panel.querySelector('#msAiHost').style.display = tab === 'ai' ? 'block' : 'none';
    if (tab === 'analysis' && open) refreshAnalysis(panel);
    const m = ai();
    if (m) m.setActive(open && tab === 'ai'); // sau khi panel đã rộng để AI biết chia 2 cột
  }

  function openPanel(panel) {
    panel.classList.add('open');
    applyTab(panel);
  }

  function closePanel(panel) {
    panel.classList.remove('open');
    const m = ai();
    if (m) m.setActive(false);
  }

  function createPanel() {
    const panel = document.createElement('div');
    panel.id = 'marketStatusPanel';
    panel.className = 'ms-panel';
    panel.innerHTML = `
      <div class="ms-header">
        <span>${iconInline('marketStatus')} Phân Tích</span>
        <span class="ms-header-actions">
          <span class="ms-reload ms-gear" title="Cài đặt AI & hạn mức free">${iconHTML('settings')}</span>
          <span class="ms-reload ms-refresh" title="Làm mới ngay">${iconHTML('reload')}</span>
          <span class="ms-close" title="Đóng">${iconHTML('close')}</span>
        </span>
      </div>
      <div class="ms-tabs">
        <button type="button" class="ms-tab active" data-tab="analysis">Phân Tích</button>
        <button type="button" class="ms-tab" data-tab="ai">AI</button>
      </div>
      <div id="msAnalysisPane">
        <div class="ms-row ms-muted ms-updated-row" id="msLastUpdated">${iconInline('clock')} Cập nhật lúc --:--:--</div>
        <div id="marketStatusBody"></div>
      </div>
      <div id="msAiHost"><div id="aiBody"></div></div>
    `;
    document.body.appendChild(panel);

    panel.querySelector('.ms-close').addEventListener('click', () => closePanel(panel));
    panel.querySelectorAll('.ms-tab').forEach((b) =>
      b.addEventListener('click', () => { tab = b.dataset.tab; applyTab(panel); })
    );
    panel.querySelector('.ms-gear').addEventListener('click', () => {
      const m = ai();
      if (m) m.toggleSettings();
    });
    panel.querySelector('.ms-refresh').addEventListener('click', () => {
      const icon = panel.querySelector('.ms-refresh');
      if (tab === 'ai') {
        const m = ai();
        if (m) m.runNow();
        return;
      }
      const activePane = Store.getActivePane();
      if (typeof forceReconnectPaneTrendRef === 'function') forceReconnectPaneTrendRef(activePane.id);
      icon.classList.add('ms-reload-spinning');
      setTimeout(() => icon.classList.remove('ms-reload-spinning'), 800);
      refreshAnalysis(panel);
      setTimeout(() => { if (panel.classList.contains('open') && tab === 'analysis') refreshAnalysis(panel); }, 1500);
    });

    // AI báo trạng thái: đang chạy -> quay icon; có nhận định mới -> chấm trên nút + tab AI
    window.addEventListener('ai:state', (e) => {
      const d = (e && e.detail) || {};
      const icon = panel.querySelector('.ms-refresh');
      if (icon && tab === 'ai') icon.classList.toggle('ms-reload-spinning', !!d.running);
      const btn = document.getElementById('marketStatusBtn');
      if (btn) btn.classList.toggle('ai-new', !!d.hasNew);
      const t = panel.querySelector('.ms-tab[data-tab="ai"]');
      if (t) t.classList.toggle('ai-new', !!d.hasNew);
    });
    return panel;
  }

  function createButton(panel) {
    const btn = document.createElement('button');
    btn.id = 'marketStatusBtn';
    btn.className = 'topbar-btn';
    btn.type = 'button';
    btn.innerHTML = `<span class="btn-icon">${iconHTML('marketStatus')}</span><span class="btn-text"> Phân Tích</span>`;
    btn.title = 'Phân Tích & AI';
    btn.addEventListener('click', () => {
      if (panel.classList.contains('open')) closePanel(panel);
      else openPanel(panel);
    });
    return btn;
  }

  function mount() {
    injectCss();
    const panel = createPanel();
    const btn = createButton(panel);
    EventBus.on('pane:focused', () => {
      if (panel.classList.contains('open') && tab === 'analysis') refreshAnalysis(panel);
    });
    const target = document.querySelector('.topbar-right') || document.getElementById('topbar');
    if (target) target.appendChild(btn);
    else {
      btn.style.cssText = 'position:fixed;top:10px;right:20px;z-index:9999';
      document.body.appendChild(btn);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();