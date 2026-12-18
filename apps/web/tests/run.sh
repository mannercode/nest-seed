#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

options=()
if [[ ${1-} == --monkey ]]; then
    if [[ $# -lt 3 || ! $2 =~ ^[0-9]+$ || ! $3 =~ ^[1-9][0-9]*$ ]]; then
        echo 'Usage: pnpm -C apps/web test:monkey <seed> <steps> [Playwright options]' >&2
        exit 2
    fi
    options=(-e "MONKEY_SEED=$2" -e "MONKEY_STEPS=$3")
    shift 3
fi

PLAYWRIGHT_VERSION=$(pnpm playwright:version)
export PLAYWRIGHT_VERSION

docker compose run --build -u "$(id -u):$(id -g)" "${options[@]}" e2e "$@"

docker compose ps -aq --status exited e2e | xargs docker rm
docker compose down --rmi local web api
