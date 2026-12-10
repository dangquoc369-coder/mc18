/**
 * js/drawing.js
 * Bộ công cụ vẽ kiểu TradingView:
 *  - Vẽ cả vùng tương lai (logicalIndex), kéo sửa từng điểm neo
 *  - Floating toolbar nhỏ khi chọn hình (màu / khoá / cài đặt / nhân bản / xoá)
 *  - Modal cài đặt 3 tab (Style / Coordinates / Visibility), Fib retracement đầy đủ như TradingView
 *  - NHỚ STYLE THEO TỪNG CÔNG CỤ: mỗi khi chỉnh màu / độ dày / nét đứt / độ mờ / cấu hình Fib...
 *    của 1 hình thì style đó được lưu lại và tự áp cho các hình mới cùng loại (dùng chung 4 pane,
 *    lưu cục bộ trong LocalStore khoá 'drawing_tool_styles', nằm trong file sao lưu "Dữ liệu").
 *
 * options:
 *   onAlertRequested(price), onToolChanged()
 *   timeframes: ['1m','5m','15m','1h','4h','1d']   (tuỳ chọn, để bật tab Visibility theo khung)
 *   getTimeframe(): trả về khung hiện tại           (tuỳ chọn)
 *
 * API tĩnh (DrawingModule):
 *   create(...), getToolStyle(type), resetToolStyles(type?)
 * Sự kiện: window 'drawing:styleChanged' khi kho style thay đổi.
 */

const DrawingModule = (function () {
  const TOUCH_CROSSHAIR_OFFSET = 40;
  const EXTEND_FACTOR = 60;
  const SAVE_DEBOUNCE_MS = 500;
  const HANDLE_RADIUS = 5;
  const instances = new Set();
  let lastActiveCanvas = null;

  const SINGLE_ANCHOR_TOOLS = ['hline', 'vline', 'hray'];
  const TWO_ANCHOR_TOOLS = ['trendline', 'ray', 'extendedline', 'rectangle', 'circle', 'arrow', 'fib', 'long', 'short', 'measure'];
  const THREE_ANCHOR_TOOLS = ['triangle', 'channel', 'fibextension'];
  const DASHED_STYLE_TOOLS = ['hline', 'vline', 'hray', 'trendline', 'ray', 'extendedline', 'rectangle', 'circle', 'triangle', 'arrow', 'channel', 'path'];
  // Hình có vùng tô nền bên trong: có thể tắt nền, khi tắt chỉ còn đường bao quanh
  const FILL_TOOLS = ['rectangle', 'circle', 'triangle', 'channel', 'long', 'short'];
  // (Không công cụ nào còn bị phát sáng / đậm lên khi chạm hoặc rê chuột - chỉ hiện điểm tròn di chuyển)
  const NO_GLOW_TOOLS = ['trendline', 'ray', 'extendedline', 'arrow', 'hline', 'vline', 'hray', 'channel'];

  const TOOL_DISPLAY_NAMES = {
    hline: 'Đường ngang', vline: 'Đường dọc', hray: 'Tia ngang',
    trendline: 'Đường xu hướng', ray: 'Tia (Ray)', extendedline: 'Đường mở rộng',
    rectangle: 'Hình chữ nhật', circle: 'Hình tròn / Ellipse', triangle: 'Tam giác',
    channel: 'Kênh giá song song', fib: 'Fib retracement', fibextension: 'Fib extension',
    long: 'Lệnh Long', short: 'Lệnh Short', arrow: 'Mũi tên', text: 'Ghi chú',
    path: 'Đường Path', measure: 'Thước đo',
  };

  // Danh sách mức Fib giống TradingView (xếp 2 cột, đọc từ trái sang phải)
  const DEFAULT_FIB_LEVELS = [
    { level: 0, color: '#787b86', enabled: true },
    { level: 0.236, color: '#f23645', enabled: true },
    { level: 0.382, color: '#ff9800', enabled: true },
    { level: 0.5, color: '#4caf50', enabled: true },
    { level: 0.618, color: '#089981', enabled: true },
    { level: 0.786, color: '#00bcd4', enabled: true },
    { level: 1, color: '#787b86', enabled: true },
    { level: 1.618, color: '#2962ff', enabled: true },
    { level: 2.618, color: '#f23645', enabled: false },
    { level: 3.618, color: '#9c27b0', enabled: false },
    { level: 4.236, color: '#e91e63', enabled: false },
    { level: 1.272, color: '#81c784', enabled: false },
    { level: 1.414, color: '#f23645', enabled: false },
    { level: 2.272, color: '#81c784', enabled: false },
    { level: 2.414, color: '#2962ff', enabled: false },
    { level: 2, color: '#00bcd4', enabled: false },
    { level: 3, color: '#ff9800', enabled: false },
    { level: 3.272, color: '#4caf50', enabled: false },
    { level: 3.414, color: '#9c27b0', enabled: false },
    { level: 4, color: '#f23645', enabled: false },
    { level: 4.272, color: '#e91e63', enabled: false },
    { level: 4.414, color: '#ff9800', enabled: false },
    { level: 4.618, color: '#089981', enabled: false },
    { level: 4.764, color: '#2962ff', enabled: false },
  ];

  const FIB_DEFAULTS = {
    showTrendline: true,
    trendColor: '#787b86',
    trendStyle: 'dashed',
    levelsWidth: 1,
    levelsStyle: 'solid',
    extend: 'none',            // none | left | right | both
    bg: true,
    bgOpacity: 0.15,
    reverse: false,
    showPrices: true,
    showLevels: true,
    levelsMode: 'values',      // values | percents
    labelH: 'left',            // left | right
    labelV: 'top',             // top | middle | bottom
    showText: false,
    text: '',
    textH: 'center',
    textV: 'middle',
    fontSize: 10,
    levels: DEFAULT_FIB_LEVELS,
  };
  const FIBEXT_ENABLED = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618];
const FIBEXT_ALL = [...FIBEXT_ENABLED, 1.414, 2, 2.272, 2.414, 3, 3.272, 3.414, 3.618, 4, 4.236, 4.272, 4.414, 4.618, 4.764];
const DEFAULT_FIBEXT_LEVELS = FIBEXT_ALL.map((l) => {
  const f = DEFAULT_FIB_LEVELS.find((z) => z.level === l);
  return { level: l, color: f ? f.color : '#787b86', enabled: FIBEXT_ENABLED.includes(l) };
});
const FIBEXT_DEFAULTS = { ...FIB_DEFAULTS, levels: DEFAULT_FIBEXT_LEVELS };
const isFibType = (t) => t === 'fib' || t === 'fibextension';
  const LINE_STYLES = [['solid', 'Nét liền'], ['dashed', 'Nét đứt'], ['dotted', 'Chấm']];

  const ICON = {
    lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    unlock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>',
    gear: (typeof Icons !== 'undefined' && Icons.settings || '').replace(/<svg [^>]*>/, '<svg viewBox="0 0 24 24">'),
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>',
    grip: '<svg viewBox="0 0 24 24" class="grip"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg>',
    dashed: '<svg viewBox="0 0 24 24"><path d="M3 12h4M10 12h4M17 12h4"/></svg>',
    solid: '<svg viewBox="0 0 24 24"><path d="M3 12h18"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
    fill: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 19l8-14M4 14l9-9M12 19l8-8"/></svg>',
    textT: '<svg viewBox="0 0 24 24"><path d="M5 6V4h14v2M12 4v16M9 20h6"/></svg>',
    undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
    arrowEnd: '<svg viewBox="0 0 24 24"><path d="M4 18L20 6M13 6h7v7"/></svg>',
  };


const DTV_CSS = `
.dtv-tb{position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:100;display:flex;align-items:center;gap:2px;padding:4px 6px;background:#1e222d;border:1px solid rgba(255,255,255,.14);border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,.5);color:#d1d4dc;user-select:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.dtv-tb-grip{width:18px;height:28px;display:flex;align-items:center;justify-content:center;cursor:grab;color:#6a6d78}
.dtv-tb-grip:active{cursor:grabbing}
.dtv-tb-grip svg{width:14px;height:14px;fill:currentColor;stroke:none}
.dtv-tb-sep{width:1px;height:20px;background:rgba(255,255,255,.14);margin:0 4px}
.dtv-tb-btn{background:transparent;border:none;color:#b2b5be;width:30px;height:30px;border-radius:5px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.dtv-tb-btn svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dtv-tb-btn:hover{background:rgba(255,255,255,.1);color:#fff}
.dtv-tb-btn.active{color:#2962ff;background:rgba(41,98,255,.16)}
.dtv-tb-color{position:relative;width:30px;height:30px;display:flex;align-items:center;justify-content:center;border-radius:5px;cursor:pointer}
.dtv-tb-color:hover{background:rgba(255,255,255,.1)}
.dtv-tb-color input{width:18px;height:18px;padding:0;border:2px solid #fff;border-radius:50%;background:transparent;cursor:pointer}
.dtv-tb-select{background:transparent;border:none;color:#d1d4dc;font-size:12px;padding:5px 2px;border-radius:5px;cursor:pointer;outline:none}
.dtv-tb-select:hover{background:rgba(255,255,255,.1)}
.dtv-tb-select option{background:#1e222d;color:#d1d4dc}

.dtv-modal-backdrop{position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,.65);z-index:99999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px)}
.dtv-modal{width:480px;max-width:94vw;background:#1e222d;border:1px solid rgba(255,255,255,.12);border-radius:12px;box-shadow:0 16px 48px rgba(0,0,0,.7);display:flex;flex-direction:column;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#f0f3f8}
.dtv-modal-header{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid rgba(255,255,255,.08)}
.dtv-modal-title{font-size:16px;font-weight:600;color:#fff}
.dtv-modal-close{background:transparent;border:none;color:#9aa3b8;cursor:pointer;font-size:22px;width:28px;height:28px;border-radius:4px}
.dtv-modal-close:hover{background:rgba(255,255,255,.1);color:#fff}
.dtv-modal-tabs{display:flex;gap:24px;padding:0 20px;border-bottom:1px solid rgba(255,255,255,.08)}
.dtv-modal-tab{background:transparent;border:none;color:#9aa3b8;padding:12px 0;font-size:14px;font-weight:500;cursor:pointer;position:relative}
.dtv-modal-tab.active{color:#fff}
.dtv-modal-tab.active::after{content:'';position:absolute;bottom:-1px;left:0;width:100%;height:2px;background:#2962ff}
.dtv-modal-body{padding:20px;max-height:62vh;overflow-y:auto}
.dtv-modal .tab-pane{display:flex;flex-direction:column;gap:14px}
.dtv-modal-row{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}
.dtv-modal-sep{height:1px;background:rgba(255,255,255,.08)}
.dtv-modal-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px}
.dtv-ctrls{display:flex;align-items:center;gap:8px}
.dtv-check{display:flex;align-items:center;gap:8px;cursor:pointer}
.dtv-check input[type=checkbox],.dtv-fib-item input[type=checkbox]{width:16px;height:16px;cursor:pointer;accent-color:#2962ff}
.dtv-mini{display:flex;align-items:center;gap:6px;font-size:12px;color:#9aa3b8}
.dtv-select,.dtv-input{background:#12151c;border:1px solid rgba(255,255,255,.18);border-radius:6px;color:#fff;padding:5px 8px;font-size:12px;outline:none}
.dtv-select:focus,.dtv-input:focus{border-color:#2962ff}
.dtv-input[type=number]{width:96px;font-family:monospace}
.dtv-color{width:32px;height:26px;padding:0;border:none;background:transparent;cursor:pointer;border-radius:4px}
.dtv-range{width:150px;accent-color:#2962ff;cursor:pointer}
textarea.dtv-input{width:100%;min-height:56px;resize:vertical;font-family:inherit;line-height:1.4}
.dtv-fib-item{display:flex;align-items:center;gap:8px}
.dtv-fib-item input[type=number]{width:70px;background:#12151c;border:1px solid rgba(255,255,255,.15);border-radius:4px;color:#fff;padding:4px 6px;font-size:12px;font-family:monospace}
.dtv-fib-item input[type=color]{width:26px;height:26px;padding:0;border:none;background:transparent;cursor:pointer;border-radius:3px}
.dtv-modal-footer{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-top:1px solid rgba(255,255,255,.08);background:#161a25}
.dtv-modal-btn-group{display:flex;gap:10px}
.dtv-modal-btn{padding:8px 18px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;border:none}
.dtv-modal-btn.cancel{background:transparent;color:#9aa3b8;border:1px solid rgba(255,255,255,.2)}
.dtv-modal-btn.cancel:hover{background:rgba(255,255,255,.08);color:#fff}
.dtv-modal-btn.primary{background:#2962ff;color:#fff}
.dtv-modal-btn.primary:hover{background:#1e4bd8}
.dtv-undo-toast{position:absolute;left:50%;bottom:36px;transform:translateX(-50%);z-index:101;display:flex;gap:6px;animation:dtv-toast-in .15s ease-out}
.dtv-undo-toast button{display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:18px;border:1px solid rgba(255,255,255,.18);background:#1e222d;color:#fff;font-size:12px;font-weight:600;font-family:inherit;box-shadow:0 4px 16px rgba(0,0,0,.5);cursor:pointer;touch-action:manipulation}
.dtv-undo-toast button svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
@keyframes dtv-toast-in{from{opacity:0;transform:translateX(-50%) translateY(6px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}
.dtv-tb-btn.dtv-gear svg{width:15px;height:15px;stroke-width:1.8}
.dtv-input[type=datetime-local]{width:182px;font-family:monospace}
.dtv-modal .dtv-ctrls{flex-wrap:wrap;justify-content:flex-end}
.dtv-te{position:absolute;z-index:9999;display:flex}
.dtv-te textarea{box-sizing:content-box;min-width:120px;max-width:70vw;max-height:220px;resize:none;overflow:hidden;padding:6px 8px;font:13px/1.35 Inter,-apple-system,sans-serif;background:var(--bg-elevated,#1e222d);color:var(--text-primary,#fff);border:1px solid var(--accent-blue,#2962ff);border-radius:6px;outline:none;box-shadow:0 4px 16px rgba(0,0,0,.35)}
`;

function ensureStyles() {
  if (document.getElementById('dtv-styles')) return;
  const st = document.createElement('style');
  st.id = 'dtv-styles';
  st.textContent = DTV_CSS;
  document.head.appendChild(st);
}

  const hasLocalStore = () => typeof LocalStore !== 'undefined';
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const fibBaseFor = (type) => clone(type === 'fibextension' ? FIBEXT_DEFAULTS : FIB_DEFAULTS);
  const hex6 = (c, fb) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : fb || '#f2a339');
  const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const dashFor = (style) => (style === 'dashed' ? [6, 4] : style === 'dotted' ? [2, 3] : []);

  function selectHTML(id, options, cur) {
    return `<select id="${id}" class="dtv-select">${options
      .map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${l}</option>`)
      .join('')}</select>`;
  }

  // ===================== KHO STYLE NHỚ THEO CÔNG CỤ (DÙNG CHUNG CẢ 4 PANE) =====================
  // Dạng: { trendline: {color,width,dashed,opacity}, fib: {...cấu hình Fib...}, long: {..., rr}, ... }
  const TOOL_STYLES_KEY = 'drawing_tool_styles';
  const STYLE_KEYS = ['color', 'width', 'dashed', 'opacity', 'rr', 'lockRR', 'fill', 'textColor', 'fontSize', 'textH', 'textV', 'bold', 'italic', 'arrowEnd', 'bgOn', 'bgColor'];
  // Chữ ghi chú của Fib là riêng từng hình nên không nhớ
  const FIB_KEYS = Object.keys(FIB_DEFAULTS).filter((k) => k !== 'text');
  let toolStyles = null;

  function getToolStyles() {
    if (!toolStyles) {
      const saved = hasLocalStore() ? LocalStore.read(TOOL_STYLES_KEY, null) : null;
      toolStyles = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
      // Chuyển template Fib kiểu cũ (nếu có)
      if (!toolStyles.fib && hasLocalStore()) {
        const old = LocalStore.read('drawing_fib_template', null);
        if (old && typeof old === 'object' && Object.keys(old).length) {
          delete old.text;
          toolStyles.fib = old;
        }
      }
    }
    return toolStyles;
  }

  function notifyStyleChanged() {
    try {
      window.dispatchEvent(new CustomEvent('drawing:styleChanged'));
    } catch (e) { /* bỏ qua */ }
  }

  function saveToolStyles() {
    if (hasLocalStore()) LocalStore.write(TOOL_STYLES_KEY, getToolStyles());
    notifyStyleChanged();
  }

  /** Bản sao style đã nhớ của 1 công cụ ({} nếu chưa có). */
  function styleOf(type) {
    return clone(getToolStyles()[type] || {});
  }

  /** Ghi nhớ style hiện tại của hình d làm mặc định cho công cụ cùng loại. */
  function rememberStyle(d) {
    if (!d || !d.type) return;
    const s = {};
    (isFibType(d.type) ? FIB_KEYS : STYLE_KEYS).forEach((k) => {
      if (d[k] !== undefined) s[k] = clone(d[k]);
    });
    getToolStyles()[d.type] = s;
    saveToolStyles();
  }

  // Bản gốc để create() bọc lại: mỗi lần "nhớ style" cũng chốt 1 bước hoàn tác
  const rememberStyleBase = rememberStyle;

  function setToolStyle(type, obj) {
    getToolStyles()[type] = obj;
    saveToolStyles();
  }

  /** Xoá style đã nhớ: của 1 công cụ (có type) hoặc của tất cả (không truyền). */
  function resetToolStyles(type) {
    if (type) delete getToolStyles()[type];
    else toolStyles = {};
    saveToolStyles();
  }
  
    // ===================== NAM CHÂM (MAGNET) - DÙNG CHUNG 4 PANE =====================
  const MAGNET_KEY = 'drawing_magnet_mode';       // 'off' | 'weak' | 'strong'
  const MAGNET_WEAK_PX = 36;                      // yếu: chỉ hít khi cách O/H/L/C <= 36px
  let magnetMode = null;

  function getMagnetMode() {
    if (magnetMode === null) {
      const saved = hasLocalStore() ? LocalStore.read(MAGNET_KEY, 'off') : 'off';
      magnetMode = ['off', 'weak', 'strong'].includes(saved) ? saved : 'off';
    }
    return magnetMode;
  }

  function setMagnetMode(mode) {
    if (!['off', 'weak', 'strong'].includes(mode)) return;
    magnetMode = mode;
    if (hasLocalStore()) LocalStore.write(MAGNET_KEY, mode);
    try {
      window.dispatchEvent(new CustomEvent('drawing:magnetChanged', { detail: { mode } }));
    } catch (e) { /* bỏ qua */ }
  }

  function create(paneId, chart, candleSeries, container, options = {}) {
    const { onAlertRequested, onToolChanged, timeframes, getTimeframe, getCandles } = options;
    ensureStyles();

    // ===== Làm nét: snap toạ độ về pixel thật như TradingView =====
let curDpr = window.devicePixelRatio || 1;
let snapOn = false;
let snapW = 1;
const crispW = (w) => Math.max(1, Math.round((w || 1) * curDpr)) / curDpr;

// Nét lẻ pixel thật -> đặt vào giữa pixel; chẵn -> đặt trên ranh giới pixel
function snapAt(v, wCss, k = curDpr) {
  const odd = Math.max(1, Math.round((wCss || 1) * k)) % 2 === 1;
  return odd ? (Math.floor(v * k) + 0.5) / k : Math.round(v * k) / k;
}
// Tỉ lệ THẬT theo chiều dọc (có thể lệch nhẹ so với chiều ngang khi màn hình 125%, zoom...)
let curDprY = curDpr;
function snap(v, k) {
  if (!snapOn || v === null || v === undefined) return v;
  return snapAt(v, snapW, k);
}

// Chữ: làm tròn về pixel thật (không cộng 0.5) để không bị nhoè
const px = (v) => Math.round(v * curDpr) / curDpr;
function fillTextC(t, x, y) { ctx.fillText(t, px(x), px(y)); }
function strokeTextC(t, x, y) { ctx.strokeText(t, px(x), px(y)); }

    // ===================== VẼ TRÊN NHIỀU PANE (nến / RSI / MACD) =====================
    // Mỗi hình thuộc về đúng 1 pane (d.pane; không có = pane nến). Mọi phép đổi giá <-> toạ độ Y
    // đều tính theo "pane đang xét" (pane), Y là toạ độ BÊN TRONG pane đó.
    let pane = { key: 'main', series: candleSeries, top: 0, height: 0 };
    let anchorKey = 'main';                 // pane của hình đang vẽ dở
    const panePrims = new Map();            // series của pane phụ -> hàm requestUpdate

    const keyOfDrawing = (d) => d.pane || 'main';
    const onPane = (d) => d.type === 'vline' || keyOfDrawing(d) === pane.key; // đường dọc xuyên mọi pane
    const clampY = (y) => Math.max(0, Math.min(pane.height, y));

    // Nhận diện pane phụ (khớp chart.js): series nhóm RSI có autoscaleInfoProvider, nhóm MACD thì không.
    // Nhờ vậy hình không "chạy" sang pane khác khi bật/tắt chỉ báo.
    function subPaneKind(list) {
      return list.some((x) => typeof x.options().autoscaleInfoProvider === 'function') ? 'rsi' : 'macd';
    }

    function listPanes() {
      let apis = [];
      try { apis = chart.panes(); } catch (e) { /* bản thư viện cũ */ }
      const used = {};
      const out = [];
      apis.forEach((api) => {
        const list = api.getSeries();
        if (!list.length) return;
        const isMain = list.includes(candleSeries);
        let key = isMain ? 'main' : subPaneKind(list);
        used[key] = (used[key] || 0) + 1;
        if (used[key] > 1) key += '#' + used[key];
        out.push({ key, series: isMain ? candleSeries : list[0], api });
      });
      return out;
    }

    // Vị trí pane so với canvas vẽ
    function measurePane(p) {
      const el = p.api.getHTMLElement();
      const top = el ? el.getBoundingClientRect().top - canvas.getBoundingClientRect().top : 0;
      return { key: p.key, series: p.series, top, height: p.api.getHeight() };
    }

    function getPane(key) {
      const p = listPanes().find((q) => q.key === key);
      return p ? measurePane(p) : null;
    }

    const paneUnder = (y) => listPanes().map(measurePane).find((p) => y >= p.top && y <= p.top + p.height) || null;

    // Đang vẽ/kéo dở thì khoá vào pane của hình đó
    function gestureKey() {
      if ((isDraggingShape || isDraggingHandle) && draggedDrawingIndex !== null) {
        const d = drawings[draggedDrawingIndex];
        return d && d.type !== 'vline' ? keyOfDrawing(d) : null;
      }
      if (pendingThirdPoint) return keyOfDrawing(pendingThirdPoint);
      if (dragStart || touchAnchors.length || pathPts.length) return anchorKey;
      return null;
    }

    // Chọn pane làm việc theo vị trí con trỏ (y tính trên canvas)
    function usePaneAt(y) {
      const locked = gestureKey();
      let next = locked ? getPane(locked) : paneUnder(y);
      if (!next) {
        const all = listPanes().map(measurePane);
        const dist = (p) => Math.max(p.top - y, y - p.top - p.height, 0);
        next = all.sort((a, b) => dist(a) - dist(b))[0];
      }
      if (next) pane = next;
    }

    function withPane(key, fn) {
      const next = getPane(key);
      if (!next) return undefined;            // pane đang tắt -> bỏ qua
      const prev = pane;
      pane = next;
      try { return fn(); } finally { pane = prev; }
    }

    function formatPrice(v) {
      if (pane.key === 'main') return formatMainPrice(v);
      try { return pane.series.priceFormatter().format(v); } catch (e) { return Number(v).toFixed(2); }
    }

    let currentTool = 'cursor';
    // ===== Chống crosshair của chart bị kẹt sau khi vẽ bằng cảm ứng =====
    let wasTouch = false;
let suppressChartMouseUntil = 0;
const killChartCrosshair = () => { try { chart.clearCrosshairPosition(); } catch (e) { /* bỏ qua */ } };

function afterTouchDraw() {
  suppressChartMouseUntil = Date.now() + 700;      // nuốt sự kiện chuột giả trong 0,7s
  killChartCrosshair();
  requestAnimationFrame(killChartCrosshair);
  [60, 200, 450, 800].forEach((ms) => setTimeout(killChartCrosshair, ms));
}

['mousemove', 'mousedown', 'mouseup', 'mouseover', 'click'].forEach((ev) =>
  container.addEventListener(ev, (e) => {
    if (Date.now() >= suppressChartMouseUntil) return;
    if (e.target === canvas || (e.target.closest && e.target.closest('.dtv-tb, .dtv-undo-toast'))) return;
    e.stopPropagation();   // pha capture ở container -> chart không nhận được
  }, true)
);
    let drawings = [];

    let defaultStyle = (hasLocalStore() && LocalStore.read('drawing_default_style', null)) || { color: null, width: 1 };

    let allDrawingsHidden = false;
    let dragStart = null;
    let previewDrawing = null;
    let hoverPoint = null;
    let touchRawPoint = null;
    let pendingTouchPlacement = null;
    let pendingThirdPoint = null;

    let pathPts = [];          // các điểm Path đang vẽ dở
    let measureShape = null;   // thước đo (không lưu vào drawings)
    let pathBarEl = null;
 
    function fmtDuration(sec) {
      sec = Math.abs(Math.round(sec));
      const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
      const parts = [];
      if (d) parts.push(d + 'd');
      if (h) parts.push(h + 'h');
      if (m || !parts.length) parts.push(m + 'm');
      return parts.join(' ');
    }
 
    // Lấy điểm neo theo khoá: 'self' | 'p1' | 'pts.3' ...
    function anchorTarget(d, key) {
      if (key === 'self') return d;
      if (key.startsWith('pts.')) return d.pts && d.pts[+key.slice(4)];
      return d[key];
    }
 
    // Path: màu mặc định xanh lá, có mũi tên ở cuối (style đã nhớ sẽ ghi đè)
    function makePath(pts) {
      return newDrawing('path', { pts }, { dashed: false, arrowEnd: true, color: '#4caf50' });
    }
 
    function updatePathBar() {
      const need = currentTool === 'path' && pathPts.length >= 2;
      if (!need) {
        if (pathBarEl) { pathBarEl.remove(); pathBarEl = null; }
        return;
      }
      if (pathBarEl) return;
      pathBarEl = document.createElement('div');
      pathBarEl.className = 'dtv-undo-toast';
      ['pointerdown', 'mousedown', 'click', 'touchstart', 'touchmove'].forEach((ev) =>
        pathBarEl.addEventListener(ev, (e) => e.stopPropagation()));
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `${ICON.check}<span>Hoàn tất</span>`;
      b.addEventListener('click', (e) => { e.stopPropagation(); finishPath(); });
      pathBarEl.appendChild(b);
      container.appendChild(pathBarEl);
    }
 
    function finishPath() {
      if (pathPts.length >= 2) {
        withPane(anchorKey, () => drawings.push(makePath(pathPts.slice())));
      }
      pathPts = [];
      previewDrawing = null;
      updatePathBar();
      redraw();
      returnToCursorAfterDraw();
    }
 
    function addPathPoint(pt) {
      if (!pt || pt.price === null || pt.price === undefined || Number.isNaN(pt.price)) return;
      const last = pathPts[pathPts.length - 1];
      if (last) {
        const ax = pointToX(pt), ay = priceToY(pt.price), bx = pointToX(last), by = priceToY(last.price);
        // Bấm/chạm lại đúng điểm cuối (double-click) = kết thúc
        if ([ax, ay, bx, by].every((v) => v !== null && v !== undefined) && Math.hypot(ax - bx, ay - by) < 8) {
          finishPath();
          return;
        }
      }
      if (!pathPts.length) anchorKey = pane.key;
      pathPts.push({ time: pt.time, price: pt.price });
      updatePathBar();
      redraw();
    }
 
    window.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (document.querySelector('.dtv-modal-backdrop')) return;
      // Delete/Backspace: xoá hình đang chọn (chỉ ở pane thao tác gần nhất)
      if ((e.key === 'Delete' || e.key === 'Backspace') && lastActiveCanvas === canvas && currentTool === 'cursor') {
        const d = drawings[selectedDrawingIndex];
        if (d && !d.locked && !isDraggingShape && !isDraggingHandle) {
          e.preventDefault();
          drawings.splice(selectedDrawingIndex, 1);
          selectedDrawingIndex = null;
          hoveredDrawingIndex = null;
          hideToolbar();
          redraw();
          commitHistory();
        }
        return;
      }
      if (e.key === 'Escape' && currentTool !== 'cursor' && currentTool !== 'path') {
        setTool('cursor');
        if (typeof onToolChanged === 'function') onToolChanged();
        return;
      }
      if (currentTool === 'path' && pathPts.length) {
        if (e.key === 'Enter') { e.preventDefault(); finishPath(); }
        else if (e.key === 'Escape') {
          if (pathPts.length >= 2) finishPath();
          else { setTool('cursor'); if (typeof onToolChanged === 'function') onToolChanged(); }
        }
      } else if (e.key === 'Escape' && measureShape) {
        measureShape = null;
        redraw();
      }
    });

    let isDraggingShape = false;
    let isDraggingHandle = false;
    let draggedHandleName = null;
    let draggedDrawingIndex = null;
    let draggedDrawingOriginal = null;
    let dragStartPixel = null;
    let awaitingSecondClick = false; // chế độ vẽ 2 lần bấm
    let downPixel = null;
    let dragPointer = null;   // vị trí chuột/ngón tay trên canvas khi kéo hình

    let hoveredDrawingIndex = null;
    let selectedDrawingIndex = null;
    let toolbarEl = null;
    let toolStartCount = 0;

    let currentSymbol = null;
    let saveTimer = null;
    let lastSavedStr = '[]';

    // ===================== HOÀN TÁC / LÀM LẠI =====================
    const UNDO_LIMIT = 100;
    let undoStack = [];      // các bản chụp cũ (cũ nhất ở đầu)
    let redoStack = [];
    let lastCommitted = '[]'; // bản chụp của trạng thái hiện tại
    let toastEl = null;
    let toastTimer = null;

    const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const stripTs = (d) => { const { updatedAt, ...r } = d; return JSON.stringify(r); };

// Gắn id + updatedAt cho hình mới/đã sửa, ghi "bia mộ" cho hình đã xoá
function stampChanges(prevStr) {
  let prev = [];
  try { prev = JSON.parse(prevStr) || []; } catch (e) { /* bỏ qua */ }
  const prevMap = new Map(prev.filter((d) => d && d.id).map((d) => [d.id, stripTs(d)]));
  const now = Date.now();
  const seen = new Set();
  drawings.forEach((d) => {
    if (!d.id) d.id = uid();
    seen.add(d.id);
    if (prevMap.get(d.id) !== stripTs(d)) d.updatedAt = now;
  });
  if (!currentSymbol || !hasLocalStore()) return;
  const key = 'drawings_del:' + currentSymbol;
  const del = LocalStore.read(key, {}) || {};
  let changed = false;
  prevMap.forEach((_, id) => { if (!seen.has(id)) { del[id] = now; changed = true; } });
  seen.forEach((id) => { if (del[id]) { delete del[id]; changed = true; } }); // hoàn tác việc xoá
  if (changed) LocalStore.write(key, del);
}
 
    function notifyPeers() {
      instances.forEach((i) => { if (i !== self && i.getSymbol() === currentSymbol) i.pull(); });
    }

    // Ô khác cùng mã vừa sửa -> lấy bản mới, bỏ lịch sử hoàn tác cũ (tránh hoàn tác đè mất hình)
    function pullFromStore() {
      if (!currentSymbol || !hasLocalStore() || isDraggingShape || isDraggingHandle) return;
      const saved = LocalStore.read(drawingsKey(currentSymbol), []);
      if (!Array.isArray(saved)) return;
      const str = JSON.stringify(saved);
      if (str === JSON.stringify(drawings)) return;
      const selectedId = drawings[selectedDrawingIndex] && drawings[selectedDrawingIndex].id;
      drawings = saved;
      lastSavedStr = lastCommitted = str;
      undoStack = [];
      redoStack = [];
      hideUndoToast();
      hoveredDrawingIndex = null;
      const i = selectedId ? drawings.findIndex((d) => d.id === selectedId) : -1;
      selectedDrawingIndex = i >= 0 ? i : null;
      hideToolbar();
      redraw();
    }

    /** Chốt trạng thái hiện tại thành 1 bước (không làm gì nếu chưa có thay đổi). */
    function commitHistory() {
      stampChanges(lastCommitted);          // <-- THÊM
      const cur = JSON.stringify(drawings);
      if (cur === lastCommitted) return false;
      undoStack.push(lastCommitted);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
      redoStack = [];
      lastCommitted = cur;
      flushSave();          // ghi ngay để các ô cùng mã đọc được
      notifyPeers();
      showUndoToast();
      window.dispatchEvent(new CustomEvent('drawing:changed'));   // <-- THÊM
      return true;
    }
 
    function applyHistoryState(str) {
  const before = lastCommitted;
  drawings = JSON.parse(str);
  stampChanges(before);                 // hoàn tác/làm lại cũng tính là thay đổi mới
  lastCommitted = JSON.stringify(drawings);
  resetInteractionState();
  toolStartCount = drawings.length;
  flushSave();
  notifyPeers();
  redraw();
}
 
    function undo() {
      if (isDraggingShape || isDraggingHandle) return false;
      // Đang dở tay 1 hình: chỉ huỷ bước đang dở
      if (dragStart || pendingThirdPoint || touchAnchors.length || pathPts.length) {
        setTool(currentTool);
        return true;
      }
      commitHistory(); // lưới an toàn: chốt thay đổi chưa kịp ghi (nếu có)
      if (!undoStack.length) return false;
      redoStack.push(lastCommitted);
      applyHistoryState(undoStack.pop());
      showUndoToast();
      return true;
    }
 
    function redo() {
      if (isDraggingShape || isDraggingHandle || dragStart || pendingThirdPoint) return false;
      if (!redoStack.length) return false;
      undoStack.push(lastCommitted);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
      applyHistoryState(redoStack.pop());
      showUndoToast();
      return true;
    }
 
    function getHistoryInfo() {
      return { undo: undoStack.length, redo: redoStack.length };
    }
 
    function hideUndoToast() {
      clearTimeout(toastTimer);
      toastTimer = null;
      if (toastEl) {
        toastEl.remove();
        toastEl = null;
      }
    }
 
    /** Thanh nhỏ tự biến mất sau 4s - CHỈ trên máy cảm ứng, không chiếm chỗ cố định. */
    function showUndoToast() {
      hideUndoToast();
      if (!isCoarsePointer()) return;
      if (!undoStack.length && !redoStack.length) return;
 
      toastEl = document.createElement('div');
      toastEl.className = 'dtv-undo-toast';
      ['pointerdown', 'mousedown', 'click', 'touchstart', 'touchmove'].forEach((ev) =>
        toastEl.addEventListener(ev, (e) => e.stopPropagation())
      );
      const mk = (icon, label, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `${icon}<span>${label}</span>`;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          fn();
        });
        toastEl.appendChild(b);
      };
      if (undoStack.length) mk(ICON.undo, 'Hoàn tác', undo);
      if (redoStack.length) mk(ICON.redo, 'Làm lại', redo);
      container.appendChild(toastEl);
      toastTimer = setTimeout(hideUndoToast, 3000);
    }
 
    // Bọc rememberStyle: đổi màu / độ dày / nét / nền / Ok trong hộp cài đặt
    // đều tự chốt 1 bước hoàn tác (không phải sửa từng chỗ gọi)
    const rememberStyle = (d) => {
      rememberStyleBase(d);
      commitHistory();
    };

    /** Tạo hình mới: mặc định chung -> mặc định riêng của loại -> style đã nhớ của công cụ. */
    function newDrawing(type, geom, base = {}) {
      return {
        type,
        ...geom,
        color: defaultStyle.color,
        width: defaultStyle.width,
        ...(type === 'fibextension' ? clone(FIBEXT_DEFAULTS) : {}),   // <-- THÊM
        ...base,
        ...styleOf(type),
        ...(pane.key !== 'main' ? { pane: pane.key } : {}),
      };
    }

    const computed = window.getComputedStyle(container);
    if (computed.position === 'static') container.style.position = 'relative';

    const canvas = document.createElement('canvas');
    canvas.className = 'draw-canvas';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);
    const canvasCtx = canvas.getContext('2d');
    let ctx = canvasCtx;              // ctx tạm thời trỏ sang context của chart khi primitive vẽ
    let inPrimitive = false;
    let primSize = { width: 0, height: 0 };
    let primitiveUpdate = null;

        // Vùng vẽ thật = chart TRỪ thanh giá (phải) và thanh thời gian (dưới)
    let lastPlotW = 0;
    let lastPlotH = 0;

    function plotSize() {
      const rect = container.getBoundingClientRect();
      let w = rect.width;
      let h = rect.height;
      try {
        const ts = chart.timeScale();
        const tw = ts.width();
        if (tw > 0 && tw < w) w = tw;
        const th = typeof ts.height === 'function' ? ts.height() : 0;
        if (th > 0 && th < h) h = h - th;
      } catch (e) { /* chart chưa sẵn sàng */ }
      return { width: w, height: h };
    }

    function resizeCanvas() {
      const { width, height } = plotSize();
      const dpr = window.devicePixelRatio || 1;
      curDpr = curDprY = dpr;
      lastPlotW = width;
      lastPlotH = height;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = canvas.width / dpr + 'px';
      canvas.style.height = canvas.height / dpr + 'px';
      canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      redraw();
    }

    // Thanh giá đổi độ rộng (số chữ số đổi) -> canvas co theo
    function syncCanvasSize() {
      const p = plotSize();
      if (Math.abs(p.width - lastPlotW) > 0.5 || Math.abs(p.height - lastPlotH) > 0.5) resizeCanvas();
    }

    function isInPlot(e) {
      syncCanvasSize();
      const r = canvas.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    }

    function candleList() {
  const c = typeof getCandles === 'function' ? getCandles() : null;
  return Array.isArray(c) ? c : [];
}

// Độ rộng 1 nến = chênh lệch nhỏ nhất giữa các nến gần đầu/cuối (tránh bị lệch bởi khoảng nghỉ cuối tuần)
function barInterval(c, atEnd) {
  const n = c.length;
  if (n < 2) return 60;
  const from = atEnd ? Math.max(1, n - 10) : 1;
  const to = atEnd ? n - 1 : Math.min(n - 1, 10);
  let m = Infinity;
  for (let i = from; i <= to; i++) {
    const d = c[i].time - c[i - 1].time;
    if (d > 0 && d < m) m = d;
  }
  return Number.isFinite(m) ? m : 60;
}

// Thời gian -> vị trí nến NGUYÊN (nến chứa mốc thời gian đó), giống TradingView
function timeToLogical(t) {
  const c = candleList();
  const n = c.length;
  if (!n || typeof t !== 'number' || Number.isNaN(t)) return null;
  if (t >= c[n - 1].time) {
    return n - 1 + Math.floor((t - c[n - 1].time) / barInterval(c, true) + 1e-6);
  }
  if (t < c[0].time) {
    return Math.floor((t - c[0].time) / barInterval(c, false) + 1e-6);
  }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c[mid].time <= t) lo = mid; else hi = mid;
  }
  return c[hi].time <= t ? hi : lo;
}

// Vị trí nến -> thời gian MỞ của nến đó (vùng tương lai/quá khứ: ngoại suy theo độ rộng nến)
function logicalToTime(l) {
  const c = candleList();
  const n = c.length;
  if (!n || typeof l !== 'number' || Number.isNaN(l)) return null;
  const r = Math.round(l);
  if (r > n - 1) return c[n - 1].time + (r - (n - 1)) * barInterval(c, true);
  if (r < 0) return c[0].time + r * barInterval(c, false);
  return c[r].time;
}

function pointToX(p) {
  if (!p) return null;
  let t = p.time;
  // Hình cũ chỉ có logicalIndex: đổi sang time 1 lần
  if ((t === undefined || t === null) && p.logicalIndex !== undefined && p.logicalIndex !== null) {
    const conv = logicalToTime(p.logicalIndex);
    if (conv === null) return null;
    p.time = conv;
    delete p.logicalIndex;
    t = conv;
  }
  if (t === undefined || t === null) return null;
  const l = timeToLogical(t);
  return l === null ? null : snap(chart.timeScale().logicalToCoordinate(l), curDpr);
}

function xToPointInfo(x) {
  const l = chart.timeScale().coordinateToLogical(x);
  return { time: l === null || l === undefined ? null : logicalToTime(l) };
}

    function priceToY(price) {
  return snap(pane.series.priceToCoordinate(price), curDprY);
}


    function yToPrice(y) {
      return pane.series.coordinateToPrice(y);
    }

    // ===================== LƯU / NẠP HÌNH VẼ =====================
    function drawingsKey(sym) {
      return 'drawings:' + sym;
    }

    function flushSave() {
      clearTimeout(saveTimer);
      saveTimer = null;
      if (!currentSymbol || !hasLocalStore()) return;
      const str = JSON.stringify(drawings);
      if (str === lastSavedStr) return;
      LocalStore.write(drawingsKey(currentSymbol), drawings);
      lastSavedStr = str;
    }

    function scheduleSave() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    }

    function resetInteractionState() {
      pathPts = [];
      measureShape = null;
      updatePathBar();
      selectedDrawingIndex = null;
      hoveredDrawingIndex = null;
      hideToolbar();
      dragStart = null;
      previewDrawing = null;
      pendingThirdPoint = null;
      pendingTouchPlacement = null;
      isDraggingShape = false;
      isDraggingHandle = false;
      draggedDrawingIndex = null;
      draggedDrawingOriginal = null;
      dragStartPixel = null;
    }

    function loadForSymbol(symbol) {
      flushSave();
      const next = symbol || null;
      const symbolChanged = next !== currentSymbol;
      currentSymbol = next;
      resetInteractionState();
            const saved = currentSymbol && hasLocalStore() ? LocalStore.read(drawingsKey(currentSymbol), []) : [];
      drawings = Array.isArray(saved) ? saved : [];
      const before = JSON.stringify(drawings);
      if (typeof DrawSync !== 'undefined' && DrawSync.fixLegacyIds) {
        DrawSync.fixLegacyIds(drawings);              // id xác định, giống nhau trên mọi máy
      } else {
        drawings.forEach((d) => { if (d && !d.id) { d.id = uid(); d.updatedAt = 1; } });
      }
      lastSavedStr = before;                          // để id mới được ghi xuống ngay
      flushSave();
      lastSavedStr = JSON.stringify(drawings);
      // Lịch sử hoàn tác thuộc về từng symbol: chỉ xoá khi symbol THỰC SỰ đổi
      if (symbolChanged || lastSavedStr !== lastCommitted) {
        undoStack = [];
        redoStack = [];
        hideUndoToast();
      }
      lastCommitted = lastSavedStr;
      redraw();
    }

    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushSave();
    });

    function getThemeTextColor() {
      const theme = (typeof ThemeModule !== 'undefined' && ThemeModule.getTheme()) || 'dark';
      return theme === 'light' ? '#12151c' : '#e6e9f0';
    }

    function getThemeHaloColor() {
      const theme = (typeof ThemeModule !== 'undefined' && ThemeModule.getTheme()) || 'dark';
      return theme === 'light' ? '#ffffff' : '#0c0d14';
    }

    function getScreenXY(e) {
      const rect = canvas.getBoundingClientRect();
      let x = e.clientX - rect.left;
      let y = e.clientY - rect.top;
      if (e.pointerType === 'touch' && currentTool !== 'cursor' && currentTool !== 'eraser') {
        y = Math.max(0, y - TOUCH_CROSSHAIR_OFFSET);
      }
      return { x: Math.max(0, Math.min(rect.width, x)), y: Math.max(0, Math.min(rect.height, y)) };
    }

    function setTool(tool) {
      currentTool = tool;
      pathPts = [];
      if (tool !== 'cursor' && tool !== 'measure') measureShape = null;
      updatePathBar();
      const isInteractive = tool !== 'cursor';
      canvas.style.pointerEvents = isInteractive ? 'auto' : 'none';
      canvas.style.cursor = isInteractive ? 'crosshair' : 'default';
      if (isInteractive) {
        toolStartCount = drawings.length;
        selectedDrawingIndex = null;
        hideToolbar();
        if (allDrawingsHidden && tool !== 'eraser') allDrawingsHidden = false;
      }
      dragStart = null;
      awaitingSecondClick = false;
      previewDrawing = null;
      pendingThirdPoint = null;
      pendingTouchPlacement = null;
            resetTouchDrawing();
      if (isInteractive && tool !== 'eraser' && isCoarsePointer()) {
        const { width, height } = getPlot();
        touchCursor = { x: width / 2, y: height / 2 };
        syncTouchHover();
        updateTouchPreview();
      } else {
        hoverPoint = null;
      }
      redraw();
    }

    function returnToCursorAfterDraw() {
      commitHistory();
      const created = drawings.length > toolStartCount;
      setTool('cursor');
      if (typeof onToolChanged === 'function') onToolChanged();
      if (wasTouch) afterTouchDraw();          // <-- THÊM
      if (created) {
        // Giống TradingView: vẽ xong thì chọn luôn hình đó và hiện toolbar cài đặt
        selectedDrawingIndex = drawings.length - 1;
        showToolbar(selectedDrawingIndex);
        redraw();
      }
      
    }

    function clearAll() {
      drawings = [];
      selectedDrawingIndex = null;
      hideToolbar();
      redraw();
      commitHistory();
    }

    function getRect() {
      if (inPrimitive) return primSize;
      return { width: getPlot().width, height: pane.height || getPlot().height };
    }

    // Toàn bộ vùng vẽ (mọi pane)
    function getPlot() {
      const rect = container.getBoundingClientRect();
      return { width: lastPlotW || rect.width, height: lastPlotH || rect.height };
    }

    function isVisibleNow(d) {
      if (!Array.isArray(d.tfs) || typeof getTimeframe !== 'function') return true;
      return d.tfs.includes(getTimeframe());
    }

        function drawHandle(x, y) {
      if (x === null || y === null || x === undefined || y === undefined) return;
      const touch = isCoarsePointer();
      const r = touch ? 9 : HANDLE_RADIUS;
      ctx.save();
      if (touch) {
        ctx.beginPath();
        ctx.arc(x, y, r + 7, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(41, 98, 255, 0.18)';
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#2962ff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    function drawBoxText(d, rx, ry, rw, rh, baseColor) {
      if (!d.text || rw < 8 || rh < 8) return;
      const fs = Number(d.fontSize) || 12;
      const pad = 6;
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      ctx.font = `${d.italic ? 'italic ' : ''}${d.bold ? 700 : 500} ${fs}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.textBaseline = 'alphabetic';
 
      // Tự xuống dòng theo bề rộng hình, giữ các dòng người dùng tự ngắt
      const maxW = Math.max(10, rw - pad * 2);
      const lines = [];
      String(d.text).split('\n').forEach((para) => {
        let cur = '';
        para.split(/\s+/).forEach((w) => {
          const test = cur ? cur + ' ' + w : w;
          if (cur && ctx.measureText(test).width > maxW) {
            lines.push(cur);
            cur = w;
          } else {
            cur = test;
          }
        });
        lines.push(cur);
      });
 
      const lh = fs * 1.25;
      const blockH = lines.length * lh;
      const h = d.textH || 'center';
      const v = d.textV || 'middle';
      let top;
      if (v === 'top') top = ry + pad;
      else if (v === 'bottom') top = ry + rh - pad - blockH;
      else top = ry + (rh - blockH) / 2;
 
      let tx;
      let align;
      if (h === 'left') { tx = rx + pad; align = 'left'; }
      else if (h === 'right') { tx = rx + rw - pad; align = 'right'; }
      else { tx = rx + rw / 2; align = 'center'; }
 
      ctx.textAlign = align;
      ctx.fillStyle = d.textColor || baseColor;
      lines.forEach((ln, i) => fillTextC(ln, tx, top + i * lh + fs));
      ctx.restore();
    }
 
    function extendPointBeyond(x1, y1, x2, y2, factor) {
      const len = Math.hypot(x2 - x1, y2 - y1);
      const f = len > 0 ? Math.max(factor, 20000 / len) : factor; // luôn dài quá mép màn hình
      return { x: x1 + (x2 - x1) * f, y: y1 + (y2 - y1) * f };
    }

    function drawArrowHead(toX, toY, fromX, fromY, color) {
      const angle = Math.atan2(toY - fromY, toX - fromX);
      const headLen = 11;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(toX, toY);
      ctx.lineTo(toX - headLen * Math.cos(angle - Math.PI / 6.5), toY - headLen * Math.sin(angle - Math.PI / 6.5));
      ctx.lineTo(toX - headLen * Math.cos(angle + Math.PI / 6.5), toY - headLen * Math.sin(angle + Math.PI / 6.5));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }

  function redraw() {
  syncCanvasSize();
  const { width, height } = getPlot();
  canvasCtx.clearRect(0, 0, width, height);
  syncPanePrimitives();
  if (previewDrawing) drawPreview(previewDrawing);
  drawCrosshair();
  if (primitiveUpdate) primitiveUpdate();
  panePrims.forEach((update) => update());
  scheduleSave();
}

    // Hình xem trước (trên canvas phủ): dời tới đúng pane và cắt gọn trong pane đó
    function drawPreview(d) {
      const full = d.type === 'vline';
      withPane(full ? 'main' : keyOfDrawing(d), () => {
        if (full) pane = { ...pane, top: 0, height: getPlot().height };
        ctx.save();
        ctx.translate(0, Math.round(pane.top * curDpr) / curDpr);
        ctx.beginPath();
        ctx.rect(0, 0, getPlot().width, pane.height);
        ctx.clip();
        drawShape(d, true);
        ctx.restore();
      });
    }
    function toRGBA(baseColor, alpha) {
      let r = 242, g = 163, b = 57;
      if (baseColor && baseColor.startsWith('#') && baseColor.length >= 7) {
        const pr = parseInt(baseColor.slice(1, 3), 16);
        const pg = parseInt(baseColor.slice(3, 5), 16);
        const pb = parseInt(baseColor.slice(5, 7), 16);
        if (!isNaN(pr) && !isNaN(pg) && !isNaN(pb)) { r = pr; g = pg; b = pb; }
      }
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    // ===================== FIB RETRACEMENT =====================
    // Giống TradingView: mức 0 nằm ở điểm 2 (điểm thả), mức 1 ở điểm 1. "Reverse" đảo ngược lại.
    function computeFib(d, isPreview) {
      const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
      const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
      if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) return null;

      const cfg = { ...FIB_DEFAULTS, ...(isPreview ? styleOf('fib') : {}), ...d };
      const { width } = getRect();
      let xl = Math.min(x1, x2), xr = Math.max(x1, x2);
      if (cfg.extend === 'left' || cfg.extend === 'both') xl = 0;
      if (cfg.extend === 'right' || cfg.extend === 'both') xr = width;

      const pA = d.p1.price, pB = d.p2.price;
      const priceAt = (lvl) => (cfg.reverse ? pA + lvl * (pB - pA) : pB + lvl * (pA - pB));

      const rows = [];
      (cfg.levels || [])
        .filter((l) => l && l.enabled && Number.isFinite(l.level))
        .sort((a, b) => a.level - b.level)
        .forEach((l) => {
          const price = priceAt(l.level);
          const y = priceToY(price);
          if (y !== null && y !== undefined) rows.push({ lvl: l.level, price, y, color: hex6(l.color, '#787b86') });
        });

      return { cfg, x1, y1, x2, y2, xl, xr, rows };
    }

    // Fib extension: mức 0 ở điểm 3, khoảng cách = p2 - p1 (Reverse đảo hướng)
function computeFibExt(d, isPreview) {
  if (!d.p1 || !d.p2 || !d.p3) return null;
  const P = [d.p1, d.p2, d.p3];
  const X = P.map((p) => pointToX(p));
  const Y = P.map((p) => priceToY(p.price));
  if ([...X, ...Y].some((v) => v === null || v === undefined)) return null;

  const cfg = { ...FIBEXT_DEFAULTS, ...(isPreview ? styleOf('fibextension') : {}), ...d };
  const { width } = getRect();
  let xl = Math.min(...X);
  let xr = Math.max(Math.max(...X), xl + 90);
  if (cfg.extend === 'left' || cfg.extend === 'both') xl = 0;
  if (cfg.extend === 'right' || cfg.extend === 'both') xr = width;

  const diff = d.p2.price - d.p1.price;
  const priceAt = (lvl) => (cfg.reverse ? d.p3.price - lvl * diff : d.p3.price + lvl * diff);

  const rows = [];
  (cfg.levels || [])
    .filter((l) => l && l.enabled && Number.isFinite(l.level))
    .sort((a, b) => a.level - b.level)
    .forEach((l) => {
      const price = priceAt(l.level);
      const y = priceToY(price);
      if (y !== null && y !== undefined) rows.push({ lvl: l.level, price, y, color: hex6(l.color, '#787b86') });
    });

  return {
    cfg, x1: X[0], y1: Y[0], x2: X[1], y2: Y[1], xl, xr, rows,
    trendPts: [{ x: X[0], y: Y[0] }, { x: X[1], y: Y[1] }, { x: X[2], y: Y[2] }],
  };
}

    function drawFib(g) {
      const { cfg, x1, y1, x2, y2, xl, xr, rows } = g;
      const { width } = getRect();
      const fs = Number(cfg.fontSize) || 10;
      const tp = g.trendPts || [{ x: x1, y: y1 }, { x: x2, y: y2 }];
      ctx.shadowBlur = 0;

      // Nền giữa các mức
      if (cfg.bg) {
        for (let i = 0; i < rows.length - 1; i++) {
          ctx.fillStyle = toRGBA(rows[i + 1].color, cfg.bgOpacity);
          ctx.fillRect(xl, Math.min(rows[i].y, rows[i + 1].y), xr - xl, Math.abs(rows[i + 1].y - rows[i].y));
        }
      }

      // Đường xu hướng nối 2 điểm
      if (cfg.showTrendline) {
        ctx.strokeStyle = hex6(cfg.trendColor, '#787b86');
        ctx.lineWidth = crispW(Number(cfg.levelsWidth) || 1);
        ctx.setLineDash(dashFor(cfg.trendStyle));
        ctx.beginPath();
        ctx.moveTo(tp[0].x, tp[0].y);
        for (let i = 1; i < tp.length; i++) ctx.lineTo(tp[i].x, tp[i].y);
        ctx.stroke();
      }

      // Đường các mức
      ctx.lineWidth = crispW(Number(cfg.levelsWidth) || 1); // đường các mức
      ctx.setLineDash(dashFor(cfg.levelsStyle));
      rows.forEach((r) => {
        ctx.strokeStyle = r.color;
        ctx.beginPath();
        ctx.moveTo(xl, r.y);
        ctx.lineTo(xr, r.y);
        ctx.stroke();
      });
      ctx.setLineDash([]);

      // Nhãn
      ctx.font = `${fs}px sans-serif`;
      ctx.textBaseline = 'alphabetic';
      rows.forEach((r) => {
        const parts = [];
        if (cfg.showLevels) {
          parts.push(cfg.levelsMode === 'percents' ? (r.lvl * 100).toFixed(1).replace(/\.0$/, '') + '%' : String(r.lvl));
        }
        if (cfg.showPrices) parts.push(cfg.showLevels ? `(${formatPrice(r.price)})` : formatPrice(r.price));
        if (!parts.length) return;
        const label = parts.join(' ');
        const w = ctx.measureText(label).width;

        let lx, align;
        if (cfg.labelH === 'right') {
          lx = xr + 6; align = 'left';
          if (lx + w > width) { lx = xr - 4; align = 'right'; }
        } else {
          lx = xl - 6; align = 'right';
          if (lx - w < 0) { lx = xl + 4; align = 'left'; }
        }
        const ly = cfg.labelV === 'middle' ? r.y + fs * 0.35 : cfg.labelV === 'bottom' ? r.y + fs + 2 : r.y - 3;

        ctx.textAlign = align;
        ctx.fillStyle = r.color;
        fillTextC(label, lx, ly);
      });

      // Chữ ghi chú trên hình
      if (cfg.showText && cfg.text) {
        const ys = rows.map((r) => r.y).concat(tp.map((p) => p.y));
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        let tx, align;
        if (cfg.textH === 'left') { tx = xl + 6; align = 'left'; }
        else if (cfg.textH === 'right') { tx = xr - 6; align = 'right'; }
        else { tx = (xl + xr) / 2; align = 'center'; }
        const ty = cfg.textV === 'top' ? minY + fs + 4 : cfg.textV === 'bottom' ? maxY - 6 : (minY + maxY) / 2 + fs * 0.35;
        ctx.textAlign = align;
        ctx.fillStyle = getThemeTextColor();
        fillTextC(cfg.text, tx, ty);
      }
      ctx.textAlign = 'start';
    }

    // ===================== VẼ HÌNH =====================
    const NOOP_DRAW = function () {};
 

        const FONT_STACK = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    const fontOf = (d, fs, defWeight = 500) => `${d.italic ? 'italic ' : ''}${d.bold ? 700 : defWeight} ${fs}px ${FONT_STACK}`;

    // Kích thước khối chữ nhiều dòng của công cụ "Ghi chú"
    function textMetrics(d) {
      const fs = Number(d.fontSize) || 13;
      const lh = Math.round(fs * 1.3);
      const font = fontOf(d, fs);
      const lines = String(d.text || '').split('\n');
      ctx.save();
      ctx.font = font;
      const w = Math.max(1, ...lines.map((s) => ctx.measureText(s).width));
      ctx.restore();
      return { lines, fs, lh, font, w, h: lines.length * lh };
    }

    // Vị trí chữ trên đường ngang: tính theo bề rộng khung nhìn nên kéo chart vẫn luôn thấy chữ
    function lineLabelLayout(d, y, W) {
      const fs = Number(d.fontSize) || 12;
      const lh = Math.round(fs * 1.3);
      const font = fontOf(d, fs, 600);
      const lines = String(d.text || '').split('\n');
      ctx.save();
      ctx.font = font;
      const w = Math.max(1, ...lines.map((s) => ctx.measureText(s).width));
      ctx.restore();
      const h = lines.length * lh;
      const H = d.textH || 'center';
      const V = d.textV || 'top';
      const pad = 8;
      const left = H === 'left' ? pad : H === 'right' ? W - pad - w : (W - w) / 2;
      const top = V === 'top' ? y - 4 - h : V === 'bottom' ? y + 4 : y - h / 2;
      return { lines, fs, lh, font, w, h, left, top, H, V };
    }

    function drawLineLabel(d, y, W, baseColor) {
      const L = lineLabelLayout(d, y, W);
      const ax = L.H === 'left' ? L.left : L.H === 'right' ? L.left + L.w : L.left + L.w / 2;
      ctx.save();
      ctx.setLineDash([]);
      ctx.shadowBlur = 0;
      ctx.font = L.font;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = L.H;
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      L.lines.forEach((ln, i) => {
        const by = L.top + i * L.lh + L.fs;
        if (L.V === 'middle') {            // chữ nằm đè lên đường: viền nền để dễ đọc
          ctx.strokeStyle = getThemeHaloColor();
          ctx.lineWidth = 4;
          strokeTextC(ln, ax, by);
        }
        ctx.fillStyle = d.textColor || baseColor;
        fillTextC(ln, ax, by);
      });
      ctx.restore();
    }

    function hitLineLabel(d, dy, x, y) {
      const L = lineLabelLayout(d, dy, getRect().width);
      const m = 4;
      return x >= L.left - m && x <= L.left + L.w + m && y >= L.top - m && y <= L.top + L.h + m;
    }

    function drawShape(d, isPreview, idx) {
      const noFill = d.fill === false && FILL_TOOLS.includes(d.type);
      const c = ctx;
      if (noFill) { c.fill = NOOP_DRAW; c.fillRect = NOOP_DRAW; }
      snapOn = true;
      try {
        drawShapeInner(d, isPreview, idx);
      } catch (err) {
        console.warn('[drawing] lỗi vẽ', d && d.type, err); // 1 hình lỗi không làm chết cả vòng vẽ
      } finally {
        snapOn = false;
        if (noFill) { delete c.fill; delete c.fillRect; }
      }
    }
 
    function drawShapeInner(d, isPreview, idx) {
            // Công cụ 3 điểm khi mới có 2 điểm (preview cảm ứng): chỉ vẽ đường dẫn p1 -> p2
      if (THREE_ANCHOR_TOOLS.includes(d.type) && !d.p3) {
        const gx1 = pointToX(d.p1), gy1 = d.p1 ? priceToY(d.p1.price) : null;
        const gx2 = pointToX(d.p2), gy2 = d.p2 ? priceToY(d.p2.price) : null;
        if (isNum(gx1) && isNum(gy1) && isNum(gx2) && isNum(gy2)) {
          ctx.save();
          ctx.strokeStyle = 'rgba(242,163,57,0.75)';
          ctx.lineWidth = crispW(1);
          ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(gx1, gy1); ctx.lineTo(gx2, gy2); ctx.stroke();
          ctx.restore();
        }
        return;
      }
      const isHovered = idx !== undefined && idx === hoveredDrawingIndex;
      const isSelected = idx !== undefined && idx === selectedDrawingIndex;
      const showHandles = isSelected || (isHovered && !isCoarsePointer() && !drawings[idx].locked);

      ctx.save();
      ctx.globalAlpha = d.opacity === undefined ? 1 : d.opacity;

      const baseColor = d.color || '#f2a339';
      const baseWidth = d.width || 1.5;
      ctx.strokeStyle = isPreview ? (baseColor === '#f2a339' ? 'rgba(242, 163, 57, 0.55)' : baseColor + '88') : baseColor;

      snapW = isFibType(d.type) ? (Number(d.levelsWidth) || 1) : baseWidth;
ctx.lineWidth = crispW(baseWidth);

      if (d.type === 'hline') {
        const y = priceToY(d.price);
        if (y === null || y === undefined) { ctx.restore(); return; }
        const W = getRect().width;
        if (d.dashed !== false) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
        ctx.setLineDash([]);

        const hasText = !!(d.text && String(d.text).trim());
        const priceRight = hasText && (d.textH || 'center') === 'left'; // nhường chỗ cho chữ nếu căn trái
        ctx.fillStyle = baseColor;
        ctx.font = '10px sans-serif';
        ctx.textAlign = priceRight ? 'right' : 'left';
        fillTextC(formatPrice(d.price), priceRight ? W - 4 : 4, y - 4);
        ctx.textAlign = 'start';
        if (hasText) drawLineLabel(d, y, W, baseColor);
        if (showHandles) drawHandle(W / 2, y);

      } else if (d.type === 'vline') {
        const x = pointToX(d);
        if (x === null || x === undefined) { ctx.restore(); return; }
        const { height } = getRect();
        if (d.dashed !== false) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
        ctx.setLineDash([]);
        if (showHandles) drawHandle(x, height / 2);

      } else if (d.type === 'hray') {
        const x = pointToX(d.p);
        const y = priceToY(d.p.price);
        if ([x, y].some((v) => v === null || v === undefined)) { ctx.restore(); return; }
        const { width } = getRect();
        if (d.dashed !== false) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(width, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = baseColor;
        ctx.font = '10px sans-serif';
        fillTextC(formatPrice(d.p.price), x + 4, y - 4);
        if (showHandles) drawHandle(x, y);

      } else if (d.type === 'trendline' || d.type === 'ray' || d.type === 'extendedline') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }

        let startX = x1, startY = y1, endX = x2, endY = y2;
        if (d.type === 'ray') {
          const ext = extendPointBeyond(x1, y1, x2, y2, EXTEND_FACTOR);
          endX = ext.x; endY = ext.y;
        } else if (d.type === 'extendedline') {
          const extA = extendPointBeyond(x2, y2, x1, y1, EXTEND_FACTOR);
          const extB = extendPointBeyond(x1, y1, x2, y2, EXTEND_FACTOR);
          startX = extA.x; startY = extA.y; endX = extB.x; endY = extB.y;
        }

        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(endX, endY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (showHandles) { drawHandle(x1, y1); drawHandle(x2, y2); }

      } else if (d.type === 'arrow') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }
        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        drawArrowHead(x2, y2, x1, y1, ctx.strokeStyle);
        if (showHandles) { drawHandle(x1, y1); drawHandle(x2, y2); }

      } else if (d.type === 'rectangle') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }
        const rx = Math.min(x1, x2), ry = Math.min(y1, y2);
        const rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);

        ctx.fillStyle = toRGBA(baseColor, 0.12);
        ctx.fillRect(rx, ry, rw, rh);
        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.strokeRect(rx, ry, rw, rh);
        drawBoxText(d, rx, ry, rw, rh, baseColor);
        ctx.setLineDash([]);
        if (showHandles) {
          rectHandlePoints(x1, y1, x2, y2).forEach(([, hx, hy, sq]) => (sq ? drawSquareHandle(hx, hy) : drawHandle(hx, hy)));
        }

      } else if (d.type === 'circle') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }
        const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
        const rxRad = Math.abs(x2 - x1) / 2, ryRad = Math.abs(y2 - y1) / 2;

        ctx.fillStyle = toRGBA(baseColor, 0.12);
        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rxRad, ryRad, 0, 0, 2 * Math.PI);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        if (showHandles) { drawHandle(x1, y1); drawHandle(x2, y2); }

      } else if (d.type === 'triangle') {
        const pts = [d.p1, d.p2, d.p3].map((p) => ({ x: pointToX(p), y: priceToY(p.price) }));
        if (pts.some((p) => p.x === null || p.y === null || p.x === undefined || p.y === undefined)) { ctx.restore(); return; }

        ctx.fillStyle = toRGBA(baseColor, 0.12);
        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.lineTo(pts[2].x, pts[2].y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        if (showHandles) pts.forEach((p) => drawHandle(p.x, p.y));

      } else if (d.type === 'channel') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        const x3 = pointToX(d.p3), y3 = priceToY(d.p3.price);
        if ([x1, y1, x2, y2, x3, y3].some((v) => v === null || v === undefined)) { ctx.restore(); return; }

        const lineYAt = (x) => (x2 === x1 ? y1 : y1 + ((x - x1) / (x2 - x1)) * (y2 - y1));
        const offsetY = y3 - lineYAt(x3);

        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y1 + offsetY);
        ctx.lineTo(x2, y2 + offsetY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = toRGBA(baseColor, 0.1);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, y2 + offsetY);
        ctx.lineTo(x1, y1 + offsetY);
        ctx.closePath();
        ctx.fill();

        if (showHandles) { drawHandle(x1, y1); drawHandle(x2, y2); drawHandle(x3, y3); }

      } else if (d.type === 'fib') {
        const g = computeFib(d, isPreview);
        if (!g) { ctx.restore(); return; }
        drawFib(g);
        if (showHandles) { drawHandle(g.x1, g.y1); drawHandle(g.x2, g.y2); }

       } else if (d.type === 'fibextension') {
  const g = computeFibExt(d, isPreview);
  if (!g) { ctx.restore(); return; }
  if (isPreview) ctx.globalAlpha *= 0.8;
  drawFib(g);
  if (showHandles) {
    g.trendPts.forEach((p) => drawHandle(p.x, p.y));
  }


      } else if (d.type === 'long' || d.type === 'short') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }

        const { entry: entryPrice, stop: stopPrice, target: targetPrice, rr } = longShortTarget(d);

        const yEntry = y1;
        const yStop = y2;
        const yTarget = priceToY(targetPrice);

        const rx = Math.min(x1, x2), rw = Math.abs(x2 - x1) || 60;

        ctx.setLineDash([]);
        if (yTarget !== null && yTarget !== undefined) {
          ctx.fillStyle = 'rgba(34, 201, 160, 0.16)';
          ctx.fillRect(rx, Math.min(yEntry, yTarget), rw, Math.abs(yTarget - yEntry));
        }
        ctx.fillStyle = 'rgba(255, 90, 103, 0.16)';
        ctx.fillRect(rx, Math.min(yEntry, yStop), rw, Math.abs(yStop - yEntry));

        ctx.strokeStyle = baseColor;
        ctx.beginPath(); ctx.moveTo(rx, yEntry); ctx.lineTo(rx + rw, yEntry); ctx.stroke();
        ctx.strokeStyle = '#ff5a67';
        ctx.beginPath(); ctx.moveTo(rx, yStop); ctx.lineTo(rx + rw, yStop); ctx.stroke();
        if (yTarget !== null && yTarget !== undefined) {
          ctx.strokeStyle = '#22c9a0';
          ctx.beginPath(); ctx.moveTo(rx, yTarget); ctx.lineTo(rx + rw, yTarget); ctx.stroke();
        }

        ctx.font = '10px sans-serif';
        ctx.fillStyle = baseColor;
        fillTextC(`${d.type === 'long' ? 'LONG' : 'SHORT'} · Vào ${formatPrice(entryPrice)}`, rx + 4, yEntry - 4);
        ctx.fillStyle = '#ff5a67';
        fillTextC(`SL ${formatPrice(stopPrice)}`, rx + 4, yStop + 12);
        if (yTarget !== null && yTarget !== undefined) {
          ctx.fillStyle = '#22c9a0';
          fillTextC(`TP ${formatPrice(targetPrice)} (R:R 1:${rr})`, rx + 4, yTarget - 4);
        }
        const bxEnd = x1 <= x2 ? rx + rw : rx;      // đầu đối diện điểm vào lệnh
        if (showHandles) {
          drawHandle(x1, yEntry);                    // nút tròn = điểm vào lệnh p1
          drawSquareHandle(bxEnd, yEntry);
          if (yTarget !== null && yTarget !== undefined) drawSquareHandle(x1, yTarget);
          drawSquareHandle(x1, yStop);
        }

      } else if (d.type === 'path') {
        const P = (d.pts || []).map((p) => ({ x: pointToX(p), y: priceToY(p.price) }));
        if (P.length < 2 || P.some((p) => p.x === null || p.x === undefined || p.y === null || p.y === undefined)) { ctx.restore(); return; }
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (d.dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(P[0].x, P[0].y);
        for (let i = 1; i < P.length; i++) ctx.lineTo(P[i].x, P[i].y);
        ctx.stroke();
        ctx.setLineDash([]);
 
        if (d.arrowEnd !== false) {
          // Mũi tên hở kiểu TradingView; tìm điểm trước đó đủ xa để có hướng
          const tip = P[P.length - 1];
          let from = null;
          for (let i = P.length - 2; i >= 0; i--) {
            if (Math.hypot(tip.x - P[i].x, tip.y - P[i].y) > 2) { from = P[i]; break; }
          }
          if (from) {
            const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
            const len = 9 + baseWidth * 1.5;
            ctx.beginPath();
            ctx.moveTo(tip.x - len * Math.cos(ang - Math.PI / 6), tip.y - len * Math.sin(ang - Math.PI / 6));
            ctx.lineTo(tip.x, tip.y);
            ctx.lineTo(tip.x - len * Math.cos(ang + Math.PI / 6), tip.y - len * Math.sin(ang + Math.PI / 6));
            ctx.stroke();
          }
        }
        if (showHandles) P.forEach((p) => drawHandle(p.x, p.y));
 
      } else if (d.type === 'measure') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if ([x1, y1, x2, y2].some((v) => v === null || v === undefined)) { ctx.restore(); return; }
        const { width: W, height: H } = getRect();
        const diff = d.p2.price - d.p1.price;
        const up = diff >= 0;
        const col = up ? '#2962ff' : '#f23645';
        const rx = Math.min(x1, x2), ry = Math.min(y1, y2), rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
 
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.fillStyle = toRGBA(col, 0.15);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = col;
        ctx.lineWidth = crispW(1);
        const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
        if (rh > 6) {
          ctx.beginPath(); ctx.moveTo(cx, y1); ctx.lineTo(cx, y2); ctx.stroke();
          drawArrowHead(cx, y2, cx, y1, col);
        }
        if (rw > 6) {
          ctx.beginPath(); ctx.moveTo(x1, cy); ctx.lineTo(x2, cy); ctx.stroke();
          drawArrowHead(x2, cy, x1, cy, col);
        }
 
        const l1 = timeToLogical(d.p1.time), l2 = timeToLogical(d.p2.time);
        const bars = l1 !== null && l2 !== null ? l2 - l1 : 0;
        const pct = d.p1.price ? (diff / Math.abs(d.p1.price)) * 100 : 0;
        // MACD dao động quanh 0 nên % không có ý nghĩa
        const pctText = pane.key.startsWith('macd') ? '' : ` (${up ? '+' : '-'}${Math.abs(pct).toFixed(2)}%)`;
        const sg = up ? '+' : '-';
        const lines = [
          `${sg}${formatPrice(Math.abs(diff))}${pctText}`,
          `${bars} nến, ${fmtDuration((d.p2.time || 0) - (d.p1.time || 0))}`,
        ];
        ctx.font = '12px sans-serif';
        const lh = 16;
        const bw = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 16;
        const bh = lh * lines.length + 8;
        const bx = Math.max(2, Math.min(cx - bw / 2, W - bw - 2));
        let by = up ? ry - bh - 6 : ry + rh + 6;
        by = Math.max(2, Math.min(by, H - bh - 2));
        ctx.fillStyle = col;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 4); else ctx.rect(bx, by, bw, bh);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        lines.forEach((s, i) => fillTextC(s, bx + bw / 2, by + 4 + lh * i + 12));

      } else if (d.type === 'text') {
        const x = pointToX(d.p);
        const y = priceToY(d.p.price);
        if (x === null || y === null || x === undefined || y === undefined) { ctx.restore(); return; }

        const m = textMetrics(d);
        ctx.font = m.font;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        const fillColor = d.color || getThemeTextColor();
        const rx = x - 5, ry = y - m.fs - 3, rw = m.w + 10, rh = m.h + 6;

        if (d.bgOn) {
          ctx.fillStyle = toRGBA(d.bgColor || '#2962ff', 0.9);
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(rx, ry, rw, rh, 4); ctx.fill(); }
          else ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        m.lines.forEach((ln, i) => {
          const by = y + i * m.lh;
          if (!d.bgOn) {
            ctx.strokeStyle = getThemeHaloColor();
            ctx.lineWidth = 3;
            strokeTextC(ln, x, by);
          }
          ctx.fillStyle = fillColor;
          fillTextC(ln, x, by);
        });

        if (isSelected) {
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(rx, ry, rw, rh);
          ctx.setLineDash([]);
        }
        if (showHandles) drawHandle(x, y);
      }
      ctx.restore();
    }


    const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let priceTagEl = null;
    let timeTagEl = null;

    function tagStyle() {
      const th = (typeof ThemeModule !== 'undefined' && ThemeModule.getTheme()) || 'dark';
      return `position:absolute;z-index:5;padding:0 6px;font:11px/18px sans-serif;color:#fff;background:${th === 'light' ? '#131722' : '#363a45'};pointer-events:none;white-space:nowrap;border-radius:2px`;
    }

    function showPriceTag(label, y, plotH) {
      if (!priceTagEl) {
        priceTagEl = document.createElement('div');
        container.appendChild(priceTagEl);
      }
      priceTagEl.style.cssText = tagStyle() + ';right:0;height:18px';
      priceTagEl.textContent = label;
      priceTagEl.style.top = Math.min(Math.max(y - 9, 0), plotH - 18) + 'px';
      priceTagEl.style.display = 'block';
    }
    function hidePriceTag() { if (priceTagEl) priceTagEl.style.display = 'none'; }

    // Giờ hiển thị theo UTC, khớp trục thời gian của chart
    function fmtCrosshairTime(t) {
      const step = barInterval(candleList(), true);
      const d = new Date(t * 1000);
      const p2 = (n) => String(n).padStart(2, '0');
      let s = `${DOWS[d.getUTCDay()]} ${p2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
      if (step < 86400) s += `  ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
      return s;
    }

    function showTimeTag(label, x, plotW) {
      if (!timeTagEl) {
        timeTagEl = document.createElement('div');
        container.appendChild(timeTagEl);
      }
      const axisH = Math.max(18, container.clientHeight - lastPlotH);
      timeTagEl.style.cssText = tagStyle() + `;height:${axisH - 2}px;line-height:${axisH - 2}px;top:${lastPlotH + 1}px;left:0`;
      timeTagEl.textContent = label;
      const w = timeTagEl.offsetWidth;
      timeTagEl.style.left = Math.min(Math.max(x - w / 2, 0), Math.max(0, plotW - w)) + 'px';
      timeTagEl.style.display = 'block';
    }
    function hideTimeTag() { if (timeTagEl) timeTagEl.style.display = 'none'; }
    function hideCrosshairTags() { hidePriceTag(); hideTimeTag(); }

        // Vị trí crosshair + nhãn time/giá khi đang kéo hình đã vẽ
    function dragCrosshair() {
      const d = drawings[draggedDrawingIndex];
      if (!d || !dragPointer) return null;
      const under = d.type === 'vline' ? paneUnder(dragPointer.y) : null;
      const key = d.type === 'vline' ? (under ? under.key : 'main') : keyOfDrawing(d);

      return withPane(key, () => {
        let time = null;     // null = lấy theo vị trí ngón tay
        let price = null;
        const take = (p) => { if (p) { time = p.time; price = p.price; } };
        const h = isDraggingHandle ? draggedHandleName : null;

        if (d.type === 'vline') time = d.time;
        else if (d.type === 'hline') price = d.price;
        else if (d.type === 'hray' || d.type === 'text') take(d.p);
        else if (h && /^p[123]$/.test(h)) take(d[h]);
        else if (h && /^v\d+$/.test(h)) take(d.pts[+h.slice(1)]);
        else if (h && h.startsWith('rect:')) {
          const s = rectSides(draggedDrawingOriginal);
          const side = h.slice(5);
          if (side.includes('L')) time = d[s.L].time;
          if (side.includes('R')) time = d[s.R].time;
          if (side.includes('T')) price = d[s.T].price;
          if (side.includes('B')) price = d[s.B].price;
        }
        else if (h === 'ls:stop') price = d.p2.price;
        else if (h === 'ls:target') price = longShortTarget(d).target;
        else if (h === 'ls:right') time = d.p2.time;

        const x = isNum(time) ? pointToX({ time }) : dragPointer.x;
        const y = isNum(price) ? priceToY(price) : clampY(dragPointer.y - pane.top);
        if (!isNum(x) || !isNum(y)) return null;
        if (!isNum(price)) price = yToPrice(y);
        return { x, y: y + pane.top, price, time, key, snapped: false };
      });
    }

    function drawCrosshair() {
      const dragging = currentTool === 'cursor' && (isDraggingShape || isDraggingHandle);
      const cross = dragging ? dragCrosshair() : (currentTool !== 'cursor' ? hoverPoint : null);
      if (!cross) { hideCrosshairTags(); return; }
      const { width, height } = getPlot();
      const { price } = cross;
      const tInfo = {
        time: isNum(cross.time) ? logicalToTime(timeToLogical(cross.time)) : xToPointInfo(cross.x).time,
      };
      const tX = isNum(tInfo.time) ? pointToX({ time: tInfo.time }) : null;
      const x = snapAt(isNum(tX) ? tX : cross.x, 1); // vạch dọc dính giữa nến
      const y = snapAt(cross.y, 1);

      ctx.save();
      ctx.strokeStyle = 'rgba(120, 123, 134, 0.65)';
      ctx.lineWidth = crispW(1);
      ctx.setLineDash([3, 3]);
      
        if (cross.snapped) {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(41, 98, 255, 0.25)';
        ctx.fill();
        ctx.strokeStyle = '#2962ff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.setLineDash([]);

      if (touchRawPoint) {
        ctx.strokeStyle = 'rgba(242, 163, 57, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(touchRawPoint.x, touchRawPoint.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(touchRawPoint.x, touchRawPoint.y, 3, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(242, 163, 57, 0.7)';
        ctx.fill();
      }
      
            if (touchCursor) {
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, 2 * Math.PI);
        ctx.strokeStyle = '#f2a339';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, 2 * Math.PI);
        ctx.fillStyle = '#f2a339';
        ctx.fill();

        const hint = pathPts.length ? 'Chạm để thêm điểm · chạm lại điểm cuối để kết thúc'
          : pendingThirdPoint ? 'Chạm để chốt điểm thứ 3'
          : touchAnchors.length === 1 ? 'Chạm để chốt điểm cuối'
          : 'Kéo để di chuyển · Chạm để đặt điểm';
        ctx.font = '11px sans-serif';
        ctx.fillStyle = '#f2a339';
        ctx.textAlign = 'center';
        fillTextC(hint, width / 2, 16);
        ctx.textAlign = 'start';
      }
      
      if (price !== null && price !== undefined && !Number.isNaN(price)) {
        showPriceTag(withPane(cross.key, () => formatPrice(price)) || '', y, height);
      } else {
        hidePriceTag();
      }
      if (isNum(tInfo.time)) showTimeTag(fmtCrosshairTime(tInfo.time), x, width);
      else hideTimeTag();

      if (pendingThirdPoint) {
        ctx.font = '10px sans-serif';
        ctx.fillStyle = '#f2a339';
        fillTextC('Chạm/bấm để chốt điểm neo thứ 3', Math.min(x + 10, width - 160), Math.max(y - 12, 12));
      }

      ctx.restore();
    }

        // Giữ Ctrl/⌘ = đảo trạng thái nam châm tạm thời (tắt -> yếu, bật -> tắt)
    function effectiveMagnet(e) {
      const m = getMagnetMode();
      if (e && (e.ctrlKey || e.metaKey)) return m === 'off' ? 'weak' : 'off';
      return m;
    }

    // Tìm giá O/H/L/C gần con trỏ nhất của cây nến đang trỏ tới
    function snapToOHLC(x, y, mode) {
      const c = candleList();
      const n = c.length;
      if (!n) return null;
      const lg = chart.timeScale().coordinateToLogical(x);
      if (lg === null || lg === undefined) return null;
      const i = Math.round(lg);
      if (i < 0 || i > n - 1) return null;          // vùng tương lai/quá khứ: không có nến để hít
      const k = c[i];
      let best = null, bestD = Infinity;
      [k.open, k.high, k.low, k.close].forEach((p) => {
        const py = priceToY(p);
        if (py === null || py === undefined) return;
        const dd = Math.abs(py - y);
        if (dd < bestD) { bestD = dd; best = p; }
      });
      if (best === null) return null;
      if (mode === 'weak' && bestD > MAGNET_WEAK_PX) return null;
      return { price: best };
    }

    // Từ toạ độ màn hình -> toạ độ/giá sau khi áp nam châm
    function resolveMagnet(x, y, mode) {
      const out = { x, y, price: yToPrice(y), snapped: false };
      if (mode === 'off') return out;
      // Trục thời gian: luôn dính vào giữa nến
      const info = xToPointInfo(x);
      if (info.time !== null && info.time !== undefined) {
        const px = pointToX({ time: info.time });
        if (px !== null && px !== undefined) out.x = px;
      }
      // Trục giá: hít vào O/H/L/C (chỉ ở pane nến)
      const m = pane.key === 'main' ? snapToOHLC(x, y, mode) : null;
      if (m) {
        out.price = m.price;
        const py = priceToY(m.price);
        if (py !== null && py !== undefined) out.y = py;
        out.snapped = true;
      }
      return out;
    }

    function pointFromEvent(e, useMagnet) {
      const { x, y } = getScreenXY(e);
      usePaneAt(y);
      const r = resolveMagnet(x, clampY(y - pane.top), useMagnet ? effectiveMagnet(e) : 'off');
      const info = xToPointInfo(r.x);
      return { logicalIndex: info.logicalIndex, time: info.time, price: r.price };
    }

    function distToSegment(xp, yp, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (dx === 0 && dy === 0) return Math.hypot(xp - x1, yp - y1);
      const t = ((xp - x1) * dx + (yp - y1) * dy) / (dx * dx + dy * dy);
      const clampedT = Math.max(0, Math.min(1, t));
      return Math.hypot(xp - (x1 + clampedT * dx), yp - (y1 + clampedT * dy));
    }

    function boundsHit(x, y, xs, ys, margin) {
      const rx = Math.min(...xs) - margin, ry = Math.min(...ys) - margin;
      const rw = Math.max(...xs) - Math.min(...xs) + margin * 2;
      const rh = Math.max(...ys) - Math.min(...ys) + margin * 2;
      return x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
    }
        const handleHitR = () => (isCoarsePointer() ? 24 : HANDLE_RADIUS + 6);
    const hitTol = () => (isCoarsePointer() ? 9 : 6);
    // ===================== HIT TEST =====================
    function outlineHit(d, x, y) {
      const tol = hitTol();
      const P = (p) => ({ x: pointToX(p), y: priceToY(p.price) });
      const valid = (...ps) => ps.every((p) => p.x !== null && p.x !== undefined && p.y !== null && p.y !== undefined);
      const near = (a, b) => distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol;
 
      if (d.type === 'rectangle') {
        const a = P(d.p1);
        const b = P(d.p2);
        if (!valid(a, b)) return false;
        const l = Math.min(a.x, b.x), r = Math.max(a.x, b.x);
        const t = Math.min(a.y, b.y), bt = Math.max(a.y, b.y);
        return near({ x: l, y: t }, { x: r, y: t }) || near({ x: r, y: t }, { x: r, y: bt }) ||
               near({ x: r, y: bt }, { x: l, y: bt }) || near({ x: l, y: bt }, { x: l, y: t });
      }
      if (d.type === 'circle') {
        const a = P(d.p1);
        const b = P(d.p2);
        if (!valid(a, b)) return false;
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
        if (rx < 1 || ry < 1) return Math.hypot(x - cx, y - cy) <= tol + Math.max(rx, ry);
        const k = Math.hypot((x - cx) / rx, (y - cy) / ry);
        return Math.abs(k - 1) * Math.min(rx, ry) <= tol;
      }
      if (d.type === 'triangle') {
        const a = P(d.p1), b = P(d.p2), c = P(d.p3);
        if (!valid(a, b, c)) return false;
        return near(a, b) || near(b, c) || near(c, a);
      }
      if (d.type === 'channel') {
        const a = P(d.p1), b = P(d.p2), c = P(d.p3);
        if (!valid(a, b, c)) return false;
        const lineYAt = (px) => (b.x === a.x ? a.y : a.y + ((px - a.x) / (b.x - a.x)) * (b.y - a.y));
        const off = c.y - lineYAt(c.x);
        return near(a, b) || near({ x: a.x, y: a.y + off }, { x: b.x, y: b.y + off });
      }
      return false;
    }
 
        // Hình nào có nút trúng (để onPointerDown biết kéo nút của hình nào)
    let handleHitIndex = null;

    function findHandleAt(pt) {
      handleHitIndex = null;
      if (allDrawingsHidden) return null;
      // Ưu tiên hình đang chọn, sau đó tới hình đang rê chuột (đang hiện nút)
      const order = [];
      if (selectedDrawingIndex !== null) order.push(selectedDrawingIndex);
      if (hoveredDrawingIndex !== null && hoveredDrawingIndex !== selectedDrawingIndex) order.push(hoveredDrawingIndex);
      for (const i of order) {
        const name = handleNameFor(i, pt);
        if (name) {
          handleHitIndex = i;
          return name;
        }
      }
      return null;
    }

    function handleNameFor(index, pt) {
      const d = drawings[index];
      if (!d || d.locked || !isVisibleNow(d) || !onPane(d)) return null;

      const clickX = pointToX(pt);
      const clickY = priceToY(pt.price);
      if (clickX === null || clickY === null) return null;

      const checkHandle = (p) => {
        if (!p) return false;
        const hx = pointToX(p);
        const hy = priceToY(p.price);
        if (hx === null || hy === null) return false;
        return Math.hypot(clickX - hx, clickY - hy) <= handleHitR();
      };

      if (d.type === 'hline') {
        const hy = priceToY(d.price);
        if (hy !== null && Math.hypot(clickX - getRect().width / 2, clickY - hy) <= handleHitR()) return 'price';
      } else if (d.type === 'vline') {
        const hx = pointToX(d);
        if (hx !== null && Math.hypot(clickX - hx, clickY - getRect().height / 2) <= handleHitR()) return 'time';
      } else if (d.type === 'hray' || d.type === 'text') {
        if (checkHandle(d.p)) return 'p';
            } else if (d.type === 'rectangle') {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if (![x1, y1, x2, y2].every(isNum)) return null;
        for (const [n, hx, hy] of rectHandlePoints(x1, y1, x2, y2)) {
          if (Math.hypot(clickX - hx, clickY - hy) <= handleHitR()) return n;
        }
      } else if (d.type === 'long' || d.type === 'short') {
        const g = positionGeom(d);
        if (!g) return null;
        const hit = (hx, hy) => isNum(hy) && Math.hypot(clickX - hx, clickY - hy) <= handleHitR();
        if (hit(g.ax, g.yEntry)) return 'p1';          // dùng đúng đường kéo p1 cũ
        if (hit(g.bx, g.yEntry)) return 'ls:right';
        if (hit(g.ax, g.yTarget)) return 'ls:target';
        if (hit(g.ax, g.yStop)) return 'ls:stop';
      } else if (d.pts) {
        for (let k = 0; k < d.pts.length; k++) if (checkHandle(d.pts[k])) return 'v' + k;
      } else if (d.p3) {
        if (checkHandle(d.p1)) return 'p1';
        if (checkHandle(d.p2)) return 'p2';
        if (checkHandle(d.p3)) return 'p3';
      } else if (d.p1 && d.p2) {
        if (checkHandle(d.p1)) return 'p1';
        if (checkHandle(d.p2)) return 'p2';
      }
      return null;
    }

        // ===== Điểm neo kiểu TradingView =====
    const isNum = (v) => v !== null && v !== undefined && !Number.isNaN(v);

    function drawSquareHandle(x, y) {
      if (!isNum(x) || !isNum(y)) return;
      const s = isCoarsePointer() ? 18 : 12;
      ctx.save();
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x - s / 2, y - s / 2, s, s, 3);
      else ctx.rect(x - s / 2, y - s / 2, s, s);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#2962ff';
      ctx.lineWidth = 2;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.restore();
    }

    function shiftPointBy(pO, dx, dy) {
      const xO = pointToX(pO), yO = priceToY(pO.price);
      if (!isNum(xO) || !isNum(yO)) return pO;
      return { time: xToPointInfo(xO + dx).time, price: yToPrice(yO + dy) };
    }

    // Dời thời gian theo SỐ NẾN nhưng giữ phần lẻ bên trong nến (vẽ ở 5m, kéo ở 1h không mất giờ)
    function shiftTime(t, dx) {
      const l = timeToLogical(t);
      const x = pointToX({ time: t });
      if (l === null || !isNum(x)) return t;
      const to = chart.timeScale().coordinateToLogical(x + dx);
      if (to === null) return t;
      const bars = Math.round(to) - l;
      return bars ? logicalToTime(l + bars) + (t - logicalToTime(l)) : t;
    }

    // Long: SL phải dưới giá vào; Short: SL phải trên. Vẽ ngược thì tự lật lại
    function fixPosition(d) {
      if (d.type !== 'long' && d.type !== 'short') return d;
      const wrong = d.type === 'long' ? d.p2.price > d.p1.price : d.p2.price < d.p1.price;
      if (wrong) d.p2 = { ...d.p2, price: 2 * d.p1.price - d.p2.price };
      return d;
    }

    // Giữ Shift: khoá đường thẳng theo góc 0° / 45° / 90°
    const LINE_TOOLS = ['trendline', 'ray', 'extendedline', 'arrow'];
    function lockAngle(from, pt, e) {
      if (!e.shiftKey || !from) return pt;
      const x0 = pointToX(from), y0 = priceToY(from.price);
      const x = pointToX(pt), y = priceToY(pt.price);
      if (![x0, y0, x, y].every(isNum)) return pt;
      const a = Math.round(Math.atan2(y - y0, x - x0) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(x - x0, y - y0);
      if (Math.abs(Math.sin(a)) < 0.1) return { time: pt.time, price: from.price };
      if (Math.abs(Math.cos(a)) < 0.1) return { time: from.time, price: pt.price };
      return { time: xToPointInfo(x0 + len * Math.cos(a)).time, price: yToPrice(y0 + len * Math.sin(a)) };
    }

    // --- Hình chữ nhật: 4 góc + 4 cạnh ---
    function rectHandlePoints(x1, y1, x2, y2) {
      const L = Math.min(x1, x2), R = Math.max(x1, x2);
      const T = Math.min(y1, y2), B = Math.max(y1, y2);
      const mx = (L + R) / 2, my = (T + B) / 2;
      return [
        ['rect:LT', L, T, false], ['rect:RT', R, T, false],
        ['rect:LB', L, B, false], ['rect:RB', R, B, false],
        ['rect:T', mx, T, true], ['rect:B', mx, B, true],
        ['rect:L', L, my, true], ['rect:R', R, my, true],
      ];
    }

    // Điểm nào đang là trái/phải/trên/dưới (tính theo bản gốc lúc bắt đầu kéo)
    function rectSides(d) {
      const L = d.p1.time <= d.p2.time ? 'p1' : 'p2';
      const T = d.p1.price >= d.p2.price ? 'p1' : 'p2';
      return { L, R: L === 'p1' ? 'p2' : 'p1', T, B: T === 'p1' ? 'p2' : 'p1' };
    }

    function applyRectHandle(d, orig, name, pt) {
      if (!isNum(pt.time) || !isNum(pt.price)) return;
      const s = rectSides(orig);
      const key = name.slice(5);
      if (key.includes('L')) d[s.L] = { time: pt.time, price: d[s.L].price };
      if (key.includes('R')) d[s.R] = { time: pt.time, price: d[s.R].price };
      if (key.includes('T')) d[s.T] = { time: d[s.T].time, price: pt.price };
      if (key.includes('B')) d[s.B] = { time: d[s.B].time, price: pt.price };
    }

        // Tính TP + R:R thực tế (theo chế độ đang chọn)
    function longShortTarget(d) {
      const entry = d.p1.price, stop = d.p2.price;
      const long = d.type === 'long';
      const risk = long ? entry - stop : stop - entry;
      const free = d.lockRR === false && Number.isFinite(d.tpDist) && d.tpDist !== 0;
      const target = free
        ? entry + d.tpDist
        : (long ? entry + risk * (d.rr || 2) : entry - risk * (d.rr || 2));
      const rr = risk > 0 ? Math.round((Math.abs(target - entry) / risk) * 100) / 100 : (d.rr || 2);
      return { entry, stop, risk, target, rr, free };
    }

    // Bật/tắt chế độ R:R, giữ nguyên vị trí TP hiện tại khi chuyển
    function setLockRR(d, on) {
      const t = longShortTarget(d);
      if (on) {
        d.rr = Math.max(0.1, t.rr);
        d.lockRR = true;
      } else {
        d.tpDist = t.target - t.entry;
        d.lockRR = false;
      }
    }

        function positionGeom(d) {
      const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
      const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
      if (![x1, y1, x2, y2].every(isNum)) return null;
      const t = longShortTarget(d);
      const rx = Math.min(x1, x2), rw = Math.abs(x2 - x1) || 60;
      return {
        rr: t.rr, entry: t.entry, stop: t.stop, target: t.target,
        rx, rw,
        ax: x1,                         // đầu có điểm vào lệnh p1
        bx: x1 <= x2 ? rx + rw : rx,    // đầu đối diện (thuộc về p2)
        yEntry: y1, yStop: y2, yTarget: priceToY(t.target),
      };
    }

        function applyPositionHandle(d, orig, name, pt, e) {
      if (!isNum(pt.price)) return;
      // Chế độ R:R tắt mà chưa có khoảng cách TP: chốt từ vị trí TP hiện tại
      if (d.lockRR === false && !Number.isFinite(d.tpDist)) {
        d.tpDist = longShortTarget(orig).target - orig.p1.price;
      }
      const long = d.type === 'long';

      if (name === 'ls:stop') {                       // đổi SL
        if (long ? pt.price >= d.p1.price : pt.price <= d.p1.price) return;
        d.p2 = { time: d.p2.time, price: pt.price };

      } else if (name === 'ls:right') {               // đổi độ rộng (đầu đối diện luôn là p2)
        if (!isNum(pt.time)) return;
        d.p2 = { time: pt.time, price: d.p2.price };

      } else if (name === 'ls:target') {              // kéo TP
        const entry = orig.p1.price;
        if (d.lockRR === false) {
          const dist = pt.price - entry;
          if (long ? dist <= 0 : dist >= 0) return;
          d.tpDist = dist;
        } else {
          const risk = long ? entry - orig.p2.price : orig.p2.price - entry;
          if (risk <= 0) return;
          const rr = (long ? pt.price - entry : entry - pt.price) / risk;
          d.rr = Math.max(0.1, Math.round(rr * 100) / 100);
        }
      }
    }

    function findDrawingAt(pt) {
      if (allDrawingsHidden) return null;
      const x = pointToX(pt);
      const y = priceToY(pt.price);
      if (x === null || y === null) return null;

      for (let i = drawings.length - 1; i >= 0; i--) {
        const d = drawings[i];
        if (!isVisibleNow(d) || !onPane(d)) continue;
 
                if (d.type === 'rectangle') {
          if (i === selectedDrawingIndex) {
            // Đã chọn: cả phía trong cũng thuộc về hình
            const rx1 = pointToX(d.p1), ry1 = priceToY(d.p1.price);
            const rx2 = pointToX(d.p2), ry2 = priceToY(d.p2.price);
            if ([rx1, ry1, rx2, ry2].every(isNum) && boundsHit(x, y, [rx1, rx2], [ry1, ry2], hitTol())) return { index: i };
          } else if (outlineHit(d, x, y)) {
            return { index: i };               // Chưa chọn: chỉ chạm được nét viền
          }
          continue;
        }

        // Hình đã tắt nền: chỉ chọn được khi chạm trúng ĐƯỜNG BAO, không chọn khi chạm vào bên trong
        if (d.fill === false && ['rectangle', 'circle', 'triangle', 'channel'].includes(d.type)) {
          if (outlineHit(d, x, y)) return { index: i };
          continue;
        }

        if (d.type === 'hline') {
          const dy = priceToY(d.price);
          if (dy !== null && Math.abs(dy - y) < hitTol()) return { index: i };
          if (dy !== null && d.text && hitLineLabel(d, dy, x, y)) return { index: i };
        } else if (d.type === 'vline') {
          const dx_ = pointToX(d);
          if (dx_ !== null && Math.abs(dx_ - x) < hitTol()) return { index: i };

        } else if (d.type === 'hray') {
          const px = pointToX(d.p), py = priceToY(d.p.price);
          if (px !== null && py !== null && Math.abs(py - y) < hitTol() && x >= px - hitTol()) return { index: i };

        } else if (d.type === 'trendline' || d.type === 'ray' || d.type === 'extendedline' || d.type === 'arrow') {
          const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
          const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
          if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
            let sx = x1, sy = y1, ex = x2, ey = y2;
            if (d.type === 'ray') { const e_ = extendPointBeyond(x1, y1, x2, y2, EXTEND_FACTOR); ex = e_.x; ey = e_.y; }
            if (d.type === 'extendedline') {
              const a = extendPointBeyond(x2, y2, x1, y1, EXTEND_FACTOR);
              const b = extendPointBeyond(x1, y1, x2, y2, EXTEND_FACTOR);
              sx = a.x; sy = a.y; ex = b.x; ey = b.y;
            }
            if (distToSegment(x, y, sx, sy, ex, ey) < hitTol()) return { index: i };
          }

                } else if (d.type === 'fib') {
          const g = computeFib(d, false);
          if (g) {
            const tol = hitTol();
            let hit = false;
            // 1. Các đường mức (chỉ trong khoảng ngang của hình)
            if (x >= g.xl - tol && x <= g.xr + tol) {
              hit = g.rows.some((r) => Math.abs(r.y - y) <= tol);
            }
            // 2. Đường xu hướng nối 2 điểm neo
            if (!hit && g.cfg.showTrendline) {
              hit = distToSegment(x, y, g.x1, g.y1, g.x2, g.y2) <= tol;
            }
            if (hit) return { index: i };
          }

        } else if (d.type === 'long' || d.type === 'short') {
          const g = positionGeom(d);
          if (g) {
            const ys = [g.yEntry, g.yStop];
            if (isNum(g.yTarget)) ys.push(g.yTarget);
            if (boundsHit(x, y, [g.rx, g.rx + g.rw], ys, 8)) return { index: i };
          }
        } else if (d.type === 'circle') {
          const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
          const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
          if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
            if (boundsHit(x, y, [x1, x2], [y1, y2], 8)) return { index: i };
          }

          } else if (d.type === 'fibextension') {
  const g = computeFibExt(d, false);
  if (g) {
    const tol = hitTol();
    let hit = x >= g.xl - tol && x <= g.xr + tol && g.rows.some((r) => Math.abs(r.y - y) <= tol);
    if (!hit && g.cfg.showTrendline) {
      for (let k = 0; k < g.trendPts.length - 1 && !hit; k++) {
        const a = g.trendPts[k], b = g.trendPts[k + 1];
        hit = distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol;
      }
    }
    if (hit) return { index: i };
  }

} else if (d.type === 'triangle' || d.type === 'channel') {
          const pts = [d.p1, d.p2, d.p3].map((p) => ({ x: pointToX(p), y: priceToY(p.price) }));
          if (pts.every((p) => p.x !== null && p.y !== null)) {
            if (d.type === 'channel') { // thêm 2 góc của đường song song
              const [a, b, c] = pts;
              const off = c.y - (b.x === a.x ? a.y : a.y + ((c.x - a.x) / (b.x - a.x)) * (b.y - a.y));
              pts.push({ x: a.x, y: a.y + off }, { x: b.x, y: b.y + off });
            }
            if (boundsHit(x, y, pts.map((p) => p.x), pts.map((p) => p.y), 8)) return { index: i };
          }


        } else if (d.type === 'path') {
          const P = (d.pts || []).map((p) => ({ x: pointToX(p), y: priceToY(p.price) }));
          if (P.every((p) => p.x !== null && p.y !== null)) {
            for (let k = 0; k < P.length - 1; k++) {
              if (distToSegment(x, y, P[k].x, P[k].y, P[k + 1].x, P[k + 1].y) < hitTol()) return { index: i };
            }
          }

        } else if (d.type === 'text') {
          const tx = pointToX(d.p), ty = priceToY(d.p.price);
          if (tx !== null && ty !== null) {
            const m = textMetrics(d);
            const margin = 6;
            if (x >= tx - margin && x <= tx + m.w + margin && y >= ty - m.fs - margin && y <= ty - m.fs + m.h + margin) return { index: i };
          }
        }
      }
      return null;
    }

    // ===================== FLOATING TOOLBAR (giống TradingView: giữa-trên chart, kéo được) =====================
    let toolbarPos = null; // {left, top} sau khi người dùng kéo

    function hideToolbar() {
      if (toolbarEl) {
        toolbarEl.remove();
        toolbarEl = null;
      }
    }

    function placeToolbar() {
      if (!toolbarEl || !toolbarPos) return;
      toolbarEl.style.left = toolbarPos.left + 'px';
      toolbarEl.style.top = toolbarPos.top + 'px';
      toolbarEl.style.transform = 'none';
    }

    // Toolbar cố định một chỗ (như TradingView) nên không cần đổi vị trí theo hình
    function repositionToolbarOnly() {}

    function makeToolbarBtn(iconSvg, title, onClick, active) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dtv-tb-btn' + (active ? ' active' : '');
      btn.title = title;
      btn.innerHTML = iconSvg;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick(btn);
      });
      return btn;
    }

    function makeToolbarSep() {
      const s = document.createElement('div');
      s.className = 'dtv-tb-sep';
      return s;
    }

    function cloneDrawing(idx) {
      if (drawings[idx]) withPane(keyOfDrawing(drawings[idx]), () => cloneInPane(idx));
    }

    function cloneInPane(idx) {
      const src = drawings[idx];
      if (!src) return;
      const c = clone(src);
      delete c.locked;
      delete c.id;         // bản sao phải có id riêng, nếu không đồng bộ sẽ coi là 1 hình
      delete c.updatedAt;
      const shift = (p) => {
        const x = pointToX(p), y = priceToY(p.price);
        if (x === null || y === null || x === undefined || y === undefined) return p;
        const i = xToPointInfo(x + 20);
        return { logicalIndex: i.logicalIndex, time: i.time, price: yToPrice(y + 20) };
      };
      if (c.type === 'hline') {
        const y = priceToY(c.price);
        if (y !== null && y !== undefined) c.price = yToPrice(y + 20);
      } else if (c.type === 'vline') {
        const x = pointToX(c);
        if (x !== null && x !== undefined) { const i = xToPointInfo(x + 20); c.logicalIndex = i.logicalIndex; c.time = i.time; }
      } else if (c.pts) {
        c.pts = c.pts.map(shift);
      } else if (c.p) {
        c.p = shift(c.p);
      } else {
        ['p1', 'p2', 'p3'].forEach((k) => { if (c[k]) c[k] = shift(c[k]); });
      }
      drawings.push(c);
      selectedDrawingIndex = drawings.length - 1;
      showToolbar(selectedDrawingIndex);
      redraw();
      commitHistory();
    }

    function openBoxTextEditor(idx) {
      if (drawings[idx]) withPane(keyOfDrawing(drawings[idx]), () => boxTextInPane(idx));
    }

    function openTextEditor({ left, top, value, placeholder, onFinish }) {
  const wrap = document.createElement('div');
  wrap.className = 'dtv-te';
  const ta = document.createElement('textarea');
  ta.value = value || '';
  ta.placeholder = placeholder || 'Nhập chữ...';
  ta.rows = 1;
  ta.spellcheck = false;
  wrap.appendChild(ta);
  wrap.style.left = Math.max(4, Math.min(left, container.clientWidth - 200)) + 'px';
  wrap.style.top = Math.max(4, Math.min(top, container.clientHeight - 60)) + 'px';
  container.appendChild(wrap);

  // Tự co giãn theo nội dung (cao + rộng)
  const grow = () => {
    const longest = Math.max(...ta.value.split('\n').map((s) => s.length), 0);
    ta.style.width = Math.min(Math.max(longest + 3, 14), 60) + 'ch';
    ta.style.height = 'auto';
    const h = Math.min(ta.scrollHeight, 220);
    ta.style.height = h + 'px';
    ta.style.overflowY = ta.scrollHeight > 220 ? 'auto' : 'hidden';
  };
  ta.addEventListener('input', grow);
  setTimeout(() => { ta.focus(); ta.select(); grow(); }, 50);

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = ta.value;
    wrap.remove();
    onFinish(save, v);
  };

  ta.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.isComposing || ev.keyCode === 229) return;   // đang gõ Telex/VNI dở: không chốt
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); return; }
    if (ev.key !== 'Enter') return;
    // Máy tính: Enter = xong, Shift+Enter = xuống dòng.
    // Điện thoại/tablet: phím Enter của bàn phím = xuống dòng, chạm ra ngoài = xong.
    if (ev.ctrlKey || ev.metaKey || (!ev.shiftKey && !isCoarsePointer())) {
      ev.preventDefault();
      finish(true);
    }
  });
  ['pointerdown', 'mousedown', 'click', 'touchstart'].forEach((evt) => wrap.addEventListener(evt, (ev) => ev.stopPropagation()));
  ta.addEventListener('blur', () => finish(true));
}

    const cleanText = (v) => String(v).replace(/^\n+|\s+$/g, '');

    function openBoxTextEditor(idx) {
      if (drawings[idx]) withPane(keyOfDrawing(drawings[idx]), () => boxTextInPane(idx));
    }

    function boxTextInPane(idx) {
      const d = drawings[idx];
      if (!d || !['rectangle', 'hline', 'text'].includes(d.type)) return;
      let left, top;
      if (d.type === 'hline') {
        const y = priceToY(d.price);
        if (!isNum(y)) return;
        left = getRect().width / 2 - 110;
        top = pane.top + y - 60;
      } else if (d.type === 'text') {
        const x = pointToX(d.p), y = priceToY(d.p.price);
        if (!isNum(x) || !isNum(y)) return;
        left = x;
        top = pane.top + y - 20;
      } else {
        const x1 = pointToX(d.p1), y1 = priceToY(d.p1.price);
        const x2 = pointToX(d.p2), y2 = priceToY(d.p2.price);
        if (![x1, y1, x2, y2].every(isNum)) return;
        left = (x1 + x2) / 2 - 110;
        top = pane.top + (y1 + y2) / 2 - 20;
      }
      hideToolbar();
      openTextEditor({
        left, top, value: d.text || '',
        onFinish: (save, v) => {
          if (save) {
            const t = cleanText(v);
            if (t) d.text = t;
            else if (d.type !== 'text') delete d.text;
          }
          if (drawings[idx] === d) { selectedDrawingIndex = idx; showToolbar(idx); }
          redraw();
          if (save) rememberStyle(d);
        },
      });
    }
 
    function showToolbar(idx) {
      hideToolbar();
      const d = drawings[idx];
      if (!d) return;

      toolbarEl = document.createElement('div');
      toolbarEl.className = 'dtv-tb';
      ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu'].forEach((ev) =>
        toolbarEl.addEventListener(ev, (e) => e.stopPropagation())
      );

      // Tay nắm để kéo toolbar
      const grip = document.createElement('div');
      grip.className = 'dtv-tb-grip';
      grip.title = 'Kéo để di chuyển';
      grip.innerHTML = ICON.grip;
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const tr = toolbarEl.getBoundingClientRect();
        const cr = container.getBoundingClientRect();
        const offX = e.clientX - tr.left, offY = e.clientY - tr.top;
        const move = (ev) => {
          const w = toolbarEl ? toolbarEl.offsetWidth : 0;
          toolbarPos = {
            left: Math.max(0, Math.min(ev.clientX - cr.left - offX, cr.width - w)),
            top: Math.max(0, Math.min(ev.clientY - cr.top - offY, cr.height - 40)),
          };
          placeToolbar();
        };
        const up = () => {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
      });
      toolbarEl.appendChild(grip);
      toolbarEl.appendChild(makeToolbarSep());

      // Màu nét (Fib dùng màu riêng từng mức nên không hiện)
      if (!isFibType(d.type)) {
        const colorWrap = document.createElement('label');
        colorWrap.className = 'dtv-tb-color';
        colorWrap.title = 'Màu';
        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.value = hex6(d.color, '#f2a339');
        colorInput.addEventListener('input', () => { d.color = colorInput.value; redraw(); });
        colorInput.addEventListener('change', () => { d.color = colorInput.value; rememberStyle(d); });
        colorWrap.appendChild(colorInput);
        toolbarEl.appendChild(colorWrap);
      }

      // Độ dày nét
      if (d.type !== 'text') {
        const isFibT = isFibType(d.type);
        const cur = isFibT ? d.levelsWidth || 1 : d.width || 1.5;
        const widths = [0.5, 1, 1.5, 2, 3, 4];
        if (!widths.includes(cur)) widths.push(cur);
        const sel = document.createElement('select');
        sel.className = 'dtv-tb-select';
        sel.title = 'Độ dày nét';
        widths.sort((a, b) => a - b).forEach((w) => {
          const o = document.createElement('option');
          o.value = w;
          o.textContent = w + 'px';
          if (w === cur) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', () => {
          const v = parseFloat(sel.value);
          if (isFibT) d.levelsWidth = v; else d.width = v;
          redraw();
          rememberStyle(d);
        });
        toolbarEl.appendChild(sel);
        if (typeof SelectFix !== 'undefined') SelectFix.enhance(sel);
      }

      // Nét liền / nét đứt
      if (DASHED_STYLE_TOOLS.includes(d.type)) {
        const dashedNow = () => (d.type === 'hline' || d.type === 'vline' || d.type === 'hray' ? d.dashed !== false : !!d.dashed);
        toolbarEl.appendChild(
          makeToolbarBtn(dashedNow() ? ICON.dashed : ICON.solid, 'Nét liền / nét đứt', (btn) => {
            d.dashed = !dashedNow();
            btn.innerHTML = dashedNow() ? ICON.dashed : ICON.solid;
            redraw();
            rememberStyle(d);
          })
        );
      }

      if (d.type === 'path') {
        toolbarEl.appendChild(makeToolbarBtn(ICON.arrowEnd, 'Mũi tên ở điểm cuối', (btn) => {
          d.arrowEnd = d.arrowEnd === false;
          btn.classList.toggle('active', d.arrowEnd !== false);
          redraw();
          rememberStyle(d);
        }, d.arrowEnd !== false));
      }

      toolbarEl.appendChild(makeToolbarSep());

 
      // Bật / tắt nền (khi tắt chỉ còn đường bao quanh)
      if (FILL_TOOLS.includes(d.type)) {
        toolbarEl.appendChild(
          makeToolbarBtn(ICON.fill, 'Bật / tắt nền', (btn) => {
            d.fill = d.fill === false;
            btn.classList.toggle('active', d.fill !== false);
            redraw();
            rememberStyle(d);
          }, d.fill !== false)
        );
      }
 
            if (d.type === 'long' || d.type === 'short') {
        toolbarEl.appendChild(
          makeToolbarBtn(
            '<span style="font:700 11px sans-serif">R:R</span>',
            'Bật: kéo SL thì TP chạy theo R:R · Tắt: kéo SL/TP tự do',
            (btn) => {
              setLockRR(d, d.lockRR === false);
              btn.classList.toggle('active', d.lockRR !== false);
              redraw();
              rememberStyle(d);
            },
            d.lockRR !== false
          )
        );
      }

      // Viết chữ trong hình chữ nhật
      if (['rectangle', 'hline', 'text'].includes(d.type)) {
        toolbarEl.appendChild(makeToolbarBtn(ICON.textT, 'Viết / sửa chữ', () => openBoxTextEditor(idx), !!d.text));
      }
 
      // Cài đặt chi tiết (bánh răng)
      {
  const gearBtn = makeToolbarBtn(ICON.gear, 'Cài đặt chi tiết', () => openSettingsModal(idx));
  gearBtn.classList.add('dtv-gear');
  toolbarEl.appendChild(gearBtn);
}
      toolbarEl.appendChild(makeToolbarBtn(ICON.copy, 'Nhân bản', () => cloneDrawing(idx)));
      toolbarEl.appendChild(
        makeToolbarBtn(d.locked ? ICON.lock : ICON.unlock, d.locked ? 'Mở khoá' : 'Khoá vị trí', () => {
          d.locked = !d.locked;
          commitHistory();
          showToolbar(idx);
        }, !!d.locked)
      );
      toolbarEl.appendChild(
        makeToolbarBtn(ICON.trash, 'Xoá', () => {
          drawings.splice(idx, 1);
          selectedDrawingIndex = null;
          hideToolbar();
          redraw();
          commitHistory();
        })
      );

      container.appendChild(toolbarEl);
      placeToolbar();
    }

    // ===================== MODAL CÀI ĐẶT (Style / Coordinates / Visibility) =====================
    function getAnchorDefs(d) {
      if (d.type === 'path') return (d.pts || []).map((_, i) => ({ key: 'pts.' + i, label: 'Điểm ' + (i + 1), price: true, bar: true }));
      if (d.type === 'hline') return [{ key: 'self', label: 'Giá', price: true }];
      if (d.type === 'vline') return [{ key: 'self', label: 'Thanh nến', bar: true }];
      if (d.type === 'hray' || d.type === 'text') return [{ key: 'p', label: 'Điểm', price: true, bar: true }];
      if (d.type === 'long' || d.type === 'short') {
        return [
          { key: 'p1', label: 'Vào lệnh', price: true, bar: true },
          { key: 'p2', label: 'Dừng lỗ', price: true, bar: true },
        ];
      }
      if (d.p3) {
        return [
          { key: 'p1', label: 'Điểm 1', price: true, bar: true },
          { key: 'p2', label: 'Điểm 2', price: true, bar: true },
          { key: 'p3', label: 'Điểm 3', price: true, bar: true },
        ];
      }
      if (d.p1 && d.p2) {
        return [
          { key: 'p1', label: 'Điểm 1', price: true, bar: true },
          { key: 'p2', label: 'Điểm 2', price: true, bar: true },
        ];
      }
      return [];
    }

    function renderFibStyleHTML(cfg) {
      const levelItems = (cfg.levels || [])
        .map(
          (l) => `
        <div class="dtv-fib-item">
          <input type="checkbox" class="fib-chk" ${l.enabled ? 'checked' : ''}>
          <input type="number" step="any" class="fib-val" value="${esc(l.level)}">
          <input type="color" class="fib-col" value="${hex6(l.color, '#787b86')}">
        </div>`
        )
        .join('');

      return `
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fTrend" ${cfg.showTrendline ? 'checked' : ''}><span>Trend line</span></label>
          <div class="dtv-ctrls">
            <input type="color" id="fTrendColor" class="dtv-color" value="${hex6(cfg.trendColor, '#787b86')}">
            ${selectHTML('fTrendStyle', LINE_STYLES, cfg.trendStyle)}
          </div>
        </div>
        <div class="dtv-modal-row">
          <span>Levels line</span>
          <div class="dtv-ctrls">
            ${selectHTML('fLevelsWidth', [0.5, 1, 1.5, 2, 2.5, 3, 4].map((n) => [n, n + 'px']), cfg.levelsWidth)}
            ${selectHTML('fLevelsStyle', LINE_STYLES, cfg.levelsStyle)}
          </div>
        </div>
        <div class="dtv-modal-row">
          <span>Extend</span>
          <div class="dtv-ctrls">
            ${selectHTML('fExtend', [['none', "Don't extend"], ['left', 'Extend left'], ['right', 'Extend right'], ['both', 'Extend both']], cfg.extend)}
          </div>
        </div>
        <div class="dtv-modal-sep"></div>
        <div class="dtv-modal-grid-2">${levelItems}</div>
        <div class="dtv-modal-sep"></div>
        <div class="dtv-modal-row">
          <span>Use one color</span>
          <div class="dtv-ctrls"><input type="color" id="fOneColor" class="dtv-color" value="#2962ff"></div>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fBg" ${cfg.bg ? 'checked' : ''}><span>Background</span></label>
          <div class="dtv-ctrls">
            <input type="range" id="fBgOpacity" class="dtv-range" min="0" max="100" value="${Math.round(cfg.bgOpacity * 100)}">
          </div>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fReverse" ${cfg.reverse ? 'checked' : ''}><span>Reverse</span></label>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fPrices" ${cfg.showPrices ? 'checked' : ''}><span>Prices</span></label>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fLevels" ${cfg.showLevels ? 'checked' : ''}><span>Levels</span></label>
          <div class="dtv-ctrls">${selectHTML('fLevelsMode', [['values', 'Values'], ['percents', 'Percents']], cfg.levelsMode)}</div>
        </div>
        <div class="dtv-modal-row">
          <span>Labels</span>
          <div class="dtv-ctrls">
            ${selectHTML('fLabelH', [['left', 'Left'], ['right', 'Right']], cfg.labelH)}
            ${selectHTML('fLabelV', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], cfg.labelV)}
          </div>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="fShowText" ${cfg.showText ? 'checked' : ''}><span>Text</span></label>
          <div class="dtv-ctrls">
            <input type="text" id="fText" class="dtv-input" style="width:120px" value="${esc(cfg.text)}" placeholder="Nội dung...">
          </div>
        </div>
        <div class="dtv-modal-row">
          <span></span>
          <div class="dtv-ctrls">
            ${selectHTML('fTextH', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], cfg.textH)}
            ${selectHTML('fTextV', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], cfg.textV)}
          </div>
        </div>
        <div class="dtv-modal-row">
          <span>Font size</span>
          <div class="dtv-ctrls">${selectHTML('fFontSize', [8, 9, 10, 11, 12, 14, 16, 20].map((n) => [n, n]), cfg.fontSize)}</div>
        </div>
      `;
    }

    function renderGeneralStyleHTML(d) {
      const opacityPct = Math.round((d.opacity === undefined ? 1 : d.opacity) * 100);
      let html = '';

      if (d.type === 'text') {
        html += `
          <div class="dtv-modal-row" style="align-items:flex-start">
            <span>Nội dung</span>
            <textarea id="gText" class="dtv-input" style="width:240px" rows="3">${esc(d.text)}</textarea>
          </div>`;
      }

      html += `
        <div class="dtv-modal-row">
          <span>Màu sắc</span>
          <div class="dtv-ctrls"><input type="color" id="gColor" class="dtv-color" value="${hex6(d.color, '#f2a339')}"></div>
        </div>
        <div class="dtv-modal-row">
          <span>Độ mờ</span>
          <div class="dtv-ctrls"><input type="range" id="gOpacity" class="dtv-range" min="10" max="100" value="${opacityPct}"></div>
        </div>`;

      if (d.type !== 'text') {
        html += `
        <div class="dtv-modal-row">
          <span>Độ dày</span>
          <div class="dtv-ctrls">${selectHTML('gWidth', [0.5, 1, 1.5, 2, 2.5, 3, 4].map((n) => [n, n + 'px']), d.width || 1.5)}</div>
        </div>`;
      }

      if (DASHED_STYLE_TOOLS.includes(d.type)) {
        const isDashed = d.type === 'hline' || d.type === 'vline' || d.type === 'hray' ? d.dashed !== false : !!d.dashed;
        html += `
        <div class="dtv-modal-row">
          <span>Kiểu nét</span>
          <div class="dtv-ctrls">${selectHTML('gDash', [['solid', 'Nét liền'], ['dashed', 'Nét đứt']], isDashed ? 'dashed' : 'solid')}</div>
        </div>`;
      }
      if (FILL_TOOLS.includes(d.type)) {
        html += `
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="gFill" ${d.fill !== false ? 'checked' : ''}><span>Tô nền bên trong hình (tắt = chỉ còn đường bao)</span></label>
        </div>`;
      }
 
            if (d.type === 'text') {
        html += `
        <div class="dtv-modal-row"><span>Cỡ chữ</span>
          <div class="dtv-ctrls">
            ${selectHTML('gTxSize', [10, 11, 12, 13, 14, 16, 18, 20, 24, 32, 48].map((n) => [n, n]), d.fontSize || 13)}
            <label class="dtv-check"><input type="checkbox" id="gTxBold" ${d.bold ? 'checked' : ''}><span><b>B</b></span></label>
            <label class="dtv-check"><input type="checkbox" id="gTxItalic" ${d.italic ? 'checked' : ''}><span><i>I</i></span></label>
          </div>
        </div>
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="gTxBg" ${d.bgOn ? 'checked' : ''}><span>Nền sau chữ</span></label>
          <div class="dtv-ctrls"><input type="color" id="gTxBgColor" class="dtv-color" value="${hex6(d.bgColor, '#2962ff')}"></div>
        </div>`;
      }
      if (d.type === 'path') {
        html += `<div class="dtv-modal-row"><label class="dtv-check"><input type="checkbox" id="gArrow" ${d.arrowEnd !== false ? 'checked' : ''}><span>Mũi tên ở điểm cuối</span></label></div>`;
      }
      if (d.type === 'rectangle' || d.type === 'hline') {
        html += `
        <div class="dtv-modal-sep"></div>
        <div class="dtv-modal-row"><span>${d.type === 'hline' ? 'Chữ trên đường (luôn hiện khi kéo chart)' : 'Chữ trong hình'}</span></div>
        <textarea id="gBoxText" class="dtv-input" placeholder="Nhập chữ...">${esc(d.text || '')}</textarea>
        <div class="dtv-modal-row">
          <span>Màu chữ</span>
          <div class="dtv-ctrls"><input type="color" id="gBoxColor" class="dtv-color" value="${hex6(d.textColor || d.color, '#f2a339')}"></div>
        </div>
        <div class="dtv-modal-row">
          <span>Cỡ chữ</span>
          <div class="dtv-ctrls">
            ${selectHTML('gBoxSize', [10, 11, 12, 14, 16, 18, 20, 24, 32].map((n) => [n, n]), d.fontSize || 12)}
            <label class="dtv-check"><input type="checkbox" id="gBoxBold" ${d.bold ? 'checked' : ''}><span><b>B</b></span></label>
            <label class="dtv-check"><input type="checkbox" id="gBoxItalic" ${d.italic ? 'checked' : ''}><span><i>I</i></span></label>
          </div>
        </div>
        <div class="dtv-modal-row">
          <span>Căn chữ</span>
          <div class="dtv-ctrls">
            ${selectHTML('gBoxH', [['left', 'Trái'], ['center', 'Giữa'], ['right', 'Phải']], d.textH || 'center')}
            ${selectHTML('gBoxV', [['top', 'Trên'], ['middle', 'Giữa'], ['bottom', 'Dưới']], d.textV || (d.type === 'hline' ? 'top' : 'middle'))}
          </div>
        </div>`;
      }
 
            if (d.type === 'long' || d.type === 'short') {
        html += `
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" id="gLockRR" ${d.lockRR !== false ? 'checked' : ''}><span>Theo tỷ lệ R:R cài sẵn (kéo SL thì TP chạy theo)</span></label>
        </div>`;
      }

      return html;
    }

    function renderCoordinatesHTML(d) {
      const defs = getAnchorDefs(d);
      const toInput = (t) => (typeof t === 'number' && Number.isFinite(t) ? new Date(t * 1000).toISOString().slice(0, 16) : '');
      let html = defs
        .map((a) => {
          const target = anchorTarget(d, a.key);
          if (!target) return '';
          if ((target.time === undefined || target.time === null) && target.logicalIndex !== undefined && target.logicalIndex !== null) {
            target.time = logicalToTime(target.logicalIndex); // hình cũ chỉ có số nến
          }
          return `
          <div class="dtv-modal-row">
            <span>${a.label}</span>
            <div class="dtv-ctrls">
              ${a.price ? `<label class="dtv-mini">Giá <input type="number" step="any" class="dtv-input coord" data-key="${a.key}" data-field="price" value="${esc(target.price)}"></label>` : ''}
              ${a.bar ? `<label class="dtv-mini">Thời gian (UTC) <input type="datetime-local" class="dtv-input coord" data-key="${a.key}" data-field="time" value="${toInput(target.time)}"></label>` : ''}
            </div>
          </div>`;
        })
        .join('');

      if (d.type === 'long' || d.type === 'short') {
        html += `
          <div class="dtv-modal-row">
            <span>Tỷ lệ R:R</span>
            <div class="dtv-ctrls"><label class="dtv-mini">1 : <input type="number" step="any" min="0.1" id="coordRR" class="dtv-input" value="${esc(longShortTarget(d).rr)}"></label></div>
          </div>`;
      }
      return html || '<div class="dtv-modal-row"><span>Hình này không có toạ độ để chỉnh.</span></div>';
    }

    function renderVisibilityHTML(d) {
      if (!Array.isArray(timeframes) || typeof getTimeframe !== 'function') {
        return '<div class="dtv-modal-row"><span>Hình vẽ hiển thị trên mọi khung thời gian.</span></div>';
      }
      const active = Array.isArray(d.tfs) ? d.tfs : timeframes;
      return timeframes
        .map(
          (tf) => `
        <div class="dtv-modal-row">
          <label class="dtv-check"><input type="checkbox" class="tf-chk" value="${esc(tf)}" ${active.includes(tf) ? 'checked' : ''}><span>${esc(tf)}</span></label>
        </div>`
        )
        .join('');
    }

    function openSettingsModal(idx) {
      const d = drawings[idx];
      if (!d) return;
      hideToolbar();

      const isFib = isFibType(d.type);
      const cfg = isFib ? computeFibCfg(d) : null;

      const backdrop = document.createElement('div');
      backdrop.className = 'dtv-modal-backdrop';
      backdrop.innerHTML = `
        <div class="dtv-modal">
          <div class="dtv-modal-header">
            <span class="dtv-modal-title">${esc(TOOL_DISPLAY_NAMES[d.type] || 'Cài đặt đường vẽ')}</span>
            <button type="button" class="dtv-modal-close">×</button>
          </div>
          <div class="dtv-modal-tabs">
            <button type="button" class="dtv-modal-tab active" data-tab="style">Style</button>
            <button type="button" class="dtv-modal-tab" data-tab="coordinates">Coordinates</button>
            <button type="button" class="dtv-modal-tab" data-tab="visibility">Visibility</button>
          </div>
          <div class="dtv-modal-body">
            <div class="tab-pane" id="pane-style">${isFib ? renderFibStyleHTML(cfg) : renderGeneralStyleHTML(d)}</div>
            <div class="tab-pane" id="pane-coordinates" style="display:none;">${renderCoordinatesHTML(d)}</div>
            <div class="tab-pane" id="pane-visibility" style="display:none;">${renderVisibilityHTML(d)}</div>
          </div>
          <div class="dtv-modal-footer">
            <div>
              ${isFib ? `<select id="fTemplate" class="dtv-select">
                <option value="">Template</option>
                <option value="save">Lưu làm mặc định</option>
                <option value="reset">Đặt lại mặc định</option>
              </select>` : ''}
            </div>
            <div class="dtv-modal-btn-group">
              <button type="button" class="dtv-modal-btn cancel" id="modalCancel">Huỷ</button>
              <button type="button" class="dtv-modal-btn primary" id="modalOk">Ok</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(backdrop);
      if (typeof SelectFix !== 'undefined') SelectFix.attach(backdrop); 

      const q = (sel) => backdrop.querySelector(sel);
      const qa = (sel) => Array.from(backdrop.querySelectorAll(sel));

      // Tabs
      const tabs = qa('.dtv-modal-tab');
      tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
          tabs.forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          qa('.tab-pane').forEach((p) => { p.style.display = 'none'; });
          q(`#pane-${tab.dataset.tab}`).style.display = '';
        });
      });

      // Use one color -> đổi toàn bộ màu các mức
      if (isFib) {
        q('#fOneColor').addEventListener('input', (e) => {
          qa('.fib-col').forEach((c) => { c.value = e.target.value; });
        });
      }

      const closeModal = () => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        if (drawings[idx] === d) {
          selectedDrawingIndex = idx;
          showToolbar(idx);
        }
        redraw();
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closeModal(); }
      };
      document.addEventListener('keydown', onKey, true);
      backdrop.addEventListener('keydown', (e) => e.stopPropagation());
      backdrop.addEventListener('pointerdown', (e) => e.stopPropagation());
      backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
      q('.dtv-modal-close').addEventListener('click', closeModal);
      q('#modalCancel').addEventListener('click', closeModal);

      // Gom giá trị của form Fib vào object đích (hình vẽ hoặc template)
      const collectFibInto = (t) => {
        t.showTrendline = q('#fTrend').checked;
        t.trendColor = q('#fTrendColor').value;
        t.trendStyle = q('#fTrendStyle').value;
        t.levelsWidth = parseFloat(q('#fLevelsWidth').value) || 1;
        t.levelsStyle = q('#fLevelsStyle').value;
        t.extend = q('#fExtend').value;
        t.levels = qa('.dtv-fib-item')
          .map((item) => ({
            level: parseFloat(item.querySelector('.fib-val').value),
            color: item.querySelector('.fib-col').value,
            enabled: item.querySelector('.fib-chk').checked,
          }))
          .filter((l) => Number.isFinite(l.level));
        t.bg = q('#fBg').checked;
        t.bgOpacity = parseInt(q('#fBgOpacity').value, 10) / 100;
        t.reverse = q('#fReverse').checked;
        t.showPrices = q('#fPrices').checked;
        t.showLevels = q('#fLevels').checked;
        t.levelsMode = q('#fLevelsMode').value;
        t.labelH = q('#fLabelH').value;
        t.labelV = q('#fLabelV').value;
        t.showText = q('#fShowText').checked;
        t.text = q('#fText').value;
        t.textH = q('#fTextH').value;
        t.textV = q('#fTextV').value;
        t.fontSize = parseInt(q('#fFontSize').value, 10) || 10;
      };

      if (isFib) {
        q('#fTemplate').addEventListener('change', (e) => {
          const action = e.target.value;
          e.target.value = '';
          if (action === 'save') {
            const t = {};
            collectFibInto(t);
            delete t.text; // chữ ghi chú là riêng từng hình
            setToolStyle(d.type, t);                       // <-- d.type thay vì 'fib'
} else if (action === 'reset') {
  resetToolStyles(d.type);                       // <-- d.type
  Object.assign(d, fibBaseFor(d.type));
            commitHistory();
            backdrop.remove();
            document.removeEventListener('keydown', onKey, true);
            redraw();
            openSettingsModal(idx);
          }
        });
      }

      q('#modalOk').addEventListener('click', () => {
        // Style
        if (isFib) {
          collectFibInto(d);
        } else {
          d.color = q('#gColor').value;
          d.opacity = parseInt(q('#gOpacity').value, 10) / 100;
          if (q('#gWidth')) d.width = parseFloat(q('#gWidth').value) || d.width;
          if (q('#gDash')) d.dashed = q('#gDash').value === 'dashed';
          if (q('#gText')) {
            const v = q('#gText').value.trim();
            if (v) d.text = v;
          }
        }

        // Nền + chữ trong hình chữ nhật
        if (q('#gFill')) d.fill = q('#gFill').checked;
        if (q('#gArrow')) d.arrowEnd = q('#gArrow').checked;
        if (q('#gBoxText')) {
          const txt = q('#gBoxText').value;
          if (txt.trim()) d.text = txt; else delete d.text;
          d.fontSize = parseInt(q('#gBoxSize').value, 10) || 12;
          d.bold = q('#gBoxBold').checked;
          d.italic = q('#gBoxItalic').checked;
          d.textH = q('#gBoxH').value;
          d.textV = q('#gBoxV').value;
          const tc = q('#gBoxColor').value;
          if (tc.toLowerCase() === hex6(d.color, '#f2a339').toLowerCase()) delete d.textColor; else d.textColor = tc;
        }
 
          if (q('#gTxSize')) {
          d.fontSize = parseInt(q('#gTxSize').value, 10) || 13;
          d.bold = q('#gTxBold').checked;
          d.italic = q('#gTxItalic').checked;
          d.bgOn = q('#gTxBg').checked;
          d.bgColor = q('#gTxBgColor').value;
        }
        // Coordinates (chỉ ghi đè ô nào người dùng đã sửa)
                qa('.coord').forEach((input) => {
          if (input.value === input.defaultValue) return; // chỉ ghi đè ô người dùng đã sửa
          const target = anchorTarget(d, input.dataset.key);
          if (!target) return;
          if (input.dataset.field === 'time') {
            const ms = Date.parse(input.value + ':00Z');
            if (!Number.isFinite(ms)) return;
            const sec = ms / 1000;
            const l = timeToLogical(sec);
            target.time = l === null ? sec : logicalToTime(l); // tự dính về nến chứa mốc giờ đó
            delete target.logicalIndex;
          } else {
            const v = parseFloat(input.value);
            if (Number.isFinite(v)) target[input.dataset.field] = v;
          }
        });
          if (q('#gLockRR')) {
          const on = q('#gLockRR').checked;
          if (on !== (d.lockRR !== false)) setLockRR(d, on);
        }
        const rrInput = q('#coordRR');
        if (rrInput && rrInput.value !== rrInput.defaultValue) {   // chỉ khi người dùng thật sự sửa R:R
          const rr = parseFloat(rrInput.value);
          if (Number.isFinite(rr) && rr > 0) { d.rr = rr; d.lockRR = true; }
        }

        // Visibility theo khung thời gian
        const tfChecks = qa('.tf-chk');
        if (tfChecks.length) {
          const picked = tfChecks.filter((c) => c.checked).map((c) => c.value);
          if (picked.length === tfChecks.length || picked.length === 0) delete d.tfs;
          else d.tfs = picked;
        }

        fixPosition(d);

        // Nhớ style này cho các hình mới cùng loại
        rememberStyle(d);
        closeModal();
      });
    }

    // Lấy cấu hình Fib hiện tại của hình (đã điền mặc định cho hình cũ)
function computeFibCfg(d) {
  return { ...fibBaseFor(d.type), ...clone(d) };
}

    // ===================== NHẬP GHI CHÚ =====================
    function openTextInputAt(screenXY, pt) {
      const textPane = pane.key;
      openTextEditor({
        left: screenXY.x, top: screenXY.y, value: '',
        onFinish: (save, v) => {
          const t = cleanText(v);
          if (save && t) {
            withPane(textPane, () => drawings.push(newDrawing('text', { text: t, p: pt })));
            redraw();
          }
          returnToCursorAfterDraw();
        },
      });
    }
        // ===================== VẼ CẢM ỨNG KIỂU TRADINGVIEW MOBILE =====================
    const TOUCH_MOVE_THRESHOLD = 8; // px: kéo ít hơn mức này vẫn tính là "chạm"
    let touchCursor = null;         // {x, y} vị trí crosshair (toạ độ canvas)
    let touchAnchors = [];          // các điểm neo đã chốt
    let touchGesture = null;        // thao tác ngón tay đang diễn ra

    const isCoarsePointer = () => !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const isTouchDrawing = (e) => e.pointerType === 'touch' && currentTool !== 'cursor' && currentTool !== 'eraser';
    const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    function resolveTouchCursor() {
      usePaneAt(touchCursor.y);
      const y = clampY(touchCursor.y - pane.top);
      if (gestureKey()) touchCursor.y = pane.top + y;   // đang vẽ dở: giữ crosshair trong pane
      return resolveMagnet(touchCursor.x, y, getMagnetMode());
    }

    function touchPoint() {
      const r = resolveTouchCursor();
      const info = xToPointInfo(r.x);
      return { logicalIndex: info.logicalIndex, time: info.time, price: r.price };
    }

    function syncTouchHover() {
      if (!touchCursor) return;
      const r = resolveTouchCursor();
      hoverPoint = { x: r.x, y: r.y + pane.top, price: r.price, snapped: r.snapped, key: pane.key };
    }

    function resetTouchDrawing() {
      touchCursor = null;
      touchAnchors = [];
      touchGesture = null;
      pendingThirdPoint = null;
    }

    function makeSingleAnchor(tool, pt) {
      if (tool === 'hline') return newDrawing('hline', { price: pt.price }, { dashed: true });
      if (tool === 'vline') return newDrawing('vline', { logicalIndex: pt.logicalIndex, time: pt.time }, { dashed: true });
      return newDrawing('hray', { p: pt }, { dashed: true });
    }

    function updateTouchPreview() {
      previewDrawing = null;
      if (!touchCursor) return;
      const pt = touchPoint();
      if (pt.price === null || pt.price === undefined || Number.isNaN(pt.price)) return;
      if (pendingThirdPoint) {
        previewDrawing = { ...pendingThirdPoint, p3: pt };
      } else if (currentTool === 'path' && pathPts.length) {
        previewDrawing = makePath([...pathPts, { time: pt.time, price: pt.price }]);
      } else if (touchAnchors.length === 1 &&
                 (TWO_ANCHOR_TOOLS.includes(currentTool) || THREE_ANCHOR_TOOLS.includes(currentTool))) {
        previewDrawing = newDrawing(currentTool, { p1: touchAnchors[0], p2: pt });
      } else if (SINGLE_ANCHOR_TOOLS.includes(currentTool)) {
        previewDrawing = makeSingleAnchor(currentTool, pt);
      }
    }

    // Chạm (không kéo) = chốt 1 điểm tại crosshair
    function touchConfirmPoint() {
      const pt = touchPoint();
      if (pt.price === null || pt.price === undefined || Number.isNaN(pt.price)) return;
      const tool = currentTool;

      if (tool === 'alert') {
        if (pane.key !== 'main') return;
        if (onAlertRequested) onAlertRequested(pt.price);
        returnToCursorAfterDraw();
        return;
      }
      if (tool === 'text') {
        openTextInputAt({ x: touchCursor.x, y: touchCursor.y }, pt);
        return;
      }
      if (tool === 'path') { addPathPoint(pt); return; }
      if (SINGLE_ANCHOR_TOOLS.includes(tool)) {
        drawings.push(makeSingleAnchor(tool, pt));
        previewDrawing = null;
        redraw();
        returnToCursorAfterDraw();
        return;
      }
      // Điểm thứ 3 của tam giác / kênh / fib extension
      if (pendingThirdPoint) {
        drawings.push({ ...pendingThirdPoint, p3: pt });
        pendingThirdPoint = null;
        previewDrawing = null;
        redraw();
        returnToCursorAfterDraw();
        return;
      }
      // Công cụ 2-3 điểm
      if (touchAnchors.length === 0) {
        anchorKey = pane.key;
        touchAnchors = [pt];
        return;
      }
      const p1 = touchAnchors[0];
      if (TWO_ANCHOR_TOOLS.includes(tool)) {
        if (tool === 'measure') {
          measureShape = { type: 'measure', p1, p2: pt, pane: pane.key };
          touchAnchors = [];
          previewDrawing = null;
          redraw();
          returnToCursorAfterDraw();
          return;
        }
        const extra = {};
        if (tool === 'long' || tool === 'short') extra.rr = 2;
        if (tool === 'fib') Object.assign(extra, clone({ ...FIB_DEFAULTS, levels: DEFAULT_FIB_LEVELS }));
        drawings.push(fixPosition(newDrawing(tool, { p1, p2: pt }, { dashed: false, ...extra })));
        previewDrawing = null;
        redraw();
        returnToCursorAfterDraw();
      } else if (THREE_ANCHOR_TOOLS.includes(tool)) {
        pendingThirdPoint = newDrawing(tool, { p1, p2: pt }, { dashed: false });
        touchAnchors = [];
      }
    }

    function touchDown(e) {
      if (!touchCursor) {
        const { width, height } = getPlot();
        touchCursor = { x: width / 2, y: height / 2 };
      }
      touchGesture = { sx: e.clientX, sy: e.clientY, cx: touchCursor.x, cy: touchCursor.y, moved: false };
      canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    }

    function touchMove(e) {
      if (!touchGesture || !touchCursor) return;
      const dx = e.clientX - touchGesture.sx;
      const dy = e.clientY - touchGesture.sy;
      if (!touchGesture.moved && Math.hypot(dx, dy) < TOUCH_MOVE_THRESHOLD) return;
      touchGesture.moved = true;
      const { width, height } = getPlot();
      touchCursor = { x: clampNum(touchGesture.cx + dx, 0, width), y: clampNum(touchGesture.cy + dy, 0, height) };
      syncTouchHover();
      updateTouchPreview();
      redraw();
    }

    function touchUp(e) {
      const g = touchGesture;
      if (g) touchMove(e); // áp vị trí cuối cùng của ngón tay
      touchGesture = null;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* bỏ qua */ }
      if (g && !g.moved && touchCursor) touchConfirmPoint();
      updateTouchPreview();
      redraw();
    }
    // ===================== SỰ KIỆN CON TRỎ =====================
    function onPointerDown(e) {
      if (e.isPrimary === false || e.button > 0) return;  // bỏ chuột phải/giữa và ngón thứ 2
      lastActiveCanvas = canvas;
      wasTouch = e.pointerType === 'touch';
      if (isTouchDrawing(e)) { touchDown(e); return; }      // <-- THÊM
      if (pendingThirdPoint) {
        const pt = pointFromEvent(e, true);
        if (pt.price !== null && pt.price !== undefined) {
          drawings.push({ ...pendingThirdPoint, p3: pt });
          pendingThirdPoint = null;
          previewDrawing = null;
          redraw();
          returnToCursorAfterDraw();
        }
        return;
      }

      const pt = pointFromEvent(e, currentTool !== 'cursor' && currentTool !== 'eraser');

      if (currentTool === 'cursor') {
        dragPointer = getScreenXY(e);          // <-- THÊM
        const handleName = findHandleAt(pt);
          if (handleName) {
          const hi = handleHitIndex;
          if (selectedDrawingIndex !== hi) {
          selectedDrawingIndex = hi;
          showToolbar(hi);
          }
          isDraggingHandle = true;
          draggedHandleName = handleName;
          draggedDrawingIndex = hi;
          draggedDrawingOriginal = clone(drawings[hi]);
          dragStartPixel = { x: e.clientX, y: e.clientY };
          canvas.setPointerCapture(e.pointerId);
          e.stopPropagation();
          e.preventDefault();
          redraw();                            // <-- THÊM
          return;
        }

        const match = findDrawingAt(pt);
        if (match !== null) {
          selectedDrawingIndex = match.index;
          showToolbar(match.index);
          if (!drawings[match.index].locked) {
            isDraggingShape = true;
            draggedDrawingIndex = match.index;
            draggedDrawingOriginal = clone(drawings[match.index]);
            dragStartPixel = { x: e.clientX, y: e.clientY };
            canvas.setPointerCapture(e.pointerId);
          }
          e.stopPropagation();
          e.preventDefault();
        } else {
          selectedDrawingIndex = null;
          hideToolbar();
        }
        redraw();
        return;
      }

      if (currentTool === 'eraser') {
        const match = findDrawingAt(pt);
        if (match !== null && !drawings[match.index].locked) {
          drawings.splice(match.index, 1);
          redraw();
          commitHistory();
        }
        return;
      }

      if (e.pointerType === 'touch' && (SINGLE_ANCHOR_TOOLS.includes(currentTool) || currentTool === 'alert' || currentTool === 'text')) {
        pendingTouchPlacement = currentTool;
        canvas.setPointerCapture(e.pointerId);
        return;
      }

      if (currentTool === 'path') { addPathPoint(pt); return; }
      if (currentTool === 'measure') measureShape = null;
      if (currentTool === 'alert') {
        if (pt.price === null || pt.price === undefined || Number.isNaN(pt.price) || pane.key !== 'main') return;
        if (onAlertRequested) onAlertRequested(pt.price);
        returnToCursorAfterDraw();
        return;
      }

      if (currentTool === 'text') {
        e.preventDefault();
        e.stopPropagation();
        openTextInputAt(getScreenXY(e), pt);
        return;
      }

      if (currentTool === 'hline') {
        if (pt.price === null || pt.price === undefined) return;
        drawings.push(newDrawing('hline', { price: pt.price }, { dashed: true }));
        redraw();
        returnToCursorAfterDraw();
        return;
      }
      if (currentTool === 'vline') {
        drawings.push(newDrawing('vline', { logicalIndex: pt.logicalIndex, time: pt.time }, { dashed: true }));
        redraw();
        returnToCursorAfterDraw();
        return;
      }
      if (currentTool === 'hray') {
        if (pt.price === null || pt.price === undefined) return;
        drawings.push(newDrawing('hray', { p: pt }, { dashed: true }));
        redraw();
        returnToCursorAfterDraw();
        return;
      }

      canvas.setPointerCapture(e.pointerId);
      if (awaitingSecondClick && dragStart) return;   // giữ điểm đầu, chờ nhả để chốt điểm cuối
      awaitingSecondClick = false;
      downPixel = { x: e.clientX, y: e.clientY };
      anchorKey = pane.key;
      dragStart = pt;
    }

    let moveRafPending = false;
    let moveRafId = 0;
    let latestMoveEvent = null;

    function onPointerMove(e) {
      latestMoveEvent = e;
      if (moveRafPending) return;
      moveRafPending = true;
      moveRafId = requestAnimationFrame(() => {
        moveRafPending = false;
        handlePointerMove(latestMoveEvent);
      });
    }

    // Xử lý nốt cú di chuyển đang chờ trước khi nhấc tay
    function flushMove() {
      if (!moveRafPending) return;
      cancelAnimationFrame(moveRafId);
      moveRafPending = false;
      handlePointerMove(latestMoveEvent);
    }

    function handlePointerMove(e) {
      if (isTouchDrawing(e)) { touchMove(e); return; }      // <-- THÊM
      const wantMagnet = (currentTool !== 'cursor' && currentTool !== 'eraser') || isDraggingHandle;
      const { x, y } = getScreenXY(e);
      dragPointer = { x, y };                  // <-- THÊM
      const pt = pointFromEvent(e, wantMagnet);   // chọn pane trước
      const r = resolveMagnet(x, clampY(y - pane.top), wantMagnet ? effectiveMagnet(e) : 'off');
      hoverPoint = { x: r.x, y: r.y + pane.top, price: r.price, snapped: r.snapped, key: pane.key };

      if (e.pointerType === 'touch' && currentTool !== 'cursor') {
        const rect = canvas.getBoundingClientRect();
        touchRawPoint = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      } else {
        touchRawPoint = null;
      }

      if (currentTool === 'path' && pathPts.length) {
        previewDrawing = makePath([...pathPts, { time: pt.time, price: pt.price }]);
        redraw();
        return;
      }

      if (pendingThirdPoint) {
        previewDrawing = { ...pendingThirdPoint, p3: pt };
        redraw();
        return;
      }

      if (pendingTouchPlacement) {
        if (pendingTouchPlacement === 'hline') {
          previewDrawing = newDrawing('hline', { price: pt.price }, { dashed: true });
        } else if (pendingTouchPlacement === 'vline') {
          previewDrawing = newDrawing('vline', { logicalIndex: pt.logicalIndex, time: pt.time }, { dashed: true });
        } else if (pendingTouchPlacement === 'hray') {
          previewDrawing = newDrawing('hray', { p: pt }, { dashed: true });
        }
        redraw();
        return;
      }

      if (currentTool === 'cursor') {
        // Kéo nút tròn điểm neo
        if (isDraggingHandle && draggedDrawingIndex !== null) {
          const d = drawings[draggedDrawingIndex];
          if (d) {
            if (draggedHandleName.startsWith('rect:')) applyRectHandle(d, draggedDrawingOriginal, draggedHandleName, pt);
            else if (draggedHandleName.startsWith('ls:')) applyPositionHandle(d, draggedDrawingOriginal, draggedHandleName, pt, e);
            else if (draggedHandleName === 'p1' && (d.type === 'long' || d.type === 'short')) {
              const ok = d.type === 'long' ? pt.price > d.p2.price : pt.price < d.p2.price;
              if (ok) d.p1 = pt;   // giá vào không được vượt qua SL
            }
            else if (draggedHandleName === 'p1') d.p1 = LINE_TOOLS.includes(d.type) ? lockAngle(d.p2, pt, e) : pt;
            else if (draggedHandleName === 'p2') d.p2 = LINE_TOOLS.includes(d.type) ? lockAngle(d.p1, pt, e) : pt;
            else if (draggedHandleName === 'p3') d.p3 = pt;
            else if (draggedHandleName === 'p') d.p = pt;
            else if (/^v\d+$/.test(draggedHandleName)) d.pts[+draggedHandleName.slice(1)] = { time: pt.time, price: pt.price };
            else if (draggedHandleName === 'price') d.price = pt.price;
            else if (draggedHandleName === 'time') { d.time = pt.time; d.logicalIndex = pt.logicalIndex; }
            repositionToolbarOnly(draggedDrawingIndex);
          }
          redraw();
          return;
        }

        // Kéo cả hình
        if (isDraggingShape && draggedDrawingOriginal) {
          const dx = e.clientX - dragStartPixel.x;
          const dy = e.clientY - dragStartPixel.y;
          const orig = draggedDrawingOriginal;
          const d = drawings[draggedDrawingIndex];

          if (d) {
            const shiftPoint = (pOrig) => {
              const xO = pointToX(pOrig);
              const yO = priceToY(pOrig.price);
              if (xO === null || yO === null) return pOrig;
              return { time: shiftTime(pOrig.time, dx), price: yToPrice(yO + dy) };
            };

            if (d.type === 'hline') {
              const yOrig = priceToY(orig.price);
              if (yOrig !== null) d.price = yToPrice(yOrig + dy);
            } else if (d.type === 'vline') {
              const xOrig = pointToX(orig);
              if (xOrig !== null) {
                d.time = shiftTime(orig.time, dx);
              }
            } else if (d.type === 'hray' || d.type === 'text') {
              d.p = shiftPoint(orig.p);
            } else if (d.pts) {
              d.pts = orig.pts.map(shiftPoint);
            } else if (d.p3) {
              d.p1 = shiftPoint(orig.p1);
              d.p2 = shiftPoint(orig.p2);
              d.p3 = shiftPoint(orig.p3);
            } else if (d.p1 && d.p2) {
              d.p1 = shiftPoint(orig.p1);
              d.p2 = shiftPoint(orig.p2);
            }
            repositionToolbarOnly(draggedDrawingIndex);
          }
        } else {
          const matchHandle = findHandleAt(pt);
          if (matchHandle) {
            canvas.style.pointerEvents = 'auto';
            canvas.style.cursor = 'pointer';
          } else {
            const match = findDrawingAt(pt);
            if (match !== null) {
              hoveredDrawingIndex = match.index;
              canvas.style.pointerEvents = 'auto';
              canvas.style.cursor = 'move';
            } else {
              hoveredDrawingIndex = null;
              canvas.style.pointerEvents = 'none';
              canvas.style.cursor = 'default';
            }
          }
        }
        redraw();
        return;
      }

      if (dragStart && currentTool !== 'alert' && currentTool !== 'text' && currentTool !== 'eraser' &&
          !SINGLE_ANCHOR_TOOLS.includes(currentTool)) {
        // Preview dùng luôn style đã nhớ của công cụ
        previewDrawing = newDrawing(currentTool, { p1: dragStart, p2: LINE_TOOLS.includes(currentTool) ? lockAngle(dragStart, pt, e) : pt, ...(THREE_ANCHOR_TOOLS.includes(currentTool) ? { p3: pt } : {}) });
      }
      redraw();
    }

    function onPointerUp(e) {
      flushMove();
      if (isTouchDrawing(e)) { touchUp(e); return; }        // <-- THÊM
      if (e.pointerType === 'touch') {
        hoverPoint = null;
        touchRawPoint = null;
      }

      if (pendingTouchPlacement) {
        const tool = pendingTouchPlacement;
        const pt = pointFromEvent(e, true);
        pendingTouchPlacement = null;
        previewDrawing = null;

        if (tool === 'hline' && pt.price !== null && !Number.isNaN(pt.price)) {
          drawings.push(newDrawing('hline', { price: pt.price }, { dashed: true }));
          redraw();
          returnToCursorAfterDraw();
        } else if (tool === 'vline') {
          drawings.push(newDrawing('vline', { logicalIndex: pt.logicalIndex, time: pt.time }, { dashed: true }));
          redraw();
          returnToCursorAfterDraw();
        } else if (tool === 'hray' && pt.price !== null) {
          drawings.push(newDrawing('hray', { p: pt }, { dashed: true }));
          redraw();
          returnToCursorAfterDraw();
        } else if (tool === 'alert' && pt.price !== null && pane.key === 'main') {
          if (onAlertRequested) onAlertRequested(pt.price);
          redraw();
          returnToCursorAfterDraw();
        } else if (tool === 'text') {
          redraw();
          openTextInputAt(getScreenXY(e), pt);
        } else {
          redraw();
        }
        return;
      }

      if (currentTool === 'cursor') {
        if (isDraggingHandle || isDraggingShape) {
          canvas.releasePointerCapture(e.pointerId);
          isDraggingHandle = false;
          draggedHandleName = null;
          isDraggingShape = false;
          draggedDrawingIndex = null;
          draggedDrawingOriginal = null;
          dragStartPixel = null;
          redraw();
          commitHistory();
        }
        if (e.pointerType === 'touch') canvas.style.pointerEvents = 'none';
        return;
      }

      if (currentTool === 'alert' || currentTool === 'text' || currentTool === 'eraser' || !dragStart) {
        redraw();
        return;
      }

      // Bấm mà không kéo = mới đặt điểm đầu
      if (!awaitingSecondClick && downPixel && Math.hypot(e.clientX - downPixel.x, e.clientY - downPixel.y) < 5) {
        awaitingSecondClick = true;
        return;
      }
      awaitingSecondClick = false;

      const pt = pointFromEvent(e, true);
      let shapeCreated = false;

      if (TWO_ANCHOR_TOOLS.includes(currentTool)) {
        if (currentTool === 'measure') {
          measureShape = { type: 'measure', p1: dragStart, p2: pt, pane: pane.key };
          dragStart = null;
          previewDrawing = null;
          redraw();
          returnToCursorAfterDraw();
          return;
        }
        const extra = {};
        if (currentTool === 'long' || currentTool === 'short') extra.rr = 2;
        // Fib: "đóng băng" cấu hình đầy đủ vào hình vừa vẽ (style đã nhớ sẽ ghi đè lên mặc định)
        if (currentTool === 'fib') Object.assign(extra, clone({ ...FIB_DEFAULTS, levels: DEFAULT_FIB_LEVELS }));
        const p2 = LINE_TOOLS.includes(currentTool) ? lockAngle(dragStart, pt, e) : pt;
        drawings.push(fixPosition(newDrawing(currentTool, { p1: dragStart, p2 }, { dashed: false, ...extra })));
        shapeCreated = true;
      } else if (THREE_ANCHOR_TOOLS.includes(currentTool)) {
        pendingThirdPoint = newDrawing(currentTool, { p1: dragStart, p2: pt }, { dashed: false });
      }

      dragStart = null;
      previewDrawing = null;
      redraw();
      if (shapeCreated) returnToCursorAfterDraw();
    }

    function onContainerPointerMove(e) {
      if (currentTool !== 'cursor' || isDraggingShape || isDraggingHandle) return;
      if (!isInPlot(e)) {
        canvas.style.pointerEvents = 'none';
        canvas.style.cursor = 'default';
        if (hoveredDrawingIndex !== null) { hoveredDrawingIndex = null; redraw(); }
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const under = paneUnder(y);             // null = đang ở vạch ngăn pane -> nhường cho chart
      if (under) pane = under;
      const info = xToPointInfo(x);
      const price = under ? yToPrice(y - pane.top) : null;

      if (price === null || Number.isNaN(price)) {
        canvas.style.pointerEvents = 'none';
        canvas.style.cursor = 'default';
        if (hoveredDrawingIndex !== null) {
          hoveredDrawingIndex = null;
          redraw();
        }
        return;
      }

      const pt = { logicalIndex: info.logicalIndex, time: info.time, price: price };
      const matchHandle = findHandleAt(pt);
      if (matchHandle) {
        canvas.style.pointerEvents = 'auto';
        canvas.style.cursor = 'pointer';
        return;
      }

      const match = findDrawingAt(pt);
      if (match !== null) {
        canvas.style.pointerEvents = 'auto';
        canvas.style.cursor = 'move';
        if (hoveredDrawingIndex !== match.index) {
          hoveredDrawingIndex = match.index;
          redraw();
        }
      } else {
        canvas.style.pointerEvents = 'none';
        canvas.style.cursor = 'default';
        if (hoveredDrawingIndex !== null) {
          hoveredDrawingIndex = null;
          redraw();
        }
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('mousedown', (e) => {
      if (currentTool === 'text') {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', () => {
      commitHistory();
      touchGesture = null;
      dragStart = null;
      previewDrawing = null;
      hoverPoint = null;
      touchRawPoint = null;
      pendingTouchPlacement = null;
      pendingThirdPoint = null;
      isDraggingShape = false;
      isDraggingHandle = false;
      draggedDrawingIndex = null;
      draggedDrawingOriginal = null;
      dragStartPixel = null;
      redraw();
    });
    canvas.addEventListener('pointerleave', () => {
      if (currentTool === 'cursor') canvas.style.pointerEvents = 'none';
      if (touchCursor) return;                              // <-- THÊM
       hoverPoint = null; touchRawPoint = null; redraw(); });

    // Nhấp đúp vào hình = mở cài đặt chi tiết (giống TradingView)
    canvas.addEventListener('dblclick', (e) => {
      if (currentTool !== 'cursor') return;
      const match = findDrawingAt(pointFromEvent(e));
      if (match !== null) {
        selectedDrawingIndex = match.index;
        openSettingsModal(match.index);
      }
    });

    // Chuột phải vào hình = mở cài đặt chi tiết
    canvas.addEventListener('contextmenu', (e) => {
      if (currentTool !== 'cursor') return;
      const match = findDrawingAt(pointFromEvent(e));
      if (match !== null) {
        e.preventDefault();
        selectedDrawingIndex = match.index;
        openSettingsModal(match.index);
      }
    });

    // Chọn hình ngay khi bấm, không cần canvas đã bật pointer-events từ trước.
    // Chạy ở pha capture nên chặn được chart kéo/cuộn khi bấm trúng hình.
        // Chạm nhẹ để chọn hình (cảm ứng): chỉ chọn khi nhấc tay mà chưa kéo
    let touchGrabActive = false; // đang nắm hình/điểm neo bằng cảm ứng -> chặn chart nhận touch    
    let touchTap = null; // {id, x, y, t, index}
    window.addEventListener('pointermove', (e) => {
      if (touchTap && e.pointerId === touchTap.id &&
          Math.hypot(e.clientX - touchTap.x, e.clientY - touchTap.y) > 10) touchTap = null;
    });
    window.addEventListener('pointercancel', () => { touchTap = null; });
    window.addEventListener('pointerup', (e) => {
      const t = touchTap;
      touchTap = null;
      if (!t || e.pointerId !== t.id || currentTool !== 'cursor') return;
      if (Date.now() - t.t > 500) return;
      if (t.index !== null) {
        selectedDrawingIndex = t.index;
        showToolbar(t.index);
      } else {
        selectedDrawingIndex = null;
        hideToolbar();
      }
      redraw();
    });

    // Chọn hình ngay khi bấm (chuột). Chạy ở pha capture nên chặn được chart kéo/cuộn khi bấm trúng hình.
    container.addEventListener('pointerdown', (e) => {
      lastActiveCanvas = canvas;
      if (currentTool !== 'cursor' || e.target === canvas) return;
      if (e.target.closest && e.target.closest('.dtv-tb, input, select, button, textarea')) return;
      if (e.button !== undefined && e.button !== 0) return;
      if (!isInPlot(e) || !paneUnder(e.clientY - canvas.getBoundingClientRect().top)) return;
      const pt = pointFromEvent(e);
      if (pt.price === null || pt.price === undefined || Number.isNaN(pt.price)) return;

      const handle = findHandleAt(pt);
      const match = handle ? null : findDrawingAt(pt);

      if (e.pointerType === 'touch') {
        // Chỉ "nắm" được khi chạm trúng điểm neo, hoặc thân hình ĐANG ĐƯỢC CHỌN
        const grab = handle || (match && match.index === selectedDrawingIndex);
        if (grab) {
          canvas.style.pointerEvents = 'auto';
          onPointerDown(e);
          touchGrabActive = isDraggingHandle || isDraggingShape;   // <-- THÊM (hình bị khoá thì không chặn, để chart cuộn)
        } else {
          // Không chặn -> chart cuộn bình thường; nếu chỉ là cú chạm thì chọn lúc nhấc tay
          touchTap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), index: match ? match.index : null };
        }
        return;
      }

      if (handle || match) {
        canvas.style.pointerEvents = 'auto';
        onPointerDown(e);
      }
    }, true);
    
        // Chặn chart nhận cử chỉ cảm ứng khi đang kéo hình/điểm neo (pha capture nên chạy trước chart)
    const blockChartTouch = (e) => {
      if (!touchGrabActive) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
    };
    container.addEventListener('touchstart', blockChartTouch, { capture: true, passive: false });
    container.addEventListener('touchmove', blockChartTouch, { capture: true, passive: false });
    const endChartTouch = (e) => {
      if (!touchGrabActive) return;
      e.stopPropagation();
      if (e.touches.length === 0) touchGrabActive = false;
    };
    container.addEventListener('touchend', endChartTouch, true);
    container.addEventListener('touchcancel', endChartTouch, true);

    container.addEventListener('pointermove', onContainerPointerMove);
    container.addEventListener('pointerdown', (e) => {
      if (measureShape && currentTool === 'cursor' && e.target !== canvas) { measureShape = null; redraw(); }
      if (e.pointerType === 'touch') return;      // <-- THÊM: cảm ứng bỏ chọn bằng cú chạm (ở trên)
      if (currentTool !== 'cursor') return;
      if (e.target === canvas) return;
      if (selectedDrawingIndex !== null || toolbarEl) {
        selectedDrawingIndex = null;
        hideToolbar();
        redraw();
      }
    });

        // ===================== GẮN HÌNH VẼ VÀO CHART (primitive) =====================
    // Chart tự gọi draw() trong lượt render của nó -> hình luôn dính chart, không trễ.
    // Mỗi pane có 1 primitive riêng, chỉ vẽ hình của pane đó.
    function makePaneView(series) {
      return {
        zOrder: () => 'top',
        renderer: () => ({
          draw(target) {
            if (allDrawingsHidden) return;
            const info = listPanes().find((p) => p.series === series);
            if (!info) return;
            target.useBitmapCoordinateSpace((scope) => {
              const prevDpr = curDpr;
              const prevDprY = curDprY;
              const prevPane = pane;
              curDpr = scope.horizontalPixelRatio;
              curDprY = scope.verticalPixelRatio;
              ctx = scope.context;
              ctx.save();
              ctx.scale(curDpr, curDprY);
              inPrimitive = true;
              primSize = scope.mediaSize;
              pane = { key: info.key, series, top: 0, height: scope.mediaSize.height };
              try {
                drawings.forEach((d, idx) => {
                  if (isVisibleNow(d) && onPane(d)) drawShape(d, false, idx);
                });
                if (measureShape && keyOfDrawing(measureShape) === pane.key) drawShape(measureShape, false);
              } finally {
                ctx.restore();
                ctx = canvasCtx;
                inPrimitive = false;
                curDpr = prevDpr;
                curDprY = prevDprY;
                pane = prevPane;
              }
            });
          },
        }),
      };
    }

    // Pane phụ được chart.js tạo/xoá bất kỳ lúc nào (bật/tắt chỉ báo) -> tự gắn primitive
    function syncPanePrimitives() {
      const subs = listPanes().filter((p) => p.series !== candleSeries);
      const alive = new Set(subs.map((p) => p.series));
      panePrims.forEach((_, series) => { if (!alive.has(series)) panePrims.delete(series); });
      subs.forEach(({ series }) => {
        if (panePrims.has(series)) return;
        const view = makePaneView(series);
        let update = () => {};
        series.attachPrimitive({
          attached: ({ requestUpdate }) => { update = requestUpdate; },
          updateAllViews() {},
          paneViews: () => [view],
        });
        panePrims.set(series, () => update());
        update();
      });
    }

    /** Giữ lại cho chart.js cũ vẫn gọi được: việc vẽ trên pane phụ nay do syncPanePrimitives lo. */
    function createVlinePrimitive() {
      return { updateAllViews() {}, paneViews: () => [] };
    }

    const primitiveView = makePaneView(candleSeries);

    candleSeries.attachPrimitive({
      attached: ({ requestUpdate }) => { primitiveUpdate = requestUpdate; },
      detached: () => { primitiveUpdate = null; },
      updateAllViews() {},
      paneViews: () => [primitiveView],
    });

    const resizeObs = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        resizeCanvas();
      });
    });
    resizeObs.observe(container);
    resizeCanvas();
    setInterval(syncPanePrimitives, 500);
    try { chart.timeScale().subscribeSizeChange(syncCanvasSize); } catch (e) { /* bản thư viện cũ */ }

    function setAllHidden(v) {
      allDrawingsHidden = !!v;
      if (allDrawingsHidden) {
        selectedDrawingIndex = null;
        hideToolbar();
      }
      redraw();
    }

    function getAllHidden() {
      return allDrawingsHidden;
    }

    const self = {
      getSymbol: () => currentSymbol,
      pull: pullFromStore,
      reload: function r() {
        // Đang vẽ/kéo hình thì chờ, không huỷ thao tác của người dùng
        if (currentTool !== 'cursor' || isDraggingShape || isDraggingHandle || dragStart ||
            pendingThirdPoint || pendingTouchPlacement || touchAnchors.length || pathPts.length) {
          setTimeout(r, 1500);
          return;
        }
        loadForSymbol(currentSymbol);
      },
    };
    instances.add(self);
    return {
  setTool,
  clearAll,
  redraw,
  getTool: () => currentTool,
  isAwaitingThirdPoint: () => !!pendingThirdPoint,
  setAllHidden,
  getAllHidden,
  loadForSymbol,
  flushSave,
  createVlinePrimitive,   // <-- THÊM
  undo,
  redo,
  getHistoryInfo,

  getOldestTime() {
    let m = Infinity;
    const take = (p) => {
      if (p && typeof p.time === 'number' && p.time < m) {
        m = p.time;
      }
    };

    drawings.forEach((d) => {
      take(d);
      take(d.p);
      take(d.p1);
      take(d.p2);
      take(d.p3);
      (d.pts || []).forEach(take);
    });

    return m;
  },
};
  }

  function formatMainPrice(v) {
    if (typeof formatPriceLocal === 'function') return formatPriceLocal(v);
    return Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 });
  }

    return {
    create,
    getToolStyle: styleOf,
    resetToolStyles,
    getMagnetMode,
    setMagnetMode,
    reloadAll: () => instances.forEach((i) => i.reload()),   // <-- THÊM
  };
})();