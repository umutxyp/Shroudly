'use strict';

/*
 * Windows: Shroudly started at sign-in before the other programs.
 *
 * Start at login is a value under HKCU\…\Run, and so is Discord's, Steam's
 * and nearly every launcher's. Explorer starts all of them together, a few
 * seconds after sign-in, in no set order. A Discord or a game launcher that
 * came up before Shroudly read the proxy setting (or Discord its settings
 * line) while nothing answered there: it sat on "Starting" or "Update
 * Failed", or a game would not sign in, until closed and opened again (the
 * owner's friends, December 2026).
 *
 * A scheduled task with a logon trigger runs at sign-in itself, without the
 * delay Explorer gives the Run values, so Shroudly is up first. It is this
 * user's own task, for this user's sign-in only, run as them with no more
 * rights than they have (LeastPrivilege): Windows lets a person make such a
 * task without an administrator. Where it cannot be made (a policy, a
 * locked-down Task Scheduler), the Run value is there as before. The Run
 * value stays in any case: Task Manager and Settings show and turn off start
 * at login through it, and when they do, the task goes too (main.js). Its
 * start after the task's finds Shroudly running and changes nothing
 * (main.js 'second-instance' with --autostart).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const AdvTask = require('./advanced-task');

function taskName(user) { return `Shroudly sign-in (${user})`; }

const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* DOMAIN\user, or just user where there is no domain. */
function account(user, env = process.env) {
  const d = String(env.USERDOMAIN || '');
  return /^[^"\\/[\]:;|=,+*?<>\x00-\x1f]{1,64}$/.test(d) ? `${d}\\${user}` : user;   // eslint-disable-line no-control-regex
}

/* The task, in Task Scheduler's own format (1.2: Windows 7 and later). */
function xml({ exe, user, args = ['--autostart'], env = process.env }) {
  const who = xmlText(account(user, env));
  const argText = args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts Shroudly at this user's sign-in, ahead of the programs Windows starts a few seconds later.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${who}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${who}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlText(exe)}</Command>
      <Arguments>${xmlText(argText)}</Arguments>
      <WorkingDirectory>${xmlText(path.win32.dirname(exe))}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function run(args, env) {
  return new Promise((resolve) => {
    execFile(AdvTask.schtasks(env), args, { windowsHide: true, timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code != null ? err.code : -1) : 0, out: `${stdout || ''}${stderr || ''}`.trim() });
    });
  });
}

/* Made (again: the program may have moved) or taken away. Resolves to
 * { ok, why } and never throws. */
async function set(on, { exe = process.execPath, env = process.env, userName = AdvTask.userName } = {}) {
  if (process.platform !== 'win32' && !env.SHROUDLY_TEST_LOGIN_TASK) return { ok: false, why: 'not Windows' };
  const user = userName();
  if (!user) return { ok: false, why: 'a user name that cannot be put on a command line' };
  const name = taskName(user);
  if (!on) {
    const q = await run(['/Query', '/TN', name], env);
    if (!q.ok) return { ok: true, why: 'none' };
    const r = await run(['/Delete', '/TN', name, '/F'], env);
    return { ok: r.ok, why: r.ok ? 'removed' : r.out };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-task-'));
  const file = path.join(dir, 'task.xml');
  try {
    // UTF-16 with its byte order mark: what schtasks reads without a doubt.
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml({ exe, user, env }), 'utf16le')]));
    const r = await run(['/Create', '/TN', name, '/XML', file, '/F'], env);
    return { ok: r.ok, why: r.ok ? 'made' : r.out };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* Whether this user's task is there. */
async function exists({ env = process.env, userName = AdvTask.userName } = {}) {
  const user = userName();
  if (!user) return false;
  return (await run(['/Query', '/TN', taskName(user)], env)).ok;
}

module.exports = { taskName, xml, account, set, exists };
