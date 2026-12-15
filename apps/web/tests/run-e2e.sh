#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION
source "${WORKSPACE_ROOT:?}/tools/apps.sh"
load_apps_env web/compose.yml web/tests/compose.e2e.yml
exec pnpm -C "$WORKSPACE_ROOT" run apps:check --use-aliases e2e "$@"
