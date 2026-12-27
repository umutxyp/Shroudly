'use strict';

/* A connection that is closed one side at a time, for the Advanced mode lab
 * (tests/lab/advanced-lab.sh): the client sends a real ClientHello, then
 * UP_BYTES more, and says it is finished (FIN); only then does the server
 * send DOWN_BYTES back. With tlsrec the ClientHello grows by five bytes, so
 * every later segment, both ways and after the FIN too, must be shifted for
 * the two ends to stay in step, and with packets lost on the way the
 * selective acknowledgements as well.
 *   node tests/lab/lab-half.js serve <address>
 *   node tests/lab/lab-half.js ask <address> <name> [timeout ms]
 * The bytes are numbered, so a missing, doubled or shifted one is seen. */

const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const UP_BYTES = 600 * 1000;
const DOWN_BYTES = 1500 * 1000;
const [what, addr, name = 'www.allowed.lab', ms = '40000'] = process.argv.slice(2);

const numbered = (bytes, salt) => {
  const b = Buffer.alloc(bytes);
  for (let i = 0; i + 4 <= bytes; i += 4) b.writeUInt32BE((i / 4 + salt) >>> 0, i);
  return b;
};
const sum = (b) => crypto.createHash('sha256').update(b).digest('hex');

if (what === 'serve') {
  net.createServer({ allowHalfOpen: true }, (sock) => {
    const parts = [];
    sock.on('error', () => {});
    sock.on('data', (d) => parts.push(d));
    sock.on('end', () => {
      const all = Buffer.concat(parts);
      const good = all.length > UP_BYTES && sum(all.subarray(all.length - UP_BYTES)) === sum(numbered(UP_BYTES, 7));
      console.log(`half ${sock.remotePort}: ${all.length} bytes, ${good ? 'right' : 'WRONG'}, records ${records(all)}`);
      sock.write(good ? 'good' : 'bad!');
      sock.end(numbered(DOWN_BYTES, 99));
    });
  }).listen(443, addr, () => console.log(`lab half on ${addr}:443`));
  return;
}

/* How many TLS records the first message came in (2: split on the way). */
function records(b) {
  let n = 0, at = 0, body = 0, want = -1;
  while (at + 5 <= b.length && b[at] === 0x16) {
    const len = b.readUInt16BE(at + 3);
    if (want < 0) want = b.readUIntBE(at + 6, 3) + 4;
    n++; body += len; at += 5 + len;
    if (body >= want) break;
  }
  return n;
}

/* A real ClientHello with the name in it, as this Node's TLS writes it (one
 * key share, so that it fits one packet). */
function hello(cb) {
  const srv = net.createServer((s) => {
    s.on('error', () => {});
    s.once('data', (d) => { s.destroy(); srv.close(); cb(d); });
  }).listen(0, '127.0.0.1', () => {
    tls.connect({ host: '127.0.0.1', port: srv.address().port, servername: name, rejectUnauthorized: false, ecdhCurve: 'X25519' }).on('error', () => {});
  });
}

const t0 = Date.now();
const done = (ok, why) => { console.log(`${ok ? 'loaded' : 'failed'} half-closed ${name}: ${why} (${Date.now() - t0} ms)`); process.exit(ok ? 0 : 1); };
hello((ch) => {
  const parts = [];
  let got = 0;
  const sock = net.connect({ host: addr, port: 443, allowHalfOpen: true }, () => {
    sock.setNoDelay(true);
    sock.write(ch);
    // Apart from the ClientHello, as a program's next message is.
    setTimeout(() => sock.end(numbered(UP_BYTES, 7)), 300);
  });
  sock.on('data', (d) => { parts.push(d); got += d.length; });
  sock.on('error', (e) => done(false, `${e.code || e.message} after ${got} bytes`));
  sock.on('end', () => {
    const all = Buffer.concat(parts);
    if (all.subarray(0, 4).toString() !== 'good') return done(false, `the server got other bytes than were sent (${all.subarray(0, 4)})`);
    if (all.length !== DOWN_BYTES + 4 || sum(all.subarray(4)) !== sum(numbered(DOWN_BYTES, 99))) return done(false, `${all.length} bytes, not the ones sent`);
    done(true, `${all.length} bytes after the client had finished`);
  });
  setTimeout(() => done(false, `timed out after ${got} bytes`), Number(ms));
});
