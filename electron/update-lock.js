'use strict';

/*
 * A version that is no longer to be used (the remote settings' updateBelow,
 * remote-config.js): nothing in Shroudly works until it has been updated.
 * The window shows the update's box, which cannot be closed (components/
 * Popups.js), and protection runs only as far as the update itself needs it:
 *   - while the update is looked for and downloaded: on a network that
 *     blocks GitHub it comes through Shroudly, and without protection it
 *     could never arrive;
 *   - once it is ready and installs by itself, until it does (the countdown,
 *     or the end of a Roblox game or a Discord call, updater.js);
 *   - for FETCH_MS after the user pressed "Try again" or "Open download
 *     page", which may need it as well.
 * Otherwise it is stopped, with a notification, and cannot be started. The
 * user's own choice (protection on) is kept: the new version starts with it.
 *
 * The time is kept (keep), so closing and opening Shroudly gives no more.
 *
 * Not locked: a copy for which there is no newer version (the feed was read
 * and has none), and one that cannot update at all (run from the source).
 * apple/Shared/UpdateLock.swift and android/.../UpdateLock.kt do the same.
 */

const FETCH_MS = 15 * 60 * 1000;
const LOOK_MS = 60 * 1000;

class UpdateLock {
  /* state(): the updater's state. byItself(): whether it installs without
   * the user. active(): protection runs. stop(): stops it, the user's choice
   * kept. told(): called once, when it has been stopped. keep: get() and
   * set({ needs, until }), for the next run. */
  constructor({ state, byItself, active, stop, told = () => {}, log = () => {}, now = Date.now, keep = null }) {
    Object.assign(this, { state, byItself, active, stop, told, log, now, keep });
    this.until = 0;
    this.needs = null;       // the version the time below is for
    this.stopping = false;
    this.timer = null;
  }

  locked() {
    let s = null;
    try { s = this.state(); } catch {}
    return !!s && !!s.required && s.status !== 'up-to-date' && s.status !== 'unsupported';
  }

  /* Whether protection may run (or start) now. */
  mayRun() {
    if (!this.locked()) return true;
    const s = this.state();
    const needs = String(s.needs || true);
    if (this.needs !== needs) {
      // Told for the first time, or already in an earlier run.
      let was = null;
      try { was = this.keep && this.keep.get(); } catch {}
      if (was && was.needs === needs && Number.isFinite(was.until)) { this.needs = needs; this.until = was.until; } else this._time(needs);
    }
    if (s.status === 'downloading') return true;
    if (s.status === 'ready' && this.byItself()) return true;
    // Not more than FETCH_MS, whatever the clock was set to meanwhile.
    const left = this.until - this.now();
    return left > 0 && left <= FETCH_MS;
  }

  /* The user pressed a button that fetches the update. */
  pressed() { if (this.locked()) this._time(String(this.state().needs || true)); }

  _time(needs) {
    this.needs = needs;
    this.until = this.now() + FETCH_MS;
    try { if (this.keep) this.keep.set({ needs, until: this.until }); } catch {}
  }

  /* Called with every change of the updater's state, and each minute while
   * locked: protection that may no longer run is stopped. */
  async look() {
    clearTimeout(this.timer);
    this.timer = null;
    const may = this.mayRun();
    if (this.locked()) { this.timer = setTimeout(() => this.look().catch(() => {}), LOOK_MS); if (this.timer.unref) this.timer.unref(); }
    if (may || this.stopping || !this.active()) return;
    this.stopping = true;
    try {
      this.log('warning', 'This version of Shroudly can no longer be used: protection is off until the update is installed');
      await this.stop();
      this.told();
    } finally { this.stopping = false; }
  }
}

module.exports = { UpdateLock, FETCH_MS };
