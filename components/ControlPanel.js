'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { exitWithPlace } from './exitPlace';
import { ArrowDownIcon, ArrowUpIcon, BugIcon, CableIcon, GlobeIcon, PhoneIcon, RouteIcon, ShieldCheckIcon, ShieldIcon, SpinnerIcon, WifiIcon } from './icons';
import WorldMap, { flagOf } from './WorldMap';
import SitesPanel from './SitesPanel';
import useConnections from './useConnections';
import { duration, fmtInt, rate } from './fmt';
import { countryName } from './intl';
import ReportDialog from './ReportDialog';
import QuickModes from './QuickModes';
import useReportOffered from './useReportOffered';
import Toast from './Toast';
import ClampedText from './ClampedText';
import { proxyNotice, PROXY_ACTIONS } from './proxyNotice';
import ProxyAddress from './ProxyAddress';
import WhyLine from './WhyLine';
import { NoticeActions, NoticeCard, NoticeSlot, noticeBtn } from './Notice';
import { OWN_SERVER_WHY } from './ownServerText';
import { bytesIn } from './StatsPanel';

export default function ControlPanel({ dpiStatus, onStatusChange, onMessage }) {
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
  // The network waits for the user to sign in (a hotel's Wi-Fi): what to do,
  // with the page one press away. Shroudly has stepped aside for it already
  // (portal.js) and carries on by itself.
  const portal = active && !notRouting && dpiStatus.portal ? dpiStatus.portal : null;
  // On, but the network itself has no internet: said so, instead of a
  // "Protected" that made the browser's proxy error look like Shroudly's.
  const offline = active && !notRouting && (!!dpiStatus.offline || !!portal);
  // The user's own server (Settings) is not carrying connections: said
  // first, it is why nothing opens.
  const ownServerDown = active && !notRouting && !portal && dpiStatus.ownServerDown ? dpiStatus.ownServerDown : null;
  // Working through it: the address sites see, said under "Protected"
  // (issue #66), so no site has to be opened to check.
  const ownServerExit = active && !notRouting && !offline && !ownServerDown && dpiStatus.ownServerExit ? dpiStatus.ownServerExit : null;
  const ownProxy = offline && !portal && !!dpiStatus.ownProxy;
  // Proxy only (Settings → Connection): only programs set to Shroudly's
  // address go through it, so never "Protected", but where it is.
  const proxyOnly = active && !!dpiStatus.proxy && dpiStatus.proxy.code === 'proxy_only';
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
  const nationalOnly = offline && !portal && !ownProxy && !!dpiStatus.nationalOnly;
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
  // server not answering): amber, as the title.
  const warned = notRouting || !!ownServerDown;
  const busy = loading || starting;
  const look = warned ? 'warn' : active ? 'on' : busy ? 'busy' : 'off';
  const powerLabel = busy ? (active ? t('stopping') : t('starting')) : active ? t('stop') : t('start');
  const net = active ? netLabel(dpiStatus.net, language, t) : null;
  const last = active && !warned && !offline ? dpiStatus.lastOpened : null;
  const working = active && !warned && !offline && !starting;

  // The country this network is in: the engine's look through itself while
  // protection is on, else the app's own (home-loc.js, on or off, kept from
  // the last run); remembered here too for the map.
  const country = (v) => (/^[A-Z]{2}$/.test(v || '') ? v : null);
  const loc = (active && dpiStatus.net && country(dpiStatus.net.loc)) || country(dpiStatus.homeLoc);
  const [lastLoc, setLastLoc] = useState(null);
  useEffect(() => {
    try {
      if (loc) { localStorage.setItem('shroudly_mapLoc', loc); setLastLoc(loc); }
      else setLastLoc((p) => p || (/^[A-Z]{2}$/.test(localStorage.getItem('shroudly_mapLoc') || '') ? localStorage.getItem('shroudly_mapLoc') : null));
    } catch {}
  }, [loc]);
  const home = loc || lastLoc;
  // The city there, once known (kept with the country it is in).
  const at = dpiStatus.homePlace && dpiStatus.homePlace.cc === home ? dpiStatus.homePlace : null;
  const homeName = placeName(home, language);
  // Where Shroudly is open now (2.7.16): how many in each country and city,
  // read while the window is seen and protection is on (presence.js counts
  // only then), every 15 s so people coming and going show up by themselves.
  const [crowd, setCrowd] = useState(null);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getOnlineMap || !active) { setCrowd(null); return undefined; }
    let alive = true;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      e.getOnlineMap().then((m) => { if (alive) setCrowd(m && m.countries ? m : null); }).catch(() => {});
    };
    read();
    const timer = setInterval(read, 15000);
    document.addEventListener('visibilitychange', read);
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', read); };
  }, [active]);
  const intOf = useCallback((n) => fmtInt(n, language), [language]);
  const nameOf = useCallback((cc) => cachedName(cc, language), [language]);

  // The user's own server, while it carries the traffic: a line to its country.
  const exitLoc = ownServerExit && /^[A-Z]{2}$/.test(ownServerExit.loc || '') ? ownServerExit.loc : null;

  // Download and upload speed, from the counters the status brings every second.
  const [speed, setSpeed] = useState({ down: [], up: [] });
  const prev = useRef(null);
  useEffect(() => {
    const s = dpiStatus.stats || {};
    const now = Date.now();
    const p = prev.current;
    prev.current = { at: now, down: Number(s.bytesDown) || 0, up: Number(s.bytesUp) || 0 };
    if (!active) { setSpeed({ down: [], up: [] }); return; }
    if (!p || now - p.at < 400) return;
    const sec = (now - p.at) / 1000;
    const d = Math.max(0, (prev.current.down - p.down) / sec);
    const u = Math.max(0, (prev.current.up - p.up) / sec);
    setSpeed((o) => ({ down: [...o.down, d].slice(-40), up: [...o.up, u].slice(-40) }));
  }, [dpiStatus.stats, active]);

  const wide = useWide();
  const { data } = useConnections(active && wide);

  const stateTitle = notRouting ? t('notWorkingYet') : portal ? t('portalTitle') : ownServerDown ? t('ownServerDown') : ownProxy ? t('ownProxyTitle') : nationalOnly ? t('nationalOnlyTitle') : offline ? t('noInternet') : proxyOnly ? t('routeProxy') : active ? t('protected') : starting ? t('starting') : t('notProtected');
  const stateColor = warned || offline ? 'var(--warn)' : active ? 'var(--ok)' : starting ? 'var(--text-dim)' : 'var(--warn)';
  const StateIcon = active && !warned && !offline ? ShieldCheckIcon : ShieldIcon;

  // Which address sites see through the user's own server, said in the
  // status region (screen readers, and the e2e check read it there).
  // The address itself is shown in the strip / the card below.
  const exitLine = working && ownServerExit && (
    <span className="sr-only">{t('ownServerExit', { ip: exitWithPlace(ownServerExit.ip, ownServerExit.loc, language) })}</span>
  );
  const detail = notRouting ? (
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
  ) : ownProxy || offline || (!active && (dpiStatus.blocked || !wide)) ? (
    <p className="m-0 text-[13px] leading-snug wrap-anywhere" style={{ color: !active && dpiStatus.blocked ? 'var(--warn)' : 'var(--text-dim)' }}>
      {portal ? t('portalBody') : ownProxy ? t('ownProxyBody') : offline ? t('noInternetBody') : dpiStatus.blocked ? t('securityStatus') : t('dpiBypassStopped')}
    </p>
  ) : proxyOnly ? <ProxyAddress proxy={dpiStatus.proxy} t={t} /> : null;

  const lastResortLine = lastResort && (
    <p className="m-0 text-[12px] leading-snug wrap-anywhere" style={{ color: lastResort.state === 'failed' ? 'var(--warn)' : 'var(--text-faint)' }}>
      {lastResort.state === 'ready' ? t('lastResortReady')
        : lastResort.state === 'failed' ? t('lastResortFailed')
        : lastResort.state === 'downloading' ? t('lastResortDownloading', { progress: lastResort.progress || 0 })
        : t('lastResortStarting', { progress: lastResort.progress || 0 })}
    </p>
  );

  const torAskCard = torAsk != null && (
    <NoticeCard data-tor-ask Icon={RouteIcon} title={t('torAskTitle', { host: torAsk || '…' })}
                body={<p className="notice-body wrap-anywhere">{t('torAskCard', { host: torAsk || '…' })}</p>}>
      <WhyLine host={torAsk} />
      <NoticeActions>
        <button type="button" disabled={torAnswering} onClick={() => answerTor(true)} className={noticeBtn()}>{t('torAskYes')}</button>
        <button type="button" disabled={torAnswering} onClick={() => answerTor(false)} className={noticeBtn(false)}>{t('torAskNo')}</button>
      </NoticeActions>
    </NoticeCard>
  );

  // What fixes it, when something is wrong: Repair, or the one button for
  // the proxy (proxyNotice.js).
  const fixButtons = (failed && !(repair && repair.missing)) || fix || portal ? (
    <div ref={buttonsRef} className="flex w-full flex-col items-center gap-3">
      {failed && !(repair && repair.missing) && (
        <button type="button" onClick={runRepair} disabled={repair === 'busy'} aria-busy={repair === 'busy'}
                className="btn btn-warn w-full max-w-xs rounded-[10px] px-5 py-3 text-[14px] font-semibold">
          {repair === 'busy' && <SpinnerIcon className="spin h-[16px] w-[16px]" />}
          <span className="min-w-0 wrap-anywhere">{t('repairApp')}</span>
        </button>
      )}
      {portal && (
        <a href={portal} target="_blank" rel="noreferrer" data-portal
           className="btn btn-primary w-full max-w-xs rounded-[10px] px-5 py-3 text-[14px] font-semibold">
          <WifiIcon className="h-[16px] w-[16px]" />
          <span className="min-w-0 wrap-anywhere">{t('portalOpen')}</span>
        </a>
      )}
      {fix && (
        <button type="button" onClick={runFix} disabled={fixing} aria-busy={fixing} data-proxy-action={pn.action}
                className="btn btn-primary w-full max-w-xs rounded-[10px] px-5 py-3 text-[14px] font-semibold">
          {fixing && <SpinnerIcon className="spin h-[16px] w-[16px]" />}
          <span className="min-w-0 wrap-anywhere">{t(fix.label)}</span>
        </button>
      )}
    </div>
  ) : null;

  // Telling us what does not work, after Shroudly itself went wrong.
  const reportLink = reportOn && (
    <div className="flex justify-center">
      <button type="button" onClick={() => setReportOpen(true)} data-report-link
              className="row-hover inline-flex max-w-xs items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium"
              style={{ color: 'var(--text-dim)' }}>
        <BugIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
        <span className="min-w-0 wrap-anywhere">{t('reportLink')}</span>
      </button>
    </div>
  );

  // The one switch: Stop (quiet) while on, Start (the accent) while off.
  const power = (extra = '') => (
    <button type="button" data-power data-map-over data-tour="power"
            onClick={onClick} disabled={busy || repair === 'busy'} aria-busy={busy}
            aria-label={powerLabel} title={powerLabel}
            className={`power-btn ${active ? 'btn btn-ghost' : 'btn btn-primary'} ${extra}`} data-look={look}>
      {busy && <SpinnerIcon className="spin h-4 w-4" />}
      <span className="min-w-0 truncate">{busy ? powerLabel : active ? t('powerStop') : t('powerStart')}</span>
    </button>
  );

  const place = (size, cc = home) => (
    <span className="flex min-w-0 items-center gap-2.5">
      {cc ? <Flag cc={cc} size={size} /> : <GlobeIcon className="h-5 w-5" style={{ color: 'var(--text-faint)' }} />}
      <span className="truncate">{(cc === home ? homeName : placeName(cc, language)) || t('unknownPlace')}</span>
      {/* How many are open in that country now, as beside its name on the map. */}
      {crowd && crowd.countries && crowd.countries[cc] ? <span className="on-count num" title={t('onlineNow')}><span className="sr-only">{t('onlineNow')}: </span>{fmtInt(crowd.countries[cc], language)}</span> : null}
    </span>
  );
  // Where sites see the user: the own server's country while it carries the
  // traffic, else the user's own place.
  const fromLoc = working && exitLoc ? exitLoc : home;

  const totalBytes = ((dpiStatus.stats && dpiStatus.stats.bytesUp) || 0) + ((dpiStatus.stats && dpiStatus.stats.bytesDown) || 0);
  const tiles = [
    [fmtInt(dpiStatus.opened || 0, language), t('homeSitesOpened'), 'opened'],
    [duration((dpiStatus.stats && dpiStatus.stats.uptime) || 0, language), t('uptime'), 'uptime'],
    [bytesIn(totalBytes, language), t('dataTransferred'), 'bytes'],
  ];
  const curDown = speed.down.length ? speed.down[speed.down.length - 1] : 0;
  const curUp = speed.up.length ? speed.up[speed.up.length - 1] : 0;
  const mapLabel = homeName ? t('mapAria', { country: homeName }) : t('mapAriaWorld');
  const technique = last && last.strategy ? last.strategy : '—';
  const seenIp = ownServerExit ? exitWithPlace(ownServerExit.ip, ownServerExit.loc, language) : t('yourOwnIp');

  const notices = (
    <>
      {torAskCard}
      <NoticeSlot hold={torAsk != null} />
      {fixButtons}
      {reportLink}
    </>
  );

  return (
    <>
      {toast && <Toast message={toast.message} detail={toast.detail} type={toast.type} onClose={closeToast} />}
      <h1 className="sr-only">{t('navProtection')}</h1>

      {wide ? (
        <div className="pp" data-look={look}>
          <SitesPanel active={active} data={data} />
          <section className="pp-main">
            <WorldMap className="pp-map" home={home} place={at} to={exitLoc} tone={look === 'on' ? 'on' : look === 'off' ? 'off' : 'warn'} zoom={3.4} label={mapLabel} crowd={crowd} placeName={nameOf} fmt={intOf} />
            <div className="pp-head" data-map-free ref={statusRef} aria-live="polite">
              <h2 className="pp-place" data-map-over>{place(26)}</h2>
              <p className="pp-state" data-map-over style={{ color: stateColor }}>
                <StateIcon className="h-4 w-4" />
                <span className="min-w-0 wrap-anywhere"><span>{stateTitle}</span>{net ? <span style={{ color: 'var(--text-dim)' }}> · {net.text}</span> : null}</span>
              </p>
              {detail && <div className="pp-detail">{detail}</div>}
              {exitLine}
              {lastResortLine}
              {power('px-6')}
            </div>
            <div className="pp-notices">{notices}</div>
            {working && (
              <div className="pp-strip" data-home-tiles>
                <div className="pp-cell" data-tile="state">
                  <span className="pp-cell-v flex items-center gap-1.5" style={{ color: 'var(--ok)' }}><ShieldCheckIcon className="h-4 w-4" />{proxyOnly ? t('routeProxy') : t('protected')}</span>
                  <span className="pp-cell-k num">{duration((dpiStatus.stats && dpiStatus.stats.uptime) || 0, language)}</span>
                </div>
                <div className="pp-cell" data-tile="opened">
                  <span className="pp-cell-k">{t('homeSitesOpened')}</span>
                  <span className="pp-cell-v num">{fmtInt(dpiStatus.opened || 0, language)}</span>
                </div>
                <div className="pp-cell" data-tile="ip">
                  <span className="pp-cell-k">{t('sitesSeeIp')}</span>
                  <span className="pp-cell-v leading-snug" dir="auto">{seenIp}</span>
                </div>
                <div className="pp-cell" data-tile="technique">
                  <span className="pp-cell-k">{t('techniqueLabel')}</span>
                  <span className="pp-cell-v truncate" dir="ltr">{technique}</span>
                </div>
                <div className="pp-cell" data-tile="bytes">
                  <span className="pp-cell-k">{t('dataTransferred')}</span>
                  <span className="pp-cell-v num">{bytesIn(totalBytes, language)}</span>
                </div>
                <div className="pp-cell pp-speed" data-tile="speed">
                  <span className="pp-cell-k">{t('download')} · {t('upload')}</span>
                  <span className="pp-cell-v num flex flex-wrap gap-x-3 text-[13px]">
                    <span className="inline-flex items-center gap-1"><ArrowDownIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />{rate(curDown, language)}</span>
                    <span className="inline-flex items-center gap-1"><ArrowUpIcon className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />{rate(curUp, language)}</span>
                  </span>
                  <Spark down={speed.down} up={speed.up} />
                </div>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="pm" data-look={look}>
          <WorldMap className="pm-map" home={home} place={at} to={exitLoc} tone={look === 'on' ? 'on' : look === 'off' ? 'off' : 'warn'} zoom={4.2} label={mapLabel} crowd={crowd} placeName={nameOf} fmt={intOf} />
          <div className="pm-top b-card" ref={statusRef} aria-live="polite">
            <p className="pm-state" data-look={look} style={{ color: stateColor }}>
              <StateIcon className="h-[18px] w-[18px]" />
              <span className="min-w-0 wrap-anywhere">{stateTitle}</span>
            </p>
            {working ? (
              /* (Not read out by itself: the numbers move every second.) */
              <div aria-live="off">
              <div className="pm-tiles" data-home-tiles>
                {tiles.map(([v, l, k]) => (
                  <div key={k} data-tile={k} className="flex min-w-0 flex-1 flex-col items-center gap-0.5 text-center">
                    <span className="num truncate text-[16px] font-semibold" dir="ltr">{v}</span>
                    <span className="text-[11.5px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{l}</span>
                  </div>
                ))}
              </div>
              <div className="pm-speed" data-tile="speed">
                <span title={t('download')}><ArrowDownIcon className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} /><span className="sr-only">{t('download')}: </span><span className="num">{rate(curDown, language)}</span></span>
                <span title={t('upload')}><ArrowUpIcon className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} /><span className="sr-only">{t('upload')}: </span><span className="num">{rate(curUp, language)}</span></span>
              </div>
              </div>
            ) : (detail || lastResortLine) ? (
              <div className="pm-detail">{detail}{lastResortLine}</div>
            ) : null}
            {exitLine}
            {working && (proxyOnly || lastResortLine) && <div className="pm-detail">{proxyOnly ? detail : null}{lastResortLine}</div>}
          </div>
          <div className="pm-notices">{notices}</div>
          <QuickModes modes={dpiStatus.modes} active={dpiStatus.active} onChanged={onStatusChange} onMessage={onMessage} variant="chips" />
          <div className="pm-card b-card">
            <span className="text-[12px]" style={{ color: 'var(--text-faint)' }}>{active ? t('sitesOpenFrom') : t('youAreIn')}</span>
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[15px] font-semibold">{place(26, fromLoc)}</span>
                <span className="truncate text-[12.5px]" dir="auto" style={{ color: 'var(--text-dim)' }}>
                  {[working && ownServerExit && ownServerExit.ip, net && net.text, working && !ownServerExit && last && last.strategy, working && duration((dpiStatus.stats && dpiStatus.stats.uptime) || 0, language)].filter(Boolean).join(' · ')}
                </span>
              </span>
            </div>
            {power('w-full justify-center')}
          </div>
        </div>
      )}
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}
    </>
  );
}

/* The window is wide enough for the site list beside the map. */
function useWide() {
  const q = '(min-width: 980px)';
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return wide;
}

/* Download (accent) and upload (green) over the last 40 seconds. */
function Spark({ down, up }) {
  const W = 220; const H = 30;
  const max = Math.max(1, ...down, ...up);
  const line = (v) => (v.length < 2 ? '' : v.map((x, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * W).toFixed(1)} ${(H - 2 - (x / max) * (H - 4)).toFixed(1)}`).join(''));
  const d = line(down); const u = line(up);
  return (
    <svg className="pp-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      {d && <path d={`${d}L${W} ${H}L0 ${H}Z`} className="spark-fill" />}
      {d && <path d={d} className="spark-down" />}
      {u && <path d={u} className="spark-up" />}
    </svg>
  );
}

/* A country's flag: the picture where the system draws flag emoji, else its
 * two letters in a small box (Windows draws no flags). */
export function Flag({ cc, size = 22 }) {
  const [emoji, setEmoji] = useState(true);
  useEffect(() => { setEmoji(!/^win/i.test(window.electron?.platform || '') && !/Windows/i.test(navigator.userAgent || '')); }, []);
  if (!/^[A-Z]{2}$/.test(cc || '')) return null;
  if (!emoji) return <span className="flag-code" style={{ fontSize: Math.round(size * 0.42), height: Math.round(size * 0.74), minWidth: size }} aria-hidden>{cc}</span>;
  return <span className="flag-emoji" style={{ fontSize: Math.round(size * 0.92) }} aria-hidden>{flagOf(cc)}</span>;
}

/* The same, kept: the map asks for every country's name as it moves. */
const nameCache = new Map();
function cachedName(cc, language) {
  const k = `${language}|${cc}`;
  if (!nameCache.has(k)) nameCache.set(k, placeName(cc, language));
  return nameCache.get(k);
}

function placeName(cc, language) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  return countryName(cc, language);
}

/* The network, as the system names it: Wi-Fi, mobile data, a VPN, or
 * Windows' own name for the connection ("Ethernet 2"); nothing when it is
 * only a device name (en0, eth0). */
function netLabel(n, language, t) {
  if (!n) return null;
  let kind = null;
  const name = String(n.name || '');
  if (n.kind === 'Wi-Fi') kind = { Icon: WifiIcon, text: 'Wi-Fi' };
  else if (n.kind === 'mobile') kind = { Icon: PhoneIcon, text: t('netMobile') };
  else if (n.kind === 'wired') kind = { Icon: CableIcon, text: t('netWired') };
  else if (/\p{L}/u.test(name) && !/^(en|eth|eno|enp|ens|wl|wlan|wlp|utun|tun|tap|pdp_ip|rmnet|ww|bridge|br)\d/i.test(name)) {
    kind = { Icon: /wi-?fi|wlan|wireless|kablosuz/i.test(name) ? WifiIcon : CableIcon, text: name };
  }
  return kind ? { Icon: kind.Icon, text: kind.text } : null;
}
