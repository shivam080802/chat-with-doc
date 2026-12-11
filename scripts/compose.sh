#!/bin/sh
# Runs Docker Compose with whichever flavour is installed (plugin or standalone binary).
if docker compose version >/dev/null 2>&1; then
  exec docker compose "$@"
elif command -v docker-compose >/dev/null 2>&1; then
  exec docker-compose "$@"
else
  echo "Docker Compose not found. Install Docker Desktop or docker-compose." >&2
  exit 1
fi
