#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

compose=(docker compose -f "${WORKSPACE_ROOT:?}/apps/api/compose.yml" -f "$PWD/compose.e2e.yml")
trap '"${compose[@]}" down -t 0 --rmi local web api || exit 1' EXIT
"${compose[@]}" run --rm --build -u "$(id -u):$(id -g)" e2e "$@"
