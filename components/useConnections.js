'use client';

import { useCallback, useEffect, useState } from 'react';

/* What went through Shroudly, by site (electron/main.js conns:list), asked
 * every 2 s while the window is visible. Shared by the Protection screen's
 * site list and the Routes page. */
export default function useConnections(active) {
  const [data, setData] = useState({ rows: [], blocked: [], torSites: [], torOk: false });
  useEffect(() => {
    const e = typeof window !== 'undefined' ? window.electron : null;
    if (!e?.getConnections) return undefined;
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      e.getConnections().then((d) => { if (alive && d) setData(d); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, [active]);

  // Through Tor for one site (the same consent as in Statistics → Connections).
  const setTor = useCallback(async (host, on) => {
    try {
      const r = await window.electron.setTorSite(host, on);
      if (r && r.ok) setData((d) => ({ ...d, torSites: r.torSites }));
    } catch {}
  }, []);
  return { data, setTor };
}

/* A site the user sees as such: Shroudly's own names, blocked ones and
 * those that never answered left out. */
export function sitesOf(rows) {
  return (rows || []).filter((r) => r && r.host && !r.system && !r.blocked && (Number(r.down) > 0 || r.active > 0));
}

/* Whether a site needed Shroudly: a technique, the user's own server or Tor. */
export const bypassed = (r) => r.route === 'technique' || r.route === 'server' || r.route === 'tor';

export function torChosen(torSites, host) {
  return (torSites || []).find((n) => host === n || host.endsWith(`.${n}`)) || null;
}
