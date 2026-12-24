'use strict';

/* Electron's app.setLoginItemSettings / getLoginItemSettings, for the Tauri
 * build, as Electron does them:
 *
 *   Windows  a value under HKCU\…\CurrentVersion\Run (name, "path" args), and
 *            whether Task Manager or Settings turned it off
 *            (…\Explorer\StartupApproved\Run: an even first byte is on)
 *   macOS    the app itself as a login item (SMAppService, through the shell);
 *            the shell also says whether this start was a login's
 *   Linux    none (main.js writes its own autostart entry there)
 *
 * Synchronous, as Electron's are. */

const { execFileSync } = require('child_process');

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

function reg(args) {
  try { return execFileSync('reg', args, { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}

function winQuote(p) { return `"${p}"`; }

/* The command line a Run value holds, split into the program and its arguments. */
function splitCommand(cmd) {
  const m = String(cmd).match(/^\s*"([^"]+)"\s*(.*)$/) || String(cmd).match(/^\s*(\S+)\s*(.*)$/);
  if (!m) return { path: '', args: [] };
  return { path: m[1], args: m[2] ? m[2].match(/"[^"]*"|\S+/g).map((a) => a.replace(/^"|"$/g, '')) : [] };
}

function winGet({ name, path: exe }) {
  const out = reg(['query', RUN, '/v', name]);
  const m = out && out.match(new RegExp(`^\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)$`, 'mi'));
  const cmd = m ? m[1].trim() : null;
  let enabled = true;
  const ap = reg(['query', APPROVED, '/v', name]);
  const am = ap && ap.match(/REG_BINARY\s+([0-9A-Fa-f]{2})/);
  if (am) enabled = (parseInt(am[1], 16) & 1) === 0;
  const item = cmd ? { name, ...splitCommand(cmd), scope: 'user', enabled } : null;
  const same = item && exe && item.path.toLowerCase() === String(exe).toLowerCase();
  return {
    openAtLogin: !!same,
    executableWillLaunchAtLogin: !!same && enabled,
    launchItems: item ? [item] : [],
    openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, status: 'not-registered',
  };
}

function winSet({ openAtLogin, path: exe, args = [], name }) {
  if (openAtLogin) {
    const cmd = [winQuote(exe), ...args.map((a) => (/\s/.test(a) ? winQuote(a) : a))].join(' ');
    reg(['add', RUN, '/v', name, '/t', 'REG_SZ', '/d', cmd, '/f']);
    // Turned off once in Task Manager or Windows' Settings: that record
    // goes, or Windows would still not start it (and the next start of
    // Shroudly would find it off again). Electron does the same.
    const ap = reg(['query', APPROVED, '/v', name]);
    const am = ap && ap.match(/REG_BINARY\s+([0-9A-Fa-f]{2})/);
    if (am && (parseInt(am[1], 16) & 1)) reg(['delete', APPROVED, '/v', name, '/f']);
  } else {
    reg(['delete', RUN, '/v', name, '/f']);
    // Electron leaves the approval record; so do we.
  }
}

function make({ link, execPath, openedAtLogin }) {
  const defaults = (s = {}) => ({ path: execPath, args: [], name: 'Shroudly', ...s });
  return {
    get(settings) {
      if (process.platform === 'win32') return winGet(defaults(settings));
      if (process.platform === 'darwin') {
        let r = { openAtLogin: false, status: 'not-registered' };
        try { r = link.askSync('app.loginItem', {}); } catch {}
        return { openAtLogin: !!r.openAtLogin, openAsHidden: false, wasOpenedAtLogin: !!openedAtLogin(), wasOpenedAsHidden: false, restoreState: false, status: r.status || (r.openAtLogin ? 'enabled' : 'not-registered'), executableWillLaunchAtLogin: !!r.openAtLogin, launchItems: [] };
      }
      return { openAtLogin: false, openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, executableWillLaunchAtLogin: false, launchItems: [] };
    },
    set(settings) {
      if (process.platform === 'win32') { winSet(defaults(settings)); return; }
      if (process.platform === 'darwin') { try { link.askSync('app.loginItem', { set: !!settings.openAtLogin }); } catch {} }
    },
  };
}

module.exports = { make, splitCommand, _test: { winGet, winSet } };
