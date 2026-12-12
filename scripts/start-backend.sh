#!/usr/bin/env bash
# Runs the API and the worker in one container, for hosts where a separate background worker
# is not available (e.g. a single free web service). Usage, after `yarn workspace @rag/backend
# build`: `bash scripts/start-backend.sh`. Configuration comes from the environment.
#
# 1. Applies pending migrations (idempotent), so a deploy never starts on an old schema.
# 2. Starts the API (`dist/server.js`) and the worker (`dist/worker.js`).
# 3. If either one exits, stops the other and exits non-zero, so the platform restarts the
#    whole service instead of running half of it.
# 4. Forwards SIGTERM/SIGINT to both, so each drains gracefully (in-flight requests, streams
#    and jobs) before the container stops.
set -uo pipefail

cd "$(dirname "$0")/../packages/backend"

node dist/database/migrate.js run || exit 1

node dist/server.js &
api=$!
node dist/worker.js &
worker=$!

stopping=0
stop() {
  stopping=1
  kill -TERM "$api" "$worker" 2>/dev/null
}
trap stop TERM INT

# Returns when the first process exits, or when a signal arrives.
wait -n
status=$?

if [ "$stopping" -eq 0 ]; then
  echo "start-backend: a process exited (status $status); stopping the other" >&2
  [ "$status" -eq 0 ] && status=1
  stop
fi

# Let both finish their graceful shutdown.
wait "$api" 2>/dev/null
wait "$worker" 2>/dev/null
exit "$status"
