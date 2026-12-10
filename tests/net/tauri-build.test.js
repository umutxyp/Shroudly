'use strict';

/* The Tauri build's installers and feeds (electron-builder-tauri.js): the
 * Electron build's installers, names and feeds on Windows and macOS, so
 * Electron copies update into it; on Linux its own channel, with the
 * Electron build kept, renamed "Compat", under the feeds older copies read
 * (they install whatever those name). */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('tauri-build');
const base = require(path.join(ROOT, 'package.json')).build;
const cfg = require(path.join(ROOT, 'electron-builder-tauri.js'));

t.ok(cfg.win.artifactName === base.win.artifactName && cfg.mac.artifactName === base.mac.artifactName && cfg.nsis.include === 'scripts/installer-tauri.nsh',
  'Windows and macOS: the very names the Electron build had (latest.yml and latest-mac.yml offer them to Electron copies)');
t.ok(JSON.stringify(cfg.win.target) === JSON.stringify([{ target: 'nsis', arch: ['x64', 'arm64', 'ia32'] }]), '…for every Windows the Electron build was made for');
t.ok(!cfg.electronFuses && !cfg.afterPack && cfg.npmRebuild === false, 'none of Electron\'s own steps (fuses, afterPack, rebuild)');
t.ok(cfg.linux.artifactName === '${productName}-${version}-Linux-${arch}.${ext}' && base.linux.artifactName === '${productName}-${version}-Linux-Compat-${arch}.${ext}',
  'Linux: the usual names are the Tauri build\'s; the Electron build is "...-Linux-Compat-..."');
t.ok(cfg.linux.publish.every((p) => p.channel === 'tauri') && base.publish.every((p) => !p.channel),
  '…the Tauri build on its own feeds (tauri-linux*.yml), the Electron build on the ones copies before 2.6.96 read');
t.ok(cfg.linux.executableName === 'shroudly', '…installed as /opt/Shroudly/shroudly, as before (the polkit action names the engine beside it)');
t.ok(cfg.deb.depends.includes('libwebkit2gtk-4.1-0') && cfg.deb.depends.some((d) => /appindicator3-1/.test(d)) && !cfg.deb.depends.includes('libnss3'),
  '.deb: WebKitGTK 4.1 and the tray library, not Chromium\'s');
t.ok(cfg.rpm.depends.some((d) => d.startsWith('libwebkit2gtk-4.1.so.0')) && cfg.pacman.depends.includes('webkit2gtk-4.1'), '.rpm and .pacman alike');
const firstFile = cfg.rpm.fpm.findIndex((a) => a.includes('='));
t.ok(firstFile === cfg.rpm.fpm.length - 1 && cfg.rpm.fpm[firstFile].startsWith('scripts/linux/me.codeshare.shroudly.policy='),
  '.rpm: fpm\'s options before its one file, the polkit action (fpm reads no option after a file)');
t.ok(cfg.deb.fpm.some((a) => a.startsWith('scripts/linux/me.codeshare.shroudly.policy=')) && cfg.pacman.fpm.some((a) => a.startsWith('scripts/linux/me.codeshare.shroudly.policy=')),
  '…and the .deb and .pacman carry it too: Advanced mode asks for a password as before');

const pub = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-release.js'), 'utf8');
t.ok(['tauri-linux.yml', 'tauri-linux-arm64.yml', 'latest-linux.yml', 'latest-linux-arm64.yml', 'latest-linux-arm.yml'].every((f) => pub.includes(`['${f}'`)),
  'the release has both builds\' Linux feeds');
t.ok(['Linux-x86_64.AppImage', 'Linux-arm64.deb', 'Linux-Compat-x86_64.AppImage', 'Linux-Compat-amd64.deb', 'Linux-Compat-armv7l.AppImage'].every((f) => pub.includes(`-${f}\``)),
  '…and both builds\' files');
t.ok(/addPacmanToLinuxFeed\('tauri-linux\.yml'/.test(pub) && /addPacmanToLinuxFeed\('latest-linux\.yml', `Shroudly-\$\{version\}-Linux-Compat-x64\.pacman`/.test(pub),
  '…the .pacman added to each feed (electron-builder leaves it out)');

// What main.js does before any window (a job, then it ends) must reach it
// past the one-copy lock: a second start hands its arguments to the first,
// which only shows its window (issues #116, #118, #119: Roblox's Play button
// brought Shroudly up and Roblox never started).
{
  const shell = fs.readFileSync(path.join(ROOT, 'tauri', 'src', 'main.rs'), 'utf8');
  const m = /const HEADLESS: &\[&str\] = &\[([^\]]*)\]/.exec(shell);
  const headless = m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const top = main.slice(0, main.indexOf("require('electron')"));
  t.ok(/--open-link=/.test(top) && headless.includes('--open-link'),
    'the shell runs "--open-link=<class> -- <link>" with no window (main.js starts the program and ends), never through the one-copy lock');
  t.ok(['--restore-proxy', '--help-others', '--watchdog', '--uninstall-cleanup'].every((a) => headless.includes(a)), '…as it does the other jobs');
}

const stage = fs.readFileSync(path.join(ROOT, 'scripts', 'tauri-stage.js'), 'utf8');
t.ok(/'shroudly-node\.exe' : 'shroudly-node'/.test(stage) && /updaterCacheDirName: shroudly-updater/.test(stage),
  'the staged folder: Node.js under its own name; app-update.yml for the Windows installer (electron-updater\'s cache folder)');

// The per-architecture feeds put together (scripts/merge-feeds.js), as the
// Electron build's single feed was: every file, the x64 one on top.
{
  const os = require('os');
  const crypto = require('crypto');
  const F = require(path.join(ROOT, 'scripts', 'merge-feeds.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feeds-'));
  const file = (name, body) => { fs.writeFileSync(path.join(dir, name), body); return crypto.createHash('sha512').update(body).digest('base64'); };
  const feed = (name, sha, date, size) => `version: 2.6.96\r\nfiles:\r\n  - url: ${name}\r\n    sha512: ${sha}\r\n${size ? `    size: ${size}\r\n` : ''}path: ${name}\r\nsha512: ${sha}\r\nreleaseDate: '${date}'\r\n`;
  const a = file('Shroudly-2.6.96-Windows-arm64-Setup.exe', 'arm');
  const x = file('Shroudly-2.6.96-Windows-x64-Setup.exe', 'x64!');
  const i = file('Shroudly-2.6.96-Windows-ia32-Setup.exe', 'ia32');
  const merged = F.mergeFeeds([
    F.parseFeed(feed('Shroudly-2.6.96-Windows-arm64-Setup.exe', a, '2026-12-07T10:00:02.000Z', 3)),
    F.parseFeed(feed('Shroudly-2.6.96-Windows-x64-Setup.exe', x, '2026-12-07T10:00:01.000Z', 4)),
    F.parseFeed(feed('Shroudly-2.6.96-Windows-ia32-Setup.exe', i, '2026-12-07T10:00:03.000Z', 4)),
  ], { primary: 'x64' });
  const text = F.writeFeed(merged);
  const back = F.parseFeed(text);
  t.ok(back.files.length === 3 && back.top.path === 'Shroudly-2.6.96-Windows-x64-Setup.exe' && back.top.sha512 === x && back.top.releaseDate === "'2026-12-07T10:00:03.000Z'"
    && back.files[0].size === '3' && !/\r/.test(text), 'feeds merged: all three installers, the x64 one on top, the newest date');
  let ok = true; try { F.checkFiles(merged, dir); } catch { ok = false; }
  t.ok(ok, '…every file checked against its sha512 and size');
  fs.writeFileSync(path.join(dir, 'Shroudly-2.6.96-Windows-ia32-Setup.exe'), 'changed');
  let why = ''; try { F.checkFiles(merged, dir); } catch (e) { why = e.message; }
  t.ok(/ia32-Setup\.exe: sha512/.test(why), '…and a file that does not match its feed stops it');
  let ver = ''; try { F.mergeFeeds([F.parseFeed(feed('a-x64.zip', x, 'd')), F.parseFeed(feed('b-arm64.zip', a, 'd').replace('2.6.96', '2.6.95'))]); } catch (e) { ver = e.message; }
  t.ok(/different versions/.test(ver), '…as do feeds of two versions');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`tauri-build: ${t.count} passed`);
