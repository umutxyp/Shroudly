'use strict';

/* The Tauri build's Snowflake proxy (snowflake-proxy/, the Tor Project's own
 * proxy library) driven by electron/snowflake.js, against stand-ins on this
 * computer for Tor's broker and relay, so nothing leaves it:
 *   - its flags: the app's settings, Tor's relay rule ending in "$", no STUN
 *     or probe of anyone's when the test gives none
 *   - a relay that cannot be reached: "unreachable", said once in the log
 *   - a relay that answers and a broker that has nobody yet: "waiting"
 *   - turned off: the proxy ends (its standard input closed)
 * Without the built proxy (scripts/build-snowflake.js; SHROUDLY_SNOWFLAKE_BIN
 * names one) only the flags are checked. */

const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const Snowflake = require(path.join(ROOT, 'electron', 'snowflake.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const t = suite('snowflake-proxy');
  const real = Snowflake.proxyArgs(Snowflake.pageConfig());
  const flag = (a, f) => a[a.indexOf(f) + 1];
  t.ok(flag(real, '-broker') === 'https://snowflake-broker.torproject.net/' && flag(real, '-relay') === 'wss://snowflake.torproject.net/'
    && flag(real, '-relay-pattern') === 'snowflake.torproject.net$' && flag(real, '-stun') === 'stun:stun.l.google.com:19302'
    && flag(real, '-probe') === 'https://snowflake-broker.torproject.net:8443/probe' && flag(real, '-poll') === '60000ms' && !real.includes('-allow-non-tls-relay'),
  'the proxy gets the page\'s settings: Tor\'s broker, relay, rule ("$" ended), STUN, probe, a poll a minute; TLS relays only');
  const testCfg = Snowflake.pageConfig({ test: { broker: 'http://127.0.0.1:5/', relay: 'ws://127.0.0.1:6/', relayPattern: '^127.0.0.1', pollMs: 300 } });
  const ta = Snowflake.proxyArgs(testCfg);
  t.ok(flag(ta, '-relay-pattern') === '^127.0.0.1$' && flag(ta, '-stun') === 'stun:127.0.0.1:9' && flag(ta, '-probe') === 'http://127.0.0.1:9/probe'
    && flag(ta, '-poll') === '2000ms' && ta.includes('-allow-non-tls-relay') && ta.includes('-allow-private-relay'),
  '…the test\'s stand-ins: nothing of anyone else\'s asked, a plain local relay allowed only then');
  const bin = process.env.SHROUDLY_SNOWFLAKE_BIN || Snowflake.proxyBinary({ dir: path.join(ROOT, 'electron') });
  t.ok(Snowflake.proxyBinary({ dir: '/r/app.asar/electron', platform: 'win32', arch: 'arm64', exists: (f) => f === path.join('/r/app.asar.unpacked/electron', 'tools', 'snowflake', 'win32-arm64', 'shroudly-snowflake.exe') }),
    'found beside the engines, outside the app archive');
  if (!bin) { console.log('  --  no built proxy here (scripts/build-snowflake.js): not run'); console.log(`snowflake-proxy: ${t.count} passed`); return; }

  // Tor's broker: nobody to help yet. Its relay: a WebSocket that answers.
  let polls = 0;
  const broker = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.url === '/proxy') polls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ Status: 'no match' }));
    });
  });
  const relay = http.createServer((req, res) => { res.writeHead(400); res.end(); });
  relay.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {});
    setTimeout(() => socket.destroy(), 500);
  });
  await Promise.all([broker, relay].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));

  const run = async (relayUrl, until, ms) => {
    const logs = [];
    const store = { get: () => null, set: () => {} };
    const sf = new Snowflake({ store, log: (l, m) => logs.push(`${l} ${m}`), test: { broker: `http://127.0.0.1:${broker.address().port}/`, relay: relayUrl, relayPattern: '^127.0.0.1', pollMs: 2000 } });
    sf.proxyBinary = () => bin;
    const prev = process.env.SHROUDLY_SHELL;
    process.env.SHROUDLY_SHELL = 'tauri';
    try {
      await sf.start();
      for (let i = 0; i < ms / 200 && !until(sf.status()); i++) await sleep(200);
      const st = sf.status();
      const child = sf.child;
      await sf.stop();
      let gone = false;
      if (child) { for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await sleep(100); gone = child.exitCode !== null || child.signalCode !== null; }
      return { st, logs, gone, hadChild: !!child };
    } finally { if (prev === undefined) delete process.env.SHROUDLY_SHELL; else process.env.SHROUDLY_SHELL = prev; }
  };

  const dead = await run('ws://127.0.0.1:9/', (s) => s.state === 'unreachable', 20000);
  t.ok(dead.hadChild && dead.st.on && dead.st.state === 'unreachable' && dead.logs.filter((l) => /does not answer/.test(l)).length === 1,
    `a relay that cannot be reached: "unreachable", said once (${dead.st.state}; ${dead.logs.join(' | ')})`);
  t.ok(dead.gone, '…and turned off, the proxy ends');

  const ok = await run(`ws://127.0.0.1:${relay.address().port}/`, (s) => s.state === 'waiting', 30000);
  t.ok(ok.st.state === 'waiting' && polls > 0 && ok.st.now === 0 && ok.st.total === 0,
    `a relay that answers and a broker with nobody yet: "waiting" (${ok.st.state}, ${polls} polls; ${ok.logs.join(' | ')})`);
  t.ok(ok.gone && ok.logs.some((l) => /: on \(a Snowflake proxy for Tor\)/.test(l)) && ok.logs.some((l) => /: off$/.test(l)), '…said on and off in the log, and ended when turned off');

  broker.close(); relay.close();
  console.log(`snowflake-proxy: ${t.count} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
