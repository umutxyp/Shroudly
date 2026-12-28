'use strict';

/* Electron's net and session, for the Tauri build: the app's own requests
 * (updates, remote settings, the live count, reports) made by Node, going
 * the way a session's proxy says, as Chromium's did:
 *
 *   { mode: 'direct' }                       straight out
 *   { mode: 'system' } (the default)         the computer's proxy settings:
 *                                            a PAC file, an HTTP(S) or SOCKS
 *                                            proxy, or none
 *   { proxyRules: 'socks5://127.0.0.1:N',    Shroudly's engine while protection
 *     proxyBypassRules: '<local>' }          is on (main.js syncOwnProxy)
 *
 * Certificates are checked against the system's own store too (host.rs
 * starts Node with --use-system-ca), as Chromium did. */

const http = require('http');
const https = require('https');
const tls = require('tls');
const netmod = require('net');
const dns = require('dns');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');
const { Readable } = require('stream');
const { URL } = require('url');
const WinReg = require('../win-reg');

// ── proxies ─────────────────────────────────────────────────────────────────

/* "socks5://h:p;https=h:p,direct://" and the like (Chromium's proxyRules):
 * the proxy for a URL's scheme, as a list to try in turn. */
function rulesFor(rules, scheme) {
  const list = [];
  const parse = (s) => {
    s = s.trim();
    if (!s) return null;
    if (/^direct(:\/\/)?$/i.test(s)) return { type: 'direct' };
    const m = s.match(/^(?:(socks5h?|socks4a?|socks|https?):\/\/)?\[?([^\]\s]+?)\]?(?::(\d+))?$/i);
    if (!m) return null;
    const kind = (m[1] || 'http').toLowerCase();
    const type = kind.startsWith('socks') ? 'socks' : kind;
    return { type, host: m[2], port: Number(m[3]) || (type === 'socks' ? 1080 : type === 'https' ? 443 : 80) };
  };
  let any = null;
  for (const part of String(rules).split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && !/^\w+:\/\//.test(part)) {
      const s = part.slice(0, eq).trim().toLowerCase();
      const ps = part.slice(eq + 1).split(',').map(parse).filter(Boolean);
      if (s === scheme) list.push(...ps);
      else if (s === 'socks') any = any || ps.map((p) => ({ ...p, type: 'socks' }));
    } else {
      const ps = part.split(',').map(parse).filter(Boolean);
      if (!any) any = ps;
    }
  }
  return list.length ? list : (any || [{ type: 'direct' }]);
}

function bypassed(host, rules) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  for (let r of String(rules || '').split(/[,;\s]+/)) {
    r = r.trim().toLowerCase();
    if (!r) continue;
    if (r === '<local>') { if (!h.includes('.') || h === 'localhost' || /^127\./.test(h) || h === '::1') return true; continue; }
    if (r === '<-loopback>') continue;
    if (r.includes('/')) { try { const [net, bits] = r.split('/'); if (netmod.isIP(h) && inCidr(h, net, Number(bits))) return true; } catch {} continue; }
    const pat = r.replace(/^\*\./, '.').replace(/^\*/, '');
    if (pat.startsWith('.') ? h.endsWith(pat) || h === pat.slice(1) : h === pat) return true;
    if (r.includes('*') && new RegExp(`^${r.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(h)) return true;
  }
  return false;
}

function inCidr(ip, net, bits) {
  if (netmod.isIPv4(ip) && netmod.isIPv4(net)) {
    const n = (a) => a.split('.').reduce((x, o) => (x << 8) + Number(o), 0) >>> 0;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n(ip) & mask) === (n(net) & mask);
  }
  return false;
}

// ── the computer's own proxy settings ───────────────────────────────────────

const run = (cmd, args, ms = 4000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 1 << 20 }, (e, out) => resolve(e ? '' : String(out)));
});

/* { pac } or { rules, bypass } or { direct: true }; looked at again after
 * 30 seconds at most. */
let sysCache = null;
async function systemSettings() {
  if (sysCache && Date.now() - sysCache.at < 30000) return sysCache.v;
  let v = { direct: true };
  try {
    if (process.platform === 'darwin') v = parseScutil(await run('scutil', ['--proxy']));
    else if (process.platform === 'win32') v = parseWinReg(await WinReg.run(['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { timeout: 4000 }));
    else v = await linuxSettings();
  } catch {}
  sysCache = { at: Date.now(), v };
  return v;
}

function parseScutil(out) {
  const get = (k) => { const m = out.match(new RegExp(`\\b${k}\\s*:\\s*(.+)`)); return m ? m[1].trim() : null; };
  if (get('ProxyAutoConfigEnable') === '1' && get('ProxyAutoConfigURLString')) return { pac: get('ProxyAutoConfigURLString') };
  const ex = [];
  const exm = out.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/);
  if (exm) for (const l of exm[1].split('\n')) { const m = l.match(/:\s*(\S+)/); if (m) ex.push(m[1]); }
  if (get('ExcludeSimpleHostnames') === '1') ex.push('<local>');
  const parts = [];
  if (get('HTTPEnable') === '1' && get('HTTPProxy')) parts.push(`http=${get('HTTPProxy')}:${get('HTTPPort') || 80}`);
  if (get('HTTPSEnable') === '1' && get('HTTPSProxy')) parts.push(`https=${get('HTTPSProxy')}:${get('HTTPSPort') || 443}`);
  if (get('SOCKSEnable') === '1' && get('SOCKSProxy')) parts.push(`socks=socks5://${get('SOCKSProxy')}:${get('SOCKSPort') || 1080}`);
  return parts.length ? { rules: parts.join(';'), bypass: ex.join(',') } : { direct: true };
}

function parseWinReg(out) {
  const get = (k) => { const m = out.match(new RegExp(`^\\s+${k}\\s+REG_\\w+\\s+(.*)$`, 'mi')); return m ? m[1].trim() : null; };
  if (get('AutoConfigURL')) return { pac: get('AutoConfigURL') };
  if (get('ProxyEnable') && Number(get('ProxyEnable')) && get('ProxyServer')) {
    const s = get('ProxyServer');
    const rules = s.includes('=') ? s.split(';').map((p) => p.replace(/^socks=/i, 'socks=socks5://')).join(';') : s;
    return { rules, bypass: String(get('ProxyOverride') || '').replace(/;/g, ',') };
  }
  return { direct: true };
}

async function linuxSettings() {
  const env = process.env;
  const e = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY;
  if (e) return { rules: e.replace(/\/+$/, ''), bypass: env.no_proxy || env.NO_PROXY || '' };
  const gs = (k, key) => run('gsettings', ['get', k, key], 2000).then((s) => s.trim().replace(/^'|'$/g, ''));
  const mode = await gs('org.gnome.system.proxy', 'mode');
  if (mode === 'auto') { const u = await gs('org.gnome.system.proxy', 'autoconfig-url'); if (u) return { pac: u }; }
  if (mode === 'manual') {
    const parts = [];
    for (const [k, s] of [['https', 'https'], ['http', 'http'], ['socks', 'socks']]) {
      const h = await gs(`org.gnome.system.proxy.${k}`, 'host');
      const p = await gs(`org.gnome.system.proxy.${k}`, 'port');
      if (h && p && p !== '0') parts.push(s === 'socks' ? `socks=socks5://${h}:${p}` : `${s}=${h}:${p}`);
    }
    const ign = (await gs('org.gnome.system.proxy', 'ignore-hosts')).replace(/[[\]']/g, '');
    if (parts.length) return { rules: parts.join(';'), bypass: ign };
  }
  return { direct: true };
}

// ── PAC files ───────────────────────────────────────────────────────────────

const PAC_LIB = `
function dnsDomainIs(h, d) { return h.length >= d.length && h.substring(h.length - d.length) === d; }
function isPlainHostName(h) { return h.indexOf('.') < 0; }
function localHostOrDomainIs(h, hd) { return h === hd || (h.indexOf('.') < 0 && hd.indexOf(h + '.') === 0); }
function dnsDomainLevels(h) { return h.split('.').length - 1; }
function shExpMatch(s, p) { return new RegExp('^' + p.replace(/[.+^$(){}|[\\]\\\\]/g, '\\\\$&').replace(/\\*/g, '.*').replace(/\\?/g, '.') + '$').test(s); }
function convert_addr(ip) { var b = ip.split('.'); return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; }
function isInNet(h, pat, mask) { var ip = /^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(h) ? h : dnsResolve(h); if (!ip) return false; return (convert_addr(ip) & convert_addr(mask)) === (convert_addr(pat) & convert_addr(mask)); }
function isResolvable(h) { return !!dnsResolve(h); }
function weekdayRange() { return true; } function dateRange() { return true; } function timeRange() { return true; }
`;

/* What a PAC file may ask, answered from what is written into its world as
 * text before each question (see pacFunction). */
const PAC_HOST = `
var __dns = Object.create(null), __ip = '127.0.0.1';
function dnsResolve(h) { h = String(h); return /^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(h) ? h : (__dns[h] || null); }
function myIpAddress() { return __ip; }
Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false });
`;

function myIp() {
  for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '127.0.0.1';
}

/* A text (or null) as it is written into a program: JSON, without the few
 * characters that are plain in JSON and mean something in code. */
function asCode(x) {
  return JSON.stringify(x === undefined ? null : x)
    .replace(/[<>\u0000-\u001f\u007f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/* A PAC file is a program from somewhere else, and node:vm is no wall: one
 * thing of Node's own that gets in there leads back out to all of Node. Twice
 * a way was found (#183: import<!-- with a line end after it; a rejected
 * promise that the log then looked at), so it no longer runs in Shroudly at
 * all. Each question is asked in a process of its own that has nothing: Node's
 * permission model gives it no files, no programs to start, no native code;
 * before the file is read its environment is emptied (Windows puts the user's
 * name and folders into every new process) and everything that is not
 * JavaScript's own (process, require, fetch) is taken out of its world.
 * There the file runs in a context as before, a second at most, and what
 * comes back is text. The word "import" is written with an escape: the same
 * in a name or a text, and never the keyword.
 * (This function is not called here: its text is what that process runs.) */
function pacRoom(job) {
  const { runInContext, createContext } = require('vm');
  const { exit, stdout } = process;
  const write = stdout.write.bind(stdout);
  const ctx = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  for (const k of Object.keys(process.env)) delete process.env[k];
  const own = new Set(runInContext('Object.getOwnPropertyNames(globalThis)', ctx));
  for (const k of Reflect.ownKeys(globalThis)) if (!own.has(k)) { try { delete globalThis[k]; } catch {} }
  let v;
  try { for (const code of job) v = runInContext(code, ctx, { timeout: 1000 }); } catch { exit(3); }
  if (typeof v !== 'string') v = '';
  write(`=${v.slice(0, 4096)}`, () => exit(0));
}

/* The permission model's name: Node 20 (a distribution's own; the app carries
 * Node 22) knows it as experimental. A Node with neither refuses to start, and
 * the file is not run. */
const PAC_LOCK = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
const PAC_WAIT_MS = 6000;   // for the process as a whole, on a slow computer
function pacAsk(job, room = pacRoom) {
  return new Promise((resolve, reject) => {
    const env = {};
    for (const k of ['SystemRoot', 'LD_LIBRARY_PATH']) if (process.env[k]) env[k] = process.env[k];
    let out = ''; let timer = null; let child = null;
    const done = (ok) => {
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      if (ok && out[0] === '=') resolve(out.slice(1)); else reject(new Error('the proxy file (PAC) could not be run'));
    };
    try {
      child = spawn(process.execPath, [PAC_LOCK, '--disable-proto=delete', '--unhandled-rejections=none', '--max-old-space-size=64', '-'],
        { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch { done(false); return; }
    timer = setTimeout(() => done(false), PAC_WAIT_MS);
    child.on('error', () => done(false));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > 5000) done(false); });
    child.on('close', (code) => done(code === 0));
    child.stdin.end(`'use strict';(${room})(${asCode(job)});`);
  });
}

const PAC_KEEP_MS = 5 * 60 * 1000;
const pacCache = new Map();   // url → { at, fn }
async function pacFunction(url, fetchDirect) {
  const c = pacCache.get(url);
  if (c && Date.now() - c.at < PAC_KEEP_MS) return c.fn;
  const text = String(await fetchDirect(url)).replace(/import/g, '\\u0069mport');
  const resolved = new Map();
  const answers = new Map();   // what was asked → its answer, on its way or here
  const fn = async (u, host) => {
    if (!netmod.isIP(host) && !resolved.has(host)) {
      resolved.set(host, await new Promise((r) => dns.lookup(host, { family: 4 }, (e, a) => r(e ? null : a))));
    }
    const mine = myIp();
    const key = `${mine} ${host} ${u}`;
    if (!answers.has(key)) {
      if (answers.size >= 200) answers.clear();
      const a = pacAsk([
        `${PAC_LIB}${PAC_HOST}__ip = ${asCode(mine)}; __dns[${asCode(String(host))}] = ${asCode(resolved.get(host))};`,
        text,
        `(function (r) { return typeof r === 'string' ? r : ''; })(FindProxyForURL(${asCode(String(u))}, ${asCode(String(host))}))`,
      ]);
      answers.set(key, a);
      a.catch(() => { if (answers.get(key) === a) answers.delete(key); });
    }
    return (await answers.get(key)) || 'DIRECT';
  };
  pacCache.set(url, { at: Date.now(), fn });
  return fn;
}

/* "PROXY h:p; SOCKS5 h:p; DIRECT" → a list to try in turn. */
function pacResult(s) {
  return String(s).split(';').map((p) => p.trim()).filter(Boolean).map((p) => {
    const [kind, hp] = p.split(/\s+/);
    if (/^direct$/i.test(kind)) return { type: 'direct' };
    const m = String(hp || '').match(/^\[?([^\]]+?)\]?:(\d+)$/);
    if (!m) return null;
    const k = kind.toUpperCase();
    return { type: k.startsWith('SOCKS') ? 'socks' : k === 'HTTPS' ? 'https' : 'http', host: m[1], port: Number(m[2]) };
  }).filter(Boolean);
}

// ── sessions ────────────────────────────────────────────────────────────────

class Session extends EventEmitter {
  constructor(partition) {
    super();
    this.partition = partition;
    this.proxy = { mode: 'system' };
    this.closed = false;
  }
  async setProxy(cfg) { this.proxy = cfg && typeof cfg === 'object' ? { ...cfg } : { mode: 'system' }; this.emit('proxy-changed'); }
  async closeAllConnections() {}
  async clearCache() {}
  async clearStorageData() {}
  async clearHostResolverCache() {}
  async forceReloadProxyConfig() { sysCache = null; pacCache.clear(); }
  setPermissionRequestHandler() {}
  setPermissionCheckHandler() {}
  setSpellCheckerEnabled() {}
  setUserAgent(ua) { this.userAgent = ua; }
  getUserAgent() { return this.userAgent || `Shroudly/${process.env.SHROUDLY_VERSION || ''}`; }
  get webRequest() { return { onBeforeRequest() {}, onBeforeSendHeaders() {}, onHeadersReceived() {}, onCompleted() {}, onErrorOccurred() {} }; }
  get cookies() { return { get: async () => [], set: async () => {}, remove: async () => {}, flushStore: async () => {} }; }

  /* The proxies to try for a URL, in order. */
  async route(url) {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const p = this.proxy || {};
    if (p.mode === 'direct') return [{ type: 'direct' }];
    if (p.proxyRules) return bypassed(host, p.proxyBypassRules) ? [{ type: 'direct' }] : rulesFor(p.proxyRules, u.protocol.replace(':', ''));
    if (p.pacScript) { const fn = await pacFunction(p.pacScript, fetchDirectText); return pacResult(await fn(url, host)); }
    const sys = await systemSettings();
    if (sys.pac) {
      try { const fn = await pacFunction(sys.pac, fetchDirectText); return pacResult(await fn(url, host)); } catch { return [{ type: 'direct' }]; }
    }
    if (sys.rules) return bypassed(host, sys.bypass) ? [{ type: 'direct' }] : rulesFor(sys.rules, u.protocol.replace(':', ''));
    return [{ type: 'direct' }];
  }

  async resolveProxy(url) {
    const r = await this.route(url);
    return r.map((p) => (p.type === 'direct' ? 'DIRECT' : `${p.type === 'socks' ? 'SOCKS5' : p.type === 'https' ? 'HTTPS' : 'PROXY'} ${p.host}:${p.port}`)).join('; ');
  }
}

const sessions = new Map();
const defaultSession = new Session('');
const session = {
  get defaultSession() { return defaultSession; },
  fromPartition(name, _opts) {
    if (!name) return defaultSession;
    if (!sessions.has(name)) sessions.set(name, new Session(name));
    return sessions.get(name);
  },
};

// ── connecting through a proxy ──────────────────────────────────────────────

function socksConnect(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const s = netmod.connect({ host: proxy.host, port: proxy.port });
    const fail = (e) => { s.destroy(); reject(e instanceof Error ? e : new Error(String(e))); };
    // Closed without an error or an answer: no timeout comes after that, and
    // the request would wait for ever.
    const closed = () => fail(new Error('the proxy closed the connection'));
    s.setTimeout(timeoutMs, () => fail(new Error('the proxy did not answer')));
    s.once('error', fail);
    s.once('close', closed);
    let st = 0;
    let buf = Buffer.alloc(0);
    s.once('connect', () => s.write(Buffer.from([5, 1, 0])));
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (st === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) { fail(new Error('the SOCKS proxy refused')); return; }
        buf = buf.subarray(2);
        const h = Buffer.from(host);
        let addr;
        if (netmod.isIPv4(host)) addr = Buffer.from([1, ...host.split('.').map(Number)]);
        else if (netmod.isIPv6(host)) { const b = Buffer.alloc(17); b[0] = 4; const full = expand6(host); for (let i = 0; i < 8; i++) b.writeUInt16BE(parseInt(full[i], 16), 1 + i * 2); addr = b; }
        else addr = Buffer.concat([Buffer.from([3, h.length]), h]);
        const p = Buffer.alloc(2); p.writeUInt16BE(port, 0);
        s.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, p]));
        st = 1;
      }
      if (st === 1) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) { fail(new Error(`the SOCKS proxy could not connect (${buf[1]})`)); return; }
        const need = buf[3] === 1 ? 10 : buf[3] === 4 ? 22 : 7 + buf[4];
        if (buf.length < need) return;
        s.removeListener('data', onData);
        s.removeListener('error', fail);
        s.removeListener('close', closed);
        s.setTimeout(0);
        const rest = buf.subarray(need);
        if (rest.length) s.unshift(rest);
        resolve(s);
      }
    };
    s.on('data', onData);
  });
}

function expand6(a) {
  const [l, r] = a.split('::');
  const L = l ? l.split(':') : [];
  const R = r !== undefined && r ? r.split(':') : [];
  return [...L, ...Array(8 - L.length - R.length).fill('0'), ...R];
}

function connectProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const opts = { host: proxy.host, port: proxy.port };
    const s = proxy.type === 'https' ? tls.connect({ ...opts, servername: netmod.isIP(proxy.host) ? undefined : proxy.host }) : netmod.connect(opts);
    const fail = (e) => { s.destroy(); reject(e); };
    const closed = () => fail(new Error('the proxy closed the connection'));
    s.setTimeout(timeoutMs, () => fail(new Error('the proxy did not answer')));
    s.once('error', fail);
    s.once('close', closed);
    s.once(proxy.type === 'https' ? 'secureConnect' : 'connect', () => {
      s.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
    });
    let buf = '';
    const onData = (d) => {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) { if (buf.length > 16384) fail(new Error('the proxy said too much')); return; }
      s.removeListener('data', onData);
      s.removeListener('error', fail);
      s.removeListener('close', closed);
      s.setTimeout(0);
      if (!/^HTTP\/1\.[01] 2\d\d/.test(buf)) { fail(new Error(`the proxy refused: ${buf.split('\r\n')[0]}`)); return; }
      const rest = Buffer.from(buf.slice(end + 4), 'latin1');
      if (rest.length) s.unshift(rest);
      resolve(s);
    };
    s.on('data', onData);
  });
}

/* A socket to host:port the way `proxy` says, TLS on top for https. */
async function openSocket(proxy, u, timeoutMs) {
  const secure = u.protocol === 'https:';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || (secure ? 443 : 80);
  let raw = null;
  if (proxy.type === 'socks') raw = await socksConnect(proxy, host, port, timeoutMs);
  else if (proxy.type !== 'direct' && secure) raw = await connectProxy(proxy, host, port, timeoutMs);
  if (!secure) return raw;   // null: http.request connects itself (direct, or an HTTP proxy below)
  return new Promise((resolve, reject) => {
    const t = tls.connect({ socket: raw || undefined, host: raw ? undefined : host, port: raw ? undefined : port, servername: netmod.isIP(host) ? undefined : host, ALPNProtocols: ['http/1.1'] });
    t.setTimeout(timeoutMs, () => { t.destroy(); reject(new Error('the connection timed out')); });
    t.once('secureConnect', () => { t.setTimeout(0); resolve(t); });
    t.once('error', reject);
  });
}

async function fetchDirectText(url) {
  const r = await doRequest({ url, method: 'GET', headers: {}, proxies: [{ type: 'direct' }], redirect: 'follow' });
  return new Promise((resolve, reject) => {
    let t = '';
    r.res.setEncoding('utf8');
    r.res.on('data', (d) => { t += d; if (t.length > 1 << 20) r.res.destroy(new Error('too large')); });
    r.res.on('end', () => resolve(t));
    r.res.on('error', reject);
  });
}

/* One request, the proxies tried in turn until one connects. */
async function doRequest({ url, method, headers, body, proxies, timeoutMs = 30000, signal }) {
  let last;
  for (const proxy of proxies) {
    try {
      const u = new URL(url);
      const secure = u.protocol === 'https:';
      const sock = await openSocket(proxy, u, timeoutMs);
      const viaHttpProxy = !secure && proxy.type !== 'direct' && proxy.type !== 'socks';
      const opts = {
        method,
        headers: { ...headers },
        signal,
        ...(viaHttpProxy ? { host: proxy.host, port: proxy.port, path: u.href } : { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (secure ? 443 : 80), path: `${u.pathname}${u.search}` }),
      };
      if (!opts.headers.host && !opts.headers.Host) opts.headers.Host = u.host;
      // A socket of our own goes in through createConnection, and only
      // without `agent: false`: with it Node makes an agent of its own,
      // which ignores createConnection and dials the host itself, in plain
      // HTTP even for an https URL (the server hangs up).
      if (sock) opts.createConnection = () => sock;
      else opts.agent = false;
      const req = (secure && !sock ? https : http).request(opts);
      return await new Promise((resolve, reject) => {
        req.once('response', (res) => resolve({ req, res }));
        req.once('error', reject);
        req.setTimeout(timeoutMs, () => req.destroy(new Error('the request timed out')));
        if (body && body.length) req.write(body);
        req.end();
      });
    } catch (e) { last = e; if (signal && signal.aborted) break; }
  }
  throw last || new Error('no way to connect');
}

// ── net.request ─────────────────────────────────────────────────────────────

/* A readable stream, as Electron's is: the update downloads (ours on macOS,
 * electron-updater's elsewhere) and the Roblox installer write the body with
 * res.pipe(file). As a bare EventEmitter it had no pipe, and from 2.6.97 to
 * 2.6.99 no Tauri copy could download an update ("could not be downloaded"
 * at every try). The body is passed on as it comes, with back pressure. */
class IncomingMessage extends Readable {
  constructor(res) {
    super();
    this._res = res;
    this.statusCode = res.statusCode;
    this.statusMessage = res.statusMessage;
    this.headers = res.headers;
    this.rawHeaders = res.rawHeaders;
    this.httpVersion = res.httpVersion;
    res.on('data', (d) => { if (!this.push(d)) res.pause(); });
    res.on('end', () => this.push(null));
    res.on('aborted', () => this.emit('aborted'));
    res.on('error', (e) => this.destroy(e));
  }
  _read() { this._res.resume(); }
}

class ClientRequest extends EventEmitter {
  constructor(options) {
    super();
    const o = typeof options === 'string' ? { url: options } : { ...options };
    this.url = o.url || `${o.protocol || 'https:'}//${o.hostname || o.host}${o.port ? `:${o.port}` : ''}${o.path || '/'}`;
    this.method = (o.method || 'GET').toUpperCase();
    this.session = o.session || (o.partition ? session.fromPartition(o.partition) : defaultSession);
    this.redirect = o.redirect || 'follow';
    this.headers = {};
    for (const [k, v] of Object.entries(o.headers || {})) this.headers[k.toLowerCase()] = v;
    this.chunks = [];
    this.ac = new AbortController();
    this.done = false;
    this.redirects = 0;
  }
  setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v); }
  getHeader(k) { return this.headers[String(k).toLowerCase()]; }
  removeHeader(k) { delete this.headers[String(k).toLowerCase()]; }
  write(chunk, enc) { if (chunk != null) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), enc)); return true; }
  end(chunk, enc, cb) {
    if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
    if (typeof enc === 'function') { cb = enc; enc = undefined; }
    if (chunk != null) this.write(chunk, enc);
    this.emit('finish');
    if (cb) cb();
    this._go(this.url, this.method, Buffer.concat(this.chunks)).catch((e) => this._fail(e));
    return this;
  }
  abort() {
    if (this.done) return;
    this.done = true;
    this.ac.abort();
    if (this._live) { try { this._live.req.destroy(); } catch {} }
    this.emit('abort');
    this.emit('close');
  }
  followRedirect() { this._follow = true; }
  _fail(e) {
    if (this.done) return;
    this.done = true;
    this.emit('error', e instanceof Error ? e : new Error(String(e)));
    this.emit('close');
  }
  async _go(url, method, body) {
    if (this.done) return;
    const proxies = await this.session.route(url);
    const headers = { 'user-agent': this.headers['user-agent'] || `Shroudly/${process.env.SHROUDLY_VERSION || ''}`, accept: '*/*', ...this.headers };
    // Sent on by a redirect: the new place's own name, and nothing said about
    // a body that is no longer sent.
    if (this.redirects) delete headers.host;
    if (body.length) headers['content-length'] = String(body.length);
    else if (this.redirects) { delete headers['content-length']; delete headers['content-type']; }
    const r = await doRequest({ url, method, headers, body, proxies, signal: this.ac.signal });
    if (this.done) { r.req.destroy(); return; }
    this._live = r;
    const loc = r.res.headers.location;
    if (loc && [301, 302, 303, 307, 308].includes(r.res.statusCode)) {
      const next = new URL(loc, url).href;
      if (this.redirect === 'error') { r.res.resume(); this._fail(new Error('redirect')); return; }
      if (this.redirect === 'manual') {
        this._follow = false;
        this.emit('redirect', r.res.statusCode, method, next, r.res.headers);
        if (!this._follow) { r.res.resume(); this.abort(); return; }
      } else this.emit('redirect', r.res.statusCode, method, next, r.res.headers);
      r.res.resume();
      if (++this.redirects > 20) { this._fail(new Error('too many redirects')); return; }
      const keep = r.res.statusCode === 307 || r.res.statusCode === 308;
      await this._go(next, keep ? method : (method === 'HEAD' ? 'HEAD' : 'GET'), keep ? body : Buffer.alloc(0));
      return;
    }
    const msg = new IncomingMessage(r.res);
    r.res.on('end', () => { if (!this.done) { this.done = true; this.emit('close'); } });
    this.emit('response', msg);
  }
}

function request(o) { return new ClientRequest(o); }

/* net.fetch: a WHATWG Response, made over net.request. */
function fetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  return new Promise((resolve, reject) => {
    const req = request({ url, method: init.method || 'GET', session: init.session, redirect: init.redirect || 'follow', headers: init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers });
    if (init.signal) init.signal.addEventListener('abort', () => { req.abort(); reject(new Error('aborted')); });
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(Buffer.from(d)));
      res.on('end', () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) h.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(init.body);
  });
}

function isOnline() {
  return Object.values(os.networkInterfaces()).some((l) => (l || []).some((a) => !a.internal));
}

const net = { request, fetch, isOnline, get online() { return isOnline(); }, ClientRequest, IncomingMessage };

module.exports = { net, session, Session, _test: { rulesFor, bypassed, parseScutil, parseWinReg, pacResult, pacFunction, pacAsk, pacRoom } };
