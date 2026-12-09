// Спільна логіка пошуку: нормалізація, ключові слова, FTS-запит, уривки.

const STOP = new Set(['при', 'для', 'або', 'про', 'щодо', 'на', 'та', 'і', 'й', 'у', 'в', 'з', 'із', 'за', 'як', 'чи', 'це', 'що', 'до', 'від', 'податок']);
const APOS = /[’'ʼ`‘]/g;

/** Нормалізація для індексу та запиту: нижній регістр, без апострофів, ґ→г. */
export function normalize(s) {
  return String(s || '').toLowerCase().replace(APOS, '').replace(/ґ/g, 'г').replace(/ё/g, 'е');
}

/** Стискає зайві пробіли й порожні рядки, зберігаючи абзаци. */
export function compactText(t) {
  return String(t || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Ключові слова запиту. Довгі слова обрізаються на 2 літери (грубе відсікання закінчень),
 * далі кожне слово шукається як початок слова: «дивіденди» → «дивіденд*».
 */
export function queryTerms(q) {
  const words = normalize(q).match(/[\p{L}\d]+/gu) || [];
  const out = [];
  for (const w of words) {
    if (STOP.has(w) || (w.length < 2 && !/^\d$/.test(w))) continue;
    const isNum = /^\d+$/.test(w);
    const t = !isNum && w.length > 6 ? w.slice(0, -2) : w;
    if (!out.some(o => o.t === t)) out.push({ t, prefix: !isNum });
  }
  return out.slice(0, 12);
}

/** FTS5-запит: усі слова мають бути в тексті (AND). */
export function ftsQuery(terms) {
  return terms.map(({ t, prefix }) => `"${t.replace(/"/g, '')}"${prefix ? '*' : ''}`).join(' ');
}

/** Регулярний вираз для пошуку слова в оригінальному тексті (з апострофами та ґ). */
export function termPattern(t) {
  const chars = [...t].map(c => {
    if (c === 'г') return '[гґ]';
    if (c === 'е') return '[её]';
    return c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return '(?<![\\p{L}\\d])' + chars.join("[’'ʼ`‘]?");
}

export function termsRegex(terms) {
  if (!terms.length) return null;
  const sorted = [...terms].sort((a, b) => b.t.length - a.t.length);
  return new RegExp(sorted.map(x => termPattern(x.t)).join('|'), 'giu');
}

/** Уривок навколо першого збігу (як у прототипі: −80 / +350 символів). */
export function excerpt(text, terms) {
  let at = -1;
  if (terms.length) {
    // кандидати — перші збіги кожного слова; обираємо вікно, де зустрічається найбільше різних слів
    const res = terms.map(term => new RegExp(termPattern(term.t), 'giu'));
    const starts = [];
    for (const re of res) {
      re.lastIndex = 0;
      let m, k = 0;
      while ((m = re.exec(text)) && k++ < 20) starts.push(m.index);
    }
    let best = -1;
    for (const s of starts) {
      const win = text.slice(Math.max(0, s - 80), s + 270);
      const score = res.filter(re => { re.lastIndex = 0; return re.test(win); }).length;
      if (score > best || (score === best && s < at)) { best = score; at = s; }
      if (best === res.length && at === s) break;
    }
  }
  if (at < 0) {
    // без запиту — початок суті консультації
    const p = text.search(/Платник|Товариств|звернення|просить/i);
    at = p > 0 ? p : 0;
  }
  const start = Math.max(0, at - 80);
  const body = text.slice(start, start + 350).replace(/\s+/g, ' ').trim();
  return (start ? '…' : '') + body + (text.length > start + 350 ? '…' : '');
}

/** Числова частина номера ІПК для сортування: «6904/ІПК/…» → 6904. */
export function numberInt(number) {
  const m = String(number || '').match(/^\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

export function shortNumber(number) {
  return String(number || '').replace(/\s*ІПК\s*$/u, '').trim();
}

export async function gzip(str) {
  const stream = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(bytes) {
  if (!bytes) return '';
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
}

export function fileBase(r) {
  return `${r.reg_date}_IPK_${r.num_int ?? 'x'}_id${r.id}`;
}
