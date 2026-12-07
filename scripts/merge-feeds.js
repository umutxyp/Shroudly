#!/usr/bin/env node
'use strict';

/* The Tauri build is packed once per architecture (tauri.yml), so each
 * Windows and macOS build writes its own latest.yml / latest-mac.yml naming
 * only its own file. Users' copies read one feed per system and pick their
 * file from its list by architecture (electron-updater), as they did from
 * the Electron build's single feed. This puts the per-architecture feeds
 * together into that one feed:
 *   - every file of every feed, once, in the order given;
 *   - the top-level path and sha512 (what copies too old to read the list
 *     use) those of the --primary architecture's file;
 *   - the newest releaseDate;
 *   - every listed file checked against the file itself in --dir (sha512,
 *     and size where given): a feed that does not match its file only shows
 *     up later, as every user's update refusing to install.
 *
 *   node scripts/merge-feeds.js --out dist/latest.yml --primary x64 --dir dist a/latest.yml b/latest.yml ...
 *
 * The feeds are the simple YAML electron-builder writes; read line by line,
 * Windows line endings and field order make no difference. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function parseFeed(text) {
  const feed = { top: {}, files: [] };
  let cur = null;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!raw.trim()) continue;
    let m;
    if ((m = /^\s*- url:\s*(.+?)\s*$/.exec(raw))) { cur = { url: m[1] }; feed.files.push(cur); continue; }
    if (cur && (m = /^\s{2,}([A-Za-z0-9]+):\s*(.*?)\s*$/.exec(raw))) { cur[m[1]] = m[2]; continue; }
    cur = null;
    if ((m = /^([A-Za-z0-9]+):\s*(.*?)\s*$/.exec(raw)) && m[1] !== 'files') feed.top[m[1]] = m[2];
  }
  return feed;
}

const unquote = (v) => String(v || '').replace(/^'(.*)'$/, '$1');

function mergeFeeds(feeds, { primary } = {}) {
  if (!feeds.length) throw new Error('no feeds to merge');
  const version = feeds[0].top.version;
  for (const f of feeds) if (f.top.version !== version) throw new Error(`feeds of different versions: ${version} and ${f.top.version}`);
  const files = [];
  const seen = new Map();
  for (const f of feeds) {
    for (const e of f.files) {
      const had = seen.get(e.url);
      if (had) { if (had.sha512 !== e.sha512) throw new Error(`${e.url} listed twice with different sha512`); continue; }
      seen.set(e.url, e);
      files.push(e);
    }
  }
  if (!files.length) throw new Error('the feeds list no files');
  const re = primary ? new RegExp(`-${primary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-.]`) : null;
  const main = (re && files.find((e) => re.test(e.url))) || files[0];
  if (re && !re.test(main.url)) throw new Error(`no ${primary} file in the feeds (${files.map((e) => e.url).join(', ')})`);
  const dates = feeds.map((f) => unquote(f.top.releaseDate)).filter(Boolean).sort();
  const top = { ...feeds[0].top, version, path: main.url, sha512: main.sha512 };
  if (dates.length) top.releaseDate = `'${dates[dates.length - 1]}'`;
  delete top.size;
  return { top, files };
}

function writeFeed({ top, files }) {
  const out = [`version: ${top.version}`, 'files:'];
  for (const e of files) {
    out.push(`  - url: ${e.url}`);
    for (const [k, v] of Object.entries(e)) if (k !== 'url') out.push(`    ${k}: ${v}`);
  }
  for (const [k, v] of Object.entries(top)) if (k !== 'version') out.push(`${k}: ${v}`);
  return out.join('\n') + '\n';
}

function checkFiles({ files }, dir) {
  for (const e of files) {
    const f = path.join(dir, e.url);
    if (!fs.existsSync(f)) throw new Error(`the feed lists ${e.url}, which is not in ${dir}`);
    const buf = fs.readFileSync(f);
    const sha = crypto.createHash('sha512').update(buf).digest('base64');
    if (sha !== e.sha512) throw new Error(`${e.url}: sha512 in the feed ${e.sha512}, of the file ${sha}`);
    if (e.size != null && Number(e.size) !== buf.length) throw new Error(`${e.url}: size in the feed ${e.size}, of the file ${buf.length}`);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
  const out = opt('--out');
  const primary = opt('--primary');
  const dir = opt('--dir');
  if (!out || !args.length) { console.error('usage: merge-feeds.js --out FILE [--primary ARCH] [--dir DIR] FEED...'); process.exit(2); }
  try {
    const merged = mergeFeeds(args.map((f) => parseFeed(fs.readFileSync(f, 'utf8'))), { primary });
    if (dir) checkFiles(merged, dir);
    fs.writeFileSync(out, writeFeed(merged));
    console.log(`[feeds] ${path.basename(out)}: ${merged.files.map((e) => e.url).join(', ')}; path ${merged.top.path}${dir ? '; every file checked' : ''}`);
  } catch (e) {
    console.error(`[feeds] ${e.message}`);
    process.exit(1);
  }
}

module.exports = { parseFeed, mergeFeeds, writeFeed, checkFiles };
