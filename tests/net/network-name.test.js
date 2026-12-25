'use strict';

/* The network beside "Protected" on the Protection screen (engine-manager.js
 * _nameNetwork): at sign-in protection is up before the Wi-Fi is, and the
 * one look taken then left a "?" there for as long as Shroudly ran. */

const H = require('./helpers');
const EngineManager = require('../../electron/engine-manager');

const t = H.suite('network-name');

const store = { get: (k, d) => d, set() {}, delete() {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const em = new EngineManager(store, {});
  let route = ''; let kind = 'Wi-Fi'; let loc = 'TR'; let looks = 0; let traces = 0; let hold = null;
  em._net = {
    defaultRoute: async () => { looks++; const r = route; if (hold) await hold; return r; },
    networkKind: async () => kind,
    trace: async () => { traces++; return { ok: true, loc }; },
  };
  em.port = 1; em.proc = { stdin: { writable: true, write: () => true } };

  await em._nameNetwork();
  t.ok(em.netInfo === null && !em._netTimer, 'protection off: nothing looked for again');

  em.active = true;
  await em._nameNetwork();
  t.ok(em.netInfo === null && em._netTimer, 'no network yet: no name, and it will be looked for again');
  route = 'en0';
  await wait(2300);
  t.ok(em.netInfo && em.netInfo.name === 'en0' && em.netInfo.kind === 'Wi-Fi' && em.netInfo.loc === 'TR', 'the Wi-Fi came up 2 s later: named by itself, with its country');

  route = 'en7'; kind = 'wired'; loc = 'DE';
  em.networkChanged(); await wait(20);
  t.ok(em.netInfo.name === 'en7' && em.netInfo.kind === 'wired' && em.netInfo.loc === 'DE', 'another network: its own name and country');

  route = '';
  em.networkChanged(); await wait(20);
  t.ok(em.netInfo === null, 'the network gone: the old name is not kept');

  // Two changes one after the other: the first look, slow, answers last.
  let free; hold = new Promise((r) => { free = r; }); route = 'old0';
  em.networkChanged(); await wait(5);
  const slow = free; hold = null; route = 'new0';
  em.networkChanged(); await wait(20);
  slow(); await wait(20);
  t.ok(em.netInfo.name === 'new0', 'a slow look at the network before does not come back over the new one');

  // The user's own server carries everything: its country is said elsewhere.
  em._upstreamFile = 'x'; const before = traces;
  em.networkChanged(); await wait(20);
  t.ok(em.netInfo.name === 'new0' && em.netInfo.loc === null && traces === before, "own server on: named, its country not asked");

  em._upstreamFile = null; route = '';
  em.networkChanged(); await wait(20);
  em.active = false; const n = looks; route = 'en0';
  await wait(2300);
  t.ok(em.netInfo === null && looks === n, 'protection stopped while waiting: no more looks');

  console.log(`network-name: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
