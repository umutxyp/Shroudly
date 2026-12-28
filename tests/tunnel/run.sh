#!/bin/bash
#
# The tunnel the Android and Apple apps carry (hev-socks5-tunnel at its pin)
# built for this Mac with the address sanitizer, and three tests run on it:
# closed-both-ways.py, what most of the crashes Google Play reported were
# (TIME-WAIT is shortened to two seconds with TCP_MSL, the sanitizer leaves
# the stacks alone, the tunnel's coroutines move them), quiet-udp.py, a game
# that says nothing while it loads, with the timeouts the apps set, and
# note.py, what the Android app's build says before each session (hev_note.c).
#
#   tests/tunnel/run.sh [source folder]     (default: the Apple app's copy)

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
src="$(cd "${1:-$here/../../apple/third_party/hev-socks5-tunnel}" && pwd)"

# hev's own defaults, as they were when somebody last read them. A new one, or
# a changed one, is a setting nobody of us chose: 2.21 brought a ten-second
# limit for new UDP sessions beside the one we set, and games lost their
# server. Read what it does, set it in both TunnelConfig files if need be,
# then put the new line in defaults.txt.
if ! sed -n '/^hev_config_reset/,/^}/p' "$src/src/hev-config.c" | tr -d '\n' | tr ';{' '\n\n' | sed -E 's/[[:space:]]+/ /g; s/^ //' \
     | grep -E '^[a-z0-9_]+ = ' | diff "$here/defaults.txt" -; then
  echo "tunnel: hev's defaults are not the ones in tests/tunnel/defaults.txt (above: < as read, > now)"; exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

(cd "$src" && tar --exclude .git -cf - .) | tar -xf - -C "$work"
flags="-g -O1 -fno-omit-frame-pointer -fsanitize=address -mllvm -asan-stack=0"
make -s -j4 -C "$work" PP=clang CC=clang REV_ID=test CFLAGS="$flags -DTCP_MSL=1000UL" LFLAGS="-fsanitize=address" static > "$work/build.log" 2>&1 \
  || { tail -20 "$work/build.log"; exit 1; }
clang -g -fsanitize=address -I"$work/src" "$here/tunnel.c" "$work/bin/libhev-socks5-tunnel.a" \
  "$work/third-part/lwip/bin/liblwip.a" "$work/third-part/yaml/bin/libyaml.a" \
  "$work/third-part/hev-task-system/bin/libhev-task-system.a" -o "$work/tunnel"

# The Android app's: hev_note.c in the place of hev-socks5-session.c, as its
# Android.mk has it.
clang -c $flags -DTCP_MSL=1000UL -I"$work/src" -I"$work/src/misc" -I"$work/src/core/include" -I"$work/third-part/yaml/include" \
  -I"$work/third-part/lwip/src/include" -I"$work/third-part/lwip/src/ports/include" -I"$work/third-part/hev-task-system/include" \
  "$here/../../android/app/src/main/cpp/hev_note.c" -o "$work/hev_note.o"
cp "$work/bin/libhev-socks5-tunnel.a" "$work/noted.a"
ar d "$work/noted.a" hev-socks5-session.o
clang -g -fsanitize=address -I"$work/src" "$here/tunnel.c" "$work/hev_note.o" "$work/noted.a" \
  "$work/third-part/lwip/bin/liblwip.a" "$work/third-part/yaml/bin/libyaml.a" \
  "$work/third-part/hev-task-system/bin/libhev-task-system.a" -o "$work/noted"

# Both ways the server can end, at the same time.
cd "$work"
python3 "$here/closed-both-ways.py" "$work/tunnel" late > late.txt 2>&1 & late=$!
python3 "$here/closed-both-ways.py" "$work/tunnel" reset > reset.txt 2>&1 & reset=$!
# The apps' own lines for it, both apps' (a constant's name -> its value).
quiets=()
for f in android/app/src/main/java/me/codeshare/shroudly/TunnelConfig.kt apple/Shared/TunnelConfig.swift; do
  f="$here/../../$f"; m="quiet-$(basename "$f")"
  ms="$(sed -nE 's/.*(UDP_IDLE_MS|udpIdleMs) = ([0-9_]+).*/\2/p' "$f" | tr -d _)"
  lines=()
  while IFS= read -r l; do lines+=("$l"); done < <(sed -nE "s/^[ |]*(udp-[a-z-]+-timeout): .*(UDP_IDLE_MS|udpIdleMs).*/\1: $ms/p" "$f")
  python3 "$here/quiet-udp.py" "$work/tunnel" 14 "${lines[@]}" > "$m.txt" 2>&1 & quiets+=("$!:$m")
done
python3 "$here/note.py" "$work/noted" > note.txt 2>&1 & note=$!
bad=0
wait "$note" || bad=1
wait "$late" || bad=1
wait "$reset" || bad=1
for q in "${quiets[@]}"; do wait "${q%%:*}" || bad=1; done
for m in note late reset "${quiets[@]#*:}"; do echo "── $m"; cat "$m.txt"; done
[ "$bad" = 0 ] && echo "tunnel: 5 passed"
exit "$bad"
