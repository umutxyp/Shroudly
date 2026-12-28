#!/usr/bin/env node
'use strict';

/* The services' own logos (the sites list, the logs, Follow Shroudly, the
 * Discord switch, the PayPal button), the same on every device: their own
 * shape in one colour, the text's (white on dark, black on light), as the
 * other icons beside them. Two sources:
 *   components/brands.json       each logo's path in a 24 by 24 box, absolute
 *                                and without arcs, which every platform reads
 *   components/brand-sites.json  whose site a name is
 * A site that is not there is shown by its first letter: its own picture is
 * never fetched, which would tell others what is opened.
 * The desktop reads both as they are (components/brands.js); from them this
 * writes
 *   android/app/src/main/res/drawable/brand_*.xml, Brands.kt
 *   apple/App/Assets.xcassets/Brand-*.imageset, apple/App/Brands.swift
 *
 *   node scripts/gen-brands.js           writes them
 *   node scripts/gen-brands.js --check   says whether they are up to date
 *
 * The shapes are the ones each brand gives out, by way of Simple Icons
 * (simpleicons.org, CC0). They stand only for the service itself. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BRANDS = JSON.parse(fs.readFileSync(path.join(ROOT, 'components', 'brands.json'), 'utf8'));
const SITES = JSON.parse(fs.readFileSync(path.join(ROOT, 'components', 'brand-sites.json'), 'utf8'));
const NOTE = 'Written by scripts/gen-brands.js from components/brands.json';

function android(name, d) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- ${name}. ${NOTE}. -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="24dp"\n    android:height="24dp"\n    android:viewportWidth="24"\n    android:viewportHeight="24">\n    <path\n        android:fillColor="@color/text"\n        android:pathData="${d}" />\n</vector>\n`;
}
const svg = (d) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="${d}"/></svg>\n`;
const contents = (filename) => `${JSON.stringify({
  images: [{ filename, idiom: 'universal' }],
  info: { author: 'xcode', version: 1 },
  properties: { 'preserves-vector-representation': true, 'template-rendering-intent': 'template' },
}, null, 2)}\n`;

const id = (name) => name.toLowerCase().replace(/\.me$/, '');

/* Named one by one: the release build drops pictures only looked up by name. */
function kotlin(names) {
  return `package me.codeshare.shroudly

/* The services' own logos. ${NOTE}
 * and components/brand-sites.json. */
object Brands {
    fun icon(name: String): Int = when (name) {
${names.map((n) => `        "${n}" -> R.drawable.brand_${id(n)}`).join('\n')}
        else -> 0
    }

    private val SITES = mapOf(
${Object.entries(SITES).map(([n, hosts]) => `        ${hosts.map((h) => `"${h}" to "${n}"`).join(', ')},`).join('\n')}
    )

    /* Whose site it is, its parts from the left dropped one by one; 0: nobody's here. */
    fun site(host: String): Int {
        var h = host.lowercase().trimEnd('.')
        while (h.isNotEmpty()) {
            SITES[h]?.let { return icon(it) }
            h = h.substringAfter('.', "")
        }
        return 0
    }

    /* The first of them a line of the log names; 0: none. */
    fun named(line: String): Int {
        for (m in NAME.findAll(line)) site(m.value).let { if (it != 0) return it }
        return 0
    }
    private val NAME = Regex("[A-Za-z0-9-]+(?:\\\\.[A-Za-z0-9-]+)+")
}
`;
}

function swift() {
  return `import Foundation

/* The services' own logos. ${NOTE}
 * and components/brand-sites.json. */
enum Brands {
    static func image(_ name: String) -> String { "Brand-\\(name == "codeshare.me" ? "codeshare" : name)" }

    private static let sites: [String: String] = [
${Object.entries(SITES).map(([n, hosts]) => `        ${hosts.map((h) => `"${h}": "${n}"`).join(', ')},`).join('\n')}
    ]

    /* Whose site it is, its parts from the left dropped one by one; nil: nobody's here. */
    static func site(_ host: String) -> String? {
        var parts = host.lowercased().split(separator: ".")
        while !parts.isEmpty {
            if let name = sites[parts.joined(separator: ".")] { return image(name) }
            parts.removeFirst()
        }
        return nil
    }

    /* The first of them a line of the log names; nil: none. */
    static func named(_ line: String) -> String? {
        for word in line.split(whereSeparator: { !($0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".")) }) where word.contains(".") {
            if let logo = site(String(word)) { return logo }
        }
        return nil
    }
}
`;
}

function files() {
  const out = new Map();
  const drawable = (n) => path.join('android', 'app', 'src', 'main', 'res', 'drawable', n);
  const set = (n, f) => path.join('apple', 'App', 'Assets.xcassets', `Brand-${n}.imageset`, f);
  const names = Object.keys(BRANDS).filter((n) => n !== 'PayPal');   // that one is the desktop's button only
  for (const n of names) {
    out.set(drawable(`brand_${id(n)}.xml`), android(n, BRANDS[n]));
    out.set(set(n.replace(/\.me$/, ''), `${id(n)}.svg`), svg(BRANDS[n]));
    out.set(set(n.replace(/\.me$/, ''), 'Contents.json'), contents(`${id(n)}.svg`));
  }
  out.set(path.join('android', 'app', 'src', 'main', 'java', 'me', 'codeshare', 'shroudly', 'Brands.kt'), kotlin(names));
  out.set(path.join('apple', 'App', 'Brands.swift'), swift());
  return out;
}

/* The files that are missing or differ (line ends aside: a checkout's own). */
function stale() {
  return [...files()].filter(([f, want]) => {
    try { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n') !== want; } catch { return true; }
  }).map(([f]) => f);
}

module.exports = { stale, files, BRANDS, SITES };

if (require.main === module) {
  const old = stale();
  if (process.argv.includes('--check')) {
    if (old.length) { console.error(`[brands] not up to date: ${old.join(', ')}\nrun: node scripts/gen-brands.js`); process.exit(1); }
  } else {
    const all = files();
    for (const f of old) { fs.mkdirSync(path.dirname(path.join(ROOT, f)), { recursive: true }); fs.writeFileSync(path.join(ROOT, f), all.get(f)); }
  }
  console.log(`[brands] up to date (${Object.keys(BRANDS).length} logos)`);
}
