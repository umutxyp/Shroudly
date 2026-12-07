'use strict';

/* What a page of the Electron build kept in localStorage, read from
 * Chromium's own files (<userData>/Local Storage/leveldb, a LevelDB) without
 * Chromium: the Tauri build's window has a storage of its own, and a copy
 * whose window was never opened since 2.6.96 had nothing handed over to the
 * settings file (preload.js, uiPrefs). Only reads; files Chromium still
 * holds are read as they are, which LevelDB's format allows (an entry cut
 * short at the end of the log is left out).
 *
 *   read(dir, { origin })  → Map key → value, for that origin's page
 *
 * LevelDB keeps entries in a log (.log: 32 KiB blocks of records, each a
 * batch of puts and deletions with a sequence number) and in sorted tables
 * (.ldb/.sst: blocks, maybe Snappy-compressed, found through an index
 * block). Every entry of every file is read and the one with the highest
 * sequence number wins, so the manifest is not needed. Chromium's keys are
 * "_" + origin + "\0" + the page's key, and keys and values start with a
 * byte saying how the text is kept (0: UTF-16LE, 1: Latin-1). */

const fs = require('fs');
const path = require('path');

const BLOCK = 32768;
const TABLE_MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
const MAX_FILE = 64 * 1024 * 1024;

function varint(buf, pos) {
  let result = 0; let shift = 0; let b;
  do {
    if (pos >= buf.length) throw new Error('varint past the end');
    b = buf[pos++];
    result += (b & 0x7f) * 2 ** shift;
    shift += 7;
    if (shift > 63) throw new Error('varint too long');
  } while (b & 0x80);
  return [result, pos];
}

/* Snappy's raw format (no framing), as LevelDB writes its blocks. */
function unsnappy(src) {
  let [len, pos] = varint(src, 0);
  if (len > MAX_FILE) throw new Error('snappy block too large');
  const out = Buffer.alloc(len);
  let o = 0;
  while (pos < src.length) {
    const tag = src[pos++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) { const bytes = n - 59; n = 0; for (let i = 0; i < bytes; i++) n |= src[pos++] << (8 * i); }
      n += 1;
      if (pos + n > src.length || o + n > len) throw new Error('snappy literal past the end');
      src.copy(out, o, pos, pos + n); pos += n; o += n;
    } else {
      let n; let off;
      if (kind === 1) { n = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[pos++]; }
      else if (kind === 2) { n = (tag >> 2) + 1; off = src.readUInt16LE(pos); pos += 2; }
      else { n = (tag >> 2) + 1; off = src.readUInt32LE(pos); pos += 4; }
      if (!off || off > o || o + n > len) throw new Error('snappy copy out of range');
      for (let i = 0; i < n; i++, o++) out[o] = out[o - off];
    }
  }
  if (o !== len) throw new Error('snappy length mismatch');
  return out;
}

/* A write batch: sequence (8), count (4), then puts (1) and deletions (0). */
function batch(buf, put) {
  if (buf.length < 12) return;
  const seq = Number(buf.readBigUInt64LE(0));
  const count = buf.readUInt32LE(8);
  let pos = 12;
  for (let i = 0; i < count; i++) {
    const type = buf[pos++];
    let klen; [klen, pos] = varint(buf, pos);
    const key = buf.subarray(pos, pos + klen); pos += klen;
    if (type === 1) {
      let vlen; [vlen, pos] = varint(buf, pos);
      if (pos + vlen > buf.length) throw new Error('value past the end');
      put(key, seq + i, buf.subarray(pos, pos + vlen)); pos += vlen;
    } else if (type === 0) put(key, seq + i, null);
    else throw new Error('unknown entry');
  }
}

function readLog(buf, put) {
  let pending = [];
  for (let start = 0; start < buf.length; start += BLOCK) {
    const end = Math.min(start + BLOCK, buf.length);
    let pos = start;
    while (pos + 7 <= end) {
      const len = buf.readUInt16LE(pos + 4);
      const type = buf[pos + 6];
      if (type === 0 && len === 0) break;          // the rest of a block, unused
      if (pos + 7 + len > end) { pending = []; break; }
      const data = buf.subarray(pos + 7, pos + 7 + len);
      pos += 7 + len;
      if (type === 1) { pending = []; try { batch(data, put); } catch {} }
      else if (type === 2) pending = [data];
      else if (type === 3) { if (pending.length) pending.push(data); }
      else if (type === 4) { if (pending.length) { pending.push(data); try { batch(Buffer.concat(pending), put); } catch {} } pending = []; }
    }
  }
}

function tableBlock(buf, offset, size) {
  if (offset + size + 5 > buf.length) throw new Error('block past the end');
  const raw = buf.subarray(offset, offset + size);
  const kind = buf[offset + size];
  if (kind === 0) return raw;
  if (kind === 1) return unsnappy(raw);
  throw new Error(`compression ${kind}`);
}

function blockEntries(block, each) {
  const restarts = block.readUInt32LE(block.length - 4);
  const limit = block.length - 4 - 4 * restarts;
  let pos = 0;
  let key = Buffer.alloc(0);
  while (pos < limit) {
    let shared; let unshared; let vlen;
    [shared, pos] = varint(block, pos);
    [unshared, pos] = varint(block, pos);
    [vlen, pos] = varint(block, pos);
    key = Buffer.concat([key.subarray(0, shared), block.subarray(pos, pos + unshared)]);
    pos += unshared;
    each(key, block.subarray(pos, pos + vlen));
    pos += vlen;
  }
}

function readTable(buf, put) {
  if (buf.length < 48 || !buf.subarray(buf.length - 8).equals(TABLE_MAGIC)) throw new Error('not a table');
  const footer = buf.subarray(buf.length - 48);
  let pos = 0; let x;
  [x, pos] = varint(footer, pos); [x, pos] = varint(footer, pos);   // the meta index, not needed
  let indexOff; let indexSize;
  [indexOff, pos] = varint(footer, pos); [indexSize, pos] = varint(footer, pos);
  blockEntries(tableBlock(buf, indexOff, indexSize), (_k, handle) => {
    let off; let size; let p = 0;
    [off, p] = varint(handle, p); [size, p] = varint(handle, p);
    blockEntries(tableBlock(buf, off, size), (ikey, value) => {
      if (ikey.length < 8) return;
      const tag = ikey.readBigUInt64LE(ikey.length - 8);
      const type = Number(tag & 0xffn);
      const seq = Number(tag >> 8n);
      put(Buffer.from(ikey.subarray(0, ikey.length - 8)), seq, type === 1 ? Buffer.from(value) : null);
    });
  });
}

/* Chromium's text: a first byte for the form, then Latin-1 or UTF-16LE. */
function text(buf) {
  if (!buf || !buf.length) return null;
  if (buf[0] === 1) return buf.subarray(1).toString('latin1');
  if (buf[0] === 0) return buf.subarray(1).toString('utf16le');
  return null;
}

function read(dir, { origin = 'file://', readFile = fs.readFileSync, list = fs.readdirSync } = {}) {
  const latest = new Map();   // key (latin1 of the raw bytes) → { seq, value }
  const put = (key, seq, value) => {
    const k = key.toString('latin1');
    const was = latest.get(k);
    if (!was || seq >= was.seq) latest.set(k, { seq, value });
  };
  let names = [];
  try { names = list(dir); } catch { return new Map(); }
  for (const name of names) {
    const ext = path.extname(name);
    if (ext !== '.log' && ext !== '.ldb' && ext !== '.sst') continue;
    let buf;
    try { buf = readFile(path.join(dir, name)); } catch { continue; }
    if (!buf || buf.length > MAX_FILE) continue;
    try { if (ext === '.log') readLog(buf, put); else readTable(buf, put); } catch {}
  }
  const prefix = Buffer.from(`_${origin}\0`, 'latin1').toString('latin1');
  const out = new Map();
  for (const [k, { value }] of latest) {
    if (!k.startsWith(prefix) || value === null) continue;
    const key = text(Buffer.from(k.slice(prefix.length), 'latin1'));
    const v = text(value);
    if (key !== null && v !== null) out.set(key, v);
  }
  return out;
}

module.exports = { read, _test: { unsnappy, varint, readLog, readTable, text } };
