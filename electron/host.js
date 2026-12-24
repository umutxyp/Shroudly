'use strict';

/* Where the Tauri build's Node part starts (tauri/src/host.rs runs it). The
 * same app as the Electron builds, main.js and all: require('electron') gives
 * the stand-in in shim/, which the window shell answers, and the process
 * looks to the app as Electron's main process does (process.execPath is the
 * app's own program, process.argv starts with it). */

const Module = require('module');
const path = require('path');

// The name the system lists this process under (shroudly-node[.exe]), kept
// for the state files before process.execPath becomes the app's (boot.js).
const ownExe = process.execPath;
if (process.env.SHROUDLY_EXEC) process.execPath = process.env.SHROUDLY_EXEC;
require('./boot').setProcessName(ownExe);
process.argv = [process.execPath, ...process.argv.slice(2)];
if (process.env.SHROUDLY_RESOURCES) process.resourcesPath = process.env.SHROUDLY_RESOURCES;
process.type = 'browser';

const shim = require('./shim/electron');
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return shim;
  return load.call(this, request, parent, isMain);
};

shim._start();
require(path.join(__dirname, 'main.js'));
