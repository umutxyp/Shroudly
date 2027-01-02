'use strict';

/* Consoles and TVs through this computer (electron/home-devices.js): what a
 * device is answered, what of its connections goes on and where, what is
 * found blocked by itself, and who is turned away; and what each system is
 * asked once (electron/home-setup.js), against stand-ins. Runs on ports of
 * its own on this computer. */

const dgram = require('dgram');
const http = require('http');
const net = require('net');
const tls = require('tls');
const H = require('../../electron/home-devices');
const Setup = require('../../electron/home-setup');
const { freePort, sleep, suite } = require('./helpers');

const t = suite('home-devices');

const ask = (name, type = 1, id = 0x1234) => {
  const h = Buffer.alloc(12); h.writeUInt16BE(id, 0); h[2] = 1; h.writeUInt16BE(1, 4);
  const q = Buffer.concat(name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])));
  const e = Buffer.alloc(5); e.writeUInt16BE(type, 1); e.writeUInt16BE(1, 3);
  return Buffer.concat([h, q, e]);
};
const say = (q, ips, ttl = 3600) => H.answer(q, H.question(q).end, ips, ttl);

const udp = (port, q, ms = 1500) => new Promise((resolve) => {
  const s = dgram.createSocket('udp4');
  const end = (v) => { clearTimeout(tm); s.close(); resolve(v); };
  const tm = setTimeout(() => end(null), ms);
  s.once('message', end);
  s.send(q, port, '127.0.0.1');
});
const ttl = (m) => m.readUInt32BE(H.question(ask('x.y')) && m.length - 10);

/* A ClientHello as OpenSSL writes one. */
const hello = (servername) => new Promise((resolve) => {
  const srv = net.createServer((c) => { c.once('data', (d) => { resolve(d); c.destroy(); srv.close(); }); });
  srv.listen(0, '127.0.0.1', () => { tls.connect({ port: srv.address().port, host: '127.0.0.1', servername, rejectUnauthorized: false }).on('error', () => {}); });
});
/* The same in TLS records of n bytes. */
const cut = (b, n) => {
  const body = b.subarray(5); const out = [];
  for (let i = 0; i < body.length; i += n) { const p = body.subarray(i, i + n); const h = Buffer.from([22, 3, 1, 0, 0]); h.writeUInt16BE(p.length, 3); out.push(h, p); }
  return Buffer.concat(out);
};

(async () => {
  // ── reading a question and a connection ─────────────────────────────────
  t.ok(H.question(ask('Store.PlayStation.com')).name === 'store.playstation.com', 'a question is read, whatever its letters');
  t.ok(H.question(Buffer.alloc(8)) === null && H.question(Buffer.alloc(40, 0xff)) === null && H.question(ask('a.b').subarray(0, 15)) === null, 'what is no question is none');
  const a = say(ask('a.example'), ['192.0.2.1', '192.0.2.2']);
  t.ok(H.addresses(a).join() === '192.0.2.1,192.0.2.2' && H.addresses(H.capped(a, 60)).length === 2 && ttl(H.capped(a, 60)) === 60 && ttl(a) === 3600, 'answers are made, read and kept shorter');
  const h = await hello('www.discord.com');
  t.ok(H.helloName(h) === 'www.discord.com', 'the site in a first message');
  t.ok(H.helloName(cut(h, 40)) === 'www.discord.com' && H.helloName(cut(h, 3)) === 'www.discord.com', 'also one in many records');
  let early = 0; for (let i = 1; i < h.length; i++) if (H.helloName(h.subarray(0, i)) === null) early++;
  t.ok(early === h.length - 1, 'one not all here is waited for');
  t.ok(H.helloName(await hello('')) === '' && H.helloName(Buffer.from('GET / HTTP/1.1\r\n')) === false && H.helloName(Buffer.from([22, 3, 1, 0, 4, 2, 0, 0, 0])) === false, 'without a site, and no first message at all');
  let threw = false; try { for (let i = 0; i < 4000; i++) { const b = Buffer.from(h); b[5 + Math.floor(Math.random() * (b.length - 5))] = Math.random() * 256; H.helloName(b); } } catch { threw = true; }
  t.ok(!threw, 'a garbled one never throws');
  t.ok(H.httpHost(Buffer.from('GET / HTTP/1.1\r\nAccept: */*\r\nHost: Example.com:80\r\n\r\n')) === 'example.com' && H.httpHost(Buffer.from('GET / HT')) === null && H.httpHost(Buffer.from('GET / HTTP/1.0\r\n\r\n')) === '', 'plain http too');
  t.ok(H.makerOf('ps5.np.playstation.net') === 0 && H.makerOf('example.com') === -1 && H.makerOf('notplaystation.com') === -1, 'a device is known by its maker');

  // ── this computer's address ─────────────────────────────────────────────
  const nets = { eth: [{ family: 'IPv4', internal: false, address: '192.168.1.20', netmask: '255.255.255.0' }], vpn: [{ family: 'IPv4', internal: false, address: '10.8.0.2', netmask: '255.255.255.255' }], pub: [{ family: 'IPv4', internal: false, address: '203.0.113.9', netmask: '255.255.255.0' }] };
  const at = (ip) => H.homeAddress({ interfaces: () => nets, route: async () => ip });
  t.ok((await at('192.168.1.20')).address === '192.168.1.20' && await at('203.0.113.9') === null && await at('') === null, 'the address of the home network, and none on the open internet');
  const here = { address: '192.168.1.20', netmask: '255.255.255.0' };
  t.ok(H.sameNet('192.168.1.77', here) && !H.sameNet('192.168.2.77', here) && !H.sameNet('203.0.113.1', here) && !H.sameNet('fe80::1', here), 'only the devices of the same network');

  // ── the service ─────────────────────────────────────────────────────────
  const [dns, sec, plainPort, up] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const real = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => c.write(Buffer.concat([Buffer.from('back:'), d]))); });
  await new Promise((f) => real.listen(up, '127.0.0.1', f));
  const went = []; const tried = []; const lines = []; const awake = []; let engine = 1080; let changes = 0; let open = 0; let most = 0; const asked = [];
  let home = { address: '127.0.0.1', netmask: '255.0.0.0' };
  const d = new H.HomeDevices({
    log: (l, m) => lines.push(m), ports: { dns, tls: sec, http: plainPort }, bind: '127.0.0.1', allow: () => true, home: async () => home,
    socksPort: () => engine, sites: () => ['discord.com', 'example.org'], busy: (on) => awake.push(on), onChange: () => { changes++; },
    resolve: async (q) => { const { name } = H.question(q); asked.push(name); if (name.startsWith('broken')) throw new Error('no'); return say(q, name.startsWith('none') ? [] : ['198.51.100.7']); },
    blocked: async (name) => { tried.push(name); open++; most = Math.max(most, open); await sleep(60); open--; return name.startsWith('shut') ? true : name.startsWith('odd') ? null : false; },
    system: async (q) => say(q, ['203.0.113.5']),
    connect: async (sp, host, port, o) => { went.push([host, port, !!o.publicOnly]); return net.connect(up, '127.0.0.1'); },
  });
  let st = await d.start();
  t.ok(st.on && st.address === '127.0.0.1' && !st.problem && st.devices.length === 0, 'on, with the address to write in the device');

  let r = await udp(dns, ask('gateway.discord.com', 1, 0xbeef));
  t.ok(r && r.readUInt16BE(0) === 0xbeef && H.addresses(r).join() === '127.0.0.1' && ttl(r) === 30, 'a site that goes through Shroudly leads here, for a short while');
  r = await udp(dns, ask('discord.com', 28)); const r2 = await udp(dns, ask('discord.com', 65));
  t.ok(r.readUInt16BE(6) === 0 && (r[3] & 15) === 0 && r2.readUInt16BE(6) === 0, 'with no other way to it (no IPv6, no HTTP/3)');
  t.ok(!asked.includes('discord.com'), 'and is asked nobody');
  r = await udp(dns, ask('game.example.net'));
  t.ok(H.addresses(r).join() === '198.51.100.7' && ttl(r) === 60, 'any other gets its real address, asked again soon while it is being tried');
  await sleep(120);
  r = await udp(dns, ask('game.example.net'));
  t.ok(ttl(r) === 3600 && tried.filter((x) => x === 'game.example.net').length === 1, 'tried once: open, so straight from then on');
  r = await udp(dns, ask('shut.example.net')); await sleep(120);
  const r3 = await udp(dns, ask('shut.example.net'));
  t.ok(H.addresses(r).join() === '198.51.100.7' && H.addresses(r3).join() === '127.0.0.1', 'one found blocked here goes through Shroudly by itself');
  await udp(dns, ask('odd.example.net')); await sleep(120); await udp(dns, ask('odd.example.net')); await sleep(80);
  t.ok(tried.filter((x) => x === 'odd.example.net').length === 1, 'one nothing could be learned of is not tried at every question');
  await Promise.all(Array.from({ length: 12 }, (_, i) => udp(dns, ask(`n${i}.example.net`)))); await sleep(500);
  t.ok(most <= 3 && tried.filter((x) => /^n\d/.test(x)).length === 12, 'a few at a time, each in its turn');
  await udp(dns, ask('printer.local')); await udp(dns, ask('none.example.net'));
  t.ok(!tried.includes('printer.local') && !tried.includes('none.example.net'), "the network's own names and those with no address are not");

  // over TCP
  r = await new Promise((resolve) => { const c = net.connect(dns, '127.0.0.1', () => { const q = ask('discord.com'); const l = Buffer.alloc(2); l.writeUInt16BE(q.length); c.write(l); setTimeout(() => c.write(q), 30); }); c.once('data', (x) => { c.destroy(); resolve(x.subarray(2)); }); c.once('error', () => resolve(null)); });
  t.ok(r && H.addresses(r).join() === '127.0.0.1', 'over TCP as well');

  // connections
  const talk = (port, bytes, ms = 800) => new Promise((resolve) => { let got = Buffer.alloc(0); const c = net.connect(port, '127.0.0.1', () => { for (const b of [].concat(bytes)) c.write(b); }); const end = () => { clearTimeout(tm); c.destroy(); resolve(got.toString('latin1')); }; const tm = setTimeout(end, ms); c.on('data', (x) => { got = Buffer.concat([got, x]); if (got.length >= 5 + Buffer.concat([].concat(bytes)).length) end(); }); c.on('close', end); c.on('error', end); });
  const mine = await hello('cdn.discord.com');
  let got = await talk(sec, mine);
  t.ok(got === `back:${mine.toString('latin1')}` && went[0].join() === 'cdn.discord.com,443,true', 'a connection goes on byte for byte, to that site, never to an address at home');
  const x = await hello('shut.example.net');
  got = await talk(sec, [x.subarray(0, 50), x.subarray(50)]);
  t.ok(got.startsWith('back:') && went[1][0] === 'shut.example.net', 'also to one found blocked, in pieces');
  const n = went.length;
  got = await talk(sec, await hello('game.example.net')) + await talk(sec, await hello('')) + await talk(sec, Buffer.from('SSH-2.0-x\r\n')) + await talk(sec, await hello('elsewhere.example'));
  t.ok(got === '' && went.length === n, 'nothing else does: this is no open proxy');
  got = await talk(plainPort, Buffer.from('GET / HTTP/1.1\r\nHost: www.example.org\r\n\r\n'));
  t.ok(got.includes('GET / HTTP/1.1') && went[went.length - 1].join() === 'www.example.org,80,true', 'plain http the same way');

  // what the window is told
  await udp(dns, ask('push.apple.com')); await udp(dns, ask('ps5.np.playstation.net'));
  st = d.status();
  t.ok(st.devices.length === 1 && st.devices[0].kind === 'PlayStation' && st.devices[0].here && changes > 0, 'a device that connected is shown, by its maker');
  t.ok(awake.join() === 'true' && lines.filter((l) => /a device is connected/.test(l)).length === 1, 'the computer stays awake for it, said once');
  t.ok(!lines.some((l) => /discord|example|playstation|127\.0\.0\.1:/i.test(l)), 'and the log holds nothing of what it opens');

  // protection off: as without Shroudly
  engine = null;
  r = await udp(dns, ask('discord.com'));
  t.ok(d.status().protected === false && H.addresses(r).join() === '203.0.113.5' && ttl(r) === 60, "protection off: the network's own answer, as without Shroudly");
  engine = 1080;

  // who is turned away
  d.allow = (ip) => ip !== '127.0.0.1';
  t.ok(await udp(dns, ask('discord.com'), 400) === null && await talk(sec, mine, 400) === '', 'from outside this network: no answer at all');
  d.allow = () => true;

  // another address
  home = { address: '127.0.0.2', netmask: '255.0.0.0' };
  await d._look();
  t.ok(d.status().address === '127.0.0.2' && lines.some((l) => /address is now 127\.0\.0\.2/.test(l)), 'the computer got another address: on there, and said');
  r = await udp(dns, ask('discord.com'));
  t.ok(H.addresses(r).join() === '127.0.0.2', 'answers lead to the new one');
  home = null; await d._look();
  t.ok(d.status().on && !d.status().address && d.status().problem.why === 'network', 'no network: said, not given up');
  home = { address: '127.0.0.1', netmask: '255.0.0.0' }; await d._look();
  t.ok(d.status().address === '127.0.0.1' && !d.status().problem, 'back with it, by itself');

  st = await d.stop();
  t.ok(!st.on && !st.address && await udp(dns, ask('discord.com'), 400) === null && awake[awake.length - 1] === false, 'off: nothing answers, the computer may sleep');

  // a port another program has; a permission not given
  const taken = net.createServer(); await new Promise((f) => taken.listen(sec, '127.0.0.1', f));
  st = await d.start();
  t.ok(!st.address && st.problem.why === 'port' && st.problem.port === sec && await udp(dns, ask('discord.com'), 400) === null, 'a port in use is named, and nothing is left half on');
  const said = lines.length; await d._look();
  t.ok(lines.length === said && !d.status().address, 'tried again by itself, said once');
  await new Promise((f) => taken.close(f)); await d._look();
  t.ok(d.status().address && !d.status().problem, 'and on as soon as the port is free');
  await d.stop();
  const web = http.createServer(); await new Promise((f) => web.listen(plainPort, '127.0.0.1', f));
  st = await d.start();
  t.ok(st.address && !st.problem, 'without port 80 the rest works');
  web.close(); await d.stop();
  d.prepare = async () => 'declined'; st = await d.start();
  t.ok(!st.address && st.problem.why === 'declined', 'permission not given: said');
  let times = 0; d.prepare = async ({ ask: a2 }) => { times++; return a2 ? 'ok' : 'needed'; }; await d._look();
  t.ok(times === 0, 'and not asked for again by itself');
  await d.stop(); st = await d.start(); const st2 = await d.start({ ask: true });
  t.ok(st.problem.why === 'needed' && st2.address && !st2.problem, 'at a start no window comes up by itself; turned on by hand, it does');
  await d.stop(); real.close();

  // ── what each system is asked ───────────────────────────────────────────
  const runs = []; const sh = (codes) => async (cmd, args) => { runs.push([cmd, args]); const c = codes.shift(); return { code: 0, stdout: '', stderr: '', timedOut: false, ...(typeof c === 'number' ? { code: c } : c) }; };
  const files = (o) => (f) => o[f] || '';
  const START = '/proc/sys/net/ipv4/ip_unprivileged_port_start';
  t.ok(await Setup.prepare({ platform: 'darwin', run: sh([]) }) === 'ok' && runs.length === 0, 'macOS: nothing');
  t.ok(await Setup.prepare({ platform: 'win32', exe: 'C:\\x.exe', run: sh([{ stdout: '1\r\n' }]) }) === 'ok' && runs.length === 1, 'Windows: the rule is there, no window');
  t.ok(await Setup.prepare({ ask: false, platform: 'win32', exe: 'C:\\x.exe', run: sh([{ stdout: '0' }]) }) === 'needed' && runs.length === 2, 'Windows: no window unless asked for');
  t.ok(await Setup.prepare({ platform: 'win32', exe: 'C:\\x.exe', run: sh([{ stdout: '0' }, 2]) }) === 'declined', 'Windows: the window was declined');
  t.ok(await Setup.prepare({ platform: 'win32', exe: 'C:\\x.exe', run: sh([{ stdout: '0' }, 0]) }) === 'ok', 'Windows: allowed');
  t.ok(await Setup.prepare({ platform: 'win32', exe: 'C:\\x.exe', run: sh([{ stdout: '0' }, 3]) }) === 'ok', "Windows: another program's firewall does not stop it");
  const s = Setup.windowsAllow("C:\\Users\\O'Neil\\Shroudly.exe");
  t.ok(s.includes("'C:\\Users\\O''Neil\\Shroudly.exe'") && s.includes('LocalSubnet') && /LocalPorts = '53'/.test(s) && /LocalPorts = '53,80,443'/.test(s), "Windows: one program, those ports, this network's devices");
  runs.length = 0;
  t.ok(await Setup.prepare({ platform: 'linux', root: false, run: sh([]), readFile: files({ [START]: '53', [Setup.CONF]: 'x' }) }) === 'ok' && runs.length === 0, 'Linux: done before, no password');
  t.ok(await Setup.prepare({ platform: 'linux', root: false, run: sh([0]), readFile: files({ [START]: '1024' }) }) === 'ok' && runs[0][0] === 'pkexec', 'Linux: one password');
  t.ok(await Setup.prepare({ platform: 'linux', root: false, run: sh([126]), readFile: files({ [START]: '1024' }) }) === 'declined' && await Setup.prepare({ platform: 'linux', root: false, run: sh([127]), readFile: files({ [START]: '1024' }) }) === 'failed', 'Linux: declined, and not possible');
  runs.length = 0;
  t.ok(await Setup.undo({ platform: 'linux', root: false, run: sh([0]), readFile: files({ [Setup.CONF]: 'x' }) }) === 'ok' && runs.length === 1 && await Setup.undo({ platform: 'linux', root: false, run: sh([]), readFile: files({}) }) === 'ok' && runs.length === 1, 'Linux: taken back when turned off, only if there is something');

  // the two scripts, against a pretend system
  if (process.platform !== 'win32') {
    const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-home-')); const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
    const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    put('sysctl', `echo "$3" | sed 's/.*=//' > ${dir}/start`);
    put('firewall-cmd', `case "$*" in *--state*) exit 0;; *--query-port=443/tcp*) exit 0;; *--query*) exit 1;; esac; echo "$*" >> ${dir}/fw`);
    put('ufw', `echo "$*" >> ${dir}/ufw`);
    fs.writeFileSync(path.join(dir, 'start'), '1024\n'); fs.writeFileSync(path.join(dir, 'ufw.conf'), 'ENABLED=yes\n');
    const go = (script) => execFileSync('/bin/sh', ['-c', script.split(Setup.CONF).join(path.join(dir, 'conf')).split(START).join(path.join(dir, 'start')).split('/etc/ufw/ufw.conf').join(path.join(dir, 'ufw.conf'))], { env: { PATH: `${bin}:/usr/bin:/bin` } });
    const conf = () => fs.readFileSync(path.join(dir, 'conf'), 'utf8'); const start = () => fs.readFileSync(path.join(dir, 'start'), 'utf8').trim();
    go(Setup.LINUX_ALLOW);
    t.ok(start() === '53' && /^# was 1024$/m.test(conf()) && /^net\.ipv4\.ip_unprivileged_port_start = 53$/m.test(conf()) && /# firewalld 53\/udp/.test(conf()) && !/# firewalld 443/.test(conf()) && (conf().match(/# ufw /g) || []).length === 4, 'Linux script: what was done is written down; a port already open is left alone');
    const once = conf(); go(Setup.LINUX_ALLOW);
    t.ok(/^# was 1024$/m.test(conf()) && (conf().match(/# ufw /g) || []).length === 4 && conf().includes(once.split('\n')[1]), 'run again (after a restart): what was there before is still known');
    go(Setup.LINUX_UNDO);
    const fw = fs.readFileSync(path.join(dir, 'fw'), 'utf8');
    t.ok(start() === '1024' && !fs.existsSync(path.join(dir, 'conf')) && /--permanent --remove-port=53\/udp/.test(fw) && !/remove-port=443/.test(fw) && /delete allow 53\/udp/.test(fs.readFileSync(path.join(dir, 'ufw'), 'utf8')), 'and all of it is taken back');
    // The package removed with this still on: the same, by its remove script.
    const tpl = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'linux', 'after-remove.tpl'), 'utf8').replace(/\r\n/g, '\n');
    const part = tpl.slice(tpl.indexOf(`    home=${Setup.CONF}`), tpl.indexOf('    ;;\nesac', tpl.indexOf(`home=${Setup.CONF}`)));
    go(Setup.LINUX_ALLOW); fs.writeFileSync(path.join(dir, 'fw'), ''); fs.writeFileSync(path.join(dir, 'ufw'), '');
    go(part);
    t.ok(part.length > 100 && start() === '1024' && !fs.existsSync(path.join(dir, 'conf')) && /--permanent --remove-port=53\/udp/.test(fs.readFileSync(path.join(dir, 'fw'), 'utf8')) && /delete allow 53\/udp/.test(fs.readFileSync(path.join(dir, 'ufw'), 'utf8')), 'the package removed: taken back too');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // macOS keeps the answers back until the user allows the local network.
  {
    const said = []; let seen = 0;
    const h = new H.HomeDevices({ platform: 'darwin', log: (l, m) => said.push(m), onChange: () => { seen++; } });
    h._servers.push({ close() {} }); h.here = { address: '192.168.1.20' };
    const no = Object.assign(new Error('no route'), { code: 'EHOSTUNREACH' });
    h._sent(no); h._sent(no);
    t.ok(h.status().problem.why === 'needed' && h.status().address === '192.168.1.20' && said.length === 1 && /Local Network/.test(said[0]) && seen === 1, 'macOS refuses the answers: said once, with the way to allow it');
    h._sent(null);
    t.ok(h.status().problem === null && seen === 2, 'allowed: the next answer takes it back');
    h.platform = 'linux'; h._sent(no);
    t.ok(h.status().problem === null, 'elsewhere one answer that could not leave means nothing');
  }

  console.log(`home-devices: ${t.count || ''} checks passed`);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
