'use strict';

/*
 * Live user count ("Online now" in Stats), backed by server/stats.
 *
 * Anonymous: a random id made fresh at every launch (never stored), pinged at
 * the interval the server asks for. The server keeps nothing but those ids
 * and when they were last seen.
 *
 * The map of where Shroudly is open (2.7.16): the ping also says the country
 * this network is in (two letters, from HomeLoc), and the window reads how
 * many are open in each country and city (GET /v1/map) while the map is on
 * screen. The server holds the country, and the city Cloudflare names for the
 * connection, in memory beside the random id while it is counted, never on
 * disk. The ping's answer says which city that is ("place"), so the dot on
 * this user's own map is on their city, not on the country's middle. Both only while counted, like the ping itself. Requests follow the system proxy like any
 * other app traffic, so with protection on they go through Shroudly's engine.
 */

const { net } = require('electron');
const crypto = require('crypto');

const BASE = 'https://shroudly.codeshare.me';
const MIN_INTERVAL_S = 30;
const MAX_INTERVAL_S = 900;
const RETRY_S = 30;

function call(method, path, body, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = net.request({ method, url: BASE + path });
    if (body) req.setHeader('content-type', 'application/json');
    const timer = setTimeout(() => { req.abort(); reject(new Error('timeout')); }, timeoutMs);
    let text = '';
    req.on('response', (res) => {
      const cut = () => { clearTimeout(timer); reject(new Error('the answer was cut')); };
      res.on('error', cut);
      res.on('aborted', cut);
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        clearTimeout(timer);
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const post = (path, body, timeoutMs) => call('POST', path, body, timeoutMs);

/* The server's { cc, city, lat, lon } for this country, or null. */
function placeIn(p, cc) {
  if (!p || p.cc !== cc || typeof p.city !== 'string' || !p.city || p.city.length > 60) return null;
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null;
  return { cc, city: p.city, lat: p.lat, lon: p.lon };
}

class Presence {
  /* may: whether anything may be sent at this moment (counted, with
   * protection on). Asked right before each request as well: an engine that
   * dies takes the protected way with it. */
  constructor({ onCount, where, onPlace, may } = {}) {
    this.may = may || (() => true);
    this.onPlace = onPlace || (() => {});
    this.where = where || (() => null);
    this.id = crypto.randomUUID();
    this.online = null;
    this.onCount = onCount || (() => {});
    this.timer = null;
    this.stopped = true;    // nothing is sent until something asks for it
    this.run = 0;           // which counting this is: an older one's answers are dropped
    this.left = false;      // told the server: the next counting needs a new id
  }

  start() { this.restart(); }

  async _ping() {
    if (this.stopped) return;
    if (!this.may()) { this.halt(); return; }
    const { id, run } = this;
    let next = RETRY_S;
    try {
      const cc = this.where();
      const r = await post('/v1/ping', /^[A-Z]{2}$/.test(cc || '') ? { id, cc } : { id });
      if (this.run !== run) return;
      if (Number.isFinite(r.online)) { this.online = r.online; this.onCount(this.online); }
      if (cc && !this.stopped) { const at = placeIn(r.place, cc); if (at) this.onPlace(at); }
      next = Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, Number(r.interval) || 60));
    } catch { /* offline or blocked: keep the last count, try again soon */ }
    if (!this.stopped && this.run === run) this.timer = setTimeout(() => this._ping(), next * 1000);
  }

  /* Read the current count without pinging (the Stats tab polls this while
   * it is on screen, so the number moves as others come and go). */
  async refresh() {
    if (this.stopped || !this.may()) return this.online;
    try {
      const r = await call('GET', '/v1/online', null, 8000);
      if (Number.isFinite(r.online)) { this.online = r.online; this.onCount(this.online); }
    } catch {}
    return this.online;
  }

  /* How many are open in each country and city, now, or null. Only while
   * counted: otherwise nothing at all goes to the server. */
  async crowd() {
    if (this.stopped || !this.may()) return null;
    try {
      const r = await call('GET', '/v1/map', null, 8000);
      if (!r || typeof r.countries !== 'object' || !r.countries) return null;
      if (Number.isFinite(r.online)) { this.online = r.online; this.onCount(this.online); }
      const countries = {};
      for (const [cc, n] of Object.entries(r.countries)) if (/^[A-Z]{2}$/.test(cc) && Number.isInteger(n) && n > 0) countries[cc] = n;
      const cities = (Array.isArray(r.cities) ? r.cities : []).filter((c) => c && /^[A-Z]{2}$/.test(c.cc) && typeof c.city === 'string' && c.city.length <= 60 &&
        Number.isFinite(c.lat) && Number.isFinite(c.lon) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && Number.isInteger(c.n) && c.n > 0)
        .slice(0, 2000).map((c) => ({ cc: c.cc, city: c.city, lat: c.lat, lon: c.lon, n: c.n }));
      return { online: Number.isFinite(r.online) ? r.online : null, countries, cities };
    } catch { return null; }
  }

  /* Begin counting again. After a leave() with a fresh id: the previous one
   * was discarded and nothing links the two. After a halt() with the same
   * one: the server still counts it, and a second would count this copy
   * twice. */
  restart() {
    if (!this.stopped) return;
    this.stopped = false;
    this.run++;
    if (this.left) { this.id = crypto.randomUUID(); this.left = false; }
    this._ping();
  }

  /* Stop at once and send nothing: protection ended by itself, so there is
   * no protected way left to say so. The server drops us when no ping comes. */
  halt() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /* Drop out of the count right away instead of waiting for the server to
   * expire us. Best effort, and given up (not sent later) after waitMs: what
   * comes next may be the end of the protected way. */
  leave(waitMs = 1500) {
    const send = !this.stopped;
    this.halt();
    this.left = true;
    return send ? post('/v1/leave', { id: this.id }, waitMs).catch(() => {}) : Promise.resolve();
  }
}

Presence.placeIn = placeIn;
module.exports = Presence;
