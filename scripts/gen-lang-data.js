/* Country names, units, dates and "how long ago" in the languages Chromium
 * has no data for: on Windows the window is WebView2, whose Intl knows az, be,
 * kk, ku, ky, my, ps, tg, tk and uz by name only, so it wrote "Germany" and
 * "-2 min" there. Node's full ICU has them all; this writes what the window
 * needs into components/lang-data.json (read by components/intl.js).
 *   node scripts/gen-lang-data.js [--check] */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'components', 'lang-data.json');

// A language Chromium does have that writes numbers the same way, and one
// whose plural rule is the same.
const LIKE = {
  az: ['tr', 'tr'], be: ['pl', 'uk'], kk: ['uk', 'tr'], ku: ['tr', 'tr'], ky: ['uk', 'tr'],
  my: ['en-u-nu-mymr', 'tr'], ps: ['fa', 'tr'], tg: ['uk', 'tr'], tk: ['uk', 'tr'], uz: ['uk', 'tr'],
};
const UNITS = ['hour', 'minute', 'second', 'byte-per-second', 'kilobyte-per-second', 'megabyte-per-second'];
const OLD = new Set(['AN', 'BU', 'CS', 'DD', 'FX', 'NT', 'QU', 'SU', 'TP', 'UK', 'YD', 'YU', 'ZR', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);

function regions(l) {
  const mine = new Intl.DisplayNames([l], { type: 'region', fallback: 'none' });
  const en = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const out = {};
  for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) {
    const cc = String.fromCharCode(a, b);
    let name, known;
    try { known = en.of(cc); name = mine.of(cc); } catch { continue; }
    if (known && name && name !== cc && !OLD.has(cc)) out[cc] = name;
  }
  return out;
}

/* The sentence around the number: one text, or one for each plural form. */
function sentence(l, like, write, values) {
  const num = new Intl.NumberFormat(like[0], { maximumFractionDigits: 1 });
  const form = new Intl.PluralRules(like[1]);
  const by = {};
  for (const n of values) {
    const s = write(n);
    const at = s.indexOf(num.format(n));
    if (at < 0) throw new Error(`${l}: ${n} is not in "${s}"`);
    const t = `${s.slice(0, at)}{n}${s.slice(at + num.format(n).length)}`;
    const f = form.select(n);
    if (by[f] !== undefined && by[f] !== t) throw new Error(`${l}: two ways to write ${f}: "${by[f]}" and "${t}"`);
    by[f] = t;
  }
  const all = [...new Set(Object.values(by))];
  return all.length === 1 ? all[0] : by;
}

function agoOf(l, like, style) {
  const rtf = new Intl.RelativeTimeFormat(l, { numeric: 'auto', style });
  const out = { now: rtf.format(0, 'second') };
  for (const u of ['minute', 'hour', 'day']) {
    // "yesterday", and the day before it where a language has a word for it.
    const words = {};
    const plain = [];
    for (let n = 1; n <= 60; n++) {
      const parts = rtf.formatToParts(-n, u);
      if (parts.length === 1 && parts[0].type === 'literal') words[n] = parts[0].value; else plain.push(n);
    }
    out[u] = sentence(l, like, (n) => rtf.format(-n, u), plain);
    if (Object.keys(words).length) out[`${u}Words`] = words;
  }
  return out;
}

function make() {
  const out = {};
  for (const l of Object.keys(LIKE)) {
    const like = LIKE[l];
    if (Intl.DisplayNames.supportedLocalesOf([l]).length === 0) throw new Error(`this Node has no full ICU (${l})`);
    const units = {};
    const values = [0, 0.4, 1.5, 9.9, ...Array.from({ length: 200 }, (_, i) => i + 1), 985];
    for (const unit of UNITS) {
      const f = new Intl.NumberFormat(l, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });
      units[unit] = sentence(l, like, (n) => f.format(n), values);
    }
    const date = new Intl.DateTimeFormat(l, { calendar: 'gregory', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const partsOf = (m) => date.formatToParts(new Date(Date.UTC(2026, m, 25)));
    out[l] = {
      num: like[0], plural: like[1], units,
      short: agoOf(l, like, 'short'), long: agoOf(l, like, 'long'),
      date: partsOf(0).map((p) => (p.type === 'literal' ? p.value : `{${p.type}}`)).join(''),
      months: Array.from({ length: 12 }, (_, m) => partsOf(m).find((p) => p.type === 'month').value),
      regions: regions(l),
    };
  }
  return `${JSON.stringify(out)}\n`;
}

module.exports = { make, LIKE, UNITS };
if (require.main === module) {
  const text = make();
  if (process.argv.includes('--check')) {
    // Another Node has another CLDR: only what is missing counts.
    const now = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    for (const l of Object.keys(LIKE)) if (!now[l]) { console.error(`[lang-data] ${l} is missing`); process.exit(1); }
  } else {
    fs.writeFileSync(FILE, text);
  }
  console.log(`[lang-data] ${Object.keys(LIKE).length} languages, ${text.length} characters`);
}
