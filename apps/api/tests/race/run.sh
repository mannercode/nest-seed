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

    # ping으로는 복제 지연을 알 수 없어 MongoDB 노드마다 복제 상태를 확인한다.
    for service in mongo1 mongo2 mongo3; do
        echo "--- MongoDB diagnostics: ${service} ---"
        timeout -k 2s 10s docker compose -p "${DEVCONTAINER_PROJECT_NAME:?}" \
            -f "${WORKSPACE_ROOT:?}/.devcontainer/compose.yml" \
            exec -T "${service}" mongosh \
            'mongodb://localhost:27017/?directConnection=true&serverSelectionTimeoutMS=2000&connectTimeoutMS=2000&socketTimeoutMS=5000' \
            --quiet --eval '
                print(EJSON.stringify({ replicaSet: db.adminCommand({ replSetGetStatus: 1 }) }))
                const s = db.serverStatus()
                print(EJSON.stringify({ server: {
                    host: s.host, localTime: s.localTime, uptime: s.uptime,
                    connections: s.connections, mem: s.mem, globalLock: s.globalLock,
                    flowControl: s.flowControl, repl: s.metrics.repl,
                    cache: {
                        bytes: s.wiredTiger.cache["bytes currently in the cache"],
                        maxBytes: s.wiredTiger.cache["maximum bytes configured"],
                        dirtyBytes: s.wiredTiger.cache["tracked dirty bytes in the cache"],
                        timeouts: s.wiredTiger.cache["operations timed out waiting for space in cache"]
                    },
                    journal: {
                        syncs: s.wiredTiger.log["log sync operations"],
                        syncMicros: s.wiredTiger.log["log sync time duration (usecs)"]
                    }
                } }))
            ' </dev/null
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
