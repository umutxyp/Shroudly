'use strict';

/*
 * The Windows 7, 8 and 8.1 build, and the one for old Linux
 * (electron-builder --win|--linux -c electron-builder-legacy.js).
 *
 * Electron 23 and later run on Windows 10 and later only. This build is the
 * same app on Electron 22, the last that runs on Windows 7, 8 and 8.1: the
 * same window, engine and settings. One installer carries both 64-bit and
 * 32-bit Windows and puts on the one that fits. It updates from its own
 * channel (legacy.yml), so it is never offered the Windows 10 build, which
 * would not start there. What does not run on these systems is left out by
 * the app itself: the last way out (Tor 16 needs Windows 10, main.js
 * torOldWindows) and Advanced mode on 32-bit Windows (WinDivert's 64-bit
 * driver only). Windows' Universal C runtime, which the engine uses and
 * Windows 7 and 8 may lack, comes beside it (scripts/fetch-ucrt.js).
 *
 * Old Linux: Electron 23 and later need a newer glibc than Ubuntu 18.04,
 * Debian 9 and 10, CentOS/RHEL 7 and their like have (the Linux build says
 * glibc 2.28 and later). Electron 22 asks for 2.17, as the engine, the
 * Advanced mode engine and Tor do (scripts/ci-check-glibc.sh), so the same
 * app runs there too: 64-bit Intel/AMD, as an AppImage, a .deb and an .rpm,
 * named "...-OldLinux-..." and updating from legacy-linux.yml.
 */

const base = require('./package.json').build;

module.exports = {
  ...base,
  electronVersion: '22.3.27',
  // Beside the Windows 10 build's dist/, not over it (release.yml copies the
  // installer and legacy.yml across).
  directories: { ...base.directories, output: 'dist-legacy' },
  // electron-builder 26 sets fuses Electron 22 also has (package.json).
  electronFuses: base.electronFuses,
  win: {
    ...base.win,
    // The one installer for both is "...-Windows7-8-Setup.exe" (electron-builder
    // drops "-${arch}" there); the per-architecture ones are not published.
    artifactName: '${productName}-${version}-Windows7-8-${arch}-Setup.${ext}',
    target: [{ target: 'nsis', arch: ['x64', 'ia32'] }],
    files: ['electron/tools/core/win32-${arch}/**'],
  },
  nsis: { ...base.nsis, include: 'scripts/installer-legacy.nsh' },
  linux: {
    ...base.linux,
    artifactName: '${productName}-${version}-OldLinux-${arch}.${ext}',
    target: [
      { target: 'AppImage', arch: ['x64'] },
      { target: 'deb', arch: ['x64'] },
      { target: 'rpm', arch: ['x64'] },
    ],
  },
  // Debian 9's own libgbm1 (Mesa 13) lacks what Electron 22 asks of it
  // (gbm_bo_get_modifier, Mesa 17): said by the package, instead of an app
  // that cannot start; stretch-backports has Mesa 18 (README).
  deb: { ...base.deb, depends: base.deb.depends.map((d) => (d === 'libgbm1' ? 'libgbm1 (>= 17)' : d)) },
  // rpm 6, which builds today's packages, writes its own format by default,
  // which CentOS/RHEL 7's rpm 4.11 cannot read (rpmlib(LargeFiles)): the
  // classic format there. Before the others: fpm takes no option after the
  // first file it is given, and base.rpm.fpm ends with one (the polkit policy).
  rpm: { ...base.rpm, fpm: ['--rpm-rpmbuild-define', '_rpmformat 4', ...base.rpm.fpm] },
  publish: base.publish.map((p) => ({ ...p, channel: 'legacy' })),
};
