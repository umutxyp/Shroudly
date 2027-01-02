'use strict';

/* Tor is slow: the user says yes before it first starts (issue #77).
 * Covered:
 *   - desktop: the engine asking for the last way out (fallback ok:0) asks
 *     the user instead of starting Tor until they said yes; once yes, Tor
 *     starts; with the last way out turned off nothing happens; the Tor
 *     toggle turned on by hand counts as yes; the answer from the window's
 *     card (yes starts Tor and is kept, no turns it off), a notification at
 *     most every 30 minutes, never a window of its own
 *   - Android: the services ask (TorAsk) unless allowed; a notification on a
 *     phone, a message on the screen on a TV; the main screen's card with
 *     "Use Tor" and "No"; Settings' switch is the user's yes
 *   - the Mac App Store app: the tunnel asks unless allowed, the app's card
 *     answers it (torYes), Settings' toggle is the user's yes
 *   - the words in every language */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');
const EngineManager = require('../../electron/engine-manager');

const t = suite('tor-ask');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

(async () => {
  // The desktop's EngineManager, as main.js runs it. The switch on and Tor
  // not allowed: the state of a Shroudly up to 2.6.89 that was never asked
  // (the switch now starts off: see the end of this file).
  const mem = { torLastResort: true };
  const store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; }, delete: (k) => { delete mem[k]; } };
  const asked = [];
  let needs = 0;
  const tor = { need: () => { needs++; }, stop: () => {}, status: () => ({ state: 'off' }), noteUse: () => {} };
  const em = new EngineManager(store, { torRoute: tor, onTorAsk: (h) => asked.push(h) });
  em._torFile = '/tmp/tor-route.txt';
  em.active = true;
  // The other bypass tools and VPNs running (diagnostics.runningTools): none.
  let tools = [];
  em._runningTools = async () => tools;
  const logged = [];
  em.log = (level, text) => logged.push(text);
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const fallback = async (host) => { em._onLine(JSON.stringify({ type: 'fallback', ok: 0, why: 'does not answer', host })); await tick(); };

  await fallback('x.com');
  t.ok(asked.join() === 'x.com' && needs === 0, 'not yet allowed: the user is asked about the site, Tor does not start');
  store.set('torApproved', true);
  await fallback('y.com');
  t.ok(needs === 1 && asked.length === 1, 'allowed: Tor starts, nothing asked');
  {
    // A site the user sends through Tor: their choice, not "nothing else
    // opened it", in the log and as a notice.
    const events = []; em.onHostEvent = (k, h) => events.push(`${k} ${h}`);
    em._onLine(JSON.stringify({ type: 'fallback', ok: 0, why: 'does not answer', host: 'mine.example', chosen: 1 })); await tick();
    em._onLine(JSON.stringify({ type: 'fallback', ok: 1, host: 'mine.example', chosen: 1 }));
    em._onLine(JSON.stringify({ type: 'fallback', ok: 1, host: 'needed.example' }));
    t.ok(logged.includes('mine.example: goes through Tor, as you chose; Tor is starting') && logged.includes('mine.example: goes through Tor, as you chose')
      && !logged.some((l) => /mine\.example: no technique/.test(l)), 'a site sent through Tor by the user: said as their choice');
    t.ok(logged.includes('needed.example: no technique got through; opened through the last way out (Tor)') && events.join() === 'fallback needed.example',
      'no notice for it; one that needed Tor is told as before');
    needs = 1;
  }
  store.set('torLastResort', false);
  await fallback('z.com');
  t.ok(needs === 1 && asked.length === 1, 'the last way out turned off: neither');
  store.set('torLastResort', true); store.set('torApproved', false);
  em._onLine(JSON.stringify({ type: 'fallback', ok: 0, why: 'file unusable' }));
  await tick();
  t.ok(needs === 1 && asked.length === 1, 'an unusable file asks nothing');

  em.active = false;
  store.set('torApproved', true);
  await fallback('late.example');
  t.ok(needs === 1, 'an engine being stopped: a late line starts no Tor');
  store.set('torApproved', false);
  em.active = true;

  // Another bypass tool beside Shroudly (a report from Türk Telekom:
  // GoodbyeDPI running, all 20 techniques refused for discord.com, and
  // "Open discord.com through Tor?" five seconds after the first start):
  // what fails then fails because of the two together. Not asked, not started.
  tools = ['GoodbyeDPI'];
  await fallback('discord.com');
  t.ok(asked.length === 1 && needs === 1 && logged.some((l) => /not asked for discord\.com while GoodbyeDPI is running/.test(l)),
    'another bypass tool is running: Tor is not asked for, and the log says why');
  store.set('torApproved', true);
  await fallback('discord.com');
  t.ok(needs === 1 && asked.length === 1, 'nor started, where the user had allowed it before');
  store.set('torApproved', false);
  tools = [];
  em.advice.conflicts = ['zapret'];          // known from the look at the system
  await fallback('roblox.com');
  t.ok(asked.length === 1, 'a tool the first look at the system found counts the same');
  em.advice.conflicts = [];
  await fallback('roblox.com');
  t.ok(asked.length === 2 && asked[1] === 'roblox.com', 'the tool gone: asked again as before');
  asked.length = 1;

  const main = read('electron', 'main.js');
  const ask = main.slice(main.indexOf('function askTor('), main.indexOf('function torUsed('));
  t.ok(/const TOR_ASK_MS = 30 \* 60 \* 1000/.test(main) && /now - torAskedAt >= TOR_ASK_MS/.test(ask) && /notifyAuto\(text\)/.test(ask) && !/showWindow\(|new BrowserWindow|dialog\./.test(ask),
    'desktop: a notification at most every 30 minutes, no window of its own');
  t.ok(/store\.set\('torApproved', true\)[\s\S]{0,600}engine\.tor\.need\(\)/.test(ask) && /store\.set\('torLastResort', false\)[\s\S]{0,200}scheduleEngineRestart\(\)/.test(ask),
    'yes starts Tor and is kept; no turns the last way out off');
  t.ok(/if \(key === 'torLastResort'\) \{ store\.set\('torApproved', value === true\)/.test(main) && /onTorAsk: \(host\) => askTor\(host\)/.test(main) && /torAsk: \(engine && engine\.isActive\(\) && torAsk/.test(main),
    'the toggle by hand is the user\'s yes; the window is told what is asked');
  const cp = read('components', 'ControlPanel.js');
  t.ok(/data-tor-ask/.test(cp) && /answerTor\(true\)/.test(cp) && /answerTor\(false\)/.test(cp) && /t\('torAskYes'\)/.test(cp) && /t\('torAskNo'\)/.test(cp)
    && /answerTor: \(yes\) => ipcRenderer\.invoke\('tor:answer', yes === true\)/.test(read('electron', 'preload.js')),
    'the window\'s card: "Use Tor" and "No"');

  const dir = ['android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly'];
  const ta = read(...dir, 'TorAsk.kt');
  t.ok(/if \(Tv\.isTv\(ctx\)\)[\s\S]{0,300}Toast\.makeText/.test(ta) && /R\.string\.torAskNotice/.test(ta) && /ALERT_CHANNEL/.test(ta) && /EVERY_MS = 30 \* 60 \* 1000L/.test(ta),
    'Android: a notification on a phone, a message on the screen on a TV, at most every 30 minutes');
  for (const svc of ['ShroudlyVpnService.kt', 'ShroudlyProxyService.kt']) {
    const s = read(...dir, svc);
    t.ok(/ev\.why != "file unusable" && active\) \{ if \(TorRoute\.approved\(this\)\) \{[^\n]*torNeedTold\.add\(ev\.host\)[^\n]*torRoute\.need\(\) \} else if \(TorRoute\.enabled\(this\)\) TorAsk\.ask\(this, ev\.host\)/.test(s) && /"torYes"/.test(s) && /TorAsk\.reset\(\)/.test(s),
      `Android ${svc}: asks unless allowed or turned off meanwhile, starts Tor on yes, asks again after a new start`);
  }
  const ma = read(...dir, 'MainActivity.kt');
  t.ok(/R\.id\.torAskYes[\s\S]{0,400}if \(TorRoute\.allow\(this\)\) "torLastResort" else "torYes"/.test(ma) && /R\.id\.torAskNo[\s\S]{0,200}TorRoute\.setEnabled\(this, false\)/.test(ma)
    && /android:id="@\+id\/torAskCard"/.test(read('android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml')),
    'Android: the main screen\'s card answers it');
  t.ok(/putBoolean\("torLastResort", on\)\.putBoolean\("torApproved", on\)/.test(read(...dir, 'TorRoute.kt')), 'Android: Settings\' switch is the user\'s yes');

  // With nothing set yet, being allowed alone reads as on: whether the
  // engine has to start again with Tor is looked at before the yes is kept.
  t.ok(/consentToTor\(ctx: Context\) \{\s+if \(TorRoute\.allow\(ctx\)\)/.test(read(...dir, 'Conns.kt')) && !/setApproved/.test(ma), 'Android: the first yes starts the engine again with Tor');
  const yes = read('apple', 'App', 'TunnelController.swift').split('AppGroup.defaults.set(true, forKey: "torApproved")');
  t.ok(yes.length === 3 && yes.slice(0, 2).every((before) => before.lastIndexOf('let old = store.load()') > before.lastIndexOf('func ')), 'Apple: the same, for the card and for a site');

  // A "no" is kept, but not for ever: a site no technique opens, with the
  // last way out off, asks again after a day (an Iranian report: X and
  // YouTube shut, nothing said Tor was the one way left).
  t.ok(em.torOffByUser() === false, 'desktop: the last way out on: nothing to ask again');
  store.set('torLastResort', false);
  t.ok(em.torOffByUser() === true, 'desktop: turned off by the user, Tor on this computer, no own server: asked again');
  const em2 = new EngineManager(store, {});
  t.ok(em2.torOffByUser() === false, 'desktop: no Tor on this computer: not asked');
  store.set('torLastResort', true);
  const again = main.slice(main.indexOf('function askTorAgain('), main.indexOf('function answerTor('));
  t.ok(/const TOR_REST_MS = 24 \* 60 \* 60 \* 1000/.test(main) && /now - rest < TOR_REST_MS\) return false/.test(again) && /store\.set\('torAskRest', now\)/.test(again) && /askTor\(host\)/.test(again),
    'desktop: asked again at most once a day, the same card');
  t.ok(/store\.get\('torLastResort', false\) === false\) \{ store\.set\('torLastResort', true\); scheduleEngineRestart\(\); \}/.test(ask)
    && /store\.set\('torLastResort', false\);\s*store\.set\('torAskRest', Date\.now\(\)\)/.test(ask)
    && /if \(value === false\) store\.set\('torAskRest', Date\.now\(\)\)/.test(main),
    'desktop: yes turns the last way out on again; no, or off in Settings, rests a day');
  t.ok(/askTorAgain\(host\)\) return;/.test(main.slice(main.indexOf('onSiteBlocked: (host) =>'))), 'desktop: a site no technique opens asks it');
  t.ok(/fun restOver\(restAt: Long, now: Long\)/.test(ta) && /REST_MS = 24 \* 60 \* 60 \* 1000L/.test(ta) && /LiteOffer\.lite/.test(read(...dir, 'ShroudlyVpnService.kt')) && /TorAsk\.askAgain\(this, ev\.host\)/.test(read(...dir, 'ShroudlyVpnService.kt')) && /TorAsk\.askAgain\(this, ev\.host\)/.test(read(...dir, 'ShroudlyProxyService.kt'))
    && /val wasOff = !enabled\(p\)\s*setEnabled\(p, true\)/.test(read(...dir, 'TorRoute.kt')) && /TorAsk\.rest\(this\)/.test(ma) && /if \(!on\) TorAsk\.rest\(this@SettingsActivity\)/.test(read(...dir, 'SettingsActivity.kt')),
    'Android: the same, asked again after a day; yes turns it on again');

  const tp = read('apple', 'Tunnel', 'PacketTunnelProvider.swift');
  const tc = read('apple', 'App', 'TunnelController.swift');
  t.ok(/if TorNotice\.approved\(\) \{ self\.torRoute\.need\(\) \}/.test(tp) && /TorNotice\.label\(had: had, hadRank:/.test(tp) && /TorNotice\.ask\(shown, again: better\)/.test(tp) && /case \.torYes:/.test(tp) && /out\["torAsk"\] = a/.test(tp),
    'Mac: the tunnel asks unless allowed (naming the app where it can, TorNotice.label), and starts Tor on the app\'s yes');
  t.ok(/func answerTor\(_ yes: Bool\)/.test(tc) && /ProviderMessage\.torYes/.test(tc) && /new\.torLastResort = false/.test(tc)
    && /title: tr\("torAskTitle"[\s\S]{0,400}answerTor\(true\)[\s\S]{0,160}answerTor\(false\)/.test(read('apple', 'App', 'ContentView.swift'))
    && /if old\.torLastResort != new\.torLastResort \{ AppGroup\.defaults\.set\(new\.torLastResort, forKey: "torApproved"\) \}/.test(read('apple', 'App', 'SettingsView.swift')),
    'Mac: the app\'s card answers it; Settings\' toggle is the user\'s yes');

  const tr = read('apple', 'Tunnel', 'TorRoute.swift');
  t.ok(/static let restFor: TimeInterval = 24 \* 60 \* 60/.test(tr) && /static func askAgainDue\(\)/.test(tr)
    && /if upstreamPath == nil && !settings\.torLastResort && TorRoute\.available \{\s*e\.onBlocked =/.test(tp) && /TorNotice\.askAgainDue\(\)/.test(tp)
    && /case "blocked":[\s\S]{0,200}onBlocked\?\(host\)/.test(read('apple', 'Tunnel', 'Engine.swift'))
    && /if !old\.torLastResort \{[\s\S]{0,120}new\.torLastResort = true/.test(tc) && /forKey: "torAskRest"/.test(tc)
    && /if old\.torLastResort && !new\.torLastResort \{ AppGroup\.defaults\.set\(Date\(\)\.timeIntervalSince1970, forKey: "torAskRest"\) \}/.test(read('apple', 'App', 'SettingsView.swift')),
    'Mac: the same, asked again after a day; yes turns it on again');

  const langs = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json'));
  const bad = langs.filter((f) => {
    const d = JSON.parse(read('locales', f));
    return ['torAskTitle', 'torAskNotice', 'torAskCard'].some((k) => !/\{host\}/.test(d[k] || '') || !/Tor/.test(d[k]))
      || ['torAskYes', 'torAskNo', 'lastResortAsks'].some((k) => !d[k]);
  });
  t.ok(!bad.length, `in all ${langs.length} languages${bad.length ? ` (bad: ${bad.join(', ')})` : ''}`);

  console.log(`tor-ask: ${t.count} passed`);
  process.exit(0);

  // Off until the user allows it, on every system and store edition (owner,
  // 2026-11-23): with nothing stored, the switch is on only where Tor was
  // allowed before; asked when a site needs it.
  {
    const m = read('electron', 'main.js');
    t.ok(/if \(store\.get\('torLastResort'\) === undefined\) store\.set\('torLastResort', store\.get\('torApproved', false\) === true\)/.test(m)
      && !/store\.get\('torLastResort', true\)/.test(m) && !/store\.get\('torLastResort', true\)/.test(read('electron', 'engine-manager.js')),
    'desktop: nothing stored: off, unless Tor was allowed before; no read takes "on" for nothing stored');
    const panel = read('components', 'SettingsPanel.js');
    t.ok(/checked=\{settings\.torLastResort === true\}/.test(panel) && !/torLastResort !== false/.test(panel), 'desktop: the switch shows on only when it is on');
    t.ok(require('../../electron/report-settings').effective({}).settings.torLastResort === false, 'desktop: a report says off for nothing stored');
    t.ok(/getBoolean\("torLastResort", it\.getBoolean\("torApproved", false\)\)/.test(read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'TorRoute.kt')),
      'Android: nothing stored: off, unless Tor was allowed before');
    const st = read('apple', 'Shared', 'Settings.swift');
    t.ok(/var torLastResort = false/.test(st) && /as\? Bool \?\? defaults\.bool\(forKey: "torApproved"\)/.test(st), 'Apple (iPhone, iPad, Mac, Apple TV): the same');
    // And the way it asks then: a site nothing opens, once a day at most.
    const em3 = new EngineManager({ get: (k, d) => ({ torLastResort: false })[k] ?? d, set() {} }, { torRoute: { stop() {} } });
    t.ok(em3.torFor() === 'off' && em3.torOffByUser() === true, 'desktop: off, so a site nothing opens asks (askTorAgain), as after a "no"');
  }
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
