#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION
source "${WORKSPACE_ROOT:?}/tools/compose.sh"
include_web
COMPOSE_FILE+=":${PWD}/compose.e2e.yml"

run_e2e() {
    docker compose run --rm --name "$COMPOSE_PROJECT_NAME" --no-deps --use-aliases --user "$(id -u):$(id -g)" e2e "$@"
}

with_test_stack web run_e2e "$@"
