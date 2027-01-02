'use strict';

/* Discord app mode: the settings file is edited safely, and the relay gets
 * the real updater manifest and packages through — engine on or off — while
 * refusing everything that is not Discord's. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { ROOT, startEngine, freePort, suite } = require('./helpers');

const DA = require(path.join(ROOT, 'electron', 'discord-app.js'));
const DiscordRelay = require(path.join(ROOT, 'electron', 'discord-relay.js'));
const t = suite('discord');

function get(url, o = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request(url, { method: o.method || 'GET', headers: o.headers || {}, agent: o.agent }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c) }));
    });
    r.on('error', reject); r.end();
  });
}

(async () => {
  // settings.json
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-discord-'));
  const f = path.join(dir, 'settings.json');
  const orig = { BACKGROUND_COLOR: '#202225', IS_MAXIMIZED: false, WINDOW_BOUNDS: { x: 1, y: 2, width: 3, height: 4 } };
  fs.writeFileSync(f, JSON.stringify(orig, null, 2));
  const url = DA.endpointUrl(10809);
  t.ok(DA.patchSync(f, url) === 'changed' && JSON.parse(fs.readFileSync(f, 'utf8')).NEW_UPDATE_ENDPOINT === url, 'adds the line');
  t.ok(DA.patchSync(f, url) === 'unchanged', 'adding twice changes nothing');
  t.ok(DA.patchSync(f, null) === 'changed' && fs.readFileSync(f, 'utf8') === JSON.stringify(orig, null, 2), 'removing restores the file byte for byte');
  fs.writeFileSync(f, JSON.stringify({ NEW_UPDATE_ENDPOINT: 'https://my.mirror/' }));
  t.ok(DA.patchSync(f, url) === 'foreign' && DA.patchSync(f, null) === 'foreign', "a user's own endpoint is never touched");
  // Issue #27: the system proxy was taken over within a minute of Discord's
  // settings being written anew, again and again. Shroudly's own part in a
  // Discord start (the line put back, Discord restarted on Windows) runs
  // only taskkill, tasklist and Discord's Update.exe: nothing that touches
  // the proxy settings (reg.exe, netsh, PowerShell, Internet Settings).
  {
    const cp = require('child_process');
    const ran = [];
    const real = { execFile: cp.execFile, spawn: cp.spawn };
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-discord-win-'));
    const prev = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
    let running = true;
    cp.execFile = (cmd, args, opts, cb) => {
      ran.push([cmd, ...args].join(' '));
      if (cmd === 'taskkill') running = false;
      const out = cmd === 'tasklist' && running ? '"Discord.exe","4242","Console","1","90,000 K"\r\n' : '';
      setImmediate(() => cb(null, out, ''));
      return { on() {} };
    };
    let comes = true; let how = null;
    cp.spawn = (cmd, args, opts) => { ran.push([cmd, ...args].join(' ')); how = opts; if (comes) running = true; return { unref() {}, on() {} }; };
    delete require.cache[require.resolve(path.join(ROOT, 'electron', 'discord-app.js'))];
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      process.env.APPDATA = path.join(local, 'Roaming');
      process.env.LOCALAPPDATA = local;
      const DW = require(path.join(ROOT, 'electron', 'discord-app.js'));
      const v = DW.variants('win32')[0];
      fs.mkdirSync(v.settingsDir, { recursive: true });
      fs.mkdirSync(path.dirname(v.updateExe), { recursive: true });
      fs.writeFileSync(v.updateExe, '');
      DW.patchSync(DW.settingsFile(v), DW.endpointUrl(10809));
      await DW.isRunning(v);
      const restarted = await DW.restart(v);
      t.ok(restarted && ran.some((c) => c.startsWith('taskkill')) && ran.some((c) => c.includes('--processStart Discord.exe'))
        && !ran.some((c) => /\breg(\.exe)?\b|netsh|powershell|Internet Settings|AutoConfigURL|ProxyServer/i.test(c)),
      `issue #27: Discord's line and a Discord restart touch no proxy setting (${ran.map((c) => c.split(' ')[0].split(/[\\/]/).pop()).join(', ')})`);

      // Two clients in one Discord since December 2026: the one the user
      // picked comes back, which only Discord's launcher knows how to start.
      const root = path.dirname(v.updateExe);
      fs.writeFileSync(v.launcher, '');
      ran.length = 0; running = true;
      t.ok(await DW.restart(v) && ran.includes(v.launcher) && !ran.some((c) => c.includes('--processStart')) && how.windowsHide === false && how.cwd === root,
        'Windows: restarted by its own launcher, which starts the client the user picked (Phoenix or the one before), its window not hidden');
      ran.length = 0; running = true; comes = false;
      t.ok(await DW.restart(v, null, 400) && ran.indexOf(v.launcher) >= 0 && ran.findIndex((c) => c.includes('--processStart Discord.exe')) > ran.indexOf(v.launcher),
        'a launcher that starts nothing: Update.exe, as before');
      t.ok(DW.client(v) === null, 'no choice made yet: none is told');
      fs.writeFileSync(path.join(root, 'launcher_settings.toml'), '# Discord\r\ndistribution = "phoenix"\r\n\r\n[other]\r\ndistribution = "app"\r\n');
      t.ok(DW.client(v) === 'phoenix', "the report says which client it is, from the launcher's own settings");
      const now = 1e12;
      t.ok(DW.leftAlone(v, now - 30000, now) && !DW.leftAlone(v, now - DW.PHOENIX_WAIT_MS, now), 'Phoenix takes up the proxy while it runs: not restarted for the first two minutes');
      fs.writeFileSync(path.join(root, 'launcher_settings.toml'), 'distribution = "app"\n');
      t.ok(!DW.leftAlone(v, now - 30000, now), 'the client before, stuck in its updater: as before, at once');
    } finally {
      Object.defineProperty(process, 'platform', realPlatform);
      cp.execFile = real.execFile; cp.spawn = real.spawn;
      for (const [k, val] of Object.entries(prev)) { if (val === undefined) delete process.env[k]; else process.env[k] = val; }
      delete require.cache[require.resolve(path.join(ROOT, 'electron', 'discord-app.js'))];
      fs.rmSync(local, { recursive: true, force: true });
    }
  }
  fs.writeFileSync(f, '{broken');
  let threw = false; try { DA.patchSync(f, url); } catch { threw = true; }
  t.ok(threw && fs.readFileSync(f, 'utf8') === '{broken', 'broken JSON is refused and left as it was');
  t.ok(fs.readdirSync(dir).every((x) => !x.includes('.shroudly-')), 'no temporary files left behind');
  // Every Discord build has its own settings folder (issue #6: Development was missing).
  for (const p of ['win32', 'darwin']) {
    const ids = DA.variants(p).map((v) => v.dir);
    t.ok(['discord', 'discordptb', 'discordcanary', 'discorddevelopment'].every((d) => ids.includes(d)), `${p}: Stable, PTB, Canary and Development builds known`);
  }
  fs.rmSync(dir, { recursive: true, force: true });

  // Linux (measured on Fedora 45, January 2027): the packages install only a
  // launcher that downloads Discord at its first start and has a settings
  // file of its own; a Flatpak's Discord takes command line options.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-discord-linux-'));
    const url = DA.endpointUrl(10809);
    const f = path.join(dir, 'launcher_settings.toml');
    const read = () => fs.readFileSync(f, 'utf8');
    t.ok(DA.patchSync(f, url) === 'changed' && read().trim() === `new_update_endpoint = "${url}"` && DA.hasOursIn(f) && DA.patchSync(f, url) === 'unchanged',
      "launcher_settings.toml: made with the line, and not written twice");
    t.ok(DA.patchSync(f, null) === 'changed' && !fs.existsSync(f) && DA.patchSync(f, null) === 'unchanged' && !DA.hasOursIn(f), 'a file that held only the line goes with it');
    for (const [name, text] of [['Unix', '# mine\ndistribution = "app"\n\n[other]\nnew_update_endpoint = "https://theirs/"\n'], ['Windows', '# mine\r\ndistribution = "app"\r\n[t]\r\na = 1\r\n']]) {
      fs.writeFileSync(f, text);
      const on = DA.patchSync(f, url); const between = read(); const moved = DA.patchSync(f, DA.endpointUrl(18809));
      t.ok(on === 'changed' && between.indexOf(url) < between.indexOf('[') && moved === 'changed' && read().includes(':18809/') && !read().includes(':10809/')
        && DA.patchSync(f, null) === 'changed' && read() === text, `${name} line ends: above the first table, moved with the port, and the file comes back byte for byte`);
    }
    for (const own of ['new_update_endpoint = "https://my.mirror/"\n', "new_update_endpoint='https://my.mirror/' # x\n", 'new_update_endpoint = """http://127.0.0.1:1/"""\n']) {
      fs.writeFileSync(f, own);
      t.ok(DA.patchSync(f, url) === 'foreign' && DA.patchSync(f, null) === 'foreign' && read() === own && !DA.hasOursIn(f), `the user's own is never touched (${own.trim()})`);
    }
    const g = path.join(dir, 'config', 'discord-flags.conf');
    const gread = () => fs.readFileSync(g, 'utf8');
    fs.mkdirSync(path.dirname(g));
    const mine = '# Wayland\n--enable-features=WaylandWindowDecorations\n';
    fs.writeFileSync(g, mine);
    t.ok(DA.patchSync(g, url) === 'changed' && gread().startsWith('--proxy-pac-url=http://127.0.0.1:10809/proxy.pac\n') && DA.hasOursIn(g)
      && DA.patchSync(g, DA.endpointUrl(28809)) === 'changed' && gread().match(/--proxy-pac-url/g).length === 1 && DA.patchSync(g, null) === 'changed' && gread() === mine,
    "a Flatpak's options: the line added, moved and taken out, the user's own options as they were");
    fs.writeFileSync(g, '--proxy-server=socks5://10.0.0.2:1080\n');
    t.ok(DA.patchSync(g, url) === 'foreign' && DA.patchSync(g, null) === 'foreign', 'a proxy of their own there: never touched');
    t.ok(DA.lineFor(f, url).line === `new_update_endpoint = "${url}"` && DA.lineFor(g, url).line === '--proxy-pac-url=http://127.0.0.1:10809/proxy.pac'
      && DA.lineFor(path.join(dir, 'settings.json'), url).line === `"NEW_UPDATE_ENDPOINT": "${url}"`, 'what to write by hand, in each file');
    const vs = DA.variants('linux');
    const stable = vs.find((v) => v.id === 'stable');
    t.ok(['discord', 'discordptb', 'discordcanary', 'discorddevelopment'].every((d) => vs.some((v) => v.native && v.dir === d && DA.settingsFiles(v).length === 2))
      && vs.filter((v) => v.flatpak).every((v) => DA.settingsFiles(v).length === 1 && DA.settingsFiles(v)[0].includes(path.join('.var', 'app', v.flatpak, 'config'))), 'Linux: every build, and the Flatpak, with their own files');

    // Whose process is whose: all of them are called Discord.
    const proc = path.join(dir, 'proc');
    const uid = fs.statSync(dir).uid;
    const exes = {};
    const add = (pid, comm, exe, cgroup = '0::/user.slice/app-gnome-discord-1.scope\n') => {
      fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
      fs.writeFileSync(path.join(proc, String(pid), 'comm'), `${comm}\n`);
      fs.writeFileSync(path.join(proc, String(pid), 'cgroup'), cgroup);
      exes[path.join(proc, String(pid), 'exe')] = exe;
    };
    add(10, 'Discord', '/home/u/.config/discord/app-1.0.177/Discord');
    add(11, 'updater_bootstr', '/usr/share/discord/updater_bootstrap');
    add(12, 'updater_bootstr', '/opt/discord-ptb/updater_bootstrap');
    add(13, 'Discord', '/app/discord/Discord');
    add(14, 'Discord', '/snap/discord/250/usr/share/discord/Discord');
    add(15, 'bash', '/usr/bin/bash');
    add(16, 'Discord', '', '0::/user.slice/app-flatpak-com.discordapp.Discord-9.scope\n');
    const fsx = { ...fs, readlinkSync: (p) => { if (!(p in exes)) throw new Error('no'); return exes[p]; } };
    const of = (id, o = {}) => DA.linuxPids(vs.find((v) => v.id === id), { proc, uid, fsx, ...o }).join();
    t.ok(of('stable') === '10,11' && of('ptb') === '12' && of('flatpak') === '13,16' && of('snap') === '14' && of('canary') === '',
      `Linux: each build's own processes, its launcher among them (${['stable', 'ptb', 'flatpak', 'snap'].map((i) => `${i} ${of(i)}`).join('; ')})`);
    add(17, 'Discord', '/home/u/.config/discord/app-1.0.177/Discord');
    for (const n of ['10', '11', '17']) fs.writeFileSync(path.join(proc, n, 'cmdline'), n === '17' ? '/proc/self/exe\0--type=utility\0--utility-sub-type=network\0' : 'Discord\0--url\0');
    t.ok(of('stable', { mainOnly: true }) === '10,11' && of('stable') === '10,11,17', 'the program itself, without its helpers: what is asked to quit');
    t.ok(of('stable', { launcherOnly: true }) === '11' && of('flatpak', { launcherOnly: true }) === '', 'and its launcher alone');
    t.ok(of('stable', { uid: uid + 1 }) === '', "another user's Discord is not this one's");
    t.ok(DA.linuxStarter({ ...stable, bin: 'no-such-program-shroudly' }, [10, 11], { proc, fsx }).cmd === '/usr/share/discord/updater_bootstrap'
      && DA.linuxStarter({ ...stable, bin: 'no-such-program-shroudly' }, [10], { proc, fsx }).cmd === '/home/u/.config/discord/app-1.0.177/Discord'
      && DA.linuxStarter({ ...stable, bin: 'no-such-program-shroudly' }, [], { proc, fsx }) === null, 'one unpacked by hand is started from where it is');

    // The menu entry of a Discord that has still to download itself.
    {
      const sys = path.join(dir, 'sys'); const file = path.join(dir, 'home', 'applications', 'discord.desktop');
      const d = { ...stable, settingsDir: path.join(dir, 'never') };
      const put = (proxy, o = {}) => DA.firstEntrySync(d, proxy, { file, from: [sys], ...o });
      t.ok(put('http://127.0.0.1:10808') === 'unchanged' && !fs.existsSync(file), 'no entry of the system: none is made');
      fs.mkdirSync(sys);
      fs.writeFileSync(path.join(sys, 'discord.desktop'), '[Desktop Entry]\nName=Discord\nExec=/usr/bin/discord --url -- %u\nIcon=discord\n\n[Desktop Action New]\nExec=/usr/bin/discord --new\n');
      const made = put('http://127.0.0.1:10808'); const text = fs.readFileSync(file, 'utf8');
      t.ok(made === 'changed' && put('http://127.0.0.1:10808') === 'unchanged' && DA.hasOursIn(file)
        && text.match(/^Exec=env HTTPS_PROXY=http:\/\/127\.0\.0\.1:10808 NO_PROXY=\S+ \/usr\/bin\/discord --/gm).length === 2 && /^Icon=discord$/m.test(text), "its menu entry starts it through Shroudly until it has downloaded itself");
      fs.mkdirSync(path.join(d.settingsDir, 'app-1.0.177'), { recursive: true });
      fs.writeFileSync(path.join(d.settingsDir, 'app-1.0.177', 'Discord'), '');
      t.ok(put('http://127.0.0.1:10808') === 'changed' && !fs.existsSync(file), 'once it has, the entry is the system\'s again');
      fs.rmSync(d.settingsDir, { recursive: true });
      put('http://127.0.0.1:10808');
      t.ok(DA.patchSync(file, null) === 'changed' && !fs.existsSync(file), 'taken out by the watchdog and the next login too');
      fs.writeFileSync(file, '[Desktop Entry]\nExec=discord --mine\n');
      t.ok(put('http://127.0.0.1:10808') === 'foreign' && put(null) === 'foreign' && DA.patchSync(file, null) === 'foreign' && !DA.hasOursIn(file) && fs.readFileSync(file, 'utf8').includes('--mine'), "an entry of the user's own is never touched");
    }

    // A first start that got nowhere, and nothing else.
    const v = { ...stable, settingsDir: path.join(dir, 'discord') };
    const now = Date.now();
    t.ok(!DA.firstStartStuck(v, { now }) && DA.firstStartStuck(v, { now, running: true }), 'never started: nothing to do; its launcher running with nothing downloaded: a first start');
    fs.mkdirSync(v.settingsDir);
    fs.writeFileSync(path.join(v.settingsDir, 'installer.db'), '');
    t.ok(DA.firstStartStuck(v, { now: Date.now() }) && !DA.firstStartStuck(v, { now: Date.now() + DA.FIRST_START_MS + 1000 }), "a launcher that closed a moment ago counts, one from before does not");
    fs.mkdirSync(path.join(v.settingsDir, 'app-1.0.177'));
    t.ok(DA.firstStartStuck(v, { now: Date.now() }), 'a download cut half-way: still a first start');
    fs.writeFileSync(path.join(v.settingsDir, 'app-1.0.177', 'Discord'), '');
    t.ok(!DA.firstStartStuck(v, { now: Date.now(), running: true }) && !DA.firstStartStuck(vs.find((x) => x.id === 'flatpak'), { running: true }), 'a Discord that is there is never started by this, nor a Flatpak');

    const env = DA.linuxEnv({ APPDIR: '/tmp/.mount_Shr1', APPIMAGE: '/home/u/S.AppImage', PATH: '/tmp/.mount_Shr1/usr/bin:/usr/bin', LD_LIBRARY_PATH: '/tmp/.mount_Shr1/usr/lib', XDG_DATA_DIRS: '/tmp/.mount_Shr1/usr/share:/usr/share',
      GSETTINGS_SCHEMA_DIR: '/tmp/.mount_Shr1/usr/share/glib-2.0/schemas', GDK_BACKEND: 'x11', DISPLAY: ':0', ELECTRON_RUN_AS_NODE: '1' }, 'http://127.0.0.1:10808');
    t.ok(env.PATH === '/usr/bin' && env.XDG_DATA_DIRS === '/usr/share' && env.DISPLAY === ':0' && env.HTTPS_PROXY === 'http://127.0.0.1:10808'
      && !['LD_LIBRARY_PATH', 'GSETTINGS_SCHEMA_DIR', 'APPDIR', 'APPIMAGE', 'GDK_BACKEND', 'ELECTRON_RUN_AS_NODE'].some((k) => k in env) && !('HTTPS_PROXY' in DA.linuxEnv({ DISPLAY: ':0' })),
    "Discord is started with the desktop's environment, not the AppImage's; the proxy only for a first start");
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // The line put back again and again (a program writing the file without
  // it every few minutes): said twice, then nothing, and with no writer
  // named (in 2.6.3's reports it was a second copy of Shroudly, not Discord).
  {
    const counts = new Map();
    const a = DA.healNote(counts, ['Discord']);
    const b = DA.healNote(counts, ['Discord', 'Discord PTB']);
    const c = DA.healNote(counts, ['Discord', 'Discord PTB']);
    const d = DA.healNote(counts, ['Discord']);
    t.ok(a.join() === 'Discord app mode: Discord added', 'the first time a build gets its line back, it is logged');
    t.ok(b.length === 2 && /Discord PTB added/.test(b[0]) && /^Discord app mode: Discord settings lost the line again; .*not logged again this session$/.test(b[1]),
      'the second time, once, that it keeps doing so (another build is its own first time)');
    t.ok(/Discord PTB settings lost the line/.test(c.join()) && c.length === 1 && d.length === 0, 'after that, nothing');
  }
  // Discord Drover (a version.dll beside Discord.exe, its drover.ini): read
  // in the newest app-* folder only (the one Discord runs), its proxy taken
  // from the ini; set aside by moving both files, never deleting them, and
  // with nothing left half done when one cannot be moved.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-drover-'));
    const v = DA.variants('win32')[0];
    const app = (ver) => path.join(dir, v.local, `app-${ver}`);
    for (const ver of ['1.0.9200', '1.0.9265', '1.0.10010']) fs.mkdirSync(app(ver), { recursive: true });
    t.ok(DA.drover(v, { root: dir }) === null, 'no drover.ini in the newest folder: none');
    fs.writeFileSync(path.join(app('1.0.9265'), 'drover.ini'), '[drover]\nproxy = http://127.0.0.1:1080\n');
    t.ok(DA.drover(v, { root: dir }) === null, "one in an older folder Discord no longer runs: none");
    fs.writeFileSync(path.join(app('1.0.10010'), 'drover.ini'), '[drover]\r\n; Proxy\r\nproxy = socks5://127.0.0.1:2080\r\nuse-nekobox-proxy = 0\r\n');
    fs.writeFileSync(path.join(app('1.0.10010'), 'version.dll'), 'MZ');
    const d = DA.drover(v, { root: dir });
    t.ok(d && d.file === path.join(app('1.0.10010'), 'drover.ini') && d.host === '127.0.0.1' && d.port === 2080 && d.url === 'socks5://127.0.0.1:2080',
      `the newest folder's (app-1.0.10010 after app-1.0.9265): its proxy read (${d && d.url})`);
    const backup = path.join(dir, 'aside');
    const moved = DA.setDroverAside(d, backup);
    t.ok(moved.join() === 'version.dll,drover.ini' && !fs.existsSync(path.join(app('1.0.10010'), 'version.dll')) && !fs.existsSync(d.file)
      && fs.readFileSync(path.join(backup, 'version.dll'), 'utf8') === 'MZ' && fs.existsSync(path.join(backup, 'drover.ini')),
      'set aside: both moved to the backup folder, nothing deleted');
    fs.writeFileSync(path.join(app('1.0.10010'), 'drover.ini'), 'proxy = http://127.0.0.1:1080\n');
    fs.writeFileSync(path.join(app('1.0.10010'), 'version.dll'), 'MZ');
    const failing = { ...fs, renameSync: (a, b) => { if (a.endsWith('drover.ini')) throw Object.assign(new Error('in use'), { code: 'EBUSY' }); return fs.renameSync(a, b); } };
    let threw = null;
    try { DA.setDroverAside({ file: path.join(app('1.0.10010'), 'drover.ini') }, path.join(dir, 'aside2'), failing); } catch (e) { threw = e.code; }
    t.ok(threw === 'EBUSY' && fs.existsSync(path.join(app('1.0.10010'), 'version.dll')) && fs.existsSync(path.join(app('1.0.10010'), 'drover.ini')),
      'one that cannot be moved: the other is put back, the folder as it was');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // A Discord open before this run's relay was up (it starts at login too,
  // often first, and sat on "Starting" for good: its line was there already,
  // so nothing was ever looked at). Looked at for a few minutes from then.
  {
    const now = 1e12;
    t.ok(DA.watchSince({ needsRestart: true, changedAt: now - 5000, startCheckAt: now - 60000, now }) === now - 5000,
      'the line written while it ran: watched from that write, as before');
    t.ok(DA.watchSince({ needsRestart: false, changedAt: 0, startCheckAt: now - 60000, now }) === now - 60000,
      'open already when the relay came up: watched from then, though the line did not change');
    t.ok(DA.watchSince({ needsRestart: false, changedAt: 0, startCheckAt: now - DA.START_CHECK_MS - 1, now }) === null
      && DA.watchSince({ needsRestart: false, changedAt: 0, startCheckAt: 0, now }) === null,
      'after a few minutes, or none open: nothing to look at');
  }
  // The line put back while Discord runs: only a Discord that may have read
  // the file without it is restarted, not one that started before (it read
  // the line, and keeps using it whatever is written over the file later).
  // In 2.6.3 every rewrite asked for a restart, and Discord was restarted
  // ("did not get through Shroudly") while it worked.
  {
    const seen = 1e12;
    t.ok(DA.readWithoutLine({ startedAt: seen - 60000, lineSeenAt: seen }) === false,
      'Discord running since before the line was last seen in place: it read the line, no restart');
    t.ok(DA.readWithoutLine({ startedAt: seen + 1500, lineSeenAt: seen }) === true && DA.readWithoutLine({ startedAt: seen - 1000, lineSeenAt: seen }) === true,
      'Discord started since (or just before, within the time between two looks): it may have read the file without it');
    t.ok(DA.readWithoutLine({ startedAt: null, lineSeenAt: seen }) === true && DA.readWithoutLine({ startedAt: seen - 60000, lineSeenAt: 0 }) === true,
      "its start unknown, or the line never seen yet: restarted, as before");
    t.ok(DA.etimeSeconds('05:07') === 307 && DA.etimeSeconds('02:05:07') === 7507 && DA.etimeSeconds('3-02:05:07') === 266707 && DA.etimeSeconds('x') === null,
      'macOS ps elapsed times read: mm:ss, hh:mm:ss, dd-hh:mm:ss');
    t.ok(DA.oldestStart('  05:07\n  00:09\n', { platform: 'darwin', now: 1e12 }) === 1e12 - 307000, "macOS: the build's oldest process");
    t.ok(DA.oldestStart('2026-10-22T19:15:03.1234567Z\r\n2026-10-22T19:14:58.0000000Z\r\n', { platform: 'win32' }) === Date.parse('2026-10-22T19:14:58Z')
      && DA.oldestStart('', { platform: 'win32' }) === null, "Windows: the oldest of PowerShell's start times; none: unknown");
    // The real lookup, on this machine's own processes.
    if (process.platform === 'win32') {
      // PowerShell started once first: its very first start can take longer
      // than the lookup's 15 s on a cold runner (Windows on ARM), which is
      // the runner's start, not what is being tested here.
      await new Promise((resolve) => require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '1'],
        { windowsHide: true, timeout: 90000 }, () => resolve()));
      const at = await DA.startedAt({ exe: path.basename(process.execPath) });
      const fine = typeof at === 'number' && at <= Date.now() && at > Date.now() - 7 * 86400000;
      // Nothing back: is it this code, or PowerShell on this runner reading
      // no process's start at all (seen on Windows on ARM runners)? Asked
      // for this very process by its id: if that is empty too, the runner.
      let runnerBlind = false;
      if (!fine) {
        const own = await new Promise((resolve) => require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `try { (Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().ToString('o') } catch {}`], { windowsHide: true, timeout: 60000 }, (e, o) => resolve(e ? '' : String(o).trim())));
        runnerBlind = !own;
      }
      if (runnerBlind) console.log('  --  PowerShell on this runner reads no process\'s start time, not even its own caller\'s: not this code\'s doing, skipped');
      else t.ok(fine, `Windows: when a running program started, from PowerShell (${at && new Date(at).toISOString()})`);
    } else {
      // (Minimal containers have no ps; the lookup is for macOS, where it always is.)
      const out = await new Promise((r) => require('child_process').execFile('ps', ['-o', 'etime=', '-p', String(process.pid)], (e, o) => r(e ? null : String(o || ''))));
      if (out === null && process.platform !== 'darwin') console.log('  --  no ps here: the elapsed-time lookup is checked on macOS');
      else {
        const at = DA.oldestStart(out);
        t.ok(typeof at === 'number' && Math.abs(at - (Date.now() - process.uptime() * 1000)) < 3000, 'this system: how long a program has run, from ps');
      }
    }
  }
  t.ok(typeof DA.anyRunning === 'function' && Array.isArray(DA.present()), 'builds present on any system, and whether one runs, for the autopilot');

  // relay
  const P = await freePort();
  const eng = await startEngine(P, ['--strategy', 'tlsrec(sni+1)', '--auto']);
  let engineOn = true;
  const relay = new DiscordRelay(() => {}, () => (engineOn ? P : null));
  const port = await relay.start(await freePort());
  const base = `http://127.0.0.1:${port}`;
  // A manifest Discord actually publishes for this machine (there is no
  // Linux ARM build of Discord; the relay is the same whatever is fetched).
  const plat = process.platform === 'darwin' ? 'osx' : process.platform === 'win32' ? 'win' : 'linux';
  const arch = plat === 'linux' ? 'x64' : process.arch === 'arm64' ? 'arm64' : 'x64';
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  for (const mode of ['engine', 'direct']) {
    engineOn = mode === 'engine';
    const m = await get(`${base}/distributions/app/manifests/latest?channel=stable&platform=${plat}&arch=${arch}`, { agent, headers: { 'user-agent': 'Discord-Updater/1' } });
    t.ok(m.status === 200, `[${mode}] manifest fetched (${m.body.length} bytes)`);
    const man = JSON.parse(m.body.toString());
    const urls = m.body.toString().match(/https?:\/\/[^"]+/g) || [];
    t.ok(urls.length > 0 && urls.every((u) => u.startsWith(`${base}/__h/`)), `[${mode}] all ${urls.length} links point back at the relay`);
    const mod = Object.values(man.modules || {})[0];
    if (mod && mod.full) {
      const p = await get(mod.full.url, { agent });
      t.ok(crypto.createHash('sha256').update(p.body).digest('hex') === mod.full.package_sha256, `[${mode}] package arrives intact (SHA-256 matches)`);
    }
  }
  {
    // The updater's requests one after another reuse kept connections: no
    // new connection and TLS handshake through the engine for each of them.
    engineOn = true;
    let opened = 0;
    const real = relay._connect.bind(relay);
    relay._connect = (h) => { opened++; return real(h); };
    const url = `${base}/distributions/app/manifests/latest?channel=stable&platform=${plat}&arch=${arch}`;
    for (let i = 0; i < 4; i++) {
      const r = await get(url, { headers: { 'user-agent': 'Discord-Updater/1' } });
      if (r.status !== 200) t.ok(false, `kept connections: request ${i + 1} answered ${r.status}`);
    }
    relay._connect = real;
    t.ok(opened === 1, `four requests in a row, one connection to Discord (${opened})`);
  }
  {
    // The engine restarting after a crash and not back within the wait: the
    // updater gets an error it retries, never a direct connection (which a
    // network that blocks Discord fails, or answers falsely).
    engineOn = false;
    relay.engineDue = () => true;
    relay.waitForEngine = async () => {};
    const held = await get(`${base}/distributions/app/manifests/latest?channel=stable&platform=${plat}&arch=${arch}`, { headers: { 'user-agent': 'Discord-Updater/1' } });
    t.ok(held.status === 502, `the engine still restarting after the wait: an error the updater retries, not a direct connection (${held.status})`);
    relay.engineDue = () => false;
    relay.waitForEngine = null;
  }
  engineOn = true;
  t.ok((await get(`${base}/__h/example.com/`)).status === 403, 'other domains refused');
  {
    // A Flatpak Discord's proxy list: the engine's port even while it is off
    // (asked for once; with nothing there Discord goes straight out).
    const was = engineOn;
    relay.enginePort = () => P;
    const ask = async () => String((await get(`${base}/proxy.pac`)).body);
    engineOn = false; const off = await ask(); engineOn = true; const on = await ask(); engineOn = was;
    const at = relay.lastOkAt;
    const find = (pac, host) => new Function('isPlainHostName', `${pac}; return FindProxyForURL('', ${JSON.stringify(host)});`)((h) => !h.includes('.'));
    t.ok(on === off && find(on, 'discord.com') === `PROXY 127.0.0.1:${P}; DIRECT` && find(on, '127.0.0.1') === 'DIRECT' && find(on, 'localhost') === 'DIRECT' && Date.now() - at < 5000,
      "a Flatpak's proxy list: through the engine, straight out when it is not there");
    t.ok((await get(`${base}/proxy.pac`, { headers: { host: `attacker.example:${port}` } })).status === 403, 'and only for this computer');
  }
  t.ok((await get(`${base}/__h/evildiscord.com/`)).status === 403, 'look-alike domains refused');
  t.ok((await get(`${base}/x`, { method: 'POST' })).status === 403, 'anything but GET/HEAD refused');
  t.ok((await get(`${base}/x`, { headers: { host: `attacker.example:${port}` } })).status === 403, 'foreign Host header refused (DNS rebinding)');
  {
    // The first way through is cut during the handshake (it opens, then
    // dies): the relay tries once more on a new connection, and Discord's
    // updater never sees an error.
    const net = require('net');
    let n = 0;
    const flaky = net.createServer((c) => {
      n++;
      if (n === 1) {
        let step = 0;
        c.on('data', () => {
          step++;
          if (step === 1) c.write(Buffer.from([5, 0]));
          else { c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); setTimeout(() => c.destroy(), 50); }
        });
        c.on('error', () => {});
        return;
      }
      const u = net.connect(P, '127.0.0.1');
      c.pipe(u); u.pipe(c);
      c.on('error', () => u.destroy()); u.on('error', () => c.destroy());
    });
    await new Promise((r) => flaky.listen(0, '127.0.0.1', r));
    const r2 = new DiscordRelay(() => {}, () => flaky.address().port);
    const p2 = await r2.start(await freePort());
    const m2 = await get(`http://127.0.0.1:${p2}/distributions/app/manifests/latest?channel=stable&platform=${plat}&arch=${arch}`, { headers: { 'user-agent': 'Discord-Updater/1' } });
    t.ok(m2.status === 200 && n >= 2, `first connection cut in the handshake: answered on the second (${m2.status}, ${n} connections)`);
    r2.stop();
    flaky.close();
  }
  eng.stop();
  await new Promise((r) => setTimeout(r, 300));
  t.ok((await get(`${base}/distributions/app/manifests/latest?channel=stable&platform=${plat}`)).status === 502, 'engine gone: clean 502, relay keeps running');
  relay.stop();
  {
    // Issue #29: the updater asks again and again; a host it cannot reach
    // is said once (then at most every half hour), not every half minute.
    const lines = [];
    const dead = await freePort();
    const r3 = new DiscordRelay((l, m) => lines.push(m), () => dead);
    const p3 = await r3.start(await freePort());
    for (let i = 0; i < 3; i++) await get(`http://127.0.0.1:${p3}/distributions/app/manifests/latest?channel=stable&platform=${plat}`);
    await get(`http://127.0.0.1:${p3}/__h/dl.discordapp.net/apps/x.zip`);
    r3.stop();
    t.ok(lines.filter((l) => l.startsWith('Discord app: could not reach updates.discord.com (')).length === 1
      && lines.filter((l) => l.startsWith('Discord app: could not reach dl.discordapp.net (')).length === 1,
    `issue #29: the Discord relay says each unreachable host once, another host at once too (${lines.join(' | ')})`);
  }
  /* Being refused Discord's settings file means different things on different
   * systems: on macOS the user has to allow it (there is a prompt), elsewhere
   * the file is in use or write-protected. A Windows user was shown the macOS
   * wording and could do nothing with it, so the two are kept apart. */
  {
    const fsx = require('fs');
    const main = fsx.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(/discordState\.needsPermission = r\.denied\.length > 0 && process\.platform === 'darwin'/.test(main),
      'the macOS permission state is only ever set on macOS');
    t.ok(/discordState\.locked = r\.denied\.length > 0 && process\.platform !== 'darwin'/.test(main),
      'everywhere else the same refusal is reported as the file being locked');
    const notice = fsx.readFileSync(path.join(ROOT, 'components', 'BlockedNotice.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(notice.includes("discord?.locked") && notice.includes("t('discordLocked')"),
      'and the window has a line of its own for it');
    const en = JSON.parse(fsx.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8'));
    t.ok(en.discordLocked && !/macOS/i.test(en.discordLocked), 'that line never mentions macOS');
  }

  /* The settings write survives a read-only file, and keeps its contents when
   * a rename cannot go through (Windows holds the target open): the real cause
   * of thecloudyy's "could not be written", #52/WhatsApp. */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-wr-'));
    // a read-only settings.json still gets our line, and keeps the rest
    const f1 = path.join(dir, 'settings.json');
    fs.writeFileSync(f1, JSON.stringify({ BACKGROUND_COLOR: '#fff' }, null, 2));
    fs.chmodSync(f1, 0o444);
    const r1 = DA.patchSync(f1, 'http://127.0.0.1:9target');
    const after1 = JSON.parse(fs.readFileSync(f1, 'utf8'));
    t.ok(r1 === 'changed' && after1[DA.KEY] === 'http://127.0.0.1:9target' && after1.BACKGROUND_COLOR === '#fff',
      'a read-only settings file is still written, keeping its other keys');

    // writeSettings falls back to an in-place write and keeps the file's bytes right
    const f2 = path.join(dir, 's2.json');
    DA.writeSettings(f2, 'hello');
    t.ok(fs.readFileSync(f2, 'utf8') === 'hello', 'writeSettings writes a new file');
    fs.chmodSync(f2, 0o444);
    DA.writeSettings(f2, 'world');
    t.ok(fs.readFileSync(f2, 'utf8') === 'world', 'writeSettings overwrites a read-only file');

    // a genuinely unwritable location still throws (so the caller can warn)
    let threw = false;
    try { DA.writeSettings(path.join(dir, 'no-such-dir', 'x.json'), 'y'); } catch { threw = true; }
    t.ok(threw, 'a write that truly cannot be done is reported, not swallowed');
    fs.rmSync(dir, { recursive: true, force: true });

    // the window is told which kind of refusal it is, with its own line
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(/discordState\.lockedReason = stillOpen \? 'running' : 'protected'/.test(main),
      'the refusal is split into Discord-still-running and write-protected');
    const notice = fs.readFileSync(path.join(ROOT, 'components', 'BlockedNotice.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(notice.includes("discord.lockedReason === 'running'") && notice.includes("t('discordLockedRunning')"),
      'and the window shows the matching line');
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8'));
    t.ok(en.discordLockedRunning && en.discordLockedProtected && !/macOS/i.test(en.discordLockedRunning + en.discordLockedProtected),
      'neither line mentions macOS');
  }

  // ── the line left behind when Shroudly ends without taking it out (M1) ──
  {
    const fs = require('fs');
    const os = require('os');
    const DiscordLine = require(path.join(ROOT, 'electron', 'discord-line.js'));
    const DA = require(path.join(ROOT, 'electron', 'discord-app.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-dline-'));
    const settings = path.join(dir, 'settings.json');
    const other = path.join(dir, 'other.json');
    const ours = { NEW_UPDATE_ENDPOINT: DA.endpointUrl(10809), IS_MAXIMIZED: true };
    fs.writeFileSync(settings, JSON.stringify(ours, null, 2));
    fs.writeFileSync(other, JSON.stringify({ NEW_UPDATE_ENDPOINT: 'https://updates.example/' }, null, 2));
    const state = path.join(dir, 'discord-line.json');
    const owner = { pid: 4242, exe: 'Shroudly.exe' };
    t.ok(DA.hasOursIn(settings) && !DA.hasOursIn(other) && DiscordLine.note(state, [settings, settings], owner) && DiscordLine.readState(state).files.length === 1,
      'while the line is there, a note says which settings files carry it and which Shroudly wrote them');
    t.ok(DiscordLine.recoverSync({ stateFile: state, ownerAlive: () => true }) === 'running' && DA.hasOursIn(settings) && fs.existsSync(state),
      'the Shroudly that wrote it still runs: left alone');
    t.ok(DiscordLine.recoverSync({ stateFile: state, keep: true }) === 'kept' && DA.hasOursIn(settings), 'a login after which Shroudly starts with the mode on: kept for it');
    DiscordLine.note(state, [settings, other], owner);
    t.ok(DiscordLine.recoverSync({ stateFile: state }) === 1 && !DA.hasOursIn(settings) && JSON.parse(fs.readFileSync(settings, 'utf8')).IS_MAXIMIZED === true
      && JSON.parse(fs.readFileSync(other, 'utf8')).NEW_UPDATE_ENDPOINT === 'https://updates.example/' && !fs.existsSync(state),
    'Shroudly gone (killed, crashed, a power cut): our line taken out, Discord\'s other settings and someone else\'s endpoint left as they were');
    t.ok(!DiscordLine.note(state, [], owner) && !fs.existsSync(state) && DiscordLine.recoverSync({ stateFile: state }) === 'none',
      'the line taken out by Shroudly itself: no note, nothing to do');
    fs.writeFileSync(state, '{not json');
    t.ok(DiscordLine.recoverSync({ stateFile: state }) === 'none' && !fs.existsSync(state), 'a damaged note is dropped');
    // (Line ends as checked out: CRLF on Windows.)
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(/noteDiscordLine\(files\);\n  return \{ changed, denied, failed, foreign \};/.test(main) && /Watchdog\.watch\(watchdogOpts, 'discord', file\)/.test(main)
      && /args: \[\.\.\.restoreCommand\.args, FROM_WATCHDOG_ARG\]/.test(main), "every write of the line notes it for the watchdog, whose restore is told it follows a kill");
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // W2: fast user switching: another user's Discord is theirs.
  {
    const DA = require(path.join(ROOT, 'electron', 'discord-app.js'));
    const csv = ['"Discord.exe","4242","Console","1","120,000 K"', '"Discord.exe","4250","Console","1","80,000 K"', '"Discord.exe","5300","RDP-Tcp#3","2","90,000 K"'].join('\r\n');
    t.ok(JSON.stringify(DA.sessionPids(csv, 'Discord.exe', 2)) === '[5300]' && DA.sessionPids(csv, 'Discord.exe', 3).length === 0,
      "another user's Discord (session 1) is not this user's (session 2): not \"running\", not restarted, nothing opened on this screen");
    t.ok(DA.sessionPids(csv, 'Discord.exe', null).length === 3, '…and when the session cannot be told, every one counts, as before');
    const src = require('fs').readFileSync(path.join(ROOT, 'electron', 'discord-app.js'), 'utf8').replace(/\r\n/g, '\n');
    t.ok(/const mine = await pids\(v\);\n    if \(!mine\.length\) return false;/.test(src) && /Where-Object \{ \$_\.SessionId -eq \$\{session\} \}/.test(src),
      "a restart ends only this user's Discord and starts one only where one was ended; its start time is this session's");
  }

  console.log(`discord: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
