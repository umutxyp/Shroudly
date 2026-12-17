'use strict';

/* Windows: Shroudly's own sign-in task (electron/login-task.js), made by a
 * person who is NOT an administrator, as almost everyone who installs
 * Shroudly is.
 *
 * The runner is an administrator, so a standard user is made for the test
 * and the task is registered as that user (through a one-off task that runs
 * this file's "inner" part as them, which works where the runner runs as a
 * service). Then, as the administrator, the task is read back: this user's
 * sign-in, their own account, LeastPrivilege, no time limit, our program
 * with --autostart. Then the user takes it away again, and it is gone.
 * The user and the one-off task are removed at the end, whatever happened.
 *
 *   node tests/lab/login-task-windows.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const LoginTask = require(path.join(ROOT, 'electron', 'login-task.js'));
const SCHTASKS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
const USER = 'shrlogintest';
const RESULT = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'shroudly-login-task-result.json');
const EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');

/* As the standard user: make or take away the task, and say how it went. */
if (process.argv[2] === 'inner') {
  const on = process.argv[3] === 'on';
  LoginTask.set(on, { exe: EXE, userName: () => os.userInfo().username })
    .then((r) => fs.writeFileSync(RESULT, JSON.stringify({ ...r, user: os.userInfo().username })))
    .catch((e) => fs.writeFileSync(RESULT, JSON.stringify({ ok: false, why: String(e && e.message) })));
  return;
}

let count = 0;
const ok = (c, msg) => { if (!c) throw new Error(`FAIL: ${msg}`); count++; console.log(`  ok  ${msg}`); };
const run = (file, args, opts = {}) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60000, ...opts });
const quiet = (file, args) => { try { return run(file, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* The right to run as a task with a password ("Log on as a batch job"):
 * a new standard user on the runner has none, and the helper task below
 * never started ("Batch logon privilege needs to be enabled"). Given
 * through the local security policy (secedit); the runner is thrown away. */
function grantBatchLogon(user) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shr-sec-'));
  const inf = path.join(dir, 'rights.inf');
  run('secedit', ['/export', '/cfg', inf, '/areas', 'USER_RIGHTS']);
  let text = fs.readFileSync(inf, 'utf16le');
  if (/^SeBatchLogonRight\s*=/m.test(text)) text = text.replace(/^(SeBatchLogonRight\s*=[^\r\n]*)/m, `$1,${user}`);
  else text = text.replace(/(\[Privilege Rights\]\r?\n)/, `$1SeBatchLogonRight = ${user}\r\n`);
  fs.writeFileSync(inf, text, 'utf16le');
  // Exit 3: done, with warnings about rights this machine does not have.
  try { run('secedit', ['/configure', '/db', path.join(dir, 'rights.sdb'), '/cfg', inf, '/areas', 'USER_RIGHTS', '/quiet']); } catch (e) { if (e.status !== 3) throw e; }
  fs.rmSync(dir, { recursive: true, force: true });
}

/* This file's inner part as the standard user, through a one-off task. */
async function asUser(password, on) {
  try { fs.rmSync(RESULT, { force: true }); } catch {}
  // From a copy where any user can read it (the checkout may not be).
  const lab = path.join(path.dirname(RESULT), 'shroudly-login-task-lab');
  for (const rel of ['electron/login-task.js', 'electron/advanced-task.js', 'tests/lab/login-task-windows.js']) {
    fs.mkdirSync(path.join(lab, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), path.join(lab, rel));
  }
  const cmd = `"${process.execPath}" "${path.join(lab, 'tests', 'lab', 'login-task-windows.js')}" inner ${on ? 'on' : 'off'}`;
  const helper = 'shroudly-login-task-helper';
  quiet(SCHTASKS, ['/Delete', '/TN', helper, '/F']);
  run(SCHTASKS, ['/Create', '/TN', helper, '/TR', cmd, '/SC', 'ONCE', '/ST', '23:59', '/RU', `${os.hostname()}\\${USER}`, '/RP', password, '/RL', 'LIMITED', '/F']);
  run(SCHTASKS, ['/Run', '/TN', helper]);
  for (let i = 0; i < 120 && !fs.existsSync(RESULT); i++) await sleep(500);
  quiet(SCHTASKS, ['/Delete', '/TN', helper, '/F']);
  if (!fs.existsSync(RESULT)) throw new Error('FAIL: the standard user\'s run gave no answer');
  return JSON.parse(fs.readFileSync(RESULT, 'utf8'));
}

(async () => {
  if (process.platform !== 'win32') { console.log('login-task-windows: Windows only, nothing checked'); return; }
  // 14 characters: a longer one makes "net user" ask whether to go on (for
  // Windows before 2000), and with no one to answer it fails.
  const password = `Aa1!${crypto.randomBytes(5).toString('hex')}`;
  const name = LoginTask.taskName(USER);
  try {
    quiet('net', ['user', USER, '/delete']);
    run('net', ['user', USER, password, '/add']);
    const admins = run('net', ['localgroup', 'Administrators']);
    ok(!new RegExp(`^${USER}\\s*$`, 'mi').test(admins), `a standard user made for the test (${USER}, not an administrator)`);
    grantBatchLogon(USER);

    const made = await asUser(password, true);
    ok(made.ok === true && made.why === 'made', `the standard user registered their own sign-in task without an administrator (${made.why})`);
    const x = run(SCHTASKS, ['/Query', '/TN', name, '/XML']);
    ok(new RegExp(`<LogonTrigger>[\\s\\S]*<UserId>[^<]*${USER}</UserId>`, 'i').test(x), '…triggered by that user\'s sign-in only');
    // Task Scheduler may leave out RunLevel when it is the default (LeastPrivilege).
    const pr = (x.match(/<Principals>[\s\S]*?<\/Principals>/) || [''])[0];
    const least = /<RunLevel>LeastPrivilege<\/RunLevel>/.test(pr) || !/<RunLevel>/.test(pr);
    ok(least && /<LogonType>InteractiveToken<\/LogonType>/.test(pr),
      `…run as them, in their session, with no more rights than they have${least && /InteractiveToken/.test(pr) ? '' : `: ${pr.replace(/\s+/g, ' ')}`}`);
    ok(/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/.test(x), '…never ended by Task Scheduler');
    ok(x.includes(`<Command>${EXE}</Command>`) && /<Arguments>--autostart<\/Arguments>/.test(x), '…starting the program with --autostart');

    const again = await asUser(password, true);
    ok(again.ok === true, 'made again over the old one (the program moved, an update): no error');

    const gone = await asUser(password, false);
    ok(gone.ok === true && gone.why === 'removed', 'start at login off: the user takes the task away');
    ok(quiet(SCHTASKS, ['/Query', '/TN', name]) === null, '…and it is gone');
    const none = await asUser(password, false);
    ok(none.ok === true && none.why === 'none', 'off with no task there: nothing to do, no error');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    quiet(SCHTASKS, ['/Delete', '/TN', name, '/F']);
    quiet('net', ['user', USER, '/delete']);
    try { fs.rmSync(RESULT, { force: true }); } catch {}
    try { fs.rmSync(path.join(path.dirname(RESULT), 'shroudly-login-task-lab'), { recursive: true, force: true }); } catch {}
  }
  if (!process.exitCode) console.log(`login-task-windows: ${count} passed`);
})();
