#!/usr/bin/env bash
set -euo pipefail

mountpoint=${1:?missing disk image mount point}

for attempt in 1 2 3 4 5; do
  if output=$(LC_ALL=C hdiutil detach "$mountpoint" 2>&1); then
    printf '%s\n' "$output"
    exit 0
  else
    status=$?
  fi
  printf 'hdiutil detach (attempt %s/5): %s\n' "$attempt" "$output" >&2
  case "$output" in
    *"Resource busy"*) ;;
    *) exit "$status" ;;
  esac
  if [ "$attempt" -lt 5 ]; then sleep 2; fi
done

hdiutil info >&2 || true
lsof +f -- "$mountpoint" >&2 || true
# CI mounted this image read-only. Only force detach after all busy retries.
hdiutil detach -force "$mountpoint"
