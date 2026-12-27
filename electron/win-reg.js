'use strict';

/*
 * Windows' registry: reg.exe, and the engine where Windows will not start
 * reg.exe at all.
 *
 * A policy ("Prevent access to registry editing tools", AppLocker, Software
 * Restriction Policies), a security program's application control, or
 * damaged system files can make Windows refuse to start reg.exe, even for an
 * administrator (issue #64: spawnSync reg.exe EPERM). Shroudly then could not
 * set the system proxy, and protection did not start. reg.exe is tried first;
 * when it could not start (no exit code, a spawn error), the same arguments
 * go to the engine's own `--reg` (core/src/winreg.c), which answers the way
 * reg.exe does: the same lines for a query, exit 1 for a value that is not
 * there. Once refused, reg.exe is not tried again in this run. Said once.
 *
 * reg.exe that ran and ended with an error (a value not there, access
 * denied to one key) is its answer, not a refusal to start: passed on.
 *
 * reg.exe that started and did not answer in time (a PC still starting up
 * with an antivirus looking at every new program: four seconds were not
 * enough, and Games and apps mode stayed off for the session, a TTNet
 * report) is no answer either: the same arguments go to the engine, which
 * is already running and starts no Windows tool. Every operation here can
 * be done twice with the same result (a query, add /f, delete /f). After
 * two such waits reg.exe is not tried again in this run: each one holds
 * the whole app for its four seconds.
 */

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const { coreBinaryPath } = require('./core-path');

const SPAWN_REFUSED = new Set(['EPERM', 'EACCES', 'ENOENT', 'UNKNOWN', 'EINVAL']);
let refused = null;      // the spawn error reg.exe gave, once it gave one
let slow = 0;            // times reg.exe did not answer in time
const SLOW_MAX = 2;
let toldSlow = false;
let log = () => {};
let told = false;
// Tests: stand-ins for the two programs.
let hooks = null;

/* reg.exe, by its name or its full path. */
function isReg(cmd) {
  return /(^|[\\/])reg(\.exe)?$/i.test(String(cmd || ''));
}

/* It could not start: a spawn error and no exit code. A timeout or an exit
 * code means it ran. */
function notStarted(e) {
  return !!e && (e.status === undefined || e.status === null) && !e.signal && !e.killed
    && typeof e.code === 'string' && SPAWN_REFUSED.has(e.code);
}

/* It started and was ended for taking too long: no exit code, a signal. */
function timedOut(e) {
  return !!e && (e.status === undefined || e.status === null) && (e.code === 'ETIMEDOUT' || e.killed === true || !!e.signal);
}

function noteSlow() {
  slow++;
  if (toldSlow) return;
  toldSlow = true;
  try { log('warning', 'reg.exe did not answer in time (a busy PC, or a security program holding it back); Shroudly reads and writes these settings itself'); } catch {}
}

function engine() {
  const core = hooks && hooks.core ? hooks.core : coreBinaryPath();
  return fs.existsSync(core) ? core : null;
}

function noteRefused(e) {
  refused = e;
  if (told) return;
  told = true;
  try { log('warning', `Windows does not let Shroudly start reg.exe (${e.code}); Shroudly reads and writes these settings itself`); } catch {}
}

/* The engine writes no .reg file: said at once, and by a code of its own,
 * so that nobody takes it for reg.exe's "there is no such key" (exit 1). */
function noExport(args) {
  if (args[0] === 'export') throw Object.assign(new Error('the engine does not export registry keys; query them'), { code: 'ENOTSUP' });
}

function viaEngineSync(args, timeout) {
  noExport(args);
  const core = engine();
  if (!core) throw refused;
  const run = hooks && hooks.execFileSync ? hooks.execFileSync : execFileSync;
  return String(run(core, ['--reg', ...args], { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) || '');
}

/* reg.exe's answer, or the engine's when reg.exe cannot start. cmd: the
 * reg.exe the caller names (a full path or just "reg.exe"). Throws as
 * execFileSync does: e.status 1 for "not there". */
function runSync(args, { timeout = 4000, cmd = 'reg.exe' } = {}) {
  if (!refused && slow < SLOW_MAX) {
    const run = hooks && hooks.execFileSync ? hooks.execFileSync : execFileSync;
    try { return String(run(cmd, args, { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) || ''); }
    catch (e) {
      if (notStarted(e)) noteRefused(e);
      else if (timedOut(e) && engine()) noteSlow();
      else throw e;
    }
  }
  if (!refused && !engine()) throw Object.assign(new Error('reg.exe did not answer in time'), { code: 'ETIMEDOUT' });
  if (args[0] === 'import') {
    for (const step of importSteps(fs.readFileSync(args[1], 'utf16le'))) {
      try { viaEngineSync(step, timeout); }
      catch (e) { if (step[0] !== 'delete') throw e; }   // nothing there to delete
    }
    return '';
  }
  return viaEngineSync(args, timeout);
}

/* The engine's own answer, asked directly: for a reg.exe that started but
 * did not answer in time (a PC still starting up, a security program
 * holding every new reg.exe back). Throws as execFileSync does. */
function engineSync(args, { timeout = 4000 } = {}) {
  const core = engine();
  if (!core) throw Object.assign(new Error('the engine is not there to ask'), { code: 'ENOENT' });
  const run = hooks && hooks.execFileSync ? hooks.execFileSync : execFileSync;
  return String(run(core, ['--reg', ...args], { timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) || '');
}

function execAsync(file, args, timeout) {
  const run = hooks && hooks.execFile ? hooks.execFile : execFile;
  return new Promise((resolve, reject) => {
    run(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); return; }
      resolve(String(stdout || ''));
    });
  });
}

/* The same, without blocking. */
async function run(args, { timeout = 8000, cmd = 'reg.exe' } = {}) {
  if (!refused && slow < SLOW_MAX) {
    try { return await execAsync(cmd, args, timeout); }
    catch (e) {
      if (notStarted(e)) noteRefused(e);
      else if (timedOut(e) && engine()) noteSlow();
      else throw e;
    }
  }
  noExport(args);
  const core = engine();
  if (!core) throw refused || Object.assign(new Error('reg.exe did not answer in time'), { code: 'ETIMEDOUT' });
  if (args[0] === 'import') return importFile(core, args[1], timeout);
  return execAsync(core, ['--reg', ...args], timeout);
}

/* `reg import` of a file Shroudly wrote (string values, plain or as the
 * bytes of a text with line ends or %variables% in it, keys and values
 * deleted; "@" is a key's default value), for the engine, which takes one
 * change at a time: each line as its own add or delete. */
function importSteps(text) {
  const un = (s) => s.replace(/\\(["\\])/g, '$1');
  const steps = [];
  let key = null;
  let fresh = null;   // a key named with nothing under it yet: made all the same
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    const k = /^\[(-?)(HKEY_[^\]]+)\]$/.exec(line);
    if (k && fresh) { steps.push(['add', fresh, '/f']); fresh = null; }
    if (k) {
      key = k[1] ? null : k[2];
      if (k[1]) steps.push(['delete', k[2], '/f']);
      else fresh = k[2];
      continue;
    }
    const v = /^(?:@|"((?:[^"\\]|\\.)*)")=(-|"((?:[^"\\]|\\.)*)"|hex\(([12])\):([0-9a-f,]*))$/i.exec(line);
    if (!key || !v) continue;
    fresh = null;
    const name = v[1] === undefined ? ['/ve'] : ['/v', un(v[1])];
    if (v[2] === '-') { steps.push(['delete', key, ...name, '/f']); continue; }
    const text = v[4] ? Buffer.from(v[5].split(',').filter(Boolean).map((x) => parseInt(x, 16))).toString('utf16le').replace(/\0+$/, '') : un(v[3]);
    steps.push(['add', key, ...name, '/t', v[4] === '2' ? 'REG_EXPAND_SZ' : 'REG_SZ', '/d', text, '/f']);
  }
  if (fresh) steps.push(['add', fresh, '/f']);
  return steps;
}
async function importFile(core, file, timeout) {
  for (const step of importSteps(fs.readFileSync(file, 'utf16le'))) {
    try { await execAsync(core, ['--reg', ...step], timeout); }
    catch (e) { if (step[0] !== 'delete') throw e; }   // nothing there to delete
  }
  return '';
}

module.exports = {
  isReg,
  notStarted,
  runSync,
  engineSync,
  run,
  setLog(fn) { log = typeof fn === 'function' ? fn : () => {}; },
  importSteps,
  // The engine answers instead of reg.exe in this run: it knows query, add,
  // delete and import, not export.
  own: () => !!refused || slow >= SLOW_MAX,
  // Whether reg.exe was refused this run (Repair and the log say so).
  refused: () => !!refused,
  // Whether reg.exe is no longer tried in this run for not answering in time.
  slow: () => slow >= SLOW_MAX,
  _setHooks(h) { hooks = h; refused = null; told = false; slow = 0; toldSlow = false; },
};
