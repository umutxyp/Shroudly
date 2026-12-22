'use strict';

/* The Protection screen in the B design (components/ControlPanel.js,
 * app/globals.css, app/page.js): the round button is the one switch, the
 * screen still fits a short window, one notice at a time above it, and the
 * request for support stays the card's alone (UXD-30). */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('protection-screen');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const css = read('app', 'globals.css');
const page = read('app', 'page.js');
const panel = read('components', 'ControlPanel.js');

t.ok(/<button type="button" data-orb data-tour="power"[\s\S]{0,200}onClick=\{onClick\}[\s\S]{0,200}aria-label=\{orbLabel\}/.test(panel),
  'the round button starts and stops, with a name for screen readers, and the tour points at it');
t.ok(!/supportTitle|onSupport/.test(panel), 'no support link on the Protection screen (the B design)');
t.ok(/@media \(max-height: ?640px\) \{\r?\n(?:  [^\r\n]*\r?\n)*?  \.b-orb \{ width: \d+px/.test(css), 'a short window gets a smaller button, so the status stays on screen');
t.ok(/reportOn && \(/.test(panel) && /useReportOffered\(\)/.test(panel), '"Something not working?" only when Shroudly itself went wrong');

// One notice at a time: the slot shows its first child only, in this order.
t.ok(/\.notices > :not\(:first-child\) \{ display: none; \}/.test(css), 'the notice slot shows the first notice that has something to say');
const slot = page.slice(page.indexOf('className="notices'), page.indexOf('</div>', page.indexOf('className="notices')));
const order = ['{updateFirst && <UpdateBanner', '<BlockedNotice', '{!updateFirst', '<SupportBanner'].map((s) => slot.indexOf(s));
t.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])),
  'a restart counting down first (its "Later"), then the problem, then the update, then the support card');
t.ok(/show=\{supportCard\}/.test(slot) && /const supportCard = activeTab === 'control' && active && !notRouting && /.test(page),
  'no request for support while Shroudly is not working yet');

console.log(`protection-screen: ${t.count} passed`);
process.exit(0);
