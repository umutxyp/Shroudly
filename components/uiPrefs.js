'use client';

/* What the window remembers by itself, under shroudly_* names: kept in the
 * page's localStorage, which every component reads directly, and handed to
 * the app too (preload.js puts it back before the page loads, from the
 * settings file), so it outlives the browser engine's own storage. */
export function setUiPref(key, value) {
  try { window.localStorage.setItem(key, String(value)); } catch {}
  try { window.electron?.setUiPref?.(key, String(value)); } catch {}
}
