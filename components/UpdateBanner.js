'use client';

import { useLanguage } from '../contexts/LanguageContext';
import { DownloadIcon, ExternalLinkIcon, RefreshIcon } from './icons';
import { updatePress, useCountdown, useUpdate } from './useUpdate';
import { updateView } from './updateView';
import { NoticeActions, NoticeCard, noticeBtn } from './Notice';

/* The notice (Notice.js) while an update is available, downloading or ready,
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
   * end missing says nothing. The buttons stand under it, and under each
   * other where a window is too narrow ("Install (asks for administrator
   * permission)" in Russian was cut). The download's progress is a hairline
   * along the bottom edge rather than a row of its own. */
  return (
    <NoticeCard Icon={RefreshIcon} iconClass={v.busy ? 'spin' : ''} title={v.text} percent={v.busy ? v.percent ?? 0 : null}
                body={v.detail ? <p className="notice-body wrap-anywhere">{v.detail}</p> : null}>
      {v.actions.length > 0 && (
        <NoticeActions>
          {v.actions.map((a) => {
            const Icon = a.href ? ExternalLinkIcon : a.id === 'download' ? DownloadIcon : null;
            const inner = <>{Icon && <Icon className="h-3.5 w-3.5 rtl:-scale-x-100" />}<span className="min-w-0 wrap-anywhere">{a.label}</span></>;
            return a.href
              ? <a key={a.id} href={a.href} target="_blank" rel="noreferrer" className={noticeBtn(a.primary)}>{inner}</a>
              : <button key={a.id} type="button" onClick={() => updatePress(a.id)} className={noticeBtn(a.primary)}>{inner}</button>;
          })}
        </NoticeActions>
      )}
    </NoticeCard>
  );
}
