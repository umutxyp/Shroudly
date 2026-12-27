'use strict';

/*
 * VLESS and Trojan, for "Your own server" (own-server.js): the kinds of
 * server people in Iran pass around as vless:// and trojan:// links, where
 * Shadowsocks is filtered by its look.
 *
 * Both are a short header in front of the connection's own bytes, carried
 * inside something a filter takes for ordinary web traffic:
 *
 *   VLESS   0x00, the 16 bytes of the user's UUID, 0x00 (no additions),
 *           0x01 (a TCP connection), the port (2 bytes), the address (1 an
 *           IPv4 address, 2 a name with its length, 3 an IPv6 address);
 *           the server answers 0x00, a length, that many bytes, then data.
 *   Trojan  the SHA-224 of the password in hex (56 letters), CRLF, 0x01,
 *           the address as SOCKS5 writes it (1 IPv4, 3 a name, 4 IPv6),
 *           the port, CRLF; nothing comes back but data.
 *
 * Carried here over:
 *   tcp          the header straight on the connection
 *   ws           a WebSocket (binary messages; masked on the way up, as
 *                every client's are): what servers behind Cloudflare and
 *                other CDNs use
 *   httpupgrade  the WebSocket's opening request and answer, then the bytes
 *                as they are
 * each with TLS (the system's own, with the certificate checked unless the
 * link says allowInsecure) or without.
 *
 * Not here: REALITY, the Vision flow, gRPC, XHTTP, mKCP, QUIC, and VLESS's
 * own encryption. Those need a TLS of their own making; a link that asks
 * for one is told so (parse: 'unsupported'), never tried another way.
 *
 * Datagrams (the engine's UDP ASSOCIATE, for calls and games):
 *   VLESS   the same header with 0x02 (UDP), one connection for each
 *           destination, each datagram [length (2 bytes)][payload] both ways;
 *   Trojan  the header with 0x03, one connection for all of them, each
 *           datagram [address as SOCKS5 writes it][port][length] CRLF
 *           [payload] both ways.
 * (The same as the phone apps' Vless.kt and VlessClient.swift.)
 */

const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const dgram = require('dgram');

const NETS = ['tcp', 'ws', 'httpupgrade'];
// After the program closed its side, what the server still sends is waited
// for: as long as something comes, and this long after the last of it (a
// server gone without a word closes nothing). In a WebSocket the server is
// not told that the program is done, and may never end: not for long there.
const QUIET_MS = 60000;
const WS_QUIET_MS = 10000;
// Datagrams: VLESS's connections, one for each destination, at most this
// many (the one used longest ago closed for a new one); a quiet one closed.
const UDP_LINES = 32;
const UDP_IDLE_MS = 120000;

function uuidBytes(text) {
  const hex = String(text || '').replace(/-/g, '');
  return /^[0-9a-fA-F]{32}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
}

function hostPort(text) {
  const m = /^\[([0-9a-fA-F:.]+)\]:(\d{1,5})$/.exec(text) || /^([^\s:/@[\]]+):(\d{1,5})$/.exec(text);
  if (!m) return null;
  const port = Number(m[2]);
  if (!(port >= 1 && port <= 65535)) return null;
  return { host: m[1], port };
}

/* A name as it may stand in a Host header or as the certificate's name. */
function plainName(s) { return typeof s === 'string' && /^[A-Za-z0-9.\-_:[\]]{1,253}$/.test(s); }

/* vless://UUID@host:port?type=ws&security=tls&path=/x&host=h&sni=s#name and
 * trojan://password@host:port?…  ->  { ok: true, kind, host, port, id |
 * password, net, tls, sni, wsHost, path, alpn, insecure, name }, or
 * { ok: false, error: 'format' } or { ok: false, error: 'unsupported', what }
 * with what one of: reality, flow, encryption, transport, security. */
function parseLink(input) {
  const text = String(input || '').trim();
  const m = /^(vless|trojan):\/\/([^@/?#]+)@([^/?#]+)\/?(?:\?([^#]*))?(?:#(.*))?$/i.exec(text);
  if (!m) return { ok: false, error: 'format' };
  const kind = m[1].toLowerCase();
  const hp = hostPort(m[3]);
  if (!hp) return { ok: false, error: 'format' };
  let secret;
  let name = '';
  try { secret = decodeURIComponent(m[2]); } catch { return { ok: false, error: 'format' }; }
  try { name = m[5] ? decodeURIComponent(m[5]) : ''; } catch {}
  const q = {};
  for (const part of String(m[4] || '').split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = (i < 0 ? part : part.slice(0, i)).toLowerCase();
    let v = i < 0 ? '' : part.slice(i + 1);
    try { v = decodeURIComponent(v.replace(/\+/g, '%20')); } catch { return { ok: false, error: 'format' }; }
    if (!(k in q)) q[k] = v;
  }
  const no = (what) => ({ ok: false, error: 'unsupported', what });
  const netKind = (q.type || q.net || 'tcp').toLowerCase();
  const security = (q.security || (kind === 'trojan' ? 'tls' : 'none')).toLowerCase();
  if (security === 'reality') return no('reality');
  if (security !== 'tls' && security !== 'none' && security !== '') return no('security');
  if (q.flow) return no('flow');
  if (kind === 'vless' && q.encryption && q.encryption.toLowerCase() !== 'none') return no('encryption');
  if (!NETS.includes(netKind)) return no('transport');
  // A header disguise on plain TCP (headerType=http) is another transport.
  if (netKind === 'tcp' && q.headertype && q.headertype.toLowerCase() !== 'none') return no('transport');
  const out = { ok: true, kind, ...hp, net: netKind, tls: security === 'tls', name };
  if (kind === 'vless') {
    const id = uuidBytes(secret);
    if (!id) return { ok: false, error: 'format' };
    out.id = id.toString('hex');
  } else {
    if (!secret || secret.length > 512 || /[\r\n]/.test(secret)) return { ok: false, error: 'format' };
    out.password = secret;
  }
  const sni = q.sni || q.peer || '';
  const wsHost = q.host || '';
  if ((sni && !plainName(sni)) || (wsHost && !plainName(wsHost))) return { ok: false, error: 'format' };
  out.sni = sni;
  out.wsHost = wsHost;
  // The path as the server knows it: Xray's "?ed=2048" (early data in the
  // opening request) is its client's own note, not part of the path.
  let p = q.path || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/([?&])ed=\d+(&|$)/, (all, a, b) => (b ? a : '')).replace(/[?&]$/, '');
  if (/[\s\r\n]/.test(p) || p.length > 1024) return { ok: false, error: 'format' };
  out.path = p || '/';
  out.alpn = String(q.alpn || '').split(',').map((x) => x.trim()).filter((x) => /^[a-z0-9./-]{1,16}$/i.test(x));
  out.insecure = ['1', 'true'].includes(String(q.allowinsecure || q.insecure || '').toLowerCase());
  return out;
}

/* The same server as a link again (what the settings keep is the user's own
 * text; this is for the tests and for showing a link without its secret). */
function describe(p) {
  const where = p.host.includes(':') ? `[${p.host}]:${p.port}` : `${p.host}:${p.port}`;
  const how = `${p.net === 'ws' ? 'WebSocket' : p.net === 'httpupgrade' ? 'HTTPUpgrade' : 'TCP'}${p.tls ? ' + TLS' : ''}`;
  return `${p.kind === 'vless' ? 'VLESS' : 'Trojan'} ${where} (${how})`;
}

/* ── the headers ────────────────────────────────────────────────────────── */

function ipv6Bytes(host) {
  // "::" filled in, a trailing IPv4 part taken as its two groups.
  let h = host;
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) h = `${v4[1]}${((Number(v4[2]) << 8) | Number(v4[3])).toString(16)}:${((Number(v4[4]) << 8) | Number(v4[5])).toString(16)}`;
  const [head, tail] = h.split('::');
  const a = head ? head.split(':') : [];
  const b = tail !== undefined && tail ? tail.split(':') : [];
  const fill = h.includes('::') ? new Array(8 - a.length - b.length).fill('0') : [];
  const groups = [...a, ...fill, ...b];
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16), i * 2));
  return out;
}

/* VLESS: what goes first on the connection, for a TCP connection to
 * host:port (cmd 1) or its datagrams (cmd 2). */
function vlessHeader(idHex, host, port, cmd = 1) {
  const id = Buffer.from(idHex, 'hex');
  let addr;
  if (net.isIPv4(host)) addr = Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map(Number))]);
  else if (net.isIPv6(host)) addr = Buffer.concat([Buffer.from([3]), ipv6Bytes(host)]);
  else {
    const name = Buffer.from(host, 'utf8');
    if (!name.length || name.length > 255) throw new Error('a name too long for VLESS');
    addr = Buffer.concat([Buffer.from([2, name.length]), name]);
  }
  return Buffer.concat([Buffer.from([0]), id, Buffer.from([0, cmd, port >> 8, port & 0xff]), addr]);
}

/* Trojan: the same, cmd 1 a connection, 3 datagrams. */
function trojanHeader(password, host, port, cmd = 1) {
  const hash = Buffer.from(crypto.createHash('sha224').update(password, 'utf8').digest('hex'), 'latin1');
  let addr;
  if (net.isIPv4(host)) addr = Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map(Number))]);
  else if (net.isIPv6(host)) addr = Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]);
  else {
    const name = Buffer.from(host, 'utf8');
    if (!name.length || name.length > 255) throw new Error('a name too long for Trojan');
    addr = Buffer.concat([Buffer.from([3, name.length]), name]);
  }
  const crlf = Buffer.from('\r\n', 'latin1');
  return Buffer.concat([hash, crlf, Buffer.from([cmd]), addr, Buffer.from([port >> 8, port & 0xff]), crlf]);
}

/* ── datagrams ──────────────────────────────────────────────────────────── */

/* The address in a SOCKS5 datagram header from `off` (its type byte):
 * { end (where the payload starts), host, port }, or null. */
function socksAddr(b, off = 0) {
  const left = b.length - off;
  if (left < 1) return null;
  let hostEnd; let host;
  if (b[off] === 1) {
    hostEnd = off + 5;
    if (hostEnd > b.length) return null;
    host = [...b.subarray(off + 1, off + 5)].join('.');
  } else if (b[off] === 3) {
    if (left < 2) return null;
    const n = b[off + 1];
    hostEnd = off + 2 + n;
    if (!n || hostEnd > b.length) return null;
    host = b.subarray(off + 2, hostEnd).toString('utf8');
  } else if (b[off] === 4) {
    hostEnd = off + 17;
    if (hostEnd > b.length) return null;
    const g = [];
    for (let i = 0; i < 8; i++) g.push(b.readUInt16BE(off + 1 + i * 2).toString(16));
    host = g.join(':');
  } else return null;
  if (hostEnd + 2 > b.length) return null;
  return { end: hostEnd + 2, host, port: b.readUInt16BE(hostEnd) };
}

/* One datagram as it goes up the connection; `d` is a SOCKS5 datagram
 * header from its type byte on, then the payload. */
function udpFrame(kind, d, a) {
  const n = d.length - a.end;
  const len = Buffer.from([n >> 8, n & 0xff]);
  return kind === 'vless' ? Buffer.concat([len, d.subarray(a.end)])
    : Buffer.concat([d.subarray(0, a.end), len, Buffer.from([13, 10]), d.subarray(a.end)]);
}

/* The datagrams coming down one connection (VLESS's answer header already
 * taken off), each as a SOCKS5 datagram header from its type byte and the
 * payload; VLESS's headed with `head`, their connection's one destination. */
class UdpReader {
  constructor(kind, head) { this.kind = kind; this.head = head; this.buf = Buffer.alloc(0); this.bad = false; }

  push(data) {
    if (this.bad || !data.length) return [];
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    const out = [];
    let at = 0;
    const b = this.buf;
    for (;;) {
      if (this.kind === 'vless') {
        if (b.length - at < 2) break;
        const n = b.readUInt16BE(at);
        if (b.length - at < 2 + n) break;
        out.push(Buffer.concat([this.head, b.subarray(at + 2, at + 2 + n)]));
        at += 2 + n;
      } else {
        const left = b.length - at;
        if (left < 2) break;
        const need = b[at] === 1 ? 7 : b[at] === 4 ? 19 : b[at] === 3 ? 4 + b[at + 1] : -1;
        if (need < 0) { this.bad = true; break; }
        if (left < need + 4) break;
        const a = socksAddr(b.subarray(0, at + need), at);
        if (!a) { this.bad = true; break; }
        const n = b.readUInt16BE(a.end);
        if (b[a.end + 2] !== 13 || b[a.end + 3] !== 10) { this.bad = true; break; }
        if (b.length < a.end + 4 + n) break;
        out.push(Buffer.concat([b.subarray(at, a.end), b.subarray(a.end + 4, a.end + 4 + n)]));
        at = a.end + 4 + n;
      }
    }
    this.buf = at >= b.length ? Buffer.alloc(0) : Buffer.from(b.subarray(at));
    return out;
  }
}

/* ── WebSocket, the little of it a tunnel needs ─────────────────────────── */

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_MAX_FRAME = 16 * 1024 * 1024;

/* One binary message, masked (every client-to-server frame is). */
function wsFrame(data, opcode = 2) {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, 0x80 | n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 0x80 | 126, n >> 8, n & 0xff])
      : Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 127, 0, 0, 0, 0]), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; })()]);
  const mask = crypto.randomBytes(4);
  const body = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) body[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

/* Takes the server's bytes, gives back the payloads of its data frames, in
 * order; onPing(payload) for a ping, onClose() for a close. Throws on what
 * no server sends (a masked frame, a length beyond WS_MAX_FRAME). */
class WsReader {
  constructor({ onPing = () => {}, onClose = () => {} } = {}) {
    this.buf = Buffer.alloc(0);
    this.onPing = onPing;
    this.onClose = onClose;
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (;;) {
      const b = this.buf;
      if (b.length < 2) break;
      const opcode = b[0] & 0x0f;
      if (b[1] & 0x80) throw new Error('a masked frame from the server');
      let n = b[1] & 0x7f;
      let at = 2;
      if (n === 126) { if (b.length < 4) break; n = b.readUInt16BE(2); at = 4; } else if (n === 127) {
        if (b.length < 10) break;
        if (b.readUInt32BE(2) !== 0) throw new Error('a frame too long');
        n = b.readUInt32BE(6); at = 10;
      }
      if (n > WS_MAX_FRAME) throw new Error('a frame too long');
      if (b.length < at + n) break;
      const payload = b.subarray(at, at + n);
      this.buf = b.subarray(at + n);
      if (opcode === 0 || opcode === 1 || opcode === 2) { if (n) out.push(payload); } else if (opcode === 9) this.onPing(payload);
      else if (opcode === 8) { this.onClose(); break; }
      // a pong (10), or an opcode not known: nothing to do with it
    }
    return out;
  }
}

/* ── one connection through the server ──────────────────────────────────── */

function readUntil(s, done, timeout) {
  return new Promise((resolve, reject) => {
    let b = Buffer.alloc(0);
    const t = setTimeout(() => fail(new Error('timeout')), timeout);
    const off = () => { clearTimeout(t); s.removeListener('data', onData); s.removeListener('error', fail); s.removeListener('close', onEnd); };
    function fail(e) { off(); reject(e); }
    function onEnd() { fail(new Error('closed')); }
    function onData(d) {
      b = Buffer.concat([b, d]);
      let r;
      try { r = done(b); } catch (e) { fail(e); return; }
      if (r === null || r === undefined) { if (b.length > 65536) fail(new Error('too long')); return; }
      off();
      resolve(r);
    }
    s.on('data', onData);
    s.once('error', fail);
    s.once('close', onEnd);
  });
}

/* The connection to the server itself: TCP, then TLS where the link says
 * so. Rejects with e.why: 'noAnswer' (not reached), 'tls' (reached, and its
 * TLS or certificate refused). */
function dial(p, { timeout = 15000, ca = null, connectTo = null } = {}) {
  return new Promise((resolve, reject) => {
    const where = connectTo || { host: p.host, port: p.port };
    const raw = net.connect({ host: where.host, port: where.port, allowHalfOpen: true });
    let up = false;
    const fail = (why) => (e) => { raw.destroy(); reject(Object.assign(new Error(e && e.message ? e.message : why), { why })); };
    raw.setTimeout(timeout, () => fail(up ? 'tls' : 'noAnswer')(new Error('timeout')));
    raw.once('error', fail('noAnswer'));
    raw.once('connect', () => {
      up = true;
      raw.setNoDelay(true);
      if (!p.tls) { raw.setTimeout(0); raw.removeAllListeners('error'); resolve(raw); return; }
      const servername = p.sni || p.wsHost || p.host;
      const alpn = p.net === 'tcp' ? p.alpn : ['http/1.1'];
      const t = tls.connect({
        socket: raw,
        allowHalfOpen: true,
        ...(net.isIP(servername) ? {} : { servername }),
        ...(alpn && alpn.length ? { ALPNProtocols: alpn } : {}),
        rejectUnauthorized: !p.insecure,
        ...(ca ? { ca } : {}),
      });
      t.once('error', fail('tls'));
      t.once('secureConnect', () => { raw.setTimeout(0); t.removeAllListeners('error'); resolve(t); });
    });
  });
}

/* The opening request of a WebSocket (ws) or of a plain upgrade
 * (httpupgrade), and its answer. Resolves what came after the answer's
 * blank line (a server may send data right behind it). */
async function upgrade(s, p, timeout) {
  const key = crypto.randomBytes(16).toString('base64');
  const hostHeader = p.wsHost || p.sni || (p.host.includes(':') ? `[${p.host}]` : p.host);
  const lines = [
    `GET ${p.path || '/'} HTTP/1.1`,
    `Host: ${hostHeader}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    ...(p.net === 'ws' ? [`Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13'] : []),
    'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '', '',
  ];
  s.write(lines.join('\r\n'));
  return readUntil(s, (b) => {
    const end = b.indexOf('\r\n\r\n');
    if (end < 0) return null;
    const head = b.subarray(0, end).toString('latin1');
    if (!/^HTTP\/1\.1 101\b/.test(head)) throw Object.assign(new Error(`the server answered ${head.split('\r\n')[0].slice(0, 60)}`), { why: 'protocol' });
    if (p.net === 'ws') {
      const accept = (/^sec-websocket-accept:\s*(\S+)/im.exec(head) || [])[1];
      const want = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
      if (accept !== want) throw Object.assign(new Error('not a WebSocket answer'), { why: 'protocol' });
    }
    return b.subarray(end + 4);
  }, timeout);
}

/* A connection to host:port through the server p. Resolves a Tunnel: write
 * (buf), end(), destroy(), and events through on('data' | 'close' |
 * 'error'). The header goes out with the first bytes written (or after
 * `firstWait` ms with none), as Xray's own client sends it. */
async function connect(p, host, port, opts = {}) {
  const timeout = opts.timeout || 15000;
  const s = await dial(p, opts);
  let rest = Buffer.alloc(0);
  try {
    if (p.net !== 'tcp') rest = await upgrade(s, p, timeout);
  } catch (e) {
    s.destroy();
    throw Object.assign(e, { why: e.why || 'protocol' });
  }
  return new Tunnel(s, p, host, port, rest, opts.cmd, opts.quietMs);
}

class Tunnel extends require('events') {
  /* cmd: undefined for a connection, 'udp' for datagrams. */
  constructor(s, p, host, port, rest, cmd, quietMs) {
    super();
    this.s = s;
    this.ws = p.net === 'ws';
    this.quietMs = quietMs || (this.ws ? WS_QUIET_MS : QUIET_MS);
    this.lingering = null;
    this.header = p.kind === 'vless' ? vlessHeader(p.id, host, port, cmd === 'udp' ? 2 : 1)
      : trojanHeader(p.password, host, port, cmd === 'udp' ? 3 : 1);
    // VLESS's answer starts with two bytes and its additions: taken off.
    this.skip = p.kind === 'vless' ? -1 : 0;   // -1: the two bytes not read yet
    this.pre = Buffer.alloc(0);
    this.closed = false;
    this.reader = this.ws ? new WsReader({
      onPing: (d) => { try { s.write(wsFrame(d, 10)); } catch {} },
      onClose: () => this.destroy(),
    }) : null;
    s.on('data', (d) => this._in(d));
    s.on('error', (e) => { if (!this.closed) this.emit('error', e); this.destroy(); });
    s.on('close', () => this.destroy());
    // The server is done sending: what it sent has been handed on already.
    s.on('end', () => this.destroy());
    if (rest.length) setImmediate(() => this._in(rest));
  }

  _send(b) { return this.s.write(this.ws ? wsFrame(b) : b); }

  write(b) {
    if (this.closed || this.ended) return false;
    if (this.header) { const h = this.header; this.header = null; return this._send(Buffer.concat([h, b])); }
    return this._send(b);
  }

  /* Nothing to send first (a server that speaks first: SMTP, SSH): the
   * header alone opens the connection. */
  open() { if (this.header && !this.closed) { const h = this.header; this.header = null; this._send(h); } }

  _in(d) {
    if (this.closed) return;
    let parts;
    try { parts = this.reader ? this.reader.push(d) : [d]; } catch (e) { this.emit('error', e); this.destroy(); return; }
    for (let b of parts) {
      if (this.skip !== 0) {
        this.pre = Buffer.concat([this.pre, b]);
        if (this.skip < 0) {
          if (this.pre.length < 2) continue;
          if (this.pre[0] !== 0) { this.emit('error', Object.assign(new Error('not a VLESS answer'), { why: 'protocol' })); this.destroy(); return; }
          this.skip = 2 + this.pre[1];
        }
        if (this.pre.length < this.skip) continue;
        b = this.pre.subarray(this.skip);
        this.pre = Buffer.alloc(0);
        this.skip = 0;
        this.answered = true;
        if (!b.length) continue;
      }
      this.answered = true;
      if (this.lingering) this.lingering.refresh();   // (a WebSocket's pings are not data)
      this.emit('data', b);
    }
  }

  pause() { this.s.pause(); }

  resume() { this.s.resume(); }

  /* The program has sent all it will (it closed its side): what it wrote
   * still goes out, and what the server still sends is still handed on,
   * until it has been quiet for quietMs. On plain TCP and HTTPUpgrade the
   * server is told (the connection's own end); a WebSocket has no way to say
   * "done sending" without closing, so it is only kept open that long. */
  end() {
    if (this.closed || this.ended) return;
    this.ended = true;
    if (this.header) this.open();
    if (!this.ws) { try { this.s.end(); } catch { this.destroy(); return; } }
    this.lingering = setTimeout(() => this.destroy(), this.quietMs);
    if (this.lingering.unref) this.lingering.unref();
    this.once('close', () => clearTimeout(this.lingering));
  }

  destroy() {
    const was = this.closed;
    this.closed = true;
    this.s.destroy();
    if (!was) this.emit('close');
  }
}

/* One connection carrying datagrams, dialled when made (the first ones wait
 * in a short queue meanwhile; past it they are dropped, as UDP would), its
 * header going out with the first one. What comes down goes to toApp as a
 * SOCKS5 datagram header from its type byte and the payload. */
class UdpLine {
  constructor(p, head, host, port, toApp, opts, onError) {
    this.last = Date.now();
    this.dead = false;
    this.queue = [];
    this.t = null;
    const reader = new UdpReader(p.kind, head);
    connect(p, host, port, { ...opts, cmd: 'udp' }).then((t) => {
      if (this.dead) { t.destroy(); return; }
      this.t = t;
      t.on('data', (d) => {
        for (const m of reader.push(d)) { this.last = Date.now(); toApp(m); }
        if (reader.bad) this.close();
      });
      t.on('error', () => {});
      t.on('close', () => this.close());
      for (const f of this.queue) t.write(f);
      this.queue = [];
    }).catch((e) => { try { onError(e); } catch {} this.close(); });
  }

  offer(frame) {
    if (this.dead) return;
    this.last = Date.now();
    if (this.t) this.t.write(frame);
    else if (this.queue.length < 64) this.queue.push(frame);
  }

  close() {
    if (this.dead) return;
    this.dead = true;
    this.queue = [];
    if (this.t) this.t.destroy();
  }
}

/* UDP ASSOCIATE: a relay on 127.0.0.1 for the engine's datagrams. VLESS
 * takes one connection for each destination, Trojan one for all; only the
 * first sender's datagrams are taken (the engine's, after its control
 * connection gave the user and password); it all ends with the control
 * connection. */
function associate(c, p, opts, onError) {
  const relay = dgram.createSocket('udp4');
  const lines = new Map();
  let app = null;
  let done = false;
  const toApp = (m) => {
    if (done || !app) return;
    relay.send(Buffer.concat([Buffer.from([0, 0, 0]), m]), app.port, app.address);
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of lines) if (v.dead || now - v.last > UDP_IDLE_MS) { v.close(); lines.delete(k); }
  }, 5000);
  if (sweep.unref) sweep.unref();
  const end = () => {
    if (done) return;
    done = true;
    clearInterval(sweep);
    try { relay.close(); } catch {}
    for (const v of lines.values()) v.close();
    lines.clear();
  };
  relay.on('error', end);
  relay.on('message', (m, from) => {
    if (done || from.address !== '127.0.0.1') return;
    if (!app) app = { address: from.address, port: from.port };
    else if (app.port !== from.port) return;
    if (m.length < 4 || m[2] !== 0) return;          // fragments are not carried
    const d = m.subarray(3);
    const a = socksAddr(d, 0);
    if (!a) return;
    const key = p.kind === 'vless' ? d.subarray(0, a.end).toString('hex') : '';
    let line = lines.get(key);
    if (!line || line.dead) {
      if (line) lines.delete(key);
      if (lines.size >= UDP_LINES) {
        let oldK = null; let oldV = null;
        for (const [k, v] of lines) if (!oldV || v.last < oldV.last) { oldK = k; oldV = v; }
        if (oldV) { oldV.close(); lines.delete(oldK); }
      }
      line = new UdpLine(p, Buffer.from(d.subarray(0, a.end)), a.host, a.port, toApp, opts, onError);
      lines.set(key, line);
    }
    line.offer(udpFrame(p.kind, d, a));
  });
  relay.bind(0, '127.0.0.1', () => {
    if (done) return;
    const port = relay.address().port;
    c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, port >> 8, port & 0xff]));
  });
  c.on('data', () => {});
  c.on('close', end);
  c.on('end', end);
}

/* The same text, compared in the same time whatever differs. By its bytes:
 * two texts of as many letters can be of different lengths in bytes, which
 * timingSafeEqual throws on. */
function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ── the local client ───────────────────────────────────────────────────── */

/* A SOCKS5 server on 127.0.0.1 that sends every connection through the
 * server p, as shadowsocks.js startClient does for Shadowsocks: the engine
 * is pointed at it (--upstream-file) with `user` and `pass`, made fresh for
 * each client, so no other program or user of this computer can use the
 * user's server through it. onError(e): the server could not be used (e.why
 * 'noAnswer', 'tls' or 'protocol'). Resolves { port, close() }. */
function startClient(p, { user = '', pass = '', onError = () => {}, ca = null, connectTo = null, quietMs = 0 } = {}) {
  const open = new Set();
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    c.on('error', () => {});
    open.add(c);
    c.on('close', () => open.delete(c));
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
        if (!user) { c.write(Buffer.from([5, 0])); st = 1; } else if (offered.includes(2)) { c.write(Buffer.from([5, 2])); st = 3; } else { c.end(Buffer.from([5, 0xff])); return; }
      }
      if (st === 3) {
        if (b.length < 2 || b.length < 3 + b[1] || b.length < 3 + b[1] + b[2 + b[1]]) return;
        const u = b.subarray(2, 2 + b[1]).toString();
        const pw = b.subarray(3 + b[1], 3 + b[1] + b[2 + b[1]]).toString();
        b = b.subarray(3 + b[1] + b[2 + b[1]]);
        if (!sameText(u, user) || !sameText(pw, pass)) { c.end(Buffer.from([1, 1])); return; }
        c.write(Buffer.from([1, 0]));
        st = 1;
      }
      if (st === 1) {
        if (b.length < 5) return;
        if (b[0] !== 5 || (b[1] !== 1 && b[1] !== 3)) { c.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        let host; let at;
        if (b[3] === 1) { if (b.length < 10) return; host = [...b.subarray(4, 8)].join('.'); at = 8; } else if (b[3] === 3) {
          if (b.length < 7 + b[4]) return;
          host = b.subarray(5, 5 + b[4]).toString(); at = 5 + b[4];
        } else if (b[3] === 4) {
          if (b.length < 22) return;
          const g = [];
          for (let i = 0; i < 16; i += 2) g.push(b.readUInt16BE(4 + i).toString(16));
          host = g.join(':'); at = 20;
        } else { c.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const port = b.readUInt16BE(at);
        const early = b.subarray(at + 2);
        st = 2;
        c.removeListener('data', onData);
        if (b[1] === 3) { associate(c, p, { ca, connectTo }, onError); return; }
        c.removeListener('end', gone);
        c.pause();
        connect(p, host, port, { ca, connectTo, quietMs }).then((t) => {
          if (c.destroyed) { t.destroy(); return; }
          c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          // Each side waits when the other cannot take more.
          let downHeld = false;
          let upHeld = false;
          t.on('data', (d2) => {
            if (!c.write(d2) && !downHeld) { downHeld = true; t.pause(); c.once('drain', () => { downHeld = false; t.resume(); }); }
          });
          t.on('error', () => {});
          // What the server sent last still reaches the program; what the
          // program wrote last still reaches the server.
          t.on('close', () => { if (!c.destroyed) { c.end(); c.setTimeout(quietMs || QUIET_MS, () => c.destroy()); } });
          // (Its end may have come while the server was still being reached.)
          if (c.readableEnded) setImmediate(() => t.end()); else c.on('end', () => t.end());
          c.on('close', () => t.destroy());
          if (early.length) t.write(early);
          // A program that waits for the server to speak first never sends:
          // the header then goes by itself.
          const first = setTimeout(() => t.open(), 300);
          c.on('data', (d2) => {
            clearTimeout(first);
            if (!t.write(d2) && !t.closed && !t.ended && !upHeld) { upHeld = true; c.pause(); t.s.once('drain', () => { upHeld = false; c.resume(); }); }
          });
          c.resume();
        }).catch((e) => {
          try { onError(e); } catch {}
          // 5: connection refused, as a SOCKS5 server says it.
          c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
        });
      }
    };
    c.on('data', onData);
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port,
      close: () => { srv.close(); for (const c of open) c.destroy(); },
    }));
  });
}

module.exports = { NETS, parseLink, describe, uuidBytes, vlessHeader, trojanHeader, socksAddr, udpFrame, UdpReader, wsFrame, WsReader, dial, connect, startClient, Tunnel };
