'use strict';

/* The daily watch (scripts/watch): what it believes of the news, what it
 * takes off again, and the file the apps read. No network. */

const path = require('path');
const { ROOT, suite } = require('./helpers');
const N = require(path.join(ROOT, 'scripts', 'watch', 'news.js'));
const W = require(path.join(ROOT, 'scripts', 'watch', 'watch.js'));
const U = require(path.join(ROOT, 'scripts', 'site-list', 'update.js'));
const W_COUNTRIES = require(path.join(ROOT, 'scripts', 'watch', 'countries.json'));
const t = suite('watch');

const DAY = 86400000; const now = new Date('2027-01-01T12:00:00Z');
const page = (url, text, publishedDate = '2026-12-31T10:00:00Z') => ({ url, title: '', highlights: [text], publishedDate });
const ans = (results, blocks, internet = 'normal') => ({ results, output: { content: { blocks, internet } }, costDollars: { total: 0.01 } });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  // ── names in a text
  t.ok(N.names('the audiomack.com domain', 'audiomack.com') && N.names('(https://www.audiomack.com/x).', 'audiomack.com') && N.names('Audiomack.com.', 'audiomack.com'), 'an address is found in a sentence');
  t.ok(!N.names('notaudiomack.com', 'audiomack.com') && !N.names('audiomack.com.tr', 'audiomack.com') && !N.names('a@audiomack.com', 'audiomack.com') && !N.names('my-audiomack.com', 'audiomack.com'), 'not inside another name or a mail address');

  // ── two publishers
  const refuse = W.refuser();
  const b = [{ domain: 'audiomack.com', since: '2026-12-17' }];
  const two = [page('https://a-news.com/1', 'audiomack.com was blocked'), page('https://www.b-news.com.tr/2', 'audiomack.com engellendi')];
  let v = N.verify([ans(two, b)], { now, refuse });
  t.ok(v.blocks.length === 1 && v.blocks[0].domain === 'audiomack.com' && v.blocks[0].since === '2026-12-17', 'two publishers: believed');
  v = N.verify([ans([two[0], page('https://tr.a-news.com/3', 'audiomack.com blocked')], b)], { now, refuse });
  t.ok(v.blocks.length === 0, 'two pages of one publisher: not');
  v = N.verify([ans([two[0], page('https://help.audiomack.com/3', 'audiomack.com')], b)], { now, refuse });
  t.ok(v.blocks.length === 0, 'the service itself is no second source');
  v = N.verify([ans(two, [{ domain: 'made-up.com', since: '' }])], { now, refuse });
  t.ok(v.blocks.length === 0 && v.dropped.length === 1, 'an address the pages do not write is left out, whatever the answer says');
  v = N.verify([ans([page('https://a.com/1', 'com.tr cloudfront.net x.gov.tr'), page('https://b.com/1', 'com.tr cloudfront.net x.gov.tr')], [{ domain: 'com.tr', since: '' }, { domain: 'javascript:alert(1)', since: '' }, { domain: '10.0.0.1', since: '' }])], { now, refuse });
  t.ok(v.blocks.length === 0, 'a registry, a script or a bare address never gets in');
  v = N.verify([ans(two, [{ domain: 'https://www.Audiomack.com/home', since: '2030-01-01' }])], { now, refuse });
  t.ok(v.blocks[0].domain === 'audiomack.com' && v.blocks[0].since === '2027-01-01', 'an address is cleaned, a day in the future is not taken');

  // ── kinds the site list leaves out (a casino's bonus page, Ukraine, 2027-01-02)
  const bet = [{ ...b[0], kind: 'gambling' }]; const fine = [{ ...b[0], kind: 'other' }];
  const was = { v: 1, cc: { tr: { 'audiomack.com': { since: '2026-12-17', last: '2026-12-20T00:00:00Z' } } } };
  const after = (x) => (W.mergeNews(was, { tr: { ...x, internet: null } }, now, {}).cc.tr || {})['audiomack.com'];
  v = N.verify([ans(two, bet), ans(two, bet)], { now, refuse });
  t.ok(v.blocks.length === 0 && same(v.barred, ['audiomack.com']) && v.dropped[0].why === 'gambling' && !after(v), 'gambling, adult or piracy, by two answers: not listed, and what was listed of it goes');
  v = N.verify([ans(two, fine), ans(two, bet)], { now, refuse });
  t.ok(v.blocks.length === 0 && !v.barred.length && same(v.unsure, ['audiomack.com']), 'the answers do not agree: not a new name on the list');
  t.ok(after(v).last === now.toISOString() && after(v).since === '2026-12-17', '…but one that was there stays (Audiomack, blocked "for illegal betting", is no betting site)');
  v = N.verify([ans(two, bet)], { now, refuse });
  t.ok(v.blocks.length === 0 && !v.barred.length && !!after(v) && !W.mergeNews({ v: 1, cc: {} }, { tr: { ...v, internet: null } }, now, {}).cc.tr, 'one answer alone keeps a new name out, and takes none off');
  t.ok(N.verify([ans(two, fine)], { now, refuse }).blocks.length === 1 && !!refuse('bonus.par1k24.top'), 'any other kind is listed, and our own rules stay over it');
  t.ok(/never the reason given for its block/.test(JSON.stringify(N.questions('tr', { en: 'Turkey', lang: ['Turkish'] }, now))), 'the search is asked what the site is, not why it was blocked');

  // ── taken off again
  v = N.verify([ans(two, [{ domain: 'audiomack.com', since: '', lifted: true }])], { now, refuse });
  t.ok(v.blocks.length === 0 && same(v.lifted, ['audiomack.com']), 'two publishers say it is over: lifted');
  const had = { v: 1, seen: {}, cc: { tr: { 'audiomack.com': { since: '2026-12-17', last: '2026-12-30T00:00:00Z' }, 'old.com': { since: '2026-05-01', last: new Date(now - 181 * DAY).toISOString() } } }, net: { ir: { level: 'disrupted', at: new Date(now - DAY).toISOString() } } };
  let m = W.mergeNews(had, { tr: { blocks: [], lifted: ['audiomack.com'], internet: 'normal' } }, now, {});
  t.ok(!m.cc.tr, 'a lifted block goes the same day, one unheard of for 180 days too');
  m = W.mergeNews(had, { tr: null, ir: null }, now, {});
  t.ok(m.cc.tr['audiomack.com'] && m.net.ir, 'no answer: everything stays as it was');
  m = W.mergeNews(had, { ir: { blocks: [], internet: 'normal' } }, now, {});
  t.ok(!m.net.ir, 'a country back to normal is taken off at once');
  m = W.mergeNews({ v: 1, net: { ir: { level: 'disrupted', since: '2026-12-30T00:00:00Z', at: '2026-12-31T00:00:00Z' } } }, { ir: { blocks: [], internet: 'disrupted' } }, now, {});
  t.ok(m.net.ir.since === '2026-12-30T00:00:00Z' && m.net.ir.at === now.toISOString(), 'one that goes on keeps its first day (people are told once)');
  const quiet = { v: 1, cc: { tr: { 'a.com': { since: '2026-10-01', last: new Date(now - 61 * DAY).toISOString() }, 'b.com': { since: '2026-12-01', last: new Date(now - 5 * DAY).toISOString() }, 'c.com': { since: '2026-10-01', last: new Date(now - 70 * DAY).toISOString(), asked: new Date(now - DAY).toISOString() } } } };
  t.ok(same(W.stale(quiet, now).map((x) => x.domain), ['a.com']), 'a block unheard of for 60 days is asked about again, every two weeks');
  t.ok(!W.mergeNews(quiet, {}, now, {}, { tr: { 'a.com': 'lifted' } }).cc.tr['a.com'], '…and goes when it is over');
  t.ok(W.mergeNews(quiet, {}, now, {}, { tr: { 'a.com': 'blocked' } }).cc.tr['a.com'].last === now.toISOString(), '…stays when it is not');
  t.ok(W.mergeNews(quiet, {}, now, {}, { tr: { 'a.com': 'unknown' } }).cc.tr['a.com'].asked === now.toISOString(), '…and is asked again later when nobody knows');
  t.ok(N.stateOf({ results: two, output: { content: { state: 'lifted' } } }, 'audiomack.com') === 'lifted' && N.stateOf({ results: [two[0]], output: { content: { state: 'lifted' } } }, 'audiomack.com') === 'unknown', 'that answer needs two publishers as well');

  // ── the whole internet: told only when three publishers write it themselves
  const say = (state, results) => N.internet({ results, output: { content: { state } } }, now).state;
  const cutOff = [page('https://a.com/1', 'Nationwide internet blackout in Iran'), page('https://b.com/1', 'اینترنت ایران قطع شد'), page('https://c.com/1', 'Internet throttled across the country')];
  t.ok(say('cut', cutOff) === 'cut' && say('disrupted', cutOff) === 'disrupted' && say('normal', cutOff) === 'normal', 'the internet cut or slowed, in three publishers\' words: told');
  t.ok(say('disrupted', cutOff.slice(0, 2)) === 'normal' && say('disrupted', [...cutOff.slice(0, 2), page('https://www.a.com/2', 'internet outage')]) === 'normal', 'two publishers: not');
  t.ok(say('disrupted', cutOff.map((p) => ({ ...p, publishedDate: '2026-12-20T00:00:00Z' }))) === 'normal' && say('disrupted', cutOff.map((p) => ({ ...p, publishedDate: undefined }))) === 'normal', 'last week\'s pages, or of no known day: not');
  t.ok(say('disrupted', ['a', 'b', 'c', 'd'].map((x) => page(`https://${x}.by/1`, 'Belarus blocks the news sites gazeta.ua and liga.net on the internet'))) === 'normal', 'sites blocked, whatever the answer calls it: not (Belarus, 2027-01-01)');
  {
    const asked = [];
    const run = (confirm) => N.read([{ cc: 'by', c: W_COUNTRIES.names.by }, { cc: 'tr', c: W_COUNTRIES.names.tr }], { key: 'k', now, refuse, wait: 1, log: () => {}, fetchFn: async (_, o) => {
      const q = JSON.parse(o.body); asked.push(q.query);
      if (/shutdown/.test(q.query)) { const c = confirm(); return c ? { ok: true, json: async () => c } : { ok: false, status: 400 }; }
      return { ok: true, json: async () => ans(two, [], q.userLocation === 'BY' ? 'disrupted' : 'normal') };
    } });
    let r = await run(() => ({ results: two, output: { content: { state: 'disrupted' } } }));
    t.ok(r.answers.by.internet === 'normal' && r.answers.tr.internet === 'normal' && asked.filter((q) => /shutdown/.test(q)).length === 1, 'a hint is asked about on its own, only where there was one');
    r = await run(() => ({ results: cutOff, output: { content: { state: 'disrupted' } } }));
    t.ok(r.answers.by.internet === 'disrupted', '…and told when it holds');
    r = await run(() => null);
    const kept = W.mergeNews({ v: 1, net: { by: { level: 'cut', since: '2026-12-31T00:00:00Z', at: '2026-12-31T12:00:00Z' } } }, r.answers, now, {});
    t.ok(r.answers.by.internet === null && kept.net.by.level === 'cut' && !W.mergeNews({ v: 1, net: {} }, r.answers, now, {}).net.by, '…no answer: as it was, nothing new');
  }

  // ── the site list
  const news = { v: 1, cc: { tr: { 'audiomack.com': { since: '2026-12-17', last: now.toISOString() }, 'bad name': { last: now.toISOString() } } } };
  t.ok(same(U.newsNames(news, now), ['audiomack.com']), 'only proper names reach the list');
  const base = { now, state: null, previous: null, categories: new Map(), ooni: {} };
  t.ok(new Set(U.build({ ...base, news: ['audiomack.com'] }).sites.domains).has('audiomack.com') && !new Set(U.build(base).sites.domains).has('audiomack.com'), 'a block from the news is listed, and not once it is gone from there');

  // ── services and countries
  const P = { name: 'Discord', domains: ['discord.com'] };
  t.ok(W.fault(P, { status: { indicator: 'minor' } }) === false && W.fault(P, { nope: 1 }) === null, 'a small fault is none; an odd answer is unknown');
  const f = W.fault(P, { status: { indicator: 'major' }, incidents: [{ impact: 'major', started_at: '2027-01-01T10:00:00Z' }] });
  t.ok(new Set(f.domains).has('discord.com') && new Set(f.domains).has('discord.gg') && !new Set(f.domains).has('tenor.com') && f.since === '2027-01-01T10:00:00.000Z', 'a major one names the service\'s own addresses (not the GIFs others use too) and its start');
  const ev = (start, duration, score, datasource = 'ping-slash24') => ({ data: [{ start: Date.parse(start) / 1000, duration, score, datasource }] });
  t.ok(W.isCut(ev('2027-01-01T00:00:00Z', 50000, 5000), now) && !W.isCut(ev('2026-12-30T00:00:00Z', 3600, 5000), now) && !W.isCut(ev('2027-01-01T00:00:00Z', 50000, 20), now), 'a country is cut off while the outage goes on, not after it, nor for a small one');
  const odd = (k) => ev('2027-01-01T00:00:00Z', 50000, 4000000, k).data;
  t.ok(!W.isCut({ data: odd('merit-nt') }, now) && !W.isCut({ data: odd('gtr') }, now) && W.isCut({ data: [...odd('gtr'), ...odd('bgp')] }, now), 'never from the telescope, nor one weak measure alone; two together do');
  const c = W.compose({ now, measured: { v: 1, cc: { tr: { at: '2026-12-28', names: ['discord.com', 'x y'] }, ru: { at: '2026-10-01', names: ['x.com'] } } }, news: { ...news, net: { ir: { level: 'disrupted', at: now.toISOString() } } }, down: [f], cut: { ir: { since: '2027-01-01T00:00:00.000Z' } } });
  const shut = (o, cc) => new Set((o.blocked[cc] || '').split(' '));
  t.ok(shut(c, 'tr').has('audiomack.com') && shut(c, 'tr').has('discord.com') && shut(c, 'tr').has('discord.gg') && !c.blocked.ru && c.since.tr['audiomack.com'] === '2026-12-17', 'the apps\' file: measured and read blocks, old measurements left out');
  // Measured blocked: an old address of X's, one of ten messengers, a part of
  // Google's pages, a host two services share. None of it says more.
  const lesser = W.compose({ now, measured: { v: 1, cc: { tr: { at: '2026-12-28', names: ['periscope.tv', 'tango.me', 'ampproject.org', 'live-video.net'] } } }, news: null, down: [], cut: {} });
  t.ok(same([...shut(lesser, 'tr')].sort(), ['ampproject.org', 'live-video.net', 'periscope.tv', 'tango.me']), 'a lesser address blocked says nothing of the service: X, the other messengers, GitHub, Twitch and Kick are not told as blocked');
  const SV = require('../../scripts/watch/services.json').services;
  const all = Object.entries(SV).flatMap(([m, l]) => [m, ...l]);
  const fam = require('../../scripts/site-list/families.json').families;
  t.ok(new Set(all).size === all.length && all.every((d) => U.isHostname(d)) && Object.entries(SV).every(([m, l]) => fam.some((x) => x.domains.includes(m) && l.every((d) => x.domains.includes(d)))), 'each address is one service\'s, and of the same family as its main one');
  const zones = Object.values(c.zones).join(' ').split(' ');
  t.ok(c.zones.tr.includes('Europe/Istanbul') && new Set(zones).size === zones.length, 'each time zone is one country\'s');
  t.ok(c.net.ir.level === 'cut' && c.down[0].name === 'Discord', 'a measured cut-off is told before the news\' word');
  // ── the news' word on a whole country's internet: only beside a measurement
  const word = { v: 1, cc: {}, net: { ae: { level: 'disrupted', since: '2027-01-01T05:00:00.000Z', at: now.toISOString() }, pk: { level: 'cut', at: now.toISOString() } } };
  const netOf = (held) => W.compose({ now, measured: null, news: word, down: [], cut: {}, held }).net;
  t.ok(same(netOf({}), {}) && same(netOf({ ae: false }), {}) && same(netOf({ ae: true }), { ae: { level: 'disrupted', since: '2027-01-01T05:00:00.000Z' } }), 'nothing measured: not told, whatever the pages say; measured too: told');
  t.ok(W.isHeld(ev('2027-01-01T00:00:00Z', 50000, 600, 'bgp'), now) && !W.isHeld(ev('2027-01-01T00:00:00Z', 50000, 20), now) && !W.isHeld({ data: odd('merit-nt') }, now)
    && !W.isHeld(ev('2026-12-30T00:00:00Z', 3600, 5000), now) && !W.isHeld({}, now), 'a small dip is enough for that, not the telescope\'s, a past one or none');
  // The day stands with a service's other addresses too, the earliest of two.
  const days = W.compose({ now, measured: null, news: { v: 1, cc: { tr: { 'discord.com': { since: '2024-10-09', last: now.toISOString() }, 'discord.gg': { since: '2025-01-01', last: now.toISOString() } } } }, down: [], cut: {} }).since.tr;
  t.ok(days['discord.gg'] === '2024-10-09' && days['discord.com'] === '2024-10-09' && days['discordapp.com'] === '2024-10-09', 'the day of a block is told by any of the service\'s addresses');

  // ── the news once a day, by its last reading: GitHub's timer is late
  const at = (h) => ({ v: 1, at: new Date(now - h * 3600000).toISOString() });
  t.ok(W.newsDue(null, now) && W.newsDue({ v: 1 }, now) && W.newsDue(at(24), now) && !W.newsDue(at(2), now) && !W.newsDue(W.mergeNews(null, {}, now, {}), now), 'the news is read again a day after the last time, whenever the job runs');
  {
    const asked = []; const q = async (u, o) => { asked.push(JSON.parse(o.body).query); return { ok: true, json: async () => ans(two, [], 'disrupted') }; };
    const list = [{ cc: 'ae', c: W_COUNTRIES.names.ae || { en: 'UAE', lang: [] } }];
    const r = await N.read(list, { key: 'k', now, refuse, held: { ae: false }, fetchFn: q, log: () => {}, wait: 1 });
    t.ok(r.answers.ae.internet === 'normal' && !asked.some((x) => /shutdown/.test(x)), 'nothing measured in a country: its internet is not asked about');
  }

  // ── which countries, and the money
  const p = W.pick({ TR: 1179, DE: 4, VN: 7, XX: 1 }, { jo: '2026-12-20', eg: '2026-10-01' }, now);
  t.ok(same(p.list.slice(0, 3).map((x) => x.cc), ['tr', 'ir', 'ru']) && p.seen.vn && p.seen.jo && !p.seen.eg && !p.seen.de, 'countries people use Shroudly in, the first three always');
  let calls = 0; const lines = [];
  const fetchFn = async (u, o) => { calls++; if (!o.headers['x-api-key'] || u.includes('k-secret')) throw new Error('bad'); return { ok: true, status: 200, json: async () => ({ ...ans(two, b), costDollars: { total: 0.3 } }) }; };
  const r = await N.read(p.list, { key: 'k-secret', now, refuse, budget: 0.25, fetchFn, log: (l) => lines.push(l), wait: 1 });
  t.ok(calls <= 5 && lines.some((l) => /stopped/.test(l)) && !lines.join().includes('k-secret'), 'the day\'s money is not passed, and the key is in no line');
  t.ok(Object.values(r.answers).some((a) => a === null), 'a country not asked is unknown, not empty');
  calls = 0; await N.read(p.list, { key: 'k', now, refuse, fetchFn: async () => { calls++; return { ok: false, status: 401 }; }, log: () => {}, wait: 1 });
  t.ok(calls <= 4, 'a refused key is not tried again and again');


  // ── the weekly digest of new techniques
  const D = require(path.join(ROOT, 'scripts', 'watch', 'techniques.js'));
  t.ok(D.quote('a\n<img src=x> [b](http://c) @someone `x`') === 'a \\<img src=x\\> \\[b\\](http://c) @\u200bsomeone \\`x\\`', 'other people\'s text is quoted: no links, no mentions, no HTML');
  t.ok(same(D.options('use --dpi-desync=fake,multisplit and -s1 --split-pos=2, not --help'), ['--dpi-desync=fake,multisplit', '--split-pos=2']), 'options that make a technique are picked out');
  const gh = async (u) => ({ ok: !u.includes('byedpi'), status: 404, json: async () => (u.includes('/releases') ? [{ tag_name: 'v9', published_at: now.toISOString(), body: 'adds --dpi-desync=x' }] : u.includes('ntc.party') ? { topic_list: { topics: [{ title: 'T', last_posted_at: now.toISOString(), posts_count: 9 }] } } : []) });
  const dg = await D.report({ now, fetchFn: gh });
  t.ok(/\*\*v9\*\*/.test(dg.text) && /T \(9 posts\)/.test(dg.text) && /hufrea\/byedpi\n\ndid not answer/.test(dg.text) && dg.answered === 8, 'a source that does not answer is named, the rest is told');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
