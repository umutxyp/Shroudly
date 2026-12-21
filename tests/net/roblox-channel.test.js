'use strict';

/* No game, proxy or internet access. On Windows use only a disposable test key. Simulate a launcher changing
 * the channel while a settings probe is in flight, including across restarts. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert').strict;
const C = require('../../electron/roblox-channel');
const { suite } = require('./helpers');
const t = suite('roblox-channel');

const base = 'https://clientsettingscdn.roblox.com/v2/settings-compressed/application/PCDesktopClient/';
const file = 'f'.repeat(64) + '.dcz';
const stamp = '20261220T111711Z';
const url = base + 'bucket/live/' + file;
const error = '[FLog::FlagFetchingStarterModule] Failed to download or apply critical settings, please check your internet connection. Error info: HTTP 403 (Forbidden)';
const success = '[FLog::FlagFetchingStarterModule] Successfully loaded flags';
const log = '2026-12-20T11:17:11Z,1,Warning [FLog::Output] settingsUrl: ' + url + '\r\n' + error + '\r\n';
const rejected = { status: 403, type: 'application/json', body: Buffer.from('{"errors":[{"code":5,"message":"The bucket name is invalid."}]}') };
// A frame with a final compressed block. The dictionary belongs to Player.
const good = { status: 200, type: 'application/octet-stream', body: Buffer.from('28b52ffda00000010025000001020304', 'hex') };

function fixture() {
  const w = {
    value: 'LIVE', time: Date.UTC(2026, 11, 20, 11, 17, 12),
    record: { stamp, channel: 'live', file }, reads: 0, port: 10808,
    calls: [], writes: [], notices: [], logs: [],
  };
  w.deps = {
    port: () => w.port, now: () => w.time,
    latest: async () => w.record,
    read: async () => { w.reads++; return w.value; },
    reset: async () => { w.writes.push(''); w.value = ''; },
    get: async (target, port) => { w.calls.push([target, port]); return target === url ? rejected : good; },
    log: (_, msg) => w.logs.push(msg), tell: (id) => w.notices.push(id),
  };
  w.start = () => new C.ChannelRepair(w.deps);
  return w;
}

async function main() {
  const { get } = require('../../electron/roblox-app');
  await assert.rejects(get(url, { settingsProbe: true, redirects: 0 }), /require the engine/);
  await assert.rejects(get(url, { settingsProbe: true, socksPort: 1, connect: () => {} }), /require the engine/);
  await assert.rejects(get(url, { settingsProbe: true, socksPort: 1, connect: async () => null, redirects: 0 }), /engine connection/);
  assert.deepEqual(C.parseLog(log), { channel: 'live', file });
  t.ok(C.parseLog(log + success).success, 'a later successful retry takes precedence');
  for (const bad of [url + '?foo', url.replace('roblox.com', 'roblox.com.evil'), url.replace('https:', 'http:'),
    url.replace('/live/', '/../'), url.replace(file, 'a.dcz'), url.replace('PCDesktopClient', 'Studio')]) {
    assert.equal(C.parseLog(log.replace(url, bad)), null);
  }
  t.ok(!C.parseLog(log.replace('403', '500')) && !C.parseLog(log.replace('403', '401')), 'only exact Player CDN paths and settings failures');
  const reg = (text) => C.readChannel(async () => 'HKEY_CURRENT_USER\\...\r\n    www.roblox.com    ' + text + '\r\n');
  t.ok(await reg('REG_SZ    LIVE') === 'LIVE' && await reg('REG_SZ    ') === '' &&
    await reg('REG_SZLIVE') === null && await reg('REG_EXPAND_SZ    LIVE') === null && await reg('REG_SZ    a/b') === null, 'only a simple REG_SZ can be changed');

  if (process.platform === 'win32') {
    const win = require('../../electron/win-reg');
    const key = 'HKCU\\Software\\ShroudlyChannelTest-' + require('crypto').randomUUID();
    const run = ([op, , ...args]) => win.run([op, key, ...args]);
    try {
      await win.run(['add', key, '/v', 'www.roblox.com', '/t', 'REG_SZ', '/d', 'LIVE', '/f']);
      assert.equal(await C.readChannel(run), 'LIVE');
      await C.resetChannel(run);
      t.ok(await C.readChannel(run) === '', 'Windows: REG_SZ reset reads back as empty in an isolated test key');
    } finally { await win.run(['delete', key, '/f']); }
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-channel-'));
  try {
    const put = (name, text) => fs.writeFileSync(path.join(dir, '0.751.0_' + name + '_last.log'), text);
    put(stamp + '_Player_123AB', log);
    put('20261220T111712Z_Player_123AB_CrashHandler', success);
    put('20261220T111712Z_Studio_123AB', success);
    const now = fixture().time;
    t.ok((await C.latest(dir, now)).channel === 'live' && !await C.latest(dir, now + 3600000), 'only a recent Player startup');
    put('20261220T111712Z_Player_123AB', success);
    t.ok((await C.latest(dir, now)).success, 'a new successful launch retires earlier failures');
    const live = fixture();
    const monitor = new C.ChannelRepair({ ...live.deps, latest: undefined, dir });
    try {
      monitor.start();
      await monitor.run();
      t.ok(!live.reads && !live.calls.length, 'successful startup: no registry or network check');
      put('20261220T111713Z_Player_123AB', log);
      for (let i = 0; i < 50 && !live.notices.length; i++) await new Promise((r) => setTimeout(r, 100));
      t.ok(live.writes.length === 1 && live.notices.join() === 'robloxChannelFixed',
        'a new failed startup triggers automatic repair without a process poll');
    } finally { monitor.stop(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  for (const [reason, change] of [
    ['off', (w) => { w.port = null; }],
    ['missing log', (w) => { w.record = null; }],
    ['no override', (w) => { w.value = ''; }],
    ['another channel', (w) => { w.value = 'production'; }],
    ['valid bucket', (w) => { w.deps.get = async () => good; }],
    ['generic denial', (w) => { w.deps.get = async () => ({ ...rejected, body: Buffer.from('Forbidden') }); }],
    ['different code', (w) => { w.deps.get = async () => ({ ...rejected, body: Buffer.from(rejected.body.toString().replace('5', '6')) }); }],
    ['no default', (w) => { w.deps.get = async () => rejected; }],
    ['HTML block page', (w) => { w.deps.get = async (u) => u === url ? rejected : { ...good, body: Buffer.from('<html>blocked</html>') }; }],
    ['truncated frame', (w) => { w.deps.get = async (u) => u === url ? rejected : { ...good, body: good.body.subarray(0, -1) }; }],
    ['TLS failure', (w) => { w.deps.get = async () => { throw new Error('TLS'); }; }],
    ['port changed', (w) => { w.deps.get = async () => { w.port++; return rejected; }; }],
    ['mode stopped', (w) => { w.deps.get = async () => { w.port = null; return rejected; }; }],
    ['mode off at final read', (w) => { w.deps.read = async () => { if (++w.reads === 2) w.port = null; return w.value; }; }],
    ['channel changed', (w) => { w.deps.get = async (u) => { w.value = 'beta'; return u === url ? rejected : good; }; }],
    ['Player recovered', (w) => { w.deps.get = async (u) => { w.record = { success: true, stamp }; return u === url ? rejected : good; }; }],
  ]) {
    const w = fixture();
    change(w);
    await w.start().run();
    assert.deepEqual(w.notices, []);
    if (reason === 'off' || !w.record) assert.equal(w.reads, 0);
    t.ok(!w.writes.length, reason + ': no registry change');
  }

  {
    const stopped = fixture();
    const monitor = stopped.start();
    stopped.deps.get = async (u) => {
      if (u === url) return rejected;
      monitor.stop();
      return good;
    };
    await monitor.run();
    t.ok(!stopped.writes.length && !stopped.notices.length, 'a stopped session cannot write even if the port is reused');
  }
  {
    const refused = fixture();
    refused.deps.reset = async () => { throw new Error('denied'); };
    const held = await refused.start().run();
    t.ok(held && !refused.notices.length && refused.value === 'LIVE',
      'a refused write still holds the failed Player without reporting a fix');
  }
  const w = fixture();
  const c = w.start();
  assert.deepEqual(await Promise.all([c.run(), c.run(), c.run()]), [true, true, true]);
  assert.deepEqual(w.calls, [[url, 10808], [base + file, 10808]]);
  assert.deepEqual(w.writes, ['']);
  t.ok(w.notices.join() === 'robloxChannelFixed' && !JSON.stringify(c).includes('LIVE'),
    'overlapping checks share one reset without retaining the old value');
  w.value = 'LIVE';
  w.record.stamp = '20261220T111750Z';
  w.time += 10000;
  await c.run();
  t.ok(w.writes.length === 1 && w.notices.length === 1 && w.logs.some((msg) => msg.includes('paused')),
    'a launcher setting it again during cooldown is only logged');
  w.time += 61000;
  await c.run();
  t.ok(w.writes.length === 2 && w.calls.length === 4, 'another launch is revalidated after the cooldown');
  w.value = 'LIVE';
  w.time += 61000;
  t.ok(await c.run() && w.writes.length === 2, 'no repeated write for the same launch even after cooldown');
  w.record = { success: true, stamp: '20261220T111751Z' };
  const before = w.reads;
  t.ok(!await c.run() && w.reads === before, 'successful relaunch clears the hold without reading the registry');
  t.ok(!w.logs.join().includes(file) && !w.logs.join().includes('LIVE'), 'no bucket, URL or channel value logged');
  console.log('roblox-channel: ' + t.count + ' passed');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
