#!/bin/bash
# Starts the desktop app for development. Every Git worktree gets its own data and a free port, so
# several versions can run at once.
set -euo pipefail
cd "$(dirname "$0")/.."

id=dev.sprotte.fettle.dev
# In a worktree, .git is a file instead of a folder.
if [[ -f .git ]]; then
  id+=".$(basename "$PWD" | tr -c '[:alnum:]\n' '-')"
fi

port=1420
while lsof -ti "tcp:$port" -sTCP:LISTEN >/dev/null; do
  port=$((port + 1))
done

echo "Starting $id on port $port"
export FETTLE_APP_ID=$id FETTLE_PORT=$port
exec bunx tauri dev --config "{\"identifier\":\"$id\",\"build\":{\"devUrl\":\"http://localhost:$port\"}}" "$@"
