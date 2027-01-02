'use strict';

/* A network that waits for a sign-in (electron/portal.js): told from an open
 * one, from a censor's block page and from no network at all; the engine
 * steps aside for it and comes back by itself; and the engine's own part
 * (PORTAL 1 / 0, core/src/doh.h), with a stub for encrypted DNS that says
 * what it was asked. */

const http = require('http');
const { Portal, look, ask, judge, names, sendsTo, PAGES } = require('../../electron/portal');
const fingerprints = require('../../electron/censor-fingerprints');
const { startEngine, sleep, freePort, socks, dnsStub, suite } = require('./helpers');

const t = suite('portal');
const [MS, APPLE, GOOGLE] = PAGES;
const r = (o) => ({ status: 200, location: '', body: '', at: '93.184.216.34', ...o });
const OPEN = { [MS.url]: r({ body: 'Microsoft Connect Test' }), [APPLE.url]: r({ body: '<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>' }), [GOOGLE.url]: r({ status: 204 }) };
const all = (o) => Object.fromEntries(PAGES.map((p) => [p.url, o]));
const never = async () => 'timeout';

(async () => {
  const see = (pages, prove = never, platform = 'win32') => { const asked = []; return look({ platform, prove, askPage: async (u) => { asked.push(u); return pages[u] === undefined ? null : pages[u]; } }).then((v) => ({ v, asked })); };

  // An open network: a certificate settles it and nothing is asked in the clear.
  let x = await see(OPEN, async (p) => (p.servername === 'dns.google' ? 'ok' : 'timeout'));
  t.ok(x.v === null && x.asked.length === 0, 'an open network proves itself: no page is asked for');
  const t0 = Date.now();
  await look({ platform: 'linux', askPage: async () => null, prove: (p) => (p.servername === 'dns.google' ? Promise.resolve('ok') : new Promise((f) => { setTimeout(() => f('timeout'), 1500).unref(); })) });
  t.ok(Date.now() - t0 < 500, 'and the slower proofs are not waited for');
  x = await see(OPEN);
  t.ok(x.v === null, 'a network that blocks those servers, and is open otherwise, is no sign-in');

  // Sign-in pages as they come.
  const hotel = r({ status: 302, location: 'http://login.hotel.example.com/start?mac=1', at: '10.0.0.1' });
  x = await see(all(hotel));
  t.ok(x.v && x.v.url === 'http://login.hotel.example.com/start?mac=1' && x.v.open === MS.url, 'a redirect to the sign-in page is one; what is opened is the page that leads to it');
  x = await see(all(hotel), never, 'darwin');
  t.ok(x.v.open === APPLE.url && x.asked[0] === APPLE.url, "each system's own page goes first");
  x = await see(all(r({ body: '<html><head><meta http-equiv="refresh" content="0; url=https://portal.dorm.example/"></head></html>' })));
  t.ok(x.v && x.v.url === 'https://portal.dorm.example/', 'one that sends on from within its page');
  x = await see(all(r({ body: "<html><script>top.location.href='http://10.1.1.1/login'</script></html>", at: '10.1.1.1' })));
  t.ok(x.v && x.v.url === 'http://10.1.1.1/login', 'one that does it with a script, at a private address');
  x = await see(all(r({ status: 511, body: 'sign in' })));
  t.ok(x.v && x.v.url === MS.url, '511 (Network Authentication Required)');

  // What is not one.
  x = await see({});
  t.ok(x.v === null, 'no network at all');
  x = await see({ [MS.url]: hotel });
  t.ok(x.v === null, "one page of the three answered by someone else is that page's trouble");
  x = await see({ [MS.url]: hotel, [GOOGLE.url]: hotel });
  t.ok(x.v && x.v.url === hotel.location, 'two of the three are enough (the third does not answer)');
  const block = Object.values(fingerprints.BY_COUNTRY).flat().find((ip) => typeof ip === 'string' && /^\d+\./.test(ip)) || fingerprints.ALL.find((ip) => /^\d+\./.test(ip));
  x = await see(all(r({ status: 302, location: `http://${block}/`, at: '93.184.216.34' })));
  const y = await see(all(r({ status: 200, body: '<html>blocked</html>', at: block })));
  t.ok(x.v === null && y.v === null, `a known block page (${block}) is a censor's`);
  x = await see(all(r({ status: 503, body: 'try later' })));
  t.ok(x.v === null, 'a server error is no page to sign in on');
  t.ok(judge(MS, r({ body: 'Microsoft Connect Test\n' })) === 'open' && judge(GOOGLE, r({ status: 204 })) === 'open' && judge(APPLE, OPEN[APPLE.url]) === 'open', "each page's own answer");
  t.ok(sendsTo(r({ status: 302, location: 'javascript:alert(1)' }), MS.url) === '' && sendsTo(r({ location: 'file:///etc/passwd' }), MS.url) === '', 'only a web page is ever taken');

  // The names that step aside where everything else goes through the user's own server.
  t.ok(names('http://login.hotel.com/x')[0] === 'hotel.com' && names('http://giris.yurt.com.tr/')[0] === 'yurt.com.tr', "the page's site with its neighbours");
  t.ok(names('http://otel.com.tr/')[0] === 'otel.com.tr' && names('http://a.co.uk/')[0] === 'a.co.uk', 'never a whole country');
  t.ok(names('http://10.1.1.1/')[0] === 'www.msftconnecttest.com' && names(MS.url).length === PAGES.length, 'an address is no name');

  // ask(): over the wire, straight, with what is set for programs ignored.
  const srv = http.createServer((q, s) => { if (q.url === '/r') { s.writeHead(302, { Location: 'http://x.example/' }); s.end(); } else if (q.url === '/big') { s.end('x'.repeat(300000)); } else if (q.url !== '/never') s.end('hello'); });
  await new Promise((f) => srv.listen(0, '127.0.0.1', f));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let a = await ask(`${base}/r`);
  t.ok(a.status === 302 && a.location === 'http://x.example/' && a.at === '127.0.0.1', 'a redirect is not followed, and who answered is known');
  a = await ask(`${base}/big`); t.ok(a && a.body.length < 300000, 'a page too long is cut off');
  a = await ask(`${base}/never`, { ms: 300 }); t.ok(a === null, 'no answer in time is none');
  a = await ask('http://127.0.0.1:1/', { ms: 2000 }); t.ok(a === null, 'nothing there is none');
  srv.close(); srv.closeAllConnections && srv.closeAllConnections();

  // The whole way: found, told once, watched, and over by itself.
  let now = { url: 'http://login.hotel.com/', open: MS.url };
  const told = []; const logs = [];
  const p = new Portal({ look: async () => now, watchMs: 20, log: (l, s) => logs.push(s) });
  p.open = (o) => told.push(['open', o.open, o.names[0]]); p.over = () => told.push(['over']);
  await p.check();
  t.ok(told.length === 1 && told[0][1] === MS.url && told[0][2] === 'hotel.com', 'found: the engine steps aside');
  await sleep(90);
  t.ok(told.length === 1 && p.page, 'looked at again while it waits, said once');
  now = null; await sleep(90);
  t.ok(told.length === 2 && told[1][0] === 'over' && p.page === null, 'signed in: over by itself');
  const n = logs.length; await sleep(60);
  t.ok(logs.length === n && !logs.join().includes('mac='), 'nothing more is asked or said, and the log holds no address of the page');
  now = { url: 'http://login.hotel.com/', open: MS.url };
  await p.check(); p.reset();
  t.ok(told.length === 4 && told[3][0] === 'over' && p.page === null, 'protection stopped or another network: as before at once');
  let free; const slow = new Portal({ look: () => new Promise((f) => { free = f; }) });
  let opened = 0; slow.open = () => { opened++; };
  const c = slow.check(); await sleep(5); slow.reset(); free(now); await c;
  t.ok(opened === 0, 'a look that another network overtook says nothing');

  // The engine.
  const stub = await dnsStub({ 'a.site.example': { A: ['203.0.113.5'] }, 'b.site.example': { A: ['203.0.113.6'] } });
  const P = await freePort();
  const eng = await startEngine(P, ['--auto', '--doh', '--doh-port', String(stub.port)]);
  const go = async (h) => { const before = stub.asked[`${h}/A`] || 0; await Promise.race([socks(P, h, 443).then((s) => s.destroy(), () => {}), sleep(1500)]); return (stub.asked[`${h}/A`] || 0) - before; };
  t.ok(await go('a.site.example') > 0, 'engine: a name is asked over encrypted DNS');
  eng.proc.stdin.write('PORTAL 1\n'); await sleep(200);
  t.ok(await go('b.site.example') === 0 && await go('a.site.example') === 0, 'engine: while the network waits, no name is, nor is an earlier answer used');
  eng.proc.stdin.write('PORTAL 1 login.hotel.example dorm.example\n'); await sleep(200);
  t.ok(await go('x.login.hotel.example') === 0 && await go('dorm.example') === 0, "engine: with names given, those and the ones under them step aside");
  t.ok(await go('b.site.example') > 0 && await go('notdorm.example') > 0, 'engine: and no other does');
  eng.proc.stdin.write('PORTAL 0\n'); await sleep(200);
  t.ok(await go('dorm.example') > 0 && await go('a.site.example') > 0, 'engine: over, everything is asked over encrypted DNS again');
  eng.stop(); stub.close();

  console.log(`portal: ${t.count} checks passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
