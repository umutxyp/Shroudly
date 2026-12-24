import data from './lang-data.json';

/* Intl for all 31 languages. On Windows the window is WebView2, and Chromium
 * leaves out the data of ten of them (az, be, kk, ku, ky, my, ps, tg, tk,
 * uz): country names came out in English and "2 min ago" as "-2 min". Where
 * the system's Intl has the language it is used; where not, the same texts
 * come from lang-data.json (scripts/gen-lang-data.js). */

const base = (language) => String(language || 'en').split('-')[0];

/* A language Intl has no data for is answered in the language of Windows,
 * whichever that is, and the list of supported ones names some of them all the
 * same. So: does it name one of these countries as the language does? No other
 * language writes them so (tests/net/lang-data.test.js). */
const TELLING = ['US', 'ZA', 'KR'];
const missing = new Map();
export function lacks(language) {
  const l = base(language);
  if (!data[l]) return null;
  if (!missing.has(l)) {
    let there = false;
    try {
      const names = new Intl.DisplayNames([l], { type: 'region' });
      there = TELLING.some((cc) => names.of(cc) === data[l].regions[cc]);
    } catch {}
    missing.set(l, there ? null : data[l]);
  }
  return missing.get(l);
}

const fill = (d, s, n, options) => {
  const form = typeof s === 'string' ? s : s[new Intl.PluralRules(d.plural).select(n)] ?? s.other ?? Object.values(s)[0];
  return form.replace('{n}', () => new Intl.NumberFormat(d.num, options).format(n));
};

export function number(n, language, options) {
  return new Intl.NumberFormat(lacks(language)?.num || language || undefined, options).format(n);
}

/* "46 kB/s", "3 hr": n of a unit, short. */
export function unitText(n, unit, language, options) {
  const d = lacks(language);
  if (d?.units[unit]) return fill(d, d.units[unit], n, options);
  return new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'short', ...options }).format(n);
}

/* "now", "2 min. ago", "yesterday": n minutes, hours or days ago. */
export function agoText(n, unit, language, style = 'short') {
  const d = lacks(language);
  if (!d) return new Intl.RelativeTimeFormat(language, { numeric: 'auto', style }).format(n ? -n : 0, n ? unit : 'second');
  const s = d[style] || d.short;
  if (!n) return s.now;
  return s[`${unit}Words`]?.[n] ?? fill(d, s[unit], n);
}

export function countryName(cc, language) {
  const own = lacks(language)?.regions[cc];
  if (own) return own;
  try { return new Intl.DisplayNames([language || 'en', 'en'], { type: 'region' }).of(cc) || cc; } catch { return cc; }
}

/* "25 Dec 2026" */
export function dateText(at, language) {
  const d = lacks(language);
  const date = new Date(at);
  if (!d) return date.toLocaleDateString(language || undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const plain = { useGrouping: false };
  return d.date.replace('{day}', number(date.getDate(), language, plain)).replace('{month}', d.months[date.getMonth()]).replace('{year}', number(date.getFullYear(), language, plain));
}

/* The locale to write clock times and plain numbers with. */
export const plainLocale = (language) => lacks(language)?.num || language || undefined;
