'use client';

import { useMemo, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { useSiteIcon } from './siteIcons';
import { BrandIcon, brandOf } from './brands';
import { CheckIcon, SearchIcon, ZapIcon } from './icons';
import { agoMs, fmtInt } from './fmt';
import { bypassed, sitesOf } from './useConnections';

/* The Protection screen's left column on a wide window: the sites opened
 * since protection started, the newest first, each with the way it went
 * (not blocked, a technique, the user's own server, Tor) and how many
 * connections it had. On top, "Automatic": Shroudly picks the way for
 * each site by itself; there is nothing to choose. */

export function routeText(t, r) {
  if (r.route === 'tor') return t('routeTor');
  if (r.route === 'server') return t('routeOwnServer');
  if (r.route === 'technique') return r.technique ? t('routeTechniqueNamed', { technique: r.technique }) : t('routeTechnique');
  if (r.route === 'udp') return 'UDP';
  return t('routeNotBlocked');
}
export function routeTone(r) {
  return r.route === 'tor' ? 'var(--warn)' : r.route === 'server' ? 'var(--accent)' : r.route === 'technique' ? 'var(--ok)' : 'var(--text-faint)';
}

/* The service's own logo, the icon the site itself has, or the name's first
 * letter. */
export function SiteBadge({ host }) {
  const brand = brandOf(host);
  const icon = useSiteIcon(brand ? '' : String(host || ''));
  if (brand) return <span aria-hidden className="site-badge" style={{ color: 'var(--text)' }}><BrandIcon name={brand} className="h-[17px] w-[17px]" /></span>;
  if (icon) return <span aria-hidden className="site-badge" style={{ color: 'var(--text)' }}><span className="site-icon" style={{ '--icon': `url(${icon})` }} /></span>;
  const name = String(host || '').replace(/^www\./, '');
  return <span aria-hidden className="site-badge">{(name[0] || '?').toUpperCase()}</span>;
}

export default function SitesPanel({ active, data }) {
  const { t, language } = useLanguage();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return sitesOf(data.rows)
      .filter((r) => (filter === 'all' ? true : filter === 'tor' ? r.route === 'tor' : bypassed(r)))
      .filter((r) => !needle || r.host.includes(needle))
      .slice(0, 60);
  }, [data.rows, q, filter]);
  const tabs = [['all', t('sitesAll')], ['bypassed', t('sitesBypassed')], ['tor', t('sitesTor')]];

  return (
    <aside className="sites-panel" aria-label={t('recentSites')}>
      <label className="sites-search">
        <SearchIcon className="h-4 w-4" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('sitesSearch')} aria-label={t('sitesSearch')}
               dir="ltr" spellCheck={false} />
      </label>
      <div className="seg" role="tablist" aria-label={t('recentSites')}>
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}>
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>
      <div className="auto-row" data-auto-row>
        <span className="auto-icon"><ZapIcon className="h-4 w-4" /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-semibold">{t('autoRowTitle')}</span>
          <span className="text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{t('autoRowDesc')}</span>
        </span>
        <CheckIcon className="h-4 w-4" style={{ color: 'var(--ok)' }} />
      </div>
      <div className="sites-head"><span>{t('recentSites')}</span><span>{t('sitesConnections')}</span></div>
      <div className="sites-list scroll" role="list">
        {rows.map((r) => (
          <div key={r.host} role="listitem" className="site-row" data-site={r.host}>
            <SiteBadge host={r.host} />
            <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <span className="truncate text-[13.5px] font-medium" dir="ltr" title={r.host}>{r.host}</span>
              <span className="text-[12px] leading-snug wrap-anywhere" style={{ color: routeTone(r) }}>
                {routeText(t, r)} · <span style={{ color: 'var(--text-faint)' }}>{r.active > 0 ? t('siteOpenNow') : agoMs(r.ago, language)}</span>
              </span>
            </span>
            <span className="num shrink-0 text-[12px]" style={{ color: 'var(--text-faint)' }}>{fmtInt(r.conns || 0, language)}</span>
          </div>
        ))}
        {!rows.length && (
          <p className="px-2 py-3 text-[12.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>
            {active ? (q || filter !== 'all' ? t('sitesNoneMatch') : t('connsEmpty')) : t('statsInactiveHint')}
          </p>
        )}
      </div>
    </aside>
  );
}
