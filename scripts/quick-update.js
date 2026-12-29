#!/usr/bin/env node
'use strict';

/* Makes a quick update (electron/quick-update.js) for the version in
 * package.json, from this checkout: the app's own code, its window and its
 * texts, for every computer Shroudly runs on.
 *
 *   node scripts/quick-update.js --n 3 --key KEY.pem [--out DIR] [--built]
 *
 * Refuses when something changed since that version's tag that a quick update
 * cannot carry (the engine, the shell, a dependency): that needs a version.
 * The window is built first (--built: out/ is fresh already). Writes
 * DIR/<version>-<n>.pack, checks it as the app does, and prints what remote.json
 * needs. To send it:
 *   1. the tests on this commit, green
 *   2. the .pack on the branch quick-update (jsDelivr takes up to 20 MB)
 *   3. the printed rule in remote.json, signed (scripts/sign-remote.js), on main
 * To take it back: "quickUpdate": { "n": 0 } in the same rule. */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const Q = require('../electron/quick-update');

const ROOT = path.join(__dirname, '..');

/* The files a package is made of: { path: Buffer }. */
function collect(root = ROOT) {
  const files = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (r === 'electron/tools' || /\.(map|test\.js)$/.test(r) || e.name === '.DS_Store') continue;
      if (e.isDirectory()) walk(r);
      else if (Q.allowed(r)) files[r] = fs.readFileSync(path.join(root, r));
      else if (!/\.(md|txt~)$/i.test(r)) throw new Error(`${r}: not a kind of file a quick update may hold`);
    }
  };
  for (const d of ['electron', 'out', 'locales']) walk(d);
  files['package.json'] = fs.readFileSync(path.join(root, 'package.json'));
  return files;
}

/* The package: { text, sha256 }. */
function make({ files, app, n, key }) {
  const names = Object.keys(files).sort();
  const manifest = JSON.stringify({ v: 1, app, n, files: Object.fromEntries(names.map((p) => [p, Q.sha256(files[p])])) });
  const sig = crypto.sign('sha256', Buffer.from(Q.PURPOSE + manifest), key).toString('base64');
  const packed = zlib.gzipSync(JSON.stringify({ manifest, sig, files: Object.fromEntries(names.map((p) => [p, files[p].toString('base64')])) }), { level: 9 });
  return { text: packed.toString('base64'), sha256: Q.sha256(packed) };
}

/* What changed since the version that needs a version of its own. */
function needsVersion(changed, before, now) {
  const why = changed.filter((f) => /^(core|tauri)\//.test(f) || /^electron\/(host|quick-update|remote-config|data-dir|shim\/user-data)\.js$/.test(f) || f === 'electron/snowflake/go.mod');
  if (JSON.stringify(before.dependencies) !== JSON.stringify(now.dependencies)) why.push('package.json (dependencies)');
  return why;
}

function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const n = Number(arg('--n')); const keyFile = arg('--key');
  if (!Number.isInteger(n) || n < 1 || !keyFile) throw new Error('usage: quick-update.js --n NUMBER --key KEY.pem [--out DIR] [--built]');
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  const now = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const tag = `v${now.version}`;
  if (git('status', '--porcelain').trim()) throw new Error('this checkout has changes that are not committed');
  const why = needsVersion(git('diff', '--name-only', tag, 'HEAD').split('\n').filter(Boolean), JSON.parse(git('show', `${tag}:package.json`)), now);
  if (why.length) throw new Error(`a quick update cannot carry these, they need a new version:\n  ${why.join('\n  ')}`);
  if (!argv.includes('--built')) execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
  const p = make({ files: collect(), app: now.version, n, key });
  Q.open(p.text, { app: now.version, n, sha: p.sha256 });   // as the app does, with the key it carries
  const out = path.join(path.resolve(arg('--out') || '.'), `${now.version}-${n}.pack`);
  fs.writeFileSync(out, p.text);
  console.log(`${out}: ${(p.text.length / 1048576).toFixed(1)} MB`);
  console.log(JSON.stringify({ when: { platform: ['windows', 'macos', 'linux'], appMin: now.version, appMax: now.version }, set: { quickUpdate: { n, sha256: p.sha256 } } }));
}

module.exports = { collect, make, needsVersion };
if (require.main === module) { try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } }
