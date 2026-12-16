#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

compose=(docker compose -f "${WORKSPACE_ROOT:?}/apps/api/compose.yml" -f "$PWD/compose.e2e.yml")
trap '"${compose[@]}" down --rmi local --timeout 0 web api || exit 1' EXIT
"${compose[@]}" run --rm --build -T --user "$(id -u):$(id -g)" --use-aliases e2e "$@"
