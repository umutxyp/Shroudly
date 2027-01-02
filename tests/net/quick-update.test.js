'use strict';

/* Quick updates (electron/quick-update.js): only the owner's signed package
 * for this very version runs, checked again at every start; one that does not
 * work is taken back. The start itself with the real host.js, a stand-in app. */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { suite } = require('./helpers');
const Q = require('../../electron/quick-update');
const Tool = require('../../scripts/quick-update');
const R = require('../../electron/remote-config');

const ROOT = path.join(__dirname, '..', '..');
const t = suite('quick-update');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const APP = '9.9.9';
const files = (o = {}) => Object.fromEntries(Object.entries({ 'electron/main.js': 'console.log("MAIN new", __dirname, require("dep"), require("electron").who, JSON.stringify(process.shroudlyQuick.n));', 'electron/host.js': '', 'electron/boot.js': 'exports.setProcessName = () => {};', 'electron/shim/electron.js': 'module.exports = { who: "new shim", _start() {}, app: { relaunch() { console.log("RELAUNCH"); } } };', 'out/index.html': '<p>new</p>', 'out/_next/static/chunks/app/page-1.js': 'x', 'locales/en.json': '{}', 'package.json': `{"version":"${APP}"}`, ...o }).map(([k, v]) => [k, Buffer.from(v)]));
const pack = (o = {}) => Tool.make({ files: files(o.files), app: o.app || APP, n: o.n || 1, key: o.key || privateKey });
const refused = (f) => { try { f(); return null; } catch (e) { return e.message; } };

for (const p of ['electron/a.js', 'out/_next/static/chunks/app/(x)/page-1a.js', 'out/logos/classic.png', 'locales/tr.json', 'package.json']) t.ok(Q.allowed(p), `may hold ${p}`);
for (const p of ['../a.js', 'electron/../../a.js', '/electron/a.js', 'electron/tools/core/x.js', 'electron/a.exe', 'electron/a.dll', 'node_modules/a.js', 'electron\\a.js', 'C:/a.js', 'electron/.hidden/a.js', 'package-lock.json', 'electron/a']) t.ok(!Q.allowed(p), `may not hold ${p}`);

const good = pack();
const opts = { app: APP, n: 1, sha: good.sha256, key: KEY };
t.ok(Q.open(good.text, opts).files.size === Object.keys(files()).length, 'the owner\'s package, named by the remote settings, opens');
t.ok(/not the file/.test(refused(() => Q.open(good.text, { ...opts, sha: 'a'.repeat(64) }))), 'another file than the one named: refused');
const forged = pack({ key: other });
t.ok(/does not check/.test(refused(() => Q.open(forged.text, { ...opts, sha: forged.sha256 }))), 'signed with another key: refused');
t.ok(/does not check/.test(refused(() => Q.open(good.text, { ...opts, app: '9.9.8' }))) && /does not check/.test(refused(() => Q.open(good.text, { ...opts, n: 2 }))), 'for another version or number: refused');
{
  const zlib = require('zlib');
  const j = JSON.parse(zlib.gunzipSync(Buffer.from(good.text, 'base64')));
  const re = (x) => { const b = zlib.gzipSync(JSON.stringify(x)); return refused(() => Q.open(b.toString('base64'), { ...opts, sha: Q.sha256(b) })); };
  t.ok(/not the one signed/.test(re({ ...j, files: { ...j.files, 'electron/main.js': Buffer.from('evil').toString('base64') } })), 'a changed file: refused');
  t.ok(/not the files/.test(re({ ...j, files: { ...j.files, 'electron/more.js': 'eA==' } })), 'a file more: refused');
  // The same key signs remote.json: a remote file's signature is no manifest's.
  const sig = crypto.sign('sha256', Buffer.from(j.manifest), privateKey).toString('base64');
  t.ok(/does not check/.test(re({ ...j, sig })), 'signed without its purpose (as remote.json is): refused');
  const bad = pack({ files: { 'electron/tools/core/x.js': 'x' } });
  t.ok(/does not check/.test(refused(() => Q.open(bad.text, { ...opts, sha: bad.sha256 }))), 'a place it may not write to: refused even when signed');
}
t.ok(JSON.stringify(Q.wanted({ quickUpdate: { n: 2, sha256: 'b'.repeat(64) } })) === JSON.stringify({ n: 2, sha256: 'b'.repeat(64) }) && Q.wanted({ quickUpdate: { n: 0 } }).n === 0 && Q.wanted({}) === null && Q.wanted({ quickUpdate: { n: 2 } }) === null && Q.wanted({ quickUpdate: { n: -1 } }) === null, 'what the remote settings may say');
t.ok(R.engineKey({ quickUpdate: { n: 0 } }) === R.engineKey({}), 'and it restarts no engine');
{
  // The programs, and the pages, a quick update's own code finds: every
  // program in the installed app, the pages in its own folder.
  const res = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-quick-res-'));
  const code = `
    const path = require('path'), fs = require('fs'), M = require('module');
    process.resourcesPath = ${JSON.stringify(res)}; process.shroudlyQuick = { data: ${JSON.stringify(res)}, app: '${APP}', n: 1 };
    process.env.SHROUDLY_APP_DIR = path.join(process.resourcesPath, 'app.asar.unpacked'); process.env.SHROUDLY_RESOURCES = process.resourcesPath;
    const asked = []; const own = ${JSON.stringify(path.join(ROOT, 'electron'))};
    console.log(JSON.stringify({ snow: require(path.join(own, 'snowflake.js')).proxyBinary({ exists: (f) => (asked.push(f), true) }), app: require(path.join(own, 'shim', 'electron.js')).app.getAppPath() }));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, SHROUDLY_BRIDGE_PORT: '', SHROUDLY_HEADLESS: '1' } });
  let o = {}; try { o = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  fs.rmSync(res, { recursive: true, force: true });
  t.ok(String(o.snow).startsWith(path.join(res, 'app.asar.unpacked', 'electron', 'tools')), `its code finds the installed programs (${o.snow || r.stderr.slice(0, 200)})`);
  t.ok(o.app === ROOT, `and its own pages (${o.app})`);
}
t.ok(Tool.needsVersion(['components/x.js', 'electron/main.js', 'locales/tr.json'], {}, {}).length === 0 && Tool.needsVersion(['core/src/a.c', 'tauri/src/ops.rs', 'electron/host.js'], {}, {}).length === 3 && Tool.needsVersion([], { dependencies: { a: '1' } }, { dependencies: { a: '2' } }).length === 1, 'the engine, the shell or a dependency changed: a version, not a quick update');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly quick ü-'));
  try {
    // An installed app: the real host.js and what it needs, a stand-in for the rest.
    const inst = path.join(dir, 'res', 'app.asar.unpacked');
    const put = (f, s) => { fs.mkdirSync(path.dirname(path.join(inst, f)), { recursive: true }); fs.writeFileSync(path.join(inst, f), s); };
    for (const f of ['host.js', 'quick-update.js', 'data-dir.js', 'shim/user-data.js']) put(`electron/${f}`, fs.readFileSync(path.join(ROOT, 'electron', f)));
    put('electron/remote-config.js', fs.readFileSync(path.join(ROOT, 'electron', 'remote-config.js'), 'utf8').replace(R.PUBLIC_KEY, KEY));
    put('electron/boot.js', 'exports.setProcessName = () => {};');
    put('electron/shim/electron.js', 'module.exports = { who: "installed shim", _start() {}, app: { relaunch() { console.log("RELAUNCH"); } } };');
    put('electron/main.js', 'console.log("MAIN installed", require("dep"), require("electron").who, process.shroudlyQuick && process.shroudlyQuick.n);');
    put('node_modules/dep/index.js', 'module.exports = "the installed dep";');
    put('package.json', `{"version":"${APP}"}`);
    const data = path.join(dir, 'data');
    fs.mkdirSync(data);
    const run = (env = {}, args = []) => {
      const r = spawnSync(process.execPath, [path.join(inst, 'electron', 'host.js'), `--user-data-dir=${data}`, ...args], { encoding: 'utf8', env: { ...process.env, SHROUDLY_BRIDGE_PORT: '1', SHROUDLY_RESOURCES: path.join(dir, 'res'), SHROUDLY_EXEC: path.join(dir, 'Shroudly'), ELECTRON_RUN_AS_NODE: '1', ...env } });
      return `${r.stdout}${r.stderr}`;
    };
    const install = (n, o = {}) => { const p = pack({ n, ...o }); Q.put(data, APP, Q.open(p.text, { app: APP, n, sha: p.sha256, key: KEY })); };
    const at = (n) => Q.folder(data, APP, n);
    let out = run();
    t.ok(/MAIN installed the installed dep installed shim 0/.test(out), `none: the installed app (${out.trim().slice(0, 120)})`);

    install(1);
    out = run();
    t.ok(/MAIN new .*app\.asar\.unpacked.*the installed dep new shim 1/.test(out), `one in place: it runs, its own stand-in for Electron, the installed packages (${out.trim().slice(0, 200)})`);
    t.ok(/MAIN installed/.test(run({ SHROUDLY_HEADLESS: '1' })) && /MAIN installed/.test(run({}, ['--restore-proxy'])), 'a job without a window runs the installed app');
    Q.lasted(data, APP);
    t.ok(Q.readState(data, APP).tries === 0, 'a start that lasted is not counted');
    run(); run();
    out = run();
    t.ok(/MAIN installed/.test(out) && Q.readState(data, APP).bad.includes(1), 'two starts that did not last: the installed app');
    run();
    t.ok(!fs.existsSync(at(1)) && Q.readState(data, APP).n === 0, 'and it is gone');

    install(2);
    fs.appendFileSync(path.join(at(2), Q.APP, 'electron', 'main.js'), '\n// changed on disk');
    t.ok(/MAIN installed/.test(run()) && !fs.existsSync(at(2)) && !Q.readState(data, APP).bad.includes(2), 'a file changed on the disk: not run, thrown away, may be fetched again');
    install(2);
    fs.writeFileSync(path.join(at(2), Q.APP, 'electron', 'extra.js'), 'x');
    t.ok(/MAIN installed/.test(run()), 'a file added on the disk: not run');

    install(3, { files: { 'electron/main.js': 'throw new Error("broken");' } });
    out = run();
    t.ok(/broken/.test(out) && /RELAUNCH/.test(out) && Q.readState(data, APP).bad.includes(3) && /MAIN installed/.test(run()), 'one that throws at its start: Shroudly starts again as installed, that number never again');

    install(4);
    fs.writeFileSync(path.join(inst, 'package.json'), '{"version":"9.9.10"}');
    t.ok(/MAIN installed .* 0/.test(run()) && !fs.existsSync(at(4)), 'a new version of Shroudly leaves it behind');
    fs.writeFileSync(path.join(inst, 'package.json'), `{"version":"${APP}"}`);

    // The running app: fetches what the remote settings name, waits for nobody to be there.
    const p5 = pack({ n: 5 });
    let want = { n: 5, sha256: p5.sha256 }, auto = false, away = false, restarts = 0;
    const urls = [], said = [];
    const q = new Q.QuickUpdate({ data, app: APP, key: KEY, lookMs: 20, log: (l, m) => said.push(m), auto: () => auto, want: () => want, mayRestart: async () => away, restart: () => { restarts++; },
      get: async (u) => { urls.push(u); if (/raw\.github/.test(u)) throw new Error('blocked'); return p5.text; } });
    q.start();
    t.ok(await q.look() === false && !urls.length, 'automatic updates off: nothing is fetched');
    auto = true;
    t.ok(await q.look() === true && urls.length === 2 && urls[1].endsWith(`${APP}-5.pack`), 'fetched, from the mirror when GitHub does not answer');
    t.ok(await q.look() === false && urls.length === 2, 'not fetched twice');
    await new Promise((r) => setTimeout(r, 120));
    t.ok(restarts === 0, 'somebody at the computer: no restart');
    away = true;
    await new Promise((r) => setTimeout(r, 120));
    t.ok(restarts === 1 && /MAIN new/.test(run()), 'nobody there: restarted, once, and it runs');
    q.quitting();
    const c = new Q.QuickUpdate({ data, app: APP, current: 5, key: KEY, lookMs: 20, log: (l, m) => said.push(m), want: () => want, mayRestart: async () => true, restart: () => { restarts++; }, get: async () => { throw new Error('x'); } });
    c.start();
    want = null;
    t.ok(await c.look() === false && Q.readState(data, APP).n === 5, 'the remote settings say nothing: it stays');
    want = { n: 0 };
    t.ok(await c.look() === true && Q.readState(data, APP).n === 0, 'number 0 takes it back');
    c.quitting();
    install(6);
    const f = new Q.QuickUpdate({ data, app: APP, current: 6, key: KEY, log: (l, m) => said.push(m), want: () => null, restart: () => { restarts++; }, get: async () => '' });
    const before = restarts;
    f.failed('its window did not come up');
    t.ok(restarts === before + 1 && Q.readState(data, APP).bad.includes(6), 'a window that does not come up: taken back');
    want = { n: 6, sha256: p5.sha256 };
    const g = new Q.QuickUpdate({ data, app: APP, key: KEY, log: (l, m) => said.push(m), want: () => want, get: async () => { throw new Error('asked'); } });
    g.start();
    t.ok(await g.look() === false && said.some((m) => /number 6 was taken back/.test(m)), 'and not fetched again, and the log says why');

    // ── its download on a slow line: as long as something arrives (#209)
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    const net0 = main.indexOf('function netGet(');
    const { EventEmitter } = require('events');
    const answer = (send) => {
      const net = { request: () => { const r = new EventEmitter(); r.abort = () => { r.off = true; }; r.end = () => setImmediate(() => { const res = new EventEmitter(); res.statusCode = 200; r.emit('response', res); send(res); }); return r; } };
      return new Function('require', `${main.slice(net0, main.indexOf('\n}', net0) + 2)}\nreturn netGet;`)(() => ({ net }));
    };
    const drip = (n, ms) => (res) => { let i = 0; const k = setInterval(() => { if (i++ < n) res.emit('data', 'x'); else { clearInterval(k); res.emit('end'); } }, ms); };
    t.ok(await answer(drip(12, 30))('u', { timeout: 5000, stallMs: 150 }) === 'x'.repeat(12), 'slow but never silent: it arrives, however long it takes');
    const silent = await answer((res) => res.emit('data', 'x'))('u', { timeout: 5000, stallMs: 100 }).catch((e) => e.message);
    const trickle = await answer(drip(1000, 20))('u', { timeout: 200, stallMs: 150 }).catch((e) => e.message);
    t.ok(silent === 'the download stalled' && trickle === 'timed out', 'one that falls silent ends, and so does one without an end');
    t.ok(/get: \(url, o\) => netGet\(url, \{ \.\.\.o, timeout: 30 \* 60 \* 1000, stallMs:/.test(main), 'quick updates are fetched that way');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`quick-update: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
