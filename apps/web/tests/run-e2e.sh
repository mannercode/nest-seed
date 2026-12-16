#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

compose=(pnpm -C "${WORKSPACE_ROOT:?}/apps/api" run compose -f "$PWD/compose.e2e.yml")
trap '"${compose[@]}" down --volumes --remove-orphans --rmi local --timeout 0 || exit 1' EXIT
"${compose[@]}" run --rm --build -T --user "$(id -u):$(id -g)" --use-aliases e2e "$@"
