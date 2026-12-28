'use strict';

/* A program of this computer the user sends through Tor whole (APP-TOR,
 * core/src/appof.h), whatever it asks for:
 *   - the engine knows which program a connection comes from, and only that
 *     one's go through the last way out: another program opening the same
 *     site at the same time goes the usual way;
 *   - what it has open when it is picked ends, so it connects again;
 *   - APPS lists the programs seen, never Shroudly itself;
 *   - what passes a program's connection on (the tunnel on a phone, this
 *     app's proxy for programs that take one from their environment) says
 *     whose it is, and that counts;
 *   - its QUIC is refused, so that it uses TCP; other datagrams go on;
 *   - with no last way out set, all of it goes the usual way.
 * The second program is a copy of this Node with a name of its own. */

const fs = require('fs');
const net = require('net');
const os = require('os');
const tls = require('tls');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');
const H = require('./helpers');

const listening = (srv) => new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));

/* GET https://host/ on a connection the engine gave: the status line. */
function ask(raw, host, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const s = tls.connect({ socket: raw, servername: host, ...H.testClientOptions(), ALPNProtocols: ['http/1.1'] });
    let out = '';
    const done = (v) => { s.destroy(); resolve(v); };
    s.on('secureConnect', () => s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    s.on('data', (d) => { out += d; });
    s.on('end', () => done(out.split('\r\n')[0] || 'empty'));
    s.on('error', () => done('error'));
    setTimeout(() => done('timeout'), timeoutMs).unref();
  });
}
async function get(P, host, port) {
  let raw;
  try { raw = await H.socks(P, host, port); } catch { return 'refused'; }
  return ask(raw, host);
}

/* The other program: does what it is told, a line at a time. */
async function program() {
  let held = null;
  const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  require('readline').createInterface({ input: process.stdin }).on('line', async (line) => {
    const [what, id, a, b, c] = JSON.parse(line);
    if (what === 'get') say({ id, r: await get(a, b, c) });
    else if (what === 'hold') {   // a connection kept open; says when it ends
      try {
        held = await H.socks(a, b, c);
        held.resume();
        held.on('error', () => {});
        held.on('close', () => say({ ended: true }));
        say({ id, r: 'open' });
      } catch { say({ id, r: 'refused' }); }
    } else if (what === 'plain') {   // one TCP connection to a, and its own port
      const s = net.connect(a, '127.0.0.1', () => say({ id, r: s.localPort }));
      s.on('error', () => say({ id, r: 0 }));
    }
  }).on('close', () => process.exit(0));
  say({ up: true });
}

if (process.argv[2] === 'program') { program(); return; }

const t = H.suite('engine-app-tor');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-apptor-'));

function start(exe) {
  const p = spawn(exe, [__filename, 'program'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const o = { p, ended: 0, n: 0, wait: new Map() };
  o.up = new Promise((resolve, reject) => {
    p.on('error', reject);
    p.on('exit', (c) => reject(new Error(`the second program ended (${c})`)));
    require('readline').createInterface({ input: p.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      if (m.up) resolve();
      if (m.ended) o.ended++;
      if (m.id) { o.wait.get(m.id)(m.r); o.wait.delete(m.id); }
    });
  });
  o.up.catch(() => {});
  o.do = (what, ...args) => new Promise((r) => { const id = ++o.n; o.wait.set(id, r); p.stdin.write(`${JSON.stringify([what, id, ...args])}\n`); });
  return o;
}

async function until(f, ms = 5000) {
  for (let i = 0; i < ms / 50; i++) { if (f()) return true; await H.sleep(50); }
  return !!f();
}

const site = (status) => tls.createServer(H.testServerOptions(), (s) => {
  s.on('error', () => {});
  s.once('data', () => s.end(`HTTP/1.1 ${status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok`));
});
const HERE = 'HTTP/1.1 403 Forbidden';
const TOR = 'HTTP/1.1 200 OK';

/* APPS: the programs seen, by key. */
async function apps(eng) {
  const at = eng.out.length;
  const t0 = Date.now();
  eng.proc.stdin.write('APPS\n');
  await until(() => eng.out.slice(at).includes('"apps_end"'));
  const list = eng.out.slice(at).split('\n').filter((l) => l.includes('"type":"app"')).map((l) => JSON.parse(l));
  return { list, ms: Date.now() - t0 };
}

(async () => {
  const here = site('403 Forbidden').listen({ port: 0, host: '::1', ipv6Only: true });
  await listening(here);
  const world = site('200 OK').listen(0, '127.0.0.1');
  await listening(world);
  const tor = H.socksServer(world.address().port);
  await listening(tor);
  const torFile = path.join(dir, 'tor.txt');
  fs.writeFileSync(torFile, `socks5://127.0.0.1:${tor.address().port}\n`, { mode: 0o600 });
  const port = here.address().port;
  const idle = net.createServer((s) => s.on('error', () => {})).listen(0, '127.0.0.1');
  await listening(idle);
  const dns = await H.dnsStub({ 'geo.example': { AAAA: ['::1'] }, 'dns.google': { AAAA: ['::1'] } });
  const base = ['--auto', '--doh', '--doh-port', String(dns.port), '--ipv6'];

  // A program with a name of its own, a space and capitals in it.
  const win = process.platform === 'win32';
  const exe = path.join(dir, win ? 'Pick Me.exe' : 'Pick Me');
  fs.copyFileSync(process.execPath, exe, fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(exe, 0o755);
  const KEY = win ? 'pick me.exe' : 'pick me';
  const other = start(exe);
  await other.up;
  const me = path.basename(fs.realpathSync(process.execPath)).toLowerCase();

  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', torFile]);
    t.ok(await other.do('get', P, 'geo.example', port) === HERE, 'nobody picked: it goes the usual way');
    t.ok(await other.do('hold', P, 'geo.example', port) === 'open', 'it has a connection open');
    const mine = await H.socks(P, 'geo.example', port);
    let mineEnded = false;
    mine.resume(); mine.on('error', () => {}); mine.on('close', () => { mineEnded = true; });
    let l = await apps(eng);
    let row = l.list.find((x) => x.key === KEY);
    const own = l.list.find((x) => x.key === me);
    t.ok(row && row.open === 1 && row.tor === 0 && row.name.toLowerCase().length > 0, `APPS lists it, with the connection it has open (${JSON.stringify(row)}, ${l.ms} ms)`);
    t.ok(own && own.open === 1, `and this program apart from it (${JSON.stringify(own)})`);

    eng.proc.stdin.write(`APP-TOR ${KEY}\n`);
    t.ok(await until(() => /"type":"app_tor","ok":1,"ended":1/.test(eng.out)), 'APP-TOR is taken, and says one connection ended');
    t.ok(await until(() => other.ended === 1) && !mineEnded, 'its open connection ended, the other program\'s did not');
    const n0 = tor.asked.length;
    const r = await other.do('get', P, 'geo.example', port);
    t.ok(r === TOR && tor.asked.slice(n0).some((x) => x.host === 'geo.example'), `picked, it goes through Tor, asked by name (${r})`);
    t.ok(await get(P, 'geo.example', port) === HERE, 'the same site from another program goes the usual way');
    t.ok(await other.do('get', P, 'dns.google', port) === TOR, 'a DNS service it asks itself goes with the rest of it');
    t.ok(!/"type":"fallback"[^\n]*"host":"geo\.example"[^\n]*"ok":1/.test(eng.out), 'the site itself is not said to need Tor');
    l = await apps(eng);
    row = l.list.find((x) => x.key === KEY);
    t.ok(row && row.tor === 1 && row.open === 0, `APPS says it is picked (${JSON.stringify(row)})`);

    // Passed on by somebody else, who says whose it is.
    const its = await other.do('plain', idle.address().port);
    const { socksConnect } = require('../../electron/discord-relay');
    const from = { remoteAddress: '127.0.0.1', remotePort: its, localAddress: '127.0.0.1', localPort: idle.address().port };
    const viaNote = await ask(await socksConnect(P, 'geo.example', port, { from }), 'geo.example');
    t.ok(viaNote === TOR, `a connection passed on for it goes through Tor too (${viaNote})`);
    const noNote = await ask(await socksConnect(P, 'geo.example', port), 'geo.example');
    t.ok(noNote === HERE, 'and one passed on for nobody goes the usual way');
    // A note about a connection nobody has.
    const wrong = await ask(await socksConnect(P, 'geo.example', port, { from: { ...from, remotePort: 1 } }), 'geo.example');
    t.ok(wrong === HERE, 'one whose program cannot be found goes the usual way');

    eng.proc.stdin.write(`APP-UNTOR ${KEY}\n`);
    await H.sleep(200);
    t.ok(await other.do('get', P, 'geo.example', port) === HERE, 'APP-UNTOR brings it back the usual way');
    eng.proc.stdin.write(`APP-TOR ${KEY.toUpperCase()}\nAPP-TOR-CLEAR\n`);
    await H.sleep(200);
    t.ok(await other.do('get', P, 'geo.example', port) === HERE, 'APP-TOR-CLEAR too');

    // Shroudly's own process is neither listed nor picked.
    eng.proc.stdin.write(`APP-SELF ${other.p.pid}\nAPP-TOR ${KEY}\n`);
    await H.sleep(200);
    t.ok(await other.do('get', P, 'geo.example', port) === HERE, 'the app\'s own process is never sent through Tor by this');
    eng.proc.stdin.write('APP-SELF 0\n');
    mine.destroy();
    eng.stop();
  }

  {
    // Datagrams: only its QUIC is stopped.
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', torFile]);
    const its = await other.do('plain', idle.address().port);
    const { appNote } = require('../../electron/discord-relay');
    const note = appNote({ remoteAddress: '127.0.0.1', remotePort: its, localAddress: '127.0.0.1', localPort: idle.address().port });
    const ctl = net.connect(P, '127.0.0.1');
    ctl.on('error', () => {});
    const got = [];
    ctl.on('data', (d) => got.push(d));
    ctl.write(Buffer.concat([note, Buffer.from([5, 1, 0]), Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])]));
    await until(() => Buffer.concat(got).length >= 12);
    const rep = Buffer.concat(got);
    t.ok(rep.length >= 12 && rep[3] === 0, 'an association for its datagrams');
    const relay = rep.readUInt16BE(10);
    const u = dgram.createSocket('udp4');
    const back = [];
    u.on('message', (m) => back.push(m));
    await new Promise((r) => u.bind(0, '127.0.0.1', r));
    const head = Buffer.from([0, 0, 0, 1, 192, 0, 2, 1, 443 >> 8, 443 & 255]);
    const initial = Buffer.concat([Buffer.from([0xc3, 0, 0, 0, 1, 8, 1, 2, 3, 4, 5, 6, 7, 8, 4, 9, 10, 11, 12]), Buffer.alloc(1180, 0)]);
    const sent = async () => (await eng.stats()).bytes_up;
    const b0 = await sent();
    u.send(Buffer.concat([head, initial]), relay, '127.0.0.1');
    await until(() => back.length > 0, 700);
    const b1 = await sent();
    t.ok(b1 - b0 >= 1190 && back.length === 0, `not picked: its QUIC goes out (${b1 - b0} bytes)`);
    eng.proc.stdin.write(`APP-TOR ${KEY}\n`);
    await H.sleep(200);
    // QUIC it had open goes nowhere from now on, and a new one is refused.
    u.send(Buffer.concat([head, Buffer.alloc(300, 0x41)]), relay, '127.0.0.1');
    u.send(Buffer.concat([head, initial]), relay, '127.0.0.1');
    await until(() => back.length > 0);
    const v = back[0] && back[0].subarray(10);
    t.ok(v && (v[0] & 0x80) && v.readUInt32BE(1) === 0, 'picked: a new QUIC connection is refused at once, so the program uses TCP');
    const b2 = await sent();
    t.ok(b2 - b1 === 0, `and nothing of the one it had open goes out (${b2 - b1} bytes)`);
    const call = Buffer.concat([Buffer.from([0, 0, 0, 1, 192, 0, 2, 1, 0x4e, 0x20]), Buffer.alloc(400, 7)]);
    u.send(call, relay, '127.0.0.1');
    await H.sleep(300);
    const b3 = await sent();
    t.ok(b3 - b2 >= 400, `a call's datagrams go on (${b3 - b2} bytes)`);
    eng.proc.stdin.write(`APP-UNTOR ${KEY}\n`);
    await H.sleep(200);
    u.send(Buffer.concat([head, initial]), relay, '127.0.0.1');
    await H.sleep(300);
    t.ok(await sent() - b3 >= 1190, 'no longer picked: its QUIC goes out again');
    u.close(); ctl.destroy();
    eng.stop();
  }

  {
    // No last way out set (Tor turned off): the usual way.
    const P = await H.freePort();
    const eng = await H.startEngine(P, base);
    eng.proc.stdin.write(`APP-TOR ${KEY}\n`);
    await H.sleep(200);
    t.ok(await other.do('get', P, 'geo.example', port) === HERE, 'with no last way out a picked program goes the usual way, not nowhere');
    // A line that is not a program's name.
    eng.proc.stdin.write(`APP-TOR \nAPP-TOR ${'x'.repeat(400)}\nAPPS\n`);
    await H.sleep(300);
    t.ok(eng.exited === null && (eng.out.match(/"type":"app_tor","ok":1/g) || []).length === 1, 'an empty name or one too long is not taken');
    eng.stop();
  }

  other.p.removeAllListeners('exit');
  other.p.stdin.end();
  await new Promise((r) => { other.p.on('exit', r); setTimeout(r, 3000); });
  here.close(); world.close(); tor.close(); dns.close(); idle.close();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  console.log(`engine-app-tor: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
