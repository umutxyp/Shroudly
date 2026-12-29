'use strict';
/*
 * The bridge scan: which of the bridge store's bridges (bridge-store.js)
 * answer on this very network. A collector finds a bridge reachable from
 * where the collector is; a censor at home may block it all the same, and Tor
 * then spends its minutes on bridges that never answer. Asked for by a user
 * who does this by hand with another program.
 *
 *   obfs4, vanilla   a TCP connection to the bridge's address
 *   webtunnel        a TLS session with the name in its url=, the name looked
 *                    up over encrypted DNS (a censor may cut on the name)
 *   snowflake, meek  not scanned: a front everyone uses, not a server of one's own
 *
 * Nothing is sent through a bridge. Only addresses on the internet are dialled
 * (the lists are other people's), a few at a time. By itself (need()) it runs
 * only when Tor is wanted and Snowflake has not got through yet, on some of
 * the bridges until enough answered, at most once in RECHECK_MS; "Scan" in
 * Settings goes through all of them. What answered is kept a day, for the
 * network it was found on (networkChanged()), and picked first (known()).
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');

const KINDS = ['webtunnel', 'obfs4', 'vanilla'];
const KEEP_MS = 24 * 60 * 60 * 1000;
const RECHECK_MS = 60 * 60 * 1000;
// By itself: enough of a kind once this many answered, or were tried.
const WANT = { webtunnel: 12, obfs4: 15, vanilla: 8 };
const TRIES = 60;
const AUTO_AT_ONCE = 10;
const ALL_AT_ONCE = 16;
const TIMEOUT_MS = 5000;

/* Where a bridge of a kind is reached: { host, port, tls } or null (a line
 * that names no server of its own). Pure. */
function target(kind, line) {
  const l = String(line || '');
  if (kind === 'webtunnel') {
    const m = l.match(/ url=(https?):\/\/(\[[^\]]+\]|[^/:\s@]+)(?::(\d{1,5}))?(?:[/?# ]|$)/);
    if (!m) return null;
    const port = Number(m[3]) || (m[1] === 'https' ? 443 : 80);
    return port > 65535 ? null : { host: m[2].replace(/^\[|\]$/g, '').toLowerCase(), port, tls: m[1] === 'https' };
  }
  const m = l.match(kind === 'vanilla' ? /^(\S+):(\d{1,5}) / : /^obfs4 (\S+):(\d{1,5})( |$)/);
  if (!m || !KINDS.includes(kind)) return null;
  const host = m[1].replace(/^\[|\]$/g, '');
  const port = Number(m[2]);
  return net.isIP(host) && port > 0 && port < 65536 ? { host, port, tls: false } : null;
}

/* One bridge asked: the milliseconds it took to answer, or -1. */
function knock({ ip, port, name, secure, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const from = Date.now();
    let sock = null;
    const end = (ok) => { clearTimeout(timer); if (sock) { sock.removeAllListeners(); sock.on('error', () => {}); sock.destroy(); } resolve(ok ? Math.max(1, Date.now() - from) : -1); };
    const timer = setTimeout(() => end(false), timeoutMs);
    try {
      sock = secure
        ? tls.connect({ host: ip, port, servername: net.isIP(name) ? undefined : name, ALPNProtocols: ['http/1.1'] }, () => end(true))
        : net.connect({ host: ip, port }, () => end(true));
      sock.on('error', () => end(false));
      sock.on('close', () => end(false));
    } catch { end(false); }
  });
}

class BridgeScan {
  /*
   * opts.dir       where bridge-scan.json is kept
   * opts.bridges   () => { kind: [lines] }, the store's
   * opts.resolve   async (name) => [addresses] over encrypted DNS; none while
   *                protection is off: the system's own lookup then
   * opts.isPublic  (address) => boolean (tor-route.js publicAddr)
   * opts.tune      () => { off, atOnce, tries } (remote-config.js bridgeScan)
   * opts.onDone    (info) after a scan that found something
   */
  constructor({ dir, bridges, resolve = async () => [], isPublic, tune = () => ({}), log = () => {}, onDone = () => {}, now = () => Date.now(),
    knock: k = knock, lookup = null } = {}) {
    this.file = path.join(dir, 'bridge-scan.json');
    this.bridges = bridges;
    this.resolve = resolve;
    this.isPublic = isPublic;
    this.tune = tune;
    this.log = log;
    this.onDone = onDone;
    this.now = now;
    this.knock = k;
    this.lookup = lookup || (async (name) => (await require('dns').promises.lookup(name, { all: true })).map((a) => a.address));
    this.seen = new Map();   // "kind line" -> [when, ms or -1]
    this.at = 0;             // the last scan's end
    this.done = 0; this.total = 0;
    this._run = null;        // { stop }
    this._gen = 0;           // one more with each network
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.at = Number(j.at) > 0 ? Number(j.at) : 0;
      for (const [k, v] of Object.entries(j.seen || {})) if (Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1])) this.seen.set(k, [v[0], v[1]]);
    } catch { this.seen = new Map(); this.at = 0; }
  }

  _save() {
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ at: this.at, seen: Object.fromEntries(this.seen) }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  /* true: it answered here within the day; false: it did not; undefined: not known. */
  known(kind, line) {
    const v = this.seen.get(`${kind} ${line}`);
    return v && this.now() - v[0] < KEEP_MS ? v[1] >= 0 : undefined;
  }

  info() {
    const good = {}; let tried = 0;
    const b = this.bridges() || {};
    for (const k of KINDS) {
      good[k] = 0;
      for (const l of b[k] || []) { const w = this.known(k, l); if (w !== undefined) tried++; if (w) good[k]++; }
    }
    return { scanning: !!this._run, done: this.done, total: this.total, at: this.at || null, tried, good };
  }

  /* Another network: what answered on the last one says nothing here. */
  networkChanged() {
    this._gen++;
    this.stop();
    if (!this.at && !this.seen.size) return;
    this.seen.clear(); this.at = 0;
    this._save();
  }

  stop() { if (this._run) this._run.stop = true; }

  /* Tor is wanted and not through yet: a scan, unless one was just made. */
  need() {
    if (this._run || this.now() - this.at < RECHECK_MS) return null;
    return this.scan({ all: false });
  }

  async _addr(t) {
    if (net.isIP(t.host)) return this.isPublic(t.host) ? t.host : null;
    let a = [];
    try { a = await this.resolve(t.host); } catch {}
    if (!a || !a.length) { try { a = await this.lookup(t.host); } catch { a = []; } }
    a = a.filter((x) => this.isPublic(x));
    return a.find((x) => net.isIPv4(x)) || a[0] || null;
  }

  /* all: every bridge ("Scan"); otherwise some of each kind, until enough
   * answered. Resolves with info(). One scan at a time. */
  async scan({ all = true } = {}) {
    const tune = this.tune() || {};
    if (this._run || (!all && tune.off)) return this.info();
    const run = this._run = { stop: false };
    const gen = this._gen;
    const b = this.bridges() || {};
    const found = { webtunnel: 0, obfs4: 0, vanilla: 0 };
    const tries = tune.tries || TRIES;
    let jobs = [];
    for (const k of KINDS) {
      const lines = (b[k] || []).filter((l) => target(k, l));
      for (let i = lines.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [lines[i], lines[j]] = [lines[j], lines[i]]; }
      // Those that answered before first: asked again, they are soonest enough.
      if (!all) lines.sort((x, y) => (this.known(k, y) === true) - (this.known(k, x) === true));
      jobs.push((all ? lines : lines.slice(0, tries)).map((line, i) => ({ k, line, i })));
    }
    // The kinds in turn, not one after another: a scan stopped early has some of each.
    jobs = jobs.flat().sort((x, y) => x.i - y.i);
    this.done = 0; this.total = jobs.length;
    let next = 0;
    const worker = async () => {
      while (!run.stop && next < jobs.length) {
        const { k, line } = jobs[next++];
        if (all || found[k] < WANT[k]) {
          const t = target(k, line);
          const ip = await this._addr(t);
          const ms = ip ? await this.knock({ ip, port: t.port, name: t.host, secure: t.tls }) : -1;
          // Stopped or on another network meanwhile: this answer is not kept.
          if (run.stop || gen !== this._gen) return;
          this.seen.set(`${k} ${line}`, [this.now(), ms]);
          if (ms >= 0) found[k]++;
        }
        this.done++;
      }
    };
    try { await Promise.all(Array.from({ length: Math.min(jobs.length, tune.atOnce || (all ? ALL_AT_ONCE : AUTO_AT_ONCE)) }, worker)); } finally { this._run = null; }
    if (gen !== this._gen) return this.info();
    // Only what the store still has, and only a day of it.
    const here = new Set(KINDS.flatMap((k) => (b[k] || []).map((l) => `${k} ${l}`)));
    for (const [id, v] of this.seen) if (!here.has(id) || this.now() - v[0] >= KEEP_MS) this.seen.delete(id);
    if (!run.stop && jobs.length) this.at = this.now();
    this._save();
    const n = found.webtunnel + found.obfs4 + found.vanilla;
    if (jobs.length) this.log('info', `Tor bridge scan${run.stop ? ' (stopped)' : ''}: ${n} of ${this.done} bridges tried answer on this network (${KINDS.map((k) => `${found[k]} ${k}`).join(', ')})`);
    if (n) { try { this.onDone(this.info()); } catch {} }
    return this.info();
  }
}

module.exports = { BridgeScan, target, knock, KINDS, WANT, TRIES, KEEP_MS, RECHECK_MS };
