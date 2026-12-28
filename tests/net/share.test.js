'use strict';

/* "Share my connection" (electron/share.js) and the router's way in
 * (electron/upnp.js):
 *   - on: a Shadowsocks link per way in (the internet's first, where the
 *     router opened one; this network's), which Shroudly's own client and
 *     any other takes; a site opened through it goes through the engine
 *   - never this computer or its network: a private address, a local name,
 *     or a name that leads to one is refused
 *   - a new link: the old one stops working at once
 *   - off: the port closed, the router's way in taken away
 *   - a port another program took: another one, kept
 *   - UPnP against a stand-in router: the mapping asked for this computer's
 *     address, the router's internet address; a provider's shared address
 *     is not taken for one on the internet; a router that takes only
 *     mappings without an end; the mapping taken away */

const http = require('http');
const net = require('net');
const path = require('path');
const H = require('./helpers');

const { Share, localName, directConnect } = require(path.join(H.ROOT, 'electron', 'share.js'));
const UPnP = require(path.join(H.ROOT, 'electron', 'upnp.js'));
const SS = require(path.join(H.ROOT, 'electron', 'shadowsocks.js'));
const Own = require(path.join(H.ROOT, 'electron', 'own-server.js'));
const t = H.suite('share');
const listening = (s) => new Promise((r) => (s.listening ? r() : s.once('listening', r)));

async function through(link, host, port) {
  const p = Own.parseLink(link);
  const c = await SS.startClient({ server: '127.0.0.1', port: p.port, method: p.method, password: p.password });
  let out = '';
  try {
    const s = await H.socks(c.port, host, port);
    out = await new Promise((resolve) => {
      let got = '';
      s.on('data', (d) => { got += d; });
      s.on('close', () => resolve(got));
      s.on('error', () => resolve(got));
      s.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
      setTimeout(() => { s.destroy(); resolve(got); }, 2500);
    });
  } catch { out = 'refused'; }
  c.close();
  return out;
}

(async () => {
  const web = net.createServer((c) => { c.on('error', () => {}); c.once('data', () => c.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok')); }).listen(0, '127.0.0.1');
  await listening(web);
  const mem = {};
  let ownAddrs = [];
  const store = { get: (k) => mem[k], set: (k, v) => { mem[k] = v; } };
  const logs = [];
  const dialed = [];
  const told = [];
  const lookedUp = [];
  const upnpCalls = [];
  const share = new Share({
    store,
    log: (l, m) => logs.push(m),
    socksPort: () => 10808,
    bindHost: '127.0.0.1',
    lan: () => ['192.168.1.5'],
    own: () => ownAddrs,
    lookup: async (h) => { lookedUp.push(h); return (h === 'evil.example' ? ['93.184.216.34', '192.168.1.1'] : ['93.184.216.34']); },
    // The engine stands in: every site is the local one.
    connectVia: (sp, host, port, o) => { if (host === 'evil.example') return Promise.reject(new Error('the engine refused it')); dialed.push(`${sp} ${host}:${port}`); told.push(!!(o && o.publicOnly)); return new Promise((res, rej) => { const s = net.connect(web.address().port, '127.0.0.1', () => res(s)); s.once('error', rej); }); },
    upnp: {
      map: async ({ port }) => { upnpCalls.push(`map ${port}`); return { ok: true, port, external: '5.6.7.8', reachable: true, svc: {} }; },
      unmap: async (m) => { upnpCalls.push(`unmap ${m && m.port}`); },
    },
  });

  t.ok(share.status().on === false && !mem.share, 'off until turned on: nothing listening, nothing made');
  await share.start();
  await H.sleep(100);
  const st = share.status();
  const port = mem.share.port;
  t.ok(st.on && st.port === port && st.links.length === 2 && st.links[0].where === 'internet' && st.links[0].address === '5.6.7.8'
    && st.links[1].where === 'network' && st.links[1].address === '192.168.1.5' && upnpCalls[0] === `map ${port}`,
  `on: a link for the internet (the router opened a way in) and one for this network (${st.links.map((l) => l.where).join(', ')})`);
  const p = Own.parseLink(st.links[1].link);
  t.ok(p.ok && p.kind === 'ss' && p.method === 'aes-256-gcm' && p.password === mem.share.password && p.host === '192.168.1.5' && p.port === port,
    'the link is a Shadowsocks link any app takes (AES-256-GCM, native in Electron and Android), with the password kept for it');
  const local = st.links[1].link.replace('192.168.1.5', '127.0.0.1');
  const ok = await through(local, 'blocked.example', 443);
  t.ok(/^HTTP\/1\.1 200 OK/.test(ok) && dialed[0] === '10808 blocked.example:443', `a site through the share goes through the engine, by name (${dialed[0]})`);
  t.ok(logs.includes(`Sharing this connection: on (port ${port})`) && logs.includes(`Sharing: the router forwards port ${port} (internet address 5.6.7.8)`)
    && !logs.some((l) => l.includes('blocked.example') || l.includes(mem.share.password)), 'the log says it is on and how, never who or where to, nor the password');

  // A computer with an address on the internet itself (no router): a link for it too.
  ownAddrs = ['203.0.113.9'];
  const direct = share.status().links.filter((l) => l.where === 'internet').map((l) => l.address);
  ownAddrs = [];
  t.ok(direct.includes('203.0.113.9') && direct.includes('5.6.7.8'), `an address of its own on the internet: a link for it too (${direct.join(', ')})`);

  // Never this computer or its network.
  const before = dialed.length;
  const r = [];
  for (const target of ['127.0.0.1', '192.168.1.1', '10.0.0.1', 'router.local', 'localhost', 'evil.example', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']) r.push(await through(local, target, 80));
  t.ok(r.every((x) => !/200 OK/.test(x)) && dialed.length === before, 'a private address, a local name, or a name that leads to one: refused, never dialed');
  t.ok(told.length === 1 && told.every(Boolean) && lookedUp.length === 0, 'the engine is told it is someone else\'s request, and the network\'s DNS is not shown the name');
  // Protection off: the name is looked up here, and only those addresses used.
  {
    const off = new Share({ store: { get: () => null, set: () => {} }, lookup: async (h) => (h === 'evil.example' ? ['93.184.216.34', '192.168.1.1'] : []) });
    const why = [];
    for (const h of ['evil.example', 'nobody.example']) { try { await off.dial(h, 80); why.push('reached'); } catch (e) { why.push(e.message); } }
    t.ok(why.join() === 'a name for a local address,a name with no address', `protection off: a name that leads here, or nowhere, is refused before anything is connected (${why.join('; ')})`);
  }
  {
    // A server that speaks first (SSH, mail), its words in the same packet as
    // the engine's "connected": they were thrown away before anyone listened,
    // and both ends waited for each other.
    const { socksConnect } = require(path.join(H.ROOT, 'electron', 'discord-relay.js'));
    const engine = net.createServer((c) => {
      let greeted = false; c.on('error', () => {});
      c.on('data', () => {
        if (!greeted) { greeted = true; c.write(Buffer.from([5, 0])); return; }
        c.end(Buffer.concat([Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 22]), Buffer.from('SSH-2.0-first')]));
      });
    });
    engine.listen(0, '127.0.0.1'); await listening(engine);
    const alone = await socksConnect(engine.address().port, 'ssh.example', 22);
    await H.sleep(50);                   // whoever asked for it may be a moment away
    const words = await new Promise((res) => { let got = ''; alone.on('data', (d) => { got += d; }); alone.on('close', () => res(got)); setTimeout(() => res(got), 4000).unref(); });
    t.ok(words === 'SSH-2.0-first', `a server that speaks first: its words are kept until they are read (${words || 'nothing'})`);
    const method = 'aes-256-gcm'; const password = 'test-only';
    const server = await SS.startServer({ host: '127.0.0.1', port: 0, method, password, dial: (h, p) => socksConnect(engine.address().port, h, p, { publicOnly: true }) });
    const client = await SS.startClient({ server: '127.0.0.1', port: server.port, method, password });
    const s = await H.socks(client.port, 'ssh.example', 22);
    const shared = await new Promise((res) => { let got = ''; s.on('data', (d) => { got += d; if (got.length >= 13) res(got); }); s.on('close', () => res(got)); s.on('error', () => res(got)); s.write('SSH-2.0-client'); setTimeout(() => res(got), 4000).unref(); });
    s.destroy(); client.close(); server.close(); engine.close();
    t.ok(shared === 'SSH-2.0-first', `the same through a shared connection (${shared || 'nothing'})`);
  }
  t.ok(localName('printer') && localName('nas.lan') && localName('x.home.arpa') && !localName('example.com'), 'local names told from sites');

  // A new link: the old one stops working.
  const oldLink = local;
  await share.newLink();
  const fresh = share.status().links.find((l) => l.where === 'network').link.replace('192.168.1.5', '127.0.0.1');
  const oldTry = await through(oldLink, 'a.example', 443);
  const newTry = await through(fresh, 'a.example', 443);
  t.ok(fresh !== oldLink && !/200 OK/.test(oldTry) && /^HTTP\/1\.1 200 OK/.test(newTry), 'a new link: the old one stops working at once, the new one works');

  // Off.
  await share.stop();
  let closed = false;
  try { await new Promise((res, rej) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); res(); }); s.once('error', rej); }); } catch { closed = true; }
  t.ok(closed && share.status().on === false && upnpCalls.includes(`unmap ${port}`) && logs.includes('Sharing this connection: off'), 'off: the port closed, the router\'s way in taken away');

  // A port another program took: another one, kept.
  const taken = net.createServer().listen(port, '127.0.0.1');
  await listening(taken);
  await share.start();
  t.ok(share.on && mem.share.port !== port && share.status().port === mem.share.port, `its port taken: another one, kept (${port} → ${mem.share.port})`);
  await share.stop();
  taken.close();

  // A port Windows keeps for itself (Hyper-V's ranges): refused with EACCES,
  // another one, kept.
  const kept = mem.share.port;
  const realStart = SS.startServer;
  SS.startServer = (o) => {
    SS.startServer = realStart;
    const e = new Error(`listen EACCES: permission denied 127.0.0.1:${o.port}`); e.code = 'EACCES';
    return Promise.reject(e);
  };
  await share.start();
  t.ok(share.on && mem.share.port !== kept && share.status().port === mem.share.port && SS.startServer === realStart,
    `a port Windows reserved (EACCES): another one, kept (${kept} → ${mem.share.port})`);
  await share.stop();

  // UPnP against a stand-in router.
  const asked = [];
  let external = '5.6.7.8';
  let onlyForever = false;
  const igd = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method === 'GET') {
        res.end('<?xml version="1.0"?><root><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service>'
          + '<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></serviceList></device></root>');
        return;
      }
      const action = (/#(\w+)"/.exec(req.headers.soapaction || '') || [])[1];
      asked.push({ action, path: req.url, body });
      if (action === 'AddPortMapping' && onlyForever && !/<NewLeaseDuration>0</.test(body)) {
        res.statusCode = 500;
        res.end('<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>725</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>');
        return;
      }
      res.end(action === 'GetExternalIPAddress' ? `<s:Envelope><s:Body><u:R><NewExternalIPAddress>${external}</NewExternalIPAddress></u:R></s:Body></s:Envelope>` : '<s:Envelope/>');
    });
  }).listen(0, '127.0.0.1');
  await listening(igd);
  const location = `http://127.0.0.1:${igd.address().port}/desc.xml`;
  const m = await UPnP.map({ port: 34567, location });
  const add = asked.find((a) => a.action === 'AddPortMapping');
  t.ok(m.ok && m.reachable && m.external === '5.6.7.8' && add && add.path === '/ctl/IPConn' && /<NewInternalClient>127\.0\.0\.1</.test(add.body)
    && /<NewExternalPort>34567</.test(add.body) && /<NewProtocol>TCP</.test(add.body), 'UPnP: port 34567 forwarded to this computer, and the router\'s internet address');
  await UPnP.unmap(m);
  t.ok(asked.some((a) => a.action === 'DeletePortMapping' && /<NewExternalPort>34567</.test(a.body)), 'UPnP: the mapping taken away');
  external = '100.72.10.4';
  const cg = await UPnP.map({ port: 34568, location });
  t.ok(cg.ok && cg.reachable === false, 'UPnP: a provider\'s shared address (100.64.0.0/10) is not taken for one on the internet');
  external = '5.6.7.8';
  onlyForever = true;
  asked.length = 0;
  const forever = await UPnP.map({ port: 34569, location });
  t.ok(forever.ok && asked.filter((a) => a.action === 'AddPortMapping').length === 2, 'UPnP: a router that takes only mappings without an end (725): asked again so');
  const none = await UPnP.map({ port: 1, location: 'http://127.0.0.1:1/x.xml' });
  t.ok(!none.ok && typeof none.why === 'string', `UPnP: no router: said why (${none.why})`);
  t.ok(UPnP.privateAddress('192.168.0.1') && UPnP.privateAddress('100.64.0.1') && UPnP.privateAddress('fd00::1') && UPnP.privateAddress('0:0:0:0:0:0:0:1')
    && UPnP.privateAddress('::ffff:10.0.0.1') && !UPnP.privateAddress('5.6.7.8') && !UPnP.privateAddress('2001:4860::8888')
    && ['64:ff9b::7f00:1', '64:ff9b:1::1', '2002:7f00:1::', '2002:a00:1::1', '2002::1', '::7f00:1', 'ff02::1', '239.1.2.3', '240.0.0.1'].every((a) => UPnP.privateAddress(a))
    && ['64:ff9b::808:808', '2002:808:808::1', '::ffff:8.8.8.8'].every((a) => !UPnP.privateAddress(a)),
    'private addresses told from the internet\'s');
  // Whoever answers the search on the network names the addresses that are asked.
  const D = UPnP.deviceUrl;
  t.ok(D('http://192.168.1.1:5000/d.xml') === 'http://192.168.1.1:5000/d.xml' && D('http://[fe80::1]:80/d.xml') !== null && D('http://203.0.113.1/d.xml', '203.0.113.1') !== null
    && ['http://127.0.0.1:8080/x', 'http://localhost/x', 'http://0.0.0.0/x', 'http://[::1]/x', 'http://8.8.8.8/x', 'http://router.example/x', 'https://192.168.1.1/x', 'file:///etc/hosts', 'nonsense'].every((u) => D(u) === null)
    && D('/ctl/IPConn', '192.168.1.1', 'http://192.168.1.1:5000/d.xml') === 'http://192.168.1.1:5000/ctl/IPConn' && D('http://127.0.0.1:631/', '192.168.1.1', 'http://192.168.1.1:5000/') === null,
    'UPnP: only devices on the network are asked, never this computer or a site');
  // Protection off: the address that was looked at is the one dialed.
  const seen = await new Promise((res) => {
    const s = net.createServer((c) => { res(true); c.destroy(); }).listen(0, '127.0.0.1', () => {
      directConnect('no-such-name.example', s.address().port, ['127.0.0.1']).then((c) => c.destroy(), () => res(false)).finally(() => s.close());
    });
  });
  t.ok(seen, 'a name is dialed at the address that was looked at, and not asked for again');
  igd.close();
  web.close();
  console.log(`share: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
