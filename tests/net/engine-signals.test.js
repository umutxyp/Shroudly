'use strict';

/* The engine asked to end by a signal while its stdin stays open, as a
 * router's service or a terminal does it: it used to go on until it was
 * killed (issue #183). On Windows there are no such signals. */

const net = require('net');
const { startEngine, sleep, freePort, suite } = require('./helpers');

const t = suite('engine-signals');

(async () => {
  if (process.platform === 'win32') { console.log('engine-signals: 0 passed (no such signals on Windows)'); return; }
  await Promise.all(['SIGTERM', 'SIGINT', 'SIGHUP'].map(async (sig) => {
    const port = await freePort();
    const eng = await startEngine(port, ['--auto']);
    // A connection open meanwhile holds nothing up.
    const c = net.connect(port, '127.0.0.1'); c.on('error', () => {});
    await new Promise((r) => c.once('connect', r));
    const t0 = Date.now();
    eng.proc.kill(sig);
    while (eng.exited === null && Date.now() - t0 < 5000) await sleep(20);
    const ms = Date.now() - t0;
    c.destroy();
    const ok = eng.exited === 0 && /"stopped"/.test(eng.out);
    if (eng.exited === null) eng.proc.kill('SIGKILL');
    t.ok(ok, `${sig} with its stdin open: it ends by itself, and says so (${ok ? `${ms} ms` : `exit ${eng.exited}`})`);
  }));
  console.log(`engine-signals: ${t.count} passed`);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
