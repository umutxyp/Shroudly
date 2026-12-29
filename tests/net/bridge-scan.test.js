'use strict';

/* The bridge scan (electron/bridge-scan.js): which of the bridge store's
 * bridges answer on this network, those picked first for Tor; by itself only
 * when Snowflake does not get through; kept for this network and this day. */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { suite } = require('./helpers');
const { BridgeScan, target, knock, WANT, KEEP_MS, RECHECK_MS } = require('../../electron/bridge-scan');
const { pick, PICK } = require('../../electron/bridge-store');
const { bridgeScan, bridgeSources } = require('../../electron/remote-config');
const TorRoute = require('../../electron/tor-route');

const t = suite('bridge-scan');
const fp = '2CF11CD4B8334A365952D7139BE356E55F2DEBC3';
const obfs = (i) => `obfs4 198.51.100.${i}:443 ${fp} cert=abc${i} iat-mode=0`;
const web = (i) => `webtunnel [2001:db8::${i}]:443 ${fp} url=https://w${i}.example/x ver=0.0.7`;
const plain = (i) => `203.0.113.${i}:9001 ${fp}`;
const many = (f, n) => Array.from({ length: n }, (_, i) => f(i + 1));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

t.ok(same(target('obfs4', obfs(3)), { host: '198.51.100.3', port: 443, tls: false }) && same(target('vanilla', plain(4)), { host: '203.0.113.4', port: 9001, tls: false }), 'obfs4 and vanilla: the address in the line');
t.ok(same(target('webtunnel', web(1)), { host: 'w1.example', port: 443, tls: true }) && target('webtunnel', `webtunnel [2001:db8::1]:443 ${fp} url=https://h.example:8443/a`).port === 8443, 'webtunnel: the name and port in its url, not the made-up address');
t.ok(target('vanilla', `[2001:4860::1]:9001 ${fp}`).host === '2001:4860::1' && target('snowflake', 'snowflake 192.0.2.3:80 X') === null && target('obfs4', 'obfs4 name:443 x') === null && target('webtunnel', `webtunnel 1.2.3.4:443 ${fp}`) === null, 'IPv6 without its brackets; what names no server of its own is not scanned');

// Picked: those that answer first, two not known among them, the silent ones last.
const store = { obfs4: many(obfs, 40) };
const known = (k, l) => { const i = Number(l.match(/100\.(\d+):/)[1]); return i <= 20 ? true : i <= 30 ? false : undefined; };
const p = pick(store, Math.random, known).obfs4;
t.ok(p.length === PICK.obfs4 && p.filter((l) => known('', l) === true).length === PICK.obfs4 - 2 && p.filter((l) => known('', l) === undefined).length === 2, 'a start gets those that answer, and two not known');
const none = pick(store, Math.random, (k, l) => (known(k, l) === undefined ? undefined : false)).obfs4;
t.ok(none.filter((l) => known('', l) === undefined).length === PICK.obfs4, 'none answers: those not known before those that did not');
t.ok(pick({ obfs4: many(obfs, 3) }, Math.random, () => false).obfs4.length === 3, 'every one silent: still tried, a bridge may be back');

t.ok(same(bridgeScan({ bridgeScan: { off: true, atOnce: 4, tries: 30 } }), { off: true, atOnce: 4, tries: 30 }) && same(bridgeScan({ bridgeScan: { atOnce: 5000, tries: '9' } }), { off: false, atOnce: 0, tries: 0 }) && same(bridgeScan({}), { off: false, atOnce: 0, tries: 0 }), 'the remote settings tune the scan, in range only');
const src = 'https://raw.githubusercontent.com/a/b/HEAD/x/{kind}_tested.txt';
t.ok(same(bridgeSources({ bridgeSources: [src, 'https://evil.example/{kind}.txt', 'http://raw.githubusercontent.com/{kind}', 'https://raw.githubusercontent.com/a/b/no-kind.txt'] }), [src]) && bridgeSources({}) === null && bridgeSources({ bridgeSources: ['x'] }) === null, 'the remote settings name collectors on GitHub only');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-scan-'));
  const srv = net.createServer((s) => { s.on('error', () => {}); s.resume(); s.end(); });
  try {
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const open = srv.address().port;
    t.ok(await knock({ ip: '127.0.0.1', port: open, name: '127.0.0.1' }) > 0, 'a server that answers: how long it took');
    t.ok(await knock({ ip: '127.0.0.1', port: open, name: 'w.example', secure: true, timeoutMs: 2000 }) === -1, 'webtunnel: an address that speaks no TLS is not one that answers');
    await new Promise((r) => srv.close(r));
    t.ok(await knock({ ip: '127.0.0.1', port: open, name: '127.0.0.1', timeoutMs: 2000 }) === -1, 'a closed port does not');

    let now = 1_000_000_000;
    const asked = [];
    let atOnce = 0, most = 0, hold = 0;
    const bridges = { obfs4: many(obfs, 100), webtunnel: many(web, 40), vanilla: [...many(plain, 30), `192.168.1.1:80 ${fp}`, `127.0.0.1:22 ${fp}`], snowflake: ['snowflake 192.0.2.3:80 X'] };
    const make = (o = {}) => new BridgeScan({
      dir, bridges: () => bridges, isPublic: (a) => !/^(192\.168|127)\./.test(a), now: () => now,
      resolve: async (n) => (n === 'w1.example' ? [] : [`198.18.9.${n.match(/\d+/)[0]}`]), lookup: async () => ['203.0.113.200'],
      knock: async (x) => { asked.push(x); atOnce++; most = Math.max(most, atOnce); await sleep(hold); atOnce--; return Number(x.ip.split('.')[3]) % 2 === 0 ? 20 : -1; }, ...o,
    });
    let told = 0;
    const s = make({ onDone: () => { told++; } });
    const i = await s.scan();
    t.ok(i.tried === 172 && i.done === 172 && i.good.obfs4 === 50 && i.good.vanilla === 15 && i.good.webtunnel === 21 && !i.scanning && i.at === now && told === 1, `Scan goes through every one (${JSON.stringify(i.good)})`);
    t.ok(!asked.some((x) => /^(192\.168|127)\./.test(x.ip)), 'an address of a home network in the list is never dialled');
    t.ok(asked.some((x) => x.name === 'w1.example' && x.ip === '203.0.113.200' && x.secure) && asked.some((x) => x.name === 'w2.example' && x.ip === '198.18.9.2'), "webtunnel's name over encrypted DNS, the system's only without it");
    t.ok(most <= 16 && s.known('obfs4', obfs(2)) === true && s.known('obfs4', obfs(3)) === false && s.known('obfs4', obfs(200)) === undefined, `at most 16 at once (${most})`);

    const again = make();
    t.ok(again.known('obfs4', obfs(2)) === true && again.info().at === now, 'kept on disk');
    t.ok(again.need() === null, 'by itself: not again within the hour');
    now += RECHECK_MS;
    asked.length = 0; most = 0; hold = 1;
    const a = await again.need();
    const n = (re) => asked.filter((x) => re.test(x.ip)).length;
    t.ok(asked.length < 60 && n(/^198\.51/) >= WANT.obfs4 && n(/^203\.0\.113/) >= WANT.vanilla && most <= 10, `by itself: some of each kind, until enough answered (${asked.length} asked, ${most} at once)`);
    t.ok(a.at === now && !a.scanning, 'and says when');
    now += KEEP_MS;
    t.ok(again.known('obfs4', obfs(2)) === undefined && again.info().tried === 0, 'a day later nothing of it counts');

    // Stopped, and another network in the middle of a scan.
    hold = 5;
    const half = again.scan();
    await sleep(12); again.stop();
    const h = await half;
    t.ok(h.done > 0 && h.done < 172 && !h.scanning && h.at !== now, `Stop ends it where it is (${h.done} done)`);
    const moved = again.scan();
    await sleep(12); again.networkChanged();
    await moved;
    t.ok(again.info().tried === 0 && again.info().at === null && make().info().tried === 0, 'another network: what the last one answered is forgotten');
    t.ok((await make({ tune: () => ({ off: true }) }).scan({ all: false })).tried === 0, 'turned off by the remote settings: not by itself');

    // Tor: asked for only when Snowflake has not got through for a while.
    const torDir = fs.mkdtempSync(path.join(dir, 'tor-'));
    const ev = new (require('events'))();
    let scans = 0, picks = 0;
    const tr = new TorRoute({ dataDir: torDir, dir: torDir, log: () => {}, stallMs: 100000, scanAfterMs: 40, scan: () => { scans++; }, store: () => { picks++; return { obfs4: [obfs(picks)] }; },
      spawn: () => Object.assign(new (require('events'))(), { stdout: ev, stderr: null, kill() {} }) });
    fs.mkdirSync(path.join(torDir, 'pluggable_transports'), { recursive: true });
    tr.port = 9;
    tr._start('snowflake');
    if (tr.stage === 'snowflake') { await sleep(10); t.ok(scans === 0, 'not at once: Snowflake usually gets through'); }
    await sleep(80);
    t.ok(scans === 1, 'Snowflake not through: the bridges are scanned');
    const before = picks;
    tr.stage = 'snowflake';
    tr.scanned();
    t.ok(picks === before + 1 && tr._picked.obfs4[0] === obfs(picks), 'those that answered are given to the next stage');
    tr.stop();
    tr._start('snowflake'); tr.stop();
    await sleep(80);
    t.ok(scans === 1, 'Tor stopped: no scan any more');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`bridge-scan: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
