'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { logoSrc, useLogo } from './Appearance';

/* Draggable title bar. In the Electron build the window buttons are the OS's
 * own (see the BrowserWindow options in electron/main.js): macOS draws its
 * traffic lights at the top left, Windows and Linux their caption buttons at
 * the top right, so we only leave room for them. The Tauri build
 * (window.electron.shell === 'tauri') has the traffic lights on macOS too,
 * but on Windows and Linux a window with no frame at all: the three buttons
 * are drawn here, in the same place and size, and the strip is dragged
 * through data-tauri-drag-region (Tauri's own script), since only Chromium
 * knows -webkit-app-region. Kept left-to-right in every language, like the
 * buttons themselves. */
export default function TitleBar() {
  const { t } = useLanguage();
  const logo = useLogo();
  const [platform, setPlatform] = useState(null);
  const [tauri, setTauri] = useState(false);
  useEffect(() => {
    setPlatform(window.electron?.platform || 'web');
    setTauri(window.electron?.shell === 'tauri');
  }, []);
  const mac = platform === 'darwin';
  const native = platform && !mac && platform !== 'web';
  const drawn = native && tauri;

  return (
    <div
      dir="ltr"
      data-tauri-drag-region=""
      className={`title-bar drag flex h-[37px] shrink-0 items-center ${mac ? 'justify-center' : 'ps-3'}`}
      style={{
        // Opaque, and the very colour the OS paints behind its caption buttons
        // (Appearance sends it), so the strip reads as one piece in every
        // accent and surface. The glass gradient starts below it.
        background: 'var(--titlebar)',
        // Below the 36 px the OS's caption strip covers (titleBarOverlay in
        // electron/main.js), so the line runs on under the buttons too.
        borderBottom: '1px solid var(--line)',
        // Room for the caption buttons drawn by Windows/Linux (3 × 46 px).
        paddingRight: native && !drawn ? 138 : undefined,
      }}
    >
      <span data-tauri-drag-region="" className="flex select-none items-center gap-1.5 text-[12px] font-semibold tracking-wide" style={{ color: 'var(--text-dim)' }}>
        {/* The logo the user picked, as on the taskbar and the Dock. */}
        <img data-tauri-drag-region="" src={logoSrc(logo)} alt="" width={16} height={16} draggable={false} className="h-4 w-4 rounded-[4px]" />
        Shroudly
      </span>
      {drawn && (
        <div className="no-drag ms-auto flex h-[36px] self-start">
          <CaptionButton label={t('windowMinimize')} onClick={() => window.electron?.minimizeWindow?.()}>
            <path d="M0 5.5h10" />
          </CaptionButton>
          <CaptionButton label={t('windowMaximize')} onClick={() => window.electron?.maximizeWindow?.()}>
            <rect x="0.5" y="0.5" width="9" height="9" />
          </CaptionButton>
          <CaptionButton label={t('close')} close onClick={() => window.electron?.closeWindow?.()}>
            <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
          </CaptionButton>
        </div>
      )}
    </div>
  );
}

/* One caption button as Windows draws it: 46 × 36, a 10 px glyph in the
 * strip's symbol colour (a contrast theme's own colours when one is on),
 * a light wash on hover, red for close. */
function CaptionButton({ label, close = false, onClick, children }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`caption-btn${close ? ' caption-close' : ''} flex h-[36px] w-[46px] items-center justify-center`}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}
