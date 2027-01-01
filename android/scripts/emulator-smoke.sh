#!/usr/bin/env bash
#
# End-to-end check of the debug APK on an emulator: without the VPN consent
# nothing starts (and nothing crashes); with it protection goes on, the engine
# runs inside the app's process (no process of its own), the VPN is not its
# own underlying network, apps' names resolve through the VPN's mapped DNS,
# TCP and UDP go through the engine, its SOCKS5 port refuses a client without
# the session's password, and the app counts the connections. Then what goes
# wrong on phones, one at a time, and the phone must keep its internet:
#   - the engine stops under the service: it is back on the same port, the
#     tunnel goes on, and an address an app was given still works;
#   - Private DNS set to a name (strict, dns.google; Android 9+): names
#     resolve, and still do after the tunnel has been restarted;
#   - the network changes (Wi-Fi off and on, airplane mode on and off);
#   - (Android 10+) an app picked for "Apps always through Tor" goes to
#     Tor's port, other apps do not;
#   - Shroudly is updated while on (installed over itself, as Google Play
#     and a new APK do): protection comes back by itself;
#   - (with root, google_apis images) the app's own network is cut, as a
#     phone maker's per-app network switch does: protection ends by itself,
#     with a notice, and other apps connect directly again.
# Before that, "DNS server": the user's own (DNS over TLS) answers the
# engine's lookups, and one that does not answer leaves the built-in one
# answering. After Stop everything works directly again. Then "Proxy only":
# no VPN and no VPN consent, the engine on 127.0.0.1 for apps set to use it
# (on the next free port while another app holds 10808, and it says so);
# turned off while the phone's proxy still points at it, the user is told
# to set it back. Last, the window: it tells about a phone proxy where
# nothing runs; installed
# from a file it looks for updates on GitHub; installed as Google Play would
# (pm install -i com.android.vending) it does not; it links the privacy policy
# and offers "Share logs".
#
#   android/scripts/emulator-smoke.sh [--abi arm64-v8a|x86_64] [--api 35] [--tag google_apis]
#                                     [--apk path] [--port 5580] [--keep]
#                                     [--release path of an unsigned release APK, opened last]
#
# Needs ANDROID_HOME with platform-tools, emulator, cmdline-tools and the system
# image "system-images;android-<api>;<tag>;<abi>" installed. The ABI defaults
# to the host's (arm64-v8a on Apple silicon, x86_64 elsewhere; CI uses x86_64
# with KVM). The AVD lives in android/smoke-out/avd unless ANDROID_AVD_HOME is
# set; the emulator listens on --port (and the next one; default 5580) and is
# shut down at the end unless --keep is given. The full log is saved to
# android/smoke-out/logcat.txt, the app's own log to android/smoke-out/app-log.txt.

set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
case "$(uname -m)" in arm64|aarch64) ABI=arm64-v8a ;; *) ABI=x86_64 ;; esac
API=35
TAG=google_apis
APK="$here/app/build/outputs/apk/debug/app-debug.apk"
KEEP=0
RELEASE=""
PORT=5580
while [ $# -gt 0 ]; do
  case "$1" in
    --abi) ABI="$2"; shift 2 ;;
    --api) API="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --apk) APK="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --release) RELEASE="$2"; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

: "${ANDROID_HOME:?ANDROID_HOME must point at the Android SDK}"
PKG=me.codeshare.shroudly
SERIAL="emulator-$PORT"
OUT="$here/smoke-out"
AVD="shroudly-smoke-$API-$ABI"
mkdir -p "$OUT"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$OUT/avd}"
mkdir -p "$ANDROID_AVD_HOME"
ADB="$ANDROID_HOME/platform-tools/adb"
EMULATOR="$ANDROID_HOME/emulator/emulator"
AVDMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
[ -f "$APK" ] || { echo "no APK at $APK (build it with ./gradlew assembleDebug)" >&2; exit 2; }

adb_() { "$ADB" -s "$SERIAL" "$@"; }
# Never fails: what the command printed is what counts.
sh_() { adb_ shell "$@" 2>&1 | tr -d '\r' || true; }
say() { printf '[smoke] %s\n' "$*"; }
EMU_PID=""

cleanup() {
  adb_ logcat -d > "$OUT/logcat.txt" 2>/dev/null || true
  adb_ shell run-as "$PKG" cat files/log.txt > "$OUT/app-log.txt" 2>/dev/null || true
  # What the test changed on the device, back to Android's defaults.
  adb_ shell "settings delete global private_dns_mode; settings delete global private_dns_specifier" >/dev/null 2>&1 || true
  adb_ shell "settings put global http_proxy :0" >/dev/null 2>&1 || true
  adb_ shell "settings delete secure always_on_vpn_app; settings delete secure always_on_vpn_lockdown" >/dev/null 2>&1 || true
  adb_ shell "svc wifi enable" >/dev/null 2>&1 || true
  if [ "$KEEP" = 0 ]; then
    adb_ emu kill >/dev/null 2>&1 || true
    [ -n "$EMU_PID" ] && { sleep 3; kill "$EMU_PID" 2>/dev/null || true; }
  fi
}
trap cleanup EXIT

fail() {
  say "FAILED: $*"
  # What was on the screen: the window in front and the texts it showed, so a
  # step that looks for something on screen says what it found instead.
  say "in front: $(sh_ dumpsys window | grep -m1 -E 'mCurrentFocus|mFocusedWindow' | sed 's/^ *//')"
  if sh_ uiautomator dump /sdcard/ui-fail.xml | grep -q "dumped to"; then
    say "on screen: $(sh_ cat /sdcard/ui-fail.xml | grep -o 'text="[^"]\+"' | sed 's/^text=//' | head -60 | tr '\n' ' ')"
  else
    say "on screen: uiautomator could not read it ($(sh_ uiautomator dump /sdcard/ui-fail.xml | tail -1))"
  fi
  say "app log:"
  adb_ logcat -d -s Shroudly:V 2>/dev/null | tail -40 || true
  exit 1
}

# wait_for <seconds> <command...>: until the command succeeds.
wait_for() {
  local t="$1"; shift
  local end=$(( $(date +%s) + t ))
  until "$@" >/dev/null 2>&1; do
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 2
  done
}

# Android 8's logcat sometimes fails to clear on the first try.
clear_log() {
  local i
  for i in 1 2 3 4 5; do adb_ logcat -c >/dev/null 2>&1 && return 0; sleep 1; done
  fail "could not clear the log"
}
applog() { adb_ logcat -d -s Shroudly:I 2>/dev/null | tr -d '\r' || true; }
# (grep -q on a pipe can end the writer early, which pipefail counts as a failure.)
has_log() { grep -q -- "$1" <<<"$(applog)"; }

# An HTTP request to example.com over plain TCP, from the shell (which, like
# every app, goes through the VPN while it is up). toybox nc hangs up when its
# input ends, so the input stays open while the answer comes; timeout is the
# device's own, so a stuck nc cannot hang the test.
http_get() {
  sh_ "(printf 'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 example.com 80 | head -1"
}

# The same to another name, port 80 (the engine sees the name: the tunnel
# hands apps stand-in addresses and passes the name on).
http_host() {
  sh_ "(printf 'GET / HTTP/1.1\r\nHost: $1\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 $1 80 | head -${2:-1}"
}
# The engine's own "blocked" answer (core/src/engine.c): a 403 with these two
# lines after it and nothing else. A site's own 403 (example.com gives one to
# some of GitHub's machines) names its server and the date first.
engine_403() {
  [ "$(tr -d '\r' <<<"$1" | head -3)" = "$(printf 'HTTP/1.1 403 Forbidden\nContent-Length: 0\nConnection: close')" ]
}

# A DNS query for example.com straight to 8.8.8.8 over UDP: not the VPN's own
# DNS, so it has to go through the engine's UDP relay. Prints the reply's hex.
udp_dns() {
  sh_ "(printf '\\022\\064\\001\\000\\000\\001\\000\\000\\000\\000\\000\\000\\007example\\003com\\000\\000\\001\\000\\001'; sleep 3) | timeout 10 $NC -u $QUIT 8.8.8.8 53 | od -An -tx1 | head -1"
}

# The address ping resolved a name (default example.com) to; ping may show
# the name it is an alias of instead.
resolved() { sh_ "ping -c1 -W2 ${1:-example.com}" | sed -n 's/^PING [^ ]* (\([0-9.]*\)).*/\1/p' | head -1; }
# A stand-in address from the tunnel (TunnelConfig.MAPPED_RANGES: 198.18.0.0/15
# but for its first /18, the interface's and the DNS's).
stand_in() { case "$1" in 198.18.[0-9].*|198.18.[1-5][0-9].*|198.18.6[0-3].*) false ;; 198.1[89].*) true ;; *) false ;; esac; }

# The same request to an address (an app that kept the address it was given).
http_get_at() {
  sh_ "(printf 'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 $1 80 | head -1"
}

# Each command in a task of its own (NEW_TASK and MULTIPLE_TASK): one sent
# before the last one's activity was gone only brought that to the front, and
# was lost (API 28, 2026-12-24: "the engine was not started again").
ctl() { sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd $1" >/dev/null; }
# Makes one part fail while protection is on (debug builds: ShroudlyVpnService.ACTION_TEST).
fault() { sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd test --es what $1" >/dev/null; }
crashed() { grep -q "$PKG" <<<"$(adb_ logcat -b crash -d 2>/dev/null)"; }
vpn_up() { grep -q "198.18.0.1" <<<"$(sh_ "ip addr")"; }

# ── what is on the screen ─────────────────────────────────────────────────
ui_has() { sh_ "uiautomator dump /sdcard/ui.xml" >/dev/null; grep -q -- "$1" <<<"$(sh_ "cat /sdcard/ui.xml")"; }
# The rows are at the bottom, more than a small screen shows at once: from
# the top, a little further down each time until the text is on screen. The
# About tab grew (Logs, Follow, donations): on API 28's small screen ten
# steps no longer reached "Release notes", so up to thirty.
ui_seek() {
  local i
  for _ in 1 2 3; do sh_ "input swipe 160 150 160 600 200" >/dev/null; done
  for i in $(seq 1 30); do
    ui_has "$1" && return 0
    sh_ "input swipe 160 450 160 250 400" >/dev/null
    sleep 1
  done
  return 1
}
# The middle of the first node in the last dump whose attributes match $1.
ui_center() {
  local bounds
  bounds="$(grep -o "$1"'[^>]*bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' <<<"$(sh_ "cat /sdcard/ui.xml")" | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | head -1)"
  sed 's/\[\([0-9]*\),\([0-9]*\)\]\[\([0-9]*\),\([0-9]*\)\]/\1 \2 \3 \4/' <<<"$bounds" | awk '{ print int(($1+$3)/2), int(($2+$4)/2) }'
}

# ── Screenshots for a layout review ────────────────────────────────────────
# SHROUDLY_SHOTS=1: after the checks, on a small phone, a usual phone and a
# tablet upright and on its side, in English, Turkish, Persian (right to
# left) and German, and with large text. SHROUDLY_SHOTS=only: no checks, one
# size (SHROUDLY_SIZE), Turkish, and Persian once. Both in the phone's light
# and dark look (the app follows it), with solid cards and with glass.
# Pictures only: nothing is checked here (android/smoke-out/shots).
shot() { sleep 2; adb_ exec-out screencap -p > "$SHOTS/$1.png" 2>/dev/null || true; }
surface() { sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd surface --es kind $1" >/dev/null; sleep 2; }
# Up the middle of the page, whatever the size (w, h: the screen's).
scroll_down() { sh_ "input swipe $((w / 2)) $((h * 7 / 10)) $((w / 2)) $((h * 2 / 10)) 400" >/dev/null; }
# One size, look, surface and language: every page.
pages() {
  local size="$1" look="$2" glass="$3" lang="$4" tag t
  sh_ "wm size ${size%%:*}; wm density ${size##*:}" >/dev/null
  w=${size%%x*}; h=${size#*x}; h=${h%%:*}
  sh_ "cmd uimode night $look" >/dev/null 2>&1
  sh_ "cmd locale set-app-locales $PKG --locales $lang" >/dev/null 2>&1
  surface "$glass"
  sh_ "am force-stop $PKG" >/dev/null; ctl start; sleep 6
  sh_ "cmd statusbar collapse" >/dev/null 2>&1
  tag="${size%%:*}-$lang-$([ "$look" = yes ] && echo dark || echo light)-$glass"
  for t in PROTECTION ROUTES STATS SETTINGS LOGS FOLLOW ABOUT; do
    sh_ "am start -W -f 0x34000000 -n $PKG/.MainActivity --es me.codeshare.shroudly.TAB $t" >/dev/null; sleep 1
    shot "$tag-$(tr '[:upper:]' '[:lower:]' <<<"$t")"
    ! crashed || { adb_ logcat -b crash -d | tail -60; fail "the app crashed on its $t page ($tag)"; }
    [ -n "$(sh_ "pidof $PKG")" ] || fail "the app is not running after opening its $t page ($tag)"
    if [ $t = PROTECTION ] || [ $t = SETTINGS ]; then scroll_down; shot "$tag-$(tr '[:upper:]' '[:lower:]' <<<"$t")-scrolled"; fi
  done
  # The screens of their own, which only the app opens (or root).
  [ "$rooted" = 1 ] || return 0
  for t in Connections Report Follow Crash; do
    sh_ "am start -W -n $PKG/.${t}Activity" >/dev/null; sleep 1
    shot "$tag-own-$(tr '[:upper:]' '[:lower:]' <<<"$t")"
    ! crashed || { adb_ logcat -b crash -d | tail -60; fail "the app crashed on its $t screen ($tag)"; }
  done
  return 0
}
take_shots() {
  local size look glass lang
  SHOTS="$(dirname "$0")/../smoke-out/shots"; mkdir -p "$SHOTS"
  adb_ logcat -b crash -c 2>/dev/null || true
  adb_ root >/dev/null 2>&1 || true; sleep 3; adb_ wait-for-device
  rooted=0; [ "$(sh_ "id -u")" != 0 ] || rooted=1
  if [ "$SHROUDLY_SHOTS" = only ]; then
    size="${SHROUDLY_SIZE:-1080x2400:420}"
    for look in yes no; do for glass in glass solid; do pages "$size" $look $glass tr; done; done
    pages "$size" yes glass fa
  else
    for size in "720x1280:320" "1080x2400:420" "1600x2560:320" "2560x1600:320"; do
      for look in no yes; do
        for lang in en tr fa de; do pages "$size" $look "$([ $lang = tr ] || [ $lang = fa ] && echo glass || echo solid)" $lang; done
      done
    done
    surface solid
    sh_ "cmd uimode night no" >/dev/null 2>&1
    sh_ "wm size 1080x2400; wm density 420; settings put system font_scale 1.3" >/dev/null; w=1080; h=2400
    sh_ "cmd locale set-app-locales $PKG --locales en" >/dev/null 2>&1
    sh_ "am force-stop $PKG" >/dev/null; ctl start; sleep 4
    sh_ "am start -W -n $PKG/.MainActivity" >/dev/null; shot "large-text-main"; scroll_down; shot "large-text-main-scrolled"
    sh_ "settings put system font_scale 1.0" >/dev/null
  fi
  surface solid
  sh_ "cmd uimode night no; wm size reset; wm density reset" >/dev/null 2>&1
  say "screenshots in $SHOTS: $(ls "$SHOTS" | wc -l | tr -d ' ')"
}

# ── emulator ─────────────────────────────────────────────────────────────
IMAGE="system-images;android-$API;$TAG;$ABI"
"$ADB" start-server >/dev/null
if [ "$("$ADB" -s "$SERIAL" get-state 2>/dev/null)" = device ]; then
  say "using the emulator already running as $SERIAL"
else
  say "AVD $AVD from $IMAGE"
  echo no | "$AVDMANAGER" create avd -n "$AVD" -k "$IMAGE" --force >/dev/null
  # The screenshots need a screen as big as a tablet's: Android draws no more
  # than twice the real one, and a picture is only as sharp as it. The checks
  # run at the usual 320x640 all the same (below).
  SKIN=""; [ "${SHROUDLY_SHOTS:-0}" != 0 ] && SKIN="-skin 1600x2560"
  # shellcheck disable=SC2086
  "$EMULATOR" -avd "$AVD" $SKIN -port "$PORT" -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
    -no-snapshot -no-metrics > "$OUT/emulator.txt" 2>&1 &
  EMU_PID=$!
  say "booting (pid $EMU_PID)"
  wait_for 180 adb_ wait-for-device || fail "emulator did not come up"
fi
boot_done() { [ "$(sh_ getprop sys.boot_completed)" = 1 ]; }
wait_for 600 boot_done || fail "emulator did not finish booting"
say "booted: $(sh_ getprop ro.build.fingerprint)"
[ "${SHROUDLY_SHOTS:-0}" != 0 ] && sh_ "wm size 320x640; wm density 160" >/dev/null
SDK="$(sh_ getprop ro.build.version.sdk | tr -dc 0-9)"
# Android 8 has netcat in toybox but no "nc" of its own.
NC="$(sh_ 'command -v nc >/dev/null 2>&1 && echo nc || echo toybox nc')"
# toybox's netcat quits a second after its input ends (-q 1); Android 9's nc
# is OpenBSD's, which has no -q: there the server's close (or -w) ends it.
QUIT="-q 1"
if grep -q 'invalid option' <<<"$(sh_ "$NC -q 1 -w 1 127.0.0.1 9 </dev/null 2>&1")"; then QUIT=""; fi

# The network may come up a little after boot.
net_up() { grep -q '^HTTP/1' <<<"$(http_get)"; }
if ! wait_for 120 net_up; then
  # What the check itself got, and the tools it used (toybox differs by
  # Android version), so a failure here says why.
  say "check's answer: [$(http_get)]"
  say "nc: $NC ($(sh_ "$NC --help 2>&1 | head -2 | tr '\n' ' '"))"
  say "toybox: $(sh_ 'toybox --version 2>&1'); timeout: $(sh_ 'command -v timeout || echo none')"
  say "plain: [$(sh_ "printf 'GET / HTTP/1.0\r\nHost: example.com\r\n\r\n' | $NC -w 15 example.com 80 2>&1 | head -1")]"
  fail "no network on the emulator before the test"
fi
say "direct HTTP before: $(http_get)"

# ── install and switch on ────────────────────────────────────────────────
adb_ install -r -g "$APK" >/dev/null || fail "install failed"
# The package manager may still be settling right after the install, and
# "appops set" says nothing when it does not take: set it until the system
# reports it allowed (what VpnService.prepare() reads), and show it.
installed() { sh_ "pm path $PKG" | grep -q package:; }
wait_for 60 installed || fail "package not installed"

# Without the VPN consent the service is not started at all: it could not
# run in the foreground (systemExempted needs that consent on Android 14+).
vpn_refused() { sh_ "appops set $PKG ACTIVATE_VPN ignore" >/dev/null 2>&1; ! sh_ "appops get $PKG ACTIVATE_VPN" | grep -qi "allow"; }
wait_for 60 vpn_refused || fail "could not take back the VPN consent: $(sh_ "appops get $PKG ACTIVATE_VPN" 2>&1)"
clear_log
ctl start
wait_for 20 has_log "Not started: the VPN is not allowed yet" || fail "started without the VPN consent"
sleep 3
crash="$(adb_ logcat -d -b crash 2>/dev/null | tr -d '\r' | grep -A3 "Process: $PKG" || true)"
[ -z "$crash" ] || fail "the app crashed without the VPN consent: $crash"
has_log "Protection on" && fail "protection came on without the VPN consent"
say "without the VPN consent: not started, no crash"

vpn_allowed() { sh_ "appops set $PKG ACTIVATE_VPN allow" >/dev/null 2>&1; sh_ "appops get $PKG ACTIVATE_VPN" | grep -qi "allow"; }
wait_for 60 vpn_allowed || fail "could not allow the VPN for the app: $(sh_ "appops get $PKG ACTIVATE_VPN" 2>&1)"
say "VPN consent: $(sh_ "appops get $PKG ACTIVATE_VPN" | tr -d '\r' | head -1)"
clear_log
ctl start
wait_for 60 has_log "Protection on" || fail "protection did not come on"
say "$(applog | grep -m1 'Protection on' | sed 's/.*: Protection/Protection/')"
grep -q "198.18.0.1" <<<"$(sh_ "ip addr show tun0")" || fail "no VPN interface"
say "VPN interface tun0 is up"

# ── only the pictures (SHROUDLY_SHOTS=only) ───────────────────────────────
if [ "${SHROUDLY_SHOTS:-0}" = only ]; then
  sleep 10   # the map's numbers and the phone's own city come with the first ping
  take_shots
  exit 0
fi

# ── through the VPN ──────────────────────────────────────────────────────
ip="$(resolved)"
stand_in "$ip" || fail "example.com resolved to '$ip', not a mapped address"
say "example.com -> $ip (mapped by the VPN's DNS)"

first="$(http_get)"
grep -q '^HTTP/1' <<<"$first" || fail "HTTP through the engine failed: '$first'"
say "HTTP through the engine: $first"

udp="$(udp_dns)"
if grep -q 'Unknown option u' <<<"$udp"; then
  say "this Android's netcat has no UDP (-u): UDP check skipped"
else
  grep -q '^ *12 34 81' <<<"$udp" || fail "UDP DNS through the engine failed: '$udp'"
  say "UDP through the engine: DNS reply $udp"
fi

# Loopback does not go through the VPN: the shell reaches the engine's port
# directly, as any other app could.
on_line="$(applog | grep -m1 'Protection on')"
eport="$(sed -n 's/.*engine on 127\.0\.0\.1:\([0-9]*\).*/\1/p' <<<"$on_line")"
[ -n "$eport" ] || fail "no engine port in '$on_line'"
noauth="$(sh_ "(printf '\\005\\001\\000'; sleep 2) | timeout 6 $NC $QUIT 127.0.0.1 $eport | od -An -tx1 | head -1")"
if grep -q '(password)' <<<"$on_line"; then
  grep -q '^ *05 00' <<<"$noauth" && fail "the engine let in a client without the password"
  say "engine port 127.0.0.1:$eport refuses a client without the password (reply: ${noauth:-none})"
else
  say "engine without --auth-file: its port takes no password (reply: ${noauth:-none}); password check skipped"
fi

ctl stats
wait_for 15 has_log "stats: on" || fail "no stats line"
stats="$(applog | grep 'stats: on' | tail -1 | sed 's/.*stats: /stats: /')"
say "$stats"
total="$(echo "$stats" | sed -n 's/.*connections \([0-9]*\) total.*/\1/p')"
[ "${total:-0}" -ge 1 ] || fail "the engine counted no connections"
dns="$(applog | grep 'Encrypted DNS answering via' | tail -1 | sed 's/.*Encrypted/Encrypted/' || true)"
[ -n "$dns" ] && say "$dns"

# ── "Block ads and trackers" ─────────────────────────────────────────────
# Apps' lookups get stand-in addresses from the tunnel (198.18.0.0/15) and the
# name reaches the engine with the connection, so on a phone a listed name is
# stopped there: its connection is ended inside the engine (an HTTP request
# gets 403), other names are untouched. Off by default; on: the list is
# fetched through the engine and checked by it; off again: no restart.
ad_before="$(http_host doubleclick.net 3)"
if [ -z "$ad_before" ] || engine_403 "$ad_before"; then fail "doubleclick.net stopped while ad blocking is off ($ad_before)"; fi
ctl adblock-on
wait_for 120 has_log "Ad blocking: a list of" || fail "ad blocking: the list was not fetched and put to use ($(applog | grep 'Ad blocking' | tail -2 | tr '\n' ' '))"
ad_on="$(http_host doubleclick.net 3)"
engine_403 "$ad_on" || fail "ad blocking on: doubleclick.net answered '$ad_on', not 403 from the engine"
ok_on="$(http_host example.com 3)"
# What is being checked is that the engine let an ordinary name through. What
# example.com answers after that is the site's own business: it once answered
# 503, and once 403, and turned this red for nothing.
engine_403 "$ok_on" && fail "ad blocking on: the engine blocked example.com ($ok_on)"
case "$ok_on" in
  HTTP/1*) ;;
  *)       fail "ad blocking on: example.com gave no answer at all ($ok_on)";;
esac
say "ad blocking: $(applog | grep 'Ad blocking: a list of' | tail -1 | sed 's/.*Ad blocking/Ad blocking/'); doubleclick.net: ${ad_on%%[$'\r\n']*}; example.com: ${ok_on%%[$'\r\n']*}"
ctl adblock-off
sleep 2
ad_off="$(http_host doubleclick.net 3)"
if [ -z "$ad_off" ] || engine_403 "$ad_off"; then fail "ad blocking off: doubleclick.net still stopped ($ad_off)"; fi
say "ad blocking off again: doubleclick.net: ${ad_off%%[$'\r\n']*}, no restart"

# ── "DNS server" (Settings, issue #34) ───────────────────────────────────
# The user's own server in place of the built-in encrypted DNS: DNS over TLS
# to 1.1.1.1 (through the engine) answers a name not looked up before; one
# that does not answer (nothing on 127.0.0.1:9) leaves the built-in one
# answering, every name still loading, and the log says so; then automatic
# again. Nothing restarts. (The log is not cleared here: the path check
# below looks for a line from the start.)
dns_set() { sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd dns --es kind $1 --es server $2" >/dev/null; }
dns_set dot 1.1.1.1
wait_for 15 has_log "DNS server: tls://1.1.1.1:853" || fail "DNS server: the setting was not taken"
d1="$(http_host example.org)"
grep -q '^HTTP/1' <<<"$d1" || fail "DNS server tls://1.1.1.1: example.org did not load ($d1)"
ctl stats
wait_for 15 has_log "Your DNS server is answering: tls://1.1.1.1:853" || fail "DNS server tls://1.1.1.1 did not answer ($(applog | grep -i 'dns' | tail -3 | tr '\n' ' '))"
say "DNS server: $(applog | grep 'Your DNS server is answering' | tail -1 | sed 's/.*Your DNS/Your DNS/'); example.org: $d1"
dns_set tcp 127.0.0.1:9
wait_for 15 has_log "DNS server: tcp://127.0.0.1:9" || fail "DNS server: the second setting was not taken"
d2="$(http_host example.net)"
d3="$(http_host www.example.org)"
grep -q '^HTTP/1' <<<"$d2" || fail "a DNS server that does not answer: example.net did not load ($d2)"
grep -q '^HTTP/1' <<<"$d3" || fail "a DNS server that does not answer: www.example.org did not load ($d3)"
wait_for 15 has_log "Your DNS server tcp://127.0.0.1:9 does not answer" || fail "a DNS server that does not answer: not said in the log ($(applog | grep -i 'dns' | tail -3 | tr '\n' ' '))"
say "$(applog | grep 'does not answer' | tail -1 | sed 's/.*Your DNS/Your DNS/'); example.net: $d2"
sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd dns" >/dev/null
wait_for 15 has_log "DNS server: automatic" || fail "DNS server: automatic again was not taken"
say "DNS server: automatic again"

# ── "Apps that skip Shroudly" ────────────────────────────────────────────
# This shell is an app too (com.android.shell, uid 2000): set to skip
# Shroudly, Android leaves its uid out of the VPN network (dumpsys shows the
# VPN's uid ranges) and its requests still load, straight out; back in, its
# uid is in the VPN again. (The engine's own counters cannot tell: other apps
# on the phone keep using it meanwhile.)
# The VPN network's line says "VPN CONNECTED" (Android 12+) or "type: VPN[],
# state: CONNECTED" (up to 11); its ranges read "Uids: <{0-1999, 2001-99999}>"
# (one set, ranges split by commas). All in one step: a pipe cut short by head
# counts as a failure under pipefail, and set -e would end the test without
# a word.
vpn_has_uid() {
  python3 -c '
import re, sys
vpn = [l for l in sys.stdin.read().splitlines() if re.search(r"VPN CONNECTED|type: VPN\[[^]]*\], state: CONNECTED", l) and "Uids: <" in l]
uids = re.search(r"Uids: <([^>]*)>", vpn[0]) if vpn else None
if not uids: sys.exit(2)
u = int(sys.argv[1])
for a, b in re.findall(r"(\d+)(?:-(\d+))?", uids.group(1)):
    if int(a) <= u <= int(b or a): sys.exit(0)
sys.exit(1)' "$1" <<<"$(sh_ "dumpsys connectivity")"
}
vpn_has_uid 2000 || fail "before: the shell's uid 2000 is not in the VPN"
sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd exclude --es pkg com.android.shell" >/dev/null
wait_for 20 has_log "The apps that go through Shroudly changed" || fail "the app list change did not renew the VPN interface"
wait_for 20 eval '! vpn_has_uid 2000' || fail "an app set to skip Shroudly is still in the VPN"
# Android moves the app's routes and DNS a moment after the VPN's change.
# An answer from the site is the proof either way; its status is example.com's
# own (it has answered 503), not the network's.
wait_for 30 net_up || fail "an app that skips Shroudly lost its internet ($(http_get))"
skip="$(http_get)"
sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd exclude --es pkg ''" >/dev/null
wait_for 20 vpn_has_uid 2000 || fail "back in: the shell's uid 2000 is not in the VPN again"
wait_for 30 net_up || fail "back through Shroudly, the shell's request failed ($(http_get))"
back="$(http_get)"
say "apps that skip Shroudly: uid 2000 left out of the VPN and loading straight out (${skip%%$'\r'}), in the VPN again once back (${back%%$'\r'})"

# ── inside the app's process ─────────────────────────────────────────────
# Up to 2.6.1 the engine was a process of its own, which Android 12+ and
# phone makers end or freeze ("phantom processes"), leaving the VPN pointing
# at nothing. Now it is a library in the app's process.
procs="$(sh_ "ps -A -o NAME" | grep -c libshroudlycore || true)"
[ "${procs:-0}" = 0 ] || fail "an engine process of its own is running"
say "the engine runs inside the app's process (no libshroudlycore process)"
# 2.6.1 passed the VPN itself to setUnderlyingNetworks.
conn="$(sh_ "dumpsys connectivity")"
vpnid="$(grep -o 'network{[0-9]*}  handle{[0-9]*}  ni{VPN' <<<"$conn" | sed 's/network{\([0-9]*\)}.*/\1/' | head -1 || true)"
if [ -n "$vpnid" ]; then
  grep -q "underlying{\[$vpnid\]}" <<<"$conn" && fail "the VPN (network $vpnid) is its own underlying network"
  say "the VPN (network $vpnid) is not its own underlying network"
  # Metered exactly when the network underneath is (Wi-Fi here).
  vcaps="$(grep -o 'ni{VPN CONNECTED.*' <<<"$conn" | grep -o 'Transports: [A-Z|]* Capabilities: [A-Z_&]*' | head -1)"
  if grep -q 'WIFI' <<<"$vcaps"; then
    grep -q 'NOT_METERED' <<<"$vcaps" || fail "the VPN is metered on Wi-Fi: $vcaps"
    say "the VPN on Wi-Fi is not metered: $vcaps"
  fi
else
  say "this Android's dumpsys does not show the VPN's underlying networks; check skipped"
fi
wait_for 30 has_log "Path check (.*): through the engine to" || fail "no successful path check through the engine"
say "$(applog | grep 'Path check' | tail -1 | sed 's/.*Path check/Path check/')"

# ── the engine stops under the service ───────────────────────────────────
# It comes back on the same port with the same password, the tunnel goes on,
# and an address an app was given before still works.
before="$(resolved)"
fault engine-stop
wait_for 30 has_log "Engine back on 127.0.0.1:$eport; the tunnel went on" || fail "the engine did not come back on its port with the tunnel going on"
kept_works() { grep -q '^HTTP/1' <<<"$(http_get_at "$before")"; }
wait_for 30 kept_works || fail "an address given before the engine restart ($before) no longer reaches example.com"
say "engine stopped under the service: back on port $eport, the tunnel went on, $before still reaches example.com"

# ── Private DNS by name (strict) ─────────────────────────────────────────
# Android 10 and later then look names up over DNS-over-TLS to dns.google, through the
# tunnel, by the stand-in address the VPN's DNS gave for dns.google. After a
# tunnel restart that address is the old tunnel's: the app has Android look
# the server up again (reportNetworkConnectivity), or every name would fail.
real_name() { local ip; ip="$(resolved "$1")"; [ -n "$ip" ] && case "$ip" in 198.1[89].*) false ;; *) true ;; esac; }
if [ "${SDK:-0}" -ge 29 ]; then
  sh_ "settings put global private_dns_mode hostname; settings put global private_dns_specifier dns.google" >/dev/null
  wait_for 60 real_name example.org || fail "with Private DNS strict (dns.google), names do not resolve through the VPN"
  say "Private DNS strict: example.org -> $(resolved example.org) (DNS-over-TLS through the tunnel)"
  wait_for 30 net_up || fail "HTTP with Private DNS strict failed"
  fault tunnel-stop
  wait_for 30 has_log "Tunnel started again" || fail "the tunnel did not start again"
  wait_for 30 real_name www.iana.org || fail "with Private DNS strict, names no longer resolve after a tunnel restart"
  wait_for 30 net_up || fail "HTTP with Private DNS strict failed after a tunnel restart"
  say "Private DNS strict after a tunnel restart: www.iana.org -> $(resolved www.iana.org); $(applog | grep -m1 'Asking Android' | sed 's/.*Asking/asked/')"
  sh_ "settings delete global private_dns_mode; settings delete global private_dns_specifier" >/dev/null
  mapped_again() { stand_in "$(resolved)"; }
  wait_for 60 mapped_again || fail "names not mapped again after Private DNS went back to automatic"
else
  # Android 9 has Private DNS but does not apply it to a VPN (from Android 10
  # on it does): names still go through the tunnel's own DNS there.
  if [ "${SDK:-0}" -eq 28 ]; then
    sh_ "settings put global private_dns_mode hostname; settings put global private_dns_specifier dns.google" >/dev/null
    sleep 5
    mapped_strict() { stand_in "$(resolved)"; }
    wait_for 30 mapped_strict || fail "Android 9 with Private DNS strict: names not given by the tunnel's DNS ($(resolved))"
    wait_for 30 net_up || fail "HTTP with Private DNS strict failed (Android 9)"
    say "Android 9 applies Private DNS to Wi-Fi and mobile networks, not to a VPN: names through the tunnel's DNS ($(resolved)), HTTP works"
    sh_ "settings delete global private_dns_mode; settings delete global private_dns_specifier" >/dev/null
  fi
  fault tunnel-stop
  wait_for 30 has_log "Tunnel started again" || fail "the tunnel did not start again"
  wait_for 30 net_up || fail "HTTP failed after a tunnel restart"
  [ "${SDK:-0}" -eq 28 ] || say "Android $SDK has no Private DNS: tunnel restart checked alone"
fi
fresh="$(resolved)"
[ "$fresh" != "$before" ] || fail "the restarted tunnel gave out the old stand-in address $before again"
# An app that kept the old address (TikTok does) is taken by the name its
# request carries (core/src/engine.c, standin_name): the site it names, never
# whatever the address now stands for; one that names nothing is closed.
stale="$(http_get_at "$before")"
grep -q '^HTTP/1' <<<"$stale" || fail "an app that kept the old stand-in address ($before) did not reach the site its request names"
nameless="$(sh_ "(printf 'hello\r\n'; sleep 4) | timeout 12 $NC $QUIT -w 8 $before 80 | head -c 64" | tr -d '\r\n')"
[ -z "$nameless" ] || fail "a connection to the old stand-in address that names no site got an answer ($nameless)"
say "tunnel restarted: example.com -> $fresh; the old $before goes on by the name its request carries, and one that names nothing is closed"

# ── the network changes ──────────────────────────────────────────────────
# Wi-Fi off only where mobile data is up to take over (an emulator's radio
# is not always up).
mobile_up() { grep -qE 'MOBILE[^}]*CONNECTED' <<<"$(sh_ "dumpsys connectivity")"; }
# The network Shroudly is on, as it last said ("Protection on: ... network:
# X," or "Network: X,"): an emulator's Wi-Fi, joined but not yet validated,
# can leave the phone on mobile data from the start.
app_net() { applog | grep -oE '[Nn]etwork: [^,]+' | tail -1 | sed 's/^[Nn]etwork: //'; }
if grep -q 'inet ' <<<"$(sh_ "ip addr show wlan0")" && mobile_up; then
  was="$(app_net)"
  sh_ "svc wifi disable" >/dev/null; sleep 5
  # What was opened over Wi-Fi is let go: encrypted DNS connects anew, and a
  # new tunnel ends apps' old connections (or a new interface, when IPv6
  # came or went with the network). Already on mobile data, nothing was
  # opened over Wi-Fi and nothing needs ending.
  if [ "$was" != "mobile data" ]; then
    wait_for 30 has_log "Network changed: apps' connections over the old one are ended\|renewing the VPN interface" ||
      fail "the network changed and the connections over the old one were kept"
  fi
  wait_for 90 net_up || fail "no internet through the VPN on mobile data after Wi-Fi went off"
  say "Wi-Fi off (Shroudly was on ${was:-an unnamed network}): through the VPN on mobile data: $(http_get)"
  sh_ "svc wifi enable" >/dev/null
  wlan_up() { grep -q 'inet ' <<<"$(sh_ "ip addr show wlan0")"; }
  # The emulator's virtual Wi-Fi does not always join its network again by
  # itself (twice in a day on CI): once more, asked to join it. Whether it
  # comes back is the emulator's radio, not Shroudly; what is checked is that
  # the VPN carries the phone on whatever network is up after the change.
  if ! wait_for 45 wlan_up; then
    sh_ "svc wifi disable" >/dev/null; sleep 2; sh_ "svc wifi enable" >/dev/null; sleep 3
    sh_ "cmd wifi connect-network AndroidWifi open" >/dev/null 2>&1 || true
    wait_for 60 wlan_up || say "the emulator's Wi-Fi did not join its network again: checked on mobile data"
  fi
  sleep 5
  wait_for 90 net_up || fail "no internet through the VPN after Wi-Fi came back"
  say "Wi-Fi back: through the VPN: $(http_get)"
else
  say "no Wi-Fi, or no mobile data, on this emulator: Wi-Fi switch skipped"
fi
if [ "${SDK:-0}" -ge 30 ]; then
  sh_ "cmd connectivity airplane-mode enable" >/dev/null; sleep 6
  sh_ "cmd connectivity airplane-mode disable" >/dev/null
  wait_for 120 net_up || fail "no internet through the VPN after airplane mode"
  say "airplane mode on and off: through the VPN: $(http_get)"
fi
vpn_up || fail "protection ended during the network changes"
has_log "Protection off" && fail "protection ended during the network changes"

# ── ended by the phone while the network is off (issue #39) ──────────────
# A power saver that turns the network off at lock may end apps then too:
# the app's process is ended with no network, and protection comes back by
# itself once there is one. Turned off by the user, it stays off. Ending the
# process takes root (adb root, on images without Google Play).
if [ "${SDK:-0}" -ge 30 ] && adb_ root >/dev/null 2>&1 && sleep 3 && adb_ wait-for-device && [ "$(sh_ id -u)" = 0 ]; then
  end_offline() {
    sh_ "cmd connectivity airplane-mode enable" >/dev/null
    wait_for 30 has_log "Network: none" || [ "$1" = off ] || fail "airplane mode on, but no network change seen"
    sleep 3
    local pid; pid="$(sh_ "pidof $PKG")"
    [ -n "$pid" ] && sh_ "kill -9 $pid" >/dev/null
    sleep 3
    sh_ "cmd connectivity airplane-mode disable" >/dev/null
  }
  clear_log
  end_offline on
  wait_for 120 vpn_up || fail "protection did not come back by itself with the network after the app was ended"
  has_log "protection was not turned off by you: turning it on again" || fail "protection came back, but not by the job (KeepOn)"
  wait_for 90 net_up || fail "no internet through the VPN after protection came back"
  say "ended while offline (issue #39): back by itself with the network: $(http_get)"
  ctl stop
  vpn_down() { ! vpn_up; }
  wait_for 30 vpn_down || fail "protection did not stop"
  clear_log
  end_offline off
  sleep 30
  vpn_up && fail "turned off by the user, protection came back by itself"
  has_log "turning it on again" && fail "turned off by the user, the job turned protection on"
  say "turned off by the user: stays off after the same"
  ctl start
  wait_for 60 vpn_up || fail "protection did not start again"
  wait_for 90 net_up || fail "no internet through the VPN after starting again"
else
  say "no root on this emulator (or Android before 11): the app ended while offline (issue #39) is not checked here"
fi

# ── Doze, and what "Share logs" says ─────────────────────────────────────
# Deep idle (Doze) for a minute and back: time passing with nothing
# answering is no failure. Protection stays on, nothing is restarted, and the
# internet works after.
no_false_alarm() {
  local bad
  for bad in "Ending protection" "giving up" "stopped answering" "does not accept connections" "starting everything anew" "Tunnel .*; restarting it"; do
    has_log "$bad" && fail "$1: \"$bad\""
  done
  return 0
}
clear_log
sh_ "dumpsys battery unplug" >/dev/null
sh_ "dumpsys deviceidle force-idle" >/dev/null
sleep 60
sh_ "dumpsys deviceidle unforce" >/dev/null
sh_ "dumpsys battery reset" >/dev/null
wait_for 90 net_up || fail "no internet through the VPN after Doze"
vpn_up || fail "protection ended in Doze"
no_false_alarm "after Doze"
say "Doze for 60 s and back: protection stayed on, nothing restarted, works after: $(http_get)"
ctl report
wait_for 20 has_log "report: Protection: on for [0-9]* min; always-on VPN no, lockdown no; IPv6 " || fail "Share logs' report does not say how protection runs"
say "Share logs: $(applog | grep -m1 'report: Protection:' | sed 's/.*report: //')"

# ── any app always through Tor (Settings, Connections) ───────────────────
# Android 10 and later tell a VPN whose connection each one is. The shell's
# app (uid 2000) is picked on an install where Tor was never touched: the
# engine starts again with the last way out, and the shell's connections go
# to Tor's port, where a stand-in for Tor (it speaks SOCKS5 and answers with
# a status of its own, 299) shows it, while another app's (uid 1000, with
# root) go the usual way; taken back, so do the shell's.
if [ "${SDK:-0}" -ge 29 ]; then
  T=/data/local/tmp
  cat > "$OUT/tor-stand-in.sh" <<'EOF'
dd bs=1 count=3 >/dev/null 2>&1
printf '\005\000'
dd bs=1 count=18 2>/dev/null | od -An -c | tr -d ' \n' >> /data/local/tmp/tor-asked.txt
echo >> /data/local/tmp/tor-asked.txt
printf '\005\000\000\001\000\000\000\000\000\000'
read line
printf 'HTTP/1.1 299 Tor stand-in\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
sleep 1
EOF
  cat > "$OUT/get.sh" <<EOF
(printf 'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 example.com 80 | head -1
EOF
  adb_ push "$OUT/tor-stand-in.sh" "$T/tor-stand-in.sh" >/dev/null && adb_ push "$OUT/get.sh" "$T/get.sh" >/dev/null || fail "could not put the Tor stand-in on the device"
  sh_ "chmod 644 $T/get.sh $T/tor-stand-in.sh; rm -f $T/tor-asked.txt" >/dev/null
  # The request as an app's user id: with root any, else the shell's own.
  get_as() { if [ "$(sh_ id -u)" = 0 ]; then sh_ "su $1 sh $T/get.sh"; else sh_ "sh $T/get.sh"; fi; }
  via_tor() { grep -q '^HTTP/1.1 299' <<<"$(get_as 2000)"; }
  usual_way() { local a; a="$(get_as 2000)"; grep -q '^HTTP/1' <<<"$a" && ! grep -q ' 299 ' <<<"$a"; }
  clear_log
  wait_for 60 usual_way || fail "before the pick: the shell's request did not go the usual way ($(get_as 2000))"
  sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd tor-app --es pkg com.android.shell" >/dev/null
  wait_for 60 has_log "Engine back on 127.0.0.1" || fail "an app picked for Tor, the last way out never touched before: the engine was not started again with it"
  torport="$(adb_ shell run-as "$PKG" cat files/tor-route.txt | tr -d '\r' | sed -n 's/.*127\.0\.0\.1:\([0-9]*\).*/\1/p')"
  [ -n "$torport" ] || fail "no Tor port in files/tor-route.txt"
  adb_ shell "toybox nc -s 127.0.0.1 -p $torport -L sh $T/tor-stand-in.sh" > "$OUT/tor-stand-in.txt" 2>&1 &
  standin=$!
  wait_for 90 via_tor || fail "an app picked for Tor did not go to Tor's port ($(get_as 2000)); the stand-in: $(tr '\n' ' ' < "$OUT/tor-stand-in.txt") $(sh_ "cat $T/tor-asked.txt" | tr '\n' ' ')"
  grep -q 'example.com' <<<"$(sh_ "cat $T/tor-asked.txt")" || fail "Tor was not asked for the site by its name ($(sh_ "cat $T/tor-asked.txt" | tr '\n' ' '))"
  others="not looked at (no root)"
  if [ "$(sh_ "su 1000 id -u")" = 1000 ]; then
    others="$(get_as 1000)"
    grep -q '^HTTP/1' <<<"$others" || fail "beside an app picked for Tor, another app's request failed ($others)"
    ! grep -q ' 299 ' <<<"$others" || fail "another app's request went through Tor as well"
  fi
  say "an app picked for Tor: the shell's request went to Tor's port and asked for example.com by name; another app's: $others"
  sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd tor-app --es pkg ''" >/dev/null
  wait_for 60 usual_way || fail "taken back, the app still goes to Tor's port ($(get_as 2000))"
  kill "$standin" 2>/dev/null || true
  sh_ "pkill -f tor-stand-in.sh; rm -f $T/get.sh $T/tor-stand-in.sh $T/tor-asked.txt" >/dev/null
  clear_log
  ctl tor-off
  wait_for 60 has_log "Engine back on 127.0.0.1" || fail "the last way out turned off: the engine did not come back"
  wait_for 60 net_up || fail "no internet through the VPN after the last way out was turned off"
  say "taken back: the usual way again; the last way out off again"
else
  say "Android $SDK does not tell a VPN whose connection it is: any app through Tor is not offered (from Android 10)"
fi

# ── updated while on ─────────────────────────────────────────────────────
# Installing an update (Google Play's, or a new APK over the running copy)
# ends the app and the VPN with it. Android tells the new copy
# (MY_PACKAGE_REPLACED) and protection comes back by itself, as the user
# left it (KeepOn.updated). The switch-off below then turns it off.
clear_log
adb_ install -r -g "$APK" >/dev/null || fail "install over the running copy failed"
wait_for 60 has_log "Updated to .* turning it on again" || fail "updated while on: protection was not turned on again"
wait_for 60 has_log "Protection on" || fail "updated while on: protection did not come back"
wait_for 30 vpn_up || fail "updated while on: no VPN after the update"
wait_for 60 net_up || fail "no internet through the VPN after the update"
say "updated while on (installed over itself): $(applog | grep -m1 'Updated to' | sed 's/.*Updated to/Updated to/')"

# ── switch off ───────────────────────────────────────────────────────────
ctl stop
wait_for 30 has_log "Protection off" || fail "protection did not go off"
say "$(applog | grep 'Protection off' | tail -1 | sed 's/.*Protection off/Protection off/')"
tun_gone() { ! grep -q "198.18.0.1" <<<"$(sh_ "ip addr show tun0")"; }
wait_for 20 tun_gone || fail "VPN interface still there after Stop"
direct_dns() { ip="$(resolved)"; [ -n "$ip" ] && case "$ip" in 198.1[89].*) false ;; *) true ;; esac; }
wait_for 30 direct_dns || fail "names still resolve to mapped addresses after Stop"
say "example.com -> $(resolved) after Stop"
wait_for 30 net_up || fail "no direct network after Stop"
say "direct HTTP after: $(http_get)"

# ── "Proxy only" (Settings) ──────────────────────────────────────────────
# The second mode: the engine as a proxy on 127.0.0.1 and no VPN at all, so
# another VPN app keeps the phone's one VPN slot (issue #31). It never asks
# for the VPN (asking would end the other app's connection), so it starts
# here with the consent taken back. Android then shows no VPN; an app set to
# use the proxy gets through it by HTTP CONNECT and by SOCKS5 with a name
# (the engine looks the name up itself, over encrypted DNS), and a plain
# http:// request as the Wi-Fi's proxy sends it is answered; the ad blocker
# stops a listed name there too; the engine is back on the same port after
# it stops under the service; Stop closes the port.
mode() { sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd mode --es mode $1" >/dev/null; }
# A client that speaks at once, as browsers do (the engine reads a first
# payload for a moment only).
via_connect() {
  sh_ "(printf 'CONNECT $1:80 HTTP/1.1\r\nHost: $1:80\r\n\r\n'; sleep 0.2; printf 'GET / HTTP/1.1\r\nHost: $1\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 127.0.0.1 $pport | grep -a '^HTTP/1' | tr '\n' ' '"
}
via_socks() {
  sh_ "(printf '\\005\\001\\000'; sleep 0.3; printf '\\005\\001\\000\\003\\013example.com\\000\\120'; sleep 0.3; printf 'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: shroudly-smoke\r\nConnection: close\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 127.0.0.1 $pport | grep -a -o 'HTTP/1.[01] [0-9]*' | head -1"
}
# What an app that follows the Wi-Fi's proxy sends for a plain http:// URL:
# the request itself, with the whole URL.
via_plain() {
  sh_ "(printf 'GET http://$1/ HTTP/1.1\r\nHost: $1\r\nUser-Agent: shroudly-smoke\r\n\r\n'; sleep 6) | timeout 20 $NC $QUIT -w 15 127.0.0.1 $pport | grep -a -o '^HTTP/1.[01] [0-9]*' | head -1"
}
listening() { grep -qi " 0100007F:$(printf '%04X' "$1") 00000000:0000 0A " <<<"$(sh_ "cat /proc/net/tcp")"; }
wait_for 60 vpn_refused || fail "could not take back the VPN consent for proxy only"
mode proxy
# 10808 held by another app, as v2rayNG holds it while it runs (its own
# default): Shroudly starts all the same, on the next free port, and says
# which. Up to 2.6.43 every start failed then. Held by a listener left
# running in the background, where this Android's shell keeps one.
sh_ "nohup $NC -l -s 127.0.0.1 -p 10808 </dev/null >/dev/null 2>&1 &" >/dev/null
held=0; wait_for 6 listening 10808 && held=1
clear_log
ctl start
wait_for 30 has_log "Proxy only: Shroudly listens on 127.0.0.1:" || fail "proxy only did not start without the VPN consent ($(applog | grep -i 'proxy only' | tail -2 | tr '\n' ' '))"
pport="$(applog | sed -n 's/.*Proxy only: Shroudly listens on 127\.0\.0\.1:\([0-9]*\).*/\1/p' | head -1)"
[ -n "$pport" ] || fail "proxy only: no port in the log"
if [ "$held" = 1 ]; then
  [ "$pport" != 10808 ] || fail "proxy only: on 10808, which another listener held"
  has_log "Port 10808 is taken by another app; Shroudly listens on 127.0.0.1:$pport instead" || fail "proxy only: the move off 10808 was not logged"
  wait_for 15 eval 'grep -q "Port 10808 is used by another app" <<<"$(sh_ "dumpsys notification --noredact")"' ||
    fail "proxy only: the notice does not say the port moved to $pport"
  sh_ "pkill -f 'nc -l -s 127.0.0.1 -p 10808'" >/dev/null
  say "proxy only: 10808 held by another listener; on $pport instead, and the notice says so"
else
  say "no listener could hold 10808 on this emulator: the port move is not checked here"
fi
vpn_up && fail "proxy only brought up a VPN interface"
grep -q "VPN CONNECTED" <<<"$(sh_ "dumpsys connectivity")" && fail "proxy only: Android shows a VPN"
# Looked at for a few seconds: one read of /proc/net/tcp right after the
# notice check once missed a listener that was there (2.6.48's CI).
wait_for 10 listening "$pport" || fail "proxy only: nothing listens on 127.0.0.1:$pport (listening now: $(sh_ "cat /proc/net/tcp" | awk '$4 == "0A" {print $2}' | tr '\n' ' '))"
say "proxy only: on 127.0.0.1:$pport with the VPN consent taken back; no VPN on the phone"
pc="$(via_connect example.com)"
# The tunnel is established and the engine delivered a response (a second
# HTTP line after it). example.com's own status — it has answered 503 — is
# not Shroudly's concern.
case "$pc" in *"200 Connection established"*"HTTP/1."*) ;; *) fail "proxy only: HTTP CONNECT to example.com failed (no tunnel or no response: $pc)";; esac
ps="$(via_socks)"
case "$ps" in HTTP/1.*) ;; *) fail "proxy only: SOCKS5 by name to example.com failed (no response: $ps)";; esac
pp="$(via_plain example.com)"
case "$pp" in HTTP/1.*) ;; *) fail "proxy only: a plain http:// request through the proxy got no answer ($pp)";; esac
say "proxy only: HTTP CONNECT: $pc; SOCKS5 by name: $ps; GET http://: $pp"
clear_log
ctl adblock-on
wait_for 30 has_log "Ad blocking: a list of" || fail "proxy only: ad blocking was not put to use ($(applog | grep 'Ad blocking' | tail -2 | tr '\n' ' '))"
pad="$(via_connect doubleclick.net)"
case "$pad" in *" 403 "*) ;; *) fail "proxy only, ad blocking on: doubleclick.net answered '$pad', not 403 from the engine";; esac
ctl adblock-off
say "proxy only: ad blocking stops doubleclick.net ($pad)"
clear_log
fault engine-stop
wait_for 30 has_log "Restarting engine in" || fail "proxy only: the engine was not started again"
wait_for 30 has_log "Starting engine: --listen 127.0.0.1 --port $pport " || fail "proxy only: the engine came back on another port than $pport, which apps are set to"
wait_for 30 eval 'grep -q "200 Connection established" <<<"$(via_connect example.com)"' || fail "proxy only: nothing through the engine after its restart"
ctl stats
wait_for 15 has_log "stats: on" || fail "proxy only: no stats line"
pstats="$(applog | grep 'stats: on' | tail -1 | sed 's/.*stats: /stats: /')"
[ "$(sed -n 's/.*connections \([0-9]*\) total.*/\1/p' <<<"$pstats")" -ge 1 ] || fail "proxy only: the engine counted no connections ($pstats)"
say "proxy only: the engine back on $pport after it stopped; $pstats"
# The phone's proxy pointed at it, as the user sets Wi-Fi's; turned off,
# the user is told to set it back (a notice that opens Wi-Fi settings).
sh_ "settings put global http_proxy 127.0.0.1:$pport" >/dev/null
sleep 2
ctl stop
wait_for 30 has_log "Proxy only: off" || fail "proxy only did not go off"
wifi_notice() { grep -q "Leftover proxy in Wi-Fi settings" <<<"$(sh_ "dumpsys notification --noredact")"; }
wait_for 15 wifi_notice || fail "proxy only off while the phone's proxy points at it: the user was not told"
sh_ "settings put global http_proxy :0" >/dev/null
say "proxy only off with the phone's proxy on it: the user is told to set it back"
wait_for 15 eval '! listening $pport' || fail "proxy only: 127.0.0.1:$pport still open after Stop"
mode vpn
wait_for 60 vpn_allowed || fail "could not allow the VPN again after proxy only"
say "proxy only: off, the port closed; back to the VPN mode"

# ── automation apps (Settings, issue #32) ────────────────────────────────
# What Tasker or MacroDroid send: a broadcast to the app with the action
# START, STOP or TOGGLE (from the shell here). Nothing happens until the user
# allows automation apps; then each one works with Shroudly in the
# background, and the VPN mode needs no tap (the VPN is allowed).
auto() { sh_ "am broadcast -a me.codeshare.shroudly.action.$1 -p $PKG" >/dev/null; }
sh_ "input keyevent KEYCODE_HOME" >/dev/null
clear_log
auto START
wait_for 15 has_log 'Automation: "start" from another app ignored' || fail "automation: a START was not ignored while automation apps are not allowed"
sleep 3
vpn_up && fail "automation: protection came on while automation apps are not allowed"
sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd remote --es on true" >/dev/null
sh_ "input keyevent KEYCODE_HOME" >/dev/null
clear_log
auto START
wait_for 60 has_log "Protection on" || fail "automation: START did not turn protection on ($(applog | grep -i automation | tail -2 | tr '\n' ' '))"
auto STOP
wait_for 30 tun_gone || fail "automation: STOP did not turn protection off"
auto TOGGLE
wait_for 60 vpn_up || fail "automation: TOGGLE did not turn protection on"
auto TOGGLE
wait_for 30 tun_gone || fail "automation: TOGGLE did not turn protection off"
sh_ "am start -f 0x18000000 -n $PKG/.DebugControlActivity --es cmd remote --es on false" >/dev/null
say "automation apps: ignored until allowed; then START, STOP and TOGGLE from another app turn protection on and off"

# ── the app's own network cut ────────────────────────────────────────────
# What a phone maker's per-app network switch (or a firewall app) does: the
# engine reaches nothing while Android's own check of the network passes.
# Up to 2.6.1 every app then got nothing until the user found the switch.
# Needs root for iptables (google_apis images; not google_apis_playstore).
if [ "$("$ADB" -s "$SERIAL" root 2>&1 | grep -c 'cannot run as root')" = 0 ]; then
  sleep 3; adb_ wait-for-device
  wait_for 60 boot_done || fail "adbd did not come back as root"
  uid="$(sh_ "pm list packages -U $PKG" | sed -n 's/.*uid:\([0-9]*\).*/\1/p' | head -1)"
  [ -n "$uid" ] || fail "no uid for $PKG"
  clear_log
  ctl start
  wait_for 60 has_log "Protection on" || fail "protection did not come on again"
  wait_for 30 has_log "Path check (.*): through the engine to" || fail "no path check after start"
  cut() { sh_ "iptables -$1 OUTPUT -m owner --uid-owner $uid ! -o lo -j DROP; ip6tables -$1 OUTPUT -m owner --uid-owner $uid ! -o lo -j DROP" >/dev/null; }
  cut I
  t0=$(date +%s)
  # Apps keep trying meanwhile, as they do.
  direct_again() { http_get >/dev/null; ! vpn_up && grep -q '^HTTP/1' <<<"$(http_get)"; }
  if ! wait_for 300 direct_again; then cut D; fail "with the app's network cut, protection did not end: other apps got nothing"; fi
  cut D
  has_log "Ending protection so apps connect directly" || fail "protection ended, but not for the cut network"
  notice="$(sh_ "dumpsys notification --noredact" | grep -c "pkg=$PKG" || true)"
  say "app's network cut: protection ended by itself after $(( $(date +%s) - t0 )) s, other apps connect directly ($notice notices of the app)"

  # The network itself down (its own egress dropped, while Android still
  # calls it working for a while): not Shroudly's doing, so protection stays.
  clear_log
  ctl start
  wait_for 60 has_log "Protection on" || fail "protection did not come on again"
  wait_for 30 has_log "Path check (.*): through the engine to" || fail "no path check after start"
  outage() { sh_ "for t in iptables ip6tables; do for i in wlan0 eth0; do \$t -$1 OUTPUT -o \$i -j DROP; done; done" >/dev/null; }
  outage I
  t0=$(date +%s)
  while [ $(( $(date +%s) - t0 )) -lt 100 ]; do http_get >/dev/null; done
  outage D
  vpn_up || fail "protection ended during an outage of the network itself"
  has_log "Ending protection" && fail "protection ended during an outage of the network itself"
  wait_for 90 net_up || fail "no internet through the VPN after the outage"
  say "network outage of $(( $(date +%s) - t0 )) s: protection stayed on ($(applog | grep -c 'the network is down') checks found the network down), works after: $(http_get)"

  # The clock moved an hour ahead, then back, as a phone setting its time
  # from the network does: nothing restarts, encrypted DNS goes on.
  clear_log
  sh_ "settings put global auto_time 0" >/dev/null
  dev_now="$(sh_ "date +%s" | tr -dc 0-9)"
  host_then=$(date +%s)
  set_clock() { sh_ "date -u $(sh_ "date -u -d @$1 +%m%d%H%M%Y.%S")" >/dev/null; }
  # The device's own time again: what it was, plus what went by since.
  clock_back() { set_clock $(( dev_now + $(date +%s) - host_then )); }
  set_clock $(( dev_now + 3600 )); sleep 30
  wait_for 60 net_up || { clock_back; fail "no internet after the clock moved ahead an hour"; }
  clock_back; sleep 30
  sh_ "settings put global auto_time 1" >/dev/null
  wait_for 60 net_up || fail "no internet after the clock was set back"
  vpn_up || fail "protection ended when the clock changed"
  no_false_alarm "after the clock changed"
  [ -n "$(resolved example.org)" ] || fail "names do not resolve after the clock changed"
  say "clock an hour ahead and back: protection stayed on, nothing restarted, names resolve, works after: $(http_get)"

  # Always-on VPN with "Block connections without VPN" (lockdown, Android
  # 10+): ending protection would leave apps nothing, so with the app's
  # network cut it must stay on, keep trying and say so; and come back once
  # the cut is gone. Set as Settings does, then the framework restarted.
  if [ "${SDK:-0}" -ge 29 ]; then
    ctl stop
    wait_for 30 tun_gone || fail "VPN still up before the always-on check"
    framework() {
      # Settings and app ops reach storage a moment after they are set; the
      # framework is ended without a chance to write them.
      sh_ "appops write-settings" >/dev/null; sleep 5
      # sys.boot_completed stays 1 through a framework restart: cleared by
      # hand, it says when the framework is back.
      sh_ "setprop sys.boot_completed 0" >/dev/null
      sh_ stop >/dev/null; sleep 2; sh_ start >/dev/null; sleep 8
      wait_for 300 boot_done || fail "the framework did not come back"
      sleep 15
    }
    sh_ "settings put secure always_on_vpn_app $PKG; settings put secure always_on_vpn_lockdown 1" >/dev/null
    clear_log
    framework
    wait_for 120 vpn_up || fail "Android did not start the always-on VPN"
    wait_for 60 net_up || fail "no internet through the always-on VPN"
    clear_log
    cut I
    t0=$(date +%s)
    while [ $(( $(date +%s) - t0 )) -lt 200 ]; do http_get >/dev/null; done
    lockdown_holds() { has_log "Lockdown (Android blocks connections without the VPN): staying on"; }
    if ! vpn_up || ! lockdown_holds; then cut D; fail "under lockdown, protection ended or did not say it holds on"; fi
    has_log "Ending protection" && { cut D; fail "under lockdown, protection ended"; }
    say "lockdown, app's network cut for 200 s: protection stayed on and keeps trying ($(applog | grep -c 'Trying everything again') retries)"
    cut D
    wait_for 400 has_log "The way through works again" || fail "under lockdown, protection did not come back after the cut"
    wait_for 60 net_up || fail "no internet under lockdown after the cut"
    say "lockdown, cut gone: back by itself: $(http_get)"
    # The tunnel stops twice in a row under lockdown: everything is tried
    # again on its plan. A path check meanwhile (this app to the engine,
    # never through the tunnel) passes, and must not call that off.
    clear_log
    fault tunnel-stop
    wait_for 30 has_log "Tunnel started again" || fail "under lockdown, the tunnel did not start again"
    wait_for 60 net_up || fail "under lockdown, no internet after the tunnel restarted"
    fault tunnel-stop
    wait_for 30 has_log "Tunnel stopped unexpectedly, again; giving up" || fail "under lockdown, the second tunnel stop was not seen"
    wait_for 30 lockdown_holds || fail "under lockdown, protection did not hold on after the tunnel stopped twice"
    fault path-check
    wait_for 30 has_log "Path check (.*): through the engine to" || fail "no path check while the tunnel was down"
    wait_for 120 has_log "Trying everything again" || fail "under lockdown, a passing path check called off the retry: the tunnel was never started again"
    wait_for 90 net_up || fail "under lockdown, no internet after everything was started again"
    say "lockdown, tunnel stopped twice: a passing path check did not call off the retry; everything started again: $(http_get)"
    sh_ "settings delete secure always_on_vpn_app; settings delete secure always_on_vpn_lockdown" >/dev/null
    framework
    "$ADB" -s "$SERIAL" root >/dev/null 2>&1 || true; sleep 3; adb_ wait-for-device
    wait_for 60 boot_done || fail "adbd did not come back as root"
    # Android may start the service again by itself after the restart (it was
    # always-on, and is sticky): protection is switched off once it is up.
    sleep 20
    if vpn_up; then ctl stop; wait_for 30 tun_gone || fail "VPN still up after always-on was switched off"; fi
  fi
else
  say "no root on this image: the cut-network check is skipped"
fi

# ── the window: update source and privacy policy ─────────────────────────
# Debug builds log which updates the window offers each time it starts.
window() {
  # Off: while on, the counters change every second and uiautomator never
  # sees the window idle.
  if vpn_up; then ctl stop; wait_for 30 tun_gone || fail "protection did not go off before the window checks"; fi
  clear_log
  sh_ "am force-stop $PKG" >/dev/null
  sh_ "am start -W -n $PKG/.MainActivity" >/dev/null
  # After the always-on check, Android may still bring the VPN back by itself
  # once the app runs again: off once more, and the window to the front.
  sleep 6
  if vpn_up; then
    ctl stop
    wait_for 30 tun_gone || fail "protection did not go off before the window checks"
    sh_ "am start -W -n $PKG/.MainActivity" >/dev/null
  fi
  # Its first opening after the copy was installed over itself is an update:
  # What's new is shown, over everything a check looks for. Closed, as a
  # user would.
  if ui_has "What&apos;s new in\|What's new in"; then
    sh_ "input keyevent KEYCODE_BACK" >/dev/null; sleep 1
    say "What's new shown once after the update, closed"
  fi
}
# The links and Share logs are on the About tab, as on the desktop.
about_tab() { sh_ "am start -W -f 0x34000000 -n $PKG/.MainActivity --es me.codeshare.shroudly.TAB ABOUT" >/dev/null; sleep 2; }
# A phone proxy where nothing runs (a proxy app that has gone): the window
# says so, with a way to Wi-Fi settings.
sh_ "settings put global http_proxy 127.0.0.1:1" >/dev/null
window
wait_for 20 ui_has 'text="Leftover proxy in Wi-Fi settings"' || { sh_ "settings put global http_proxy :0" >/dev/null; fail "a phone proxy where nothing runs: the window did not say so"; }
sh_ "settings put global http_proxy :0" >/dev/null
sh_ "input keyevent KEYCODE_BACK" >/dev/null
say "a phone proxy where nothing runs (127.0.0.1:1): the window says so"
window
wait_for 20 has_log "Updates: GitHub" || fail "installed from a file, the window does not look for updates on GitHub"
about_tab
wait_for 40 ui_seek 'text="Release notes"' || fail "no GitHub releases link"
wait_for 40 ui_seek 'text="Privacy policy"' || fail "no privacy policy link"
say "installed from a file: updates from GitHub, links Release notes and Privacy policy"
adb_ install -r -i com.android.vending "$APK" >/dev/null || fail "install as Google Play failed"
say "installer now: $(sh_ "dumpsys package $PKG" | grep -m1 'installerPackageName=' | sed 's/^ *//')"
window
wait_for 20 has_log "Updates: Google Play" || fail "installed by Google Play, the window still looks for updates on GitHub"
about_tab
wait_for 40 ui_seek 'text="Source code on GitHub"' || fail "installed by Google Play, the window still links the GitHub releases"
ui_has 'text="Release notes"' && fail "installed by Google Play, the window still links the GitHub releases"
say "installed by Google Play: no GitHub update check, links the source code instead"
# "Share logs": the row is there; it says first who to send the log to and
# that it names the sites (with the choice to leave them out), then opens
# Android's share sheet.
wait_for 40 ui_seek 'text="Share logs"' || fail "no Share logs row"
sh_ "input tap $(ui_center 'text="Share logs"')" >/dev/null
# The dialog: its message, and the button that leaves the sites out (by id:
# a theme may show button text in capitals).
dialog_up() { ui_has 'resource-id="android:id/message"' && ui_has 'resource-id="android:id/button3"'; }
wait_for 20 dialog_up || fail "Share logs did not say who to send the log to first"
sh_ "input tap $(ui_center 'resource-id="android:id/button1"')" >/dev/null
chooser() { grep -qi 'chooser\|intentresolver\|ResolverActivity' <<<"$(sh_ "dumpsys window" | grep -i 'mCurrentFocus\|mFocusedApp')"; }
wait_for 20 chooser || fail "Share logs did not open the share sheet"
say "Share logs says who to send it to, then opens the share sheet"
sh_ "input keyevent KEYCODE_BACK" >/dev/null
sh_ "am force-stop $PKG" >/dev/null
# A long press on the Quick Settings tile (issue #35): Android opens the
# activity of the tile's package that takes QS_TILE_PREFERENCES, else App info.
tile_pref() { grep -q "$PKG/.HomeActivity\|$PKG/$PKG.HomeActivity\|$PKG/.MainActivity\|$PKG/$PKG.MainActivity" <<<"$(sh_ "cmd package query-activities --brief -a android.service.quicksettings.action.QS_TILE_PREFERENCES -p $PKG")"; }
tile_pref || fail "a long press on the tile would open App info: no activity for QS_TILE_PREFERENCES ($(sh_ "cmd package query-activities --brief -a android.service.quicksettings.action.QS_TILE_PREFERENCES -p $PKG" | tr '\n' ' '))"
# As SystemUI does it: the activity resolved in the tile's package, started by name.
tile_act="$(sh_ "cmd package query-activities --brief -a android.service.quicksettings.action.QS_TILE_PREFERENCES -p $PKG" | grep -o "$PKG/[A-Za-z0-9_.]*" | head -1)"
clear_log
sh_ "am start -W -a android.service.quicksettings.action.QS_TILE_PREFERENCES -n $tile_act" >/dev/null
wait_for 20 has_log "Updates: " || fail "the tile's long press did not open Shroudly's window ($tile_act)"
sh_ "am force-stop $PKG" >/dev/null
say "a long press on the Quick Settings tile opens Shroudly's window"

# ── a window that crashes as it opens (StartCrash, issue #165) ───────────
# Twice in a row: the next start shows the bare screen with what happened,
# and "Try again" there opens the window. Android's own "keeps stopping"
# dialogs are kept away meanwhile.
sh_ "settings put global hide_error_dialogs 1; am force-stop $PKG" >/dev/null
for _ in 1 2; do sh_ "am start -n $PKG/.MainActivity --es crash 1" >/dev/null; sleep 4; done
sh_ "am start -W -n $PKG/.MainActivity" >/dev/null
wait_for 20 ui_has 'start crash test' || fail "after two crashes at the start, the window does not say what happened"
ui_has 'text="Share logs"' || ui_has 'text="SHARE LOGS"' || fail "the start-crash screen has no Share logs"
sh_ "am force-stop $PKG; am start -W -n $PKG/.MainActivity" >/dev/null
wait_for 20 ui_has 'start crash test' || fail "the start-crash screen did not come again before Try again"
b="$(sh_ "cat /sdcard/ui.xml" | tr '>' '\n' | grep -i 'text="Try again"' | sed -n 's/.*bounds="\[\([0-9]*\),\([0-9]*\)\]\[\([0-9]*\),\([0-9]*\)\]".*/\1 \2 \3 \4/p' | head -1)"
[ -n "$b" ] || fail "the start-crash screen has no Try again"
read -r x1 y1 x2 y2 <<<"$b"
sh_ "input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))" >/dev/null
wait_for 20 eval '! ui_has "start crash test"' || fail "Try again did not open the window"
sh_ "settings delete global hide_error_dialogs" >/dev/null
say "two crashes at the start: what happened is shown and can be shared, and Try again opens the window"

# ── Screenshots for a layout review (take_shots) ──────────────────────────
if [ "${SHROUDLY_SHOTS:-0}" = 1 ]; then ctl start; sleep 8; take_shots; fi

# ── the APK people download (--release) ─────────────────────────────────
# Everything above is the debug build; what is released has been through R8
# (minified, resources shrunk), and nothing else opens it before a release
# (issue #165: a phone where the app closes as it opens). Signed here with a
# throwaway key: every page opened, in both looks, and it must stay up.
if [ -n "$RELEASE" ]; then
  tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
  ks="$OUT/release-test.jks"; rm -f "$ks"
  keytool -genkeypair -keystore "$ks" -storepass android -keypass android -alias t -keyalg RSA -keysize 2048 -validity 30 -dname CN=test >/dev/null 2>&1 || fail "no throwaway key for the release APK"
  "$tools/apksigner" sign --ks "$ks" --ks-pass pass:android --out "$OUT/release-test.apk" "$RELEASE" || fail "the release APK could not be signed"
  rm -f "$ks"
  adb_ uninstall "$PKG" >/dev/null 2>&1 || true
  adb_ install -g "$OUT/release-test.apk" >/dev/null || fail "the release APK did not install"
  adb_ logcat -b crash -c >/dev/null 2>&1 || true
  # Read whole first: grep -q on a pipe can end the writer early.
  for look in no yes; do
    sh_ "cmd uimode night $look" >/dev/null 2>&1 || true
    for t in PROTECTION ROUTES STATS LOGS ABOUT; do
      sh_ "am start -W -f 0x34000000 -n $PKG/.MainActivity --es me.codeshare.shroudly.TAB $t" >/dev/null; sleep 2
      ! crashed || { adb_ logcat -b crash -d | tail -40; fail "the release APK crashed on its $t page (night: $look)"; }
      [ -n "$(sh_ "pidof $PKG")" ] || fail "the release APK is not running after opening its $t page (night: $look)"
    done
    sh_ "am force-stop $PKG" >/dev/null
  done
  sh_ "cmd uimode night no" >/dev/null 2>&1 || true
  # The solid look too (glass is what a new install has; set here in the
  # app's own file, as root: these images allow it).
  prefs="/data/data/$PKG/shared_prefs/settings.xml"
  adb_ root >/dev/null 2>&1 || true; sleep 3; adb_ wait-for-device
  if [ "$(sh_ "id -u")" = 0 ] && grep -q '</map>' <<<"$(sh_ "cat $prefs")"; then
    # Written back into the same file: it stays the app's own.
    sh_ "am force-stop $PKG; sed '/name=\"look\"/d; s#</map>#<string name=\"look\">solid</string></map>#' $prefs > /data/local/tmp/s.xml; cat /data/local/tmp/s.xml > $prefs; rm /data/local/tmp/s.xml" >/dev/null
    grep -q '"look">solid' <<<"$(sh_ "cat $prefs")" || fail "the solid look could not be set: $(sh_ "cat $prefs" | head -5)"
    for t in PROTECTION ROUTES STATS LOGS ABOUT; do
      sh_ "am start -W -f 0x34000000 -n $PKG/.MainActivity --es me.codeshare.shroudly.TAB $t" >/dev/null; sleep 2
      ! crashed || { adb_ logcat -b crash -d | tail -40; fail "the release APK crashed on its $t page in the solid look"; }
      [ -n "$(sh_ "pidof $PKG")" ] || fail "the release APK is not running after opening its $t page in the solid look"
    done
    say "the release APK in the solid look: every page opens"
  else
    say "the release APK in the solid look: not tried (this image gives no root, or no settings file yet)"
  fi
  rm -f "$OUT/release-test.apk"
  say "the release APK opens and stays up on every page, light and dark"
fi

say "PASSED ($ABI, API $API)"
