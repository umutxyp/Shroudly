'use strict';

/* The Statistics screen's history (electron/site-history.js): what was
 * opened, day by day, counted once, never twice across an engine restart,
 * kept for 30 days. */

const { suite } = require('./helpers');
const { SiteHistory, dayKey } = require('../../electron/site-history');

const t = suite('site-history');
const mem = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); }, m }; };
let now = new Date(2026, 11, 20, 12).getTime();
const store = mem();
const h = new SiteHistory(store, () => now);

h.opened('discord.com', 'tlsrec-sni', 1);
h.opened('discord.com', 'tlsrec-sni', 1);
h.opened('roblox.com', 'split(sni)', 3);
h.sample([{ host: 'discord.com', route: 'technique', up: 1000, down: 9000 }, { host: 'example.com', route: 'direct', up: 5, down: 5 }]);
h.sample([{ host: 'discord.com', route: 'technique', up: 1000, down: 19000 }, { host: 'roblox.com', route: 'tor', up: 0, down: 4000 }]);
let s = h.summary(1);
t.ok(s.bytes === 24000, `only carried traffic counts as opened, its growth only (${s.bytes})`);
t.ok(s.traffic === 24010 && s.bars[0].bytes === 24010, `all traffic counts in the day's total, with no name kept (${s.traffic})`);
t.ok(!JSON.stringify(h.days).includes('example.com'), 'a site that went straight out is never written down by name');
t.ok(s.firstTry === 50 && s.sites === 2, `a site opened twice counts once; one of two on the first try (${s.firstTry}%, ${s.sites})`);
t.ok(s.top[0].host === 'discord.com' && s.top[0].bytes === 20000 && s.top[0].technique === 'tlsrec-sni', 'the top site, its bytes and technique');

h.restarted();
h.sample([{ host: 'discord.com', route: 'technique', up: 0, down: 500 }]);
t.ok(h.summary(1).bytes === 24500, 'after the engine starts again its counters from zero are added, not taken away');

now += 86400000;
h.opened('x.com', 'oob-tlsrec', 1);
s = h.summary(7);
t.ok(s.bars.length === 7 && s.bars[6].bytes === 0 && s.bars[5].bytes === 24510 && s.bars[6].day === dayKey(now), 'one bar a day, today last');
t.ok(s.sites === 3 && h.summary(1).sites === 1, 'the week counts every site, today only its own');

h.save();
const again = new SiteHistory(store, () => now);
t.ok(again.summary(7).bytes === 24500 && again.summary(7).traffic === 24510, 'kept across restarts of the app');
delete again.days[dayKey(now - 86400000)].a;
t.ok(again.summary(7).bars[5].bytes === 24500, 'a day kept before the total was: its carried bytes');
now += 40 * 86400000;
again.opened('y.com', 'x', 1);
t.ok(Object.keys(again.days).length <= 31 && !again.days[dayKey(now - 41 * 86400000)], 'days older than a month are dropped');

// A run with more than 2000 names: the ones still in the engine's list keep
// their count, so nothing of theirs is added a second time.
{
  const m = new Map();
  const big = new SiteHistory({ get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v) }, () => now);
  const stays = { host: 'stays.example', route: 'technique', up: 0, down: 1000000 };
  for (let i = 0; i < 12; i++) big.sample([stays, ...Array.from({ length: 200 }, (_, j) => ({ host: `n${i}-${j}.example`, route: 'direct', up: 0, down: 1 }))]);
  t.ok(big.summary(1).bytes === 1000000 && big.seen.size <= 2001, `a long run with many names: a site's bytes counted once (${big.summary(1).bytes})`);
}

console.log(`site-history: ${t.count} passed`);
process.exit(0);
