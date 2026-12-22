'use strict';

/* zig, once more with a cache of its own when it fails. The zig cache a CI
 * runner gets back (setup-zig keeps it between runs) can hold the record of
 * an object file without the file: zig then stops with "failed to open
 * ...\tcpdpi.obj: FileNotFound", nothing to do with the code (Tests on
 * Windows, 2026-12-22). A second try in an empty cache builds it all. */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function runZig(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: 'inherit' });
  } catch (e) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-zig-'));
    console.warn(`[zig] failed (${e.message.split('\n')[0]}); once more with an empty cache`);
    try {
      execFileSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: dir, ZIG_LOCAL_CACHE_DIR: dir } });
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = { runZig };
