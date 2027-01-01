'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { dateText } from './intl';

/* Why a site stays shut, where that is known (electron/site-why.js, looked up
 * on this computer): blocked in this country, or down for everybody. Nothing
 * is shown otherwise. */
export function whyText(why, host, t, language) {
  if (!why) return '';
  if (why.kind === 'down') return t('whyDown', { host: why.name || host });
  if (why.kind !== 'blocked') return '';
  // The day itself, not midnight UTC of it (the day before, west of London).
  const [y, m, d] = String(why.since || '').split('-').map(Number);
  const date = y && m && d ? dateText(new Date(y, m - 1, d), language) : '';
  return date ? t('whyBlockedSince', { host, date }) : t('whyBlocked', { host });
}

export default function WhyLine({ host, className = 'mt-1.5 mb-0 text-[12px] leading-snug' }) {
  const { t, language } = useLanguage();
  const [why, setWhy] = useState(null);
  useEffect(() => {
    let on = true;
    setWhy(null);
    if (host) window.electron?.siteWhy?.(host).then((w) => { if (on) setWhy(w || null); }).catch(() => {});
    return () => { on = false; };
  }, [host]);
  const text = whyText(why, host, t, language);
  return text ? <p data-why className={`${className} wrap-anywhere`} style={{ color: 'var(--text-dim)' }}>{text}</p> : null;
}
