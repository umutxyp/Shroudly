#!/bin/sh
# The old Linux build (electron-builder-legacy.js, Electron 22) on the systems
# it is for: CentOS 7, Debian 9, Ubuntu 16.04 and 18.04, whose glibc (2.17 to
# 2.27) the usual build does not start on. Their package archives have moved
# since they reached their end, so the package manager is pointed there first;
# then the package is installed and checked as on today's systems
# (ci-linux-package-test.sh), the app itself is started on a virtual display,
# and the AppImage is started too.
# Run as root inside a clean container of that system (see release.yml).
#   sh scripts/ci-old-linux-test.sh 'dist/*-OldLinux-x86_64.rpm'
set -eu
HERE=$(dirname "$0")
PKG=$(ls $1 | head -n 1)
fail() { echo "FAIL: $*"; exit 1; }
. /etc/os-release
echo "== the old Linux build on $PRETTY_NAME (glibc $(ldd --version | head -n 1 | awk '{print $NF}'))"

case "$ID:$VERSION_ID" in
  centos:7)
    sed -i -e 's/^mirrorlist=/#mirrorlist=/' -e 's|^#\?baseurl=http://mirror.centos.org|baseurl=http://vault.centos.org|' /etc/yum.repos.d/CentOS-*.repo
    yum -q -y install xorg-x11-server-Xvfb xorg-x11-xauth which procps-ng >/dev/null
    ;;
  debian:9)
    # Its own libgbm1 is too old for Electron 22 (the package asks for
    # libgbm1 >= 17): from stretch-backports, as README tells users.
    printf 'deb http://archive.debian.org/debian stretch main\ndeb http://archive.debian.org/debian-security stretch/updates main\ndeb http://archive.debian.org/debian stretch-backports main\n' > /etc/apt/sources.list
    printf 'Acquire::Check-Valid-Until "false";\n' > /etc/apt/apt.conf.d/99archive
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq -t stretch-backports libgbm1 >/dev/null
    ;;
esac
if command -v apt-get >/dev/null; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends xvfb xauth procps >/dev/null
fi

# Install it and check it as the package test does on today's systems:
# every library found, the engine and the Advanced mode engine start, the
# polkit action, the desktop entry, --help-others with no display.
case "$PKG" in
  *.rpm) yum -y localinstall "$PKG" ;;
  *.deb) DEBIAN_FRONTEND=noninteractive apt-get install -y "./$PKG" ;;
  *) fail "unknown package type: $PKG" ;;
esac
# --help-others on a virtual display, as the server set-up runs this build
# (install-helper.sh): its headless mode does not work.
SHROUDLY_PKG_INSTALLED=1 SHROUDLY_HELPER_XVFB=1 sh "$HERE/ci-linux-package-test.sh" "$PKG"

# The app with a window, on a virtual display: --restore-proxy loads every
# module of the app, finds no system proxy left to put back and exits 0
# (main.js). --no-sandbox: Chromium's sandbox refuses root.
start() {  # what, command...
  what=$1; shift
  out=$(timeout 120 xvfb-run -a "$@" --no-sandbox --restore-proxy 2>&1) && code=0 || code=$?
  [ -n "$out" ] && echo "$out" | tail -n 20
  [ "$code" = 0 ] || fail "$what did not start (exit $code)"
  echo "ok  $what started and exited cleanly"
}
start "the installed app" /opt/Shroudly/shroudly

# The AppImage: no FUSE in a container, so its runtime unpacks it and runs it.
APPIMAGE=$(ls "$(dirname "$PKG")"/*-OldLinux-x86_64.AppImage | head -n 1)
cp "$APPIMAGE" /tmp/Shroudly.AppImage
chmod +x /tmp/Shroudly.AppImage
(cd /tmp && start "the AppImage" ./Shroudly.AppImage --appimage-extract-and-run)
echo "== the old Linux build works on $PRETTY_NAME"
