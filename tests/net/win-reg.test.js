'use strict';

/* Windows' registry where Windows will not start reg.exe (issue #64:
 * "spawnSync reg.exe EPERM", even for an administrator, and protection did
 * not start). electron/win-reg.js and the engine's --reg (core/src/winreg.c):
 *   - reg.exe that starts is used as before; its own errors (a value not
 *     there) are its answer, the engine is not asked
 *   - reg.exe that cannot start: the same arguments to the engine, said once
 *     in the log, and reg.exe not tried again; with no engine, the error
 *   - every module that runs reg.exe goes through it
 *   - on Windows, the engine's answers read as reg.exe's: a value written by
 *     one is read the same by the other, letters outside English included;
 *     DWORD, a list, a key with subkeys (/s), a value and a key deleted, and
 *     "not there" as reg.exe says it (exit 1). And WinINET told of a change. */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, suite, enginePath } = require('./helpers');
const WinReg = require(path.join(ROOT, 'electron', 'win-reg.js'));

const t = suite('win-reg');

const QUERY_OUT = '\r\nHKEY_CURRENT_USER\\Software\\X\r\n    A    REG_SZ    one\r\n\r\n';
const spawnErr = (code) => Object.assign(new Error(`spawnSync reg.exe ${code}`), { code, errno: -1, syscall: 'spawnSync reg.exe' });
const exitErr = (status) => Object.assign(new Error('Command failed'), { status });

(async () => {
  const core = enginePath();
  const calls = [];
  const logs = [];
  let regBehaviour = 'ok';
  const hooks = {
    core,
    execFileSync(file, args) {
      calls.push([path.basename(file), ...args]);
      if (WinReg.isReg(file)) {
        if (regBehaviour === 'refused') throw spawnErr('EPERM');
        if (regBehaviour === 'missing') throw exitErr(1);
        return QUERY_OUT;
      }
      if (args[0] === '--reg') return QUERY_OUT.replace('one', 'from the engine');
      throw new Error('unexpected');
    },
    execFile(file, args, opts, cb) {
      calls.push([path.basename(file), ...args]);
      if (WinReg.isReg(file) && regBehaviour === 'refused') { setImmediate(() => cb(spawnErr('EPERM'), '', '')); return; }
      if (WinReg.isReg(file)) { setImmediate(() => cb(null, QUERY_OUT, '')); return; }
      setImmediate(() => cb(null, QUERY_OUT.replace('one', 'from the engine'), ''));
    },
  };
  WinReg.setLog((level, msg) => logs.push(`${level}: ${msg}`));

  WinReg._setHooks(hooks);
  t.ok(WinReg.runSync(['query', 'HKCU\\Software\\X', '/v', 'A']) === QUERY_OUT && calls.length === 1 && calls[0][0] === 'reg.exe',
    'reg.exe that starts: its answer, the engine not asked');
  regBehaviour = 'missing';
  let status = null;
  try { WinReg.runSync(['query', 'HKCU\\Software\\X', '/v', 'B']); } catch (e) { status = e.status; }
  t.ok(status === 1 && calls.length === 2 && !calls.some((c) => c[1] === '--reg') && !WinReg.refused(),
    'reg.exe that ran and said "not there" (exit 1): that is the answer, not a refusal');

  regBehaviour = 'refused';
  calls.length = 0;
  const out = WinReg.runSync(['add', 'HKCU\\Software\\X', '/v', 'A', '/t', 'REG_SZ', '/d', 'Ümit', '/f']);
  t.ok(/from the engine/.test(out) && calls.length === 2 && calls[1][1] === '--reg'
    && JSON.stringify(calls[1].slice(2)) === JSON.stringify(['add', 'HKCU\\Software\\X', '/v', 'A', '/t', 'REG_SZ', '/d', 'Ümit', '/f']),
  'reg.exe refused (EPERM): the same arguments to the engine');
  calls.length = 0;
  WinReg.runSync(['query', 'HKCU\\Software\\X']);
  await WinReg.run(['query', 'HKCU\\Software\\X']);
  t.ok(calls.length === 2 && calls.every((c) => c[1] === '--reg') && WinReg.refused(), 'once refused, reg.exe is not tried again in this run');
  t.ok(logs.length === 1 && /Windows does not let Shroudly start reg\.exe \(EPERM\); Shroudly reads and writes these settings itself/.test(logs[0]),
    'said once in the log');

  WinReg._setHooks({ ...hooks });
  calls.length = 0;
  t.ok(/from the engine/.test(await WinReg.run(['query', 'HKCU\\Software\\X'])) && calls.length === 2 && calls[0][0] === 'reg.exe' && calls[1][1] === '--reg',
    'the same without blocking');

  // reg.exe that starts and does not answer in time (a PC still starting
  // up, an antivirus holding every new program back): the engine does it,
  // and after two such waits reg.exe is not tried again in this run.
  {
    const slowErr = () => Object.assign(new Error('spawnSync reg.exe ETIMEDOUT'), { status: null, signal: 'SIGTERM', code: 'ETIMEDOUT' });
    const slowHooks = {
      core,
      execFileSync(file, args) {
        calls.push([path.basename(file), ...args]);
        if (WinReg.isReg(file)) throw slowErr();
        return QUERY_OUT.replace('one', 'from the engine');
      },
      execFile(file, args, opts, cb) {
        calls.push([path.basename(file), ...args]);
        if (WinReg.isReg(file)) { setImmediate(() => cb(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM', code: null }), '', '')); return; }
        setImmediate(() => cb(null, QUERY_OUT.replace('one', 'from the engine'), ''));
      },
    };
    WinReg._setHooks(slowHooks);
    calls.length = 0; logs.length = 0;
    const a = WinReg.runSync(['add', 'HKCU\\Volatile Environment', '/v', 'HTTPS_PROXY', '/t', 'REG_SZ', '/d', 'http://127.0.0.1:10810', '/f']);
    t.ok(/from the engine/.test(a) && calls.length === 2 && calls[0][0] === 'reg.exe' && calls[1][1] === '--reg' && calls[1][2] === 'add' && !WinReg.refused() && !WinReg.slow(),
      'reg.exe that did not answer in time: the same arguments to the engine (it is not "refused", and is tried once more)');
    const b = await WinReg.run(['query', 'HKCU\\Volatile Environment']);
    t.ok(/from the engine/.test(b) && calls.length === 4 && WinReg.slow(), 'the same without blocking; that was the second wait');
    calls.length = 0;
    WinReg.runSync(['query', 'HKCU\\Software\\X']);
    await WinReg.run(['query', 'HKCU\\Software\\X']);
    t.ok(calls.length === 2 && calls.every((c) => c[1] === '--reg'), 'after two waits reg.exe is not tried again in this run (each holds the app for seconds)');
    t.ok(logs.length === 1 && /reg\.exe did not answer in time .*Shroudly reads and writes these settings itself/.test(logs[0]), 'said once in the log');
    // With no engine to ask, the wait is reg.exe's own error, as before.
    WinReg._setHooks({ ...slowHooks, core: path.join(path.dirname(core), 'not-there.exe') });
    let err = null;
    try { WinReg.runSync(['query', 'HKCU\\Software\\X']); } catch (e) { err = e; }
    t.ok(err && err.code === 'ETIMEDOUT' && !WinReg.slow(), 'no engine to ask: the error as before');
    WinReg._setHooks({ ...hooks });
  }
  // "reg export" that got no answer is not a key that is not there
  // (link-handlers.js): the engine is asked, and when it does not answer
  // either, that is said.
  {
    const LH = require(path.join(ROOT, 'electron', 'link-handlers.js'));
    const key = 'HKEY_CURRENT_USER\\Software\\Classes\\roblox';
    const LIST = `\r\n${key}\r\n    (Default)    REG_SZ    URL:roblox\r\n`;
    const late = () => Object.assign(new Error('ETIMEDOUT'), { status: null, signal: 'SIGTERM', code: 'ETIMEDOUT' });
    const no = () => Object.assign(new Error('Command failed'), { status: 1 });
    const make = (reg, eng) => {
      const both = (file, args) => { calls.push([path.basename(file), ...args]); return (WinReg.isReg(file) ? reg : eng)(args); };
      return {
        core,
        execFileSync: both,
        execFile(file, args, o, cb) { let v; try { v = both(file, args); } catch (e) { const a = e.status === 1 ? Object.assign(new Error(e.message), { code: 1 }) : Object.assign(new Error(e.message), { killed: true, signal: 'SIGTERM', code: null }); setImmediate(() => cb(a, '', '')); return; } setImmediate(() => cb(null, v, '')); },
      };
    };
    const name = (m) => { const v = m && LH.val(m, key, ''); return v ? v.data : m; };
    WinReg._setHooks(make(() => { throw late(); }, () => LIST));
    calls.length = 0;
    const one = name(LH.realIo.readSync(key));
    t.ok(one === 'URL:roblox' && !calls.some((c) => c[1] === '--reg' && c[2] === 'export'), 'reg export got no answer: read through the engine at once, not taken for "there is no such key"');
    WinReg._setHooks(make(() => { throw late(); }, () => LIST));
    t.ok(name(await LH.realIo.read(key)) === 'URL:roblox', 'the same without blocking');
    WinReg._setHooks(make(() => { throw no(); }, () => LIST));
    calls.length = 0;
    t.ok(LH.realIo.readSync(key) === null && (await LH.realIo.read(key)) === null && calls.length === 2, 'reg.exe that says no: not there, and nobody else asked');
    WinReg._setHooks(make(() => { throw late(); }, () => { throw late(); }));
    let a = null; let b = null;
    try { LH.realIo.readSync(key); } catch (e) { a = e; }
    try { await LH.realIo.read(key); } catch (e) { b = e; }
    t.ok(a && b, 'nobody answers: an error, so nothing is written over what could not be read');
    WinReg._setHooks({ ...hooks });
  }
  // `reg import` (the Store apps' record): the engine takes one change at a
  // time, so each line of the file goes as its own.
  {
    const StoreApps = require(path.join(ROOT, 'electron', 'store-apps.js'));
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'shroudly-reg-'));
    const file = path.join(dir, 'r.reg');
    const sid = 'S-1-15-2-1-2-3-4-5-6-7';
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(StoreApps.recordReg([sid]), 'utf16le')]));
    calls.length = 0;
    WinReg._setHooks({ ...hooks, execFile(f, args, o, cb) {
      calls.push([path.basename(f), ...args]);
      if (WinReg.isReg(f)) { setImmediate(() => cb(spawnErr('EPERM'), '', '')); return; }
      setImmediate(() => cb(args[1] === 'delete' ? exitErr(1) : null, '', ''));   // nothing there to delete
    } });
    await WinReg.run(['import', file]);
    const root = 'HKEY_CURRENT_USER\\Software\\Shroudly';
    t.ok(JSON.stringify(calls.slice(1).map((c) => c.slice(1))) === JSON.stringify([
      ['--reg', 'delete', StoreApps.RECORD_KEY.replace(/^HKCU/, 'HKEY_CURRENT_USER'), '/v', StoreApps.RECORD_VALUE, '/f'],
      ['--reg', 'delete', StoreApps.RECORD_LIST.replace(/^HKCU/, 'HKEY_CURRENT_USER'), '/f'],
      ['--reg', 'add', StoreApps.RECORD_LIST.replace(/^HKCU/, 'HKEY_CURRENT_USER'), '/v', sid, '/t', 'REG_SZ', '/d', '', '/f'],
    ]) && StoreApps.RECORD_KEY.replace(/^HKCU/, 'HKEY_CURRENT_USER').startsWith(root), `an import without reg.exe: each change on its own (${JSON.stringify(calls.slice(1))})`);
    fs.rmSync(dir, { recursive: true, force: true });
    WinReg._setHooks({ ...hooks });
    // The link takeover's (link-handlers.js): default values, a %variable%,
    // a text with a line end, a key with nothing in it.
    const LH = require(path.join(ROOT, 'electron', 'link-handlers.js'));
    const K = 'HKEY_CURRENT_USER\\Software\\Classes\\x';
    t.ok(JSON.stringify(WinReg.importSteps(LH.regText([
      { key: K, values: [{ name: '', type: 'REG_SZ', data: 'URL:x "q" \\ ü' }, { name: 'URL Protocol', type: 'REG_SZ', data: '' }, { name: 'old', remove: true }] },
      { key: `${K}\\empty`, values: [] },
      { key: `${K}\\shell`, values: [{ name: '', type: 'REG_EXPAND_SZ', data: '"%ProgramFiles%\\a.exe" "%1"' }, { name: 'n', type: 'REG_SZ', data: 'a\r\nb' }, { name: '', remove: true }] },
      { key: `${K}\\gone`, remove: true },
    ]))) === JSON.stringify([
      ['add', K, '/ve', '/t', 'REG_SZ', '/d', 'URL:x "q" \\ ü', '/f'], ['add', K, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'], ['delete', K, '/v', 'old', '/f'],
      ['add', `${K}\\empty`, '/f'],
      ['add', `${K}\\shell`, '/ve', '/t', 'REG_EXPAND_SZ', '/d', '"%ProgramFiles%\\a.exe" "%1"', '/f'], ['add', `${K}\\shell`, '/v', 'n', '/t', 'REG_SZ', '/d', 'a\r\nb', '/f'], ['delete', `${K}\\shell`, '/ve', '/f'],
      ['delete', `${K}\\gone`, '/f'],
    ]), 'an import of links: default values, %variables%, line ends and empty keys, each as its own change');
  }
  WinReg._setHooks({ ...hooks, core: path.join(path.dirname(core), 'not-there.exe') });
  let err = null;
  try { WinReg.runSync(['query', 'HKCU\\Software\\X']); } catch (e) { err = e; }
  t.ok(err && err.code === 'EPERM', 'no engine either: reg.exe\'s own error');
  WinReg._setHooks(null);

  // Every module that runs reg.exe goes through it.
  const src = (f) => fs.readFileSync(path.join(ROOT, 'electron', f), 'utf8').replace(/\r\n/g, '\n');
  const wired = {
    'system-proxy.js': /function run\(cmd[^)]*\) \{\n[^\n]*\n\s*if \(process\.platform === 'win32' && WinReg\.isReg\(cmd\)\) return WinReg\.run\(/,
    'app-env.js': /WinReg\.isReg\(cmd\)\) return WinReg\.runSync\(/,
    'boot.js': /WinReg\.runSync\(\['query'/,
    'winhttp.js': /WinReg\.run\(\['query', KEY/,
    'link-open.js': /WinReg\.runSync\(\['query', 'HKCU\\\\Volatile Environment'\]/,
    'store-apps.js': /WinReg\.isReg\(cmd\)\) \{\n\s*return WinReg\.run\(/,
  };
  const missing = Object.entries(wired).filter(([f, re]) => !re.test(src(f))).map(([f]) => f);
  t.ok(!missing.length && /WinReg\.isReg\(cmd\)\) return WinReg\.runSync\(/.test(src('system-proxy.js')) && /WinReg\.setLog\(addLog\)/.test(src('main.js')),
    missing.length ? `not wired: ${missing.join(', ')}` : 'every reg.exe call goes through it (system proxy, Games and apps, boot, WinHTTP, links, Store apps); the log is told');

  // On Windows: the engine reads and writes what reg.exe reads and writes.
  if (process.platform === 'win32') {
    const key = `HKCU\\Software\\ShroudlyTest-${process.pid}`;
    const reg = (args) => execFileSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const eng = (args) => execFileSync(core, ['--reg', ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const status1 = (fn) => { try { fn(); return 0; } catch (e) { return e.status; } };
    const line = (out, name) => (out.match(new RegExp(`^\\s+${name}\\s+(REG_\\w+)\\s+(.*)$`, 'm')) || []).slice(1).join(' ').trim();
    try {
      const odd = 'http://127.0.0.1:61000/proxy.pac?ç=Ümit Çağrı';
      eng(['add', key, '/v', 'AutoConfigURL', '/t', 'REG_SZ', '/d', odd, '/f']);
      reg(['add', key, '/v', 'ByReg', '/t', 'REG_DWORD', '/d', '1', '/f']);
      eng(['add', `${key}\\Sub`, '/v', 'List', '/t', 'REG_MULTI_SZ', '/d', 'a\\0b', '/f']);
      t.ok(line(eng(['query', key, '/v', 'AutoConfigURL']), 'AutoConfigURL') === `REG_SZ ${odd}`
        && line(reg(['query', key, '/v', 'AutoConfigURL']), 'AutoConfigURL').startsWith('REG_SZ http://127.0.0.1:61000/proxy.pac?'),
      'a value the engine wrote reads back the same from it, and reg.exe finds it (letters outside English in UTF-8 from the engine)');
      t.ok(line(eng(['query', key, '/v', 'ByReg']), 'ByReg') === line(reg(['query', key, '/v', 'ByReg']), 'ByReg') && line(eng(['query', key, '/v', 'ByReg']), 'ByReg') === 'REG_DWORD 0x1',
        'a DWORD reg.exe wrote reads the same through the engine (REG_DWORD 0x1)');
      const all = eng(['query', key, '/s']);
      t.ok(/\\Sub\r?\n\s+List\s+REG_MULTI_SZ\s+a\\0b/.test(all) && /AutoConfigURL\s+REG_SZ/.test(all) && line(reg(['query', `${key}\\Sub`, '/v', 'List']), 'List') === 'REG_MULTI_SZ a\\0b',
        'a key with its subkeys (/s), a list as reg.exe shows one');
      // Every line ends in "\r\n", as from reg.exe (a text-mode stdout gave
      // "\r\r\n", which the app's line readers do not match), and a key
      // reads as the same lines from both.
      const crlf = (s) => s.length > 0 && !/\r\r|[^\r]\n|^\n|\r(?!\n)/.test(s);
      const rows = (s) => s.split('\r\n').filter((l) => l.trim());
      const added = eng(['add', `${key}\\Sub`, '/v', 'Two', '/t', 'REG_SZ', '/d', 'x', '/f']);
      t.ok(crlf(all) && crlf(eng(['query', key, '/v', 'ByReg'])) && crlf(added)
        && JSON.stringify(rows(eng(['query', `${key}\\Sub`, '/s']))) === JSON.stringify(rows(reg(['query', `${key}\\Sub`, '/s']))),
      'lines end in "\\r\\n" as reg.exe\'s do, and a key reads as the same lines from both');
      eng(['delete', key, '/v', 'ByReg', '/f']);
      t.ok(status1(() => eng(['query', key, '/v', 'ByReg'])) === 1 && status1(() => reg(['query', key, '/v', 'ByReg'])) === 1,
        'a value deleted; "not there" is exit 1, as from reg.exe');
      t.ok(status1(() => eng(['refresh'])) === 0, 'WinINET told of a change (no PowerShell)');
    } finally {
      try { eng(['delete', key, '/f']); } catch {}
    }
    t.ok(status1(() => reg(['query', key])) === 1, 'a key and everything under it deleted');
  } else {
    console.log('  --  the engine against reg.exe itself: on Windows');
  }

  console.log(`win-reg: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
