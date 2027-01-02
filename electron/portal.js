'use strict';

/*
 * A network that waits for its user to sign in: a hotel's, a dormitory's, an
 * airport's Wi-Fi, a phone plan that has run out. Until its page is filled in
 * nothing but that page answers, and only that network's own DNS knows where
 * it is. With Shroudly on, the page did not come up: names are looked up
 * over encrypted DNS, which does not get out there, and the private address
 * the network's DNS gives for them is a censor's answer anywhere else. So
 * the computer looked broken until Shroudly was turned off.
 *
 * Now the engine steps aside for it by itself (core/src/doh.h, doh_portal):
 * names are asked from that network until it lets the computer out, then
 * everything is as it was. The system's own sign-in window, or any page the
 * user opens, just works; the window offers the page as well. With the
 * user's own server (or Tor for everything), only the sign-in page's own
 * names step aside, so nothing else is shown to that network.
 *
 * How it is told: nothing outside proves itself with a certificate (large
 * names, asked straight from this computer), and the small pages every
 * system keeps for this question (Microsoft's, Apple's, Google's) come back
 * as something else. Those are asked without encryption, as the system
 * itself does on every network, and only once nothing proved itself. A
 * known block page is a censor's, not a sign-in.
 */

const dns = require('dns');
const http = require('http');
const net = require('net');
const fingerprints = require('./censor-fingerprints');
const { handshake } = require('./blockcheck');

/* Each: what the page is when the way out is open. */
const PAGES = [
  { on: 'win32', url: 'http://www.msftconnecttest.com/connecttest.txt', open: (r) => r.status === 200 && r.body.trim() === 'Microsoft Connect Test' },
  { on: 'darwin', url: 'http://captive.apple.com/hotspot-detect.html', open: (r) => r.status === 200 && /<body>\s*Success\s*<\/body>/i.test(r.body) },
  { on: 'linux', url: 'http://connectivitycheck.gstatic.com/generate_204', open: (r) => r.status === 204 },
];
/* Large names, at addresses known beforehand: the network's DNS is not
 * asked, and only the real server has their certificate. */
const PROOFS = [
  { ip: '1.1.1.1', servername: 'one.one.one.one' },
  { ip: '8.8.8.8', servername: 'dns.google' },
  { ip: '9.9.9.9', servername: 'dns.quad9.net' },
];
const BODY_MAX = 64 * 1024;
/* While it waits: how often it is looked whether the way is open. */
const WATCH_MS = 4000;
/* Given up on after this long (a laptop left at the page): the engine is as
 * before, and the next look tells again. */
const WATCH_MAX_MS = 60 * 60 * 1000;

function ask(url, { ms = 5000, lookup = dns.lookup } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let req = null;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { if (req) req.destroy(); } catch {} resolve(v); };
    const timer = setTimeout(() => finish(null), ms);
    let at = '';
    try {
      // agent: false, and no proxy of any kind: this asks the network itself.
      req = http.get(url, { agent: false, lookup, family: 4, headers: { Accept: '*/*', 'Cache-Control': 'no-cache', Connection: 'close' } }, (res) => {
        at = String((res.socket && res.socket.remoteAddress) || '').replace(/^::ffff:/, '');
        let body = '';
        res.setEncoding('latin1');
        res.on('data', (d) => { body += d; if (body.length > BODY_MAX) finish({ status: res.statusCode, location: res.headers.location || '', body, at }); });
        res.on('end', () => finish({ status: res.statusCode, location: res.headers.location || '', body, at }));
        res.on('error', () => finish(null));
      });
      req.on('error', () => finish(null));
    } catch { finish(null); }
  });
}

/* Where a page sends the browser: its redirect, or the page's own (a meta
 * refresh, or the address set by a script, as many of them do). */
function sendsTo(r, url) {
  const raw = r.location || (/<meta[^>]+http-equiv=["']?refresh["']?[^>]+url=\s*["']?([^"'>\s]+)/i.exec(r.body) || [])[1]
    || (/location(?:\.href)?\s*=\s*["']([^"']+)["']/i.exec(r.body) || [])[1] || (/location\.(?:replace|assign)\(\s*["']([^"']+)["']/i.exec(r.body) || [])[1] || '';
  if (!raw) return '';
  try { const u = new URL(raw.replace(/&amp;/g, '&'), url); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; }
}

const isBlockPage = (host) => !!(net.isIP(host) && fingerprints.countryOf(host));

/* One page's answer: 'open', 'none' (no answer, or a censor's), or the page
 * to sign in on: { url }. */
function judge(page, r) {
  if (!r) return 'none';
  if (page.open(r)) return 'open';
  if (isBlockPage(r.at)) return 'none';
  const to = sendsTo(r, page.url);
  if (to) return isBlockPage(new URL(to).hostname) ? 'none' : { url: to };
  // A page in the place of the one asked for (or 511, which is this by name).
  if (r.status === 511 || (r.status === 200 && /<html|<form|<body/i.test(r.body))) return { url: page.url };
  return 'none';
}

/* { url } of the sign-in page this network waits with, or null. open is what
 * to open to come to it: one of the pages above, which this network answers
 * with its own, afresh (the address it sent us to may be good only once).
 * ask, prove stand in for the network in the tests. */
async function look({ platform = process.platform, askPage = (url) => ask(url, { ms: 3500 }), prove = handshake, ms = 4000 } = {}) {
  const proofs = PROOFS.map((p) => Promise.resolve(prove({ ...p, ms })).catch(() => 'error'));
  // The first that proves itself settles it: nobody waits for the slowest.
  const proved = await Promise.race([
    Promise.all(proofs).then((all) => all.includes('ok')),
    ...proofs.map((p) => p.then((r) => (r === 'ok' ? true : new Promise(() => {})))),
  ]);
  if (proved) return null;
  const pages = [...PAGES].sort((a, b) => (b.on === platform) - (a.on === platform));
  // Two of them: one alone in another's place is that site's trouble.
  const [first, second] = (await Promise.all([askPage(pages[0].url), askPage(pages[1].url)])).map((r, i) => judge(pages[i], r));
  if (first === 'open' || second === 'open') return null;
  const open = pages[0].url;
  if (typeof first === 'object' && typeof second === 'object') return { ...first, open };
  const one = typeof first === 'object' ? first : typeof second === 'object' ? second : null;
  if (!one) return null;
  const third = judge(pages[2], await askPage(pages[2].url));
  return typeof third === 'object' ? { ...one, open } : null;
}

/* The names the engine steps aside for where only the sign-in page may: the
 * pages above (the system's window opens them) and the page's own, with its
 * neighbours where the name above it is one site's ("login.hotel.com" and
 * "pay.hotel.com", never everything under "com.tr"). */
function names(url) {
  const out = PAGES.map((p) => new URL(p.url).hostname);
  let h = '';
  try { h = new URL(url).hostname.toLowerCase(); } catch {}
  if (h && !net.isIP(h) && !out.includes(h)) {
    const up = h.split('.').slice(1);
    out.unshift(up.length > 2 || (up.length === 2 && up[0].length > 3) ? up.join('.') : h);
  }
  return out;
}

class Portal {
  /* look(): see above. open(page): the engine steps aside ({ url, names });
   * over(): it is as before. log(level, text). */
  constructor({ look: lookNow = look, open = () => {}, over = () => {}, log = () => {}, watchMs = WATCH_MS, now = Date.now } = {}) {
    this.lookNow = lookNow;
    this.open = open;
    this.over = over;
    this.log = log;
    this.watchMs = watchMs;
    this.now = now;
    this.page = null;      // { url } while the network waits
    this._busy = null;
    this._timer = null;
    this._round = 0;
  }

  /* Is this network waiting for a sign-in? Asked at each start of protection,
   * on each network, and when nothing connects. */
  check() {
    if (this._busy) return this._busy;
    const round = this._round;
    this._busy = Promise.resolve().then(() => this.lookNow()).catch(() => null).then((p) => {
      this._busy = null;
      if (round === this._round) this._settle(p);
      return this.page;
    });
    return this._busy;
  }

  _settle(p) {
    if (p && !this.page) {
      this.page = p;
      this.since = this.now();
      let where = '';
      try { where = new URL(p.url).hostname; } catch {}
      this.log('info', `This network waits for a sign-in (${where}): Shroudly steps aside for its page and carries on by itself once it lets this computer out`);
      this.open({ url: p.url, open: p.open || p.url, names: names(p.url) });
    } else if (!p && this.page) {
      this._end('The network lets this computer out: Shroudly carries on');
    }
    clearTimeout(this._timer);
    this._timer = null;
    if (!this.page) return;
    if (this.now() - this.since > WATCH_MAX_MS) { this._end(''); return; }
    this._timer = setTimeout(() => this.check(), this.watchMs);
    if (this._timer.unref) this._timer.unref();
  }

  _end(line) {
    clearTimeout(this._timer);
    this._timer = null;
    if (!this.page) return;
    this.page = null;
    if (line) this.log('success', line);
    this.over();
  }

  /* Protection stopped, or the computer is on another network: what was
   * found says nothing any more. */
  reset() { this._round += 1; this._busy = null; this._end(''); }
}

module.exports = { Portal, look, ask, judge, names, sendsTo, PAGES };
