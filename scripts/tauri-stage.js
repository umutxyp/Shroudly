#!/usr/bin/env node
'use strict';

/* The Tauri build's resources, put together in tauri/stage/ for the bundler
 * (tauri.conf.json bundle.resources), in the layout the app already knows
 * from the Electron build, so its files are found where they always were:
 *
 *   node/shroudly-node[.exe]        the Node.js runtime the app runs on
 *   app.asar.unpacked/              the app: electron/ (with the engine of
 *     electron/ out/ locales/         this platform only), out/ (the window,
 *     node_modules/ package.json      which the shell also serves), the
 *                                     production dependencies
 *   icon.ico icon.png tray-*  logos/  as electron-builder's extraResources
 *
 *   node scripts/tauri-stage.js [--platform darwin|win32|linux] [--arch x64|arm64|ia32]
 *
 * --app DIR --shell FILE: the folder electron-builder packs instead
 * (`electron-builder --prepackaged DIR`, electron-builder-tauri.js), in its
 * own layout, so the Tauri build goes out in the same installers, packages
 * and update feeds as the Electron builds did: the shell as Shroudly.exe
 * (Windows) or lib/shroudly with the launcher scripts/linux-launcher.js
 * writes as shroudly (Linux), the resources above in DIR/resources.
 *
 * Node.js is downloaded from nodejs.org once per version and platform (kept
 * in ~/.cache/shroudly-node, or SHROUDLY_NODE_CACHE) and checked against the
 * release's SHASUMS256.txt; SHROUDLY_NODE_BIN uses a binary already there
 * instead (a test on this machine). */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

// The runtime the app is tested on (test.yml uses the same major). Not 24
// yet: nodejs.org's Node 24 needs macOS 13.5, where the Electron build (and
// this one, tauri.conf.json) runs from macOS 12; 22 runs from macOS 11. Its
// support ends in April 2027: by then the move to 24 has to drop macOS 12.
const NODE_VERSION = '22.23.5';

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const PLATFORM = arg('--platform', process.platform);
const ARCH = arg('--arch', process.arch);
if (!['darwin', 'win32', 'linux'].includes(PLATFORM)) throw new Error(`no Tauri build for ${PLATFORM}`);
if (!['x64', 'arm64'].concat(PLATFORM === 'win32' ? ['ia32'] : []).includes(ARCH)) throw new Error(`no Tauri build for ${PLATFORM}-${ARCH}`);
const APP_OUT = arg('--app', null);
const SHELL = arg('--shell', null);
if (APP_OUT && (!SHELL || PLATFORM === 'darwin')) throw new Error('--app needs --shell, and is for Windows and Linux (macOS: the bundler makes the .app)');
const STAGE = APP_OUT ? path.resolve(APP_OUT, 'resources') : path.join(ROOT, 'tauri', 'stage');
const NODE_NAME = PLATFORM === 'win32' ? 'shroudly-node.exe' : 'shroudly-node';

const SKIP = [/\.map$/, /\.pdb$/, /\.test\./, /(^|\/)README[^/]*$/i, /(^|\/)CHANGELOG[^/]*$/i];
function copy(from, to, { filter = () => true } = {}) {
  const st = fs.statSync(from);
  if (st.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      const f = path.join(from, name);
      const rel = path.relative(ROOT, f).split(path.sep).join('/');
      if (SKIP.some((r) => r.test(rel)) || !filter(rel)) continue;
      copy(f, path.join(to, name), { filter });
    }
  } else {
    fs.copyFileSync(from, to);
    fs.chmodSync(to, st.mode & 0o777);
  }
}

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'shroudly-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); resolve(get(new URL(res.headers.location, url).href)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`${url}: HTTP ${res.statusCode}`)); return; }
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve(Buffer.concat(parts)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

/* nodejs.org's archive for this platform, checked, unpacked; the binary's path. */
async function nodeBinary() {
  if (process.env.SHROUDLY_NODE_BIN) return process.env.SHROUDLY_NODE_BIN;
  const plat = PLATFORM === 'win32' ? 'win' : PLATFORM;
  const ext = PLATFORM === 'win32' ? 'zip' : 'tar.gz';
  const base = `node-v${NODE_VERSION}-${plat}-${ARCH === 'ia32' ? 'x86' : ARCH}`;
  const cache = path.join(process.env.SHROUDLY_NODE_CACHE || path.join(os.homedir(), '.cache', 'shroudly-node'), base);
  const bin = path.join(cache, base, PLATFORM === 'win32' ? 'node.exe' : path.join('bin', 'node'));
  if (fs.existsSync(bin)) return bin;
  const dist = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const sums = (await get(`${dist}/SHASUMS256.txt`)).toString('utf8');
  const file = `${base}.${ext}`;
  const want = (sums.split('\n').find((l) => l.trim().endsWith(`  ${file}`)) || '').split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error(`${file} is not in Node.js ${NODE_VERSION}'s SHASUMS256.txt`);
  console.log(`downloading ${file}`);
  const data = await get(`${dist}/${file}`);
  const have = crypto.createHash('sha256').update(data).digest('hex');
  if (have !== want) throw new Error(`${file}: SHA-256 ${have}, expected ${want}`);
  fs.mkdirSync(cache, { recursive: true });
  const archive = path.join(cache, file);
  fs.writeFileSync(archive, data);
  // tar unpacks both (bsdtar on Windows and macOS reads .zip too). On
  // Windows the system's own: Git's GNU tar, first on a CI runner's PATH,
  // takes "C:" for a remote host and reads no .zip.
  const winTar = process.platform === 'win32' && path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(winTar && fs.existsSync(winTar) ? winTar : 'tar', ['-xf', archive, '-C', cache], { stdio: 'inherit' });
  fs.rmSync(archive, { force: true });
  if (!fs.existsSync(bin)) throw new Error(`no ${bin} in ${file}`);
  return bin;
}

/* Every production dependency, as npm resolved them. */
function productionModules() {
  const out = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
  return out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && path.resolve(l) !== path.resolve(ROOT))
    .map((l) => path.relative(ROOT, l)).filter((l) => l.startsWith('node_modules'));
}

(async () => {
  if (!fs.existsSync(path.join(ROOT, 'out', 'index.html'))) throw new Error('out/ is not built: npm run build first');
  const core = path.join(ROOT, 'electron', 'tools', 'core', `${PLATFORM}-${ARCH}`);
  if (!fs.existsSync(core)) throw new Error(`no engine for ${PLATFORM}-${ARCH} in electron/tools/core (npm run build:core)`);
  const snow = path.join(ROOT, 'electron', 'tools', 'snowflake', `${PLATFORM}-${ARCH}`);
  if (!fs.existsSync(snow)) {
    if (process.env.CI) throw new Error(`no Snowflake proxy for ${PLATFORM}-${ARCH} (node scripts/build-snowflake.js --target ${PLATFORM}-${ARCH})`);
    console.warn(`tauri-stage: no Snowflake proxy for ${PLATFORM}-${ARCH}: "Help people in censored countries" will not start in this build`);
  }
  if (APP_OUT) fs.rmSync(path.resolve(APP_OUT), { recursive: true, force: true });
  fs.rmSync(STAGE, { recursive: true, force: true });
  const app = path.join(STAGE, 'app.asar.unpacked');
  fs.mkdirSync(app, { recursive: true });

  copy(path.join(ROOT, 'out'), path.join(app, 'out'));
  copy(path.join(ROOT, 'electron'), path.join(app, 'electron'), {
    // The engines and the Snowflake proxy of this platform only.
    filter: (rel) => !rel.startsWith('electron/tools/tor') && ['core', 'snowflake'].every((k) => !rel.startsWith(`electron/tools/${k}/`) || rel === `electron/tools/${k}/${PLATFORM}-${ARCH}` || rel.startsWith(`electron/tools/${k}/${PLATFORM}-${ARCH}/`)),
  });
  copy(path.join(ROOT, 'locales'), path.join(app, 'locales'), { filter: (rel) => rel === 'locales' || rel.endsWith('.json') });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  for (const m of productionModules()) copy(path.join(ROOT, m), path.join(app, m));

  // electron-builder's extraResources.
  for (const f of ['icon.ico', 'icon.png']) fs.copyFileSync(path.join(ROOT, 'public', f), path.join(STAGE, f));
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) if (/^tray-(on|off)/.test(f)) fs.copyFileSync(path.join(ROOT, 'public', f), path.join(STAGE, f));
  copy(path.join(ROOT, 'logos'), path.join(STAGE, 'logos'));

  // macOS: what its own "find devices on your local network" question says,
  // in the system's language (tauri/Info.plist has the English).
  if (PLATFORM === 'darwin') {
    const LPROJ = { zh: 'zh-Hans', pt: 'pt-BR' };
    for (const f of fs.readdirSync(path.join(ROOT, 'locales')).filter((n) => n.endsWith('.json'))) {
      const code = f.slice(0, -5);
      const dir = path.join(STAGE, `${LPROJ[code] || code}.lproj`);
      fs.mkdirSync(dir, { recursive: true });
      const says = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', f), 'utf8')).macLocalNetworkUsage;
      fs.writeFileSync(path.join(dir, 'InfoPlist.strings'), `"NSLocalNetworkUsageDescription" = ${JSON.stringify(says)};\n`);
    }
  }

  const node = await nodeBinary();
  fs.mkdirSync(path.join(STAGE, 'node'), { recursive: true });
  const nodeOut = path.join(STAGE, 'node', NODE_NAME);
  fs.copyFileSync(node, nodeOut);
  fs.chmodSync(nodeOut, 0o755);
  // Node's licence travels with it.
  const lic = path.join(path.dirname(node), PLATFORM === 'win32' ? 'LICENSE' : path.join('..', 'LICENSE'));
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(STAGE, 'node', 'LICENSE'));

  if (APP_OUT) {
    const out = path.resolve(APP_OUT);
    // Linux: the shell as lib/shroudly (its name, and so its window class
    // and process name, unchanged), started by the launcher in front of it
    // (scripts/linux-launcher.js), which says which system library is
    // missing (WebKitGTK 4.1 most often) and installs it.
    const exe = path.join(out, PLATFORM === 'win32' ? 'Shroudly.exe' : PLATFORM === 'linux' ? path.join('lib', 'shroudly') : 'shroudly');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.copyFileSync(SHELL, exe);
    fs.chmodSync(exe, 0o755);
    if (PLATFORM === 'linux') {
      const cfg = require('../electron-builder-tauri.js');
      require('./linux-launcher').write(out, {
        real: 'lib/shroudly',
        deps: { deb: cfg.deb.depends, rpm: cfg.rpm.depends, pacman: cfg.pacman.depends },
        older: 'Linux-Compat',
      });
    }
    // electron-builder writes this beside the app for the Linux packages
    // and the AppImage, but for the Windows installer only while packing,
    // which a prepackaged folder skips. electron-updater reads its cache
    // folder's name from it (the feed itself comes from updater.js's
    // setFeedURL): without it no download starts.
    if (PLATFORM === 'win32') {
      fs.writeFileSync(path.join(STAGE, 'app-update.yml'), 'owner: umutxyp\nrepo: Shroudly\nprovider: github\nreleaseType: release\nupdaterCacheDirName: shroudly-updater\n');
    }
  }

  let bytes = 0;
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); const s = fs.statSync(f); if (s.isDirectory()) walk(f); else bytes += s.size; } };
  walk(APP_OUT ? path.resolve(APP_OUT) : STAGE);
  console.log(`${path.relative(ROOT, APP_OUT ? path.resolve(APP_OUT) : STAGE)}: ${PLATFORM}-${ARCH}, ${(bytes / 1048576).toFixed(1)} MB`);
})().catch((e) => { console.error(`tauri-stage: ${e.message}`); process.exit(1); });
