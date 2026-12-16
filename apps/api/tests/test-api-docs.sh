#!/bin/bash
set -euo pipefail

if (($# == 0)); then
    cd -- "${WORKSPACE_ROOT:?}/apps/api"
    CLIENT_IMAGE=$(docker inspect --format '{{.Image}}' "${COMPOSE_PROJECT_NAME:?}")
    export CLIENT_IMAGE
    export TEST_COMPOSE_FILE="$PWD/tests/compose.yml"
    exec pnpm run apps:check api-docs
fi
if (($# != 1)) || [[ $1 != --run ]]; then
    echo '사용법: pnpm -C apps/api run test:api-docs' >&2
    exit 2
fi

api_address="http://api:${API_PORT:?}/"
env -u API_PORT bash api-docs/run.sh "$api_address"

check_failed_spec() {
    local expected_exit=$1 failed=$2 summary=$3
    local passed='[PASS] GET    /health → 기대 200, 실제 200'
    local output status=0
    cat >"${docs_dir}/specs/00-mismatch.spec"
    output=$(bash "${docs_dir}/run.sh" "$api_address" 2>&1) || status=$?
    if ((status != expected_exit)) ||
        [[ $output != *"$failed"*"$passed"*"$summary"* || $output == *'[ERR]'* || $output == *'[FAIL]'*'[FAIL]'* ]]; then
        printf '%s\n' "$output" >&2
        echo "실패를 한 번만 보고하고 다음 파일의 상태 조회 후 종료 코드 ${expected_exit}을 반환해야 합니다." >&2
        exit 1
    fi
}

docs_dir=$(mktemp -d)
trap 'rm -r -- "$docs_dir" || exit 1' EXIT
mkdir "${docs_dir}/specs"
cp api-docs/{run.sh,common.fixture} "${docs_dir}/"
cp api-docs/specs/health.spec "${docs_dir}/specs/"

# API는 별도 컨테이너에서만 수신하므로 실행기 자신의 주소로 연결 실패를 재현한다.
status=0
output=$(bash "${docs_dir}/run.sh" "http://127.0.0.1:$API_PORT" 2>&1) || status=$?
if ((status != 1)) || [[ $output != *'curl 종료 코드'* ]]; then
    printf '%s\n' "$output" >&2
    echo '예제 실행기가 API 연결 실패를 보고하지 않았습니다.' >&2
    exit 1
fi

# 상태가 다르면 응답 값을 읽기 전에 현재 파일을 끝내고 다음 파일을 실행한다.
check_failed_spec 3 \
    '[FAIL] GET    /missing-route/abc → 기대 200, 실제 404' '성공 1건, 실패 1건' <<'SPEC'
TEST "없는 경로를 조회한다" 200 GET "/missing-route/abc?key=value"
JOB_ID=$(RESPONSE_BODY jobId)
TEST "작업을 조회한다" 200 GET "/job-demo/jobs/${JOB_ID}"
SPEC

# 로그인 실패 한도에 영향을 주지 않고 명령 치환 안에서 준비를 실패시킨다.
check_failed_spec 2 \
    '[FAIL] SETUP GET    /users/me → 기대 200, 실제 401' $'성공 1건, 실패 0건\n준비 실패 1건' <<'SPEC'
USER_ID=$(
    SETUP 200 GET /users/me
    RESPONSE_BODY id
)
TEST "준비 실패 후에는 실행하지 않는다" 200 GET /health
SPEC

# HTTP 상태가 맞아도 다음 요청에 필요한 값이 없으면 준비 실패다.
check_failed_spec 2 \
    '[FAIL] SETUP 응답에서 assetId 값을 읽을 수 없습니다.' $'성공 2건, 실패 0건\n준비 실패 1건' <<'SPEC'
TEST "서비스 상태를 조회한다" 200 GET /health
ASSET_ID=$(RESPONSE_BODY assetId)
TEST "사진을 조회한다" 200 GET "/assets/${ASSET_ID}"
SPEC

if [[ -e "${docs_dir}/_output" ]]; then
    echo '예제 실행기는 결과를 콘솔에만 출력해야 합니다.' >&2
    exit 1
fi
