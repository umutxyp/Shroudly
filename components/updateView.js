/*
 * What the window says about an update (electron/updater.js's state), and
 * what the user can do about it: the same for the line at the top
 * (UpdateBanner) and the box in the middle (Popups). Pure, for the tests
 * (tests/net/update-view.test.js).
 */

import { RELEASES_URL } from './releases.js';

const SHOWN = ['available', 'downloading', 'ready', 'manual', 'no-space'];
/* Nothing newer for this copy, or no way to update it: never required. */
const NOTHING = ['up-to-date', 'unsupported'];

/* null while there is nothing to say; else { text, detail, busy, percent,
 * actions: [{ id, label, primary, href }] }. seconds: until the restart that
 * is counting down, or null. */
export function updateView(u, t, seconds = null) {
  if (!u) return null;
  // A download that failed says so too, with this copy's own file beside the
  // button: from 2.6.97 to 2.6.99 the Tauri build could not download any
  // update, and the user had nothing but a line in About.
  const failedDownload = u.status === 'error' && u.stage === 'download' && !!u.version;
  const page = { id: 'page', label: t('updOpenDownload'), href: u.downloadUrl || RELEASES_URL };
  if (!failedDownload && !SHOWN.includes(u.status)) {
    // Required, and not found yet: looked for, or nothing could be reached.
    if (!u.required || NOTHING.includes(u.status)) return null;
    if (u.status !== 'error') return { text: t('updChecking'), detail: null, busy: true, percent: null, actions: [] };
    return { text: t('updError'), detail: null, actions: [{ id: 'download', label: t('updTryAgain'), primary: true }, page] };
  }
  const version = u.version;

  if (u.status === 'downloading') return { text: t('updDownloading', { version, percent: u.percent || 0 }), detail: null, busy: true, percent: u.percent || 0, actions: [] };
  if (u.status === 'ready') {
    // Its install failed before: said, with the download page beside the
    // button. An install that asks for permission (a Linux package's
    // password, a Windows administrator's) happens only from the button.
    // Otherwise it installs by itself while nobody is at the computer, or,
    // with automatic installs off, at the next quit.
    const detail = u.failed ? t('updInstallFailed') : seconds == null && !u.permission && !u.required ? (u.byItself ? t('updAwayHint') : t('updLaterHint')) : null;
    const label = u.permission === 'password' ? t('updInstallPassword') : u.permission === 'admin' ? t('updInstallAdmin') : t('updRestartNow');
    const actions = [{ id: 'install', label, primary: true }];
    if (seconds != null && !u.required) actions.push({ id: 'postpone', label: t('updLater') });
    if (u.failed && seconds == null) actions.push(page);
    return { text: seconds != null ? t('updRestartIn', { seconds }) : t('updReady', { version }), detail, actions };
  }
  if (failedDownload) return { text: t('updDownloadError', { version }), detail: null, actions: [{ id: 'download', label: t('updTryAgain'), primary: true }, page] };
  if (u.status === 'no-space') return { text: t('updNoSpace', { version }), detail: null, actions: [{ id: 'download', label: t('updDownload'), primary: true }] };
  if (u.status === 'manual') {
    // macOS run from its disk image or Downloads: moved to Applications, it
    // can update itself from then on.
    const move = u.reason === 'location';
    return {
      text: t('updAvailable', { version }), detail: u.reason === 'folder' ? t('updManualFolder') : t('updManual'),
      actions: move ? [{ id: 'move', label: t('updMoveToApps'), primary: true }, page] : [{ ...page, primary: true }],
    };
  }
  return { text: t('updAvailable', { version }), detail: null, actions: [{ id: 'download', label: t('updDownload'), primary: true }] };
}

/* Whether the update is said in the box: always for one that is required
 * (the remote settings' updateBelow; nothing else can be done in the window
 * until it is in), else when it waits for the user's hand. One that
 * downloads and installs by itself needs none: the line at the top. */
export function updateAsks(u) {
  if (!u) return false;
  const failedDownload = u.status === 'error' && u.stage === 'download' && !!u.version;
  if (u.required) return !NOTHING.includes(u.status);
  if (u.status === 'ready') return !!(u.restartAt || u.failed || u.permission);
  return failedDownload || ['available', 'manual', 'no-space'].includes(u.status);
}

/* "Later" is kept for one version in one state, for a day. */
export const LATER_MS = 24 * 60 * 60 * 1000;
export const laterKey = (u) => `${u.version}:${u.status}:${u.restartAt ? 'restart' : ''}`;
export function heldOff(kept, u, now = Date.now()) {
  const [key, at] = String(kept || '').split('|');
  const ms = now - Number(at);
  return key === laterKey(u) && ms >= 0 && ms < LATER_MS;
}
