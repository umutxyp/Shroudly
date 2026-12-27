'use strict';

/* One site, many names. A filter almost always treats www., api., cdn. and
 * gateway-us-east1-b. of one site alike, so what the engine learns for one
 * name it keeps for the site, and another name of the site with nothing of
 * its own starts there: its first attempt already gets through, instead of a
 * refusal first (or, on a network that drops silently, five seconds). A
 * name's own entry wins over the site's, and names under shared hosting
 * (x.github.io, y.github.io: different owners) share nothing.
 *
 * The fake censor resets every handshake for a blocked name whose first TLS
 * record holds the whole name — untouched, or split at the TCP level only —
 * and lets one split into records inside the name through. For one stricter
 * name it lets through only a split one byte before the name's end. Names of one
 * more site (a video CDN: many names, all dropped silently, whatever the
 * shape) check that a site's next name carries on in the list of techniques
 * where its last name's ladder ran out of time, instead of starting over at
 * the same first few (issue #37: googlevideo.com). */

const tls = require('tls');
const net = require('net');
const { startEngine, sleep, freePort, socks, testServerOptions, suite } = require('./helpers');

const t = suite('engine-site');
const BLOCKED = ['.blocked.example', '.github.io'];
const STRICT = 'own.blocked.example';
const SILENT = '.vid.example';
/* Not blocked, but on servers of another kind: a ClientHello in two records is
 * acknowledged and never answered (Microsoft's sign-in, Xbox: issue #183). */
const ONE_ONLY = 'login.blocked.example';

/* The server name and the shape of a first flight, once the whole ClientHello
 * is in: 'one' (one record holding the whole name), 'sni+1' (records split one
 * byte into the name), 'end' (one byte before its end), 'mid' (split in
 * between); null while it is arriving. */
function look(buf) {
  let p = 0, body = Buffer.alloc(0), first = -1;
  while (p + 5 <= buf.length) {
    if (buf[p] !== 0x16) return { name: '', shape: 'other' };
    const len = buf.readUInt16BE(p + 3);
    if (p + 5 + len > buf.length) return null;
    body = Buffer.concat([body, buf.subarray(p + 5, p + 5 + len)]);
    if (first < 0) first = len;
    p += 5 + len;
    if (body.length >= 4 && body.length >= 4 + body.readUIntBE(1, 3)) {
      const name = sni(body);
      const i = name ? body.indexOf(name) : -1;
      if (i < 0) return { name: '', shape: 'other' };
      const inFirst = first - i;
      return { name, shape: inFirst >= name.length ? 'one' : inFirst <= 1 ? 'sni+1' : inFirst === name.length - 1 ? 'end' : 'mid' };
    }
  }
  return null;
}

/* The server name of a ClientHello handshake message. */
function sni(h) {
  let p = 4 + 2 + 32;
  p += 1 + h[p];                       // session id
  p += 2 + h.readUInt16BE(p);          // cipher suites
  p += 1 + h[p];                       // compression
  const end = p + 2 + h.readUInt16BE(p); p += 2;
  while (p + 4 <= end) {
    const type = h.readUInt16BE(p), len = h.readUInt16BE(p + 2); p += 4;
    if (type === 0) return h.subarray(p + 5, p + 5 + h.readUInt16BE(p + 3)).toString();
    p += len;
  }
  return '';
}

(async () => {
  const server = tls.createServer(testServerOptions(), (s) => {
    s.on('data', () => s.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok')); s.on('error', () => {});
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));

  const seen = [];   // every attempt: { name, shape, passed }
  const censor = net.createServer((c) => {
    let buf = Buffer.alloc(0), u = null, decided = false;
    c.on('error', () => {});
    c.on('close', () => { if (u) u.destroy(); });
    c.on('data', (d) => {
      if (u) { u.write(d); return; }
      if (decided) return;
      buf = Buffer.concat([buf, d]);
      const k = look(buf);
      if (!k) return;
      decided = true;
      // Dropped without a word: nothing comes back, nothing is reset.
      if (k.name.endsWith(SILENT)) { seen.push({ ...k, passed: false }); return; }
      if (k.name === ONE_ONLY && k.shape !== 'one') { seen.push({ ...k, passed: false }); return; }
      const blocked = k.name !== ONE_ONLY && BLOCKED.some((s) => k.name.endsWith(s));
      const passed = !blocked || (k.name === STRICT ? k.shape === 'end' : k.shape !== 'one');
      seen.push({ ...k, passed });
      if (!passed) { c.resetAndDestroy(); return; }
      u = net.connect(server.address().port, '127.0.0.1');
      u.on('error', () => c.destroy());
      u.write(buf); u.pipe(c);
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => censor.once('listening', r));

  const P = await freePort();
  const eng = await startEngine(P, ['--auto']);
  const events = (from, type) => eng.out.slice(from).split('\n').filter((l) => l.includes(`"type":"${type}"`)).map((l) => JSON.parse(l));

  async function visit(name) {
    const mark = eng.out.length; const from = seen.length;
    const t0 = Date.now();
    const raw = await socks(P, '127.0.0.1', censor.address().port);
    const ok = await new Promise((resolve) => {
      const s = tls.connect({ socket: raw, servername: name, rejectUnauthorized: false });
      const done = (v) => { s.destroy(); resolve(v); };
      s.on('secureConnect', () => s.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
      s.on('data', (d) => { if (d.includes('200 OK')) done(true); });
      s.on('error', () => done(false)); s.on('close', () => done(false));
      setTimeout(() => done(false), 20000);
    });
    const ms = Date.now() - t0;
    await sleep(200);
    return { ok, ms, tries: seen.slice(from), bypass: events(mark, 'bypass')[0] };
  }
  const shapes = (r) => r.tries.map((x) => `${x.shape}${x.passed ? '' : ' (reset)'}`).join(', ');

  let r = await visit('a.blocked.example');
  t.ok(r.ok && r.bypass && r.bypass.attempts === 2, `a.blocked.example: refused untouched, opened with ${r.bypass && r.bypass.strategy} (${shapes(r)})`);
  const learnedA = r.bypass.strategy;

  r = await visit('b.blocked.example');
  t.ok(r.ok && r.tries.length === 1 && r.tries[0].passed && r.ms < 2000,
    `b.blocked.example opens on its FIRST attempt with what the site learned: no refusal (${shapes(r)}, ${r.ms} ms)`);
  t.ok(!r.bypass, 'and it is not reported as a new bypass');

  // A name of the site whose server never answers two records: the site's
  // technique has a moment, not seconds, and then the next one goes out.
  r = await visit(ONE_ONLY);
  t.ok(r.ok && r.ms < 1500 && r.tries.length === 2 && r.tries[0].shape === 'mid' && r.tries[1].passed,
    `${ONE_ONLY}: its server says nothing to the site's technique, and it opens all the same (${shapes(r)}, ${r.ms} ms)`);
  r = await visit(ONE_ONLY);
  t.ok(r.ok && r.tries.length === 1 && r.tries[0].passed && r.ms < 1000, `and at once from then on (${shapes(r)}, ${r.ms} ms)`);
  r = await visit('c.blocked.example');
  t.ok(r.ok && r.tries.length === 1 && r.tries[0].shape === 'mid' && r.ms < 1000,
    `while the site's other names still start with what opened the site (${shapes(r)}, ${r.ms} ms)`);

  // A stricter name of the same site: what the site learned does not work for
  // it, so its ladder goes on and it learns its own.
  r = await visit(STRICT);
  t.ok(r.ok && r.tries[0].shape === 'mid' && !r.tries[0].passed,
    `${STRICT} starts with the site's technique, which this name refuses (${shapes(r)})`);
  t.ok(r.bypass && r.bypass.strategy !== learnedA && r.tries[r.tries.length - 1].shape === 'end',
    `and learns one of its own: ${r.bypass && r.bypass.strategy}`);

  // That is now the site's latest, but a name with its own entry keeps it.
  r = await visit('a.blocked.example');
  t.ok(r.ok && r.tries.length === 1 && r.tries[0].shape === 'mid',
    `a.blocked.example keeps its own (${learnedA}) over the site's latest (${shapes(r)})`);
  r = await visit('b.blocked.example');
  t.ok(r.ok && r.tries.length === 1 && r.tries[0].shape === 'end',
    `b.blocked.example, with nothing of its own, follows the site (${shapes(r)})`);

  // Shared hosting: neighbours are strangers.
  r = await visit('x.github.io');
  t.ok(r.ok && r.bypass && r.bypass.attempts === 2, `x.github.io: refused untouched, opened with a technique (${shapes(r)})`);
  r = await visit('y.github.io');
  t.ok(r.ok && r.tries.length === 2 && r.tries[0].shape === 'one' && !r.tries[0].passed && r.bypass,
    `y.github.io inherits nothing from x.github.io: it starts untouched and learns for itself (${shapes(r)})`);

  // A site whose names are all dropped silently: two unanswered attempts,
  // then the rest of the list at once (BURST_BATCH in engine.c), so a name
  // has every technique tried on its first connection (the mid-name record
  // split first, then tlsrec(sni+1) and its variants, "sni+1" in shape).
  // The site's next name is a name of its own: every technique again, for it.
  const techniques = JSON.parse(eng.out.split('\n').find((l) => l.includes('"ready"'))).techniques;
  r = await visit('rr1.vid.example');
  const firstTech = r.tries.slice(1).map((x) => x.shape);
  t.ok(!r.ok && firstTech[0] === 'mid' && firstTech[1] === 'sni+1' && r.tries.length === techniques + 1,
    `rr1.vid.example: dropped every time, all ${techniques} techniques in its time (${shapes(r)})`);
  r = await visit('rr2.vid.example');
  t.ok(!r.ok && r.tries.length === techniques + 1 && r.tries[0].shape === 'one',
    `rr2.vid.example has the whole list tried too (${r.tries.length} attempts)`);

  t.ok(eng.exited === null && !/AddressSanitizer|runtime error:/.test(eng.err), 'engine still up, no sanitizer errors');
  eng.stop(); server.close(); censor.close();
  console.log(`engine-site: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
