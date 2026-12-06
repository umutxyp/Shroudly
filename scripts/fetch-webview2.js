#!/usr/bin/env node
'use strict';

/* Microsoft's Edge WebView2 installer (the "Evergreen Bootstrapper", about
 * 2 MB), which the Tauri build's Windows installer carries and runs where
 * the runtime is missing (scripts/installer.nsh, customInstall). Fetched
 * from Microsoft's own link and kept only if Windows says it is signed by
 * Microsoft, with a valid signature (on Windows, where the installer is
 * built; elsewhere it stops).
 *
 *   node scripts/fetch-webview2.js   → tauri/webview2/MicrosoftEdgeWebview2Setup.exe */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const URL_ = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
const OUT = path.join(__dirname, '..', 'tauri', 'webview2', 'MicrosoftEdgeWebview2Setup.exe');

function get(url, hops = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'user-agent': 'shroudly-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 10) { res.resume(); resolve(get(new URL(res.headers.location, url).href, hops + 1)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`${url}: HTTP ${res.statusCode}`)); return; }
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve(Buffer.concat(parts)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function signer(file) {
  const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim();
}

(async () => {
  if (process.platform !== 'win32') throw new Error('the signature is checked by Windows: run this on Windows');
  const data = await get(URL_);
  if (data.length < 500000 || data.length > 20000000 || data.readUInt16LE(0) !== 0x5a4d) throw new Error(`not an installer (${data.length} bytes)`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.part`;
  fs.writeFileSync(tmp, data);
  const [status, subject] = signer(tmp).split('|');
  if (status !== 'Valid' || !/\bO=Microsoft Corporation\b/.test(subject || '')) { fs.rmSync(tmp, { force: true }); throw new Error(`signature ${status}, signer ${subject}`); }
  fs.renameSync(tmp, OUT);
  console.log(`${path.relative(process.cwd(), OUT)}: ${data.length} bytes, signed by ${subject.match(/CN=([^,]+)/)?.[1] || subject}`);
})().catch((e) => { console.error(`fetch-webview2: ${e.message}`); process.exit(1); });
