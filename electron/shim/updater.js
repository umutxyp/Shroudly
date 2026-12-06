'use strict';

/* electron-updater's place in the Tauri build: its installers and update
 * feeds are its own (tauri/updater), so until those ship, a copy of the
 * Tauri build is told that this way of updating is not there, and
 * electron/updater.js shows the download page instead. */

const { EventEmitter } = require('events');

class Unsupported extends EventEmitter {
  constructor() { super(); this.autoDownload = false; this.autoInstallOnAppQuit = false; this.logger = null; this.netSession = require('./net').session.fromPartition('electron-updater'); }
  setFeedURL() {}
  checkForUpdates() { return Promise.reject(Object.assign(new Error('updates for this build come from the download page'), { code: 'ERR_UPDATER_UNSUPPORTED' })); }
  downloadUpdate() { return this.checkForUpdates(); }
  quitAndInstall() {}
}

module.exports = { autoUpdater: new Unsupported() };
