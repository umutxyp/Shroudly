'use strict';

/* The last way out (--fallback-file; Tor on the device, tor-route.js): used
 * only for a connection nothing else got through. Covered:
 *   - a name with no address to be reached (blocked by its addresses, or its
 *     lookup refused): carried through the last way out, asked by name
 *   - a site that stays silent to every technique (a filter that drops):
 *     the ladder gives up and the same request goes through the last way
 *     out; the TLS handshake and the page come back whole, in under 25 s
 *     once it has carried something (a browser gives up at 30)
 *   - after that the name goes straight there, without the ladder, and the
 *     engine says it once ({"type":"fallback","ok":1,"host":...})
 *   - an address on this computer or its network: never through it
 *   - the user's own server set: that one carries everything, this is not used
 *   - not running (Tor not started yet): the connection fails as before, and
 *     the engine says so ({"type":"fallback","ok":0}) with the name that
 *     needed it, which is what asks the user (issue #77) or starts it
 *   - Tor up but nothing carried yet (issue #77): a silent site reaches it
 *     without waiting 30 s more for a late answer, and another name of a
 *     site it carries walks a short ladder before it
 *   - a Tor that does not reach a name: two misses send the name the usual
 *     way for a while; a Tor that went away under the request (started
 *     again) is not a miss */

const fs = require('fs');
const os = require('os');
const net = require('net');
const tls = require('tls');
const path = require('path');
const H = require('./helpers');

const t = H.suite('engine-fallback');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-fallback-'));
const file = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text, { mode: 0o600 }); return f; };
const listening = (srv) => new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));

/* GET https://host/ through the engine, as a browser would. */
async function get(P, host, port, timeoutMs = 40000) {
  let raw;
  try { raw = await H.socks(P, host, port); } catch { return 'refused'; }
  return new Promise((resolve) => {
    const s = tls.connect({ socket: raw, servername: host, ...H.testClientOptions(), ALPNProtocols: ['http/1.1'] });
    let out = '';
    const done = (v) => { s.destroy(); resolve(v); };
    s.on('secureConnect', () => s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    s.on('data', (d) => { out += d; });
    s.on('end', () => done(out.split('\r\n')[0] || 'empty'));
    s.on('error', () => done('error'));
    setTimeout(() => done('timeout'), timeoutMs);
  });
}

(async () => {
  // The world, as Tor reaches it: a TLS site behind a SOCKS5 stand-in.
  const world = tls.createServer(H.testServerOptions(), (s) => {
    s.on('error', () => {});
    s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
  }).listen(0, '127.0.0.1');
  await listening(world);
  const tor = H.socksServer(world.address().port);
  await listening(tor);
  const torFile = file('tor.txt', `socks5://127.0.0.1:${tor.address().port}\n`);

  // A site the network drops: takes the connection, never answers.
  const silent = net.createServer((c) => { c.on('error', () => {}); c.on('data', () => {}); });
  await new Promise((r) => silent.listen({ port: 0, host: '::1', ipv6Only: true }, r));
  const silentPort = silent.address().port;

  // gone.example: encrypted DNS never answers for it (its lookup refused).
  const dns = await H.dnsStub({ 'dropped.example': { AAAA: ['::1'] }, 'cdn.dropped.example': { AAAA: ['::1'] }, 'gone.example': { silent: true },
    'www.roblox.com': { AAAA: ['::1'] }, 'img.dropped.example': { AAAA: ['::1'] }, 'c0.rbxcdn.com': { AAAA: ['::1'] } });
  const base = ['--auto', '--doh', '--doh-port', String(dns.port), '--ipv6'];

  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', torFile]);

    // No address at all: straight to the last way out, by name.
    const a = await get(P, 'gone.example', 443);
    t.ok(a === 'HTTP/1.1 200 OK' && tor.asked.length === 1 && tor.asked[0].atyp === 3 && tor.asked[0].host === 'gone.example',
      `a name with no address to be reached comes back through the last way out, asked by name (${a}, ${JSON.stringify(tor.asked)})`);
    await H.sleep(200);
    t.ok((eng.out.match(/"type":"fallback","ok":1,"host":"gone\.example"/g) || []).length === 1, 'and the engine says so once');

    /* A site the user sends through Tor themselves (TOR): said as their
     * choice, so the app does not say nothing else opened it (a report from
     * Russia was read wrongly for it). A name that needed it is not. */
    eng.proc.stdin.write('TOR chosen.example\n');
    await H.sleep(200);
    const ch = await get(P, 'chosen.example', 443);
    await H.sleep(200);
    t.ok(ch === 'HTTP/1.1 200 OK' && tor.asked.at(-1).host === 'chosen.example' && /"type":"fallback","ok":1,"host":"chosen\.example","chosen":1\}/.test(eng.out)
      && !/"host":"gone\.example","chosen"/.test(eng.out), `a site sent through Tor by the user is said as their choice (${ch})`);
    eng.proc.stdin.write('UNTOR chosen.example\n');
    tor.asked.pop();

    /* A name encrypted DNS says does not exist (NXDOMAIN): Tor cannot reach
     * it either, so it is not started for it (OPPO's retired telemetry name
     * started Tor at every Start). */
    const asked = tor.asked.length;
    const nx = await get(P, 'nosuch.example', 443, 8000);
    await H.sleep(200);
    t.ok(nx !== 'HTTP/1.1 200 OK' && tor.asked.length === asked && !/"type":"fallback"[^\n]*nosuch\.example/.test(eng.out),
      `a name that does not exist is not sent to the last way out (${nx}, ${tor.asked.length - asked} asked)`);

    // Silent to every technique: the ladder gives up, then the last way out.
    const t0 = Date.now();
    const b = await get(P, 'dropped.example', silentPort, 60000);
    const took = Date.now() - t0;
    const gaveUp = (eng.out.match(/\{"type":"blocked","host":"dropped\.example"[^\n]*/) || [''])[0];
    const attempts = Number((gaveUp.match(/"attempts":(\d+)/) || [])[1] || 0);
    t.ok(b === 'HTTP/1.1 200 OK' && tor.asked.length === 2 && tor.asked[1].host === 'dropped.example' && attempts > 1 && took < 25000,
      `a site that stays silent to every technique (${attempts} tried) comes back through the last way out, handshake and page whole (${b}, ${took} ms)`);

    // Next time: straight there, without the ladder.
    const t1 = Date.now();
    const c = await get(P, 'dropped.example', silentPort);
    const took2 = Date.now() - t1;
    t.ok(c === 'HTTP/1.1 200 OK' && tor.asked.length === 3 && took2 < 3000,
      `after that the name goes straight through it (${took2} ms)`);
    await H.sleep(200);
    t.ok((eng.out.match(/"type":"fallback","ok":1,"host":"dropped\.example"/g) || []).length === 1, 'said once, not per connection');

    // FALLBACK-FORGET (Advanced mode came on): Tor is never a name's habit;
    // the next connection walks every technique again before it.
    eng.proc.stdin.write('FALLBACK-FORGET\n');
    await H.sleep(100);
    const blockedBefore = (eng.out.match(/"type":"blocked","host":"dropped\.example"/g) || []).length;
    const aBefore = dns.asked['dropped.example/A'] || 0;
    const e2 = await get(P, 'dropped.example', silentPort, 60000);
    const blockedAfter = (eng.out.match(/"type":"blocked","host":"dropped\.example"/g) || []).length;
    t.ok(e2 === 'HTTP/1.1 200 OK' && tor.asked.length === 4 && blockedAfter === blockedBefore + 1,
      `after FALLBACK-FORGET the techniques are tried again first, Tor only after them (${e2}, ${tor.asked.length - 3} through Tor, ${blockedBefore} -> ${blockedAfter} ladders)`);
    // Every technique failed on IPv6, the only family it has: its tries do not
    // each ask for an IPv4 address first (an empty answer is not kept; on a
    // slow resolver that made the ladder outlast the visit, Windows on ARM).
    const aAsked = (dns.asked['dropped.example/A'] || 0) - aBefore;
    t.ok(aAsked <= 2, `a name with addresses on one family only is not looked up on the other at each try (${aAsked} IPv4 lookups in a ladder)`);

    // This computer: never through it.
    const dead = await H.freePort();
    const d = await get(P, '127.0.0.1', dead, 8000);
    t.ok(d !== 'HTTP/1.1 200 OK' && tor.asked.length === 4, `an address on this computer never goes through the last way out (${d})`);
    eng.stop();
  }

  // Tor up, nothing carried yet by this engine (issue #77).
  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', torFile]);
    const n0 = tor.asked.length;
    const t0 = Date.now();
    const a = await get(P, 'dropped.example', silentPort, 60000);
    const first = Date.now() - t0;
    t.ok(a === 'HTTP/1.1 200 OK' && tor.asked.length === n0 + 1 && first < 25000,
      `Tor up, nothing carried yet: a silent site reaches it without the 30 s wait for a late answer (${first} ms)`);
    const t1 = Date.now();
    const b = await get(P, 'cdn.dropped.example', silentPort, 60000);
    const sib = Date.now() - t1;
    const sibLadder = /"type":"blocked","host":"cdn\.dropped\.example"/.test(eng.out);
    t.ok(b === 'HTTP/1.1 200 OK' && tor.asked.length === n0 + 2 && sibLadder && sib < 12000 && sib < first,
      `another name of that site: the techniques first, briefly, then Tor (${sib} ms against ${first} ms)`);
    /* An app that gives up on each connection after two seconds (Instagram
     * on Irancell), for another name of that site: it never waits out a
     * ladder, so the ladder never reached Tor. After a few, its next
     * connection goes there at once. */
    const n1 = tor.asked.length;
    for (let i = 0; i < 4; i++) await get(P, 'img.dropped.example', silentPort, 2000);
    await H.sleep(300);
    const t3 = Date.now();
    const imp = await get(P, 'img.dropped.example', silentPort, 15000);
    const quick = Date.now() - t3;
    t.ok(imp === 'HTTP/1.1 200 OK' && quick < 3000 && tor.asked.slice(n1).some((a) => a.host === 'img.dropped.example'),
      `an app too impatient for the ladder: after a few, that name goes straight to Tor (${imp} in ${quick} ms)`);
    /* Another domain of the same service (SITE_FAMILY: roblox.com and
     * rbxcdn.com) is not "that site": it keeps its whole ladder. Since 2.6.58
     * the family was taken for one site here, and the game's maps and items
     * on rbxcdn.com went to Tor after 6 s because a roblox.com name had. */
    await get(P, 'www.roblox.com', silentPort, 60000);
    const t2 = Date.now();
    await get(P, 'c0.rbxcdn.com', silentPort, 60000);
    const fam = Date.now() - t2;
    t.ok(fam > 12000, `another domain of the same service keeps its whole ladder (${fam} ms against ${sib} ms)`);
    eng.stop();
  }

  // A site the network lets open and then cuts, every time (Iran's
  // WhatsApp): after a few, its next connection goes to the last way out.
  {
    // A censor in front of a working site: the handshake passes, the request
    // is answered with a reset.
    const site = tls.createServer(H.testServerOptions(), (s) => { s.on('error', () => {}); s.on('data', () => {}); });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const cutter = net.createServer((c) => {
      const u = net.connect(site.address().port, '127.0.0.1');
      const sawRequest = H.requestWatcher();
      c.on('error', () => {}); u.on('error', () => {});
      c.on('data', (d) => { if (sawRequest(d)) { c.resetAndDestroy(); u.destroy(); return; } u.write(d); });
      u.on('data', (d) => { if (!c.destroyed) c.write(d); });
    });
    await new Promise((r) => cutter.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const cutPort = cutter.address().port;
    const dns2 = await H.dnsStub({ 'cut.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns2.port), '--ipv6', '--fallback-file', torFile]);
    const n0 = tor.asked.length;
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push(await get(P, 'cut.example', cutPort, 20000));
    const cuts = (eng.out.match(/"type":"cut","host":"cut\.example"/g) || []).length;
    t.ok(cuts >= 3 && tor.asked.length > n0 && tor.asked[tor.asked.length - 1].host === 'cut.example' && seen[seen.length - 1] === 'HTTP/1.1 200 OK',
      `cut once open, again and again (${cuts} cuts): its next connection goes through the last way out (${seen.join(', ')})`);
    eng.stop(); cutter.close(); site.close(); dns2.close();
  }

  // Frozen after about 16 KB, as Russia's filters do to Cloudflare's
  // addresses: the very next connection goes to the last way out.
  {
    const big = 'x'.repeat(200 * 1024);
    const site = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.write(`HTTP/1.1 200 OK\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`));
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const freezer = net.createServer((c) => {
      const u = net.connect(site.address().port, '127.0.0.1');
      let down = 0;
      c.on('error', () => {}); u.on('error', () => {});
      c.on('data', (d) => u.write(d));
      // Everything up to 16 KB, then nothing more: the connection stays open.
      u.on('data', (d) => { if (down >= 16 * 1024 || c.destroyed) return; const part = d.subarray(0, 16 * 1024 - down); down += part.length; c.write(part); });
    });
    await new Promise((r) => freezer.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const dns3 = await H.dnsStub({ 'frozen.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns3.port), '--ipv6', '--fallback-file', torFile]);
    const n0 = tor.asked.length;
    const first = await get(P, 'frozen.example', freezer.address().port, 14000);
    await H.sleep(500);
    const stall = /"type":"cut","host":"frozen\.example","strategy":"stall","attempts":1[2-9]/.test(eng.out) || /"type":"cut","host":"frozen\.example","strategy":"stall","attempts":2[0-4]/.test(eng.out);
    const second = await get(P, 'frozen.example', freezer.address().port, 20000);
    t.ok(stall && first !== 'HTTP/1.1 200 OK' && second === 'HTTP/1.1 200 OK' && tor.asked.length === n0 + 1 && tor.asked[tor.asked.length - 1].host === 'frozen.example',
      `frozen after 16 KB once: the next connection goes through the last way out (${first}, then ${second})`);
    eng.stop(); freezer.close(); site.close(); dns3.close();
  }

  // A Tor that is running but does not reach the site (it takes the request,
  // then says the site is out of reach): a name sent there first (the user's
  // Tor list here) waited on it every time. After two misses it goes the
  // usual way at once for a while, said once (India, Airtel: Roblox Studio's
  // realtime-signalr.roblox.com, 16 connections to a Tor that never got it).
  {
    const asked = [];
    const blind = net.createServer((c) => {
      c.on('error', () => {});
      let st = 0, b = Buffer.alloc(0);
      c.on('data', (d) => {
        b = Buffer.concat([b, d]);
        if (st === 0 && b.length >= 2 + b[1]) { b = b.subarray(2 + b[1]); c.write(Buffer.from([5, 0])); st = 1; }
        if (st === 1 && b.length >= 7) { asked.push(1); c.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])); st = 2; }   // host unreachable
      });
    });
    await listening(blind.listen(0, '127.0.0.1'));
    const blindFile = file('blind-tor.txt', `socks5://127.0.0.1:${blind.address().port}\n`);
    const site = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
    });
    await new Promise((r) => site.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const dns5 = await H.dnsStub({ 'studio.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns5.port), '--ipv6', '--fallback-file', blindFile]);
    eng.proc.stdin.write('TOR studio.example\n');
    await H.sleep(200);
    const r1 = await get(P, 'studio.example', site.address().port, 15000);
    const r2 = await get(P, 'studio.example', site.address().port, 15000);
    const a2 = asked.length;
    const r3 = await get(P, 'studio.example', site.address().port, 15000);
    const told = (eng.out.match(/"type":"fallback_skip","host":"studio\.example"/g) || []).length;
    t.ok(r1 === 'HTTP/1.1 200 OK' && r2 === 'HTTP/1.1 200 OK' && a2 === 2,
      `a Tor that does not reach the name: the usual way after it each time (${r1}, ${r2}; Tor asked ${a2})`);
    t.ok(r3 === 'HTTP/1.1 200 OK' && asked.length === a2 && told === 1,
      `after two misses the name goes the usual way at once, said once (Tor asked ${asked.length - a2} more, told ${told})`);
    eng.proc.stdin.write('FALLBACK-FORGET\n');
    await H.sleep(200);
    await get(P, 'studio.example', site.address().port, 15000);
    t.ok(asked.length === a2 + 1, 'the last way out forgotten (a new start of Tor): tried for it again');
    eng.stop(); blind.close(); site.close(); dns5.close();
  }

  // A Tor that goes away under the request (started again over a new
  // network: it greets, takes the request, then the connection just ends):
  // that says nothing about the site, so the name is not sent the usual way
  // for 10 minutes; Tor is asked again for it (China: TikTok's names all
  // skipped at two network changes while Tor was starting, and nothing went
  // to Tor once it was ready).
  {
    const asked = [];
    const gone = net.createServer((c) => {
      c.on('error', () => {});
      let st = 0, b = Buffer.alloc(0);
      c.on('data', (d) => {
        b = Buffer.concat([b, d]);
        if (st === 0 && b.length >= 2 + b[1]) { b = b.subarray(2 + b[1]); c.write(Buffer.from([5, 0])); st = 1; }
        if (st === 1 && b.length >= 7) { asked.push(1); st = 2; setTimeout(() => c.destroy(), 100); }   // gone, no answer
      });
    });
    await listening(gone.listen(0, '127.0.0.1'));
    const goneFile = file('gone-tor.txt', `socks5://127.0.0.1:${gone.address().port}\n`);
    const site = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
    });
    await new Promise((r) => site.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const dns6 = await H.dnsStub({ 'restart.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns6.port), '--ipv6', '--fallback-file', goneFile]);
    eng.proc.stdin.write('TOR restart.example\n');
    await H.sleep(200);
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await get(P, 'restart.example', site.address().port, 15000));
    const told = (eng.out.match(/"type":"fallback_skip","host":"restart\.example"/g) || []).length;
    t.ok(r.every((x) => x === 'HTTP/1.1 200 OK') && asked.length === 3 && told === 0,
      `a Tor that went away under the request: not a miss, asked again each time (${r.join(', ')}; Tor asked ${asked.length}, skipped ${told})`);
    eng.stop(); gone.close(); site.close(); dns6.close();
  }

  // The same with Advanced mode beside the engine (ADVANCED 1): it sends
  // that server's next connections the stronger way, so the name is not sent
  // to the last way out at its first cut; only once the cuts go on.
  {
    const big = 'x'.repeat(200 * 1024);
    const site = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.write(`HTTP/1.1 200 OK\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`));
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const freezer = net.createServer((c) => {
      const u = net.connect(site.address().port, '127.0.0.1');
      let down = 0;
      c.on('error', () => {}); u.on('error', () => {});
      c.on('data', (d) => u.write(d));
      u.on('data', (d) => { if (down >= 16 * 1024 || c.destroyed) return; const part = d.subarray(0, 16 * 1024 - down); down += part.length; c.write(part); });
    });
    await new Promise((r) => freezer.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const dns4 = await H.dnsStub({ 'frozen-adv.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns4.port), '--ipv6', '--fallback-file', torFile]);
    eng.proc.stdin.write('ADVANCED 1\n');
    await H.sleep(200);
    const n0 = tor.asked.length;
    const first = await get(P, 'frozen-adv.example', freezer.address().port, 14000);
    await H.sleep(500);
    const second = await get(P, 'frozen-adv.example', freezer.address().port, 14000);
    t.ok(first !== 'HTTP/1.1 200 OK' && second !== 'HTTP/1.1 200 OK' && tor.asked.length === n0,
      `Advanced mode beside it: frozen after 16 KB once, the next connection is not sent to the last way out (${first}, then ${second}, ${tor.asked.length - n0} asked)`);
    let later = '';
    for (let i = 0; i < 3 && later !== 'HTTP/1.1 200 OK'; i++) { await H.sleep(500); later = await get(P, 'frozen-adv.example', freezer.address().port, 20000); }
    t.ok(later === 'HTTP/1.1 200 OK' && tor.asked.length > n0 && tor.asked[tor.asked.length - 1].host === 'frozen-adv.example',
      `... and once the cuts go on, it is (${later})`);
    eng.stop(); freezer.close(); site.close(); dns4.close();
  }

  /* Frozen at the same amount each time while the site's other names answer
   * (Iran, Shatel: abs.twimg.com at 43 to 46 KB beside x.com working): the
   * third time says it is the network, and the next connection goes to the
   * last way out. */
  {
    const big = 'x'.repeat(200 * 1024);
    const site = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.write(`HTTP/1.1 200 OK\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`));
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const small = tls.createServer(H.testServerOptions(), (s) => {
      s.on('error', () => {});
      s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
    });
    await new Promise((r) => small.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const LIMIT = 46 * 1024;
    const freezer = net.createServer((c) => {
      const u = net.connect(site.address().port, '127.0.0.1');
      let down = 0;
      c.on('error', () => {}); u.on('error', () => {});
      c.on('data', (d) => u.write(d));
      u.on('data', (d) => { if (down >= LIMIT || c.destroyed) return; const part = d.subarray(0, LIMIT - down); down += part.length; c.write(part); });
    });
    await new Promise((r) => freezer.listen({ port: 0, host: '::1', ipv6Only: true }, r));
    const dns4 = await H.dnsStub({ 'cdn.slowed.example': { AAAA: ['::1'] }, 'www.slowed.example': { AAAA: ['::1'] } });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto', '--doh', '--doh-port', String(dns4.port), '--ipv6', '--fallback-file', torFile]);
    const n0 = tor.asked.length;
    const seen = [];
    for (let i = 0; i < 3; i++) {
      // The site's own page answers each time: every cut is "site_ok".
      await get(P, 'www.slowed.example', small.address().port, 8000);
      seen.push(await get(P, 'cdn.slowed.example', freezer.address().port, 12000));
      await H.sleep(300);
    }
    const cuts = (eng.out.match(/"type":"cut","host":"cdn\.slowed\.example","strategy":"stall","attempts":4[3-7][^\n]*site_ok/g) || []).length;
    const before = tor.asked.length;
    const after = await get(P, 'cdn.slowed.example', freezer.address().port, 20000);
    t.ok(cuts === 3 && before === n0 && after === 'HTTP/1.1 200 OK' && tor.asked.length === n0 + 1 && tor.asked[tor.asked.length - 1].host === 'cdn.slowed.example',
      `frozen at about 46 KB three times beside a site that answers: the next connection goes through the last way out (${cuts} cuts, ${seen.join(', ')}, then ${after})`);
    eng.stop(); freezer.close(); site.close(); small.close(); dns4.close();
  }

  // The user's own server set: it carries everything, the last way out is not used.
  {
    const own = H.socksServer(world.address().port);
    await listening(own);
    const P = await H.freePort();
    const before = tor.asked.length;
    const eng = await H.startEngine(P, [...base, '--upstream-file', file('own.txt', `socks5://127.0.0.1:${own.address().port}`), '--fallback-file', torFile]);
    const r = await get(P, 'gone.example', 443);
    t.ok(r === 'HTTP/1.1 200 OK' && own.asked.length === 1 && tor.asked.length === before, 'with the user\'s own server set, that one carries it and the last way out is left alone');
    eng.stop(); own.close();
  }

  /* An app's own connection to an address the network blocks (Telegram's
   * 149.154.167.92 in Iran): no name, no TLS, and still the last way out
   * carries it, asked by that address (TEST-NET-1 answers nobody). */
  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', torFile]);
    const n0 = tor.asked.length;
    const tr = Date.now();
    let r = 'refused';
    try {
      const s = await H.socks(P, '192.0.2.1', 443);
      r = await new Promise((res) => {
        let o = '';
        s.on('data', (d) => { o += d; }); s.on('end', () => res(o)); s.on('error', () => res('error'));
        s.write('\x00\x01 an app protocol, not TLS');
        setTimeout(() => res(`timeout ${o}`), 30000);
      });
    } catch {}
    // The stand-in world speaks TLS, so it closes on these bytes: what
    // counts is that the engine said yes and went through the last way out.
    t.ok(r !== 'refused' && tor.asked.length === n0 + 1 && tor.asked[n0].atyp === 1 && tor.asked[n0].host === '192.0.2.1',
      `an app's connection to an address that does not answer goes through the last way out by address (${Date.now() - tr} ms, ${JSON.stringify(tor.asked.slice(n0))})`);
    eng.stop();
  }

  // Not running yet: the connection fails as before, and the engine says so
  // once the name has stayed out of reach for ten seconds (BG_ASK_MS in
  // engine.c: a network gone for a moment is not what Tor is started, or the
  // user asked, for; engine-search.test.js has the name that comes back).
  {
    const deadPort = await H.freePort();
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', file('dead.txt', `socks5://127.0.0.1:${deadPort}`)]);
    const said = () => /"type":"fallback","ok":0,"why":"does not answer","host":"www\.roblox\.com"/.test(eng.out);
    const r = await get(P, 'www.roblox.com', await H.freePort(), 15000);   // its address takes no connection
    await H.sleep(300);
    const atOnce = said();
    for (let i = 0; i < 300 && !said(); i++) await H.sleep(100);
    t.ok(r !== 'HTTP/1.1 200 OK' && !atOnce && said(),
      `not running: the connection fails as before (${r}), and the engine says so a moment later, which starts it`);
    eng.stop();
  }

  // An unusable file: the engine starts without it and says so.
  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, [...base, '--fallback-file', file('bad.txt', 'ftp://x:1')]);
    await H.sleep(200);
    t.ok(/"type":"fallback","ok":0,"why":"file unusable"/.test(eng.out), 'an unusable file: the engine runs without it and says so');
    eng.stop();
  }

  world.close(); tor.close(); silent.close(); dns.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`engine-fallback: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
