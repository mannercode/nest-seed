#!/bin/bash
set -Eeuo pipefail
if (( $# )); then
    echo 'pnpm -C apps/api run test:api-docs 명령은 인자 없이 실행하세요.' >&2
    exit 2
fi
cd -- "${WORKSPACE_ROOT:?}"

check_failed_spec() {
    local api_address=$1 expected_exit=$2 failed=$3 summary=$4
    local passed='[PASS] GET    /health → 기대 200, 실제 200'
    local output status=0
    cat >"${docs_dir}/specs/00-mismatch.spec"
    output=$(bash "${docs_dir}/run.sh" "$api_address" 2>&1) || status=$?
    if (( status != expected_exit )) ||
        [[ $output != *"$failed"*"$passed"*"$summary"* || $output == *'[ERR]'* || $output == *'[FAIL]'*'[FAIL]'* ]]; then
        printf '%s\n' "$output" >&2
        echo "실패를 한 번만 보고하고 다음 파일의 상태 조회 후 종료 코드 ${expected_exit}을 반환해야 합니다." >&2
        exit 1
    fi
}

run_examples() {
    local api_address="api:${API_PORT:?}"
    local output status=0
    docs_dir=$(mktemp -d)
    trap 'rm -r -- "$docs_dir" || exit 1' EXIT

    # 실패 시나리오는 상태 조회 예제만 복사해 원본과 분리한다.
    mkdir "${docs_dir}/specs"
    cp apps/api/api-docs/{run.sh,common.fixture} "${docs_dir}/"
    cp apps/api/api-docs/specs/health.spec "${docs_dir}/specs/"
    output=$(bash "${docs_dir}/run.sh" "$api_address" 2>&1) || status=$?
    if (( status != 1 )) || [[ $output != *'curl 종료 코드'* ]]; then
        printf '%s\n' "$output" >&2
        echo '예제 실행기가 API 연결 실패를 보고하지 않았습니다.' >&2
        exit 1
    fi

    start_services api
    env -u API_PORT bash apps/api/api-docs/run.sh "http://${api_address}/"

    # 상태가 다르면 응답 값을 읽기 전에 현재 파일을 끝내고 다음 파일을 실행한다.
    check_failed_spec "$api_address" 3 \
        '[FAIL] GET    /missing-route/abc → 기대 200, 실제 404' '성공 1건, 실패 1건' <<'SPEC'
TEST "없는 경로를 조회한다" 200 GET "/missing-route/abc?key=value"
JOB_ID=$(RESPONSE_BODY jobId)
TEST "작업을 조회한다" 200 GET "/job-demo/jobs/${JOB_ID}"
SPEC
    # 명령 치환 안에서 준비가 실패해도 다음 파일은 실행한다.
    check_failed_spec "$api_address" 2 \
        '[FAIL] SETUP POST   /users/login → 기대 200, 실제 401' $'성공 1건, 실패 0건\n준비 실패 1건' <<'SPEC'
USER_EMAIL=$(random_email)
USER_ACCESS_TOKEN=$(login_user)
TEST "내 정보를 조회한다" 200 GET /users/me -H "Authorization: Bearer ${USER_ACCESS_TOKEN}"
SPEC
    # HTTP 상태가 맞아도 다음 요청에 필요한 값이 없으면 준비 실패다.
    check_failed_spec "$api_address" 2 \
        '[FAIL] SETUP 응답에서 assetId 값을 읽을 수 없습니다.' $'성공 2건, 실패 0건\n준비 실패 1건' <<'SPEC'
TEST "서비스 상태를 조회한다" 200 GET /health
ASSET_ID=$(RESPONSE_BODY assetId)
TEST "사진을 조회한다" 200 GET "/assets/${ASSET_ID}"
SPEC
    if [[ -e "${docs_dir}/_output" ]]; then
        echo '예제 실행기는 결과를 콘솔에만 출력해야 합니다.' >&2
        exit 1
    fi
}

source "${WORKSPACE_ROOT}/infra/compose.sh"
with_test_stack -- run_examples
