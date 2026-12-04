/**
 * indicator-prefs.js
 * Lưu lại chỉ báo (RSI/EMA/MACD/BB...) đang bật + period của từng pane,
 * để mở lại app vẫn giữ nguyên chỉ báo đang xem.
 *
 * Mỗi tài khoản (LoginModule.getStoredUsername()) có key localStorage riêng,
 * chưa đăng nhập thì dùng key "_guest".
 */
const IndicatorPrefsModule = (function () {
  function username() {
    const name =
      typeof LoginModule !== 'undefined' && LoginModule.getStoredUsername
        ? LoginModule.getStoredUsername()
        : null;
    return name || 'guest';
  }

  const storageKey = () => `dq_tracker_indicator_prefs_v1_${username()}`;

  function read(key) {
    try {
      const raw = localStorage.getItem(key);
      return (raw && JSON.parse(raw)) || {};
    } catch (err) {
      console.error('[indicator-prefs.js] Lỗi khi đọc:', err);
      return {};
    }
  }

  function write(key, data) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (err) {
      console.error('[indicator-prefs.js] Lỗi khi lưu:', err);
    }
  }

  const loadAll = () => read(storageKey());
  const saveAll = (data) => write(storageKey(), data);

  function getPanePrefs(paneId) {
    return loadAll()[paneId] || null;
  }

  function setPanePrefs(paneId, prefs) {
    const all = loadAll();
    all[paneId] = prefs;
    saveAll(all);
    if (typeof EventBus !== 'undefined') {
      EventBus.emit('indicator:changed', { paneId, prefs });
    }
  }

  return { getPanePrefs, setPanePrefs, loadAll, saveAll };
})();