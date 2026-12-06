'use strict';

/* An Electron install of the last Electron release (2.6.95) updated into the
 * Tauri build the way its updater does it: the old app running, the new
 * installer started as electron-updater starts it (--updated /S --force-run
 * /D=<the folder it runs from>), so the installer has to close the old app
 * itself. Then:
 *   - the folder holds the Tauri build (its Node.js beside the app) and none
 *     of Electron's files;
 *   - one uninstall entry, not two;
 *   - the user's settings (%APPDATA%\Shroudly) kept;
 *   - the new app started by the installer (--force-run), and gone entirely
 *     once its window shell is: nothing left running;
 *   - and it uninstalls.
 *   node scripts/ci-windows-update-test.js x64|arm64|ia32
 * The new installer is dist/*-Windows-<arch>-Setup.exe (tauri.yml's
 * artifact); the old one is downloaded from the GitHub release. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawn, spawnSync } = require('child_process');

const OLD = process.env.SHROUDLY_OLD_VERSION || '2.6.95';
const arch = process.argv[2] || 'x64';
const fail = (m) => { console.error(`FAIL: ${m}`); process.exit(1); };
const ok = (m) => console.log(`ok  ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, s) => { for (let i = 0; i < s && !cond(); i++) await sleep(1000); return cond(); };

function download(url, file, hops = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'shroudly-ci' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 8) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), file, hops + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`${url}: HTTP ${res.statusCode}`)); return; }
      const out = fs.createWriteStream(file);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(file)));
      out.on('error', reject);
    }).on('error', reject);
  });
}

const running = (image) => String(spawnSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).stdout || '')
  .toLowerCase().includes(`"${image.toLowerCase()}"`);

function uninstallEntries() {
  const q = String(spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/v', 'DisplayName'], { encoding: 'utf8' }).stdout || '');
  return q.split(/\r?\n/).filter((l) => /DisplayName\s+REG_SZ\s+Shroudly\b/i.test(l)).length;
}

(async () => {
  const dist = path.resolve('dist');
  const setup = fs.readdirSync(dist).find((f) => f.endsWith(`-Windows-${arch}-Setup.exe`));
  if (!setup) fail(`no ${arch} installer in dist/ (${fs.readdirSync(dist).join(', ')})`);

  // The old one, as users have it.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-old-'));
  const oldSetup = path.join(tmp, `Shroudly-${OLD}-Windows-${arch}-Setup.exe`);
  await download(`https://github.com/umutxyp/Shroudly/releases/download/v${OLD}/Shroudly-${OLD}-Windows-${arch}-Setup.exe`, oldSetup);
  ok(`downloaded ${path.basename(oldSetup)} (${(fs.statSync(oldSetup).size / 1048576).toFixed(1)} MB)`);
  if (spawnSync(oldSetup, ['/S'], { stdio: 'inherit' }).status !== 0) fail('the old installer failed');
  const dir = path.join(process.env.LOCALAPPDATA, 'Programs', 'Shroudly');
  const exe = path.join(dir, 'Shroudly.exe');
  if (!(await waitFor(() => fs.existsSync(exe), 120))) fail(`${OLD} not installed to ${dir}`);
  if (!fs.existsSync(path.join(dir, 'resources', 'app.asar'))) fail(`${OLD} is not the Electron build (${fs.readdirSync(dir).join(', ')})`);
  ok(`${OLD} (Electron) installed to ${dir}`);
  if (uninstallEntries() !== 1) fail(`${uninstallEntries()} uninstall entries after the old install`);

  // The user's own things, which the update must keep.
  const data = path.join(process.env.APPDATA, 'Shroudly');
  fs.mkdirSync(data, { recursive: true });
  const keep = path.join(data, 'ci-update-keep.txt');
  fs.writeFileSync(keep, 'kept');

  // The old app running, as it is when its updater starts the installer.
  const old = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true });
  old.unref();
  if (!(await waitFor(() => running('Shroudly.exe'), 30))) fail(`${OLD} did not start`);
  await sleep(10000);
  ok(`${OLD} running`);

  // The update, as electron-updater runs it: Shroudly quits as it starts
  // the installer (app.quit), which may take a moment; the installer closes
  // what is still running.
  const t0 = Date.now();
  const r = spawnSync(path.join(dist, setup), ['--updated', '/S', '--force-run', `/D=${dir}`], { stdio: 'inherit' });
  if (r.status !== 0) fail(`the new installer exited ${r.status}`);
  const node = path.join(dir, 'resources', 'node', 'shroudly-node.exe');
  if (!(await waitFor(() => fs.existsSync(node) && fs.existsSync(exe), 120))) fail(`no Tauri build in ${dir} after the update (${fs.readdirSync(dir).join(', ')})`);
  ok(`updated in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  // Electron's own files gone: the old uninstaller ran (--updated) before
  // the new files went in.
  const electronFiles = ['ffmpeg.dll', 'chrome_100_percent.pak', 'icudtl.dat', 'v8_context_snapshot.bin', 'libEGL.dll', path.join('resources', 'app.asar')]
    .filter((f) => fs.existsSync(path.join(dir, f)));
  if (electronFiles.length) fail(`Electron's files left in ${dir}: ${electronFiles.join(', ')}`);
  ok('none of Electron\'s files left');
  const engine = path.join(dir, 'resources', 'app.asar.unpacked', 'electron', 'tools', 'core', `win32-${arch}`, 'shroudly-core.exe');
  if (!fs.existsSync(engine)) fail(`engine missing: ${engine}`);
  const sf = path.join(dir, 'resources', 'app.asar.unpacked', 'electron', 'tools', 'snowflake', `win32-${arch}`, 'shroudly-snowflake.exe');
  if (!fs.existsSync(sf)) fail(`Snowflake proxy missing: ${sf}`);
  if (!fs.existsSync(path.join(dir, 'resources', 'app-update.yml'))) fail('app-update.yml missing: the updater would not know where its feed is');
  ok('engine, Snowflake proxy and app-update.yml in place');

  const n = uninstallEntries();
  if (n !== 1) fail(`${n} uninstall entries after the update (one expected)`);
  ok('one uninstall entry');
  if (!fs.existsSync(keep) || fs.readFileSync(keep, 'utf8') !== 'kept') fail(`the user's data in ${data} was not kept`);
  ok(`the user's data kept (${fs.readdirSync(data).join(', ')})`);

  // --force-run: the installer started the new one. Its Node.js comes up
  // once the shell is running.
  if (!(await waitFor(() => running('Shroudly.exe') && running('shroudly-node.exe'), 60))) {
    fail(`the new app is not running after the update (Shroudly.exe ${running('Shroudly.exe')}, shroudly-node.exe ${running('shroudly-node.exe')})`);
  }
  ok('the installer started the new app (window shell and its Node.js)');
  await sleep(5000);

  // The shell gone (killed, not asked): its Node.js follows by itself.
  spawnSync('taskkill', ['/IM', 'Shroudly.exe', '/F'], { stdio: 'ignore' });
  if (!(await waitFor(() => !running('shroudly-node.exe'), 30))) fail('shroudly-node.exe still running 30 s after its window shell was killed');
  ok('nothing left running once the window shell is gone');

  const uninst = fs.readdirSync(dir).find((f) => /^Uninstall .*\.exe$/i.test(f));
  if (!uninst) fail('no uninstaller');
  spawnSync(path.join(dir, uninst), ['/S'], { stdio: 'inherit' });
  if (!(await waitFor(() => !fs.existsSync(exe), 90))) fail('app still there after uninstall');
  if (fs.existsSync(node)) fail('Node.js left behind after uninstall');
  await waitFor(() => uninstallEntries() === 0, 30);
  if (uninstallEntries() !== 0) fail('uninstall entry left');
  ok('uninstalled, entry gone');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`== Windows ${arch}: ${OLD} (Electron) updated into the Tauri build`);
})().catch((e) => fail(e.message));
