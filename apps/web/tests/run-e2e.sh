#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

compose=(docker compose -f "${WORKSPACE_ROOT:?}/apps/api/compose.yml" -f "$PWD/compose.e2e.yml")
"${compose[@]}" run --build -u "$(id -u):$(id -g)" e2e "$@"
"${compose[@]}" ps -aq --status exited e2e | xargs -r docker rm
"${compose[@]}" down -t 0 --rmi local web api
