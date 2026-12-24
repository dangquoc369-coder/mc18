/**
 * ai-fallback.js - Chuỗi dự phòng: Gemini chính -> Gemini dự phòng -> OpenRouter free -> (chỉ có code).
 * Nạp TRƯỚC ai-analyst.js. Phụ thuộc: LocalStore.
 * Tự chèn các ô cài đặt của nó vào màn hình Cài đặt AI.
 */
const AiFallback = (function () {
  const DEF = {
    gemini: 'gemini-3.5-flash-lite, gemini-3.1-flash-lite',
    openrouter: 'z-ai/glm-5.3:free, nvidia/nemotron-3-ultra-550b-a55b:free, google/gemma-4-31b-it:free',
  };
  const cool = {}; // model -> thời điểm được thử lại
  const cfg = () => ({ ...DEF, ...(LocalStore.read('ai_fallback', {}) || {}) });
  const keyName = () => `dq_tracker_ai_orkey_v1_${LocalStore.ns ? LocalStore.ns() : 'guest'}`; // không nằm trong file sao lưu
  const getKey = () => { try { return localStorage.getItem(keyName()) || ''; } catch (e) { return ''; } };
  const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  const fail = (msg, status) => Object.assign(new Error(msg), { status });

  async function geminiBackup(model, system, contents) {
    let key = '';
    try { key = localStorage.getItem(`dq_tracker_ai_key_v1_${LocalStore.ns ? LocalStore.ns() : 'guest'}`) || ''; } catch (e) { /* không đọc được */ }
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 90000);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16384 },
        }),
      });
      const body = await res.text();
      if (!res.ok) {
        throw Object.assign(fail(`Gemini HTTP ${res.status}`, res.status), { quotaScope: /PerDay/i.test(body) ? 'day' : 'minute' });
      }
      const cand = (JSON.parse(body).candidates || [])[0];
      const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
      if (!text) throw fail('Gemini trả về rỗng');
      return text;
    } catch (err) {
      if (err.name === 'AbortError') throw fail('Gemini không phản hồi sau 90 giây');
      throw err;
    } finally {
      clearTimeout(to);
    }
  }

  async function openRouter(model, system, contents) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 120000);
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getKey()}` },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_tokens: 12000,
          messages: [
            { role: 'system', content: system },
            ...contents.map((c) => ({ role: c.role === 'model' ? 'assistant' : 'user', content: c.parts.map((p) => p.text).join('') })),
          ],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        const code = (data.error && Number(data.error.code)) || res.status;
        throw fail(`OpenRouter ${code}: ${(data.error && data.error.message) || 'lỗi'}`, code);
      }
      const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!text) throw fail('OpenRouter trả về rỗng');
      return text;
    } catch (err) {
      if (err.name === 'AbortError') throw fail('OpenRouter không phản hồi sau 120 giây');
      throw err;
    } finally {
      clearTimeout(to);
    }
  }

  /** Thử lần lượt từng model. parse() ném lỗi (JSON hỏng) thì cũng chuyển bậc. Trả về { value, model }. */
  async function run({ system, contents, primary, callPrimary, parse }) {
    const c = cfg();
    let chain = [...new Set([primary, ...list(c.gemini)])].map((m) => ({
      id: m,
      google: true,
      call: () => (m === primary ? callPrimary() : geminiBackup(m, system, contents)),
    }));
    if (getKey()) chain = chain.concat(list(c.openrouter).map((m) => ({ id: m, call: () => openRouter(m, system, contents) })));
    const ready = chain.filter((x) => !(cool[x.id] > Date.now()));
    if (ready.length) chain = ready;

    const errors = [];
    let googleKeyBad = false;
    let last = null;
    for (const x of chain) {
      if (x.google && googleKeyBad) continue;
      try {
        return { value: parse(await x.call()), model: x.id };
      } catch (err) {
        last = err;
        errors.push(`${x.id}: ${err.message}`);
        console.warn('[AI] dự phòng: bỏ qua', x.id, err);
        if (x.google && (err.status === 401 || err.status === 403 || /API key/i.test(err.message))) googleKeyBad = true;
        if (err.status === 404) cool[x.id] = Date.now() + 3600000;
        if (err.status === 429) cool[x.id] = Date.now() + (err.quotaScope === 'day' ? 3600000 : Math.max(65, err.retrySec || 60) * 1000);
      }
    }
    const out = fail(errors.join(' | ').slice(0, 400) || 'Không có model nào để gọi', last && last.status);
    throw Object.assign(out, { quotaScope: last && last.quotaScope, retrySec: last && last.retrySec });
  }

  /** Nội dung cho chế độ "chỉ có code": đưa vào parseResult như câu trả lời của AI. */
  function stub(snap) {
    const s = snap.system;
    const t = { bullish: 'tăng', bearish: 'giảm', neutral: 'trung lập' };
    const closed = snap.data_freshness && snap.data_freshness.forming_candle_age_minutes > 150;
    const setups = s.setups.map((x) => `${x.side.toUpperCase()} ${x.entry_tf} vào ${x.order.entry}, SL ${x.order.sl}`);
    return JSON.stringify({
      confidence: 0,
      summary: `Bản do code lập, AI chưa nhận xét. W1 ${t[s.bias]}, D1 ${t[s.daily_bias]}.`,
      day_plan: closed ? 'Thị trường có vẻ đang đóng cửa, không đưa lệnh.'
        : setups.length ? `Setup đạt điều kiện code: ${setups.join('; ')}. Tự xem lại nến trước khi vào.`
        : 'Chưa có setup đạt đủ điều kiện. Đứng ngoài chờ.',
      waiting_for: s.watchlist.filter((w) => w.next_step).slice(0, 3).map((w) => `${w.side.toUpperCase()} ${w.entry_tf}: ${w.next_step}`),
    });
  }

  function settingsHtml() {
    const c = cfg();
    const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<div class="ai-field"><label>Model Gemini dự phòng (cách nhau dấu phẩy)</label>
        <input type="text" id="aiFbGemini" value="${esc(c.gemini)}"></div>
      <div class="ai-field"><label>OpenRouter API key (tạo tại openrouter.ai, để trống = không dùng)</label>
        <input type="password" id="aiOrKey" autocomplete="off" value="${esc(getKey())}"></div>
      <div class="ai-field"><label>Model OpenRouter (cách nhau dấu phẩy, thử từ trái sang)</label>
        <input type="text" id="aiOrModels" value="${esc(c.openrouter)}"></div>`;
  }

  function save(panel) {
    const val = (id) => { const el = panel.querySelector(id); return el ? el.value.trim() : ''; };
    LocalStore.write('ai_fallback', { gemini: val('#aiFbGemini'), openrouter: val('#aiOrModels') });
    try {
      if (val('#aiOrKey')) localStorage.setItem(keyName(), val('#aiOrKey'));
      else localStorage.removeItem(keyName());
    } catch (e) { console.warn('[AI] không lưu được key OpenRouter', e); }
    Object.keys(cool).forEach((k) => delete cool[k]);
  }

  // Chèn ô cài đặt vào màn hình Cài đặt AI và lưu khi bấm "Lưu" (không phải sửa ai-analyst.js)
  function mount() {
    const host = document.getElementById('msAiHost') || document.body;
    new MutationObserver(() => {
      const anchor = document.getElementById('aiFreeRpd');
      if (anchor && !document.getElementById('aiOrKey')) anchor.closest('.ai-field').insertAdjacentHTML('beforebegin', settingsHtml());
    }).observe(host, { childList: true, subtree: true });
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('[data-act="save"]') && document.getElementById('aiOrKey')) save(document);
    }, true);
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();
  }

  return { run, stub };
})();