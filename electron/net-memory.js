'use strict';

/*
 * What opened sites on each network, kept apart. The techniques the engine
 * learns are kept for the next start (engine-manager.js, learnedTechniques),
 * in one list: the last network's. A laptop that goes between home, school
 * and a phone's hotspot found its way again after every move, and what it
 * learned on one network replaced what worked on the other. So each network
 * has a list of its own beside that one, and the engine is given it as soon
 * as the computer is back on that network: nothing is shown, and nothing is
 * for the user to do.
 *
 * A network is told by its router: the hardware address of the default
 * gateway, else (a mobile modem, a tunnel: none to be seen) the gateway's
 * address and the adapter's name. Only a salted hash of it is written, the
 * salt made on this computer, so the settings file names no network.
 */

const crypto = require('crypto');
const { execFile } = require('child_process');
const { envFor } = require('./win-powershell');

const KEY = 'networkTechniques';
const NETWORKS_MAX = 12;
const SITES_MAX = 150;
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

const HOST = /^[a-z0-9.:-]{1,253}$/i;
const TECHNIQUE = /^[\w.()+-]{1,63}$/;

const run = (cmd, args, ms = 4000) => new Promise((resolve) => {
  try {
    const p = execFile(cmd, args, { timeout: ms, windowsHide: true, env: envFor(cmd) }, (err, out) => resolve(err && !out ? '' : String(out || '')));
    p.on('error', () => resolve(''));
  } catch { resolve(''); }
});

const V4 = '(\\d{1,3}(?:\\.\\d{1,3}){3})';

/* The default gateway in what each system's own tool prints: { ip, dev }.
 * Windows' route.exe is translated, its columns are not: the address and
 * mask of the default route, the gateway, the adapter's address, the metric
 * (the lowest is the one in use). "On-link" (in any language) is no address. */
function parseGateway(platform, text) {
  const s = String(text || '');
  if (platform === 'win32') {
    const rows = [...s.matchAll(new RegExp(`^\\s*0\\.0\\.0\\.0\\s+0\\.0\\.0\\.0\\s+(\\S+)(?:\\s+\\S+)*?\\s+${V4}\\s+(\\d+)\\s*$`, 'gm'))]
      .map((m) => ({ ip: new RegExp(`^${V4}$`).test(m[1]) ? m[1] : '', dev: m[2], metric: Number(m[3]) }))
      .sort((a, b) => a.metric - b.metric);
    return rows.length ? { ip: rows[0].ip, dev: rows[0].dev } : null;
  }
  if (platform === 'darwin') {
    const dev = /^\s*interface:\s*(\S+)/m.exec(s);
    const ip = new RegExp(`^\\s*gateway:\\s*${V4}\\s*$`, 'm').exec(s);
    return dev ? { ip: ip ? ip[1] : '', dev: dev[1] } : null;
  }
  const line = s.split('\n').find((l) => /^default\b/.test(l.trim()));
  if (!line) return null;
  const dev = /\sdev\s+(\S+)/.exec(line);
  const ip = new RegExp(`\\svia\\s+${V4}`).exec(line);
  return dev ? { ip: ip ? ip[1] : '', dev: dev[1] } : null;
}

/* The gateway's hardware address in arp's or ip neigh's output: six pairs,
 * whatever joins them, a pair's leading zero left out by macOS. */
function parseMac(text, ip) {
  const line = String(text || '').split('\n').find((l) => new RegExp(`(^|[^\\d.])${String(ip).replace(/\./g, '\\.')}([^\\d.]|$)`).test(l) && /[0-9a-f]{1,2}([:-][0-9a-f]{1,2}){5}/i.test(l));
  if (!line) return '';
  const m = /[0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5}/i.exec(line);
  const mac = m[0].split(/[:-]/).map((p) => p.padStart(2, '0').toLowerCase()).join(':');
  return /^(00:){5}00$|^(ff:){5}ff$/.test(mac) ? '' : mac;
}

/* The way out of this network: { ip ('' when it leads straight to the
 * adapter), dev }, or null without one. */
async function gatewayNow({ platform = process.platform, exec = run, env = process.env } = {}) {
  if (platform === 'win32') return parseGateway(platform, await exec(`${env.SystemRoot || env.windir || 'C:\\Windows'}\\System32\\route.exe`, ['-4', 'print', '0.0.0.0']));
  if (platform === 'darwin') return parseGateway(platform, await exec('/sbin/route', ['-n', 'get', 'default']));
  for (const ip of ['/sbin/ip', '/usr/sbin/ip', '/bin/ip']) { const gw = parseGateway(platform, await exec(ip, ['-4', 'route', 'show', 'default'])); if (gw) return gw; }
  return null;
}

/* What this network is told by, as text, or '' with no network. */
async function networkMark({ platform = process.platform, exec = run, env = process.env } = {}) {
  const sys = `${env.SystemRoot || env.windir || 'C:\\Windows'}\\System32\\`;
  const gw = await gatewayNow({ platform, exec, env });
  if (!gw) return '';
  if (!gw.ip) return `on ${gw.dev}`;
  let mac = '';
  if (platform === 'win32') mac = parseMac(await exec(`${sys}arp.exe`, ['-a', gw.ip]), gw.ip);
  else if (platform === 'darwin') mac = parseMac(await exec('/usr/sbin/arp', ['-n', gw.ip]), gw.ip);
  else for (const ip of ['/sbin/ip', '/usr/sbin/ip', '/bin/ip']) { mac = parseMac(await exec(ip, ['neigh', 'show', gw.ip]), gw.ip); if (mac) break; }
  // Windows' adapter is given by its own address, which changes: the gateway alone.
  return mac ? `router ${mac}` : `gateway ${gw.ip}${platform === 'win32' ? '' : ` on ${gw.dev}`}`;
}

class NetMemory {
  /* store: the settings; mark(): what the network is told by. */
  constructor(store, { mark = networkMark } = {}) {
    this.store = store;
    this.mark = mark;
    this.key = null;
    this._round = 0;
  }

  _all() {
    const v = this.store && this.store.get(KEY);
    const ok = v && typeof v === 'object' && typeof v.salt === 'string' && v.nets && typeof v.nets === 'object';
    return ok ? { salt: v.salt, nets: { ...v.nets } } : { salt: crypto.randomBytes(16).toString('hex'), nets: {} };
  }

  /* The network is another, or may be: what is learned now belongs to none
   * until it is known again (look). */
  moved() { this._round += 1; this.key = null; }

  /* Which network this is: true once known. The router may not have been
   * spoken to yet right after a move (no hardware address known): looked at
   * once more a moment later. */
  async look({ again = 2500 } = {}) {
    const round = ++this._round;
    let mark = '';
    try { mark = await this.mark(); } catch {}
    if (round !== this._round) return false;
    if (again && !/^router /.test(mark)) {
      await new Promise((r) => { const x = setTimeout(r, again); if (x.unref) x.unref(); });
      if (round !== this._round) return false;
      try { mark = await this.mark() || mark; } catch {}
      if (round !== this._round) return false;
    }
    if (!mark) { this.key = null; return false; }
    const all = this._all();
    this.key = crypto.createHash('sha256').update(`${all.salt} ${mark}`).digest('hex').slice(0, 16);
    if (!this.store.get(KEY)) { try { this.store.set(KEY, all); } catch {} }
    return true;
  }

  /* [host, technique, when], oldest first, for the network this is. */
  entries(now = Date.now()) {
    if (!this.key) return [];
    const sites = this._all().nets[this.key];
    if (!sites || typeof sites !== 'object') return [];
    return Object.entries(sites)
      .filter(([h, v]) => HOST.test(h) && v && TECHNIQUE.test(v.s) && Number.isFinite(v.t) && now - v.t < TTL_MS)
      .map(([h, v]) => [h, v.s, Math.min(v.t, now)])
      .sort((a, b) => a[2] - b[2]);
  }

  remember(host, technique, t = Date.now()) {
    if (!this.key || !HOST.test(host) || !TECHNIQUE.test(technique)) return;
    const all = this._all();
    const keep = this.entries(t).filter(([h]) => h !== host).slice(-(SITES_MAX - 1));
    keep.push([host, technique, t]);
    all.nets[this.key] = Object.fromEntries(keep.map(([h, s, at]) => [h, { s, t: at }]));
    // The networks longest without anything learned make way.
    const last = (k) => Math.max(0, ...Object.values(all.nets[k] || {}).map((v) => Number(v && v.t) || 0));
    const keys = Object.keys(all.nets).sort((a, b) => last(b) - last(a));
    for (const k of keys.slice(NETWORKS_MAX)) delete all.nets[k];
    for (const k of keys) if (now30(t) > last(k)) delete all.nets[k];
    try { this.store.set(KEY, all); } catch {}
  }
}
const now30 = (t) => t - TTL_MS;

module.exports = { NetMemory, networkMark, gatewayNow, parseGateway, parseMac, KEY, NETWORKS_MAX, SITES_MAX };
