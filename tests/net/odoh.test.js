'use strict';

/* Oblivious DoH (electron/odoh.js, issue #126). HPKE against RFC 9180's own
 * test vector (A.1.1: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM,
 * base mode); an ODoH question and answer both ways with a target made here;
 * an answer changed on the way, or for another question, is refused; the
 * target's configs read, unknown suites passed over. Then the user's DNS
 * setting with the "odoh" kind (custom-dns.js) against a relay and a target
 * on this computer: answered, the relay never sees the name asked, the
 * target's key fetched once, a dead relay followed by the next one. (Checked
 * by hand against Cloudflare's and crypto.sx's targets through Fastly's
 * relay when it was written.) */

const http2 = require('http2');
const crypto = require('crypto');
const path = require('path');
const { ROOT, suite, testServerOptions } = require('./helpers');
const O = require(path.join(ROOT, 'electron', 'odoh.js'));
const C = require(path.join(ROOT, 'electron', 'custom-dns.js'));
const { buildQuery } = require(path.join(ROOT, 'electron', 'doh-forwarder.js'));

const t = suite('odoh');
const H = (x) => Buffer.from(x, 'hex');
const h = O._hpke;

function answer(q, ip) {
  const head = Buffer.from(q.subarray(0, 12));
  head[2] = 0x81; head[3] = 0x80;
  head.writeUInt16BE(1, 6);
  const rr = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ip.split('.').map(Number)]);
  return Buffer.concat([head, q.subarray(12), rr]);
}
const readBody = (st) => new Promise((r) => { const c = []; st.on('data', (d) => c.push(d)); st.on('end', () => r(Buffer.concat(c))); });
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

(async () => {
  // ── HPKE, RFC 9180 A.1.1 ──
  const skE = h.privateFromRaw(H('52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736'));
  const pkE = h.rawPublic(crypto.createPublicKey(skE));
  const skR = h.privateFromRaw(H('4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8'));
  const pkR = h.rawPublic(crypto.createPublicKey(skR));
  t.ok(pkE.toString('hex') === '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431'
    && pkR.toString('hex') === '3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d', 'X25519: the vector\'s public keys from its private ones');
  const info = H('4f6465206f6e2061204772656369616e2055726e');
  const s = h.setupSender(pkR, info, { privateKey: skE, pub: pkE });
  t.ok(s.ks.key.toString('hex') === '4531685d41d65f03dc48f6b8302c05b0' && s.ks.nonce.toString('hex') === '56d890e5accaaf011cff4b7d'
    && s.ks.exporter.toString('hex') === '45ff1c2e220db587171952c0592d5f5ebe103f1561a2614e38f2ffd47e99e3f8', 'HPKE key schedule: key, base nonce and exporter secret as in RFC 9180');
  const ct = h.seal(s.ks.key, s.ks.nonce, H('436f756e742d30'), H('4265617574792069732074727574682c20747275746820626561757479'));
  t.ok(ct.toString('hex') === 'f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a', 'HPKE: the first message sealed as in RFC 9180');
  const r = h.setupReceiver(s.enc, skR, pkR, info);
  t.ok(r.key.equals(s.ks.key) && h.open(r.key, r.nonce, H('436f756e742d30'), ct).toString() === 'Beauty is truth, truth beauty', 'HPKE: the receiver opens it');

  // ── ODoH both ways ──
  const keys = O.generateKeyPair();
  const cfg = O.parseConfigs(O.makeConfigs(keys.pub));
  t.ok(cfg && cfg.pub.equals(keys.pub) && cfg.keyId.length === 32, 'the target\'s configs read: its key and key id');
  const other = Buffer.concat([Buffer.from([0, 0x2a]), Buffer.from([0xff, 0x01, 0, 0x28]), Buffer.from([0, 0x11, 0, 1, 0, 1, 0, 32]), Buffer.alloc(32)]);
  const mixed = Buffer.concat([other.subarray(2), O.makeConfigs(keys.pub).subarray(2)]);
  const both = Buffer.concat([Buffer.from([mixed.length >> 8, mixed.length & 255]), mixed]);
  t.ok(O.parseConfigs(both) && O.parseConfigs(both).pub.equals(keys.pub) && O.parseConfigs(Buffer.alloc(1)) === null, 'a config of another version or suite is passed over, nonsense gives none');
  const dns = buildQuery('blocked.example', 1);
  const q = O.encryptQuery(cfg, dns);
  t.ok(!q.body.includes(Buffer.from('blocked')) && (q.body.length - 3 - 32 - 2 - 32 - 16) % 128 === 0, 'the question is encrypted, padded to 128 bytes');
  const at = O.targetOpen(q.body, keys);
  t.ok(at.dns.equals(dns), 'the target reads the question');
  const resp = at.answer(answer(dns, '203.0.113.7'));
  t.ok(C.firstA(q.decrypt(resp)) === '203.0.113.7', 'and the client reads the target\'s answer');
  const bad = Buffer.from(resp); bad[bad.length - 1] ^= 1;
  let refused = 0;
  try { q.decrypt(bad); } catch { refused++; }
  const q2 = O.encryptQuery(cfg, dns);
  try { q2.decrypt(resp); } catch { refused++; }
  try { O.targetOpen(O.encryptQuery(O.parseConfigs(O.makeConfigs(O.generateKeyPair().pub)), dns).body, keys); } catch { refused++; }
  t.ok(refused === 3, 'refused: an answer changed on the way, an answer to another question, a question for another key');

  // ── the DNS setting, kind "odoh", against a relay and a target here ──
  const tgt = O.generateKeyPair();
  let configsAsked = 0; const relaySaw = []; let targetAsked = 0;
  const target = http2.createSecureServer({ ...testServerOptions(), allowHTTP1: false });
  target.on('stream', async (st, hd) => {
    const body = await readBody(st);
    if (hd[':method'] === 'GET' && hd[':path'] === '/.well-known/odohconfigs') { configsAsked++; st.respond({ ':status': 200 }); st.end(O.makeConfigs(tgt.pub)); return; }
    if (hd[':path'] !== '/dns-query' || hd['content-type'] !== O.CONTENT_TYPE) { st.respond({ ':status': 400 }); st.end(); return; }
    targetAsked++;
    const op = O.targetOpen(body, tgt);
    st.respond({ ':status': 200, 'content-type': O.CONTENT_TYPE }); st.end(op.answer(answer(op.dns, '198.51.100.9')));
  });
  const targetPort = await listen(target);
  // The relay: passes the body on to the target it is told, as it is.
  const relay = http2.createSecureServer({ ...testServerOptions(), allowHTTP1: false });
  relay.on('stream', async (st, hd) => {
    const body = await readBody(st);
    const u = new URL(`https://x${hd[':path']}`);
    relaySaw.push({ path: u.pathname, target: u.searchParams.get('targethost'), tpath: u.searchParams.get('targetpath'), body });
    const [host, port] = u.searchParams.get('targethost').split(':');
    const c = http2.connect(`https://127.0.0.1:${port}`, { ca: testServerOptions().cert, servername: host, checkServerIdentity: () => undefined });
    c.on('error', () => {});
    const req = c.request({ ':method': 'POST', ':path': u.searchParams.get('targetpath'), 'content-type': hd['content-type'] });
    req.end(body);
    req.on('response', (rh) => { readBody(req).then((b) => { st.respond({ ':status': rh[':status'], 'content-type': O.CONTENT_TYPE }); st.end(b); c.close(); }); });
  });
  const relayPort = await listen(relay);
  const ca = testServerOptions().cert;
  const boot = async (name) => (name === 'test.local' ? '127.0.0.1' : null);
  try {
    const spec = C.parse('odoh', `https://test.local:${targetPort}/dns-query https://test.local:${relayPort}/proxy`);
    t.ok(spec.kind === 'odoh' && spec.target === 'test.local' && spec.targetPort === targetPort && spec.port === relayPort && spec.given,
      'typed: the target and the relay, each with its port');
    t.ok(C.parse('odoh', 'odoh.cloudflare-dns.com').relays.length >= 2 && C.parse('odoh', 'odoh.cloudflare-dns.com').host === new URL(C.ODOH_RELAYS[0]).hostname
      && C.parse('odoh', '1.1.1.1').error === 'host' && C.parse('odoh', 'a b c').error === 'url' && C.parse('odoh', 'x.y http://r/proxy').error === 'url',
    'a target alone takes the built-in relays; an address, three words, a relay not over https refused');
    t.ok(/^odoh:\/\/odoh\.cloudflare-dns\.com via /.test(C.shown(C.parse('odoh', 'odoh.cloudflare-dns.com'))), 'shown as the target and the relay');
    const d = new C.CustomDns(spec, { bootstrap: boot, ca });
    const a1 = await d.query(buildQuery('www.example.org', 1));
    const a2 = await d.query(buildQuery('second.example.org', 28));
    t.ok(C.firstA(a1) === '198.51.100.9' && a2.length > 12, 'answered through the relay by the target');
    t.ok(relaySaw.length === 2 && relaySaw.every((x) => x.path === '/proxy' && x.target === `test.local:${targetPort}` && x.tpath === '/dns-query'),
      'the relay was asked to pass each question to the target (targethost, targetpath)');
    t.ok(relaySaw.every((x) => !x.body.includes(Buffer.from('example'))), 'the relay never saw a name asked');
    t.ok(configsAsked === 1 && targetAsked === 2, 'the target\'s key fetched once, then kept');
    d.close();
    // A dead relay first: its question fails, the next one goes through the next relay.
    const gone = http2.createSecureServer(testServerOptions()); const gonePort = await listen(gone); await new Promise((res) => gone.close(res));
    const spec2 = { ...spec, host: 'test.local', port: gonePort, relays: [`https://test.local:${gonePort}/proxy`, `https://test.local:${relayPort}/proxy`], given: false };
    const d2 = new C.CustomDns(spec2, { bootstrap: boot, ca });
    let first = null;
    try { await d2.query(buildQuery('a.example.org', 1)); } catch (e) { first = e.code || e.message; }
    const a3 = await d2.query(buildQuery('b.example.org', 1));
    t.ok(first && C.firstA(a3) === '198.51.100.9', `a relay that does not answer (${first}): the next one takes the next question`);
    d2.close();
  } finally {
    target.close(); relay.close();
  }
  console.log(`odoh: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
