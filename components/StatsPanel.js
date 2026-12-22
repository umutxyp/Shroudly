'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { InfoIcon, SearchIcon } from './icons';

/* Byte units are technical symbols (B, KB, MB…) and stay as-is in every language. */
function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}

/* A name as typed into the search box, if it could be a site's name. */
const NAME = /^(?=.{3,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/* What went through Shroudly, by site (issue #74): open now, the data each
 * way, how it went out; a site blocked here has its connections ended and
 * new ones refused (electron/engine-manager.js setBlocked). Names Shroudly
 * itself uses are marked, and blocking one asks first. */
const needleOf = (q) => q.trim().toLowerCase();

function Connections({ active }) {
  const { t } = useLanguage();
  const [data, setData] = useState({ rows: [], blocked: [], torSites: [] });
  const [q, setQ] = useState('');
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getConnections) return undefined;
    let alive = true;
    const load = () => { if (document.visibilityState === 'visible') e.getConnections().then((d) => { if (alive && d) setData(d); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, [active]);
  // A name Shroudly itself needs (its DNS, Tor, codeshare.me, the user's own
  // server) has no Block: blocking it would only break Shroudly.
  const block = async (host, on) => {
    try {
      const r = await window.electron.setBlocked(host, on);
      if (r && r.ok) setData((d) => ({ ...d, blocked: r.blocked, rows: d.rows.map((x) => (x.host === host || x.host.endsWith(`.${host}`) ? { ...x, blocked: on ? 1 : 0, active: on ? 0 : x.active } : x)) }));
    } catch {}
  };
  // Through Tor (the last way out): for a site that turns the user's
  // country away itself; choosing it is the consent to Tor (main.js).
  const torSite = async (host, on) => {
    try {
      const r = await window.electron.setTorSite(host, on);
      if (r && r.ok) setData((d) => ({ ...d, torSites: r.torSites }));
    } catch {}
  };
  // "Apps always through Tor": a whole app (its names, and its addresses
  // for one that connects by address), picked once; the same consent.
  const torApp = async (id, on) => {
    try {
      const r = await window.electron.setTorApp(id, on);
      if (r && r.ok) setData((d) => ({ ...d, torApps: r.torApps, torAppNames: r.torAppNames }));
    } catch {}
  };
  // A name the ad list stopped, let through (Settings → Sites never to block).
  const allowAd = async (host) => {
    try {
      const r = await window.electron.allowAdName(host);
      if (r && r.ok) setData((d) => ({ ...d, ads: r.ads }));
    } catch {}
  };
  const ads = (data.ads || []).filter((a) => !needleOf(q) || a.host.includes(needleOf(q)));
  const torApps = data.torApps || [];
  const torSites = data.torSites || [];
  const viaTor = (h) => torSites.some((n) => h === n || h.endsWith(`.${n}`));
  // A name a picked app sends through Tor: that app's button brings it back.
  const viaApp = (h) => (data.torAppNames || []).some((n) => h === n || h.endsWith(`.${n}`));
  const needle = q.trim().toLowerCase();
  const rows = data.rows.filter((r) => !needle || r.host.includes(needle)).slice(0, 100);
  const blockedOnly = (data.blocked || []).filter((h) => !data.rows.some((r) => r.host === h) && (!needle || h.includes(needle)));
  const canBlockTyped = NAME.test(needle) && !(data.blocked || []).includes(needle) && !data.rows.some((r) => r.host === needle)
    && !(data.ownNames || []).some((n) => needle === n || needle.endsWith(`.${n}`));
  const canTorTyped = canBlockTyped && data.torOk && !viaTor(needle);
  const torOnly = torSites.filter((h) => !data.rows.some((r) => r.host === h) && (!needle || h.includes(needle)));
  const route = (r) => (r.route === 'tor' ? t('connsRouteTor') : r.route === 'server' ? t('connsRouteServer') : r.route === 'technique' ? t('connsRouteTechnique') : r.route === 'udp' ? 'UDP' : null);
  const badge = (text, color) => (
    <span className="shrink-0 rounded-full px-1.5 py-[1px] text-[10.5px] font-semibold" style={{ background: 'var(--surface-2)', color }}>{text}</span>
  );
  const btn = 'btn btn-ghost shrink-0 rounded-[7px] px-2.5 py-1 text-[11.5px] font-semibold';
  return (
    <div className="b-card flex flex-col gap-2.5 p-4">
      <div>
        <p className="text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{t('connsTitle')}</p>
        <p className="mt-0.5 text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('connsDesc')}</p>
        {data.torOk && <p className="mt-1 text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('connsTorDesc')}</p>}
      </div>
      {data.torOk && (data.torAppList || []).length > 0 && (
        <div className="rounded-[8px] px-2.5 py-2" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
          <p className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>{t('connsTorApps')}</p>
          <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('connsTorAppsDesc')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('connsTorApps')}>
            {data.torAppList.map((a) => {
              const on = torApps.includes(a.id);
              return (
                <button key={a.id} type="button" aria-pressed={on} onClick={() => torApp(a.id, !on)}
                        className="rounded-full px-2.5 py-1 text-[11.5px] font-semibold"
                        style={on ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { background: 'var(--surface)', color: 'var(--text-dim)', border: '1px solid var(--line)' }}>
                  {a.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <label className="flex items-center gap-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)' }}>
        <SearchIcon className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('connsSearch')} dir="ltr" spellCheck={false}
               className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none" style={{ color: 'var(--text)' }} />
      </label>
      {canBlockTyped && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => { block(needle, true); setQ(''); }} className={btn}>{t('connsBlockName', { host: needle })}</button>
          {canTorTyped && <button type="button" onClick={() => { torSite(needle, true); setQ(''); }} className={btn}>{t('connsTorName', { host: needle })}</button>}
        </div>
      )}
      {!rows.length && !blockedOnly.length && !torOnly.length && !canBlockTyped && (
        <p className="py-2 text-[12px]" style={{ color: 'var(--text-faint)' }}>{active ? t('connsEmpty') : t('statsInactiveHint')}</p>
      )}
      <div className="flex flex-col divide-y" style={{ borderColor: 'var(--line)' }}>
        {rows.map((r) => (
          <div key={r.host} className="flex min-w-0 items-center gap-2 py-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.blocked ? 'var(--warn)' : r.active > 0 ? 'var(--ok)' : 'var(--line)' }} />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }} title={r.host}>{r.host}</span>
                {r.system && badge(t('connsSystem'), 'var(--accent)')}
                {route(r) && badge(route(r), 'var(--text-dim)')}
                {(viaTor(r.host) || viaApp(r.host)) && r.route !== 'tor' && badge(t('connsTorChosen'), 'var(--accent)')}
              </div>
              <div className="num mt-0.5 flex flex-wrap gap-x-2.5 text-[11px]" dir="ltr" style={{ color: 'var(--text-faint)', justifyContent: 'flex-start' }}>
                {r.blocked
                  ? <span style={{ color: 'var(--warn)' }}>{t('connsBlocked')}{r.refused > 0 ? ` · ${t('connsRefused', { count: r.refused })}` : ''}</span>
                  : <>
                      <span>↓ {fmtBytes(r.down)}</span><span>↑ {fmtBytes(r.up)}</span>
                      {r.active > 0 && <span>{t('connsOpen', { count: r.active })}</span>}
                    </>}
              </div>
            </div>
            {!r.blocked && !r.system && data.torOk && !(viaApp(r.host) && !viaTor(r.host)) && (viaTor(r.host)
              ? <button type="button" onClick={() => torSite(torSites.find((n) => r.host === n || r.host.endsWith(`.${n}`)), false)} className={btn} style={{ color: 'var(--accent)' }}>{t('connsTorBack')}</button>
              : <button type="button" onClick={() => torSite(r.host, true)} className={btn}>{t('connsTor')}</button>)}
            {r.blocked
              ? <button type="button" onClick={() => block(r.host, false)} className={btn}>{t('connsAllow')}</button>
              : !r.system && <button type="button" onClick={() => block(r.host, true)} className={btn}>{t('connsBlock')}</button>}
          </div>
        ))}
        {torOnly.map((h) => (
          <div key={`t-${h}`} className="flex min-w-0 items-center gap-2 py-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--accent)' }} />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }}>{h}</span>
            <span className="text-[11px]" style={{ color: 'var(--accent)' }}>{t('connsTorChosen')}</span>
            <button type="button" onClick={() => torSite(h, false)} className={btn}>{t('connsTorBack')}</button>
          </div>
        ))}
        {ads.length > 0 && (
          <div className="pt-3 pb-1">
            <p className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>{t('connsAdsTitle')}</p>
            <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('connsAdsDesc')}</p>
          </div>
        )}
        {ads.map((a) => (
          <div key={`a-${a.host}`} className="flex min-w-0 items-center gap-2 py-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--line)' }} />
            <div className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }} title={a.host}>{a.host}</span>
              <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>{t('connsAdStopped', { count: a.count })}</span>
            </div>
            <button type="button" onClick={() => allowAd(a.host)} className={btn}>{t('connsAdAllow')}</button>
          </div>
        ))}
        {blockedOnly.map((h) => (
          <div key={`b-${h}`} className="flex min-w-0 items-center gap-2 py-2">
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--warn)' }} />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }}>{h}</span>
            <span className="text-[11px]" style={{ color: 'var(--warn)' }}>{t('connsBlocked')}</span>
            <button type="button" onClick={() => block(h, false)} className={btn}>{t('connsAllow')}</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* The B design's Statistics: the last day, week or month of what Shroudly
 * opened (electron/site-history.js), then the live Connections list. */
const SPANS = [1, 7, 30];

function useHistory(span, active) {
  const [h, setH] = useState(null);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getStatsHistory) return undefined;
    let alive = true;
    const load = () => { if (document.visibilityState === 'visible') e.getStatsHistory(span).then((d) => { if (alive && d) setH(d); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [span, active]);
  return h;
}

/* Bytes in the language's own number style ("1,8 GB" in Turkish). */
export function bytesIn(n, locale) {
  if (!n) return `0 MB`;
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  let num;
  try { num = new Intl.NumberFormat(locale, { minimumFractionDigits: i > 0 && v < 100 ? 1 : 0, maximumFractionDigits: i > 0 && v < 100 ? 1 : 0 }).format(v); } catch { num = v.toFixed(1); }
  return `${num} ${u[i]}`;
}

function dayName(at, locale, long = false) {
  try { return new Intl.DateTimeFormat(locale, long ? { day: 'numeric', month: 'short' } : { weekday: 'short' }).format(new Date(at)); } catch { return ''; }
}

export default function StatsPanel({ active }) {
  const { t, locale } = useLanguage();
  const [span, setSpan] = useState(7);
  const h = useHistory(span, active);
  const bars = h ? h.bars.slice(-Math.max(7, Math.min(span, 30))) : [];
  const max = Math.max(1, ...bars.map((b) => b.bytes));
  const today = bars.length ? bars[bars.length - 1] : null;
  const many = bars.length > 7;
  const topMax = h && h.top.length ? h.top[0].bytes : 1;
  let pct = '—';
  if (h && h.firstTry != null) { try { pct = new Intl.NumberFormat(locale, { style: 'percent' }).format(h.firstTry / 100); } catch { pct = `${h.firstTry}%`; } }

  // Live number of Shroudly apps running right now (all users, anonymous)
  const [online, setOnline] = useState(null);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getOnlineCount) return undefined;
    e.getOnlineCount().then((n) => { if (n != null) setOnline(n); }).catch(() => {});
    e.onOnlineCount?.((n) => setOnline(n));
    // While this tab is on screen, re-read the count so it follows others
    // joining and leaving; skipped while the window is hidden.
    const refresh = () => { if (document.visibilityState === 'visible') e.refreshOnlineCount?.().catch(() => {}); };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => { clearInterval(timer); e.removeOnlineCountListener?.(); };
  }, []);

  return (
    <div className="b-page b-page-list flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="b-title min-w-0 wrap-anywhere">{t('navStats')}</h1>
        <div className="b-seg" role="radiogroup" aria-label={t('statsSpan')}>
          {SPANS.map((n) => (
            <button key={n} type="button" role="radio" aria-checked={span === n} onClick={() => setSpan(n)} data-span={n}>
              {n === 1 ? t('statsToday') : t('statsDays', { count: n })}
            </button>
          ))}
        </div>
      </div>

      {!active && (
        <div className="flex items-start gap-2.5 rounded-[14px] px-3.5 py-3 text-[12.5px] leading-snug"
             style={{ background: 'var(--accent-soft)', color: 'var(--text-dim)' }}>
          <InfoIcon className="mt-[1px] h-4 w-4" style={{ color: 'var(--accent)' }} />
          <p className="min-w-0">{t('statsInactiveHint')}</p>
        </div>
      )}

      <div className="b-card flex gap-3 p-4" data-stats-totals>
        {[[bytesIn(h ? (h.traffic != null ? h.traffic : h.bytes) : 0, locale), t('dataTransferred')],
          [h ? h.sites.toLocaleString(locale) : '0', t('statsSites')],
          [pct, t('statsFirstTry')]].map(([v, l]) => (
          <div key={l} className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="b-stat truncate" dir="ltr" style={{ textAlign: 'start' }}>{v}</span>
            <span className="text-[12px] leading-snug wrap-anywhere" style={{ color: 'var(--text-dim)' }}>{l}</span>
          </div>
        ))}
      </div>

      <div className="b-card p-4" data-stats-bars>
        <div className="mb-3 flex justify-between gap-3 text-[12px]" style={{ color: 'var(--text-dim)' }}>
          <span className="min-w-0 wrap-anywhere">{t('statsDaily')}</span>
          {today && <span className="shrink-0">{dayName(today.at, locale)} · <span dir="ltr">{bytesIn(today.bytes, locale)}</span></span>}
        </div>
        <div className={`flex ${many ? 'gap-[3px]' : 'gap-2.5'}`} style={{ direction: 'ltr' }}>
          {bars.map((b, i) => {
            const now = i === bars.length - 1;
            const label = !many ? dayName(b.at, locale) : (bars.length - 1 - i) % 7 === 0 ? dayName(b.at, locale, true) : '';
            return (
              <div key={b.day} className="flex min-w-0 flex-1 flex-col items-center gap-1.5" title={`${dayName(b.at, locale, true)} · ${bytesIn(b.bytes, locale)}`}>
                <div className="flex h-[88px] w-full items-end">
                  <div className="b-bar w-full" data-now={now ? '1' : '0'} style={{ height: `${Math.max(3, Math.round((b.bytes / max) * 100))}%` }} />
                </div>
                <span className={`whitespace-nowrap text-[11px] ${now ? 'font-semibold' : ''}`} style={{ color: now ? 'var(--accent)' : 'var(--text-faint)', visibility: label ? undefined : 'hidden', fontSize: many ? 10 : undefined }}>
                  {label || '·'}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="b-card px-4 pt-4 pb-1.5" data-stats-top>
        <div className="pb-0.5 text-[12px]" style={{ color: 'var(--text-dim)' }}>{t('statsTopSites')}</div>
        {h && h.top.length ? h.top.map((s, i) => (
          <div key={s.host} className="flex items-start gap-3 py-[9px]" style={i ? { borderTop: '1px solid var(--line)' } : undefined}>
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-0.5">
              <span className="truncate text-[14px] font-semibold" dir="ltr" style={{ textAlign: 'start' }} title={s.host}>{s.host}</span>
              <div className="h-1 rounded-sm" style={{ background: 'var(--surface-2)' }}>
                <div className="h-1 rounded-sm" style={{ width: `${Math.max(3, Math.round((s.bytes / topMax) * 100))}%`, background: 'var(--accent)' }} />
              </div>
            </div>
            <div className="flex w-[96px] shrink-0 flex-col items-end gap-1">
              <span className="b-stat whitespace-nowrap" dir="ltr">{bytesIn(s.bytes, locale)}</span>
              <span className="max-w-full truncate text-[11px]" dir="ltr" style={{ color: 'var(--text-dim)' }}>{s.technique || '—'}</span>
            </div>
          </div>
        )) : (
          <p className="m-0 py-3 text-[12px]" style={{ color: 'var(--text-faint)' }}>{t('statsNoneYet')}</p>
        )}
      </div>

      <Connections active={active} />

      {/* People using Shroudly right now (anonymous). */}
      <div className="b-card flex items-center gap-3 px-4 py-3">
        <span aria-hidden className="live-dot h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--ok)' }} />
        <span className="min-w-0 flex-1 text-[13px]" style={{ color: 'var(--text-dim)' }}>{t('onlineNow')}</span>
        <span className="b-stat shrink-0" dir="ltr">{online == null ? '—' : online.toLocaleString(locale)}</span>
      </div>
    </div>
  );
}
