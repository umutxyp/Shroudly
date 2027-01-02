'use strict';

/* Tor fetched on a computer the first time it is needed (electron/
 * tor-download.js, issue #75), from stand-ins on this computer: an HTTPS
 * server behind the engine's SOCKS. Covered:
 *   - fetched through the engine, a redirect followed, checked, and only the
 *     needed files unpacked (programs executable), made complete or not at all
 *   - a download that is not the Tor Project's file (another SHA-256) is
 *     refused and nothing is left; the next source is tried
 *   - nothing fetched again once it is there
 *   - a slow line that is cut, or stops, again and again: each try goes on
 *     where the last one stopped (#209) */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const TD = require('../../electron/tor-download');
const T = require('../../electron/tor-files');
const H = require('./helpers');

const t = H.suite('tor-download');
const listening = (srv) => new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-tordl-'));
const target = TD.target();
const spec = T.DESKTOP[target];

(async () => {
  // A stand-in Expert Bundle with the files this computer needs.
  const src = path.join(root, 'src');
  for (const from of [...Object.keys(spec.files), ...Object.keys(T.COMMON)]) {
    fs.mkdirSync(path.join(src, path.dirname(from)), { recursive: true });
    fs.writeFileSync(path.join(src, from), from.endsWith('.json') ? '{"bridges":{}}' : `stand-in ${from}`);
  }
  const tgz = path.join(root, 'bundle.tar.gz');
  execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-czf', tgz, '-C', src, 'tor', 'docs']);
  const body = fs.readFileSync(tgz);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const name = T.fileName(spec.bundle);

  const asked = []; const fronted = []; const ranges = []; const part = Math.ceil(body.length / 3);
  const site = https.createServer(H.testServerOptions(), (req, res) => {
    asked.push(req.url);
    if (req.url === `/a/${name}`) { res.writeHead(302, { Location: `/b/${name}` }); res.end(); return; }
    if (req.url === `/b/${name}`) { res.writeHead(200, { 'Content-Length': body.length }); res.end(body); return; }
    // A network that cuts the name: the connection ends before any answer.
    if (req.url === `/cut/${name}`) { req.socket.destroy(); return; }
    // A name the network cuts, reached only through a front (#123): the
    // connection opened to front.example, the request for the cut name.
    if (req.url === `/fr/${name}`) {
      fronted.push({ sni: req.socket.servername, host: req.headers.host });
      if (req.socket.servername !== 'front.example') { req.socket.destroy(); return; }
      res.writeHead(200, { 'Content-Length': body.length }); res.end(body); return;
    }
    if (req.url === `/bad/${name}`) { const x = Buffer.from('not the bundle'); res.writeHead(200, { 'Content-Length': x.length }); res.end(x); return; }
    // Cut every time after a part of it; one that can go on (Range) and one
    // that cannot; one that stops sending without ending.
    const r = /^bytes=(\d+)-$/.exec(req.headers.range || ''); const from = r ? Number(r[1]) : 0;
    if (/^\/(slow|stop|late)\//.test(req.url)) {
      ranges.push([req.url.split('/')[1], from]);
      const rest = body.subarray(from); const whole = req.url.startsWith('/late/');
      res.writeHead(from ? 206 : 200, { 'Content-Length': rest.length, ...(from ? { 'Content-Range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
      if (whole) { res.end(rest); return; }
      res.write(rest.subarray(0, part), () => { if (rest.length <= part) res.end(); else if (req.url.startsWith('/slow/')) setTimeout(() => req.socket.destroy(), 30); });
      return;
    }
    res.writeHead(404); res.end();
  }).listen(0, '127.0.0.1');
  await listening(site);
  const socks = H.socksServer(site.address().port);
  await listening(socks);
  const opts = (sources) => ({
    target, sources, sha256: { [spec.bundle]: sha }, socksPort: socks.address().port, connect: require('../../electron/discord-relay').socksConnect,
    tlsOptions: { ca: H.fixture('test-only-cert.pem'), checkServerIdentity: () => undefined }, unsigned: true, onProgress: (p) => { last = p; },
  });
  let last = -1;

  // A wrong file first: refused, then the next source.
  const dir = path.join(root, 'tor-bin', T.VERSION);
  const logs = [];
  const got = await TD.ensure(dir, { ...opts(['https://tor.example/bad/', 'https://tor.example/a/']), log: (l, m) => logs.push(m) });
  t.ok(got === dir && logs.some((m) => /not the Tor Project's file/.test(m)), 'a download that is not the Tor Project\'s file is refused, and the next source tried');
  t.ok(asked.includes(`/b/${name}`) && socks.asked.every((a) => a.host === 'tor.example'), 'fetched through the engine, by name, a redirect followed');
  const want = [...Object.values(spec.files), ...Object.values(T.COMMON)];
  t.ok(want.every((f) => fs.existsSync(path.join(dir, f))) && fs.readdirSync(dir).length === want.length, `only the needed files, all of them (${fs.readdirSync(dir).join(', ')})`);
  t.ok(process.platform === 'win32' || (fs.statSync(path.join(dir, Object.values(spec.files)[0])).mode & 0o111) !== 0, 'programs are executable');
  t.ok(last === 100, 'progress reaches 100');
  t.ok(!fs.existsSync(`${dir}.part`), 'nothing half-made left');

  // Already there: nothing fetched.
  const before = asked.length;
  await TD.ensure(dir, opts(['https://tor.example/a/']));
  t.ok(asked.length === before, 'once it is there, nothing is fetched again');

  // Every source wrong: refused, nothing made.
  const dir2 = path.join(root, 'tor-bin', 'x');
  let err = null;
  try { await TD.ensure(dir2, opts(['https://tor.example/bad/'])); } catch (e) { err = e; }
  t.ok(err && /SHA-256/.test(err.message) && !fs.existsSync(dir2), 'no good source: refused, and no folder made');

  // The file cannot be written (a full disk, an antivirus holding the
  // folder): that try failed, and nothing else with it.
  const wasWS = fs.createWriteStream;
  let opens = 0;
  fs.createWriteStream = (f, ...a) => { opens++; return opens === 1 ? wasWS(path.join(root, 'no-such-folder', 'x'), ...a) : wasWS(f, ...a); };
  const dirW = path.join(root, 'torW');
  const saidW = [];
  try { await TD.ensure(dirW, { ...opts(['https://tor.example/b/', 'https://tor.example/b/']), log: (l, m) => saidW.push(m) }); } finally { fs.createWriteStream = wasWS; }
  t.ok(opens === 2 && saidW.some((m) => /ENOENT/.test(m)) && want.every((f) => fs.existsSync(path.join(dirW, f))), `a file that cannot be written fails that try only (${saidW.join(' | ')})`);

  // Cut before any answer (Russia, torproject.org): said so, not "ENOENT
  // bundle.tar.gz", and the next source tried.
  const dir3 = path.join(root, 'tor3');
  const said = [];
  const got3 = await TD.ensure(dir3, { ...opts(['https://tor.example/cut/', 'https://tor.example/b/']), log: (l, m) => said.push(m) });
  t.ok(got3 === dir3 && said.some((m) => /cut before any answer/.test(m)) && !said.some((m) => /ENOENT/.test(m)), `a source cut before any answer is said as such, and the next one used (${said.join(' | ')})`);
  // github.com and torproject.org cut by address, raw.githubusercontent.com
  // by name (#123): the copy comes through a Fastly front, and is still
  // checked; the front is not carried anywhere else.
  const dir4 = path.join(root, 'tor4');
  const said4 = [];
  const frontsFor = (h) => (h === 'raw.example' ? ['front.example'] : []);
  const got4 = await TD.ensure(dir4, { ...opts(['https://raw.example/fr/']), frontsFor, log: (l, m) => said4.push(m) });
  t.ok(got4 === dir4 && fronted.length === 2 && fronted[0].sni === 'raw.example' && fronted[1].sni === 'front.example' && fronted[1].host === 'raw.example',
    `a source whose name is cut is asked for through its front: front's name in the ClientHello, the source's in Host (${JSON.stringify(fronted)})`);
  t.ok(said4.some((m) => /could not be fetched from raw\.example \(/.test(m)) && said4.some((m) => /fetched from raw\.example through front\.example/.test(m)), `said which way it came (${said4.join(' | ')})`);
  const dir5 = path.join(root, 'tor5');
  let err5 = null;
  try { await TD.ensure(dir5, { ...opts(['https://raw.example/bad/']), frontsFor }); } catch (e) { err5 = e; }
  t.ok(err5 && /SHA-256/.test(err5.message) && !fs.existsSync(dir5), 'what comes through a front is checked like any other copy');
  // A line that is cut, or falls silent, every time (#209): never from the
  // start again, and the same file in the end.
  for (const kind of ['slow', 'stop']) {
    ranges.length = 0;
    const d = path.join(root, `tor-${kind}`); const said6 = [];
    await TD.ensure(d, { ...opts([`https://tor.example/${kind}/`]), stallMs: 400, worth: 1, log: (l, m) => said6.push(m) });
    t.ok(ranges.length === 3 && ranges[1][1] === part && ranges[2][1] === 2 * part && want.every((f) => fs.existsSync(path.join(d, f))) && !fs.existsSync(`${d}.download`) && said6.every((m) => /goes on after/.test(m)),
      `${kind === 'slow' ? 'cut' : 'silent'} twice on the way: goes on where it stopped (${JSON.stringify(ranges)})`);
  }
  // Given up for now: what came is there for the next time, another source
  // goes on with it, and a part that was wrong is not kept for ever.
  ranges.length = 0;
  const d7 = path.join(root, 'tor7'); let err7 = null;
  try { await TD.ensure(d7, { ...opts(['https://tor.example/slow/']), worth: body.length * 2 }); } catch (e) { err7 = e; }
  const kept = fs.existsSync(`${d7}.download`) ? fs.statSync(`${d7}.download`).size : 0;
  await TD.ensure(d7, opts(['https://tor.example/late/']));
  t.ok(err7 && kept === part && ranges.length === 2 && ranges[1][1] === part, `given up with a part of it: the next time goes on from there (${JSON.stringify(ranges)})`);
  ranges.length = 0;
  const d8 = path.join(root, 'tor8');
  fs.writeFileSync(`${d8}.download`, Buffer.alloc(part, 7));
  await TD.ensure(d8, opts(['https://tor.example/late/']));
  t.ok(ranges.length === 2 && ranges[1][1] === 0 && want.every((f) => fs.existsSync(path.join(d8, f))), 'a wrong part from before: found by the SHA-256, and the whole file fetched');
  const d9 = path.join(root, 'tor9');
  fs.writeFileSync(`${d9}.download`, Buffer.alloc(part, 7));
  await TD.ensure(d9, opts(['https://tor.example/b/']));
  t.ok(want.every((f) => fs.existsSync(path.join(d9, f))), 'a source that cannot go on sends it whole');
  const Fronting = require('../../electron/fronting');
  t.ok(Fronting.frontsFor('raw.githubusercontent.com').length > 0 && Fronting.frontsFor('github.com').length === 0, 'raw.githubusercontent.com has fronts; github.com none (it refuses a Host that is not its name)');

  const hostOf = (u) => new URL(u).hostname;
  t.ok(T.SOURCES[0].startsWith('https://github.com/umutxyp/Shroudly/releases/download/tor-')
    && T.SOURCES[1] === `https://raw.githubusercontent.com/umutxyp/Shroudly/tor-files/${T.VERSION}/`
    && hostOf(T.SOURCES[2]) === 'archive.torproject.org' && T.SOURCES.some((u) => hostOf(u) === 'dist.torproject.org'),
    'Shroudly\'s own copies first (the release, then the tor-files branch on raw.githubusercontent.com), then the Tor Project\'s archive, then dist (all checked by the same SHA-256)');

  site.close(); socks.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`tor-download: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
