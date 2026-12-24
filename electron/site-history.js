'use strict';

/* What Shroudly opened, day by day, for the Statistics screen: the traffic of
 * sites it carried past a block (a technique, Tor or the user's own server;
 * not what went straight out), how many sites it opened, how many of those
 * on the first try, and each site's bytes with the technique that worked;
 * and, as one number a day with no names, all the traffic that went through
 * it, so the screen moves on a network that blocks little.
 * Kept in the settings store for 30 days, nothing ever sent anywhere.
 *
 * Bytes come from the engine's Connections counters (connsList), which run
 * from zero at each engine start: what is added is the growth since the
 * last look, so a restart never counts anything twice. */

const KEY = 'siteHistory';
const DAYS = 30;
const HOSTS_PER_DAY = 300;

function dayKey(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class SiteHistory {
  constructor(store, now = () => Date.now()) {
    this.store = store;
    this.now = now;
    this.seen = new Map(); // host -> bytes counted so far in this engine run
    let all = null;
    try { all = store.get(KEY); } catch {}
    this.days = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    this.dirty = false;
  }

  _day() {
    const k = dayKey(this.now());
    if (!this.days[k]) {
      this.days[k] = { a: 0, b: 0, o: 0, f: 0, s: {} };
      // Older than the longest view: dropped, by date (a computer off for
      // weeks leaves few days, all of them old).
      const oldest = dayKey(this.now() - DAYS * 86400000);
      for (const d of Object.keys(this.days)) if (d < oldest) delete this.days[d];
    }
    return this.days[k];
  }

  _site(day, host) {
    let s = day.s[host];
    if (!s) {
      if (Object.keys(day.s).length >= HOSTS_PER_DAY) return null;
      s = day.s[host] = { b: 0, t: '' };
    }
    return s;
  }

  /* The engine said a blocked site opened: with which technique, after how
   * many tries. Counted once per site and day. */
  opened(host, strategy, attempts) {
    if (!host) return;
    const day = this._day();
    const fresh = !day.s[host] || !day.s[host].n;
    const s = this._site(day, host);
    if (!s) return;
    if (strategy) s.t = String(strategy).slice(0, 40);
    if (fresh) {
      s.n = 1;
      day.o += 1;
      if (Number(attempts) === 1) day.f += 1;
    }
    this.dirty = true;
  }

  /* The engine started again: its counters start from zero. */
  restarted() { this.seen.clear(); }

  /* Rows from connsList: the growth of each site's bytes; all of it into the
   * day's total, a carried site's also under its name. */
  sample(rows) {
    if (!Array.isArray(rows)) return;
    const day = this._day();
    for (const r of rows) {
      if (!r || !r.host || r.blocked) continue;
      const total = (Number(r.up) || 0) + (Number(r.down) || 0);
      const before = this.seen.get(r.host);
      this.seen.set(r.host, total);
      const grew = before === undefined ? total : total - before;
      if (!(grew > 0)) continue;
      day.a = (day.a || 0) + grew;
      this.dirty = true;
      if (!r.route || r.route === 'direct') continue;
      const s = this._site(day, r.host);
      day.b += grew;
      if (s) s.b += grew;
      this.dirty = true;
    }
    // Only the names no longer in the engine's list are dropped: one still
    // there would have all its bytes of this run counted a second time.
    if (this.seen.size > 2000) {
      const now = new Set(rows.map((r) => r && r.host));
      for (const h of this.seen.keys()) if (!now.has(h)) this.seen.delete(h);
    }
  }

  save() {
    if (!this.dirty) return;
    this.dirty = false;
    try { this.store.set(KEY, this.days); } catch {}
  }

  /* The screen's numbers for the last `span` days (1, 7 or 30): totals, one
   * bar a day (oldest first), and the top sites. */
  summary(span) {
    const n = [1, 7, 30].includes(Number(span)) ? Number(span) : 7;
    const bars = [];
    const sites = new Map();
    let bytes = 0; let traffic = 0; let opened = 0; let first = 0;
    const today = this.now();
    for (let i = n - 1; i >= 0; i--) {
      const at = today - i * 86400000;
      const k = dayKey(at);
      const d = this.days[k];
      // A day from before the total was kept: its carried bytes.
      const all = d ? Math.max(d.a || 0, d.b || 0) : 0;
      bars.push({ day: k, at: new Date(k + 'T12:00:00').getTime(), bytes: all });
      if (!d) continue;
      bytes += d.b; traffic += all; opened += d.o; first += d.f;
      for (const [host, s] of Object.entries(d.s || {})) {
        const was = sites.get(host) || { host, bytes: 0, technique: '' };
        was.bytes += s.b || 0;
        if (s.t) was.technique = s.t;
        sites.set(host, was);
      }
    }
    const top = [...sites.values()].filter((s) => s.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, 5);
    return {
      span: n,
      bytes,
      traffic,
      sites: [...sites.values()].filter((s) => s.bytes > 0 || s.technique).length,
      firstTry: opened ? Math.round((first / opened) * 100) : null,
      bars,
      top,
    };
  }
}

module.exports = { SiteHistory, dayKey };
