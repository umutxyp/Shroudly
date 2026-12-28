'use strict';

/*
 * "Proxy only" (Settings → Connection, issue #191).
 *
 * The engine runs on 127.0.0.1 (SOCKS5 and HTTP on one port) and Shroudly
 * changes nothing on the computer by itself: no system proxy
 * (engine-manager.js _route), no mode turned on by the autopilot, no program
 * restarted. It is for someone who runs a VPN or another proxy program and
 * points only what they choose at Shroudly.
 *
 * The modes that change other programs or the system's connections were
 * turned on for the usual way of working: Discord's (a line in its
 * settings), Games and apps (HTTPS_PROXY), and Advanced mode (every
 * connection of the computer, the other VPN's too). They go off with this
 * mode, kept in `proxyOnlyPaused`, and come back when it is left. One the
 * user turns on by hand meanwhile works as ever, and stays.
 */

const KEY = 'proxyOnlyPaused';
const MODES = ['discordMode', 'appMode'];

class ProxyOnly {
  /*
   * deps.store             settings (get, set, delete)
   * deps.wanted()          whether proxy only is chosen now
   * deps.modes[key]        { off(), on() }, each keeping the setting itself
   * deps.advanced          { on(), off(), back() }
   * deps.log(level, msg)
   */
  constructor(deps) {
    this.d = deps;
    this._run = Promise.resolve();
  }

  /* The modes made to agree with what is chosen; one change at a time, so a
   * choice changed twice in a second ends as the last one. Resolves whether
   * a mode changed. */
  follow() {
    const run = this._run.then(() => this._follow());
    this._run = run.catch(() => {});
    return run;
  }

  async _follow() {
    const { store, log } = this.d;
    const paused = store.get(KEY);
    if (this.d.wanted()) {
      if (paused) return false;
      const p = {};
      for (const k of MODES) if (store.get(k) === true) p[k] = true;
      if (this.d.advanced.on()) p.advanced = true;
      if (store.get('advancedAtLaunch', false) === true) p.advancedAtLaunch = true;
      // Written down first: a crash in the middle still brings them back.
      store.set(KEY, p);
      if (p.advancedAtLaunch) store.set('advancedAtLaunch', false);
      for (const k of MODES) if (p[k]) await this._try(k, () => this.d.modes[k].off());
      if (p.advanced) await this._try('advanced', () => this.d.advanced.off());
      const n = Object.keys(p).length;
      if (n) log('info', 'Proxy only: the Discord, Games and apps and Advanced modes that were on are off until another choice is made');
      return n > 0;
    }
    if (!paused) return false;
    store.delete(KEY);
    let n = 0;
    if (paused.advancedAtLaunch) store.set('advancedAtLaunch', true);
    for (const k of MODES) if (paused[k] && store.get(k) !== true) { n++; await this._try(k, () => this.d.modes[k].on()); }
    if (paused.advanced && !this.d.advanced.on()) { n++; await this._try('advanced', () => this.d.advanced.back()); }
    if (n) log('info', 'Proxy only is off: the modes it had turned off are back');
    return n > 0;
  }

  async _try(what, fn) {
    try { await fn(); } catch (e) { this.d.log('warning', `Proxy only: ${what} could not be changed (${e.message})`); }
  }

  /* At start, before any mode comes up: only the settings change. */
  static atStart(store) {
    const paused = store.get(KEY);
    if (store.get('routeMode') === 'proxy' || !paused) return false;
    store.delete(KEY);
    for (const k of MODES) if (paused[k]) store.set(k, true);
    if (paused.advancedAtLaunch) store.set('advancedAtLaunch', true);
    return true;
  }
}

module.exports = ProxyOnly;
module.exports.KEY = KEY;
