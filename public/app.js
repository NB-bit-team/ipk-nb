import { termPattern } from './lib.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ua = d => d ? d.split('-').reverse().join('.') : '';

let meta = null, page = 0, total = 0, terms = [], ctrl = null, current = null;

// ---------- стан у посиланні: ?q=…&from=…&to=…&authority=…&topics=…&status=…&sort=… ----------
function readState() {
  const p = new URLSearchParams(location.search);
  $('query').value = p.get('q') || '';
  $('from').value = p.get('from') || '';
  $('to').value = p.get('to') || '';
  $('authority').value = p.get('authority') || '';
  $('status').value = p.get('status') || '';
  $('sort').value = p.get('sort') || ($('query').value ? 'relevance' : 'date');
  const t = new Set((p.get('topics') || '').split(',').filter(Boolean));
  $('topic').querySelectorAll('input').forEach(c => { c.checked = t.has(c.value); });
}

function params() {
  const p = new URLSearchParams();
  const q = $('query').value.trim();
  if (q) p.set('q', q);
  for (const k of ['from', 'to', 'authority', 'status']) if ($(k).value) p.set(k, $(k).value);
  const t = selectedTopics();
  if (t.length) p.set('topics', t.join(','));
  if ($('sort').value !== 'date') p.set('sort', $('sort').value);
  return p;
}

const selectedTopics = () => [...$('topic').querySelectorAll('input:checked')].map(c => c.value);

// ---------- підсвічування ----------
function highlightRe() {
  if (!terms.length) return null;
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  return new RegExp(sorted.map(termPattern).join('|'), 'giu');
}
function highlight(s, re) {
  if (!re) return esc(s);
  let out = '', last = 0;
  for (const m of s.matchAll(re)) {
    if (!m[0]) continue;
    out += esc(s.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

// ---------- пошук ----------
async function run(append = false) {
  if (!append) page = 0;
  const p = params();
  history.replaceState(null, '', p.toString() ? '?' + p + location.hash : location.pathname + location.hash);
  p.set('page', page);
  ctrl?.abort();
  ctrl = new AbortController();
  const n = selectedTopics().length;
  $('topic-summary').textContent = n ? `Обрано тем: ${n}` : 'Усі теми';
  if (!append) { $('count').textContent = 'Шукаємо…'; $('cards').classList.add('loading'); }
  $('more').disabled = true;
  try {
    const r = await fetch('/api/search?' + p, { signal: ctrl.signal });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    total = d.total;
    terms = d.terms;
    const re = highlightRe();
    const html = d.items.map(it => card(it, re)).join('');
    if (append) $('cards').insertAdjacentHTML('beforeend', html);
    else $('cards').innerHTML = html || '<div class="empty"><h2>Збігів немає</h2><p>Спробуйте коротші ключові слова або розширте період.</p></div>';
    $('count').textContent = `Знайдено ${total.toLocaleString('uk-UA')} ІПК`;
    const q = $('query').value.trim();
    $('context').textContent = q ? `За запитом «${q}» · збіг усіх ключових слів` : 'Консультації з відкритого реєстру ДПС';
    $('more').hidden = (page + 1) * d.pageSize >= total;
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('count').textContent = 'Не вдалося виконати пошук';
    $('cards').innerHTML = '<div class="empty"><p>Оновіть сторінку або спробуйте ще раз.</p></div>';
  } finally {
    $('cards').classList.remove('loading');
    $('more').disabled = false;
  }
}

function card(r, re) {
  const tags = r.topics.map(t => `<span class="tag">${esc(t.name)}</span>`).join('')
    + (r.status && r.status !== 'Діючий' ? `<span class="tag cancelled">${esc(r.status)}</span>` : '');
  return `<article class="card">
    <div class="card-top"><div class="topic-tags">${tags}</div><time>${ua(r.date)}</time></div>
    <h3>ІПК № ${esc(r.number)}</h3>
    <p class="snippet">${highlight(r.excerpt, re)}</p>
    <div class="card-bottom"><span>${esc(r.authority)}</span><button type="button" data-id="${esc(r.id)}">Читати консультацію ↗</button></div>
  </article>`;
}

// ---------- читання ІПК ----------
async function openIpk(id) {
  $('reader-title').textContent = 'Завантажуємо…';
  $('reader-meta').textContent = '';
  $('reader-tags').innerHTML = '';
  $('reader-text').textContent = '';
  if (!$('reader').open) $('reader').showModal();
  try {
    const r = await fetch('/api/ipk/' + encodeURIComponent(id));
    if (!r.ok) throw new Error();
    current = await r.json();
  } catch {
    $('reader-title').textContent = 'ІПК не знайдено';
    return;
  }
  const c = current;
  $('reader-title').textContent = `ІПК № ${c.number} від ${ua(c.date)}`;
  $('reader-tags').innerHTML = c.topics.map(t => `<span class="tag">${esc(t.name)}</span>`).join('');
  $('reader-meta').textContent = [c.authority, c.status, c.court_case ? 'Судова справа ' + c.court_case : '', 'ID реєстру ' + c.id].filter(Boolean).join(' · ');
  $('original').href = c.original_url || `https://drive.google.com/drive/search?q=${encodeURIComponent('id' + c.id)}`;
  $('original').textContent = c.original_url ? 'Завантажити Word ↓' : 'Знайти оригінал на Диску ↗';
  if (c.original_url) $('original').removeAttribute('target'); else $('original').target = '_blank';
  $('download').href = `/api/ipk/${c.id}.txt`;
  $('download').setAttribute('download', c.file_base + '.txt');
  $('reader-text').innerHTML = highlight(c.text, highlightRe());
  $('reader-text').querySelector('mark')?.scrollIntoView({ block: 'center' });
  history.replaceState(null, '', location.pathname + location.search + '#ipk=' + c.id);
}

// ---------- ініціалізація ----------
async function init() {
  try {
    meta = await (await fetch('/api/meta')).json();
  } catch {
    $('snapshot').textContent = 'Не вдалося завантажити базу';
    return;
  }
  $('snapshot').textContent = `База: ${meta.total.toLocaleString('uk-UA')} ІПК · ${ua(meta.minDate)}–${ua(meta.maxDate)}`
    + (meta.updatedAt ? ` · оновлено ${ua(meta.updatedAt.slice(0, 10))}` : '');
  for (const a of meta.authorities) $('authority').add(new Option(`${a.name} (${a.n})`, a.name));
  for (const id of ['from', 'to']) { $(id).min = meta.minDate; $(id).max = meta.maxDate; }
  if (meta.driveFolder) $('folder').href = meta.driveFolder;
  for (const t of [...meta.topics].sort((a, b) => a.name.localeCompare(b.name, 'uk'))) {
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: String(t.id) });
    label.append(box, document.createTextNode(`${t.name} `));
    const n = document.createElement('small');
    n.textContent = `(${t.n})`;
    label.append(n);
    $('topic').append(label);
  }
  const days = meta.maxDate ? Math.floor((Date.now() - Date.parse(meta.maxDate)) / 864e5) : 99;
  if (days > 7) {
    $('stale').innerHTML = `<b>База давно не оновлювалась:</b> останні ІПК від ${ua(meta.maxDate)}. <span>Оновити за 2 хвилини →</span>`;
    $('stale').hidden = false;
  }
  readState();
  await run();
  const m = location.hash.match(/ipk=(\d+)/);
  if (m) openIpk(m[1]);
}

let timer;
const soon = () => { clearTimeout(timer); timer = setTimeout(() => run(), 250); };

$('search').addEventListener('submit', e => {
  e.preventDefault();
  $('sort').value = $('query').value.trim() ? 'relevance' : 'date';
  run();
});
for (const id of ['from', 'to', 'authority', 'status', 'sort']) $(id).addEventListener('change', () => run());
$('topic').addEventListener('change', soon);
document.querySelectorAll('[data-query]').forEach(b => b.addEventListener('click', () => {
  $('query').value = b.dataset.query;
  $('search').requestSubmit();
}));
$('reset').onclick = () => {
  $('query').value = '';
  for (const id of ['from', 'to', 'authority', 'status']) $(id).value = '';
  $('topic').querySelectorAll('input').forEach(c => { c.checked = false; });
  $('sort').value = 'date';
  run();
};
$('cards').onclick = e => { const b = e.target.closest('[data-id]'); if (b) openIpk(b.dataset.id); };
$('more').onclick = () => { page++; run(true); };
$('close').onclick = () => $('reader').close();
$('reader').addEventListener('close', () => history.replaceState(null, '', location.pathname + location.search));
$('reader').addEventListener('click', e => {
  if (e.target !== $('reader')) return;
  const r = $('reader').getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $('reader').close();
});
$('copy-link').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $('copy-link').textContent = 'Скопійовано ✓'; }
  catch { $('copy-link').textContent = location.href; }
  setTimeout(() => { $('copy-link').textContent = 'Скопіювати посилання'; }, 2000);
};
document.addEventListener('click', e => {
  const box = $('topic-box');
  if (box.open && !box.contains(e.target)) box.open = false;
});

init();
