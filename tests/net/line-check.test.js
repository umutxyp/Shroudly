'use strict';

/* "Check my connection" (electron/line-check.js): ping's output in the
 * languages people have, the numbers made of it, the one sentence, and UDP
 * against a server of this test's own. */

const dgram = require('dgram');
const L = require('../../electron/line-check');
const { suite } = require('./helpers');

const t = suite('line-check');
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const win = (line) => `\r\nPinging 1.1.1.1 with 32 bytes of data:\r\n${line}\r\n${line.replace(/\d+(?=\s*[^\d\s=]{1,3} TTL)/, '48')}\r\n\r\nPing statistics for 1.1.1.1:\r\n    Packets: Sent = 2, Received = 2, Lost = 0 (0% loss),\r\n    Minimum = 12ms, Maximum = 48ms, Average = 30ms\r\n`;
  for (const [lang, line] of Object.entries({
    English: 'Reply from 1.1.1.1: bytes=32 time=12ms TTL=57', Deutsch: 'Antwort von 1.1.1.1: Bytes=32 Zeit=12ms TTL=57',
    Türkçe: '1.1.1.1 cevabı: bayt=32 süre=12ms TTL=57', Русский: 'Ответ от 1.1.1.1: число байт=32 время=12мс TTL=57',
    中文: '来自 1.1.1.1 的回复: 字节=32 时间=12ms TTL=57', Français: 'Réponse de 1.1.1.1 : octets=32 temps=12 ms TTL=57',
  })) t.ok(eq(L.parsePing(win(line)), [12, 48]), `Windows' ping, ${lang}`);
  t.ok(eq(L.parsePing(win('Ответ от 1.1.1.1: число байт=32 время=12мс TTL=57').replace(/[^\x00-\x7f]/g, '\u00e0')), [12, 48]), 'and in a code page nobody decoded');
  t.ok(eq(L.parsePing('Reply from 192.168.1.1: bytes=32 time<1ms TTL=64\r\nRequest timed out.\r\nReply from 192.168.1.9: Destination host unreachable.'), [1]), 'under a millisecond; lost and refused ones are no answer');
  t.ok(eq(L.parsePing('64 bytes from 1.1.1.1: icmp_seq=0 ttl=57 time=12.345 ms\n64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=9,5 ms\nRequest timeout for icmp_seq 2\n'), [12.345, 9.5]), 'macOS and Linux');
  t.ok(eq(L.parsePing(''), []) && eq(L.parsePing(null), []), 'nothing at all');

  t.ok(eq(L.sum([10, 12, 11, 40, 10], 10), { ms: 11, jitter: 16, loss: 50 }), 'the middle one, how much it swings, what was lost');
  t.ok(L.sum([], 5) === null && L.sum([3.14], 1).ms === 3.1, 'none, and only one');

  const good = { modem: { ms: 2, jitter: 1, loss: 0 }, net: { ms: 30, jitter: 3, loss: 0 }, voice: 30, services: [{ state: 'helped' }, { state: 'open' }] };
  const v = (o) => L.verdict({ ...good, ...o });
  t.ok(v({}) === 'good' && v({ modem: null }) === 'good', 'a good line; a modem that answers no ping says nothing');
  t.ok(v({ modem: { ms: 2, jitter: 1, loss: 20 }, net: { ms: 30, jitter: 3, loss: 20 } }) === 'modem', 'lost already on the way to the modem: it is that');
  t.ok(v({ net: { ms: 30, jitter: 80, loss: 0 } }) === 'line' && v({ net: { ms: 30, jitter: 3, loss: 10 } }) === 'line', 'the modem is fine and the line is not');
  t.ok(v({ net: { ms: 210, jitter: 9, loss: 0 } }) === 'good', 'a country far from everything is no fault');
  t.ok(v({ voice: null }) === 'voice' && v({ net: null }) === 'good' && v({ net: null, voice: null, services: [{ state: 'down' }] }) === 'offline', 'UDP stopped; pings stopped while sites open; nothing at all');

  // the whole of it, with stand-ins
  const asked = [];
  const r = await L.check({
    gateway: async () => '192.168.1.1', dns: async () => 20, stun: async () => 33,
    pingTo: async (ip) => { asked.push(ip); return ip === '8.8.8.8' ? { ms: 40, jitter: 1, loss: 5 } : ip === '1.1.1.1' ? { ms: 50, jitter: 1, loss: 0 } : { ms: 2, jitter: 0, loss: 0 }; },
    blocked: async (h) => (h === 'discord.com' ? { blocked: true } : h.includes('roblox') ? { blocked: false } : h.includes('youtube') ? { unknown: true, detail: 'tls: reset; through Shroudly too (reset)' } : { unknown: true, detail: 'tls: reset; engine not running' }),
  });
  t.ok(r.net.ms === 50 && r.modem.ms === 2 && r.dns === 20 && asked.length === 3, 'the server that lost least is taken');
  t.ok(eq(r.services.map((s) => s.state), ['helped', 'open', 'down', 'blocked']), 'blocked and opened by Shroudly, open anyway, down for everybody, blocked with protection off');
  const broken = await L.check({ gateway: async () => { throw new Error('x'); }, blocked: async () => { throw new Error('x'); }, dns: async () => { throw new Error('x'); }, pingTo: async () => null, knockOn: async () => null, stun: async () => { throw new Error('x'); } });
  t.ok(broken.verdict === 'offline' && broken.dns === null && broken.services.every((s) => s.state === 'unknown'), 'nothing that fails stops it');

  // UDP
  const srv = dgram.createSocket('udp4'); await new Promise((f) => srv.bind(0, '127.0.0.1', f));
  let n = 0;
  srv.on('message', (m, from) => { n++; if (n === 1) return; const a = Buffer.alloc(20); a.writeUInt16BE(0x0101, 0); m.copy(a, 4, 4, 20); srv.send(a, from.port, from.address); });
  const lookup = (h, cb) => cb(null, h);
  t.ok(typeof (await L.voice({ servers: [['127.0.0.1', srv.address().port]], lookup })) === 'number' && n === 2, 'UDP gets out and back; a question that got lost is asked again');
  srv.removeAllListeners('message'); srv.on('message', (m, from) => srv.send(Buffer.alloc(20, 1), from.port, from.address));
  t.ok(await L.voice({ servers: [['127.0.0.1', srv.address().port]], lookup, ms: 300 }) === null, 'an answer to something else is none');
  srv.close();

  console.log(`line-check: ${t.count} checks passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
