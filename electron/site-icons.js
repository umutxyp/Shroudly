'use strict';

/*
 * The icon of a site whose logo Shroudly does not carry
 * (components/brands.json), as a browser shows it in the tab: asked for from
 * the site itself, through the engine.
 *
 *   - Only names that are open right now are asked: a name nobody opened
 *     would be one more for the engine to find a way to, and one more line in
 *     the log. A redirect or a page's own link is followed to such names only.
 *   - No icon service, nobody else learns what was opened. No cookies, no
 *     referrer, and nothing that says it is Shroudly asking.
 *   - HTTPS with the certificate checked, internet addresses only.
 *   - Small, few at a time, and kept in memory only: what was opened is
 *     written nowhere.
 *
 * What comes back is somebody's file: only a picture of a known kind and a
 * sane size is handed on, and the window reads it as a picture and nothing
 * else (an SVG in one runs no script and loads nothing).
 */

const tls = require('tls');
const http = require('http');
const zlib = require('zlib');

const MAX_ICON = 128 * 1024;
const MAX_PAGE = 96 * 1024;   // enough for a page's <head>
const MAX_SIDE = 1024;
const MAX_KEPT = 300;
const AT_ONCE = 2;
const TIMEOUT_MS = 10000;
const OPEN_MS = 2 * 60 * 1000;
const AGAIN_MS = 60 * 60 * 1000;   // one that has none is asked again

const HOST = /^(?=.{4,253}$)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/;
/* A name, not an address. */
const isName = (h) => HOST.test(h) && !/^[\d.]+$/.test(h);

/* What kind of picture it is, by its own first bytes; null for anything
 * else, and for one too large to be an icon. */
function pictureType(b) {
  const ok = (w, h, type) => (w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE ? type : null);
  if (!Buffer.isBuffer(b) || b.length < 24) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return ok(b.readUInt32BE(16), b.readUInt32BE(20), 'image/png');
  if (b.toString('latin1', 0, 4) === 'GIF8') return ok(b.readUInt16LE(6), b.readUInt16LE(8), 'image/gif');
  if (b.readUInt32LE(0) === 0x00010000) return icoOk(b) ? 'image/x-icon' : null;
  if (b[0] === 0xff && b[1] === 0xd8) {
    // The size is in the first "start of frame" part.
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5), 'image/jpeg');
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' && b.length >= 30) {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return ok(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1, 'image/webp');
    if (kind === 'VP8L') { const v = b.readUInt32LE(21); return ok((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1, 'image/webp'); }
    if (kind === 'VP8 ') return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff, 'image/webp');
    return null;
  }
  // Text: an SVG, its own entities (which can grow without end) refused.
  const text = b.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^<(?:\?xml|!--|!doctype svg|svg)/i.test(text) && /<svg[\s>]/i.test(text) && !/<!ENTITY/i.test(text)) return 'image/svg+xml';
  return null;
}

/* An .ico holds one picture or several, PNG or the old bitmap kind. */
function icoOk(b) {
  const n = b.readUInt16LE(4);
  if (!n || n > 32 || b.length < 6 + n * 16) return false;
  for (let i = 0; i < n; i++) {
    const at = 6 + i * 16;
    const size = b.readUInt32LE(at + 8); const from = b.readUInt32LE(at + 12);
    if (size < 24 || from + size > b.length) return false;
    const png = b.readUInt32BE(from) === 0x89504e47;
    const w = png ? b.readUInt32BE(from + 16) : b.readInt32LE(from + 4);
    const h = png ? b.readUInt32BE(from + 20) : Math.abs(b.readInt32LE(from + 8)) / 2;
    if (!(w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE)) return false;
  }
  return true;
}

/* The icons a page names in its <head>, best first: an SVG, then the ones
 * nearest to 64 pixels. */
function iconLinks(html, base) {
  const out = [];
  for (const [tag] of String(html).matchAll(/<link\b[^>]{0,2000}>/gi)) {
    const attr = (name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3] ?? '') : ''; };
    const rel = attr('rel').toLowerCase().split(/\s+/);
    if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) continue;
    let url;
    try { url = new URL(attr('href').replace(/&amp;/g, '&'), base); } catch { continue; }
    if (url.protocol !== 'https:') continue;
    const side = Number(/(\d+)x\d+/i.exec(attr('sizes'))?.[1]) || (rel.includes('icon') ? 32 : 180);
    const svg = /svg/i.test(attr('type')) || /\.svg$/i.test(url.pathname);
    out.push({ url: url.href, rank: svg ? 0 : Math.abs(side - 64) + 1 });
  }
  return [...new Set(out.sort((a, b) => a.rank - b.rank).map((x) => x.url))].slice(0, 3);
}

class SiteIcons {
  /*
   * opts.getSocksPort   the engine's port while protection is on, else null
   * opts.connect        a connection through it (discord-relay.js socksConnect)
   * opts.ca, opts.now   stand-ins for tests
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.kept = new Map();    // host -> { data: 'data:…' or null, at }
    this.open = new Map();    // the names open lately -> when that was seen
    this.queue = [];
    this.busy = 0;
    this.now = opts.now || (() => Date.now());
  }

  /* What is known for these names, and a start on the ones that are open and
   * not known yet. open: every name open right now. */
  get(hosts, open = []) {
    const now = this.now();
    for (const h of open) if (isName(h)) this.open.set(h, now);
    // A name just closed can still be answering for its icon.
    for (const [h, at] of this.open) if (now - at > OPEN_MS) this.open.delete(h);
    const out = {};
    for (const h of new Set(hosts)) {
      if (!isName(h)) continue;
      const data = this._known(h);
      if (data) { out[h] = data; continue; }
      const old = this.kept.get(h);
      if (this.open.get(h) === now && this.opts.getSocksPort() && (!old || this.now() - old.at > AGAIN_MS) && !this.queue.includes(h)) this.queue.push(h);
    }
    this.queue = this.queue.filter((h) => this.open.has(h)).slice(0, 40);
    this._next();
    return out;
  }

  forget() { this.kept.clear(); this.queue = []; }

  /* Its own, or the one of the site it is part of. */
  _known(host) {
    for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) {
      for (const n of [h, `www.${h}`]) { const k = this.kept.get(n); if (k && k.data) return k.data; }
    }
    return null;
  }

  _next() {
    while (this.busy < AT_ONCE && this.queue.length) {
      const host = this.queue.shift();
      this.kept.delete(host);
      this.kept.set(host, { data: null, at: this.now() });
      while (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value);
      this.busy++;
      this._find(host).catch(() => null).then((data) => {
        if (data && this.kept.has(host)) this.kept.set(host, { data, at: this.now() });
      }).finally(() => { this.busy--; this._next(); });
    }
  }

  async _find(host) {
    const icon = await this._picture(`https://${host}/favicon.ico`).catch(() => null);
    if (icon) return icon;
    const page = await this._get(`https://${host}/`, { max: MAX_PAGE, part: true, accept: 'text/html' });
    if (page.status !== 200 || !/html/i.test(page.type)) return null;
    const html = page.body.toString('utf8');
    for (const url of iconLinks(html.slice(0, (html.search(/<\/head>/i) + 1 || html.length + 1) - 1), page.url)) {
      const p = await this._picture(url).catch(() => null);
      if (p) return p;
    }
    return null;
  }

  async _picture(url) {
    const r = await this._get(url, { max: MAX_ICON, accept: 'image/avif,image/webp,image/svg+xml,image/*,*/*;q=0.8' });
    const type = r.status === 200 && pictureType(r.body);
    return type ? `data:${type};base64,${r.body.toString('base64')}` : null;
  }

  async _get(url, opts) {
    for (let hop = 0; ; hop++) {
      const u = new URL(url);
      if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || !this.open.has(u.hostname)) throw new Error('not asked');
      const r = await this._ask(u, opts);
      if (r.status < 300 || r.status > 399 || !r.location) return { ...r, url: u.href };
      if (hop === 2) throw new Error('too many redirects');
      url = new URL(r.location, u).href;
    }
  }

  _ask(u, { max, part = false, accept }) {
    const port = this.opts.getSocksPort();
    if (!port) return Promise.reject(new Error('off'));
    return new Promise((resolve, reject) => {
      let done = false; let raw = null; let sock = null; let from = null;
      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { if (sock) sock.destroy(); else if (raw) raw.destroy(); } catch {}
        // What came packed is not unpacked any further: 10 KB of it can be 10 MB.
        try { if (from) from.destroy(); } catch {}
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => finish(new Error('timed out')), TIMEOUT_MS);
      this.opts.connect(port, u.hostname, 443, { publicOnly: true }).then((r) => {
        raw = r;
        if (done) { r.destroy(); return; }
        sock = tls.connect({ socket: r, servername: u.hostname, ALPNProtocols: ['http/1.1'], ...(this.opts.ca ? { ca: this.opts.ca } : {}) });
        sock.on('error', finish);
        const headers = { host: u.hostname, 'user-agent': 'Mozilla/5.0', accept, 'accept-encoding': 'gzip', connection: 'close' };
        const req = http.request({ createConnection: () => sock, method: 'GET', path: `${u.pathname}${u.search}`, headers }, (res) => {
          const head = { status: res.statusCode, type: String(res.headers['content-type'] || ''), location: res.headers.location };
          if (res.statusCode !== 200) { finish(null, { ...head, body: Buffer.alloc(0) }); return; }
          const gz = /gzip/i.test(String(res.headers['content-encoding'] || ''));
          from = gz ? res.pipe(zlib.createGunzip()) : res;
          const chunks = []; let size = 0;
          const give = () => finish(null, { ...head, body: Buffer.concat(chunks).subarray(0, max) });
          from.on('data', (c) => {
            if (done) return;
            chunks.push(c); size += c.length;
            // Of a page only its beginning is needed; an icon this large is none.
            if (size > max) { if (part) give(); else finish(new Error('too large')); }
          });
          from.on('end', give);
          from.on('error', finish);
          res.on('error', finish);
          res.on('aborted', () => finish(new Error('cut off')));
        });
        req.on('error', finish);
        req.end();
      }, finish);
    });
  }
}

module.exports = { SiteIcons, pictureType, iconLinks, isName };
