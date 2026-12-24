#!/usr/bin/env node
'use strict';

/* The world map on the Protection screen, the same on every device: each
 * country's outline, drawn filled with its borders, and the point where its
 * name would go (the map centres there).
 *
 * Made once from Natural Earth (public domain) and kept in the repository:
 *   node scripts/world-map.js ne_50m_admin_0_countries.geojson
 * https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson
 *
 * Mercator, 85°N to 60°S, 4000 units wide. Outlines simplified (Douglas–
 * Peucker, 1.4 units) and rounded to whole units; islands smaller than a few
 * units dropped. One country a line:
 *   CC x,y M x y l dx dy … z M …
 * Paths use only M (absolute), l (relative) and z, so the Android and Apple
 * apps read them with a few lines of code (WorldMap.kt, WorldMap.swift).
 * Written to public/, the Android assets and the Apple app. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const W = 4000;
const NORTH = 85; const SOUTH = -60;
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const Y0 = merc(NORTH); const Y1 = merc(SOUTH);
const H = Math.round((W * (Y0 - Y1)) / (2 * Math.PI));
const px = (lon, lat) => {
  const la = Math.max(SOUTH, Math.min(NORTH, lat));
  return [((lon + 180) / 360) * W, ((Y0 - merc(la)) / (Y0 - Y1)) * H];
};
const TOL = 1.4;
const MIN_AREA = 6;

function simplify(pts) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a]; const [bx, by] = pts[b];
    const dx = bx - ax; const dy = by - ay; const len = Math.hypot(dx, dy) || 1;
    let best = -1; let far = 0;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len;
      if (d > far) { far = d; best = i; }
    }
    if (far > TOL && best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function area(pts) {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(s / 2);
}

function ringPath(ring) {
  let pts = ring.map(([lon, lat]) => px(lon, lat));
  if (area(pts) < MIN_AREA) return '';
  // A closed ring starts and ends on one point: split it at the point
  // farthest from the start, so each half has a line to measure against.
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts = pts.slice(0, -1);
  let far = 0; let m = 0;
  pts.forEach(([x, y], i) => { const d = Math.hypot(x - pts[0][0], y - pts[0][1]); if (d > far) { far = d; m = i; } });
  if (m === 0) return '';
  pts = [...simplify(pts.slice(0, m + 1)), ...simplify([...pts.slice(m), pts[0]]).slice(1, -1)]
    .map(([x, y]) => [Math.round(x), Math.round(y)]);
  const out = [];
  for (const p of pts) if (!out.length || out[out.length - 1][0] !== p[0] || out[out.length - 1][1] !== p[1]) out.push(p);
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  if (out.length < 3) return '';
  let d = `M${out[0][0]} ${out[0][1]}l`;
  for (let i = 1; i < out.length; i++) d += `${i > 1 ? ' ' : ''}${out[i][0] - out[i - 1][0]} ${out[i][1] - out[i - 1][1]}`;
  return `${d}z`;
}

function main() {
  const [file] = process.argv.slice(2);
  if (!file) { console.error('usage: node scripts/world-map.js ne_50m_admin_0_countries.geojson'); process.exit(2); }
  const lines = [`# Made by scripts/world-map.js from Natural Earth (public domain). Mercator, ${W}x${H}.`, `size ${W} ${H}`];
  const seen = new Set();
  for (const f of JSON.parse(fs.readFileSync(file, 'utf8')).features) {
    const p = f.properties;
    let cc = p.ISO_A2_EH;
    if (!/^[A-Z]{2}$/.test(cc || '')) cc = 'XX';
    if (p.ADMIN === 'Antarctica') continue;
    const polys = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
    const d = polys.map((poly) => poly.map(ringPath).filter(Boolean).join('')).filter(Boolean).join('');
    const [lx, ly] = px(p.LABEL_X, p.LABEL_Y).map(Math.round);
    // Places without a code of their own (Northern Cyprus, Somaliland…) are
    // drawn but never named or centred on.
    const key = cc === 'XX' || seen.has(cc) ? 'XX' : cc;
    if (key === 'XX' && !d) continue;
    seen.add(cc);
    // Too small to draw at this scale (Singapore, Malta…): the point alone,
    // so the map can still centre there.
    lines.push(d ? `${key} ${lx},${ly} ${d}` : `${key} ${lx},${ly}`);
  }
  const text = `${lines.join('\n')}\n`;
  const outs = [
    path.join(ROOT, 'public', 'world-map.txt'),
    path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'world-map.txt'),
    path.join(ROOT, 'apple', 'App', 'world-map.txt'),
  ];
  for (const o of outs) { fs.mkdirSync(path.dirname(o), { recursive: true }); fs.writeFileSync(o, text); }
  console.log(`world map: ${lines.length - 2} places, ${(text.length / 1024).toFixed(0)} KB, ${W}x${H}`);
}

main();
