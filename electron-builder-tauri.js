'use strict';

/*
 * The Tauri build's installers, packages and update feeds
 * (electron-builder --prepackaged <folder> -c electron-builder-tauri.js).
 *
 * The Tauri shell (tauri/) with Node.js and the app (scripts/tauri-stage.js
 * --app) goes out in the very installers the Electron builds had: the same
 * Windows installer (scripts/installer.nsh, through installer-tauri.nsh,
 * which adds Microsoft Edge WebView2 where it is missing), the same install
 * folder, uninstaller and registry entries, the same macOS disk image and
 * update zip, the same .deb/.rpm/.pacman with the polkit action for
 * Advanced mode at the same path. An Electron copy therefore takes the
 * Tauri build as an ordinary update: the feeds it reads (latest.yml,
 * latest-mac.yml) list the Tauri files under the names it knows.
 *
 * electron-builder packs nothing here (a prepackaged folder): no Electron,
 * fuses, asar or afterPack. The folder is the shell and its resources;
 * macOS's is the .app Tauri's bundler made.
 *
 * Linux is the exception. The Tauri build needs WebKitGTK 4.1 and glibc
 * 2.35 (Ubuntu 22.04, Debian 12, Fedora 36 and later), where the Electron
 * build ran from glibc 2.28, and an Electron copy installs whatever its feed
 * names: an AppImage that cannot start, or a .deb whose missing library
 * makes `apt-get install -f` remove Shroudly (electron-updater's way of
 * installing one). So the Linux feeds those copies read (latest-linux*.yml)
 * stay the Electron build, named "...-Linux-Compat-...", and this build
 * has its own channel: tauri-linux.yml, tauri-linux-arm64.yml. A copy moves
 * to it once the system can run it (electron/updater.js, linuxChannel).
 */

const base = require('./package.json').build;

const deps = {
  // Libraries the shell is linked with (ldd; scripts/ci-linux-package-test.sh
  // checks nothing is missing once installed): the web view, GTK, and
  // libXss (user-idle asks X11's screen saver how long the user is away).
  // Not libxdo: the shell does not use tauri's linux-libxdo, and Fedora 45
  // no longer has libxdo.so.3. Then the tray's appindicator (loaded at run
  // time), and what opens links and asks for a password.
  deb: ['libwebkit2gtk-4.1-0', 'libgtk-3-0', 'libxss1', 'libayatana-appindicator3-1 | libappindicator3-1', 'xdg-utils'],
  rpm: ['libwebkit2gtk-4.1.so.0()(64bit)', 'libgtk-3.so.0()(64bit)', 'libXss.so.1()(64bit)', 'xdg-utils'],
  pacman: ['webkit2gtk-4.1', 'gtk3', 'libxss', 'libayatana-appindicator', 'xdg-utils'],
};

module.exports = {
  ...base,
  directories: { ...base.directories, output: 'dist-tauri/out' },
  // Electron's own steps, which a prepackaged folder never reaches; said so
  // all the same, so that nothing of them is ever tried on this build.
  electronFuses: undefined,
  electronLanguages: undefined,
  afterPack: undefined,
  npmRebuild: false,
  win: {
    ...base.win,
    target: [{ target: 'nsis', arch: ['x64', 'arm64', 'ia32'] }],
  },
  nsis: { ...base.nsis, include: 'scripts/installer-tauri.nsh' },
  linux: {
    ...base.linux,
    executableName: 'shroudly',
    artifactName: '${productName}-${version}-Linux-${arch}.${ext}',
    target: [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
      { target: 'rpm', arch: ['x64'] },
      { target: 'pacman', arch: ['x64'] },
    ],
    publish: base.publish.map((p) => ({ ...p, channel: 'tauri' })),
  },
  deb: { ...base.deb, depends: deps.deb, recommends: ['pkexec | policykit-1'] },
  rpm: { ...base.rpm, depends: deps.rpm, fpm: ['--rpm-tag', 'Recommends: polkit', '--rpm-tag', 'Recommends: libayatana-appindicator-gtk3', ...base.rpm.fpm.filter((a, i, all) => !(a === '--rpm-tag' || all[i - 1] === '--rpm-tag'))] },
  pacman: { ...base.pacman, depends: deps.pacman },
};
