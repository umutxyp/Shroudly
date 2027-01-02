'use strict';

/* Roblox's regions are named by their address (fra2-128-116-5-3.roblox.com),
 * and the player times a connection to each to find the nearest. The engine
 * takes the address from the name: no DNS question is part of what is timed.
 * What it proves, with a stub for the resolver that says what it was asked:
 *   - such a name is never asked about over IPv4;
 *   - one whose numbers are no public address, or no address at all, and
 *     other names of the site are, as before;
 *   - the same numbers under another site are (there they may mean anything).
 * (203.0.113.0/24 is kept for documentation: nothing answers there.) */

const { startEngine, sleep, freePort, socks, dnsStub, suite } = require('./helpers');

const t = suite('engine-own-address');

(async () => {
  const stub = await dnsStub({});
  const P = await freePort();
  let eng = null;
  try {
    eng = await startEngine(P, ['--auto', '--doh', '--doh-port', String(stub.port)]);
    const own = ['fra2-203-0-113-5.roblox.com', 'Sin2-203-0-113-97.Roblox.com'];
    const asked = [
      'lab1-192-168-1-1.roblox.com', 'lab1-127-0-0-1.roblox.com', 'lab1-203-0-113-256.roblox.com', 'lab1-203-0-113.roblox.com',
      'lab1-203-0-113-5-7.roblox.com', '203-0-113-5.roblox.com', 'nosuch.roblox.com', 'fra2-203-0-113-5.example.com', 'fra2-203-0-113-5.notroblox.com',
    ];
    const open = [...own, ...asked].map((h) => socks(P, h, 443).then((s) => s.destroy(), () => {}));
    await Promise.race([Promise.all(open), sleep(2500)]);
    const q = (h) => stub.asked[`${h.toLowerCase()}/A`] || 0;
    for (const h of own) t.ok(q(h) === 0, `${h}: the address is taken from the name, nothing is asked`);
    for (const h of asked) t.ok(q(h) > 0, `${h}: looked up as before`);
  } finally {
    if (eng) eng.stop();
    stub.close();
  }
  console.log(`engine-own-address: ${t.count} checks passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
