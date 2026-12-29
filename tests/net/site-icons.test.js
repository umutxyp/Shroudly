'use strict';

/* The icon of a site with no logo of its own in the app
 * (electron/site-icons.js): asked for from the site itself, through the
 * engine. Local HTTPS servers stand in for the sites. Covered:
 *   - only names open right now are asked; redirects and a page's own links
 *     are followed to such names only
 *   - nothing is asked while protection is off; internet addresses only
 *   - the request carries no cookie, no referrer and not Shroudly's name
 *   - only pictures of a known kind and a sane size are handed on
 *   - nothing is written to disk
 *   - in one colour: what each kind of icon becomes (components/icon-ink.js) */

const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const { ROOT, fixture, suite, sleep } = require('./helpers');

const { SiteIcons, pictureType, iconLinks } = require(path.join(ROOT, 'electron', 'site-icons.js'));
const { inkOf, drawnOn } = require(path.join(ROOT, 'components', 'icon-ink.js'));
const t = suite('site-icons');

const png = (w = 32, h = 32) => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};
const ico = (inside, from = 22) => {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4); head.writeUInt32LE(inside.length, 14); head.writeUInt32LE(from, 18);
  return Buffer.concat([head, inside]);
};
const isPng = (d) => /^data:image\/png;base64,/.test(d || '');

(async () => {
  // Every name the engine is asked for ends at this one server.
  const asked = []; const dialled = [];
  const sites = {
    'plain.example.com': { '/favicon.ico': [200, 'image/x-icon', png()] },
    'zipped.example.com': { '/favicon.ico': [200, 'image/png', zlib.gzipSync(png()), { 'content-encoding': 'gzip' }] },
    'page.example.com': { '/': [200, 'text/html', '<html><head><link rel="stylesheet" href="/a.css"><link rel="icon" sizes="16x16" href="/16.png"><link rel="shortcut icon" sizes="64x64" href="https://cdn.example.net/64.png?a=1&amp;b=2"></head><body><link rel="icon" href="/late.png"></body></html>'], '/16.png': [200, 'image/png', png(16, 16)] },
    'cdn.example.net': { '/64.png?a=1&b=2': [200, 'image/png', png(64, 64)] },
    'moved.example.com': { '/favicon.ico': [301, '', '', { location: 'https://plain.example.com/favicon.ico' }] },
    'elsewhere.example.com': { '/favicon.ico': [302, '', '', { location: 'https://never-opened.example.org/favicon.ico' }], '/': [200, 'text/html', '<head><link rel="icon" href="https://never-opened.example.org/i.png"></head>'] },
    'plainhttp.example.com': { '/favicon.ico': [302, '', '', { location: 'http://plain.example.com/favicon.ico' }] },
    'round.example.com': { '/favicon.ico': [302, '', '', { location: '/favicon.ico' }] },
    'huge.example.com': { '/favicon.ico': [200, 'image/png', Buffer.concat([png(), Buffer.alloc(300 * 1024)])] },
    'bomb.example.com': { '/favicon.ico': [200, 'image/png', zlib.gzipSync(Buffer.alloc(20 << 20)), { 'content-encoding': 'gzip' }], '/': [200, 'text/html', zlib.gzipSync(Buffer.alloc(20 << 20, 32)), { 'content-encoding': 'gzip' }] },
    'words.example.com': { '/favicon.ico': [200, 'image/png', '<html>not found</html>'] },
  };
  const server = https.createServer({ key: fixture('test-only-key.pem'), cert: fixture('test-only-cert.pem') }, (req, res) => {
    asked.push({ host: req.headers.host, url: req.url, headers: req.headers });
    const [status, type, body, more] = (sites[req.headers.host] || {})[req.url] || [404, 'text/html', 'nothing here'];
    res.writeHead(status, { ...(type ? { 'content-type': type } : {}), 'set-cookie': 'a=1', ...more });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let port = 1; let now = 1e12; const flags = [];
  const make = () => new SiteIcons({
    getSocksPort: () => port,
    now: () => now,
    ca: fixture('test-only-cert.pem'),
    connect: (p, host, to, opts) => new Promise((resolve, reject) => {
      dialled.push(host); flags.push(opts && opts.publicOnly === true && to === 443);
      const c = net.connect(server.address().port, '127.0.0.1', () => resolve(c));
      c.on('error', reject);
    }),
  });
  // The test certificate is for "localhost": the name is checked against it here.
  const tls = require('tls'); const real = tls.connect;
  tls.connect = (o, ...a) => real({ ...o, checkServerIdentity: () => undefined }, ...a);
  const settle = async (s) => { for (let i = 0; i < 200 && (s.busy || s.queue.length); i++) await sleep(25); };

  const s = make();
  const all = Object.keys(sites);
  t.ok(Object.keys(s.get(all, all)).length === 0, 'nothing is known at first');
  await settle(s);
  const got = s.get(all, all);
  t.ok(isPng(got['plain.example.com']) && isPng(got['zipped.example.com']), 'the icon at the usual place');
  t.ok(asked.some((a) => a.host === 'cdn.example.net' && a.url === '/64.png?a=1&b=2') && isPng(got['page.example.com']), 'else the best one the page names, from a name that is open too');
  t.ok(!asked.some((a) => a.url === '/late.png' || a.url === '/a.css'), 'only what the head names as an icon');
  t.ok(isPng(got['moved.example.com']), 'a redirect to a name that is open');
  t.ok(dialled.every((h) => h !== 'never-opened.example.org') && !got['elsewhere.example.com'], 'a name nobody opened is never asked, by redirect or by link');
  t.ok(!got['plainhttp.example.com'] && !got['round.example.com'] && asked.filter((a) => a.host === 'round.example.com' && a.url === '/favicon.ico').length === 3, 'no plain HTTP; a redirect in circles ends');
  t.ok(!got['huge.example.com'] && !got['words.example.com'], 'too large, or not a picture: none');
  t.ok(flags.length > 8 && flags.every(Boolean), 'the engine is told: internet addresses only, port 443');
  t.ok(asked.every((a) => !a.headers.cookie && !a.headers.referer && !/shroudly/i.test(JSON.stringify(a.headers))), 'no cookie, no referrer, not Shroudly by name');

  // Kept, and not asked again; one without an icon after an hour.
  const before = asked.length;
  s.get(all, all); await settle(s);
  t.ok(asked.length === before, 'one that is known, or has none, is not asked again');
  now += 61 * 60 * 1000;
  s.get(['words.example.com', 'plain.example.com'], all); await settle(s);
  t.ok(asked.slice(before).length > 0 && asked.slice(before).every((a) => a.host === 'words.example.com'), 'one that has none is asked again after an hour');
  t.ok(isPng(s.get(['api.plain.example.com'], [])['api.plain.example.com']), 'a name under a site has the site\'s icon');

  const closed = make(); const n = dialled.length;
  closed.get(['plain.example.com'], []); await settle(closed);
  port = null; closed.get(['plain.example.com'], ['plain.example.com']); await settle(closed);
  port = 1; closed.get(['10.0.0.1', 'localhost', 'bad name.com', 'a"b.com'], ['10.0.0.1', 'localhost', 'bad name.com', 'a"b.com']); await settle(closed);
  t.ok(dialled.length === n, 'nothing is asked for a name that is not open, while protection is off, or for what is no site\'s name');
  // A small answer that unpacks to a very large one: let go at the limit.
  {
    const { Readable } = require('stream'); const push = Readable.prototype.push; let out = 0;
    Readable.prototype.push = function (c, ...a) { if (c && this instanceof zlib.Gunzip) out += c.length; return push.call(this, c, ...a); };
    const b = make(); const name = ['bomb.example.com']; const before = asked.length;
    b.get(name, name); await settle(b); await sleep(300);
    Readable.prototype.push = push;
    t.ok(!b.get(name, name)['bomb.example.com'] && asked.length === before + 2 && out > 0 && out < 1 << 20, `20 MB packed into a few KB, as an icon and as a page: unpacking stops at the limit (${out} bytes unpacked)`);
  }

  tls.connect = real;
  server.close(); if (server.closeAllConnections) server.closeAllConnections();

  const src = fs.readFileSync(path.join(ROOT, 'electron', 'site-icons.js'), 'utf8');
  t.ok(!/require\('(?:node:)?fs'\)|store\.|\blog\(/.test(src), 'nothing is written: no file, no setting, no line in the log');

  // What is a picture.
  t.ok(pictureType(png()) === 'image/png' && pictureType(png(5000, 5000)) === null && pictureType(png(0, 5)) === null, 'a PNG, of a sane size');
  t.ok(pictureType(ico(png())) === 'image/x-icon' && pictureType(ico(png(4000, 10))) === null && pictureType(ico(png(), 4096)) === null, 'an ICO whose pictures are inside it and of a sane size');
  t.ok(pictureType(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')) === 'image/svg+xml' && pictureType(Buffer.from('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>')) === null && pictureType(Buffer.from('<!doctype html><html><svg></svg></html>')) === null, 'an SVG without entities of its own; not a page');
  t.ok(pictureType(Buffer.alloc(3)) === null && pictureType(Buffer.alloc(100)) === null, 'nothing else');
  t.ok(iconLinks('<link rel=icon href=/a.png sizes=32x32><link rel="icon" type="image/svg+xml" href="b.svg"><link rel="icon" href="http://x.com/c.png"><link rel="mask-icon" href="d.svg"><link rel="icon" href="data:image/png;base64,AA">', 'https://x.com/').join() === 'https://x.com/b.svg,https://x.com/a.png', 'a page\'s icons: an SVG first, HTTPS only');

  // In one colour.
  const N = 32;
  const draw = (at) => { const px = new Uint8ClampedArray(N * N * 4); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const c = at(x, y); if (c) px.set([...c, 255].slice(0, 4), (y * N + x) * 4); } return px; };
  const [red, white, blue, yellow] = [[220, 30, 30], [255, 255, 255], [30, 60, 200], [250, 210, 60]];
  const inner = (x, y) => x > 11 && x < 20 && y > 11 && y < 20;
  const round = (x, y) => (x - 15.5) ** 2 + (y - 15.5) ** 2 < 200;
  const at = (ink, x, y) => ink[y * N + x];
  let ink = inkOf(draw((x, y) => (inner(x, y) ? white : blue)), N);
  t.ok(at(ink, 15, 15) > 240 && at(ink, 2, 2) < 15 && drawnOn(ink, N)[2] === 8, 'a white letter on a blue square: the letter alone, as large as it can be');
  ink = inkOf(draw((x, y) => (inner(x, y) ? red : white)), N);
  t.ok(at(ink, 15, 15) > 240 && at(ink, 2, 2) < 15, 'a red letter on a white square: the letter alone');
  ink = inkOf(draw((x, y) => round(x, y) && (inner(x, y) ? white : red)), N);
  t.ok(at(ink, 15, 15) < 15 && at(ink, 5, 15) > 240 && at(ink, 0, 0) === 0, 'a white letter in a red round: cut out of it');
  ink = inkOf(draw((x, y) => round(x, y) && (x < 16 ? blue : yellow)), N);
  t.ok(at(ink, 8, 15) > 120 && at(ink, 24, 15) > 120, 'two colours side by side: both stay');
  ink = inkOf(draw((x, y) => round(x, y) && [10, 10, 10]), N);
  t.ok(at(ink, 15, 15) > 240 && at(ink, 0, 0) === 0, 'a black shape: drawn, so that it is seen on a dark window');
  t.ok(inkOf(draw(() => null), N) === null && inkOf(draw(() => blue), N) === null, 'nothing, or one flat square: the letter stays');

  console.log(`site-icons: ${t.count} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
