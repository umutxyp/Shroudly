'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';

/* The version whose notes are still to be shown (electron/whats-new.js), or
 * null, and close() for the box's button. */
export function useWhatsNew() {
  const [version, setVersion] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      let v = null;
      try { v = await window.electron?.getSetting?.('whatsNew'); } catch {}
      if (live && typeof v === 'string' && v) setVersion(v);
    })();
    return () => { live = false; };
  }, []);
  const close = () => {
    setVersion(null);
    try { window.electron?.setSetting?.('whatsNew', null); } catch {}
  };
  return { version, close };
}

/* What changed, in the user's own language (the locales' whatsNewDesktop, a
 * line each), in the box in the middle of the window (Popups.js). */
export function WhatsNewLines() {
  const { t } = useLanguage();
  // The Tauri build says first what it changed itself (locales'
  // whatsNewTauri); the Electron builds (Windows 7/8, older Linux) did not.
  const tauri = typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;
  const lines = `${tauri ? `${t('whatsNewTauri')}\n` : ''}${t('whatsNewDesktop')}`.split('\n').map((x) => x.trim()).filter(Boolean);
  return (
    <ul className="list-disc space-y-1.5 ps-4">
      {lines.map((line) => (
        <li key={line} className="wrap-anywhere">
          {/* A command is never broken across lines. */}
          {line.split(/(shroudly --[\w-]+)/).map((part, i) => (i % 2
            ? <span key={part} dir="ltr" className="mono whitespace-nowrap">{part}</span>
            : part))}
        </li>
      ))}
    </ul>
  );
}
