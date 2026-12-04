/**
 * ema-ui.js
 * Hộp thoại cài đặt EMA kiểu TradingView (Inputs / Style / Visibility), tối đa
 * 10 đường. Việc lưu / khôi phục do chart.js đảm nhận.
 * Dùng: EmaUI.open(paneId)
 */
const EmaUI = (function () {
  const MAX_LINES = 10;
  const PALETTE = ['#f5c518', '#ff5f5f', '#2962ff', '#26a69a', '#ff9800', '#7e57c2', '#e91e63', '#00bcd4', '#8bc34a', '#9e9e9e'];
  const SOURCES = [['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low']];
  const STYLES = [['solid', 'Liền'], ['dashed', 'Đứt'], ['dotted', 'Chấm']];
  const DEFAULTS = [
    { id: 'ema21', period: 21, color: '#f5c518', width: 1, source: 'close', enabled: true, style: 'solid', alpha: 1 },
    { id: 'ema200', period: 200, color: '#ff5f5f', width: 1, source: 'close', enabled: true, style: 'solid', alpha: 1 },
  ];

  const CSS = `
.ema-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center}
.ema-modal{width:520px;max-width:94vw;max-height:90vh;display:flex;flex-direction:column;background:var(--bg-elevated,#1e222d);color:var(--text-primary,#d1d4dc);border:1px solid var(--border-color,rgba(128,128,128,.35));border-radius:14px;box-shadow:0 16px 48px rgba(0,0,0,.5);overflow:hidden}
.ema-head{display:flex;align-items:center;justify-content:space-between;padding:16px 20px 6px}
.ema-title{font-size:20px;font-weight:700}
.ema-x{background:transparent;border:none;color:inherit;cursor:pointer;width:32px;height:32px}
.ema-x svg,.ema-del svg{width:16px;height:16px;display:block;margin:auto}
.ema-tabs{display:flex;gap:22px;padding:0 20px;border-bottom:1px solid var(--border-color,rgba(128,128,128,.3))}
.ema-tab{background:transparent;border:none;border-bottom:2px solid transparent;color:var(--text-secondary,#9aa3b8);padding:10px 0;font-size:14px;font-weight:600;cursor:pointer}
.ema-tab.active{color:var(--text-primary,#d1d4dc);border-bottom-color:currentColor}
.ema-body{padding:10px 20px 14px;overflow-y:auto;flex:1;min-height:180px}
.ema-row{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px;min-height:42px}
.ema-lbl{display:flex;align-items:center;gap:10px;white-space:nowrap}
.ema-ctrls{display:flex;align-items:center;gap:8px}
.ema-row input[type=checkbox]{width:17px;height:17px;accent-color:var(--accent-blue,#2962ff)}
.ema-num,.ema-sel{padding:6px 8px;border-radius:8px;border:1px solid var(--border-color,rgba(128,128,128,.4));background:var(--bg-main,#12151c);color:inherit;font-size:14px}
.ema-num{width:90px}
.ema-col{width:34px;height:28px;padding:0;border:1px solid var(--border-color,rgba(128,128,128,.4));border-radius:6px;background:transparent;cursor:pointer}
.ema-del{background:transparent;border:none;color:var(--text-secondary,#9aa3b8);width:28px;height:28px;cursor:pointer}
.ema-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:12px 20px;border-top:1px solid var(--border-color,rgba(128,128,128,.3))}
.ema-btn{padding:8px 16px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;border:1px solid var(--border-color,rgba(128,128,128,.5));background:transparent;color:inherit}
.ema-btn.primary{background:var(--accent-blue,#2962ff);border-color:var(--accent-blue,#2962ff);color:#fff}
.ema-btn:disabled{opacity:.45;cursor:default}
.ema-add{margin-top:8px}
.ema-range{width:70px;accent-color:var(--accent-blue,#2962ff)}
@media (max-width:480px){.ema-row[data-i]{flex-wrap:wrap}.ema-range{width:56px}}
`;

  function ensureCss() {
    if (document.getElementById('ema-ui-css')) return;
    const st = document.createElement('style');
    st.id = 'ema-ui-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---------- HỘP THOẠI ----------
  const options = (list, cur) =>
    list.map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${l}</option>`).join('');

  function inputsRow(l, i) {
    return `<div class="ema-row" data-i="${i}">
      <span class="ema-lbl">EMA ${i + 1}</span>
      <div class="ema-ctrls">
        <input type="number" class="ema-num" data-f="period" min="1" max="1000" value="${Number(l.period)}" title="Chu kỳ">
        <select class="ema-sel" data-f="source" title="Nguồn giá">${options(SOURCES, l.source)}</select>
        <button type="button" class="ema-del" title="Xóa đường này">${iconHTML('close')}</button>
      </div></div>`;
  }

  function styleRow(l, i) {
    const color = /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : PALETTE[i % PALETTE.length];
    return `<div class="ema-row" data-i="${i}">
      <label class="ema-lbl"><input type="checkbox" data-f="enabled" ${l.enabled ? 'checked' : ''}><span>EMA ${i + 1} (${Number(l.period)})</span></label>
      <div class="ema-ctrls">
        <input type="color" class="ema-col" data-f="color" value="${color}" title="Màu">
        <input type="range" class="ema-range" data-f="alpha" min="10" max="100" value="${Math.round((l.alpha === undefined ? 1 : l.alpha) * 100)}" title="Độ đậm">
        <select class="ema-sel" data-f="style" title="Kiểu nét">${options(STYLES, l.style || 'solid')}</select>
        <select class="ema-sel" data-f="width" title="Độ dày nét">${options([1, 2, 3, 4].map((w) => [w, w + 'px']), l.width)}</select>
      </div></div>`;
  }

  const timeframes = () =>
    typeof TIMEFRAMES !== 'undefined' && Array.isArray(TIMEFRAMES)
      ? TIMEFRAMES.map((t) => [t.value, t.label || t.value])
      : ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d'].map((v) => [v, v]);

  const checkRow = (attrs, on, label) =>
    `<div class="ema-row"><label class="ema-lbl"><input type="checkbox" ${attrs} ${on ? 'checked' : ''}><span>${label}</span></label></div>`;

  function open(paneId) {
    const instance = window.PaneRegistry && window.PaneRegistry.get(paneId);
    if (!instance || !instance.setEmaSettings) return;
    ensureCss();

    const cfg = instance.getIndicatorConfig();
    let draft = (cfg.emaLines || []).map((l) => ({ ...l }));
    let priceLabel = !!cfg.emaPriceLabel;
    const allTfs = timeframes().map(([v]) => v);
    let tfs = new Set(cfg.emaTfs || allTfs);
    let tab = 'inputs';

    const backdrop = document.createElement('div');
    backdrop.className = 'ema-backdrop';
    backdrop.innerHTML = `
      <div class="ema-modal">
        <div class="ema-head"><span class="ema-title">EMA</span><button type="button" class="ema-x">${iconHTML('close')}</button></div>
        <div class="ema-tabs">
          <button type="button" class="ema-tab" data-t="inputs">Inputs</button>
          <button type="button" class="ema-tab" data-t="style">Style</button>
          <button type="button" class="ema-tab" data-t="vis">Visibility</button>
        </div>
        <div class="ema-body"></div>
        <div class="ema-foot">
          <button type="button" class="ema-btn" data-a="reset">Đặt lại mặc định</button>
          <div class="ema-ctrls">
            <button type="button" class="ema-btn" data-a="cancel">Cancel</button>
            <button type="button" class="ema-btn primary" data-a="ok">Ok</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(backdrop);
    if (typeof SelectFix !== 'undefined') SelectFix.attach(backdrop);

    const body = backdrop.querySelector('.ema-body');

    function draw() {
      backdrop.querySelectorAll('.ema-tab').forEach((t) => t.classList.toggle('active', t.dataset.t === tab));
      if (tab === 'vis') {
        body.innerHTML = timeframes().map(([v, label]) => checkRow(`data-tf="${v}"`, tfs.has(v), label)).join('');
        return;
      }
      body.innerHTML = draft.map(tab === 'inputs' ? inputsRow : styleRow).join('');
      if (!draft.length) body.innerHTML = '<div class="ema-row">Chưa có đường EMA nào.</div>';
      if (tab === 'style') body.insertAdjacentHTML('beforeend', checkRow('data-g="priceLabel"', priceLabel, 'Nhãn giá trên trục phải'));
      if (tab === 'inputs') {
        body.insertAdjacentHTML(
          'beforeend',
          `<button type="button" class="ema-btn ema-add" data-a="add" ${draft.length >= MAX_LINES ? 'disabled' : ''}>+ Thêm đường (${draft.length}/${MAX_LINES})</button>`
        );
      }
    }

    // Ghi ngay vào bản nháp, nên đổi tab không mất giá trị đang nhập
    function onEdit(e) {
      const data = e.target.dataset || {};
      if (data.g === 'priceLabel') { priceLabel = e.target.checked; return; }
      if (data.tf) {
        if (e.target.checked) tfs.add(data.tf);
        else tfs.delete(data.tf);
        return;
      }
      const field = data.f;
      if (!field) return;
      const line = draft[Number(e.target.closest('.ema-row').dataset.i)];
      if (field === 'enabled') line.enabled = e.target.checked;
      else if (field === 'alpha') line.alpha = parseInt(e.target.value, 10) / 100;
      else if (field === 'period') {
        const v = parseInt(e.target.value, 10);
        if (v >= 1 && v <= 1000) line.period = v;
      } else if (field === 'width') line.width = parseInt(e.target.value, 10);
      else line[field] = e.target.value;
    }
    backdrop.addEventListener('input', onEdit);
    backdrop.addEventListener('change', onEdit);

    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
    document.addEventListener('keydown', onKey, true);
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });

    backdrop.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.classList.contains('ema-tab')) { tab = btn.dataset.t; draw(); }
      else if (btn.classList.contains('ema-x') || btn.dataset.a === 'cancel') close();
      else if (btn.classList.contains('ema-del')) {
        draft.splice(Number(btn.closest('.ema-row').dataset.i), 1);
        draw();
      } else if (btn.dataset.a === 'add' && draft.length < MAX_LINES) {
        draft.push({
          id: `ema-${Date.now()}-${draft.length}`,
          period: 50,
          color: PALETTE[draft.length % PALETTE.length],
          width: 1,
          source: 'close',
          enabled: true,
          style: 'solid',
          alpha: 1,
        });
        draw();
      } else if (btn.dataset.a === 'reset') {
        draft = DEFAULTS.map((l) => ({ ...l }));
        priceLabel = false;
        tfs = new Set(allTfs);
        draw();
      } else if (btn.dataset.a === 'ok') {
        const picked = allTfs.filter((v) => tfs.has(v));
        // Chọn hết (hoặc không chọn gì) = hiện ở mọi khung, giống hộp thoại RSI
        instance.setEmaSettings(draft, {
          priceLabel,
          tfs: picked.length && picked.length < allTfs.length ? picked : null,
        });
        if (typeof IndicatorLegend !== 'undefined') IndicatorLegend.render(paneId, instance);
        close();
      }
    });

    draw();
  }

  return { open };
})();