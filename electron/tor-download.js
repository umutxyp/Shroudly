'use strict';

/*
 * Tor for the last way out, fetched on a computer the first time a site
 * needs it (issue #75: Shroudly stays the size it was for everyone who never
 * needs Tor), or when the user asks for it ahead of time (Settings, "Prepare
 * it now"). The Tor Project's own Expert Bundle for this computer
 * (tor-files.js), through Shroudly's engine (so a network that blocks
 * torproject.org does not stop it), checked against its pinned SHA-256 before
 * a single file of it is used; then only what is needed is unpacked, into
 * this user's folder.
 *
 * Slow and broken lines: a try ends when nothing arrives for STALL_MS, never
 * because it takes long, and the next one (the same source again, another, or
 * one next week) goes on where the last stopped. Until 2.7.27 a try had two
 * minutes for all 20-30 MB and every one began at nothing: below about
 * 200 KB/s, or where the network cuts long downloads, Tor never came
 * (#209, Iran).
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');
const T = require('./tor-files');
const Fronting = require('./fronting');

function target(platform = process.platform, arch = process.arch) {
  const a = arch === 'arm64' ? 'arm64' : arch === 'ia32' ? 'ia32' : arch === 'arm' ? 'armv7l' : 'x64';
  return `${platform}-${a}`;
}

const STALL_MS = 45 * 1000;
const TRY_MS = 30 * 60 * 1000;      // one connection at most: a trickle ends too
const WORTH = 128 * 1024;           // a try that brought this much: the same source again
const MAX_TRIES = 200;              // in all: 30 MB in cuts of WORTH and some

const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };

/* GET url through the engine (SOCKS on 127.0.0.1:socksPort), following up
 * to five redirects, into file, going on after what is in it already where
 * the server can (Range); onProgress(received, total). front: open
 * the connection to that name instead (its name in the ClientHello, its
 * certificate checked) and ask it for url's host (fronting.js); only for
 * the first host, never carried to a redirect elsewhere. */
async function fetchTo(url, file, { socksPort, connect, onProgress = () => {}, stallMs = STALL_MS, tryMs = TRY_MS, tlsOptions = {}, front = null }) {
  let u = new URL(url);
  const firstHost = u.hostname;
  const from = sizeOf(file);
  for (let hop = 0; hop < 6; hop++) {
    if (u.protocol !== 'https:') throw new Error(`not https: ${u.href}`);
    const via = front && u.hostname === firstHost ? front : u.hostname;
    const raw = await connect(socksPort, via, 443);
    const res = await new Promise((resolve, reject) => {
      const s = tls.connect({ ...tlsOptions, socket: raw, servername: via, ALPNProtocols: ['http/1.1'] });
      let head = Buffer.alloc(0); let out = null; let total = 0; let got = 0; let done = false;
      let bad = null; let stall = null;
      const timer = setTimeout(() => { finish(null, new Error('took too long')); s.destroy(); }, tryMs);
      const alive = () => { clearTimeout(stall); if (!done) stall = setTimeout(() => { finish(null, new Error(out ? 'the download stalled' : 'timed out')); s.destroy(); }, stallMs); };
      // Settled once the file is closed: everything written is on disk, and
      // on Windows the next try may write (or the clean-up delete) it.
      const finish = (v, e) => {
        if (done) return;
        done = true; clearTimeout(timer); clearTimeout(stall);
        const settle = () => (e || bad ? reject(e || bad) : resolve(v));
        if (!out || out.closed) { settle(); return; }
        out.once('close', settle);
        if (e) out.destroy(); else out.end();
      };
      s.on('secureConnect', () => s.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.hostname}\r\nUser-Agent: Shroudly\r\n${from ? `Range: bytes=${from}-\r\n` : ''}Connection: close\r\n\r\n`));
      alive();
      s.on('data', (d) => {
        alive();
        if (out) { got += d.length; out.write(d); onProgress(got, total); return; }
        head = Buffer.concat([head, d]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) { if (head.length > 65536) finish(null, new Error('bad answer')); return; }
        const lines = head.subarray(0, end).toString('latin1').split('\r\n');
        const status = Number((lines[0].match(/^HTTP\/1\.[01] (\d{3})/) || [])[1] || 0);
        const hdr = (n) => { const l = lines.find((x) => x.toLowerCase().startsWith(`${n}:`)); return l ? l.slice(n.length + 1).trim() : null; };
        if (status >= 300 && status < 400 && hdr('location')) { finish({ redirect: hdr('location') }); s.destroy(); return; }
        // The rest of it (206), from just where it stopped; else all of it again.
        const part = status === 206 ? /^bytes (\d+)-\d+\/(\d+)$/.exec(hdr('content-range') || '') : null;
        if (status === 416 || (status === 206 && !(part && Number(part[1]) === from))) { const e = new Error(`HTTP ${status}`); e.startOver = true; finish(null, e); s.destroy(); return; }
        if (status !== 200 && status !== 206) { finish(null, new Error(`HTTP ${status}`)); s.destroy(); return; }
        if (/chunked/i.test(hdr('transfer-encoding') || '')) { finish(null, new Error('chunked answer')); s.destroy(); return; }
        total = part ? Number(part[2]) : Number(hdr('content-length')) || 0;
        out = fs.createWriteStream(file, { flags: part ? 'a' : 'w' });
        // A full disk, a folder an antivirus holds: this try failed, no more.
        out.on('error', (e) => { bad = bad || e; finish(null, e); s.destroy(); });
        const rest = head.subarray(end + 4);
        got = (part ? from : 0) + rest.length; out.write(rest); onProgress(got, total);
      });
      // Ended before an answer (a network that cuts the name): said so, not
      // taken for an empty file ("ENOENT bundle.tar.gz" in a Russian report).
      const ended = () => (out ? finish({ done: true, got, total }) : finish(null, new Error('the connection was cut before any answer')));
      s.on('end', ended);
      s.on('close', ended);
      s.on('error', (e) => finish(null, e));
    });
    if (res.redirect) { u = new URL(res.redirect, u); continue; }
    if (res.total && res.got !== res.total) throw new Error('download cut short');
    return;
  }
  throw new Error('too many redirects');
}

function untar(tgz, dest) {
  // Windows' own bsdtar by its full path (another "tar" may read "C:" as a host).
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xzf', tgz, '-C', dest], { stdio: 'ignore', windowsHide: true });
}

/*
 * Tor and its transports for this computer, in dir (made complete or not at
 * all). opts: socksPort, connect (the engine's SOCKS), onProgress(0..100),
 * log; sources, sha256, tlsOptions, unsigned (tests). Resolves dir.
 */
async function ensure(dir, opts = {}) {
  const t = T.DESKTOP[opts.target || target()];
  if (!t) throw new Error('no Tor build for this computer');
  const want = [...Object.values(t.files), ...Object.values(T.COMMON)];
  if (want.every((f) => fs.existsSync(path.join(dir, f)))) return dir;
  const sha = (opts.sha256 || T.SHA256)[t.bundle];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-tor-'));
  try {
    // Kept beside dir until it is whole: what came stays for the next try.
    const tgz = `${dir}.download`;
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    let last = null; let tries = 0;
    const frontsFor = opts.frontsFor || Fronting.frontsFor;
    fetching: for (const base of opts.sources || T.SOURCES) {
      const host = new URL(base).hostname;
      // Directly, then (raw.githubusercontent.com) through each Fastly front.
      for (const front of [null, ...frontsFor(host)]) for (;;) {
        const had = sizeOf(tgz);
        tries++;
        try {
          await fetchTo(base + T.fileName(t.bundle), tgz, {
            socksPort: opts.socksPort, connect: opts.connect, tlsOptions: opts.tlsOptions, front, ...(opts.stallMs ? { stallMs: opts.stallMs } : {}),
            onProgress: (got, total) => { if (total && opts.onProgress) opts.onProgress(Math.floor((got / total) * 100)); },
          });
          // Whichever way it came, only the Tor Project's own file is used.
          const got = crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex');
          if (got !== sha) {
            fs.rmSync(tgz, { force: true });
            const e = new Error('the download is not the Tor Project\'s file (SHA-256 differs)');
            e.startOver = had > 0;   // part of it was from before, maybe the wrong part
            throw e;
          }
          if (front && opts.log) opts.log('info', `The last way out: Tor fetched from ${host} through ${front}`);
          last = null;
          break fetching;
        } catch (e) {
          last = e;
          const now = sizeOf(tgz);
          const where = `${host}${front ? ` through ${front}` : ''} (${e.message})`;
          // Cut on the way with a good part here: the same source goes on.
          if (now - had >= (opts.worth || WORTH) && tries < MAX_TRIES) { if (opts.log) opts.log('info', `The last way out: the Tor download from ${where} goes on after the ${(now / 1048576).toFixed(1)} MB that came`); continue; }
          if (e.startOver && had > 0 && tries < MAX_TRIES) { fs.rmSync(tgz, { force: true }); continue; }
          if (opts.log) opts.log('warning', `The last way out: Tor could not be fetched from ${where}`);
          break;
        }
      }
    }
    if (last) throw last;
    const x = path.join(work, 'x');
    fs.mkdirSync(x);
    untar(tgz, x);
    const next = `${dir}.part`;
    fs.rmSync(next, { recursive: true, force: true });
    fs.mkdirSync(next, { recursive: true });
    for (const [from, to] of Object.entries({ ...t.files, ...T.COMMON })) {
      fs.copyFileSync(path.join(x, from), path.join(next, to));
      fs.chmodSync(path.join(next, to), from.endsWith('.json') || from.endsWith('.txt') ? 0o644 : 0o755);
    }
    // macOS: the bundle's signatures do not survive being copied out of it
    // (Apple silicon ends the program at once); signed again, ad hoc.
    if (process.platform === 'darwin' && !opts.unsigned) {
      for (const f of Object.values(t.files)) execFileSync('codesign', ['--force', '-s', '-', path.join(next, f)], { stdio: 'ignore' });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(next, dir);
    fs.rmSync(tgz, { force: true });
    return dir;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { ensure, fetchTo, target };
