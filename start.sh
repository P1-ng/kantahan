#!/bin/sh
# Start Kantahan in the foreground. Usage: sh start.sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required. Install it, or use Docker: docker compose up -d --build"
  exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 18 ]; then
  echo "Node.js $(node -v) is too old; Kantahan needs 18 or newer. Use Docker instead: docker compose up -d --build"
  exit 1
fi
exec node server.js
