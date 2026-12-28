'use strict';

/* The quick switches (components/QuickModes.js) say what a press did. Covered:
 *   - each has its words for on (what happened, then what it is for) and off,
 *     in every language
 *   - they are said only when it happened, and that they wait for protection
 *     only while it is off
 *   - the notice stays long enough to be read */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('quick-modes');
// Windows checks the files out with its own line ends.
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const quick = read('components', 'QuickModes.js');

const said = new Function(`return ${quick.match(/const SAID = (\{[\s\S]*?\n\});/)[1]}`)();
const icons = [...quick.match(/const ICONS = \{([^}]*)\}/)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
t.ok(icons.length === 4 && icons.every((id) => said[id] && said[id].length === 2), 'every switch has its words for on and for off');

const langs = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json'));
const bad = [];
for (const f of langs) {
  const L = JSON.parse(read('locales', f));
  for (const [on, off] of Object.values(said)) {
    const [title, what, more] = String(L[on]).split('\n');
    if (!L[on] || !what || more !== undefined || title.length > 70 || what.length > 170) bad.push(`${f} ${on}`);
    if (!L[off] || L[off].includes('\n') || L[off].length > 70 || L[off] === title) bad.push(`${f} ${off}`);
  }
  if (!L.modeWaits) bad.push(`${f} modeWaits`);
}
t.ok(bad.length === 0, `in all ${langs.length} languages: one line, then what it is for; off in one line${bad.length ? ` (${bad.join(', ')})` : ''}`);

t.ok(/if \(r\?\.success !== false && !\(m\.id === 'advanced' && on && !r\?\.success\) && onMessage\)/.test(quick), 'said only when it happened');
t.ok(/on && !active && m\.id !== 'advanced' && t\('modeWaits'\)/.test(quick) && /<QuickModes [^>]*active=\{dpiStatus\.active\}/.test(read('app', 'page.js')) && /<QuickModes [^>]*active=\{dpiStatus\.active\}/.test(read('components', 'ControlPanel.js')),
  'that it waits for protection is said while protection is off');
const toast = read('components', 'Toast.js');
t.ok(/note \? 7000/.test(toast) && /note=\{toast\.note\}/.test(read('app', 'page.js')), 'its words stay seven seconds');
console.log(`quick-modes: ${t.count} passed`);
