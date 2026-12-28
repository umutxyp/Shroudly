'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import {
  ArrowDownIcon, ArrowUpIcon, ClockIcon, DatabaseIcon, InfoIcon, LinkIcon, SearchIcon, ShieldCheckIcon, UsersIcon,
} from './icons';
import { number } from './intl';
import { SiteBadge } from './SitesPanel';

const HISTORY = 40;

/* Byte units are technical symbols (B, KB, MB…) and stay as-is in every language. */
function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
const fmtRate = (b) => `${fmtBytes(b)}/s`;

/* Uptime as H:MM:SS — digits only, so it needs no per-language unit words. */
function fmtUptime(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return `${h}:${pad(m)}:${pad(s)}`;
}

function Spark({ data, color }) {
  const gid = useId().replace(/:/g, '');
  /* Before any traffic there is nothing to plot, but the space is still
   * reserved so the card does not jump when the first sample arrives. Draw a
   * resting baseline in it: an empty box of the same height reads as a
   * rendering fault rather than as "no traffic yet". */
  if (!data.length) {
    return (
      <svg viewBox="0 0 100 34" className="block w-full" style={{ height: 34 }}
           preserveAspectRatio="none" aria-hidden>
        <line x1="0" y1="32" x2="100" y2="32" style={{ stroke: color, opacity: 0.35 }}
              strokeWidth="1.5" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const max = Math.max(...data, 1);
  const w = 100, h = 34;
  const pts = data.map((v, i) => `${(i / (HISTORY - 1)) * w},${h - (v / max) * (h - 4) - 2}`);
  const line = pts.join(' ');
  const lastX = ((data.length - 1) / (HISTORY - 1)) * w;
  const area = `0,${h} ${line} ${lastX},${h}`;
  return (
    // Time always runs left→right, also in RTL layouts.
    <svg viewBox={`0 0 ${w} ${h}`} className="block w-full" style={{ height: 34, direction: 'ltr' }} preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: color, stopOpacity: 0.28 }} />
          <stop offset="100%" style={{ stopColor: color, stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#g${gid})`} />
      <polyline points={line} fill="none" style={{ stroke: color }} strokeWidth="1.5"
                strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Rate({ Icon, label, value, color, data }) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--text-dim)' }}>
          <Icon className="h-3.5 w-3.5" style={{ color }} />
          <span className="min-w-0 wrap-anywhere">{label}</span>
        </span>
        <span className="num text-[15px] font-semibold" dir="ltr" style={{ color }}>{value}</span>
      </div>
      <div className="mt-2"><Spark data={data} color={color} /></div>
    </div>
  );
}

/* subSlot: a line kept under the value even without a sub, so the values of
 * a row's cards stand at the same height (Connections carries its total). */
function Stat({ Icon, label, value, sub, wide = false, subSlot = false }) {
  return (
    <div className={`card-2 flex min-w-0 flex-col p-3.5 ${wide ? 'col-span-2' : ''}`}>
      <div className="flex min-w-0 items-start gap-1.5 text-[12px] font-medium leading-snug" style={{ color: 'var(--text-dim)' }}>
        <Icon className="mt-[1px] h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </div>
      <div className="num mt-auto truncate pt-1.5 text-[22px] font-semibold leading-tight" dir="ltr"
           style={{ color: 'var(--text)', textAlign: 'start' }} title={String(value)}>
        {value}
      </div>
      {sub != null ? <div className="num mt-1 truncate text-[11.5px]" style={{ color: 'var(--text-faint)' }} title={sub}>{sub}</div>
        : subSlot && <div className="mt-1 text-[11.5px]" aria-hidden="true">{'\u00a0'}</div>}
    </div>
  );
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
  // Any program of this computer, whatever it opens: the ones seen going
  // through Shroudly since it was turned on, and those picked.
  const [progs, setProgs] = useState({ ok: false, programs: [] });
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getPrograms) return undefined;
    let alive = true;
    const load = () => { if (document.visibilityState === 'visible') e.getPrograms().then((d) => { if (alive && d) setProgs(d); }).catch(() => {}); };
    load();
    const timer = setInterval(load, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [active]);
  const torProgram = async (p, on) => {
    try {
      const r = await window.electron.setTorProgram(p.key, p.name, on);
      if (r && r.ok) setProgs((d) => ({ ...d, programs: d.programs.map((x) => (x.key === p.key ? { ...x, tor: on } : x)) }));
    } catch {}
  };
  const pill = (key, label, on, press) => (
    <button key={key} type="button" aria-pressed={on} onClick={press}
            className="max-w-full truncate rounded-full px-2.5 py-1 text-[11.5px] font-semibold"
            style={on ? { background: 'var(--accent-solid)', color: 'var(--on-accent)' } : { background: 'var(--surface)', color: 'var(--text-dim)', border: '1px solid var(--line)' }}>
      {label}
    </button>
  );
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
  // The service's logo or its first letter, its state as a dot on it.
  const badged = (host, color) => <span className="relative me-1 flex shrink-0"><SiteBadge host={host} />{color && <span aria-hidden className="state-dot" style={{ background: color }} />}</span>;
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
            {data.torAppList.map((a) => pill(a.id, a.name, torApps.includes(a.id), () => torApp(a.id, !torApps.includes(a.id))))}
          </div>
          {progs.ok && (
            <div className="mt-3">
              <p className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>{t('torPrograms')}</p>
              <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('torAnyAppNote')}{progs.programs.length ? '' : ` ${t('torProgramsNone')}`}</p>
              {progs.programs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('torPrograms')}>
                  {progs.programs.map((p) => pill(p.key, p.name, p.tor, () => torProgram(p, !p.tor)))}
                </div>
              )}
            </div>
          )}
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
            {badged(r.host, r.blocked ? 'var(--warn)' : r.active > 0 ? 'var(--ok)' : null)}
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="max-w-full leading-snug wrap-anywhere text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }} title={r.host}>{r.host}</span>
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
            {badged(h, 'var(--accent)')}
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
            {badged(a.host, null)}
            <div className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }} title={a.host}>{a.host}</span>
              <span className="text-[11px]" style={{ color: 'var(--text-faint)' }}>{t('connsAdStopped', { count: a.count })}</span>
            </div>
            <button type="button" onClick={() => allowAd(a.host)} className={btn}>{t('connsAdAllow')}</button>
          </div>
        ))}
        {blockedOnly.map((h) => (
          <div key={`b-${h}`} className="flex min-w-0 items-center gap-2 py-2">
            {badged(h, 'var(--warn)')}
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium" dir="ltr" style={{ color: 'var(--text)' }}>{h}</span>
            <span className="text-[11px]" style={{ color: 'var(--warn)' }}>{t('connsBlocked')}</span>
            <button type="button" onClick={() => block(h, false)} className={btn}>{t('connsAllow')}</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* Bytes in the language's own number style ("1,8 GB" in Turkish). */
export function bytesIn(n, locale) {
  if (!n) return `0 MB`;
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  let num;
  try { num = number(v, locale, { minimumFractionDigits: i > 0 && v < 100 ? 1 : 0, maximumFractionDigits: i > 0 && v < 100 ? 1 : 0 }); } catch { num = v.toFixed(1); }
  return `${num} ${u[i]}`;
}


export default function StatsPanel({ active }) {
  const { t, locale } = useLanguage();
  const [stats, setStats] = useState(null);
  const [dlRate, setDlRate] = useState(0);
  const [ulRate, setUlRate] = useState(0);
  const [dlHist, setDlHist] = useState([]);
  const [ulHist, setUlHist] = useState([]);
  const prev = useRef(null);
  const push = (set, v) => set((p) => [...p.slice(-(HISTORY - 1)), v]);

  useEffect(() => {
    const poll = async () => {
      if (typeof window === 'undefined' || !window.electron?.getNetStats) return;
      try {
        const s = await window.electron.getNetStats();
        setStats(s);
        // Rates come from the engine's own sample times: the UI's poll and the
        // engine's are not in step, so a sample can be read twice (would show
        // 0) or skipped (would show double).
        const t = s.sampledAt || 0;
        if (!t) { setDlRate(0); setUlRate(0); prev.current = null; return; }
        if (prev.current && t === prev.current.t) return;
        if (prev.current) {
          const dt = (t - prev.current.t) / 1000;
          if (dt > 0) {
            const dl = Math.max(0, (s.bytesDown - prev.current.down) / dt);
            const ul = Math.max(0, (s.bytesUp - prev.current.up) / dt);
            setDlRate(dl); setUlRate(ul); push(setDlHist, dl); push(setUlHist, ul);
          }
        }
        prev.current = { t, down: s.bytesDown, up: s.bytesUp };
      } catch {}
    };
    poll();
    const timer = setInterval(poll, 500);
    return () => clearInterval(timer);
  }, []);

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
  // How many of them the map shows: only those whose copy says its country
  // (2.7.16 and later) do, so the countries there add up to less than this
  // total; said under it. Asked while protection is on, as the map asks.
  const [onMap, setOnMap] = useState(null);
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getOnlineMap || !active) { setOnMap(null); return undefined; }
    let alive = true;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      e.getOnlineMap().then((m) => {
        if (alive) setOnMap(m && m.countries ? Object.values(m.countries).reduce((a, n) => a + (Number(n) || 0), 0) : null);
      }).catch(() => {});
    };
    read();
    const timer = setInterval(read, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [active]);

  const s = stats || {};

  return (
    <div className="b-page b-page-list flex flex-col">
      <h1 className="b-title min-w-0 wrap-anywhere">{t('navStats')}</h1>

      {!active && (
        <div className="flex items-start gap-2.5 rounded-[var(--radius-sm)] px-3.5 py-3 text-[12.5px] leading-snug"
             style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent-line)', color: 'var(--text-dim)' }}>
          <InfoIcon className="mt-[1px] h-4 w-4" style={{ color: 'var(--accent)' }} />
          <p className="min-w-0">{t('statsInactiveHint')}</p>
        </div>
      )}

      {/* live user count */}
      <div className="b-card flex items-center gap-3 p-4">
        <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
              style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}>
          <UsersIcon className="h-[18px] w-[18px]" />
          <span aria-hidden className="live-dot absolute -end-0.5 -top-0.5 h-2.5 w-2.5 rounded-full"
                style={{ background: 'var(--ok)', border: '2px solid var(--surface)' }} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium leading-snug" style={{ color: 'var(--text-dim)' }}>{t('onlineNow')}</p>
          <p className="text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('onlineNowDesc')}</p>
          {online != null && onMap != null && onMap < online && (
            <p className="mt-1 text-[11.5px] leading-snug" style={{ color: 'var(--text-faint)' }}>{t('onlineOnMap', { count: number(onMap, locale) })}</p>
          )}
        </div>
        <span className="num shrink-0 text-[24px] font-semibold leading-none" dir="ltr" style={{ color: 'var(--text)' }}>
          {online == null ? '—' : number(online, locale)}
        </span>
      </div>

      {/* throughput */}
      <div className="b-card flex flex-col gap-4 p-4">
        <Rate Icon={ArrowDownIcon} label={t('download')} value={fmtRate(dlRate)} color="var(--accent)" data={dlHist} />
        {/* Upload in a colour of its own: with the emerald accent both were the same green. */}
        <Rate Icon={ArrowUpIcon} label={t('upload')} value={fmtRate(ulRate)} color="var(--text-dim)" data={ulHist} />
      </div>

      {/* counters */}
      <div className="grid grid-cols-2 gap-3">
        <Stat Icon={LinkIcon} label={t('connections')} value={s.connsActive ?? 0}
              sub={t('totalCount', { count: s.connsTotal ?? 0 })} />
        {/* Connections a technique got through; how many were TLS ("TLS
            1650" under it) meant nothing to anyone reading it. */}
        <Stat Icon={ShieldCheckIcon} label={t('bypassed')} value={s.desync ?? 0} subSlot />
        <Stat Icon={DatabaseIcon} label={t('dataTransferred')} value={fmtBytes((s.bytesUp || 0) + (s.bytesDown || 0))} />
        <Stat Icon={ClockIcon} label={t('uptime')} value={s.uptime ? fmtUptime(s.uptime) : '—'} />
        {/* The ad blocker at work, once it has blocked something; on its
            own row, the counters above staying two by two. */}
        {s.adsBlocked > 0 && <Stat Icon={ShieldCheckIcon} label={t('adsBlocked')} value={s.adsBlocked} wide />}
      </div>

      <Connections active={active} />
    </div>
  );
}
