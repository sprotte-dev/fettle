#!/bin/bash
# Builds Fettle and puts it into /Applications, together with the command-line program.
set -euo pipefail
cd "$(dirname "$0")/.."

app=/Applications/Fettle.app
export FETTLE_APP_ID=dev.sprotte.fettle

if pgrep -f "^$app/" >/dev/null; then
  echo "Fettle is open. Quit it and run this again." >&2
  exit 1
fi

bun install --frozen-lockfile
bunx tauri build --bundles app
cargo install --locked --path crates/fettle-cli

# The old version stays until the new one is complete.
new=$app.new
rm -rf "$new"
ditto target/release/bundle/macos/Fettle.app "$new"
rm -rf "$app"
mv "$new" "$app"
echo "Installed $app"
