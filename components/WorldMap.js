'use client';

import { useEffect, useMemo, useState } from 'react';

/* The world map on the Protection screen: every country's outline, filled,
 * its borders drawn, centred on the country this network is in, which is
 * lit (green while protected, amber when not). A line goes out to the
 * country of the user's own server while it carries the traffic. Drawn
 * from public/world-map.txt (scripts/world-map.js): the same file the
 * Android and Apple apps draw. */

let cache = null;
function loadMap() {
  if (!cache) {
    cache = fetch('./world-map.txt')
      .then((r) => (r.ok ? r.text() : ''))
      .then(parseMap)
      .catch(() => { cache = null; return null; });
  }
  return cache;
}

export function parseMap(text) {
  if (!text) return null;
  let w = 4000; let h = 2832;
  const places = {};
  const shapes = [];
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    if (line.startsWith('size ')) { const [, a, b] = line.split(' '); w = Number(a) || w; h = Number(b) || h; continue; }
    const s1 = line.indexOf(' ');
    const s2 = line.indexOf(' ', s1 + 1);
    const cc = line.slice(0, s1);
    const pt = (s2 < 0 ? line.slice(s1 + 1) : line.slice(s1 + 1, s2)).split(',').map(Number);
    if (cc !== 'XX' && !places[cc]) places[cc] = pt;
    if (s2 > 0) shapes.push({ cc, d: line.slice(s2 + 1) });
  }
  return { w, h, places, shapes };
}

/* A gentle curve from a to b, bowed away from the equator. */
function arc([x1, y1], [x2, y2]) {
  const mx = (x1 + x2) / 2; const my = (y1 + y2) / 2;
  const lift = Math.hypot(x2 - x1, y2 - y1) * 0.28;
  return `M${x1} ${y1}Q${mx} ${my - lift} ${x2} ${y2}`;
}

/* home: the country code of this network (or null); to: a country the
 * traffic goes out from (own server), or null. tone: 'on' | 'warn' | 'off'.
 * zoom: how many times closer than the whole world. */
export default function WorldMap({ home, to, tone = 'off', zoom = 3.2, className = '', label }) {
  const [map, setMap] = useState(null);
  useEffect(() => {
    let alive = true;
    loadMap().then((m) => { if (alive) setMap(m); });
    return () => { alive = false; };
  }, []);

  const view = useMemo(() => {
    if (!map) return null;
    const at = (home && map.places[home]) || null;
    const far = to && to !== home ? map.places[to] || null : null;
    // Centred on home (or the whole world without one); a far point widens
    // the view until both fit.
    let cx = at ? at[0] : map.w / 2;
    let cy = at ? at[1] : map.h * 0.46;
    let vw = at ? map.w / zoom : map.w;
    if (at && far) {
      cx = (at[0] + far[0]) / 2; cy = (at[1] + far[1]) / 2;
      vw = Math.max(vw, Math.abs(far[0] - at[0]) * 1.5, Math.abs(far[1] - at[1]) * 2.4);
    }
    vw = Math.min(vw, map.w);
    const vh = vw * 0.62;
    cx = Math.max(vw / 2, Math.min(map.w - vw / 2, cx));
    cy = Math.max(vh / 2, Math.min(map.h - vh / 2, cy));
    return { at, far, box: `${(cx - vw / 2).toFixed(1)} ${(cy - vh / 2).toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`, unit: vw / 1000 };
  }, [map, home, to, zoom]);

  if (!map || !view) return <div className={`wm ${className}`} aria-hidden />;
  const u = view.unit;
  return (
    <svg className={`wm ${className}`} viewBox={view.box} preserveAspectRatio="xMidYMid slice" role="img" aria-label={label || ''} data-tone={tone}>
      <g className="wm-land" strokeWidth={1.1 * u} strokeLinejoin="round">
        {map.shapes.map((s, i) => <path key={i} d={s.d} className={s.cc === home ? 'wm-home' : undefined} />)}
      </g>
      {view.far && view.at && (
        <g className="wm-route">
          <path d={arc(view.at, view.far)} fill="none" strokeWidth={2.2 * u} strokeLinecap="round" />
          <circle cx={view.far[0]} cy={view.far[1]} r={5 * u} strokeWidth={2.2 * u} />
        </g>
      )}
      {view.at && (
        <g className="wm-me">
          <circle className="wm-glow" cx={view.at[0]} cy={view.at[1]} r={34 * u} />
          <circle className="wm-pulse" cx={view.at[0]} cy={view.at[1]} r={14 * u} />
          <circle className="wm-dot" cx={view.at[0]} cy={view.at[1]} r={7 * u} strokeWidth={3 * u} />
        </g>
      )}
    </svg>
  );
}

/* A country's flag as its emoji letters are not drawn on Windows: the code
 * in a small rounded box there, the flag elsewhere. */
export function flagOf(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
