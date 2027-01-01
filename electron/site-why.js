'use strict';

/*
 * Why a site does not open: blocked in this country (since when, if known),
 * down for everybody by its own word, or the country's internet being cut.
 *
 * scripts/watch gathers it for every country and publishes one file, now.json,
 * on the repository's site-list branch. The whole file is taken and looked up
 * here: which site was tried, and in which country, is asked of nobody. The
 * country is the one of the system's time zone (the file says which zones are
 * whose).
 *
 * Only while protection is on, and through the engine (site-list.js says
 * why): a few minutes after the start, every six hours, and when a site stays
 * shut and the file is older than half an hour. Kept in memory only.
 */

const Fronting = require('./fronting');
const { fetchThrough } = require('./site-list');

const URL_NOW = 'https://raw.githubusercontent.com/umutxyp/Shroudly/site-list/now.json';
const MIN = 60 * 1000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const EVERY_MS = 6 * HOUR;     // the country's internet: looked at this often
const STALE_MS = 30 * MIN;     // a site stays shut: a newer file first
const RETRY_MS = 10 * MIN;     // no answer: not asked again sooner
const LIVE_MS = 4 * HOUR;      // "down" and "cut off" hold this long, blocks 20 days
const BLOCK_MS = 20 * DAY;

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const clean = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '').replace(/^www\./, '');
const systemZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

/* The file as used: { at, net, down, since, blocked, zones } with only what has the
 * right form, or null. */
function parse(text) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!isObj(o) || o.v !== 1 || !isObj(o.blocked) || !isObj(o.zones)) return null;
  const at = Date.parse(o.generated);
  if (!Number.isFinite(at)) return null;
  const cc = (x, ok) => Object.fromEntries(Object.entries(isObj(x) ? x : {}).filter(([k, v]) => /^[a-z]{2}$/.test(k) && ok(v)));
  return {
    at,
    zones: cc(o.zones, (v) => typeof v === 'string'),
    blocked: cc(o.blocked, (v) => typeof v === 'string' && v.length < 400000),
    since: cc(o.since, isObj),
    net: cc(o.net, (v) => isObj(v) && (v.level === 'cut' || v.level === 'disrupted') && Number.isFinite(Date.parse(v.since))),
    down: (Array.isArray(o.down) ? o.down : []).slice(0, 50).filter((d) => isObj(d) && typeof d.name === 'string' && d.name.length <= 40 && Array.isArray(d.domains)),
  };
}

function countryOf(f, tz) {
  if (!f || !tz) return null;
  for (const [cc, z] of Object.entries(f.zones)) if (z.split(' ').includes(tz)) return cc;
  return null;
}

/* host and the names above it, down to the last two labels. */
function names(host) {
  const l = clean(host).split('.');
  if (l.length < 2 || l.some((x) => !/^[a-z0-9_-]{1,63}$/.test(x))) return [];
  return l.slice(0, -1).map((_, i) => l.slice(i).join('.'));
}

/* { kind: 'down', name } or { kind: 'blocked', since } (since: a day, or
 * null), or null: nothing known. */
function why(f, host, tz, now = Date.now()) {
  const n = names(host);
  if (!f || !n.length) return null;
  const age = now - f.at;
  if (age < LIVE_MS) {
    const d = f.down.find((x) => x.domains.some((y) => n.includes(y)));
    if (d) return { kind: 'down', name: d.name };
  }
  const cc = countryOf(f, tz);
  if (!cc || age > BLOCK_MS || !f.blocked[cc]) return null;
  const list = ` ${f.blocked[cc]} `;
  const hit = n.find((x) => list.includes(` ${x} `));
  if (!hit) return null;
  const s = f.since[cc] && f.since[cc][hit];
  return { kind: 'blocked', since: typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null };
}

/* { id, level } of this country's internet while it is cut or held back, or
 * null. id: the same for as long as it is the same trouble. */
function net(f, tz, now = Date.now()) {
  const cc = countryOf(f, tz);
  const e = cc && now - f.at < LIVE_MS ? f.net[cc] : null;
  return e ? { id: `net-${cc}-${e.since.slice(0, 10)}`, level: e.level } : null;
}

class SiteWhy {
  constructor({ getSocksPort, url = URL_NOW, ca, tz = systemZone, now = () => Date.now(), onNet = () => {} } = {}) {
    Object.assign(this, { getSocksPort, url, ca, tz, now, onNet });
    this.file = null; this.at = 0; this.tried = 0; this.busy = null;
  }

  /* Fetch it again; resolves when done, whatever came of it. */
  refresh() {
    if (this.busy) return this.busy;
    const port = this.getSocksPort();
    if (!port || this.now() - this.tried < RETRY_MS) return Promise.resolve();
    this.tried = this.now();
    const get = (front) => fetchThrough(port, this.url, { ca: this.ca, timeoutMs: 15000, ...(front ? { front } : {}) });
    this.busy = get().catch(async () => { const f = await Fronting.viaFronts(new URL(this.url).hostname, get).catch(() => null); return f && f.value; })
      .then((r) => { const f = r && r.status === 200 ? parse(r.body) : null; if (f) { this.file = f; this.at = this.now(); this.onNet(this.net()); } })
      .catch(() => {}).then(() => { this.busy = null; });
    return this.busy;
  }
  due() { return this.now() - this.at >= EVERY_MS; }

  /* What is known now, without asking anyone. */
  of(host) { return why(this.file, host, this.tz(), this.now()); }
  net() { return net(this.file, this.tz(), this.now()); }

  /* The same after a newer file, for a site that stays shut: waits for it
   * `ms` at most. */
  async ask(host, ms = 5000) {
    if (this.now() - this.at >= STALE_MS) {
      let timer = null;
      await Promise.race([this.refresh(), new Promise((r) => { timer = setTimeout(r, ms); })]);
      clearTimeout(timer);
    }
    return this.of(host);
  }
}

module.exports = { SiteWhy, parse, why, net, names, countryOf, URL_NOW };
