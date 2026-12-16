#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

# API 테스트 스택 기동, 단일 race 시나리오 실행과 정리를 한 번에 수행한다.
# 사용: pnpm -C apps/api run race <scenario-name>
#  예) pnpm -C apps/api run race sse-fanout-race

list_scenarios() {
    echo "Scenarios:"
    for f in scenarios/*.js; do
        name="$(basename "$f" .js)"
        echo "  $name"
    done
}

dump_diagnostics() {
    local service cid cname

    echo ""
    echo "=== container diagnostics ==="
    date --utc --iso-8601=seconds
    "${compose[@]}" ps -a nginx replica-api || true

    for service in nginx replica-api; do
        timeout --kill-after=2s 10s "${compose[@]}" stats --all --no-stream --format json "${service}" ||
            echo "[diagnostics] container resource collection failed: ${service}" >&2
    done

    for cid in $("${compose[@]}" ps -aq nginx replica-api 2>/dev/null); do
        cname=$(docker inspect --format '{{.Name}} ({{.State.Status}})' "${cid}" 2>/dev/null || echo "${cid}")
        docker inspect --format 'name={{.Name}} state={{json .State}} restarts={{.RestartCount}}' "${cid}" ||
            echo "[diagnostics] container state collection failed: ${cid}" >&2
        echo "--- logs ${cname} (last 200) ---"
        docker logs --tail 200 "${cid}" 2>&1 || true
        echo ""
    done

    # 복제 지연은 ping health만으로 알 수 없으므로 각 노드에 직접 상태를 묻는다.
    # 상태 조회가 남기는 로그에 실패 직전 기록이 밀리지 않도록 기존 로그를 먼저 수집한다.
    for service in mongo1 mongo2 mongo3; do
        echo "--- MongoDB diagnostics: ${service} ---"
        timeout --kill-after=2s 10s "${compose[@]}" \
            exec -T "${service}" mongosh \
            'mongodb://localhost:27017/?directConnection=true&serverSelectionTimeoutMS=2000&connectTimeoutMS=2000&socketTimeoutMS=5000' \
            --quiet --eval '
                print(EJSON.stringify({ replicaSet: db.adminCommand({ replSetGetStatus: 1 }) }))
                const s = db.serverStatus()
                print(EJSON.stringify({ server: {
                    host: s.host,
                    localTime: s.localTime,
                    uptime: s.uptime,
                    connections: s.connections,
                    mem: s.mem,
                    globalLock: s.globalLock,
                    flowControl: s.flowControl,
                    repl: s.metrics.repl,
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
            ' </dev/null || echo "[diagnostics] MongoDB state collection failed: ${service}" >&2
    done
}

if [[ ${1-} != --run ]]; then
    TEST_NAME="${1:-}"
    if [[ -z $TEST_NAME ]]; then
        echo "Usage: pnpm -C apps/api run race <scenario>"
        list_scenarios
        exit 0
    fi
    TEST_SCRIPT="scenarios/${TEST_NAME}.js"

    if [[ "$TEST_NAME" == */* || ! -f "$TEST_SCRIPT" ]]; then
        echo "Error: no test script at ${TEST_SCRIPT}"
        list_scenarios
        exit 1
    fi

    if [[ $TEST_NAME == sse-fanout-race ]]; then
        pnpm --filter @mannercode/testing run build
    fi
    CLIENT_IMAGE=$(bash "${WORKSPACE_ROOT:?}/apps/api/infra/devcontainer-image.sh")
    export CLIENT_IMAGE
    exec pnpm -C "${WORKSPACE_ROOT:?}/apps/api" exec run-s -c 'race:run {@}' replicas:cleanup -- "$TEST_NAME"
fi

compose=(pnpm -C "${WORKSPACE_ROOT:?}/apps/api" run replicas:compose)
TEST_NAME=${2:?}
group=$(id -g)
args=()
for key in "${!RACE_@}" "${!CHAOS_@}" "${!SSE_@}"; do
    args+=(-e "$key")
done
if [[ $TEST_NAME == replica-chaos ]]; then
    # Compose 설정을 해석할 환경 변수가 있는 Dev Container에서 복제본 수를 읽는다.
    replicas=$("${compose[@]}" config --format json | jq -er '.services["replica-api"].deploy.replicas')
    group=$(stat -Lc %g /var/run/docker.sock)
    args+=(-v /var/run/docker.sock:/var/run/docker.sock -e COMPOSE_PROJECT_NAME -e "EXPECTED_REPLICAS=$replicas")
fi

echo "=== $TEST_NAME ==="
if "${compose[@]}" -f tests/compose.yml run --rm --build -T --user "$(id -u):$group" "${args[@]}" race "scenarios/$TEST_NAME.js"; then
    echo "[PASS] $TEST_NAME"
else
    echo "[FAIL] $TEST_NAME"
    dump_diagnostics
    exit 1
fi
