'use strict';

/* The last way out (electron/tor-route.js), with a stand-in for Tor that
 * prints what Tor prints. Covered:
 *   - nothing starts until the engine needs it; the file names the port
 *   - Snowflake first; the torrc has its bridges and only its transport,
 *     the engine's port, Tor tied to Shroudly (__OwningControllerProcess)
 *   - progress and "ready" from Tor's "Bootstrapped N%" lines
 *   - no progress for a while: the other ways (meek, obfs4) with it; none
 *     either: failed, and not tried again before the wait is over
 *   - stopped after a while with nothing carried, kept while it carries
 *   - a Tor that ends by itself: failed, said once
 *   - the bridges taken only from well-formed lines of the bundle's list */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const TorRoute = require('../../electron/tor-route');
const H = require('./helpers');

const t = H.suite('tor-route');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-tor-'));
const bin = path.join(dir, 'bin');
const data = path.join(dir, 'data');
fs.mkdirSync(bin); fs.mkdirSync(data);
for (const f of ['tor', 'lyrebird']) fs.writeFileSync(path.join(bin, f), '');
const config = {
  bridges: {
    snowflake: ['snowflake 192.0.2.3:80 2B28 fingerprint=2B28 url=https://x.example/ fronts=a.example'],
    meek: ['meek_lite 192.0.2.20:80 url=https://m.example front=f.example'],
    obfs4: ['obfs4 203.0.113.1:443 AAAA cert=x iat-mode=0', 'bad\nline injected'],
  },
};
fs.writeFileSync(path.join(bin, 'pt_config.json'), JSON.stringify(config));

/* Stand-in Tor: a process-like object the test drives. */
function fakeSpawn(runs) {
  return (file, args, opts) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.killed = false;
    p.kill = () => { p.killed = true; };
    p.say = (line) => p.stdout.emit('data', `${line}\n`);
    p.args = args; p.opts = opts;
    p.torrc = fs.readFileSync(args[1], 'utf8');
    runs.push(p);
    return p;
  };
}

(async () => {
  const runs = [];
  const logs = [];
  const states = [];
  const r = new TorRoute({
    dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(runs), ownerPid: 4242,
    log: (l, m) => logs.push(`${l} ${m}`), onChange: (s) => states.push(s.state),
    stallMs: 300, idleMs: 400, retryMs: 500,
  });

  t.ok(r.available(), 'available with Tor, lyrebird and the bridge list in place');
  const file = await r.prepare();
  const port = Number((fs.readFileSync(file, 'utf8').match(/^socks5:\/\/127\.0\.0\.1:(\d+)\n$/) || [])[1]);
  t.ok(port > 0 && runs.length === 0 && r.status().state === 'off', 'prepare names a port for the engine and starts nothing');
  // Windows keeps no such bits: the user's own folder is what keeps it theirs.
  t.ok(process.platform === 'win32' || (fs.statSync(file).mode & 0o777) === 0o600, 'the file is this user\'s alone');

  r.need();
  const a = runs[0];
  t.ok(a && r.status().state === 'starting' && r.status().stage === 'snowflake', 'started when the engine needs it, Snowflake first');
  t.ok(a.torrc.includes(`SocksPort 127.0.0.1:${port}`) && a.torrc.includes('__OwningControllerProcess 4242') && a.torrc.includes('UseBridges 1'),
    'the torrc: the engine\'s port, tied to Shroudly');
  t.ok(/ClientTransportPlugin snowflake exec \.\/lyrebird\n/.test(a.torrc) && a.opts.cwd === bin && a.torrc.includes('Bridge snowflake 192.0.2.3:80') && !a.torrc.includes('obfs4') && !a.torrc.includes('meek'),
    'Snowflake alone at first; lyrebird by its name, run from its own folder (a path with a space would break Tor\'s line)');
  t.ok(/Bridge snowflake 192\.0\.2\.3:80 .* max=2\n/.test(a.torrc), 'one volunteer kept ready beside the one in use (max=2, #73)');
  t.ok(TorRoute.withPeers('snowflake 1.2.3.4:1 X max=1') === 'snowflake 1.2.3.4:1 X max=1' && TorRoute.withPeers('obfs4 1.2.3.4:1 X') === 'obfs4 1.2.3.4:1 X',
    'a line that says max already, and other transports, are left as they are');
  t.ok(a.args.includes('--defaults-torrc') && !a.torrc.includes('injected'), 'nothing of an installed Tor; a malformed bridge line is left out');
  r.need();
  t.ok(runs.length === 1, 'asked again while starting: still one Tor');

  a.say('Nov 05 03:20:21.000 [notice] Bootstrapped 10% (conn_done): Connected to a relay');
  t.ok(r.status().progress === 10, 'progress from Tor\'s lines');
  await H.sleep(200);
  a.say('[notice] Bootstrapped 50% (loading_descriptors)');
  await H.sleep(200);
  t.ok(runs.length === 1, 'progress keeps the stage going');
  await H.sleep(250);
  const b = runs[1];
  t.ok(b && a.killed && r.status().stage === 'all' && /ClientTransportPlugin snowflake,meek_lite,obfs4 exec/.test(b.torrc) && b.torrc.includes('Bridge obfs4 203.0.113.1:443'),
    'no progress for a while: Snowflake, meek and obfs4 together');
  await H.sleep(400);
  t.ok(r.status().state === 'failed' && b.killed && logs.some((l) => /warning The last way out: Tor did not get through/.test(l)), 'none of them either: failed, and said');
  r.need();
  t.ok(runs.length === 2, 'not tried again before the wait is over');
  await H.sleep(550);
  r.need();
  const c = runs[2];
  t.ok(c && r.status().stage === 'snowflake', 'tried again once it is over, from Snowflake');

  c.say('[notice] Bootstrapped 100% (done): Done');
  t.ok(r.status().state === 'ready' && logs.some((l) => /ready: Tor through Snowflake/.test(l)), 'ready at 100%');
  // Carrying: kept.
  for (let i = 1; i <= 3; i++) { await H.sleep(200); r.noteUse(i); }
  t.ok(r.status().state === 'ready' && !c.killed && r.status().used === 3, 'kept while it carries connections');
  await H.sleep(700);
  t.ok(r.status().state === 'off' && c.killed && logs.some((l) => /nothing has needed Tor for a while/.test(l)), 'stopped after a while with nothing carried');

  // Ends by itself: failed, once.
  await H.sleep(550);
  r.need();
  const d = runs[3];
  d.say('[notice] Bootstrapped 100% (done): Done');
  d.emit('exit', 1);
  const fails = logs.filter((l) => /Tor ended \(1\)/.test(l)).length;
  t.ok(r.status().state === 'failed' && fails === 1, 'a Tor that ends by itself: failed, said once');

  // Stop with protection.
  await H.sleep(550);
  r.need();
  r.stop();
  t.ok(runs[4].killed && r.status().state === 'off', 'stopped with protection');

  // Linux: Tor's own libraries next to it.
  const lr = new TorRoute({ dataDir: data, dir: bin, platform: 'linux', spawn: fakeSpawn(runs), ownerPid: 1 });
  await lr.prepare(); lr.need();
  const ld = runs[5].opts.env.LD_LIBRARY_PATH;
  t.ok(ld === bin || ld.startsWith(`${bin}:`), 'Linux: Tor\'s own libraries are found next to it');
  lr.stop();

  // Not in this build: nothing named to the engine.
  const none = new TorRoute({ dataDir: data, dir: path.join(dir, 'missing') });
  t.ok(!none.available() && (await none.prepare()) === null, 'not part of this build: no file, and the engine runs as before');

  t.ok(Object.keys(TorRoute.bridgesOf('{"bridges":{"snowflake":["snowflake 1.2.3.4:1 X","x\\ny"],"evil":["a b"]}}')).join() === 'snowflake', 'only the known transports\' well-formed lines');

  // Protection off for a moment: the same Tor goes on; off for longer: stopped.
  {
    const lruns = [];
    const lg = new TorRoute({ dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(lruns), ownerPid: 7, stallMs: 60000, idleMs: 60000 });
    const f1 = await lg.prepare();
    lg.need();
    const p1 = lruns[0];
    p1.say('[notice] Bootstrapped 40% (loading_status)');
    lg.linger(150);
    t.ok(!p1.killed && lg.status().state === 'starting', 'protection off: Tor kept for now, still getting through');
    const f2 = await lg.prepare();
    await H.sleep(250);
    t.ok(!p1.killed && lruns.length === 1 && fs.readFileSync(f1, 'utf8') === fs.readFileSync(f2, 'utf8') && lg.status().progress === 40,
      'protection on again soon: the same Tor on the same port, its progress kept');
    lg.linger(100);
    await H.sleep(200);
    t.ok(p1.killed && lg.status().state === 'off', 'off for longer: Tor stopped');
    const idle = new TorRoute({ dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn([]), ownerPid: 7 });
    idle.linger(100000);
    t.ok(idle.status().state === 'off' && !idle._timers.linger, 'nothing running: nothing kept');
  }

  // Another network (the old one's connections gone): Tor's bridge
  // connection went with them, so Tor starts again at once, the same way and
  // on the same port; nothing running, or failed: nothing started.
  {
    const nruns = [];
    const nlogs = [];
    const nr = new TorRoute({ dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(nruns), ownerPid: 8, stallMs: 60000, idleMs: 60000, log: (l, m) => nlogs.push(m) });
    nr.networkChanged();
    t.ok(nruns.length === 0, 'network changed with no Tor running: nothing started');
    await nr.prepare();
    nr.need();
    const n1 = nruns[0];
    n1.say('[notice] Bootstrapped 100% (done): Done');
    t.ok(nr.status().state === 'ready', 'Tor ready');
    const port = /SocksPort 127\.0\.0\.1:(\d+)/.exec(n1.torrc);
    nr.networkChanged();
    const n2 = nruns[1];
    t.ok(n1.killed && n2 && !n2.killed && nr.status().state === 'starting' && nr.status().stage === 'snowflake'
      && (!port || n2.torrc.includes(`SocksPort 127.0.0.1:${port[1]}`)) && nlogs.some((m) => /the network changed; Tor starts again over the new one/.test(m)),
    'network changed: Tor started again at once, the same way, on the same port, and said so');
    n2.say('[notice] Bootstrapped 100% (done): Done');
    t.ok(nr.status().state === 'ready', '…and ready again');
    nr._fail('test');
    const before = nruns.length;
    nr.networkChanged();
    t.ok(nruns.length === before, 'a Tor that failed is not started by a network change (it waits for a site, as before)');
    nr.stop();
  }

  // Windows reads Tor's paths in its ANSI code page: a user folder in
  // another alphabet goes to an ASCII one (short name, else ProgramData).
  {
    const A = TorRoute.asciiDir;
    const ru = 'C:\\Users\\Владимир\\AppData\\Roaming\\shroudly';
    t.ok(A('C:\\Users\\umut\\AppData\\Roaming\\shroudly', 'win32') === 'C:\\Users\\umut\\AppData\\Roaming\\shroudly' && A('/home/владимир/.config/shroudly', 'linux') === '/home/владимир/.config/shroudly',
      'an ASCII folder, or any folder off Windows: itself');
    t.ok(A(ru, 'win32', { short: () => 'C:\\Users\\D0B2~1\\AppData\\Roaming\\shroudly' }) === 'C:\\Users\\D0B2~1\\AppData\\Roaming\\shroudly', 'Windows, a Cyrillic user folder: its short name');
    // Under ProgramData, where every user of the computer may make folders.
    const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-pd-'));
    const mine = path.join(pdir, 'Şükrü');
    const locked = [];
    const own = (dir, base) => TorRoute.ownDir(dir, base, { restrict: (at) => { if (fs.readdirSync(at).length) throw new Error('not empty'); locked.push(at); } });
    const o = { short: () => { throw new Error('no 8.3'); }, programData: pdir, own };
    const pd = A(mine, 'win32', o);
    t.ok(/^shroudly-tor-[0-9a-f]{32}$/.test(path.basename(pd)) && path.dirname(pd) === pdir && locked.length === 1 && locked[0] === pd && fs.statSync(pd).isDirectory(),
      `no short name: a new folder under ProgramData, its name not to be guessed, this user's alone (${path.basename(pd)})`);
    t.ok(A(mine, 'win32', { ...o, short: () => null }) === pd && locked.length === 1, 'the same one the next time');
    fs.rmSync(pd, { recursive: true });
    fs.mkdirSync(pd);
    const second = A(mine, 'win32', o);
    t.ok(second !== pd && locked.length === 2, 'a folder someone else made in its place: not used, a new one');
    const bad = (dir, base) => TorRoute.ownDir(dir, base, { restrict: () => { throw new Error('icacls refused'); } });
    const n0 = fs.readdirSync(pdir).length;
    t.ok(A(path.join(pdir, 'Ümit'), 'win32', { ...o, own: bad }) === path.join(pdir, 'Ümit') && fs.readdirSync(pdir).length === n0, 'one that cannot be kept to this user: none at all, and nothing left behind');
    const full = (dir, base) => TorRoute.ownDir(dir, base, { restrict: (at) => fs.writeFileSync(path.join(at, 'torrc'), 'x') });
    t.ok(A(path.join(pdir, 'Ümit'), 'win32', { ...o, own: full }) === path.join(pdir, 'Ümit'), '…nor one something was put in meanwhile');
    if (process.platform === 'win32') {
      const real = TorRoute.ownDir(mine + '2', pdir);
      const acl = require('child_process').execFileSync('icacls.exe', [real], { encoding: 'latin1' });
      const lines = acl.split(/\r?\n/).filter((l) => /:\(/.test(l));
      fs.writeFileSync(path.join(real, 'torrc'), 'x');
      t.ok(lines.length === 3 && lines.every((l) => /\(OI\)\(CI\)\(F\)/.test(l) && !/\(I\)/.test(l)) && fs.existsSync(path.join(real, 'torrc')), `on Windows itself: three may use it, nothing inherited, and this user writes there (${lines.length})`);
    }
    fs.rmSync(pdir, { recursive: true, force: true });
  }

  {
    // The bundle's bridges all blocked (Russia): the ones the Tor Project
    // gives for this country, through Shroudly's server, after them; once
    // those got through, the next start goes to them at once.
    const cruns = []; const clogs = []; let asked = 0;
    const cr = new TorRoute({
      dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(cruns), ownerPid: 9, stallMs: 300, idleMs: 60000, retryMs: 500,
      log: (l, m) => clogs.push(`${l} ${m}`),
      countryBridges: async () => { asked++; return { webtunnel: ['webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1', 'bad\nline'], obfs4: ['obfs4 198.51.100.7:4444 BBBB cert=y iat-mode=0'] }; },
    });
    await cr.prepare();
    cr.need();
    await H.sleep(350);                  // Snowflake stalls
    await H.sleep(350);                  // the bundle's stall
    await H.sleep(100);
    const k = cruns[2];
    t.ok(asked === 1 && k && cr.status().stage === 'country' && /ClientTransportPlugin webtunnel,obfs4,snowflake,meek_lite exec/.test(k.torrc)
      && k.torrc.indexOf('Bridge webtunnel') < k.torrc.indexOf('Bridge obfs4 198.51.100.7') && k.torrc.indexOf('Bridge obfs4 198.51.100.7') < k.torrc.indexOf('Bridge obfs4 203.0.113.1')
      && !k.torrc.includes('bad'),
    `the bundle's bridges blocked: this country's (WebTunnel first), then the bundle's (${cr.status().stage})`);
    k.say('[notice] Bootstrapped 100% (done): Done');
    t.ok(cr.status().state === 'ready' && clogs.some((l) => /ready: Tor through this country's bridges/.test(l)), 'ready through them, and said');
    cr.stop();
    cr.need();
    t.ok(cruns[3] && cr.status().stage === 'country' && asked === 1, 'the next start goes to them at once, without asking again');
    cr.stop();
  }

  {
    // Webtunnel bridges are dialled at the address encrypted DNS gives, not
    // the one lyrebird's own lookup gets from the network (Iran answered
    // with its block page, 10.10.34.35): addr= on the line, the TLS name
    // staying the url's.
    const P = TorRoute.pinWebtunnel;
    const pins = new Map([['w.example', '198.51.100.9'], ['v6.example', '2001:4860::1']]);
    t.ok(P('webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1', pins) === 'webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1 addr=198.51.100.9:443', 'webtunnel: addr= from the looked-up address');
    t.ok(P('webtunnel [2001:db8::1]:443 FFFF url=https://v6.example:8443/x ver=0.0.1', pins).endsWith(' addr=[2001:4860::1]:8443'), 'IPv6 in brackets, the url\'s own port');
    t.ok(P('webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x addr=192.0.2.1:443', pins).split('addr=').length === 2, 'a line with its own addr= stays as it is');
    t.ok(P('webtunnel [2001:db8::1]:443 FFFF url=https://other.example/x', pins) === 'webtunnel [2001:db8::1]:443 FFFF url=https://other.example/x', 'a name not looked up: as before');
    t.ok(P('obfs4 203.0.113.1:443 AAAA cert=x', pins) === 'obfs4 203.0.113.1:443 AAAA cert=x' && P('webtunnel [2001:db8::1]:443 F url=https://198.51.100.1/x', pins).indexOf('addr=') < 0, 'other transports, and a url by address: untouched');
    const A = TorRoute.publicAddr;
    t.ok(!A('10.10.34.35') && !A('127.0.0.1') && !A('192.168.1.1') && !A('198.18.0.2') && !A('2001:db8::1') && !A('fe80::1') && A('198.51.100.9') && A('2001:4860::1')
      && !A('::ffff:10.10.34.35') && !A('0:0:0:0:0:0:0:1') && !A('::ffff:127.0.0.1') && !A('64:ff9b::7f00:1') && A('64:ff9b::c633:6409'), 'only addresses on the internet are dialled, however they are written');

    // In the route: looked up while Snowflake is tried, given to the next stage.
    const pruns = []; const plogs = []; const asked = [];
    const pr = new TorRoute({
      dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(pruns), ownerPid: 11, stallMs: 300, idleMs: 60000, retryMs: 500,
      log: (l, m) => plogs.push(`${l} ${m}`),
      resolve: async (n) => { asked.push(n); return n === 'w.example' ? ['10.10.34.35', '198.51.100.9', '2001:4860::1'] : []; },
      countryBridges: async () => ({ webtunnel: ['webtunnel [2001:db8::1]:443 FFFF url=https://w.example/x ver=0.0.1', 'webtunnel [2001:db8::2]:443 EEEE url=https://none.example/y ver=0.0.1'] }),
    });
    await pr.prepare();
    pr.need();
    await H.sleep(350); await H.sleep(350); await H.sleep(150);
    const q = pruns[2];
    t.ok(q && /Bridge webtunnel \S+ FFFF url=https:\/\/w\.example\/x ver=0\.0\.1 addr=198\.51\.100\.9:443/.test(q.torrc), 'the country\'s webtunnel bridge dialled at the encrypted-DNS address (IPv4 first, the block page skipped)');
    t.ok(q && /Bridge webtunnel \S+ EEEE url=https:\/\/none\.example\/y ver=0\.0\.1\n/.test(q.torrc), 'a name with no answer: its line as before');
    t.ok(asked.includes('w.example') && plogs.some((l) => /1 webtunnel bridge address looked up over encrypted DNS/.test(l)), 'looked up, and said once');
    pr.stop();
  }

  {
    // One's own bridges (issue #128): pasted as they come; tried first, alone.
    const P = TorRoute.parseOwnBridges;
    const fp = '0123456789ABCDEF0123456789ABCDEF01234567';
    const got = P([
      `Bridge obfs4 198.51.100.7:443 ${fp} cert=abc+/= iat-mode=0`,
      '  webtunnel [2001:db8::5]:443 EEEE url=https://w2.example/p ver=0.0.1  ',
      '',
      '# from @GetBridgesBot',
      `meek 192.0.2.20:80 ${fp} url=https://m.example front=f.example`,
      `203.0.113.9:9001 ${fp}`,
      'snowflake 192.0.2.3:80 2B28 fingerprint=2B28 url=https://x.example/',
      'hello world',
      'vmess://abc',
      `obfs4 198.51.100.7:443 ${fp} cert=abc+/= iat-mode=0`,
    ].join('\r\n'));
    t.ok(got.lines.length === 5 && got.dropped === 2, `kept the 5 bridges, left out the 2 other lines (${got.lines.length}, ${got.dropped})`);
    t.ok(got.lines[0] === `obfs4 198.51.100.7:443 ${fp} cert=abc+/= iat-mode=0` && got.lines[1].startsWith('webtunnel [2001:db8::5]:443 EEEE')
      && got.lines[2].startsWith('meek_lite 192.0.2.20:80') && got.lines[3] === `203.0.113.9:9001 ${fp}`,
    '"Bridge " taken off, spaces tidied, "meek" as meek_lite, a plain bridge kept, a repeat once');
    t.ok(P('').lines.length === 0 && P(null).lines.length === 0 && P('obfs4 nohost cert=x').dropped === 1 && P('obfs4 1.2.3.4:443\nobfs4 x').lines.length === 1,
      'nothing, or a line without an address: no bridge');
    const rc = TorRoute.torrc({ port: 9, dataDir: '/d', lyrebird: './lyrebird', bridges: { snowflake: ['snowflake 192.0.2.3:80 X'] }, stage: 'own', ownerPid: 1,
      own: [`obfs4 198.51.100.7:443 ${fp} cert=c iat-mode=0`, `203.0.113.9:9001 ${fp}`] });
    t.ok(/ClientTransportPlugin obfs4 exec \.\/lyrebird\n/.test(rc) && rc.includes('Bridge obfs4 198.51.100.7:443') && rc.includes(`Bridge 203.0.113.9:9001 ${fp}`) && !rc.includes('snowflake'),
      'the torrc of one\'s own: those bridges alone, the transport of each, none for a plain one');
    const plain = TorRoute.torrc({ port: 9, dataDir: '/d', lyrebird: './lyrebird', bridges: {}, stage: 'own', ownerPid: 1, own: [`203.0.113.9:9001 ${fp}`] });
    t.ok(!plain.includes('ClientTransportPlugin'), 'plain bridges alone: no transport line');

    const oruns = []; const ologs = [];
    let own = [`Bridge obfs4 198.51.100.7:443 ${fp} cert=c iat-mode=0`];
    const orr = new TorRoute({
      dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(oruns), ownerPid: 12, stallMs: 300, idleMs: 60000, retryMs: 500,
      log: (l, m) => ologs.push(`${l} ${m}`), ownBridges: () => own,
    });
    await orr.prepare();
    orr.need();
    t.ok(oruns[0] && orr.status().stage === 'own' && oruns[0].torrc.includes('Bridge obfs4 198.51.100.7:443') && !oruns[0].torrc.includes('snowflake'),
      'one\'s own bridges first, alone');
    t.ok(ologs.some((l) => /through your own bridges \(1: obfs4\)/.test(l)), 'said, with how many and of which kind');
    await H.sleep(350);
    t.ok(oruns[1] && orr.status().stage === 'snowflake' && ologs.some((l) => /your own bridges did not get through/.test(l)),
      'no progress with them: Snowflake and the usual ways after them');
    orr.stop();

    // Their switch (Settings): off, they stay saved and the usual bridges are
    // used at once; on again, they are tried first again.
    const sruns = []; const slogs = []; let on = true;
    const sw = new TorRoute({
      dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(sruns), ownerPid: 14, stallMs: 60000, idleMs: 60000, retryMs: 60000,
      log: (l, m) => slogs.push(`${l} ${m}`), ownBridges: () => (on ? own : []),
    });
    await sw.prepare();
    sw.ownSwitched();
    t.ok(sruns.length === 0 && sw.status().state === 'off', 'the switch turned while Tor is not needed: nothing started');
    sw.need();
    t.ok(sruns.length === 1 && sw.status().stage === 'own', 'on: one\'s own bridges');
    sw.ownSwitched();
    t.ok(sruns.length === 1, 'nothing changed by it: Tor goes on as it is');
    on = false; sw.ownSwitched();
    t.ok(sruns.length === 2 && sw.status().stage === 'snowflake' && sruns[1].torrc.includes('Bridge snowflake') && !sruns[1].torrc.includes('198.51.100.7'),
      'turned off: Tor starts again at once with its usual bridges');
    t.ok(slogs.some((l) => /starts again with its usual bridges, not your own/.test(l)), 'and says so');
    on = true; sw.ownSwitched();
    t.ok(sruns.length === 3 && sw.status().stage === 'own' && sruns[2].torrc.includes('198.51.100.7'), 'turned on again: one\'s own first');
    sw.stop();
    {
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
      t.ok(/ownBridges: \(\) => \(store\.get\('torOwnBridgesOff', false\) === true \? \[\] : store\.get\('torOwnBridges', \[\]\)\)/.test(src)
        && /if \(key === 'torOwnBridgesOff'\) \{[\s\S]{0,400}engine\.tor\.ownSwitched\(\)/.test(src), 'the setting reaches Tor');
    }
    own = [];
    const nr = []; const n2 = new TorRoute({ dataDir: data, dir: bin, platform: 'darwin', spawn: fakeSpawn(nr), ownerPid: 13, stallMs: 300, idleMs: 60000, retryMs: 500, ownBridges: () => own });
    await n2.prepare(); n2.need();
    t.ok(nr[0] && n2.status().stage === 'snowflake', 'none of one\'s own: Snowflake first, as before');
    n2.stop();
  }

  fs.rmSync(dir, { recursive: true, force: true });

  console.log(`tor-route: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
