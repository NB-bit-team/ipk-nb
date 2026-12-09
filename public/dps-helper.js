/*
 * IPK-NB · помічник оновлення бази на сторінці реєстру ІПК ДПС.
 *
 * Запускається кнопкою «ІПК → база» з панелі закладок на cabinet.tax.gov.ua/registers/ipk.
 * Людина сама задає дати й натискає «Пошук» (капчу проходить людина). Помічник лише бачить
 * відповідь, яку сторінка ДПС отримала на цей пошук, відбирає нові ІПК, завантажує їхні файли
 * так само, як кнопка «Завантажити» на сторінці, і передає їх на сайт IPK-NB.
 */
(function () {
  'use strict';
  if (window.__ipknb) { window.__ipknb.show(); return; }

  const SITE = (document.currentScript && new URL(document.currentScript.src).origin) || 'https://ipk-nb.nashabuhgalteria.workers.dev';
  const REGISTRY = 'https://cabinet.tax.gov.ua/registers/ipk';
  const LIST_RE = /\/registers\/ipk\/list/;
  const PARALLEL = 2;

  if (location.host !== 'cabinet.tax.gov.ua' || !/\/registers\/ipk/.test(location.pathname)) {
    if (confirm('Кнопку «ІПК → база» треба натискати на сторінці реєстру ІПК ДПС.\n\nВідкрити реєстр зараз? Після відкриття натисніть кнопку ще раз.')) location.href = REGISTRY;
    return;
  }

  // ---------- стан ----------
  const st = { status: null, req: null, pages: new Map(), total: null, totalPages: null, items: new Map(), missing: null, busy: false, done: 0, errors: [], added: 0, skipped: 0 };

  // ---------- панель ----------
  const css = `
  #ipknb{position:fixed;top:16px;right:16px;z-index:2147483000;width:360px;max-height:calc(100vh - 32px);overflow:auto;background:#fff;color:#241f2b;
    border:1px solid #dcd4e6;border-radius:18px;box-shadow:0 18px 50px rgba(52,32,79,.28);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
  #ipknb *{box-sizing:border-box;font-family:inherit}
  #ipknb .h{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid #eee8f3;background:linear-gradient(135deg,#f5f0fa,#fff8e8);border-radius:18px 18px 0 0}
  #ipknb .h b{background:#674396;color:#ffc544;border-radius:8px;padding:3px 7px;font-size:12px;letter-spacing:.5px}
  #ipknb .h span{font-weight:700;flex:1}
  #ipknb .x{border:0;background:#fff;border-radius:50%;width:28px;height:28px;cursor:pointer;font-size:14px;color:#674396}
  #ipknb .c{padding:14px 16px 16px}
  #ipknb .step{display:flex;gap:10px;margin:0 0 10px}
  #ipknb .n{flex:0 0 22px;height:22px;border-radius:50%;background:#efe7f7;color:#674396;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center}
  #ipknb .step.ok .n{background:#2f9a5d;color:#fff}
  #ipknb .step.now .n{background:#674396;color:#fff}
  #ipknb .muted{color:#777;font-size:12.5px}
  #ipknb .big{font-size:15px;font-weight:700}
  #ipknb button.go{width:100%;margin-top:10px;border:0;border-radius:12px;padding:12px 14px;background:#ffc544;color:#241f2b;font-weight:800;font-size:15px;cursor:pointer}
  #ipknb button.go:disabled{opacity:.5;cursor:default}
  #ipknb .bar{height:8px;background:#efe7f7;border-radius:8px;overflow:hidden;margin:10px 0 6px}
  #ipknb .bar i{display:block;height:100%;background:#674396;width:0;transition:width .3s}
  #ipknb .err{color:#b3261e;font-size:12.5px;margin-top:8px;white-space:pre-line}
  #ipknb a{color:#674396;font-weight:700}
  #ipknb code{background:#f5f0fa;padding:1px 5px;border-radius:5px}`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.id = 'ipknb';
  document.body.appendChild(box);

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ua = d => d ? String(d).slice(0, 10).split('-').reverse().join('.') : '';
  const today = new Date().toISOString().slice(0, 10);

  function render() {
    const s = st.status;
    const got = st.items.size;
    const haveAll = st.total != null && (got >= st.total || (st.totalPages != null && st.pages.size >= st.totalPages));
    let html = `<div class="h"><b>NB</b><span>Оновлення бази ІПК</span><button class="x" title="Закрити">✕</button></div><div class="c">`;
    html += s
      ? `<p class="muted" style="margin:0 0 12px">У базі сайту ${Number(s.total).toLocaleString('uk-UA')} ІПК, останні — від <b>${ua(s.maxDate)}</b>.</p>`
      : `<p class="muted" style="margin:0 0 12px">Підключаюся до сайту IPK-NB…</p>`;

    const step1 = st.req ? 'ok' : 'now';
    html += `<div class="step ${step1}"><div class="n">1</div><div>У формі реєстру вкажіть дати реєстрації
      ${s ? `з <code>${ua(s.suggestFrom)}</code> по <code>${ua(today)}</code>` : ''} і натисніть <b>«Пошук»</b>.
      <div class="muted">Капчу, якщо з'явиться, пройдіть як зазвичай. Статус — «Усі».</div></div></div>`;

    const step2 = !st.req ? '' : haveAll && st.missing ? 'ok' : 'now';
    html += `<div class="step ${step2}"><div class="n">2</div><div>`;
    if (!st.req) html += `Чекаю результатів пошуку…`;
    else if (!haveAll) {
      const left = [];
      for (let p = 0; p < (st.totalPages || 0); p++) if (!st.pages.has(p)) left.push(p + 1);
      html += `Отримано ${got} з ${st.total ?? '…'} результатів.`;
      if (left.length) html += `<div style="margin-top:6px"><b>Унизу таблиці реєстру відкрийте сторінк${left.length > 1 ? 'и' : 'у'} ${left.join(', ')}</b> — я зберу їх автоматично.</div>`;
    }
    else if (!st.missing) html += `Знайдено ${got}. Перевіряю, яких ще немає в базі…`;
    else html += `Знайдено <b>${got}</b>, з них нових: <span class="big">${st.missing.length}</span>`;
    html += `</div></div>`;

    if (st.missing) {
      const n = st.missing.length;
      const step3 = st.busy ? 'now' : st.done && st.done >= n ? 'ok' : n ? 'now' : 'ok';
      html += `<div class="step ${step3}"><div class="n">3</div><div style="flex:1">`;
      if (!n) html += `Усі знайдені ІПК уже є в базі. Нічого додавати не треба.`;
      else if (!st.busy && !st.done) html += `Збережу оригінали й TXT у папку «ІПК база» та додам їх у пошук.
          <button class="go" data-act="save">Зберегти ${n} нових ІПК</button>`;
      else {
        const pct = Math.round(st.done / n * 100);
        html += `${st.busy ? 'Зберігаю…' : 'Готово!'} ${st.done} з ${n}<div class="bar"><i style="width:${pct}%"></i></div>
          <div class="muted">Додано: ${st.added}${st.skipped ? ` · уже були: ${st.skipped}` : ''}${st.errors.length ? ` · помилки: ${st.errors.length}` : ''}</div>`;
        if (!st.busy && st.errors.length) html += `<button class="go" data-act="retry">Повторити для ${st.errors.length} з помилками</button>`;
        if (!st.busy) html += `<p style="margin:12px 0 0"><a href="${SITE}" target="_blank" rel="noopener">Відкрити сайт ІПК ↗</a></p>`;
      }
      html += `</div></div>`;
    }
    if (st.errors.length) html += `<div class="err">${st.errors.slice(-5).map(e => esc(e.msg)).join('\n')}</div>`;
    if (st.fatal) html += `<div class="err">${esc(st.fatal)}</div>`;
    html += `</div>`;
    box.innerHTML = html;
  }

  box.addEventListener('click', e => {
    if (e.target.closest('.x')) { box.style.display = 'none'; return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'save') saveAll(st.missing);
    if (act === 'retry') { const ids = st.errors.map(x => x.id); st.errors = []; st.done -= ids.length; saveAll(ids, true); }
  });

  // ---------- перехоплення відповіді на пошук ----------
  function onList(url, body, headers, data) {
    const list = Array.isArray(data) ? data : (data && (data.content || data.data || data.items || data.rows)) || [];
    const total = Array.isArray(data) ? list.length : (data.totalElements ?? data.total ?? data.count ?? list.length);
    const u = new URL(url, location.href);
    const page = Number(u.searchParams.get('page') || 0);
    if (!st.req || JSON.stringify(stripPage(body)) !== JSON.stringify(stripPage(st.req.body))) {
      // новий пошук
      st.req = { url: u.href, body, headers };
      st.pages.clear(); st.items.clear(); st.missing = null; st.done = 0; st.errors = []; st.added = 0; st.skipped = 0;
    }
    st.total = Number(total);
    st.totalPages = data && data.totalPages != null ? Number(data.totalPages) : Math.ceil(st.total / Math.max(1, list.length || 1));
    st.pages.set(page, true);
    for (const it of list) if (it && it.id != null) st.items.set(String(it.id), it);
    render();
    fetchRest();
  }

  function stripPage(body) {
    try { const b = typeof body === 'string' ? JSON.parse(body) : { ...(body || {}) }; delete b.captcha; return b; } catch { return body; }
  }

  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send, XH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, url) { this.__ipk = { url: String(url), headers: {} }; return XO.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) { if (this.__ipk) this.__ipk.headers[k] = v; return XH.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (body) {
    const info = this.__ipk;
    if (info && LIST_RE.test(info.url) && !info.mine) {
      this.addEventListener('load', () => {
        try {
          const data = typeof this.response === 'object' && this.response ? this.response : JSON.parse(this.responseText);
          if (this.status === 200) onList(info.url, body, info.headers, data);
        } catch (e) { /* не JSON — ігноруємо */ }
      });
    }
    return XS.apply(this, arguments);
  };
  const F = window.fetch;
  window.fetch = async function (input, init) {
    const res = await F.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input.url;
      if (LIST_RE.test(url) && res.ok && !(init && init.__ipknb)) res.clone().json().then(d => onList(url, init && init.body, init && init.headers, d)).catch(() => {});
    } catch (e) { /* */ }
    return res;
  };

  // Інші сторінки результатів запитуємо так само, як це робить пагінація реєстру
  let fetchingRest = false;
  async function fetchRest() {
    if (fetchingRest || !st.req) return;
    fetchingRest = true;
    try {
      for (let p = 0; p < (st.totalPages || 0); p++) {
        if (st.pages.has(p)) continue;
        const u = new URL(st.req.url);
        u.searchParams.set('page', String(p));
        const r = await F(u.href, { method: 'POST', headers: { 'Content-Type': 'application/json', ...st.req.headers }, body: st.req.body, credentials: 'include', __ipknb: true });
        if (!r.ok) break;
        const d = await r.json();
        const list = Array.isArray(d) ? d : d.content || d.data || d.items || [];
        st.pages.set(p, true);
        for (const it of list) if (it && it.id != null) st.items.set(String(it.id), it);
        render();
        await sleep(400);
      }
    } catch (e) { /* користувач може перегорнути сторінки вручну */ }
    fetchingRest = false;
    if (st.items.size && (st.items.size >= st.total || st.pages.size >= st.totalPages)) check();
  }

  async function check() {
    if (st.missing) return;
    try {
      const r = await F(SITE + '/api/update/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [...st.items.keys()] }) });
      const d = await r.json();
      st.missing = d.missing || [];
    } catch (e) {
      st.fatal = 'Не вдалося зв\'язатися з сайтом IPK-NB. Перевірте інтернет і спробуйте ще раз.';
    }
    render();
  }

  // ---------- збереження ----------
  async function saveAll(ids, retry) {
    if (st.busy || !ids || !ids.length) return;
    st.busy = true;
    if (!retry) { st.done = 0; st.added = 0; st.skipped = 0; st.errors = []; }
    render();
    const queue = [...ids];
    const base = st.req.url.replace(/\/list.*$/, '');
    async function worker() {
      while (queue.length) {
        const id = queue.shift();
        const it = st.items.get(id);
        try {
          const fr = await F(`${base}/pdf1/${encodeURIComponent(id)}`, { credentials: 'include', __ipknb: true });
          if (!fr.ok) throw new Error(`ДПС не віддала файл (${fr.status})`);
          const file = await fr.json();
          if (!file.fileBase64) throw new Error('ДПС повернула порожній файл');
          const record = { id: it.id, number: it.number, regDate: it.regDate, keyWord: it.keyWord, authorityName: it.authorityName, statusName: it.statusName, cancelDocNumber: it.cancelDocNumber, courtCase: it.ncourt || it.courtCase || null };
          let res, d;
          for (let a = 0; a < 2; a++) {
            res = await F(SITE + '/api/update/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ record, fname: file.fname, fileBase64: file.fileBase64 }) });
            d = await res.json().catch(() => ({}));
            if (res.ok || res.status < 500) break;
            await sleep(2000);
          }
          if (!res.ok || d.error) throw new Error(d.error || `Сайт відповів ${res.status}`);
          if (d.skipped) st.skipped++; else st.added++;
        } catch (e) {
          st.errors.push({ id, msg: `ІПК № ${it && it.number || id}: ${e.message || e}` });
        }
        st.done++;
        render();
        await sleep(300);
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    st.busy = false;
    render();
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  window.__ipknb = { show() { box.style.display = ''; } };
  render();
  F(SITE + '/api/update/status').then(r => r.json()).then(s => { st.status = s; render(); }).catch(() => { st.fatal = 'Сайт IPK-NB недоступний.'; render(); });
})();
