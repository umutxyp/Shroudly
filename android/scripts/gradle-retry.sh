#!/usr/bin/env bash
# ./gradlew with its arguments, tried again (up to three times, a little
# apart) only when a download failed: a CI runner sometimes cannot fetch a
# plugin Maven Central has ("Plugin [id: 'org.jetbrains.kotlin.android',
# version: '2.4.20'] was not found", Tests and Android weekly, 2026-12-22).
# Any other failure ends at once, as before. Run from android/.
set -uo pipefail
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
# A retry also refreshes dependencies: Gradle keeps a failed lookup as
# "missing" for a day, and the runner's restored Gradle cache carried that
# into every later run, so each try failed the same way without asking again.
for i in 1 2 3; do
  if [ "$i" = 1 ]; then ./gradlew "$@" 2>&1 | tee "$log"; else ./gradlew --refresh-dependencies "$@" 2>&1 | tee "$log"; fi
  code=${PIPESTATUS[0]}
  [ "$code" = 0 ] && exit 0
  if ! grep -qE "Could not resolve|could not resolve plugin artifact|was not found in any of the following sources|Could not (GET|HEAD) '|Read timed out|Connection reset|status code 429|Received status code 5[0-9][0-9]" "$log"; then
    exit "$code"
  fi
  [ "$i" = 3 ] && exit "$code"
  echo "gradle-retry: a download failed (try $i); again in $((i * 30)) s" >&2
  sleep $((i * 30))
done
