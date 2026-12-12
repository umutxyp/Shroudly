#!/usr/bin/env node
/*
 * Builds the Advanced mode engine for routers (2.7.3): one static binary per
 * processor family, with musl, so it runs on any Linux router with no
 * library of its own: OpenWrt (GL.iNet, TP-Link, Xiaomi, Netgear… with
 * OpenWrt), Keenetic (Entware), ASUS (Asuswrt-Merlin + Entware), a Raspberry
 * Pi or any Linux box used as the home network's gateway. The engine runs
 * there with --router (core/src/raw_linux.c, "On a router") and helps every
 * device behind it; scripts/router/install.sh sets it up.
 *
 * Small: -Os, sections dropped when unused, symbols stripped, then gzip
 * (about 200 KB on MIPS). Into dist/ as the release assets:
 *   shroudly-router-<arch>.gz, shroudly-router.sha256 (of the unpacked
 *   binaries) and shroudly-router-install.sh.
 *
 *   node scripts/build-router.js            (zig on PATH, or python3 -m ziglang)
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'core', 'src');
const sources = fs.readdirSync(srcDir).filter((f) => f.endsWith('.c')).map((f) => path.join(srcDir, f));
const dist = path.join(root, 'dist');
const work = path.join(root, 'dist-router');

/* The name install.sh asks for (from `uname -m`, and the processor's byte
 * order and float support), and zig's target for it. */
const ROUTER_TARGETS = [
  { arch: 'x86_64', zig: 'x86_64-linux-musl', flags: [] },
  { arch: 'i386', zig: 'x86-linux-musl', flags: ['-mcpu=i686'] },
  { arch: 'aarch64', zig: 'aarch64-linux-musl', flags: [] },
  // ARMv7 with a VFP unit (most ARM routers since about 2014, a Pi 2/3 in 32-bit).
  { arch: 'armv7', zig: 'arm-linux-musleabihf', flags: ['-mcpu=cortex_a7'] },
  // Older ARM (ARMv6, software float: a Pi 1/Zero, older ARM boxes). ARMv5
  // has no atomic instructions the engine's counters need.
  { arch: 'armv6', zig: 'arm-linux-musleabi', flags: ['-mcpu=arm1176jzf_s'] },
  // MIPS32 (big-endian: Atheros/Qualcomm ath79, many TP-Link) and its
  // little-endian kind (MediaTek MT7621/MT7628: Xiaomi, Keenetic, Netgear).
  // The first MIPS32 instruction set and software float, which every one of
  // them runs (most have no FPU).
  { arch: 'mips', zig: 'mips-linux-musleabi', flags: ['-mcpu=mips32', '-msoft-float'] },
  { arch: 'mipsel', zig: 'mipsel-linux-musleabi', flags: ['-mcpu=mips32', '-msoft-float'] },
];

function zigCmd() {
  if (spawnSync('zig', ['version'], { stdio: 'ignore' }).status === 0) return ['zig'];
  if (spawnSync('python3', ['-m', 'ziglang', 'version'], { stdio: 'ignore' }).status === 0) return ['python3', '-m', 'ziglang'];
  return null;
}

function main() {
  const zig = zigCmd();
  if (!zig) { console.error('[router] zig is needed'); process.exit(1); }
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const sums = [];
  for (const t of ROUTER_TARGETS) {
    const out = path.join(work, `shroudly-router-${t.arch}`);
    const args = [...zig.slice(1), 'cc', '-target', t.zig, ...t.flags, '-std=c11', '-Os', '-s',
      '-ffunction-sections', '-fdata-sections', '-Wl,--gc-sections',
      '-DSHROUDLY_RAW', '-D_GNU_SOURCE', '-static', '-o', out, ...sources, '-lpthread'];
    execFileSync(zig[0], args, { stdio: 'inherit' });
    const bin = fs.readFileSync(out);
    // A static ELF of the right machine, nothing to load at start.
    if (bin.readUInt32BE(0) !== 0x7f454c46) throw new Error(`${t.arch}: not an ELF file`);
    sums.push(`${crypto.createHash('sha256').update(bin).digest('hex')}  shroudly-router-${t.arch}`);
    const gz = zlib.gzipSync(bin, { level: 9 });
    fs.writeFileSync(path.join(dist, `shroudly-router-${t.arch}.gz`), gz);
    console.log(`[router] ${t.arch}: ${(bin.length / 1024).toFixed(0)} KB, ${(gz.length / 1024).toFixed(0)} KB packed`);
  }
  fs.writeFileSync(path.join(dist, 'shroudly-router.sha256'), `${sums.join('\n')}\n`);
  fs.copyFileSync(path.join(root, 'scripts', 'router', 'install.sh'), path.join(dist, 'shroudly-router-install.sh'));
  console.log('[router] dist/shroudly-router.sha256, dist/shroudly-router-install.sh');
}

if (require.main === module) main();
module.exports = { ROUTER_TARGETS };
