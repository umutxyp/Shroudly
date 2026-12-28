'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { inkOf, drawnOn } from './icon-ink';

/* The icons of sites with no logo in brands.json, as their own sites gave
 * them (electron/site-icons.js), in one colour. Asked for while one that is
 * missing is on the screen; kept as long as the window is open. */

const SIZE = 64;
const icons = new Map();    // host -> a picture (data:) or null: it cannot be drawn
const wanted = new Map();   // host -> how many places show it
const listeners = new Set();
let timer = null;

const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };

async function draw(data) {
  const img = new Image();
  img.src = data;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = SIZE; c.height = SIZE;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  // An SVG with no size of its own says 0: a square then.
  const w = img.naturalWidth || SIZE; const h = img.naturalHeight || SIZE;
  const k = SIZE / Math.max(w, h);
  g.drawImage(img, (SIZE - w * k) / 2, (SIZE - h * k) / 2, w * k, h * k);
  const px = g.getImageData(0, 0, SIZE, SIZE);
  const ink = inkOf(px.data, SIZE);
  const part = ink && drawnOn(ink, SIZE);
  if (!part) return null;
  px.data.fill(0);
  for (let i = 0; i < ink.length; i++) px.data[i * 4 + 3] = ink[i];
  g.putImageData(px, 0, 0);
  const o = document.createElement('canvas');
  o.width = SIZE; o.height = SIZE;
  const og = o.getContext('2d');
  og.imageSmoothingQuality = 'high';
  og.drawImage(c, part[0], part[1], part[2], part[2], 0, 0, SIZE, SIZE);
  return o.toDataURL('image/png');
}

async function ask() {
  const e = window.electron;
  const hosts = [...wanted.keys()].filter((h) => !icons.has(h)).slice(0, 80);
  if (!hosts.length || document.visibilityState !== 'visible' || !e?.getSiteIcons) return;
  let got = {};
  try { got = await e.getSiteIcons(hosts) || {}; } catch {}
  for (const [host, data] of Object.entries(got)) icons.set(host, await draw(data).catch(() => null));
  if (Object.keys(got).length) listeners.forEach((f) => f());
}

export function useSiteIcon(host) {
  const icon = useSyncExternalStore(subscribe, () => icons.get(host) || null, () => null);
  useEffect(() => {
    if (!host) return undefined;
    wanted.set(host, (wanted.get(host) || 0) + 1);
    if (!timer) timer = setInterval(ask, 3000);
    return () => {
      const n = wanted.get(host) - 1;
      if (n > 0) wanted.set(host, n); else wanted.delete(host);
      if (!wanted.size) { clearInterval(timer); timer = null; }
    };
  }, [host]);
  return icon;
}
