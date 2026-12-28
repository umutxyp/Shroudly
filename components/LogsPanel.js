'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { AlertTriangleIcon as AlertIcon, CheckIcon, ClockIcon, CopyIcon, DownloadIcon, LogsIcon, SearchIcon, XCircleIcon } from './icons';
import { BrandIcon, brandIn } from './brands';
import { logEntry } from './logText';
import { plainLocale } from './intl';
import ReportDialog from './ReportDialog';
import useReportOffered from './useReportOffered';

/* The B design's Logs: newest first, as cards with a title and a line under
 * it; a search, and All / Warnings / Opened. */
const LOOK = {
  error:   { Icon: XCircleIcon, color: 'var(--danger)' },
  warning: { Icon: AlertIcon, color: 'var(--warn)' },
  success: { Icon: CheckIcon, color: 'var(--ok)' },
  info:    { Icon: ClockIcon, color: 'var(--text-faint)' },
};
const SHOWN_MAX = 400;

export default function LogsPanel() {
  const { t, locale, language } = useLanguage();
  const [logs, setLogs] = useState([]);
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const reportOn = useReportOffered();
  const [reportOpen, setReportOpen] = useState(false);
  // "Copy logs": shown as done for a moment after the log went to the clipboard.
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef(null);
  // "Save logs": 'saved' or 'failed' for a moment after the file was written
  // (or could not be).
  const [saved, setSaved] = useState(null);
  const savedTimer = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electron?.getLogs) return undefined;
    let alive = true;
    window.electron.getLogs().then((l) => { if (alive) setLogs(Array.isArray(l) ? l : []); }).catch(() => {});
    window.electron.onNewLog?.((log) => setLogs((p) => [...p.slice(-2999), log]));
    return () => { alive = false; window.electron.removeLogListener?.(); };
  }, []);

  // A short version of the log as the background process wrote it (English,
  // with times and levels) and a header: what a report needs, whatever
  // language the window is in, short enough for a chat message. To the
  // clipboard only.
  const copy = async () => {
    if (typeof window === 'undefined' || !window.electron?.copyLogs) return;
    try {
      const r = await window.electron.copyLogs();
      if (!r || !r.ok) return;
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2500);
    } catch {}
  };
  // The whole log in a .txt file in Downloads, shown in the file manager, to
  // attach to a message or an issue.
  const save = async () => {
    if (typeof window === 'undefined' || !window.electron?.saveLogs) return;
    let ok = false;
    try { ok = !!(await window.electron.saveLogs())?.ok; } catch {}
    setSaved(ok ? 'saved' : 'failed');
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(null), 3000);
  };
  useEffect(() => () => { clearTimeout(copiedTimer.current); clearTimeout(savedTimer.current); }, []);

  const timeFmt = useMemo(() => {
    try { return new Intl.DateTimeFormat(plainLocale(locale), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
    catch { return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
  }, [locale]);

  const entries = useMemo(() => logs.map((log, i) => ({ log, i, brand: brandIn(log.message), ...logEntry(log.message, t, language) })), [logs, t, language]);
  const warnings = entries.filter((e) => e.log.level === 'warning' || e.log.level === 'error').length;
  const needle = q.trim().toLocaleLowerCase(locale);
  const shown = entries.filter((e) => (filter === 'all' || (filter === 'warn' ? e.log.level === 'warning' || e.log.level === 'error' : e.opened || e.log.level === 'success'))
    && (!needle || `${e.title} ${e.sub}`.toLocaleLowerCase(locale).includes(needle))).reverse();
  const FILTERS = [['all', t('logAll')], ['warn', warnings ? `${t('logsWarnings')} · ${warnings}` : t('logsWarnings')], ['opened', t('logsOpened')]];

  return (
    <div className="b-page b-page-list flex min-h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="b-title min-w-0 wrap-anywhere">{t('navLogs')}</h1>
        {reportOn && (
          <button type="button" onClick={() => setReportOpen(true)} data-report-link
                  className="b-btn-outline shrink-0 px-3.5 py-2 text-[12px] font-medium">
            {t('logsReport')}
          </button>
        )}
      </div>

      {/* First on the page: what a user is asked for when something does not
          work. Under the list it was below hundreds of lines. */}
      <div className="flex max-w-[30rem] flex-wrap gap-2">
        <button type="button" onClick={copy} disabled={logs.length === 0} data-testid="copy-logs"
                className="btn btn-primary popup-btn font-semibold">
          {copied ? <CheckIcon className="h-4 w-4 shrink-0" /> : <CopyIcon className="h-4 w-4 shrink-0" />}
          <span aria-live="polite" className="min-w-0 wrap-anywhere">{copied ? t('logsCopied') : t('copyLogs')}</span>
        </button>
        <button type="button" onClick={save} disabled={logs.length === 0} data-testid="save-logs"
                className="btn btn-ghost popup-btn font-medium">
          {saved === 'saved' ? <CheckIcon className="h-4 w-4 shrink-0" /> : <DownloadIcon className="h-4 w-4 shrink-0" />}
          <span aria-live="polite" className="min-w-0 wrap-anywhere">{saved === 'saved' ? t('logsSaved') : saved === 'failed' ? t('logsSaveFailed') : t('saveLogs')}</span>
        </button>
      </div>

      <label className="b-search flex items-center gap-2.5 px-3.5">
        <SearchIcon className="h-4 w-4 shrink-0" style={{ color: 'var(--text-dim)' }} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('logsSearch')} spellCheck={false}
               className="min-w-0 flex-1 bg-transparent py-2.5 text-[14px] outline-none" style={{ color: 'var(--text)' }} />
      </label>

      <div className="flex flex-wrap gap-2" role="toolbar">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id} data-filter={id}
                  className="b-pill">{label}</button>
        ))}
      </div>

      <div className="b-card overflow-hidden" role="log" aria-live="polite">
        {shown.length === 0 ? (
          <div className="flex min-h-[160px] flex-col items-center justify-center gap-2 px-4 text-center text-[13px]"
               style={{ color: 'var(--text-faint)' }}>
            <LogsIcon className="h-7 w-7" strokeWidth={1.5} />
            <p>{logs.length === 0 ? t('noLogs') : t('noLogsFiltered')}</p>
          </div>
        ) : shown.slice(0, SHOWN_MAX).map((e, k) => {
          const look = LOOK[e.log.level] || LOOK.info;
          const d = new Date(e.log.time || e.log.timestamp);
          const time = Number.isNaN(d.getTime()) ? '' : timeFmt.format(d);
          return (
            <div key={`${e.log.timestamp || ''}-${e.i}`} className="flex items-start gap-3 px-4 py-3" style={k ? { borderTop: '1px solid var(--line)' } : undefined}>
              {/* The site's own logo, how it went as a dot on it; the sign alone for a line about no known site. */}
              <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--surface-2)' }}>
                {e.brand ? <BrandIcon name={e.brand} className="h-[15px] w-[15px]" style={{ color: 'var(--text)' }} />
                  : <look.Icon className="h-[15px] w-[15px]" style={{ color: look.color }} />}
                {e.brand && look !== LOOK.info && <span aria-hidden className="state-dot" style={{ background: look.color }} />}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-[3px]">
                <span className="select-text text-[14px] font-semibold leading-snug wrap-anywhere" dir="auto">{e.title}</span>
                {e.sub && <span className="select-text text-[12px] leading-snug wrap-anywhere" dir="auto" style={{ color: 'var(--text-dim)' }}>{e.sub}</span>}
              </div>
              <span className="shrink-0 text-[12px] tabular-nums" dir="ltr" style={{ color: 'var(--text-faint)' }}>{time}</span>
            </div>
          );
        })}
      </div>

      <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-faint)' }}>
        {t('logEntries', { count: shown.length })}
      </span>
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}
    </div>
  );
}
