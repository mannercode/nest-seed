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

    # 복제 지연은 ping health만으로 알 수 없으므로 각 노드에 직접 상태를 묻는다.
    # 상태 조회가 남기는 로그에 실패 직전 기록이 밀리지 않도록 기존 로그를 먼저 수집한다.
    for service in mongo1 mongo2 mongo3; do
        echo "--- MongoDB diagnostics: ${service} ---"
        timeout -k 2s 10s docker compose \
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
    pnpm -F @mannercode/testing build
fi

docker compose up -d --build --wait nginx
echo "=== $scenario ==="
SERVER_URL=http://nginx node --test --test-reporter=spec "$scenarioPath" || {
    status=$?
    # 일부 진단이 실패해도 나머지 로그를 수집하고 테스트 종료 코드를 반환한다.
    set +e
    dump_diagnostics
    exit "$status"
}
docker compose down -t 0 --rmi local nginx replica-api
