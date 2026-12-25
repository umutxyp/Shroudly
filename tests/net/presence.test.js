'use strict';

/* The live count's ping (electron/presence.js), with Electron's net stood
 * in for: one line of pings however often counting stops and starts, an
 * answer cut in the middle is an error like any other, and the window's
 * switch holds from the moment it is pressed. Also what goes with "Start at
 * sign-in" turned off in Windows itself (electron/shim/login-items.js). */

const fs = require('fs');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');
const { ROOT, sleep, suite } = require('./helpers');

const t = suite('presence');
const sent = [];
let answer = null;   // (request, response emitter) => void
const net = {
  request({ method, url }) {
    const req = new EventEmitter();
    req.setHeader = () => {};
    req.abort = () => { req.aborted = true; };
    req.end = (body) => {
      const r = { method, path: new URL(url).pathname, body: body ? JSON.parse(body) : null };
      sent.push(r);
      const res = new EventEmitter();
      res.statusCode = 200;
      setImmediate(() => { req.emit('response', res); answer(r, res); });
    };
    return req;
  },
};
const load = Module._load;
Module._load = function (id, ...a) { return id === 'electron' ? { net } : load.call(this, id, ...a); };
const Presence = require(path.join(ROOT, 'electron', 'presence.js'));

const reply = (res, v) => { res.emit('data', JSON.stringify(v)); res.emit('end'); };

(async () => {
  // Counting stopped and started again while a ping is on its way.
  const waiting = [];
  answer = (r, res) => { if (r.path === '/v1/ping') waiting.push(res); else reply(res, {}); };
  let count = null;
  const p = new Presence({ onCount: (n) => { count = n; }, where: () => 'TR' });
  p.restart();
  await sleep(30);
  const first = p.id;
  p.leave();
  p.restart();
  await sleep(30);
  t.ok(waiting.length === 2 && p.id !== first, 'a new id for the new counting');
  reply(waiting[0], { online: 5, interval: 60 });
  await sleep(30);
  t.ok(p.timer === null && count === null, 'the answer to the counting that ended is dropped, and it asks for no more');
  reply(waiting[1], { online: 7, interval: 60 });
  await sleep(30);
  const timer = p.timer;
  t.ok(timer && count === 7, 'the new one goes on, with one timer');
  p.leave();
  await sleep(30);
  t.ok(timer._destroyed && sent.filter((s) => s.path === '/v1/leave').length === 2, 'and it ends with counting');

  // An answer cut in the middle.
  let uncaught = null;
  process.once('uncaughtException', (e) => { uncaught = e; });
  answer = (r, res) => { if (r.path !== '/v1/map') { reply(res, { online: 1 }); return; } res.emit('data', '{"countries":'); res.emit('error', new Error('aborted')); };
  p.restart();
  const map = await p.crowd();
  await sleep(30);
  t.ok(map === null && uncaught === null, 'an answer cut in the middle: no map this time, nothing worse');
  p.leave();

  // Protection ended by itself (an antivirus, a crash): nothing more is
  // sent, in the clear least of all; back on, the same id goes on.
  answer = (r, res) => reply(res, { online: 3, interval: 60 });
  let may = true;
  const q = new Presence({ where: () => 'TR', may: () => may });
  q.restart();
  await sleep(30);
  may = false; sent.length = 0;
  await q.refresh();
  t.ok(await q.crowd() === null && !sent.length, 'no protected way: neither the count nor the map is asked for');
  await q._ping();
  t.ok(!sent.length && q.stopped, 'and no ping goes out, the counting ends');
  const same = q.id;
  may = true; q.restart();
  await sleep(30);
  t.ok(sent.length === 1 && sent[0].body.id === same, 'protection back: the same id goes on (another would count this copy twice)');
  q.halt(); sent.length = 0;
  await q.leave();
  t.ok(!sent.length, 'nothing to leave once halted');

  // The switch, and the X the window draws itself (main.js).
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  t.ok(/if \(key === 'shareOnlineCount'\) syncPresence\(\);/.test(main) && /presence\.stopped && presenceWanted\(\)\) presence\.restart\(\)/.test(main),
    '"Count me in the live total" holds at once, while protected too');
  const stop = main.slice(main.indexOf('async function safeStop'));
  t.ok(stop.indexOf('presence.leave(700)') > 0 && stop.indexOf('presence.leave(700)') < stop.indexOf('await engine.stop({ user })') && /may: presenceWanted,/.test(main) &&
    /function broadcastStatus\(active\) \{\n  syncOwnProxy\(\);\n(  \/\/.*\n)*  syncPresence\(\);/.test(main),
  'Stop leaves the count while the protected way is there; an engine that ended takes the count with it');
  t.ok(/ipcMain\.on\('window:close', \(\) => \{ if \(windowAlive\(\)\) mainWindow\.close\(\); \}\);/.test(main),
    'the drawn X does what the system\'s does ("Keep running in the tray")');

  // Windows: turned off in Task Manager, then on again in Shroudly.
  const cp = require('child_process');
  const was = cp.execFileSync;
  const regs = [];
  let approved = '030000004A5B';
  cp.execFileSync = (cmd, args) => {
    regs.push(args.join(' '));
    if (args[0] === 'query' && /StartupApproved/.test(args[1])) { if (!approved) throw new Error('1'); return `    Shroudly    REG_BINARY    ${approved}\r\n`; }
    if (args[0] === 'delete' && /StartupApproved/.test(args[1])) approved = null;
    return '';
  };
  delete require.cache[require.resolve(path.join(ROOT, 'electron', 'shim', 'login-items.js'))];
  const L = require(path.join(ROOT, 'electron', 'shim', 'login-items.js'));
  L._test.winSet({ openAtLogin: true, path: 'C:\\S\\Shroudly.exe', args: ['--autostart'], name: 'Shroudly' });
  t.ok(approved === null && regs.some((r) => /^add HKCU.*Run \/v Shroudly/.test(r)), 'on again in Shroudly: on in Windows too');
  approved = '020000000000'; regs.length = 0;
  L._test.winSet({ openAtLogin: true, path: 'C:\\S\\Shroudly.exe', args: [], name: 'Shroudly' });
  t.ok(approved && !regs.some((r) => r.startsWith('delete')), 'one Windows has on is left as it is');
  cp.execFileSync = was;

  console.log(`presence: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
