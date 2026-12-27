'use strict';

/* A request made for someone else (electron/share.js, "Share my
 * connection"): SOCKS5 with 0x50 in the reserved byte. The engine then
 * connects to no address of this computer or its network, given as an
 * address or as a name (only the engine knows, at the moment it connects,
 * where a name leads); the same request without the mark goes through, and
 * so does the way through a proxy of the user's own on this computer (Tor,
 * their server).
 * Also: a name with a quote, a space or a control character in it is no
 * name, wherever it comes in; it never gets into a line of the log. */

const net = require('net');
const tls = require('tls');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('./helpers');
const { socksConnect } = require(path.join(H.ROOT, 'electron', 'discord-relay.js'));

const t = H.suite('engine-public');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const reach = async (P, host, port, o) => {
  try {
    const s = await socksConnect(P, host, port, o);
    const got = await new Promise((r) => { s.once('data', (d) => r(String(d))); s.on('error', () => r('error')); s.on('close', () => r('closed')); s.write('hi'); setTimeout(() => r('silence'), 3000); });
    s.destroy();
    return got;
  } catch (e) { return 'refused'; }
};

(async () => {
  let conns = 0;
  const web = net.createServer((c) => { conns++; c.on('error', () => {}); c.once('data', () => c.end('mine')); });
  const port = await listen(web);
  for (const flags of [[], ['--auto', '--doh']]) {
    const P = await H.freePort();
    const eng = await H.startEngine(P, flags);
    const tag = flags.length ? ` (${flags.join(' ')})` : '';
    conns = 0;
    // (With encrypted DNS "localhost" is opened for nobody, as ever.)
    const own = [];
    for (const h of flags.length ? ['127.0.0.1'] : ['127.0.0.1', 'localhost']) own.push(await reach(P, h, port));
    const seen = conns;
    t.ok(own.every((x) => x === 'mine') && seen === own.length, `this computer's own programs reach what is on it (${own})${tag}`);
    const r = [];
    for (const h of ['127.0.0.1', 'localhost', '::ffff:127.0.0.1', '0.0.0.0', 'LOCALHOST.']) r.push(await reach(P, h, port, { publicOnly: true }));
    t.ok(r.every((x) => x !== 'mine') && conns === seen, `asked for someone else: never, by address or by name (${r}; ${conns - seen} connections)${tag}`);
    t.ok(eng.exited === null && await reach(P, '127.0.0.1', port) === 'mine', `... and the next request of this computer's own is not held to that${tag}`);
    eng.stop();
  }

  // Through the user's own server, which is on this computer here: where it
  // is was said by the app.
  {
    const asked = [];
    const proxy = net.createServer((c) => {
      let st = 0; c.on('error', () => {});
      c.on('data', (d) => {
        if (st === 0) { c.write(Buffer.from([5, 0])); st = 1; } else if (st === 1) { asked.push(d.subarray(5, 5 + d[4]).toString()); c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); st = 2; } else c.end('far');
      });
    });
    const pp = await listen(proxy);
    const P = await H.freePort();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-up-')), 'up');
    fs.writeFileSync(file, `socks5://127.0.0.1:${pp}\n`, { mode: 0o600 });
    const eng = await H.startEngine(P, ['--upstream-file', file]);
    const got = await reach(P, 'site.example', 80, { publicOnly: true });
    t.ok(got === 'far' && asked.join() === 'site.example', `through the user's own server on this computer: as before (${got})`);
    eng.stop(); proxy.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }

  // Names that are none.
  {
    const P = await H.freePort();
    const eng = await H.startEngine(P, ['--auto']);
    const bad = [];
    for (const h of ['a"b.example', 'a b.example', 'a\nb.example', 'a\\b.example', 'a\u007fb.example']) bad.push(await reach(P, h, 80));
    t.ok(bad.every((x) => x === 'refused'), 'a name with a quote, a space, a line end, a backslash in it: refused');
    // The same in a ClientHello: it goes on by address, and the log's lines stay lines.
    const site = tls.createServer(H.testServerOptions(), (s) => { s.on('error', () => {}); s.on('data', () => s.end('ok')); });
    const sp = await listen(site);
    const raw = await H.socks(P, '127.0.0.1', sp);
    const hello = await new Promise((resolve) => {
      const keep = net.createServer((c) => { c.once('data', (d) => { resolve(d); c.destroy(); }); c.on('error', () => {}); });
      keep.listen(0, '127.0.0.1', () => { tls.connect({ port: keep.address().port, host: '127.0.0.1', servername: 'abcdefgh.example', rejectUnauthorized: false }).on('error', () => {}); });
      setTimeout(() => keep.close(), 1000);
    });
    const at = hello.indexOf('abcdefgh.example');
    Buffer.from('ab"\n{\\gh.example').copy(hello, at);
    raw.write(hello);
    await new Promise((r) => { raw.once('data', r); raw.on('error', r); raw.on('close', r); setTimeout(r, 4000); });
    raw.destroy();
    await H.sleep(200);
    const lines = eng.out.split('\n').filter(Boolean);
    t.ok(at > 0 && eng.exited === null && lines.every((l) => { if (l[0] !== '{') return !l.includes('gh.example'); try { JSON.parse(l); return true; } catch { return false; } }), `... in a ClientHello: every line the engine writes is still one line of JSON (${lines.length})`);
    eng.stop(); site.close();
  }
  web.close();
  console.log(`engine-public: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL engine-public:', e.message); process.exit(1); });
