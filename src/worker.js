// IPK-NB — API пошуку індивідуальних податкових консультацій (Cloudflare Worker + D1)
import {
  normalize, compactText, queryTerms, ftsQuery, excerpt, numberInt, shortNumber,
  gzip, gunzip, fileBase,
} from '../public/lib.js';

const PAGE = 12;
const MAX_IMPORT = 10; // записів за один запит (ліміт запитів D1 на виклик)
let metaCache = null;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(request, env, url);
      return env.ASSETS.fetch(request);
    } catch (e) {
      console.error(e);
      return json({ error: 'Помилка сервера', detail: String(e && e.message || e) }, 500);
    }
  },
};

async function api(request, env, url) {
  const p = url.pathname;
  const m = request.method;

  if (m === 'GET' && p === '/api/meta') return json(await meta(env), 200, 60);
  if (m === 'GET' && p === '/api/search') return json(await search(env, url.searchParams));

  let r;
  if (m === 'GET' && (r = p.match(/^\/api\/ipk\/(\d+)$/))) return ipkJson(env, Number(r[1]));
  if (m === 'GET' && (r = p.match(/^\/api\/ipk\/(\d+)\.txt$/))) return ipkTxt(env, Number(r[1]));

  if (p.startsWith('/api/update/')) return updateApi(request, env, p, m);

  if (p.startsWith('/api/admin/')) {
    if (!authorized(request, env)) return json({ error: 'Немає доступу' }, 401);
    if (m === 'POST' && p === '/api/admin/import') return json(await importRecords(env, await request.json()));
    if (m === 'POST' && p === '/api/admin/links') return json(await updateLinks(env, await request.json()));
    if (m === 'POST' && p === '/api/admin/topics') return json(await upsertTopics(env, await request.json()));
    if (m === 'GET' && p === '/api/admin/ids') return json(await listIds(env, url.searchParams));
  }
  return json({ error: 'Не знайдено' }, 404);
}

// ---------- Пошук ----------

function filters(params) {
  const where = [];
  const args = [];
  const from = params.get('from');
  const to = params.get('to');
  const authority = params.get('authority');
  const topics = (params.get('topics') || '').split(',').map(Number).filter(Boolean).slice(0, 50);
  const status = params.get('status');
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) { where.push('i.reg_date >= ?'); args.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || '')) { where.push('i.reg_date <= ?'); args.push(to); }
  if (authority) { where.push('i.authority = ?'); args.push(authority); }
  if (status === 'active') where.push("i.status = 'Діючий'");
  if (status === 'cancelled') where.push("i.status <> 'Діючий'");
  if (topics.length) {
    where.push(`i.id IN (SELECT ipk_id FROM ipk_topic WHERE topic_id IN (${topics.map(() => '?').join(',')}))`);
    args.push(...topics);
  }
  return { where, args };
}

async function search(env, params) {
  let q = (params.get('q') || '').slice(0, 300);
  const page = Math.max(0, Math.min(500, Number(params.get('page')) || 0));
  const { where, args } = filters(params);
  // Запит у вигляді номера ІПК («6904/ІПК/99-00-04-01-03») — шукаємо саме за номером
  const num = q.trim().match(/^(\d+)\s*\/\s*[іi][пp][кk](\s*\/\s*[\d-]+)?/iu);
  if (num) {
    where.push('i.number LIKE ?');
    args.push(`${num[1]}/ІПК/${(num[2] || '').replace(/[\s/]/g, '')}%`);
    q = '';
  }
  const terms = queryTerms(q);
  const byRelevance = params.get('sort') === 'relevance' && terms.length;
  const cols = 'i.id, i.number, i.num_int, i.reg_date, i.authority, i.status, i.court_case, i.topics, i.text_gz';

  let countSql, rowsSql, countArgs, rowsArgs;
  if (terms.length) {
    const match = ftsQuery(terms);
    const w = ['ipk_fts MATCH ?', ...where].join(' AND ');
    countSql = `SELECT COUNT(*) AS n FROM ipk_fts JOIN ipk i ON i.id = ipk_fts.rowid WHERE ${w}`;
    rowsSql = `SELECT ${cols} FROM ipk_fts JOIN ipk i ON i.id = ipk_fts.rowid WHERE ${w}
      ORDER BY ${byRelevance ? 'bm25(ipk_fts, 8.0, 1.0),' : ''} i.reg_date DESC, i.num_int DESC LIMIT ? OFFSET ?`;
    countArgs = [match, ...args];
    rowsArgs = [match, ...args, PAGE, page * PAGE];
  } else {
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    countSql = `SELECT COUNT(*) AS n FROM ipk i ${w}`;
    rowsSql = `SELECT ${cols} FROM ipk i ${w} ORDER BY i.reg_date DESC, i.num_int DESC LIMIT ? OFFSET ?`;
    countArgs = args;
    rowsArgs = [...args, PAGE, page * PAGE];
  }

  const [cnt, rows] = await env.DB.batch([
    env.DB.prepare(countSql).bind(...countArgs),
    env.DB.prepare(rowsSql).bind(...rowsArgs),
  ]);
  const total = cnt.results[0]?.n || 0;
  const items = await Promise.all(rows.results.map(async r => ({
    id: String(r.id),
    number: shortNumber(r.number),
    date: r.reg_date,
    authority: r.authority,
    status: r.status,
    court_case: r.court_case,
    topics: parseTopics(r.topics),
    excerpt: excerpt(await gunzip(r.text_gz), terms),
  })));
  return { total, page, pageSize: PAGE, terms: terms.map(t => t.t), items };
}

async function getIpk(env, id) {
  const r = await env.DB.prepare('SELECT * FROM ipk WHERE id = ?').bind(id).first();
  if (!r) return null;
  return {
    id: String(r.id),
    number: shortNumber(r.number),
    number_full: r.number,
    num_int: r.num_int,
    date: r.reg_date,
    authority: r.authority,
    status: r.status,
    court_case: r.court_case,
    topics: parseTopics(r.topics),
    // пряме завантаження Word-файлу з Диску (а не перегляд у браузері)
    original_url: r.drive_id ? `https://drive.google.com/uc?export=download&id=${r.drive_id}` : null,
    txt_url: r.txt_drive_id ? `https://drive.google.com/file/d/${r.txt_drive_id}/view` : null,
    file_base: fileBase(r),
    text: await gunzip(r.text_gz),
  };
}

async function ipkJson(env, id) {
  const r = await getIpk(env, id);
  return r ? json(r, 200, 300) : json({ error: 'ІПК не знайдено' }, 404);
}

async function ipkTxt(env, id) {
  const r = await getIpk(env, id);
  if (!r) return new Response('ІПК не знайдено', { status: 404 });
  const head = [
    `ІПК № ${r.number} від ${r.date.split('-').reverse().join('.')}`,
    `Орган: ${r.authority || '—'}`,
    `Тема: ${r.topics.map(t => t.name).join('; ') || '—'}`,
    `Статус: ${r.status || '—'}${r.court_case ? ` · Судова справа ${r.court_case}` : ''}`,
    `Джерело: Єдиний реєстр ІПК ДПС, ID ${r.id}`,
  ].join('\n');
  return new Response('﻿' + head + '\n\n' + r.text + '\n', {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${r.file_base}.txt"`,
      'cache-control': 'private, max-age=300',
    },
  });
}

async function meta(env) {
  if (metaCache && metaCache.at > Date.now() - 10 * 60 * 1000) return metaCache.data;
  const [tot, auth, tops, upd] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n, MIN(reg_date) AS min, MAX(reg_date) AS max FROM ipk'),
    env.DB.prepare('SELECT authority AS name, COUNT(*) AS n FROM ipk GROUP BY authority ORDER BY n DESC'),
    env.DB.prepare('SELECT t.id, t.name, COUNT(it.ipk_id) AS n FROM topic t LEFT JOIN ipk_topic it ON it.topic_id = t.id GROUP BY t.id ORDER BY t.name'),
    env.DB.prepare("SELECT v FROM kv WHERE k = 'updated_at'"),
  ]);
  const data = {
    total: tot.results[0].n,
    minDate: tot.results[0].min,
    maxDate: tot.results[0].max,
    authorities: auth.results.filter(a => a.name),
    topics: tops.results,
    updatedAt: upd.results[0]?.v || null,
    driveFolder: env.DRIVE_FOLDER_URL || null,
  };
  metaCache = { at: Date.now(), data };
  return data;
}

// ---------- Адміністрування (додавання ІПК) ----------

function authorized(request, env) {
  const h = request.headers.get('authorization') || '';
  const token = h.replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_TOKEN || !token || token.length !== env.ADMIN_TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ env.ADMIN_TOKEN.charCodeAt(i);
  return diff === 0;
}

/**
 * Додає або оновлює ІПК. Формат запису:
 * { id, number, registration_date, authority, status, court_case_number,
 *   registry_topics:[{id,name}], text, drive_id?, drive_url?, txt_drive_id?, source_url? }
 */
async function importRecords(env, body) {
  const list = Array.isArray(body) ? body : body.records;
  if (!Array.isArray(list) || !list.length) return { error: 'Порожній список' };
  if (list.length > MAX_IMPORT) return { error: `Не більше ${MAX_IMPORT} записів за раз` };
  const stmts = [];
  const done = [];
  for (const x of list) {
    const id = Number(x.id);
    const date = String(x.registration_date || x.date || '').slice(0, 10);
    if (!id || !x.number || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const text = compactText(x.text);
    const topics = (x.registry_topics || x.topics || []).map(t => ({ id: Number(t.id), name: String(t.name) })).filter(t => t.id);
    const metaText = normalize([x.number, topics.map(t => t.name).join(' '), x.court_case_number || ''].join(' '));
    stmts.push(env.DB.prepare(`INSERT INTO ipk (id, number, num_int, reg_date, authority, status, court_case, topics,
        drive_id, drive_url, txt_drive_id, source_url, text_gz, text_len)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET number=excluded.number, num_int=excluded.num_int, reg_date=excluded.reg_date,
        authority=excluded.authority, status=excluded.status, court_case=excluded.court_case, topics=excluded.topics,
        drive_id=COALESCE(excluded.drive_id, ipk.drive_id), drive_url=COALESCE(excluded.drive_url, ipk.drive_url),
        txt_drive_id=COALESCE(excluded.txt_drive_id, ipk.txt_drive_id), source_url=COALESCE(excluded.source_url, ipk.source_url),
        text_gz=excluded.text_gz, text_len=excluded.text_len`).bind(
      id, String(x.number), numberInt(x.number), date, x.authority || null, x.status || null,
      x.court_case_number || null, JSON.stringify(topics),
      x.drive_id || null, x.drive_url || null, x.txt_drive_id || null, x.source_url || null,
      await gzip(text), text.length));
    stmts.push(env.DB.prepare('DELETE FROM ipk_fts WHERE rowid = ?').bind(id));
    stmts.push(env.DB.prepare('INSERT INTO ipk_fts (rowid, meta, body) VALUES (?,?,?)').bind(id, metaText, normalize(text)));
    stmts.push(env.DB.prepare('DELETE FROM ipk_topic WHERE ipk_id = ?').bind(id));
    if (topics.length) {
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO ipk_topic (ipk_id, topic_id) VALUES ${topics.map(() => '(?,?)').join(',')}`)
        .bind(...topics.flatMap(t => [id, t.id])));
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO topic (id, name) VALUES ${topics.map(() => '(?,?)').join(',')}`)
        .bind(...topics.flatMap(t => [t.id, t.name])));
    }
    done.push(String(id));
  }
  if (stmts.length) {
    stmts.push(env.DB.prepare("INSERT INTO kv (k, v) VALUES ('updated_at', datetime('now')) ON CONFLICT(k) DO UPDATE SET v = excluded.v"));
    await env.DB.batch(stmts);
  }
  metaCache = null;
  return { imported: done.length, ids: done, skipped: list.length - done.length };
}

/** Прив'язка ІПК до файлів на Диску: [{id, drive_id?, drive_url?, txt_drive_id?}] */
async function updateLinks(env, body) {
  const list = Array.isArray(body) ? body : body.links;
  if (!Array.isArray(list)) return { error: 'Очікується список' };
  const stmts = list.slice(0, 500).filter(x => Number(x.id)).map(x => env.DB.prepare(
    `UPDATE ipk SET drive_id = COALESCE(?, drive_id), drive_url = COALESCE(?, drive_url),
       txt_drive_id = COALESCE(?, txt_drive_id) WHERE id = ?`)
    .bind(x.drive_id || null, x.drive_url || null, x.txt_drive_id || null, Number(x.id)));
  let updated = 0;
  for (let i = 0; i < stmts.length; i += 45) {
    const res = await env.DB.batch(stmts.slice(i, i + 45));
    updated += res.reduce((s, r) => s + (r.meta?.changes || 0), 0);
  }
  return { updated };
}

async function upsertTopics(env, body) {
  const list = (Array.isArray(body) ? body : []).map(t => ({ id: Number(t.ID ?? t.id), name: String(t.NAME ?? t.name) })).filter(t => t.id);
  if (!list.length) return { error: 'Порожній список' };
  await env.DB.batch(list.map(t => env.DB.prepare('INSERT INTO topic (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name').bind(t.id, t.name)));
  metaCache = null;
  return { topics: list.length };
}

/** Які ID вже є в базі за період — щоб не завантажувати повторно. */
async function listIds(env, params) {
  const from = params.get('from') || '0000-00-00';
  const to = params.get('to') || '9999-99-99';
  const r = await env.DB.prepare('SELECT id, drive_id, txt_drive_id FROM ipk WHERE reg_date BETWEEN ? AND ? ORDER BY id').bind(from, to).all();
  return { count: r.results.length, items: r.results };
}

// ---------- Оновлення зі сторінки реєстру ДПС ----------
// Помічник (public/dps-helper.js) працює в браузері працівника на cabinet.tax.gov.ua
// після того, як людина сама виконала пошук і пройшла капчу. Він надсилає сюди
// метадані з результатів пошуку та файл ІПК, який сторінка ДПС віддає для завантаження.

const DPS_ORIGIN = 'https://cabinet.tax.gov.ua';
const FILE_MAGIC = [
  [0xd0, 0xcf, 0x11, 0xe0], // DOC (OLE)
  [0x50, 0x4b, 0x03, 0x04], // DOCX (ZIP)
  [0x7b, 0x5c, 0x72, 0x74], // {\rt — RTF
  [0x25, 0x50, 0x44, 0x46], // %PDF
];

function cors(res, request) {
  const origin = request.headers.get('origin');
  const h = new Headers(res.headers);
  if (origin === DPS_ORIGIN) {
    h.set('access-control-allow-origin', origin);
    h.set('access-control-allow-methods', 'GET, POST, OPTIONS');
    h.set('access-control-allow-headers', 'content-type');
    h.set('access-control-max-age', '86400');
    h.set('vary', 'origin');
  }
  return new Response(res.body, { status: res.status, headers: h });
}

async function updateApi(request, env, p, m) {
  if (m === 'OPTIONS') return cors(new Response(null, { status: 204 }), request);
  let res;
  if (m === 'GET' && p === '/api/update/status') res = json(await updateStatus(env));
  else if (m === 'POST' && p === '/api/update/check') res = json(await updateCheck(env, await request.json()));
  else if (m === 'POST' && p === '/api/update/submit') {
    const origin = request.headers.get('origin');
    if (origin && origin !== DPS_ORIGIN) res = json({ error: 'Невідоме джерело' }, 403);
    else res = await updateSubmit(env, await request.json());
  } else res = json({ error: 'Не знайдено' }, 404);
  return cors(res, request);
}

async function updateStatus(env) {
  const [mx, kv] = await env.DB.batch([
    env.DB.prepare('SELECT MAX(reg_date) AS max, COUNT(*) AS n FROM ipk'),
    env.DB.prepare("SELECT k, v FROM kv WHERE k IN ('updated_at', 'last_dps_update', 'last_dps_count')"),
  ]);
  const kvs = Object.fromEntries(kv.results.map(r => [r.k, r.v]));
  const max = mx.results[0].max;
  // Пропонуємо шукати з запасом у 7 днів: ІПК інколи з'являються в реєстрі із запізненням
  const from = new Date(Date.parse(max || '2026-12-01') - 7 * 864e5).toISOString().slice(0, 10);
  return {
    total: mx.results[0].n,
    maxDate: max,
    lastUpdate: kvs.last_dps_update || kvs.updated_at || null,
    lastCount: kvs.last_dps_count ? Number(kvs.last_dps_count) : null,
    suggestFrom: from,
    driveReady: Boolean(env.APPS_SCRIPT_URL),
  };
}

async function updateCheck(env, body) {
  const ids = (body?.ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 2000);
  if (!ids.length) return { missing: [] };
  const have = new Set();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT id FROM ipk WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    r.results.forEach(x => have.add(x.id));
  }
  return { missing: ids.filter(id => !have.has(id)).map(String), existing: have.size };
}

/** Дата з реєстру: «2026-12-04T00:00:00», «2026-12-04» або «04.12.2026» → «2026-12-04». */
function isoDate(s) {
  s = String(s || '');
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  if (/^\d{12,}$/.test(s)) return new Date(Number(s) + 3 * 3600e3).toISOString().slice(0, 10);
  return null;
}

async function mapTopics(env, keyWord) {
  // Назви тем самі можуть містити коми, тому шукаємо відомі назви в рядку (найдовші першими)
  const norm = s => normalize(s).replace(/[^\p{L}\d]+/gu, ' ').trim();
  let rest = ' ' + norm(keyWord) + ' ';
  if (!rest.trim()) return [];
  const all = (await env.DB.prepare('SELECT id, name FROM topic').all()).results
    .sort((a, b) => b.name.length - a.name.length);
  const found = [];
  for (const t of all) {
    const n = ' ' + norm(t.name) + ' ';
    const at = rest.indexOf(n);
    if (at >= 0) {
      found.push({ id: t.id, name: t.name, at });
      rest = rest.slice(0, at) + ' '.repeat(n.length - 1) + rest.slice(at + n.length - 1);
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ id, name }) => ({ id, name }));
}

async function updateSubmit(env, body) {
  const r = body?.record || {};
  const id = Number(r.id);
  const number = String(r.number || '').trim();
  const date = isoDate(r.regDate ?? r.date);
  if (!Number.isInteger(id) || id <= 0 || !/^\d+\s*\/\s*ІПК\//u.test(number) || !date) {
    return json({ error: 'Некоректний запис', id: r.id }, 400);
  }
  const exists = await env.DB.prepare('SELECT drive_id FROM ipk WHERE id = ?').bind(id).first();
  if (exists) return json({ ok: true, id: String(id), skipped: 'вже є в базі' });

  const b64 = String(body.fileBase64 || '');
  if (!b64 || b64.length > 15e6) return json({ error: 'Немає файлу ІПК', id: String(id) }, 400);
  const head = Uint8Array.from(atob(b64.slice(0, 8)), c => c.charCodeAt(0));
  if (!FILE_MAGIC.some(sig => sig.every((v, i) => head[i] === v))) return json({ error: 'Файл не схожий на документ ІПК', id: String(id) }, 400);
  if (!env.APPS_SCRIPT_URL) return json({ error: 'Збереження на Диск ще не налаштоване', id: String(id) }, 503);

  const numInt = numberInt(number);
  const fname = String(body.fname || 'ipk.doc');
  const ext = (fname.match(/\.(docx|doc|rtf|pdf)$/i)?.[1] || 'doc').toLowerCase();
  const base = `${date}_IPK_${numInt ?? 'x'}_id${id}`;

  // Apps Script: зберегти оригінал і TXT у папку «ІПК база», повернути текст
  const res = await fetch(env.APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret: env.APPS_SCRIPT_SECRET, action: 'save', base, ext, fileBase64: b64,
      header: [`ІПК № ${number.replace(/\s*ІПК\s*$/u, '')} від ${date.split('-').reverse().join('.')}`,
        `Орган: ${r.authorityName || '—'}`, `Тема: ${r.keyWord || '—'}`, `Статус: ${r.statusName || '—'}`,
        `Джерело: Єдиний реєстр ІПК ДПС, ID ${id}`].join('\n') }),
    redirect: 'follow',
  });
  let saved;
  try { saved = await res.json(); } catch { saved = { error: `Apps Script відповів ${res.status}` }; }
  if (!saved || saved.error || !saved.text) return json({ error: 'Не вдалося зберегти на Диск: ' + (saved?.error || 'немає тексту'), id: String(id) }, 502);

  const topics = await mapTopics(env, r.keyWord);
  const out = await importRecords(env, [{
    id, number, registration_date: date, authority: r.authorityName || null, status: r.statusName || null,
    court_case_number: r.courtCase || r.ncourt || null, registry_topics: topics, text: saved.text,
    drive_id: saved.drive_id, txt_drive_id: saved.txt_drive_id, source_url: `${DPS_ORIGIN}/registers/ipk`,
  }]);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO kv (k, v) VALUES ('last_dps_update', datetime('now')) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
  ]);
  return json({ ok: true, id: String(id), imported: out.imported, drive_id: saved.drive_id, topics: topics.map(t => t.name) });
}

// ---------- Допоміжне ----------

function parseTopics(s) {
  try { return JSON.parse(s || '[]'); } catch { return []; }
}

function json(data, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-robots-tag': 'noindex',
      'cache-control': maxAge ? `private, max-age=${maxAge}` : 'no-store',
    },
  });
}
