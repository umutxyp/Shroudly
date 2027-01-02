'use strict';

/* Why a site does not open (electron/site-why.js): looked up on the computer
 * in one file about every country. No network but a local server. */

const path = require('path');
const fs = require('fs');
const { ROOT, suite } = require('./helpers');
const Y = require(path.join(ROOT, 'electron', 'site-why.js'));
const t = suite('site-why');

const now = Date.parse('2027-01-01T12:00:00Z'); const H = 3600000;
const file = (o = {}) => JSON.stringify({ v: 1, generated: new Date(now - H).toISOString(), zones: { tr: 'Europe/Istanbul Asia/Istanbul', ir: 'Asia/Tehran' },
  net: { ir: { level: 'cut', since: '2026-12-31T20:00:00.000Z' } }, down: [{ name: 'Discord', domains: ['discord.com', 'discord.gg'], since: null }],
  since: { tr: { 'audiomack.com': '2026-12-17' } }, blocked: { tr: 'audiomack.com roblox.com', ir: 'x.com' }, ...o });
const TR = 'Europe/Istanbul';

(async () => {
  const f = Y.parse(file());
  const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  t.ok(is(Y.why(f, 'www.audiomack.com', TR, now), { kind: 'blocked', since: '2026-12-17' }), 'blocked here, and since when');
  t.ok(is(Y.why(f, 'api.roblox.com', TR, now), { kind: 'blocked', since: null }), 'a name under a blocked one; no day known, none said');
  t.ok(Y.why(f, 'notroblox.com', TR, now) === null && Y.why(f, 'com', TR, now) === null && Y.why(f, 'x.com', TR, now) === null, 'not a name that only looks like it, nor what another country blocks');
  t.ok(Y.why(f, 'x.com', 'Asia/Tehran', now).kind === 'blocked' && Y.why(f, 'x.com', 'Asia/Qatar', now) === null && Y.why(f, 'x.com', '', now) === null, 'the country is the time zone\'s; an unknown one says nothing');
  t.ok(is(Y.why(f, 'gateway.discord.gg', TR, now), { kind: 'down', name: 'Discord' }), 'a service down for everybody, by any of its names');
  t.ok(Y.why(f, 'gateway.discord.gg', TR, now + 4 * H) === null && Y.why(f, 'x.com', 'Asia/Tehran', now + 21 * 24 * H) === null, 'an old file no longer says what is down, nor, older, what is blocked');
  t.ok(Y.net(f, 'Asia/Tehran', now).id === 'net-ir-2026-12-31' && Y.net(f, TR, now) === null && Y.net(f, 'Asia/Tehran', now + 4 * H) === null, 'a country cut off: told there only, and while it is fresh');
  t.ok([Y.parse('x'), Y.parse('{}'), Y.parse(file({ v: 2 })), Y.parse(file({ blocked: [] })), Y.parse(file({ generated: 'x' }))].every((x) => x === null), 'a file of another form is not used');
  const odd = Y.parse(file({ down: [{ name: 5 }, null, { name: 'A', domains: 'x' }], since: { tr: { 'audiomack.com': '<b>' } }, net: { ir: { level: 'x' } } }));
  t.ok(odd.down.length === 0 && !odd.net.ir && Y.why(odd, 'audiomack.com', TR, now).since === null, 'odd parts are left out, the rest is used');

  // ── an app known by its name or by an address of its servers only
  const { siteOf } = require(path.join(ROOT, 'electron', 'raw-apps.js'));
  t.ok(siteOf('Telegram') === 'telegram.org' && siteOf('149.154.167.51') === 'telegram.org' && siteOf('[2001:b28:f23d::1]') === 'telegram.org' && siteOf('t.me') === 't.me'
    && siteOf('roblox.com') === 'roblox.com' && siteOf('8.8.8.8') === '8.8.8.8' && siteOf('') === '', 'an app told by its name or address is looked up by its own site, the rest as they are');

  // ── the box about the country's internet follows protection and Tor (#208)
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const body = (name) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}', main.indexOf(`function ${name}(`)));
  t.ok(/sendNotice\(\)/.test(body('broadcastStatus')) && /sendNotice\(\)/.test(body('scheduleEngineRestart')) && (main.match(/toWindow\('notice'/g) || []).length === 1, 'it is looked at again when protection or Tor changes');

  // ── when it is fetched
  let clock = now; let port = null;
  const w = new Y.SiteWhy({ getSocksPort: () => port, tz: () => TR, now: () => clock });
  t.ok(await w.ask('audiomack.com', 100) === null && w.tried === 0, 'protection off: nothing is asked of anyone');
  port = 1;   // nothing listens there
  const t0 = Date.now();
  t.ok(await w.ask('audiomack.com', 1500) === null && Date.now() - t0 < 4000, 'not reachable: nothing known, and nobody waits long');
  await w.busy;
  const tried = w.tried; clock += 60000; await w.refresh();
  t.ok(w.tried === tried, 'and not asked again for ten minutes');
  w.file = Y.parse(file()); w.at = clock;
  t.ok((await w.ask('audiomack.com')).kind === 'blocked' && w.due() === false, 'a fresh file is used as it is');

  // ── the texts
  for (const l of fs.readdirSync(path.join(ROOT, 'locales'))) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', l), 'utf8'));
    if (!(d.whyBlocked.includes('{host}') && d.whyBlockedSince.includes('{host}') && d.whyBlockedSince.includes('{date}') && d.whyDown.includes('{host}') && /Tor/.test(d.whyNet))) throw new Error(`${l}: a text is missing its part`);
  }
  t.ok(true, 'the four sentences are in every language, with the site and the day in place');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
