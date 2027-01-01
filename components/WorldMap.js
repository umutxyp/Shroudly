'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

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

  const el = useRef(null);       // the element the map fills (it takes the pointer)
  const cv = useRef(null);
  const me = useRef(null);       // the user's own dot
  const paint = useRef(null);
  if (!paint.current) paint.current = new Painter();
  const p = paint.current;

  const spots = useMemo(() => heatSpots(map, crowd), [map, crowd]);
  const lands = useMemo(() => heatLands(crowd), [crowd]);
  // Where the view starts: centred on home (or the whole world without one);
  // a far point widens it until both fit.
  const base = useMemo(() => {
    if (!map) return null;
    // The city's own place. Without one no dot (the country is lit), but for
    // a country too small for an outline: there is nothing else to light.
    const dot = home && place ? project(map, place.lat, place.lon) : (home && !map.wide[home] && map.places[home]) || null;
    const at = dot || (home && map.places[home]) || null;
    const far = to && to !== home ? map.places[to] || null : null;
    let cx = at ? at[0] : map.w / 2;
    let cy = at ? at[1] : map.h * 0.46;
    let vw = at ? map.w / zoom : map.w;
    if (at && far) {
      cx = (at[0] + far[0]) / 2; cy = (at[1] + far[1]) / 2;
      vw = Math.max(vw, Math.abs(far[0] - at[0]) * 1.5, Math.abs(far[1] - at[1]) * 2.4);
    }
    return { at, dot, far, cx, cy, vw: Math.min(vw, map.w) };
  }, [map, home, to, zoom, place?.lat, place?.lon]);

  useLayoutEffect(() => {
    p.attach(el.current, cv.current, me.current);
    return () => p.detach();
  }, [p]);
  // A new start: what the user moved is over.
  useLayoutEffect(() => { p.reset(); }, [p, base]);
  useLayoutEffect(() => { p.set({ map, base, home, tone, spots, lands, counts: crowd?.countries || null, placeName, fmt, decor }); },
    [p, map, base, home, tone, spots, lands, crowd, placeName, fmt, decor]);

  // The wheel is listened to by hand: React's is passive and cannot keep
  // the page from scrolling.
  useEffect(() => {
    const e0 = el.current;
    if (!e0 || decor) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      p.zoomAt(Math.exp(-Math.max(-300, Math.min(300, d)) * 0.0022), e.clientX, e.clientY);
    };
    e0.addEventListener('wheel', onWheel, { passive: false });
    return () => e0.removeEventListener('wheel', onWheel);
  }, [p, decor]);

  // What lies over the map now: looked at again when the size or the state
  // changes (the strip comes with protection), and once things have settled.
  useEffect(() => {
    if (decor) return undefined;
    p.lookOver();
    const timer = setTimeout(() => p.lookOver(), 700);
    return () => clearTimeout(timer);
  }, [p, tone, map, decor]);

  // Only a picture (behind the other pages in the glass look).
  if (decor) return <div ref={el} className={`wm wm-decor ${className}`} data-tone="off" aria-hidden><canvas ref={cv} className="wm-cv" /></div>;

  // Dragging, with one pointer or two (pinch).
  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    p.down(e.pointerId, e.clientX, e.clientY);
  };
  const onPointerMove = (e) => { if (!p.move(e.pointerId, e.clientX, e.clientY) && e.pointerType !== 'touch') p.hover(e.clientX, e.clientY); };
  const onPointerUp = (e) => p.up(e.pointerId);
  const onKeyDown = (e) => {
    const f = {
      ArrowLeft: () => p.step(-1, 0), ArrowRight: () => p.step(1, 0), ArrowUp: () => p.step(0, -1), ArrowDown: () => p.step(0, 1),
      '+': () => p.zoomAt(1.4), '=': () => p.zoomAt(1.4), '-': () => p.zoomAt(1 / 1.4), _: () => p.zoomAt(1 / 1.4), 0: () => p.reset(),
    }[e.key];
    if (f) { e.preventDefault(); f(); }
  };
  return (
    <div ref={el} className={`wm ${className}`} role="img" aria-label={label || ''} data-tone={tone} tabIndex={0}
         onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
         onDoubleClick={() => p.reset()} onKeyDown={onKeyDown}>
      <canvas ref={cv} className="wm-cv" aria-hidden />
      {/* Apart from the canvas, so that its ring moves without the map being drawn again. */}
      <div ref={me} className="wm-me" hidden aria-hidden><i className="wm-glow" /><i className="wm-pulse" /><i className="wm-dot" /></div>
    </div>
  );
}

/*
 * Draws the map: the land, the countries' borders, the heat, the names, on
 * one canvas, and only what is in view. React is not asked while it is
 * dragged or zoomed (a render of a few hundred outlines for every move was
 * what made it stutter on a slow computer): the view is kept here and drawn
 * at most once a frame. While it moves,
 *   - the heat is the one there is, on its place, worked out again a few
 *     times a second and sharply once it rests (its colours need every pixel);
 *   - the names stay the same ones, on their places, chosen anew ten times a
 *     second;
 *   - on a computer that cannot keep up, one pixel per point.
 * At rest nothing is drawn at all: the ring around the dot is an element of
 * its own that the compositor moves.
 */
const REST_MS = 140; const HEAT_MS = 160; const NAMES_MS = 100;
const OVER = '[data-map-over], .rail, .sites-panel, .pp-strip, .pm-top, .pm-card, .pm-notices, .notice, .chip-modes, .nav-capsule';

class Painter {
  constructor() {
    this.o = {};
    this.w = 0; this.h = 0;
    this.moved = { x: 0, y: 0, k: 1 };
    this.shift = 0;        // the middle of what is free to look at, from the element's
    this.over = [];        // what lies over the map, in its pixels
    this.pts = new Map();
    this.pinch = 0;
    this.frame = 0;
    this.moving = false;
    this.slow = false;
    this.names = null;
    this.heat = null;
    this.colours = null;
  }

  attach(el, cv, me) {
    Object.assign(this, { el, cv, me });
    this.ctx = cv.getContext('2d', { alpha: false });
    this.off = [];
    const on = (t, e, f) => { t.addEventListener(e, f); this.off.push(() => t.removeEventListener(e, f)); };
    on(cv, 'contextrestored', () => this.ask());
    // The look changed (light or dark, the accent, the glass): its colours again.
    const again = () => { this.colours = null; this.ask(); };
    for (const q of ['(prefers-color-scheme: dark)', '(forced-colors: active)']) { try { on(window.matchMedia(q), 'change', again); } catch {} }
    const mo = new MutationObserver(again);
    mo.observe(document.documentElement, { attributes: true });
    this.off.push(() => mo.disconnect());
    // The names' font may come after the first drawing.
    try { document.fonts?.ready.then(() => this.ask()).catch(() => {}); } catch {}
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => { this.sized(); this.draw(); });
      ro.observe(el);
      this.off.push(() => ro.disconnect());
    }
    this.sized();
  }

  detach() {
    for (const f of this.off || []) f();
    cancelAnimationFrame(this.frame); clearTimeout(this.rest);
    this.frame = 0; this.el = null; this.cv = null; this.me = null; this.ctx = null; this.heat = null; this.names = null;
  }

  set(o) {
    const was = this.o;
    this.o = o;
    if (was.spots !== o.spots || was.map !== o.map) this.heat = null;
    if (was.tone !== o.tone) this.colours = null;
    this.names = null;
    this.ask();
  }

  sized() {
    const { el } = this;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) { this.w = r.width; this.h = r.height; }
    const free = el.parentElement?.querySelector('[data-map-free]')?.getBoundingClientRect();
    this.shift = free && free.width ? Math.round(free.left + free.width / 2 - r.left - r.width / 2) : 0;
    this.lookOver();
  }

  lookOver() {
    const { el } = this;
    if (!el || this.o.decor) return;
    const r = el.getBoundingClientRect();
    const next = [...document.querySelectorAll(OVER)].map((e) => e.getBoundingClientRect()).filter((b) => b.width && b.height)
      .map((b) => [b.left - r.left, b.top - r.top, b.right - r.left, b.bottom - r.top].map(Math.round));
    if (JSON.stringify(next) === JSON.stringify(this.over)) return;
    this.over = next; this.names = null;
    this.ask();
  }

  /* The view: the start, moved as the user moved it, kept on the map. mx:
   * the middle of the free part; scale: pixels per map unit ("slice"). */
  view() {
    const { map, base } = this.o;
    if (!map || !base || !this.w) return null;
    const lim = limits(map, this.w / this.h);
    const [mx, cy, vw] = keepOn(map, lim, base.cx + this.moved.x, base.cy + this.moved.y, base.vw / this.moved.k);
    const scale = Math.max(this.w / vw, this.h / (vw * 0.62));
    return { lim, mx, cx: mx - this.shift / scale, cy, vw, scale };
  }
  /* A wanted middle (of the free part) and width, in map units. */
  show(cx, cy, vw) {
    const { map, base } = this.o; const v = this.view();
    if (!v) return;
    const [x, y, w] = keepOn(map, v.lim, cx, cy, vw);
    this.moved = { x: x - base.cx, y: y - base.cy, k: base.vw / w };
    this.stir();
  }
  reset() {
    if (!this.moved.x && !this.moved.y && this.moved.k === 1) return;
    this.moved = { x: 0, y: 0, k: 1 };
    this.stir();
  }
  step(x, y) { const v = this.view(); if (v) this.show(v.mx + x * v.vw * 0.12, v.cy + y * v.vw * 0.12, v.vw); }
  /* Closer (f > 1) or farther around a point on screen (client x, y). */
  zoomAt(f, px, py) {
    const v = this.view();
    if (!v || !this.el) return;
    const r = this.el.getBoundingClientRect();
    const mid = r.left + r.width / 2 + this.shift;   // the free part's middle
    const x = v.mx + ((px ?? mid) - mid) / v.scale;
    const y = v.cy + ((py ?? r.top + r.height / 2) - (r.top + r.height / 2)) / v.scale;
    // The point under the pointer stays under it, at the last zoom too.
    const w = Math.max(v.lim.min, Math.min(v.lim.max, v.vw / f));
    const g = v.vw / w;
    this.show(x - (x - v.mx) / g, y - (y - v.cy) / g, w);
  }
  down(id, x, y) { this.pts.set(id, { x, y }); this.pinch = 0; }
  up(id) { this.pts.delete(id); this.pinch = 0; }
  move(id, x, y) {
    const was = this.pts.get(id);
    if (!was) return false;
    if (this.pts.size >= 2) {
      const [a, b] = [...this.pts.entries()].map(([i, q]) => (i === id ? { x, y } : q));
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch > 0) this.zoomAt(dist / this.pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinch = dist;
    } else {
      const v = this.view();
      if (v) this.show(v.mx - (x - was.x) / v.scale, v.cy - (y - was.y) / v.scale, v.vw);
    }
    this.pts.set(id, { x, y });
    return true;
  }

  /* What a place's heat or a country's count is, under the pointer. */
  hover(px, py) {
    this.at = [px, py];
    if (this.looking) return;
    this.looking = setTimeout(() => {
      this.looking = 0;
      const { map, counts, spots, placeName } = this.o; const v = this.view(); const { el } = this;
      if (!v || !el) return;
      let say = '';
      if (counts) {
        const r = el.getBoundingClientRect();
        const x = (this.at[0] - r.left - this.w / 2) / v.scale + v.cx; const y = (this.at[1] - r.top - this.h / 2) / v.scale + v.cy;
        const name = (cc) => (placeName && placeName(cc)) || cc;
        const near = [...spots].reverse().find((s) => Math.hypot(s.x - x, s.y - y) * v.scale < 9);
        if (near) say = `${near.name ? `${near.name}, ` : ''}${name(near.cc)}: ${near.n}`;
        else {
          for (const cc of Object.keys(counts)) {
            const land = landOf(map, cc); const b = map.box[cc];
            if (land && b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && this.inside(land, x, y)) { say = `${name(cc)}: ${counts[cc]}`; break; }
          }
        }
      }
      if (el.title !== say) el.title = say;
    }, 60);
  }
  inside(path, x, y) {
    const c = this.ctx;
    if (!c) return false;
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
    const hit = c.isPointInPath(path, x, y);
    c.restore();
    return hit;
  }

  /* It moved: drawn in the next frame, sharply once it rests. */
  stir() {
    if (!this.moving) { this.moving = true; this.last = 0; this.late = 0; this.count = 0; }
    clearTimeout(this.rest);
    this.rest = setTimeout(() => { this.moving = false; this.ask(); }, REST_MS);
    this.el?.toggleAttribute('data-moved', !!(this.moved.x || this.moved.y || this.moved.k !== 1));
    this.ask();
  }
  ask() { if (!this.frame && this.el) this.frame = requestAnimationFrame((t) => { this.frame = 0; this.pace(t); this.draw(); }); }
  /* Frames that come late while it moves: fewer pixels from then on. */
  pace(t) {
    if (!this.moving || this.slow) return;
    const gap = t - this.last;
    if (this.last && gap < 200) { this.count++; if (gap > 24) this.late++; }
    this.last = t;
    if (this.count >= 12) { if (this.late >= 4) this.slow = true; this.count = 0; this.late = 0; }
  }

  /* The look's colours, as the canvas takes them: read from an element. */
  paints() {
    if (this.colours) return this.colours;
    const s = document.createElement('span');
    s.style.cssText = 'position:absolute;visibility:hidden;transition:none;forced-color-adjust:none';
    this.el.appendChild(s);
    const of = (c) => { s.style.color = c; return getComputedStyle(s).color; };
    const { tone, decor } = this.o;
    let forced = false;
    try { forced = window.matchMedia('(forced-colors: active)').matches; } catch {}
    const land = forced ? of('Canvas') : of('var(--map-land)');
    this.colours = {
      sea: forced ? of('Canvas') : of('var(--map-sea)'), land, border: decor ? land : forced ? of('CanvasText') : of('var(--map-border)'),
      lit: of('var(--map-lit)'), home: of(`var(--map-home-${tone})`), mark: of(tone === 'on' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : 'var(--text-faint)'),
      text: of('var(--text)'), dim: of('var(--text-dim)'), ok: of('var(--ok)'), accent: of('var(--accent)'), font: getComputedStyle(this.el).fontFamily,
    };
    s.remove();
    return this.colours;
  }

  draw() {
    const { ctx, cv } = this; const v = this.view();
    if (!ctx || !v) return;
    const { map, base, home, spots, lands, decor } = this.o;
    const { w, h } = this; const { scale } = v;
    const q = this.moving && this.slow ? 1 : Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(w * q)); const H = Math.max(1, Math.round(h * q));
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    const c = this.paints();
    const x0 = v.cx - w / 2 / scale; const y0 = v.cy - h / 2 / scale; const x1 = x0 + w / scale; const y1 = y0 + h / scale;
    const plane = () => ctx.setTransform(scale * q, 0, 0, scale * q, -x0 * scale * q, -y0 * scale * q);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.sea; ctx.fillRect(0, 0, W, H);
    // The land: only what is in view. Sizes in pixels, whatever the zoom.
    plane();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = c.border; ctx.lineWidth = Math.max(0.7, 1.1 * v.vw * scale / 1000) / scale;
    for (const s of map.shapes) {
      const b = boxOf(map, s);
      if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
      const own = !decor && s.cc === home;
      ctx.fillStyle = own ? c.home : c.land;
      ctx.fill(s.path);
      if (!decor && !own && lands[s.cc]) { ctx.globalAlpha = lands[s.cc]; ctx.fillStyle = c.lit; ctx.fill(s.path); ctx.globalAlpha = 1; }
      ctx.stroke(s.path);
    }
    if (decor) return;
    const now = performance.now();
    if (spots.length) {
      this.warm(now, v);
      const a = this.heat;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(a.cv, a.x, a.y, a.w, a.h);
    }
    // The country the user is in: its border drawn, over the heat.
    const edge = home && landOf(map, home);
    if (edge) { ctx.globalAlpha = 0.55; ctx.strokeStyle = c.mark; ctx.lineWidth = 1.4 / scale; ctx.stroke(edge); ctx.globalAlpha = 1; }
    if (base.far && base.at) this.route(ctx, base.at, base.far, scale, c);
    this.write(now, v, [x0, y0, x1, y1], q, c);
    this.mark(v, x0, y0);
  }

  /* The way to the own server's country: a gentle curve. */
  route(ctx, at, far, scale, c) {
    ctx.strokeStyle = c.accent; ctx.lineWidth = 2.2 / scale; ctx.lineCap = 'round';
    ctx.stroke(new Path2D(arc(at, far)));
    ctx.beginPath(); ctx.arc(far[0], far[1], 5 / scale, 0, 2 * Math.PI);
    ctx.fillStyle = c.sea; ctx.fill(); ctx.stroke();
  }

  /* The heat for this view: kept while nothing changed. */
  warm(now, v) {
    const key = `${v.cx},${v.cy},${v.vw},${this.w},${this.h}`;
    const a = this.heat;
    if (a && (a.key === key && (a.sharp || this.moving))) return;
    if (a && this.moving && now - a.when < HEAT_MS) return;
    // While it moves: half the pixels, and more than is seen (it is on its way).
    const grow = this.moving ? 1.5 : 1; const q = this.moving ? 0.5 : 1;
    const cv = a ? a.cv : document.createElement('canvas');
    const w = (this.w * grow) / v.scale; const h = (this.h * grow) / v.scale;
    drawHeat(cv, Math.max(1, Math.round(this.w * grow * q)), Math.max(1, Math.round(this.h * grow * q)), { cx: v.cx, cy: v.cy, vw: v.vw, w }, this.o.spots, this.o.map, q);
    this.heat = { cv, key, when: now, sharp: !this.moving, x: v.cx - w / 2, y: v.cy - h / 2, w, h };
  }

  /* The countries' names in the user's language, as many as fit this view,
   * and how many are open there in green. */
  write(now, v, box, q, c) {
    const { map, base, home, counts, placeName, fmt } = this.o; const { ctx } = this; const { scale } = v;
    if (!placeName) return;
    const key = `${v.cx},${v.cy},${scale}`;
    if (!this.names || (this.names.key !== key && !(this.moving && now - this.names.when < NAMES_MS))) {
      const ox = box[0] * scale; const oy = box[1] * scale;
      this.names = { key, when: now, list: labels(map, placeName, scale, box, home, this.over.map((b) => [b[0] + ox, b[1] + oy, b[2] + ox, b[3] + oy]), counts || {}, fmt, base.dot) };
    }
    ctx.setTransform(q, 0, 0, q, 0, 0);
    ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.direction = 'ltr';
    const put = (s, x, y, align, colour, weight) => {
      ctx.font = `${weight} 11px ${c.font}`; ctx.textAlign = align;
      ctx.globalAlpha = 0.75; ctx.strokeStyle = c.sea; ctx.strokeText(s, x, y);
      ctx.globalAlpha = 1; ctx.fillStyle = colour; ctx.fillText(s, x, y);
    };
    for (const n of this.names.list) {
      const y = (n.y - box[1]) * scale; const own = n.cc === home;
      const col = own ? c.text : c.dim; const wt = own ? 650 : 500;
      if (!n.n) { put(n.name, (n.x - box[0]) * scale, y, 'center', col, wt); continue; }
      const x = (n.cut - box[0]) * scale; const way = n.rtl ? -1 : 1;
      put(n.name, x, y, n.rtl ? 'left' : 'right', col, wt);
      ctx.fillStyle = c.ok; ctx.beginPath(); ctx.arc(x + 7 * way, y, 2.6, 0, 2 * Math.PI); ctx.fill();
      put(n.n, x + 12 * way, y, n.rtl ? 'right' : 'left', c.ok, 650);
    }
  }

  /* The user's dot: 3.2 to 5.5 pixels, by how large its country is on screen. */
  mark(v, x0, y0) {
    const { me } = this; const { map, base, home } = this.o;
    if (!me) return;
    if (me.hidden !== !base.dot) me.hidden = !base.dot;
    if (!base.dot) return;
    const own = home && map.wide[home];
    const r = Math.max(3.2, Math.min(5.5, own ? Math.sqrt(own[0] * own[1]) * v.scale * 0.028 : 4.5));
    me.style.transform = `translate(${((base.dot[0] - x0) * v.scale).toFixed(2)}px, ${((base.dot[1] - y0) * v.scale).toFixed(2)}px)`;
    const size = `${r.toFixed(2)}px`;
    if (this.size !== size) { this.size = size; me.style.setProperty('--r', size); }
  }
}

/* A shape's outline as the canvas takes it, and the box around it: worked
 * out once, kept with the map. */
function boxOf(map, s) {
  if (s.box) return s.box;
  s.path = new Path2D(s.d);
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const ring of s.d.split('M')) {
    const n = ring.match(/-?[\d.]+/g);
    if (!n) continue;
    let x = 0; let y = 0;
    for (let i = 0; i + 1 < n.length; i += 2) {
      x += Number(n[i]); y += Number(n[i + 1]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  s.box = [x0, y0, x1, y1];
  if (!map.box) map.box = {};
  const b = map.box[s.cc];
  map.box[s.cc] = b ? [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)] : s.box;
  return s.box;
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

/* Draws the heat of these places onto a canvas of W by H pixels (q for each
 * of the screen's) that shows view.w map units around its middle. Wide,
 * soft spots that run into each other where people are close, brighter where
 * there are more; each inside its own country's borders, so that a glow at
 * the edge does not cover the neighbour. */
export function drawHeat(cv, W, H, view, spots, map, q = 1) {
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  if (!spots.length) return;
  const scale = W / view.w;                               // this canvas' pixels per map unit
  const top = spots.reduce((m, s) => Math.max(m, s.n), 1);
  // A little wider when closer.
  const closer = Math.min(2.4, Math.max(0.6, Math.sqrt(4000 / 3.4 / view.vw)));
  const byLand = {};
  for (const p of spots) (byLand[p.cc] = byLand[p.cc] || []).push(p);
  for (const cc of Object.keys(byLand)) {
    // By its country's size on screen: a small one is not all glow.
    const own = map && map.wide[cc] ? Math.sqrt(map.wide[cc][0] * map.wide[cc][1]) * (scale / q) : Infinity;
    const seen = [];
    for (const p of byLand[cc]) {
      const x = (p.x - view.cx) * scale + W / 2;
      const y = (p.y - view.cy) * scale + H / 2;
      const w = Math.log1p(p.n) / Math.log1p(top);        // even a few show
      const rad = Math.min((26 + 36 * w) * closer, Math.max(16, own * 0.36)) * q;
      if (x >= -rad && y >= -rad && x <= W + rad && y <= H + rad) seen.push([x, y, rad, w]);
    }
    if (!seen.length) continue;
    ctx.save();
    const land = landOf(map, cc);
    if (land) {
      ctx.setTransform(scale, 0, 0, scale, W / 2 - view.cx * scale, H / 2 - view.cy * scale);
      ctx.clip(land);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    for (const [x, y, rad, w] of seen) {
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
  const d = new Uint32Array(img.data.buffer); const shade = heatShade();
  for (let i = 0; i < d.length; i++) if (d[i]) d[i] = shade[d[i] >>> 24];
  ctx.putImageData(img, 0, 0);
}
/* The colour of each strength, as the canvas keeps a pixel: fades in from
 * nothing at the rim, never quite covers the land. */
let shades = null;
function heatShade() {
  if (shades) return shades;
  const pal = heatPalette(); shades = new Uint32Array(256);
  for (let a = 1; a < 256; a++) {
    const o = Math.round(Math.min(235, 255 * (1 - Math.exp(-a / 80))));
    shades[a] = ((o << 24) | (pal[a * 4 + 2] << 16) | (pal[a * 4 + 1] << 8) | pal[a * 4]) >>> 0;
  }
  return shades;
}

/* A country's flag as its emoji letters are not drawn on Windows: the code
 * in a small rounded box there, the flag elsewhere. */
export function flagOf(cc) {
  if (!/^[A-Z]{2}$/.test(cc || '')) return '';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
