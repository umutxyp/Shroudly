#!/usr/bin/env node
'use strict';

/*
 * core/src/families.h, from scripts/site-list/families.json: the services
 * that need more names than the one people type. With "Only listed sites" on a
 * phone, a list of roblox.com alone opened Roblox's home and no game: the
 * games' files come from rbxcdn.com, which went out as it was (December 2026).
 * The desktop's list has every service whole already (electron/site-list.js).
 *
 *   node scripts/gen-families.js          write it
 *   node scripts/gen-families.js --check  exit 1 unless it is up to date
 *
 * Only what is one service: the file's other groups (news, privacy, ...) are
 * sites of a kind, and naming one of them does not mean the rest.
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'site-list', 'families.json');
const OUT = path.join(__dirname, '..', 'core', 'src', 'families.h');
const SERVICES = ['roblox', 'discord', 'x', 'meta', 'tiktok', 'youtube', 'twitch', 'kick', 'telegram', 'signal', 'viber',
  'line', 'snapchat', 'reddit', 'linkedin', 'pinterest', 'tumblr', 'wikipedia', 'soundcloud', 'spotify', 'steam', 'epic', 'riot'];

function header(src = JSON.parse(fs.readFileSync(SRC, 'utf8'))) {
  const rows = (names) => {
    const out = [];
    let line = ' ';
    for (const n of names) {
      if (!/^[a-z0-9.-]+$/.test(n)) throw new Error(`not a plain name: ${n}`);
      if (line.length + n.length > 96) { out.push(line); line = ' '; }
      line += ` "${n}",`;
    }
    return [...out, `${line} NULL`].join('\n');
  };
  const fams = SERVICES.map((id) => {
    const f = src.families.find((x) => x.id === id);
    if (!f) throw new Error(`no ${id} in families.json`);
    return f;
  });
  return `/* Written by scripts/gen-families.js from scripts/site-list/families.json: not by hand. */
#ifndef SHROUDLY_FAMILIES_H
#define SHROUDLY_FAMILIES_H

#include <stddef.h>

/* What the services' sign-ins ask with. */
static const char *const FAMILY_CAPTCHA[] = {
${rows(src.shared.captcha)}
};

${fams.map((f) => `static const char *const FAMILY_${f.id.toUpperCase()}[] = {\n${rows(f.domains)}\n};`).join('\n')}

static const struct { const char *const *names; int captcha; } FAMILIES[] = {
${fams.map((f) => `  { FAMILY_${f.id.toUpperCase()}, ${(f.needs || []).includes('captcha') ? 1 : 0} },`).join('\n')}
};
#define FAMILIES_N ((int)(sizeof(FAMILIES) / sizeof(FAMILIES[0])))

#endif
`;
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    let is = '';
    try { is = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n'); } catch {}
    if (is !== header()) { console.error('core/src/families.h is out of date: node scripts/gen-families.js'); process.exit(1); }
  } else fs.writeFileSync(OUT, header());
}
module.exports = { header, SERVICES, OUT };
