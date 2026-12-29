#!/usr/bin/env node
'use strict';

/*
 * Signs remote.json (electron/remote-config.js: what it may hold) into
 * remote.json.sig, after checking the file is one the apps take: it parses,
 * its serial is higher than the one on main, and every key in it is known.
 *
 *   node scripts/sign-remote.js            sign (the key: SHROUDLY_REMOTE_KEY,
 *                                          else ~/Desktop/Shroudly/uzak-ayar-imza.pem)
 *   node scripts/sign-remote.js --check    only check remote.json.sig against remote.json
 *
 * The private key never goes into the repository or anywhere else.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const R = require('../electron/remote-config');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'remote.json');
const SIG = path.join(ROOT, 'remote.json.sig');
const KNOWN = new Set(['engineArgs', 'quicOff', 'torAllowed', 'advancedTlsRec', 'torBridges', 'bridgeSources', 'bridgeScan', 'quickUpdate', 'decoyNames', 'reportOffer', 'notice', 'updateBelow']);

/* Why the apps would not read all of this file (understood already), or null. */
function problem(c) {
  const sets = [c.set || {}, ...(c.rules || []).map((r) => (r && r.set) || {})];
  for (const s of sets) {
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) return `unknown key "${k}": the apps would not read it`;
    if (s.engineArgs !== undefined && R.engineArgs(s.engineArgs).length !== s.engineArgs.length) return `engineArgs holds something the apps refuse: ${JSON.stringify(s.engineArgs)} (allowed: ${Object.keys(R.ENGINE_ALLOWED).join(' ')})`;
    if (s.updateBelow !== undefined && !R.updateBelow(s)) return `updateBelow is not a version x.y.z: ${JSON.stringify(s.updateBelow)}`;
    if (s.quickUpdate !== undefined && !require('../electron/quick-update').wanted(s)) return `quickUpdate is not { n, sha256 } or { n: 0 }: ${JSON.stringify(s.quickUpdate)}`;
    if (s.bridgeSources !== undefined && (R.bridgeSources(s) || []).length !== s.bridgeSources.length) return 'bridgeSources holds an address the apps refuse (raw.githubusercontent.com with {kind} or {KIND} only)';
    if (s.bridgeScan !== undefined) {
      const g = R.bridgeScan(s);
      for (const [k, v] of Object.entries(s.bridgeScan)) if (g[k] !== v) return `bridgeScan.${k} is not one the apps take: ${JSON.stringify(v)}`;
    }
    if (s.notice !== undefined) {
      const n = R.notice(s, 'en');
      if (!n) return 'the notice would not be shown (its id, its text in English, or its end)';
      if (s.notice.link !== undefined && !n.link) return `the notice's link is not one the apps open: ${s.notice.link}`;
    }
  }
  return null;
}
module.exports = { KNOWN, problem };
if (require.main !== module) return;

const text = fs.readFileSync(FILE, 'utf8');
const c = R.parse(text);
if (!c) { console.error('[remote] remote.json is not one the apps take (v: 1, a serial, set/rules as objects/arrays, not expired)'); process.exit(1); }
const wrong = problem(c);
if (wrong) { console.error(`[remote] ${wrong}`); process.exit(1); }

if (process.argv.includes('--check')) {
  const ok = fs.existsSync(SIG) && R.verify(text, fs.readFileSync(SIG, 'utf8'));
  console.log(ok ? `[remote] remote.json.sig checks (serial ${c.serial})` : '[remote] remote.json.sig does not check against remote.json');
  process.exit(ok ? 0 : 1);
}

// The apps keep the file with the highest serial: one that is not higher than
// main's would never be taken.
let main = null;
try { main = JSON.parse(require('child_process').execFileSync('git', ['show', 'origin/main:remote.json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
if (!main) console.error('[remote] main\'s remote.json could not be read (git fetch origin): the serial is not checked');
else if (c.serial <= main.serial) { console.error(`[remote] the serial must be higher than main's (${main.serial})`); process.exit(1); }

const keyPath = process.env.SHROUDLY_REMOTE_KEY || path.join(os.homedir(), 'Desktop', 'Shroudly', 'uzak-ayar-imza.pem');
const key = crypto.createPrivateKey(fs.readFileSync(keyPath));
const sig = crypto.sign('sha256', Buffer.from(text), key).toString('base64');
if (!R.verify(text, sig)) { console.error('[remote] the key does not match the public key the apps carry'); process.exit(1); }
fs.writeFileSync(SIG, sig + '\n');
console.log(`[remote] signed remote.json (serial ${c.serial})`);
