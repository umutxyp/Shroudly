'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { CloseIcon, ExternalLinkIcon, InfoIcon } from './icons';

/* A note from Shroudly's makers (the remote settings' "notice",
 * electron/remote-config.js): signed with their key, checked in the main
 * process, shown here as plain text only (never markup), with a link only
 * to Shroudly's own pages or its store listings. Closed, it never comes
 * back. */
export default function NoticeBanner() {
  const { t, language } = useLanguage();
  const [n, setN] = useState(null);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electron : null;
    if (!api?.getNotice) return undefined;
    let live = true;
    api.getNotice().then((x) => { if (live) setN(x || null); }).catch(() => {});
    const off = api.onNotice?.((x) => setN(x || null));
    return () => { live = false; if (typeof off === 'function') off(); };
  }, [language]);

  if (!n || typeof n.text !== 'string' || !n.text) return null;
  const link = typeof n.link === 'string' && /^https:\/\//.test(n.link) ? n.link : null;
  const close = () => { setN(null); window.electron?.closeNotice?.(n.id); };

  return (
    <div
      role="status"
      className="no-drag relative mx-4 mb-3 rounded-[var(--radius-sm)] border py-2 ps-3 pe-2 sm:mx-5"
      style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent-line)' }}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <InfoIcon className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
        <span className="min-w-[14rem] flex-1 whitespace-pre-line text-[13px] font-medium leading-snug wrap-anywhere" style={{ color: 'var(--text)' }}>
          {n.text}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {link && (
            <a href={link} target="_blank" rel="noreferrer" className="btn btn-primary inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">
              <ExternalLinkIcon className="h-3.5 w-3.5 rtl:-scale-x-100" />{t('noticeOpen')}
            </a>
          )}
          <button type="button" onClick={close} aria-label={t('noticeClose')} title={t('noticeClose')}
                  className="btn btn-ghost inline-flex items-center rounded-[8px] p-1.5">
            <CloseIcon className="h-4 w-4" />
          </button>
        </span>
      </div>
    </div>
  );
}
