'use strict';

/* The map design (2.7.15) on every device: the same world map file for the
 * desktop, Android and the Apple apps, read the same way; the same five
 * tabs on a phone (Protection, Routes, Stats, Logs, Settings); the Routes
 * page's real order (direct, then Tor; the user's own server carries every
 * site when it is set); and the words it uses in all 31 languages. */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');

const t = suite('map-design');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// ── the map file ─────────────────────────────────────────────────────────
const files = [['public', 'world-map.txt'], ['android', 'app', 'src', 'main', 'assets', 'world-map.txt'], ['apple', 'App', 'world-map.txt']];
const maps = files.map((f) => read(...f));
t.ok(maps.every((m) => m === maps[0]), 'the desktop, Android and the Apple apps have the same map (scripts/world-map.js writes all three)');
t.ok(!fs.existsSync(path.join(ROOT, 'apple', 'Shared', 'world-map.txt')), 'the Apple map is the app\'s alone (not in Shared, which the tunnel gets too)');

// The JS reader (components/WorldMap.js), run here as the window runs it.
const src = read('components', 'WorldMap.js');
const body = src.slice(src.indexOf('export function parseMap'), src.indexOf('/* A gentle curve'));
// eslint-disable-next-line no-new-func
const { parseMap } = new Function(`${body.replace(/export function/g, 'function')}; return { parseMap };`)();
const m = parseMap(maps[0]);
t.ok(m && m.w === 4000 && m.h === 2832, 'its plane: 4000 x 2832 (Mercator)');
const codes = Object.keys(m.places);
t.ok(codes.length >= 200 && ['TR', 'IR', 'RU', 'CN', 'US', 'DE', 'IN', 'BR', 'EG', 'PK'].every((c) => codes.includes(c)),
  `every country a user may be in has its point (${codes.length})`);
t.ok(m.shapes.length >= 170 && m.shapes.every((s) => /^M[-\d. ]+l[-\d. lMz]*z$/.test(s.d.trim())),
  'each shape is the plain path every reader understands: M, relative l, z');
const [tx, ty] = m.places.TR;
t.ok(tx > 2200 && tx < 2500 && ty > 1400 && ty < 1600, 'Turkey sits where a Mercator map has it');
t.ok(maps[0].length < 160 * 1024, `small enough to ship in every app (${Math.round(maps[0].length / 1024)} KB)`);

// Android's and Apple's readers take the same commands.
const kt = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'WorldMap.kt');
const sw = read('apple', 'App', 'WorldMap.swift');
t.ok(/c == 'M' \|\| c == 'l'/.test(kt) && /c == 'z' \|\| c == 'Z'/.test(kt) && /assets\.open\("world-map\.txt"\)/.test(kt),
  'Android reads M, l and z from its assets');
t.ok(/case 77: starts = true; i \+= 1\s+\/\/ M/.test(sw) && /case 122, 90: p\.closeSubpath\(\)/.test(sw) && /forResource: "world-map", withExtension: "txt"/.test(sw),
  'the Apple apps read M, l and z from the app\'s bundle');

// ── the tabs ─────────────────────────────────────────────────────────────
const chrome = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'Chrome.kt');
t.ok(/fun tabs\(a: Activity\): List<Tab> = listOf\(Tab\.PROTECTION, Tab\.ROUTES, Tab\.STATS, Tab\.LOGS, Tab\.SETTINGS\)/.test(chrome)
  && /PROTECTION\(R\.drawable\.ic_tab_shield, R\.string\.navProtection\)/.test(chrome) && /ROUTES\(R\.drawable\.ic_tab_route, R\.string\.navRoutes\)/.test(chrome),
'Android: Protection, Routes, Stats, Logs, Settings, with the desktop\'s icons');
const cv = read('apple', 'App', 'ContentView.swift');
t.ok(/static let shown: \[MainTab\] = \[\.protection, \.routes, \.stats, \.logs, \.settings\]/.test(cv) && /case \.routes: RoutesView\(watch: watch\)/.test(cv)
  && /ForEach\(ContentView\.MainTab\.allCases/.test(read('apple', 'App', 'WideHome.swift')),
'iPhone: the same five at the bottom; the rail of an iPad and the Mac all of them');
t.ok(/if \(Wide\.rail\(a\)\) listOf\(Tab\.FOLLOW, Tab\.ABOUT\)/.test(chrome), 'an Android tablet\'s rail: Follow and About too');
const page = read('app', 'page.js');
const ids = [...page.matchAll(/\{ id: '(\w+)', +label: t\('(\w+)'\)/g)].map((x) => x[1]);
t.ok(['control', 'routes', 'stats', 'logs', 'settings'].every((id, i) => ids[i] === id), `the desktop: the same order first (${ids.join(', ')})`);

// ── the Routes page's order ──────────────────────────────────────────────
const rp = read('components', 'RoutesPanel.js');
const kr = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'RoutesPage.kt');
const sr = read('apple', 'App', 'RoutesView.swift');
t.ok(/const order = ownOn \? \[server, direct, torCard\] : \[direct, torCard, server\];/.test(rp)
  && /if \(ownOn\) listOf\(server, direct, tor\) else listOf\(direct, tor, server\)/.test(kr)
  && /ownOn \? \[\.server, \.direct, \.tor\] : \[\.direct, \.tor, \.server\]/.test(sr),
'the same order everywhere: direct, then Tor; the own server first when set');
t.ok(/Conns\.setTorSite\(a, chosen \?: r\.host, chosen == null\)/.test(kr) && /Conns\.set\(chosen \?\? r\.host, tor: chosen == nil\)/.test(sr)
  && /setTor\(chosen, false\)/.test(rp),
'a site sent through Tor goes back by the name that sent it');

// ── the Start / Stop card ────────────────────────────────────────────────
const main = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'MainActivity.kt');
t.ok(/Protection\.State\.ON -> R\.string\.powerStop/.test(main) && /tr\("powerStop"\)/.test(cv) && /t\('powerStop'\)/.test(read('components', 'ControlPanel.js')),
  'Start / Stop says the same on every device');
t.ok(/homeMap\.show\(here, OnlineCount\.place\(this\), exitCc, tone,/.test(main) && /WorldMap\(home: watch\.home, place: watch\.place, to: phase == \.on \? watch\.exitCc : nil, tone: mapTone/.test(cv),
  'the map lights where the device is, a dot on its city, with a line to the own server\'s country while it carries the traffic');

// ── the words ────────────────────────────────────────────────────────────
const keys = ['navRoutes', 'powerStart', 'powerStop', 'sitesOpenFrom', 'youAreIn', 'unknownPlace', 'mapAria', 'mapAriaWorld', 'routesDesc', 'routesDescOwn',
  'routeDirect', 'routeTorTitle', 'routeStep', 'routeTechniqueNamed', 'rememberedTitle', 'modeAds', 'sitesTor'];
const langs = fs.readdirSync(path.join(ROOT, 'locales')).filter((f) => f.endsWith('.json'));
const bad = [];
for (const f of langs) {
  const d = JSON.parse(read('locales', f));
  for (const k of keys) if (!d[k] || !String(d[k]).trim()) bad.push(`${f}:${k}`);
  if (!/\{country\}/.test(d.mapAria || '') || !/\{n\}/.test(d.routeStep || '') || !/\{technique\}/.test(d.routeTechniqueNamed || '')) bad.push(`${f}:placeholders`);
}
t.ok(!bad.length && langs.length === 31, `in all ${langs.length} languages, with their {placeholders}${bad.length ? ` (${bad.slice(0, 5).join(', ')})` : ''}`);

// Apple's .strings hold only the keys its code names (apple/scripts/
// gen-strings.js): tr(on ? "a" : "b") names both, or the screen showed "a".
const lproj = read('apple', 'Localization', 'en.lproj', 'Localizable.strings');
const missing = [];
for (const dir of ['App', 'Shared']) {
  for (const f of fs.readdirSync(path.join(ROOT, 'apple', dir)).filter((x) => x.endsWith('.swift'))) {
    const src = read('apple', dir, f);
    for (const m of src.matchAll(/\btr\(([^(),\n]*\?[^(),\n]*)\)/g)) {
      for (const k of m[1].matchAll(/(?:^|(?<!\?)\?(?!\?)|:)\s*"(\w+)"/g)) if (!lproj.includes(`"${k[1]}" =`)) missing.push(`${f}:${k[1]}`);
    }
  }
}
t.ok(!missing.length, `Apple: every key a tr(a ? "x" : "y") names is in Localizable.strings${missing.length ? ` (${missing.slice(0, 5).join(', ')})` : ''}`);

// One look on every device: the blue everything starts with is the same on
// the desktop, on Apple's and on Android's (the phones had kept the older one).
{
  const css = read('app', 'globals.css');
  const [dark, light] = [...css.matchAll(/^\s*--accent:\s*#([0-9a-f]{6})/gmi)].map((m) => m[1].toUpperCase());
  const [solid] = [...css.matchAll(/^\s*--accent-solid:\s*#([0-9a-f]{6})/gmi)].map((m) => m[1].toUpperCase());
  const swift = read('apple', 'App', 'Accent.swift');
  const night = read('android', 'app', 'src', 'main', 'res', 'values-night', 'accents.xml').split('Accent.Teal')[0];
  const day = read('android', 'app', 'src', 'main', 'res', 'values', 'accents.xml').split('Accent.Teal')[0];
  t.ok(swift.includes(`("sky", Theme.pair(0x${light}, 0x${dark}))`) && swift.includes(`0x${solid})`)
    && night.includes(`<item name="accent">#FF${dark}<`) && night.includes(`<item name="accentButtonStart">#FF${solid}<`)
    && day.includes(`<item name="accent">#FF${light}<`), `the same blue on every device (#${dark}, #${light}; buttons #${solid})`);
}

// Android and Apple lay a text out by its first letter: a sentence of a
// right-to-left language beginning with "Shroudly" needs the mark before it
// (gen-strings.js, both), or its words stand in the wrong order.
{
  const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
  const wrong = []; let marked = 0;
  for (const c of ['ar', 'fa', 'he', 'ps', 'ur']) {
    const droid = read('android', 'app', 'src', 'main', 'res', `values-${c === 'he' ? 'iw' : c}`, 'strings.xml');
    const apple = read('apple', 'Localization', `${c}.lproj`, 'Localizable.strings');
    for (const v of [...[...droid.matchAll(/<string name="[^"]+"[^>]*>([^<]*)</g)], ...[...apple.matchAll(/^"\w+" = "(.*)";$/gm)]].map((m) => m[1])) {
      const first = v.replace(/\\n/g, ' ').match(/\p{L}/u);
      if (!first || !RTL.test(v) || RTL.test(first[0])) continue;
      if (v[0] === '\u200F') marked++; else wrong.push(`${c}: ${v.slice(0, 30)}`);
    }
  }
  t.ok(!wrong.length && marked > 100, `right-to-left texts that begin with a Latin word say so (${marked})${wrong.length ? `: ${wrong.slice(0, 3).join(' | ')}` : ''}`);
}

// Back on another tab than Protection goes to Protection, also with
// Android 16's back gesture (which never calls onBackPressed).
const back = read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'BackHome.kt');
t.ok(/registerOnBackInvokedCallback/.test(back) && /set\(v\) \{ field = v; backHome\.follow\(this, v != Chrome\.Tab\.PROTECTION\) \}/.test(main),
  'Android: back goes to Protection from the other tabs, with a back gesture too');

// Through the user's own server: the status region (read aloud, and by the
// e2e check) says which address sites see, in both layouts.
{
  const cp = read('components', 'ControlPanel.js');
  t.ok(/const exitLine = working && ownServerExit && \(\s*<span className="sr-only">\{t\('ownServerExit'/.test(cp)
    && /\{detail && <div className="pp-detail">\{detail\}<\/div>\}\s*\{exitLine\}/.test(cp)
    && /\) : null\}\s*\{exitLine\}/.test(cp),
  'desktop: own server: the status region says which address sites see, wide and narrow');
}

// Android's vector paths: an arc's two flags written apart. Android 9's
// path reader drew nothing for "a1.5 1.5 0 00-2.4…" (the Routes page's
// Direct icon was an empty box).
{
  const dir = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'drawable');
  const packed = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.xml'))) {
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/pathData="([^"]*)"/g)) {
      // rx ry rotation, then the two flags: packed when they touch each
      // other ("00") or a digit after them ("0 01.5"); a minus sign starts a
      // new number, which every version reads ("0 1-.67").
      if (/[aA]\s*[-\d.]+[\s,]*[-\d.]+[\s,]+[-\d.]+[\s,]+[01][01]/.test(m[1]) || /[aA]\s*[-\d.]+[\s,]*[-\d.]+[\s,]+[-\d.]+[\s,]+[01][\s,]+[01][\d.]/.test(m[1])) packed.push(f);
    }
  }
  t.ok(!packed.length, `Android: no vector packs an arc's flags together${packed.length ? ` (${[...new Set(packed)].join(', ')})` : ''}`);
}

// Android reads a drawable of the app's own class (<drawable class="...">)
// with no theme and gives it one afterwards: a class that does not take it
// then has no glass, and one whose XML names a theme's colour closed the
// app as it opened.
{
  const main = path.join(ROOT, 'android', 'app', 'src', 'main');
  const dir = path.join(main, 'res', 'drawable');
  const src = fs.readdirSync(path.join(main, 'java', 'me', 'codeshare', 'shroudly')).filter((f) => f.endsWith('.kt'))
    .map((f) => fs.readFileSync(path.join(main, 'java', 'me', 'codeshare', 'shroudly', f), 'utf8')).join('\n');
  const own = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.xml'))) {
    const m = /<drawable[^>]*\sclass="me\.codeshare\.shroudly\.(\w+)"/.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (m) own.add(m[1]);
  }
  const bad = [...own].filter((c) => {
    const at = src.indexOf(`class ${c} : Drawable()`);
    const body = at < 0 ? '' : src.slice(at, src.indexOf('\n}\n', at));
    return !(/override fun canApplyTheme\(\) = true/.test(body) && /override fun applyTheme\(/.test(body) && /TYPE_ATTRIBUTE/.test(body));
  });
  t.ok(own.size > 0 && !bad.length, `Android: the app's own drawables take the theme when Android gives it (${[...own].join(', ')}${bad.length ? `; not ${bad.join(', ')}` : ''})`);
}

// ── Android: what only a picture showed ─────────────────────────────────
{
  const at = (f) => read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', f);
  const main = at('MainActivity.kt'); const wide = at('Wide.kt'); const glass = at('Glass.kt');
  const strip = wide.slice(wide.indexOf('class StatusStrip'));
  t.ok(/showDividers = SHOW_DIVIDER_MIDDLE/.test(strip) && !/addView\(View\(context\)/.test(strip),
    'Android: the strip along the bottom is as tall as its texts (a View as tall as its parent covered the map with it)');
  t.ok(/addView\(android\.widget\.Space\(this\), LinearLayout\.LayoutParams\(0, ViewGroup\.LayoutParams\.MATCH_PARENT, 1f\)/.test(at('FollowActivity.kt')),
    'Android: the last link of an odd number on the Follow page has its height');
  t.ok(!/canScrollVertically\(-?1\) &&|&& !page\.canScrollVertically/.test(main) && /page\.height - page\.paddingTop - page\.paddingBottom/.test(main),
    'Android: a page longer than the screen scrolls; the map moves only where the whole page is in sight');
  t.ok(/addOnPreDrawListener \{ !room\(\) \}/.test(glass), 'Android: in the glass look nothing is drawn before the page has its room above the bar');
  const follow = glass.slice(glass.indexOf('fun follow()'), glass.indexOf('\n    }', glass.indexOf('fun follow()')));
  t.ok(/seenX = at\[0\]; seenY = at\[1\]\r?\n\s*invalidateSelf\(\)/.test(follow), 'Android: a pane that moved asks for one new frame, not for one after every frame (Settings, scrolled, never came to rest)');
  t.ok(/intArrayOf\(R\.id\.homePlace, R\.id\.homeNet\)[^\n]*TEXT_DIRECTION_RTL/.test(main), 'Android: the home card reads the way the screen does');
  // The review before 2.7.18.
  const map = at('WorldMap.kt'); const settings = at('SettingsActivity.kt');
  t.ok(/layoutDirection = LAYOUT_DIRECTION_LTR/.test(map) && /setIsLongpressEnabled\(false\)/.test(map),
    'Android: the dot is on the map in right-to-left languages too, and a finger that rested first still drags it');
  t.ok(!/constantState/.test(settings) && (settings.match(/background = getDrawable\(R\.drawable\.card\)/g) || []).length >= 2,
    'Android: the last way out and helping others are on cards of their own in Settings (a card is a drawable without a constant state)');
  t.ok(/Glass\.on\(this\) != glassShown\) \{ recreate\(\)/.test(main) && /outState\.putString\(Chrome\.EXTRA_TAB, tab\.name\)/.test(main),
    'Android: the look changed in Settings reaches the main window, which comes back on the page it was on');
  t.ok(/R\.bool\.wide_rail/.test(wide) && !/fun (rail|sites)\([^\n]*screenWidthDp/.test(wide), 'Android: the rail goes by a resource by width, so an unfolded phone gets a window made for it');
  // Nothing to read or press lies straight on the map.
  t.ok(/card\(/.test(at('ConnectionsActivity.kt')) && /card\(/.test(at('ReportActivity.kt')), 'Android: the lists and the report are on cards');
}
{
  const css = read('app', 'globals.css'); const still = read('apple', 'App', 'WorldMap.swift');
  t.ok(/\.wm-decor \.wm-land \{ opacity: 0\.\d+; \}/.test(css) && /\.wm-decor \.wm-land path \{ stroke: var\(--map-land\); \}/.test(css), 'desktop: the map behind the other pages is faint and has no borders');
  t.ok(/struct Still[\s\S]{0,1800}opacity = 0\.\d+/.test(still), 'Apple: the same');
  t.ok(/return createPortal\(/.test(read('components', 'ReportDialog.js')) && /document\.body,\r?\n  \);/.test(read('components', 'ReportDialog.js')),
    'desktop: the report lies over the menu and the title bar, not under them');
  const cv = read('apple', 'App', 'ContentView.swift');
  t.ok(/get: \{ MainTab\.shown\.contains\(tab\) \? tab : \.settings \}/.test(cv) && !/TabView\(selection: \$tab\)/.test(cv), 'iPad: made narrow with About open, the bar at the bottom has a tab for it');
  t.ok(!/@State private var fields/.test(read('apple', 'App', 'ReportView.swift')) && !/@State private var (draft|allowText|dnsText|group)\b/.test(read('apple', 'App', 'SettingsView.swift')),
    'iPad and Mac: what is typed is not lost by a look at another page');
  t.ok(/meter\.add\(s\)/.test(cv) && !/onChange\(of: stats\)/.test(read('apple', 'App', 'WideHome.swift') + read('apple', 'App', 'StatsPage.swift')), 'iPad and Mac: the speed goes back to 0 when nothing moves');
}

console.log(`map-design: ${t.count} passed`);
process.exit(0);
