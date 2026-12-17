#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

PLAYWRIGHT_VERSION=$(pnpm playwright:version)
export PLAYWRIGHT_VERSION

docker compose run --build -u "$(id -u):$(id -g)" e2e "$@"

docker compose ps -aq --status exited e2e | xargs docker rm
docker compose down --rmi local web api
