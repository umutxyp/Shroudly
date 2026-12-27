'use strict';

/* Shadowsocks (electron/shadowsocks.js) and the links of "Use my own server"
 * (electron/own-server.js):
 *   - the master key is OpenSSL's EVP_BytesToKey (MD5), as every other
 *     implementation derives it; with a fixed salt, the bytes written are
 *     the fixed vectors Android's Shadowsocks.kt is checked against
 *     (fixtures/ss-vectors.json)
 *   - a stream sealed by one side opens on the other, cut at any byte
 *   - something that does not authenticate (another password, a byte
 *     changed) is told, never passed on
 *   - Shroudly's client through Shroudly's server reaches a site, for each
 *     method; with a user name and password on the client, a program
 *     without them is refused; the server never answers a wrong password or a replayed
 *     connection, it only holds it in silence
 *   - datagrams (the engine's UDP ASSOCIATE): a packet sealed by one side
 *     opens on the other, a changed byte or another password does not; the
 *     client carries them to a server's UDP port and back, each answer
 *     headed as from where it went
 *   - with the reference implementation (shadowsocks-libev's ss-server and
 *     ss-local, installed in CI): its server takes Shroudly's client (its
 *     datagrams too), and its client goes through Shroudly's server
 *   - links: socks5, http, host:port, ss:// (SIP002 and the older form),
 *     user names with ":" refused, unknown methods named; no password in
 *     what is shown
 *   - the test of Settings: a site's certificate through each kind of
 *     server, and what is told when it does not come (no answer, a refused
 *     password, one asked for, a Shadowsocks server that stays silent, a
 *     server that answers but carries no site) */

const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const H = require('./helpers');
const SS = require(path.join(H.ROOT, 'electron', 'shadowsocks.js'));
const Own = require(path.join(H.ROOT, 'electron', 'own-server.js'));

const t = H.suite('shadowsocks');

function site() {
  return net.createServer((c) => {
    c.on('error', () => {});
    c.once('data', (d) => c.end(`HTTP/1.1 200 OK\r\nContent-Length: ${d.length}\r\nConnection: close\r\n\r\n${d}`));
  }).listen(0, '127.0.0.1');
}
const listening = (s) => new Promise((r) => (s.listening ? r() : s.once('listening', r)));

async function viaSocks(port, host, tport, payload = 'GET / HTTP/1.1\r\nHost: x\r\n\r\n') {
  const s = await H.socks(port, host, tport);
  return new Promise((resolve) => {
    let out = '';
    s.on('data', (d) => { out += d; });
    s.on('close', () => resolve(out));
    s.on('error', () => resolve(out || 'error'));
    s.write(payload);
    setTimeout(() => s.destroy(), 6000);
  });
}

/* What a SOCKS5 server on `port` picks for a greeting that offers no
 * password (0: none needed, 0xff: refused), or -1 for no answer. */
function socksMethodWithout(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(Buffer.from([5, 1, 0])));
    s.once('data', (d) => { resolve(d.length >= 2 ? d[1] : -1); s.destroy(); });
    s.on('error', () => resolve(-1));
    s.on('close', () => resolve(-1));
    setTimeout(() => { s.destroy(); resolve(-1); }, 3000);
  });
}

/* UDP ASSOCIATE with the client, as the engine asks it: { send(host, port,
 * text) -> the answer { host, port, data } or null, close() }. */
function udpAssociate(port) {
  const dgram = require('dgram');
  return new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1');
    let b = Buffer.alloc(0); let st = 0;
    c.once('error', reject);
    c.on('connect', () => c.write(Buffer.from([5, 1, 0])));
    c.on('data', (d) => {
      b = Buffer.concat([b, d]);
      if (st === 0 && b.length >= 2) { b = b.subarray(2); st = 2; c.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])); }
      if (st === 2 && b.length >= 10) {
        st = 3;
        if (b[1] !== 0) { reject(new Error(`socks ${b[1]}`)); return; }
        const relay = b.readUInt16BE(8);
        const u = dgram.createSocket('udp4');
        const got = [];
        u.on('message', (m) => got.push(m));
        u.bind(0, '127.0.0.1', () => resolve({
          async send(host, dport, text) {
            const n = got.length;
            u.send(Buffer.concat([Buffer.from([0, 0, 0, 1, ...host.split('.').map(Number), dport >> 8, dport & 0xff]), Buffer.from(text)]), relay, '127.0.0.1');
            for (let w = 0; w < 5000 && got.length === n; w += 20) await H.sleep(20);
            const m = got[n];
            if (!m || m[3] !== 1) return null;
            return { host: [...m.subarray(4, 8)].join('.'), port: m.readUInt16BE(8), data: m.subarray(10).toString() };
          },
          close() { try { u.close(); } catch {} c.destroy(); },
        }));
      }
    });
  });
}

/* A Shadowsocks server's UDP port, for the tests: each datagram answered by
 * the server itself, "echo:" and what it carried, as from where it went. */
function ssUdpEcho(method, password) {
  const dgram = require('dgram');
  const key = SS.masterKey(password, SS.METHODS[method].key);
  const s = dgram.createSocket('udp4');
  const seen = [];
  s.on('message', (m, from) => {
    const plain = SS.openPacket(method, key, m);
    if (!plain) { seen.push(null); return; }
    const tgt = SS.decodeTarget(plain);
    if (!tgt) return;
    seen.push({ host: tgt.host, port: tgt.port });
    s.send(SS.sealPacket(method, key, Buffer.concat([plain.subarray(0, tgt.used), Buffer.from('echo:'), plain.subarray(tgt.used)])), from.port, from.address);
  });
  return new Promise((resolve) => s.bind(0, '127.0.0.1', () => resolve({ port: s.address().port, seen, close: () => s.close() })));
}

(async () => {
  // EVP_BytesToKey: MD5(pass) then MD5(prev + pass).
  const k = SS.masterKey('test', 32);
  const d1 = crypto.createHash('md5').update('test').digest();
  const d2 = crypto.createHash('md5').update(Buffer.concat([d1, Buffer.from('test')])).digest();
  t.ok(k.equals(Buffer.concat([d1, d2])) && SS.masterKey('test', 16).equals(d1), 'the master key is OpenSSL\'s EVP_BytesToKey (MD5)');

  // The fixed vectors.
  {
    const V = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'fixtures', 'ss-vectors.json'), 'utf8'));
    const parts = V.plaintext.map((x) => (typeof x === 'string' ? Buffer.from(x, 'hex') : Buffer.alloc(x.count, parseInt(x.byte, 16))));
    const same = Object.entries(V.methods).every(([m, v]) => {
      const key = SS.masterKey(V.password, SS.METHODS[m].key);
      const e = new SS.Encoder(m, key, Buffer.from(v.salt, 'hex'));
      const w = parts.map((x) => e.encode(x));
      const d = new SS.Decoder(m, key);
      const back = d.push(Buffer.concat(w));
      return key.toString('hex') === v.key && w[0].toString('hex') === v.wire[0] && w[1].toString('hex') === v.wire[1]
        && crypto.createHash('sha256').update(w[2]).digest('hex') === v.wire[2].sha256 && w[2].length === v.wire[2].length
        && back.equals(Buffer.concat(parts));
    });
    t.ok(same && Object.keys(V.methods).length === 3, 'with a fixed salt, every method writes the fixed vectors Android is checked against');
    // Electron's crypto has no ChaCha20-Poly1305: the one of our own writes
    // the same bytes, reads the native one's back, and refuses a byte changed.
    const m = 'chacha20-ietf-poly1305';
    const v = V.methods[m];
    const key = SS.masterKey(V.password, 32);
    const native = new SS.Encoder(m, key, Buffer.from(v.salt, 'hex')).encode(parts[1]);
    SS._nativeChaCha(false);
    const e = new SS.Encoder(m, key, Buffer.from(v.salt, 'hex'));
    const w = parts.map((x) => e.encode(x));
    const d = new SS.Decoder(m, key);
    const back = d.push(Buffer.concat(w));
    const t2 = Buffer.from(w[1]);
    t2[5] ^= 1;
    const d2 = new SS.Decoder(m, key);
    d2.push(Buffer.concat([w[0], t2]));
    SS._nativeChaCha(true);
    const nd = new SS.Decoder(m, key);
    const nativeBack = nd.push(Buffer.concat(w));
    t.ok(w[0].toString('hex') === v.wire[0] && w[1].toString('hex') === v.wire[1] && crypto.createHash('sha256').update(w[2]).digest('hex') === v.wire[2].sha256
      && back.equals(Buffer.concat(parts)) && nativeBack.equals(Buffer.concat(parts)) && d2.bad && native.length > 0,
    'ChaCha20-Poly1305 without Node\'s (as in Electron): the same bytes, read back both ways, a byte changed refused');
  }

  for (const method of Object.keys(SS.METHODS)) {
    const key = SS.masterKey('pw', SS.METHODS[method].key);
    const enc = new SS.Encoder(method, key);
    const dec = new SS.Decoder(method, key);
    const data = Buffer.concat([Buffer.alloc(40000, 7), Buffer.from('end')]);
    const wire = Buffer.concat([enc.encode(data.subarray(0, 100)), enc.encode(data.subarray(100))]);
    let out = Buffer.alloc(0);
    for (let i = 0; i < wire.length; i += 777) out = Buffer.concat([out, dec.push(wire.subarray(i, i + 777))]);
    t.ok(out.equals(data) && !dec.bad, `${method}: what one side seals opens on the other, cut at any byte, in chunks of at most 16 KB`);
    const bad = new SS.Decoder(method, SS.masterKey('other', SS.METHODS[method].key));
    t.ok(bad.push(wire).length === 0 && bad.bad, `${method}: another password does not authenticate, and nothing is passed on`);
    const tampered = Buffer.from(wire);
    tampered[SS.METHODS[method].key + 30] ^= 1;
    const td = new SS.Decoder(method, key);
    t.ok(td.push(tampered).length === 0 && td.bad, `${method}: a byte changed on the way does not authenticate`);
  }
  const tg = SS.decodeTarget(SS.encodeTarget('2001:db8::1', 443));
  const mapped = SS.decodeTarget(SS.encodeTarget('::ffff:127.0.0.1', 80));
  t.ok(SS.decodeTarget(SS.encodeTarget('example.com', 443)).host === 'example.com' && SS.decodeTarget(SS.encodeTarget('1.2.3.4', 80)).port === 80
    && tg && tg.host === '2001:db8:0:0:0:0:0:1' && tg.port === 443 && mapped && mapped.host === '0:0:0:0:0:ffff:7f00:1',
  'targets as in SOCKS5: a name, IPv4, IPv6 (an IPv4 address written inside one too)');

  const web = site();
  await listening(web);
  const webPort = web.address().port;
  const dial = (host, port) => new Promise((res, rej) => { const s = net.connect(port, '127.0.0.1', () => res(s)); s.once('error', rej); });

  for (const method of Object.keys(SS.METHODS)) {
    const server = await SS.startServer({ host: '127.0.0.1', method, password: 'friends-only', dial });
    const client = await SS.startClient({ server: '127.0.0.1', port: server.port, method, password: 'friends-only' });
    const out = await viaSocks(client.port, 'some.site.example', webPort, 'GET /x HTTP/1.1\r\nHost: some.site.example\r\n\r\n');
    t.ok(/^HTTP\/1\.1 200 OK/.test(out) && out.includes('Host: some.site.example') && server.stats().total === 1 && server.stats().people <= 1,
      `${method}: Shroudly's client through Shroudly's server reaches the site; only counts kept`);
    client.close();
    if (method === 'aes-256-gcm') {
      // The engine's way in: a user name and password only it was given.
      const locked = await SS.startClient({ server: '127.0.0.1', port: server.port, method, password: 'friends-only', user: 'e1', pass: 'f2' });
      const without = await socksMethodWithout(locked.port);
      const withAuth = await new Promise((resolve) => {
        const s = net.connect(locked.port, '127.0.0.1', () => s.write(Buffer.from([5, 1, 2])));
        let st = 0;
        s.on('data', (d) => {
          if (st === 0 && d[1] === 2) { st = 1; s.write(Buffer.from([1, 2, 0x65, 0x31, 2, 0x66, 0x32])); return; }
          if (st === 1) { resolve(d[1] === 0); s.destroy(); }
        });
        s.on('error', () => resolve(false));
        setTimeout(() => { s.destroy(); resolve(false); }, 3000);
      });
      t.ok(without === 0xff && withAuth, 'the client with a user name and password: a program without them is refused, the engine with them gets in');
      locked.close();
    }
    await server.close();
  }

  // A program that is done sending still gets the whole answer, however long
  // it takes, and a server gone without a word is not waited for for ever.
  {
    const method = 'aes-256-gcm';
    const slow = net.createServer({ allowHalfOpen: true }, (c) => {
      let n = 0;
      c.on('error', () => {});
      c.on('data', (d) => { n += d.length; });
      c.on('end', async () => {
        c.write(`total ${n};`);
        for (let i = 0; i < 6; i++) { await H.sleep(250); c.write(`${i};`); }
        c.end('done');
      });
    }).listen(0, '127.0.0.1');
    await listening(slow);
    let mute = null;
    const silent = net.createServer({ allowHalfOpen: true }, (c) => { mute = c; c.on('error', () => {}); c.resume(); }).listen(0, '127.0.0.1');
    await listening(silent);
    const half = (host, port) => new Promise((res, rej) => { const s = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true }, () => res(s)); s.once('error', rej); });
    const server = await SS.startServer({ host: '127.0.0.1', method, password: 'half', dial: half, quietMs: 800 });
    const client = await SS.startClient({ server: '127.0.0.1', port: server.port, method, password: 'half', quietMs: 800 });
    const ask = (port) => new Promise((resolve) => {
      const s = net.connect({ port: client.port, host: '127.0.0.1', allowHalfOpen: true }, () => s.write(Buffer.from([5, 1, 0])));
      const t0 = Date.now();
      let st = 0; let out = '';
      s.on('data', (d) => {
        if (st === 0) { st = 1; s.write(Buffer.from([5, 1, 0, 1, 192, 0, 2, 1, port >> 8, port & 255])); return; }
        if (st === 1) { st = 2; s.end(Buffer.alloc(100000)); return; }
        out += d;
      });
      s.on('error', () => {});
      s.on('end', () => { s.end(); resolve({ out, ms: Date.now() - t0 }); });
      setTimeout(() => { s.destroy(); resolve({ out: `${out} (still open)`, ms: Date.now() - t0 }); }, 9000);
    });
    const a = await ask(slow.address().port);
    t.ok(a.out === 'total 100000;0;1;2;3;4;5;done', `done sending: the answer comes whole, longer than the wait for a silent server (${a.out}, ${a.ms} ms)`);
    const b = await ask(silent.address().port);
    await H.sleep(1200);
    t.ok(b.out === '' && b.ms < 4000 && server.stats().open === 0, `done sending to a server that never says a word: let go (${b.ms} ms, ${server.stats().open} open)`);
    client.close(); await server.close(); slow.close(); if (mute) mute.destroy(); silent.close();
  }

  // Someone who leaves while the way out is still being opened: nothing of
  // theirs stays open, on the client's side and the server's.
  {
    const method = 'aes-256-gcm';
    let opened = null;
    const slowDial = (host, port) => new Promise((res) => setTimeout(() => { opened = net.connect(port, '127.0.0.1'); opened.on('error', () => {}); res(opened); }, 400));
    const server = await SS.startServer({ host: '127.0.0.1', method, password: 'leaves', dial: slowDial });
    const s = await SS.connect({ server: '127.0.0.1', port: server.port, method, password: 'leaves', host: 'x.example', targetPort: webPort });
    await H.sleep(100);
    s.socket.destroy();
    await H.sleep(800);
    t.ok(opened && opened.destroyed && server.stats().open === 0, 'the server closes the way out of a client that left meanwhile');
    await server.close();
    let there = 0; let gone = 0;
    const quiet = net.createServer((c) => { there++; c.on('error', () => {}); c.on('close', () => { gone++; }); c.resume(); }).listen(0, '127.0.0.1');
    await listening(quiet);
    const client = await SS.startClient({ server: '127.0.0.1', port: quiet.address().port, method, password: 'leaves' });
    for (let i = 0; i < 5; i++) {
      const a = net.connect(client.port, '127.0.0.1', () => { a.write(Buffer.from([5, 1, 0])); a.write(Buffer.from([5, 1, 0, 1, 192, 0, 2, 1, 0, 80])); setTimeout(() => a.destroy(), i); });
      a.on('error', () => {});
    }
    await H.sleep(800);
    t.ok(gone === there, `the client closes its line to the server with whoever asked (${gone} of ${there})`);
    client.close(); quiet.close();
  }

  // Shroudly's client and server with the ChaCha20-Poly1305 Electron uses.
  {
    SS._nativeChaCha(false);
    const server = await SS.startServer({ host: '127.0.0.1', method: 'chacha20-ietf-poly1305', password: 'electron', dial });
    const client = await SS.startClient({ server: '127.0.0.1', port: server.port, method: 'chacha20-ietf-poly1305', password: 'electron' });
    const big = 'x'.repeat(70000);
    const out = await viaSocks(client.port, 'big.example', webPort, `POST / HTTP/1.1\r\nHost: big.example\r\n\r\n${big}`);
    t.ok(/^HTTP\/1\.1 200 OK/.test(out), 'chacha20-ietf-poly1305 as in Electron: client and server reach the site');
    client.close();
    await server.close();
    SS._nativeChaCha(true);
  }

  // A wrong password and a replayed connection: held in silence, never answered.
  {
    const method = 'chacha20-ietf-poly1305';
    const server = await SS.startServer({ host: '127.0.0.1', method, password: 'right', dial });
    const probe = (bytes) => new Promise((resolve) => {
      const s = net.connect(server.port, '127.0.0.1', () => s.write(bytes));
      let got = 0;
      s.on('data', (d) => { got += d.length; });
      s.on('error', () => {});
      setTimeout(() => { const open = !s.destroyed; s.destroy(); resolve({ got, open }); }, 1200);
    });
    const wrongKey = SS.masterKey('wrong', 32);
    const wrong = new SS.Encoder(method, wrongKey).encode(Buffer.concat([SS.encodeTarget('127.0.0.1', webPort), Buffer.from('GET / HTTP/1.1\r\n\r\n')]));
    const r1 = await probe(wrong);
    const rightKey = SS.masterKey('right', 32);
    const rec = new SS.Encoder(method, rightKey).encode(Buffer.concat([SS.encodeTarget('127.0.0.1', webPort), Buffer.from('GET / HTTP/1.1\r\n\r\n')]));
    const first = await probe(rec);
    const replay = await probe(rec);
    const noise = await probe(crypto.randomBytes(200));
    t.ok(r1.got === 0 && r1.open && noise.got === 0 && noise.open, 'a wrong password or random bytes: not a byte back, held open in silence');
    t.ok(first.got > 0 && replay.got === 0 && replay.open, 'a recorded connection played back: turned away in silence');
    await server.close();
  }

  // One that says where to a byte at a time, or never finishes, or goes on
  // sending nonsense: let go after a while however busy it keeps itself. And
  // random bytes do not fill the list of connections seen.
  {
    const method = 'chacha20-ietf-poly1305';
    const seen = [];
    const real = SS.SaltLog.prototype.seen;
    SS.SaltLog.prototype.seen = function (s) { seen.push(s); return real.call(this, s); };
    const server = await SS.startServer({ host: '127.0.0.1', method, password: 'right', dial, helloMs: 600, silentMs: 900 });
    const drip = (bytes, every, ms) => new Promise((resolve) => {
      const s = net.connect(server.port, '127.0.0.1');
      const t0 = Date.now();
      let i = 0; let iv = null;
      const done = (v) => { clearInterval(iv); s.destroy(); resolve(v); };
      s.on('error', () => {});
      s.on('data', () => {});
      s.on('close', () => done(Date.now() - t0));
      iv = setInterval(() => { if (Date.now() - t0 > ms) { done(null); return; } if (!s.destroyed) s.write(bytes(i++)); }, every);
    });
    const good = new SS.Encoder(method, SS.masterKey('right', 32)).encode(SS.encodeTarget('127.0.0.1', webPort));
    const slow = await drip((i) => good.subarray(i, i + 1), 50, 3000);
    t.ok(slow !== null && slow < 1800, `where to, a byte at a time: let go after the time a connection has for it (${slow} ms)`);
    const noisy = await drip(() => crypto.randomBytes(100), 50, 4000);
    t.ok(noisy !== null && noisy >= 850 && noisy < 2500, `nonsense without end: held in silence, then let go (${noisy} ms)`);
    t.ok(seen.length === 0, 'what never showed the password leaves no trace in the list of connections seen');
    const fine = new SS.Encoder(method, SS.masterKey('right', 32)).encode(Buffer.concat([SS.encodeTarget('127.0.0.1', webPort), Buffer.from('GET / HTTP/1.1\r\n\r\n')]));
    const slowSite = await new Promise((resolve) => {
      const s = net.connect(server.port, '127.0.0.1', () => s.write(fine));
      let got = 0;
      s.on('data', (d) => { got += d.length; });
      s.on('error', () => {});
      setTimeout(() => { s.destroy(); resolve(got); }, 700);
    });
    t.ok(slowSite > 0 && seen.length === 1, 'a real client is served as before, and noted once');
    SS.SaltLog.prototype.seen = real;
    await server.close();
  }

  // Datagrams: one packet each, sealed on its own.
  for (const method of Object.keys(SS.METHODS)) {
    for (const native of [true, false]) {
      SS._nativeChaCha(native);
      const key = SS.masterKey('dgram', SS.METHODS[method].key);
      const plain = Buffer.concat([SS.encodeTarget('192.0.2.1', 3478), crypto.randomBytes(300)]);
      const pkt = SS.sealPacket(method, key, plain);
      const again = SS.sealPacket(method, key, plain);
      const changed = Buffer.from(pkt); changed[changed.length - 20] ^= 1;
      t.ok(SS.openPacket(method, key, pkt).equals(plain) && !pkt.equals(again) && SS.openPacket(method, key, changed) === null
        && SS.openPacket(method, SS.masterKey('other', SS.METHODS[method].key), pkt) === null && SS.openPacket(method, key, pkt.subarray(0, 20)) === null,
      `${method}${native ? '' : ' (Electron\'s ChaCha)'}: a datagram opens on the other side, a salt of its own each time; a changed byte or another password does not open`);
    }
  }
  SS._nativeChaCha(true);
  for (const method of ['chacha20-ietf-poly1305', 'aes-256-gcm']) {
    const echoSrv = await ssUdpEcho(method, 'udp-pass');
    const client = await SS.startClient({ server: '127.0.0.1', port: echoSrv.port, method, password: 'udp-pass' });
    const u = await udpAssociate(client.port);
    const r1 = await u.send('192.0.2.1', 5000, 'one');
    const r2 = await u.send('198.51.100.9', 6000, 'two');
    t.ok(r1 && r1.host === '192.0.2.1' && r1.port === 5000 && r1.data === 'echo:one' && r2 && r2.host === '198.51.100.9' && r2.data === 'echo:two'
      && echoSrv.seen.length === 2 && echoSrv.seen[1].port === 6000,
    `${method}: the client carries datagrams to the server's UDP port and back, each answer from where it went`);
    u.close(); client.close(); echoSrv.close();
  }

  // The reference implementation, where it is installed (CI installs it).
  const have = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
  if (have('ss-server') && have('ss-local')) {
    for (const method of ['chacha20-ietf-poly1305', 'aes-256-gcm']) {
      // Its server, Shroudly's client.
      const sp = await H.freePort();
      const ref = spawn('ss-server', ['-s', '127.0.0.1', '-p', String(sp), '-k', 'interop', '-m', method, '-u'], { stdio: 'ignore' });
      ref.on('error', () => {});
      await H.sleep(800);
      const client = await SS.startClient({ server: '127.0.0.1', port: sp, method, password: 'interop' });
      const out = await viaSocks(client.port, '127.0.0.1', webPort, 'GET /ref HTTP/1.1\r\nHost: r\r\n\r\n');
      // Its UDP relay (-u): a datagram to a UDP echo here and back.
      {
        const dgram = require('dgram');
        const echo = dgram.createSocket('udp4');
        echo.on('message', (m, from) => echo.send(Buffer.concat([Buffer.from('echo:'), m]), from.port, from.address));
        await new Promise((r) => echo.bind(0, '127.0.0.1', r));
        const u = await udpAssociate(client.port);
        const r = await u.send('127.0.0.1', echo.address().port, 'interop');
        t.ok(r && r.port === echo.address().port && r.data === 'echo:interop', `${method}: shadowsocks-libev's ss-server carries Shroudly's client's datagrams (${r ? r.data : 'no answer'})`);
        u.close(); echo.close();
      }
      t.ok(/^HTTP\/1\.1 200 OK/.test(out), `${method}: shadowsocks-libev's ss-server takes Shroudly's client`);
      client.close();
      ref.kill();
      // Shroudly's server, its client.
      const server = await SS.startServer({ host: '127.0.0.1', method, password: 'interop', dial });
      const lp = await H.freePort();
      const loc = spawn('ss-local', ['-s', '127.0.0.1', '-p', String(server.port), '-b', '127.0.0.1', '-l', String(lp), '-k', 'interop', '-m', method], { stdio: 'ignore' });
      loc.on('error', () => {});
      await H.sleep(800);
      const out2 = await viaSocks(lp, '127.0.0.1', webPort, 'GET /loc HTTP/1.1\r\nHost: l\r\n\r\n');
      t.ok(/^HTTP\/1\.1 200 OK/.test(out2), `${method}: shadowsocks-libev's ss-local goes through Shroudly's server (any common app can join a share)`);
      loc.kill();
      await server.close();
    }
  } else if (process.env.SHROUDLY_SS_REF) {
    throw new Error('shadowsocks-libev (ss-server, ss-local) was to be installed for the reference checks, and is not');
  } else {
    console.log('  --  shadowsocks-libev (ss-server, ss-local) is not installed here: the reference checks run in CI');
  }

  // Links.
  const ok = (s) => Own.parseLink(s);
  const sip = Own.ssLink({ method: 'chacha20-ietf-poly1305', password: 'p@ss:wörd', host: '5.6.7.8', port: 8388, name: 'Ali\'s' });
  const old = `ss://${Buffer.from('aes-256-gcm:secret@[2001:db8::2]:443').toString('base64')}#old`;
  t.ok(ok('socks5://u:p%40ss@1.2.3.4:1080').kind === 'socks5' && ok('socks5://u:p%40ss@1.2.3.4:1080').pass === 'p@ss'
    && ok('http://proxy.ir:3128').kind === 'http' && ok('1.2.3.4:1080').kind === 'socks5' && ok('[2001:db8::1]:1080').host === '2001:db8::1',
  'links: socks5 (a password with "@" escaped), http, a bare host:port, IPv6');
  const p = ok(sip);
  const q = ok(old);
  t.ok(p.ok && p.kind === 'ss' && p.method === 'chacha20-ietf-poly1305' && p.password === 'p@ss:wörd' && p.host === '5.6.7.8' && p.port === 8388 && p.name === 'Ali\'s'
    && q.ok && q.method === 'aes-256-gcm' && q.password === 'secret' && q.host === '2001:db8::2' && q.port === 443,
  'ss:// links: the SIP002 form Shroudly gives out, and the older all-base64 form');
  t.ok(ok('').error === 'empty' && ok('ftp://x:1').error === 'format' && ok('socks5://a:b:c@h:1').ok && ok('socks5://a%3Ab:c@h:1').error === 'user'
    && ok(`ss://${Buffer.from('rc4-md5:x').toString('base64')}@h:1`).error === 'method' && ok('h:70000').error === 'format',
  'what cannot be used is told: nothing, another scheme, a user name with ":", a method not supported, a port out of range');
  t.ok(!Own.describe(p).includes('p@ss') && Own.describe(p) === 'Shadowsocks 5.6.7.8:8388' && Own.engineLine(ok('socks5://u:p@h:1'), 0) === 'socks5://u:p@h:1'
    && Own.engineLine(p, 4242, { user: 'a1', pass: 'b2' }) === 'socks5://a1:b2@127.0.0.1:4242', 'what is shown has no password; the engine gets the server, or the local client (and its password) for Shadowsocks');

  // The test of Settings, against a site with a certificate of its own.
  const opts = H.testServerOptions();
  const secure = tls.createServer(opts, (c) => { c.on('error', () => {}); c.end(); }).listen(0, '127.0.0.1');
  await listening(secure);
  const sp = secure.address().port;
  const T = (link, extra = {}) => Own.test(ok(link), { host: 'test.local', port: sp, ca: opts.cert, timeout: 2500, ...extra });
  {
    const up = H.socksServer(sp);
    const upAuth = H.socksServer(sp, { user: 'ali', pass: 'pw' });
    const http = H.httpProxy(sp, 'mehdi:s3cret');
    const plain = H.socksServer(webPort);
    await Promise.all([up, upAuth, http, plain].map(listening));
    const ss = await SS.startServer({ host: '127.0.0.1', method: 'aes-256-gcm', password: 'right', dial: (h, port) => dial(h, sp) });
    const dead = await H.freePort();
    const r = {
      socks: await T(`socks5://127.0.0.1:${up.address().port}`),
      auth: await T(`socks5://ali:pw@127.0.0.1:${upAuth.address().port}`),
      wrong: await T(`socks5://ali:nope@127.0.0.1:${upAuth.address().port}`),
      asks: await T(`127.0.0.1:${upAuth.address().port}`),
      http: await T(`http://mehdi:s3cret@127.0.0.1:${http.address().port}`),
      httpWrong: await T(`http://mehdi:x@127.0.0.1:${http.address().port}`),
      ss: await T(Own.ssLink({ method: 'aes-256-gcm', password: 'right', host: '127.0.0.1', port: ss.port })),
      ssWrong: await T(Own.ssLink({ method: 'aes-256-gcm', password: 'wrong', host: '127.0.0.1', port: ss.port })),
      dead: await T(`socks5://127.0.0.1:${dead}`),
      notTls: await T(`socks5://127.0.0.1:${plain.address().port}`),
    };
    const w = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.ok ? 'ok' : v.why]));
    t.ok(w.socks === 'ok' && w.auth === 'ok' && w.http === 'ok' && w.ss === 'ok',
      `the test: a site's certificate comes through SOCKS5, SOCKS5 with a password, HTTP CONNECT and Shadowsocks (${JSON.stringify(w)})`);
    t.ok(w.wrong === 'auth' && w.httpWrong === 'auth' && w.asks === 'asks' && w.dead === 'noAnswer' && w.ssWrong === 'silent' && w.notTls === 'tls',
      'the test says why not: a refused password, one asked for, no answer, a silent Shadowsocks server, no site through it');
    t.ok(Own.whyCode('does not answer') === 'noAnswer' && Own.whyCode('refused the user name or password') === 'auth'
      && Own.whyCode('does not speak the protocol chosen') === 'protocol' && Own.whyCode('anything else') === 'protocol',
    'what the engine says about the server, as the codes the window translates');
    for (const x of [up, upAuth, http, plain]) x.close();
    await ss.close();
  }
  secure.close();

  web.close();
  console.log(`shadowsocks: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
