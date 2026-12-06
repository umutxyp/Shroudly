'use strict';

/* The user's own server for the UDP gate lab (advanced-lab.sh): a SOCKS5
 * server that takes UDP ASSOCIATE only, and relays each datagram to where its
 * header says, and the answers back, headed with where they came from.
 *
 *   node tests/lab/lab-socks-udp.js <address> <port> [echo]
 *     prints "lab socks on <address>:<port>", then one line per datagram
 *     relayed: "out <host>:<port> <length>" / "in <host>:<port> <length>".
 *     With echo, it answers each datagram itself, with "echo:" and what it
 *     carried, headed as from where it went (advanced-windows.js: no machine
 *     there to answer, nothing to filter). */

const net = require('net');
const dgram = require('dgram');

const [address, portArg, mode] = process.argv.slice(2);

function parse(m) {
  if (m.length < 10 || m[2] !== 0 || m[3] !== 1) return null;   /* IPv4 only, whole */
  return { host: [...m.subarray(4, 8)].join('.'), port: m.readUInt16BE(8), data: m.subarray(10) };
}

const srv = net.createServer((c) => {
  let b = Buffer.alloc(0); let st = 0; let relay = null; let client = null;
  c.on('error', () => {});
  c.on('close', () => { if (relay) try { relay.close(); } catch {} });
  c.on('data', (d) => {
    b = Buffer.concat([b, d]);
    if (st === 0) {
      if (b.length < 2 || b.length < 2 + b[1]) return;
      b = b.subarray(2 + b[1]);
      c.write(Buffer.from([5, 0]));
      st = 1;
    }
    if (st === 1) {
      if (b.length < 10) return;
      const cmd = b[1];
      b = b.subarray(10);
      st = 2;
      if (cmd !== 3) { c.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
      relay = dgram.createSocket('udp4');
      relay.on('error', () => {});
      relay.on('message', (m, from) => {
        if (!client || (from.address === client.address && from.port === client.port)) {
          const h = parse(m);
          if (!h) return;
          client = { address: from.address, port: from.port };
          console.log(`out ${h.host}:${h.port} ${h.data.length}`);
          if (mode === 'echo') relay.send(Buffer.concat([m.subarray(0, 10), Buffer.from('echo:'), h.data]), from.port, from.address);
          else relay.send(h.data, h.port, h.host);
          return;
        }
        console.log(`in ${from.address}:${from.port} ${m.length}`);
        const head = Buffer.from([0, 0, 0, 1, ...from.address.split('.').map(Number), from.port >> 8, from.port & 255]);
        relay.send(Buffer.concat([head, m]), client.port, client.address);
      });
      relay.bind(0, address, () => {
        const p = relay.address().port;
        const a = address.split('.').map(Number);
        c.write(Buffer.from([5, 0, 0, 1, ...a, p >> 8, p & 255]));
      });
    }
  });
});
srv.listen(Number(portArg), address, () => console.log(`lab socks on ${address}:${srv.address().port}`));
