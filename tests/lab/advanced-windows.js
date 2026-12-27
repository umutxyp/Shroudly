'use strict';

/* The Windows Advanced mode engine on the real packet path (WinDivert, as
 * Administrator; CI's Windows runners are). There is no filter to get past
 * here, so this checks the other half: with the engine changing every
 * outgoing first request (decoy, then the real one cut in pieces), ordinary
 * HTTPS and HTTP still load in full, from several servers, the engine reports
 * that it really did act on them, and it stops cleanly, leaving the network as
 * it was.
 *
 * Each site gets up to three tries, a second apart. A server only a few hops
 * away (a CDN edge) can be reached by the decoy itself and fail that one
 * handshake; the engine then learns to send it no decoy (raw_stats counts
 * that as decoy_hurt, and the flows after it as nodecoy), so the next try
 * loads.
 *
 * UDP: the kernel filter must test payloads (raw_ready udp_match 1). A STUN
 * Binding request to a public STUN server and Discord's IP discovery request
 * (to an address of the documentation range, which nothing answers) each get
 * their decoys, and the STUN server still answers the real request; the
 * datagrams of a call (RTP) and QUIC short headers sent meanwhile never reach
 * the engine: its raw_stats count only the requests (udp_seen), the decoys
 * (udp_decoys) and the QUIC Initial it dropped (quic_dropped).
 *
 * The WinDivert driver (#56): it would stay loaded after the engine's last
 * handle closed, and an anti-cheat that looks at the loaded drivers (Riot
 * Vanguard) would refuse its game. The engine unloads it at stop, and leaves
 * it loaded only with --keep-driver 1 (another program uses it).
 *
 * DNS (the DNS gate, core/src/dnsgate.h): the app's encrypted-DNS forwarder
 * stands in on 127.0.0.1 (lab-dns.js) and knows one made-up name. Without
 * the engine a public resolver says it does not exist; with it, a program
 * asking that resolver itself (Node's own resolver, as a bot on Node does)
 * and the system's resolver (getaddrinfo, the DNS Client service) both get
 * the forwarder's address. A name the forwarder does not know still gets
 * the resolver's own answer, and every site above still loads with every
 * lookup going through the gate.
 *
 * The UDP gate (core/src/udpgate.h): the app's engine (the same program,
 * without --advanced) runs with a stand-in for the user's own server
 * (lab-socks-udp.js, which answers each datagram itself as from where it
 * went). With F.udpgate written, a datagram to an address nobody answers
 * comes back answered, as from that address, through the server; in standby
 * it does not; back from standby it does again.
 *
 *   node tests/lab/advanced-windows.js electron/tools/core/win32-x64/shroudly-core-adv.exe
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, execFileSync } = require('child_process');
const dnsNode = require('dns');
const { buildAdvancedArgs } = require(path.join(__dirname, '..', '..', 'electron', 'advanced-mode.js'));
const Udp = require('./lab-udp');

const engine = path.resolve(process.argv[2] || '');
let fails = 0;
const ok = (m) => console.log(`  ok  ${m}`);
const bad = (m) => { console.log(`FAIL  ${m}`); fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The WinDivert driver service: 'missing' (sc: 1060), else its state line.
function driverState() {
  try {
    const out = execFileSync('sc', ['query', 'WinDivert'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return ((out.match(/STATE\s*:\s*\d+\s+(\w+)/) || [])[1]) || out.trim();
  } catch (e) {
    return e.status === 1060 || /1060/.test(String(e.stdout || '')) ? 'missing' : `sc failed (${e.status})`;
  }
}

function get(url, ms = 15000) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https:') ? https : http;
    let n = 0;
    const req = lib.get(url, { headers: { 'user-agent': 'shroudly-lab', connection: 'close' }, agent: false }, (res) => {
      res.on('data', (d) => { n += d.length; });
      res.on('end', () => resolve({ status: res.statusCode, bytes: n, complete: res.complete }));
      res.on('error', (e) => resolve({ error: e.message, bytes: n }));
    });
    req.setTimeout(ms, () => req.destroy(new Error('timed out')));
    req.on('error', (e) => resolve({ error: e.message, bytes: n }));
  });
}

/* The same request through the app's engine as the system proxy sends it:
 * CONNECT to the engine, then TLS to the site inside. */
function getVia(port, url, ms = 15000) {
  const tls = require('tls');
  const u = new URL(url);
  return new Promise((resolve) => {
    let n = 0, head = '', sock = null, over = false;
    const done = (r) => { if (over) return; over = true; clearTimeout(t); if (sock) sock.destroy(); resolve(r); };
    const t = setTimeout(() => done({ error: `timed out (${(/^HTTP\/1\.[01] \d{3}/.exec(head) || ['no answer'])[0]})`, bytes: n }), ms);
    const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: `${u.hostname}:443`, agent: false });
    req.on('error', (e) => done({ error: e.message }));
    req.on('connect', (res, s) => {
      sock = s;
      if (res.statusCode !== 200) return done({ error: `CONNECT ${res.statusCode}` });
      const c = tls.connect({ socket: s, servername: u.hostname });
      let bodyAt = -1;
      c.on('secureConnect', () => c.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.hostname}\r\nUser-Agent: shroudly-lab\r\nConnection: close\r\n\r\n`));
      c.on('data', (d) => {
        if (bodyAt < 0) { head += d.toString('latin1'); bodyAt = head.indexOf('\r\n\r\n'); if (bodyAt >= 0) n = head.length - bodyAt - 4; } else n += d.length;
      });
      c.on('error', (e) => done({ error: e.code || e.message, bytes: n }));
      c.on('close', () => {
        const st = Number((/^HTTP\/1\.[01] (\d{3})/.exec(head) || [])[1]) || 0;
        done(st ? { status: st, bytes: n, complete: true } : { error: `no answer (${head.length} bytes)` });
      });
    });
    req.end();
  });
}

/* Bytes a second for one download, or null when it did not finish. A server
 * that hardly answered (an error page, refused, under 1 MB) is tried once
 * more, and said; a download that got going and then stopped is not tried
 * again: that is the engine's to answer for. */
async function speed(url, ms = 60000) {
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    const r = await get(url, ms);
    if (loaded(r)) return r.bytes / ((Date.now() - t0) / 1000);
    const why = `${r.error || `HTTP ${r.status}`}, ${r.bytes || 0} bytes`;
    console.log(`  ..  ${url}: did not finish (${why})${i ? '' : ', once more'}`);
    if (r.bytes > 1e6) return null;   /* it started: an engine stall, not the server */
  }
  return null;
}
const BIG = 'https://speed.cloudflare.com/__down?bytes=30000000';

const SITES = ['https://example.com/', 'https://www.cloudflare.com/cdn-cgi/trace', 'https://github.com/', 'https://www.wikipedia.org/', 'http://example.com/'];

const STUN = { host: 'stun.l.google.com', port: 19302 };
const NOWHERE = '192.0.2.10';   // documentation range: routed out, answered by nobody
const RTP_COUNT = 40;
const SHORT_COUNT = 10;

/* Whether the STUN server answers a Binding request (up to three tries, each
 * from a socket of its own). Resolves the number of requests sent too. */
async function stunAnswered() {
  let sent = 0;
  for (let i = 0; i < 3; i++) {
    const r = await Udp.send(STUN.host, STUN.port, 'stun', 1, 2000);
    sent += r.sent;
    if (r.answered) return { answered: true, sent };
  }
  return { answered: false, sent };
}

/* The UDP gate's lab: the stand-in server and the app's engine with it. */
const UGATE_PORT = 40010;
function startProc(cmd, args, ready, ms = 10000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const t = setTimeout(() => resolve({ p, out, ok: false }), ms);
    p.stdout.on('data', (d) => { out += d; if (ready.test(out)) { clearTimeout(t); resolve({ p, get out() { return out; }, ok: true }); } });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', () => { clearTimeout(t); resolve({ p, out, ok: false }); });
  });
}
const askUgate = () => execFileSync(process.execPath, [path.join(__dirname, 'lab-udp.js'), 'ask', NOWHERE, String(UGATE_PORT), 'stun'], { encoding: 'utf8' }).trim();

const GATE_NAME = 'gate-lab.shroudly-test.example';
const GATE_ADDR = '93.184.216.34';
const RESOLVER = '8.8.8.8';
const ask = (server, name) => execFileSync(process.execPath, [path.join(__dirname, 'lab-dns.js'), 'ask', server, name], { encoding: 'utf8' }).trim();
const lookup4 = (name) => new Promise((res) => dnsNode.lookup(name, { family: 4 }, (e, a) => res(e ? e.code : a)));

const TRIES = 3;
const loaded = (r) => !r.error && r.status < 500 && r.complete && r.bytes > 0;
const describe = (r) => r.error || `${r.status}, complete=${r.complete}, ${r.bytes} bytes`;

async function loadAll(label) {
  for (const u of SITES) {
    let r;
    const missed = [];
    for (let i = 0; i < TRIES; i++) {
      if (i) await sleep(1000);
      r = await get(u);
      if (loaded(r)) break;
      missed.push(describe(r));
    }
    const note = missed.length ? ` (after ${missed.length} failed: ${missed.join('; ')})` : '';
    if (loaded(r)) ok(`${label}: ${u} -> ${r.status}, ${r.bytes} bytes${note}`);
    else bad(`${label}: ${u} -> ${describe(r)}${note}`);
  }
}

(async () => {
  if (process.platform !== 'win32' || process.arch !== 'x64') { console.log('advanced-windows: skipped (Windows x64 only)'); return; }
  if (!fs.existsSync(engine)) { bad(`no engine at ${engine}`); process.exit(1); }
  for (const f of ['WinDivert.dll', 'WinDivert64.sys']) {
    if (!fs.existsSync(path.join(path.dirname(engine), f))) { bad(`${f} missing next to the engine`); process.exit(1); }
  }

  await loadAll('before');
  const stunBefore = await stunAnswered();
  console.log(`  ..  the STUN server ${stunBefore.answered ? 'answers' : 'does not answer'} without the engine`);

  // The forwarder standing in, and what a public resolver says without the engine.
  // On a port the system picks (one chosen here may be one Windows keeps
  // for itself that day), and only once it says it listens: a forwarder
  // that never came up used to be taken for a DNS gate that does not answer.
  let fwd = null;
  let fwdPort = 0;
  for (let tries = 0; tries < 3 && !fwdPort; tries++) {
    const p = spawn(process.execPath, [path.join(__dirname, 'lab-dns.js'), 'forwarder', '0', `${GATE_NAME}=${GATE_ADDR}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    const port = await new Promise((res) => {
      const done = (v) => { clearTimeout(timer); res(v); };
      const timer = setTimeout(() => done(0), 10000);
      p.stdout.on('data', (d) => { out += d; const m = /ready (\d+)/.exec(out); if (m) done(Number(m[1])); });
      p.on('exit', () => done(0));
    });
    if (port) { fwd = p; fwdPort = port; } else { try { p.kill(); } catch {} }
  }
  if (!fwdPort) { bad('the lab\'s own DNS forwarder did not start (three tries): nothing of the DNS gate can be tried'); process.exit(1); }
  const fwdAnswers = ask(`127.0.0.1:${fwdPort}`, GATE_NAME);
  if (fwdAnswers === GATE_ADDR) console.log(`  ..  the lab's forwarder answers on port ${fwdPort}`);
  else { bad(`the lab's own DNS forwarder on port ${fwdPort} answered ${fwdAnswers}, not ${GATE_ADDR}`); process.exit(1); }
  const gateBefore = ask(RESOLVER, GATE_NAME);
  console.log(`  ..  without the engine ${RESOLVER} says ${GATE_NAME}: ${gateBefore}`);
  // The system's resolver keeps that answer ("no such name") in its cache:
  // the engine has to empty it, or getaddrinfo below never asks again.
  const sysBefore = await lookup4(GATE_NAME);
  console.log(`  ..  without the engine the system's resolver says ${GATE_NAME}: ${sysBefore} (now in its cache)`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-adv-'));
  const status = path.join(dir, 'status.log');
  const args = buildAdvancedArgs({ fakeTtl: 4, statusFile: status, parentPid: process.pid, platform: 'win32', dnsGate: fwdPort });
  const child = spawn(engine, args, { stdio: 'ignore', windowsHide: true });
  let exited = null;
  child.on('exit', (code) => { exited = code; });
  const read = () => { try { return fs.readFileSync(status, 'utf8'); } catch { return ''; } };
  for (let i = 0; i < 150 && !/"raw_ready"/.test(read()) && exited === null; i++) await sleep(100);
  const ready = (read().match(/\{"type":"raw_ready"[^\n]*\}/) || [])[0];
  if (ready) ok(`engine up: ${ready}`);
  else { bad(`engine did not come up (exit ${exited}): ${read().slice(-600)}`); process.exit(1); }

  await loadAll('engine on');

  // DNS through the gate.
  if (/"dns_gate":1/.test(ready)) ok('the DNS gate is on (dns_gate 1)');
  else bad(`the DNS gate is not on: ${ready}`);
  if (/"dns_flushed":1/.test(ready)) ok("the system's DNS cache was emptied as the gate came on (dns_flushed 1)");
  else bad(`the system's DNS cache was not emptied: ${ready}`);
  const direct = ask(RESOLVER, GATE_NAME);
  if (direct === GATE_ADDR) ok(`a program asking ${RESOLVER} itself gets the forwarder's answer (${direct}; without the engine: ${gateBefore})`);
  else bad(`a program asking ${RESOLVER} itself got ${direct}, not ${GATE_ADDR}`);
  const sys = await lookup4(GATE_NAME);
  if (sys === GATE_ADDR) ok(`the system's resolver (getaddrinfo) gets the forwarder's answer too (${sys})`);
  else bad(`the system's resolver got ${sys}, not ${GATE_ADDR} (its cached answer from before: ${sysBefore})`);
  const other = ask(RESOLVER, 'example.com');
  if (/^\d+\.\d+\.\d+\.\d+/.test(other)) ok(`a name the forwarder does not know gets ${RESOLVER}'s own answer (${other})`);
  else bad(`a name the forwarder does not know: ${other}`);

  // UDP while the engine runs.
  if (/"udp_match":1/.test(ready)) ok('the kernel filter tests UDP payloads (udp_match 1)');
  else bad(`the kernel filter does not test UDP payloads, so a call's datagrams would go through the engine: ${ready}`);
  const stunOn = await stunAnswered();
  if (!stunBefore.answered) ok(`STUN: skipped the answer check (no answer without the engine either); ${stunOn.sent} request(s) sent`);
  else if (stunOn.answered) ok(`STUN: the server still answers the real request (${stunOn.sent} sent)`);
  else bad('STUN: the server answered without the engine, not with it');
  await Udp.send(NOWHERE, 50003, 'discovery', 1);
  const rtp = await Udp.send(NOWHERE, 50003, 'rtp', RTP_COUNT);
  const short = await Udp.send(NOWHERE, 443, 'quic-short', SHORT_COUNT);
  const qi = await Udp.send(NOWHERE, 443, 'quic-initial', 1, 2000);
  if (qi.first && (qi.first[0] & 0x80) && qi.first.length >= 5 && qi.first.readUInt32BE(1) === 0) ok('the QUIC Initial is answered with a Version Negotiation: the program takes TCP at once');
  else bad(`the QUIC Initial got no Version Negotiation back (${qi.first ? qi.first.subarray(0, 8).toString('hex') : 'nothing'})`);
  console.log(`  ..  sent ${rtp.sent} RTP datagrams and ${short.sent} QUIC short headers to ${NOWHERE}`);

  // The UDP gate.
  const before = askUgate();
  if (before === 'no answer') ok(`UDP gate: nothing answers ${NOWHERE}:${UGATE_PORT} without it`);
  else bad(`UDP gate: ${NOWHERE}:${UGATE_PORT} answered without the gate (${before})`);
  const own = await startProc(process.execPath, [path.join(__dirname, 'lab-socks-udp.js'), '127.0.0.1', '0', 'echo'], /lab socks on/);
  const ownPort = Number(((own.out.match(/lab socks on 127\.0\.0\.1:(\d+)/) || [])[1]) || 0);
  // Port 0 asks the system; the server says what it got.
  const gatePw = `lab${process.pid}${Date.now() % 100000}`;
  fs.writeFileSync(path.join(dir, 'up.txt'), `socks5://127.0.0.1:${ownPort}\n`);
  fs.writeFileSync(path.join(dir, 'gate.txt'), `gate:${gatePw}\n`);
  const mainPort = 11990;
  const main = await startProc(engine, ['--listen', '127.0.0.1', '--port', String(mainPort), '--upstream-file', path.join(dir, 'up.txt'), '--gate-auth-file', path.join(dir, 'gate.txt')], /"ready"/);
  if (own.ok && ownPort && main.ok) ok('UDP gate: the stand-in server and the app\'s engine are up');
  else bad(`UDP gate: could not start the lab (server ${own.ok} ${ownPort}, engine ${main.ok}): ${main.out.slice(-300)}`);
  fs.writeFileSync(`${status}.udpgate.tmp`, `port=${mainPort}\nuser=gate\npass=${gatePw}\nexclude=\n`);
  fs.renameSync(`${status}.udpgate.tmp`, `${status}.udpgate`);
  for (let i = 0; i < 50 && !/"type":"udpgate"/.test(read()); i++) await sleep(100);
  const gl = (read().match(/\{"type":"udpgate"[^\n]*\}/) || [])[0];
  if (/"on":1/.test(gl || '')) ok(`UDP gate: on (${gl})`);
  else bad(`UDP gate: not on (${gl || 'no line'}; ${(read().match(/\{"type":"udpgate_open"[^\n]*\}/) || [''])[0]})`);
  const through = askUgate();
  if (through.startsWith('answered ') && through.includes(`from ${NOWHERE}:${UGATE_PORT}`) && through.endsWith('echoed')) ok(`UDP gate: through the server, answered as from ${NOWHERE} (${through})`);
  else bad(`UDP gate: ${through}`);

  // Standby (2.6.87): the hook let go and the driver unloaded, the process
  // kept (a game's anti-cheat sees no driver; coming back asks nothing).
  fs.writeFileSync(`${status}.standby`, '');
  for (let i = 0; i < 100 && !/"raw_paused"/.test(read()) && exited === null; i++) await sleep(100);
  if (/"raw_paused"/.test(read()) && exited === null) ok('standby: the engine let go of the hook and is still running');
  else bad(`standby: no raw_paused (exit ${exited}): ${read().slice(-300)}`);
  const inStandby = driverState();
  if (inStandby === 'missing' || /STOPPED/i.test(inStandby)) ok(`standby: the WinDivert driver is unloaded (${inStandby === 'missing' ? 'sc query: 1060' : inStandby})`);
  else bad(`standby: the WinDivert driver is still loaded: ${inStandby}`);
  await loadAll('standby');
  const inPause = askUgate();
  if (inPause === 'no answer') ok('UDP gate, standby: the datagrams go as without the engine');
  else bad(`UDP gate, standby: ${inPause}`);
  fs.rmSync(`${status}.standby`, { force: true });
  for (let i = 0; i < 150 && !/"raw_resumed"/.test(read()) && exited === null; i++) await sleep(100);
  const resumed = (read().match(/\{"type":"raw_resumed"[^\n]*\}/) || [])[0];
  if (resumed && exited === null) ok(`back from standby, no new process: ${resumed}`);
  else bad(`not back from standby (exit ${exited}): ${read().slice(-300)}`);
  const back = driverState();
  if (/RUNNING/i.test(back)) ok('back from standby: the WinDivert driver is loaded again');
  else bad(`back from standby: the WinDivert driver is ${back}`);
  await loadAll('after standby');
  if (/"udpgate":1/.test(resumed || '')) ok('UDP gate: on again after standby');
  else bad(`UDP gate: not on after standby (${resumed})`);
  const again = askUgate();
  if (again.startsWith('answered ') && again.endsWith('echoed')) ok(`UDP gate, after standby: answered again (${again})`);
  else bad(`UDP gate, after standby: ${again}`);
  if (/"dns_gate":1/.test(resumed || '')) {
    const again = ask(RESOLVER, GATE_NAME);
    if (again === GATE_ADDR) ok(`back from standby: the DNS gate answers again (${again})`);
    else bad(`back from standby: the DNS gate gave ${again}, not ${GATE_ADDR}`);
  }

  // Standby and back as fast as it is asked for, with traffic all the while
  // (#183): one that came while the driver was being opened left a hook open
  // that nobody read, and the computer without its web.
  {
    let going = true;
    const traffic = (async () => { while (going) { await Promise.all([get(SITES[0], 4000), lookup4(GATE_NAME)]); } })();
    const n = (what) => (read().match(new RegExp(`"${what}"`, 'g')) || []).length;
    for (const d of [50, 300, 260, 600, 1100, 400]) {
      fs.writeFileSync(`${status}.standby`, '');
      await sleep(d);
      fs.rmSync(`${status}.standby`, { force: true });
      await sleep(d);
    }
    await sleep(1000);
    for (let i = 0; i < 200 && n('raw_resumed') < n('raw_paused') && exited === null; i++) await sleep(100);
    going = false;
    await traffic;
    if (exited === null && n('raw_paused') > 1 && n('raw_resumed') === n('raw_paused') && !n('raw_resume_failed')) ok(`quick standbys: let go and taken again ${n('raw_paused')} times`);
    else bad(`quick standbys: ${n('raw_paused')} let go, ${n('raw_resumed')} taken again, ${n('raw_resume_failed')} failed (exit ${exited}): ${read().slice(-400)}`);
    await loadAll('after quick standbys');
  }

  fs.writeFileSync(`${status}.stop`, '');
  for (let i = 0; i < 100 && exited === null; i++) await sleep(100);
  if (exited !== null) ok(`engine stopped by its stop file (exit ${exited})`);
  else { bad('engine did not stop within 10 s'); child.kill(); }

  // #56: the driver went with the engine.
  if (/"type":"driver","unloaded":1/.test(read())) ok('the engine unloaded the WinDivert driver at stop');
  else bad(`no driver unload reported at stop: ${read().slice(-300)}`);
  const afterStop = driverState();
  if (afterStop === 'missing') ok('the WinDivert driver service is gone after the stop (sc query: 1060)');
  else bad(`the WinDivert driver service is still there after the stop: ${afterStop}`);

  const ugs = (read().match(/\{"type":"udpgate_stats"[^\n]*\}/g) || []).pop();
  if (ugs && Number(JSON.parse(ugs).carried) >= 2 && Number(JSON.parse(ugs).replies) >= 2) ok(`UDP gate at stop: ${ugs}`);
  else bad(`UDP gate at stop: ${ugs || 'no udpgate_stats line'}`);
  if (!fs.existsSync(`${status}.udpgate`)) ok('UDP gate: its control file is removed at stop');
  else bad('UDP gate: its control file is left after the stop');
  try { main.p.stdin.end(); main.p.kill(); } catch {}
  try { own.p.kill(); } catch {}

  const stats = (read().match(/\{"type":"raw_stats"[^\n]*\}/g) || []).pop();
  console.log(`raw_stats: ${stats || '(none)'}`);
  if (stats) {
    const s = JSON.parse(stats);
    const acted = Number(s.desynced ?? s.desync ?? 0);
    if (acted > 0) ok(`the engine acted on the requests: ${stats}`);
    else bad(`the engine reports it acted on nothing: ${stats}`);
    // Two flows (the STUN requests, the discovery request), six decoys each.
    if (Number(s.udp_decoys) >= 12) ok(`decoys went ahead of the STUN and discovery requests (udp_decoys ${s.udp_decoys})`);
    else bad(`udp_decoys is ${s.udp_decoys}, expected at least 12`);
    if (Number(s.quic_dropped) >= 1) ok(`the QUIC Initial was dropped (quic_dropped ${s.quic_dropped})`);
    else bad(`quic_dropped is ${s.quic_dropped}`);
    // Handed over: the STUN requests, the discovery request and the QUIC
    // Initial (and any QUIC long header another program sent meanwhile).
    if (Number(s.udp_seen) < RTP_COUNT) ok(`the engine was handed ${s.udp_seen} UDP datagrams: the ${RTP_COUNT} RTP and ${SHORT_COUNT} short headers stayed in the kernel`);
    else bad(`the engine was handed ${s.udp_seen} UDP datagrams: a call's datagrams went through it`);
    if (Number(s.dns_answered) >= 2) ok(`the gate answered ${s.dns_answered} DNS questions and sent ${s.dns_passed} on`);
    else bad(`dns_answered is ${s.dns_answered}`);
    if (Number(s.dns_passed) >= 1) ok('and sent on those the forwarder did not know');
    else bad(`dns_passed is ${s.dns_passed}`);
  } else {
    bad('no raw_stats line when the engine stopped');
  }

  await loadAll('after stop');

  // Standby asked for before it began: up, with no driver, then as asked.
  {
    const st = path.join(dir, 'status-early.log');
    fs.writeFileSync(`${st}.standby`, '');
    const ch = spawn(engine, buildAdvancedArgs({ fakeTtl: 4, statusFile: st, parentPid: process.pid, platform: 'win32' }), { stdio: 'ignore', windowsHide: true });
    let ex = null;
    ch.on('exit', (code) => { ex = code; });
    const rd = () => { try { return fs.readFileSync(st, 'utf8'); } catch { return ''; } };
    for (let i = 0; i < 150 && !/"raw_paused"/.test(rd()) && ex === null; i++) await sleep(100);
    // Either way round: seen before the driver was opened, or right after.
    for (let i = 0; i < 50 && driverState() !== 'missing'; i++) await sleep(100);
    if (/"raw_ready"/.test(rd()) && /"raw_paused"/.test(rd()) && driverState() === 'missing') ok('begun on standby: up, and no driver');
    else bad(`begun on standby (exit ${ex}, driver ${driverState()}): ${rd().slice(-400)}`);
    fs.rmSync(`${st}.standby`, { force: true });
    for (let i = 0; i < 150 && !/"raw_resumed"/.test(rd()) && ex === null; i++) await sleep(100);
    if (/"raw_resumed"/.test(rd()) && /RUNNING/i.test(driverState())) ok('and the driver once the standby is over');
    else bad(`begun on standby, then let on (exit ${ex}, driver ${driverState()}): ${rd().slice(-400)}`);
    await loadAll('begun on standby, then let on');
    fs.writeFileSync(`${st}.stop`, '');
    for (let i = 0; i < 100 && ex === null; i++) await sleep(100);
    if (ex === null) { bad('begun on standby: did not stop'); ch.kill(); }
  }
  try { execFileSync('ipconfig', ['/flushdns'], { stdio: 'ignore' }); } catch {}
  const after = ask(RESOLVER, GATE_NAME);
  if (after !== GATE_ADDR) ok(`after stop, ${RESOLVER}'s own answer again (${after})`);
  else bad(`after stop, still the forwarder's answer from ${RESOLVER}`);
  fwd.kill();

  // The TLS record split (tlsrec), on by default on Windows since 2.7.2. A
  // program's own connections get it; the app's engine (the proxy browsers go
  // through) keeps exactly what it sent: in 2.6.29 its connections were grown
  // a second time and nearly every site through Shroudly failed.
  {
    const before = await speed(BIG);
    const st = path.join(dir, 'status-tlsrec.log');
    // Every connection (--tlsrec 2), so that any site shows it; the app's own
    // way, only where it is needed, comes after this.
    const all = buildAdvancedArgs({ fakeTtl: 4, statusFile: st, parentPid: process.pid, platform: 'win32', opts: { tlsrec: true } });
    all[all.indexOf('--tlsrec') + 1] = '2';
    const ch = spawn(engine, all,
      { stdio: 'ignore', windowsHide: true });
    let ex = null;
    ch.on('exit', (code) => { ex = code; });
    const rd = () => { try { return fs.readFileSync(st, 'utf8'); } catch { return ''; } };
    for (let i = 0; i < 150 && !/"raw_ready"/.test(rd()) && ex === null; i++) await sleep(100);
    if (/"raw_ready"[^\n]*"tlsrec":2/.test(rd())) {
      ok('tlsrec: on');
      await loadAll('tlsrec, a program of its own');
      const after = await speed(BIG);
      if (after == null) bad('tlsrec: a 30 MB download did not finish');
      else console.log(`  ..  tlsrec: a 30 MB download at ${(after / 1e6).toFixed(1)} MB/s (without the engine ${before ? (before / 1e6).toFixed(1) : '?'} MB/s)`);
      // Through the app's engine: relaying as it is (none, a site that works
      // plainly: the one the packet layer would grow, were it not told whose
      // connection it is), with the cut it uses by default, and with its own
      // record split (a first segment without the whole name: never grown).
      for (const strat of ['none', 'split(sni)', 'tlsrec(sni_mid)']) {
        const port = 41000 + strat.length;
        const px = await startProc(engine, ['--listen', '127.0.0.1', '--port', String(port), '--strategy', strat], /"ready"/);
        if (!px.ok) { bad(`tlsrec: the app's engine (${strat}) did not start: ${px.out.slice(-300)}`); try { px.p.kill(); } catch {} continue; }
        for (const u of SITES.filter((x) => x.startsWith('https:'))) {
          let r; const missed = [];
          for (let i = 0; i < TRIES; i++) {
            if (i) await sleep(1000);
            r = await getVia(port, u);
            if (loaded(r)) break;
            missed.push(describe(r));
          }
          const note = missed.length ? ` (after ${missed.length} failed: ${missed.join('; ')})` : '';
          if (loaded(r)) ok(`tlsrec, through the app's engine (${strat}): ${u} -> ${r.status}, ${r.bytes} bytes${note}`);
          else bad(`tlsrec, through the app's engine (${strat}): ${u} -> ${describe(r)}${note}`);
        }
        // Since 2.7.3 a download through the app's engine does not come up to
        // the packet layer at all (only grown connections' packets do).
        if (strat === 'none') {
          // A server that hardly answered is asked once more (as speed()).
          let t0 = Date.now();
          let r = await getVia(port, BIG, 90000);
          if (!(loaded(r) && r.bytes >= 29e6) && !(r.bytes > 1e6)) {
            console.log(`  ..  30 MB through the app's engine: ${describe(r)}, ${r.bytes || 0} bytes, once more`);
            t0 = Date.now(); r = await getVia(port, BIG, 90000);
          }
          if (loaded(r) && r.bytes >= 29e6) ok(`tlsrec: 30 MB through the app's engine at ${(r.bytes / ((Date.now() - t0) / 1000) / 1e6).toFixed(1)} MB/s`);
          else bad(`tlsrec: 30 MB through the app's engine: ${describe(r)}, ${r.bytes || 0} bytes`);
        }
        try { px.p.stdin.end(); px.p.kill(); } catch {}
      }
      fs.writeFileSync(`${st}.stop`, '');
      for (let i = 0; i < 100 && ex === null; i++) await sleep(100);
      const line = (rd().match(/\{"type":"raw_stats"[^\n]*\}/g) || []).pop();
      if (line) {
        const x = JSON.parse(line);
        console.log(`  ..  tlsrec at stop: ${line}`);
        if (Number(x.grown) >= 3) ok(`tlsrec: a program's own connections were split (grown ${x.grown})`);
        else bad(`tlsrec: too few connections split (grown ${x.grown})`);
        if (Number(x.grow_own) >= 1) ok(`tlsrec: the app's engine's connections were left as it sent them (grow_own ${x.grow_own})`);
        else bad(`tlsrec: the app's engine's connections were not told apart (grow_own ${x.grow_own})`);
        // 4 HTTPS sites and the download, directly: grown; none of the
        // engine's 13 may be: the 5 it sent whole (none) are counted in
        // grow_own, the 8 it cut itself would be grown beyond the 5. Windows'
        // own programs connect meanwhile too (2 on 2026-12-26): those are
        // desynced as well, beyond the 19 there are without them.
        const others = Math.max(1, Number(x.desynced) - 19);
        if (Number(x.grow_own) >= 5 && Number(x.grown) <= 5 + Math.min(others, 7)) ok(`tlsrec: none of the engine's connections grown (grown ${x.grown}, grow_own ${x.grow_own}, desynced ${x.desynced})`);
        else bad(`tlsrec: the engine's connections were grown too (grown ${x.grown}, grow_own ${x.grow_own}, desynced ${x.desynced})`);
        // Two 30 MB downloads went by (one directly, grown; one through the
        // engine): the main hook was handed requests and handshakes only, and
        // the grown one's segments came up on the grown connections' hook.
        if (Number(x.tcp_seen) < 6000) ok(`tlsrec: the main hook was handed ${x.tcp_seen} TCP segments, not the downloads`);
        else bad(`tlsrec: the main hook was handed ${x.tcp_seen} TCP segments: downloads went through it`);
        if (Number(x.grow_seen) >= 10000) ok(`tlsrec: the grown download's ${x.grow_seen} segments came up on its own hook`);
        else bad(`tlsrec: only ${x.grow_seen} segments on the grown connections' hook`);
      } else bad(`tlsrec: no raw_stats at stop: ${rd().slice(-300)}`);
    } else {
      bad(`tlsrec: the engine did not come up with it (exit ${ex}): ${rd().slice(-300)}`);
      try { ch.kill(); } catch {}
    }
  }

  // As the app starts it: a record is cut in two only for a name that needs
  // it. These servers do not take two (issue #183: 2.7.2 to 2.7.21 left every
  // program outside the proxy without its Microsoft and Xbox sign-in, Outlook
  // and Windows Update), and Discord, which networks block, does.
  {
    const ONE = ['login.live.com', 'login.microsoftonline.com', 'xsts.auth.xboxlive.com', 'user.auth.xboxlive.com', 'outlook.office365.com', 'fe3.delivery.mp.microsoft.com'];
    const TWO = ['discord.com', 'gateway.discord.gg'];
    const shake = (name) => new Promise((res) => {
      const t0 = Date.now();
      dnsNode.lookup(name, { family: 4 }, (e, a) => {
        if (e) { res({ why: e.code }); return; }
        const s = require('tls').connect({ host: a, port: 443, servername: name });
        const end = (o) => { s.destroy(); res(o); };
        s.on('secureConnect', () => end({ ok: true, ms: Date.now() - t0 }));
        // Its certificate came and is of an authority Node does not know
        // (Windows Update's is Microsoft's own): it answered, which is all
        // that is asked here.
        s.on('error', (x) => end(/CERT|UNABLE_TO_/.test(x.code || '') ? { ok: true, ms: Date.now() - t0 } : { why: x.code || x.message }));
        s.setTimeout(6000, () => end({ why: 'no answer in 6 s' }));
      });
    });
    const before = {};
    for (const n of [...ONE, ...TWO]) before[n] = await shake(n);
    const st = path.join(dir, 'status-needed.log');
    const ch = spawn(engine, buildAdvancedArgs({ fakeTtl: 4, statusFile: st, parentPid: process.pid, platform: 'win32', opts: { tlsrec: true } }),
      { stdio: 'ignore', windowsHide: true });
    let ex = null;
    ch.on('exit', (code) => { ex = code; });
    const rd = () => { try { return fs.readFileSync(st, 'utf8'); } catch { return ''; } };
    for (let i = 0; i < 150 && !/"raw_ready"/.test(rd()) && ex === null; i++) await sleep(100);
    if (/"raw_ready"[^\n]*"tlsrec":1/.test(rd())) {
      for (const n of [...ONE, ...TWO]) {
        if (!before[n].ok) { console.log(`  ..  only where needed: ${n} does not answer here without the engine either (${before[n].why})`); continue; }
        let r = await shake(n), lost = '';
        // A packet lost on the runner's own line, not two connections' in a row.
        if (!r.ok) { lost = `, after one that failed (${r.why})`; await sleep(1000); r = await shake(n); }
        if (r.ok) ok(`only where needed: ${n} answers a program of its own (${r.ms} ms${lost})`);
        else bad(`only where needed: ${n}: ${r.why}`);
      }
      fs.writeFileSync(`${st}.stop`, '');
      for (let i = 0; i < 100 && ex === null; i++) await sleep(100);
      const line = (rd().match(/\{"type":"raw_stats"[^\n]*\}/g) || []).pop();
      console.log(`  ..  only where needed, at stop: ${line}`);
      const x = line ? JSON.parse(line) : {};
      if (Number(x.grown) >= 1 && Number(x.grown) <= 4) ok(`only where needed: Discord's went in two records, nothing else's (grown ${x.grown})`);
      else bad(`only where needed: grown ${x.grown}`);
      if (Number(x.rec_refused) === 0) ok('only where needed: no name was sent in two for nothing');
      else bad(`only where needed: rec_refused ${x.rec_refused}`);
    } else {
      bad(`only where needed: the engine did not come up (exit ${ex}): ${rd().slice(-300)}`);
      try { ch.kill(); } catch {}
    }
  }

  // ...and with --keep-driver 1 (another program uses it) it stays loaded.
  const status2 = path.join(dir, 'status-keep.log');
  const child2 = spawn(engine, buildAdvancedArgs({ fakeTtl: 4, statusFile: status2, parentPid: process.pid, platform: 'win32', opts: { keepDriver: true } }),
    { stdio: 'ignore', windowsHide: true });
  let exited2 = null;
  child2.on('exit', (code) => { exited2 = code; });
  const read2 = () => { try { return fs.readFileSync(status2, 'utf8'); } catch { return ''; } };
  for (let i = 0; i < 150 && !/"raw_ready"/.test(read2()) && exited2 === null; i++) await sleep(100);
  if (/"raw_ready"/.test(read2())) {
    fs.writeFileSync(`${status2}.stop`, '');
    for (let i = 0; i < 100 && exited2 === null; i++) await sleep(100);
    const kept = driverState();
    if (kept === 'RUNNING' && !/"type":"driver"/.test(read2())) ok('with --keep-driver 1 the driver stays loaded for the other program');
    else bad(`with --keep-driver 1 the driver is ${kept} after the stop: ${read2().slice(-300)}`);
  } else {
    bad(`the --keep-driver run did not come up (exit ${exited2}): ${read2().slice(-300)}`);
    child2.kill();
  }
  try { execFileSync('sc', ['stop', 'WinDivert'], { stdio: 'ignore' }); } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
  if (fails) { console.log(`advanced-windows: ${fails} failed`); process.exit(1); }
  console.log('advanced-windows: all passed');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
