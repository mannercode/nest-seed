#!/bin/bash
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
shopt -s inherit_errexit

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
    if ! jq -er --arg path "$1" 'getpath($path | split("."))' <<<"$BODY"; then
        printf '%s SETUP 응답에서 %s 값을 읽을 수 없습니다.\n' "$FAIL" "$1" >&2
        exit 2
    fi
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
    local result=$PASS status=0
    shift 4

    CURL "$method" "${base_url}${endpoint}" "$@"

    if [[ $STATUS -eq $expected_status ]]; then
        spec_passed=$((spec_passed + 1))
    else
        result=$FAIL
        status=3
    fi

    printf '%s %-6s %s → 기대 %s, 실제 %s  %s\n' "$result" "$method" "${endpoint%%\?*}" \
        "$expected_status" "$(format_response)" "$description"
    return "$status"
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
FAILED_SETUPS=0
trap 'exit 130' INT
trap 'exit 143' TERM

for spec in "${specs[@]}"; do
    printf '\n%s\n' "$spec"
    # 명령 치환을 || 로 감싸면 파일 안에서도 errexit가 꺼지므로 부모에서만 종료 코드를 받는다.
    set +e
    passed=$(
        set -e
        # 예제 출력은 원래 표준 출력(3)으로 보내고, 중간에 실패해도 성공 건수는 반환한다.
        spec_passed=0
        trap 'printf "%d" "$spec_passed"' EXIT
        # shellcheck disable=SC1090 # spec 파일을 목록에서 받아 동적으로 source한다
        . "./$spec" >&3
    )
    status=$?
    set -e
    PASSED_TESTS=$((PASSED_TESTS + passed))
    case $status in
        0)
            if (( passed == 0 )); then
                echo "검증을 한 건도 실행하지 않은 예제 파일: $spec" >&2
                exit 1
            fi
            ;;
        2) FAILED_SETUPS=$((FAILED_SETUPS + 1)) ;;
        3) FAILED_TESTS=$((FAILED_TESTS + 1)) ;;
        *) exit "$status" ;;
    esac
done 3>&1

printf '\n성공 %d건, 실패 %d건\n' "$PASSED_TESTS" "$FAILED_TESTS"
if (( FAILED_SETUPS > 0 )); then
    printf '준비 실패 %d건\n' "$FAILED_SETUPS"
    exit 2
fi
if (( FAILED_TESTS > 0 )); then
    exit 3
fi
