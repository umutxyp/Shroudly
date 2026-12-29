'use strict';
/*
 * Quick updates (computers): the app's own code, window and texts renewed
 * without a new version, in minutes and in a few megabytes. The same package
 * for every system and processor: only what is written in JavaScript, HTML,
 * CSS and JSON. The engine, the shell, Tor and the runtime come with a real
 * version, as before. Never on a phone: the stores do not allow an app to
 * fetch code past them, and nothing here is in those apps.
 *
 * Who can send one: only whoever holds the owner's key (the remote settings'
 * key, remote-config.js; it never leaves the owner's computer). The remote
 * settings name its number and SHA-256 (quickUpdate); the package carries a
 * manifest with the SHA-256 of every file, signed, for one version of
 * Shroudly only. GitHub and its mirror only carry it.
 *
 * Kept in the data folder: quick/<version>-<number>/app.asar.unpacked/…, laid
 * out as the installed app (its own electron/, out/, locales/). At every
 * start (host.js, from the installed app's own copy of this file) the
 * signature and every file are checked again before any of it runs; whatever
 * does not check is thrown away and the installed app starts.
 *
 * One that does not work takes itself back: two starts that did not last
 * LASTS_MS, a start that throws, or a window that never comes up, and that
 * number is not used again on this computer; the installed app starts. The
 * remote settings take one back too (number 0). A new version of Shroudly
 * leaves all of them behind.
 *
 * Nothing is fetched with "Install updates automatically" off. It is put in
 * use at the next start, or by a restart while nobody is at the computer
 * (updater.js restartPlan), never in the middle of anything.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DIR = 'quick';
const APP = 'app.asar.unpacked';   // the installed app's name: its code finds the engine by it (core-path.js)
const STATE = 'state.json';
const PURPOSE = 'shroudly quick update 1\n';   // signed with the manifest: no other file signed with this key passes for one
const LASTS_MS = 60 * 1000;
const MAX_TRIES = 2;
const MAX_PACK = 24 * 1024 * 1024;
const MAX_FILES = 3000;
const SOURCES = [
  'https://raw.githubusercontent.com/umutxyp/Shroudly/quick-update/',
  'https://cdn.jsdelivr.net/gh/umutxyp/Shroudly@quick-update/',
];
// What a package may hold: nothing the system runs, nothing outside these.
const PLACE = /^(?:package\.json|(?:electron|out|locales)\/(?:[A-Za-z0-9_@()[\]~+-][A-Za-z0-9_.@()[\]~+-]*\/)*[A-Za-z0-9_@()[\]~+-][A-Za-z0-9_.@()[\]~+-]*\.(?:js|mjs|json|html|css|txt|svg|png|jpg|webp|ico|gif|woff2?|ttf|webmanifest|map|xml))$/;
const NOT = /^electron\/tools\//;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const allowed = (p) => typeof p === 'string' && p.length < 240 && PLACE.test(p) && !NOT.test(p) && !p.includes('..');

function publicKey() { return require('./remote-config').PUBLIC_KEY; }

function signed(manifest, sig, key = publicKey()) {
  return require('./remote-config').verify(Buffer.from(PURPOSE + manifest), sig, key);
}

/* A signed manifest, understood, for this version (and number), or null. */
function readManifest(text, sig, { app, n = null, key } = {}) {
  if (typeof text !== 'string' || typeof sig !== 'string' || !signed(text, sig, key)) return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!isObj(m) || m.v !== 1 || m.app !== app || !Number.isInteger(m.n) || m.n < 1 || (n !== null && m.n !== n) || !isObj(m.files)) return null;
  const files = Object.entries(m.files);
  if (!files.length || files.length > MAX_FILES || !files.every(([p, h]) => allowed(p) && /^[0-9a-f]{64}$/.test(h))) return null;
  return ['electron/main.js', 'electron/host.js', 'out/index.html', 'package.json'].every((f) => Object.prototype.hasOwnProperty.call(m.files, f)) ? m : null;
}

/* The remote settings' word on it: { n, sha256 }, { n: 0 } (back to the
 * installed app), or null (nothing said: what is in use stays). */
function wanted(eff) {
  const q = isObj(eff) ? eff.quickUpdate : null;
  if (!isObj(q) || !Number.isInteger(q.n) || q.n < 0 || q.n > 9999) return null;
  if (q.n === 0) return { n: 0 };
  return /^[0-9a-f]{64}$/.test(String(q.sha256)) ? { n: q.n, sha256: q.sha256 } : null;
}

const home = (data) => path.join(data, DIR);
const folder = (data, app, n) => path.join(home(data), `${app}-${n}`);

function readState(data, app) {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(path.join(home(data), STATE), 'utf8')); } catch {}
  if (!isObj(s) || s.app !== app) return { app, n: 0, tries: 0, bad: [] };
  return { app, n: Number.isInteger(s.n) && s.n > 0 ? s.n : 0, tries: Number.isInteger(s.tries) ? s.tries : 0, bad: Array.isArray(s.bad) ? s.bad.filter(Number.isInteger).slice(-50) : [], why: typeof s.why === 'string' ? s.why.slice(0, 300) : undefined };
}
function writeState(data, s) {
  try {
    fs.mkdirSync(home(data), { recursive: true });
    const f = path.join(home(data), STATE);
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(`${f}.tmp`, f);
    return true;
  } catch { return false; }
}

/* Every folder but the one in use (and the one waiting): gone. */
function tidy(data, keep = []) {
  let names = [];
  try { names = fs.readdirSync(home(data)); } catch { return; }
  for (const n of names) if (n !== STATE && !keep.includes(n)) { try { fs.rmSync(path.join(home(data), n), { recursive: true, force: true }); } catch {} }
}

/* Whether the folder holds exactly what its signed manifest says. */
function intact(dir, app, n, key) {
  try {
    const m = readManifest(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), fs.readFileSync(path.join(dir, 'manifest.sig'), 'utf8'), { app, n, key });
    if (!m) return false;
    const root = path.join(dir, APP);
    let count = 0;
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else if (!e.isFile() || !Object.prototype.hasOwnProperty.call(m.files, r) || sha256(fs.readFileSync(path.join(d, e.name))) !== m.files[r]) throw new Error(r);
        else count++;
      }
    };
    walk(root, '');
    return count === Object.keys(m.files).length;
  } catch { return false; }
}

/* At the start (host.js): the folder the app runs from, or null for the
 * installed one. Counts the start: one that does not last is counted. */
function choose({ data, app, key } = {}) {
  const had = fs.existsSync(home(data));
  if (!had) return null;
  const s = readState(data, app);
  if (!s.n) { tidy(data); return null; }
  if (s.bad.includes(s.n)) { s.n = 0; writeState(data, s); tidy(data); return null; }
  if (s.tries >= MAX_TRIES) { fail(data, app, 'it ended soon after its start, twice'); return null; }
  const dir = folder(data, app, s.n);
  if (!intact(dir, app, s.n, key)) { const n = s.n; s.n = 0; s.why = `number ${n} was not whole any more`; writeState(data, s); tidy(data); return null; }
  s.tries++;
  // A folder that cannot be written to cannot take a bad one back either.
  if (!writeState(data, s)) return null;
  tidy(data, [path.basename(dir)]);
  return { root: path.join(dir, APP), n: s.n };
}

/* This start went well (it lasted, or ended by the user's own quit). */
function lasted(data, app) { const s = readState(data, app); if (s.tries) { s.tries = 0; writeState(data, s); } }

/* The one in use does not work here: never again on this computer. */
function fail(data, app, why) {
  const s = readState(data, app);
  if (!s.n) return;
  s.bad.push(s.n); s.why = `number ${s.n} was taken back: ${why}`; s.n = 0; s.tries = 0;
  writeState(data, s);
}

/* The package's text unpacked and checked: { m, manifest, sig, files } or an
 * Error saying what is wrong with it. */
function open(text, { app, n, sha, key }) {
  if (typeof text !== 'string' || text.length > MAX_PACK * 2) throw new Error('too large');
  const packed = Buffer.from(text.trim(), 'base64');
  if (sha256(packed) !== sha) throw new Error('not the file the remote settings name');
  const j = JSON.parse(zlib.gunzipSync(packed, { maxOutputLength: MAX_PACK * 4 }).toString('utf8'));
  const m = isObj(j) ? readManifest(j.manifest, j.sig, { app, n, key }) : null;
  if (!m || !isObj(j.files)) throw new Error('its signature or its manifest does not check');
  const names = Object.keys(m.files);
  if (Object.keys(j.files).length !== names.length) throw new Error('not the files of its manifest');
  const files = new Map();
  for (const p of names) {
    const b = Buffer.from(String(j.files[p] ?? ''), 'base64');
    if (sha256(b) !== m.files[p]) throw new Error(`${p} is not the one signed`);
    files.set(p, b);
  }
  return { m, manifest: j.manifest, sig: j.sig, files };
}

/* Put in place for the next start: into a new folder, then its name, then
 * the state; a start in the middle of it sees the old one or the new. */
function put(data, app, pack) {
  const dir = folder(data, app, pack.m.n);
  const tmp = `${dir}.new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [p, b] of pack.files) {
    const f = path.join(tmp, APP, ...p.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, b);
  }
  fs.writeFileSync(path.join(tmp, 'manifest.json'), pack.manifest);
  fs.writeFileSync(path.join(tmp, 'manifest.sig'), pack.sig);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  const s = readState(data, app);
  if (!writeState(data, { ...s, n: pack.m.n, tries: 0, why: undefined })) throw new Error('the data folder cannot be written to');
}

/*
 * The running app's side (main.js).
 *   opts.data, opts.app      the data folder, this version
 *   opts.current             the number in use (0: the installed app)
 *   opts.get                 async (url, { timeout, max }) => text
 *   opts.auto                () => "Install updates automatically"
 *   opts.want                () => wanted(remote settings)
 *   opts.mayRestart          async () => boolean: nobody at the computer, no game or call
 *   opts.restart             () => {}
 */
class QuickUpdate {
  constructor({ data, app, current = 0, get, auto = () => true, want, mayRestart = async () => false, restart = () => {}, log = () => {}, key, lastsMs = LASTS_MS, lookMs = 60 * 1000 }) {
    Object.assign(this, { data, app, current, get, auto, want, mayRestart, restart, log, key, lastsMs, lookMs });
    this.next = null;      // the number the next start uses, once it is not the one in use
    this._busy = null;
    this._timers = [];
    this._tried = new Map();
  }

  start() {
    const s = readState(this.data, this.app);
    if (this.current) {
      this.log('info', `Quick update ${this.current} for Shroudly ${this.app} in use`);
      const t = setTimeout(() => lasted(this.data, this.app), this.lastsMs);
      if (t.unref) t.unref();
      this._timers.push(t);
    } else if (s.why) { this.log('warning', `Quick update: ${s.why}; Shroudly runs as it was installed`); writeState(this.data, { ...s, why: undefined }); }
  }

  /* The user quits: this start did not crash. */
  quitting() { this._timers.forEach(clearTimeout); this._timers = []; clearTimeout(this._wait); if (this.current) lasted(this.data, this.app); }

  /* The window did not come up with it. */
  failed(why) {
    if (!this.current) return;
    fail(this.data, this.app, why);
    this.log('error', `Quick update ${this.current}: ${why}; Shroudly starts again as it was installed`);
    this.restart();
  }

  /* The remote settings looked at again: fetched when they name another. */
  look() {
    if (this._busy) return this._busy;
    this._busy = this._look().catch((e) => { this.log('warning', `Quick update: ${e.message}`); return false; }).finally(() => { this._busy = null; });
    return this._busy;
  }

  async _look() {
    const w = this.want();
    if (!w) return false;
    const s = readState(this.data, this.app);
    const waiting = this.next === null ? this.current : this.next;
    if (w.n === waiting) return false;
    if (w.n === 0) {
      writeState(this.data, { ...s, n: 0, tries: 0 });
      this._soon(0);
      return true;
    }
    if (!this.auto() || s.bad.includes(w.n)) return false;
    // One that could not be had is asked for again after an hour.
    if (Date.now() - (this._tried.get(w.n) || -Infinity) < 60 * 60 * 1000) return false;
    this._tried.set(w.n, Date.now());
    let why = 'no answer';
    for (const base of SOURCES) {
      try {
        const text = await this.get(`${base}${this.app}-${w.n}.pack`, { timeout: 180000, max: MAX_PACK * 2 });
        put(this.data, this.app, open(text, { app: this.app, n: w.n, sha: w.sha256, key: this.key }));
        this.log('info', `Quick update ${w.n} is here; used from the next start, or from a restart while nobody is at the computer`);
        this._soon(w.n);
        return true;
      } catch (e) { why = e.message; }
    }
    throw new Error(`number ${w.n} could not be had (${why})`);
  }

  /* A restart for it, once nobody is at the computer. */
  _soon(n) {
    this.next = n;
    clearTimeout(this._wait);
    if (n === this.current) return;
    const tick = async () => {
      let ok = false;
      try { ok = this.auto() && await this.mayRestart(); } catch {}
      if (this.next === this.current) return;
      if (ok) { this.log('info', n ? `Restarting for quick update ${n}` : 'Restarting as installed: the quick update was taken back'); this.restart(); return; }
      this._wait = setTimeout(tick, this.lookMs);
      if (this._wait.unref) this._wait.unref();
    };
    this._wait = setTimeout(tick, Math.min(this.lookMs, 5000));
    if (this._wait.unref) this._wait.unref();
  }
}

module.exports = { QuickUpdate, choose, lasted, fail, open, put, wanted, readManifest, readState, intact, allowed, folder, sha256, PURPOSE, APP, DIR, SOURCES, MAX_TRIES };
