'use strict';

/*
 * The daily watch: what is blocked, down or cut off now, country by country,
 * for the apps to tell people why something does not open.
 *
 *   measured.json  the weekly site list's measurements (OONI)
 *   news.json      blocks the news reports that nobody measures (news.js)
 *   status.json    services' own status pages: down for everybody
 *   IODA           Georgia Tech's outage detection: a country cut off
 *
 * All of it goes into one file for every country, now.json. An app takes the
 * whole file and looks a name up on the device: which site somebody tried,
 * and where they are, is asked of nobody and leaves no trace.
 *
 *   node scripts/watch/watch.js --out <dir> [--news | --news-daily]
 *
 * <dir> holds the site-list branch's files as they are. --news: ask Exa too
 * (EXA_API_KEY; about a third of a dollar a run, never more than EXA_BUDGET,
 * 1 by default) and rebuild the site list with what it found. --news-daily:
 * the same once a day has passed since the last time. Without it only
 * the status pages and IODA are asked, which cost nothing.
 *
 * A source that does not answer leaves what it said last time; what it said
 * ends by itself (KEEP).
 */

const fs = require('fs');
const path = require('path');
const U = require('../site-list/update.js');
const News = require('./news.js');
const COUNTRIES = require('./countries.json');
const STATUS = require('./status.json');
const SERVICES = require('./services.json').services;
const FAMILIES = require('../site-list/families.json');
const POLICY = require('../site-list/policy.json');

const HOUR = 3600000; const DAY = 24 * HOUR;
const LIVE = 'https://shroudly.codeshare.me/v1/map';
const IODA = 'https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events';
// How long each thing holds without being said again.
// A block from the news is asked about again after ASK without a word of it,
// every ASK_EVERY, and goes when it is lifted or nobody has known for KEEP.news.
const ASK = 60 * DAY; const ASK_EVERY = 14 * DAY;
const NEWS_EVERY = 23 * HOUR;
const KEEP = { measured: 45 * DAY, news: 180 * DAY, down: 3 * HOUR, disrupted: 2 * DAY };
const AGENT = 'shroudly-watch (+https://github.com/umutxyp/Shroudly)';
// Our own server's front door turns away any client whose name holds a link.
const OWN_AGENT = 'shroudly-watch';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
/* A name with the others that stand or fall with it (discord.gg with
 * discord.com), so an app may ask by whatever name it met. Only from a
 * service's main name: one of its lesser names being blocked says nothing of
 * the rest. The whole family was taken until 2027-01-01: one dead address of
 * X's in Turkey's measurements told everybody there that X was blocked. */
const whole = (d) => [d, ...(Object.hasOwn(SERVICES, d) ? SERVICES[d] : [])];

async function getJson(url, fetchFn = fetch, agent = AGENT) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(25000), headers: { 'user-agent': agent, accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/* The countries to read the news of: those Shroudly is open in now (the
 * public live total holds numbers only), the ones seen in the last 30 days,
 * and always the first three. seen: { cc: day last seen }. */
function pick(live, seen, now) {
  const day = now.toISOString().slice(0, 10);
  const next = {};
  for (const [cc, d] of Object.entries(isObj(seen) ? seen : {})) if (COUNTRIES.names[cc] && now.getTime() - Date.parse(d) < 30 * DAY) next[cc] = d;
  for (const [cc, n] of Object.entries(isObj(live) ? live : {})) { const c = cc.toLowerCase(); if (COUNTRIES.names[c] && n > 0) next[c] = day; }
  const rest = Object.keys(next).filter((c) => !COUNTRIES.always.includes(c)).sort();
  // The others are read every third day, a third of them a day.
  const turn = Math.floor(now.getTime() / DAY) % 3;
  return { seen: next, list: [...COUNTRIES.always, ...rest.filter((_, i) => i % 3 === turn)].map((cc) => ({ cc, c: COUNTRIES.names[cc] })) };
}

/* Why a name from the news is not listed, or null. */
function refuser(policy = POLICY, families = FAMILIES) {
  const ex = U.makeExcluder(policy); const fam = U.familyDomains(families);
  return (d) => (ex.policy(d) ? 'not listed by our rules' : ex.infra(d) ? 'shared by many sites' : U.isRegistry(d) ? 'a whole registry' : null)
    || (d.split('.').length > 4 ? 'too deep' : null) || (fam.size ? null : 'no families');
}

/* The names to ask about again today, the longest unheard of first. */
function stale(had, now, most = 20) {
  const l = [];
  for (const [cc, names] of Object.entries((isObj(had) && had.v === 1 && had.cc) || {})) {
    if (!COUNTRIES.names[cc]) continue;
    for (const [domain, e] of Object.entries(names)) {
      const quiet = now.getTime() - Date.parse(e && e.last);
      if (quiet > ASK && !(now.getTime() - Date.parse(e.asked) < ASK_EVERY)) l.push({ cc, c: COUNTRIES.names[cc], domain, quiet });
    }
  }
  return l.sort((a, b) => b.quiet - a.quiet).slice(0, most).map(({ cc, c, domain }) => ({ cc, c, domain }));
}

/* Is the news to be read again? GitHub starts its timed jobs hours late or
 * not at all (2026-12: the Monday list 7 to 16 hours late, 2 of 14 hourly
 * watches ran), so an hour of the day says nothing; the last reading does. */
const newsDue = (news, now) => !(now.getTime() - Date.parse(isObj(news) ? news.at : '') < NEWS_EVERY);

/* news.json with this run's answers in: { v, at, seen, cc: { tr: { d: { since, last, asked? } } }, net: { ir: { level, at } } }.
 * What is lifted, or of a kind that is not listed, goes at once; what the
 * answers do not agree on (News.verify, unsure) stays if it was there. */
function mergeNews(had, answers, now, seen, checked = {}) {
  const iso = now.toISOString();
  const out = { v: 1, at: iso, seen, cc: {}, net: {} };
  for (const [cc, names] of Object.entries((isObj(had) && had.v === 1 && had.cc) || {})) {
    for (const [d, e] of Object.entries(names)) if (U.isHostname(d) && now.getTime() - Date.parse(e && e.last) < KEEP.news) (out.cc[cc] = out.cc[cc] || {})[d] = { since: e.since, last: e.last, ...(e.asked ? { asked: e.asked } : {}) };
  }
  for (const [cc, e] of Object.entries((isObj(had) && had.net) || {})) if (now.getTime() - Date.parse(e && e.at) < KEEP.disrupted) out.net[cc] = e;
  for (const [cc, a] of Object.entries(answers || {})) {
    if (!a) continue;   // not answered: as it was
    for (const b of a.blocks) {
      const c = (out.cc[cc] = out.cc[cc] || {}); const e = c[b.domain];
      c[b.domain] = { since: e && e.since < b.since ? e.since : b.since, last: iso };
    }
    for (const d of a.unsure || []) { const e = out.cc[cc] && out.cc[cc][d]; if (e) out.cc[cc][d] = { since: e.since, last: iso }; }
    for (const d of [...(a.lifted || []), ...(a.barred || [])]) if (out.cc[cc]) delete out.cc[cc][d];
    // since: the first day of it, so people are told of one trouble once.
    if (a.internet === 'normal') delete out.net[cc]; else if (a.internet) out.net[cc] = { level: a.internet, since: (out.net[cc] && out.net[cc].since) || iso, at: iso };
  }
  for (const [cc, names] of Object.entries(checked)) {
    for (const [d, st] of Object.entries(names)) {
      const e = out.cc[cc] && out.cc[cc][d];
      if (!e) continue;
      if (st === 'lifted') delete out.cc[cc][d];
      else if (st === 'blocked') out.cc[cc][d] = { since: e.since, last: iso };
      else e.asked = iso;
    }
  }
  for (const cc of Object.keys(out.cc)) if (!Object.keys(out.cc[cc]).length) delete out.cc[cc];
  return out;
}

/* Services with a fault for everybody: [{ name, domains, since }]. Only a
 * major or critical one: a slow login or a broken invoice page does not keep
 * a site from opening. null = the page did not answer. */
function fault(page, j) {
  const s = isObj(j) && isObj(j.status) ? j.status.indicator : null;
  if (!['none', 'minor', 'major', 'critical', 'maintenance'].includes(s)) return null;
  if (s !== 'major' && s !== 'critical') return false;
  const first = (Array.isArray(j.incidents) ? j.incidents : []).filter((i) => i && /major|critical/.test(i.impact)).map((i) => Date.parse(i.started_at || i.created_at)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  // all: the whole service is down, by its own word; else a part of it.
  return { name: page.name, all: s === 'critical', domains: page.domains.flatMap(whole), since: Number.isFinite(first) ? new Date(first).toISOString() : null };
}

/* A country IODA sees cut off now (an event that ended two hours ago at most,
 * which is how far its numbers run behind): its networks no longer answer
 * (ping-slash24), or two of its measures agree. Iran's shutdown of January
 * 2026 shows in all three, Iraq's exam mornings in the first. Its telescope
 * (merit-nt) is left out: it saw month-long "outages" in Turkey, Russia and
 * Iraq in November 2026 that nobody had. */
function isCut(j, now) {
  const on = new Map();   // measure -> the start of its event
  for (const e of (isObj(j) && Array.isArray(j.data) ? j.data : [])) {
    const start = Number(e.start) * 1000; const end = start + Number(e.duration) * 1000;
    if (!['ping-slash24', 'bgp', 'gtr'].includes(e.datasource) || !(Number(e.score) >= (e.datasource === 'ping-slash24' ? 3000 : 1000))) continue;
    if (start <= now.getTime() && end >= now.getTime() - 2 * HOUR) on.set(e.datasource, Math.min(start, on.get(e.datasource) || Infinity));
  }
  return on.has('ping-slash24') || on.size > 1 ? { since: new Date(Math.min(...on.values())).toISOString() } : null;
}

/* IODA sees anything at all in the country now, or did in the last six hours:
 * far less than a cut, and no word on its own. What the news says of a whole
 * country's internet is told only beside it. Pages alone were not enough, even
 * three of them from the last two days: on 2027-01-02 they told the Emirates
 * (pages about Iran), Egypt and Pakistan (one province) that their internet
 * was being cut or slowed, while nothing there had changed. */
function isHeld(j, now) {
  return (isObj(j) && Array.isArray(j.data) ? j.data : []).some((e) => ['ping-slash24', 'bgp', 'gtr'].includes(e.datasource) && Number(e.score) >= 250
    && Number(e.start) * 1000 <= now.getTime() && (Number(e.start) + Number(e.duration)) * 1000 >= now.getTime() - 6 * HOUR);
}

/* now.json, what the apps read. Names are one string a country: a few
 * thousand of them, small on the line and quick to look up. */
function compose({ now, measured, news, down, cut, held, policy = POLICY }) {
  const ex = U.makeExcluder(policy);
  const blocked = {}; const since = {}; const net = {};
  for (const [cc, e] of Object.entries((isObj(measured) && measured.cc) || {})) {
    if (!/^[a-z]{2}$/.test(cc) || now.getTime() - Date.parse(e.at) > KEEP.measured) continue;
    blocked[cc] = new Set(e.names.filter((d) => U.isHostname(d) && !ex.policy(d)).flatMap(whole));
  }
  for (const [cc, names] of Object.entries((isObj(news) && news.cc) || {})) {
    for (const [d, e] of Object.entries(names)) {
      if (!U.isHostname(d) || ex.policy(d)) continue;
      blocked[cc] = blocked[cc] || new Set();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(e.since) ? e.since : null;
      // The day with each of them: an app looks it up by the name it met.
      for (const x of whole(d)) {
        blocked[cc].add(x);
        if (day) { const c = (since[cc] = since[cc] || {}); if (!c[x] || day < c[x]) c[x] = day; }
      }
    }
  }
  for (const [cc, e] of Object.entries((isObj(news) && news.net) || {})) if (held && held[cc]) net[cc] = { level: 'disrupted', since: e.since || e.at };
  for (const [cc, e] of Object.entries(cut || {})) if (e) net[cc] = { level: 'cut', since: e.since };
  const sorted = (o, f = (x) => x) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, f(o[k])]));
  return {
    v: 1, generated: now.toISOString(),
    zones: Object.fromEntries(Object.entries(COUNTRIES.names).map(([cc, c]) => [cc, c.zones.join(' ')])),
    net: sorted(net),
    down: (down || []).slice().sort((a, b) => a.name.localeCompare(b.name)),
    since: sorted(since, (x) => sorted(x)),
    blocked: sorted(blocked, (x) => [...x].sort().join(' ')),
  };
}

async function main() {
  const at = process.argv.indexOf('--out'); const out = at > 0 ? process.argv[at + 1] : null;
  if (!out) { console.error('usage: watch.js --out <dir> [--news]'); process.exit(2); }
  const file = (n) => path.join(out, n);
  const put = (n, o) => fs.writeFileSync(file(n), `${JSON.stringify(o, null, 1)}\n`);
  const now = new Date();
  let news = readJson(file('news.json'));
  const before = readJson(file('now.json'));

  const key = process.env.EXA_API_KEY;
  let p = null;
  if (process.argv.includes('--news') || (process.argv.includes('--news-daily') && newsDue(news, now))) {
    if (!key) throw new Error('EXA_API_KEY is not set');
    let live = null;
    try { live = (await getJson(LIVE, fetch, OWN_AGENT)).countries; } catch (e) { console.log(`live total: ${e.message}; the countries of before`); }
    p = pick(live, news && news.seen, now);
  }

  // Measured first: the news of a whole country's internet is only asked for
  // where something was.
  const cut = {}; const held = {};
  const q = (cc) => `${IODA}?entityType=country&entityCode=${cc.toUpperCase()}&from=${Math.floor(now.getTime() / 1000) - 2 * 86400}&until=${Math.floor(now.getTime() / 1000)}`;
  const watched = [...new Set([...COUNTRIES.always, ...Object.keys((p && p.seen) || (news && news.seen) || {})])];
  for (let i = 0; i < watched.length; i += 4) {
    await Promise.all(watched.slice(i, i + 4).map(async (cc) => {
      try { const j = await getJson(q(cc)); cut[cc] = isCut(j, now); held[cc] = isHeld(j, now); } catch (e) {
        console.log(`ioda ${cc}: ${e.message}`);
        const h = before && before.net && before.net[cc];
        held[cc] = !!h;   // no answer: as it was
        if (h && h.level === 'cut') cut[cc] = { since: h.since };
      }
    }));
  }

  if (p) {
    console.log(`countries: ${p.list.map((x) => x.cc).join(' ')}`);
    const had = news;
    const { answers, checked } = await News.read(p.list, { key, now, refuse: refuser(), held, old: stale(news, now), budget: Number(process.env.EXA_BUDGET) || 1 });
    if (Object.values(answers).some((a) => a !== null)) news = mergeNews(news, answers, now, p.seen, checked);
    // By the timer: what is down and cut off is told all the same, and the
    // news asked for again at the next run.
    else if (process.argv.includes('--news-daily')) console.log('::warning::The search answered for no country; the news of before stays');
    else throw new Error('the search answered for no country; nothing changed');
    if (news !== had) put('news.json', news);
    // The same list with the news' names in; the measured part stays as it is.
    const sites = readJson(file('sites.json'));
    const r = U.build({ now, state: readJson(file('state.json')), previous: sites && sites.domains, categories: new Map(), ooni: {}, news: U.newsNames(news, now) });
    if (r.added.length || r.removed.length) { put('sites.json', r.sites); console.log(`site list: ${r.sites.count} domains; added ${r.added.join(' ') || 'none'}; removed ${r.removed.length}`); }
  }

  const down = [];
  await Promise.all(STATUS.pages.map(async (page) => {
    let f = null;
    try { f = fault(page, await getJson(page.url)); } catch (e) { console.log(`status ${page.name}: ${e.message}`); }
    const had = ((before && before.down) || []).find((d) => d.name === page.name);
    if (f) down.push({ ...f, since: f.since || (had && had.since) || now.toISOString() });
    else if (f === null && had && now.getTime() - Date.parse(before.generated) < KEEP.down) down.push(had);
  }));
  const next = compose({ now, measured: readJson(file('measured.json')), news, down, cut, held });
  // The same as before but for its date: written again only once a day, so the
  // branch does not grow by a commit an hour that says nothing. With a service
  // down or a country cut off, every two hours: the apps believe those for
  // four hours only, so a watch that stopped cannot leave them said for ever.
  const live = next.down.length || Object.keys(next.net).length;
  const same = before && JSON.stringify({ ...before, generated: 0 }) === JSON.stringify({ ...next, generated: 0 });
  if (!same || now.getTime() - Date.parse(before.generated) > (live ? 1.5 : 20) * HOUR) put('now.json', next);
  const line = `now: ${Object.values(next.blocked).reduce((n, s) => n + (s ? s.split(' ').length : 0), 0)} blocks in ${Object.keys(next.blocked).length} countries; down: ${next.down.map((d) => d.name).join(', ') || 'none'}; ${Object.entries(next.net).map(([c, e]) => `${c} ${e.level}`).join(', ') || 'no country cut off'}`;
  console.log(line);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { pick, refuser, stale, newsDue, mergeNews, fault, isCut, isHeld, compose, KEEP };
