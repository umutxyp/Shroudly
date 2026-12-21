'use strict';

/* Issue #149. An override can make Player ask for a bucket the CDN rejects.
 * Neither a channel name nor a 403 alone says that. Use only a recent Player
 * startup, a matching REG_SZ and two fresh answers from the same CDN. */
const fs = require('fs');
const path = require('path');
const WinReg = require('./win-reg');

const KEY = 'HKCU\\Software\\ROBLOX Corporation\\Environments\\RobloxPlayer\\Channel';
const NAME = 'www.roblox.com';
const BASE = 'https://clientsettingscdn.roblox.com/v2/settings-compressed/application/PCDesktopClient/';
const CHANNEL = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const PLAYER = /_(\d{8}T\d{6}Z)_Player_[a-f0-9]+_last\.log$/i;
const MAX_AGE = 15 * 60000;
const COOLDOWN = 60000;

function parseLog(text) {
  const flag = '[FLog::FlagFetchingStarterModule] ';
  const success = text.lastIndexOf(flag + 'Successfully loaded flags');
  const failure = flag + 'Failed to download or apply critical settings, please check your internet connection. Error info: HTTP 403';
  const error = text.lastIndexOf(failure);
  if (success > error) return { success: true };
  if (error < 0 || /[0-9]/.test(text[error + failure.length])) return null;
  const prefix = '[FLog::Output] settingsUrl: ';
  const at = text.lastIndexOf(prefix);
  if (at < 0 || at > error) return null;
  const url = text.slice(at + prefix.length).split(/\r?\n/, 1)[0];
  if (!url.startsWith(BASE)) return null;
  const m = /^bucket\/([a-z0-9_.-]{1,64})\/([a-f0-9]{64}\.dcz)$/i.exec(url.slice(BASE.length));
  return m && CHANNEL.test(m[1]) ? { channel: m[1], file: m[2] } : null;
}

// Never put the log, URL or registry data in a report. Only read the startup
// section of the newest Player log, excluding Studio and crash handlers.
async function latest(dir, now) {
  let name = '', stamp = '';
  try {
    for (const f of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const match = f.isFile() && PLAYER.exec(f.name);
      if (match && match[1] > stamp) { name = f.name; stamp = match[1]; }
    }
    if (!name) return null;
    const started = Date.parse(stamp.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'));
    if (!Number.isFinite(started) || started > now + 1000 || now - started > MAX_AGE) return null;
    const handle = await fs.promises.open(path.join(dir, name), 'r');
    try {
      const buf = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      const parsed = parseLog(buf.toString('utf8', 0, bytesRead));
      return parsed && { ...parsed, stamp };
    } finally { await handle.close(); }
  } catch { return null; }
}

function invalidBucket(r) {
  if (r.status !== 403 || r.type !== 'application/json' || r.body.length > 4096) return false;
  try {
    const { errors } = JSON.parse(r.body.toString('utf8'));
    return Array.isArray(errors) && errors.length === 1 && errors[0].code === 5 &&
      errors[0].message === 'The bucket name is invalid.';
  } catch { return false; }
}

// Player has the compression dictionary. Check the Zstandard frame boundaries
// without decompressing it or accepting a 200 HTML block page as settings.
function settingsFrame({ status, type, body: b }) {
  if (status !== 200 || type !== 'application/octet-stream' || !Buffer.isBuffer(b) ||
      b.length < 12 || b.readUInt32LE(0) !== 0xfd2fb528) return false;
  const flags = b[4];
  if (flags & 0x18) return false;
  const single = !!(flags & 32);
  let i = 5 + (single ? 0 : 1) + [0, 1, 2, 4][flags & 3] + [single ? 1 : 0, 2, 4, 8][flags >> 6];
  const end = b.length - ((flags & 4) ? 4 : 0);
  let compressed = false;
  while (i + 3 <= end) {
    const h = b.readUIntLE(i, 3);
    const kind = (h >> 1) & 3;
    const size = h >> 3;
    if (kind === 3 || size > 131072) return false;
    if (kind === 2 && size > 0) compressed = true;
    i += 3 + (kind === 1 ? 1 : size);
    if (h & 1) return compressed && i === end;
  }
  return false;
}

async function readChannel(run = WinReg.run) {
  let result;
  try { result = await run(['query', KEY, '/v', NAME]); }
  catch (e) { if (e.code === 1) return null; throw e; }
  const m = /^[ \t]*www\.roblox\.com[ \t]+REG_SZ(?:[ \t]+([a-z0-9_.-]{0,64}))?\r?$/im.exec(result);
  return m && (m[1] || '');
}

// Repair can only select the default. Never persist the previous channel.
async function resetChannel(run = WinReg.run) {
  await run(['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', '', '/f']);
}

class ChannelRepair {
  constructor(d) {
    this.d = d;
    this.latest = d.latest || (() => latest(d.dir, d.now()));
    this.generation = 0;
    this.resetStamp = '';
    this.resumeAt = 0;
  }

  // Listen for Player startup writes, including a Player that exits between
  // process listings. Coalesce bursts and ignore continued play after success.
  start() {
    const d = this.d;
    if (this.watcher || !d.port()) return;
    try {
      this.watcher = fs.watch(d.dir, { persistent: false }, (_, name) => {
        const match = name && PLAYER.exec(name);
        if (!match || match[1] === this.loaded || this.timer) return;
        this.timer = setTimeout(async () => {
          if (this.busy) await this.busy;
          this.timer = null;
          if (this.watcher) this.run();
        }, 1000);
      });
      this.watcher.on('error', () => this.stop());
    } catch { return; } // Player has not been installed yet.
    if (this.busy) this.busy.then(() => { if (this.watcher) this.run(); });
    else this.run();
  }

  stop() {
    this.generation++;
    this.probed = null;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.watcher) this.watcher.close();
    this.watcher = null;
  }

  // Share the in-flight check with a watcher about to restart Player.
  run() {
    if (!this.busy) {
      this.busy = this.check().catch(() => {
        this.d.log('warning', 'Roblox channel: could not verify the settings or complete the reset');
        return false;
      }).finally(() => { this.busy = null; });
    }
    return this.busy;
  }

  async check() {
    const d = this.d;
    const port = d.port();
    if (!port) return false;
    const gen = this.generation;
    const active = () => gen === this.generation && d.port() === port;
    const record = await this.latest();
    if (!record || !active()) return false;
    if (record.success) {
      this.loaded = record.stamp;
      return false;
    }
    const { stamp, channel, file } = record;
    if (stamp === this.resetStamp) return true;
    if (stamp === this.probed && d.now() < this.retry) return false;
    this.probed = stamp;
    this.retry = d.now() + COOLDOWN;
    const value = await d.read();
    if (!value || value.toLowerCase() !== channel.toLowerCase() || !active()) return false;
    if (stamp < this.resetStamp || d.now() < this.resumeAt) {
      d.log('warning', 'Roblox channel: the channel changed again, automatic repair paused');
      return false;
    }
    const bad = await d.get(BASE + 'bucket/' + channel + '/' + file, port);
    if (!invalidBucket(bad) || !active()) return false;
    d.log('warning', 'Roblox channel: the CDN rejected the saved channel');
    const good = await d.get(BASE + file, port);
    if (!active()) return false;
    if (!settingsFrame(good)) {
      d.log('warning', 'Roblox channel: the default settings could not be verified');
      return false;
    }
    const current = await this.latest();
    if (!current || current.stamp !== stamp || current.file !== file || current.channel !== channel) return false;
    if (await d.read() !== value || !active()) return false;
    // Hold only this launch, even if Windows refuses the reset. Never
    // repeat a write when its read-back failed or a launcher overwrote it.
    this.resetStamp = stamp;
    this.resumeAt = d.now() + COOLDOWN;
    try {
      await d.reset();
      if (await d.read() !== '') throw new Error('Reset failed');
      d.log('success', 'Roblox channel: reset to default');
      d.tell('robloxChannelFixed');
    } catch {
      d.log('warning', 'Roblox channel: could not reset the invalid channel');
    }
    return true;
  }
}

module.exports = { ChannelRepair, readChannel, resetChannel, latest, parseLog, invalidBucket, settingsFrame };
