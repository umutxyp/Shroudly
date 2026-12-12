# Tor Expert Bundles for Shroudly

The Tor Project's own Tor Expert Bundles, unchanged, as `<version>/<file>`.
Shroudly fetches Tor from here (raw.githubusercontent.com) when github.com and
torproject.org cannot be reached, and uses a file only if its SHA-256 matches
the one pinned in `electron/tor-files.js` (taken from the Tor Project's signed
list). Made by `scripts/tor-files-branch.sh` on the main branch.
