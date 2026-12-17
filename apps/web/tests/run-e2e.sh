#!/bin/bash
set -eu

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(node -p "require('@playwright/test/package.json').version")
export PLAYWRIGHT_VERSION

docker compose run --build -u "$(id -u):$(id -g)" e2e "$@"
docker compose down -t 0 --remove-orphans --rmi local web
