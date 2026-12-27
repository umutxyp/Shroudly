'use strict';

/* A server of the kind that does not take a ClientHello in two TLS records
 * (issue #183: every Microsoft and Xbox sign-in, Outlook, the big banks),
 * for the Advanced mode labs. In one record it is a plain TLS server with
 * 256 KB to send; in two, what it does goes by the first part of the name:
 * "stall." acknowledges it and never answers, "alert." sends a fatal alert,
 * "close." closes, "reset." resets; any other name is answered all the same.
 * Prints how each ClientHello came.
 *   node tests/lab/lab-records.js <address> */

const tls = require('tls');
const net = require('net');
const path = require('path');
const fs = require('fs');

const addr = process.argv[2];
const fixture = (f) => fs.readFileSync(path.join(__dirname, '..', 'net', 'fixtures', f));
const BODY = Buffer.alloc(256 * 1024, 'x');

const inner = tls.createServer({ key: fixture('test-only-key.pem'), cert: fixture('test-only-cert.pem') }, (s) => {
  s.on('error', () => {});
  s.once('data', () => { s.write(`HTTP/1.1 200 OK\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n`); s.end(BODY); });
}).listen(0, '127.0.0.1');

/* { records, name } of a whole ClientHello, or null while it is arriving. */
function hello(b) {
  let at = 0, n = 0, body = Buffer.alloc(0);
  while (at + 5 <= b.length && b[at] === 0x16) {
    const len = b.readUInt16BE(at + 3);
    if (at + 5 + len > b.length) return null;
    body = Buffer.concat([body, b.subarray(at + 5, at + 5 + len)]);
    n++; at += 5 + len;
    if (body.length >= 4 && body.length >= 4 + body.readUIntBE(1, 3)) {
      const m = /[a-z]+\.[a-z0-9.-]*[a-z]/.exec(body.toString('latin1').slice(40));
      return { records: n, name: m ? m[0] : '' };
    }
  }
  return null;
}

net.createServer((sock) => {
  let buf = Buffer.alloc(0), up = null, over = false;
  sock.on('error', () => {});
  sock.on('close', () => { if (up) up.destroy(); });
  sock.on('data', (d) => {
    if (up) { up.write(d); return; }
    if (over) return;
    buf = Buffer.concat([buf, d]);
    const h = hello(buf);
    if (!h) return;
    const how = h.records > 1 ? h.name.split('.')[0] : '';
    console.log(`hello ${h.name} records ${h.records}`);
    if (how === 'stall') { over = true; return; }
    if (how === 'alert') { over = true; sock.end(Buffer.from([0x15, 3, 1, 0, 2, 2, 70])); return; }
    if (how === 'close') { over = true; sock.end(); return; }
    if (how === 'reset') { over = true; sock.resetAndDestroy(); return; }
    up = net.connect(inner.address().port, '127.0.0.1');
    up.on('error', () => sock.destroy());
    up.write(buf); up.pipe(sock);
  });
}).listen(443, addr, () => console.log(`lab records on ${addr}:443`));
