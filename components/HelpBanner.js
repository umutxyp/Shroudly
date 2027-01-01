'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { AlertTriangleIcon, HandHeartIcon } from './icons';
import { accept, begin, isDue, refuse } from './helpNudge';
import { NoticeActions, NoticeCard, noticeBtn } from './Notice';

/* Whether the card below is due (helpNudge.js), and what its buttons do.
 * Nothing to ask while the help is on already, nor until the settings and
 * the home country are read. */
export function useHelpNudge() {
  const [state, setState] = useState(null);
  const [country, setCountry] = useState(undefined);
  const [on, setOn] = useState(true);
  // After "Turn on": thanks, or why it could not start, until closed.
  const [after, setAfter] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const e = typeof window !== 'undefined' ? window.electron : null;
      if (!e?.getSetting || !e?.setSnowflake) return;
      let kept = null;
      let home = '';
      let st = null;
      try { kept = await e.getSetting('helpNudge'); } catch {}
      try { home = (await e.getAppInfo())?.homeCountry || ''; } catch {}
      try { st = await e.getSnowflakeStatus(); } catch {}
      const started = begin(kept, Date.now());
      if (started !== kept) { try { await e.setSetting('helpNudge', started); } catch {} }
      if (!live) return;
      setState(started);
      setCountry(home);
      setOn(!!(st && st.on));
    })();
    return () => { live = false; };
  }, []);

  const keep = (next) => {
    setState(next);
    try { window.electron?.setSetting?.('helpNudge', next); } catch {}
  };
  const due = !!state && country !== undefined && !on && isDue(state, Date.now(), country);
  return {
    due,
    after,
    no: () => keep(refuse(state, Date.now())),
    yes: async () => {
      let s = null;
      try { s = await window.electron.setSnowflake(true); } catch {}
      if (s && s.on) {
        setOn(true);
        keep(accept(state, Date.now()));
        setAfter({ thanks: true });
      } else {
        setAfter({ error: (s && s.error) || '' });
      }
    },
    close: () => setAfter(null),
  };
}

/* A quiet card on the Protection panel while protection works: whether the
 * user would like to help people in censored countries ("Help people in
 * censored countries", electron/snowflake.js), said plainly, with the one
 * switch as its button. Never in a window of its own. */
export function HelpBanner({ show, help }) {
  const { t, isRTL } = useLanguage();
  const [busy, setBusy] = useState(false);
  if (!show || !(help.due || help.after)) return null;
  const path = [t('navSettings'), t('tabSharing'), t('snowflake')].join(isRTL ? ' ← ' : ' → ');
  if (help.after) {
    return (
      <NoticeCard role="note" data-testid="help-banner" tone={help.after.thanks ? 'accent' : 'warn'} Icon={help.after.thanks ? HandHeartIcon : AlertTriangleIcon}
                  body={<p role="status" className="notice-body notice-lone wrap-anywhere">{help.after.thanks ? t('helpNudgeThanks', { path }) : t('snowflakeFailed', { error: help.after.error || '?' })}</p>}>
        <NoticeActions>
          <button type="button" onClick={help.close} className={noticeBtn(false)}>{t('whatsNewOk')}</button>
        </NoticeActions>
      </NoticeCard>
    );
  }
  return (
    <NoticeCard role="note" data-testid="help-banner" Icon={HandHeartIcon} title={t('helpNudgeTitle')}
                body={<p className="notice-body wrap-anywhere">{t('helpNudgeBody')}</p>}>
      <NoticeActions>
        <button type="button" disabled={busy} onClick={async () => { setBusy(true); await help.yes(); setBusy(false); }} className={noticeBtn()}>{t('helpNudgeYes')}</button>
        <button type="button" disabled={busy} onClick={help.no} className={noticeBtn(false)}>{t('supportBannerLater')}</button>
      </NoticeActions>
    </NoticeCard>
  );
}
