import BRANDS from './brands.json';
import SITES from './brand-sites.json';

/* A service's own logo, by its name in follow.json or brand-sites.json: its
 * own shape in the colour of the text around it, like the icons beside it.
 * brands.json is the source of the Android and Apple apps' logos too
 * (scripts/gen-brands.js). */
export function BrandIcon({ name, className = 'h-5 w-5', style }) {
  if (!BRANDS[name]) return null;
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${className}`} style={style} fill="currentColor" aria-hidden focusable="false" data-brand={name}>
      <path d={BRANDS[name]} />
    </svg>
  );
}

const OWNER = new Map(Object.entries(SITES).flatMap(([name, hosts]) => hosts.map((h) => [h, name])));

/* Whose site a name is, its parts from the left dropped one by one; null for
 * one that is not known here. */
export function brandOf(host) {
  for (let h = String(host || '').toLowerCase().replace(/\.$/, ''); h; h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') {
    if (OWNER.has(h)) return OWNER.get(h);
  }
  return null;
}

/* The first of them a line of the log names; null when it names none. */
export function brandIn(line) {
  for (const [name] of String(line || '').matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi)) {
    const brand = brandOf(name);
    if (brand) return brand;
  }
  return null;
}
