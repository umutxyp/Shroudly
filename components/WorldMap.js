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
  return { w, h, places, shapes, wide: widths(shapes) };
}

/* Each country's largest piece of land, its width and height on the map
 * (France's own, not French Guiana's): whether its name fits on it. */
function widths(shapes) {
  const out = {};
  for (const s of shapes) {
    if (s.cc === 'XX') continue;
    for (const ring of s.d.split('M')) {
      const n = ring.match(/-?[\d.]+/g);
      if (!n || n.length < 6) continue;
      let x = 0; let x0 = 0; let x1 = 0; let y = 0; let y0 = 0; let y1 = 0;
      for (let i = 2; i + 1 < n.length; i += 2) {
        x += Number(n[i]); y += Number(n[i + 1]);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      const w = x1 - x0; const h = y1 - y0;
      if (!out[s.cc] || w * h > out[s.cc][0] * out[s.cc][1]) out[s.cc] = [w, h];
    }
  }
  return out;
}

/* The countries' names to write for this view: the largest first, each only
 * where it fits its own land and touches no other name; smaller countries'
 * names come as the map is brought closer. px: screen pixels per map unit;
 * box: what is seen [x0, y0, x1, y1]; the country the user is in first;
 * avoid: what lies over the map (the state, the panels), in map pixels: no
 * name goes half under it. counts:
 * how many are open in each country now, written after its name (fmt), and
 * those countries come before the empty ones. dot: the user's own place; the
 * name of their country stands over or under it, not on it. */
const TINY_PX = 1.6;   // pixels per map unit: half again as close as the start
export function labels(map, nameOf, px, box, home, avoid = [], counts = {}, fmt = String, dot = null) {
  const out = []; const taken = [...avoid];
  // Those too small for an outline of their own (Bahrain, Singapore) as well,
  // where there is something to say about them.
  const size = (cc) => map.wide[cc] || [0, 0];
  const small = [...new Set([home, ...Object.keys(counts)])].filter((cc) => cc && map.places[cc] && !map.wide[cc]);
  const order = [...Object.keys(map.wide), ...small].sort((a, b) => (b === home) - (a === home) || (counts[b] || 0) - (counts[a] || 0) || size(b)[0] * size(b)[1] - size(a)[0] * size(a)[1]);
  for (const cc of order) {
    const at = map.places[cc];
    const tiny = !map.wide[cc];
    const [w, h] = size(cc);
    if (!at || at[0] < box[0] || at[0] > box[2] || at[1] < box[1] || at[1] > box[3]) continue;
    const n = counts[cc] ? fmt(counts[cc]) : '';
    if (cc !== home && (tiny ? px < TINY_PX : n ? w * px < 13 : w * px < 26 || h * px < 12)) continue;
    const name = nameOf(cc);
    if (!name || name === cc) continue;
    let len = 0;
    for (const c of name) len += c.codePointAt(0) >= 0x2e80 ? 12 : 6.4;
    const nl = n ? 14 + 6.4 * n.length : 0; const whole = len; len += nl;
    if (cc !== home && !tiny && len > (n ? w * px * 2 + 60 : w * px * 1.15 + 10)) continue;
    const x = at[0] * px; let y = at[1] * px + (tiny && cc !== home ? 16 : 0);   // under its spot
    if (cc === home && dot && Math.abs(dot[0] * px - x) < len / 2 + 12 && Math.abs(dot[1] * px - y) < 17) y = dot[1] * px + (y < dot[1] * px ? -17 : 17);
    const r = [x - len / 2 - 5, y - 9, x + len / 2 + 5, y + 9];
    if (taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1])) continue;
    taken.push(r);
    // Where the name ends and the count begins; the other way round for a
    // name read from the right.
    const rtl = /[\u0590-\u08ff]/.test(name);
    out.push({ cc, name, n, rtl, x: at[0], y: y / px, cut: at[0] + ((rtl ? nl - whole : whole - nl) / 2) / px });
    if (out.length >= 90) break;
  }
  return out;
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
 * cities: [{cc, city, lat, lon, n}] }): a glow on each city. Those whose city
 * is not known are not put on a point (it would be a place nobody is at):
 * their whole country is tinted instead (heatLands). A country too small for
 * an outline of its own (Bahrain, Singapore, Malta) cannot be tinted: there
 * the glow is on the country, which is as good as a point. Counts only. */
export function heatSpots(map, crowd) {
  if (!map || !crowd || !crowd.countries) return [];
  const spots = [];
  for (const c of crowd.cities || []) {
    const [x, y] = project(map, c.lat, c.lon);
    spots.push({ x, y, n: c.n, name: c.city, cc: c.cc });
  }
  const rest = unplaced(crowd);
  for (const cc of Object.keys(rest)) {
    const at = map.places[cc];
    if (rest[cc] > 0 && at && !map.wide[cc]) spots.push({ x: at[0], y: at[1], n: rest[cc], name: '', cc });
  }
  return spots.sort((a, b) => a.n - b.n);
}

/* How many in each country have no city: { CC: n }. */
function unplaced(crowd) {
  const rest = { ...crowd.countries };
  for (const c of crowd.cities || []) if (rest[c.cc]) rest[c.cc] -= c.n;
  return rest;
}

/* The countries with some whose city is not known: { CC: how strong the
 * tint is, 0.25 to 0.7, by how many }. */
export function heatLands(crowd) {
  const out = {};
  if (!crowd || !crowd.countries) return out;
  const rest = unplaced(crowd);
  const top = Math.max(1, ...Object.values(rest));
  for (const [cc, n] of Object.entries(rest)) if (n > 0) out[cc] = Math.round((0.25 + 0.45 * (Math.log1p(n) / Math.log1p(top))) * 1000) / 1000;
  return out;
}

/* How far the view may go: its middle to any point of the map, so that every
 * edge and corner can be brought clear of what lies over the map; and out
 * until the whole world fits, whatever the window's shape (a: width over
 * height). The view's box is 1 : 0.62, the window shows a part of it. */
export function limits(map, a) {
  return { min: map.w / 40, max: map.w * Math.max(1, 1 / (0.62 * (a > 0 ? a : 1.6))) };
}
export function keepOn(map, lim, cx, cy, vw) {
  return [Math.max(0, Math.min(map.w, cx)), Math.max(0, Math.min(map.h, cy)), Math.max(lim.min, Math.min(lim.max, vw))];
}

/* home: the country code of this network (or null); place: the city there
 * ({ city, lat, lon }), or null: the dot is on it, and without it there is
 * no dot, only the country lit; to: a country the
 * traffic goes out from (own server), or null. tone: 'on' | 'warn' | 'off'.
 * zoom: how many times closer than the whole world.
 *
 * It moves as a map does: dragged with the mouse or a finger, closer or
 * farther with the wheel (around the pointer) or two fingers, the arrow
 * keys and + / − once it has the focus; a double click (or 0) goes back to
 * where it started. A new home or server's country starts it over. */
export default function WorldMap({ home, place = null, to, tone = 'off', zoom = 3.2, className = '', label, crowd = null, placeName = null, fmt = String, decor = false }) {
  const [map, setMap] = useState(null);
  useEffect(() => {
    let alive = true;
    loadMap().then((m) => { if (alive) setMap(m); });
    return () => { alive = false; };
  }, []);

  // Where the user moved it: a shift of the centre (map units) and a scale.
  const [moved, setMoved] = useState({ x: 0, y: 0, k: 1 });
  useEffect(() => { setMoved({ x: 0, y: 0, k: 1 }); }, [home, to, zoom, place?.lat, place?.lon]);
  const [size, setSize] = useState([1000, 625]);   // the element's, in pixels
  const aspect = size[0] / size[1];
  const lim = useMemo(() => (map ? limits(map, aspect) : null), [map, aspect]);

  const base = useMemo(() => {
    if (!map) return null;
    // The city's own place. Without one no dot (the country is lit), but for
    // a country too small for an outline: there is nothing else to light.
    const dot = home && place ? project(map, place.lat, place.lon) : (home && !map.wide[home] && map.places[home]) || null;
    const at = dot || (home && map.places[home]) || null;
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
    return { at, dot, far, cx, cy, vw: Math.min(vw, map.w) };
  }, [map, home, to, zoom, place?.lat, place?.lon]);

  // What lies over the map (the glass look's site list and menu) moves the
  // middle of what is free to look at: [data-map-free] beside it, in pixels.
  const [shift, setShift] = useState(0);
  const [over, setOver] = useState([]);

  // The view: the start, moved as the user moved it, kept on the map.
  const view = useMemo(() => {
    if (!map || !base) return null;
    let [cx, cy, vw] = keepOn(map, lim, base.cx + moved.x, base.cy + moved.y, base.vw / moved.k);
    const vh = vw * 0.62;
    const mx = cx; cx -= shift / Math.max(size[0] / vw, size[1] / vh);
    return { at: base.at, dot: base.dot, far: base.far, mx, cx, cy, vw, vh, box: `${(cx - vw / 2).toFixed(1)} ${(cy - vh / 2).toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`, unit: vw / 1000 };
  }, [map, lim, base, moved, shift, size]);

  const svg = useRef(null);   // the element the map fills (it takes the pointer)
  const heatCv = useRef(null);
  const live = useRef({ view: null, base: null });
  live.current = { view, base, shift };
  // Map units per screen pixel: the view covers the element ("slice").
  const perPx = () => {
    const el = svg.current; const v = live.current.view;
    if (!el || !v) return 1;
    const r = el.getBoundingClientRect();
    return 1 / Math.max(r.width / v.vw, r.height / v.vh || 0, 1e-6);
  };
  // Set the view from a wanted middle (of the free part) and width (map units).
  const show = (cx, cy, vw) => {
    const b = live.current.base;
    if (!b || !map) return;
    const [x, y, w] = keepOn(map, lim, cx, cy, vw);
    setMoved({ x: x - b.cx, y: y - b.cy, k: b.vw / w });
  };
  // Closer (f > 1) or farther around a point on screen (client x, y).
  const zoomAt = (f, px, py) => {
    const v = live.current.view; const el = svg.current;
    if (!v || !el) return;
    const r = el.getBoundingClientRect();
    const u = perPx();
    const mid = r.left + r.width / 2 + live.current.shift;   // the free part's middle
    const mx = v.mx + ((px ?? mid) - mid) * u;
    const my = v.cy + ((py ?? r.top + r.height / 2) - (r.top + r.height / 2)) * u;
    // The point under the pointer stays under it, at the last zoom too.
    const w = Math.max(lim.min, Math.min(lim.max, v.vw / f));
    const g = v.vw / w;
    show(mx - (mx - v.mx) / g, my - (my - v.cy) / g, w);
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
      if (v) show(v.mx - (now.x - was.x) * u, v.cy - (now.y - was.y) * u, v.vw);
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
      ArrowLeft: () => show(v.mx - step, v.cy, v.vw), ArrowRight: () => show(v.mx + step, v.cy, v.vw),
      ArrowUp: () => show(v.mx, v.cy - step, v.vw), ArrowDown: () => show(v.mx, v.cy + step, v.vw),
      '+': () => zoomAt(1.4), '=': () => zoomAt(1.4), '-': () => zoomAt(1 / 1.4), _: () => zoomAt(1 / 1.4), 0: reset,
    };
    const f = keys[e.key];
    if (f) { e.preventDefault(); f(); }
  };

  const spots = useMemo(() => heatSpots(map, crowd), [map, crowd]);
  const lands = useMemo(() => heatLands(crowd), [crowd]);

  // The heat itself, drawn as heat maps are: each place a soft spot of its
  // weight, the spots added where they overlap, and the sum coloured from a
  // cool blue (a few) to red (the most). On a canvas over the land, redrawn
  // for the view (sharp at any zoom), never more than once a frame.
  useEffect(() => {
    const cv = heatCv.current; const el = svg.current;
    if (!cv || !el || !view) return undefined;
    const raf = requestAnimationFrame(() => drawHeat(cv, el, view, spots, map));
    return () => cancelAnimationFrame(raf);
  }, [view, spots]);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) setSize((s) => (s[0] === r.width && s[1] === r.height ? s : [r.width, r.height]));
      const free = el.parentElement?.querySelector('[data-map-free]')?.getBoundingClientRect();
      setShift(free && free.width ? Math.round(free.left + free.width / 2 - r.left - r.width / 2) : 0); const v = live.current.view; if (heatCv.current && v) drawHeat(heatCv.current, el, v, live.current.spots || [], map); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [map]);
  live.current.spots = spots;
  // What lies over the map now: looked at again when the size or the state
  // changes (the strip comes with protection), and once things have settled.
  useEffect(() => {
    if (decor) return undefined;
    const look = () => {
      const el = svg.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const next = [...document.querySelectorAll('[data-map-over], .rail, .sites-panel, .pp-strip, .pm-top, .pm-card, .pm-notices, .chip-modes, .nav-capsule')]
        .map((e) => e.getBoundingClientRect()).filter((b) => b.width && b.height)
        .map((b) => [b.left - r.left, b.top - r.top, b.right - r.left, b.bottom - r.top].map(Math.round));
      setOver((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    look();
    const timer = setTimeout(look, 700);
    return () => clearTimeout(timer);
  }, [size, tone, map, decor]);

  // Names in the user's language (placeName), as many as fit this view.
  const scale = view ? Math.max(size[0] / view.vw, size[1] / view.vh) : 1;
  const names = useMemo(() => {
    if (!map || !view || !placeName) return [];
    const hw = size[0] / scale / 2; const hh = size[1] / scale / 2;
    return labels(map, placeName, scale, [view.cx - hw, view.cy - hh, view.cx + hw, view.cy + hh], home,
      over.map(([x0, y0, x1, y1]) => { const ox = (view.cx - hw) * scale; const oy = (view.cy - hh) * scale; return [x0 + ox, y0 + oy, x1 + ox, y1 + oy]; }), crowd?.countries || {}, fmt, view.dot);
  }, [map, view, size, scale, placeName, fmt, home, over, crowd]);

  // The dot: 3.2 to 5.5 pixels, by how large its country is on screen.
  const own = map && home && map.wide[home];
  const dotR = Math.max(3.2, Math.min(5.5, own ? Math.sqrt(own[0] * own[1]) * scale * 0.028 : 4.5)) / scale;

  if (!map || !view) return <div className={`wm ${className}`} aria-hidden />;
  const u = view.unit;
  // Only a picture (behind the other pages in the glass look).
  if (decor) {
    return (
      <div ref={svg} className={`wm wm-decor ${className}`} data-tone="off" aria-hidden>
        <svg className="wm-svg" viewBox={view.box} preserveAspectRatio="xMidYMid slice">
          <g className="wm-land" strokeWidth={1.1 * u} strokeLinejoin="round">{map.shapes.map((s, i) => <path key={i} d={s.d} />)}</g>
        </svg>
      </div>
    );
  }
  return (
    <div ref={svg} className={`wm ${className}`} role="img" aria-label={label || ''} data-tone={tone}
         tabIndex={0} data-moved={moved.x || moved.y || moved.k !== 1 ? '' : undefined}
         onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
         onDoubleClick={reset} onKeyDown={onKeyDown}>
      <svg className="wm-svg" viewBox={view.box} preserveAspectRatio="xMidYMid slice" aria-hidden>
        <g className="wm-land" strokeWidth={1.1 * u} strokeLinejoin="round">
          {map.shapes.map((s, i) => <path key={i} d={s.d} className={s.cc === home ? 'wm-home' : undefined} />)}
          {map.shapes.map((s, i) => (lands[s.cc] && s.cc !== home ? <path key={`h${i}`} d={s.d} className="wm-tint" fillOpacity={lands[s.cc]} /> : null))}
        </g>
      </svg>
      <canvas ref={heatCv} className="wm-heat" aria-hidden />
      <svg className="wm-svg" viewBox={view.box} preserveAspectRatio="xMidYMid slice" aria-hidden>
        {home && <g className="wm-edge" strokeWidth={1.4 / scale}>{map.shapes.map((s, i) => (s.cc === home ? <path key={i} d={s.d} /> : null))}</g>}
        <g className="wm-names" fontSize={11 / scale} strokeWidth={3 / scale}>
          {names.map((n) => (n.n ? (
            <g key={n.cc} data-home={n.cc === home ? '' : undefined}>
              <text x={n.cut} y={n.y} textAnchor={n.rtl ? 'start' : 'end'}>{n.name}</text>
              <circle className="wm-on" cx={n.cut + (n.rtl ? -7 : 7) / scale} cy={n.y} r={2.6 / scale} />
              <text className="wm-on" x={n.cut + (n.rtl ? -12 : 12) / scale} y={n.y} textAnchor={n.rtl ? 'end' : 'start'}>{n.n}</text>
            </g>
          ) : <text key={n.cc} x={n.x} y={n.y} textAnchor="middle" data-home={n.cc === home ? '' : undefined}>{n.name}</text>))}
        </g>
        {view.far && view.at && (
          <g className="wm-route">
            <path d={arc(view.at, view.far)} fill="none" strokeWidth={2.2 * u} strokeLinecap="round" />
            <circle cx={view.far[0]} cy={view.far[1]} r={5 * u} strokeWidth={2.2 * u} />
          </g>
        )}
        {view.dot && (
          <g className="wm-me">
            <circle className="wm-glow" cx={view.dot[0]} cy={view.dot[1]} r={dotR * 3.2} />
            <circle className="wm-pulse" cx={view.dot[0]} cy={view.dot[1]} r={dotR * 1.8} />
            <circle className="wm-dot" cx={view.dot[0]} cy={view.dot[1]} r={dotR} strokeWidth={dotR * 0.45}>{place?.city ? <title>{place.city}</title> : null}</circle>
          </g>
        )}
        {/* What a place's heat is, under the pointer. */}
        <g className="wm-heat-hit">
          {crowd && crowd.countries && map.shapes.map((s, i) => (crowd.countries[s.cc] ? (
            <path key={`c${i}`} d={s.d} fill="transparent"><title>{`${placeName ? placeName(s.cc) || s.cc : s.cc}: ${crowd.countries[s.cc]}`}</title></path>
          ) : null))}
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

/* The heat's colours, as a 256-step table: a cool blue (a few) through green
 * and yellow to red (the most). */
export const HEAT_STOPS = [[0, '#2f6bff'], [0.35, '#1fc7d4'], [0.55, '#3ddc84'], [0.72, '#ffd43b'], [0.86, '#ff922b'], [1, '#f03e3e']];
let palette = null;
function heatPalette() {
  if (palette) return palette;
  const c = document.createElement('canvas'); c.width = 256; c.height = 1;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 256, 0);
  for (const [at, colour] of HEAT_STOPS) grad.addColorStop(at, colour);
  g.fillStyle = grad; g.fillRect(0, 0, 256, 1);
  palette = g.getImageData(0, 0, 256, 1).data;
  return palette;
}
/* A country's borders as one path, kept with the map. */
function landOf(map, cc) {
  if (!map || typeof Path2D === 'undefined') return null;
  if (!map.lands) map.lands = {};
  if (!(cc in map.lands)) {
    const d = map.shapes.filter((s) => s.cc === cc).map((s) => s.d).join('');
    map.lands[cc] = d ? new Path2D(d) : null;
  }
  return map.lands[cc];
}
// A spot's fall from its middle to its edge: a bright heart in a wide, faint
// bell (a plain cone showed its tip and its rim, as a ring).
const BELL = [0, 0.06, 0.12, 0.2, 0.3, 0.45, 0.6, 0.75, 0.88, 1].map((r) => [r, Math.max(0, 0.5 * ((Math.exp(-4.5 * r * r) - Math.exp(-4.5)) / (1 - Math.exp(-4.5))) + 0.5 * Math.exp(-26 * r * r))]);

/* Draws the heat of these places for this view onto the canvas: the same
 * "slice" fit as the map's viewBox, so each spot sits on its place. Wide,
 * soft spots that run into each other where people are close, brighter where
 * there are more; each inside its own country's borders, so that a glow at
 * the edge does not cover the neighbour. */
export function drawHeat(cv, el, view, spots, map) {
  const r = el.getBoundingClientRect();
  const q = 1;
  const W = Math.max(1, Math.round(r.width * q)); const H = Math.max(1, Math.round(r.height * q));
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  if (!spots.length) return;
  const scale = Math.max(W / view.vw, H / view.vh);
  const top = spots.reduce((m, s) => Math.max(m, s.n), 1);
  // A little wider when closer.
  const closer = Math.min(2.4, Math.max(0.6, Math.sqrt(4000 / 3.4 / view.vw)));
  const byLand = {};
  for (const p of spots) (byLand[p.cc] = byLand[p.cc] || []).push(p);
  for (const cc of Object.keys(byLand)) {
   ctx.save();
   const land = landOf(map, cc);
   if (land) {
     ctx.setTransform(scale, 0, 0, scale, W / 2 - view.cx * scale, H / 2 - view.cy * scale);
     ctx.clip(land);
     ctx.setTransform(1, 0, 0, 1, 0, 0);
   }
   for (const p of byLand[cc]) {
    const x = (p.x - view.cx) * scale + W / 2;
    const y = (p.y - view.cy) * scale + H / 2;
    const w = Math.log1p(p.n) / Math.log1p(top);          // even a few show
    // ...and by its country's size on screen: a small one is not all glow.
    const own = map && map.wide[p.cc] ? Math.sqrt(map.wide[p.cc][0] * map.wide[p.cc][1]) * scale : Infinity;
    const rad = Math.min((26 + 36 * w) * closer, Math.max(16, own * 0.36)) * q;
    if (x < -rad || y < -rad || x > W + rad || y > H + rad) continue;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    for (const [at, a] of BELL) g.addColorStop(at, `rgba(0,0,0,${a.toFixed(3)})`);
    ctx.globalAlpha = 0.34 + 0.6 * w * w;
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
   }
   ctx.restore();
  }
  ctx.globalAlpha = 1;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data; const pal = heatPalette();
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    if (!a) continue;
    d[i - 3] = pal[a * 4]; d[i - 2] = pal[a * 4 + 1]; d[i - 1] = pal[a * 4 + 2];
    // Fades in from nothing at the rim, never quite covers the land.
    d[i] = Math.min(235, 255 * (1 - Math.exp(-a / 80)));
  }
  ctx.putImageData(img, 0, 0);
}

/* A country's flag as its emoji letters are not drawn on Windows: the code
 * in a small rounded box there, the flag elsewhere. */
export function flagOf(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
