#!/usr/bin/env node
/*
 * Publish dist/ to a GitHub release with readable asset labels.
 *
 *   GITHUB_TOKEN=... node scripts/publish-release.js [notes.md]
 *
 * Creates release v<version> (from package.json) on the current commit as a
 * draft, uploads only what users and the auto-updater need (the per-arch
 * installers and the latest*.yml update feeds), and only then publishes it
 * as the latest release. Published first, it was "latest" for the minutes
 * the uploads took, or for good when the job died halfway: every updater
 * and the mirror then found a release without its feeds or files. The universal Windows installer that
 * electron-builder also produces is left out (and dropped from latest.yml):
 * the updater picks the x64 / arm64 installer, and two Windows choices are
 * enough for people downloading by hand.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const OWNER = 'umutxyp';
const REPO = 'Shroudly';
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const { version } = require('../package.json');
const token = process.env.GITHUB_TOKEN;
if (!token) { console.error('Set GITHUB_TOKEN'); process.exit(1); }

const FEED = '(for automatic updates, no need to download)';
const ASSETS = [
  [`Shroudly-${version}-Windows-x64-Setup.exe`, 'Windows · Intel/AMD 64-bit (most PCs) · Installer'],
  [`Shroudly-${version}-Windows-arm64-Setup.exe`, 'Windows · ARM (Snapdragon / Copilot+ PCs) · Installer'],
  [`Shroudly-${version}-Windows-ia32-Setup.exe`, 'Windows 10/11 · 32-bit PCs · Installer'],
  // Electron 22, the last that runs there (electron-builder-legacy.js): one
  // installer for 32- and 64-bit, updating from its own feed (legacy.yml).
  [`Shroudly-${version}-Windows7-8-Setup.exe`, 'Windows 7, 8 and 8.1 · 32- and 64-bit · Installer'],
  [`Shroudly-${version}-macOS-arm64.dmg`, 'macOS · Apple Silicon (M1/M2/M3/M4) · Disk image (recommended)'],
  [`Shroudly-${version}-macOS-x64.dmg`, 'macOS · Intel Macs · Disk image (recommended)'],
  [`Shroudly-${version}-macOS-arm64.zip`, 'macOS · Apple Silicon (M1/M2/M3/M4) · Zip'],
  [`Shroudly-${version}-macOS-x64.zip`, 'macOS · Intel Macs · Zip'],
  // Linux, the Tauri build (glibc 2.35 and WebKitGTK 4.1: Ubuntu 22.04,
  // Debian 12, Fedora 36 and later), updating from tauri-linux*.yml.
  [`Shroudly-${version}-Linux-x86_64.AppImage`, 'Linux · Intel/AMD 64-bit · AppImage (Ubuntu 22.04, Debian 12, Fedora 36 and later)'],
  [`Shroudly-${version}-Linux-amd64.deb`, 'Linux · Intel/AMD 64-bit · Debian / Ubuntu package (.deb; Ubuntu 22.04, Debian 12 and later)'],
  [`Shroudly-${version}-Linux-x86_64.rpm`, 'Linux · Intel/AMD 64-bit · Fedora / openSUSE package (.rpm; Fedora 36 and later)'],
  [`Shroudly-${version}-Linux-x64.pacman`, 'Linux · Intel/AMD 64-bit · Arch / Manjaro package (.pacman)'],
  [`Shroudly-${version}-Linux-arm64.AppImage`, 'Linux · ARM 64-bit (e.g. Raspberry Pi 4/5) · AppImage'],
  [`Shroudly-${version}-Linux-arm64.deb`, 'Linux · ARM 64-bit (e.g. Raspberry Pi OS 64-bit) · Debian package (.deb)'],
  // Linux, the Electron build, for the systems the Tauri one does not run
  // on (glibc 2.28 to 2.34: Ubuntu 20.04, Debian 11, RHEL 8 and 9; no
  // WebKitGTK 4.1 for an AppImage; 32-bit ARM), updating from
  // latest-linux*.yml, the feeds every copy before 2.6.96 reads.
  [`Shroudly-${version}-Linux-Compat-x86_64.AppImage`, 'Linux, older systems (Ubuntu 20.04, Debian 11, RHEL 8/9) · Intel/AMD 64-bit · AppImage'],
  [`Shroudly-${version}-Linux-Compat-amd64.deb`, 'Linux, older systems (Ubuntu 20.04, Debian 11) · Intel/AMD 64-bit · Debian / Ubuntu package (.deb)'],
  [`Shroudly-${version}-Linux-Compat-x86_64.rpm`, 'Linux, older systems (RHEL/Rocky/Alma 8 and 9) · Intel/AMD 64-bit · package (.rpm)'],
  [`Shroudly-${version}-Linux-Compat-x64.pacman`, 'Linux, without WebKitGTK 4.1 · Intel/AMD 64-bit · Arch / Manjaro package (.pacman)'],
  [`Shroudly-${version}-Linux-Compat-arm64.AppImage`, 'Linux, older systems · ARM 64-bit · AppImage'],
  [`Shroudly-${version}-Linux-Compat-armv7l.AppImage`, 'Linux · ARM 32-bit (Raspberry Pi OS 32-bit, armhf) · AppImage'],
  [`Shroudly-${version}-Linux-Compat-armv7l.deb`, 'Linux · ARM 32-bit (Raspberry Pi OS 32-bit, armhf) · Debian package (.deb)'],
  // Old Linux, glibc 2.17 and later (CentOS 7, Debian 9, Ubuntu 16.04), where
  // the build above does not start: Electron 22 (electron-builder-legacy.js),
  // updating from its own feed (legacy-linux.yml).
  [`Shroudly-${version}-OldLinux-x86_64.AppImage`, 'Old Linux (CentOS/RHEL 7, Debian 9, Ubuntu 16.04) · Intel/AMD 64-bit · AppImage'],
  [`Shroudly-${version}-OldLinux-amd64.deb`, 'Old Linux (Debian 9, Ubuntu 16.04) · Intel/AMD 64-bit · Debian / Ubuntu package (.deb)'],
  [`Shroudly-${version}-OldLinux-x86_64.rpm`, 'Old Linux (CentOS/RHEL 7) · Intel/AMD 64-bit · package (.rpm)'],
  // Optional only where the Android app is not built (no signing key, a
  // fork): with the key it must be there, or phones that update from GitHub
  // are never offered this version (ANDROID_SIGNED, release.yml).
  [`Shroudly-${version}-Android.apk`, 'Android 8+ · Phones and tablets · APK', { optional: process.env.ANDROID_SIGNED !== 'true' }],
  // The same app for 64-bit ARM phones only (most), and without Tor (issue #75).
  [`Shroudly-${version}-Android-arm64.apk`, 'Android 8+ · 64-bit ARM phones only (most; not 32-bit ones, which take the APK above) · smaller APK', { optional: process.env.ANDROID_SIGNED !== 'true' }],
  [`Shroudly-${version}-Android-lite.apk`, 'Android 8+ · Lite: without Tor (the last way out) · smallest APK', { optional: process.env.ANDROID_SIGNED !== 'true' }],
  // Until the App Store has it: for TrollStore, or signed again with one's
  // own Apple developer account (apple/scripts/make-ipa.sh).
  [`Shroudly-${version}-iOS.ipa`, 'iPhone and iPad · iOS 16+ · for TrollStore or your own developer account (App Store soon)'],
  // Routers (2.7.3): the engine for each router processor and the script
  // that sets it up, under names without the version, so the one-line
  // install always takes the latest (scripts/build-router.js).
  ['shroudly-router-install.sh', 'Router · the setup script (OpenWrt, Keenetic, ASUS Merlin, Raspberry Pi / Linux gateway)'],
  ['shroudly-router.sha256', 'Router · checksums of the engines'],
  ['shroudly-router-mipsel.gz', 'Router · MIPS little-endian (MediaTek MT7621/MT7628: Xiaomi, Keenetic, many TP-Link)'],
  ['shroudly-router-mips.gz', 'Router · MIPS big-endian (Qualcomm Atheros: many TP-Link, older GL.iNet)'],
  ['shroudly-router-aarch64.gz', 'Router · ARM 64-bit (GL.iNet, newer routers, Raspberry Pi 3/4/5)'],
  ['shroudly-router-armv7.gz', 'Router · ARM 32-bit (most ARM routers, Raspberry Pi 2/3 in 32-bit)'],
  ['shroudly-router-armv6.gz', 'Router · older ARM (Raspberry Pi 1 and Zero)'],
  ['shroudly-router-x86_64.gz', 'Router · Intel/AMD 64-bit (x86 OpenWrt, mini PCs)'],
  ['shroudly-router-i386.gz', 'Router · Intel/AMD 32-bit'],
  ['latest.yml', `Update data · Windows ${FEED}`],
  ['latest-mac.yml', `Update data · macOS ${FEED}`],
  ['latest-linux.yml', `Update data · Linux x64, older systems ${FEED}`],
  ['latest-linux-arm64.yml', `Update data · Linux ARM, older systems ${FEED}`],
  ['tauri-linux.yml', `Update data · Linux x64 ${FEED}`],
  ['tauri-linux-arm64.yml', `Update data · Linux ARM ${FEED}`],
  ['latest-linux-arm.yml', `Update data · Linux ARM 32-bit ${FEED}`],
  ['legacy.yml', `Update data · Windows 7 and 8 ${FEED}`],
  ['legacy-linux.yml', `Update data · Old Linux ${FEED}`],
];

/* electron-builder lists the AppImage, .deb and .rpm in the Linux feed but
 * not the .pacman, and electron-updater's pacman updater finds its file by
 * looking for that extension in the feed — so without this an Arch install
 * would never update. Add the entry with the same fields the others carry,
 * to the Tauri build's feed and the Electron build's alike. */
function addPacmanToLinuxFeed(feed, pkg) {
  const crypto = require('crypto');
  const yml = path.join(dist, feed);
  const file = path.join(dist, pkg);
  if (!fs.existsSync(yml) || !fs.existsSync(file)) return;
  let text = fs.readFileSync(yml, 'utf8');
  if (text.includes(pkg)) return;
  const data = fs.readFileSync(file);
  const sha512 = crypto.createHash('sha512').update(data).digest('base64');
  const entry = `  - url: ${pkg}\n    sha512: ${sha512}\n    size: ${data.length}\n`;
  // Append to the end of the files: list, just before the top-level path:.
  text = text.replace(/\npath: /, `\n${entry}path: `);
  fs.writeFileSync(yml, text);
  console.log(`  feed      added ${pkg} to ${feed}`);
}

/* Drop the universal installer from latest.yml and point the legacy
 * top-level path at the x64 installer. Works line by line, so extra fields,
 * their order and Windows line endings make no difference. */
function cleanWindowsFeed() {
  const file = path.join(dist, 'latest.yml');
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let skip = false;
  for (const line of lines) {
    if (/^\s*- url: /.test(line)) skip = /-Windows-Setup\.exe\s*$/.test(line);
    else if (!/^\s{4,}\S/.test(line)) skip = false;
    if (!skip) out.push(line);
  }
  let s = out.join('\n');
  const x64 = s.match(/- url: (\S+-Windows-x64-Setup\.exe)\n\s+sha512: (\S+)/);
  if (!x64) throw new Error('latest.yml has no x64 installer');
  s = s.replace(/^path: .*$/m, `path: ${x64[1]}`).replace(/^sha512: .*$/m, `sha512: ${x64[2]}`);
  if (/-Windows-Setup\.exe/.test(s)) throw new Error('latest.yml still lists the universal installer, which is not published');
  fs.writeFileSync(file, s);
}

/* The Windows 7 and 8 feed (legacy.yml) offers the one installer for both
 * 32- and 64-bit only: the per-architecture ones electron-builder also makes
 * are not published. */
function cleanLegacyFeed() {
  const file = path.join(dist, 'legacy.yml');
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let skip = false;
  for (const line of lines) {
    if (/^\s*- url: /.test(line)) skip = !/-Windows7-8-Setup\.exe\s*$/.test(line);
    else if (!/^\s{4,}\S/.test(line)) skip = false;
    if (!skip) out.push(line);
  }
  let s = out.join('\n');
  const one = s.match(/- url: (\S+-Windows7-8-Setup\.exe)\n\s+sha512: (\S+)/);
  if (!one) throw new Error('legacy.yml has no Windows 7 and 8 installer');
  s = s.replace(/^path: .*$/m, `path: ${one[1]}`).replace(/^sha512: .*$/m, `sha512: ${one[2]}`);
  if (/-Windows7-8-(x64|ia32)-Setup\.exe/.test(s)) throw new Error('legacy.yml still lists a per-architecture installer, which is not published');
  fs.writeFileSync(file, s);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A request to GitHub. The connection breaking on the way ("fetch failed",
 * which ended v2.7.20's release after 18 of its files) or GitHub failing for
 * a moment (5xx) is waited out and tried again; any other answer is final. */
async function api(url, opts = {}, tries = 5) {
  let res;
  for (let i = 1; ; i++) {
    try {
      res = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...(opts.headers || {}) } });
      if (res.status < 500 || i >= tries) break;
      console.log(`  GitHub said ${res.status}, again in ${i * 5} s`);
    } catch (e) {
      if (i >= tries) throw e;
      console.log(`  ${e.message}, again in ${i * 5} s`);
    }
    await sleep(i * 5000);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body.message || url}`);
  return body;
}

(async () => {
  const absent = ASSETS.filter(([, , o]) => !(o && o.optional)).map(([n]) => n).filter((n) => !fs.existsSync(path.join(dist, n)));
  if (absent.length) {
    // Print what is actually there: every time this has fired it was a name
    // that did not match, and guessing from the missing one alone is slow.
    const have = fs.existsSync(dist) ? fs.readdirSync(dist).filter((f) => !f.startsWith('.')).sort() : [];
    throw new Error(`missing from dist:\n  ${absent.join('\n  ')}\n\ndist contains:\n  ${have.join('\n  ')}`);
  }
  cleanWindowsFeed();
  cleanLegacyFeed();
  addPacmanToLinuxFeed('tauri-linux.yml', `Shroudly-${version}-Linux-x64.pacman`);
  addPacmanToLinuxFeed('latest-linux.yml', `Shroudly-${version}-Linux-Compat-x64.pacman`);
  // Notes: an explicit file argument, else release-notes/v<version>.md if the
  // repo has one (that is what the CI release job uses).
  const repoNotes = path.join(root, 'release-notes', `v${version}.md`);
  const notesFile = process.argv[2] || (fs.existsSync(repoNotes) ? repoNotes : null);

  // Idempotent: if this version is already released or drafted (published
  // locally, or a re-run after a job that died), reuse it and upload only the
  // files it is missing. A draft has no tag yet, so it is found in the list.
  const find = async () => {
    const byTag = await api(`https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/v${version}`)
      .catch((e) => { if (/^404 /.test(e.message)) return null; throw e; });
    if (byTag) return byTag;
    const recent = await api(`https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=30`);
    return (Array.isArray(recent) ? recent : []).find((r) => r.tag_name === `v${version}`) || null;
  };
  let release = await find();
  if (release) {
    console.log(`release exists ${release.html_url}${release.draft ? ' (draft)' : ''}`);
  } else {
    const make = () => api(`https://api.github.com/repos/${OWNER}/${REPO}/releases`, {
      method: 'POST',
      body: JSON.stringify({
        tag_name: `v${version}`,
        target_commitish: execSync('git rev-parse HEAD', { cwd: root }).toString().trim(),
        name: `Shroudly v${version}`,
        body: notesFile ? fs.readFileSync(notesFile, 'utf8') : '',
        draft: true,
      }),
    }, 1);
    // Looked for before it is asked for again: the answer may be all that got
    // lost, and GitHub makes a second draft for the same version if asked.
    for (let i = 1; !release; i++) {
      try { release = await make(); } catch (e) {
        if (i >= 5) throw e;
        console.log(`  ${e.message}, again in ${i * 5} s`);
        await sleep(i * 5000);
        release = await find();
      }
    }
    console.log(`release ${release.html_url}`);
  }
  /* A file that broke off on the way stays listed, not "uploaded", under its
   * name: it is taken away, and sent again. */
  const dropBroken = async () => {
    const list = await api(`https://api.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?per_page=100`);
    for (const a of list.filter((x) => x.state !== 'uploaded')) {
      await api(`https://api.github.com/repos/${OWNER}/${REPO}/releases/assets/${a.id}`, { method: 'DELETE' })
        .catch((e) => { if (!/^404 /.test(e.message)) throw e; });
      console.log(`  removed   ${a.name} (${a.state})`);
    }
    return new Set(list.filter((x) => x.state === 'uploaded').map((x) => x.name));
  };
  const have = await dropBroken();
  for (const [name, label, o] of ASSETS) {
    if (have.has(name)) { console.log(`  exists    ${name}`); continue; }
    if (o && o.optional && !fs.existsSync(path.join(dist, name))) { console.log(`  skipped   ${name} (not built)`); continue; }
    const data = fs.readFileSync(path.join(dist, name));
    const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}&label=${encodeURIComponent(label)}`;
    let a = null;
    for (let i = 1; !a; i++) {
      try {
        a = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: data }, 1);
      } catch (e) {
        if (i >= 5) throw e;
        console.log(`  ${name}: ${e.message}, again in ${i * 10} s`);
        await sleep(i * 10000);
        // It may have arrived all the same.
        if ((await dropBroken()).has(name)) a = { state: 'uploaded' };
      }
    }
    console.log(`  ${a.state}  ${name}`);
  }
  // Everything is there: now it is the release, and the latest. One already
  // published (a re-run) is left as it is: a newer one may be latest by now.
  if (release.draft) {
    release = await api(`https://api.github.com/repos/${OWNER}/${REPO}/releases/${release.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ draft: false, make_latest: 'true' }),
    });
    console.log(`published ${release.html_url}`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
