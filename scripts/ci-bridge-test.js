'use strict';

/* The desktop shell's line to its Node part (tauri/src/bridge.rs), tested on
 * its own: its tests in a small crate with only what it uses, so they build
 * in seconds instead of with the whole shell. On Windows that is the named
 * pipes too. */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', 'tauri');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-bridge-'));
const toml = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
const dep = (name) => { const m = new RegExp(`^${name} = .*$`, 'm').exec(toml); if (!m) throw new Error(`tauri/Cargo.toml has no ${name}`); return m[0]; };
fs.mkdirSync(path.join(dir, 'src'));
fs.writeFileSync(path.join(dir, 'Cargo.toml'), `[package]
name = "bridge-test"
version = "0.0.0"
edition = "2021"

[dependencies]
${dep('serde_json')}
${dep('getrandom')}

[target.'cfg(unix)'.dependencies]
${dep('libc')}

[target.'cfg(windows)'.dependencies]
${dep('windows-sys')}
`);
fs.copyFileSync(path.join(root, 'src', 'bridge.rs'), path.join(dir, 'src', 'bridge.rs'));
fs.writeFileSync(path.join(dir, 'src', 'lib.rs'), '#![allow(dead_code)]\nmod bridge;\npub fn trace(_: &str) {}\n');
const r = spawnSync('cargo', ['test'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
process.exit(r.status === null ? 1 : r.status);
