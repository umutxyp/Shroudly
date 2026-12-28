'use strict';

/* The Connections list in the desktop app (electron/engine-manager.js,
 * system-hosts.js; issue #74), with a stand-in for the engine's stdin and
 * its lines: CONNS asked and answered, the user's blocks kept and sent to the
 * running engine, sent again after a start, and Shroudly's own names known. */

const EngineManager = require('../../electron/engine-manager');
const SystemHosts = require('../../electron/system-hosts');
const H = require('./helpers');

const t = H.suite('conns-manager');
const mem = {};
const store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; }, delete: (k) => { delete mem[k]; } };

(async () => {
  const em = new EngineManager(store, {});
  const sent = [];
  em.proc = { stdin: { writable: true, write: (s) => { sent.push(...s.split('\n').filter(Boolean)); return true; } } };

  // The list: CONNS goes out, the rows come back until conns_end.
  const p = em.connsList();
  t.ok(sent.at(-1) === 'CONNS', 'CONNS asked of the engine');
  em._onLine(JSON.stringify({ type: 'conn', host: 'a.example', active: 1, conns: 2, up: 10, down: 20, route: 'tor', blocked: 0, refused: 0, ago: 5 }));
  em._onLine(JSON.stringify({ type: 'conn', host: 'b.example', active: 0, conns: 1, up: 1, down: 2, route: 'direct', blocked: 1, refused: 3, ago: 9 }));
  em._onLine(JSON.stringify({ type: 'conns_end', n: 2 }));
  const rows = await p;
  t.ok(rows.length === 2 && rows[0].route === 'tor' && rows[1].refused === 3, 'the rows come back as the engine gave them');

  // Not answered: an empty list, not a wait forever.
  const late = await em.connsList(200);
  t.ok(Array.isArray(late) && late.length === 0, 'an engine that does not answer: an empty list in time');

  // Blocks: kept, and into the running engine at once.
  let r = em.setBlocked('Tracker.Example.', true);
  t.ok(r.ok && sent.at(-1) === 'BLOCK tracker.example' && mem.userBlocked.includes('tracker.example'), 'a block is kept and sent at once (name made lower case, no trailing dot)');
  em.setBlocked('x.example', true);
  r = em.setBlocked('x.example', false);
  t.ok(r.ok && sent.at(-1) === 'UNBLOCK x.example' && !mem.userBlocked.includes('x.example'), 'allowed again: dropped and sent');
  t.ok(!em.setBlocked('bad name;rm', true).ok, 'a malformed name is refused');

  // A new engine: the blocks again, after BLOCK-CLEAR.
  sent.length = 0;
  em._applyBlocks();
  t.ok(sent[0] === 'BLOCK-CLEAR' && sent.includes('BLOCK tracker.example'), 'after a start the blocks are given to the engine again');

  // Through Tor (a site that turns the user's country away itself): kept,
  // sent at once, taken back, given again after a start.
  r = em.setTorSite('Geo.Example.', true);
  t.ok(r.ok && sent.at(-1) === 'TOR geo.example' && mem.torSites.includes('geo.example'), 'a site sent through Tor is kept and sent at once');
  em.setTorSite('other.example', true);
  r = em.setTorSite('other.example', false);
  t.ok(r.ok && sent.at(-1) === 'UNTOR other.example' && !mem.torSites.includes('other.example'), 'back the usual way: dropped and sent');
  t.ok(!em.setTorSite('bad name;rm', true).ok, 'a malformed name is refused');
  sent.length = 0;
  em._applyTorSites();
  t.ok(sent[0] === 'TOR-CLEAR' && sent.includes('TOR geo.example'), 'after a start the Tor sites are given to the engine again');

  // Any program of this computer, whole (core/src/appof.h): the ones seen,
  // Shroudly's own left out, the ones picked kept with the name they had.
  em.active = true;
  const seen = async (list) => {
    const w = em.programsList();
    t.ok(sent.at(-1) === 'APPS', 'APPS asked of the engine');
    for (const x of list) em._onLine(JSON.stringify({ type: 'app', tor: 0, ...x }));
    em._onLine(JSON.stringify({ type: 'apps_end', n: list.length }));
    return w;
  };
  let progs = await seen([{ key: 'zed.exe', name: 'Zed', open: 1 }, { key: 'chrome.exe', name: 'Google Chrome', open: 4 },
    { key: 'shroudly.exe', name: 'Shroudly', open: 2 }, { key: 'tor.exe', name: 'tor', open: 1 }, { key: '', name: 'x', open: 1 }]);
  t.ok(progs.map((x) => x.key).join() === 'chrome.exe,zed.exe' && progs[0].name === 'Google Chrome' && progs[0].open === 4 && !progs[0].tor,
    `the programs seen, by name, without Shroudly's own (${JSON.stringify(progs)})`);
  r = em.setTorProgram('zed.exe', 'Zed', true);
  t.ok(r.ok && sent.at(-1) === 'APP-TOR zed.exe' && mem.torPrograms[0].key === 'zed.exe' && mem.torPrograms[0].name === 'Zed', 'a program picked is kept, with its name, and sent at once');
  t.ok(!em.setTorProgram('bad\nSTOP', 'x', true).ok && !em.setTorProgram('', '', true).ok && !em.setTorProgram('shroudly-core.exe', '', true).ok && !em.setTorProgram(null, null, true).ok,
    'what is not a program\'s name, and Shroudly\'s own, are refused');
  progs = await seen([{ key: 'chrome.exe', name: 'Google Chrome', open: 0 }]);
  t.ok(progs.map((x) => `${x.key}:${x.tor}`).join() === 'zed.exe:true,chrome.exe:false' && progs[0].name === 'Zed', 'the picked one comes first, also when it has not been seen yet');
  sent.length = 0;
  em._applyTorPrograms();
  t.ok(sent.join() === 'APP-TOR-CLEAR,APP-TOR zed.exe', 'after a start the picked programs are given to the engine again');
  sent.length = 0;
  em.torReady();
  t.ok(sent.includes('APP-TOR zed.exe'), 'and when Tor has become ready, so that they connect again through it');
  r = em.setTorProgram('zed.exe', 'Zed', false);
  t.ok(r.ok && sent.at(-1) === 'APP-UNTOR zed.exe' && mem.torPrograms.length === 0, 'back the usual way: dropped and sent');
  mem.torPrograms = [{ key: 'a' }, { key: 'a', name: 'twice' }, null, 'x', { key: 5 }];
  t.ok(em.torPrograms().length === 1 && em.torPrograms()[0].name === 'a', 'what was kept wrongly is left out');
  delete mem.torPrograms;
  t.ok((await em.programsList(200)).length === 0, 'an engine that does not answer: what was picked, in time');
  em.active = false;

  // Apps always through Tor (a user in Iran asked for Instagram always
  // through Tor): a whole app picked at once, its names and, for one that
  // connects by address (Telegram), its ranges.
  const TorApps = require('../../electron/tor-apps');
  t.ok(TorApps.APPS.length >= 10 && TorApps.APPS.every((a) => /^[a-z]+$/.test(a.id) && a.name && a.names.length && a.names.every((n) => /^[a-z0-9.-]+\.[a-z]+$/.test(n))),
    'every app has an id, a name and well-formed names');
  t.ok(TorApps.entriesOf(['telegram']).includes('149.154.160.0/20') && TorApps.entriesOf(['telegram']).includes('t.me'), 'Telegram: its names and its address ranges');
  t.ok(TorApps.entriesOf(['nosuch']).length === 0 && TorApps.clean(['nosuch', 'instagram', 'instagram']).join() === 'instagram', 'an unknown id is left out, each kept once');
  sent.length = 0;
  r = em.setTorApp('instagram', true);
  t.ok(r.ok && mem.torApps.join() === 'instagram' && ['instagram.com', 'cdninstagram.com', 'fbcdn.net'].every((n) => sent.includes(`TOR ${n}`)), 'Instagram picked: kept, and each of its names sent at once');
  em.setTorApp('facebook', true);
  sent.length = 0;
  em.setTorApp('instagram', false);
  t.ok(sent.includes('UNTOR instagram.com') && !sent.includes('UNTOR fbcdn.net'), 'Instagram put back: its names go back, but not fbcdn.net, which Facebook (still picked) needs too');
  em.setTorApp('telegram', true);
  sent.length = 0;
  em._applyTorSites();
  t.ok(sent[0] === 'TOR-CLEAR' && sent.includes('TOR geo.example') && sent.includes('TOR facebook.com') && sent.includes('TOR 2001:67c:4e8::/48') && !sent.includes('TOR instagram.com'),
    'after a start: the typed sites and the picked apps\' names and ranges, nothing of the one put back');
  sent.length = 0;
  em.setTorSite('facebook.com', true);
  em.setTorSite('facebook.com', false);
  t.ok(!sent.includes('UNTOR facebook.com'), 'a typed site taken back that a picked app needs stays through Tor');
  t.ok(!em.setTorApp('nosuch', true).ok, 'an unknown app is refused');
  em.setTorApp('facebook', false); em.setTorApp('telegram', false);

  // Not running: nothing asked, an empty list.
  em.proc = null;
  t.ok((await em.connsList()).length === 0, 'not running: an empty list');

  // Shroudly's own names.
  t.ok(SystemHosts.isSystemHost('dns.google') && SystemHosts.isSystemHost('snowflake-broker.torproject.net') && SystemHosts.isSystemHost('shroudly.codeshare.me')
    && SystemHosts.isSystemHost('my.server.example', ['server.example']) && !SystemHosts.isSystemHost('google.com') && !SystemHosts.isSystemHost('notgithub.com'),
    'Shroudly\'s own names are known (DNS, Tor, codeshare.me, the user\'s own server), and only those');

  // ...have no Block anywhere: blocking one would only break Shroudly.
  const fs = require('fs');
  const read = (...p) => fs.readFileSync(require('path').join(H.ROOT, ...p), 'utf8');
  const sp = read('components', 'StatsPanel.js');
  const main = read('electron', 'main.js');
  t.ok(/: !r\.system && <button[\s\S]{0,80}block\(r\.host, true\)/.test(sp) && /ownNames/.test(sp) && !/connsSystemConfirm/.test(sp)
    && /if \(SystemHosts\.isSystemHost\(host, \[own\]\)\) return \{ ok: false, why: 'system' \}/.test(main),
    'desktop: no Block button for Shroudly\'s own names, none offered when typed, and refused if asked anyway');
  const ca = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'ConnectionsActivity.kt');
  t.ok(/if \(blocked \|\| !system\) r\.addView\(Button/.test(ca) && /if \(on && Conns\.isSystem\(host/.test(ca) && /!Conns\.isSystem\(typed, own\)/.test(ca),
    'Android: the same');
  const cv = read('apple', 'App', 'ConnectionsView.swift');
  t.ok(/if isBlocked \|\| !Conns\.isSystem\(host, own: own\)/.test(cv) && /if on && Conns\.isSystem\(host, own: own\) \{ return \}/.test(cv) && /!Conns\.isSystem\(typed, own: own\)/.test(cv),
    'Apple: the same');

  console.log(`conns-manager: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
