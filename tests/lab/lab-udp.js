'use strict';

/* UDP for the Advanced mode labs (advanced-lab.sh, advanced-windows.js): the
 * datagrams a call starts with, and the ones it is made of.
 *
 *   node tests/lab/lab-udp.js serve <address> <port>...
 *     one line per datagram, in the order they arrive:
 *     "<port> <length> <first four bytes in hex>"
 *   node tests/lab/lab-udp.js send <address> <port> <kind> [count]
 *     count datagrams of one kind, all from one socket (one flow), in order.
 *   node tests/lab/lab-udp.js echo <address> <port>
 *     answers each datagram with "echo:" and what it carried, from where it
 *     went; one line per datagram: "<port> <length> from <address>"
 *   node tests/lab/lab-udp.js ask <address> <port> <kind>
 *     one datagram, then the answer: "answered <length> from <address>:<port>"
 *     or "no answer" (within 3 s)
 *
 *   node tests/lab/lab-udp.js stun-serve <address> <port> [judge]
 *     a STUN server: answers binding requests, and only those; one line per
 *     datagram: "<port> <length> from <port it came from>". With judge it is
 *     a filter that knows calls, too: a port whose first datagram is a
 *     request gets nothing through, then or later.
 *   node tests/lab/lab-udp.js stun-ask <address> <port> direct|<socks port>
 *     asks it as WebRTC does (0, 0.5, 1.5 and 3.5 s, one socket), straight or
 *     through a SOCKS5 proxy: "answered on try <n> after <ms> ms", or
 *     "no answer to <n> tries"
 *
 * Kinds:
 *   discovery     Discord's IP discovery request: 74 bytes, 00 01 00 46 ...
 *   stun          a STUN Binding request without attributes: 00 01 00 00 21 12 a4 42 ...
 *   rtp           a voice packet: an RTP header (80 78 ...) and 160 bytes
 *   quic-initial  a QUIC v1 long header, 1200 bytes (c3 00 00 00 01 08 ...)
 *   quic-short    a QUIC short header (41 ...), 60 bytes */

const dgram = require('dgram');
const crypto = require('crypto');

function payload(kind, i = 0) {
  switch (kind) {
    case 'discovery': {
      const b = Buffer.alloc(74);
      b.writeUInt16BE(1, 0); b.writeUInt16BE(70, 2); b.writeUInt32BE(12345, 4);
      return b;
    }
    case 'stun': {
      const b = Buffer.alloc(20);
      b.writeUInt16BE(1, 0); b.writeUInt16BE(0, 2); b.writeUInt32BE(0x2112a442, 4);
      crypto.randomBytes(12).copy(b, 8);
      return b;
    }
    case 'rtp': {
      const b = crypto.randomBytes(172);
      b[0] = 0x80; b[1] = 0x78; b.writeUInt16BE(i & 0xffff, 2); b.writeUInt32BE(i * 960, 4); b.writeUInt32BE(12345, 8);
      return b;
    }
    case 'quic-initial': {
      // A well-formed long header: an 8-byte destination ID, a 4-byte source
      // ID, so the engine can answer it (a Version Negotiation to that ID).
      const b = crypto.randomBytes(1200);
      b[0] = 0xc3; b.writeUInt32BE(1, 1); b[5] = 8; b[14] = 4;
      return b;
    }
    case 'quic-short': {
      const b = crypto.randomBytes(60);
      b[0] = 0x41;
      return b;
    }
    default: throw new Error(`unknown kind ${kind}`);
  }
}

/* Send count datagrams of `kind` from one socket. With answerMs, wait that
 * long after the last one for any answer. Resolves { sent, answered }. */
function send(address, port, kind, count = 1, answerMs = 0) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let answered = false;
    let first = null;
    let sent = 0;
    sock.on('error', () => {});
    sock.on('message', (m) => { answered = true; if (!first) first = m; });
    const finish = () => { try { sock.close(); } catch {} resolve({ sent, answered, first }); };
    const next = () => {
      if (sent >= count) { setTimeout(finish, answerMs || 100); return; }
      sock.send(payload(kind, sent), port, address, (err) => {
        if (!err) sent++;
        else count = sent;
        setTimeout(next, 5);
      });
    };
    sock.bind(0, next);
  });
}

module.exports = { payload, send };

if (require.main === module) {
  const [cmd, address, ...rest] = process.argv.slice(2);
  if (cmd === 'serve') {
    let bound = 0;
    for (const port of rest.map(Number)) {
      const s = dgram.createSocket('udp4');
      s.on('error', (e) => { console.error(`udp ${port}: ${e.message}`); process.exit(1); });
      s.on('message', (m) => console.log(`${port} ${m.length} ${m.subarray(0, 4).toString('hex')}`));
      s.bind(port, address, () => { if (++bound === rest.length) console.log(`lab udp on ${address}: ${rest.join(' ')}`); });
    }
  } else if (cmd === 'send') {
    const [port, kind, count = '1'] = rest;
    const asks = kind === 'stun' || kind === 'quic-initial';
    send(address, Number(port), kind, Number(count), asks ? 2000 : 0).then((r) => {
      // A QUIC Initial's answer: "vn" when it is a Version Negotiation.
      const what = r.first && kind === 'quic-initial' && (r.first[0] & 0x80) && r.first.length >= 5 && r.first.readUInt32BE(1) === 0 ? ', answered vn' : r.answered ? ', answered' : ', no answer';
      console.log(`sent ${r.sent} ${kind} to ${address}:${port}${asks ? what : ''}`);
    });
  } else if (cmd === 'echo') {
    const port = Number(rest[0]);
    const s = dgram.createSocket('udp4');
    s.on('error', (e) => { console.error(`udp ${port}: ${e.message}`); process.exit(1); });
    s.on('message', (m, from) => {
      console.log(`${port} ${m.length} from ${from.address}`);
      s.send(Buffer.concat([Buffer.from('echo:'), m]), from.port, from.address);
    });
    s.bind(port, address, () => console.log(`lab udp echo on ${address}: ${port}`));
  } else if (cmd === 'ask') {
    const [port, kind] = rest;
    const s = dgram.createSocket('udp4');
    const timer = setTimeout(() => { console.log('no answer'); s.close(); }, 3000);
    s.on('error', () => {});
    s.on('message', (m, from) => {
      clearTimeout(timer);
      const echoed = m.subarray(0, 5).toString() === 'echo:' ? ' echoed' : '';
      console.log(`answered ${m.length} from ${from.address}:${from.port}${echoed}`);
      s.close();
    });
    s.bind(0, () => s.send(payload(kind), Number(port), address));
  } else if (cmd === 'stun-serve') {
    const port = Number(rest[0]); const judge = rest[1] === 'judge'; const first = new Map();
    const s = dgram.createSocket('udp4');
    s.on('error', (e) => { console.error(`udp ${port}: ${e.message}`); process.exit(1); });
    s.on('message', (m, from) => {
      console.log(`${port} ${m.length} from ${from.port}`);
      const asks = m.length >= 20 && m.readUInt16BE(0) === 1 && m.readUInt32BE(4) === 0x2112a442;
      if (!first.has(from.port)) first.set(from.port, asks);
      if (!asks || (judge && first.get(from.port))) return;
      // A binding success with XOR-MAPPED-ADDRESS (RFC 5389 15.2).
      const a = Buffer.alloc(32);
      a.writeUInt16BE(0x0101, 0); a.writeUInt16BE(12, 2); m.copy(a, 4, 4, 20);
      a.writeUInt16BE(0x0020, 20); a.writeUInt16BE(8, 22); a[25] = 1; a.writeUInt16BE(from.port ^ 0x2112, 26);
      from.address.split('.').forEach((x, i) => { a[28 + i] = Number(x) ^ m[4 + i]; });
      s.send(a, from.port, from.address);
    });
    s.bind(port, address, () => console.log(`lab stun on ${address}: ${port}`));
  } else if (cmd === 'stun-ask') {
    const port = Number(rest[0]); const proxy = rest[1] === 'direct' ? 0 : Number(rest[1]);
    const q = payload('stun'); const s = dgram.createSocket('udp4');
    const head = Buffer.from([0, 0, 0, 1, ...address.split('.').map(Number), port >> 8, port & 255]);
    let tries = 0; const t0 = Date.now();
    const end = (line, code) => { console.log(line); process.exit(code); };
    s.on('message', (m) => {
      const a = proxy ? m.subarray(10) : m;
      if (a.length >= 20 && a.readUInt16BE(0) === 0x0101 && a.subarray(4, 20).equals(q.subarray(4, 20))) end(`answered on try ${tries} after ${Date.now() - t0} ms`, 0);
    });
    const go = (relay) => {
      const ask = () => { tries++; if (relay) s.send(Buffer.concat([head, q]), relay, '127.0.0.1'); else s.send(q, port, address); };
      for (const at of [0, 500, 1500, 3500]) setTimeout(ask, at);
      setTimeout(() => end(`no answer to ${tries} tries`, 1), 5500);
    };
    s.bind(0, () => {
      if (!proxy) { go(0); return; }
      const c = require('net').connect(proxy, '127.0.0.1', () => c.write(Buffer.from([5, 1, 0])));
      let b = Buffer.alloc(0); let asked = false;
      c.on('error', (e) => end(`proxy: ${e.message}`, 1));
      c.on('data', (d) => {
        b = Buffer.concat([b, d]);
        if (!asked && b.length >= 2) { asked = true; b = b.subarray(2); c.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])); }
        if (asked && b.length >= 10) { if (b[1] !== 0) end(`proxy: refused ${b[1]}`, 1); go(b.readUInt16BE(8)); b = Buffer.alloc(0); }
      });
    });
  } else {
    console.error('usage: lab-udp.js serve <address> <port>... | send <address> <port> <kind> [count] | echo <address> <port> | ask <address> <port> <kind> | stun-serve <address> <port> [judge] | stun-ask <address> <port> direct|<socks port>');
    process.exit(2);
  }
}
