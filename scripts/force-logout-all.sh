#!/usr/bin/env bash
set -Eeuo pipefail

if [ "$#" -ne 1 ] || [ "$1" != "--confirm-force-logout-all" ]; then
  echo "Usage: scripts/force-logout-all.sh --confirm-force-logout-all" >&2
  exit 2
fi

exec corepack pnpm --filter @uneventful/api run security:force-logout-all -- --confirm-force-logout-all
