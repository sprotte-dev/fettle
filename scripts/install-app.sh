#!/bin/bash
# Builds Fettle and puts it into /Applications, together with the command-line program.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/signature.sh

app=/Applications/Fettle.app
cli=${CARGO_INSTALL_ROOT:-${CARGO_HOME:-$HOME/.cargo}}/bin/fettle-cli
export FETTLE_APP_ID=dev.sprotte.fettle

if pgrep -f "^$app/" >/dev/null; then
  echo "Fettle is open. Quit it and run this again." >&2
  exit 1
fi

bun install --frozen-lockfile
bunx tauri build --bundles app
release=$(scripts/release-dir.sh)

# The old version stays until the new one is complete.
new=$app.new
rm -rf "$new"
ditto "$release/bundle/macos/Fettle.app" "$new"
cargo install --locked --path crates/fettle-cli
if has_certificate; then
  sign "$FETTLE_APP_ID" "$new"
  sign "$FETTLE_APP_ID.cli" "$cli"
fi
rm -rf "$app"
mv "$new" "$app"
echo "Installed $app"

# With the certificate, macOS still knows the app that may read the login. It also keeps the hash of
# every program that may, which only the owner of the Keychain can change.
if has_certificate && security find-generic-password -s "$FETTLE_APP_ID" -a jira >/dev/null 2>&1; then
  echo "Enter the password of your Mac, so that the new version can read your Jira login."
  security set-generic-password-partition-list -s "$FETTLE_APP_ID" -a jira \
    -S "$(partition_of "$app"),$(partition_of "$cli")" >/dev/null ||
    echo "That did not work. macOS asks when Fettle needs the login: choose \"Always Allow\"."
fi
