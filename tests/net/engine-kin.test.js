'use strict';

/* A name blocked by its address while its site's other servers are not:
 * TTNet cut the address roblox.com has, which pulsar.roblox.com and
 * silver.roblox.com share (Roblox Studio waits on them), while www.roblox.com
 * opened at another Roblox server that answers for every Roblox name. The
 * engine's resolver (a stub standing in) gives:
 *   good.kin.example  127.0.0.1  where a TLS server answers;
 *   dead.kin.example  127.0.0.2  nothing there (refused, or no answer);
 *   far.kin.example   192.0.2.1  nothing there, and not in 127.0/16.
 * What it proves:
 *   - once good.kin.example was answered at 127.0.0.1, dead.kin.example, whose own
 *     address gets nowhere, is tried at 127.0.0.1 (the same /16) on that very
 *     connection and is answered; the engine says so ("try", then "ok");
 *   - its next connection goes there at once, said no more;
 *   - a name whose address is in another network (far.kin.example) is never
 *     sent there;
 *   - with "Only this server" (--dns-strict) neither is.
 * (--raw-local lets the engine take loopback addresses, which it never does
 * otherwise.) */

const tls = require('tls');
const { startEngine, sleep, freePort, socks, dnsStub, testServerOptions, suite } = require('./helpers');

const t = suite('engine-kin');
const lines = (eng, from) => eng.out.slice(from).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const kinLines = (eng, from) => lines(eng, from).filter((l) => l.type === 'netdns' && l.via === 'kin');

/* A TLS exchange through the engine to name: true when the server answered
 * a request (test.local's certificate, checked against it as a CA). */
async function exchange(P, port, name) {
  let s;
  try { s = await socks(P, name, port); } catch { return false; }
  return new Promise((resolve) => {
    // The name itself in the handshake, as an app sends it: what the engine
    // keeps the server under. (The test certificate is test.local's.)
    const c = tls.connect({ socket: s, servername: name, ca: testServerOptions().cert, checkServerIdentity: () => undefined });
    const done = (ok) => { clearTimeout(timer); c.destroy(); s.destroy(); resolve(ok); };
    const timer = setTimeout(() => done(false), 30000);
    c.on('secureConnect', () => c.write('hello\n'));
    c.on('data', (d) => { if (d.toString().includes('ok')) c.end(); });
    c.on('end', () => done(true));
    c.on('error', () => done(false));
  });
}

(async () => {
  // The names' IPv4 addresses come as IPv6's mapped ones (below), and an
  // IPv6 socket on Windows takes IPv6 alone unless told otherwise: there the
  // engine cannot reach them at all, so nothing can be shown. The engine's
  // code for it is the same on every system.
  if (process.platform === 'win32') {
    console.log('  --  Windows: an IPv6 socket does not reach mapped IPv4 addresses (IPV6_V6ONLY): nothing checked');
    console.log('engine-kin: skipped');
    process.exit(0);
  }
  const srv = tls.createServer(testServerOptions(), (c) => {
    c.on('error', () => {});
    c.on('data', () => c.end('ok\n'));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const stub = await dnsStub({
    // IPv4 addresses, given as IPv6's mapped ones: the resolver refuses a
    // public name's loopback answer in an A record (DNS rebinding).
    'good.kin.example': { AAAA: ['::ffff:127.0.0.1'] },
    'dead.kin.example': { AAAA: ['::ffff:127.0.0.2'] },
    'far.kin.example': { AAAA: ['::ffff:192.0.2.1'] },
  });
  let eng = null;
  try {
    let P = await freePort();
    eng = await startEngine(P, ['--auto', '--doh', '--doh-port', String(stub.port), '--raw-local']);
    let from = eng.out.length;
    t.ok(await exchange(P, port, 'good.kin.example'), 'good.kin.example answers at its own address');
    await sleep(300);   // its relay has ended, and the address it answered at is kept
    let t0 = Date.now();
    t.ok(await exchange(P, port, 'dead.kin.example'), `dead.kin.example, its own address getting nowhere, is answered at its site's other server on the same connection (${Date.now() - t0} ms)`);
    await sleep(300);
    t0 = Date.now();
    t.ok(await exchange(P, port, 'dead.kin.example'), `its next connection goes there too (${Date.now() - t0} ms)`);
    t.ok(Date.now() - t0 < 3000, 'at once, without waiting on its own address');
    const k = kinLines(eng, from);
    t.ok(k.length === 2 && k[0].stage === 'try' && k[1].stage === 'ok' && k.every((l) => l.addr === '127.0.0.1' && l.host === 'dead.kin.example'),
      `said once, as it happened: ${k.map((l) => `${l.stage} ${l.host} ${l.addr}`).join(', ')}`);
    from = eng.out.length;
    t.ok(!(await exchange(P, port, 'far.kin.example')), 'far.kin.example, in another network, is not sent to it');
    t.ok(kinLines(eng, from).length === 0, 'and nothing is said about it');
    eng.stop(); await sleep(200);

    // "Only this server": its answers and no other's.
    P = await freePort();
    eng = await startEngine(P, ['--auto', '--doh', '--doh-port', String(stub.port), '--raw-local', '--dns-strict']);
    from = eng.out.length;
    t.ok(await exchange(P, port, 'good.kin.example'), 'with Only this server: good.kin.example answers');
    await sleep(300);
    t.ok(!(await exchange(P, port, 'dead.kin.example')) && kinLines(eng, from).length === 0, 'and dead.kin.example is not sent to another server');
  } finally {
    if (eng) eng.stop();
    stub.close(); srv.close();
  }
  console.log(`engine-kin: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
