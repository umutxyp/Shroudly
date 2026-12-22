'use strict';

/* The Linux launcher (scripts/linux-launcher.js), run as it is shipped, with
 * a stand-in ldd, package managers and dialog: it starts the real program
 * when nothing is missing, says what is missing in the user's language,
 * installs it with whichever package manager the system has and then
 * starts, leaves a "no" alone, and names the older download when the
 * system is too old for this one. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { ROOT, suite } = require('./helpers');

const t = suite('linux-launcher');
if (process.platform === 'win32') { console.log('  skip  (sh)'); process.exit(0); }

const L = require(path.join(ROOT, 'scripts', 'linux-launcher.js'));
const cfg = require(path.join(ROOT, 'electron-builder-tauri.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shroudly-launcher-'));
const app = path.join(tmp, 'app');
const bin = path.join(tmp, 'bin');
const state = path.join(tmp, 'state');
for (const d of [app, path.join(app, 'lib'), bin, state]) fs.mkdirSync(d, { recursive: true });

const deps = { deb: cfg.deb.depends, rpm: cfg.rpm.depends, pacman: cfg.pacman.depends };
L.write(app, { real: 'lib/shroudly', deps, older: 'Linux-Compat' });
const launcher = path.join(app, 'shroudly');
t.ok((fs.statSync(launcher).mode & 0o111) !== 0, 'written executable');
t.ok(spawnSync('sh', ['-n', launcher]).status === 0, 'sh reads it (sh -n)');

const script = (f, body) => { fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); };
script(path.join(app, 'lib', 'shroudly'), 'echo "REAL $* launcher=$SHROUDLY_LAUNCHER"');
// Only these tools, so the machine's own package managers and dialogs stay out.
for (const tool of ['sed', 'sort', 'tr', 'grep', 'readlink', 'cat', 'rm', 'touch']) {
  const p = execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim();
  fs.symlinkSync(p, path.join(bin, tool));
}
const OK = '\tlinux-vdso.so.1 (0x00007ffd)\n\tlibgtk-3.so.0 => /usr/lib/libgtk-3.so.0 (0x1)\n';
const MISSING = `${OK}\tlibwebkit2gtk-4.1.so.0 => not found\n\tlibjavascriptcoregtk-4.1.so.0 => not found\n`;
const OLD = `${OK}/x/lib/shroudly: /lib64/libc.so.6: version \`GLIBC_2.35' not found (required by /x/lib/shroudly)\n`;
script(path.join(bin, 'ldd'), `if [ -e "${state}/installed" ]; then printf '%s' "$OK_OUT"; else printf '%s' "$LDD_OUT"; fi`);
const log = path.join(state, 'calls');
const recorder = (name, extra = '') => script(path.join(bin, name), `echo "${name} $*" >> "${log}"; ${extra}`);
script(path.join(bin, 'id'), 'echo 0');   // root: no pkexec or sudo needed

function run({ ldd, env = {}, tools = [] }) {
  for (const n of ['apt-get', 'apt-cache', 'dnf', 'zypper', 'pacman', 'zenity', 'xdg-open']) fs.rmSync(path.join(bin, n), { force: true });
  fs.rmSync(path.join(state, 'installed'), { force: true });
  fs.writeFileSync(log, '');
  for (const [n, body] of tools) script(path.join(bin, n), `echo "${n} $*" >> "${log}"; ${body || ''}`);
  const r = spawnSync(launcher, ['--x', 'a b'], {
    env: { PATH: bin, HOME: tmp, LDD_OUT: ldd, OK_OUT: OK, ...env },
    input: '', encoding: 'utf8', timeout: 20000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, calls: fs.readFileSync(log, 'utf8') };
}
const install = `touch "${state}/installed"`;

// 1. Nothing missing: the real program, same arguments, told the launcher.
let r = run({ ldd: OK });
t.ok(r.code === 0 && r.out.trim() === `REAL --x a b launcher=${fs.realpathSync(launcher)}`, 'nothing missing: the real program starts with the same arguments and SHROUDLY_LAUNCHER');

// 2. Missing, nobody to ask (no window, no terminal): says what and how.
r = run({ ldd: MISSING, tools: [['apt-get'], ['apt-cache', 'exit 0']] });
t.ok(r.code === 127 && !/REAL/.test(r.out), 'missing: does not start the program (exit 127)');
t.ok(r.err.includes('missing system libraries') && r.err.includes('libjavascriptcoregtk-4.1.so.0 libwebkit2gtk-4.1.so.0'), 'names each missing library (English by default)');
t.ok(r.err.includes('sudo apt-get install -y libwebkit2gtk-4.1-0 libgtk-3-0 libxss1 libayatana-appindicator3-1 xdg-utils'), 'and the apt-get command that installs them (first alternative apt knows)');
t.ok(!/apt-get install/.test(r.calls), 'installs nothing without a yes');

// 3. The user's language.
r = run({ ldd: MISSING, env: { LANG: 'tr_TR.UTF-8' }, tools: [['apt-get'], ['apt-cache', 'exit 0']] });
t.ok(r.err.includes('Shroudly başlayamıyor'), 'Turkish system: Turkish text');
r = run({ ldd: MISSING, env: { LANG: 'C', LANGUAGE: 'iw_IL' }, tools: [['apt-get'], ['apt-cache', 'exit 0']] });
t.ok(r.err.includes('Shroudly לא יכול לפעול'), 'LANGUAGE first, legacy codes mapped (iw → he)');

// 4. A window to ask in: yes → installs, then starts.
const gui = { DISPLAY: ':9' };
const zenityYes = ['zenity', 'case "$1" in --progress) cat >/dev/null;; esac; exit 0'];
r = run({ ldd: MISSING, env: gui, tools: [zenityYes, ['apt-get', install], ['apt-cache', 'exit 1']] });
t.ok(/apt-get install -y libwebkit2gtk-4\.1-0 libgtk-3-0 libxss1 libayatana-appindicator3-1 xdg-utils/.test(r.calls), 'yes: apt-get installs the packages');
t.ok(r.code === 0 && /^REAL --x a b/.test(r.out), '…and Shroudly starts once the loader finds them');

r = run({ ldd: MISSING, env: gui, tools: [zenityYes, ['dnf', install]] });
t.ok(r.calls.includes("dnf install -y libwebkit2gtk-4.1.so.0()(64bit) libgtk-3.so.0()(64bit) libXss.so.1()(64bit) xdg-utils") && /^REAL/.test(r.out), 'Fedora: dnf by capability, then starts');
r = run({ ldd: MISSING, env: gui, tools: [zenityYes, ['zypper', install]] });
t.ok(r.calls.includes('zypper --non-interactive install libwebkit2gtk-4.1.so.0()(64bit)') && /^REAL/.test(r.out), 'openSUSE: zypper by capability, then starts');
r = run({ ldd: MISSING, env: gui, tools: [zenityYes, ['pacman', install]] });
t.ok(r.calls.includes('pacman -S --needed --noconfirm webkit2gtk-4.1 gtk3 libxss libayatana-appindicator xdg-utils') && /^REAL/.test(r.out), 'Arch/CachyOS: pacman, then starts');

// 5. Install failed: the command to run by hand, nothing started.
r = run({ ldd: MISSING, env: gui, tools: [zenityYes, ['pacman', 'exit 1']] });
t.ok(r.code === 127 && !/REAL/.test(r.out) && r.err.includes('sudo pacman -S --needed --noconfirm webkit2gtk-4.1'), 'install failed: says the command, does not start');

// 6. No: nothing installed, nothing started.
r = run({ ldd: MISSING, env: gui, tools: [['zenity', 'exit 1'], ['pacman', install]] });
t.ok(r.code === 127 && !/REAL/.test(r.out) && !/pacman -S/.test(r.calls), 'no: nothing installed or started');

// 7. A dialog program that cannot start itself (GTK missing too): the next way.
r = run({ ldd: MISSING, env: gui, tools: [['zenity', 'exit 127'], ['pacman', install]] });
t.ok(r.code === 127 && r.err.includes('sudo pacman -S'), 'a dialog that cannot start: told on stderr instead, nothing installed');

// 8. No package manager it knows: the libraries all the same.
r = run({ ldd: MISSING });
t.ok(r.code === 127 && r.err.includes('libwebkit2gtk-4.1.so.0') && !r.err.includes('sudo'), 'no known package manager: names the libraries');

// 9. Too old a system: installing cannot help; the older download is named.
r = run({ ldd: OLD, env: gui, tools: [['zenity', 'exit 0'], ['xdg-open'], ['apt-get', install]] });
t.ok(r.code === 127 && !/REAL/.test(r.out) && !/apt-get install/.test(r.calls), 'too old: nothing installed or started');
t.ok(/zenity --question .*Linux-Compat/.test(r.calls.replace(/\n/g, ' ')) && r.calls.includes('xdg-open https://github.com/umutxyp/Shroudly/releases/latest'), '…the Linux-Compat download named and the releases page opened on yes');
t.ok(r.err.includes("GLIBC_2.35' not found"), '…and the loader\'s own line on stderr');

// 10. The Electron build's form: shroudly-bin beside it, no older download.
fs.rmSync(launcher);
L.write(app, { real: 'shroudly-bin', deps: { deb: ['libnss3', 'libasound2t64 | libasound2', 'libgbm1 (>= 17)'] }, older: '' });
script(path.join(app, 'shroudly-bin'), 'echo "ELECTRON $*"');
r = run({ ldd: OK });
t.ok(r.code === 0 && r.out.trim() === 'ELECTRON --x a b', 'Electron form: starts shroudly-bin');
r = run({ ldd: MISSING, tools: [['apt-get'], ['apt-cache', '[ "$2" = libasound2 ]']] });
t.ok(r.err.includes('sudo apt-get install -y libnss3 libasound2 libgbm1'), 'apt: the alternative apt knows, versions dropped');
r = run({ ldd: OLD, env: gui, tools: [['zenity', 'exit 0'], ['xdg-open']] });
t.ok(r.code === 127 && !r.calls.includes('xdg-open') && r.calls.includes("GLIBC_2.35"), 'no older download: the loader\'s words shown, no page opened');

// Every language has the texts, {name} kept.
for (const f of fs.readdirSync(path.join(ROOT, 'locales')).filter((n) => n.endsWith('.json'))) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', f), 'utf8'));
  if (!L.KEYS.every((k) => typeof j[k] === 'string' && j[k].length) || !j.linuxTooOld.includes('{name}')) throw new Error(`linux-launcher: ${f} lacks a launcher text or {name}`);
}
t.ok(true, 'every language has the launcher texts');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`linux-launcher: ${t.count} passed`);
