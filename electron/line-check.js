'use strict';

/*
 * "Check my connection" (Settings): one press, about ten seconds, and the
 * user knows where the trouble is: between this computer and the modem, on
 * the provider's line, in voice and calls (UDP), or with the sites people
 * miss most, which Shroudly then opens anyway.
 *
 * Measured straight from this computer, without Shroudly: what it cannot
 * change (a weak Wi-Fi, a line that loses packets) must not be looked for in
 * it, and the other way round. Little is sent: a few pings, one question
 * each to public servers that are there for that, and a first handshake with
 * each site. Nothing is downloaded, and nothing is sent to us.
 *
 * Found on the way: a service blocked here is a service the autopilot acts
 * on (main.js asks it to look again), so the check does not only tell.
 */

const crypto = require('crypto');
const dgram = require('dgram');
const dns = require('dns');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

const WIN = process.platform === 'win32';
const COUNT = WIN ? 10 : 20;     // Windows' ping waits a second between two
const PING_MS = 16000;
const FAR = ['1.1.1.1', '8.8.8.8'];
const STUN = [['stun.cloudflare.com', 3478], ['stun.l.google.com', 19302], ['stun.nextcloud.com', 443]];
const SERVICES = [['discord', 'discord.com'], ['roblox', 'www.roblox.com'], ['youtube', 'www.youtube.com'], ['instagram', 'www.instagram.com']];

/* What "slow" and "losing" mean. A line far from everything has 200 ms and
 * is fine; one that swings by more than this is felt in every call. */
const LIMITS = { modemMs: 60, loss: 8, jitter: 35, ms: 350 };

/* The round trips in ping's output, in any language: on Windows the time
 * stands right before the TTL ("time=12ms TTL=57", "Zeit<1ms TTL=64",
 * "время=12мс TTL=57"), elsewhere after it ("ttl=57 time=12.3 ms"). */
function parsePing(out) {
  const times = [];
  for (const line of String(out || '').split(/\r?\n/)) {
    if (!/ttl[=:]\d+/i.test(line)) continue;
    const m = /[=<]\s*(\d+(?:[.,]\d+)?)\s*[^\d\s=<]{1,8}\s+TTL[=:]/i.exec(line) || /ttl[=:]\d+.*?[=<]\s*(\d+(?:[.,]\d+)?)/i.exec(line);
    if (m) times.push(Number(m[1].replace(',', '.')));
  }
  return times;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
/* { ms, jitter, loss } of the round trips that came back out of `sent`. */
function sum(times, sent) {
  if (!times.length) return null;
  let swing = 0;
  for (let i = 1; i < times.length; i++) swing += Math.abs(times[i] - times[i - 1]);
  const r = (n) => (n < 10 ? Math.round(n * 10) / 10 : Math.round(n));
  return { ms: r(median(times)), jitter: r(times.length > 1 ? swing / (times.length - 1) : 0), loss: Math.max(0, Math.round((100 * (sent - times.length)) / sent)) };
}

function ping(ip, count = COUNT) {
  const sys = (p) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', p);
  const [cmd, args] = WIN ? [sys('ping.exe'), ['-n', String(count), '-w', '1000', ip]]
    : process.platform === 'darwin' ? ['/sbin/ping', ['-c', String(count), '-i', '0.25', '-W', '1000', ip]]
      : ['ping', ['-c', String(count), '-i', '0.25', '-W', '1', ip]];
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: PING_MS, windowsHide: true, encoding: 'latin1', env: WIN ? process.env : { ...process.env, LC_ALL: 'C' } }, (_e, out) => resolve(sum(parsePing(out), count)));
    } catch { resolve(null); }
  });
}

/* Where pings are not let through (many offices, some providers): the time
 * a connection takes to be accepted. */
async function knock(ip, port = 443, count = 10) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const t0 = process.hrtime.bigint();
    const ok = await new Promise((resolve) => {
      const s = net.connect({ host: ip, port });
      const end = (v) => { clearTimeout(t); s.destroy(); resolve(v); };
      const t = setTimeout(() => end(false), 1000);
      s.once('connect', () => end(true)); s.once('error', (e) => end(e.code === 'ECONNREFUSED'));
    });
    if (ok) times.push(Number(process.hrtime.bigint() - t0) / 1e6);
    else if (i === 2 && !times.length) return null;
  }
  return sum(times, count);
}

/* Does UDP get out and back? A STUN question, as every call app asks one
 * before it talks. Resolves the round trip in ms, or null. */
function voice({ servers = STUN, ms = 3000, lookup = (h, cb) => dns.lookup(h, { family: 4 }, cb) } = {}) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const asked = new Map();
    const end = (v) => { clearTimeout(t); clearInterval(again); try { s.close(); } catch {} resolve(v); };
    const t = setTimeout(() => end(null), ms);
    const to = [];
    const ask = () => {
      for (const [ip, port] of to) {
        const id = crypto.randomBytes(12);
        asked.set(id.toString('hex'), process.hrtime.bigint());
        s.send(Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]), port, ip, () => {});
      }
    };
    const again = setInterval(ask, 700);
    s.on('error', () => {});
    s.on('message', (m) => {
      if (m.length < 20 || m.readUInt16BE(0) !== 0x0101) return;
      const at = asked.get(m.subarray(8, 20).toString('hex'));
      if (at) end(Math.round(Number(process.hrtime.bigint() - at) / 1e6));
    });
    for (const [host, port] of servers) lookup(host, (e, ip) => { if (!e && ip) { to.push([ip, port]); ask(); } });
  });
}

/* The one sentence: where the trouble is. */
function verdict(r) {
  const bad = (x) => x && (x.loss >= LIMITS.loss || x.jitter > LIMITS.jitter || x.ms > LIMITS.ms);
  if (!r.net && !r.services.some((s) => s.state === 'open' || s.state === 'helped')) return 'offline';
  if (r.modem && (r.modem.ms > LIMITS.modemMs || r.modem.loss >= LIMITS.loss || r.modem.jitter > LIMITS.jitter)) return 'modem';
  if (bad(r.net)) return 'line';
  if (r.voice === null) return 'voice';
  return 'good';
}

/* gateway(): the modem's address, or ''. blocked(host): blockcheck's answer.
 * dns(): ms of one answer from encrypted DNS, null when none came, or
 * undefined while protection is off. The rest stand in for the network in
 * the tests. */
async function check({ gateway = async () => '', blocked, dns: ask = async () => undefined, pingTo = ping, knockOn = knock, stun = voice, services = SERVICES } = {}) {
  const far = async () => {
    const got = (await Promise.all(FAR.map((ip) => pingTo(ip)))).filter(Boolean).sort((a, b) => a.loss - b.loss || a.ms - b.ms);
    return got[0] || knockOn(FAR[0]);
  };
  const safe = (p, none) => Promise.resolve(p).catch(() => none);
  const [modem, outside, dnsMs, udp, list] = await Promise.all([
    safe(gateway().then((ip) => (ip ? pingTo(ip) : null)), null),
    safe(far(), null),
    safe(ask(), null),
    safe(stun(), null),
    Promise.all(services.map(async ([id, host]) => {
      const b = await safe(blocked(host), null);
      // 'down': neither way; 'unknown': protection is off, so only the
      // straight way was tried.
      const state = !b ? 'unknown' : b.blocked ? 'helped' : !b.unknown ? 'open' : /engine not running/.test(b.detail || '') ? 'blocked' : 'down';
      return { id, state };
    })),
  ]);
  const r = { modem, net: outside, dns: dnsMs, voice: udp, services: list };
  return { ...r, verdict: verdict(r) };
}

module.exports = { check, parsePing, sum, verdict, voice, knock, ping, LIMITS };
