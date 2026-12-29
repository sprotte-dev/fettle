#!/bin/bash
# Takes the screenshots in site/shots. Needs agent-browser and `bun site/serve.ts`.
set -euo pipefail
cd "$(dirname "$0")/.."
base=${1:-http://localhost:4600}
mkdir -p shots

# Everything in one browser of its own, so that several can work at once.
shots() {
  local theme=$1 part=$2
  browser() { agent-browser --session "fettle-shots-$theme-$part" "$@" >/dev/null; }
  # shot NAME ADDRESS [KEYS...] where KEYS are pressed one after the other
  shot() {
    local name=$1 address=$2
    shift 2
    browser open "$base/app/?now=2026-12-28T16:04&theme=$theme$address"
    browser wait 500
    for key in "$@"; do
      case $key in
        type:*) browser keyboard type "${key#type:}" ;;
        *) browser press "$key" ;;
      esac
      browser wait 350
    done
    # Otherwise, a crash would only be an empty picture.
    local errors
    errors=$(agent-browser --session "fettle-shots-$theme-$part" errors 2>/dev/null)
    [[ -z $errors ]] || { echo "$name-$theme: $errors" >&2; exit 1; }
    browser screenshot "$PWD/shots/$name-$theme.png"
  }
  browser set viewport 1200 760 2
  if [[ $part == 1 ]]; then
    shot list ""
    shot issue "&open=SHOP-142"
    shot board "&list=Shop%20sprint"
    shot search "" Meta+k "type:kettle"
    shot status "&open=SHOP-142" s
    shot due "&open=SHOP-142" d "type:in 2 weeks"
    shot writing "&open=SHOP-142" c "type:The note **stays** now. I have tried it with" Enter \
      "type:- a declined card" Enter "type:a basket that was restored" Enter Enter "type:@ida" Enter "type:can you check the email?"
  else
    shot create "" n "type:Warn before the tea gets too strong"
    shot filter "&list=Online%20shop" f
    shot offline "&list=Shop%20sprint&offline" ArrowRight Shift+ArrowRight ArrowDown
    shot conflict "&list=Shop%20sprint&conflict"
    browser set viewport 600 760 2
    shot narrow-list ""
    shot narrow-issue "&open=SHOP-142"
  fi
  browser close
}

running=()
for theme in light dark; do
  for part in 1 2; do shots $theme $part & running+=($!); done
done
for one in "${running[@]}"; do wait "$one"; done
