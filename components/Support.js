'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { HeartIcon } from './icons';
import { BrandIcon } from './brands';
import { PAYPAL_QR, PAYPAL_URL, canPayFrom } from './donate';
import { setUiPref } from './uiPrefs';

const DAY = 24 * 60 * 60 * 1000;
const FIRST_KEY = 'shroudly_support_first';
const LATER_KEY = 'shroudly_support_later';
// The card on the Protection panel: first after a few days of use, and after
// "Not now" (or a look at the section) not again for two months.
const WAIT_DAYS = 3;
const AGAIN_DAYS = 60;

/* The system's region ("TR", "DE"...), from the main process; null until known. */
function useCountry() {
  const [country, setCountry] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      let c = '';
      try { c = (await window.electron?.getAppInfo?.())?.country || ''; } catch {}
      if (live) setCountry(c);
    })();
    return () => { live = false; };
  }, []);
  return country;
}

/* About → "Support Shroudly": the PayPal campaign. */
export function SupportSection({ focus = 0 }) {
  const { t } = useLanguage();
  const ref = useRef(null);

  // Opened from the card or the tray: the section in view, and the card
  // rests as after "Not now".
  useEffect(() => {
    if (!focus) return;
    // Smooth only for those who have not asked the system for less motion.
    const calm = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    try { setUiPref(LATER_KEY, String(Date.now())); } catch {}
  }, [focus]);

  return (
    <section ref={ref} id="support" className="card scroll-mt-4 p-4">
      <h2 className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold leading-snug" style={{ color: 'var(--text-dim)' }}>
        <HeartIcon className="h-4 w-4" style={{ color: 'var(--accent)' }} />
        <span className="min-w-0">{t('supportTitle')}</span>
      </h2>
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>{t('supportDesc')}</p>

      {/* PayPal: the button, and the code for paying from a phone. */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <a href={PAYPAL_URL} target="_blank" rel="noreferrer"
           className="btn btn-primary inline-flex items-center gap-2 rounded-[8px] px-4 py-2 text-[13px] font-semibold">
          <BrandIcon name="PayPal" className="h-4 w-4" />{t('supportPaypal')}
        </a>
        <div className="flex min-w-0 items-center gap-2.5">
          <img src={PAYPAL_QR} alt="" draggable={false} width={72} height={72}
               className="h-[72px] w-[72px] shrink-0 select-none rounded-[6px] bg-white p-1" />
          <span className="min-w-0 max-w-[12rem] text-[12px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('supportScan')}</span>
        </div>
      </div>
    </section>
  );
}

/* Whether the card below is due, whether the user's country can give at
 * all (canPay; false until the country is known), and rest() for "Not now".
 * Shared with the Protection panel's quiet link, which is not shown beside
 * the card, nor where no way of giving works (app/page.js). */
export function useSupport() {
  const country = useCountry();
  const [due, setDue] = useState(false);

  useEffect(() => {
    try {
      const now = Date.now();
      let first = Number(localStorage.getItem(FIRST_KEY)) || 0;
      if (!first) { first = now; setUiPref(FIRST_KEY, String(now)); }
      const later = Number(localStorage.getItem(LATER_KEY)) || 0;
      setDue(now - first >= WAIT_DAYS * DAY && now - later >= AGAIN_DAYS * DAY);
    } catch {}
  }, []);

  const rest = () => {
    try { setUiPref(LATER_KEY, String(Date.now())); } catch {}
    setDue(false);
  };
  return { due, rest, canPay: country != null && canPayFrom(country) };
}

/* A quiet card on the Protection panel while protection is on: never in a
 * window of its own, never as a notification, and not from countries where
 * no way of giving works. */
export function SupportBanner({ show, support, onOpen }) {
  const { t } = useLanguage();
  if (!show || !support.due || !support.canPay) return null;
  const { rest } = support;
  return (
    <div role="note" className="no-drag mx-4 mb-3 rounded-[var(--radius-sm)] border py-2 pe-2 ps-3 sm:mx-5"
         style={{ background: 'var(--surface)', borderColor: 'var(--line)' }}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <HeartIcon className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
        <span className="min-w-[14rem] flex-1 text-[12.5px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>
          {t('supportBanner')}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => { rest(); onOpen?.(); }}
                  className="btn btn-primary rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold">{t('supportBannerOpen')}</button>
          <button type="button" onClick={rest}
                  className="btn btn-ghost rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium">{t('supportBannerLater')}</button>
        </span>
      </div>
    </div>
  );
}
