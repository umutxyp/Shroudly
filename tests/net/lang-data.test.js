'use strict';

/* Chromium (WebView2 on Windows) leaves out the data of ten of the app's
 * languages: the map named the countries in English there and the site list
 * said "-2 min". components/intl.js fills them in from lang-data.json; here
 * with an Intl that knows as little as Chromium's, against Node's full one. */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('lang-data');
const eq = (got, want, msg) => t.ok(got === want, got === want ? msg : `${msg} (got ${JSON.stringify(got)}, not ${JSON.stringify(want)})`);
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'components', 'lang-data.json'), 'utf8'));
const TEN = ['az', 'be', 'kk', 'ku', 'ky', 'my', 'ps', 'tg', 'tk', 'uz'];

const real = Intl;
const first = (l) => String([].concat(l)[0]).split('-')[0];
// What Chromium has no data for it writes in its default language: that of
// Windows (seen in Chrome 159 for all ten).
const chromium = (windows) => {
  const poor = (l) => (!l || TEN.includes(first(l)) ? windows : l);
  return {
    DisplayNames: function (l, o) { return new real.DisplayNames(poor(l), o); },
    NumberFormat: function (l, o) { return new real.NumberFormat(poor(l), o); },
    PluralRules: function (l, o) { return new real.PluralRules(poor(l), o); },
    RelativeTimeFormat: function (l, o) { return new real.RelativeTimeFormat(poor(l), o); },
  };
};
function load(Intl) {
  const src = fs.readFileSync(path.join(ROOT, 'components', 'intl.js'), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  return new Function('data', 'Intl', `${src}\nreturn { number, unitText, agoText, countryName, dateText, plainLocale, lacks };`)(data, Intl);
}

(async () => {
  const w = load(chromium('en-US'));
  eq(Object.keys(data).sort().join(), TEN.join(), 'the ten languages Chromium has no data for are there');
  eq(TEN.filter((l) => !w.lacks(l)).join(), '', 'they are recognised as missing');
  const all = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  eq(all.filter((l) => !TEN.includes(l) && w.lacks(l)).join(), '', 'and no other language is');
  // The window's language is not the language of Windows.
  const texts = (x) => JSON.stringify([...TEN, 'tr', 'ru', 'de', 'fa'].map((l) => [
    x.countryName('DE', l), x.countryName('US', l), x.agoText(2, 'minute', l), x.agoText(1, 'day', l, 'long'),
    x.unitText(3, 'hour', l), x.number(12345.6, l), x.dateText(new Date(2026, 11, 5).getTime(), l),
  ]));
  for (const windows of ['tr-TR', 'ru-RU', 'de-DE', 'fa-IR', 'en-GB']) {
    const x = load(chromium(windows));
    eq(TEN.filter((l) => !x.lacks(l)).join(), '', `a Windows in ${windows}: they are recognised there too`);
    eq(texts(x), texts(w), `a Windows in ${windows}: the same names, times, numbers and dates`);
  }
  // Every language Windows can be in, not just those of the app.
  const TELLING = ['US', 'ZA', 'KR'];
  const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
  const tags = letters.flatMap((a) => letters.flatMap((b) => [a + b, ...letters.map((c) => a + b + c)]));
  const every = real.DisplayNames.supportedLocalesOf(tags.concat('zh-Hant', 'sr-Latn', 'pt-PT', 'es-MX', 'fr-CA', 'az-Cyrl', 'uz-Cyrl'));
  const alike = [];
  for (const other of every) {
    const names = new real.DisplayNames([other], { type: 'region' });
    for (const l of TEN) if (first(other) !== l) for (const cc of TELLING) if (names.of(cc) === data[l].regions[cc]) alike.push(`${other} ${cc} = ${l}`);
  }
  eq(alike.join(), '', `no other language (${every.length}) names the telling countries as one of the ten does`);
  t.ok(every.length > 100, 'and there were languages to compare');
  const full = load(real);
  eq(all.filter((l) => full.lacks(l)).join(), '', "a system whose Intl has everything (macOS, Linux) uses the system's own");

  // Another ICU writes some words differently (CLDR changes; Debian's Node
  // brings its own): compared only with the one the file was written with.
  const written = process.versions.icu.split('.')[0] === '78';
  const same = (a, b) => a.replace(/[\u202f\u00a0]/g, ' ') === b.replace(/[\u202f\u00a0]/g, ' ');
  const wrong = [];
  let checked = 0;
  for (const l of written ? TEN : []) {
    const name = new Intl.DisplayNames([l], { type: 'region' });
    if (name.of('DE') !== data[l].regions.DE) continue; // another CLDR
    for (const cc of Object.keys(data[l].regions)) { checked++; if (w.countryName(cc, l) !== name.of(cc)) wrong.push(`${l} ${cc}`); }
    for (const style of ['short', 'long']) {
      const rtf = new Intl.RelativeTimeFormat(l, { numeric: 'auto', style });
      if (rtf.format(-3, 'minute') !== w.agoText(3, 'minute', l, style)) continue;
      for (const u of ['minute', 'hour', 'day']) for (let n = 1; n < 60; n++) {
        checked++;
        if (!same(w.agoText(n, u, l, style), rtf.format(-n, u))) wrong.push(`${l} ${u} ${n}: ${w.agoText(n, u, l, style)} / ${rtf.format(-n, u)}`);
      }
    }
    for (const n of [0, 1, 2, 5, 21, 46, 285, 0.5, 9.9]) for (const u of ['hour', 'minute', 'second', 'kilobyte-per-second', 'megabyte-per-second']) {
      checked++;
      const f = new Intl.NumberFormat(l, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 1 }).format(n);
      if (!same(w.unitText(n, u, l, { maximumFractionDigits: 1 }), f)) wrong.push(`${l} ${u} ${n}: ${w.unitText(n, u, l)} / ${f}`);
    }
    for (const n of [7, 1204, 12345.6]) { checked++; if (!same(w.number(n, l), new Intl.NumberFormat(l).format(n))) wrong.push(`${l} ${n}: ${w.number(n, l)}`); }
  }
  eq(wrong.slice(0, 5).join(' | '), '', `the texts are what a complete Intl writes (${checked} compared)`);
  t.ok(!written || checked > 1000, written ? 'and there was something to compare' : `not compared: ICU ${process.versions.icu}`);

  eq(w.countryName('DE', 'kk'), 'Германия', 'Kazakh: Germany in Kazakh');
  eq(w.agoText(2, 'minute', 'uz'), '2 daqiqa oldin', 'Uzbek: "2 minutes ago", not "-2 min"');
  eq(w.agoText(3, 'day', 'be'), '3 дні таму', 'Belarusian: the form that goes with three');
  eq(w.agoText(5, 'day', 'be'), '5 дзён таму', 'and with five');
  eq(w.agoText(1, 'day', 'az'), 'dünən', 'Azerbaijani: yesterday');
  eq(w.agoText(0, 'second', 'tk'), 'häzir', 'Turkmen: now');
  eq(w.dateText(new Date(2026, 11, 25).getTime(), 'az'), '25 dek 2026', 'a date with its month in the language');
  eq(w.dateText(new Date(2026, 11, 5).getTime(), 'my').search(/[\u1041-\u1049]/) >= 0 && w.dateText(new Date(2026, 11, 5).getTime(), 'my').includes(data.my.months[11]), true, 'Burmese: a date with its month in words, not 12/5');
  eq(w.countryName('DE', 'tr'), 'Almanya', "a language Chromium has: Chromium's own");
  eq(w.countryName('XX', 'uz'), new real.DisplayNames(['en'], { type: 'region' }).of('XX'), 'an unknown code does not break it');
  eq(TEN.filter((l) => Object.keys(data[l].regions).length < 240 || data[l].months.length !== 12).join(), '', 'every country and month is there');

  // Nobody asks Intl directly any more.
  const files = fs.readdirSync(path.join(ROOT, 'components')).filter((f) => f.endsWith('.js') && f !== 'intl.js');
  const direct = files.filter((f) => /Intl\.(DisplayNames|NumberFormat|RelativeTimeFormat|PluralRules)|toLocaleString\(|toLocaleDateString\(/.test(fs.readFileSync(path.join(ROOT, 'components', f), 'utf8')));
  eq(direct.join(), '', 'every component writes names, numbers and times through intl.js');
  console.log(`lang-data: ${t.count} passed`);
})().catch((e) => { console.error(e.message); process.exit(1); });
