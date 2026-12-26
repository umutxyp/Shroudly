'use strict';

/* A version that is no longer to be used (electron/update-lock.js): protection
 * runs only as far as the update needs it, and nothing starts it otherwise. */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');
const { UpdateLock, FETCH_MS } = require(path.join(ROOT, 'electron', 'update-lock.js'));

const t = suite('update-lock');
const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');

(async () => {
  const make = (state, kept) => {
    const w = { s: { status: 'idle', required: true, needs: '2.7.20', ...state }, at: 1e12, on: true, stopped: 0, told: 0, own: true, kept };
    w.lock = new UpdateLock({
      state: () => w.s, byItself: () => w.own, active: () => w.on, now: () => w.at,
      stop: async () => { w.on = false; w.stopped++; }, told: () => { w.told++; },
      keep: { get: () => w.kept, set: (v) => { w.kept = v; } },
    });
    return w;
  };
  const end = (w) => clearTimeout(w.lock.timer);

  let w = make({ required: false });
  t.ok(!w.lock.locked() && w.lock.mayRun(), 'not required: nothing changes');

  w = make({ status: 'error' });
  t.ok(w.lock.locked() && w.lock.mayRun(), 'just told: protection still runs, so the update can be fetched through it');
  await w.lock.look();
  t.ok(w.on && w.stopped === 0, '…and is not stopped yet');
  w.at += FETCH_MS;
  await w.lock.look();
  t.ok(!w.on && w.stopped === 1 && w.told === 1 && !w.lock.mayRun(), 'time is up: stopped once, said once, and it cannot be started');
  await w.lock.look();
  t.ok(w.stopped === 1 && w.told === 1, '…not again each minute');
  w.lock.pressed();
  t.ok(w.lock.mayRun(), 'the user presses "Try again": time to fetch it');
  end(w);

  w = make({ status: 'downloading' });
  w.lock.mayRun(); w.at += FETCH_MS * 9;
  t.ok(w.lock.mayRun(), 'a slow download goes on through Shroudly for as long as it takes');
  w.s.status = 'ready';
  t.ok(w.lock.mayRun(), 'ready, and it installs by itself: until it does');
  w.own = false;
  t.ok(!w.lock.mayRun(), 'ready, but it waits for the user (a password): protection does not run meanwhile');

  for (const status of ['up-to-date', 'unsupported']) t.ok(!make({ status }).lock.locked(), `${status}: nothing newer to go to, so not locked`);

  // Closing and opening Shroudly gives no more time.
  w = make({ status: 'error' });
  w.lock.mayRun();
  const again = make({ status: 'error' }, w.kept);
  again.at = w.at + FETCH_MS + 1;
  t.ok(!again.lock.mayRun(), 'started again after the time was up: still not');
  again.s.needs = '2.7.21';
  t.ok(again.lock.mayRun(), '…a newer required version gives its own time');
  const back = make({ status: 'error' }, { needs: '2.7.20', until: 1e12 + FETCH_MS * 100 });
  t.ok(!back.lock.mayRun(), 'a clock set back gives no more either');

  t.ok(/if \(updateLock && !updateLock\.mayRun\(\)\) \{/.test(main) && /due: \(\) => !exitInProgress && \(!updateLock \|\| updateLock\.mayRun\(\)\)/.test(main),
    'main.js: every start (the button, the tray, at launch, again after an end) asks it');

  console.log(`update-lock: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
