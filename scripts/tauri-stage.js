#!/usr/bin/env node
'use strict';

/* The Tauri build's resources, put together in tauri/stage/ for the bundler
 * (tauri.conf.json bundle.resources), in the layout the app already knows
 * from the Electron build, so its files are found where they always were:
 *
 *   node/node[.exe]                 the Node.js runtime the app runs on
 *   app.asar.unpacked/              the app: electron/ (with the engine of
 *     electron/ out/ locales/         this platform only), out/ (the window,
 *     node_modules/ package.json      which the shell also serves), the
 *                                     production dependencies
 *   icon.ico icon.png tray-*  logos/  as electron-builder's extraResources
 *
 *   node scripts/tauri-stage.js [--platform darwin|win32|linux] [--arch x64|arm64]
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
const STAGE = path.join(ROOT, 'tauri', 'stage');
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
if (!['x64', 'arm64'].includes(ARCH)) throw new Error(`no Tauri build for ${ARCH}`);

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
  const base = `node-v${NODE_VERSION}-${plat}-${ARCH}`;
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
  fs.rmSync(STAGE, { recursive: true, force: true });
  const app = path.join(STAGE, 'app.asar.unpacked');
  fs.mkdirSync(app, { recursive: true });

  copy(path.join(ROOT, 'out'), path.join(app, 'out'));
  copy(path.join(ROOT, 'electron'), path.join(app, 'electron'), {
    filter: (rel) => !rel.startsWith('electron/tools/tor') && (!rel.startsWith('electron/tools/core/') || rel === `electron/tools/core/${PLATFORM}-${ARCH}` || rel.startsWith(`electron/tools/core/${PLATFORM}-${ARCH}/`)),
  });
  copy(path.join(ROOT, 'locales'), path.join(app, 'locales'), { filter: (rel) => rel === 'locales' || rel.endsWith('.json') });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  for (const m of productionModules()) copy(path.join(ROOT, m), path.join(app, m));

  // electron-builder's extraResources.
  for (const f of ['icon.ico', 'icon.png']) fs.copyFileSync(path.join(ROOT, 'public', f), path.join(STAGE, f));
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) if (/^tray-(on|off)/.test(f)) fs.copyFileSync(path.join(ROOT, 'public', f), path.join(STAGE, f));
  copy(path.join(ROOT, 'logos'), path.join(STAGE, 'logos'));

  const node = await nodeBinary();
  fs.mkdirSync(path.join(STAGE, 'node'), { recursive: true });
  const nodeOut = path.join(STAGE, 'node', PLATFORM === 'win32' ? 'node.exe' : 'node');
  fs.copyFileSync(node, nodeOut);
  fs.chmodSync(nodeOut, 0o755);
  // Node's licence travels with it.
  const lic = path.join(path.dirname(node), PLATFORM === 'win32' ? 'LICENSE' : path.join('..', 'LICENSE'));
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(STAGE, 'node', 'LICENSE'));

  let bytes = 0;
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); const s = fs.statSync(f); if (s.isDirectory()) walk(f); else bytes += s.size; } };
  walk(STAGE);
  console.log(`tauri/stage: ${PLATFORM}-${ARCH}, ${(bytes / 1048576).toFixed(1)} MB`);
})().catch((e) => { console.error(`tauri-stage: ${e.message}`); process.exit(1); });
