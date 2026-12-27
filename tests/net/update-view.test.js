'use strict';

/* What the window says about an update, and when it says it in the box
 * (components/updateView.js, Popups.js, Popup.js). */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('update-view');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

(async () => {
  // An ES module without a package of its own: read as one.
  const src = read('components', 'updateView.js').replace(/^import .*$/m, `const RELEASES_URL = ${JSON.stringify(/RELEASES_URL = '([^']+)'/.exec(read('components', 'releases.js'))[1])};`);
  const { updateView, updateAsks, heldOff, laterKey, LATER_MS } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  const words = (k, v) => k + (v && v.version ? `:${v.version}` : '');
  const V = (u, s) => updateView({ version: '2.7.20', ...u }, words, s);
  const ids = (v) => v.actions.map((a) => a.id).join();

  t.ok(updateView(null, words) === null && V({ status: 'idle' }) === null && V({ status: 'checking' }) === null && V({ status: 'up-to-date' }) === null, 'nothing to say: nothing shown');
  t.ok(ids(V({ status: 'available' })) === 'download' && ids(V({ status: 'ready' })) === 'install' && ids(V({ status: 'downloading', percent: 4 })) === '', 'found, ready, downloading: the button for each');
  t.ok(ids(V({ status: 'ready' }, 60)) === 'install,postpone' && ids(V({ status: 'ready', required: true }, 60)) === 'install', 'counting down: "Later", but not for a required one');
  t.ok(ids(V({ status: 'error', stage: 'download' })) === 'download,page' && ids(V({ status: 'error', required: true, version: null })) === 'download,page' && V({ status: 'error', version: null }) === null,
    'a download that failed, or a required one nothing could be reached for: again, or the download page');
  t.ok(V({ status: 'idle', required: true, version: null }).busy && V({ status: 'up-to-date', required: true }) === null && V({ status: 'unsupported', required: true }) === null, 'required and not looked for yet: it says so; nothing newer: nothing');

  t.ok(['idle', 'checking', 'available', 'downloading', 'ready', 'manual', 'no-space', 'error'].every((status) => updateAsks({ status, required: true })) && !updateAsks({ status: 'up-to-date', required: true }),
    'required: the box in every state, unless there is nothing newer');
  t.ok(!updateAsks({ status: 'downloading' }) && !updateAsks({ status: 'ready' }) && updateAsks({ status: 'ready', permission: 'admin' }) && updateAsks({ status: 'available' }) && updateAsks({ status: 'ready', restartAt: 1 }),
    'not required: only when it waits for the user, not while it updates itself');

  const u = { version: '2.7.20', status: 'available' };
  const kept = `${laterKey(u)}|1000`;
  t.ok(heldOff(kept, u, 1000 + LATER_MS - 1) && !heldOff(kept, u, 1000 + LATER_MS) && !heldOff(kept, { ...u, version: '2.7.21' }, 2000) && !heldOff(kept, { ...u, status: 'ready' }, 2000) && !heldOff(null, u) && !heldOff(kept, u, 0),
    '"Later": that version in that state, for a day');

  const box = read('components', 'Popup.js'); const all = read('components', 'Popups.js'); const css = read('app', 'globals.css');
  t.ok(/role="dialog"/.test(box) && /aria-modal="true"/.test(box) && /createPortal\(/.test(box), 'a dialog over the window, not a line in it');
  t.ok(/onClose=\{u\.required \? null : hold\}/.test(all) && /if \(!u\.required\) actions\.push\(\{ label: t\('updLater'\)/.test(all), 'a required update has no "Later" and cannot be closed');
  t.ok(all.indexOf("key=\"update\"") < all.indexOf('testid="popup-notice"') && all.indexOf('testid="popup-notice"') < all.indexOf('testid="whats-new"'), 'one at a time: the update, the note, what changed');
  t.ok(/\.popup-body \{[^}]*overflow-y: auto/.test(css) && /\.popup-actions \{[^}]*flex-wrap: wrap/.test(css), 'the words scroll inside, the buttons stay in sight');

  console.log(`update-view: ${t.count} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
