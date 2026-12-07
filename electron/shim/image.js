'use strict';

/* Electron's nativeImage, for the Tauri build: PNG images read, resized and
 * written in plain JavaScript (zlib is all PNG needs), and .ico files passed
 * on as they are (the shell reads those itself). What the app does with
 * images is the tray icon and the Dock's: read a PNG or an .ico, make it a
 * few sizes, dim it, hand it over.
 *
 * Pixels are kept as straight (not premultiplied) RGBA, 8 bits a channel.
 * toBitmap() gives BGRA, as Electron's does. */

const fs = require('fs');
const zlib = require('zlib');

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/* A PNG file: { width, height, rgba } or null. Any bit depth and colour
 * type, not interlaced or Adam7 interlaced. */
function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let pos = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!ihdr || !idat.length || ihdr.w === 0 || ihdr.h === 0 || ihdr.w * ihdr.h > 64 * 1024 * 1024) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch { return null; }
  const { w, h, depth, color, interlace } = ihdr;
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  if (!chans) return null;
  const bpp = Math.max(1, (chans * depth) >> 3);
  const out = Buffer.alloc(w * h * 4);
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let off = 0;
  const maxv = (1 << depth) - 1;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx);
    const ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * chans * depth) / 8);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < ph; y++) {
      if (off + 1 + stride > raw.length) return null;
      const ft = raw[off];
      const line = Buffer.from(raw.subarray(off + 1, off + 1 + stride));
      off += 1 + stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v = line[i];
        if (ft === 1) v += a;
        else if (ft === 2) v += b;
        else if (ft === 3) v += (a + b) >> 1;
        else if (ft === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        line[i] = v & 0xff;
      }
      prev = line;
      const sample = (i) => {
        if (depth === 8) return line[i];
        if (depth === 16) return line[i * 2];   // the high byte
        const bit = i * depth;
        return (line[bit >> 3] >> (8 - depth - (bit & 7))) & maxv;
      };
      const scale = (v) => (depth >= 8 ? v : Math.round((v * 255) / maxv));
      for (let x = 0; x < pw; x++) {
        const o = ((y0 + y * dy) * w + (x0 + x * dx)) * 4;
        let r; let g; let bl; let al = 255;
        if (color === 0) { const s = sample(x); r = g = bl = scale(s); if (trns && trns.length >= 2 && s === (depth === 16 ? trns[0] : trns.readUInt16BE(0))) al = 0; }
        else if (color === 2) { r = sample(x * 3); g = sample(x * 3 + 1); bl = sample(x * 3 + 2); }
        else if (color === 3) { const i = sample(x); r = palette ? palette[i * 3] : 0; g = palette ? palette[i * 3 + 1] : 0; bl = palette ? palette[i * 3 + 2] : 0; if (trns && i < trns.length) al = trns[i]; }
        else if (color === 4) { r = g = bl = sample(x * 2); al = sample(x * 2 + 1); }
        else { r = sample(x * 4); g = sample(x * 4 + 1); bl = sample(x * 4 + 2); al = sample(x * 4 + 3); }
        out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = al;
      }
    }
  }
  return { width: w, height: h, rgba: out };
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng({ width, height, rgba }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/* Area-averaged resize, alpha-weighted, so edges do not darken. */
function resize(src, width, height) {
  const out = Buffer.alloc(width * height * 4);
  const sx = src.width / width;
  const sy = src.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = y * sy; const y1 = (y + 1) * sy;
    for (let x = 0; x < width; x++) {
      const x0 = x * sx; const x1 = (x + 1) * sx;
      let r = 0; let g = 0; let b = 0; let a = 0; let area = 0;
      for (let yy = Math.floor(y0); yy < Math.min(src.height, Math.ceil(y1)); yy++) {
        const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
        for (let xx = Math.floor(x0); xx < Math.min(src.width, Math.ceil(x1)); xx++) {
          const wgt = wy * (Math.min(xx + 1, x1) - Math.max(xx, x0));
          const o = (yy * src.width + xx) * 4;
          const al = src.rgba[o + 3] * wgt;
          r += src.rgba[o] * al; g += src.rgba[o + 1] * al; b += src.rgba[o + 2] * al; a += al; area += wgt;
        }
      }
      const o = (y * width + x) * 4;
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = area > 0 ? Math.round(a / area) : 0;
    }
  }
  return { width, height, rgba: out };
}

class NativeImage {
  constructor() { this.reps = []; this.file = null; this.template = false; }

  static fromBitmapRgba(bmp) { const i = new NativeImage(); i.reps.push({ scale: 1, ...bmp }); return i; }

  _best(scale = 1) {
    if (!this.reps.length) return null;
    return this.reps.find((r) => r.scale === scale) || this.reps.slice().sort((a, b) => b.width - a.width)[0];
  }

  isEmpty() { return !this.reps.length && !this.file; }
  getSize(scale = 1) {
    const r = this._best(1);
    if (r) return { width: Math.round(r.width / r.scale), height: Math.round(r.height / r.scale) };
    return { width: 0, height: 0 };
  }
  getScaleFactors() { return this.reps.map((r) => r.scale); }
  isTemplateImage() { return this.template; }
  setTemplateImage(on) { this.template = !!on; }

  resize({ width, height } = {}) {
    const r = this._best(1);
    if (!r) return new NativeImage();
    const w = Math.max(1, Math.round(width || (height ? (r.width * height) / r.height : r.width)));
    const h = Math.max(1, Math.round(height || (width ? (r.height * width) / r.width : r.height)));
    return NativeImage.fromBitmapRgba(resize(r, w, h));
  }

  crop({ x, y, width, height }) {
    const r = this._best(1);
    if (!r) return new NativeImage();
    const out = Buffer.alloc(width * height * 4);
    for (let yy = 0; yy < height; yy++) r.rgba.copy(out, yy * width * 4, ((y + yy) * r.width + x) * 4, ((y + yy) * r.width + x + width) * 4);
    return NativeImage.fromBitmapRgba({ width, height, rgba: out });
  }

  /* BGRA, as Electron's toBitmap() gives it. */
  toBitmap({ scaleFactor = 1 } = {}) {
    const r = this._best(scaleFactor);
    if (!r) return Buffer.alloc(0);
    const out = Buffer.from(r.rgba);
    for (let i = 0; i < out.length; i += 4) { const t = out[i]; out[i] = out[i + 2]; out[i + 2] = t; }
    return out;
  }
  getBitmap(o) { return this.toBitmap(o); }

  toPNG({ scaleFactor = 1 } = {}) {
    const r = this._best(scaleFactor);
    if (r) return encodePng(r);
    if (this.file && /\.png$/i.test(this.file)) { try { return fs.readFileSync(this.file); } catch {} }
    return Buffer.alloc(0);
  }
  toDataURL(o) { return `data:image/png;base64,${this.toPNG(o).toString('base64')}`; }

  addRepresentation({ scaleFactor = 1, width, height, buffer, dataURL } = {}) {
    let buf = buffer;
    if (!buf && dataURL) buf = Buffer.from(String(dataURL).replace(/^data:image\/png;base64,/, ''), 'base64');
    const d = decodePng(buf);
    if (!d) return;
    this.reps = this.reps.filter((r) => r.scale !== scaleFactor);
    this.reps.push({ scale: scaleFactor, ...(width && height && (d.width !== width || d.height !== height) ? resize(d, width, height) : d) });
  }

  /* What the shell is given: the sharpest PNG there is (the system scales
   * it to the tray), or the .ico file itself. */
  toSpec() {
    if (this.reps.length) {
      const r = this.reps.slice().sort((a, b) => b.width - a.width)[0];
      return { png: encodePng(r).toString('base64') };
    }
    if (this.file) return /\.png$/i.test(this.file) ? { png: fs.readFileSync(this.file).toString('base64') } : { path: this.file };
    return null;
  }
}

/* foo.png with foo@2x.png and foo@3x.png beside it: all of them, as
 * Electron picks them up. */
function createFromPath(file) {
  const img = new NativeImage();
  if (!file) return img;
  if (/\.ico$/i.test(file)) { if (fs.existsSync(file)) img.file = file; return img; }
  let base;
  try { base = decodePng(fs.readFileSync(file)); } catch { return img; }
  if (!base) return img;
  img.reps.push({ scale: 1, ...base });
  img.file = file;
  for (const s of [2, 3]) {
    const f = file.replace(/(\.png)$/i, `@${s}x$1`);
    try { const d = decodePng(fs.readFileSync(f)); if (d) img.reps.push({ scale: s, ...d }); } catch {}
  }
  return img;
}

/* BGRA in, as Electron's createFromBitmap takes it. */
function createFromBitmap(buffer, { width, height, scaleFactor = 1 } = {}) {
  const rgba = Buffer.from(buffer);
  for (let i = 0; i + 3 < rgba.length; i += 4) { const t = rgba[i]; rgba[i] = rgba[i + 2]; rgba[i + 2] = t; }
  const img = new NativeImage();
  img.reps.push({ scale: scaleFactor, width, height, rgba });
  return img;
}

function createFromBuffer(buffer, { scaleFactor = 1 } = {}) {
  const d = decodePng(buffer);
  const img = new NativeImage();
  if (d) img.reps.push({ scale: scaleFactor, ...d });
  return img;
}

function createFromDataURL(url) {
  return createFromBuffer(Buffer.from(String(url).replace(/^data:image\/png;base64,/, ''), 'base64'));
}

const nativeImage = {
  createEmpty: () => new NativeImage(),
  createFromPath,
  createFromBitmap,
  createFromBuffer,
  createFromDataURL,
};

module.exports = { nativeImage, NativeImage, decodePng, encodePng, resize };
