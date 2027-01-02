'use strict';

/* Techniques kept for each network apart (electron/net-memory.js): a network
 * is told by its router, from what each system's own tools print; what is
 * learned on one is given back there and not elsewhere; and the settings
 * file holds no address of it. */

const { NetMemory, networkMark, parseGateway, parseMac, KEY, NETWORKS_MAX, SITES_MAX } = require('../../electron/net-memory');
const { suite } = require('./helpers');

const t = suite('net-memory');
const mem = (init = {}) => ({ all: { ...init }, get(k) { return this.all[k]; }, set(k, v) { this.all[k] = JSON.parse(JSON.stringify(v)); } });

const ROUTE_TR = `===========================================================================
Arabirim Listesi
 12...aa bb cc dd ee ff ......Intel(R) Wi-Fi 6 AX201 160MHz
===========================================================================

IPv4 Yol Tablosu
===========================================================================
Etkin Yollar:
Ağ Hedefi         Ağ Maskesi      Ağ Geçidi        Arabirim  Ölçüt
          0.0.0.0          0.0.0.0       10.8.0.1         10.8.0.7    291
          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.35     35
===========================================================================
Kalıcı Yollar:
  Yok
`;
const ARP_WIN = `
Arabirim: 192.168.1.35 --- 0xc
  Internet Adresi       Fiziksel Adres         Tür
  192.168.1.1           a4-2b-b0-01-02-03     dinamik
  192.168.1.12          00-11-22-33-44-55     dinamik
`;

const alive = setInterval(() => {}, 1000);   // look()'s own timer does not hold a program open
(async () => {
  const w = parseGateway('win32', ROUTE_TR);
  t.ok(w.ip === '192.168.1.1' && w.dev === '192.168.1.35', 'Windows (Turkish): the default route with the lowest metric');
  const onlink = parseGateway('win32', '          0.0.0.0          0.0.0.0         On-link      100.64.3.9     25\n          0.0.0.0          0.0.0.0    Auf Verbindung      100.64.3.9     30\n');
  t.ok(onlink && onlink.ip === '' && onlink.dev === '100.64.3.9', 'Windows: a route with no gateway ("On-link", in any language) has no address');
  t.ok(parseGateway('win32', 'nothing here') === null, 'Windows: no default route, no network');
  const d = parseGateway('darwin', '   route to: default\ndestination: default\n       mask: default\n    gateway: 192.168.1.1\n  interface: en0\n      flags: <UP,GATEWAY>\n');
  t.ok(d.ip === '192.168.1.1' && d.dev === 'en0', 'macOS: gateway and interface');
  const l = parseGateway('linux', 'default via 172.20.10.1 dev wlp3s0 proto dhcp metric 600 \n172.20.10.0/28 dev wlp3s0 scope link\n');
  t.ok(l.ip === '172.20.10.1' && l.dev === 'wlp3s0', 'Linux: gateway and interface');
  t.ok(parseGateway('linux', 'default dev ppp0 scope link\n').ip === '', 'Linux: a mobile modem has no gateway');

  t.ok(parseMac(ARP_WIN, '192.168.1.1') === 'a4:2b:b0:01:02:03', "Windows: the gateway's hardware address, not its neighbour's whose address starts the same");
  t.ok(parseMac('? (192.168.1.1) at a4:2b:b0:1:2:3 on en0 ifscope [ethernet]\n', '192.168.1.1') === 'a4:2b:b0:01:02:03', 'macOS: a pair without its leading zero is the same address');
  t.ok(parseMac('192.168.1.1 dev wlp3s0 lladdr a4:2b:b0:01:02:03 REACHABLE\n', '192.168.1.1') === 'a4:2b:b0:01:02:03', 'Linux: ip neigh');
  t.ok(parseMac('? (192.168.1.1) at (incomplete) on en0\n', '192.168.1.1') === '' && parseMac('192.168.1.1 dev w lladdr 00:00:00:00:00:00 FAILED', '192.168.1.1') === '', 'a router not spoken to yet has none');

  const exec = (out) => async (cmd) => out[Object.keys(out).find((k) => cmd.endsWith(k))] || '';
  t.ok(await networkMark({ platform: 'win32', exec: exec({ 'route.exe': ROUTE_TR, 'arp.exe': ARP_WIN }), env: {} }) === 'router a4:2b:b0:01:02:03', 'Windows: told by the router');
  t.ok(await networkMark({ platform: 'linux', exec: exec({ '/sbin/ip': 'default dev ppp0 scope link\n' }) }) === 'on ppp0', 'no gateway: told by the adapter');
  t.ok(await networkMark({ platform: 'darwin', exec: async () => '' }) === '', 'no network: nothing');

  // Two networks, one after the other.
  const store = mem();
  let mark = 'router a4:2b:b0:01:02:03';
  const m = new NetMemory(store, { mark: async () => mark });
  m.remember('early.example', 'split-sni');
  t.ok(store.get(KEY) === undefined, 'nothing is kept before the network is known');
  t.ok(await m.look({ again: 0 }), 'the first network is known');
  m.remember('discord.com', 'tlsrec-sni');
  m.remember('roblox.com', 'split-disorder');
  m.moved();
  m.remember('between.example', 'split-sni');
  mark = 'router 00:aa:bb:cc:dd:ee';
  await m.look({ again: 0 });
  t.ok(m.entries().length === 0, 'a new network starts with nothing of the other');
  m.remember('discord.com', 'fake-ttl');
  m.moved();
  mark = 'router a4:2b:b0:01:02:03';
  await m.look({ again: 0 });
  t.ok(m.entries().map(([h, s]) => `${h}=${s}`).sort().join() === 'discord.com=tlsrec-sni,roblox.com=split-disorder', 'back on the first: what opened sites there, not what the other network needed');
  const file = JSON.stringify(store.all);
  t.ok(!/a4:2b|00:aa|192\.168|between|early/.test(file), 'the settings hold no address of a network, and nothing learned between two');

  // Another session, the same computer.
  const again = new NetMemory(store, { mark: async () => mark });
  await again.look({ again: 0 });
  t.ok(again.entries().length === 2, 'known again after a restart');

  // A look that a move overtakes says nothing.
  let release; const slow = new NetMemory(store, { mark: () => new Promise((r) => { release = () => r(mark); }) });
  const first = slow.look({ again: 0 });
  slow.moved(); release();
  t.ok(await first === false && slow.key === null, 'a look overtaken by a move is dropped');

  // The router answers only a moment after the move.
  let n = 0; const late = new NetMemory(store, { mark: async () => (++n === 1 ? 'gateway 192.168.1.1 on en0' : mark) });
  await late.look({ again: 5 });
  t.ok(late.key === again.key, 'a router not spoken to yet is looked at once more');

  // Limits, and what is too old or not ours.
  for (let i = 0; i < SITES_MAX + 20; i++) again.remember(`h${i}.example`, 'split-sni', Date.now() + i);
  t.ok(Object.keys(store.get(KEY).nets[again.key]).length === SITES_MAX, `at most ${SITES_MAX} sites a network`);
  for (let i = 0; i < NETWORKS_MAX + 5; i++) { mark = `router 02:00:00:00:00:${String(10 + i)}`; await again.look({ again: 0 }); again.remember('a.example', 'split-sni', Date.now() + 1000 + i); }
  t.ok(Object.keys(store.get(KEY).nets).length === NETWORKS_MAX, `at most ${NETWORKS_MAX} networks, the longest unused gone`);
  const bad = new NetMemory(mem({ [KEY]: { salt: 'x', nets: {} } }), { mark: async () => mark });
  await bad.look({ again: 0 });
  bad.store.all[KEY].nets[bad.key] = { 'a.example': { s: 'x\nSTOP', t: Date.now() }, 'b c': { s: 'split-sni', t: Date.now() }, 'old.example': { s: 'split-sni', t: Date.now() - 31 * 86400000 }, 'ok.example': { s: 'split-sni', t: Date.now() } };
  t.ok(bad.entries().map(([h]) => h).join() === 'ok.example', 'a damaged or expired entry is never sent to the engine');
  const broken = new NetMemory(mem({ [KEY]: 'nonsense' }), { mark: async () => mark });
  await broken.look({ again: 0 }); broken.remember('a.example', 'split-sni');
  t.ok(broken.entries().length === 1, 'a damaged setting starts anew');

  console.log(`net-memory: ${t.count} checks passed`);
  clearInterval(alive);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
