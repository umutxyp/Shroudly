'use strict';

/* Where this computer is, for the Protection screen's map (electron/home-loc.js):
 * asked again while no answer came, kept for the next start, protection on or
 * off. Before it the map asked once, through the engine, as protection started,
 * and a failed look left "Location not known yet" until the network changed. */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { ROOT, suite } = require('./helpers');

const { HomeLoc, look } = require(path.join(ROOT, 'electron', 'home-loc.js'));
const t = suite('home-loc');

const mem = (init = {}) => { const m = { ...init }; return { get: (k) => m[k], set: (k, v) => { m[k] = v; }, m }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await wait(5); } return false; };

(async () => {
  {
    // No network at first (a restart after an update, a wake): asked again.
    const answers = [null, null, 'VN'];
    let asked = 0;
    const store = mem();
    const seen = [];
    const h = new HomeLoc({ store, ask: async () => answers[asked++] ?? null, delays: [0, 10, 10, 10], onChange: (cc) => seen.push(cc) });
    t.ok(h.known() === null, 'nothing known before the first look');
    h.start();
    t.ok(await until(() => h.known() === 'VN'), `no answer twice, then one: the country (${asked} looks)`);
    t.ok(asked === 3 && store.m.homeLoc === 'VN' && seen.join() === 'VN', 'kept for the next start, and said once');
    await wait(40);
    t.ok(asked === 3, 'found: no more looks');
    h.stop();
  }
  {
    // The next start: the country kept is known at once, before any look.
    const h = new HomeLoc({ store: mem({ homeLoc: 'TR' }), ask: async () => null, delays: [] });
    t.ok(h.known() === 'TR', 'the next start: the country kept is shown at once');
    t.ok(new HomeLoc({ store: mem({ homeLoc: 'XX1' }) }).known() === null && new HomeLoc({ store: mem({ homeLoc: 'tr' }) }).known() === null, 'only a country code is taken from the store');
  }
  {
    // Never an answer: the looks end (no endless asking).
    let asked = 0;
    const h = new HomeLoc({ store: mem(), ask: async () => { asked++; return null; }, delays: [0, 5, 5] });
    h.start();
    await wait(60);
    t.ok(asked === 3 && h.known() === null, `a network that never answers: three looks, then quiet (${asked})`);
  }
  {
    // A new network starts over; an old look's answer that comes late does not count.
    let release;
    const slow = new Promise((r) => { release = r; });
    let n = 0;
    const store = mem();
    const h = new HomeLoc({ store, ask: () => (n++ === 0 ? slow : Promise.resolve('DE')), delays: [0, 5] });
    h.start();
    await wait(10);
    h.start();
    t.ok(await until(() => h.known() === 'DE'), 'a new network: looked again');
    release('FR');
    await wait(20);
    t.ok(h.known() === 'DE' && store.m.homeLoc === 'DE', 'the old network\'s late answer is not taken');
    h.stop();
  }
  {
    // The engine's own look (through itself, not the user's server) counts too.
    const store = mem();
    const h = new HomeLoc({ store, ask: async () => null, delays: [] });
    h.found('IT');
    h.found('nope');
    t.ok(h.known() === 'IT' && store.m.homeLoc === 'IT', 'a country seen through the engine is kept the same; a bad one is not');
  }
  {
    // The city (from the live count's answer): only in the country known,
    // kept for the next start, gone with a move to another country.
    const store = mem();
    const h = new HomeLoc({ store, ask: async () => null, delays: [] });
    const dn = { cc: 'VN', city: 'Da Nang', lat: 16.1, lon: 108.2 };
    h.foundPlace(dn);
    t.ok(h.place() === null, 'no country known: a city is not taken');
    h.found('VN'); h.foundPlace(dn);
    t.ok(h.place() === dn && store.m.homePlace === dn, 'the city in the country is taken and kept');
    t.ok(new HomeLoc({ store, ask: async () => null, delays: [] }).place()?.city === 'Da Nang', '...and there at the next start');
    h.foundPlace({ cc: 'US', city: 'Dallas', lat: 32.8, lon: -96.8 });
    t.ok(h.place().city === 'Da Nang', 'a city elsewhere (a server\'s) is not taken');
    h.found('TR');
    t.ok(h.place() === null, 'in another country the old city is not shown');
  }
  {
    // One look: straight to Cloudflare's trace page, no agent (no proxy).
    let opts = null;
    const get = (o, cb) => {
      opts = o;
      const req = new EventEmitter(); req.destroy = () => {};
      setImmediate(() => {
        const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {}; res.destroy = () => {};
        cb(res);
        res.emit('data', 'fl=1\nh=cloudflare.com\nip=203.0.113.9\nts=1\nvisit_scheme=https\nuag=Mozilla/5.0\ncolo=SGN\nhttp=http/1.1\nloc=VN\ntls=TLSv1.3\n');
        res.emit('end');
      });
      return req;
    };
    t.ok(await look({ get }) === 'VN' && opts.host === 'cloudflare.com' && opts.path === '/cdn-cgi/trace' && opts.agent === false,
      'one look: Cloudflare\'s trace page, straight, its loc= line');
    const failing = () => { const req = new EventEmitter(); req.destroy = () => {}; setImmediate(() => req.emit('error', new Error('ENETUNREACH'))); return req; };
    t.ok(await look({ get: failing }) === null, 'no network: no country, no error thrown');
    const tor = (o, cb) => { const req = new EventEmitter(); req.destroy = () => {}; setImmediate(() => { const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {}; cb(res); res.emit('data', 'loc=T1\n'); res.emit('end'); }); return req; };
    t.ok(await look({ get: tor }) === null, 'Tor\'s "T1" is no country');
  }
  {
    // Wired: looked at start, on a new network and after a wake; in the status;
    // the Protection screen takes it when the engine has none.
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    t.ok(/const homeLoc = new HomeLoc\(\{ store \}\);/.test(main) && /app\.whenReady\(\)\.then\(async \(\) => \{\s*homeLoc\.start\(\);/.test(main)
      && /function onWake\(why\) \{\s*homeLoc\.start\(\);/.test(main) && /if \(now !== networkPrint\) homeLoc\.start\(\);/.test(main),
    'looked at start, on a new network and after a wake');
    t.ok(/homeLoc: \(\(\) => \{[\s\S]{0,200}if \(n && n\.loc && !engine\._upstreamFile\) homeLoc\.found\(n\.loc\);\s*return homeLoc\.known\(\);/.test(main),
      'in the status, with the engine\'s own look (never the user\'s server\'s country)');
    const cp = fs.readFileSync(path.join(ROOT, 'components', 'ControlPanel.js'), 'utf8');
    t.ok(/const loc = \(active && dpiStatus\.net && country\(dpiStatus\.net\.loc\)\) \|\| country\(dpiStatus\.homeLoc\);/.test(cp),
      'the Protection screen: the engine\'s country while on, else the app\'s own');
  }

  console.log(`home-loc: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
