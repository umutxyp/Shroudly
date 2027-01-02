'use strict';

/*
 * Points the Discord app's updater at Shroudly's relay (discord-relay.js), and
 * takes it away again.
 *
 * Discord reads its update server from NEW_UPDATE_ENDPOINT in its own
 * settings.json, once, when it starts. Two facts about that file make editing
 * it safe:
 *  - Discord only writes it back if the file is unchanged since Discord read
 *    it (it compares the modification time), so an edit made while Discord is
 *    running is never overwritten. Discord just has to be restarted to use it.
 *  - Only our own value is ever removed: an endpoint the user set themselves
 *    is left alone, and never replaced.
 * (Discord 1.0.9265 on Windows, watched with file and registry auditing,
 * never wrote the file at all: not at its start, not when its window was
 * maximised, moved, minimised or closed, not when it was killed. Nothing in
 * it reads or writes the system's proxy setting either; its updater only
 * reads a manual ProxyServer.)
 *
 * The line is there only while Shroudly can answer it: it is taken out when
 * the user quits Shroudly or turns the mode off (and by the Windows
 * uninstaller), so a Discord started without Shroudly goes straight to
 * Discord, exactly as before. It stays across logout and shutdown, so a
 * Discord that starts at login does not race Shroudly for it.
 *
 * Linux has the same updater since the end of 2026 (measured on Fedora 45
 * with 1.0.177, on a network that lets nothing of Discord's through): what
 * the .deb, .rpm and .tar.gz install is a small launcher, updater_bootstrap,
 * that downloads Discord into the user's ~/.config/discord/app-* at its first
 * start. That part reads launcher_settings.toml in the same folder
 * (new_update_endpoint), the Discord it starts reads settings.json: both
 * files carry the line there. The launcher of RPM Fusion's package (1.0.148)
 * reads neither, only HTTPS_PROXY, and closes at once, without a window or a
 * trace: until Discord has been downloaded, its entry in the menu starts it
 * with that (firstEntrySync), and a first start made another way that gets
 * nowhere is made again with it (firstStartStuck, restart).
 *
 * Flatpak's Discord has its updater switched off (Flatpak brings its
 * versions), but in its sandbox on GNOME it sees neither the desktop's proxy
 * nor HTTPS_PROXY: Chromium asks GNOME's settings, and the sandbox answers
 * "none" (measured; on KDE and the others HTTPS_PROXY works). What it does
 * read everywhere is a file of its own with command line options, one a
 * line (FLAGS_FILE): the line there is the address of a proxy list the relay
 * serves (discord-relay.js). Should Shroudly be gone with the line there,
 * the list cannot be had and Discord goes straight out.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const KEY = 'NEW_UPDATE_ENDPOINT';
const OURS = /^http:\/\/127\.0\.0\.1:\d+\/$/;
// Flatpak: the option that names a proxy list, and ours.
const FLAGS_FILE = 'discord-flags.conf';
const FLAG = '--proxy-pac-url=';
const PAC_PATH = 'proxy.pac';
const OUR_FLAG = /^--proxy-pac-url=http:\/\/127\.0\.0\.1:\d+\/proxy\.pac$/;
// The Linux launcher's own settings, in the same folder, and its name for it.
const LAUNCHER_FILE = 'launcher_settings.toml';
const LAUNCHER_KEY = 'new_update_endpoint';

function endpointUrl(port) { return `http://127.0.0.1:${port}/`; }

// A name safe to put in a pattern (every character with a meaning escaped).
const reEscape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* Every place a Discord build keeps its settings on this OS. */
function variants(platform = process.platform) {
  const home = os.homedir();
  const builds = [
    { id: 'stable', dir: 'discord', app: 'Discord', exe: 'Discord.exe', local: 'Discord', bin: 'discord' },
    { id: 'ptb', dir: 'discordptb', app: 'Discord PTB', exe: 'DiscordPTB.exe', local: 'DiscordPTB', bin: 'discord-ptb' },
    { id: 'canary', dir: 'discordcanary', app: 'Discord Canary', exe: 'DiscordCanary.exe', local: 'DiscordCanary', bin: 'discord-canary' },
    { id: 'development', dir: 'discorddevelopment', app: 'Discord Development', exe: 'DiscordDevelopment.exe', local: 'DiscordDevelopment', bin: 'discord-development' },
  ];
  if (platform === 'darwin') {
    return builds.map((b) => ({ ...b, proc: b.app, settingsDir: path.join(home, 'Library', 'Application Support', b.dir) }));
  }
  if (platform === 'win32') {
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return builds.map((b) => ({ ...b, settingsDir: path.join(roaming, b.dir), updateExe: path.join(local, b.local, 'Update.exe'), launcher: path.join(local, b.local, b.exe) }));
  }
  const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    // Linux reports process names cut to 15 characters (DiscordDevelopm).
    ...builds.map((b) => ({ ...b, native: true, proc: b.exe.replace(/\.exe$/, '').slice(0, 15), settingsDir: path.join(cfg, b.dir) })),
    { id: 'flatpak', flatpak: 'com.discordapp.Discord', dir: 'discord', app: 'Discord', proc: 'Discord', bin: 'flatpak', binArgs: ['run', 'com.discordapp.Discord'],
      flagsFile: path.join(home, '.var', 'app', 'com.discordapp.Discord', 'config', FLAGS_FILE),
      settingsDir: path.join(home, '.var', 'app', 'com.discordapp.Discord', 'config', 'discord') },
    { id: 'snap', dir: 'discord', app: 'Discord', proc: 'Discord', bin: 'snap', binArgs: ['run', 'discord'],
      settingsDir: path.join(home, 'snap', 'discord', 'current', '.config', 'discord') },
  ];
}

function settingsFile(v) { return path.join(v.settingsDir, 'settings.json'); }

/* Every file of this build that carries the line: on Linux the launcher's
 * own beside Discord's; for a Flatpak its options. */
function settingsFiles(v) {
  if (v.flagsFile) return [v.flagsFile];
  return v.native ? [settingsFile(v), path.join(v.settingsDir, LAUNCHER_FILE)] : [settingsFile(v)];
}

/* Since December 2026 a Discord holds two clients: the one before (folders
 * app-*) and Phoenix, Discord's own rewrite in Rust (phoenix-*), one of which
 * the user picks in Discord's settings. Its launcher, beside Update.exe on
 * Windows, keeps the choice in launcher_settings.toml and starts that one;
 * Update.exe knows the older client only. Both are called Discord.exe, and
 * both take the system proxy, Phoenix too: measured on Windows with Phoenix
 * 2.0.102170, every connection of one started while the PAC is there goes
 * through it, and it never reads HTTPS_PROXY.
 * 'phoenix', 'app', or null where there is no choice yet. */
function client(v, fsx = fs) {
  for (const dir of [v.launcher && path.dirname(v.launcher), v.settingsDir]) {
    if (!dir) continue;
    let text = '';
    try { text = fsx.readFileSync(path.join(dir, 'launcher_settings.toml'), 'utf8'); } catch { continue; }
    const m = /^[ \t]*["']?distribution["']?[ \t]*=[ \t]*["'](\w+)["']/m.exec(text.split(/^[ \t]*\[/m)[0]);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/* Discord builds that have run on this machine, on any system: each creates
 * its folder on first launch. On macOS the folder may be unreadable until the
 * user allows it, but its existence is still visible. */
function present() {
  return variants().filter((v) => { try { return fs.statSync(v.settingsDir).isDirectory(); } catch { return false; } });
}

/* Linux: a program of this name in the places packages and people put them,
 * or null. */
function onPath(bin, fsx = fs) {
  for (const d of ['/usr/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')]) {
    try { if (fsx.statSync(path.join(d, bin)).isFile()) return path.join(d, bin); } catch {}
  }
  return null;
}

/* The builds the mode is for. On Linux also one just installed and never
 * started: its folder comes with its first start, which is the one that
 * downloads Discord and the first to be blocked. Snap's has no updater to
 * point anywhere. */
function installed() {
  if (process.platform === 'darwin' || process.platform === 'win32') return present();
  const here = new Set(present().map((v) => v.settingsDir));
  return variants().filter((v) => (v.native && (here.has(v.settingsDir) || onPath(v.bin))) || (v.flagsFile && here.has(v.settingsDir)));
}

/* For a report: the last lines of the newest log this Discord build wrote
 * in the last day (its updater's, in its settings folder, its logs folder,
 * or next to Update.exe), with the home folder and the user's name taken
 * out. A Discord stuck on its "Starting" screen says there why; Shroudly's
 * own log cannot. null when there is none. */
function logTail(v, lines = 15, now = Date.now()) {
  const dirs = [v.settingsDir, path.join(v.settingsDir, 'logs'), path.join(v.settingsDir, 'phoenix', 'logs')];
  if (v.updateExe) dirs.push(path.dirname(v.updateExe));
  let best = null;
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (!/\.log$/i.test(n)) continue;
      const f = path.join(d, n);
      try {
        const st = fs.statSync(f);
        if (!st.isFile() || now - st.mtimeMs > 24 * 3600 * 1000) continue;
        if (!best || st.mtimeMs > best.t) best = { f, t: st.mtimeMs, size: st.size };
      } catch {}
    }
  }
  if (!best) return null;
  let text = '';
  try {
    const fd = fs.openSync(best.f, 'r');
    const len = Math.min(best.size, 16384);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, best.size - len);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return null; }
  const home = os.homedir();
  const user = path.basename(home);
  const clean = (l) => {
    let x = l.split(home).join('~');
    if (user.length > 2) x = x.split(user).join('<user>');
    return x.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').slice(0, 300);
  };
  return {
    file: clean(best.f),
    ageMin: Math.round((now - best.t) / 60000),
    lines: text.split(/\r?\n/).filter((l) => l.trim()).slice(-lines).map(clean),
  };
}

function readJson(text, file) {
  if (!text.trim()) return {};
  try {
    const o = JSON.parse(text);
    if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  } catch {}
  throw Object.assign(new Error(`${file} is not valid JSON`), { code: 'EBADJSON' });
}

/* Set our endpoint (url) or remove it (null). Returns 'changed', 'unchanged'
 * or 'foreign' (the user has their own endpoint there; left alone). Throws on
 * access errors (EPERM / EACCES). Written to a temporary file and renamed, so
 * a crash halfway through cannot leave Discord with half a settings file. */
function patchSync(file, url) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (path.basename(file) === LAUNCHER_FILE) return patchLauncher(file, text, url);
  if (path.basename(file) === FLAGS_FILE) return patchFlags(file, text, url);
  // (The entry is only ever taken out this way: discord-line.js.)
  if (file.endsWith('.desktop')) return firstEntrySync({}, null, { file });
  const obj = readJson(text, file);
  const cur = obj[KEY];
  if (cur !== undefined && !OURS.test(String(cur))) return 'foreign';
  if (url ? cur === url : cur === undefined) return 'unchanged';
  if (url) obj[KEY] = url; else delete obj[KEY];
  ensureDir(file, url);
  // Discord writes this file with two-space indentation and no trailing newline.
  writeSettings(file, JSON.stringify(obj, null, 2));
  return 'changed';
}

/* Linux: a Discord never started has no folder yet (installed()). */
function ensureDir(file, url) {
  if (url && process.platform !== 'win32' && process.platform !== 'darwin') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
}

/* The line in the launcher's own settings (TOML): where it stands, and its
 * value (null when it is not a plain string), or null. Only above the first
 * table: below one the name would be that table's. */
function launcherLine(text) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^[ \t]*\[/.test(lines[i])) return null;
    const m = new RegExp(`^[ \\t]*(["']?)${LAUNCHER_KEY}\\1[ \\t]*=(.*)$`).exec(lines[i].replace(/\r$/, ''));
    if (!m) continue;
    const v = /^[ \t]*(["'])([^"'\\]*)\1[ \t]*(?:#.*)?$/.exec(m[2]);
    return { at: i, value: v ? v[2] : null };
  }
  return null;
}

/* patchSync for that file. Every other line stays as it is; a file that held
 * nothing but our line goes with it. */
function patchLauncher(file, text, url) {
  const cur = launcherLine(text);
  if (cur && !OURS.test(String(cur.value))) return 'foreign';
  if (url ? cur && cur.value === url : !cur) return 'unchanged';
  const lines = text.split('\n');
  const line = `${LAUNCHER_KEY} = "${url}"`;
  if (!url) lines.splice(cur.at, 1);
  else if (cur) lines[cur.at] = line + (lines[cur.at].endsWith('\r') ? '\r' : '');
  else lines.unshift(line + (/\r\n/.test(text) ? '\r' : ''));
  const out = lines.join('\n');
  if (!url && !out.trim()) { fs.rmSync(file, { force: true }); return 'changed'; }
  ensureDir(file, url);
  writeSettings(file, out);
  return 'changed';
}

/* patchSync for a Flatpak's options: a proxy of the user's own there (any
 * --proxy- option, or --no-proxy-server) is never touched. */
function flagsLines(text) { return text.split('\n').map((l) => l.trim()); }
function patchFlags(file, text, url) {
  const lines = flagsLines(text);
  if (lines.some((l) => /^--(no-)?proxy-/.test(l) && !OUR_FLAG.test(l))) return 'foreign';
  const want = url ? `${FLAG}${url}${PAC_PATH}` : null;
  const ours = lines.filter((l) => OUR_FLAG.test(l));
  if (want ? ours.length === 1 && ours[0] === want : !ours.length) return 'unchanged';
  const rest = text.split('\n').filter((l) => !OUR_FLAG.test(l.trim())).join('\n');
  if (!want && !rest.trim()) { fs.rmSync(file, { force: true }); return 'changed'; }
  ensureDir(file, url);
  writeSettings(file, want ? `${want}\n${rest}` : rest);
  return 'changed';
}

/* Linux: Discord's entry in the menu while it has still to download itself:
 * the system's own, copied to the user's folder (which comes first, and is
 * the place for it), started with Shroudly's proxy. Gone again once there is
 * a Discord, and with the line (proxy null). An entry the user has made
 * there is never touched. 'changed', 'unchanged' or 'foreign'. */
const ENTRY_MARK = 'X-Shroudly=first-start';
function entryFile(v) {
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications', `${v.bin}.desktop`);
}
function firstEntrySync(v, proxy, { fsx = fs, file = entryFile(v), from = ['/usr/share/applications', '/usr/local/share/applications'] } = {}) {
  let cur = null;
  try { cur = fsx.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (cur !== null && !cur.includes(ENTRY_MARK)) return 'foreign';
  let want = null;
  if (proxy && !hasApp(v, fsx)) {
    for (const d of from) {
      let text;
      try { text = fsx.readFileSync(path.join(d, `${v.bin}.desktop`), 'utf8'); } catch { continue; }
      want = text.replace(/^(\[Desktop Entry\][ \t]*)$/m, `$1\n${ENTRY_MARK}`)
        .replace(/^(Exec[ \t]*=[ \t]*)/gm, `$1env HTTPS_PROXY=${proxy} NO_PROXY=localhost,127.0.0.1,::1 `);
      if (!want.includes(ENTRY_MARK)) want = null;
      break;
    }
  }
  if (want === cur) return 'unchanged';
  if (want === null) { fsx.rmSync(file, { force: true }); return 'changed'; }
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  writeSettings(file, want);
  return 'changed';
}

/* What to write by hand in this file, and the name the line begins with. */
function lineFor(file, url) {
  if (path.basename(file) === FLAGS_FILE) return { key: FLAG, line: `${FLAG}${url || ''}${PAC_PATH}` };
  return path.basename(file) === LAUNCHER_FILE
    ? { key: LAUNCHER_KEY, line: `${LAUNCHER_KEY} = "${url || ''}"` }
    : { key: KEY, line: `"${KEY}": "${url || ''}"` };
}

/* Write the settings file as robustly as Windows allows, since several things
 * block the plain write-and-rename there:
 *   - the file carries the read-only attribute (cleared first, and put back if
 *     it was set and the write still fails);
 *   - renaming over a file another process holds open fails with EPERM, where
 *     writing the bytes in place can still go through (so that is the fallback,
 *     and it keeps Discord's own file rather than a new one);
 *   - a file Discord itself has open, or a security product guarding the folder
 *     (Windows' Controlled folder access), refuses every write — that error is
 *     passed up so the caller can say which it is.
 * Atomic where it can be (temp + rename); in place only when rename will not. */
function writeSettings(file, data) {
  let wasReadonly = false;
  try { wasReadonly = (fs.statSync(file).mode & 0o200) === 0; } catch {}
  if (wasReadonly) { try { fs.chmodSync(file, 0o644); } catch {} }
  const tmp = `${file}.shroudly-${process.pid}`;
  try {
    fs.writeFileSync(tmp, data);
    try { fs.renameSync(tmp, file); return; }
    catch (renameErr) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      if (renameErr.code !== 'EPERM' && renameErr.code !== 'EACCES' && renameErr.code !== 'EEXIST') throw renameErr;
      // The target is held open or otherwise un-renamable: write in place.
      fs.writeFileSync(file, data);
    }
  } catch (e) {
    if (wasReadonly) { try { fs.chmodSync(file, 0o444); } catch {} }   // leave it as we found it
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

/* Is our line in this settings file, or this build's, right now? */
function hasOursIn(file) {
  try { if (file.endsWith('.desktop')) return fs.readFileSync(file, 'utf8').includes(ENTRY_MARK); } catch { return false; }
  try { if (path.basename(file) === FLAGS_FILE) return flagsLines(fs.readFileSync(file, 'utf8')).some((l) => OUR_FLAG.test(l)); } catch { return false; }
  try { if (path.basename(file) === LAUNCHER_FILE) { const l = launcherLine(fs.readFileSync(file, 'utf8')); return !!l && OURS.test(String(l.value)); } } catch { return false; }
  try { return OURS.test(String(readJson(fs.readFileSync(file, 'utf8'), '')[KEY] || '')); } catch { return false; }
}
function hasOurs(v) { return settingsFiles(v).every(hasOursIn); }

function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (err, out) => resolve(err ? '' : String(out))));
}

/* Windows: this session's processes only (tasklist's fourth column).
 * Another user's Discord on the same PC (fast user switching, a terminal
 * server) is theirs: counted as this user's, it was "restarted" (which
 * cannot end it) and then Discord opened on this user's screen by itself.
 * The session: Shroudly's own (roblox-app.js); null, every session. */
const ownSession = () => require('./roblox-app').ownSession();
function sessionPids(out, exe, session = null) {
  return [...String(out || '').matchAll(new RegExp(`^"${reEscape(exe)}","(\\d+)","[^"]*","(\\d+)"`, 'gmi'))]
    .filter((m) => session == null || Number(m[2]) === session).map((m) => Number(m[1]));
}

async function isRunning(v) {
  if (process.platform !== 'darwin') return (await pids(v)).length > 0;
  return (await run('pgrep', ['-x', v.proc])).trim().length > 0;
}

/* Process ids of this build, helpers included: what the autopilot asks
 * about, to tell a Discord that works through Shroudly from one stuck before
 * its window. Chromium makes every connection from a helper process (its
 * network service): on Windows the helpers share Discord.exe's name; on macOS
 * they are "Discord Helper" processes inside the app bundle, so every process
 * running from the bundle counts. */
async function pids(v) {
  const list = (out) => String(out || '').split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number);
  if (process.platform === 'win32') {
    const [out, session] = await Promise.all([run('tasklist', ['/FI', `IMAGENAME eq ${v.exe}`, '/NH', '/FO', 'CSV']), ownSession()]);
    return sessionPids(out, v.exe, session);
  }
  if (process.platform === 'darwin') return list(await run('pgrep', ['-f', `/${reEscape(v.app)}\\.app/Contents/`]));
  return linuxPids(v);
}

/* Linux: this user's processes of one build, from /proc. A Flatpak's, a
 * Snap's and a plain Discord all go by the same name: which one it is, its
 * program's place says (a sandboxed one's as the sandbox sees it, /app/…),
 * or the group systemd put it in.
 * The launcher (updater_bootstrap, cut to 15 characters) counts: it is all
 * there is of a Discord that cannot download itself. Every build's has that
 * name, and its folder's name says whose it is (discord-ptb, DiscordPTB);
 * one that says nothing is the stable build's. */
const BOOTSTRAP = 'updater_bootstr';
function linuxPids(v, { proc = '/proc', uid = process.getuid ? process.getuid() : null, fsx = fs, launcherOnly = false, mainOnly = false } = {}) {
  let names = [];
  try { names = fsx.readdirSync(proc).filter((n) => /^\d+$/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const comm = fsx.readFileSync(path.join(proc, n, 'comm'), 'utf8').trim();
      if (!(comm === v.proc && !launcherOnly) && !(v.native && comm === BOOTSTRAP)) continue;
      if (uid !== null && fsx.statSync(path.join(proc, n)).uid !== uid) continue;
      let exe = '';
      try { exe = fsx.readlinkSync(path.join(proc, n, 'exe')); } catch {}
      let group = '';
      try { group = fsx.readFileSync(path.join(proc, n, 'cgroup'), 'utf8'); } catch {}
      const kind = exe.startsWith('/app/') || /app-flatpak-/.test(group) ? 'flatpak'
        : exe.startsWith('/snap/') || /snap\.discord/.test(group) ? 'snap' : 'native';
      if (kind !== (v.native ? 'native' : v.flatpak ? 'flatpak' : v.id)) continue;
      if (comm === BOOTSTRAP && bootstrapBuild(exe) !== v.dir) continue;
      // Chromium's helpers (drawing, network, pages) say what they are.
      if (mainOnly && /(^|\0)--type=/.test(fsx.readFileSync(path.join(proc, n, 'cmdline'), 'utf8'))) continue;
      out.push(Number(n));
    } catch {}   // gone meanwhile
  }
  return out;
}
function bootstrapBuild(exe) {
  const dir = path.basename(path.dirname(String(exe || '').replace(/ \(deleted\)$/, ''))).toLowerCase().replace(/[^a-z]/g, '');
  return ['discordptb', 'discordcanary', 'discorddevelopment'].includes(dir) ? dir : 'discord';
}

/* Linux: a first start that gets nowhere. The launcher has found no way to
 * Discord's servers: nothing was downloaded yet (no app-* folder with a
 * Discord in it), and it is still at it, or gave up a moment ago (it then
 * closes without a window; its files in the folder say when it was there).
 * Only this is started again by Shroudly with its proxy in the environment:
 * RPM Fusion's launcher reads nothing else. A Discord that is there already
 * is never started by this. `running`: the launcher is (launcherOnly); a
 * package from before the launcher is a whole Discord, and has no app-*. */
const FIRST_START_MS = 2 * 60 * 1000;
function hasApp(v, fsx = fs) {
  try {
    return fsx.readdirSync(v.settingsDir).some((d) => /^app-\d/.test(d) && fsx.existsSync(path.join(v.settingsDir, d, v.exe.replace(/\.exe$/, ''))));
  } catch { return false; }
}
function firstStartStuck(v, { running = false, now = Date.now(), fsx = fs } = {}) {
  if (!v.native || hasApp(v, fsx)) return false;
  if (running) return true;
  for (const n of ['installer.db', 'updater_launcher.log']) {
    try { const age = now - fsx.statSync(path.join(v.settingsDir, n)).mtimeMs; if (age > -10000 && age < FIRST_START_MS) return true; } catch {}
  }
  return false;
}

/* Linux: the environment Discord is started with. An AppImage adds places
 * inside itself to its own (its libraries, GTK's modules, its settings
 * schemas): another program started with those may not find its own. They are
 * taken out; `proxy` is for a first start only (firstStartStuck). */
function linuxEnv(env = process.env, proxy = null) {
  const out = { ...env };
  const dir = env.APPDIR;
  if (dir) {
    for (const [k, val] of Object.entries(out)) {
      if (!String(val).includes(dir)) continue;
      const rest = String(val).split(':').filter((p) => p && !p.includes(dir)).join(':');
      if (rest && /PATH|DIRS$/.test(k)) out[k] = rest; else delete out[k];
    }
    for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'GDK_BACKEND', 'GTK_THEME']) delete out[k];
  }
  delete out.ELECTRON_RUN_AS_NODE;
  if (proxy) { out.HTTPS_PROXY = proxy; out.NO_PROXY = 'localhost,127.0.0.1,::1'; }
  return out;
}

/* Linux: what starts this build. Its command where a package put one; else
 * (Discord's .tar.gz, unpacked anywhere) the launcher beside the running one,
 * or the running Discord itself. */
function linuxStarter(v, list, { proc = '/proc', fsx = fs } = {}) {
  if (!v.native) return { cmd: v.bin, args: v.binArgs || [] };
  const own = onPath(v.bin, fsx);
  if (own) return { cmd: own, args: [] };
  let app = null;
  for (const p of list) {
    try {
      const exe = fsx.readlinkSync(path.join(proc, String(p), 'exe')).replace(/ \(deleted\)$/, '');
      const name = path.basename(exe);
      if (name.slice(0, 15) === BOOTSTRAP) {
        const beside = path.join(path.dirname(exe), v.bin);
        return { cmd: fsx.existsSync(beside) ? beside : exe, args: [] };
      }
      if (name === v.exe.replace(/\.exe$/, '')) app = exe;
    } catch {}
  }
  return app ? { cmd: app, args: [] } : null;
}

/* "[[dd-]hh:]mm:ss" (ps -o etime): seconds, or null. */
function etimeSeconds(text) {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(String(text || ''));
  if (!m) return null;
  return ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/* When the oldest process of this build started (ms since 1970), or null
 * when that cannot be told. Windows: the times PowerShell prints, one ISO
 * time per process; macOS: how long each has run (ps -o etime). */
function oldestStart(out, { platform = process.platform, now = Date.now() } = {}) {
  const times = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    if (platform === 'win32') { const t = Date.parse(l); return Number.isNaN(t) ? null : t; }
    const s = etimeSeconds(l);
    return s === null ? null : now - s * 1000;
  }).filter((t) => t !== null);
  return times.length ? Math.min(...times) : null;
}

async function startedAt(v) {
  if (process.platform === 'win32') {
    const { envFor } = require('./win-powershell');
    const name = v.exe.replace(/\.exe$/i, '');
    const session = await ownSession();
    const mine = Number.isInteger(session) ? ` | Where-Object { $_.SessionId -eq ${session} }` : '';
    const out = await new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-Process -Name '${name.replace(/'/g, "''")}' -ErrorAction SilentlyContinue${mine} | ForEach-Object { try { $_.StartTime.ToUniversalTime().ToString('o') } catch {} }`],
    // 45 s: on a slow or busy machine PowerShell took longer than 15 s, and
    // an unknown start costs Discord a needless restart (it waits in the
    // background; nothing is held up by it).
    { windowsHide: true, timeout: 45000, env: envFor('powershell.exe') }, (err, o) => resolve(err ? '' : String(o))));
    return oldestStart(out, { platform: 'win32' });
  }
  const list = await pids(v);
  if (!list.length) return null;
  return oldestStart(await run('ps', ['-o', 'etime=', '-p', list.join(',')]), { platform: process.platform });
}

/* Whether a running Discord has to be started again after its line was
 * put back: only one that may have read its settings while the line was
 * not there, i.e. one started since the line was last seen in place
 * (lineSeenAt; a little earlier, for the time between two looks). A Discord
 * that started before read the line, and goes on using it whatever is
 * written over the file later: restarting it for every rewrite would cut
 * its calls again and again for nothing. When its start cannot be told,
 * it is restarted, as before. */
function readWithoutLine({ startedAt: at, lineSeenAt }) {
  if (at == null || !lineSeenAt) return true;
  return at >= lineSeenAt - 2000;
}

/* A proxy written as a URL or host:port (http://127.0.0.1:1080,
 * socks5://user@[::1]:1080, 127.0.0.1:1080): { host, port }, or null. */
function proxyHostPort(s) {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/\s]+):(\d+)/i.exec(String(s || '').trim());
  return m ? { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) } : null;
}

/* app-1.0.9265 before app-1.0.10000: Discord's version folders, oldest
 * first. */
function byAppVersion(a, b) {
  const n = (d) => (String(d).match(/\d+/g) || []).map(Number);
  const x = n(a); const y = n(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/* Windows: Discord Drover, a version.dll put beside Discord.exe that sends
 * every connection of Discord's to the proxy in its drover.ini, often left
 * from a setup with another tool (ByeDPI, which listens on 127.0.0.1:1080).
 * Read in the build's newest app-* folder only, the one Discord runs:
 * { file, url, host, port } (host and port null when it names none), or
 * null when there is none. */
function drover(v, { root = null, fsx = fs } = {}) {
  if (!v || !v.local) return null;
  const local = root || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const base = path.join(local, v.local);
  let dirs = [];
  try { dirs = fsx.readdirSync(base).filter((d) => /^app-\d/i.test(d)); } catch { return null; }
  if (!dirs.length) return null;
  const file = path.join(base, dirs.sort(byAppVersion)[dirs.length - 1], 'drover.ini');
  let text;
  try { text = fsx.readFileSync(file, 'utf8'); } catch { return null; }
  const m = /^[ \t]*proxy[ \t]*=[ \t]*(\S+)/mi.exec(text);
  const p = m ? proxyHostPort(m[1]) : null;
  return { file, url: m ? m[1] : null, host: p ? p.host : null, port: p ? p.port : null };
}

/* Since when a running Discord has to have reached Shroudly for the watch
 * (main.js watchDiscord) to leave it alone, or null when there is nothing to
 * look at: its line was written while it ran (needsRestart, changedAt), or
 * it was open already when this run's relay came up (startCheckAt: at login
 * it often starts first, reads the line while nothing answers it, and sits
 * on "Starting" or "Update Failed" for good), looked at for START_CHECK_MS
 * only: by then it went through Shroudly, or the network does not block
 * Discord and it never had to. */
const START_CHECK_MS = 5 * 60 * 1000;
function watchSince({ needsRestart, changedAt, startCheckAt, now }) {
  if (needsRestart) return changedAt || 0;
  if (startCheckAt && now - startCheckAt <= START_CHECK_MS) return startCheckAt;
  return null;
}

/* How long a Discord without a connection to Shroudly is left to come through
 * by itself. Phoenix looks at the system proxy again while it runs: one that
 * was open and blocked came through 9 s (Windows) and 19 s (macOS) after the
 * PAC was set, measured with 2.0.102170; a restart then only takes the window
 * away from somebody. The client before sits in its updater for good. */
const PHOENIX_WAIT_MS = 2 * 60 * 1000;
function leftAlone(v, since, now = Date.now(), fsx = fs) {
  return now - since < PHOENIX_WAIT_MS && client(v, fsx) === 'phoenix';
}

/* Whether any Discord build here is running (Linux included). */
async function anyRunning() {
  for (const v of present()) if (await isRunning(v)) return true;
  return false;
}

/* The log lines for putting our line back into builds' settings (names: the
 * builds whose file had lost it), with counts, a Map the caller keeps for the
 * session. The first time for a build, that it was put back; the second, once,
 * that this build's file keeps losing it; after that nothing. A program that
 * changes Discord can write the file every few minutes; the line goes back
 * within seconds each time, and saying so each time only buries what matters
 * in the log. The line names no writer: in the 2.6.3 reports it was not
 * Discord (a real Discord on Windows, watched with the file and registry
 * audited, never wrote the file: at its start, its window maximised, moved,
 * minimised or closed, or killed), but a second copy of Shroudly opened from
 * its icon, which moved the line to a relay of its own (main.js, "single
 * instance"). */
function healNote(counts, names) {
  const fresh = [];
  const again = [];
  for (const n of names) {
    const c = (counts.get(n) || 0) + 1;
    counts.set(n, c);
    if (c === 1) fresh.push(n);
    else if (c === 2) again.push(n);
  }
  const lines = [];
  if (fresh.length) lines.push(`Discord app mode: ${fresh.join(', ')} added`);
  if (again.length) {
    lines.push(`Discord app mode: ${again.join(', ')} settings lost the line again; it is put back each time, and not logged again this session`);
  }
  return lines;
}

async function waitGone(v, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!(await isRunning(v))) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/* A launcher that starts nothing (damaged, a leftover): seen by no Discord
 * running after this long. */
const LAUNCH_WAIT_MS = 15000;
async function waitHere(v, ms) {
  const end = Date.now() + ms;
  // (The launcher goes by Discord's name too: not taken for it at once.)
  await new Promise((r) => setTimeout(r, Math.min(3000, ms)));
  while (!(await isRunning(v))) {
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 300));
  }
  return true;
}

function detached(cmd, args, opts = {}) {
  try {
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, ...opts });
    c.on('error', () => {});   // not allowed to start: said by no Discord coming up
    c.unref();
    return true;
  } catch { return false; }
}

/* Quit this Discord build and start it again, so it reads its settings anew. */
/* `between`: run once Discord is gone and before it starts again (its
 * files are free then). `proxy`: Linux, for a first start (linuxEnv). */
async function restart(v, between = null, wait = LAUNCH_WAIT_MS, proxy = null) {
  const gap = async () => { if (between) { try { await between(); } catch {} } };
  if (process.platform === 'darwin') {
    // SIGTERM is a normal quit for Electron apps. (Asking through AppleScript
    // would need a separate "control Discord" permission.)
    await run('pkill', ['-x', v.proc]);
    if (!(await waitGone(v, 8000))) { await run('pkill', ['-9', '-x', v.proc]); await waitGone(v, 3000); }
    await gap();
    // The app the user opens, by its place: Phoenix's own copy in Discord's
    // settings folder has the same name.
    const own = ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => path.join(d, `${v.app}.app`)).find((p) => fs.existsSync(p));
    return detached('open', own ? [own] : ['-a', v.app]);
  }
  if (process.platform === 'win32') {
    // This user's Discord only; with none of theirs running, nothing is
    // started on their screen.
    const mine = await pids(v);
    if (!mine.length) return false;
    await run('taskkill', ['/T', '/F', ...mine.flatMap((p) => ['/PID', String(p)])]);
    await waitGone(v, 5000);
    await gap();
    // Discord's launcher starts the client the user picked. Update.exe, the
    // only way until 2.7.26, always started the older one: somebody on
    // Phoenix got the other Discord back each time.
    // (Not hidden: what it starts would take that for its own window.)
    if (fs.existsSync(v.launcher) && detached(v.launcher, [], { windowsHide: false, cwd: path.dirname(v.launcher) })) {
      if (!fs.existsSync(v.updateExe) || await waitHere(v, wait)) return true;
    }
    return fs.existsSync(v.updateExe) ? detached(v.updateExe, ['--processStart', v.exe]) : false;
  }
  const mine = linuxPids(v);
  const start = linuxStarter(v, mine);
  if (!start) return false;
  // Asked to quit, as its own menu does: only the program itself, since one
  // whose helpers are ended under it crashes. A Flatpak's the same way:
  // "flatpak kill" ended nothing where it was measured, and the new one then
  // handed over to the old and closed.
  const end = (sig, list) => { for (const p of list) { try { process.kill(p, sig); } catch {} } };
  end('SIGTERM', linuxPids(v, { mainOnly: true }));
  if (!(await waitGone(v, 5000))) {
    end('SIGKILL', linuxPids(v));
    if (!(await waitGone(v, 3000))) return false;
  }
  await gap();
  return detached(start.cmd, start.args, { env: linuxEnv(process.env, proxy), cwd: os.homedir() });
}

/* Discord Drover's files set aside: version.dll and drover.ini moved from
 * Discord's folder (beside drover.ini, `d.file`) into `backupDir`; nothing
 * is deleted, so the user can put them back. Discord must not be running
 * (it holds its version.dll). The names moved; throws when one cannot be
 * moved, with any moved before it put back where it was. */
function moveFile(from, to, fsx) {
  try { fsx.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fsx.copyFileSync(from, to);
    fsx.unlinkSync(from);
  }
}
function setDroverAside(d, backupDir, fsx = fs) {
  const dir = path.dirname(d.file);
  const names = ['version.dll', 'drover.ini'].filter((n) => fsx.existsSync(path.join(dir, n)));
  fsx.mkdirSync(backupDir, { recursive: true });
  const moved = [];
  try {
    for (const n of names) { moveFile(path.join(dir, n), path.join(backupDir, n), fsx); moved.push(n); }
  } catch (e) {
    for (const n of moved) { try { moveFile(path.join(backupDir, n), path.join(dir, n), fsx); } catch {} }
    throw e;
  }
  return moved;
}

module.exports = { entryFile, firstEntrySync, PAC_PATH, LAUNCHER_FILE, LAUNCHER_KEY, settingsFiles, lineFor, onPath, hasApp, firstStartStuck, FIRST_START_MS, linuxPids, linuxEnv, linuxStarter, client, leftAlone, PHOENIX_WAIT_MS, logTail, sessionPids, KEY, endpointUrl, variants, present, installed, settingsFile, patchSync, writeSettings, hasOurs, hasOursIn, isRunning, anyRunning, pids, restart, healNote,
  startedAt, oldestStart, etimeSeconds, readWithoutLine, watchSince, START_CHECK_MS, drover, proxyHostPort, byAppVersion, setDroverAside };
