'use strict';

/*
 * News of blocks and cut-offs, one country at a time, from Exa's search
 * (https://exa.ai/docs/reference/search.md).
 *
 * OONI measures the addresses on Citizen Lab's lists; a service blocked last
 * week that is on none of them (Audiomack and JustWatch in Turkey, December
 * 2026) is never measured, so it never reaches the site list. The news names
 * it the same day.
 *
 * What the search says is a hint, never the word on it: pages are written by
 * anybody. An address counts only when it stands, letter for letter, in the
 * text of pages of two publishers that have nothing to do with it (verify).
 * Only the country and its language are sent, nothing about anyone.
 */

const U = require('../site-list/update.js');

const API = 'https://api.exa.ai/search';
const DAY = 86400000;

const SCHEMA = {
  type: 'object',
  required: ['blocks', 'internet'],
  properties: {
    blocks: {
      type: 'array',
      description: 'Websites and apps whose access was blocked in this country, by a court, a ministry, a regulator or the providers, as these pages report it. Not single pages, posts or accounts.',
      items: {
        type: 'object',
        required: ['domain', 'since', 'kind'],
        properties: {
          domain: { type: 'string', description: 'The main address of the blocked service exactly as a page writes it, such as example.com. Empty when no page writes it.' },
          since: { type: 'string', description: 'The day it was blocked, YYYY-MM-DD, or empty.' },
          lifted: { type: 'boolean', description: 'True when the pages say the block has ended.' },
          kind: { type: 'string', enum: ['gambling', 'adult', 'piracy', 'other'], description: 'What the site itself is for the people who open it, never the reason given for its block: a music service or a film guide blocked "for illegal betting" is other. gambling: a betting site or a casino, a mirror or bonus page of one too. adult: pornography. piracy: a site that gives away films, series, music, games or software without a licence. Otherwise other.' },
        },
      },
    },
    internet: { type: 'string', enum: ['normal', 'disrupted', 'cut'], description: 'The internet of the whole country today: cut when it is shut down, disrupted when the pages of the last two days report a nationwide slowdown or partial shutdown, otherwise normal.' },
  },
};

/* What is asked about a country: once in English, once in its own language. */
function questions(cc, c, now) {
  const month = now.toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const ask = (lang) => ({
    query: `${lang ? `${lang} language news: ` : ''}access to a website or app blocked in ${c.en}, ${month}`,
    type: 'auto',
    numResults: 15,
    startPublishedDate: new Date(now.getTime() - 14 * DAY).toISOString(),
    userLocation: cc.toUpperCase(),
    contents: { highlights: true },
    outputSchema: SCHEMA,
    systemPrompt: `Only blocks in ${c.en}. Use what the pages say; never guess an address.`,
  });
  return [null, ...c.lang].map(ask);
}

/* The name a publisher is known by: news.example.co.uk -> example.co.uk. */
function site(host) {
  const l = U.normHost(host).split('.');
  return l.slice(l.length > 2 && U.isRegistry(l.slice(-2).join('.')) ? -3 : -2).join('.');
}

/* `domain` stands in `text` as a name of its own: not inside a longer one
 * (notaudiomack.com, audiomack.com.tr), a mail address, or a page's path. */
function names(text, domain) {
  const d = domain.replace(/[^a-z0-9-]/gi, '\\$&');
  return new RegExp(`(^|[^a-z0-9@._-])(https?://)?(www\\.)?${d}(?![a-z0-9-]|\\.[a-z0-9])`, 'i').test(text);
}

const textOf = (r) => `${r.title || ''}\n${(Array.isArray(r.highlights) ? r.highlights : []).join('\n')}`;

/*
 * The blocks that hold, [{ domain, since }], and the ones that are over,
 * lifted: [domain]. Both by the same rule: two publishers' own text.
 * Gambling, adult and piracy are left out of the site list (policy.json goes
 * by OONI's categories; a name from the news has none, so the answers say the
 * kind). One answer that says so keeps a new name out; a name already listed
 * goes only when two answers say so and none says otherwise (barred), and
 * stays as it is when they do not agree (unsure): Turkey blocks sites "for
 * illegal betting", and on 2027-01-02 Audiomack, a music service, and
 * JustWatch, a film guide, were taken for betting sites and left the list.
 *   answers   Exa's answers for one country ({ results, output })
 *   refuse    (domain) => why it may not be listed, or null (policy, shared
 *             infrastructure, a whole registry)
 */
function verify(answers, { now, refuse, atLeast = 2 }) {
  const pages = new Map();   // one page found twice is one page
  const said = new Map();
  for (const a of answers) {
    for (const r of (a && Array.isArray(a.results) ? a.results : [])) {
      try { const u = new URL(r.url); pages.set(`${u.host}${u.pathname}`, { by: site(u.host), text: textOf(r) }); } catch { /* not a page */ }
    }
    const c = a && a.output && a.output.content;
    for (const b of (c && Array.isArray(c.blocks) ? c.blocks : [])) {
      const d = U.normHost(String((b && b.domain) || '').replace(/^https?:\/\//i, '').split(/[/?#:]/)[0]);
      if (!d) continue;
      const had = said.get(d) || { lifted: false, since: '', kind: '', bad: 0, other: 0 };
      const since = /^\d{4}-\d{2}-\d{2}$/.test(b.since) && Date.parse(b.since) <= now.getTime() ? b.since : '';
      // The earliest day named; lifted once is lifted: not listed from news.
      const bad = ['gambling', 'adult', 'piracy'].includes(b.kind);
      said.set(d, { lifted: had.lifted || b.lifted === true, kind: had.kind || (bad ? b.kind : ''), bad: had.bad + (bad ? 1 : 0), other: had.other + (bad ? 0 : 1), since: [had.since, since].filter(Boolean).sort()[0] || '' });
    }
  }
  const out = []; const dropped = []; const lifted = []; const barred = []; const unsure = [];
  for (const [domain, b] of said) {
    const why = !U.isHostname(domain) ? 'not a name' : refuse(domain) || b.kind;
    const gone = b.bad > 1 && !b.other;
    if (gone && U.isHostname(domain)) barred.push(domain);
    const by = new Set([...pages.values()].filter((p) => p.by !== site(domain) && names(p.text, domain)).map((p) => p.by));
    if (b.kind && !gone && why === b.kind && by.size >= atLeast && !b.lifted) unsure.push(domain);
    if (why || by.size < atLeast) dropped.push({ domain, why: why || `${by.size} publisher(s)` });
    else if (b.lifted) lifted.push(domain);
    else out.push({ domain, since: b.since || now.toISOString().slice(0, 10), by: [...by].sort() });
  }
  return { blocks: out.sort((a, b) => a.domain.localeCompare(b.domain)), lifted: lifted.sort(), barred: barred.sort(), unsure: unsure.sort(), dropped };
}

/* One address listed from the news long ago, that no page has named since:
 * is it still blocked? */
function again(cc, c, domain, now) {
  return {
    query: `is ${domain} still blocked in ${c.en}, or was the block lifted?`,
    type: 'auto',
    numResults: 10,
    userLocation: cc.toUpperCase(),
    contents: { highlights: true },
    outputSchema: { type: 'object', required: ['state'], properties: { state: { type: 'string', enum: ['blocked', 'lifted', 'unknown'], description: `Whether ${domain} is blocked in ${c.en} on ${now.toISOString().slice(0, 10)}, by the newest of these pages. unknown when they do not say.` } } },
    systemPrompt: 'Use what the pages say; never guess.',
  };
}

/* Its answer, believed when two publishers' pages name the address. */
function stateOf(a, domain) {
  const by = new Set();
  for (const r of (a && Array.isArray(a.results) ? a.results : [])) {
    try { const h = site(new URL(r.url).host); if (h !== site(domain) && names(textOf(r), domain)) by.add(h); } catch { /* not a page */ }
  }
  const st = a && a.output && a.output.content && a.output.content.state;
  return by.size >= 2 && (st === 'blocked' || st === 'lifted') ? st : 'unknown';
}

/* A country whose news of blocks hints at trouble with the whole internet is
 * asked about that alone. Until 2027-01-02 the hint was enough, beside any
 * three fresh pages: Belarus and Yemen were told "your country's internet is
 * being cut or slowed" on a day it was only sites that were blocked. */
function outage(cc, c, now) {
  return {
    query: `internet shutdown or nationwide internet slowdown in ${c.en} today`,
    type: 'auto',
    numResults: 15,
    startPublishedDate: new Date(now.getTime() - 2 * DAY).toISOString(),
    userLocation: cc.toUpperCase(),
    contents: { highlights: true },
    outputSchema: { type: 'object', required: ['state'], properties: { state: SCHEMA.properties.internet } },
    systemPrompt: `Only the internet of ${c.en} as a whole, not single sites or apps. Use what the pages say; never guess.`,
  };
}

/* The hint: the worse of a country's answers. */
function hint(answers) {
  const all = answers.map((a) => a && a.output && a.output.content && a.output.content.internet);
  return all.includes('cut') ? 'cut' : all.includes('disrupted') ? 'disrupted' : 'normal';
}

// Said in a page's own words: the internet, and that it is cut or slowed. In
// English and the languages of the countries it happens in most.
const NET = /internet|интернет|інтернет|інтэрнэт|اینترنت|[إا]نترنت|انٹرنیٹ|互联网|網際網路|အင်တာနက်|ኢንተርኔት|इंटरनेट|ইন্টারনেট/i;
const CUT = /shut ?-?down|black ?-?out|outages?|throttl|slow(ed|ing|er|down|s)?\b|disrupt|cut ?-?off|kesinti|kesildi|kesiliyor|yavaşla|отключ|замедл|сбо[йяие]|перебо[йи]|блэкаут|відключ|уповільн|перебо[їй]|адключ|قطع|اختلال|کندی|انقطاع|تعطل|بطء|بندش|断网|斷網|限速|ဖြတ်တောက်|apag[oó]n|corte|gangguan|pemadaman|शटडाउन|बंद|বন্ধ/i;

/* Its answer, believed when pages of three publishers from the last two days
 * say so themselves; else nothing is told. */
function internet(a, now) {
  const s = a && a.output && a.output.content && a.output.content.state;
  const by = new Set();
  for (const r of (a && Array.isArray(a.results) ? a.results : [])) {
    const t = Date.parse(r && r.publishedDate); const text = textOf(r || {});
    if (!(now.getTime() - t <= 2 * DAY && t <= now.getTime() + DAY) || !NET.test(text) || !CUT.test(text)) continue;
    try { by.add(site(new URL(r.url).host)); } catch { /* not a page */ }
  }
  return { state: (s === 'cut' || s === 'disrupted') && by.size >= 3 ? s : 'normal', by: [...by].sort() };
}

/* One question, with the key in a header only. A refusal or a fault throws
 * without the key or the answer's text in it. */
async function search(body, { key, fetchFn = fetch, tries = 3, wait = 4000 }) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchFn(API, { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) return await r.json();
      last = new Error(`HTTP ${r.status}`);
      if (r.status < 500 && r.status !== 429) break;   // asked wrongly, no key, no credit: again helps nothing
    } catch (e) { last = new Error(e && e.name === 'TimeoutError' ? 'no answer in time' : 'could not be reached'); }
    if (i + 1 < tries) await new Promise((res) => setTimeout(res, wait * (i + 1)));
  }
  throw last;
}

/*
 * Every country in turn, four questions at a time, until `budget` dollars
 * are spent. { cc: { blocks, lifted, internet } }; a country no question of which was
 * answered is null: unknown, never "nothing blocked".
 */
async function read(list, { key, now, refuse, held = null, old = [], budget = 1, fetchFn, log = console.log, wait }) {
  const jobs = list.flatMap(({ cc, c }) => questions(cc, c, now).map((body) => ({ cc, body })));
  // old: names to ask about again, [{ cc, c, domain }] -> checked[cc][domain]
  for (const o of old) jobs.push({ cc: o.cc, domain: o.domain, body: again(o.cc, o.c, o.domain, now) });
  const checked = {};
  const got = Object.fromEntries(list.map(({ cc }) => [cc, []]));
  let spent = 0; let asked = 0; let stop = null;
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (jobs.length && !stop) {
      const j = jobs.shift();
      try {
        asked++;
        const a = await search(j.body, { key, fetchFn, wait });
        spent += Number(a && a.costDollars && a.costDollars.total) || 0;
        if (j.domain) (checked[j.cc] = checked[j.cc] || {})[j.domain] = stateOf(a, j.domain); else got[j.cc].push(a);
        if (spent >= budget) stop = `the day's ${budget} dollars are spent`;
      } catch (e) {
        log(`news ${j.cc}: ${e.message}`);
        if (/HTTP 40[123]/.test(e.message)) stop = e.message;
      }
    }
  }));
  if (stop && jobs.length) log(`news: stopped (${stop}); ${jobs.length} questions not asked`);
  // The whole internet, only where an answer hinted at it. No answer: null,
  // what was known stays until it ends by itself.
  const net = {};
  for (const { cc, c } of list) {
    if (!got[cc].length) continue;
    const h = hint(got[cc]);
    // (held: where the internet was measured to falter; elsewhere the word
    // of pages would not be told anyway, and the question costs money.)
    if (h === 'normal' || (held && !held[cc])) { net[cc] = 'normal'; continue; }
    net[cc] = null;
    if (stop) continue;
    try {
      asked++;
      const a = await search(outage(cc, c, now), { key, fetchFn, wait });
      spent += Number(a && a.costDollars && a.costDollars.total) || 0;
      const r = internet(a, now);
      net[cc] = r.state;
      log(`news ${cc}: internet ${h}? ${r.state === 'normal' ? `not told, ${r.by.length} publisher(s)` : `${r.state} (${r.by.join(', ')})`}`);
      if (spent >= budget) stop = `the day's ${budget} dollars are spent`;
    } catch (e) { log(`news ${cc}: ${e.message}`); if (/HTTP 40[123]/.test(e.message)) stop = e.message; }
  }
  log(`news: ${asked} questions, ${spent.toFixed(3)} dollars`);
  const out = {};
  for (const { cc } of list) {
    if (!got[cc].length) { out[cc] = null; continue; }
    const v = verify(got[cc], { now, refuse });
    out[cc] = { blocks: v.blocks, lifted: v.lifted, barred: v.barred, unsure: v.unsure, internet: net[cc] };
    for (const b of v.blocks) log(`news ${cc}: ${b.domain} since ${b.since} (${b.by.join(', ')})`);
    if (v.lifted.length) log(`news ${cc}: no longer blocked: ${v.lifted.join(', ')}`);
    if (v.dropped.length) log(`news ${cc}: left out ${v.dropped.slice(0, 20).map((d) => `${d.domain} (${d.why})`).join(', ')}`);
  }
  return { answers: out, checked };
}

module.exports = { questions, again, stateOf, verify, outage, hint, internet, search, read, names, site, SCHEMA };
