'use strict';

/* The country this computer is in, for the Protection screen's map and its
 * "You are in" card, whether protection is on or off, and while the user's
 * own server carries everything (whose country is not the user's).
 *
 * Asked straight of Cloudflare's trace page (the same page the engine asks
 * through itself, own-server.js traceLoc), not through Shroudly: what it
 * says is where this network is. A look that fails (no network yet just
 * after a restart or a wake, a network that blocks cloudflare.com) is tried
 * again a little later, and again; the last country found is kept for the
 * next start. Before 2.7.16 the map asked once, through the engine, as
 * protection started: when that one look failed the screen said "Location
 * not known yet" until the network changed. */

const https = require('https');
const { traceLoc } = require('./own-server');

const DELAYS_MS = [0, 15000, 60000, 5 * 60000, 15 * 60000];

/* One look: the country code, or null. Straight out (no proxy: Node's own
 * https does not use the system's). */
function look({ timeout = 10000, get = https.get } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    let req;
    try {
      req = get({ host: 'cloudflare.com', path: '/cdn-cgi/trace', agent: false, timeout, headers: { 'user-agent': 'Mozilla/5.0', accept: '*/*' } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { body += d; if (body.length > 16384) { res.destroy(); end(traceLoc(body)); } });
        res.on('end', () => end(res.statusCode === 200 ? traceLoc(body) : null));
        res.on('error', () => end(null));
      });
    } catch { end(null); return; }
    req.on('timeout', () => { req.destroy(); end(null); });
    req.on('error', () => end(null));
  });
}

class HomeLoc {
  /* opts.store ({ get, set }): where the last country found is kept;
   * opts.ask: one look (tests); opts.delays: when to look again. */
  constructor({ store = null, ask = look, delays = DELAYS_MS, onChange = () => {} } = {}) {
    this.store = store;
    this.ask = ask;
    this.delays = delays;
    this.onChange = onChange;
    this.loc = null;
    this.at = null;
    this.round = 0;
    this.timer = null;
  }

  /* The country: found in this run, else the one kept from before, else null. */
  known() {
    if (this.loc) return this.loc;
    let kept = null;
    try { kept = this.store && this.store.get('homeLoc'); } catch {}
    return /^[A-Z]{2}$/.test(kept || '') ? kept : null;
  }

  /* The city in that country (Cloudflare's, told by the live count's answer:
   * presence.js), or null when it is not known: { cc, city, lat, lon }. */
  place() {
    const cc = this.known();
    if (this.at && this.at.cc === cc) return this.at;
    let kept = null;
    try { kept = this.store && this.store.get('homePlace'); } catch {}
    return kept && cc && kept.cc === cc && typeof kept.city === 'string' && Number.isFinite(kept.lat) && Number.isFinite(kept.lon) ? kept : null;
  }

  foundPlace(p) {
    if (!p || p.cc !== this.known()) return;
    const was = this.place();
    this.at = p;
    if (was && was.city === p.city && was.lat === p.lat && was.lon === p.lon) return;
    try { if (this.store) this.store.set('homePlace', p); } catch {}
    try { this.onChange(p.cc); } catch {}
  }

  /* Look now, and again later while no answer came. A new network starts
   * the looks over (its country may be another). */
  start() {
    const round = ++this.round;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const step = (i) => {
      if (round !== this.round || i >= this.delays.length) return;
      this.timer = setTimeout(async () => {
        this.timer = null;
        let cc = null;
        try { cc = await this.ask(); } catch {}
        if (round !== this.round) return;
        if (/^[A-Z]{2}$/.test(cc || '')) { this.found(cc); return; }
        step(i + 1);
      }, this.delays[i]);
      if (this.timer.unref) this.timer.unref();
    };
    step(0);
  }

  /* A country seen another way (the engine's own look): kept the same. */
  found(cc) {
    if (!/^[A-Z]{2}$/.test(cc || '')) return;
    const changed = cc !== this.loc;
    this.loc = cc;
    try { if (this.store && this.store.get('homeLoc') !== cc) this.store.set('homeLoc', cc); } catch {}
    if (changed) { try { this.onChange(cc); } catch {} }
  }

  stop() {
    this.round++;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
}

module.exports = { HomeLoc, look, DELAYS_MS };
