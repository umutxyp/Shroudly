'use strict';

/*
 * Consoles and TVs (Settings, Server and sharing; off until turned on): the
 * devices at home that cannot run Shroudly (PlayStation, Xbox, Switch, a
 * smart TV) get past the blocks through this computer. Nothing is installed
 * on them or on the modem: the one thing set on the device is its DNS, to
 * this computer's address.
 *
 * It answers their DNS questions (port 53) from encrypted DNS, so a name is
 * never answered with a false address. For a site this network blocks, the
 * answer is this computer itself: the device's connection then comes here
 * (443, 80), the site is read from its first message, and it goes on through
 * the engine, byte for byte. Nothing is decrypted, no certificate is
 * installed. Every other name gets its real address, and games, voice and
 * video go straight out at the line's full speed.
 *
 * Which sites: the list (automatic, and the user's own), what the engine
 * found blocked on this network, and what is found here: the first time a
 * device asks for a name, it is tried once straight and, if that fails,
 * through Shroudly (blockcheck.js). One that only opens through Shroudly is
 * sent there from then on. Nobody adds anything by hand.
 *
 * Only for this home: a question or a connection from outside the
 * computer's own network gets nothing, a connection for a name that was not
 * sent here neither (it is no open proxy), and the engine connects to no
 * address of this computer or its network for them. What the devices open is
 * not written down; the window shows which devices are there, from memory.
 */

const dgram = require('dgram');
const dns = require('dns');
const net = require('net');
const os = require('os');

const TTL_HERE = 30;            // an answer that leads here: soon asked again once it is over
const TTL_UNKNOWN = 60;         // a name not tried yet: asked again soon, should it turn out blocked
const ANSWER_MS = 5000;
const HELLO_MS = 10000;
const HELLO_MAX = 20 * 1024;
const IDLE_MS = 10 * 60 * 1000;
const TRY_AT_ONCE = 3;
const TRY_QUEUE = 200;
const TRIED_MAX = 2000;
const TRIED_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const HERE_MS = 15 * 60 * 1000; // a device asked something within this: it is there
const DEVICES_MAX = 64;
const CONNS_MAX = 600;

const A = 1, AAAA = 28, SVCB = 64, HTTPS = 65;

/* { name, type, end } of a DNS question with one question in it, or null. */
function question(q) {
  if (!Buffer.isBuffer(q) || q.length < 17 || (q[2] & 0xf8) !== 0 || q.readUInt16BE(4) !== 1) return null;
  const labels = [];
  let p = 12;
  while (q[p]) {
    const l = q[p];
    if (l > 63 || p + 1 + l >= q.length) return null;
    labels.push(q.toString('latin1', p + 1, p + 1 + l));
    p += 1 + l;
  }
  if (p + 5 > q.length || q.readUInt16BE(p + 3) !== 1) return null;
  const name = labels.join('.').toLowerCase();
  return name.length > 253 ? null : { name, type: q.readUInt16BE(p + 1), end: p + 5 };
}

/* The answer to q: these IPv4 addresses, or none of the kind asked for. */
function answer(q, end, addrs = [], ttl = TTL_HERE, rcode = 0) {
  const head = Buffer.from(q.subarray(0, 12));
  head[2] = 0x80 | (q[2] & 0x01);
  head[3] = 0x80 | rcode;
  head.writeUInt16BE(1, 4); head.writeUInt16BE(addrs.length, 6); head.writeUInt32BE(0, 8);
  const rr = addrs.map((a) => {
    const r = Buffer.alloc(16);
    r.writeUInt16BE(0xc00c, 0); r.writeUInt16BE(A, 2); r.writeUInt16BE(1, 4); r.writeUInt32BE(ttl, 6); r.writeUInt16BE(4, 10);
    a.split('.').forEach((o, i) => { r[12 + i] = Number(o); });
    return r;
  });
  return Buffer.concat([head, q.subarray(12, end), ...rr]);
}

/* The records of an answer: [{ type, at (of its TTL), data, len }]. */
function records(m) {
  const skip = (p) => { while (p < m.length) { const l = m[p]; if (l === 0) return p + 1; if (l >= 0xc0) return p + 2; p += 1 + l; } return m.length; };
  const out = [];
  try {
    let p = 12;
    for (let i = m.readUInt16BE(4); i > 0; i--) p = skip(p) + 4;
    for (let i = m.readUInt16BE(6); i > 0; i--) {
      p = skip(p);
      const type = m.readUInt16BE(p), len = m.readUInt16BE(p + 8);
      if (p + 10 + len > m.length) break;
      out.push({ type, at: p + 4, data: p + 10, len });
      p += 10 + len;
    }
  } catch {}
  return out;
}
const addresses = (m) => records(m).filter((r) => r.type === A && r.len === 4).map((r) => [...m.subarray(r.data, r.data + 4)].join('.'));
/* The answer with no record kept longer than ttl. */
function capped(m, ttl) {
  const out = Buffer.from(m);
  for (const r of records(out)) if (out.readUInt32BE(r.at) > ttl) out.writeUInt32BE(ttl, r.at);
  return out;
}

/* The name in a TLS ClientHello: '' none in it, null not all here yet, false
 * no ClientHello. It may come in several TLS records. */
function helloName(b) {
  let p = 0;
  const parts = [];
  let have = 0, want = -1;
  while (want < 0 || have < want) {
    if (p < b.length && b[p] !== 22) return false;
    if (p + 5 > b.length) return null;
    const len = b.readUInt16BE(p + 3);
    if (len === 0 || len > 16384 + 256) return false;
    const part = b.subarray(p + 5, p + 5 + len);
    parts.push(part); have += part.length; p += 5 + len;
    if (want < 0 && have >= 4) { const h = Buffer.concat(parts); if (h[0] !== 1) return false; want = 4 + h.readUIntBE(1, 3); if (want > HELLO_MAX) return false; }
    if (part.length < len && (want < 0 || have < want)) return null;
  }
  const h = Buffer.concat(parts).subarray(0, want);
  try {
    let q = 4 + 2 + 32;
    q += 1 + h[q]; q += 2 + h.readUInt16BE(q); q += 1 + h[q];
    if (q + 2 > h.length) return '';
    const end = q + 2 + h.readUInt16BE(q);
    for (q += 2; q + 4 <= end && q + 4 <= h.length;) {
      const type = h.readUInt16BE(q), l = h.readUInt16BE(q + 2);
      if (type === 0 && h[q + 6] === 0) { const n = h.readUInt16BE(q + 7); return h.toString('latin1', q + 9, q + 9 + n).toLowerCase().replace(/\.$/, ''); }
      q += 4 + l;
    }
    return '';
  } catch { return false; }
}

/* The site of a plain HTTP request: as helloName. */
function httpHost(b) {
  const s = b.toString('latin1');
  if (!/^[A-Z]{3,10} /.test(s) && s.length >= 12) return false;
  const end = s.indexOf('\r\n\r\n');
  const m = /\r\nhost:[ \t]*([^\r\n:]+)(?::\d+)?[ \t]*\r\n/i.exec(end < 0 ? s : s.slice(0, end + 2));
  if (m) return m[1].trim().toLowerCase().replace(/\.$/, '');
  return end < 0 ? null : '';
}

const HOST = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;
/* Names never tried by themselves: this network's own, and the reverse of
 * addresses. */
const LOCAL = /(^|\.)(local|lan|home|internal|localdomain|home\.arpa|arpa|test|invalid|localhost)$/;

/* What the device is, from the maker's own names it asks for. */
const MAKERS = [
  ['PlayStation', /(^|\.)(playstation\.(net|com)|sonyentertainmentnetwork\.com)$/],
  ['Xbox', /(^|\.)(xboxlive\.com|xboxservices\.com|xbox\.com)$/],
  ['Nintendo Switch', /(^|\.)(nintendo\.net|nintendowifi\.net)$/],
  ['Samsung TV', /(^|\.)(samsungcloudsolution\.(com|net)|samsungotn\.net|samsungcloudcdn\.com|samsungqbe\.com)$/],
  ['LG TV', /(^|\.)(lgtvsdp\.com|lgsmartad\.com|lgappstv\.com|lgtvcommon\.com)$/],
  ['Roku', /(^|\.)(roku\.com|rokucdn\.com)$/],
  ['Fire TV', /(^|\.)(amazonvideo\.com|firetvcaptiveportal\.com)$/],
  ['iPhone, iPad', /(^|\.)(push\.apple\.com|ls\.apple\.com)$/],
  ['Android', /(^|\.)(android\.clients\.google\.com|connectivitycheck\.gstatic\.com)$/],
];
/* A phone asks for Xbox's or Apple's names too (an app of theirs): what runs
 * nothing else says more, so the earlier of the list wins. */
const makerOf = (name) => MAKERS.findIndex(([, re]) => re.test(name));

const plain = (a) => String(a || '').replace(/^::ffff:/i, '');
const num = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);

/* This computer's address on the network that leads out (no packet is sent:
 * the system only says which it would use), with its mask; null off a home
 * network. */
function homeAddress({ interfaces = os.networkInterfaces, route = routeAddress } = {}) {
  return Promise.resolve(route()).catch(() => '').then((ip) => {
    const all = Object.values(interfaces()).flat().filter((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal && isPrivate(a.address));
    const a = all.find((x) => x.address === ip) || null;
    return a ? { address: a.address, netmask: a.netmask, mac: a.mac } : null;
  });
}
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
function routeAddress() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const end = (v) => { try { s.close(); } catch {} resolve(v); };
    s.once('error', () => end(''));
    try { s.connect(53, '1.1.1.1', () => { let a = ''; try { a = s.address().address; } catch {} end(a); }); } catch { end(''); }
  });
}

const sameNet = (a, here) => net.isIPv4(a) && Math.floor(num(a) / size(here.netmask)) === Math.floor(num(here.address) / size(here.netmask));
const size = (mask) => 2 ** 32 - num(mask);

class HomeDevices {
  /* resolve(q): encrypted DNS for a whole question (a promise of the answer),
   * or null while protection is off. socksPort(): the engine's port, or null.
   * connect(port, host, p, { publicOnly }): through the engine.
   * sites(): the names that go through Shroudly, each with all under it.
   * blocked(host, addrs): is it blocked here and open through Shroudly?
   * prepare({ ask }): what this system wants done once before others may
   * connect (home-setup.js): 'ok', 'declined', 'failed', or 'needed' where
   * that takes a permission window and nobody asked for it just now (ask:
   * the user turned this on; at a start of Shroudly no window comes up by
   * itself). busy(on): devices are
   * here (the computer then stays awake). onChange(): the window's state
   * changed. The rest stand in for the network in the tests. */
  constructor({
    log = () => {}, resolve = null, socksPort = () => null, connect = null, sites = () => [], blocked = null,
    prepare = async () => 'ok', busy = () => {}, onChange = () => {}, home = homeAddress, platform = process.platform, system = systemAsk,
    ports = { dns: 53, tls: 443, http: 80 }, bind = null, now = Date.now, allow = null,
  } = {}) {
    Object.assign(this, { log, resolve, socksPort, connect, sites, blocked, prepare, busy, onChange, home, platform, ports, now, allow, system });
    this.bind = bind;
    this.here = null;
    this.wanted = false;
    this.problem = null;          // { why, port } when it could not start
    this.devices = new Map();     // address -> { first, last, kind }
    this.found = new Map();       // name -> { blocked, t }
    this._queue = [];
    this._trying = 0;
    this._servers = [];
    this._conns = new Set();
    this._list = null;
    this._ops = Promise.resolve();
    this._tick = null;
    this._awake = false;
  }

  get on() { return this._servers.length > 0; }

  _serial(fn) { const run = this._ops.then(fn); this._ops = run.catch(() => {}); return run; }

  start({ ask = false } = {}) { this.wanted = true; return this._serial(() => this._start(ask)); }
  stop() { this.wanted = false; return this._serial(() => this._stop()); }

  async _start(ask = false) {
    if (this.on || !this.wanted) return this.status();
    const here = await this.home();
    if (!here) { this._fail('network'); this._watch(); return this.status(); }
    const ready = await this.prepare({ ask });
    if (!this.wanted) return this.status();
    if (ready !== 'ok') { this._fail(ready); return this.status(); }
    this.here = here;
    try {
      await this._listen(here.address);
    } catch (e) {
      this._close();
      this.here = null;
      this._fail(e.code === 'EADDRINUSE' ? 'port' : e.code === 'EACCES' ? 'denied' : 'failed', e.port || 0, e.message);
      this._watch();
      return this.status();
    }
    this.problem = null;
    this.log('info', `Consoles and TVs: on, at ${here.address}`);
    this._watch();
    this.onChange();
    return this.status();
  }

  _fail(why, port = 0, detail = '') {
    const was = this.problem;
    this.problem = { why, port };
    // Tried again by itself (_look): said once, not at every try.
    if (was && was.why === why && was.port === port) return;
    this.log('warning', `Consoles and TVs: could not start (${why}${port ? ` ${port}` : ''}${detail ? `: ${detail}` : ''})`);
    this.onChange();
  }

  /* macOS lets a program without administrator rights listen on these ports
   * only on every address at once; elsewhere this one address, so that what
   * already listens for the computer itself (a local resolver on 127.0.0.53)
   * is not in the way. */
  async _listen(address) {
    const at = this.bind || (this.platform === 'darwin' ? '0.0.0.0' : address);
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: false });
    udp.on('message', (q, from) => { this._udp(udp, q, from).catch(() => {}); });
    await new Promise((res, rej) => { udp.once('error', (e) => rej(Object.assign(e, { port: this.ports.dns }))); udp.bind({ port: this.ports.dns, address: at, exclusive: true }, res); });
    udp.on('error', () => {});
    this._servers.push(udp);
    const tcp = (port, take) => new Promise((res, rej) => {
      const s = net.createServer((c) => {
        c.on('error', () => c.destroy());
        if (!this._mine(plain(c.remoteAddress)) || this._conns.size >= CONNS_MAX) { c.destroy(); return; }
        this._conns.add(c);
        c.once('close', () => this._conns.delete(c));
        take(c);
      });
      s.once('error', (e) => rej(Object.assign(e, { port })));
      s.listen({ port, host: at, exclusive: true }, () => { s.on('error', () => {}); this._servers.push(s); res(); });
    });
    await tcp(this.ports.dns, (c) => this._tcpDns(c));
    await tcp(this.ports.tls, (c) => this._pass(c, 443, helloName));
    // Plain http: few sites need it, and another program may have the port.
    try { await tcp(this.ports.http, (c) => this._pass(c, 80, httpHost)); } catch (e) { this.log('info', `Consoles and TVs: port ${this.ports.http} is another program's (${e.code}); sites without https are left to it`); }
  }

  _close() {
    for (const s of this._servers) { try { s.close(); } catch {} }
    this._servers = [];
    for (const c of this._conns) c.destroy();
    this._conns.clear();
  }

  async _stop() {
    clearInterval(this._tick); this._tick = null;
    this.problem = null;
    this._stayAwake(false);
    this.devices.clear(); this.found.clear(); this._queue = [];
    if (!this.on) { this.onChange(); return this.status(); }
    this._close();
    this.here = null;
    this.log('info', 'Consoles and TVs: off');
    this.onChange();
    return this.status();
  }

  /* The computer's address is another one (or it is on a network at last):
   * listened at again there, and the window says the new address. */
  _watch() {
    clearInterval(this._tick);
    this._tick = setInterval(() => { this._serial(() => this._look()).catch(() => {}); }, 20000);
    if (this._tick.unref) this._tick.unref();
  }

  async _look() {
    if (!this.wanted) return;
    const t = this.now();
    this._stayAwake([...this.devices.values()].some((d) => t - d.last < HERE_MS));
    const here = await this.home();
    if (!this.wanted) return;
    const was = this.here && this.here.address;
    if (here && was === here.address) return;
    if (!here && !was) return;
    // It could not start: what was in the way (a port of another program's,
    // no network yet) may be gone. Not a permission: that is the user's.
    if (!this.on && this.problem && ['declined', 'needed'].includes(this.problem.why)) return;
    if (this.on) {
      this._close();
      this.here = null;
      this.devices.clear(); this.found.clear(); this._queue = [];
      if (here) this.log('warning', `Consoles and TVs: this computer's address is now ${here.address} (it was ${was}); the devices' DNS has to be set to it`);
    }
    if (here) await this._start(); else this._fail('network');
  }

  _stayAwake(on) {
    if (on === this._awake) return;
    this._awake = on;
    try { this.busy(on); } catch {}
  }

  /* From this computer's own network only. */
  _mine(ip) { return this.allow ? this.allow(ip) : !!this.here && ip !== this.here.address && sameNet(ip, this.here); }

  _device(ip, name) {
    const t = this.now();
    let d = this.devices.get(ip);
    if (!d) {
      if (this.devices.size >= DEVICES_MAX) { const old = [...this.devices].sort((a, b) => a[1].last - b[1].last)[0]; this.devices.delete(old[0]); }
      d = { first: t, last: t, kind: -1 };
      this.devices.set(ip, d);
      this._stayAwake(true);
      this.log('info', 'Consoles and TVs: a device is connected');
      this.onChange();
    }
    d.last = t;
    const k = makerOf(name);
    if (k >= 0 && (d.kind < 0 || k < d.kind)) { d.kind = k; this.onChange(); }
  }

  /* ── which names come here ─────────────────────────────────────────── */

  _listed(name) {
    const t = this.now();
    if (!this._list || t - this._list.t > 30000) {
      let l = [];
      try { l = this.sites() || []; } catch {}
      this._list = { t, set: new Set(l.map((s) => String(s).toLowerCase().replace(/^\*?\./, ''))) };
    }
    for (let h = name; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (this._list.set.has(h)) return true;
    return false;
  }

  /* Through Shroudly: listed, or found blocked here. Only while there is a
   * Shroudly to go through. */
  _ours(name) {
    if (!this.socksPort()) return false;
    const f = this.found.get(name);
    return (f && f.blocked && this.now() - f.t < TRIED_MS) || this._listed(name);
  }

  /* A name asked for the first time: tried once, in its turn. */
  _try(name, addrs) {
    if (!this.blocked || !addrs.length || !this.socksPort() || LOCAL.test(name) || !HOST.test(name)) return;
    const f = this.found.get(name);
    if (f && this.now() - f.t < TRIED_MS) return;
    if (this._queue.length >= TRY_QUEUE) return;
    this.found.delete(name);
    this.found.set(name, { blocked: false, t: this.now() });
    if (this.found.size > TRIED_MAX) this.found.delete(this.found.keys().next().value);
    this._queue.push([name, addrs]);
    this._tryNext();
  }

  _tryNext() {
    while (this._trying < TRY_AT_ONCE && this._queue.length) {
      const [name, addrs] = this._queue.shift();
      this._trying += 1;
      Promise.resolve().then(() => this.blocked(name, addrs)).catch(() => null).then((yes) => {
        this._trying -= 1;
        if (!this.on) return;
        // Nothing learned (the network was away for a moment, or the name is
        // no web server's: a game's own): straight, and tried again later.
        const unsure = yes === null || yes === undefined;
        this.found.set(name, { blocked: !!yes, t: this.now() - (unsure ? TRIED_MS - RETRY_MS : 0) });
        this._tryNext();
      });
    }
  }

  /* ── DNS ───────────────────────────────────────────────────────────── */

  async _answer(q, from) {
    const a = question(q);
    if (!a) return null;
    this._device(from, a.name);
    if (this._ours(a.name) && [A, AAAA, SVCB, HTTPS].includes(a.type)) {
      // No IPv6 address and no HTTPS record: the device then comes here by
      // the IPv4 one, over TCP.
      return answer(q, a.end, a.type === A ? [this.here.address] : []);
    }
    let r = null;
    try { const p = this.resolve && this.socksPort() ? this.resolve(q) : null; if (p) r = await late(p, ANSWER_MS); } catch {}
    if (!r) { try { r = await late(this.system(q, this.here.address), ANSWER_MS); } catch {} }
    if (!Buffer.isBuffer(r) || r.length < 12) return answer(q, a.end, [], 0, 2);
    r = Buffer.from(r); q.copy(r, 0, 0, 2);
    if (a.type !== A) return r;
    const known = this.found.get(a.name);
    this._try(a.name, addresses(r));
    return known && this.now() - known.t < TRIED_MS && !this._queue.some(([n]) => n === a.name) ? r : capped(r, TTL_UNKNOWN);
  }

  async _udp(sock, q, from) {
    if (!this._mine(from.address)) return;
    let r = await this._answer(q, from.address);
    if (!r) return;
    // What does not fit in a datagram is asked again over TCP.
    if (r.length > 1232) { const a = question(q); r = answer(q, a.end); r[2] |= 0x02; }
    sock.send(r, from.port, from.address, (e) => this._sent(e));
  }

  /* macOS 15 and later: answering a device of the local network is the user's
   * to allow ("find devices on your local network", asked once by macOS when
   * the first device asks us). Refused, every answer fails with one of these:
   * said in the window, with the way there (main.js, home:set); allowed at
   * last, the next answer that leaves takes it back. */
  _sent(e) {
    if (this.platform !== 'darwin' || !this.on) return;
    const shut = !!e && ['EHOSTUNREACH', 'EPERM', 'EACCES'].includes(e.code);
    if (shut && !this.problem) {
      this.problem = { why: 'needed', port: 0 };
      this.log('warning', `Consoles and TVs: macOS does not let Shroudly answer them (${e.code}): allow it in System Settings, Privacy & Security, Local Network`);
      this.onChange();
    }
    if (!e && this.problem && this.problem.why === 'needed') { this.problem = null; this.onChange(); }
  }

  _tcpDns(c) {
    let b = Buffer.alloc(0);
    c.setTimeout(HELLO_MS, () => c.destroy());
    c.on('data', (d) => {
      b = Buffer.concat([b, d]);
      if (b.length > 8192) { c.destroy(); return; }
      while (b.length >= 2 && b.length >= 2 + b.readUInt16BE(0)) {
        const q = Buffer.from(b.subarray(2, 2 + b.readUInt16BE(0)));
        b = b.subarray(2 + q.length);
        this._answer(q, plain(c.remoteAddress)).then((r) => {
          if (!r) { c.destroy(); return; }
          const l = Buffer.alloc(2); l.writeUInt16BE(r.length); if (!c.destroyed) c.write(Buffer.concat([l, r]));
        }).catch(() => c.destroy());
      }
    });
  }

  /* ── a device's connection ─────────────────────────────────────────── */

  _pass(c, port, nameOf) {
    let b = Buffer.alloc(0);
    c.setNoDelay(true);
    c.setTimeout(HELLO_MS, () => c.destroy());
    const read = (d) => {
      b = Buffer.concat([b, d]);
      const host = nameOf(b);
      if (host === null && b.length <= HELLO_MAX) return;
      c.removeListener('data', read);
      c.pause();
      // Only for a name that was sent here: this is no way to anywhere else.
      // (One sent here a moment ago, before protection stopped, still is.)
      if (!host || !HOST.test(host) || !(this._listed(host) || (this.found.get(host) || {}).blocked)) { c.destroy(); return; }
      const sp = this.socksPort();
      const way = sp ? this.connect(sp, host, port, { publicOnly: true }) : straight(host, port);
      Promise.resolve(way).then((up) => {
        if (c.destroyed) { up.destroy(); return; }
        up.on('error', () => { up.destroy(); c.destroy(); });
        up.setNoDelay && up.setNoDelay(true);
        for (const [x, y] of [[c, up], [up, c]]) { x.setTimeout(IDLE_MS, () => { x.destroy(); y.destroy(); }); x.once('close', () => { if (!y.destroyed) y.end(); setTimeout(() => y.destroy(), 3000).unref(); }); }
        up.write(b);
        c.pipe(up); up.pipe(c);
      }, () => c.destroy());
    };
    c.on('data', read);
  }

  /* What the window shows. */
  status() {
    const t = this.now();
    return {
      on: this.wanted,
      address: this.on && this.here ? this.here.address : null,
      problem: this.problem,
      protected: !!this.socksPort(),
      devices: [...this.devices].map(([address, d]) => ({ address, kind: d.kind < 0 ? null : MAKERS[d.kind][0], here: t - d.last < HERE_MS }))
        .sort((x, y) => num(x.address) - num(y.address)),
    };
  }
}

function late(p, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    Promise.resolve(p).then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/* The network's own DNS, asked the question as it is: while protection is
 * off the devices go on as they would without Shroudly. */
function systemAsk(q, own) {
  const at = (dns.getServers().find((s) => net.isIPv4(s.split(':')[0]) && s.split(':')[0] !== own) || '1.1.1.1').split(':');
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    const timer = setTimeout(() => { s.close(); reject(new Error('timeout')); }, ANSWER_MS - 500);
    s.once('message', (m) => { clearTimeout(timer); s.close(); resolve(m); });
    s.once('error', (e) => { clearTimeout(timer); try { s.close(); } catch {} reject(e); });
    s.send(q, Number(at[1]) || 53, at[0]);
  });
}

/* Protection is off: on to the site itself, never to an address at home. */
function straight(host, port) {
  return new Promise((resolve, reject) => {
    dns.lookup(host, { family: 4 }, (err, ip) => {
      if (err || isPrivate(ip) || /^(0|127|169\.254)\./.test(ip)) { reject(err || new Error('a local address')); return; }
      const s = net.connect({ host: ip, port });
      const timer = setTimeout(() => s.destroy(new Error('timeout')), HELLO_MS);
      s.once('error', reject);
      s.once('connect', () => { clearTimeout(timer); s.removeListener('error', reject); resolve(s); });
    });
  });
}

module.exports = { HomeDevices, question, answer, addresses, capped, helloName, httpHost, homeAddress, makerOf, MAKERS, sameNet };
