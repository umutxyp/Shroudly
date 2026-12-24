'use strict';

/* Games and apps mode on Windows writes HTTPS_PROXY to HKCU\Volatile
 * Environment, which Windows empties at logoff and never saves, instead of
 * HKCU\Environment, which survives a kill, a restart and a disk image. What
 * this proves:
 *   - everywhere: with the real Windows code over a registry in memory
 *     (reg.exe and PowerShell stood in for), every write goes to Volatile
 *     Environment, nothing is ever written to HKCU\Environment, an older
 *     version's marked values there are removed (apply, clear, the restore at
 *     login, the installer), the user's own are never touched or replaced,
 *     and the change is announced without storing anything: by the engine,
 *     and by PowerShell only when the engine is gone or cannot start
 *   - on Windows CI, for real: a program started by the running Explorer,
 *     with the environment Explorer rebuilt on our announcement, has our
 *     HTTPS_PROXY after the mode is turned on and no longer has it after it
 *     is turned off, and HKCU\Environment never holds any of it; and the
 *     engine's own announcement (shroudly-core --broadcast-env) is enough by
 *     itself, for a PC where PowerShell cannot start (issue #33). Skipped,
 *     saying why, where there is no Explorer in this session. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { ROOT, sleep, suite } = require('./helpers');

const t = suite('volatile-env');
const APP_ENV = path.join(ROOT, 'electron', 'app-env.js');
const WIN_REG = path.join(ROOT, 'electron', 'win-reg.js');
const AppEnv = require(APP_ENV);
const { MARK, NO_PROXY_VALUE, BROADCAST_NAME } = AppEnv;
const VOL = 'HKCU\\Volatile Environment';
const USR = 'HKCU\\Environment';
const MACH = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

/* ── a registry in memory, behind stand-ins for reg.exe and PowerShell ── */
function fakeWindows() {
  const keys = new Map([[VOL, new Map()], [USR, new Map([['Path', '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;']])], [MACH, new Map()]]);
  const log = []; const spawned = [];
  const state = { slow: 0, engine: 'ok' }; const engineAsked = [];
  const find = (m, name) => [...m.keys()].find((n) => n.toUpperCase() === name.toUpperCase());
  const exec = (cmd, args) => {
    // The engine's own registry reader (win-reg.js engineSync), asked when
    // reg.exe did not answer: the same answers, or none (engine: 'dead').
    const viaEngine = !/^reg(\.exe)?$/i.test(cmd) && args[0] === '--reg';
    if (viaEngine) {
      engineAsked.push(args.slice(1));
      if (state.engine === 'dead') throw Object.assign(new Error('spawnSync ETIMEDOUT'), { status: null, signal: 'SIGTERM', code: 'ETIMEDOUT' });
      args = args.slice(1);
    } else if (!/^reg(\.exe)?$/i.test(cmd)) throw new Error(`unexpected program ${cmd}`);
    // reg.exe that starts but does not answer in time (state.slow: how many times).
    else if (state.slow > 0) { state.slow--; throw Object.assign(new Error('spawnSync reg.exe ETIMEDOUT'), { status: null, signal: 'SIGTERM', code: 'ETIMEDOUT' }); }
    const [op, key] = args;
    log.push([op, key, ...args.slice(2)]);
    const name = args[args.indexOf('/v') + 1];
    if (op === 'query') {
      // As execFileSync reports reg.exe's exit 1.
      if (!keys.has(key)) throw Object.assign(new Error('ERROR: The system was unable to find the specified registry key or value.'), { status: 1 });
      const lines = [...keys.get(key)].map(([n, v]) => `    ${n}    REG_SZ    ${v}`);
      return Buffer.from(`\r\n${key.replace(/^HKCU/, 'HKEY_CURRENT_USER')}\r\n${lines.join('\r\n')}\r\n\r\n`);
    }
    if (op === 'add') {
      if (!keys.has(key)) keys.set(key, new Map());  // as reg.exe does: a kept key
      const m = keys.get(key); const old = find(m, name);
      if (old) m.delete(old);
      m.set(name, args[args.indexOf('/d') + 1]);
      return Buffer.from('The operation completed successfully.\r\n');
    }
    if (op === 'delete') {
      const m = keys.get(key); const old = m && find(m, name);
      if (!old) throw new Error('ERROR: The system was unable to find the specified registry key or value.');
      m.delete(old);
      return Buffer.from('The operation completed successfully.\r\n');
    }
    throw new Error(`unexpected reg ${op}`);
  };
  // Each started program can be made to fail to start ('error'), as one an
  // antivirus blocks does.
  const children = [];
  const spawn = (cmd, args) => {
    spawned.push([cmd, ...args]);
    const on = {};
    const c = { pid: 1, on(ev, fn) { on[ev] = fn; return c; }, once() { return c; }, unref() {}, fail: (e) => on.error && on.error(e) };
    children.push(c);
    return c;
  };
  return { keys, log, spawned, children, exec, spawn, state, engineAsked, val: (key, name) => { const m = keys.get(key); const n = m && find(m, name); return n ? m.get(n) : null; } };
}

/* app-env.js loaded afresh with reg.exe and PowerShell replaced by `w`.
 * win-reg.js too: on Windows app-env.js runs reg.exe through it, and the
 * one already loaded would run the real reg.exe on this machine. */
function loadWith(w) {
  const real = { execFileSync: cp.execFileSync, spawn: cp.spawn };
  const kept = require.cache[WIN_REG];
  cp.execFileSync = (cmd, args) => w.exec(cmd, args);
  cp.spawn = (cmd, args) => w.spawn(cmd, args);
  delete require.cache[APP_ENV];
  delete require.cache[WIN_REG];
  try { return require(APP_ENV); } finally {
    Object.assign(cp, real);
    delete require.cache[APP_ENV];   // the next require gets the real one
    if (kept) require.cache[WIN_REG] = kept; else delete require.cache[WIN_REG];
  }
}

/* ── the NSIS cleanup macro, interpreted over a registry in memory ── */
function runInstallerCleanup(keys) {
  const nsh = fs.readFileSync(path.join(ROOT, 'scripts', 'installer.nsh'), 'utf8').replace(/\r\n/g, '\n');
  const macros = {};
  for (const m of nsh.matchAll(/!macro (\w+)([^\n]*)\n([\s\S]*?)!macroend/g)) macros[m[1]] = { params: m[2].trim().split(/\s+/).filter(Boolean), body: m[3] };
  const v = {}; let broadcasts = 0;
  const run = (name, args = []) => {
    const mac = macros[name];
    let body = mac.body;
    mac.params.forEach((p, i) => { body = body.split(`\${${p}}`).join(args[i]); });
    const stack = [];
    const active = () => stack.every(Boolean);
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith(';')) continue;
      const tok = line.match(/"[^"]*"|\S+/g);
      const val = (x) => (x.startsWith('$') ? (v[x] ?? '') : x.replace(/^"(.*)"$/, '$1'));
      const cond = () => (tok[2] === '==' ? val(tok[1]) === val(tok[3]) : val(tok[1]) !== val(tok[3]));
      if (tok[0] === '${If}') { stack.push(active() && cond()); continue; }
      // ${OrIf}: the block also runs when this is so (where the blocks around it run).
      if (tok[0] === '${OrIf}') { stack[stack.length - 1] = stack[stack.length - 1] || (stack.slice(0, -1).every(Boolean) && cond()); continue; }
      if (tok[0] === '${EndIf}') { stack.pop(); continue; }
      if (!active()) continue;
      const key = (x) => `HKCU\\${val(x)}`;
      if (tok[0] === '!insertmacro') run(tok[1], tok.slice(2).map(val));
      else if (tok[0] === 'ReadRegStr' && tok[2] === 'HKCU') v[tok[1]] = (keys.get(key(tok[3])) || new Map()).get(val(tok[4])) || '';
      else if (tok[0] === 'DeleteRegValue' && tok[1] === 'HKCU') { const m = keys.get(key(tok[2])); if (m) m.delete(val(tok[3])); }
      else if (tok[0] === 'StrCpy') v[tok[1]] = val(tok[2]);
      else if (tok[0] === 'SendMessage') broadcasts++;
      else throw new Error(`installer.nsh: not understood here: ${line}`);
    }
  };
  run('shroudlyAppEnvCleanup');
  return broadcasts;
}

/* ── for real: programs started by Explorer ── */
const csv = (line) => [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
function sessionOf(pid) {
  const out = String(cp.execFileSync('tasklist.exe', ['/fo', 'csv', '/nh', '/fi', `PID eq ${pid}`], { windowsHide: true, timeout: 10000 }));
  const row = out.split(/\r?\n/).map(csv).find((r) => r[1] === String(pid));
  return row ? row[3] : null;
}
function explorersIn(session) {
  const out = String(cp.execFileSync('tasklist.exe', ['/fo', 'csv', '/nh', '/fi', 'IMAGENAME eq explorer.exe'], { windowsHide: true, timeout: 10000 }));
  return out.split(/\r?\n/).map(csv).filter((r) => r.length >= 4 && /^explorer\.exe$/i.test(r[0]) && r[3] === session).map((r) => Number(r[1]));
}
function regRead(key) {
  try { return AppEnv.parseRegQuery(cp.execFileSync('reg.exe', ['query', key], { windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] })); }
  catch { return null; }
}
function regDel(key, name) {
  try { cp.execFileSync('reg.exe', ['delete', key, '/v', name, '/f'], { windowsHide: true, timeout: 10000, stdio: 'ignore' }); } catch {}
}
function regAdd(key, name, data) {
  cp.execFileSync('reg.exe', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', data, '/f'], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
}
/* The announcement's process, given time to finish (at most 30 s). */
function waitBroadcast(p) {
  return new Promise((resolve) => {
    if (!p || p.exitCode !== null || p.signalCode) { resolve(); return; }
    const timer = setTimeout(resolve, 30000);
    p.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

const PROBE = 'SHROUDLY_VOLENV_LAUNCHER';
async function realWindows() {
  if (process.platform !== 'win32') { console.log('  --  real Windows part skipped: not Windows'); return; }
  if (!process.env.CI) { console.log('  --  real Windows part skipped outside CI (it changes this session and opens console windows)'); return; }
  const session = sessionOf(process.pid);
  const shells = session === null ? [] : explorersIn(session);
  if (!shells.length) {
    console.log(`  --  SKIPPED: explorer.exe is not running in this test's session (session ${session}); nothing here can show what Explorer hands the programs it starts`);
    return;
  }
  if (!regRead(VOL)) { console.log('  --  SKIPPED: this session has no HKCU\\Volatile Environment key (not an interactive logon)'); return; }
  const be = AppEnv.backend('win32');
  if (be.get('HTTPS_PROXY') || be.persistent.get('HTTPS_PROXY') || be.machine('HTTPS_PROXY')) {
    console.log('  --  SKIPPED: this machine already has an HTTPS_PROXY of its own');
    return;
  }
  console.log(`  --  session ${session}, Explorer ${shells.join(', ')}`);

  const url = 'http://127.0.0.1:59321';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-volenv-'));
  const EXPLORER = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  // What explorer.exe is started with: none of the variables under test, and
  // one that only a program started by this explorer.exe itself could have.
  const launchEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(https?_proxy|no_proxy|shroudly_app_proxy)$/i.test(k)) launchEnv[k] = v;
  launchEnv[PROBE] = '1';
  let seq = 0;
  /* "explorer.exe <file>" hands the file to the Explorer already running in
   * this session and exits: that Explorer opens it (cmd.exe for a .cmd) with
   * its own environment. The script writes that environment out. */
  const viaExplorer = async () => {
    const n = ++seq;
    const out = path.join(dir, `env-${n}.txt`);
    const script = path.join(dir, `dump-${n}.cmd`);
    fs.writeFileSync(script, `@echo off\r\nset > "${out}.tmp"\r\nmove /y "${out}.tmp" "${out}" > nul\r\n`);
    const p = cp.spawn(EXPLORER, [script], { env: launchEnv, stdio: 'ignore', detached: true });
    p.on('error', () => {});
    p.unref();
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      if (fs.existsSync(out)) {
        const env = new Map();
        for (const line of fs.readFileSync(out, 'latin1').split(/\r?\n/)) {
          const i = line.indexOf('=');
          if (i > 0) env.set(line.slice(0, i).toUpperCase(), line.slice(i + 1));
        }
        return env;
      }
      await sleep(150);
    }
    return null;
  };
  /* Programs started through Explorer until one matches (or `ms` is up). */
  const explorerGives = async (pred, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const env = await viaExplorer();
      if (!env) throw new Error('volatile-env: no program started through Explorer within 20 s');
      if (env.has(PROBE)) throw new Error('volatile-env: the program was started by our own explorer.exe, not by the running Explorer, so this cannot show what Explorer hands out');
      if (pred(env) || Date.now() > end) return { env, ok: pred(env) };
      await sleep(1000);
    }
  };
  const keptIsClean = () => {
    const m = regRead(USR) || new Map();
    return !m.has(MARK) && !m.has(BROADCAST_NAME) && m.get('HTTPS_PROXY') !== url && m.get('NO_PROXY') !== NO_PROXY_VALUE;
  };

  let e = null;
  try {
    const before = await explorerGives((env) => !env.has('HTTPS_PROXY') && !env.has(MARK), 30000);
    t.ok(true, 'a program started through Explorer is Explorer\'s child (it does not have the launcher\'s own variable)');
    t.ok(before.ok, 'before: a program Explorer starts has no HTTPS_PROXY');
    t.ok(keptIsClean(), 'before: HKCU\\Environment holds nothing of ours');

    e = new AppEnv({});
    t.ok(e.applySync(url) === 'changed', 'mode on: applied');
    const vol = regRead(VOL) || new Map();
    t.ok(vol.get('HTTPS_PROXY') === url && vol.get(MARK) === url && vol.get('NO_PROXY') === NO_PROXY_VALUE,
      'HTTPS_PROXY, NO_PROXY and the mark are in HKCU\\Volatile Environment');
    const t0 = Date.now();
    await waitBroadcast(e.broadcast);
    console.log(`  --  the announcement took ${Date.now() - t0} ms`);
    t.ok(keptIsClean(), 'HKCU\\Environment never got our values, and the announcement stored nothing there either');
    const on = await explorerGives((env) => env.get('HTTPS_PROXY') === url, 30000);
    t.ok(on.ok, `a program Explorer starts after the change has HTTPS_PROXY=${url} (it had ${on.env.get('HTTPS_PROXY') || 'none'})`);
    t.ok(on.env.get('NO_PROXY') === NO_PROXY_VALUE, '…and our NO_PROXY');

    // The engine's announcement alone, with no PowerShell (a PC whose
    // security product or policy stops it, issue #33).
    const core = require(path.join(ROOT, 'electron', 'engine-manager.js')).coreBinaryPath();
    if (fs.existsSync(core)) {
      const url2 = 'http://127.0.0.1:59322';
      regAdd(VOL, 'HTTPS_PROXY', url2);
      const r = cp.spawnSync(core, ['--broadcast-env'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      t.ok(r.status === 0 && /"ok":1/.test(r.stdout || ''), `shroudly-core --broadcast-env sent the message (${(r.stdout || '').trim() || r.status})`);
      const on2 = await explorerGives((env) => env.get('HTTPS_PROXY') === url2, 30000);
      t.ok(on2.ok, `with that alone, a program Explorer starts has the new HTTPS_PROXY=${url2} (it had ${on2.env.get('HTTPS_PROXY') || 'none'})`);
      regAdd(VOL, 'HTTPS_PROXY', url);
    } else {
      console.log(`  --  no engine at ${core}: its announcement not checked`);
    }

    t.ok(e.clearSync() === 'changed', 'mode off: removed');
    const vol2 = regRead(VOL) || new Map();
    t.ok(!vol2.has('HTTPS_PROXY') && !vol2.has(MARK) && !vol2.has('NO_PROXY'), 'nothing of ours left in HKCU\\Volatile Environment');
    await waitBroadcast(e.broadcast);
    t.ok(keptIsClean(), 'HKCU\\Environment still holds nothing of ours');
    const off = await explorerGives((env) => !env.has('HTTPS_PROXY') && !env.has(MARK), 30000);
    t.ok(off.ok, `a program Explorer starts after the mode is off has no HTTPS_PROXY (it had ${off.env.get('HTTPS_PROXY') || 'none'})`);

    // What 2.5.12 and earlier left in HKCU\Environment, for real.
    const legacy = () => { regAdd(USR, MARK, url); regAdd(USR, 'HTTPS_PROXY', url); regAdd(USR, 'NO_PROXY', NO_PROXY_VALUE); };
    legacy();
    t.ok(AppEnv.recoverSync({}) === true && keptIsClean(), 'an older version\'s values in HKCU\\Environment are removed by the restore');
    legacy();
    e = new AppEnv({});
    t.ok(e.applySync(url) === 'changed' && keptIsClean() && (regRead(VOL) || new Map()).get('HTTPS_PROXY') === url,
      'turning the mode on moves them: gone from HKCU\\Environment, set in Volatile Environment');
    t.ok(e.clearSync() === 'changed', '…and off again');
    await waitBroadcast(e.broadcast);
  } finally {
    // Whatever happened: nothing of ours stays in this session.
    try { new AppEnv({}).clearSync(); } catch {}
    for (const key of [VOL, USR]) {
      const m = regRead(key) || new Map();
      if (m.get(MARK) === url) regDel(key, MARK);
      if (m.get('HTTPS_PROXY') === url) regDel(key, 'HTTPS_PROXY');
      if (m.get('NO_PROXY') === NO_PROXY_VALUE && m.get('HTTPS_PROXY') === url) regDel(key, 'NO_PROXY');
    }
    try { await waitBroadcast(AppEnv.backend('win32').commit(null)); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  const url = 'http://127.0.0.1:10810';
  const writes = (w) => w.log.filter(([op]) => op === 'add');
  const ourUserWrites = (w) => w.log.filter(([op, key]) => key === USR && op !== 'query');
  // The announcement: the engine's (shroudly-core --broadcast-env), or, only
  // when the engine cannot send it, PowerShell's.
  const broadcasts = (w) => w.spawned.filter((a) => a[1] === '--broadcast-env' || /powershell/i.test(a[0]));
  const powershells = (w) => w.spawned.filter((a) => /powershell/i.test(a[0]));
  const legacy = (w) => { const m = w.keys.get(USR); m.set(MARK, url); m.set('HTTPS_PROXY', url); m.set('NO_PROXY', NO_PROXY_VALUE); };
  // Where app-env.js finds the engine: a file that is there, or one an
  // antivirus took away.
  const EM = require(path.join(ROOT, 'electron', 'engine-manager.js'));
  const engineAt = (file, fn) => { const real = EM.coreBinaryPath; EM.coreBinaryPath = () => file; try { return fn(); } finally { EM.coreBinaryPath = real; } };
  const ENGINE = process.execPath;
  const GONE = path.join(os.tmpdir(), 'shroudly-quarantined', 'shroudly-core.exe');

  // ── the Windows code, over a registry in memory ──
  {
    const w = fakeWindows();
    const A = loadWith(w);
    const e = new A({ platform: 'win32' });
    engineAt(ENGINE, () => {
      t.ok(e.applySync(url) === 'changed', 'win32: applied');
      t.ok(broadcasts(w).length === 1 && broadcasts(w)[0][0] === ENGINE && !powershells(w).length,
        'win32: the engine announces the change itself (WM_SETTINGCHANGE), and no PowerShell is started');
      t.ok(w.val(VOL, 'HTTPS_PROXY') === url && w.val(VOL, MARK) === url && w.val(VOL, 'NO_PROXY') === NO_PROXY_VALUE,
        'win32: HTTPS_PROXY, NO_PROXY and the mark written to HKCU\\Volatile Environment');
      t.ok(w.val(VOL, 'NODE_USE_ENV_PROXY') === '1' && w.val(VOL, 'SHROUDLY_NODE_PROXY') === '1', 'win32: NODE_USE_ENV_PROXY for Node.js, and its own mark, there too');
      t.ok(writes(w).length === 5 && writes(w).every(([, key]) => key === VOL), `win32: every write goes there, the key passed as one argument (${writes(w).map((x) => x[1]).join(', ')})`);
      t.ok(w.keys.get(USR).size === 1 && !ourUserWrites(w).length, 'win32: HKCU\\Environment is not written');
      t.ok(!w.log.some(([op, key]) => op === 'add' && /RunOnce/.test(key)), 'win32: no login entry (the value cannot outlive the session)');
      t.ok(e.applySync(url) === 'unchanged' && broadcasts(w).length === 1, 'win32: applying again changes nothing');
      t.ok(e.clearSync() === 'changed' && w.keys.get(VOL).size === 0 && broadcasts(w).length === 2 && !powershells(w).length, 'win32: cleared, and announced by the engine');
      t.ok(w.keys.get(USR).size === 1 && !ourUserWrites(w).length, 'win32: HKCU\\Environment still untouched');
    });
  }
  {
    // The engine quarantined, or stopped from starting: PowerShell sends it.
    const w = fakeWindows();
    const A = loadWith(w);
    engineAt(GONE, () => {
      t.ok(new A({ platform: 'win32' }).applySync(url) === 'changed' && w.val(VOL, 'HTTPS_PROXY') === url, 'win32, no engine: applied');
    });
    const ps = powershells(w);
    t.ok(broadcasts(w).length === 1 && ps.length === 1 && ps[0].join(' ').includes(`[Environment]::SetEnvironmentVariable('${BROADCAST_NAME}', $null, 'User')`),
      'win32, no engine: announced by PowerShell instead, by removing a name that is never set (nothing stored), which still broadcasts WM_SETTINGCHANGE');
    t.ok(!ps[0].join(' ').includes(MARK), 'win32: that announcement does not touch the mark');
    const w2 = fakeWindows();
    const A2 = loadWith(w2);
    engineAt(ENGINE, () => { new A2({ platform: 'win32' }).applySync(url); });
    t.ok(!powershells(w2).length, 'win32: the engine there, PowerShell waits');
    w2.children[0].fail(Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }));
    t.ok(powershells(w2).length === 1, 'win32: the engine refused to start (an antivirus): PowerShell announces it instead');
  }
  {
    const w = fakeWindows();
    legacy(w);
    const A = loadWith(w);
    t.ok(new A({ platform: 'win32' }).applySync(url) === 'changed', 'win32 migration: applied over a 2.5.12 leftover');
    t.ok(!w.val(USR, MARK) && !w.val(USR, 'HTTPS_PROXY') && !w.val(USR, 'NO_PROXY') && w.val(USR, 'Path'),
      'win32 migration: our old values gone from HKCU\\Environment, the user\'s Path kept');
    t.ok(w.val(VOL, 'HTTPS_PROXY') === url && w.val(VOL, 'NO_PROXY') === NO_PROXY_VALUE, 'win32 migration: the new ones in Volatile Environment');
  }
  {
    const w = fakeWindows();
    legacy(w);
    const A = loadWith(w);
    t.ok(A.recoverSync({ platform: 'win32' }) === true && w.keys.get(USR).size === 1 && broadcasts(w).length === 1,
      'win32 migration: the restore (at login, at start, by the watchdog) removes a 2.5.12 leftover and announces it');
    t.ok(A.recoverSync({ platform: 'win32' }) === false && broadcasts(w).length === 1, 'win32 migration: nothing left, nothing announced');
  }
  {
    const w = fakeWindows();
    w.keys.get(USR).set('HTTPS_PROXY', 'http://proxy.corp:8080');
    const A = loadWith(w);
    t.ok(new A({ platform: 'win32' }).applySync(url) === 'foreign' && !writes(w).length && w.val(USR, 'HTTPS_PROXY') === 'http://proxy.corp:8080',
      'win32: the user\'s own HTTPS_PROXY in HKCU\\Environment is never replaced, nothing written');
  }
  {
    const w = fakeWindows();
    w.keys.get(MACH).set('HTTPS_PROXY', 'http://proxy.corp:8080');
    const A = loadWith(w);
    t.ok(new A({ platform: 'win32' }).applySync(url) === 'foreign' && !writes(w).length, 'win32: a machine-wide HTTPS_PROXY is never replaced');
  }
  {
    const w = fakeWindows();
    w.keys.get(VOL).set('HTTPS_PROXY', 'http://127.0.0.1:7890');
    const A = loadWith(w);
    t.ok(new A({ platform: 'win32', listening: () => true }).applySync(url) === 'foreign' && !writes(w).length,
      'win32: another local proxy in Volatile Environment, running, is never replaced');
  }
  {
    // One left by a program that has gone (nothing listens there): every
    // program would reach nothing; ours is used while the mode is on, and
    // the user's comes back when it goes off.
    const w = fakeWindows();
    w.keys.get(VOL).set('HTTPS_PROXY', 'http://127.0.0.1:7890');
    const A = loadWith(w);
    const a = new A({ platform: 'win32', listening: (port) => (port === 7890 ? false : null) });
    t.ok(a.applySync(url) === 'changed' && w.val(VOL, 'HTTPS_PROXY') === url,
      'win32: another local proxy in Volatile Environment where nothing runs: ours in its place');
    a.clearSync();
    t.ok(w.val(VOL, 'HTTPS_PROXY') === 'http://127.0.0.1:7890', 'win32: off again, the one that was there is put back');
  }
  {
    const w = fakeWindows();
    w.keys.delete(VOL);
    const A = loadWith(w);
    let err = null;
    try { new A({ platform: 'win32' }).applySync(url); } catch (x) { err = x; }
    t.ok(err && err.code === 'ENOTSUP' && !w.keys.has(VOL) && !writes(w).length,
      'win32: a session without Volatile Environment is refused; the key is not created (reg.exe would make a kept one)');
  }
  // reg.exe that does not answer in time (a PC still starting up, an
  // antivirus holding every new program back) is no "not there": the engine
  // reads the registry itself, and where even that fails it is an error to
  // try again after, never "this session has no volatile environment".
  if (fs.existsSync(require(path.join(ROOT, 'electron', 'core-path.js')).coreBinaryPath())) {
    const w = fakeWindows();
    // The first looks at the registry get no answer from reg.exe (the PC is
    // still starting up); it answers again after.
    w.state.slow = 2;
    const A = loadWith(w);
    const a = new A({ platform: 'win32' });
    let r = null; let err = null;
    try { r = a.applySync(url); } catch (x) { err = x; }
    t.ok(!err && r === 'changed' && w.engineAsked.some((q) => q[0] === 'query' && q[1] === VOL) && w.val(VOL, 'HTTPS_PROXY') === url,
      `win32: reg.exe not answering: the engine reads the session's environment itself, and the setting is put in place (${w.engineAsked.length} questions to the engine)`);
    a.clearSync();

    const w2 = fakeWindows();
    w2.state.slow = 99; w2.state.engine = 'dead';
    const A2 = loadWith(w2);
    err = null;
    try { new A2({ platform: 'win32' }).applySync(url); } catch (x) { err = x; }
    t.ok(err && err.code === 'EAGAIN' && /did not answer/.test(err.message) && !writes(w2).length,
      'win32: nothing answers at all: an error to try again after (EAGAIN), nothing written, and not "no volatile environment"');
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    t.ok(/e\.code === 'EAGAIN' && store\.get\('appMode'\) === true && appModeRetryLater\(\)/.test(main) && /APP_MODE_RETRY_MS = \[8000, 30000, 90000, 300000\]/.test(main),
      'and Games and apps mode is tried again by itself then (after 8 s, 30 s, 90 s, 5 min), not left off for the session');
  } else t.ok(false, 'the engine is not built (node scripts/build-core.js): the registry fallback cannot be tried');
  {
    // A user who set HTTPS_PROXY after an older Shroudly did: its mark goes, their value stays.
    const w = fakeWindows();
    legacy(w);
    w.keys.get(USR).set('HTTPS_PROXY', 'http://user.choice:3128');
    const A = loadWith(w);
    t.ok(new A({ platform: 'win32' }).applySync(url) === 'foreign' && w.val(USR, 'HTTPS_PROXY') === 'http://user.choice:3128' && !w.val(USR, MARK) && !writes(w).length,
      'win32 migration: an old mark beside the user\'s own proxy: only the mark removed, theirs kept and not replaced');
    t.ok(broadcasts(w).length === 1, 'win32 migration: …and the removal announced');
  }
  {
    const w = fakeWindows();
    w.keys.get(USR).set('NO_PROXY', 'intranet.corp');
    const A = loadWith(w);
    const e = new A({ platform: 'win32' });
    t.ok(e.applySync(url) === 'changed' && !w.val(VOL, 'NO_PROXY') && w.val(USR, 'NO_PROXY') === 'intranet.corp',
      'win32: the user\'s own NO_PROXY in HKCU\\Environment is kept, and not shadowed by ours');
    e.clearSync();
    t.ok(w.val(USR, 'NO_PROXY') === 'intranet.corp', 'win32: …and still there after removal');
  }

  // ── the same rules over any backend (opts.backend) ──
  {
    const store = (o = {}) => { const m = new Map(Object.entries(o)); return { m, get: (k) => m.get(k) || null, del: (k) => { m.delete(k); } }; };
    const fake = (persistent) => {
      const env = new Map(); let commits = 0;
      return { env, get commits() { return commits; }, persistent,
        names: { proxy: ['HTTPS_PROXY'], noProxy: ['NO_PROXY'] },
        get: (k) => env.get(k) || null, set: (k, v) => { env.set(k, v); }, del: (k) => { env.delete(k); },
        machine: () => null, commit: () => { commits++; } };
    };
    let p = store({ [MARK]: url, HTTPS_PROXY: url, NO_PROXY: NO_PROXY_VALUE, PATH: 'x' });
    let b = fake(p);
    t.ok(new AppEnv({ backend: b }).clearSync() === 'changed' && p.m.size === 1 && b.commits === 1, 'backend: clear removes leftovers from the kept environment');
    p = store({ [MARK]: url, HTTPS_PROXY: url });
    b = fake(p);
    b.set(MARK, url); b.set('HTTPS_PROXY', url);
    t.ok(new AppEnv({ backend: b }).applySync(url) === 'unchanged' && p.m.size === 0 && b.commits === 1, 'backend: already on, the leftover still goes, and the change is announced');
    p = store({ HTTPS_PROXY: url });   // no mark: not provably ours
    b = fake(p);
    // Nothing listens on our port while Shroudly is not running (CI): still the user's.
    t.ok(new AppEnv({ backend: b, listening: () => false }).applySync(url) === 'foreign' && p.m.get('HTTPS_PROXY') === url && b.commits === 0, 'backend: an unmarked value is the user\'s, even if it looks like ours (and nothing listens there yet)');
  }

  // ── the installer (scripts/installer.nsh) ──
  {
    const keys = new Map([['HKCU\\Environment', new Map([[MARK, url], ['HTTPS_PROXY', url], ['NO_PROXY', NO_PROXY_VALUE], ['Path', 'x']])],
      ['HKCU\\Volatile Environment', new Map([[MARK, url], ['HTTPS_PROXY', url], ['NO_PROXY', NO_PROXY_VALUE], ['USERNAME', 'u']])]]);
    const n = runInstallerCleanup(keys);
    t.ok(keys.get('HKCU\\Environment').size === 1 && keys.get('HKCU\\Volatile Environment').size === 1 && n === 1,
      'installer: ours removed from both HKCU\\Environment and Volatile Environment, one announcement');
    const own = new Map([['HKCU\\Environment', new Map([['HTTPS_PROXY', 'http://proxy.corp:8080']])], ['HKCU\\Volatile Environment', new Map()]]);
    t.ok(runInstallerCleanup(own) === 0 && own.get('HKCU\\Environment').get('HTTPS_PROXY') === 'http://proxy.corp:8080', 'installer: the user\'s own proxy left alone, nothing announced');
    const mixed = new Map([['HKCU\\Environment', new Map()], ['HKCU\\Volatile Environment', new Map([[MARK, url], ['HTTPS_PROXY', 'http://user.choice:3128'], ['NO_PROXY', NO_PROXY_VALUE]])]]);
    runInstallerCleanup(mixed);
    const mv = mixed.get('HKCU\\Volatile Environment');
    t.ok(!mv.has(MARK) && mv.get('HTTPS_PROXY') === 'http://user.choice:3128' && mv.get('NO_PROXY') === NO_PROXY_VALUE, 'installer: a proxy the user put in after us stays');
  }

  // ── self-healing (ensureSync / announce), partial-failure cleanup, and Tauri owner identity ──
  {
    const Boot = require(path.join(ROOT, 'electron', 'boot.js'));
    const SystemProxy = require(path.join(ROOT, 'electron', 'system-proxy.js'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-envheal-'));
    const stateFile = path.join(tmp, 'app-env.json');
    try {
      const w = fakeWindows();
      const A = loadWith(w);
      const e = new A({ platform: 'win32', stateFile });
      engineAt(ENGINE, () => {
        t.ok(e.applySync(url) === 'changed' && fs.existsSync(stateFile), 'self-heal: applied and armed state file');
        const writes0 = writes(w).length;
        const bc0 = broadcasts(w).length;
        t.ok(e.ensureSync() === 'ok' && writes(w).length === writes0 && broadcasts(w).length === bc0,
          'self-heal: intact env and state file -> ok, zero writes and zero broadcasts');

        // Only the crash-recovery state file vanished: re-armed without touching registry.
        fs.rmSync(stateFile, { force: true });
        t.ok(e.ensureSync() === 'armed' && fs.existsSync(stateFile) && writes(w).length === writes0 && broadcasts(w).length === bc0,
          'self-heal: missing state file alone -> re-armed without registry writes or broadcast');

        // HKCU\Volatile Environment values and state file both vanished (sleep/wake, external clear): healed + broadcast.
        w.keys.get(VOL).clear();
        fs.rmSync(stateFile, { force: true });
        t.ok(e.ensureSync() === 'healed' && w.val(VOL, 'HTTPS_PROXY') === url && w.val(VOL, MARK) === url
          && w.val(VOL, 'NO_PROXY') === NO_PROXY_VALUE && fs.existsSync(stateFile) && broadcasts(w).length === bc0 + 1,
          'self-heal: vanished HTTPS_PROXY and state file -> restored and broadcast');

        // announce() also heals when values vanished while applied.
        w.keys.get(VOL).clear();
        t.ok(e.announce() === true && w.val(VOL, 'HTTPS_PROXY') === url && broadcasts(w).length === bc0 + 2,
          'self-heal: announce() restores missing values instead of silently failing');

        // Foreign proxy appeared meanwhile: ensureSync and announce both respect it.
        w.keys.get(VOL).clear();
        w.keys.get(VOL).set('HTTPS_PROXY', 'http://proxy.corp:8080');
        t.ok(e.ensureSync() === 'foreign' && w.val(VOL, 'HTTPS_PROXY') === 'http://proxy.corp:8080',
          'self-heal: foreign proxy that appeared later is never overwritten');
        t.ok(e.announce() === false && w.val(VOL, 'HTTPS_PROXY') === 'http://proxy.corp:8080',
          'self-heal: announce() never overwrites a foreign proxy');

        // After clearSync: ensureSync is inactive and writes nothing.
        w.keys.get(VOL).clear();
        e.clearSync();
        t.ok(e.ensureSync() === 'inactive' && !w.val(VOL, 'HTTPS_PROXY'), 'self-heal: inactive after clearSync');
      });

      // Partial-failure cleanup: ENOTSUP on first write leaves applied=false and no state file.
      const wFail = fakeWindows();
      wFail.keys.delete(VOL);
      const AFail = loadWith(wFail);
      const ef = new AFail({ platform: 'win32', stateFile });
      let failErr = null;
      try { ef.applySync(url); } catch (x) { failErr = x; }
      t.ok(failErr && failErr.code === 'ENOTSUP' && ef.applied === false && ef.url === null && !fs.existsSync(stateFile),
        'partial-failure: ENOTSUP does not leave applied=true or a stray state file');

      // Mid-write failure (after MARK written, before HTTPS_PROXY): rolled back cleanly.
      const envMap = new Map();
      let setCount = 0;
      const flaky = {
        names: { proxy: ['HTTPS_PROXY'], noProxy: ['NO_PROXY'] },
        get: (k) => envMap.get(k) || null,
        set: (k, v) => { if (++setCount === 2) throw new Error('disk full'); envMap.set(k, v); },
        del: (k) => { envMap.delete(k); },
        machine: () => null,
        commit: () => {},
      };
      const em = new AppEnv({ backend: flaky, stateFile });
      let midErr = null;
      try { em.applySync(url); } catch (x) { midErr = x; }
      t.ok(!!midErr && em.applied === false && em.url === null && !envMap.has(MARK) && !fs.existsSync(stateFile),
        'partial-failure: mid-write error rolls back MARK, resets applied=false and removes state file');

      // Tauri build process identity: process.pid is shroudly-node.exe while execPath is Shroudly.exe.
      const origExe = Boot.processExe();
      try {
        Boot.setProcessExe('shroudly-node.exe');
        t.ok(Boot.processExe() === 'shroudly-node.exe', 'tauri owner: Boot.processExe() reports the real Node process name');
        t.ok(SystemProxy._owner().exe === 'shroudly-node.exe', 'tauri owner: SystemProxy._owner() records shroudly-node.exe');
        t.ok(Boot.matchesProgram('"shroudly-node.exe","1234","Console","1","42,000 K"', 'shroudly-node.exe'),
          'tauri owner: matches shroudly-node.exe in tasklist output');
        t.ok(Boot.matchesProgram('"shroudly-node.exe","1234","Console","1","42,000 K"', 'Shroudly.exe'),
          'tauri owner: legacy Shroudly.exe state file still matches live shroudly-node.exe');
        t.ok(!Boot.matchesProgram('"notepad.exe","1234","Console","1","10,000 K"', 'Shroudly.exe'),
          'tauri owner: unrelated process reusing PID does not match');
        t.ok(!Boot.matchesProgram('"notepad.exe","1234","Console","1","10,000 K"', 'shroudly-node.exe'),
          'tauri owner: unrelated process reusing PID does not match shroudly-node.exe');
      } finally { Boot.setProcessExe(origExe); }

      // main.js wiring: wake, unlock, status, repair, and datadir relaunch args.
      const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
      t.ok(/healAppEnvSoon\('wake'\)/.test(mainSrc) && /healAppEnvSoon\('unlock'\)/.test(mainSrc)
        && /healAppEnv\('status'\)/.test(mainSrc) && /healAppEnv\('repair'\)/.test(mainSrc),
        'main.js: AppEnv self-heal wired into wake, unlock-screen, apps:status, and app:repair');
      t.ok(/datadir:set[\s\S]*?Launch\.relaunchArgs\(process\.argv\)/.test(mainSrc),
        'main.js: datadir:set strips one-start args (--autostart) before relaunching');
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  }

  await realWindows();
  console.log(`volatile-env: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
