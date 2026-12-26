'use client';

/*
 * What is said in the box in the middle of the window (Popup.js), one at a
 * time, the first that has something to say:
 *   - an update that is required, which nothing in the window goes past, or
 *     one that waits for the user's hand (updateView.js), with a "Later";
 *   - a note from Shroudly's makers (the remote settings' "notice",
 *     electron/remote-config.js): signed with their key, checked in the main
 *     process, plain text only (never markup), a link only to Shroudly's own
 *     pages or its store listings. Closed, it never comes back;
 *   - after an update, once, what changed (WhatsNew.js).
 * None of them over the first run's tour.
 */

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import Popup from './Popup';
import { DownloadIcon, InfoIcon, RefreshIcon, SparklesIcon } from './icons';
import { ONBOARDED, onboarded } from './Onboarding';
import { WhatsNewLines } from './WhatsNew';
import { setUiPref } from './uiPrefs';
import { heldOff, laterKey, updateAsks, updateView } from './updateView';
import { updateActions, updatePress, useCountdown, useUpdate } from './useUpdate';

const LATER = 'shroudly_update_later';

/* The note, or null, and close() for its button. */
function useNotice() {
  const { language } = useLanguage();
  const [n, setN] = useState(null);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electron : null;
    if (!api?.getNotice) return undefined;
    let live = true;
    api.getNotice().then((x) => { if (live) setN(x || null); }).catch(() => {});
    const off = api.onNotice?.((x) => setN(x || null));
    return () => { live = false; if (typeof off === 'function') off(); };
  }, [language]);
  const good = n && typeof n.text === 'string' && n.text ? n : null;
  return { note: good, close: () => { setN(null); if (good) window.electron?.closeNotice?.(good.id); } };
}

export default function Popups({ news }) {
  const { t } = useLanguage();
  const u = useUpdate();
  const seconds = useCountdown(u?.status === 'ready' ? u.restartAt : null);
  const { note, close } = useNotice();
  const [later, setLater] = useState(() => { try { return localStorage.getItem(LATER); } catch { return null; } });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const look = () => setReady(onboarded());
    look();
    window.addEventListener(ONBOARDED, look);
    return () => window.removeEventListener(ONBOARDED, look);
  }, []);
  if (!ready) return null;

  const v = updateAsks(u) ? updateView(u, t, seconds) : null;
  if (v && (u.required || !heldOff(later, u))) {
    const hold = () => {
      const kept = `${laterKey(u)}|${Date.now()}`;
      setLater(kept);
      setUiPref(LATER, kept);
      if (u.restartAt) updatePress('postpone');
    };
    const actions = v.actions.filter((a) => a.id !== 'postpone').map((a) => ({
      ...a, icon: a.id === 'download' ? DownloadIcon : null, onClick: a.href ? () => updateActions.page() : () => updatePress(a.id),
    }));
    if (!u.required) actions.push({ label: t('updLater'), onClick: hold });
    return (
      <Popup key="update" testid="popup-update" icon={RefreshIcon} title={t('appleUpdateTitle')} actions={actions} onClose={u.required ? null : hold}>
        {u.required && <p className="mb-2">{t('updateRequired', { version: u.version || u.needs || '' })}</p>}
        <p style={{ color: 'var(--text)' }}>{v.text}</p>
        {v.detail && <p className="mt-2">{v.detail}</p>}
        {v.busy && v.percent != null && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--line)' }}>
            <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${v.percent}%`, background: 'var(--accent)' }} />
          </div>
        )}
      </Popup>
    );
  }
  if (note) {
    const link = typeof note.link === 'string' && /^https:\/\//.test(note.link) ? note.link : null;
    const actions = [...(link ? [{ label: t('noticeOpen'), href: link, primary: true, onClick: () => setTimeout(close, 0) }] : []), { label: t('noticeClose'), onClick: close, primary: !link }];
    return (
      <Popup key={`note-${note.id}`} testid="popup-notice" icon={InfoIcon} title="Shroudly" actions={actions} onClose={close}>
        <p className="whitespace-pre-line" style={{ color: 'var(--text)' }}>{note.text}</p>
      </Popup>
    );
  }
  if (news.version) {
    return (
      <Popup key="news" testid="whats-new" icon={SparklesIcon} title={t('whatsNewTitle', { version: news.version })}
             actions={[{ label: t('whatsNewOk'), onClick: news.close, primary: true }]} onClose={news.close}>
        <WhatsNewLines />
      </Popup>
    );
  }
  return null;
}
