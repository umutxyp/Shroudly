#!/bin/bash
# Sends the signed .app (scripts/mac-sign.sh, with a Developer ID) to Apple's
# notary service, waits for it, and staples the ticket to the app, so the
# first start shows no "unidentified developer" even offline.
#   ASC_KEY_PATH=AuthKey.p8 ASC_KEY_ID=… ASC_ISSUER_ID=… bash scripts/mac-notarize.sh Shroudly.app
set -euo pipefail
APP="${1:?usage: mac-notarize.sh APP}"
: "${ASC_KEY_PATH:?}" "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
ditto -c -k --keepParent "$APP" "$T/app.zip"
out=$(xcrun notarytool submit "$T/app.zip" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" --wait --timeout 45m --output-format json)
echo "$out"
id=$(printf '%s' "$out" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))')
status=$(printf '%s' "$out" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))')
if [ "$status" != Accepted ]; then
  [ -n "$id" ] && xcrun notarytool log "$id" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" || true
  echo "notarization: $status" >&2
  exit 1
fi
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose "$APP"
echo "notarized and stapled: $APP"
