'use strict';

/* The Protection screen's "sites opened" (engine-manager.js _openedFrom): a
 * site opened with a technique the engine already knew says nothing on its
 * own (the engine tells only what it newly learns), so after the first visit
 * the count stayed at 0. It is counted from the Connections list. */

const { suite } = require('./helpers');
const EngineManager = require('../../electron/engine-manager');
const { SiteHistory } = require('../../electron/site-history');

const t = suite('opened-count');
const mem = (init) => { const m = { ...init }; return { get: (k, d) => (k in m ? m[k] : d), set: (k, v) => { m[k] = v; } }; };
const store = mem({ learnedTechniques: { 'discord.com': { s: 'tlsrec-sni', t: Date.now() - 1000 } }, ownServer: 'socks5://10.0.0.1:1080' });
const em = Object.create(EngineManager.prototype);
Object.assign(em, { store, bypassed: new Set(), bypassCount: 0, lastBypass: null, history: new SiteHistory(store) });

em._openedFrom([
  { host: 'gateway.discord.gg', route: 'technique', down: 0, ago: 10 },
  { host: 'cdn.discord.com', route: 'technique', down: 5000, ago: 4000 },
  { host: 'example.com', route: 'direct', down: 90000, ago: 100 },
  { host: 'ads.example', route: 'technique', down: 100, blocked: 1, ago: 50 },
  { host: 'x.com', route: 'server', down: 800, ago: 2000 },
]);
t.ok(em.bypassCount === 2, `a site through a technique or the own server counts; straight out, blocked or no answer yet do not (${em.bypassCount})`);
t.ok(em.lastBypass && em.lastBypass.host === 'x.com' && em.lastBypass.strategy === 'SOCKS5' && em.lastBypass.ms === null, `the last one is the most recent, its way out named (${JSON.stringify(em.lastBypass)})`);
em._openedFrom([{ host: 'cdn.discord.com', route: 'technique', down: 9000, ago: 1 }]);
t.ok(em.bypassCount === 2, 'a site counts once while protection runs');
em._openedFrom([{ host: 'gateway.discord.gg', route: 'technique', down: 300, ago: 0 }, { host: 'status.discord.com', route: 'technique', down: 300, ago: 0 }]);
t.ok(em.bypassCount === 4 && em.lastBypass.host === 'status.discord.com' && em.lastBypass.strategy === 'tlsrec-sni', `the technique learned for the name it is under (${em.lastBypass.strategy})`);
em._openedFrom([{ host: 'torproject.org', route: 'tor', down: 10, ago: 0 }]);
t.ok(em.lastBypass.strategy === 'Tor', 'Tor said as Tor');
t.ok(em.history.summary(1).sites >= 3, 'the Statistics screen counts them too');

console.log(`opened-count: ${t.count} passed`);
process.exit(0);
