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

service=e2e
for option in "$@"; do
    if [[ $option == --ui ]]; then
        service=e2e-ui
        # Ctrl+C로 UI를 닫을 때도 Compose가 종료한 뒤 컨테이너를 정리한다.
        trap ':' INT
        break
    fi
done

PLAYWRIGHT_VERSION=$(pnpm playwright:version)
export PLAYWRIGHT_VERSION

docker compose run --build -u "$(id -u):$(id -g)" "${options[@]}" "$service" "$@" || {
    status=$?
    if [[ $service != e2e-ui || $status != 130 ]]; then exit "$status"; fi
}

docker compose ps -aq --status exited e2e e2e-ui | xargs -r docker rm
docker compose down --rmi local web api
