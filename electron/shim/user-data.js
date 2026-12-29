'use strict';

/* Where the app's data goes unless told otherwise, as Electron has it: asked
 * by the stand-in for Electron, and by host.js before that is there. */

const os = require('os');
const path = require('path');

function appDataDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

/* Chromium's --user-data-dir, which the tests give (each its own settings), or null. */
function given(argv = process.argv) {
  let dir = null;
  for (const a of argv) { const m = /^--user-data-dir=(.+)$/.exec(a); if (m) dir = path.resolve(m[1]); }
  return dir;
}

module.exports = { appDataDir, given };
