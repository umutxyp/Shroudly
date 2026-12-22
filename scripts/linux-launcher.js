'use strict';

/*
 * The program the Linux builds start by (shroudly in the AppImage, in
 * /opt/Shroudly and /usr/bin): a short sh script in front of the real one.
 *
 * A program a system library is missing for never reaches its first line:
 * the dynamic loader prints "error while loading shared libraries" on a
 * terminal nobody sees and the start ends. The Tauri build uses the
 * system's WebKitGTK 4.1 and GTK, the Electron builds GTK, NSS, ALSA and
 * the rest (the packages' depends lists below), and an AppImage is started
 * where nothing installed them: CachyOS, Arch and KDE systems often lack
 * WebKitGTK, minimal installs lack more. Nor can a too old system (glibc,
 * libstdc++) run a build made for a newer one.
 *
 * So the script asks the loader first (ldd: nothing is run) and, when all
 * is there, hands over at once (exec: the same process, arguments and
 * environment). When something is missing it says what, in the user's
 * language (locales/*.json, linuxLibs*), and offers to install it with the
 * system's own package manager (apt-get, dnf, zypper, pacman; the password
 * asked by pkexec, or sudo on a terminal), then starts Shroudly. When the
 * system is too old, it names the download that runs there and opens the
 * releases page. Whatever it finds is general: by the loader's words, for
 * any library, processor and distribution, not for a list of known cases.
 *
 *   render({ real, deps: { deb, rpm, pacman }, older })
 *     real   the real program, relative to the script's folder
 *            (Tauri: lib/shroudly, the same name, so the window class and
 *            the process name stay "shroudly"; Electron: shroudly-bin,
 *            beside the files Electron looks for next to itself)
 *     deps   the packages' depends lists (electron-builder's form: "a | b",
 *            "name (>= 1)", rpm's "libx.so.1()(64bit)" capabilities)
 *     older  the name of the download for older systems, or '' if none
 *   write(dir, opts)  render into dir/shroudly, executable
 *
 * Used by scripts/tauri-stage.js (the Tauri build) and scripts/after-pack.js
 * (the Electron builds); tests/net/linux-launcher.test.js runs it.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KEYS = ['linuxLibsMissing', 'linuxLibsAsk', 'linuxLibsInstalling', 'linuxLibsRun', 'linuxTooOld'];
// As electron/main-i18n.js: legacy codes systems still give.
const ALIASES = { in: 'id', iw: 'he', kmr: 'ku', zsm: 'ms', prs: 'fa' };
const RELEASES = 'https://github.com/umutxyp/Shroudly/releases/latest';

// Single quotes for sh: nothing inside is expanded.
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function texts() {
  const dir = path.join(ROOT, 'locales');
  const out = {};
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const all = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    out[f.slice(0, -5)] = Object.fromEntries(KEYS.map((k) => [k, all[k]]));
  }
  for (const k of KEYS) if (typeof out.en[k] !== 'string') throw new Error(`locales/en.json has no ${k}`);
  return out;
}

// "a | b (>= 2)" -> "a|b": alternatives kept (the script takes the first
// apt knows), versions dropped (the package manager installs its current).
const plain = (list) => (list || []).map((d) => d.split('|').map((a) => a.trim().replace(/\s+\([^)]*\)$/, '')).filter(Boolean).join('|')).filter(Boolean).join(' ');

function render({ real, deps = {}, older = '' }) {
  if (!/^[\w./-]+$/.test(real) || real.startsWith('/')) throw new Error(`launcher: odd program path ${real}`);
  const t = texts();
  const langs = Object.keys(t).filter((l) => l !== 'en');
  const said = (l) => KEYS.map((k) => `${k}=${q(t[l][k] || t.en[k])}`).join('; ');
  return `#!/bin/sh
# Shroudly's start on Linux. Written by scripts/linux-launcher.js: change that.
# Starts ${real} when the system has what it needs; otherwise says what is
# missing and offers to install it.

self=$(readlink -f "$0" 2>/dev/null) || self=$0
here=\${self%/*}
real="$here/${real}"
export SHROUDLY_LAUNCHER="$self"

# The loader's view of the program, without running it. No ldd (a system
# without glibc's tools): start as before.
command -v ldd >/dev/null 2>&1 || exec "$real" "$@"
look() { LC_ALL=C ldd "$real" 2>&1; }
missing() { printf '%s\\n' "$1" | sed -n 's/^[[:space:]]*\\([^[:space:]]*\\) => not found.*/\\1/p' | sort -u | tr '\\n' ' ' | sed 's/ *$//'; }
old() { printf '%s\\n' "$1" | grep -Eq "version .[A-Za-z_]+[0-9.]+' not found"; }
seen=$(look)
libs=$(missing "$seen")
[ -z "$libs" ] && ! old "$seen" && exec "$real" "$@"

# ── the user's language ──────────────────────────────────────────────────
l=\${LANGUAGE:-\${LC_ALL:-\${LC_MESSAGES:-$LANG}}}
l=\${l%%:*}; l=\${l%%[_.@-]*}
case $l in ${Object.entries(ALIASES).map(([a, b]) => `${a}) l=${b};;`).join(' ')} esac
${said('en')}
case $l in
${langs.map((l) => `  ${l}) ${said(l)};;`).join('\n')}
esac

# ── saying and asking ────────────────────────────────────────────────────
has() { command -v "$1" >/dev/null 2>&1; }
gui() { [ -n "$DISPLAY$WAYLAND_DISPLAY" ]; }
# KDE's own dialogs first on KDE, GTK's elsewhere: either may be the very
# library that is missing, so the next one is tried when one cannot start.
tools() { case "$XDG_CURRENT_DESKTOP" in *KDE*|*LXQt*) echo "kdialog zenity yad";; *) echo "zenity yad kdialog";; esac; }
tell() {
  printf '%s\\n' "$1" >&2
  gui || return 0
  for x in $(tools); do
    has "$x" || continue
    case $x in
      kdialog) kdialog --title Shroudly --error "$1" 2>/dev/null ;;
      *) "$x" --error --title=Shroudly --no-markup --width=480 --text="$1" 2>/dev/null ;;
    esac
    [ $? -le 1 ] && return 0
  done
  if has xmessage; then xmessage -center "$1" 2>/dev/null && return 0; fi
  has notify-send && notify-send -a Shroudly Shroudly "$1" 2>/dev/null
  return 0
}
# 0 yes, 1 no, 2 nobody to ask.
ask() {
  if gui; then
    for x in $(tools); do
      has "$x" || continue
      case $x in
        kdialog) kdialog --title Shroudly --yesno "$1" 2>/dev/null ;;
        *) "$x" --question --title=Shroudly --no-markup --width=480 --text="$1" 2>/dev/null ;;
      esac
      r=$?; [ $r -le 1 ] && return $r
    done
  fi
  if [ -t 0 ] && [ -t 2 ]; then
    printf '%s [y/N] ' "$1" >&2
    read -r a || return 1
    case $a in [yYjJsSeEoOдДнН]*) return 0;; esac
    return 1
  fi
  return 2
}

# ── too old a system: the download that runs there ───────────────────────
# (a newer glibc or libstdc++ than it has: installing cannot help)
if old "$seen"; then
  why=$(printf '%s\\n' "$seen" | grep "not found")
  printf '%s\\n' "$why" >&2
  ${older ? `if ask "$(printf '%s' "$linuxTooOld" | sed 's|{name}|${older}|g')"; then
    if has xdg-open; then xdg-open ${q(RELEASES)}; elif has gio; then gio open ${q(RELEASES)}; elif has kde-open; then kde-open ${q(RELEASES)}; fi >/dev/null 2>&1
  fi` : 'tell "$why"'}
  exit 127
fi

# ── missing libraries: install them, then start ──────────────────────────
APT=${q(plain(deps.deb))}
RPM=${q(plain(deps.rpm))}
PACMAN=${q(plain(deps.pacman))}
cmd=''
if has apt-get && [ -n "$APT" ]; then
  pk=''
  for w in $APT; do
    pick=\${w%%|*}
    IFS='|'; for a in $w; do if apt-cache show "$a" >/dev/null 2>&1; then pick=$a; break; fi; done; unset IFS
    pk="$pk $pick"
  done
  cmd="apt-get install -y$pk"
  run="export DEBIAN_FRONTEND=noninteractive; $cmd || { apt-get update && $cmd; }"
elif has dnf && [ -n "$RPM" ]; then
  cmd="dnf install -y $(for w in $RPM; do printf "'%s' " "\${w%%|*}"; done)"; run=$cmd
elif has zypper && [ -n "$RPM" ]; then
  cmd="zypper --non-interactive install $(for w in $RPM; do printf "'%s' " "\${w%%|*}"; done)"; run=$cmd
elif has pacman && [ -n "$PACMAN" ]; then
  cmd="pacman -S --needed --noconfirm $(for w in $PACMAN; do printf '%s ' "\${w%%|*}"; done)"; run=$cmd
fi
cmd=\${cmd% }

said="$linuxLibsMissing
$libs"
if [ -z "$cmd" ]; then tell "$said"; exit 127; fi

asroot() {
  if [ "$(id -u)" = 0 ]; then /bin/sh -c "$1"
  elif gui && has pkexec; then pkexec /bin/sh -c "$1"
  elif [ -t 0 ] && has sudo; then sudo /bin/sh -c "$1"
  else return 125; fi
}
ask "$said

$linuxLibsAsk"
case $? in
  0)
    printf '%s\\n' "$linuxLibsInstalling" >&2
    # (zenity's moving bar while it runs; the result is the loader's)
    if gui && has zenity; then
      asroot "$run" >&2 | zenity --progress --pulsate --no-cancel --auto-close --title=Shroudly --text="$linuxLibsInstalling" 2>/dev/null
    else
      asroot "$run" >&2
    fi
    seen=$(look); libs=$(missing "$seen")
    [ -z "$libs" ] && ! old "$seen" && exec "$real" "$@"
    tell "$linuxLibsMissing
$libs

$linuxLibsRun
sudo $cmd"
    ;;
  1) ;;
  *) tell "$said

$linuxLibsRun
sudo $cmd" ;;
esac
exit 127
`;
}

function write(dir, opts) {
  const f = path.join(dir, 'shroudly');
  fs.writeFileSync(f, render(opts), { mode: 0o755 });
  fs.chmodSync(f, 0o755);
  return f;
}

module.exports = { render, write, KEYS };
