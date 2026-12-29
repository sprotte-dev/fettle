#!/bin/bash
# Takes the screenshots of the page. Needs agent-browser and `bun site/serve.ts`.
set -euo pipefail
cd "$(dirname "$0")/../public/shots"
base=${1:-http://localhost:4600}

# shot NAME ADDRESS [KEYS...] where KEYS are pressed one after the other. Each has a browser of its own.
shot() {
  local name=$1 address=$2 errors
  shift 2
  browser() { agent-browser --session "fettle-shot-$name" "$@" >/dev/null; }
  trap 'browser close' EXIT
  browser set viewport 1200 760 2
  browser open "$base/app/?now=2026-12-28T16:04&theme=light$address"
  browser wait 700
  for key in "$@"; do
    case $key in
      type:*) browser keyboard type "${key#type:}" ;;
      *) browser press "$key" ;;
    esac
    browser wait 350
  done
  # Otherwise, a crash would only be an empty picture.
  errors=$(agent-browser --session "fettle-shot-$name" errors 2>/dev/null)
  [[ -z $errors ]] || { echo "$name: $errors" >&2; exit 1; }
  browser screenshot "$PWD/$name.png"
}

running=()
shot inbox "&list=Inbox" & running+=($!)
shot dashboard "&list=Morning%20round" & running+=($!)
shot board "&list=Shop%20sprint" & running+=($!)
shot search "" Meta+k "type:kettle" & running+=($!)
shot due "&open=SHOP-142" d "type:in 2 weeks" & running+=($!)
for one in "${running[@]}"; do wait "$one"; done

running=()
shot writing "&open=SHOP-142" c "type:The note **stays** now. I have tried it with" Enter \
  "type:- a declined card" Enter "type:a basket that was restored" Enter Enter "type:@ida" Enter "type:can you check the email?" & running+=($!)
shot offline "&offline" s "type:review" Enter & running+=($!)
shot conflict "&list=Shop%20sprint&conflict" & running+=($!)
for one in "${running[@]}"; do wait "$one"; done
