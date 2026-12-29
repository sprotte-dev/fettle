#!/bin/bash
# Prints what CHANGELOG.md says about a version.
set -euo pipefail
cd "$(dirname "$0")/.."

notes=$(awk -v heading="## $1" '/^## /{found = $0 == heading; next} found' CHANGELOG.md)
if [[ -z $notes ]]; then
  echo "CHANGELOG.md says nothing about $1." >&2
  exit 1
fi
echo "$notes"
