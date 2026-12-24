'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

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

/* A point on the map from latitude and longitude: the projection
 * scripts/world-map.js draws it with (Mercator, 85°N to 60°S). */
const NORTH = 85; const SOUTH = -60;
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
export function project(map, lat, lon) {
  const y0 = merc(NORTH); const y1 = merc(SOUTH);
  const la = Math.max(SOUTH, Math.min(NORTH, lat));
  return [((lon + 180) / 360) * map.w, ((y0 - merc(la)) / (y0 - y1)) * map.h];
}

/* The heat of where Shroudly is open now (crowd: { countries: {CC: n},
 * cities: [{cc, city, lat, lon, n}] }): a glow on each city, and on a
 * country's middle for those whose city is not known. Counts only. */
export function heatSpots(map, crowd) {
  if (!map || !crowd || !crowd.countries) return [];
  const spots = [];
  const inCities = {};
  for (const c of crowd.cities || []) {
    const [x, y] = project(map, c.lat, c.lon);
    spots.push({ x, y, n: c.n, name: c.city, cc: c.cc });
    inCities[c.cc] = (inCities[c.cc] || 0) + c.n;
  }
  for (const [cc, n] of Object.entries(crowd.countries)) {
    const rest = n - (inCities[cc] || 0);
    const at = map.places[cc];
    if (rest > 0 && at) spots.push({ x: at[0], y: at[1], n: rest, name: null, cc });
  }
  return spots.sort((a, b) => a.n - b.n);
}

/* home: the country code of this network (or null); to: a country the
 * traffic goes out from (own server), or null. tone: 'on' | 'warn' | 'off'.
 * zoom: how many times closer than the whole world.
 *
 * It moves as a map does: dragged with the mouse or a finger, closer or
 * farther with the wheel (around the pointer) or two fingers, the arrow
 * keys and + / − once it has the focus; a double click (or 0) goes back to
 * where it started. A new home or server's country starts it over. */
const MIN_PART = 1 / 40;   // at most 40 times closer than the whole world
export default function WorldMap({ home, to, tone = 'off', zoom = 3.2, className = '', label, crowd = null, placeName = null }) {
  const [map, setMap] = useState(null);
  useEffect(() => {
    let alive = true;
    loadMap().then((m) => { if (alive) setMap(m); });
    return () => { alive = false; };
  }, []);

  // Where the user moved it: a shift of the centre (map units) and a scale.
  const [moved, setMoved] = useState({ x: 0, y: 0, k: 1 });
  useEffect(() => { setMoved({ x: 0, y: 0, k: 1 }); }, [home, to, zoom]);

  const base = useMemo(() => {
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
    return { at, far, cx, cy, vw: Math.min(vw, map.w) };
  }, [map, home, to, zoom]);

  // The view: the start, moved as the user moved it, kept on the map.
  const view = useMemo(() => {
    if (!map || !base) return null;
    const vw = Math.max(map.w * MIN_PART, Math.min(map.w, base.vw / moved.k));
    const vh = vw * 0.62;
    const cx = Math.max(vw / 2, Math.min(map.w - vw / 2, base.cx + moved.x));
    const cy = Math.max(vh / 2, Math.min(map.h - vh / 2, base.cy + moved.y));
    return { at: base.at, far: base.far, cx, cy, vw, vh, box: `${(cx - vw / 2).toFixed(1)} ${(cy - vh / 2).toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`, unit: vw / 1000 };
  }, [map, base, moved]);

  const svg = useRef(null);   // the element the map fills (it takes the pointer)
  const heatCv = useRef(null);
  const live = useRef({ view: null, base: null });
  live.current = { view, base };
  // Map units per screen pixel: the view covers the element ("slice").
  const perPx = () => {
    const el = svg.current; const v = live.current.view;
    if (!el || !v) return 1;
    const r = el.getBoundingClientRect();
    return 1 / Math.max(r.width / v.vw, r.height / v.vh || 0, 1e-6);
  };
  // Set the view from a wanted centre and width (map units).
  const show = (cx, cy, vw) => {
    const b = live.current.base;
    if (!b || !map) return;
    const w = Math.max(map.w * MIN_PART, Math.min(map.w, vw));
    const h = w * 0.62;
    setMoved({
      x: Math.max(w / 2, Math.min(map.w - w / 2, cx)) - b.cx,
      y: Math.max(h / 2, Math.min(map.h - h / 2, cy)) - b.cy,
      k: b.vw / w,
    });
  };
  // Closer (f > 1) or farther around a point on screen (client x, y).
  const zoomAt = (f, px, py) => {
    const v = live.current.view; const el = svg.current;
    if (!v || !el) return;
    const r = el.getBoundingClientRect();
    const u = perPx();
    const mx = v.cx + ((px ?? r.left + r.width / 2) - (r.left + r.width / 2)) * u;
    const my = v.cy + ((py ?? r.top + r.height / 2) - (r.top + r.height / 2)) * u;
    const w = v.vw / f;
    // The point under the pointer stays under it.
    show(mx - (mx - v.cx) / f, my - (my - v.cy) / f, w);
  };

  // The wheel is listened to by hand: React's is passive and cannot keep
  // the page from scrolling.
  useEffect(() => {
    const el = svg.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-Math.max(-300, Math.min(300, d)) * 0.0022), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  // Dragging, with one pointer or two (pinch).
  const pts = useRef(new Map());
  const pinch = useRef(null);
  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch.current = null;
  };
  const onPointerMove = (e) => {
    const was = pts.current.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    if (pts.current.size >= 2) {
      const [a, b] = [...pts.current.entries()].map(([id, p]) => (id === e.pointerId ? now : p));
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current && pinch.current > 0) zoomAt(dist / pinch.current, (a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch.current = dist;
    } else {
      const v = live.current.view; const u = perPx();
      if (v) show(v.cx - (now.x - was.x) * u, v.cy - (now.y - was.y) * u, v.vw);
    }
    pts.current.set(e.pointerId, now);
  };
  const onPointerUp = (e) => { pts.current.delete(e.pointerId); pinch.current = null; };
  const reset = () => setMoved({ x: 0, y: 0, k: 1 });
  const onKeyDown = (e) => {
    const v = live.current.view;
    if (!v) return;
    const step = v.vw * 0.12;
    const keys = {
      ArrowLeft: () => show(v.cx - step, v.cy, v.vw), ArrowRight: () => show(v.cx + step, v.cy, v.vw),
      ArrowUp: () => show(v.cx, v.cy - step, v.vw), ArrowDown: () => show(v.cx, v.cy + step, v.vw),
      '+': () => zoomAt(1.4), '=': () => zoomAt(1.4), '-': () => zoomAt(1 / 1.4), _: () => zoomAt(1 / 1.4), 0: reset,
    };
    const f = keys[e.key];
    if (f) { e.preventDefault(); f(); }
  };

  const spots = useMemo(() => heatSpots(map, crowd), [map, crowd]);

  // The heat itself, drawn as heat maps are: each place a soft spot of its
  // weight, the spots added where they overlap, and the sum coloured from a
  // cool blue (a few) to red (the most). On a canvas over the land, redrawn
  // for the view (sharp at any zoom), never more than once a frame.
  useEffect(() => {
    const cv = heatCv.current; const el = svg.current;
    if (!cv || !el || !view) return undefined;
    const raf = requestAnimationFrame(() => drawHeat(cv, el, view, spots));
    return () => cancelAnimationFrame(raf);
  }, [view, spots]);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { const v = live.current.view; if (heatCv.current && v) drawHeat(heatCv.current, el, v, live.current.spots || []); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [map]);
  live.current.spots = spots;

  if (!map || !view) return <div className={`wm ${className}`} aria-hidden />;
  const u = view.unit;
  return (
    <div ref={svg} className={`wm ${className}`} role="img" aria-label={label || ''} data-tone={tone}
         tabIndex={0} data-moved={moved.x || moved.y || moved.k !== 1 ? '' : undefined}
         onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
         onDoubleClick={reset} onKeyDown={onKeyDown}>
      <svg className="wm-svg" viewBox={view.box} preserveAspectRatio="xMidYMid slice" aria-hidden>
        <g className="wm-land" strokeWidth={1.1 * u} strokeLinejoin="round">
          {map.shapes.map((s, i) => <path key={i} d={s.d} className={s.cc === home ? 'wm-home' : undefined} />)}
        </g>
      </svg>
      <canvas ref={heatCv} className="wm-heat" aria-hidden />
      <svg className="wm-svg" viewBox={view.box} preserveAspectRatio="xMidYMid slice" aria-hidden>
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
        {/* What a place's heat is, under the pointer. */}
        <g className="wm-heat-hit">
          {spots.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={9 * u} fill="transparent">
              <title>{`${p.name ? `${p.name}, ` : ''}${placeName ? placeName(p.cc) || p.cc : p.cc}: ${p.n}`}</title>
            </circle>
          ))}
        </g>
      </svg>
    </div>
  );
}

/* The heat's colours: few (cool blue) to most (red), as a 256-step table. */
let palette = null;
function heatPalette() {
  if (palette) return palette;
  const c = document.createElement('canvas'); c.width = 256; c.height = 1;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, '#2f6bff');
  grad.addColorStop(0.35, '#1fc7d4');
  grad.addColorStop(0.55, '#3ddc84');
  grad.addColorStop(0.72, '#ffd43b');
  grad.addColorStop(0.86, '#ff922b');
  grad.addColorStop(1.0, '#f03e3e');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 1);
  palette = g.getImageData(0, 0, 256, 1).data;
  return palette;
}

/* Draws the heat of these places for this view onto the canvas: the same
 * "slice" fit as the map's viewBox, so each spot sits on its place. */
export function drawHeat(cv, el, view, spots) {
  const r = el.getBoundingClientRect();
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(r.width * dpr)); const H = Math.max(1, Math.round(r.height * dpr));
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  if (!spots.length) return;
  const scale = Math.max(W / view.vw, H / view.vh);
  const top = spots.reduce((m, s) => Math.max(m, s.n), 1);
  // A spot's size on screen: wider for more, a little wider when closer.
  const closer = Math.min(2.2, Math.max(1, Math.sqrt(4000 / 3.4 / view.vw)));
  for (const p of spots) {
    const x = (p.x - view.cx) * scale + W / 2;
    const y = (p.y - view.cy) * scale + H / 2;
    const w = Math.sqrt(p.n / top);
    const rad = (9 + 17 * w) * closer * dpr;
    if (x < -rad || y < -rad || x > W + rad || y > H + rad) continue;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    // Weight: even one app shows; the most reach the top of the scale.
    ctx.globalAlpha = 0.22 + 0.78 * (Math.log1p(p.n) / Math.log1p(top));
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  ctx.globalAlpha = 1;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data; const pal = heatPalette();
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    if (!a) continue;
    const k = Math.min(255, a) * 4;
    d[i - 3] = pal[k]; d[i - 2] = pal[k + 1]; d[i - 1] = pal[k + 2];
    d[i] = Math.min(235, a * 1.6);
  }
  ctx.putImageData(img, 0, 0);
}

/* A country's flag as its emoji letters are not drawn on Windows: the code
 * in a small rounded box there, the flag elsewhere. */
export function flagOf(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
