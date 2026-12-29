#!/bin/bash
# Starts the desktop app for development. Every Git worktree gets its own data and a free port, so
# several versions can run at once.
set -euo pipefail
cd "$(dirname "$0")/.."

id=dev.sprotte.fettle.dev
# In a worktree, .git is a file instead of a folder.
if [[ -f .git ]]; then
  # Different checkouts can have the same folder name. Only open a shared old ID on request.
  old="$id.$(basename "$PWD" | tr -c '[:alnum:]\n' '-')"
  id+=".$(pwd -P | shasum -a 256 | cut -c1-32)"
  data="$HOME/Library/Application Support"
  if [[ ${1:-} == --recover-worktree ]]; then
    shift
    if [[ ! -f "$data/$old/fettle.db" ]]; then
      echo "No previous database for $old." >&2
      exit 1
    fi
    echo "Opening $old. Other worktrees with the same folder name may share this login." >&2
    id=$old
  elif [[ -f "$data/$old/fettle.db" && ! -f "$data/$id/fettle.db" ]]; then
    echo "Older worktree data exists. See docs/development.md about bun run app --recover-worktree." >&2
  fi
fi

port=1420
while lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null; do
  port=$((port + 1))
done

echo "Starting $id on port $port"
export FETTLE_APP_ID=$id FETTLE_PORT=$port
exec bunx tauri dev --config "{\"identifier\":\"$id\",\"build\":{\"devUrl\":\"http://localhost:$port\"}}" "$@"
