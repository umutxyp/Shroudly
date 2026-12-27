'use strict';

/* Datagrams through the user's own server (--upstream-file, SOCKS5): an
 * association's datagrams go through the server's own UDP ASSOCIATE, as
 * they came (header and all, a name left for the server to look up), and
 * what its relay sends back reaches the client as it is. Calls and games
 * then leave from the server: where a network blocks calls but not
 * messages (WhatsApp in the UAE), they work through a server abroad.
 *
 *  - a datagram to a name goes to the server's relay, the name unresolved;
 *    the reply comes back to the client headed with its source;
 *  - a STUN binding request goes through the server too (straight, it was
 *    dropped: its answer would tell this device's own address);
 *  - the relay's "0.0.0.0" means the server's own address;
 *  - a destination on the local network still goes straight;
 *  - a server that turns UDP ASSOCIATE down: said once (upstream_udp ok 0),
 *    and datagrams go as before (a LAN one still arrives);
 *  - user name and password are given for the association as for streams;
 *  - a server that takes it and never answers one datagram (20 over 10 s):
 *    said once (ok 0, "silent"), and datagrams go as before;
 *  - Advanced mode's UDP gate (--gate-auth-file): known by its own user and
 *    password, offered alone; its datagrams go through the server or
 *    nowhere (never straight out, where the gate would take them again);
 *    a plain client offering both methods is taken as before. */

const net = require('net');
const os = require('os');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const t = H.suite('engine-udp-upstream');
const BUF = { sendBufferSize: 1 << 20, recvBufferSize: 1 << 20 };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-udpup-'));
const file = (n, text) => { const p = path.join(tmp, n); fs.writeFileSync(p, text); return p; };

function header(host, port) {
  const a = net.isIPv4(host) ? Buffer.from([1, ...host.split('.').map(Number)])
    : Buffer.concat([Buffer.from([3, host.length]), Buffer.from(host)]);
  return Buffer.concat([Buffer.from([0, 0, 0]), a, Buffer.from([port >> 8, port & 255])]);
}

function parse(m) {
  if (m.length < 4) return null;
  let off; let host;
  if (m[3] === 1) { host = [...m.subarray(4, 8)].join('.'); off = 8; }
  else if (m[3] === 3) { host = m.subarray(5, 5 + m[4]).toString(); off = 5 + m[4]; }
  else return null;
  return { frag: m[2], atyp: m[3], host, port: m.readUInt16BE(off), data: m.subarray(off + 2) };
}

/* A SOCKS5 server of the user's own. udp: whether it takes UDP ASSOCIATE
 * (its relay answers each datagram with "echo:" and the payload, headed as
 * it came); auth: [user, pass] it asks for. Records what reached the relay. */
function ownServer({ udp = true, auth = null, silent = false, relayAt = null } = {}) {
  const got = []; const asked = [];
  const srv = net.createServer((c) => {
    let b = Buffer.alloc(0); let st = 0; let relay = null;
    c.on('error', () => {});
    c.on('close', () => { if (relay) try { relay.close(); } catch {} });
    c.on('data', (d) => {
      b = Buffer.concat([b, d]);
      for (;;) {
        if (st === 0) {
          if (b.length < 2 || b.length < 2 + b[1]) return;
          const methods = [...b.subarray(2, 2 + b[1])];
          b = b.subarray(2 + b[1]);
          if (auth) { if (!methods.includes(2)) { c.end(Buffer.from([5, 0xff])); return; } c.write(Buffer.from([5, 2])); st = 1; }
          else { c.write(Buffer.from([5, 0])); st = 2; }
        } else if (st === 1) {
          if (b.length < 2) return;
          const ul = b[1]; if (b.length < 3 + ul) return;
          const pl = b[2 + ul]; if (b.length < 3 + ul + pl) return;
          const u = b.subarray(2, 2 + ul).toString(); const p = b.subarray(3 + ul, 3 + ul + pl).toString();
          b = b.subarray(3 + ul + pl);
          const ok = u === auth[0] && p === auth[1];
          c.write(Buffer.from([1, ok ? 0 : 1]));
          if (!ok) { c.end(); return; }
          st = 2;
        } else if (st === 2) {
          if (b.length < 10) return;
          const cmd = b[1];
          asked.push(cmd);
          b = b.subarray(10);
          st = 3;
          if (cmd !== 3 || !udp) { c.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
          relay = dgram.createSocket({ type: 'udp4', ...BUF });
          relay.on('error', () => {});
          relay.on('message', (m, from) => {
            const h = parse(m);
            if (!h || h.frag !== 0) return;
            got.push({ ...h, data: h.data.toString('latin1'), from: from.address });
            if (silent) return;
            const hl = m.length - h.data.length;
            relay.send(Buffer.concat([m.subarray(0, hl), Buffer.from('echo:'), h.data]), from.port, from.address);
          });
          relay.bind(0, relayAt || '127.0.0.1', () => {
            const port = relay.address().port;
            // 0.0.0.0, as most servers say: "my own address"; or the
            // address named (a relay elsewhere than the control connection).
            const a = relayAt ? relayAt.split('.').map(Number) : [0, 0, 0, 0];
            c.write(Buffer.from([5, 0, 0, 1, ...a, port >> 8, port & 255]));
          });
        } else return;
      }
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, got, asked, port: srv.address().port, close: () => srv.close() })));
}

/* gate: [user, pass] offered as Advanced mode's UDP gate does (method 2
 * alone); methods: what a plain client offers. */
function associate(P, { gate = null, methods = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const ctl = net.connect(P, '127.0.0.1');
    let st = 0; let b = Buffer.alloc(0);
    ctl.once('error', reject);
    ctl.on('close', () => { if (st < 3) resolve({ ctl, rep: -1, port: 0, method: b[1] }); });
    ctl.on('connect', () => ctl.write(gate ? Buffer.from([5, 1, 2]) : Buffer.from([5, methods.length, ...methods])));
    ctl.on('data', (d) => {
      b = Buffer.concat([b, d]);
      if (st === 0 && b.length >= 2) {
        const m = b[1];
        b = b.subarray(2);
        if (m === 2 && gate) { st = 1; ctl.write(Buffer.concat([Buffer.from([1, gate[0].length]), Buffer.from(gate[0]), Buffer.from([gate[1].length]), Buffer.from(gate[1])])); }
        else if (m === 0) { st = 2; ctl.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])); }
        else { st = 3; resolve({ ctl, rep: -1, port: 0, method: m }); }
      }
      if (st === 1 && b.length >= 2) { const ok = b[1] === 0; b = b.subarray(2); if (!ok) { st = 3; resolve({ ctl, rep: -2, port: 0 }); return; } st = 2; ctl.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])); }
      if (st === 2 && b.length >= 10) { st = 3; resolve({ ctl, rep: b[1], port: b.readUInt16BE(8) }); }
    });
  });
}

function client() {
  const s = dgram.createSocket({ type: 'udp4', ...BUF });
  const c = { s, msgs: [], close: () => { try { s.close(); } catch {} } };
  s.on('message', (m) => c.msgs.push(m));
  s.on('error', () => {});
  return new Promise((resolve) => s.bind(0, '127.0.0.1', () => resolve(c)));
}

async function roundTrip(c, relayPort, host, port, payload, ms = 4000) {
  const n = c.msgs.length;
  c.s.send(Buffer.concat([header(host, port), payload]), relayPort, '127.0.0.1');
  for (let w = 0; w < ms && c.msgs.length === n; w += 20) await H.sleep(20);
  return c.msgs.length > n ? parse(c.msgs[n]) : null;
}

const ifaces = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal);
const LAN4 = (ifaces.find((i) => i.family === 'IPv4' || i.family === 4) || {}).address || null;

function lanEcho() {
  if (!LAN4) return Promise.resolve(null);
  const s = dgram.createSocket({ type: 'udp4', ...BUF });
  const e = { got: 0, close: () => { try { s.close(); } catch {} } };
  s.on('message', (m, from) => { e.got++; s.send(m, from.port, from.address); });
  s.on('error', () => {});
  return new Promise((resolve) => s.bind(0, LAN4, () => { e.port = s.address().port; resolve(e); }));
}

const stun = () => {
  const m = Buffer.alloc(20);
  m.writeUInt16BE(0x0001, 0); m.writeUInt16BE(0, 2); m.writeUInt32BE(0x2112a442, 4);
  for (let i = 8; i < 20; i++) m[i] = i;
  return m;
};

(async () => {
  // Taken: datagrams go through the server.
  {
    const own = await ownServer();
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('own.txt', `socks5://127.0.0.1:${own.port}\n`)]);
    const a = await associate(P);
    t.ok(a.rep === 0, 'the association is given with a server of the user\'s own set');
    const c = await client();
    const r = await roundTrip(c, a.port, 'voice.example', 3478, Buffer.from('hello'));
    t.ok(own.asked.includes(3), 'the engine asked the server for UDP ASSOCIATE');
    t.ok(own.got.length === 1 && own.got[0].atyp === 3 && own.got[0].host === 'voice.example' && own.got[0].port === 3478 && own.got[0].data === 'hello',
      'a datagram to a name reached the server\'s relay as it came, the name left for the server');
    t.ok(own.got[0].from === '127.0.0.1', 'the relay\'s 0.0.0.0 was taken as the server\'s own address');
    t.ok(r && r.frag === 0 && r.host === 'voice.example' && r.port === 3478 && r.data.toString() === 'echo:hello',
      'the relay\'s reply reached the client headed with its source');
    await H.sleep(200);
    t.ok(eng.out.includes('"type":"upstream_udp","ok":1'), 'said once that the server carries datagrams');

    const r2 = await roundTrip(c, a.port, '198.51.100.9', 3478, stun());
    t.ok(own.got.length === 2 && own.got[1].host === '198.51.100.9' && own.got[1].data.length === 20,
      'a STUN binding request goes through the server (straight, it was dropped)');
    t.ok(r2 && r2.data.subarray(0, 5).toString() === 'echo:', 'and its answer comes back');

    for (let i = 0; i < 5; i++) await roundTrip(c, a.port, 'game.example', 7777, Buffer.from(`p${i}`), 2000);
    t.ok(own.asked.filter((x) => x === 3).length === 1, 'one association with the server carries every datagram of the client\'s');

    const lan = await lanEcho();
    if (lan) {
      const r3 = await roundTrip(c, a.port, LAN4, lan.port, Buffer.from('lan'));
      t.ok(lan.got === 1 && r3 && r3.data.toString() === 'lan' && !own.got.some((g) => g.data === 'lan'),
        'a destination on the local network still goes straight, not through the server');
      lan.close();
    } else console.log('  --  no LAN IPv4 address here: the local-network check is skipped');

    c.close(); a.ctl.destroy(); eng.stop(); own.close();
  }

  // With a user name and password.
  {
    const own = await ownServer({ auth: ['ali', 'p@ss'] });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('auth.txt', `socks5://ali:p@ss@127.0.0.1:${own.port}\n`)]);
    const a = await associate(P);
    const c = await client();
    const r = await roundTrip(c, a.port, 'voice.example', 3478, Buffer.from('hi'));
    t.ok(own.got.length === 1 && r && r.data.toString() === 'echo:hi', 'the user name and password are given for the association too');
    c.close(); a.ctl.destroy(); eng.stop(); own.close();
  }

  // Turned down: as before.
  {
    const own = await ownServer({ udp: false });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('noudp.txt', `socks5://127.0.0.1:${own.port}\n`)]);
    const a = await associate(P);
    const c = await client();
    await roundTrip(c, a.port, 'voice.example', 3478, Buffer.from('x'), 1500);
    await H.sleep(200);
    t.ok(own.asked.includes(3) && own.got.length === 0, 'a server that turns UDP ASSOCIATE down gets no datagram');
    t.ok((eng.out.match(/"type":"upstream_udp","ok":0/g) || []).length === 1, 'said once that the server takes no datagrams');
    await roundTrip(c, a.port, 'voice.example', 3479, Buffer.from('y'), 1000);
    t.ok(own.asked.filter((x) => x === 3).length === 1, 'and not asked again in this run');
    const lan = await lanEcho();
    if (lan) {
      const r = await roundTrip(c, a.port, LAN4, lan.port, Buffer.from('still'));
      t.ok(r && r.data.toString() === 'still', 'datagrams go as before (a LAN one still arrives)');
      lan.close();
    }
    c.close(); a.ctl.destroy(); eng.stop(); own.close();
  }

  // Taken, then silent: as before.
  {
    const own = await ownServer({ silent: true });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('silent.txt', `socks5://127.0.0.1:${own.port}\n`)]);
    const a = await associate(P);
    const c = await client();
    for (let i = 0; i < 24; i++) { c.s.send(Buffer.concat([header('voice.example', 3478), Buffer.from(`s${i}`)]), a.port, '127.0.0.1'); await H.sleep(480); }
    await H.sleep(300);
    t.ok((eng.out.match(/"type":"upstream_udp","ok":0,"why":"silent"/g) || []).length === 1, 'a server whose relay never answers is said once to be silent');
    const n = own.got.length;
    t.ok(n >= 20 && n < 24, 'datagrams went to it until then');
    for (let i = 0; i < 3; i++) { c.s.send(Buffer.concat([header('voice.example', 3478), Buffer.from(`t${i}`)]), a.port, '127.0.0.1'); await H.sleep(50); }
    await H.sleep(300);
    t.ok(own.got.length === n, 'and none after');
    c.close(); a.ctl.destroy(); eng.stop(); own.close();
  }

  // Advanced mode's UDP gate.
  {
    const own = await ownServer({ udp: false });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('gate-up.txt', `socks5://127.0.0.1:${own.port}\n`),
      '--gate-auth-file', file('gate.txt', 'gate:s3cret\n')]);
    const bad = await associate(P, { gate: ['gate', 'wrong'] });
    t.ok(bad.rep === -2, 'the gate with a wrong password is refused');
    bad.ctl.destroy();
    const plain = await associate(P, { methods: [0, 2] });
    t.ok(plain.rep === 0, 'a plain client offering both methods is taken without a password, as before');
    plain.ctl.destroy();
    const g = await associate(P, { gate: ['gate', 's3cret'] });
    t.ok(g.rep === 0, 'the gate, with its own user and password, has its association');
    const lan = await lanEcho();
    if (lan) {
      const c = await client();
      await roundTrip(c, g.port, LAN4, lan.port, Buffer.from('never-direct'), 800);
      await roundTrip(c, g.port, 'voice.example', 3478, Buffer.from('no-server'), 800);
      t.ok(lan.got === 0 && own.got.length === 0, 'the gate\'s datagrams never go straight out (a server without UDP: dropped)');
      // A plain client's still go straight, as before.
      const pa = await associate(P);
      const r = await roundTrip(c, pa.port, LAN4, lan.port, Buffer.from('plain'));
      t.ok(r && r.data.toString() === 'plain', 'a plain client\'s LAN datagram still goes straight');
      pa.ctl.destroy(); c.close(); lan.close();
    }
    g.ctl.destroy(); eng.stop(); own.close();
  }
  {
    const own = await ownServer();
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('gate-up2.txt', `socks5://127.0.0.1:${own.port}\n`),
      '--gate-auth-file', file('gate2.txt', 'gate:s3cret\n')]);
    const g = await associate(P, { gate: ['gate', 's3cret'] });
    const c = await client();
    const r = await roundTrip(c, g.port, '198.51.100.7', 3478, Buffer.from('via'));
    t.ok(own.got.length === 1 && own.got[0].host === '198.51.100.7' && r && r.data.toString() === 'echo:via',
      'the gate\'s datagrams go through a server that carries UDP');
    // A game going on: every datagram answered, so nothing is said of it
    // (udp_mute, core/src/engine.c).
    for (let i = 0; i < 15; i++) {
      c.s.send(Buffer.concat([header('198.51.100.7', 3478), Buffer.from(`tick ${i}`)]), g.port, '127.0.0.1');
      await H.sleep(400);
    }
    await H.sleep(1100);
    t.ok(own.got.length === 16 && !/"type":"udp_mute"/.test(eng.out), `a game its server answers is not called silent (${own.got.length} went through)`);
    c.close(); g.ctl.destroy(); eng.stop(); own.close();
  }
  // A relay elsewhere than the server's own address (not this computer's):
  // said once, so the app has Advanced mode's gate leave it alone.
  if (LAN4) {
    const own = await ownServer({ relayAt: LAN4 });
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--upstream-file', file('gate-up3.txt', `socks5://127.0.0.1:${own.port}\n`),
      '--gate-auth-file', file('gate3.txt', 'gate:s3cret\n')]);
    const pa = await associate(P);
    const c = await client();
    const r = await roundTrip(c, pa.port, '198.51.100.7', 3478, Buffer.from('first'));
    t.ok(r && r.data.toString() === 'echo:first', 'a relay elsewhere carries the datagrams');
    const relayLines = eng.out.match(/"type":"upstream_relay","addr":"[^"]*"/g) || [];
    t.ok(relayLines.length === 1 && relayLines[0].includes(`"addr":"${LAN4}"`), `the relay's address is said once (${relayLines.join(' ')})`);
    // (That the gate's datagrams to it are never carried again is tried in
    // tests/lab/advanced-lab.sh, where the relay is on the internet: here
    // it is on the local network, whose datagrams the gate never sends.)
    const r2 = await roundTrip(c, pa.port, '198.51.100.8', 3478, Buffer.from('again'));
    t.ok(r2 && r2.data.toString() === 'echo:again' && (eng.out.match(/"type":"upstream_relay"/g) || []).length === 1, 'and the relay is not said again');
    c.close(); pa.ctl.destroy(); eng.stop(); own.close();
  } else console.log('  --  no LAN IPv4 address here: the relay-elsewhere check is skipped');
  {
    const P = await H.freePort();
    let exited = null;
    try { await H.startEngine(P, ['--gate-auth-file', file('gate-bad.txt', 'no colon here\n')]); } catch (e) { exited = e.message; }
    t.ok(exited && /exited/.test(exited), 'an unusable gate file stops the engine');
  }

  console.log(`engine-udp-upstream: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
