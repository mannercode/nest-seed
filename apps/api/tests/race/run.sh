#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

list_scenarios() {
    local scenarioPath
    echo "Scenarios:"
    for scenarioPath in scenarios/*.js; do
        echo "  $(basename "$scenarioPath" .js)"
    done
}

dump_diagnostics() {
    local service

    echo "=== container diagnostics ==="
    date -u -Iseconds
    docker compose ps -a nginx replica-api
    docker compose logs -n 200 nginx replica-api
    docker compose ps -aq nginx replica-api |
        xargs docker inspect -f 'name={{.Name}} state={{json .State}} restarts={{.RestartCount}}'
    for service in nginx replica-api; do
        timeout -k 2s 10s docker compose stats -a --no-stream --format json "$service"
    done
}

scenario=${1:-}
if [[ -z $scenario ]]; then
    echo "Usage: pnpm -C apps/api race <scenario>"
    list_scenarios
    exit 0
fi
scenarioPath="scenarios/$scenario.js"
if [[ $scenario == */* || ! -f $scenarioPath ]]; then
    echo "Error: no test script at $scenarioPath" >&2
    list_scenarios
    exit 1
fi

if [[ $scenario == sse-fanout-race ]]; then
    pnpm -F @mannercode/nest-testing build
fi

docker compose up -d --build --wait nginx
echo "=== $scenario ==="
SERVER_URL=http://nginx node --test --test-reporter=spec "$scenarioPath" || {
    status=$?
    # 일부 진단이 실패해도 나머지 로그를 수집한다.
    set +e
    dump_diagnostics
    exit "$status"
}
docker compose down -t 0 --rmi local nginx replica-api
