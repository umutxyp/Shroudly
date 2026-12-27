'use client';

import { useLanguage } from '../contexts/LanguageContext';
import { DownloadIcon, ExternalLinkIcon, RefreshIcon } from './icons';
import { updatePress, useCountdown, useUpdate } from './useUpdate';
import { updateView } from './updateView';

/* Shown above the content while an update is available, downloading or ready,
 * or cannot go ahead until the user does something (updateView.js). What
 * waits for the user's hand comes in the box first (Popups.js); this line
 * stays after its "Later". */
export default function UpdateBanner() {
  const { t } = useLanguage();
  const u = useUpdate();
  const seconds = useCountdown(u?.status === 'ready' ? u.restartAt : null);
  const v = updateView(u, t, seconds);
  if (!v) return null;

  /* The message is never cut: "Restarting for the update in 54 s" with its
   * end missing says nothing. It takes the room it needs, and the buttons
   * move under it, and then under each other, when the window is too narrow
   * ("Install (asks for administrator permission)" in Russian was cut). The
   * download progress is a hairline along the bottom edge rather than a row
   * of its own. */
  return (
    <div
      role="status"
      className="no-drag relative mx-4 mb-3 overflow-hidden rounded-[var(--radius-sm)] border py-2 ps-3 pe-2 sm:mx-5"
      style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent-line)' }}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <RefreshIcon className={`h-4 w-4 shrink-0 ${v.busy ? 'spin' : ''}`} style={{ color: 'var(--accent)' }} />
        <span className="min-w-[min(14rem,75%)] flex-1 text-[13px] font-medium leading-snug wrap-anywhere" style={{ color: 'var(--text)' }}>{v.text}</span>
        {v.actions.length > 0 && (
          <span className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
            {v.actions.map((a) => {
              const cls = `btn ${a.primary ? 'btn-primary font-semibold' : 'btn-ghost font-medium'} inline-flex max-w-full items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px]`;
              const Icon = a.href ? ExternalLinkIcon : a.id === 'download' ? DownloadIcon : null;
              const inner = <>{Icon && <Icon className="h-3.5 w-3.5 rtl:-scale-x-100" />}<span className="min-w-0 wrap-anywhere">{a.label}</span></>;
              return a.href
                ? <a key={a.id} href={a.href} target="_blank" rel="noreferrer" className={cls}>{inner}</a>
                : <button key={a.id} type="button" onClick={() => updatePress(a.id)} className={cls}>{inner}</button>;
            })}
          </span>
        )}
      </div>

      {/* Only the cases that genuinely need a second line get one. */}
      {v.detail && <p className="mt-1 ps-[26px] text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{v.detail}</p>}

      {v.busy && (
        <div className="absolute inset-x-0 bottom-0 h-[2px]" style={{ background: 'var(--line)' }}>
          <div className="h-full transition-[width] duration-300" style={{ width: `${v.percent}%`, background: 'var(--accent)' }} />
        </div>
      )}
    </div>
  );
}
