'use strict';

/*
 * Shadowsocks (AEAD, SIP004), both ends, for "Use my own server" and "Share
 * my connection" (own-server.js, share.js).
 *
 * Shadowsocks because the people it is for already have it: in Iran the
 * servers sold and shared through a shutdown are given as ss:// links, and
 * every common app (v2rayNG, Hiddify, Shadowrocket, sing-box) takes one, so a
 * friend can join a Shroudly that shares its connection from any of them.
 * AEAD because the stream is both encrypted and authenticated: nothing on the
 * way can read it or change it, and it looks like random bytes to a filter.
 *
 * The wire, per direction: a random salt as long as the key, then chunks of
 * [length (2 bytes, at most 0x3FFF) + tag][payload + tag], each sealed with
 * the session subkey HKDF-SHA1(master key, salt, "ss-subkey") and a nonce
 * that counts up from zero (12 bytes, little-endian). The client's first
 * bytes of plaintext are the target, as in SOCKS5 (type, address, port).
 * The master key comes from the password as OpenSSL's EVP_BytesToKey (MD5).
 *
 * Datagrams (the engine's UDP ASSOCIATE, for calls and games through the
 * user's own server): each one a packet of its own to the server's UDP
 * port, [salt][the target + payload, sealed with the salt's subkey and a
 * nonce of zero]; the answers come back the same way, headed with where they
 * came from (an address, never a name).
 *
 * The server keeps the salts it has seen for a while and turns a repeated one
 * away (a recorded connection played back by someone probing it), and one
 * that fails to authenticate is held open in silence until it gives up,
 * never answered: a prober learns nothing from how it ends.
 */

const crypto = require('crypto');
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');
const ChaCha = require('./chacha20poly1305');

// Electron's crypto (BoringSSL) has no chacha20-poly1305; plain Node's
// does. Without it, the one in chacha20poly1305.js (the tests run both).
let nativeChaCha = crypto.getCiphers().includes('chacha20-poly1305');

const METHODS = {
  'chacha20-ietf-poly1305': { key: 32, cipher: 'chacha20-poly1305' },
  'aes-256-gcm': { key: 32, cipher: 'aes-256-gcm' },
  'aes-128-gcm': { key: 16, cipher: 'aes-128-gcm' },
};
const TAG = 16;
const MAX_CHUNK = 0x3fff;

function masterKey(password, len) {
  const out = [];
  let prev = Buffer.alloc(0);
  let have = 0;
  while (have < len) {
    prev = crypto.createHash('md5').update(Buffer.concat([prev, Buffer.from(password, 'utf8')])).digest();
    out.push(prev);
    have += prev.length;
  }
  return Buffer.concat(out).subarray(0, len);
}

class Sealer {
  constructor(method, key, salt) {
    const m = METHODS[method];
    this.cipher = m.cipher;
    this.subkey = Buffer.from(crypto.hkdfSync('sha1', key, salt, Buffer.from('ss-subkey'), m.key));
    this.nonce = Buffer.alloc(12);
  }

  _bump() {
    for (let i = 0; i < this.nonce.length; i++) { this.nonce[i]++; if (this.nonce[i] !== 0) break; }
  }

  get _js() { return this.cipher === 'chacha20-poly1305' && !nativeChaCha; }

  seal(plain) {
    let body;
    if (this._js) body = ChaCha.seal(this.subkey, this.nonce, plain);
    else {
      const c = crypto.createCipheriv(this.cipher, this.subkey, this.nonce, { authTagLength: TAG });
      body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
    }
    this._bump();
    return body;
  }

  /* null when it does not authenticate. */
  open(sealed) {
    if (this._js) {
      const plain = ChaCha.open(this.subkey, this.nonce, sealed);
      if (plain) this._bump();
      return plain;
    }
    try {
      const d = crypto.createDecipheriv(this.cipher, this.subkey, this.nonce, { authTagLength: TAG });
      d.setAuthTag(sealed.subarray(sealed.length - TAG));
      const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()]);
      this._bump();
      return plain;
    } catch { return null; }
  }
}

/* What one side sends: a salt first, then sealed chunks. `salt` only
 * for the tests' fixed vectors (tests/net/fixtures/ss-vectors.json, which
 * Android's Shadowsocks.kt is checked against too). */
class Encoder {
  constructor(method, key, salt = crypto.randomBytes(METHODS[method].key)) {
    this.method = method;
    this.key = key;
    this.salt = salt;
    this.s = new Sealer(method, key, this.salt);
    this.started = false;
  }

  encode(data) {
    const parts = [];
    if (!this.started) { parts.push(this.salt); this.started = true; }
    for (let i = 0; i < data.length; i += MAX_CHUNK) {
      const piece = data.subarray(i, i + MAX_CHUNK);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(piece.length);
      parts.push(this.s.seal(len), this.s.seal(piece));
    }
    return Buffer.concat(parts);
  }
}

/* What the other side reads back; `bad` once something did not
 * authenticate (the rest of the stream is then meaningless). */
class Decoder {
  constructor(method, key) {
    this.method = method;
    this.key = key;
    this.buf = Buffer.alloc(0);
    this.s = null;
    this.salt = null;
    this.want = 0;      // the payload length read, waiting for its body
    this.ok = false;    // something authenticated: whoever sends has the password
    this.bad = false;
  }

  /* The plaintext that is complete so far. */
  push(data) {
    if (this.bad) return Buffer.alloc(0);
    this.buf = Buffer.concat([this.buf, data]);
    const out = [];
    const saltLen = METHODS[this.method].key;
    if (!this.s) {
      if (this.buf.length < saltLen) return Buffer.alloc(0);
      this.salt = Buffer.from(this.buf.subarray(0, saltLen));
      this.s = new Sealer(this.method, this.key, this.salt);
      this.buf = this.buf.subarray(saltLen);
    }
    for (;;) {
      if (!this.want) {
        if (this.buf.length < 2 + TAG) break;
        const len = this.s.open(this.buf.subarray(0, 2 + TAG));
        if (!len) { this.bad = true; break; }
        this.ok = true;
        this.want = len.readUInt16BE(0) & MAX_CHUNK;
        this.buf = this.buf.subarray(2 + TAG);
        if (!this.want) { this.bad = true; break; }
      }
      if (this.buf.length < this.want + TAG) break;
      const plain = this.s.open(this.buf.subarray(0, this.want + TAG));
      if (!plain) { this.bad = true; break; }
      out.push(plain);
      this.buf = this.buf.subarray(this.want + TAG);
      this.want = 0;
    }
    return Buffer.concat(out);
  }
}

/* One datagram for the server's UDP port: a salt of its own, then the
 * plaintext (target + payload) sealed with nonce zero. `salt` only for the
 * tests. */
function sealPacket(method, key, plain, salt = crypto.randomBytes(METHODS[method].key)) {
  return Buffer.concat([salt, new Sealer(method, key, salt).seal(plain)]);
}

/* The plaintext of one, or null when it does not authenticate. */
function openPacket(method, key, pkt) {
  const n = METHODS[method].key;
  if (pkt.length < n + TAG) return null;
  return new Sealer(method, key, pkt.subarray(0, n)).open(pkt.subarray(n));
}

/* UDP ASSOCIATE on the client: a relay on 127.0.0.1 for the engine's
 * datagrams (only the first sender's: the engine's, after its control
 * connection gave the user and password), each sent on to the server's UDP
 * port, and its answers back; it all ends with the control connection. */
function associate(c, { server, port, method, key, udpTo }) {
  const relay = dgram.createSocket('udp4');
  let out = null;
  let to = null;      // the server's address, once looked up
  let app = null;
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    try { relay.close(); } catch {}
    try { if (out) out.close(); } catch {}
  };
  relay.on('error', end);
  relay.on('message', (m, from) => {
    if (done || from.address !== '127.0.0.1') return;
    if (!app) app = { address: from.address, port: from.port };
    else if (app.port !== from.port) return;
    if (m.length < 4 || m[2] !== 0 || !out || !to) return;   // fragments are not carried
    out.send(sealPacket(method, key, m.subarray(3)), port, to);
  });
  // The address the app looked up once and leaves out of Advanced mode's
  // UDP gate (engine-manager.js): the same one every time, so the gate never
  // takes these packets back in.
  const look = udpTo ? (cb) => cb(null, udpTo, net.isIPv6(udpTo) ? 6 : 4) : (cb) => dns.lookup(server, cb);
  look((err, address, family) => {
    if (done) return;
    if (err) { c.destroy(); return; }
    to = address;
    // As its bytes: the system writes an IPv6 address in its own short form.
    const toBytes = encodeTarget(address, 0);
    const fromServer = (a) => a === address || (net.isIP(a) !== 0 && encodeTarget(a, 0).equals(toBytes));
    out = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
    out.on('error', () => {});
    out.on('message', (m, from) => {
      if (done || !app || from.port !== port || !fromServer(from.address)) return;
      const plain = openPacket(method, key, m);
      if (!plain || !decodeTarget(plain)) return;
      relay.send(Buffer.concat([Buffer.from([0, 0, 0]), plain]), app.port, app.address);
    });
    relay.bind(0, '127.0.0.1', () => {
      if (done) return;
      const p = relay.address().port;
      c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, p >> 8, p & 0xff]));
    });
  });
  c.on('data', () => {});
  c.on('close', end);
  c.on('end', end);
}

/* The target in SOCKS5 form: type, address, port. */
function encodeTarget(host, port) {
  const p = Buffer.alloc(2);
  p.writeUInt16BE(port);
  if (net.isIPv4(host)) return Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map(Number)), p]);
  if (net.isIPv6(host)) {
    // An IPv4 address written at the end (::ffff:1.2.3.4): as its two words.
    const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    if (v4) {
      const [a, b, c, d] = v4.slice(1).map(Number);
      host = `${host.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const parts = host.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
    const words = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
    const b = Buffer.alloc(16);
    words.forEach((w, i) => b.writeUInt16BE(parseInt(w || '0', 16), i * 2));
    return Buffer.concat([Buffer.from([4]), b, p]);
  }
  const name = Buffer.from(host, 'utf8');
  if (name.length > 255) throw new Error('name too long');
  return Buffer.concat([Buffer.from([3, name.length]), name, p]);
}

/* { host, port, used } from the start of a buffer, null if not all there
 * yet, false if it cannot be one. */
function decodeTarget(b) {
  if (b.length < 1) return null;
  const t = b[0];
  if (t === 1) {
    if (b.length < 7) return null;
    return { host: [...b.subarray(1, 5)].join('.'), port: b.readUInt16BE(5), used: 7 };
  }
  if (t === 4) {
    if (b.length < 19) return null;
    const words = [];
    for (let i = 0; i < 8; i++) words.push(b.readUInt16BE(1 + i * 2).toString(16));
    return { host: words.join(':'), port: b.readUInt16BE(17), used: 19 };
  }
  if (t === 3) {
    if (b.length < 2) return null;
    const n = b[1];
    if (!n) return false;
    if (b.length < 2 + n + 2) return null;
    return { host: b.subarray(2, 2 + n).toString('utf8'), port: b.readUInt16BE(2 + n), used: 4 + n };
  }
  return false;
}

/* A connection through a Shadowsocks server to host:port: a duplex of the
 * plaintext, given as { socket, write(data), onData(fn), end() }. */
function connect({ server, port, method, password, host, targetPort, timeout = 15000 }) {
  return new Promise((resolve, reject) => {
    const key = masterKey(password, METHODS[method].key);
    const enc = new Encoder(method, key);
    const dec = new Decoder(method, key);
    const s = net.connect({ host: server, port });
    s.setNoDelay(true);
    const timer = setTimeout(() => { s.destroy(); reject(new Error('the server does not answer')); }, timeout);
    s.once('error', (e) => { clearTimeout(timer); reject(e); });
    s.once('connect', () => {
      clearTimeout(timer);
      s.write(enc.encode(encodeTarget(host, targetPort)));
      resolve({ socket: s, enc, dec });
    });
  });
}

/* A program that is done sending (it closed its side) still waits for the
 * answer: what the server sends is handed on for as long as something comes,
 * and this long after the last of it. A server gone without a word never
 * closes anything, and its connection stayed open until Shroudly ended. */
const QUIET_MS = 60000;

/* At the end of what sock sends, also when it came already (a paused socket
 * with nothing left to read says so once, to nobody). */
function whenEnded(sock, then) {
  if (sock.readableEnded) then(); else sock.once('end', then);
}

/* One side is closed: what was written to the other still goes out, then it
 * is closed too, and let go when it stays quiet. */
function closeAfter(sock, quietMs) {
  if (sock.destroyed) return;
  sock.end();
  sock.setTimeout(quietMs, () => sock.destroy());
}

/* The client: a SOCKS5 server on 127.0.0.1 that sends every connection
 * through the Shadowsocks server. The engine is pointed at it as its own
 * server (--upstream-file), with `user` and `pass`, made fresh for each
 * client: another program or user of this computer cannot use the user's
 * server through it. Without them (the test in Settings), none is asked.
 * udpTo: the server's address for datagrams (looked up each time without).
 * Resolves { port, close() }. */
function startClient({ server, port, method, password, user = '', pass = '', onError = () => {}, udpTo = null, quietMs = QUIET_MS }) {
  const key = masterKey(password, METHODS[method].key);
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    c.on('error', () => {});
    // Gone before it asked for anything (or a UDP association's end).
    const gone = () => c.end();
    c.on('end', gone);
    let b = Buffer.alloc(0);
    let st = 0;
    const onData = (d) => {
      b = Buffer.concat([b, d]);
      if (st === 0) {
        if (b.length < 2 || b.length < 2 + b[1]) return;
        const offered = [...b.subarray(2, 2 + b[1])];
        b = b.subarray(2 + b[1]);
        if (!user) { c.write(Buffer.from([5, 0])); st = 1; }
        else if (offered.includes(2)) { c.write(Buffer.from([5, 2])); st = 3; }
        else { c.end(Buffer.from([5, 0xff])); return; }
      }
      if (st === 3) {
        // RFC 1929: the user name and password the engine was given.
        if (b.length < 2 || b.length < 3 + b[1] || b.length < 3 + b[1] + b[2 + b[1]]) return;
        const u = b.subarray(2, 2 + b[1]).toString();
        const pw = b.subarray(3 + b[1], 3 + b[1] + b[2 + b[1]]).toString();
        b = b.subarray(3 + b[1] + b[2 + b[1]]);
        if (u !== user || pw !== pass) { c.end(Buffer.from([1, 1])); return; }
        c.write(Buffer.from([1, 0]));
        st = 1;
      }
      if (st === 1) {
        if (b.length < 4) return;
        if (b[0] !== 5 || (b[1] !== 1 && b[1] !== 3)) { c.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const tgt = decodeTarget(b.subarray(3));
        if (tgt === null) return;
        if (tgt === false) { c.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        if (b[1] === 3) {
          st = 2;
          c.removeListener('data', onData);
          associate(c, { server, port, method, key, udpTo });
          return;
        }
        st = 2;
        c.removeListener('data', onData);
        c.removeListener('end', gone);
        c.pause();
        const rest = b.subarray(3 + tgt.used);
        const enc = new Encoder(method, key);
        const dec = new Decoder(method, key);
        const up = net.connect({ host: server, port });
        up.setNoDelay(true);
        // From the start: the asker gone while the server is still being
        // reached ends this one too.
        c.on('close', () => up.destroy());
        let answered = false;
        up.once('error', (e) => { if (!answered) { onError(e); c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); } c.destroy(); });
        up.once('connect', () => {
          answered = true;
          up.write(enc.encode(Buffer.concat([encodeTarget(tgt.host, tgt.port), rest])));
          c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          c.on('data', (x) => { if (up.writable) up.write(enc.encode(x)); });
          up.on('data', (x) => {
            const plain = dec.push(x);
            if (dec.bad) { onError(new Error('the server\'s answer does not authenticate (another password or method)')); up.destroy(); c.destroy(); return; }
            if (plain.length) c.write(plain);
          });
          whenEnded(c, () => closeAfter(up, quietMs));
          up.on('end', () => c.end());
          up.on('close', () => closeAfter(c, quietMs));
          c.resume();
        });
      }
    };
    c.on('data', onData);
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() }));
  });
}

/* A set of the salts seen lately, bounded. */
class SaltLog {
  constructor(max = 100000) { this.max = max; this.set = new Set(); this.order = []; }
  seen(salt) {
    const k = salt.toString('hex');
    if (this.set.has(k)) return true;
    this.set.add(k);
    this.order.push(k);
    if (this.order.length > this.max) this.set.delete(this.order.shift());
    return false;
  }
}

/* The server for "Share my connection": takes Shadowsocks connections on
 * host:port and opens each target through `dial(host, port)` (Shroudly's
 * engine, so it gets past the filters on the sharer's own network too).
 * Nothing is logged of who connects or where to; only counts are kept
 * (people: the addresses connected right now, held only while they are).
 * opts.maxConns bounds what is open at once. Resolves { port, close(),
 * stats() }. */
function startServer({ host = '0.0.0.0', port = 0, method, password, dial, maxConns = 128, quietMs = QUIET_MS, helloMs = 30000, silentMs = 120000 }) {
  const key = masterKey(password, METHODS[method].key);
  const salts = new SaltLog();
  const stats = { open: 0, total: 0, bytesUp: 0, bytesDown: 0, peers: new Map() };
  const conns = new Set();
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    c.on('error', () => {});
    if (stats.open >= maxConns) { c.destroy(); return; }
    // Gone before it asked for anything.
    const gone = () => c.end();
    c.on('end', gone);
    stats.open++;
    conns.add(c);
    c.once('close', () => { stats.open--; conns.delete(c); });
    // Nothing that can be a client's: held in silence until it gives up, but
    // not for ever, however little by little it goes on sending.
    let held = null;
    const silence = () => {
      clearTimeout(hello);
      c.removeAllListeners('data');
      c.on('data', () => {});
      c.setTimeout(silentMs / 2, () => c.destroy());
      held = setTimeout(() => c.destroy(), silentMs);
    };
    const dec = new Decoder(method, key);
    let plain = Buffer.alloc(0);
    // From connecting to having said where to: all of it within this, byte
    // by byte or not.
    const hello = setTimeout(() => c.destroy(), helloMs);
    c.once('close', () => { clearTimeout(hello); clearTimeout(held); });
    let known = false;
    const onData = (d) => {
      const p = dec.push(d);
      // A connection seen before, played back. Looked at once it has shown
      // the password: random bytes would fill the list otherwise.
      if (dec.ok && !known) { known = true; if (salts.seen(dec.salt)) { silence(); return; } }
      if (dec.bad) { silence(); return; }
      plain = Buffer.concat([plain, p]);
      const tgt = decodeTarget(plain);
      if (tgt === null) return;
      if (tgt === false) { silence(); return; }
      clearTimeout(hello);
      c.removeListener('data', onData);
      c.removeListener('end', gone);
      c.pause();
      stats.total++;
      const who = c.remoteAddress;
      stats.peers.set(who, (stats.peers.get(who) || 0) + 1);
      c.once('close', () => { const n = stats.peers.get(who) - 1; if (n > 0) stats.peers.set(who, n); else stats.peers.delete(who); });
      const rest = plain.subarray(tgt.used);
      Promise.resolve(dial(tgt.host, tgt.port)).then((up) => {
        if (c.destroyed) { up.destroy(); return; }   // gone meanwhile
        const enc = new Encoder(method, key);
        if (rest.length) up.write(rest);
        c.on('data', (x) => {
          const q = dec.push(x);
          if (dec.bad) { c.destroy(); up.destroy(); return; }
          if (q.length && up.writable) { stats.bytesUp += q.length; up.write(q); }
        });
        up.on('data', (x) => { stats.bytesDown += x.length; c.write(enc.encode(x)); });
        up.resume();                     // handed over held (discord-relay.js socksConnect)
        whenEnded(c, () => closeAfter(up, quietMs));
        up.on('end', () => c.end());
        c.on('close', () => up.destroy());
        up.on('close', () => closeAfter(c, quietMs));
        up.on('error', () => c.destroy());
        c.resume();
      }, () => c.destroy());
    };
    c.on('data', onData);
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, host, () => resolve({
      port: srv.address().port,
      // Everyone still connected is let go at once.
      close: () => new Promise((r) => { srv.close(() => r()); for (const c of conns) c.destroy(); }),
      stats: () => ({ open: stats.open, total: stats.total, people: stats.peers.size, bytesUp: stats.bytesUp, bytesDown: stats.bytesDown }),
    }));
  });
}

/* The tests: the same checks with the ChaCha20-Poly1305 Electron uses. */
function _nativeChaCha(on) { nativeChaCha = on && crypto.getCiphers().includes('chacha20-poly1305'); }

module.exports = { METHODS, masterKey, Encoder, Decoder, encodeTarget, decodeTarget, sealPacket, openPacket, connect, startClient, startServer, SaltLog, _nativeChaCha };
