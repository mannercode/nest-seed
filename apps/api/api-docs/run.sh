#!/bin/bash
# shellcheck source-path=SCRIPTDIR
set -Eeuo pipefail
trap 'echo "[ERR] ${BASH_SOURCE[0]}:${LINENO} (종료 코드: $?)" >&2' ERR

if (( $# == 0 )); then
    base_url="http://localhost:${API_PORT:?서버 주소를 인자로 넘기거나 API_PORT를 설정하세요.}"
else
    base_url="${1%/}"
fi
if (( $# > 1 )) || [[ -z $base_url || $base_url == -* ]]; then
    echo '사용법: bash run.sh [서버 주소]' >&2
    exit 2
fi
cd -- "$(dirname -- "$0")"

PASS='[PASS]'
FAIL='[FAIL]'
if [[ -t 1 ]]; then
    PASS=$'\033[1;32m[PASS]\033[0m'
    FAIL=$'\033[1;31m[FAIL]\033[0m'
fi

CURL() {
    local method=$1 url=$2
    shift 2

    local response curl_exit=0
    # curl의 오류 메시지에는 서명 URL 전체가 포함될 수 있어 경로와 종료 코드만 출력한다.
    response=$(curl -sX "$method" -w '%{http_code}' "$url" "$@") || curl_exit=$?
    if (( curl_exit != 0 )); then
        local path=:external
        if [[ $url == "$base_url/"* ]]; then
            path=${url#"$base_url"}
        fi
        printf '%s %-6s %s (curl 종료 코드 %d)\n' "$FAIL" "$method" "${path%%\?*}" "$curl_exit" >&2
        exit 1
    fi

    STATUS="${response: -3}"
    BODY="${response:0:-3}"
}

RESPONSE_BODY() {
    jq -er --arg path "$1" 'getpath($path | split("."))' <<<"$BODY"
}

format_response() {
    local code=''
    if [[ $STATUS -ge 400 && -n $BODY ]]; then
        code=$(jq -r '.code // empty' <<<"$BODY" 2>/dev/null || true)
    fi
    printf '%s%s' "$STATUS" "${code:+, $code}"
}

TEST() {
    local description=$1 expected_status=$2 method=$3 endpoint=$4
    local result
    shift 4

    CURL "$method" "${base_url}${endpoint}" "$@"

    if [[ $STATUS -eq $expected_status ]]; then
        PASSED_TESTS=$((PASSED_TESTS + 1))
        result=$PASS
    else
        FAILED_TESTS=$((FAILED_TESTS + 1))
        result=$FAIL
    fi

    printf '%s %-6s %s → 기대 %s, 실제 %s  %s\n' "$result" "$method" "${endpoint%%\?*}" \
        "$expected_status" "$(format_response)" "$description"
}

SETUP() {
    local expected_status=$1 method=$2 endpoint=$3
    shift 3

    CURL "$method" "${base_url}${endpoint}" "$@"

    if [[ $STATUS -ne $expected_status ]]; then
        printf '%s SETUP %-6s %s → 기대 %s, 실제 %s\n' "$FAIL" "$method" "${endpoint%%\?*}" \
            "$expected_status" "$(format_response)" >&2
        exit 2
    fi
}

shopt -s nullglob dotglob
specs=(specs/*.spec)
if (( ${#specs[@]} == 0 )); then
    echo '실행할 .spec 파일이 없습니다.' >&2
    exit 1
fi
for spec in "${specs[@]}"; do
    if [[ ! -f "$spec" ]]; then
        echo "실행할 수 없는 예제 파일: $spec" >&2
        exit 1
    fi
done

. ./common.fixture
PASSED_TESTS=0
FAILED_TESTS=0
trap 'exit 130' INT
trap 'exit 143' TERM

for spec in "${specs[@]}"; do
    count_before=$((PASSED_TESTS + FAILED_TESTS))
    printf '\n%s\n' "$spec"
    # shellcheck disable=SC1090 # spec 파일을 목록에서 받아 동적으로 source한다
    . "./$spec"
    if (( PASSED_TESTS + FAILED_TESTS == count_before )); then
        echo "검증을 한 건도 실행하지 않은 예제 파일: $spec" >&2
        exit 1
    fi
done

printf '\n성공 %d건, 실패 %d건\n' "$PASSED_TESTS" "$FAILED_TESTS"
if (( FAILED_TESTS > 0 )); then
    exit 3
fi
