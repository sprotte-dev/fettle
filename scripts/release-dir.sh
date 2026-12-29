#!/bin/bash
# Tauri runs Cargo from src-tauri, which matters for a relative CARGO_TARGET_DIR.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
cargo metadata --locked --format-version 1 --no-deps |
  bun -e 'console.log((await Bun.stdin.json()).target_directory + "/release")'
