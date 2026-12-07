'use strict';

/* The app's end of the line to the window shell (tauri/src/bridge.rs):
 * requests answered later (ask), requests waited for (askSync, for
 * Electron's synchronous calls), requests that need no answer (tell), and
 * what the shell reports (events). Started by the shim before main.js loads,
 * from SHROUDLY_BRIDGE_* in the environment, which are then taken out of it
 * so that nothing the app starts inherits the key; without them (a job with
 * no window) nothing is connected and every request fails.
 *
 * Every request goes out on the request pipe, written with plain blocking
 * file calls; the answer to a synchronous one is read back the same way
 * from the answer pipe, on this thread, while everything else (answers to
 * the others, the shell's events) comes in over a TCP connection the event
 * loop reads. So a synchronous call needs no second JavaScript thread: a
 * worker kept for it cost about 14 MB for as long as Shroudly ran. One pipe
 * for every request keeps them in the order they were made. */

const fs = require('fs');
const net = require('net');
const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');

const SYNC_WAIT_MS = 10000;
// SHROUDLY_LINK_TRACE=1: every message on the line, on stderr (development).
const TRACE = process.env.SHROUDLY_LINK_TRACE === '1';
// What a line is (ev, type, op, re) goes first, so cutting a long line keeps it.
const head = (m) => (m && typeof m === 'object' && !Array.isArray(m))
  ? { ...('ev' in m && { ev: m.ev }), ...('type' in m && { type: m.type }), ...('op' in m && { op: m.op }), ...('re' in m && { re: m.re }), ...m }
  : m;
const trace = (dir, m) => { if (TRACE) process.stderr.write(`[link ${dir}] ${JSON.stringify(head(m)).slice(0, 300)} @${Date.now() % 1e6}\n`); };
const ENV = ['SHROUDLY_BRIDGE_PORT', 'SHROUDLY_BRIDGE_KEY', 'SHROUDLY_BRIDGE_REQUESTS', 'SHROUDLY_BRIDGE_ANSWERS'];

class Link extends EventEmitter {
  constructor() {
    super();
    this.up = false;
    this.pending = new Map();
    this.next = 1;
    this.req = null;       // the request pipe (write)
    this.ans = null;       // the answer pipe (read)
    this.ansBuf = '';
    this.ansText = new StringDecoder('utf8');
    this.sock = null;
  }

  /* From the environment (and out of it). */
  startFromEnv(env = process.env) {
    const o = { port: env.SHROUDLY_BRIDGE_PORT, key: env.SHROUDLY_BRIDGE_KEY, requests: env.SHROUDLY_BRIDGE_REQUESTS, answers: env.SHROUDLY_BRIDGE_ANSWERS };
    for (const k of ENV) delete env[k];
    return this.start(o);
  }

  start({ port, key, requests, answers }) {
    if (!port || !key || !requests || !answers) return false;
    // The pipes first, in the order the shell opens its ends (bridge.rs);
    // the key goes first on both lines. Opened as they are, never created
    // (a named pipe on Windows takes nothing else).
    this.req = fs.openSync(requests, fs.constants.O_WRONLY);
    this.ans = fs.openSync(answers, fs.constants.O_RDONLY);
    this._write({ key });
    const sock = net.connect({ host: '127.0.0.1', port: Number(port) });
    this.sock = sock;
    sock.setNoDelay(true);
    sock.write(`${JSON.stringify({ key })}\n`);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line) this._in(line);
      }
    });
    sock.on('close', () => { trace('tcp-closed', {}); this._down(); });
    sock.on('error', (e) => { trace('tcp-error', { code: e.code }); });
    // The line keeps nothing alive by itself (main.js keeps the app running).
    sock.unref();
    this.up = true;
    return true;
  }

  _in(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    trace('in', m);
    if (m.re != null) {
      const p = this.pending.get(m.re);
      if (!p) return;
      this.pending.delete(m.re);
      if (m.ok) p.resolve(m.v); else p.reject(new Error(m.err || 'failed'));
    } else if (m.ev) this.emit('event', m);
  }

  _down() {
    trace('down', {});
    if (!this.up) return;
    this.up = false;
    for (const fd of [this.req, this.ans]) { try { if (fd !== null) fs.closeSync(fd); } catch {} }
    this.req = null; this.ans = null;
    for (const p of this.pending.values()) p.reject(new Error('the window shell is gone'));
    this.pending.clear();
    this.emit('down');
  }

  /* One line on the request pipe; the shell gone means down. */
  _write(m) {
    const b = Buffer.from(`${JSON.stringify(m)}\n`, 'utf8');
    try {
      let off = 0;
      while (off < b.length) off += fs.writeSync(this.req, b, off, b.length - off);
      return true;
    } catch (e) {
      trace('write-failed', { code: e.code });
      setImmediate(() => this._down());
      return false;
    }
  }

  ask(op, args = {}) {
    if (!this.up) return Promise.reject(new Error('no window shell'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      trace('out', { id, op });
      if (!this._write({ ...args, id, op })) { this.pending.delete(id); reject(new Error('the window shell is gone')); }
    });
  }

  tell(op, args = {}) {
    if (!this.up) return;
    trace('out', { id: 0, op });
    this._write({ ...args, id: 0, op });
  }

  /* Waits for the answer (Electron's synchronous calls), reading the answer
   * pipe on this thread. Throws when the shell is gone (its end of the pipe
   * closes with it). The shell answers every request it reads, an error
   * included; waitMs is checked between reads. */
  askSync(op, args = {}, waitMs = SYNC_WAIT_MS) {
    if (!this.up) throw new Error('no window shell');
    const id = this.next++;
    trace('out-sync', { id, op });
    if (!this._write({ ...args, id, op, sync: true })) throw new Error('the window shell is gone');
    const deadline = Date.now() + waitMs;
    const chunk = Buffer.alloc(65536);
    for (;;) {
      let i;
      while ((i = this.ansBuf.indexOf('\n')) >= 0) {
        const line = this.ansBuf.slice(0, i);
        this.ansBuf = this.ansBuf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.re !== id) continue;   // an answer whose asker gave up
        trace('in-sync', m);
        if (!m.ok) throw new Error(m.err || 'failed');
        return m.v;
      }
      if (Date.now() > deadline) throw new Error(`the window shell did not answer ${op}`);
      let n;
      try { n = fs.readSync(this.ans, chunk, 0, chunk.length, null); } catch (e) {
        if (e.code === 'EAGAIN') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); continue; }
        trace('sync-read-failed', { op, code: e.code, msg: e.message });
        setImmediate(() => this._down());
        throw new Error('the window shell is gone');
      }
      if (n === 0) { trace('sync-read-eof', { op }); setImmediate(() => this._down()); throw new Error('the window shell is gone'); }
      this.ansBuf += this.ansText.write(chunk.subarray(0, n));
    }
  }

  /* A request from the shell that wants an answer (an event with an rid). */
  answer(rid, ok, v) {
    if (!rid) return;
    this.tell('ipc.reply', ok ? { rid, ok: true, v: v === undefined ? null : v } : { rid, ok: false, err: String((v && v.message) || v || 'failed') });
  }
}

module.exports = new Link();
module.exports.Link = Link;
