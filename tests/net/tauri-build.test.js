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

const stage = fs.readFileSync(path.join(ROOT, 'scripts', 'tauri-stage.js'), 'utf8');
t.ok(/'shroudly-node\.exe' : 'shroudly-node'/.test(stage) && /updaterCacheDirName: shroudly-updater/.test(stage),
  'the staged folder: Node.js under its own name; app-update.yml for the Windows installer (electron-updater\'s cache folder)');

console.log(`tauri-build: ${t.count} passed`);
