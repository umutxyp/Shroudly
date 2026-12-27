'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { ArrowRightIcon, GlobeIcon, ServerIcon, ZapIcon } from './icons';
import { agoMs, fmtInt } from './fmt';
import { serverShown } from './ownServerText';
import { exitWithPlace } from './exitPlace';
import useConnections, { bypassed, sitesOf, torChosen } from './useConnections';
import { SiteBadge, routeText, routeTone } from './SitesPanel';

/* The Routes page: the ways Shroudly opens a site, in the order it tries
 * them, each with what it is doing now, and the sites of this session with
 * the way each went.
 *
 * Without the user's own server: the direct way first (the engine's
 * techniques, the user's own address), Tor last, only for a site nothing
 * else opens (and only if the user allows it). With the user's own server:
 * every site goes through it, so the other two are not used (main.js). */

function Card({ step, Icon, title, state, tone, rows, children, dim }) {
  return (
    <section className="route-card b-card" data-dim={dim ? '1' : '0'}>
      <div className="flex items-center gap-2.5">
        <span className="route-icon"><Icon className="h-[18px] w-[18px]" /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          {step && <span className="text-[12px]" style={{ color: 'var(--text-faint)' }}>{step}</span>}
          <span className="truncate text-[15px] font-semibold">{title}</span>
        </span>
      </div>
      <span className="text-[12.5px] font-semibold wrap-anywhere" style={{ color: tone }}>{state}</span>
      <div className="route-rows">
        {rows.filter(Boolean).map(([k, v]) => (
          <div key={k} className="route-row">
            <span style={{ color: 'var(--text-dim)' }}>{k}</span>
            <span className="num min-w-0 text-end font-medium wrap-anywhere" dir="auto">{v}</span>
          </div>
        ))}
      </div>
      {children && <div className="mt-auto pt-1">{children}</div>}
    </section>
  );
}

export default function RoutesPanel({ dpiStatus, onOpenSettings }) {
  const { t, language } = useLanguage();
  const active = !!dpiStatus.active;
  const { data, setTor } = useConnections(active);
  const [cfg, setCfg] = useState({ ownServer: '', torLastResort: false });
  const [tor, setTorState] = useState(null);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getAllSettings) return undefined;
    let alive = true;
    const load = () => {
      e.getAllSettings().then((s) => { if (alive && s) setCfg({ ownServer: s.ownServer || '', torLastResort: s.torLastResort === true }); }).catch(() => {});
      e.getTorStatus?.().then((x) => { if (alive) setTorState(x || null); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  const sites = useMemo(() => sitesOf(data.rows), [data.rows]);
  const count = (route) => sites.filter((r) => r.route === route).length;
  const own = cfg.ownServer ? serverShown(cfg.ownServer) || t('ownServer') : '';
  const ownOn = !!own;
  const ownDown = active && dpiStatus.ownServerDown;
  const ownExit = active && dpiStatus.ownServerExit;
  const torUnsupported = tor && tor.unsupported;
  const last = active && dpiStatus.lastOpened;
  const sitesN = (n) => fmtInt(n, language);

  const direct = (
    <Card key="direct" step={ownOn ? null : t('routeStep', { n: 1 })} Icon={ZapIcon} title={t('routeDirect')} dim={ownOn}
          state={ownOn ? t('routeNotUsed') : active ? t('routeOn') : t('routeOff')}
          tone={ownOn ? 'var(--text-faint)' : active ? 'var(--ok)' : 'var(--text-faint)'}
          rows={[
            [t('routeOpened'), sitesN(count('technique'))],
            [t('techniqueLabel'), last && last.route !== 'tor' && last.strategy && last.strategy !== 'Tor' ? last.strategy : '—'],
            [t('sitesSeeIp'), t('yourOwnIp')],
          ]} />
  );
  const server = (
    <Card key="server" step={ownOn ? t('routeEverySite') : null} Icon={ServerIcon} title={t('ownServer')} dim={!ownOn}
          state={!ownOn ? t('routeNotSet') : !active ? t('routeOff') : ownDown ? t('ownServerDown') : t('routeConnected')}
          tone={!ownOn || !active ? 'var(--text-faint)' : ownDown ? 'var(--warn)' : 'var(--accent)'}
          rows={[
            [t('routeServer'), own || '—'],
            [t('routeOpened'), sitesN(count('server'))],
            [t('sitesSeeIp'), ownExit ? exitWithPlace(ownExit.ip, ownExit.loc, language) : '—'],
          ]}>
      <button type="button" className="btn btn-ghost rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold" onClick={() => onOpenSettings('sharing')}>
        {ownOn ? t('routeEditServer') : t('routeAddServer')}
      </button>
    </Card>
  );
  const torCard = (
    <Card key="tor" step={ownOn ? null : t('routeStep', { n: 2 })} Icon={GlobeIcon} title={t('routeTorTitle')} dim={ownOn || torUnsupported || !cfg.torLastResort}
          state={torUnsupported ? t('routeUnavailable') : ownOn ? t('routeNotUsed') : !cfg.torLastResort ? t('routeOff')
            : dpiStatus.lastResort && dpiStatus.lastResort.state === 'failed' ? t('lastResortFailed')
            : tor && tor.present ? t('routeWhenNeeded') : t('routeNotPrepared')}
          tone={torUnsupported || ownOn || !cfg.torLastResort ? 'var(--text-faint)' : 'var(--warn)'}
          rows={[
            [t('routeOpened'), sitesN(count('tor'))],
            [t('routeChosenSites'), fmtInt((data.torSites || []).length, language)],
          ]}>
      <button type="button" className="btn btn-ghost rounded-[8px] px-3 py-1.5 text-[12.5px] font-semibold" onClick={() => onOpenSettings('connection')}>
        {t('routeTorSettings')}
      </button>
    </Card>
  );
  const order = ownOn ? [server, direct, torCard] : [direct, torCard, server];

  const list = sites.filter((r) => bypassed(r) || torChosen(data.torSites, r.host)).slice(0, 80);

  return (
    <div className="routes-page b-page flex flex-col">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="b-title wrap-anywhere">{t('navRoutes')}</h1>
          <p className="m-0 text-[13.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{ownOn ? t('routesDescOwn') : t('routesDesc')}</p>
        </div>
      </div>
      <div className="route-cards">
        {order.map((c, i) => (
          <div key={c.key} className="contents">
            {/* An order only without the own server: with it, the others wait. */}
            {i > 0 && <span aria-hidden className="route-arrow" data-off={ownOn ? '1' : '0'}><ArrowRightIcon className="h-4 w-4" /></span>}
            {c}
          </div>
        ))}
      </div>
      <section className="b-card routes-table" aria-label={t('rememberedTitle')}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3.5 pb-2">
          <h2 className="m-0 text-[14px] font-semibold">{t('rememberedTitle')}</h2>
          <span className="text-[12.5px]" style={{ color: 'var(--text-faint)' }}>{t('rememberedDesc')}</span>
        </div>
        <div className="routes-grid routes-grid-head" aria-hidden>
          <span>{t('colSite')}</span><span>{t('colRoute')}</span><span>{t('colLast')}</span><span />
        </div>
        {list.map((r) => {
          const chosen = torChosen(data.torSites, r.host);
          return (
            <div key={r.host} className="routes-grid" data-route-row={r.host}>
              <span className="flex min-w-0 items-center gap-2.5"><SiteBadge host={r.host} /><span className="min-w-0 leading-snug wrap-anywhere" dir="ltr">{r.host}</span></span>
              <span className="flex min-w-0 items-center gap-2"><span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: routeTone(r) }} /><span className="min-w-0 leading-snug wrap-anywhere">{routeText(t, r)}</span></span>
              <span className="num leading-snug wrap-anywhere" style={{ color: 'var(--text-faint)' }}>{r.active > 0 ? t('siteOpenNow') : agoMs(r.ago, language)}</span>
              <span className="flex justify-end">
                {chosen
                  ? <button type="button" className="btn btn-ghost rounded-[7px] px-2.5 py-1 text-[12px] font-semibold" style={{ color: 'var(--accent)' }} onClick={() => setTor(chosen, false)}>{t('connsTorBack')}</button>
                  : data.torOk && !ownOn ? <button type="button" className="btn btn-ghost rounded-[7px] px-2.5 py-1 text-[12px] font-semibold" onClick={() => setTor(r.host, true)}>{t('connsTor')}</button>
                  : null}
              </span>
            </div>
          );
        })}
        {!list.length && (
          <p className="px-4 pb-4 text-[12.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>
            {active ? t('rememberedEmpty') : t('statsInactiveHint')}
          </p>
        )}
      </section>
    </div>
  );
}
