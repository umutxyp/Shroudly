'use strict';

/* The map of where Shroudly is open (2.7.16): the desktop's ping carries the
 * country (two letters) and nothing else new; the window reads the counts
 * only while counted; the map puts a glow on each city (the projection
 * scripts/world-map.js draws with), tints a country for the rest, writes the
 * countries' names and counts, and can be moved to every edge; Android and the Apple apps send the same body. */

const fs = require('fs');
const path = require('path');
const Module = require('module');
const { ROOT, suite } = require('./helpers');

const t = suite('online-map');
const assert = require('assert');
t.equal = (a, b, msg) => t.ok(Object.is(a, b), `${msg} (${JSON.stringify(a)})`);
t.deepEqual = (a, b, msg) => { let same = true; try { assert.deepStrictEqual(a, b); } catch { same = false; } t.ok(same, `${msg} (${JSON.stringify(a)})`); };
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

(async () => {
  // ── the desktop's ping, with a stand-in electron.net ──────────────────
  const sent = [];
  let answer = { online: 3, interval: 60 };
  const fakeNet = {
    request({ method, url }) {
      const h = {}; const req = new (require('events'))();
      req.setHeader = (k, v) => { h[k] = v; };
      req.abort = () => {};
      req.end = (body) => {
        sent.push({ method, url, body: body === undefined ? undefined : JSON.parse(body) });
        setImmediate(() => {
          const res = new (require('events'))(); res.statusCode = 200;
          req.emit('response', res);
          res.emit('data', JSON.stringify(typeof answer === 'function' ? answer(url) : answer)); res.emit('end');
        });
      };
      return req;
    },
  };
  const orig = Module._load;
  Module._load = function load(req, ...rest) { return req === 'electron' ? { net: fakeNet } : orig.call(this, req, ...rest); };
  const Presence = require(path.join(ROOT, 'electron', 'presence.js'));
  Module._load = orig;

  let cc = 'TR';
  const p = new Presence({ where: () => cc });
  t.equal(await p.crowd(), null, 'nothing is asked while not counted');
  t.equal(sent.length, 0, '…and nothing at all is sent');
  p.restart();
  await new Promise((r) => setTimeout(r, 30));
  t.deepEqual(Object.keys(sent[0].body), ['id', 'cc'], 'the ping: the random id and the country, nothing else');
  t.equal(sent[0].body.cc, 'TR', 'the country is the one HomeLoc knows');
  answer = (url) => (url.endsWith('/v1/map')
    ? { online: 9, countries: { TR: 5, xx: 1, DE: -1 }, cities: [{ cc: 'TR', city: 'İstanbul', lat: 41, lon: 28.9, n: 3, ip: '1.2.3.4' }, { cc: 'TR', city: 'x', lat: 120, lon: 0, n: 1 }], interval: 60 }
    : { online: 9, interval: 60, place: { cc: 'TR', city: 'İzmir', lat: 38.4, lon: 27.1, ip: '1.2.3.4' } });
  const c = await p.crowd();
  t.deepEqual(c, { online: 9, countries: { TR: 5 }, cities: [{ cc: 'TR', city: 'İstanbul', lat: 41, lon: 28.9, n: 3 }] },
    'the map answer is kept to counts, countries and city points (anything else dropped)');
  t.equal(sent[sent.length - 1].method, 'GET', 'read with a GET to /v1/map');
  cc = null; p.leave(); p.restart();
  await new Promise((r) => setTimeout(r, 30));
  const last = sent.filter((s) => s.url.endsWith('/v1/ping')).pop();
  t.deepEqual(Object.keys(last.body), ['id'], 'no country known: the ping is the id alone, as before');
  p.leave();

  // The ping's answer says which city this network is in (the user's own dot).
  {
    const seen = []; cc = 'TR';
    const q = new Presence({ where: () => cc, onPlace: (x) => seen.push(x) });
    q.restart(); await new Promise((r) => setTimeout(r, 30)); q.leave();
    t.deepEqual(seen, [{ cc: 'TR', city: 'İzmir', lat: 38.4, lon: 27.1 }], 'the own city comes with the ping\'s answer, kept to the city and its point');
    t.equal(Presence.placeIn({ cc: 'DE', city: 'Berlin', lat: 52, lon: 13 }, 'TR'), null, 'a city in another country is not taken (a VPN\'s, an own server\'s)');
    t.ok([null, {}, { cc: 'TR', city: '', lat: 1, lon: 1 }, { cc: 'TR', city: 'x', lat: 91, lon: 1 }, { cc: 'TR', city: 'x', lat: '1', lon: 1 }].every((x) => Presence.placeIn(x, 'TR') === null),
      'no city, a point off the globe, another shape: none');
  }

  // ── the map's glow ─────────────────────────────────────────────────────
  const src = read('components', 'WorldMap.js');
  const a = src.indexOf('const NORTH');
  const b = src.indexOf('/* home: the country code');
  // eslint-disable-next-line no-new-func
  const { project, heatSpots, heatLands, limits, keepOn } = new Function(`${src.slice(a, b).replace(/export function/g, 'function')}; return { project, heatSpots, heatLands, limits, keepOn };`)();
  const pm = src.slice(src.indexOf('export function parseMap'), src.indexOf('/* A gentle curve'));
  // eslint-disable-next-line no-new-func
  const { parseMap, labels } = new Function(`${pm.replace(/export function/g, 'function')}; return { parseMap, labels };`)();
  const map = parseMap(read('public', 'world-map.txt'));
  const [ix, iy] = project(map, 41.0, 28.9);
  const [tx, ty] = map.places.TR;
  t.ok(Math.abs(ix - tx) < 160 && Math.abs(iy - ty) < 120, `İstanbul lands in Turkey on the plane (${ix.toFixed(0)},${iy.toFixed(0)} vs ${tx},${ty})`);
  const crowd = { countries: { TR: 5, DE: 2, US: 4 }, cities: [{ cc: 'US', city: 'New York', lat: 40.7, lon: -74, n: 4 }, { cc: 'TR', city: 'İstanbul', lat: 41, lon: 28.9, n: 3 }] };
  const spots = heatSpots(map, crowd);
  t.deepEqual(spots.map((s) => [s.name, s.n]), [['İstanbul', 3], ['New York', 4]], 'a glow on each city, the biggest drawn last; none on a country\'s middle, where nobody is');
  const lands = heatLands(crowd);
  t.ok(lands.TR === 0.7 && lands.DE === 0.7 && !('US' in lands), `those without a city tint their whole country instead (${JSON.stringify(lands)})`);
  t.ok(heatLands({ countries: { TR: 50, DE: 1 }, cities: [] }).DE < heatLands({ countries: { TR: 50, DE: 1 }, cities: [] }).TR, '…the stronger the more there are');
  // Bahrain, Singapore, Malta: a place on the map, no outline to tint.
  const tiny = heatSpots(map, { countries: { BH: 2, TR: 5 }, cities: [] });
  t.ok(tiny.length === 1 && tiny[0].cc === 'BH' && tiny[0].n === 2, 'a country too small for an outline has its glow on it');
  t.ok(!heatSpots(map, null).length && !Object.keys(heatLands(null)).length, 'nothing without an answer');

  // ── to every edge ─────────────────────────────────────────────────────
  for (const [name, asp] of [['wide', 1.8], ['very wide', 3], ['tall', 0.5]]) {
    const lim = limits(map, asp);
    for (const [x, y] of [[-1e6, -1e6], [1e6, 1e6]]) {
      const [cx, cy] = keepOn(map, lim, x, y, map.w / 5);
      t.ok(cx === (x < 0 ? 0 : map.w) && cy === (y < 0 ? 0 : map.h), `${name} window: the ${x < 0 ? 'top left' : 'bottom right'} corner comes to the middle`);
    }
    // The view is vw : 0.62 vw and covers the window; the part seen is the window's shape.
    const [, , vw] = keepOn(map, lim, 0, 0, 1e9);
    const px = Math.max(asp / vw, 1 / (vw * 0.62));
    t.ok(asp / px >= map.w - 1, `${name} window: out until the world's whole width is seen`);
  }

  // ── the countries' names ──────────────────────────────────────────────
  {
    const tr = new Intl.DisplayNames(['tr'], { type: 'region' });
    const all = [0, 0, map.w, map.h];
    const far = labels(map, (c) => tr.of(c), 0.3, all, 'VN', [], { DE: 12 });
    const near = labels(map, (c) => tr.of(c), 2, all, 'VN', [], {});
    t.ok(far[0].cc === 'VN' && far[0].name === 'Vietnam', 'the user\'s own country first, in the user\'s language');
    t.ok(far.find((l) => l.cc === 'DE')?.n === '12' && !far.find((l) => l.cc === 'CN')?.n, 'a country with some open now has how many after its name');
    t.ok(near.length > far.length, `more names as the map comes closer (${far.length}, ${near.length})`);
    const box = (l, px) => { const w = l.name.length * 6.4 + (l.n ? 14 + 6.4 * l.n.length : 0); return [l.x * px - w / 2, l.y * px - 9, l.x * px + w / 2, l.y * px + 9]; };
    const hit = near.some((p1, i) => near.some((p2, j) => { if (j <= i) return false; const r = box(p1, 2); const q = box(p2, 2); return r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]; }));
    t.ok(!hit, 'no name touches another');
    const vn = map.places.VN;
    t.ok(!labels(map, (c) => tr.of(c), 0.3, all, 'VN', [[vn[0] * 0.3 - 20, vn[1] * 0.3 - 20, vn[0] * 0.3 + 20, vn[1] * 0.3 + 20]], {}).find((l) => l.cc === 'VN'), 'no name goes under what lies over the map');
    const dotted = (d) => labels(map, (c) => tr.of(c), 2, all, 'VN', [], {}, String, d).find((l) => l.cc === 'VN').y * 2;
    t.ok(dotted(null) === vn[1] * 2 && Math.abs(dotted([vn[0], vn[1] - 1]) - (vn[1] * 2 - 2 + 17)) < 0.01 && Math.abs(dotted([vn[0], vn[1] + 1]) - (vn[1] * 2 + 2 - 17)) < 0.01,
      'the user\'s country is written over or under their dot, not on it');
    const bh = (px, home, counts) => labels(map, (c) => tr.of(c), px, all, home, [], counts).find((l) => l.cc === 'BH');
    t.ok(!map.wide.BH && map.places.BH && bh(2, null, { BH: 2 })?.n === '2' && !bh(0.5, null, { BH: 2 }) && !bh(2, null, {}) && bh(0.5, 'BH', {})?.name, 'and its name, from close by, or when it is the user\'s own');
    const fa = labels(map, () => '\u0627\u06cc\u0631\u0627\u0646', 2, all, 'IR', [], { IR: 3 })[0];
    t.ok(fa.rtl && fa.cut < fa.x, 'a name read from the right has its count on its left');
  }

  // ── Android and Apple send the same body ──────────────────────────────
  const kt = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'OnlineCount.kt');
  const sw = read('apple', 'Shared', 'OnlineCount.swift');
  t.ok(/\{\\"id\\":\\"\$id\\",\\"cc\\":\\"\$cc\\"\}/.test(kt) && /where = \{ app\?\.let \{ Country\.here\(it\) \} \}/.test(kt), 'Android: {"id","cc"} with the country the map shows');
  t.ok(sw.includes('{\\"id\\":\\"\\(id)\\",\\"cc\\":\\"\\(cc)\\"}') && /let cc = OnlineCount\.country\(\)\r?\n[^\n]*OnlineCount\.body\(current, cc: cc\)/.test(read('apple', 'Tunnel', 'Pinger.swift')),
    'Apple: the same body from the tunnel, with the country the app saw');

  // ── the setting says so, in every language ────────────────────────────
  const langs = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json'));
  t.ok(langs.length === 31 && langs.every((f) => JSON.parse(read('locales', f)).shareOnlineCountDesc.includes('Cloudflare')),
    'every language\'s "Count me in" text tells about the country and city');
  console.log(`online-map: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
