#!/bin/sh
# Starts a built AppImage the way someone on a fresh Ubuntu 24.04 does: with
# FUSE 3 and no libfuse2 (Ubuntu 22.04 and later, Debian 12 and later carry
# only FUSE 3), and without extracting it first. An AppImage on the old FUSE 2
# runtime stops right there ("AppImages require FUSE to run") and a
# double-click does nothing visible; one on the static runtime
# (build.toolsets.appimage in package.json) mounts itself with the system's
# fusermount3. Extracting needs no FUSE, so it would hide exactly this.
# Run as root inside a clean ubuntu:24.04 container given /dev/fuse (see
# release.yml).
#   sh scripts/ci-appimage-start-test.sh 'dist/*-Linux-x86_64.AppImage'
set -eu
F=$(ls $1 | head -n 1)
fail() { echo "FAIL: $*"; exit 1; }
echo "== starting $F on $(. /etc/os-release && echo "$PRETTY_NAME")"

# FUSE 3 and the libraries a stock desktop has: for Electron (the
# Linux-Compat build), or for the Tauri build its web view (WebKitGTK 4.1)
# and the tray library, which Ubuntu's desktop installs carry; the AppImage
# brings neither (electron-builder-tauri.js, the updater's tauriLinuxFits).
apt-get update -qq
case "$F" in
  *-Linux-Compat-*) LIBS="libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libxss1 libxtst6 libnotify4 libsecret-1-0" ;;
  *)                LIBS="libgtk-3-0t64 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 dbus-x11" ;;
esac
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends fuse3 >/dev/null
if ldconfig -p | grep 'libfuse\.so\.2'; then fail "libfuse2 is installed: not the system this is about"; fi
echo "ok  FUSE 3 only, no libfuse2 ($(fusermount3 --version 2>&1 | head -n 1))"

cp "$F" /tmp/Shroudly.AppImage
chmod +x /tmp/Shroudly.AppImage
echo "    runtime: $(/tmp/Shroudly.AppImage --appimage-version 2>&1 | head -n 1)"

# First without those libraries, as on a system that lacks them (CachyOS
# without WebKitGTK): the launcher in front of the program
# (scripts/linux-launcher.js) says which are missing and the command that
# installs them, and starts nothing, instead of the loader's words alone.
out=$(cd /tmp && ./Shroudly.AppImage --restore-proxy </dev/null 2>&1) && code=0 || code=$?
echo "$out" | tail -n 8
[ "$code" = 127 ] || fail "without its libraries the AppImage did not stop as it should (exit $code)"
echo "$out" | grep -q 'missing system libraries' || fail "without its libraries the AppImage did not say so"
echo "$out" | grep -q 'sudo apt-get install -y ' || fail "without its libraries the AppImage did not give the command that installs them"
echo "ok  without its libraries: says which and how to install them"

DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends xvfb xauth $LIBS >/dev/null

# --restore-proxy: Shroudly starts, finds no system proxy left to put back,
# and exits 0 (main.js). --no-sandbox: Chromium's sandbox refuses root (the
# Tauri build passes it by and its Node.js ignores it).
out=$(cd /tmp && timeout 120 xvfb-run -a ./Shroudly.AppImage --no-sandbox --restore-proxy 2>&1) && code=0 || code=$?
[ -n "$out" ] && echo "$out" | tail -n 20
echo "$out" | grep -q 'libfuse\|FUSE to run\|FUSE setup\|fusermount' && fail "the AppImage could not mount itself with FUSE 3"
[ "$code" = 0 ] || fail "the AppImage did not start (exit $code)"
echo "ok  started from the AppImage itself and exited cleanly"
echo "== $F starts on FUSE 3 alone"
