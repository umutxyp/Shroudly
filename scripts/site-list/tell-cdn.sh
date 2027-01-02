#!/usr/bin/env bash
# tell-cdn.sh <folder> <file>...: jsDelivr, the phones' second address for the
# site-list branch, keeps a file for 12 hours unless it is told to fetch it
# again. Told right after a push it fetches the old one once more (GitHub's
# own copies are some minutes behind) and keeps that: so it is told until it
# gives out the file as it is in <folder>, for eight minutes at most. Never a
# failure: the first address has the new file already.
dir=$1; shift
at="umutxyp/Shroudly@site-list"
cdn=${CDN:-https://cdn.jsdelivr.net/gh/$at}; purge=${PURGE:-https://purge.jsdelivr.net/gh/$at}
for f in "$@"; do
  [ -f "$dir/$f" ] || continue
  for try in $(seq "${TRIES:-16}"); do
    if curl -fsS --max-time 30 "$cdn/$f" 2>/dev/null | cmp -s - "$dir/$f"; then echo "jsDelivr has the new $f."; continue 2; fi
    curl -fsS --max-time 30 -o /dev/null "$purge/$f" 2>/dev/null || true
    sleep "${WAIT:-30}"
  done
  echo "::notice::jsDelivr still gives out another $f than the branch's."
done
exit 0
