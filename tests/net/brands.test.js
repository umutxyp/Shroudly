'use strict';

/* The services' own logos (components/brands.json, brand-sites.json). Covered:
 *   - the Android and Apple apps' files are what scripts/gen-brands.js writes
 *   - every account of Follow Shroudly and every site named has its logo
 *   - the shapes are ones every platform's reader takes
 *   - whose site a name is: its own names and what is under them, no other
 *   - these logos come with the app: none is fetched (a site with no logo
 *     here gives its own icon, site-icons.test.js) */

const fs = require('fs');
const path = require('path');
const { ROOT, suite } = require('./helpers');
const { stale, BRANDS, SITES } = require('../../scripts/gen-brands');

const t = suite('brands');
// Windows checks the files out with its own line ends.
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

const old = stale();
t.ok(old.length === 0, `the Android and Apple apps' logos are the ones made from components/brands.json${old.length ? ` (${old.join(', ')}: run node scripts/gen-brands.js)` : ''}`);

const follow = JSON.parse(read('components', 'follow.json'));
const has = (n) => !!BRANDS[n];
t.ok([...follow.developer, ...follow.codeshare].every((l) => has(l.name)), 'every account of Follow Shroudly has its logo');
t.ok(Object.keys(SITES).every(has), 'every service with sites has its logo');

const shapes = Object.values(BRANDS);
t.ok(shapes.every((d) => /^M[\d.\- MLHVCQZz]+$/.test(d)), 'every shape is absolute, without arcs and shorthand');
t.ok(/fill="currentColor"/.test(read('components', 'brands.js')) && !/#[0-9a-f]{3,6}\b/i.test(read('components', 'brands.js'))
  && /android:fillColor="@color\/text"/.test(read('android', 'app', 'src', 'main', 'res', 'drawable', 'brand_discord.xml'))
  && /"template-rendering-intent": "template"/.test(read('apple', 'App', 'Assets.xcassets', 'Brand-Discord.imageset', 'Contents.json')), 'in the text\'s colour everywhere: white on dark, black on light');

const hosts = Object.values(SITES).flat();
t.ok(new Set(hosts).size === hosts.length && hosts.every((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)), `each name belongs to one service (${hosts.length} names)`);

const js = read('components', 'brands.js');
const brandOf = new Function('SITES', `${js.match(/const OWNER = [^\n]+\n/)[0]}${js.match(/export function brandOf[\s\S]*?\n}\n/)[0].replace('export ', '')} return brandOf;`)(SITES);
t.ok(brandOf('discord.com') === 'Discord' && brandOf('cdn.discordapp.com') === 'Discord' && brandOf('GATEWAY.Discord.GG.') === 'Discord' && brandOf('youtubei.googleapis.com') === 'YouTube' && brandOf('fonts.googleapis.com') === 'Google',
  'a name and what is under it are the service\'s, the longer name first');
t.ok(['notdiscord.com', 'discord.com.example.org', 'com', '', null, '192.0.2.1', 'box.com', 'netflix.co'].every((h) => brandOf(h) === null), 'a name that only looks like one is nobody\'s: its letter is shown');
for (const [f, walk] of [[['android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'Brands.kt'], /substringAfter\('\.', ""\)/], [['apple', 'App', 'Brands.swift'], /parts\.removeFirst\(\)/]]) {
  t.ok(walk.test(read(...f)), `${f.at(-1)} looks a name up the same way`);
}

const logs = read('components', 'LogsPanel.js');
const brandIn = new Function('brandOf', `${js.match(/export function brandIn[\s\S]*?\n}\n/)[0].replace('export ', '')} return brandIn;`)(brandOf);
t.ok(brandIn('cdn.discordapp.com: blocked here, opened with tlsrec (3 tries, 41 ms, 1.2 s)') === 'Discord' && brandIn('Games and apps: could not reach www.roblox.com:443') === 'Roblox' && brandIn('Shroudly 2.7.23 on 127.0.0.1:8080') === null
  && /brand: brandIn\(log\.message\)/.test(logs) && /Brands\.named\(e\.raw\)/.test(read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'LogsPage.kt')) && /Brands\.named\(raw\)/.test(read('apple', 'App', 'ContentView.swift')),
  'a line of the log shows the logo of the first site it names');

const quick = read('components', 'QuickModes.js');
t.ok(/<BrandIcon name="Discord"/.test(quick) && /discord: DiscordIcon/.test(quick), 'the Discord switch carries Discord\'s logo');
t.ok(/brandOf\(host\)/.test(read('components', 'SitesPanel.js')) && /siteBadge\(a, r\.host/.test(read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'Wide.kt'))
  && /SiteBadge\(host: r\.host/.test(read('apple', 'App', 'WideHome.swift')) && /SiteBadge\(host: r\.host/.test(read('apple', 'App', 'RoutesView.swift')), 'the sites lists show them on every device');
t.ok(!/https?:|fetch\(|favicon/.test(js) && !/https?:|URL|Socket/.test(read('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'SiteBadge.kt')) && !/https?:|URL|AsyncImage/.test(read('apple', 'App', 'SiteBadge.swift')), 'the logos come with the app, none is fetched');
console.log(`brands: ${t.count} passed`);
