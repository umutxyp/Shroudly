#!/bin/bash
#
# The tunnel the Android and Apple apps carry (hev-socks5-tunnel at its pin)
# built for this Mac with the address sanitizer, and closed-both-ways.py run
# on it: what most of the crashes Google Play reported were. TIME-WAIT is
# shortened to two seconds (TCP_MSL), the sanitizer leaves the stacks alone
# (the tunnel's coroutines move them).
#
#   tests/tunnel/run.sh [source folder]     (default: the Apple app's copy)

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
src="$(cd "${1:-$here/../../apple/third_party/hev-socks5-tunnel}" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

(cd "$src" && tar --exclude .git -cf - .) | tar -xf - -C "$work"
flags="-g -O1 -fno-omit-frame-pointer -fsanitize=address -mllvm -asan-stack=0"
make -s -j4 -C "$work" PP=clang CC=clang REV_ID=test CFLAGS="$flags -DTCP_MSL=1000UL" LFLAGS="-fsanitize=address" static > "$work/build.log" 2>&1 \
  || { tail -20 "$work/build.log"; exit 1; }
clang -g -fsanitize=address -I"$work/src" "$here/tunnel.c" "$work/bin/libhev-socks5-tunnel.a" \
  "$work/third-part/lwip/bin/liblwip.a" "$work/third-part/yaml/bin/libyaml.a" \
  "$work/third-part/hev-task-system/bin/libhev-task-system.a" -o "$work/tunnel"

# Both ways the server can end, at the same time.
cd "$work"
python3 "$here/closed-both-ways.py" "$work/tunnel" late > late.txt 2>&1 & late=$!
python3 "$here/closed-both-ways.py" "$work/tunnel" reset > reset.txt 2>&1 & reset=$!
bad=0
wait "$late" || bad=1
wait "$reset" || bad=1
for m in late reset; do echo "── $m"; cat "$m.txt"; done
[ "$bad" = 0 ] && echo "tunnel: 2 passed"
exit "$bad"
