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
#
# NODE_HEAP_MB (optional) caps each Node process's heap, e.g. 160 on a 512 MB instance. It is
# applied here rather than through NODE_OPTIONS, because hosts that share variables between
# build and runtime would also cap the build (TypeScript, tsoa) and make it run out of memory.
set -uo pipefail

cd "$(dirname "$0")/../packages/backend"

heap=()
if [ -n "${NODE_HEAP_MB:-}" ]; then heap=("--max-old-space-size=${NODE_HEAP_MB}"); fi

node ${heap[@]+"${heap[@]}"} dist/database/migrate.js run || exit 1

node ${heap[@]+"${heap[@]}"} dist/server.js &
api=$!
node ${heap[@]+"${heap[@]}"} dist/worker.js &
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
