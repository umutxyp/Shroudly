#!/bin/bash
# Signs the Tauri build's .app as a whole, the way electron-builder signed
# the Electron one: every program inside it first (Node.js, the engines,
# the Snowflake proxy, under Contents/Resources, which Tauri's bundler
# leaves as it found them), then the shell, then the bundle, so that
# `codesign --verify --deep --strict` passes. That is the check every
# copy's updater makes before it swaps the app (electron/updater.js
# macSwapScript, 2.6.95's included): an app that fails it is never
# installed.
#   MAC_SIGN_IDENTITY="Developer ID Application: …" bash scripts/mac-sign.sh Shroudly.app
# With no identity (or "-"): signed ad hoc. With a Developer ID: the
# hardened runtime and a secure timestamp, ready for notarization
# (scripts/mac-notarize.sh), and the JIT exception Node.js needs
# (tauri/entitlements.plist).
set -euo pipefail

APP="${1:?usage: mac-sign.sh APP}"
ID="${MAC_SIGN_IDENTITY:--}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENT="$ROOT/tauri/entitlements.plist"
[ -d "$APP/Contents/MacOS" ] || { echo "not an app bundle: $APP" >&2; exit 1; }

opts=(--force --sign "$ID")
if [ "$ID" != "-" ]; then
  opts+=(--options runtime --timestamp)
  [ -n "${MAC_KEYCHAIN:-}" ] && opts+=(--keychain "$MAC_KEYCHAIN")
fi

# Every Mach-O program or library inside, deepest first.
n=0
while IFS= read -r -d '' f; do
  if file -b "$f" | grep -q 'Mach-O'; then
    codesign "${opts[@]}" --entitlements "$ENT" "$f"
    n=$((n + 1))
  fi
done < <(find "$APP/Contents/Resources" "$APP/Contents/Frameworks" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.node' -o -name '*.so' \) -print0 2>/dev/null | sort -rz)
echo "signed $n programs inside"

codesign "${opts[@]}" --entitlements "$ENT" "$APP/Contents/MacOS/Shroudly"
codesign "${opts[@]}" --entitlements "$ENT" "$APP"
codesign --verify --deep --strict --verbose=1 "$APP"
echo "signed $APP ($([ "$ID" = - ] && echo 'ad hoc' || echo "$ID"))"
