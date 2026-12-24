'use strict';

/* The map of where Shroudly is open (2.7.16): the desktop's ping carries the
 * country (two letters) and nothing else new; the window reads the counts
 * only while counted; the map puts a glow on each city (the projection
 * scripts/world-map.js draws with) and on a country's middle for the rest;
 * Android and the Apple apps send the same body. */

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
    : { online: 9, interval: 60 });
  const c = await p.crowd();
  t.deepEqual(c, { online: 9, countries: { TR: 5 }, cities: [{ cc: 'TR', city: 'İstanbul', lat: 41, lon: 28.9, n: 3 }] },
    'the map answer is kept to counts, countries and city points (anything else dropped)');
  t.equal(sent[sent.length - 1].method, 'GET', 'read with a GET to /v1/map');
  cc = null; p.leave(); p.restart();
  await new Promise((r) => setTimeout(r, 30));
  const last = sent.filter((s) => s.url.endsWith('/v1/ping')).pop();
  t.deepEqual(Object.keys(last.body), ['id'], 'no country known: the ping is the id alone, as before');
  p.leave();

  // ── the map's glow ─────────────────────────────────────────────────────
  const src = read('components', 'WorldMap.js');
  const a = src.indexOf('const NORTH');
  const b = src.indexOf('/* home: the country code');
  // eslint-disable-next-line no-new-func
  const { project, heatSpots } = new Function(`${src.slice(a, b).replace(/export function/g, 'function')}; return { project, heatSpots };`)();
  const pm = src.slice(src.indexOf('export function parseMap'), src.indexOf('/* A gentle curve'));
  // eslint-disable-next-line no-new-func
  const parseMap = new Function(`${pm.replace('export function parseMap', 'return function parseMap')}`)();
  const map = parseMap(read('public', 'world-map.txt'));
  const [ix, iy] = project(map, 41.0, 28.9);
  const [tx, ty] = map.places.TR;
  t.ok(Math.abs(ix - tx) < 160 && Math.abs(iy - ty) < 120, `İstanbul lands in Turkey on the plane (${ix.toFixed(0)},${iy.toFixed(0)} vs ${tx},${ty})`);
  const spots = heatSpots(map, { countries: { TR: 5, DE: 2 }, cities: [{ cc: 'TR', city: 'İstanbul', lat: 41, lon: 28.9, n: 3 }] });
  t.equal(spots.length, 3, 'a glow on the city, on Turkey for the 2 without a city, on Germany');
  t.deepEqual(spots.map((s) => s.n), [2, 2, 3], 'the biggest drawn last (on top)');
  t.deepEqual(heatSpots(map, null), [], 'nothing without an answer');

  // ── Android and Apple send the same body ──────────────────────────────
  const kt = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'OnlineCount.kt');
  const sw = read('apple', 'Shared', 'OnlineCount.swift');
  t.ok(/\{\\"id\\":\\"\$id\\",\\"cc\\":\\"\$cc\\"\}/.test(kt) && /where = \{ app\?\.let \{ Country\.here\(it\) \} \}/.test(kt), 'Android: {"id","cc"} with the country the map shows');
  t.ok(sw.includes('{\\"id\\":\\"\\(id)\\",\\"cc\\":\\"\\(cc)\\"}') && read('apple', 'Tunnel', 'Pinger.swift').includes('OnlineCount.body(current, cc: OnlineCount.country())'),
    'Apple: the same body from the tunnel, with the country the app saw');

  // ── the setting says so, in every language ────────────────────────────
  const langs = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json'));
  t.ok(langs.length === 31 && langs.every((f) => JSON.parse(read('locales', f)).shareOnlineCountDesc.includes('Cloudflare')),
    'every language\'s "Count me in" text tells about the country and city');
  console.log(`online-map: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
