'use strict';

/* The Tauri build, started as a person's computer starts it, on this OS:
 *
 *   1. at login (--autostart; on macOS as a login item started with no
 *      argument): the shell and its Node part up and talking,
 *      the tray icon set, no window, the memory both use;
 *   2. a second start: the first one opens its window (the one-copy lock
 *      hands it over), the page loads and calls the app (IPC), synchronous
 *      calls included, and the second start ends by itself;
 *   3. left unused, the window closes by itself: its process ends, and with
 *      it the web view's, and the memory is that of the tray-only start;
 *   4. the shell killed outright: the Node part ends by itself soon after
 *      (it puts the system proxy back as it goes), nothing of Shroudly is
 *      left running, and the bridge's pipes are gone from the temp folder;
 *   5. the icon hidden and shown, a restart, a quit;
 *   6. a quick update (electron/quick-update.js): its code, its preload and
 *      its page run in this shell; one that does not start, and one whose
 *      window stays blank, are taken back by themselves;
 *   7. the window made as large as the screen and back, twice: all of the
 *      screen, then where it was, whole (Windows and macOS).
 *
 *   SHROUDLY_TAURI_BIN=<shell binary> [SHROUDLY_NODE=<node>] [SHROUDLY_APP_DIR=<app>] node tests/e2e/tauri.test.js
 *
 * What the line between the two carries is read from the Node part's trace
 * (SHROUDLY_LINK_TRACE). Settings go to a folder of their own; nothing
 * starts protection (autoMode off), so the machine's proxy is not touched. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const BIN = process.env.SHROUDLY_TAURI_BIN;
if (!BIN || !fs.existsSync(BIN)) { console.error('SHROUDLY_TAURI_BIN: the built shell binary'); process.exit(1); }
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const IDLE_MS = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let count = 0;
const ok = (c, msg) => { if (!c) throw new Error(`FAIL: ${msg}`); count++; console.log(`  ok  ${msg}`); };
async function until(f, ms, step = 250) { const end = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(step); } }

/* Every process: pid, parent, resident MB, name. */
function processes() {
  if (WIN) {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.Name)" }'], { encoding: 'utf8', timeout: 120000 });
    return out.split(/\r?\n/).map((l) => l.trim().split(' ')).filter((p) => p.length >= 4)
      .map(([pid, ppid, ws, ...name]) => ({ pid: +pid, ppid: +ppid, mb: +ws / 1048576, name: name.join(' ') }));
  }
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' });
  return out.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 4)
    .map(([pid, ppid, rss, ...name]) => ({ pid: +pid, ppid: +ppid, mb: +rss / 1024, name: name.join(' ') }));
}
function tree(root, all = processes()) {
  const out = []; const want = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of all) if (!out.includes(p) && (want.has(p.pid) || want.has(p.ppid))) { out.push(p); want.add(p.pid); grew = true; }
  }
  return out;
}
/* What macOS takes a process for: Foreground (in the Dock), UIElement (menu
 * bar only), or '' before it is known to it. */
function dockType(pid) {
  try {
    const asn = execFileSync('lsappinfo', ['find', `pid=${pid}`], { encoding: 'utf8', timeout: 10000 }).trim().split('\n')[0];
    if (!asn) return '';
    return (execFileSync('lsappinfo', ['info', asn], { encoding: 'utf8', timeout: 10000 }).match(/type="(\w+)"/) || [])[1] || '';
  } catch { return ''; }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/* The memory of the shell, its Node part and the web view's own processes,
 * by the measure the Electron build's test uses (memory.js: macOS's
 * footprint, Windows's private working set, Linux's own PSS). macOS starts
 * WebKit's processes for the app itself (not as its children): those that
 * appeared since the test began are counted too. */
const { measure, describe } = require('./memory');
const WEBVIEW = /com\.apple\.WebKit|WebKitWebProcess|WebKitNetworkProcess|msedgewebview2/i;
let webviewBefore = new Set();
const webviewNow = () => processes().filter((p) => WEBVIEW.test(p.name) && !webviewBefore.has(p.pid));
async function memory(label, root, keep = () => true) {
  const inTree = new Set(tree(root).map((p) => p.pid));
  const extra = webviewNow().filter((p) => !inTree.has(p.pid) && keep(p)).map((p) => ({ pid: p.pid, kind: path.basename(p.name) }));
  const m = await measure(root, [], extra);
  console.log(`  ·   ${describe(label, m)}`);
  return m;
}

/* ── 7. as large as the screen and back. ── On Windows the least size, set
 * again as the window moved, took "maximised" away from it: as wide as the
 * screen at the place it had, half of it past the edge. ── */
async function maximised(r, env, copy, ud) {
  const ask = async (what) => {
    const had = (r.log.match(/\[e2e win\] /g) || []).length;
    const c = spawn(BIN, [`--user-data-dir=${ud}`, `--e2e=${what}`], { env: { ...env, SHROUDLY_APP_DIR: copy, SHROUDLY_LINK_TRACE: '', SHROUDLY_SHELL_TRACE: '' }, stdio: 'ignore' });
    c.on('error', () => {});
    const all = await until(() => { const m = [...r.log.matchAll(/\[e2e win\] (\{.*\})/g)]; return m.length > had ? m : null; }, 30000);
    ok(!!all, `the window told where it is (${what})`);
    return JSON.parse(all.pop()[1]);
  };
  const near = (a, b, d) => Math.abs(a - b) <= d;
  const was = await ask('win-small');
  ok(!was.max && was.b.width < was.work.width - 100, `made narrower than the screen first (${JSON.stringify(was)})`);
  for (let i = 1; i <= 2; i++) {
    const m = await ask('win-max');
    ok(m.max && near(m.b.width, m.work.width, 24) && near(m.b.height, m.work.height, 24) && near(m.b.x, m.work.x, 12) && near(m.b.y, m.work.y, 12), `made large, time ${i}: all of the screen (${JSON.stringify(m)})`);
    const n = await ask('win-max');
    ok(!n.max && ['x', 'y', 'width', 'height'].every((k) => near(n.b[k], was.b[k], 3)), `and back, time ${i}: where it was and as large as it was (${JSON.stringify(n.b)}, before ${JSON.stringify(was.b)})`);
  }
}

/* ── 6. quick updates, in this very shell. The app it runs is a copy of its
 * own that trusts a key made here (SHROUDLY_APP_DIR). ── */
async function quickUpdates({ env, ud, holds }) {
  const crypto = require('crypto');
  const Q = require('../../electron/quick-update');
  const Tool = require('../../scripts/quick-update');
  const real = fs.realpathSync(BIN);
  const inst = [path.join(path.dirname(real), 'resources'), path.join(path.dirname(real), '..', 'Resources'), path.join(path.dirname(real), '..', 'resources')]
    .map((d) => path.join(d, 'app.asar.unpacked')).find((d) => fs.existsSync(path.join(d, 'electron', 'host.js')));
  ok(!!inst, 'the installed app beside the shell');
  const dir = path.join(fs.realpathSync(ud), 'quick test');
  const copy = path.join(dir, 'app.asar.unpacked');
  fs.cpSync(inst, copy, { recursive: true, filter: (f) => path.relative(inst, f) !== path.join('electron', 'tools') });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const rc = path.join(copy, 'electron', 'remote-config.js');
  fs.writeFileSync(rc, fs.readFileSync(rc, 'utf8').replace(require('../../electron/remote-config').PUBLIC_KEY, key));
  const app = JSON.parse(fs.readFileSync(path.join(copy, 'package.json'), 'utf8')).version;
  const own = Tool.collect(copy);
  const add = (f, s) => Buffer.concat([own[f], Buffer.from(s)]);
  const ud2 = path.join(dir, 'data');
  const put = (n, change) => {
    const p = Tool.make({ files: { ...own, ...change }, app, n, key: privateKey });
    Q.put(ud2, app, Q.open(p.text, { app, n, sha: p.sha256, key }));
  };
  fs.mkdirSync(ud2);
  fs.copyFileSync(path.join(ud, 'config.json'), path.join(ud2, 'config.json'));
  const start = (args = []) => {
    const r = { log: '', over: null };
    r.c = spawn(BIN, [`--user-data-dir=${ud2}`, ...args], { env: { ...env, SHROUDLY_APP_DIR: copy, SHROUDLY_IDLE_RELEASE_MS: '600000' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [r.c.stdout, r.c.stderr]) s.on('data', (d) => { r.log += d; });
    r.c.on('exit', (code, sig) => { r.over = { code, sig }; });
    holds(r.c);
    return r;
  };
  const quit = async (r) => {
    const c = spawn(BIN, [`--user-data-dir=${ud2}`, '--e2e=quit'], { env: { ...env, SHROUDLY_APP_DIR: copy, SHROUDLY_LINK_TRACE: '', SHROUDLY_SHELL_TRACE: '' }, stdio: 'ignore' });
    c.on('error', () => {});
    return until(() => processes().filter((p) => path.basename(p.name) === path.basename(BIN)).length === 0, 30000);
  };
  const count = (r, re) => (r.log.match(re) || []).length;
  let r = null;
  try {
    put(1, {
      'electron/main.js': add('electron/main.js', "\nconsole.log('QUICK main');\nrequire('electron').ipcMain.on('quick:test', (e, what) => console.log(`QUICK ${what}`));\n"),
      'electron/preload.js': add('electron/preload.js', "\nwindow.addEventListener('DOMContentLoaded', () => ipcRenderer.send('quick:test', document.querySelector('meta[name=quick-test]') ? 'page' : 'old page'));\n"),
      'out/index.html': Buffer.from(own['out/index.html'].toString('utf8').replace('<head>', '<head><meta name="quick-test"/>')),
    });
    r = start();
    ok(await until(() => /QUICK main/.test(r.log) || r.over, 60000) && !r.over, 'a quick update: its code runs');
    ok(await until(() => /QUICK (old )?page/.test(r.log), 60000) && !/QUICK old page/.test(r.log), 'its preload and its own page, in the window');
    ok(await until(() => /window:up/.test(r.log), 60000), 'and that window says it is up');
    const upAt = Date.now();
    if (process.platform !== 'linux') await maximised(r, env, copy, ud2);
    else console.log('  ·   no window manager here; making the window as large as the screen is not checked');
    // Longer than a window that stays blank is given.
    await sleep(Math.max(0, 36000 - (Date.now() - upAt)));
    ok(!r.over && Q.readState(ud2, app).n === 1 && !Q.readState(ud2, app).bad.length && count(r, /"op":"win\.create"/g) === 1, 'and it is still in use half a minute later, never taken for a blank one');
    ok(await quit(r), 'it quits like any other');
    ok(Q.readState(ud2, app).n === 1 && Q.readState(ud2, app).tries === 0, 'a start the user ended is no failure');

    put(2, { 'electron/main.js': Buffer.from("throw new Error('QUICK broken');\n") });
    r = start(['--autostart']);
    ok(await until(() => /"op":"tray\.create"/.test(r.log), 90000) && /QUICK broken/.test(r.log) && !/QUICK main/.test(r.log), 'one that does not start: Shroudly comes back by itself, as installed');
    ok(Q.readState(ud2, app).bad.includes(2) && Q.readState(ud2, app).n === 0, 'and it is not used again');
    ok(await quit(r), 'that quits too');

    put(3, { 'out/index.html': Buffer.from('<!DOCTYPE html><title>blank</title>') });
    r = start();
    ok(await until(() => count(r, /"op":"win\.create"/g) >= 2 && count(r, /window:up/g) >= 1, 120000), 'one whose window stays blank: Shroudly starts again as installed, its window up');
    ok(Q.readState(ud2, app).bad.includes(3), 'and it is not used again either');
    ok(await quit(r), 'nothing of Shroudly is left');
  } catch (e) {
    if (r) console.error(`--- quick update ---\n${r.log.slice(-60000)}`);
    throw e;
  }
}

(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-tauri-'));
  // autoUpdate off: a quick update that is out for this very version is not
  // fetched in the middle (some 60 MB until the next start, and a restart).
  fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify({
    autoUpdate: false, autoMode: false, showNotifications: false, minimizeToTray: true, autoStart: false, language: 'tr', storeAppsModeOffAt: Date.now(),
  }));
  const env = { ...process.env, SHROUDLY_LINK_TRACE: '1', SHROUDLY_SHELL_TRACE: '1', SHROUDLY_E2E: '1', SHROUDLY_TRAY: 'present', SHROUDLY_IDLE_RELEASE_MS: String(IDLE_MS) };
  delete env.ELECTRON_RUN_AS_NODE;
  webviewBefore = new Set(processes().filter((p) => WEBVIEW.test(p.name)).map((p) => p.pid));
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('shroudly-') && n !== path.basename(ud)));

  let log = '';
  const lines = () => log.split('\n');
  // (Counted wherever they stand: the shell and the window's process write to
  // the same pipe, a piece of a line at a time, and one begins inside the
  // other's. Only what goes out has an "op".)
  const outs = (op) => log.split(`{"op":"${op}"`).length - 1;
  const ins = (re) => lines().filter((l) => l.includes('[link in]') && re.test(l)).length;

  // macOS: started as SMAppService starts a login item (macOS 13 and
  // later): no --autostart and no Apple event saying so, the item on,
  // launchd the parent, the session a minute old (tauri/src/login.rs).
  // Every login start once opened the window, whose process put Shroudly in
  // the Dock at each start of the Mac.
  const loginEnv = MAC ? { SHROUDLY_TEST_LOGIN_ITEM: '1', SHROUDLY_TEST_PARENT_LAUNCHD: '1', SHROUDLY_TEST_SESSION_AGE: '60' } : {};
  const app = spawn(BIN, [`--user-data-dir=${ud}`, ...(MAC ? [] : ['--autostart'])], { env: { ...env, ...loginEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.on('data', (d) => { log += d; });
  app.stderr.on('data', (d) => { log += d; });
  let ended = null;
  app.on('exit', (code, sig) => { ended = { code, sig }; });

  let node = 0;
  let later = null;
  try {
    // ── 1. at login ──
    // macOS: never in the Dock, from the first moment on. Until 2.7.18 it was
    // for half a second, and a busy login left it there: Shroudly in the
    // Dock from sign-in on, and its window a second icon beside it.
    const types = new Set();
    const look = () => { if (MAC) { const t = dockType(app.pid); if (t) types.add(t); } };
    ok(await until(() => { look(); return outs('tray.create') > 0 || ended; }, 60000, MAC ? 50 : 250) && !ended, 'started at login: the Node part is up and has set the tray icon');
    await sleep(4000);
    look();
    if (MAC) ok(types.size === 1 && types.has('UIElement'), `macOS: never in the Dock as it starts (seen as ${[...types].join(', ') || 'nothing'})`);
    if (WIN) ok(/taskbar id: 0 /.test(log), 'Windows: the taskbar knows it by the name its shortcuts carry');
    ok(!ended, 'still running');
    ok(outs('win.create') === 0, 'no window at login, only the tray');
    if (MAC) ok(/login start: event [^,]*, item true, launchd true: true/.test(log), 'macOS: a login item started without the Apple event is known as a login start');
    ok(!/\[link down\]/.test(log), 'the line between shell and Node part held');
    const kids = tree(app.pid).filter((p) => p.pid !== app.pid && /node/i.test(path.basename(p.name)));
    node = kids.length ? kids[0].pid : 0;
    ok(node > 0, `the Node part runs under the shell (pid ${node})`);
    // No window yet, so no web view of ours (the tree check above): WebKit
    // processes that macOS started meanwhile belong to something else on
    // the machine and are not counted from here on.
    const notOurs = webviewNow();
    for (const p of notOurs) webviewBefore.add(p.pid);
    if (notOurs.length) console.log(`  ·   not counted: ${notOurs.map((p) => `${path.basename(p.name)} ${p.pid}`).join(', ')} (started by the system before any window)`);
    const atLogin = await memory('tray only', app.pid);

    // ── 2. a second start opens the window ──
    const second = spawn(BIN, [`--user-data-dir=${ud}`], { env: { ...env, SHROUDLY_LINK_TRACE: '' }, stdio: 'ignore' });
    let secondEnded = null;
    second.on('exit', (code) => { secondEnded = { code }; });
    ok(await until(() => ins(/"type":"second-instance"/) > 0, 30000), 'a second start: the first one is told (the one-copy lock)');
    ok(await until(() => secondEnded, 20000), `the second start ended by itself (code ${secondEnded && secondEnded.code})`);
    ok(await until(() => outs('win.create') > 0, 20000), 'the window is made');
    const made = lines().find((l) => /^\[link out(-sync)?\]/.test(l) && l.includes('"op":"win.create"')) || '';
    const wide = Number((made.match(/"width":(\d+)/) || [])[1] || 0);
    if (wide) ok(wide >= 980 && !/"maxWidth"/.test(made), `wide, with the site list beside the map, and as wide as the user likes (${wide})`);
    else console.log('  ·   the window size is not in the trace; not checked');
    ok(await until(() => ins(/"ev":"win".*"type":"ready-to-show"/) > 0, 30000), 'the page has loaded (ready-to-show)');
    ok(await until(() => ins(/"ev":"ipc"/) >= 3, 30000), `the page talks to the app (${ins(/"ev":"ipc"/)} calls so far)`);
    await sleep(3000);
    ok(!ended && !/\[link down\]/.test(log), 'everything still up with the window open');
    await memory('window open', app.pid);
    if (MAC) {
      const seen = tree(app.pid).filter((p) => path.basename(p.name) === path.basename(BIN)).map((p) => dockType(p.pid));
      ok(seen.filter((t) => t === 'Foreground').length === 1 && dockType(app.pid) === 'UIElement', `macOS: the window is the one icon in the Dock (${seen.join(', ')})`);
    }
    if (process.platform === 'linux') {
      // The menu entry's StartupWMClass (electron-builder: the product's
      // name): the dock puts the window under the pinned Shroudly by it.
      let x = null;
      try { x = execFileSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8', timeout: 10000 }); } catch {}
      if (x === null) console.log('  ·   no xwininfo here; the window class is not checked');
      else ok(/\("[^"]*" "Shroudly"\)/.test(x), `Linux: the window's class is the menu entry's (${(x.match(/\("[^"]*" "[^"]*"\)/g) || []).join(' ')})`);
    }
    // The web view's processes: those that came with the window.
    const ours = new Map(webviewNow().map((p) => [p.pid, path.basename(p.name)]));

    // ── 3. left alone: the window closes by itself (main.js's idle release) ──
    const t0 = Date.now();
    ok(await until(() => ins(/"ev":"win".*"type":"closed"/) > 0, IDLE_MS + 30000), `left unused: the window closed by itself after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await sleep(5000);   // the shell gives memory back 3 s after a window is gone (trim.rs)
    ok(!ended && !/\[link down\]/.test(log), 'back in the tray, still running');
    // The window had a process of its own (tauri/src/winhost.rs): it is
    // gone, and with it every process of the web view's.
    // One look at the processes for both: a program the Node part starts
    // between two looks (powershell.exe) counted as the window's.
    const all = processes();
    const nodeTree = new Set(tree(node, all).map((p) => p.pid));
    const others = tree(app.pid, all).filter((p) => p.pid !== app.pid && !nodeTree.has(p.pid));
    ok(others.length === 0, `the window's process has ended${others.length ? ` (left: ${others.map((p) => path.basename(p.name)).join(', ')})` : ''}`);
    const oursLeft = () => webviewNow().filter((p) => ours.has(p.pid));
    const gone = await until(() => oursLeft().length === 0, MAC ? 30000 : 10000);
    const leftNames = () => oursLeft().map((p) => `${path.basename(p.name)} ${p.pid}`).join(', ');
    if (!gone && MAC && others.length === 0) {
      // macOS's WebKit processes live only while the app that opened them
      // does, and the window's process has ended (checked above): the ones
      // left were started at the same time by something else on the runner.
      console.log(`  ·   WebKit processes still running, not the window's (its process has ended): ${leftNames()}`);
      for (const p of oursLeft()) ours.delete(p.pid);
    } else {
      ok(gone, `none of the web view's processes is left (${ours.size} came with the window${gone ? '' : `; left: ${leftNames()}`})`);
    }
    const strangers = webviewNow().filter((p) => !ours.has(p.pid));
    if (strangers.length) console.log(`  ·   WebKit processes started meanwhile by something else: ${strangers.map((p) => `${path.basename(p.name)} ${p.pid}`).join(', ')}`);
    // Measured once the window's processes are gone (macOS's WebKit ones
    // take a few seconds to end after the window's process has).
    const after = await memory('after the window closed', app.pid, (p) => ours.has(p.pid));
    ok(after.total < atLogin.total + 15, `the memory after the window is that of the tray-only start (${after.total.toFixed(0)} MB, ${atLogin.total.toFixed(0)} MB at login)`);

    // ── 3b. a link Games and apps mode took over (Roblox's Play button in a
    // browser runs "Shroudly --open-link=<class> -- <link>"): it is a job of
    // its own that starts the program and ends, never a second start that
    // only brings the window up (issues #116, #118, #119) ──
    const toldBefore = ins(/"type":"second-instance"/);
    const madeBefore = outs('win.create');
    const link = spawn(BIN, ['--open-link=shroudly-e2e-none', '--', 'shroudly-e2e-none:play'], { env: { ...env, SHROUDLY_LINK_TRACE: '' }, stdio: 'ignore' });
    let linkEnded = null;
    link.on('exit', (code) => { linkEnded = { code }; });
    ok(await until(() => linkEnded, 30000), `a link opened through Shroudly: handled on its own, and that start ended (code ${linkEnded && linkEnded.code})`);
    await sleep(2000);
    ok(ins(/"type":"second-instance"/) === toldBefore && outs('win.create') === madeBefore, '…the running copy was not handed it: no window came up');

    // ── 4. the shell killed, with the window open again: the Node part and
    // the window's own process follow (a window process left would keep
    // Shroudly on the Dock, a tile that opens a new copy) ──
    const madeNow = outs('win.create');
    const third = spawn(BIN, [`--user-data-dir=${ud}`], { env: { ...env, SHROUDLY_LINK_TRACE: '' }, stdio: 'ignore' });
    third.on('error', () => {});
    ok(await until(() => outs('win.create') > madeNow, 30000), 'the window made again (a second start)');
    await sleep(3000);
    const nodeNow = new Set(tree(node).map((p) => p.pid));
    const hosts = tree(app.pid).filter((p) => p.pid !== app.pid && !nodeNow.has(p.pid) && path.basename(p.name) === path.basename(BIN));
    console.log(`  ·   the window's own processes: ${hosts.length ? hosts.map((p) => p.pid).join(', ') : 'none (the window is in the shell)'}`);
    if (WIN) execFileSync('taskkill', ['/F', '/PID', String(app.pid)], { stdio: 'ignore' }); else process.kill(app.pid, 'SIGKILL');
    ok(await until(() => ended, 10000), 'the shell is gone');
    ok(await until(() => hosts.every((p) => !alive(p.pid)), 15000), `the open window's process ended with the shell${hosts.some((p) => alive(p.pid)) ? ` (left: ${hosts.filter((p) => alive(p.pid)).map((p) => p.pid).join(', ')})` : ''}`);
    const nodeEnded = await until(() => !alive(node), 15000);
    // Once it did not (Windows x64, 2027-01-02, the same commit green on the
    // other six): what it still had running, and whether it was only slow.
    if (!nodeEnded) {
      const has = tree(node).filter((p) => p.pid !== node).map((p) => `${path.basename(p.name)} ${p.pid}`);
      console.log(`  ·   the Node part is still there, with ${has.join(', ') || 'nothing it started'}; ${await until(() => !alive(node), 30000) ? 'it ended later' : 'and still 30 s later'}`);
    }
    ok(nodeEnded, 'the Node part ended by itself once the shell was gone');
    await sleep(1000);
    const left = processes().filter((p) => p.pid === node || p.ppid === node);
    ok(left.length === 0, 'nothing it started is left running');

    // ── 5. the icon hidden and shown again, a restart, a quit: the shell
    // ends each time by itself with code 0, never by a crash. The icon was
    // once let go outside the main thread, which macOS 27 ends a program for:
    // every update "quit unexpectedly", a restart did not come back, and
    // hiding the icon ended Shroudly ──
    log = '';
    const again = spawn(BIN, [`--user-data-dir=${ud}`, '--autostart'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    again.stdout.on('data', (d) => { log += d; });
    again.stderr.on('data', (d) => { log += d; });
    let over = null;
    again.on('exit', (code, sig) => { over = { code, sig }; });
    later = again;
    const how = () => (over ? `code ${over.code}, signal ${over.sig}` : 'still running');
    const removed = () => lines().filter((l) => / tray icon removed @/.test(l)).length;
    const tell = (what) => { const c = spawn(BIN, [`--user-data-dir=${ud}`, `--e2e=${what}`], { env: { ...env, SHROUDLY_LINK_TRACE: '', SHROUDLY_SHELL_TRACE: '' }, stdio: 'ignore' }); c.on('error', () => {}); };
    const shells = () => processes().filter((p) => path.basename(p.name) === path.basename(BIN));
    ok(await until(() => outs('tray.create') === 1 || over, 60000) && !over, 'started again, with its icon');
    await sleep(3000);
    tell('tray-off');
    ok(await until(() => removed() === 1 || over, 20000) && !over, `the icon hidden: taken away on the main thread (${how()})`);
    await sleep(2000);
    ok(!over && !/\[link down\]/.test(log), `Shroudly goes on without its icon (${how()})`);
    tell('tray-on');
    ok(await until(() => outs('tray.create') === 2 || over, 20000) && !over, 'the icon shown again');
    await sleep(1000);
    tell('restart');
    ok(await until(() => over, 30000) && over.code === 0 && !over.sig, `a restart: the first copy ended by itself (${how()})`);
    ok(await until(() => outs('tray.create') === 3, 60000), 'the restart came back, with its icon');
    await sleep(3000);
    tell('quit');
    ok(await until(() => outs('app.exit') === 2 && shells().length === 0, 30000), `a quit: nothing of Shroudly is left (${shells().length} left)`);
    // (its last words may still be on their way here when it is gone)
    ok(await until(() => removed() === 3, 5000), `the icon was taken away on the main thread each time (${removed()})`);
    const stray = fs.readdirSync(os.tmpdir()).filter((n) => /^shroudly-[0-9a-f]{16}$/.test(n) && !before.has(n));
    ok(stray.length === 0, 'no pipe folder left in the temp folder');
    later = null;
    await quickUpdates({ env, ud, holds: (c) => { later = c; } });
  } catch (e) {
    console.error(e.message);
    console.error('--- shell and Node output ---');
    console.error(lines().slice(-1500).join('\n'));
    try { if (!ended) { if (WIN) execFileSync('taskkill', ['/F', '/T', '/PID', String(app.pid)], { stdio: 'ignore' }); else process.kill(app.pid, 'SIGKILL'); } } catch {}
    try { if (node && alive(node)) process.kill(node, 'SIGKILL'); } catch {}
    if (later) for (const p of processes()) if (path.basename(p.name) === path.basename(BIN)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
    process.exitCode = 1;
  } finally {
    await sleep(500);
    fs.rmSync(ud, { recursive: true, force: true });
  }
  if (!process.exitCode) console.log(`tauri: ${count} passed`);
})();
