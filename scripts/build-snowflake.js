#!/usr/bin/env node
'use strict';

/* The Tauri build's Snowflake proxy (snowflake-proxy/: the Tor Project's own
 * proxy library, run for "Help people in censored countries" and
 * `--help-others`), built with Go for one platform, beside the engines:
 *
 *   node scripts/build-snowflake.js [--target <platform>-<arch>]
 *     → electron/tools/snowflake/<platform>-<arch>/shroudly-snowflake[.exe]
 *
 * Its modules are pinned with their checksums (snowflake-proxy/go.sum);
 * nothing else is fetched. Static (no cgo), stripped, paths trimmed: the
 * same source gives the same program on any machine. The Electron builds
 * do not carry it (package.json build.files): their hidden page does the
 * same with Chromium's WebRTC. */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const GO = {
  'win32-x64': ['windows', 'amd64'], 'win32-arm64': ['windows', 'arm64'], 'win32-ia32': ['windows', '386'],
  'darwin-x64': ['darwin', 'amd64'], 'darwin-arm64': ['darwin', 'arm64'],
  'linux-x64': ['linux', 'amd64'], 'linux-arm64': ['linux', 'arm64'],
};

const ti = process.argv.indexOf('--target');
const key = ti >= 0 ? process.argv[ti + 1] : `${process.platform}-${process.arch}`;
if (!GO[key]) { console.error(`[snowflake] no build for ${key} (${Object.keys(GO).join(', ')})`); process.exit(1); }
const [goos, goarch] = GO[key];
const out = path.join(ROOT, 'electron', 'tools', 'snowflake', key, goos === 'windows' ? 'shroudly-snowflake.exe' : 'shroudly-snowflake');
fs.mkdirSync(path.dirname(out), { recursive: true });
const go = process.env.GO || 'go';
const r = spawnSync(go, ['build', '-trimpath', '-mod=readonly', '-buildvcs=false', '-ldflags', '-s -w -buildid=', '-o', out, '.'], {
  cwd: path.join(ROOT, 'snowflake-proxy'), stdio: 'inherit',
  env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOFLAGS: '', GOTOOLCHAIN: process.env.GOTOOLCHAIN || 'local' },
});
if (r.status !== 0) { console.error(`[snowflake] go build failed for ${key}${r.error ? `: ${r.error.message}` : ''}`); process.exit(1); }
console.log(`[snowflake] ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
