#!/usr/bin/env bash
# PROTOTYPE, throwaway: `pnpm proto:words`. Starts the app on a copy of your profile, so your own app can stay open.
# Clips come from your Fireshare; edits, reviewed marks and "is reviewing" reports are never sent (src/proto/smallWords/guard.ts).
set -euo pipefail
cd "$(dirname "$0")/.."
app=de.steamreplay.app
copy="$HOME/.cache/steamreplay-proto-words"
if ss -ltnH 'sport = :1420' | grep -q .; then echo "Port 1420 is in use: another dev server or UI check is running." >&2; exit 1; fi
if [ ! -d "$copy/data/$app" ]; then
  mkdir -p "$copy/data" "$copy/cache/$app"; chmod 700 "$copy"
  cp -r --reflink=auto "$HOME/.local/share/$app" "$copy/data/"
  cp -r --reflink=auto "$HOME/.cache/$app/steamreplay" "$copy/cache/$app/"
fi
node_modules/.bin/vite & vite=$!
trap 'kill $vite 2>/dev/null || true' EXIT
until ss -ltnH 'sport = :1420' | grep -q .; do sleep 0.2; done
XDG_DATA_HOME="$copy/data" XDG_CACHE_HOME="$copy/cache" src-tauri/target/debug/steamreplay
