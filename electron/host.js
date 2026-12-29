'use strict';

/* Where the Tauri build's Node part starts (tauri/src/host.rs runs it). The
 * same app as the Electron builds, main.js and all: require('electron') gives
 * the stand-in in shim/, which the window shell answers, and the process
 * looks to the app as Electron's main process does (process.execPath is the
 * app's own program, process.argv starts with it).
 *
 * The app runs from here, or from a quick update in the data folder
 * (quick-update.js: signed, checked again at each start, taken back when it
 * does not work). This file, quick-update.js, remote-config.js, data-dir.js
 * and shim/user-data.js are always the installed app's own; a job without a
 * window (the login's restore, a server) always runs the installed app. */

const Module = require('module');
const fs = require('fs');
const path = require('path');

// The name the system lists this process under (shroudly-node[.exe]), kept
// for the state files before process.execPath becomes the app's (boot.js).
const ownExe = process.execPath;
if (process.env.SHROUDLY_EXEC) process.execPath = process.env.SHROUDLY_EXEC;
process.argv = [process.execPath, ...process.argv.slice(2)];
if (process.env.SHROUDLY_RESOURCES) process.resourcesPath = process.env.SHROUDLY_RESOURCES;
process.type = 'browser';

const installed = path.join(__dirname, '..');
const windowed = process.env.SHROUDLY_HEADLESS !== '1' && !!process.env.SHROUDLY_BRIDGE_PORT
  && !process.argv.some((a) => typeof a === 'string' && /^--(open-link=|restore-proxy$|help-others)/.test(a));

let root = installed;
let Quick = null;
let quick = null;   // { data, app, n }: for main.js
if (windowed && __dirname.includes('app.asar')) {
  try {
    Quick = require('./quick-update');
    const U = require('./shim/user-data');
    const app = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version;
    const data = require('./data-dir').resolve({ defaultDir: U.given() || path.join(U.appDataDir(), 'Shroudly') }).dir;
    const q = Quick.choose({ data, app });
    quick = { data, app, n: q ? q.n : 0 };
    if (q) {
      root = q.root;
      // Its packages are the installed app's.
      process.env.NODE_PATH = path.join(installed, 'node_modules');
      Module._initPaths();
      delete process.env.NODE_PATH;
    }
  } catch (e) { console.error(`Shroudly: quick update: ${e.message}`); root = installed; }
}
process.shroudlyQuick = quick;

const from = (f) => path.join(root, 'electron', f);
let shim = null;
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return shim;
  return load.call(this, request, parent, isMain);
};

try {
  require(from('boot.js')).setProcessName(ownExe);
  shim = require(from('shim/electron.js'));
  shim._start();
  require(from('main.js'));
} catch (e) {
  if (root === installed) throw e;
  // A quick update that does not even start: never again here, and the
  // installed app in its place.
  console.error(e);
  Quick.fail(quick.data, quick.app, `it did not start (${String(e && e.message).slice(0, 160)})`);
  if (!shim || !shim.app) { shim = require('./shim/electron'); shim._start(); }
  shim.app.relaunch();
  setTimeout(() => process.exit(0), 500);
}
