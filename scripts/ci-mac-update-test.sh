#!/bin/bash
# The Tauri build's macOS files, checked as users and the updater meet them:
#   1. the disk image opens and holds Shroudly.app for this processor, with
#      its engine, Node.js and the Snowflake proxy inside;
#   2. the update zip is the one latest-mac.yml names, with its size and
#      sha512, and its app passes the signature check the updater makes;
#   3. an Electron app of the last Electron release (2.6.95) swapped for it
#      by the updater's own swap script (electron/updater.js macSwapScript,
#      the same in 2.6.95), as it does once the old app has quit: the app in
#      place is the Tauri build, and it starts (tests/e2e/tauri.test.js).
#   bash scripts/ci-mac-update-test.sh arm64|x64 arm64|x86_64
# The files are in dist/ (tauri.yml's artifact).
set -euo pipefail

ARCH="${1:-arm64}"; LIPO="${2:-arm64}"
OLD="${SHROUDLY_OLD_VERSION:-2.6.95}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok  $*"; }

DMG=$(ls "$DIST"/*-macOS-"$ARCH".dmg 2>/dev/null | head -n 1)
ZIP=$(ls "$DIST"/*-macOS-"$ARCH".zip 2>/dev/null | head -n 1)
FEED="$DIST/latest-mac.yml"
[ -f "$DMG" ] || fail "no $ARCH disk image in dist/ ($(ls "$DIST" | tr '\n' ' '))"
[ -f "$ZIP" ] || fail "no $ARCH zip in dist/"
[ -f "$FEED" ] || fail "no latest-mac.yml in dist/"

T=$(mktemp -d)
MNT="$T/mnt"
cleanup() { hdiutil detach "$MNT" -quiet -force 2>/dev/null || true; pkill -f "$T/Applications/Shroudly.app" 2>/dev/null || true; rm -rf "$T"; }
trap cleanup EXIT

# The app inside an app bundle, as Tauri's bundler lays it out.
check_app() {
  local app="$1" what="$2"
  [ -d "$app" ] || fail "$what: no Shroudly.app"
  local bin="$app/Contents/MacOS/Shroudly"
  [ -x "$bin" ] || fail "$what: no Contents/MacOS/Shroudly"
  local archs; archs=$(lipo -archs "$bin")
  [ "$archs" = "$LIPO" ] || fail "$what: the shell is for '$archs', not $LIPO"
  local res="$app/Contents/Resources"
  for f in "node/shroudly-node" "app.asar.unpacked/electron/tools/core/darwin-$ARCH/shroudly-core" \
           "app.asar.unpacked/electron/tools/snowflake/darwin-$ARCH/shroudly-snowflake" "app.asar.unpacked/electron/main.js"; do
    [ -e "$res/$f" ] || fail "$what: $f missing"
  done
  for f in "node/shroudly-node" "app.asar.unpacked/electron/tools/core/darwin-$ARCH/shroudly-core" "app.asar.unpacked/electron/tools/snowflake/darwin-$ARCH/shroudly-snowflake"; do
    archs=$(lipo -archs "$res/$f")
    [ "$archs" = "$LIPO" ] || fail "$what: $f is for '$archs', not $LIPO"
  done
  [ ! -e "$app/Contents/Frameworks/Electron Framework.framework" ] || fail "$what: Electron's framework is in it"
}

# 1. The disk image.
mkdir -p "$MNT"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MNT" -quiet || fail "the disk image does not open"
check_app "$MNT/Shroudly.app" "disk image"
[ -L "$MNT/Applications" ] || fail "disk image: no Applications link to drag the app onto"
hdiutil detach "$MNT" -quiet
ok "disk image: Shroudly.app for $LIPO with its engine, Node.js and Snowflake proxy; the Applications link"

# 2. The update zip as the updater meets it: named by the feed, its size and
#    sha512 those the feed gives, its app's signature intact.
NAME=$(basename "$ZIP")
node - "$FEED" "$ZIP" "$NAME" <<'EOF' || fail "latest-mac.yml does not match the zip"
const fs = require('fs'); const crypto = require('crypto');
const [feed, zip, name] = process.argv.slice(2);
const text = fs.readFileSync(feed, 'utf8');
const lines = text.split(/\r?\n/);
const i = lines.findIndex((l) => l.trim() === `- url: ${name}`);
if (i < 0) { console.error(`${name} is not in the feed:\n${text}`); process.exit(1); }
const field = (k) => { for (let j = i + 1; j < lines.length && !/^\s*- url:/.test(lines[j]); j++) { const m = new RegExp(`^\\s+${k}: (.+)$`).exec(lines[j]); if (m) return m[1].trim(); } return null; };
const sha = crypto.createHash('sha512').update(fs.readFileSync(zip)).digest('base64');
const size = fs.statSync(zip).size;
if (field('sha512') !== sha) { console.error(`sha512: feed ${field('sha512')}, file ${sha}`); process.exit(1); }
if (Number(field('size')) !== size) { console.error(`size: feed ${field('size')}, file ${size}`); process.exit(1); }
const version = /^version: (.+)$/m.exec(text)[1].trim();
if (!name.includes(`-${version}-`)) { console.error(`feed version ${version}, file ${name}`); process.exit(1); }
console.log(`ok  latest-mac.yml names ${name}: size ${size}, sha512 as the file's (version ${version})`);
EOF
mkdir -p "$T/z"
ditto -x -k "$ZIP" "$T/z"
codesign --verify --deep --strict "$T/z/Shroudly.app" || fail "the zip's app fails the updater's signature check"
check_app "$T/z/Shroudly.app" "update zip"
ok "update zip: its app passes codesign --verify --deep --strict"
# Signed with the Developer ID (tauri.yml, once its secrets are set): the
# packing kept Apple's notarization ticket, and a copy downloaded with a
# browser (quarantined) opens with no "cannot be verified" warning.
SIG=$(codesign -dv --verbose=2 "$T/z/Shroudly.app" 2>&1)
if grep -q '^Authority=Developer ID Application:' <<<"$SIG"; then
  grep -q 'flags=0x10000(runtime)' <<<"$SIG" || fail "the Developer ID copy is not on the hardened runtime"
  xcrun stapler validate "$T/z/Shroudly.app" >/dev/null || fail "the zip's app lost its notarization ticket"
  xattr -w com.apple.quarantine "0081;00000000;Chrome;" "$T/z/Shroudly.app"
  GK=$(spctl -a -vvv -t exec "$T/z/Shroudly.app" 2>&1 || true)
  grep -q 'source=Notarized Developer ID' <<<"$GK" || fail "Gatekeeper does not accept the downloaded copy: $GK"
  xattr -d com.apple.quarantine "$T/z/Shroudly.app"
  ok "update zip: Developer ID, hardened runtime, notarized and stapled; Gatekeeper accepts it downloaded"
else
  echo "    (signed ad hoc: no Developer ID secrets in this build)"
fi

# 3. The last Electron release, as installed, swapped for it.
mkdir -p "$T/Applications" "$T/dl"
curl -fsSL --retry 3 -o "$T/dl/old.zip" "https://github.com/umutxyp/Shroudly/releases/download/v$OLD/Shroudly-$OLD-macOS-$ARCH.zip"
ditto -x -k "$T/dl/old.zip" "$T/Applications"
APP="$T/Applications/Shroudly.app"
[ -e "$APP/Contents/Frameworks/Electron Framework.framework" ] || fail "$OLD is not the Electron build"
ok "$OLD (Electron) in place: $APP"

# The swap script as the updater writes it (into its download folder, with
# the verified zip beside it), given the old app's pid: here a process that
# ends a moment later, as the app does once it has started the script.
DL="$T/updater"; mkdir -p "$DL"; cp "$ZIP" "$DL/update.zip"
node -e '
const Module = require("module"); const load = Module._load;
Module._load = function (r, ...a) { return r === "electron" ? { app: { getVersion: () => "0.0.0", getPath: () => "/tmp", on() {}, once() {} } } : load.call(this, r, ...a); };
process.stdout.write(require(process.argv[1]).macSwapScript());
' "$ROOT/electron/updater.js" > "$DL/install.sh"
sleep 3 & OLDPID=$!
/bin/sh "$DL/install.sh" "$OLDPID" "$DL/update.zip" "$DL" "$APP" 0 "$T/failed" "new" "" || fail "the swap script failed: $(cat "$T/failed" 2>/dev/null)"
[ ! -e "$T/failed" ] || fail "the swap script noted a failure: $(cat "$T/failed")"
[ ! -e "$DL" ] || fail "the swap script left its download folder"
[ ! -e "$APP.old" ] || fail "the old app was left beside it"
check_app "$APP" "swapped app"
codesign --verify --deep --strict "$APP" || fail "the swapped app's signature"
ok "the updater's swap script put the Tauri build in the old app's place"

# The same with an administrator's rights, as an app in a folder the user
# cannot write to is updated (updater.js _macSwapAsAdmin: the script given as a
# text, run as root). It works in root's own folder and leaves nothing there.
if sudo -n true 2>/dev/null; then
  mkdir -p "$T/admin/Applications" "$T/admin/dl"; ditto -x -k "$T/dl/old.zip" "$T/admin/Applications"
  cp "$ZIP" "$T/admin/dl/update.zip"; ADMIN="$T/admin/Applications/Shroudly.app"
  SWAP="$(node -e '
const Module = require("module"); const load = Module._load;
Module._load = function (r, ...a) { return r === "electron" ? { app: { getVersion: () => "0.0.0", getPath: () => "/tmp", on() {}, once() {} } } : load.call(this, r, ...a); };
process.stdout.write(require(process.argv[1]).macSwapScript());
' "$ROOT/electron/updater.js")"
  SUM="$(shasum -a 512 "$ZIP" | cut -c1-128)"
  sudo -n /bin/sh -c "$SWAP" shroudly-update 999999 "$T/admin/dl/update.zip" "$T/admin/dl" "$ADMIN" 0 "$T/admin/failed" "new" "$(id -u)" "$SUM" || fail "the swap script as root failed: $(cat "$T/admin/failed" 2>/dev/null)"
  [ ! -e "$T/admin/failed" ] && [ ! -e "$T/admin/dl" ] && [ ! -e "$ADMIN.old" ] || fail "the swap script as root left something behind"
  [ -z "$(sudo -n find /private/var/root -maxdepth 1 -name 'shroudly-update.*' 2>/dev/null)" ] || fail "the swap script as root left its folder"
  codesign --verify --deep --strict "$ADMIN" || fail "the app swapped as root: its signature"
  # Another file than the one named: the app stays, and the user's note says so.
  mkdir -p "$T/admin/dl"; cp "$ZIP" "$T/admin/dl/update.zip"; echo x >> "$T/admin/dl/update.zip"
  sudo -n /bin/sh -c "$SWAP" shroudly-update 999999 "$T/admin/dl/update.zip" "$T/admin/dl" "$ADMIN" 0 "$T/admin/failed" "new" "$(id -u)" "$SUM" && fail "a changed zip was installed as root"
  [ "$(cat "$T/admin/failed")" = "new damaged" ] && [ -O "$T/admin/failed" ] && codesign --verify --deep --strict "$ADMIN" || fail "a changed zip as root: $(cat "$T/admin/failed" 2>/dev/null)"
  sudo -n rm -rf "$T/admin"
  ok "the same as root: in a folder of root's own, and a changed zip is not installed"
fi

# It starts, on this processor, as a computer starts it.
SHROUDLY_TAURI_BIN="$APP/Contents/MacOS/Shroudly" node "$ROOT/tests/e2e/tauri.test.js" || {
  echo "--- the swapped app as it is now ---"
  ls -la "$APP/Contents" "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Resources/node" 2>&1 | head -n 80
  fail "the swapped app does not start as it should"
}
echo "== macOS $ARCH: disk image, update zip, and $OLD (Electron) swapped for the Tauri build"
