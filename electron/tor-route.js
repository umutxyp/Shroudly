'use strict';

/*
 * The last way out (Settings → Connection, "When nothing else works: the Tor
 * network"; on unless the user turns it off): Tor, reached through
 * Snowflake, for a connection that nothing else got through. The engine
 * tries every technique first; only a site that none of them opened, or
 * whose addresses do not answer at all, goes through Tor
 * (core/src/engine.c, "the last way out", --fallback-file), and its next
 * connections go straight there for a while.
 *
 *   this computer ── Snowflake: a volunteer's browser or Shroudly
 *                    (WebRTC, looks like a video call) ── Tor's bridge ── Tor
 *
 * Snowflake's volunteers include everyone who turned on "Help people in
 * censored countries" in Shroudly. No server of ours: nobody's address
 * carries anyone's traffic out, Tor's exits do. Where Snowflake does not get
 * through, the other ways Tor's own bundle carries are tried with it: meek
 * (through a CDN) and obfs4 bridges.
 *
 * Tor starts only when the engine first needs it (its "fallback ok:0"
 * line), never by itself, and stops after IDLE_MS without carrying
 * anything: an idle Tor keeps a volunteer's proxy busy for nothing. Tor and
 * lyrebird are the Tor Project's own builds (Tor Expert Bundle), checked
 * against the hashes their signed list gives (tor-files.js); on computers
 * they are fetched the first time a site needs them (tor-download.js, issue
 * #75), not shipped with the installer.
 *
 * What the user gives up there: speed (Tor is slow), and sites see a Tor
 * exit's address (some ask for a captcha). Tor's exit sees the name of the
 * site, never what is inside an https connection.
 */

const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { spawn } = require('child_process');

const SCAN_AFTER_MS = 15 * 1000;     // Snowflake not through by then: the bridges are scanned
const STALL_MS = 90 * 1000;          // no progress this long: the next stage
const IDLE_MS = 15 * 60 * 1000;      // nothing carried this long: stopped
// Protection off: Tor kept this long, so a quick Stop and Start goes on
// with the Tor that took minutes to get through (an Iranian report: a
// restart put it back at 10%). TorRoute.kt the same.
const LINGER_MS = 5 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;     // after it failed: not tried again before this
const PIN_WAIT_MS = 5000;           // webtunnel names looked up over encrypted DNS: at most this long

/* Where Tor's files are: next to the app's code when run from source, in
 * app.asar.unpacked once packaged (as core-path.js). */
function torDir(platform = process.platform, arch = process.arch) {
  const dir = `${platform}-${arch === 'arm64' ? 'arm64' : 'x64'}`;
  const rel = path.join('electron', 'tools', 'tor', dir);
  if (__dirname.includes('app.asar')) {
    const res = process.resourcesPath || path.join(__dirname, '..', '..', '..');
    return path.join(res, 'app.asar.unpacked', rel);
  }
  return path.join(__dirname, 'tools', 'tor', dir);
}

const { withStore } = require('./bridge-store');
const { privateAddress } = require('./upnp');

function files(dir, platform = process.platform) {
  const exe = platform === 'win32' ? '.exe' : '';
  return { tor: path.join(dir, `tor${exe}`), lyrebird: path.join(dir, `lyrebird${exe}`), config: path.join(dir, 'pt_config.json') };
}

/* The bridges Tor's bundle ships, by transport, from its pt_config.json;
 * only lines of the transports lyrebird carries here. */
function bridgesOf(configText) {
  let c = null;
  try { c = JSON.parse(configText); } catch { return {}; }
  const out = {};
  for (const kind of ['snowflake', 'meek', 'obfs4', 'webtunnel']) {
    const lines = c && c.bridges && Array.isArray(c.bridges[kind]) ? c.bridges[kind] : [];
    const ok = lines.filter((l) => typeof l === 'string' && /^[a-z_0-9]+ [^\r\n]+$/.test(l) && l.length < 2000);
    if (ok.length) out[kind] = ok;
  }
  return out;
}

/* The torrc for a stage: 'snowflake' alone first, then 'all' (Snowflake,
 * meek and obfs4 together: Tor uses whichever gets through). */
/* A Snowflake bridge line with one volunteer kept ready beside the one in
 * use (max=2, issue #73): when that volunteer goes away, which they do (a
 * browser tab closed, a laptop asleep), the connection moves to the ready
 * one at once instead of waiting for the broker to pair it again. Not more:
 * every volunteer held ready is a place someone else cannot have. */
const SNOWFLAKE_PEERS = 2;
function withPeers(line) {
  return /^snowflake /.test(line) && !/ max=\d+/.test(line) ? `${line} max=${SNOWFLAKE_PEERS}` : line;
}

/* A webtunnel bridge is reached by the name in its url=, and lyrebird looks
 * that name up itself, with the network's own DNS: in Iran that answered
 * with the block page's address (10.10.34.35), so no webtunnel bridge was
 * ever reached (a December 2026 report: 36 "no such host" and every dial to
 * 10.10.34.35). Its addr= option names the address to dial instead, the TLS
 * name staying the url's: the name is looked up over encrypted DNS first
 * (TorRoute._pin) and given as addr=. Lines that already have one, and
 * names not looked up, stay as they are. Pure. */
function webtunnelHost(line) {
  if (!/^webtunnel /.test(line) || / addr=/.test(line)) return null;
  const m = line.match(/ url=(https?):\/\/(\[[^\]]+\]|[^/:\s]+)(?::(\d+))?/);
  if (!m || m[2].startsWith('[') || net.isIP(m[2])) return null;
  return { host: m[2].toLowerCase(), port: Number(m[3]) || (m[1] === 'https' ? 443 : 80) };
}
/* Only an address on the internet is dialled: never a private, loopback or
 * block-page range (10.10.34.35 is one). */
function publicAddr(a) {
  // (2001:db8::/32 is for documents: no server is there.)
  return net.isIP(a) !== 0 && !privateAddress(a) && !/^2001:0?db8:/i.test(a);
}
function pinWebtunnel(line, pins) {
  const w = webtunnelHost(line);
  const ip = w && pins && pins.get(w.host);
  if (!ip) return line;
  return `${line} addr=${net.isIPv6(ip) ? `[${ip}]` : ip}:${w.port}`;
}

/* Windows: Tor reads its torrc's path and the paths written in it with the
 * system's ANSI code page, so a user folder named in another alphabet
 * (C:\Users\Владимир, or ç/ş/ı in Turkish names) made it end at once, at
 * every start ("Tor ended (1)", a Rostelecom report). There Tor's own files
 * go where every character is ASCII: the folder's short (8.3) name, else a
 * folder of its own under ProgramData. Anywhere else, or an ASCII folder,
 * the folder itself. `short(dir)` gives a short name (tests stand it in). */
const ASCII = /^[\x20-\x7e]*$/;
function asciiDir(dir, platform, { short = shortName, programData = process.env.ProgramData || 'C:\\ProgramData', own = ownDir } = {}) {
  if (platform !== 'win32' || ASCII.test(dir)) return dir;
  try { const s = short(dir); if (s && ASCII.test(s)) return s; } catch {}
  try { return own(dir, programData); } catch { return dir; }
}

/* A folder of this user's own right under ProgramData, where every user of
 * the computer may make folders: one with a name that can be guessed could be
 * made by another user first, who then decides what Tor starts. So: a random
 * name, a folder that was not there before, given at once to this user, the
 * system and the administrators alone, and empty after that; else none. The
 * name is kept in the user's own data folder with a word that is in the new
 * folder too: a folder made in its place later does not have it. */
function ownDir(dir, programData, { restrict = onlyMe } = {}) {
  const note = path.join(dir, 'tor-dir.json');
  try {
    const n = JSON.parse(fs.readFileSync(note, 'utf8'));
    const at = path.join(programData, String(n.name));
    if (/^shroudly-tor-[0-9a-f]{32}$/.test(n.name) && /^[0-9a-f]{64}$/.test(n.word) && fs.lstatSync(at).isDirectory()
      && fs.readFileSync(path.join(at, 'owner'), 'utf8') === n.word) return at;
  } catch {}
  const n = { name: `shroudly-tor-${crypto.randomBytes(16).toString('hex')}`, word: crypto.randomBytes(32).toString('hex') };
  const at = path.join(programData, n.name);
  fs.mkdirSync(at, { mode: 0o700 });   // not recursive: throws when it is there already
  try {
    restrict(at);
    if (fs.readdirSync(at).length) throw new Error('something is in the new folder already');
    fs.writeFileSync(path.join(at, 'owner'), n.word, { flag: 'wx', mode: 0o600 });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(note, JSON.stringify(n), { mode: 0o600 });
  } catch (e) {
    try { fs.rmSync(at, { recursive: true, force: true }); } catch {}
    throw e;
  }
  return at;
}

/* Windows: `at` for this user (by number: the name is one the console may not
 * be able to write), the system and the administrators; nothing inherited. */
function onlyMe(at) {
  const sys = (exe) => path.win32.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', exe);
  const o = { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] };
  const sid = /"(S-1-[0-9-]+)"\s*$/.exec(execFileSync(sys('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], o));
  if (!sid) throw new Error('this user\'s number is not known');
  execFileSync(sys('icacls.exe'), [at, '/inheritance:r', '/grant:r', ...[sid[1], 'S-1-5-18', 'S-1-5-32-544'].map((s) => `*${s}:(OI)(CI)F`), '/q'], o);
}

function shortName(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const out = execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return String(out).trim().split(/\r?\n/).pop();
}

/* The country's bridges (the Tor Project's circumvention settings, through
 * shroudly.codeshare.me/v1/bridges) first, then the bundle's: as bridgesOf. */
function mergeBridges(country, bundled) {
  const out = {};
  for (const kind of ['webtunnel', 'obfs4', 'snowflake', 'meek']) {
    const theirs = country && Array.isArray(country[kind]) ? country[kind] : [];
    const ok = theirs.filter((l) => typeof l === 'string' && l.startsWith(`${kind} `) && l.length < 2000 && !/[\r\n]/.test(l)).slice(0, 8);
    const all = [...ok, ...((bundled && bundled[kind]) || [])];
    if (all.length) out[kind] = [...new Set(all)];
  }
  return out;
}

/* The user's own bridges (Settings, issue #128): lines as
 * bridges.torproject.org, Telegram's @GetBridgesBot or a friend give them,
 * pasted as they come: "Bridge " in front or not, blank lines and # comments
 * left out. A pluggable transport this Tor has (obfs4, webtunnel, snowflake,
 * meek_lite) or a plain bridge (address:port [fingerprint]). Returns
 * { lines, dropped }: the kept lines, cleaned and without repeats, and how
 * many were not bridges. Pure. */
const OWN_TRANSPORTS = ['obfs4', 'webtunnel', 'snowflake', 'meek_lite'];
const OWN_MAX = 32;
function parseOwnBridges(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input || '');
  const lines = [];
  let dropped = 0;
  for (let l of raw.split(/\r?\n/)) {
    l = l.trim().replace(/\s+/g, ' ');
    if (!l || l.startsWith('#') || l.startsWith('//')) continue;
    l = l.replace(/^bridge /i, '');
    if (/^meek /.test(l)) l = `meek_lite ${l.slice(5)}`;
    const first = l.split(' ')[0];
    const transport = OWN_TRANSPORTS.includes(first);
    const plain = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}( [0-9A-Fa-f]{40})?$/.test(l);
    const ok = l.length < 2000 && /^[\x21-\x7e ]+$/.test(l) &&
      (plain || (transport && /^\S+ (\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}( |$)/.test(l)));
    if (!ok) { dropped++; continue; }
    if (!lines.includes(l) && lines.length < OWN_MAX) lines.push(l);
  }
  return { lines, dropped };
}

function torrc({ port, dataDir, lyrebird, bridges, stage, ownerPid, pins = null, own = null }) {
  // vanilla: plain bridges (address, port, key) from the bridge store.
  const kinds = stage === 'snowflake' ? ['snowflake'] : stage === 'country' ? ['webtunnel', 'obfs4', 'snowflake', 'meek', 'vanilla'] : ['snowflake', 'meek', 'obfs4', 'webtunnel', 'vanilla'];
  // The user's own bridges: those alone, as they gave them.
  const lines = stage === 'own' ? (own || []).map(withPeers).map((l) => pinWebtunnel(l, pins))
    : bridges ? kinds.flatMap((k) => bridges[k] || []).map(withPeers).map((l) => pinWebtunnel(l, pins)) : [];
  const transports = [...new Set(lines.map((l) => l.split(' ')[0]).filter((x) => /^[a-z_0-9]+$/.test(x)))];
  const q = (p) => `"${String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const out = [
    `SocksPort 127.0.0.1:${port}`,
    `DataDirectory ${q(dataDir)}`,
    'Log notice stdout',
    'AvoidDiskWrites 1',
    'ClientOnly 1',
    // Tor ends with Shroudly, even if Shroudly could not end it.
    `__OwningControllerProcess ${ownerPid}`,
    'UseBridges 1',
    // Tor reads this line's path up to the first space and keeps quotes as
    // part of it; a user folder with a space in it (Windows) would break it.
    // So lyrebird by its name alone: Tor runs in its own folder (cwd), which
    // is lyrebird's.
    // Plain bridges alone need no transport.
    ...(transports.length ? [`ClientTransportPlugin ${transports.join(',')} exec ${lyrebird}`] : []),
    ...lines.map((l) => `Bridge ${l}`),
  ];
  return `${out.join('\n')}\n`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

class TorRoute {
  /*
   * opts.dataDir   this user's folder: Tor's data and the engine's file
   * opts.log       (level, message)
   * opts.onChange  (status) whenever the state or the progress changes
   * opts.dir, opts.platform, opts.spawn, opts.ownerPid   (tests)
   */
  /*
   * opts.fetch     async (dir, onProgress) => dir: puts Tor in dir (computers
   *                fetch it the first time it is needed, tor-download.js);
   *                without it, only a Tor already in place is used
   */
  constructor({ dataDir, log, onChange, dir = null, platform = process.platform, spawn: sp = spawn, ownerPid = process.pid,
    stallMs = STALL_MS, idleMs = IDLE_MS, retryMs = RETRY_MS, fetch = null, countryBridges = null, remote = null, resolve = null, ownBridges = null, store = null, scan = null, scanAfterMs = SCAN_AFTER_MS } = {}) {
    this.dataDir = dataDir;
    // The remote settings (remote-config.js): torAllowed, torBridges.
    this.remote = remote || (() => ({}));
    this.log = log || (() => {});
    this.onChange = onChange || (() => {});
    this.platform = platform;
    // Tor that came with the app (a run from source, or a build that ships
    // it), else the one fetched into this user's folder (issue #75).
    this.fetch = fetch;
    const shipped = dir || torDir(platform);
    this.dir = fs.existsSync(files(shipped, platform).tor) || !fetch ? shipped : path.join(dataDir || '.', 'tor-bin', require('./tor-files').VERSION);
    this._fetching = null;
    /* async () => { webtunnel: [...], obfs4: [...], snowflake: [...] }: the
     * bridges the Tor Project gives out for this country. The bundle's are
     * all blocked in Russia, where Tor never got through; Tor Browser gets
     * these there. Asked once the bundle's did not get through; once they
     * have, the next start goes to them at once. */
    this.countryBridges = countryBridges;
    // () => the user's own bridge lines (Settings, issue #128): tried first,
    // alone; the usual ways after them.
    this.ownBridges = ownBridges;
    // () => { kind: [lines] }: a few of the bridge store's (bridge-store.js),
    // fresh every day, tried with the bundle's; taken once and kept until the
    // store changes, so the names looked up while Snowflake is tried are
    // those of the next stage.
    this.store = store;
    this._picked = null;
    // () => {}: the bridges tried on this network (bridge-scan.js), asked for
    // once Snowflake has not got through for a while (scanAfterMs), so the
    // next stage is given those that answer; its end comes to scanned().
    this.scan = scan;
    this.scanAfterMs = scanAfterMs;
    // async (name) => [addresses], over encrypted DNS (the engine's); the
    // addresses webtunnel bridges are dialled at (pinWebtunnel).
    this.resolve = resolve;
    this._pins = new Map();     // name -> address
    this._pinnedAt = new Map(); // name -> when looked up
    this._country = null;          // { at, bridges }
    this._countryWorked = false;
    this.spawn = sp;
    this.ownerPid = ownerPid;
    this.stallMs = stallMs; this.idleMs = idleMs; this.retryMs = retryMs;
    this.port = 0;
    this.proc = null;
    this.state = 'off';          // off | starting | ready | failed
    this.progress = 0;
    this.stage = null;
    this.failedAt = 0;
    this.used = 0;               // connections carried (the engine's count)
    this._usedAt = 0;
    this._timers = {};
    this._gen = 0;
  }

  /* Tor is here. */
  present() {
    const f = files(this.dir, this.platform);
    return fs.existsSync(f.tor) && fs.existsSync(f.lyrebird) && fs.existsSync(f.config);
  }

  /* Tor is here, or can be fetched when needed. */
  available() {
    return this.present() || !!this.fetch;
  }

  /* Fetched now (Settings, "Prepare it now"; or a site needs it): true once
   * Tor is here. Said in the window while it downloads. */
  async getReady() {
    if (this.present()) return true;
    if (!this.fetch) return false;
    if (!this._fetching) {
      this._fetching = (async () => {
        const was = this.state;
        this.state = 'downloading'; this.progress = 0; this._changed();
        this.log('info', 'The last way out: fetching Tor (about 20 MB, once) from the Tor Project');
        try {
          await this.fetch(this.dir, (pct) => { if (pct > this.progress) { this.progress = pct; this._changed(); } });
          this.log('info', 'The last way out: Tor fetched and checked');
          this.state = was === 'downloading' ? 'off' : was; this.progress = 0; this._changed();
          return true;
        } catch (e) {
          this._fail(`Tor could not be fetched (${e.message})`);
          return false;
        } finally { this._fetching = null; }
      })();
    }
    return this._fetching;
  }

  /* Before each engine start: the file that names Tor to the engine
   * (--fallback-file), on a port chosen now; Tor itself starts later, when
   * first needed. null where Tor is not part of this build. */
  async prepare() {
    if (!this.available()) return null;
    // A Tor kept from a moment ago goes on, on the same port.
    clearTimeout(this._timers.linger);
    if (!this.port) this.port = await freePort();
    const file = path.join(this.dataDir, 'tor-route.txt');
    fs.writeFileSync(file, `socks5://127.0.0.1:${this.port}\n`, { mode: 0o600 });
    return file;
  }

  /* The engine had a connection for it and found nothing listening. */
  need() {
    if (this.proc || !this.port || !this.available() || this._fetching) return;
    // Turned off by the remote settings (a Tor that fails everywhere, say).
    let r = {};
    try { r = this.remote() || {}; } catch {}
    if (r.torAllowed === false) {
      if (!this._remoteOffSaid) { this._remoteOffSaid = true; this.log('info', 'The last way out is turned off for now by the remote settings'); }
      return;
    }
    this._remoteOffSaid = false;
    if (this.state === 'failed' && Date.now() - this.failedAt < this.retryMs) return;
    const first = this._own().length ? 'own' : this._countryWorked && this._country ? 'country' : 'snowflake';
    if (first === 'own' && this.present() && this._unpinned({ webtunnel: this._own() }).length) {
      this._pin({ webtunnel: this._own() }).then(() => { if (!this.proc && this.port && !this._fetching) this._start(first); });
      return;
    }
    if (first === 'country' && this.present() && this._unpinned(mergeBridges(this._country.bridges, {})).length) {
      this._pin(mergeBridges(this._country.bridges, {})).then(() => { if (!this.proc && this.port && !this._fetching) this._start(first); });
      return;
    }
    if (this.present()) { this._start(first); return; }
    this.getReady().then((ok) => { if (ok && !this.proc && this.port) this._start(first); });
  }

  _start(stage) {
    this._kill();
    const gen = ++this._gen;
    const f = files(this.dir, this.platform);
    let bridges = {};
    try { bridges = bridgesOf(fs.readFileSync(f.config, 'utf8')); } catch {}
    if (stage === 'country') bridges = mergeBridges(this._country && this._country.bridges, bridges);
    // Bridges the remote settings name come first (remote-config.js).
    try { bridges = mergeBridges(require('./remote-config').torBridges(this.remote() || {}), bridges); } catch {}
    // The bridge store's, fresh every day, before all of them.
    if (this.store && stage !== 'own') {
      try {
        if (!this._picked) this._picked = this.store() || {};
        bridges = withStore(stage === 'snowflake' ? { snowflake: this._picked.snowflake } : this._picked, bridges);
      } catch {}
    }
    if (!bridges.snowflake && stage === 'snowflake') stage = 'all';
    // While Snowflake is tried, the names of the bridges tried after it are
    // looked up, so the next stage has their addresses (pinWebtunnel).
    if (stage === 'snowflake') this._pin(bridges).catch(() => {});
    // Where Tor can read every path (asciiDir); found once.
    if (this._base === undefined) {
      this._base = asciiDir(this.dataDir, this.platform);
      if (this._base !== this.dataDir) this.log('info', `The last way out: Tor's files go to ${this._base} (Tor cannot read this user folder's name)`);
    }
    const base = this._base;
    const data = path.join(base, 'tor');
    try { fs.mkdirSync(data, { recursive: true, mode: 0o700 }); fs.chmodSync(data, 0o700); } catch {}
    const rc = path.join(base, 'torrc');
    const pt = this.platform === 'win32' ? path.basename(f.lyrebird) : `./${path.basename(f.lyrebird)}`;
    const own = stage === 'own' ? this._own() : null;
    fs.writeFileSync(rc, torrc({ port: this.port, dataDir: data, lyrebird: pt, bridges, stage, ownerPid: this.ownerPid, pins: this._pins, own }), { mode: 0o600 });
    // An empty defaults file: nothing of a Tor installed on this computer.
    fs.writeFileSync(path.join(base, 'torrc-defaults-none'), '', { mode: 0o600 });
    const env = { ...process.env };
    // Linux: Tor's own OpenSSL and libevent, next to it.
    if (this.platform === 'linux') env.LD_LIBRARY_PATH = [this.dir, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    // The pluggable transport's own state, in Tor's folder.
    env.TOR_PT_STATE_LOCATION = path.join(data, 'pt_state');
    let p;
    try {
      p = this.spawn(f.tor, ['-f', rc, '--defaults-torrc', path.join(base, 'torrc-defaults-none')],
        { cwd: this.dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      this._fail(`Tor could not start: ${e.message}`);
      return;
    }
    this.proc = p;
    this._lastWord = null;
    this.stage = stage;
    this.state = 'starting';
    this.progress = 0;
    this.log('info', stage === 'own'
      ? `The last way out: starting Tor through your own bridges (${own.length}: ${[...new Set(own.map((l) => (/^[a-z_0-9]+ /.test(l) ? l.split(' ')[0] : 'plain')))].join(', ')})`
      : stage === 'snowflake'
      ? 'The last way out: starting Tor through Snowflake, for sites nothing else opened'
      : stage === 'country'
        ? `The last way out: Tor through the bridges the Tor Project gives for this country (${Object.keys(bridges).join(', ')})`
        : 'The last way out: Snowflake did not get through; trying Tor\'s other ways (meek, obfs4) with it');
    this._changed();
    let buf = '';
    const onData = (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { this._line(buf.slice(0, i), gen); buf = buf.slice(i + 1); }
      if (buf.length > 8192) buf = '';
    };
    if (p.stdout) p.stdout.on('data', onData);
    if (p.stderr) p.stderr.on('data', onData);
    p.on('error', (e) => { if (gen === this._gen) this._fail(`Tor could not start: ${e.message}`); });
    p.on('exit', (code) => {
      if (gen !== this._gen) return;
      this.proc = null;
      if (this.state === 'off') return;
      this._fail(`Tor ended (${code})${this._lastWord ? `: ${this._lastWord}` : ''}`);
    });
    this._armStall(gen);
    this._armScan(gen, stage);
  }

  _line(line, gen) {
    if (gen !== this._gen) return;
    // Its own words on why it ended, for the log (an [err] or [warn] line).
    if (/\[(err|warn)\]/.test(line)) this._lastWord = line.replace(/^.*?\[(err|warn)\]\s*/, '').slice(0, 200);
    const m = line.match(/Bootstrapped (\d+)%/);
    if (m) {
      const pct = Number(m[1]);
      if (pct > this.progress) {
        this.progress = pct;
        this._armStall(gen);
        if (pct >= 100 && this.state !== 'ready') {
          this.state = 'ready';
          clearTimeout(this._timers.stall);
          this._usedAt = Date.now();
          this._armIdle();
          if (this.stage === 'country') this._countryWorked = true;
          this.log('info', `The last way out is ready: Tor through ${this.stage === 'own' ? 'your own bridges' : this.stage === 'snowflake' ? 'Snowflake' : this.stage === 'country' ? 'this country\'s bridges' : 'its bridges'}`);
        }
        this._changed();
      }
      return;
    }
    if (/Could not bind to|Failed to bind one of the listener ports/.test(line)) {
      // Taken since it was chosen: a new one at the next engine start.
      this.port = 0;
      this._fail('Tor could not open its port');
    }
  }

  _armStall(gen) {
    clearTimeout(this._timers.stall);
    this._timers.stall = setTimeout(() => {
      if (gen !== this._gen || this.state !== 'starting') return;
      if (this.stage === 'own') {
        this.log('info', 'The last way out: your own bridges did not get through; trying Snowflake and Tor\'s other ways');
        this._start('snowflake');
      } else if (this.stage === 'snowflake') this._start('all');
      else if (this.stage === 'all') this._tryCountry(gen);
      else { if (this.stage === 'country') this._countryWorked = false; this._fail(`Tor did not get through (${this.progress}%)`); }
    }, this.stallMs);
    if (this._timers.stall.unref) this._timers.stall.unref();
  }

  /* The bundle's bridges did not get through: the country's, asked now (kept
   * six hours), and Tor again with them. None to be had: failed as before. */
  async _tryCountry(gen) {
    const pct = this.progress;
    if (!this.countryBridges) { this._fail(`Tor did not get through (${pct}%)`); return; }
    let c = this._country && Date.now() - this._country.at < 6 * 3600 * 1000 ? this._country.bridges : null;
    if (!c) {
      try { c = await this.countryBridges(); } catch { c = null; }
      if (c && typeof c === 'object') this._country = { at: Date.now(), bridges: c };
    }
    if (gen !== this._gen || this.state !== 'starting') return;
    const extra = mergeBridges(c, {});
    if (!Object.keys(extra).length) { this._fail(`Tor did not get through (${pct}%)`); return; }
    await this._pin(extra);
    if (gen !== this._gen || this.state !== 'starting') return;
    this._start('country');
  }

  /* The webtunnel bridges' names, looked up over encrypted DNS (kept half an
   * hour): an IPv4 address first. At most PIN_WAIT_MS for all of them; a name
   * not answered in time is dialled as before, by lyrebird's own lookup. */
  _unpinned(bridges) {
    if (!this.resolve || !bridges) return [];
    const now = Date.now();
    return [...new Set((bridges.webtunnel || []).map(webtunnelHost).filter(Boolean).map((w) => w.host))]
      .filter((h) => !(this._pins.has(h) && now - (this._pinnedAt.get(h) || 0) < 30 * 60 * 1000));
  }

  async _pin(bridges) {
    const hosts = this._unpinned(bridges);
    if (!hosts.length) return;
    let got = 0;
    const one = async (h) => {
      let addrs = [];
      try { addrs = await this.resolve(h); } catch {}
      const list = (Array.isArray(addrs) ? addrs : []).filter(publicAddr);
      const ip = list.find((a) => net.isIPv4(a)) || list[0];
      if (ip) { this._pins.set(h, ip); this._pinnedAt.set(h, Date.now()); got++; }
    };
    await Promise.race([Promise.all(hosts.map(one)), new Promise((r) => { const t = setTimeout(r, PIN_WAIT_MS); if (t.unref) t.unref(); })]);
    if (got) this.log('info', `The last way out: ${got} webtunnel bridge address${got === 1 ? '' : 'es'} looked up over encrypted DNS, not the network's`);
  }

  _own() {
    let v = null;
    try { v = this.ownBridges ? this.ownBridges() : null; } catch {}
    return v ? parseOwnBridges(v).lines : [];
  }

  /* The user changed their own bridges: a Tor that failed is tried again at
   * the next need, not after its wait; one that runs keeps running. */
  ownChanged() {
    if (this.state === 'failed') { this.failedAt = 0; this.state = 'off'; this._changed(); }
  }

  /* Their switch turned (Settings): what was chosen holds now, so a Tor that
   * runs the other way starts again with them, or with the usual ones. */
  ownSwitched() {
    this.ownChanged();
    const own = this._own().length > 0;
    if (!this.proc || (this.state !== 'ready' && this.state !== 'starting') || (this.stage === 'own') === own) return;
    this.log('info', own ? 'The last way out: Tor starts again with your own bridges' : "The last way out: Tor starts again with its usual bridges, not your own");
    this._kill();
    this.state = 'off';
    this._changed();
    this.need();
  }

  /* The bridge store has new bridges: the next start picks from them, and a
   * Tor that failed is tried again at the next need. */
  storeChanged() {
    this._picked = null;
    this.ownChanged();
  }

  /* The scan found bridges that answer here: the next stage has those, its
   * webtunnel names looked up while Snowflake is still tried; a Tor that
   * failed goes on at the next need. */
  scanned() {
    this.storeChanged();
    if (this.state !== 'starting' || this.stage !== 'snowflake' || !this.store) return;
    try { this._picked = this.store() || {}; this._pin(this._picked).catch(() => {}); } catch {}
  }

  _armScan(gen, stage) {
    clearTimeout(this._timers.scan);
    if (!this.scan || stage === 'own') return;
    this._timers.scan = setTimeout(() => {
      if (gen !== this._gen || this.state !== 'starting') return;
      try { this.scan(); } catch {}
    }, stage === 'snowflake' ? this.scanAfterMs : 0);
    if (this._timers.scan.unref) this._timers.scan.unref();
  }

  /* The engine's count of connections it carried (its STATS line). */
  noteUse(count) {
    const n = Number(count) || 0;
    if (n > this.used) { this.used = n; this._usedAt = Date.now(); this._changed(); }
    else if (n < this.used) this.used = n;   // a new engine counts from 0
  }

  _armIdle() {
    clearTimeout(this._timers.idle);
    const check = () => {
      if (this.state !== 'ready') return;
      const idle = Date.now() - this._usedAt;
      if (idle >= this.idleMs) {
        this.log('info', 'The last way out: nothing has needed Tor for a while; stopped until a site needs it again');
        this.stop();
        return;
      }
      this._timers.idle = setTimeout(check, Math.min(60000, this.idleMs - idle + 50));
      if (this._timers.idle.unref) this._timers.idle.unref();
    };
    this._timers.idle = setTimeout(check, Math.min(60000, this.idleMs));
    if (this._timers.idle.unref) this._timers.idle.unref();
  }

  _fail(why) {
    this._kill();
    this.state = 'failed';
    this.failedAt = Date.now();
    this.log('warning', `The last way out: ${why}; tried again when a site needs it, in ${Math.round(this.retryMs / 60000)} minutes at the earliest`);
    this._changed();
  }

  _kill() {
    this._gen++;
    clearTimeout(this._timers.stall);
    clearTimeout(this._timers.scan);
    clearTimeout(this._timers.idle);
    const p = this.proc;
    this.proc = null;
    if (p) { try { p.kill(); } catch {} }
  }

  /* Another network, the old one's connections gone: Tor's bridge
   * connection went with them (a Snowflake's WebRTC session, an obfs4 or
   * webtunnel connection), and Tor finds that out only minutes later, while
   * every site that needs it waits ("after the network reconnects, the
   * bypass and Tor stop": a report from Russia, 2.7.6). Started again at
   * once, the same way and on the same port, over the new network; its
   * cached directory makes that quick. */
  networkChanged() {
    if (!this.proc || (this.state !== 'ready' && this.state !== 'starting')) return;
    this.log('info', 'The last way out: the network changed; Tor starts again over the new one');
    this._start(this.stage);
  }

  /* Protection off: Tor stopped in `ms` unless protection starts again
   * first (prepare). One not running, or failed, stops at once. Tor itself
   * ends with Shroudly in any case (__OwningControllerProcess). */
  linger(ms = LINGER_MS) {
    if (!this.proc || this.state === 'off' || this.state === 'failed') { this.stop(); return; }
    clearTimeout(this._timers.linger);
    this._timers.linger = setTimeout(() => {
      if (this.proc) this.log('info', 'The last way out: protection stayed off; Tor stopped');
      this.stop();
    }, ms);
    if (this._timers.linger.unref) this._timers.linger.unref();
  }

  /* With protection: Tor too. The port is kept for the next start. */
  stop() {
    clearTimeout(this._timers.linger);
    const was = this.state !== 'off';
    this._kill();
    this.state = 'off';
    this.progress = 0;
    this.stage = null;
    this.used = 0;
    if (was) this._changed();
  }

  status() {
    return { state: this.state, progress: this.progress, stage: this.stage, used: this.used };
  }

  _changed() { try { this.onChange(this.status()); } catch {} }
}

module.exports = TorRoute;
module.exports.LINGER_MS = LINGER_MS;
module.exports.torDir = torDir;
module.exports.files = files;
module.exports.bridgesOf = bridgesOf;
module.exports.torrc = torrc;
module.exports.asciiDir = asciiDir;
module.exports.ownDir = ownDir;
module.exports.withPeers = withPeers;
module.exports.SNOWFLAKE_PEERS = SNOWFLAKE_PEERS;
module.exports.mergeBridges = mergeBridges;
module.exports.withStore = withStore;
module.exports.parseOwnBridges = parseOwnBridges;
module.exports.pinWebtunnel = pinWebtunnel;
module.exports.webtunnelHost = webtunnelHost;
module.exports.publicAddr = publicAddr;
