#!/usr/bin/env bash
# Put the pinned Tor Expert Bundles (electron/tor-files.js) into the
# tor-files branch, as <version>/<file>, so that the computers can fetch Tor
# from raw.githubusercontent.com where github.com and torproject.org are cut
# by address (#123). The files come from this repository's tor-<version>
# release and are checked against the pinned SHA-256 before anything is
# committed. Run from the repository root after pinning a new version:
#   bash scripts/tor-files-branch.sh            (commits and pushes)
#   bash scripts/tor-files-branch.sh --dry-run  (checks only)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
DRY=${1:-}
VER=$(node -p "require('./electron/tor-files').VERSION")
WORK=$(mktemp -d)
trap 'git worktree remove --force "$WORK/branch" >/dev/null 2>&1 || true; git branch -D tor-files >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# Only the computers' bundles: the phones carry Tor inside the app.
BUNDLES=$(node -p "[...new Set(Object.values(require('./electron/tor-files').DESKTOP).map((d) => d.bundle))].join(' ')")
mkdir -p "$WORK/files"
for b in $BUNDLES; do
  f=$(node -p "require('./electron/tor-files').fileName('$b')")
  want=$(node -p "require('./electron/tor-files').SHA256['$b']")
  gh release download "tor-$VER" -R umutxyp/Shroudly -p "$f" -D "$WORK/files" --clobber
  got=$(shasum -a 256 "$WORK/files/$f" | cut -d' ' -f1)
  if [ "$got" != "$want" ]; then echo "SHA-256 differs for $f: $got, pinned $want" >&2; exit 1; fi
  echo "ok $f"
done
[ "$DRY" = "--dry-run" ] && { echo "dry run: nothing committed"; exit 0; }

if git ls-remote --exit-code --heads origin tor-files >/dev/null; then
  git fetch -q origin tor-files
  git worktree add -q "$WORK/branch" FETCH_HEAD
else
  # A branch of its own, with none of the app's files (git 2.42+).
  git worktree add -q --orphan -b tor-files "$WORK/branch"
fi
cd "$WORK/branch"
mkdir -p "$VER"
cp "$WORK/files/"* "$VER/"
cat > README.md <<'EOF'
# Tor Expert Bundles for Shroudly

The Tor Project's own Tor Expert Bundles, unchanged, as `<version>/<file>`.
Shroudly fetches Tor from here (raw.githubusercontent.com) when github.com and
torproject.org cannot be reached, and uses a file only if its SHA-256 matches
the one pinned in `electron/tor-files.js` (taken from the Tor Project's signed
list). Made by `scripts/tor-files-branch.sh` on the main branch.
EOF
git add -A
git commit -qm "Tor Expert Bundles $VER (pinned SHA-256 checked)"
git push -q origin HEAD:refs/heads/tor-files
echo "pushed tor-files with $VER"
