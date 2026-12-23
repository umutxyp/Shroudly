'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { exitWithPlace } from './exitPlace';
import { BugIcon, CableIcon, CheckIcon, GamepadIcon, MessageIcon, PhoneIcon, PowerThinIcon, SpinnerIcon, WifiIcon, ZapIcon } from './icons';
import ReportDialog from './ReportDialog';
import useReportOffered from './useReportOffered';
import Toast from './Toast';
import ClampedText from './ClampedText';
import { proxyNotice, PROXY_ACTIONS } from './proxyNotice';
import { OWN_SERVER_WHY } from './ownServerText';
import { bytesIn } from './StatsPanel';

export default function ControlPanel({ dpiStatus, onStatusChange }) {
  const { t, language, isRTL } = useLanguage();
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState(null);
  // "Something not working?" (ReportDialog) open.
  const [reportOpen, setReportOpen] = useState(false);
  // "Something not working?" only after Shroudly itself went wrong.
  const reportOn = useReportOffered();
  const [fixing, setFixing] = useState(false);
  const statusRef = useRef(null);
  const buttonsRef = useRef(null);
  const active = !!dpiStatus.active;
  const closeToast = useCallback(() => setToast(null), []);

  /* On, but browsers and most programs are not going through Shroudly (the
   * system proxy could not be set, needs an administrator's password, or
   * another program took it over): not "Protected". What happened and the
   * one button that fixes it are here, under the status, where the user
   * looks; the banner that used to say it could be closed and was easy to
   * read past. */
  const notRouting = active && !!dpiStatus.notRouting;
  // On, but the network itself has no internet: said so, instead of a
  // "Protected" that made the browser's proxy error look like Shroudly's.
  const offline = active && !notRouting && !!dpiStatus.offline;
  // The user's own server (Settings) is not carrying connections: said
  // first, it is why nothing opens.
  const ownServerDown = active && !notRouting && dpiStatus.ownServerDown ? dpiStatus.ownServerDown : null;
  // Working through it: the address sites see, said under "Protected"
  // (issue #66), so no site has to be opened to check.
  const ownServerExit = active && !notRouting && !offline && !ownServerDown && dpiStatus.ownServerExit ? dpiStatus.ownServerExit : null;
  const ownProxy = offline && !!dpiStatus.ownProxy;
  // The last way out (tor-route.js) at work: a line of its own under the
  // status, while it connects, carries sites, or could not get through.
  const lastResort = active && !notRouting && !offline && !ownServerDown && dpiStatus.lastResort ? dpiStatus.lastResort : null;
  // A site needs Tor and the user has not said yes yet (issue #77): asked
  // here, in the window, never in a dialog of its own.
  const torAsk = active && !notRouting && !offline && !ownServerDown && dpiStatus.torAsk != null ? dpiStatus.torAsk : null;
  const [torAnswering, setTorAnswering] = useState(false);
  const answerTor = async (yes) => {
    setTorAnswering(true);
    try { await window.electron.answerTor(yes); } catch {}
    setTorAnswering(false);
    onStatusChange();
  };
  // Only the country's own network answers: a shutdown, not "no internet".
  const nationalOnly = offline && !ownProxy && !!dpiStatus.nationalOnly;
  const pn = notRouting ? proxyNotice(dpiStatus.proxy, { active, advanced: dpiStatus.advanced }) : null;
  const fix = pn && pn.action ? PROXY_ACTIONS[pn.action] : null;
  const runFix = async () => {
    setFixing(true);
    try { await fix.run(pn); } catch {}
    setFixing(false);
    onStatusChange();
  };
  /* On its way up (at launch, after an update): "Starting…", not a red
   * "Not protected" inviting a press on Start. Meant to be on and the last
   * start failed: said under the status, with Repair, for as long as it
   * lasts; the system's error is in the log. */
  const starting = !active && !!dpiStatus.starting;
  const failed = !active && !starting && !!dpiStatus.failed;
  const [repair, setRepair] = useState(null);   // 'busy' | { missing }
  const runRepair = async () => {
    setRepair('busy');
    let r = null;
    try { r = await window.electron.repairApp(); } catch {}
    // Files missing: nothing starts until Shroudly is installed again.
    if (r && Array.isArray(r.missing) && r.missing.length) { setRepair({ missing: r.missing }); return; }
    try { await window.electron.startDPI(); } catch {}
    setRepair(null);
    onStatusChange();
  };
  // What Repair found stays said until protection runs.
  useEffect(() => { if (active) setRepair(null); }, [active]);

  const act = async (fn, okKey, failKey) => {
    if (typeof window === 'undefined' || !window.electron?.[fn]) {
      setToast({ message: t('desktopOnly'), type: 'warning' });
      return;
    }
    setLoading(true);
    try {
      const r = await window.electron[fn]();
      if (r?.success) {
        onStatusChange();
        // Started, but not working yet: the status says why, in amber, with
        // its button; a green "Protection started" would say the opposite.
        if (r.routed !== false) setToast({ message: t(okKey), type: 'success' });
      } else if (r?.code === 'security_blocked') {
        // An antivirus took or refused the engine: said plainly; the banner
        // above says what to do, never the engine's technical words.
        onStatusChange();
        setToast({ message: t('startBlockedBySecurity'), type: 'error' });
      } else {
        onStatusChange();
        // A failed start stays said under the status (failed, above); the
        // system's own words ("listen EADDRINUSE") are in the log.
        if (fn !== 'startDPI') setToast({ message: t(failKey), type: 'error' });
      }
    } catch {
      onStatusChange();
      if (fn !== 'startDPI') setToast({ message: t(failKey), type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const onClick = () => (active
    ? act('stopDPI', 'protectionStopped', 'stopFailed')
    : act('startDPI', 'protectionStarted', 'startFailed'));

  // On but not working (browsers not going through it, or the user's own
  // server not answering): the circle in amber, as the title.
  const warned = notRouting || !!ownServerDown;
  const busy = loading || starting;
  const look = warned ? 'warn' : active ? 'on' : busy ? 'busy' : 'off';
  const orbLabel = busy ? (active ? t('stopping') : t('starting')) : active ? t('stop') : t('start');
  const net = active ? netLabel(dpiStatus.net, language, t) : null;
  const modes = Array.isArray(dpiStatus.modes) ? dpiStatus.modes : [];
  const last = active && !warned && !offline ? dpiStatus.lastOpened : null;

  return (
    <>
      {toast && <Toast message={toast.message} detail={toast.detail} type={toast.type} onClose={closeToast} />}

      {/* The B design: the screen's name and the network on top, the one
          round button, the state in large type, the modes at work, the last
          site opened. */}
      <div className="b-page power-panel flex min-h-full flex-col">
        {/* The page's name for screen readers only: the tab bar already
            says where you are, and a small word over the button looked lost.
            The network, when on, in a quiet pill in the middle. */}
        <div className="flex min-h-[26px] items-center justify-center">
          <h1 className="sr-only">{t('navProtection')}</h1>
          {net && (
            <span className="b-net flex min-w-0 shrink items-center gap-1.5 text-[12px]" style={{ color: 'var(--text-dim)' }}>
              <net.Icon className="h-3.5 w-3.5" />
              <span className="truncate">{net.text}</span>
            </span>
          )}
        </div>

        <div className="flex flex-col items-center gap-[18px] py-2">
          {/* The round button starts and stops, for the mouse, the keyboard
              and screen readers alike. */}
          <div className="b-halo flex items-center justify-center" data-look={look}>
            <button type="button" data-orb data-tour="power"
                    onClick={onClick} disabled={busy || repair === 'busy'} aria-busy={busy}
                    aria-label={orbLabel} title={orbLabel}
                    className="b-orb flex flex-col items-center justify-center gap-2" data-look={look}>
              {busy ? <SpinnerIcon className="spin h-10 w-10" /> : <PowerThinIcon className="h-10 w-10" />}
              <span className="b-orb-label">{busy ? '' : active ? t('orbOn') : t('orbOff')}</span>
            </button>
          </div>

          {/* Status text */}
          <div ref={statusRef} className="flex w-full max-w-sm flex-col gap-1.5 text-center" aria-live="polite">
            <h2 className="b-state wrap-anywhere"
                style={{ color: notRouting || ownServerDown ? 'var(--warn)' : 'var(--text)' }}>
              {notRouting ? t('notWorkingYet') : ownServerDown ? t('ownServerDown') : ownProxy ? t('ownProxyTitle') : nationalOnly ? t('nationalOnlyTitle') : offline ? t('noInternet') : active ? t('protected') : starting ? t('starting') : t('notProtected')}
            </h2>
            {notRouting ? (
              <ClampedText text={t(pn ? pn.body : 'proxyFailedBody', pn ? pn.params : undefined)} lines={5}
                           className="text-[13px] leading-snug" style={{ color: 'var(--text-dim)' }} />
            ) : starting ? null : repair && repair.missing ? (
              <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: 'var(--warn)' }}>
                {t('repairFilesMissing', { files: repair.missing.join(', ') })}{' '}
                <a href="https://github.com/umutxyp/Shroudly/releases/latest" target="_blank" rel="noreferrer"
                   className="font-semibold underline">{t('repairDownload')}</a>
              </p>
            ) : ownServerDown ? (
              <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>
                {t('ownServerDownBody', {
                  server: ownServerDown.server,
                  why: t(OWN_SERVER_WHY[ownServerDown.why] || 'ownServerWhyProtocol'),
                  path: [t('navSettings'), t('tabSharing'), t('ownServer')].join(isRTL ? ' ← ' : ' → '),
                })}
              </p>
            ) : nationalOnly ? (
              <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>
                {t('nationalOnlyBody')}{' '}
                <a href={`https://github.com/umutxyp/Shroudly/wiki/Shutdowns-${language}`} target="_blank" rel="noreferrer"
                   className="font-semibold underline">{t('nationalOnlyHelp')}</a>
              </p>
            ) : failed ? (
              <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: 'var(--warn)' }}>{t('startFailedBody', { repair: t('repairApp') })}</p>
            ) : (
              <p className="m-0 text-[13px] leading-snug" style={{ color: !active && dpiStatus.blocked ? 'var(--warn)' : 'var(--text-dim)' }}>
                {ownProxy ? t('ownProxyBody') : offline ? t('noInternetBody') : ownServerExit ? t('ownServerExit', { ip: exitWithPlace(ownServerExit.ip, ownServerExit.loc, language) })
                  : active ? null : dpiStatus.blocked ? t('securityStatus') : t('dpiBypassStopped')}
              </p>
            )}
            {lastResort && (
              <p className="m-0 text-[12px] leading-snug wrap-anywhere" style={{ color: lastResort.state === 'failed' ? 'var(--warn)' : 'var(--text-faint)' }}>
                {lastResort.state === 'ready' ? t('lastResortReady')
                  : lastResort.state === 'failed' ? t('lastResortFailed')
                  : lastResort.state === 'downloading' ? t('lastResortDownloading', { progress: lastResort.progress || 0 })
                  : t('lastResortStarting', { progress: lastResort.progress || 0 })}
              </p>
            )}
          </div>
        </div>

        {/* While it works: what it did, in three numbers that move (blocked
            sites opened, how long it has run, the traffic it carried). */}
        {active && !warned && !offline && !starting && (
          <div className="b-card flex gap-3 p-4" data-home-tiles>
            {[[fmtInt(dpiStatus.opened || 0, language), t('homeSitesOpened'), 'opened'],
              [duration((dpiStatus.stats && dpiStatus.stats.uptime) || 0, language), t('uptime'), 'uptime'],
              [bytesIn(((dpiStatus.stats && dpiStatus.stats.bytesUp) || 0) + ((dpiStatus.stats && dpiStatus.stats.bytesDown) || 0), language), t('dataTransferred'), 'bytes']].map(([v, l, k]) => (
              <div key={k} data-tile={k} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
                <span className="b-stat truncate font-semibold" dir="ltr">{v}</span>
                <span className="text-[11.5px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{l}</span>
              </div>
            ))}
          </div>
        )}

        {torAsk != null && (
          <div data-tor-ask className="b-card p-4">
            <p className="m-0 text-[14px] font-semibold leading-snug wrap-anywhere" style={{ color: 'var(--text)' }}>
              {t('torAskTitle', { host: torAsk || '…' })}
            </p>
            <p className="mt-1 mb-0 text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>
              {t('torAskCard', { host: torAsk || '…' })}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={torAnswering} onClick={() => answerTor(true)}
                      className="btn btn-primary rounded-full px-4 py-2 text-[13px] font-semibold">
                <span className="min-w-0 wrap-anywhere">{t('torAskYes')}</span>
              </button>
              <button type="button" disabled={torAnswering} onClick={() => answerTor(false)}
                      className="btn btn-ghost rounded-full px-4 py-2 text-[13px] font-semibold">
                <span className="min-w-0 wrap-anywhere">{t('torAskNo')}</span>
              </button>
            </div>
          </div>
        )}

        {/* What fixes it, when something is wrong: Repair, or the one button
            for the proxy (proxyNotice.js). */}
        <div ref={buttonsRef} className="flex w-full flex-col items-center gap-3 empty:hidden">
          {failed && !(repair && repair.missing) && (
            <button type="button" onClick={runRepair} disabled={repair === 'busy'} aria-busy={repair === 'busy'}
                    className="btn btn-warn w-full max-w-xs rounded-full px-5 py-3 text-[14px] font-semibold">
              {repair === 'busy' && <SpinnerIcon className="spin h-[16px] w-[16px]" />}
              <span className="min-w-0 wrap-anywhere">{t('repairApp')}</span>
            </button>
          )}
          {fix && (
            <button type="button" onClick={runFix} disabled={fixing} aria-busy={fixing} data-proxy-action={pn.action}
                    className="btn btn-primary w-full max-w-xs rounded-full px-5 py-3 text-[14px] font-semibold">
              {fixing && <SpinnerIcon className="spin h-[16px] w-[16px]" />}
              <span className="min-w-0 wrap-anywhere">{t(fix.label)}</span>
            </button>
          )}
        </div>

        {/* The modes this computer has: on ones filled, off ones outlined. */}
        {modes.length > 0 && (
          <div className="flex flex-wrap justify-center gap-2">
            {modes.map((m) => {
              const Icon = MODE_ICONS[m.id];
              return (
                <span key={m.id} data-mode={m.id} data-on={m.on ? '1' : '0'} className="b-chip" >
                  {Icon && <Icon className="h-3.5 w-3.5" />}
                  <span className="min-w-0 wrap-anywhere">{modeName(t, m.id)}</span>
                </span>
              );
            })}
          </div>
        )}

        {/* The last blocked site opened. */}
        {last && last.host && (
          <div className="b-card flex items-center gap-3 px-4 py-3.5" data-last-opened>
            <span className="b-tick flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full">
              <CheckIcon className="h-4 w-4" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[14px] font-semibold" dir="auto">{t('lastOpenedTitle', { host: last.host })}</span>
              <span className="truncate text-[12px]" style={{ color: 'var(--text-dim)' }}>
                {/* A site opened with a technique already known has no time of its own. */}
                {Number.isFinite(last.ms) ? t('lastOpenedVia', { strategy: last.strategy || '—', time: seconds(last.ms, language) })
                  : last.strategy ? t('lastOpenedKnown', { strategy: last.strategy }) : t('wasBlocked')}
              </span>
            </div>
            <span className="shrink-0 text-[12px]" style={{ color: 'var(--text-faint)' }}>{ago(last.at, language)}</span>
          </div>
        )}

        {/* Telling us what does not work, after Shroudly itself went wrong. */}
        {reportOn && (
          <div className="flex justify-center">
            <button type="button" onClick={() => setReportOpen(true)} data-report-link
                    className="row-hover inline-flex max-w-xs items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium"
                    style={{ color: 'var(--text-dim)' }}>
              <BugIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span className="min-w-0 wrap-anywhere">{t('reportLink')}</span>
            </button>
          </div>
        )}
        {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}
      </div>
    </>
  );
}

const MODE_ICONS = { apps: GamepadIcon, advanced: ZapIcon, discord: MessageIcon };
function modeName(t, id) {
  if (id === 'apps') return t('appModeLabel').replace(/\s*[(（][^)）]*[)）]\s*$/, '');
  if (id === 'advanced') return t('advancedRowTitle');
  return t('discordModeLabel');
}

/* The network, as the system names it: Wi-Fi, mobile data, a VPN, or
 * Windows' own name for the connection ("Ethernet 2"); nothing when it is
 * only a device name (en0, eth0). */
function netLabel(n, language, t) {
  if (!n) return null;
  let place = '';
  try { place = n.loc ? new Intl.DisplayNames([language], { type: 'region' }).of(n.loc) || '' : ''; } catch {}
  let kind = null;
  const name = String(n.name || '');
  if (n.kind === 'Wi-Fi') kind = { Icon: WifiIcon, text: 'Wi-Fi' };
  else if (n.kind === 'mobile') kind = { Icon: PhoneIcon, text: t('netMobile') };
  else if (n.kind === 'wired') kind = { Icon: CableIcon, text: t('netWired') };
  else if (name && !/^(en|eth|eno|enp|ens|wl|wlan|wlp|utun|tun|tap|pdp_ip|rmnet|ww|bridge|br)\d/i.test(name)) {
    kind = { Icon: /wi-?fi|wlan|wireless|kablosuz/i.test(name) ? WifiIcon : CableIcon, text: name };
  }
  const text = [kind && kind.text, place].filter(Boolean).join(' · ');
  return text ? { Icon: kind ? kind.Icon : WifiIcon, text } : null;
}

function fmtInt(n, language) {
  try { return new Intl.NumberFormat(language).format(n); } catch { return String(n); }
}
function unit(n, u, language) {
  let s;
  try { s = new Intl.NumberFormat(language, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 1 }).format(n); } catch { return `${n} ${u[0]}`; }
  // Turkish and Azerbaijani write "2 sa 14 dk", not "2 sa. 14 dk.".
  return /^(tr|az)\b/.test(language) ? s.replace(/\.$/, '') : s;
}
function duration(ms, language) {
  const min = Math.floor(ms / 60000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${unit(h, 'hour', language)} ${unit(m, 'minute', language)}` : unit(m, 'minute', language);
}
function seconds(ms, language) {
  return Number.isFinite(ms) && ms >= 0 ? unit(Math.round(ms / 100) / 10, 'second', language) : '—';
}
/* "now", "3 min ago", in the user's language. */
function ago(at, language) {
  const sec = Math.max(0, Math.round((Date.now() - (at || Date.now())) / 1000));
  try {
    const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
    if (sec < 45) return rtf.format(0, 'second');
    if (sec < 3600) return rtf.format(-Math.round(sec / 60), 'minute');
    return rtf.format(-Math.round(sec / 3600), 'hour');
  } catch { return ''; }
}
