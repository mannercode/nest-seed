#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

docker compose run --build -u "$(id -u):$(id -g)" e2e "$@"
docker compose ps -aq --status exited e2e | xargs -r docker rm
docker compose down -t 0 --rmi local web
