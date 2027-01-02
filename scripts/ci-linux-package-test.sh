#!/bin/sh
# Installs a built Linux package on its own distribution and checks that it
# really works there: the package manager resolves every dependency, the app
# finds every library it links against, and the installed engine starts.
# Run inside a clean container of that distribution (see release.yml).
#   sh scripts/ci-linux-package-test.sh dist/Shroudly-*-Linux-x64.pacman
set -eu
PKG=$(ls $1 | head -n 1)
echo "== installing $PKG on $(. /etc/os-release && echo "$PRETTY_NAME")"
# Tumbleweed's mirrors are now and then caught mid-sync ("Failed to retrieve
# new repository metadata", a repodata file "not found on medium"; 2.6.59's
# release): a few tries, then one mirror named outright.
zypper_refresh() {
  for n in 1 2 3; do
    zypper --non-interactive refresh >/dev/null && return 0
    sleep 20
  done
  echo "zypper: the default mirrors failed; trying ftp.fau.de"
  # In the files themselves (the repositories', and the service's they are
  # written from): this image has no awk to read zypper's table with.
  find /etc/zypp /usr/share/zypp -type f \( -name '*.repo' -o -name '*.xml' \) -exec sed -i \
    -e 's#https*://download\.opensuse\.org#https://ftp.fau.de/opensuse#g' -e 's#https*://cdn\.opensuse\.org#https://ftp.fau.de/opensuse#g' {} + 2>/dev/null || true
  zypper --non-interactive clean --all >/dev/null 2>&1 || true
  zypper --non-interactive refresh >/dev/null
}

# Installed already by the caller (ci-old-linux-test.sh, on systems whose
# archives have moved): only checked here.
if [ -n "${SHROUDLY_PKG_INSTALLED:-}" ]; then :; else
# Debian 11's security updates moved to archive.debian.org once its LTS
# ended (2026-08): deb.debian.org still has the index, not the files.
if grep -q '^VERSION_CODENAME=bullseye' /etc/os-release 2>/dev/null; then
  for f in /etc/apt/sources.list /etc/apt/sources.list.d/*; do
    [ -f "$f" ] && sed -i 's|http://deb.debian.org/debian-security|http://archive.debian.org/debian-security|; s|http://security.debian.org/debian-security|http://archive.debian.org/debian-security|' "$f"
  done
fi
case "$PKG" in
  *.pacman) pacman -Syu --noconfirm >/dev/null && pacman -U --noconfirm "$PKG" ;;
  *.rpm)    if command -v zypper >/dev/null; then zypper_refresh && zypper --non-interactive --no-gpg-checks install "$PKG"; else dnf install -y "$PKG"; fi ;;
  # A mirror in the middle of a sync answers 404 for files its index still
  # names: read the index again and try again, three times.
  *.deb)    n=0; until apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y "./$PKG"; do
              n=$((n + 1)); [ $n -lt 3 ] || exit 1; echo "== apt failed, again in 60 s ($n)"; sleep 60; done ;;
  *) echo "unknown package type: $PKG"; exit 2 ;;
esac
fi

APP=/opt/Shroudly
case "$(uname -m)" in
  aarch64|arm64) CARCH=arm64 ;;
  armv7l|armhf)  CARCH=armv7l ;;
  *)             CARCH=x64 ;;
esac
CORE="$APP/resources/app.asar.unpacked/electron/tools/core/linux-$CARCH"
fail() { echo "FAIL: $*"; exit 1; }

[ -x "$APP/shroudly" ] || fail "app launcher missing at $APP/shroudly"
echo "ok  app installed at $APP"
# The launcher (scripts/linux-launcher.js) in front of the real program:
# lib/shroudly in the Tauri build, shroudly-bin in the Electron builds.
if [ -x "$APP/lib/shroudly" ]; then REAL="$APP/lib/shroudly"; else REAL="$APP/shroudly-bin"; fi
[ -x "$REAL" ] || fail "the real program is missing beside the launcher ($REAL)"
head -n 1 "$APP/shroudly" | grep -q '^#!/bin/sh' && sh -n "$APP/shroudly" || fail "$APP/shroudly is not the launcher"
grep -q "real=\"\$here/${REAL#$APP/}\"" "$APP/shroudly" || fail "the launcher does not start $REAL"
echo "ok  the launcher starts $REAL"

missing=$(ldd "$REAL" | grep 'not found' || true)
[ -z "$missing" ] || fail "libraries the app needs are not installed: $missing"
echo "ok  every library the app links against is present"

# The Tauri build (electron-builder-tauri.js): its window shell beside the
# Node.js that runs the app, and the Snowflake proxy as a program.
if [ -d "$APP/resources/node" ]; then
  NODE="$APP/resources/node/shroudly-node"
  [ -x "$NODE" ] || fail "Node.js missing at $NODE"
  missing=$(ldd "$NODE" | grep 'not found' || true)
  [ -z "$missing" ] || fail "libraries Node.js needs are not installed: $missing"
  v=$("$NODE" -e 'process.stdout.write(process.version)') || fail "Node.js does not start"
  echo "ok  the Tauri build: Node.js $v starts"
  SF="$APP/resources/app.asar.unpacked/electron/tools/snowflake/linux-$CARCH/shroudly-snowflake"
  [ -x "$SF" ] || fail "Snowflake proxy missing at $SF"
  [ -e "$APP/resources/app.asar" ] && fail "an Electron app archive in the Tauri build"
  [ -e "$APP/libffmpeg.so" ] && fail "Electron's files in the Tauri build"
  echo "ok  the Snowflake proxy in place, none of Electron's files"
fi

[ -x "$CORE/shroudly-core" ] || fail "engine missing at $CORE"
missing=$(ldd "$CORE/shroudly-core" | grep 'not found' || true)
[ -z "$missing" ] || fail "engine libraries missing: $missing"
out=$( (sleep 2; echo STOP) | "$CORE/shroudly-core" --listen 127.0.0.1 --port 18765 --strategy 'split(sni)' 2>&1 | head -n 1 )
echo "$out" | grep -q '"ready"' || fail "engine did not start: $out"
echo "ok  installed engine starts ($out)"

if [ -x "$CORE/shroudly-core-adv" ]; then
  # Nothing to install first: the queue is spoken over netlink (core/src/nfq.c),
  # so a fresh system has every library the Advanced engine needs.
  missing=$(ldd "$CORE/shroudly-core-adv" | grep 'not found' || true)
  [ -z "$missing" ] || fail "Advanced mode engine misses libraries on a fresh system: $missing"
  ldd "$CORE/shroudly-core-adv" | grep -qE 'libnetfilter|libmnl|libnfnetlink' && fail "Advanced mode engine still links a netfilter library"
  echo "ok  Advanced mode engine needs nothing installed (glibc only)"
fi

# Advanced mode's password window names Shroudly and says why (VML-4).
POLICY=/usr/share/polkit-1/actions/me.codeshare.shroudly.policy
[ -f "$POLICY" ] || fail "no polkit action at $POLICY"
grep -q "<annotate key=\"org.freedesktop.policykit.exec.path\">$CORE/shroudly-core-adv</annotate>" "$POLICY" \
  || fail "the polkit action does not name the installed Advanced mode engine ($CORE/shroudly-core-adv)"
echo "ok  polkit action installed for the Advanced mode engine"

# Advanced mode's permission given once (core/src/advpolkit.h): the engine
# started with the password (pkexec, as root, PKEXEC_UID set) keeps it: root's
# copy of itself, a polkit rule for that user (a .pkla where polkit is 0.105:
# Ubuntu 22.04), and its log. That copy, run by pkexec, takes nothing but
# --polkit-task. Here as root with pkexec's variable, on each distribution's
# own polkit layout; the rule itself is tried by real pkexec in
# tests/lab/advanced-polkit-lab.sh.
KEPT=/var/lib/shroudly-advanced
if [ -x "$CORE/shroudly-core-adv" ] && command -v useradd >/dev/null 2>&1; then
  id shrkept >/dev/null 2>&1 || useradd -m shrkept
  KUID=$(id -u shrkept)
  PKEXEC_UID=$KUID "$CORE/shroudly-core-adv" --polkit-install shrkept --help >/dev/null 2>&1 || true
  [ -f "$KEPT/shroudly-core-adv" ] && [ "$(sha256sum < "$CORE/shroudly-core-adv")" = "$(sha256sum < "$KEPT/shroudly-core-adv")" ] || fail "the kept permission: no copy of the engine in $KEPT"
  [ "$(stat -c '%u %a' "$KEPT/shroudly-core-adv")" = "0 755" ] || fail "the kept copy is not root's alone: $(stat -c '%u %a' "$KEPT/shroudly-core-adv")"
  LOG=$(cat "$KEPT/install-$KUID.log" 2>/dev/null || true)
  if [ -d /etc/polkit-1 ]; then
    echo "$LOG" | grep -q '"ok":1' || { ls -ld /etc/polkit-1 /etc/polkit-1/* 2>&1; fail "the kept permission was not written: $LOG"; }
    if [ -d /etc/polkit-1/localauthority ]; then
      grep -q '^Identity=unix-user:shrkept$' "/etc/polkit-1/localauthority/50-local.d/shroudly-advanced-$KUID.pkla" || fail "polkit 0.105: no .pkla for the user"
      grep -q "exec.path\">$KEPT/shroudly-core-adv<" /usr/share/polkit-1/actions/me.codeshare.shroudly.advanced-kept.policy || fail "polkit 0.105: no action for the copy"
    fi
    if [ -f "/etc/polkit-1/rules.d/49-shroudly-advanced-$KUID.rules" ]; then
      grep -q 'subject.user == "shrkept" && subject.local && subject.active' "/etc/polkit-1/rules.d/49-shroudly-advanced-$KUID.rules" || fail "the rule does not name the user"
    fi
    echo "ok  Advanced mode's permission kept for a user ($LOG)"
  else
    echo "$LOG" | grep -q '"why":"rule"' || fail "no polkit here, yet the permission was said to be kept: $LOG"
    echo "ok  no polkit installed: the permission is not kept, and the log says why"
  fi
  rc=0; PKEXEC_UID=$KUID "$KEPT/shroudly-core-adv" --advanced --status-file /etc/shroudly-x >/dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] && [ ! -e /etc/shroudly-x ] || fail "the kept copy run by pkexec took other arguments (exit $rc)"
  rc=0; PKEXEC_UID=$KUID "$KEPT/shroudly-core-adv" --polkit-task >/dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || fail "the kept copy started with no request (exit $rc)"
  echo "ok  the kept copy takes nothing but the request"
fi

ls /usr/share/applications | grep -qi shroudly || fail "no desktop entry"
echo "ok  desktop entry installed"
[ -f /usr/share/icons/hicolor/256x256/apps/shroudly.png ] || ls /usr/share/icons/hicolor/*/apps/ | grep -qi shroudly || fail "no icon"
echo "ok  icon installed"
# On a server: "--help-others" with no display at all (helper-server.js,
# scripts/ci-helper-test.sh); root in this container, so without Chromium's
# sandbox, which the service keeps (scripts/server/install-helper.sh).
sh "$(dirname "$0")/ci-helper-test.sh" "$APP/shroudly" --no-sandbox

# Removed: nothing of the kept permission stays (scripts/linux/after-remove.tpl).
if [ -z "${SHROUDLY_PKG_INSTALLED:-}" ] && [ -d "$KEPT" ]; then
  # As "Consoles and TVs" leaves it while on (electron/home-setup.js).
  HOMECONF=/etc/sysctl.d/90-shroudly-home-devices.conf
  mkdir -p /etc/sysctl.d && printf '# was 1024\nnet.ipv4.ip_unprivileged_port_start = 53\n' > "$HOMECONF"
  case "$PKG" in
    *.deb)    DEBIAN_FRONTEND=noninteractive apt-get remove -y "$(dpkg -S "$APP/shroudly" | cut -d: -f1)" >/dev/null ;;
    *.rpm)    if command -v zypper >/dev/null; then zypper --non-interactive rm "$(rpm -qf "$APP/shroudly")" >/dev/null; else dnf remove -y "$(rpm -qf "$APP/shroudly")" >/dev/null; fi ;;
    *.pacman) pacman -R --noconfirm "$(pacman -Qqo "$APP/shroudly")" >/dev/null ;;
  esac
  [ ! -e "$APP/shroudly" ] || fail "the package was not removed"
  [ ! -e "$KEPT" ] || fail "removed, yet $KEPT stays"
  ls /etc/polkit-1/rules.d/49-shroudly-advanced-* /etc/polkit-1/localauthority/50-local.d/shroudly-advanced-* 2>/dev/null && fail "removed, yet a polkit rule of Shroudly's stays"
  [ ! -e "$HOMECONF" ] || fail "removed, yet $HOMECONF stays"
  echo "ok  removed: the kept permission went with it"
fi

echo "== $PKG passed"
