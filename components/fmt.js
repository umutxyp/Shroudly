/* Numbers, durations and "how long ago" in the window's language, shared
 * by the Protection, Routes and Statistics screens. */

export function fmtInt(n, language) {
  try { return new Intl.NumberFormat(language).format(n); } catch { return String(n); }
}

export function unit(n, u, language) {
  let s;
  try { s = new Intl.NumberFormat(language, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 1 }).format(n); } catch { return `${n} ${u[0]}`; }
  // Turkish and Azerbaijani write "2 sa 14 dk", not "2 sa. 14 dk.".
  return /^(tr|az)\b/.test(language) ? s.replace(/\.$/, '') : s;
}

export function duration(ms, language) {
  const min = Math.floor(Math.max(0, ms || 0) / 60000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${unit(h, 'hour', language)} ${unit(m, 'minute', language)}` : unit(m, 'minute', language);
}

export function seconds(ms, language) {
  return Number.isFinite(ms) && ms >= 0 ? unit(Math.round(ms / 100) / 10, 'second', language) : '—';
}

/* "now", "3 min ago", "2 h ago", from milliseconds since. */
export function agoMs(ms, language) {
  const sec = Math.max(0, Math.round((ms || 0) / 1000));
  try {
    const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
    if (sec < 45) return rtf.format(0, 'second');
    if (sec < 3600) return rtf.format(-Math.round(sec / 60), 'minute');
    if (sec < 86400) return rtf.format(-Math.round(sec / 3600), 'hour');
    return rtf.format(-Math.round(sec / 86400), 'day');
  } catch { return ''; }
}

export function ago(at, language) {
  return agoMs(Date.now() - (at || Date.now()), language);
}

/* Bytes a second: "630 KB/s" in the window's language. */
export function rate(bps, language) {
  const v = Math.max(0, bps || 0);
  const [n, u] = v >= 1e6 ? [v / 1e6, 'megabyte'] : v >= 1e3 ? [v / 1e3, 'kilobyte'] : [v, 'byte'];
  let s;
  try { s = new Intl.NumberFormat(language, { style: 'unit', unit: `${u}-per-second`, unitDisplay: 'short', maximumFractionDigits: n < 10 ? 1 : 0 }).format(n); } catch { s = `${n.toFixed(1)} ${u[0].toUpperCase()}B/s`; }
  return s;
}
