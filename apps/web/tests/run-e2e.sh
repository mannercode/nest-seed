#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION
source "${WORKSPACE_ROOT:?}/apps/api/infra/compose.sh"
load_test_env
COMPOSE_FILE+=":$PWD/compose.e2e.yml"
exec pnpm -C "$WORKSPACE_ROOT" run apps:check --use-aliases e2e "$@"
