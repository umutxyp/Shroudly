'use strict';

/* How Shroudly comes up (electron/launch.js). It must never come up with no
 * window and no tray icon (stock GNOME on Fedora or Debian shows none), and
 * only the copy an update started may come up the way the update left it. */

const path = require('path');
const { ROOT, suite } = require('./helpers');

const Launch = require(path.join(ROOT, 'electron', 'launch.js'));
const t = suite('launch');

(async () => {
  // ── is there a tray icon to come back from? ──
  const gnome = { XDG_CURRENT_DESKTOP: 'GNOME', XDG_SESSION_TYPE: 'wayland' };
  const answer = (err, out) => (cb) => setTimeout(() => cb(err, out), 20);
  const visible = (env, ask) => Launch.trayVisible({ platform: 'linux', env, ask });
  const p = visible(gnome, answer(null, '   boolean false'));
  t.ok(p instanceof Promise && (await p) === false, 'stock GNOME, no StatusNotifier host: no tray (answered as a promise the launch waits for)');
  t.ok(await visible(gnome, answer(null, '   boolean true')) === true, 'GNOME with the AppIndicator extension: tray');
  t.ok(await visible({ XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' }, answer(new Error('no dbus-send'))) === true, 'not GNOME, the question cannot be asked: assumed there');
  t.ok(await visible({ XDG_CURRENT_DESKTOP: 'XFCE', XDG_SESSION_TYPE: 'x11' }, answer(null, 'boolean false')) === true, 'X11 outside GNOME: the classic tray');
  t.ok(await visible({ ...gnome, SHROUDLY_TRAY: 'absent' }, answer(null, 'boolean true')) === false, 'the e2e tests can choose');
  t.ok(await Launch.trayVisible({ platform: 'win32' }) === true && await Launch.trayVisible({ platform: 'darwin' }) === true, 'Windows and macOS always have one');

  // ── with the window, minimised, or in the tray only ──
  const W = Launch.startWindow;
  t.ok(W({ autoStart: true, minimizeToTray: true, afterUpdate: null, trayShown: true }) === 'tray', 'started at login with a tray: tray only');
  t.ok(W({ autoStart: true, minimizeToTray: true, afterUpdate: null, trayShown: false }) === 'minimised', 'started at login without a tray: minimised, never invisible');
  t.ok(W({ autoStart: false, minimizeToTray: true, afterUpdate: { window: false }, trayShown: false }) === 'minimised', 'back from an update without a tray: minimised, never invisible');
  t.ok(W({ autoStart: false, minimizeToTray: true, afterUpdate: { window: false }, trayShown: true }) === 'tray', 'back from an update with the window closed: tray only');
  t.ok(W({ autoStart: false, minimizeToTray: true, afterUpdate: null, trayShown: true }) === 'shown'
    && W({ autoStart: true, minimizeToTray: false, afterUpdate: null, trayShown: true }) === 'shown'
    && W({ autoStart: false, minimizeToTray: true, afterUpdate: { window: true }, trayShown: true }) === 'shown', 'started by hand, or with "minimize to tray" off: the window');

  // ── the update's note, for the copy it started only ──
  const now = Date.now();
  const rec = Launch.afterUpdateRecord(false, '2.5.5', now);
  t.ok(rec.window === false && rec.from === '2.5.5' && rec.at === now, 'an update notes the window and the version it replaces');
  t.ok(Launch.isUpdateRelaunch(rec, '2.5.6', now + 20000), 'the copy the update started: the note counts');
  t.ok(!Launch.isUpdateRelaunch(rec, '2.5.5', now + 20000), 'the update never got to run: the same version, started by hand, ignores it');
  t.ok(Launch.isUpdateRelaunch(rec, '2.5.5', now + 20000, { failed: true })
    && W({ autoStart: false, minimizeToTray: true, afterUpdate: rec, trayShown: true }) === 'tray',
  'macOS: opened again by the install script after its swap failed (the same version): back the way it was, no window that was closed before');
  t.ok(!Launch.isUpdateRelaunch(rec, '2.5.5', now + Launch.AFTER_UPDATE_MS + 1000, { failed: true }), '…but not from a note of long ago');
  t.ok(!Launch.isUpdateRelaunch(rec, '2.5.6', now + Launch.AFTER_UPDATE_MS + 1000), 'a note from long ago is not about this launch');
  t.ok(!Launch.isUpdateRelaunch({ window: false }, '2.5.5', now) && !Launch.isUpdateRelaunch(null, '2.5.5', now) && !Launch.isUpdateRelaunch('x', '2.5.5', now),
    'a note that cannot say which update it was about: the window is shown');

  {
    // macOS, run from its disk image or Downloads (ML-5): nothing registered
    // for login (the login item, the restore agent) until it is moved, and
    // the window offers the move.
    const fs = require('fs');
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    const notice = fs.readFileSync(path.join(ROOT, 'components', 'BlockedNotice.js'), 'utf8');
    t.ok(/app\.isInApplicationsFolder\(\)/.test(main) && /if \(enable && outsideApplications\(\)\) return true;/.test(main)
      && /restoreCommand: outsideApplications\(\) \? null : restoreCommand/.test(main) && /app\.moveToApplicationsFolder\(/.test(main),
      'macOS outside Applications: no login item or restore agent pointing at a temporary path, and the move is there');
    t.ok(/moveToApplications\?\.\(\)/.test(notice) && /t\('moveToAppsBtn'\)/.test(notice), 'the window offers it with one button');
  }
  {
    // The tray and the menu bar: Shroudly's logo, as at the window's top
    // left, its eye open while on and shut in grey while off, in every size
    // (Windows' .ico, @2x and @3x elsewhere), shipped, and the window's and
    // notifications' icon the logo itself, never a blurred small copy.
    const fs = require('fs');
    const pub = (f) => path.join(ROOT, 'public', f);
    const ico = (f) => { const b = fs.readFileSync(pub(f)); return b.readUInt16LE(2) === 1 ? b.readUInt16LE(4) : 0; };
    t.ok(ico('tray-on.ico') >= 6 && ico('tray-off.ico') >= 6
      && ['tray-on.png', 'tray-on@2x.png', 'tray-on@3x.png', 'tray-off.png', 'tray-off@2x.png', 'tray-off@3x.png'].every((f) => fs.existsSync(pub(f))),
      'tray icons in every size, on and off');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const shipped = JSON.stringify(pkg.build.extraResources);
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    t.ok(/tray-on\*/.test(shipped) && /tray-off\*/.test(shipped) && /"public\/icon\.png"/.test(shipped)
      && /iconAssetPath\('icon\.png'\)/.test(main) && !/icon-small/.test(main),
      'shipped, and the window and notifications use the logo at full size');
  }
  // W4: Settings > Reset all settings restarts Shroudly; a copy started at
  // login must come back with its window, not into the tray.
  t.ok(JSON.stringify(Launch.relaunchArgs(['C:\\Shroudly\\Shroudly.exe', '--autostart'])) === '[]'
    && JSON.stringify(Launch.relaunchArgs(['/usr/bin/electron', '.', '--autostart', '--updated', '--update-failed', '--no-sandbox'])) === '[".","--no-sandbox"]',
  'a restart by Reset: without --autostart (or an update\'s arguments), so the window comes back where the button was pressed');
  t.ok(Launch.startWindow({ autoStart: false, minimizeToTray: true, trayShown: true }) === 'shown', '…and that start shows the window');

  // macOS hands a login item a second launch 0.7 s after its start (a reopen
  // to the copy running already): its window put Shroudly on the Dock at
  // every login. 20 s of quiet after a start at login into the tray, and none
  // after any other start.
  t.ok(Launch.activateQuietUntil('tray', true, 1000) === 1000 + Launch.LOGIN_REOPEN_QUIET_MS && Launch.LOGIN_REOPEN_QUIET_MS === 20000,
    'a start at login into the tray: an activate in the next 20 s is macOS\'s, the window stays closed');
  t.ok(Launch.activateQuietUntil('shown', true, 1000) === 0 && Launch.activateQuietUntil('tray', false, 1000) === 0 && Launch.activateQuietUntil('minimised', true, 1000) === 0,
    '…and a start by hand, or one with its window, opens it at once, as before');
  {
    const main = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(/activateQuietUntil = Launch\.activateQuietUntil\(how, atLogin, Date\.now\(\)\)/.test(main)
      && /app\.on\('activate', \(\) => \{\n\s+if \(Date\.now\(\) < activateQuietUntil\) \{[\s\S]{0,200}return;\n\s+\}\n\s+showWindow\(\);/.test(main),
    'main.js: the activate handler waits out that quiet');
  }

  // W9: never taller than the screen above the taskbar.
  const h = Launch.windowHeights;
  t.ok(JSON.stringify(h(1040)) === '{"height":760,"minHeight":560}' && JSON.stringify(h(0)) === '{"height":760,"minHeight":560}',
    'a usual screen (or one that cannot be read): 760 high, 560 at least, as before');
  t.ok(JSON.stringify(h(492)) === '{"height":492,"minHeight":492}' && JSON.stringify(h(464)) === '{"height":464,"minHeight":464}',
    '1080p at 200% (492 above the taskbar), 1366x768 at 150% (464): the window fits, tabs and all, and the page scrolls');
  t.ok(h(200).minHeight === 200 && h(680).height === 680 && h(680).minHeight === 560, 'never more than the screen has, never less than it needs to');

  // The wide layout is what a computer opens with (2.7.15's window could not
  // be made wide enough to show it: 720 at most, drawn from 980).
  const z = Launch.windowSize;
  const from = Number(require('fs').readFileSync(path.join(ROOT, 'components', 'ControlPanel.js'), 'utf8').match(/const q = '\(min-width: (\d+)px\)'/)[1]);
  t.ok([[1920, 1040], [1440, 860], [1366, 728], [1280, 680], [1024, 728]].every(([width, height]) => z({ width, height }, null).width >= from && z({ width, height }, null).width <= width),
    `on every usual screen the window opens wide enough for the site list beside the map (${from})`);
  t.ok(z({ width: 911, height: 472 }, null).width === 460 && z(null, null).width >= from, 'a screen too small for it: the narrow layout, as before; one that cannot be read: wide');
  t.ok(JSON.stringify(z({ width: 1920, height: 1040 }, { width: 520, height: 700 })) === '{"width":520,"height":700,"minWidth":360,"minHeight":560}'
    && z({ width: 1280, height: 680 }, { width: 2400, height: 600 }).width === 1280 && z({ width: 1280, height: 680 }, { width: 1000, height: 1300 }).height === 680
    && z({ width: 1280, height: 680 }, { width: 'x', height: null }).width >= from, 'the size the user left it at, never more than the screen; nonsense: the usual size');
  t.ok(z({ width: 1920, height: 1040 }, { width: 1920, height: 1040 }).width === 1180 && z({ width: 1280, height: 680 }, { width: 2400, height: 1300 }).width === 1180 && z({ width: 911, height: 472 }, { width: 911, height: 472 }).width === 911,
    'as large as the whole screen (left by being maximised): the usual size again; on a small screen it stays');
  {
    const m = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    const refit = m.slice(m.indexOf('const refit = '), m.indexOf("win.on('moved', refit)"));
    t.ok(/isMinimized\(\) \|\| win\.isMaximized\(\)[^\n]*return;/.test(refit) && refit.indexOf('return;') < refit.indexOf('setMinimumSize') && /if \(h !== least\)/.test(refit) && m.split('setMinimumSize(').length === 2,
      'the least size: never set on a maximised or minimised window, nor when it is the same (Windows would take "maximised" away)');
  }
  {
    const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    const made = src.slice(src.indexOf('async function createWindow('), src.indexOf('webPreferences', src.indexOf('async function createWindow(')));
    t.ok(/Launch\.windowSize\(/.test(made) && !/maxWidth|maxHeight/.test(made), 'main.js: that size, and no most width in the way');
  }

  // W10: the tray tells protection off from on (Windows, Linux).
  const px = Launch.grayPixels(Buffer.from([0, 128, 255, 255, 10, 20, 30, 0]));
  t.ok(px[0] === 128 && px[1] === 128 && px[2] === 128 && px[3] === 153 && px[4] === 20 && px[7] === 0,
    'protection off: the icon in gray, a little faded (see-through stays see-through)');
  const main = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  t.ok(/tray\.setImage\(makeTrayIcon\((active|look)\)\);/.test(main) && !/if \(process\.platform === 'darwin'\) tray\.setImage/.test(main)
    && /tray-\$\{active \? 'on' : 'off'\}/.test(main),
    '…switched with protection on every system (the eye open or shut), not only macOS');
  t.ok(/if \(!store\.get\('closeToldInTray', false\)\)/.test(main), 'closing the window says "still running in the tray" the first time only, not at every close');

  // W3: start at login turned off in Task Manager or Settings stays off.
  const off = Launch.startupTurnedOff;
  const item = (enabled) => ({ openAtLogin: true, executableWillLaunchAtLogin: enabled, launchItems: [{ name: 'Shroudly', path: 'C:\\S\\Shroudly.exe', args: ['--autostart'], scope: 'user', enabled }] });
  t.ok(off(item(false)) === true && off(item(true)) === false, 'turned off in Task Manager (StartupApproved): seen as off; on: on');
  t.ok(off({ openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] }) === false && off(null) === false,
    'no entry at all: not "turned off in Windows" (Shroudly\'s own switch is off)');
  t.ok(off({ openAtLogin: true, executableWillLaunchAtLogin: false }) === true, 'an Electron that lists no launch items: its own answer');
  const mainSrc = require('fs').readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  t.ok(/store\.get\('autoStart', false\) === true && windowsStartupOff\(\)/.test(mainSrc) && /discordLineOutlivesSession\(\) \{ return store\.get\('autoStart', false\) === true && !windowsStartupOff\(\) && stillInstalled\(\); \}/.test(mainSrc)
    && /function stillInstalled\(\) \{\n  try \{ return fs\.existsSync\(process\.env\.APPIMAGE \|\| process\.execPath\); \}/.test(mainSrc.replace(/\r\n/g, '\n')),
    '…then Shroudly\'s switch is off too (not turned back on at the next launch), and Discord\'s line is not kept for a login at which Shroudly will not start, or is no longer there');

  // Windows: Shroudly's own sign-in task (login-task.js), ahead of the
  // programs Explorer starts a few seconds after sign-in.
  const LoginTask = require(path.join(ROOT, 'electron', 'login-task.js'));
  const x = LoginTask.xml({ exe: 'C:\\Program Files\\Shroudly\\Shroudly.exe', user: 'Ayşe & Co', env: { USERDOMAIN: 'PC-1' } });
  t.ok(/<LogonTrigger>\s*<Enabled>true<\/Enabled>\s*<UserId>PC-1\\Ayşe &amp; Co<\/UserId>/.test(x), 'the sign-in task: this user\'s sign-in only, the name written safely');
  t.ok(/<LogonType>InteractiveToken<\/LogonType>\s*<RunLevel>LeastPrivilege<\/RunLevel>/.test(x), '…run as them, in their session, with no more rights than they have (no administrator needed)');
  t.ok(/<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/.test(x) && /<DisallowStartIfOnBatteries>false/.test(x) && /<StopIfGoingOnBatteries>false/.test(x),
    '…never ended by Task Scheduler (no 72-hour limit) and started on battery too');
  t.ok(/<Command>C:\\Program Files\\Shroudly\\Shroudly.exe<\/Command>\s*<Arguments>--autostart<\/Arguments>\s*<WorkingDirectory>C:\\Program Files\\Shroudly<\/WorkingDirectory>/.test(x),
    '…starts this Shroudly as a sign-in start (--autostart), from its own folder');
  t.ok(LoginTask.account('ali', {}) === 'ali' && LoginTask.account('ali', { USERDOMAIN: 'bad"name' }) === 'ali', 'no domain, or one that cannot be written: the bare user name');
  t.ok(/app\.on\('second-instance', \(e, argv\) => \{\s*if \(Array\.isArray\(argv\) && argv\.includes\(AUTOSTART_ARG\)\) return;/.test(mainSrc),
    'the Run value\'s start after the task\'s finds Shroudly running: no window comes up');
  t.ok(/LoginTask\.set\(enable, \{ exe: process\.execPath \}\)/.test(mainSrc), 'the task follows start at login: made with it, taken away with it (and with Task Manager\'s off)');
  const nsh = require('fs').readFileSync(path.join(ROOT, 'scripts', 'installer.nsh'), 'utf8');
  t.ok(/schtasks\.exe" \/Delete \/TN "Shroudly sign-in \(\$2\)" \/F/.test(nsh) && LoginTask.taskName('$2') === 'Shroudly sign-in ($2)', 'the uninstaller removes the same task');

  // Advanced mode turned on by the user comes back after a restart; off
  // by hand, it does not; the Settings switch set by hand wins.
  t.ok(/if \(r && r\.success\) rememberAdvanced\(true\);/.test(mainSrc) && /autopilot\.userSet\('advancedMode', false\);\s*rememberAdvanced\(false\);/.test(mainSrc),
    'Advanced mode on by the user: on at the next start; off by hand: off');
  t.ok(/if \(key === 'advancedAtLaunch'\) store\.set\('advancedAtLaunchByHand', true\);/.test(mainSrc) && /store\.get\('advancedAtLaunchByHand', false\) === true\) return;/.test(mainSrc),
    '…unless the user set "Start Advanced mode with Shroudly" by hand');

  // Protection left off at launch: "Start Advanced mode with Shroudly"
  // brings Advanced mode with the user's first Start of the session (#171),
  // once; a launch start that brought it already counts.
  {
    const a = mainSrc.indexOf('function advancedAtLaunch(r)');
    // Windows checks the files out with CRLF line ends.
    const tail = /\r?\n\}\r?\n/.exec(mainSrc.slice(mainSrc.indexOf('function advancedWithFirstStart()')));
    const b = mainSrc.indexOf('function advancedWithFirstStart()') + tail.index + tail[0].length;
    const make = (setting, adv) => {
      const env = { resume: false, logs: [], started: 0 };
      const fn = new Function('store', 'advanced', 'advancedProtection', 'addLog',
        `${mainSrc.slice(a, b)}; return { advancedAtLaunch, advancedWithFirstStart };`);
      const ap = { set resume(v) { env.resume = v; }, get resume() { return env.resume; }, started: async () => { env.started++; } };
      return Object.assign(env, fn({ get: (k, d) => (k === 'advancedAtLaunch' ? setting : d) }, adv, ap, (l, m) => env.logs.push(m)));
    };
    const adv = () => ({ active: false, available: () => true });
    let e = make(true, adv());
    e.advancedWithFirstStart();
    t.ok(e.resume === true, 'the setting on, protection off at launch: the first Start brings Advanced mode');
    e.resume = false; e.advancedWithFirstStart();
    t.ok(e.resume === false, '…only the first: after a Stop it comes back only if it was on');
    e = make(false, adv()); e.advancedWithFirstStart();
    t.ok(e.resume === false, 'the setting off: not brought');
    e = make(true, adv()); e.advancedAtLaunch({ success: true }); e.resume = false; e.advancedWithFirstStart();
    t.ok(e.started === 1 && e.resume === false, 'started at launch already: the first Start does not bring it again');
    e = make(true, adv()); e.advancedAtLaunch({ success: false }); e.advancedWithFirstStart();
    t.ok(e.resume === true, 'the launch start failed: the user\'s Start brings it');
    e = make(true, { active: true, available: () => true }); e.advancedWithFirstStart();
    t.ok(e.resume === false, 'already on: left as it is');
    t.ok(/if \(user\) \{ advancedWithFirstStart\(\); advancedProtection\.started\(\)\.catch\(\(\) => \{\}\); \}/.test(mainSrc), 'the user\'s Start asks it, before Advanced mode\'s way back');
  }

  console.log(`launch: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
