#!/bin/bash
set -Eeuo pipefail
if (( $# > 1 )) || { (( $# == 1 )) && [[ $1 != --runner-only ]]; }; then
    echo '사용법: bash tests/test-api-docs.sh [--runner-only]' >&2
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

cleanup_runner() {
    local status=$?
    if [[ -n ${server_pid-} ]]; then
        exec {server_input}>&- || status=1
        wait "$server_pid" || status=1
    fi
    rm -r -- "$docs_dir" || status=1
    exit "$status"
}

check_runner() (
    local api_address output status=0
    docs_dir=$(mktemp -d)
    trap cleanup_runner EXIT

    # 임시 서버가 수신을 시작한 뒤 주소를 읽고, 표준 입력을 닫아 서버를 종료한다.
    coproc SERVER { exec node apps/api/tests/api-docs-server.js; }
    server_pid=$SERVER_PID
    server_input=${SERVER[1]}
    read -r api_address <&"${SERVER[0]}"

    mkdir "${docs_dir}/specs"
    cp apps/api/api-docs/{run.sh,common.fixture} "${docs_dir}/"
    cp apps/api/api-docs/specs/health.spec "${docs_dir}/specs/"
    output=$(bash "${docs_dir}/run.sh" "$api_address/disconnect" 2>&1) || status=$?
    if (( status != 1 )) || [[ $output != *'curl 종료 코드'* ]]; then
        printf '%s\n' "$output" >&2
        echo '예제 실행기가 API 연결 실패를 보고하지 않았습니다.' >&2
        exit 1
    fi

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
)

check_runner
if (( $# )); then exit 0; fi
source "${WORKSPACE_ROOT}/apps/api/infra/compose.sh"
load_env_file "$infra_dir/.env.infra" API_PORT
with_test_stack api run_in_test_network env -u API_PORT bash apps/api/api-docs/run.sh "http://api:${API_PORT:?}/"
