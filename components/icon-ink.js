/* A site's icon in one colour, as the logos beside it: from its pixels, how
 * much of the text's colour each one gets (0-255).
 *
 *   - A picture filled to its edges in one colour (a white letter on a blue
 *     square) keeps what stands out from that colour.
 *   - A shape on nothing stays a shape: its light details are cut out (a
 *     white letter in a round), its other colours are a little fainter.
 *
 * The Android and Apple apps do the same (IconInk.kt, IconInk.swift): a change
 * here goes there too; tests/net/site-icons.test.js holds the cases. */

const far = (a, i, c) => Math.sqrt((a[i] - c[0]) ** 2 + (a[i + 1] - c[1]) ** 2 + (a[i + 2] - c[2]) ** 2);

/* The commonest colour among pixels `at`, and what part of them is near it. */
function mainColour(px, at) {
  const bins = new Map();
  for (const i of at) {
    const k = ((px[i] >> 5) << 6) | ((px[i + 1] >> 5) << 3) | (px[i + 2] >> 5);
    const b = bins.get(k) || [0, 0, 0, 0];
    b[0]++; b[1] += px[i]; b[2] += px[i + 1]; b[3] += px[i + 2];
    bins.set(k, b);
  }
  let top = null;
  for (const b of bins.values()) if (!top || b[0] > top[0]) top = b;
  if (!top) return null;
  const colour = [top[1] / top[0], top[2] / top[0], top[3] / top[0]];
  let near = 0;
  for (const i of at) if (far(px, i, colour) < 60) near++;
  return { colour, near: near / at.length };
}

/* px: RGBA of an n×n picture. null when there is nothing to see in it. */
function inkOf(px, n) {
  const solid = []; const edge = []; let edges = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const rim = x === 0 || y === 0 || x === n - 1 || y === n - 1;
      if (rim) edges++;
      if (px[i + 3] < 128) continue;
      solid.push(i);
      if (rim) edge.push(i);
    }
  }
  if (solid.length < n * n * 0.02) return null;
  const back = edge.length > edges * 0.9 ? mainColour(px, edge) : null;
  const filled = back && back.near > 0.8;
  const from = filled ? back.colour : mainColour(px, solid).colour;
  // How far the colour that stands out most is, the rare extremes left out.
  const dist = solid.map((i) => far(px, i, from)).sort((a, b) => a - b);
  const apart = dist.filter((d) => d > 40);
  if (filled && apart.length < n * n * 0.01) return null;   // one flat square
  const most = apart.length ? Math.max(60, apart[Math.floor(apart.length * 0.75)]) : 0;
  const whole = Math.min(...from) > 200;   // a light shape: whatever differs is a detail
  const ink = new Uint8ClampedArray(n * n);
  for (let k = 0; k < n * n; k++) {
    const i = k * 4;
    if (!px[i + 3]) continue;
    const d = most ? Math.min(1, Math.max(0, far(px, i, from) / most - 0.12) / 0.8) : 0;
    // How light it is, on a shape that is not light itself.
    const light = whole ? 1 : Math.min(1, Math.max(0, (Math.min(px[i], px[i + 1], px[i + 2]) - 150) / 70));
    ink[k] = px[i + 3] * (filled ? d : 1 - d * Math.max(0.45, light));
  }
  return ink;
}

/* The part of it that is drawn on, as a square: [x, y, side]. */
function drawnOn(ink, n) {
  let x0 = n; let y0 = n; let x1 = -1; let y1 = -1;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (ink[y * n + x] > 40) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return null;
  const side = Math.max(x1 - x0, y1 - y0) + 1;
  return [(x0 + x1 + 1 - side) / 2, (y0 + y1 + 1 - side) / 2, side];
}

module.exports = { inkOf, drawnOn };
