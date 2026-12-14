#!/bin/bash
set -Eeuo pipefail
if (( $# )); then
    echo 'pnpm -C apps/api run test:api-docs 명령은 인자 없이 실행하세요.' >&2
    exit 2
fi
cd -- "${WORKSPACE_ROOT:?}"

run_examples() {
    local api_address="api:${API_PORT:?}"
    local output status=0
    docs_dir=$(mktemp -d)
    trap 'rm -r -- "$docs_dir" || exit 1' EXIT

    # 실패 시나리오는 상태 조회 예제만 복사해 원본과 분리한다.
    local specs_dir="${docs_dir}/specs"
    mkdir "$specs_dir"
    cp apps/api/api-docs/{run.sh,common.fixture} "${docs_dir}/"
    cp apps/api/api-docs/specs/health.spec "${specs_dir}/"
    output=$(bash "${docs_dir}/run.sh" "$api_address" 2>&1) || status=$?
    if (( status != 1 )) || [[ $output != *'curl 종료 코드'* ]]; then
        printf '%s\n' "$output" >&2
        echo '예제 실행기가 API 연결 실패를 보고하지 않았습니다.' >&2
        exit 1
    fi

    start_services api
    env -u API_PORT bash apps/api/api-docs/run.sh "http://${api_address}/"

    # 첫 예제의 상태가 달라도 다음 파일의 상태 조회까지 실행하는지 확인한다.
    printf '%s\n' 'TEST "없는 경로를 조회한다" 200 GET "/missing-route/abc?key=value"' >"${specs_dir}/00-mismatch.spec"
    status=0
    output=$(bash "${docs_dir}/run.sh" "$api_address" 2>&1) || status=$?
    local failed='[FAIL] GET    /missing-route/abc → 기대 200, 실제 404'
    local passed='[PASS] GET    /health → 기대 200, 실제 200'
    if (( status != 3 )) || [[ $output != *"$failed"*"$passed"*'성공 1건, 실패 1건'* ]]; then
        printf '%s\n' "$output" >&2
        echo '예제 실행기는 상태 불일치와 후속 상태 조회 성공을 순서대로 보고하고 종료 코드 3을 반환해야 합니다.' >&2
        exit 1
    fi
    if [[ -e "${docs_dir}/_output" ]]; then
        echo '예제 실행기는 결과를 콘솔에만 출력해야 합니다.' >&2
        exit 1
    fi
}

source "${WORKSPACE_ROOT}/infra/compose.sh"
with_test_stack -- run_examples
