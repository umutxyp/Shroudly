'use strict';

/* "Proxy only" (Settings → Connection, issue #191). What it proves:
 *   - the engine runs and is reached at its address, over SOCKS5 and as an
 *     HTTP proxy, and the system proxy is never set: not at the start, not
 *     after a crash, not after a changed setting
 *   - chosen while protection is on, what was set is put back at once;
 *     another choice sets it again, with the engine left running
 *   - the port taken by another program is told; a changed port moves it
 *   - the modes that change other programs go off with it and come back
 *     after it, whatever the order of two quick changes, and one turned on
 *     by hand meanwhile stays on
 *   - the window never says "Not working yet" for it */

const net = require('net');
const http = require('http');
const path = require('path');
const { ROOT, suite, sleep } = require('./helpers');
const EngineManager = require(path.join(ROOT, 'electron', 'engine-manager.js'));
const SystemProxy = require(path.join(ROOT, 'electron', 'system-proxy.js'));
const ProxyOnly = require(path.join(ROOT, 'electron', 'proxy-only.js'));
const Repair = require(path.join(ROOT, 'electron', 'repair.js'));

const t = suite('proxy-only');

function memStore(init = {}) {
  const s = { ...init };
  return { store: s, get: (k, d) => (k in s ? s[k] : d), set: (k, v) => { s[k] = v; }, delete: (k) => { delete s[k]; } };
}
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(50); } };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/* The status line a page answers with through the proxy at `port`. */
function viaSocks(port, to) {
  return new Promise((resolve) => {
    let st = 0; let out = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      if (st === 0) { st = 1; s.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, to >> 8, to & 255])); return; }
      if (st === 1) { st = 2; s.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'); return; }
      out += d;
    });
    const end = () => resolve(out.split('\r\n')[0]);
    s.on('close', end); s.on('error', end); setTimeout(() => { s.destroy(); end(); }, 6000);
  });
}
function viaHttp(port, to) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${to} HTTP/1.1\r\nHost: 127.0.0.1:${to}\r\n\r\n`));
    let out = '';
    s.on('data', (d) => { out += d; if (/\r\n\r\n/.test(out)) { s.destroy(); resolve(out.split('\r\n')[0]); } });
    s.on('error', () => resolve('')); setTimeout(() => { s.destroy(); resolve(out); }, 6000);
  });
}

(async () => {
  // ── the engine and the system proxy ──
  const page = http.createServer((q, r) => r.end('ok')).listen(0, '127.0.0.1');
  await new Promise((r) => page.once('listening', r));
  const pp = page.address().port;
  const port = await freePort();
  const store = memStore({ routeMode: 'proxy', listenPort: port, dnsProtection: false });
  const seen = [];
  const statuses = [];
  const em = new EngineManager(store, () => {}, () => {}, { judgeQuickExits: false, onProxyStatus: (s) => statuses.push(s && s.code) });
  const fake = {
    applied: false,
    apply: async (p, mode) => { seen.push(`apply ${mode}`); fake.applied = true; return { ok: true, code: 'ok' }; },
    restore: async () => { if (fake.applied) seen.push('restore'); fake.applied = false; return true; },
    clearEnv: () => {}, updatePort: () => true, updateRouting: () => true, updateList: () => false, restoreSync() {}, cleanupSync() {},
  };
  em.proxy = fake;
  await em.start();
  t.ok(em.isActive() && em.routing() && em.proxyStatus.code === 'proxy_only' && em.proxyStatus.port === port && !em.proxyStatus.taken, 'started: on, and its address told');
  t.ok(/ 200 /.test(await viaSocks(port, pp)), 'a program set to it goes through, over SOCKS5');
  t.ok(/ 200/.test(await viaHttp(port, pp)), 'and as an HTTP proxy, on the same port');
  t.ok(seen.length === 0, 'the system proxy was never touched');
  em.proc.kill('SIGKILL');
  t.ok(!!(await until(() => !em.isActive())) && !!(await until(() => em.isActive())), 'the engine killed: back by itself');
  t.ok(seen.length === 0 && em.proxyStatus.code === 'proxy_only', 'still nothing set on the system');

  store.set('routeMode', 'all');
  const pid = em.proc.pid;
  let r = await em.reapplyProxy();
  t.ok(r.success && seen.join() === 'apply all' && em.proxyStatus.code === 'ok' && em.proc.pid === pid, 'another choice: the system proxy set, the engine left running');
  store.set('routeMode', 'proxy');
  r = await em.reapplyProxy();
  t.ok(r.success && seen.join() === 'apply all,restore' && em.proxyStatus.code === 'proxy_only' && em.isActive() && em.proc.pid === pid, 'proxy only again: put back at once, the engine left running');
  t.ok((await em.applyProxyAsAdmin()).code === 'not_active', 'no administrator is asked for');
  em.proxyStatus = { ok: true, code: 'proxy_only', port };
  t.ok(em._staleProgramsOf(['Discord']).length === 0, 'no program is told to restart');

  // Another port, chosen in the window.
  const port2 = await freePort();
  store.set('listenPort', port2);
  await em.restart();
  t.ok(em.isActive() && em.port === port2 && em.proxyStatus.port === port2 && / 200 /.test(await viaSocks(port2, pp)), 'a changed port: reached there');
  await em.stop({ user: true });
  t.ok(!em.isActive() && em.proxyStatus === null && seen.join() === 'apply all,restore', 'stopped: nothing to put back');
  // The port taken by another program (v2rayN is on 10808 too).
  const other = net.createServer().listen(port2, '127.0.0.1');
  await new Promise((res) => other.once('listening', res));
  await em.start();
  t.ok(em.port !== port2 && em.proxyStatus.port === em.port && em.proxyStatus.taken === port2 && store.get('listenPort') === em.port, `its port taken: on another (${em.port}), and both told`);
  await em.stop({ user: true });
  other.close(); page.close();
  t.ok(SystemProxy.routes({ ok: true, code: 'proxy_only' }), 'never "Not working yet" (window and tray)');

  // ── the modes ──
  const made = (init) => {
    const s = memStore(init); const did = [];
    let adv = !!init.adv;
    const mode = (k) => ({ off: async () => { await sleep(5); did.push(`${k} off`); s.set(k, false); }, on: async () => { await sleep(5); did.push(`${k} on`); s.set(k, true); } });
    const po = new ProxyOnly({
      store: s, wanted: () => s.get('routeMode') === 'proxy', log: () => {},
      modes: { discordMode: mode('discordMode'), appMode: mode('appMode') },
      advanced: { on: () => adv, off: async () => { did.push('advanced off'); adv = false; }, back: () => { did.push('advanced back'); adv = true; } },
    });
    return { s, did, po };
  };
  let m = made({ routeMode: 'proxy', discordMode: true, appMode: false, adv: true, advancedAtLaunch: true });
  t.ok(await m.po.follow() === true && m.did.join() === 'discordMode off,advanced off' && m.s.get('advancedAtLaunch') === false, 'chosen: the modes that were on go off, Advanced mode at launch too');
  t.ok(await m.po.follow() === false && m.did.length === 2, 'asked again: nothing more');
  m.s.set('routeMode', 'all');
  await m.po.follow();
  t.ok(m.did.slice(2).join() === 'discordMode on,advanced back' && m.s.get('advancedAtLaunch') === true && m.s.get('appMode') === false && m.s.get(ProxyOnly.KEY) === undefined, 'left: exactly those come back');

  m = made({ routeMode: 'proxy', discordMode: true, appMode: true });
  const a = m.po.follow(); m.s.set('routeMode', 'listed'); const b = m.po.follow();
  await Promise.all([a, b]);
  t.ok(m.s.get('discordMode') === true && m.s.get('appMode') === true && !m.s.get(ProxyOnly.KEY), 'changed twice in a moment: ends as the last choice');

  m = made({ routeMode: 'proxy', discordMode: true });
  await m.po.follow(); m.s.set('discordMode', true); m.s.set('routeMode', 'all'); await m.po.follow();
  t.ok(m.did.join() === 'discordMode off' && m.s.get('discordMode') === true, 'turned on by hand meanwhile: stays on, not turned on twice');

  m = made({ routeMode: 'all', [ProxyOnly.KEY]: { appMode: true, advancedAtLaunch: true } });
  t.ok(ProxyOnly.atStart(m.s) === true && m.s.get('appMode') === true && m.s.get('advancedAtLaunch') === true && !m.s.get(ProxyOnly.KEY), 'Shroudly closed in the middle: they come back at the next start');
  m = made({ routeMode: 'proxy', [ProxyOnly.KEY]: { appMode: true } });
  t.ok(ProxyOnly.atStart(m.s) === false && !m.s.get('appMode'), 'still proxy only at the next start: they stay off');
  t.ok(['routeMode', 'listenPort', ProxyOnly.KEY].every((k) => Repair.RESET_KEYS.includes(k)), 'Reset all settings clears it');
  console.log(`proxy-only: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
