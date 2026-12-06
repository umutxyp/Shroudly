'use strict';

/* electron/chromium-storage.js: what the Electron build's page kept in
 * localStorage, read from Chromium's LevelDB files without Chromium, for the
 * window prefs the Tauri build carries over (main.js importUiPrefs).
 *
 * The files are written here as LevelDB writes them: a log of write batches
 * in 32 KiB blocks (a batch split over blocks, a deletion, a record cut short
 * at the end), and a sorted table with a plain and a Snappy-compressed block.
 * Then: the newest value of each key wins wherever it was, deleted keys are
 * gone, other origins and Chromium's own entries are left out, and both of
 * Chromium's text forms (Latin-1, UTF-16) are read. And main.js imports them
 * once, without overwriting what the settings file has. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const C = require(path.join(ROOT, 'electron', 'chromium-storage.js'));
const t = suite('chromium-storage');

function vint(n) { const out = []; do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
const latin = (s) => Buffer.concat([Buffer.from([1]), Buffer.from(s, 'latin1')]);
const utf16 = (s) => Buffer.concat([Buffer.from([0]), Buffer.from(s, 'utf16le')]);
const key = (origin, k, form = latin) => Buffer.concat([Buffer.from(`_${origin}\0`, 'latin1'), form(k)]);

function writeBatch(seq, ops) {
  const head = Buffer.alloc(12); head.writeBigUInt64LE(BigInt(seq), 0); head.writeUInt32LE(ops.length, 8);
  const parts = [head];
  for (const [k, v] of ops) {
    if (v === null) parts.push(Buffer.from([0]), vint(k.length), k);
    else parts.push(Buffer.from([1]), vint(k.length), k, vint(v.length), v);
  }
  return Buffer.concat(parts);
}

/* Records of one log, split over 32 KiB blocks as LevelDB does. */
function writeLog(batches, { cutLast = false } = {}) {
  const BLOCK = 32768; const out = []; let left = BLOCK;
  for (const b of batches) {
    let pos = 0; let first = true;
    while (true) {
      if (left < 7) { out.push(Buffer.alloc(left)); left = BLOCK; }
      const n = Math.min(b.length - pos, left - 7);
      const end = pos + n === b.length;
      const type = first && end ? 1 : first ? 2 : end ? 4 : 3;
      const h = Buffer.alloc(7); h.writeUInt16LE(n, 4); h[6] = type;
      out.push(h, b.subarray(pos, pos + n)); left -= 7 + n; pos += n; first = false;
      if (end) break;
    }
  }
  const buf = Buffer.concat(out);
  return cutLast ? buf.subarray(0, buf.length - 3) : buf;
}

/* Snappy, literals and copies, enough to make a block that uses both. */
function snappy(src) {
  const parts = [vint(src.length)];
  const lit = (s) => { const n = s.length - 1; parts.push(n < 60 ? Buffer.from([n << 2]) : Buffer.from([60 << 2, n])); parts.push(s); };
  let pos = 0; let litStart = 0;
  while (pos < src.length) {
    let best = 0; let bestOff = 0;
    for (let off = 1; off <= Math.min(pos, 2047); off++) {
      let n = 0; while (pos + n < src.length && n < 64 && src[pos + n] === src[pos + n - off]) n++;
      if (n > best) { best = n; bestOff = off; }
    }
    if (best >= 4) {
      if (pos > litStart) lit(src.subarray(litStart, pos));
      const tag = Buffer.alloc(3); tag[0] = ((best - 1) << 2) | 2; tag.writeUInt16LE(bestOff, 1); parts.push(tag);
      pos += best; litStart = pos;
    } else pos++;
  }
  if (src.length > litStart) lit(src.subarray(litStart));
  return Buffer.concat(parts);
}

function block(entries) {
  const parts = []; const restarts = [0]; let size = 0;
  for (const [k, v] of entries) { const e = Buffer.concat([vint(0), vint(k.length), vint(v.length), k, v]); parts.push(e); size += e.length; }
  const tail = Buffer.alloc(4 * restarts.length + 4); restarts.forEach((r, i) => tail.writeUInt32LE(r, 4 * i)); tail.writeUInt32LE(restarts.length, 4 * restarts.length);
  return Buffer.concat([...parts, tail]);
}
const ikey = (k, seq, type) => { const tag = Buffer.alloc(8); tag.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type)); return Buffer.concat([k, tag]); };

function writeTable(blocks) {
  const out = []; let off = 0; const index = [];
  for (const { entries, compress } of blocks) {
    const raw = block(entries);
    const body = compress ? snappy(raw) : raw;
    out.push(body, Buffer.from([compress ? 1 : 0, 0, 0, 0, 0]));
    index.push([entries[entries.length - 1][0], Buffer.concat([vint(off), vint(body.length)])]);
    off += body.length + 5;
  }
  const meta = block([]); const metaOff = off; out.push(meta, Buffer.alloc(5)); off += meta.length + 5;
  const idx = block(index); const idxOff = off; out.push(idx, Buffer.alloc(5)); off += idx.length + 5;
  const footer = Buffer.alloc(48);
  Buffer.concat([vint(metaOff), vint(meta.length), vint(idxOff), vint(idx.length)]).copy(footer);
  Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]).copy(footer, 40);
  out.push(footer);
  return Buffer.concat(out);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-ls-'));
  try {
    // A table with older values, one plain and one compressed block.
    const long = 'x'.repeat(300);
    fs.writeFileSync(path.join(dir, '000005.ldb'), writeTable([
      { entries: [[ikey(Buffer.from('VERSION'), 1, 1), Buffer.from('1')], [ikey(key('file://', 'shroudly_accent'), 2, 1), latin('teal')]], compress: false },
      { entries: [[ikey(key('file://', 'shroudly_gone'), 3, 1), latin('1')], [ikey(key('file://', 'shroudly_logo'), 4, 1), latin('classic')], [ikey(key('file://', 'shroudly_long'), 5, 1), latin(long)]], compress: true },
    ]));
    // A log after it: a newer accent, the deletion of one key, a batch bigger
    // than a block, another origin's key, a UTF-16 entry, and a cut-off tail.
    const big = 'y'.repeat(40000);
    fs.writeFileSync(path.join(dir, '000007.log'), writeLog([
      writeBatch(10, [[key('file://', 'shroudly_accent'), latin('violet')], [key('file://', 'shroudly_gone'), null]]),
      writeBatch(12, [[key('file://', 'shroudly_big'), latin(big)], [key('https://example.org', 'shroudly_accent'), latin('lime')]]),
      writeBatch(14, [[key('file://', 'shroudly_word', utf16), utf16('Ünïcödé ✓')], [Buffer.from('META:file://'), Buffer.from([8, 1])]]),
      writeBatch(16, [[key('file://', 'shroudly_cut'), latin('never complete')]]),
    ], { cutLast: true }));
    fs.writeFileSync(path.join(dir, 'CURRENT'), 'MANIFEST-000001\n');

    const m = C.read(dir, { origin: 'file://' });
    t.ok(m.get('shroudly_accent') === 'violet', 'the newest value wins (the log over the table)');
    t.ok(m.get('shroudly_logo') === 'classic' && m.get('shroudly_long') === long, 'a Snappy-compressed block of a table is read');
    t.ok(!m.has('shroudly_gone'), 'a deleted key is gone');
    t.ok(m.get('shroudly_big') === big, 'a batch spread over several blocks of the log is put together');
    t.ok(m.get('shroudly_word') === 'Ünïcödé ✓', 'UTF-16 text, key and value');
    t.ok(!m.has('shroudly_cut'), 'a record cut short at the end of the log is left out');
    t.ok([...m.keys()].every((k) => k.startsWith('shroudly_')) && m.size === 5, 'only this origin\'s page, not Chromium\'s own entries or another origin\'s');
    t.ok(C.read(path.join(dir, 'nothing-here')).size === 0, 'no folder: nothing, and no error');
    fs.writeFileSync(path.join(dir, '000009.ldb'), Buffer.from('not a table at all'));
    t.ok(C.read(dir).get('shroudly_accent') === 'violet', 'a damaged file is passed over, the others still read');
    t.ok(C._test.unsnappy(snappy(Buffer.from('abcabcabcabcabc-hello-hello-hello'))).toString() === 'abcabcabcabcabc-hello-hello-hello', 'Snappy: literals and copies');

    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    t.ok(/if \(store\.get\('uiPrefsImported'\) !== true\) importUiPrefs\(\);/.test(main) && /k in now\) continue;/.test(main) && /store\.set\('uiPrefsImported', true\);/.test(main),
      'main.js imports them once, keeping what the settings file already has');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`chromium-storage: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
