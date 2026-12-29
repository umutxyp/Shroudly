'use strict';
/*
 * The bridge store: many Tor bridges kept on disk, fetched again every 24
 * hours while the last way out (Tor) is on, and whenever the user presses
 * Update (Settings). Tor's bundle ships a handful of bridges, the first a
 * censor blocks; these are hundreds, renewed every day:
 *
 *   shroudly.codeshare.me/v1/bridges/store   the Tor Project's built-in ones,
 *        this country's (Moat), and those three public collectors gather
 *        and find reachable (one checks from inside Russia; of its files only
 *        the Tor bridges are taken); renewed there hourly
 *   and, when that server cannot be reached, the same sources directly.
 *
 * Every line is checked for its form before it is kept (line()); a bridge
 * cannot read Tor's traffic, Tor checks every relay after it by its key.
 * Each Tor start takes a few of each kind at random (pick()), those the scan
 * found answering on this network first (bridge-scan.js), so one blocked
 * bridge does not hold everyone, and Tor is not handed hundreds to try.
 */
const fs = require('fs');
const path = require('path');

const KINDS = ['webtunnel', 'obfs4', 'vanilla', 'snowflake', 'meek'];
const DAY_MS = 24 * 60 * 60 * 1000;
const SERVER = 'https://shroudly.codeshare.me/v1/bridges/store';
const MOAT_BUILTIN = 'https://bridges.torproject.org/moat/circumvention/builtin';
// {kind}: obfs4, {KIND}: OBFS4.
const COLLECTORS = [
  'https://raw.githubusercontent.com/scriptzteam/Tor-Bridges-Collector-v2/HEAD/bridges/{kind}_tested.txt',
  'https://raw.githubusercontent.com/center2055/OnionHop-Bridges-Collector/HEAD/bridge/{kind}_tested.txt',
  'https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/HEAD/TOR-BRIDGES/TOR_BRIDGES_{KIND}.txt',
];
const MAX = { webtunnel: 300, obfs4: 400, vanilla: 300, snowflake: 8, meek: 4 };
// How many of each kind one Tor start is given.
const PICK = { webtunnel: 8, obfs4: 10, vanilla: 6, snowflake: 2, meek: 1 };

const ADDR = '(\\d{1,3}(\\.\\d{1,3}){3}|\\[[0-9a-fA-F:]+\\]):\\d{1,5}';
const VANILLA = new RegExp(`^${ADDR} [0-9A-Fa-f]{40}$`);
const OF_KIND = Object.fromEntries(KINDS.filter((k) => k !== 'vanilla')
  .map((k) => [k, new RegExp(`^${k === 'meek' ? 'meek_lite' : k} ${ADDR}( |$)`)]));

/* A bridge line of a kind, cleaned, or null: one printable line, the
 * transport's name first (meek's say meek_lite), then an address and port;
 * a vanilla bridge is the address, the port and its 40-hex key. Pure. */
function line(kind, l) {
  if (typeof l !== 'string' || /[\r\n]/.test(l.trim())) return null;
  const s = l.trim().replace(/\s+/g, ' ').replace(/^bridge /i, '');
  if (!s || s.length > 1500 || !/^[\x21-\x7e ]+$/.test(s)) return null;
  if (kind === 'vanilla') return VANILLA.test(s) ? s : null;
  return OF_KIND[kind] && OF_KIND[kind].test(s) ? s : null;
}

/* { kind: [lines] } with only good lines, no repeats, at most MAX. Pure. */
function clean(bridges) {
  const out = {};
  if (!bridges || typeof bridges !== 'object') return out;
  for (const k of KINDS) {
    const got = Array.isArray(bridges[k]) ? bridges[k].map((l) => line(k, l)).filter(Boolean) : [];
    const u = [...new Set(got)].slice(0, MAX[k]);
    if (u.length) out[k] = u;
  }
  return out;
}

function counts(bridges) {
  return Object.fromEntries(KINDS.map((k) => [k, (bridges && bridges[k] ? bridges[k].length : 0)]));
}

/* A few of each kind at random (PICK), for one Tor start. known(kind, line):
 * true, it answers on this network; false, it does not; undefined, not
 * known. Those that answer first, two not known among them (a scan is a
 * day's), those that do not only when nothing else is left. */
function pick(bridges, rand = Math.random, known = () => undefined) {
  const out = {};
  for (const k of KINDS) {
    const all = (bridges && bridges[k]) || [];
    if (!all.length) continue;
    const a = all.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    const of = (w) => a.filter((l) => known(k, l) === w);
    const good = of(true); const open = of(undefined);
    const spare = good.length ? Math.min(2, open.length) : 0;
    const first = Math.max(0, PICK[k] - spare);
    out[k] = [...good.slice(0, first), ...open.slice(0, spare), ...good.slice(first), ...open.slice(spare), ...of(false)].slice(0, PICK[k]);
  }
  return out;
}

/* The store's bridges first, then those Tor would have had (the bundle's,
 * the country's, the remote settings'), by kind, without repeats. */
function withStore(picked, bridges) {
  const out = { ...(bridges || {}) };
  for (const k of KINDS) {
    const mine = (picked && picked[k]) || [];
    if (!mine.length) continue;
    out[k] = [...new Set([...mine, ...(out[k] || [])])];
  }
  return out;
}

class BridgeStore {
  /*
   * opts.dir     where bridge-store.json is kept
   * opts.get     async (url, { method, body, timeout }) => text
   * opts.wanted  () => whether the last way out is on (auto updates only then)
   * opts.log     (level, message)
   * opts.onChange  () after new bridges were kept
   * opts.known   (kind, line) => whether it answers here (bridge-scan.js)
   * opts.sources () => the collectors the remote settings name, or null
   */
  constructor({ dir, get, wanted = () => true, log = () => {}, onChange = () => {}, now = () => Date.now(), known = undefined, sources = () => null } = {}) {
    this.file = path.join(dir, 'bridge-store.json');
    this.get = get;
    this.wanted = wanted;
    this.log = log;
    this.onChange = onChange;
    this.now = now;
    this.known = known;
    this.sources = sources;
    this.at = 0;
    this.bridges = {};
    this.error = null;
    this._busy = null;
    this._timer = null;
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.bridges = clean(j.bridges);
      this.at = Number(j.at) > 0 ? Number(j.at) : 0;
    } catch { this.bridges = {}; this.at = 0; }
  }

  _save() {
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ at: this.at, bridges: this.bridges }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  info() {
    return { at: this.at || null, counts: counts(this.bridges), updating: !!this._busy, error: this.error, everyMs: DAY_MS };
  }

  due() { return !this.at || this.now() - this.at >= DAY_MS; }

  sample() { return pick(this.bridges, Math.random, this.known); }

  async _fromServer() {
    const j = JSON.parse(await this.get(SERVER, { timeout: 25000 }));
    return clean(j && j.bridges);
  }

  async _direct() {
    const lists = {};
    const add = (k, ls) => { lists[k] = [...(lists[k] || []), ...(ls || [])]; };
    await Promise.allSettled([
      this.get(MOAT_BUILTIN, { method: 'POST', body: '{}', timeout: 20000 }).then((t) => {
        const j = JSON.parse(t);
        add('obfs4', j.obfs4); add('snowflake', j.snowflake); add('meek', [...(j.meek || []), ...(j['meek-azure'] || [])]);
      }),
      ...(this.sources() || COLLECTORS).flatMap((c) => ['webtunnel', 'obfs4', 'vanilla'].map((k) => this.get(c.replace('{kind}', k).replace('{KIND}', k.toUpperCase()), { timeout: 20000 })
        .then((t) => add(k, String(t).split(/\r?\n/))))),
    ]);
    return clean(lists);
  }

  /* Fetch the bridges again. manual: the user pressed Update. Resolves
   * with info(); one fetch at a time. */
  update({ manual = false } = {}) {
    if (this._busy) return this._busy;
    this._busy = (async () => {
      let got = {};
      let from = 'Shroudly\'s server';
      try { got = await this._fromServer(); } catch { got = {}; }
      if (!Object.keys(got).length) {
        from = 'the Tor Project and the bridge collectors';
        try { got = await this._direct(); } catch { got = {}; }
      }
      if (Object.keys(got).length) {
        this.bridges = got;
        this.at = this.now();
        this.error = null;
        this._save();
        try { this.onChange(); } catch {}
        const c = counts(got);
        this.log('info', `Tor bridge store ${manual ? 'updated' : 'renewed'} from ${from}: ${KINDS.filter((k) => c[k]).map((k) => `${c[k]} ${k}`).join(', ')}`);
      } else {
        this.error = 'unreachable';
        this.log('warn', 'Tor bridge store: no bridges could be fetched (Shroudly\'s server and the Tor Project both unreachable); the last ones are kept');
      }
      return this.info();
    })().finally(() => { this._busy = null; });
    return this._busy;
  }

  /* Every hour: renewed once a day has passed, while Tor is on. */
  start({ firstMs = 60 * 1000 } = {}) {
    const look = () => { if (this.wanted() && this.due()) this.update().catch(() => {}); };
    setTimeout(look, firstMs).unref?.();
    this._timer = setInterval(look, 60 * 60 * 1000);
    this._timer.unref?.();
  }

  stop() { if (this._timer) clearInterval(this._timer); this._timer = null; }
}

module.exports = { BridgeStore, line, clean, counts, pick, withStore, KINDS, PICK, MAX, DAY_MS, SERVER };
