'use client';

/*
 * "Something not working?": from the link under the main button
 * (ControlPanel). The user says what went wrong (80 to 1000 characters, in
 * real words), names the site or app and gives an e-mail address for the
 * answer (electron/report-check.js, the same as the report server), and
 * it goes to the developer with the app's log in one go (electron/report.js),
 * which gives a reference number. Send waits for the user to tick one box:
 * the report with the app's log, and the privacy policy, a link away. The
 * internet provider and the country are never asked: the report server
 * takes them from the connection.
 * One report an hour, three a day. The same in the Android and Apple apps.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../contexts/LanguageContext';
import { CheckIcon, CloseIcon, CopyIcon, SpinnerIcon } from './icons';

import { WHAT_MIN, WHAT_MAX, contactOk, whatOk, siteOk } from '../electron/report-check';
const chars = (s) => [...String(s || '').trim()].length;
const PRIVACY_URL = 'https://codeshare.me/projects/shroudly/privacy';

function Field({ label, value, onChange, max, multiline = false, required = false, id, hint = null, type = 'text' }) {
  const Tag = multiline ? 'textarea' : 'input';
  return (
    <label className="flex flex-col gap-1" htmlFor={id}>
      <span className="text-[12px] font-medium" style={{ color: 'var(--text-dim)' }}>{label}</span>
      {hint}
      <Tag
        id={id}
        value={value}
        maxLength={max}
        required={required}
        type={multiline ? undefined : type}
        autoComplete={type === 'email' ? 'email' : undefined}
        dir={type === 'email' ? 'ltr' : undefined}
        rows={multiline ? 5 : undefined}
        onChange={(e) => onChange(multiline ? [...e.target.value].slice(0, max).join('') : e.target.value)}
        className="field w-full px-3 py-2 text-[13px]"
        style={multiline ? { resize: 'vertical', minHeight: 84 } : undefined}
      />
    </label>
  );
}

export default function ReportDialog({ onClose }) {
  const { t, language } = useLanguage();
  const [fields, setFields] = useState({ what: '', site: '', isp: '', country: '', contact: '' });
  const [agree, setAgree] = useState(false);
  const [state, setState] = useState('idle');   // idle | sending | sent | error
  const sending = useRef(false);
  sending.current = state === 'sending';
  const [result, setResult] = useState(null);
  const [info, setInfo] = useState({ past: [], wait: { ms: 0 } });
  const [copied, setCopied] = useState(null);
  const boxRef = useRef(null);
  const set = (k) => (v) => setFields((f) => ({ ...f, [k]: v }));

  const load = () => {
    window.electron?.reportInfo?.().then((i) => { if (i) setInfo(i); }).catch(() => {});
  };
  useEffect(() => {
    load();
    const onKey = (e) => { if (e.key === 'Escape' && !sending.current) onClose(); };
    window.addEventListener('keydown', onKey);
    boxRef.current?.querySelector('textarea')?.focus();
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const limited = info.wait && info.wait.ms > 0;
  const n = chars(fields.what);
  const whatGood = whatOk(fields.what);
  const contactGood = contactOk(fields.contact);
  const canSend = agree && whatGood && siteOk(fields.site) && contactGood && state !== 'sending' && !limited;
  // Said as soon as it is clear: the description long enough but not words,
  // an address typed that cannot take mail.
  const whatWarn = n >= WHAT_MIN && !whatGood;
  const contactWarn = fields.contact.trim().length > 3 && !contactGood;
  const errorText = (e) => ({ contact: t('reportBadContact'), what: t('reportBadWhat'), site: t('reportBadSite'), tried: t('reportNotTried') }[e] || t('reportFailed'));

  const send = async () => {
    if (!canSend) return;
    setState('sending');
    let r = null;
    try { r = await window.electron.sendReport(fields); } catch {}
    setResult(r);
    setState(r && r.ok ? 'sent' : 'error');
    load();
  };

  const copy = async (ref) => {
    let ok = false;
    try { ok = !!(await window.electron?.copyText?.(ref)); } catch {}
    if (!ok) { try { await navigator.clipboard.writeText(ref); ok = true; } catch {} }
    if (!ok) return;
    setCopied(ref);
    setTimeout(() => setCopied(null), 1500);
  };

  const dateOf = (at) => {
    try { return new Date(at).toLocaleDateString(language, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; }
  };
  const rateText = (limit) => t(limit === 'day' ? 'reportRateDay' : 'reportRateHour');

  // On the page itself, not inside the panel it is opened from: in the glass
  // look the menu and the title bar lie over the panels, and lay over this.
  return createPortal(
    <div className="no-drag fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="report-title">
      <div className="tour-dim absolute inset-0" onClick={() => state !== 'sending' && onClose()} />
      <div
        ref={boxRef}
        className="scroll relative flex max-h-[calc(100vh-2rem)] w-[min(30rem,100%)] flex-col gap-3 overflow-y-auto rounded-[var(--radius)] border p-4"
        style={{ background: 'var(--surface-pop)', borderColor: 'var(--line-strong)', boxShadow: 'var(--shadow-pop)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="report-title" className="text-[16px] font-semibold leading-snug wrap-anywhere" style={{ color: 'var(--text)' }}>{t('reportTitle')}</h2>
          <button type="button" onClick={onClose} disabled={state === 'sending'} aria-label={t('close')}
                  className="shrink-0 rounded-md p-1 transition-opacity hover:opacity-70" style={{ color: 'var(--text-faint)' }}>
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
        <p className="text-[12.5px] leading-relaxed wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{t('reportIntro')}</p>

        <p className="text-[12.5px] leading-relaxed wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{t('reportSendDesc')}</p>

        {state === 'sent' && result?.ok ? (
          <div className="rounded-[var(--radius)] p-3" role="status" style={{ background: 'var(--ok-soft)' }}>
            <p className="text-[13px] font-medium" style={{ color: 'var(--ok)' }}>{t('reportSent')}</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="mono select-all text-[15px] font-semibold" dir="ltr" style={{ color: 'var(--text)' }}>{result.ref}</code>
              <button type="button" onClick={() => copy(result.ref)} className="btn btn-ghost rounded-full px-2.5 py-1 text-[12px]">
                {copied === result.ref ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                <span>{copied === result.ref ? t('reportCopied') : t('reportCopy')}</span>
              </button>
            </div>
            <p className="mt-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-dim)' }}>{t('reportSentHint')}</p>
          </div>
        ) : (
          <>
            <Field id="report-what" label={t('reportWhat')} value={fields.what} onChange={set('what')} max={WHAT_MAX} multiline required
                   hint={<span className="text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('reportWhatHint')}</span>} />
            <p className="-mt-2 text-end text-[11px]" dir="ltr" aria-live="polite"
               style={{ color: n > 0 && n < WHAT_MIN ? 'var(--warn)' : 'var(--text-faint)' }}>{n} / {WHAT_MAX}</p>
            {whatWarn && <p className="-mt-2 text-[12px]" role="status" style={{ color: 'var(--warn)' }}>{t('reportBadWhat')}</p>}
            <Field id="report-site" label={t('reportSite')} value={fields.site} onChange={set('site')} max={300} required />
            <Field id="report-contact" label={t('reportContact')} value={fields.contact} onChange={set('contact')} max={200} required type="email" />
            {contactWarn && <p className="-mt-2 text-[12px]" role="status" style={{ color: 'var(--warn)' }}>{t('reportBadContact')}</p>}

            {/* One box: the report with the log, and the privacy policy, which
                is a link away for whoever wants to read it. The provider and
                the country come from the connection, never asked. */}
            <label className="flex cursor-pointer items-start gap-2 text-[12.5px]" style={{ color: 'var(--text)' }}>
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5" />
              <span>
                {t('reportAgree')}{' '}
                <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="underline" style={{ color: 'var(--accent)' }}>{t('androidPrivacyPolicy')}</a>
              </span>
            </label>

            {limited && <p className="text-[12.5px]" role="status" style={{ color: 'var(--warn)' }}>{rateText(info.wait.limit)}</p>}
            {state === 'error' && result && !limited && (
              <p className="text-[12.5px]" role="alert" style={{ color: 'var(--danger)' }}>
                {result.error === 'rate' ? rateText(result.limit) : errorText(result.error)}
              </p>
            )}
            <button type="button" onClick={send} disabled={!canSend} aria-busy={state === 'sending'}
                    className="btn btn-primary w-full rounded-[var(--radius)] px-5 py-2.5 text-[14px] font-semibold">
              {state === 'sending' && <SpinnerIcon className="spin h-[16px] w-[16px]" />}
              <span>{state === 'sending' ? t('reportSending') : t('reportSend')}</span>
            </button>
          </>
        )}

        {info.past && info.past.length > 0 && (
          <div className="border-t pt-3" style={{ borderColor: 'var(--line)' }}>
            <h3 className="text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{t('reportPast')}</h3>
            <p className="text-[11.5px]" style={{ color: 'var(--text-faint)' }}>{t('reportPastHint')}</p>
            <ul className="mt-2 flex flex-col gap-1">
              {info.past.map((r) => (
                <li key={r.ref} className="flex items-center justify-between gap-2 text-[12.5px]">
                  <code className="mono select-all" dir="ltr" style={{ color: 'var(--text)' }}>{r.ref}</code>
                  <span className="flex items-center gap-2">
                    <span style={{ color: 'var(--text-faint)' }}>{dateOf(r.at)}</span>
                    <button type="button" onClick={() => copy(r.ref)} aria-label={t('reportCopy')} className="rounded-md p-1 hover:opacity-70" style={{ color: 'var(--text-dim)' }}>
                      {copied === r.ref ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
