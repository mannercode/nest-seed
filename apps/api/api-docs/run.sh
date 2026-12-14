#!/bin/bash
# shellcheck source-path=SCRIPTDIR
set -Eeuo pipefail
trap 'echo "[ERR] ${BASH_SOURCE[0]}:${LINENO} (종료 코드: $?)" >&2' ERR
if (( $# )); then
	echo 'bash run.sh는 인자 없이 실행하세요.' >&2
	exit 2
fi
cd "$(dirname "$0")"
. ./run.cfg

RESET='' BOLD='' GREEN='' RED='' CYAN='' YELLOW='' MAGENTA=''
if [[ -t 1 ]]; then
	RESET=$'\033[0m'
	BOLD=$'\033[1m'
	GREEN=$'\033[32m'
	RED=$'\033[31m'
	CYAN=$'\033[36m'
	YELLOW=$'\033[33m'
	MAGENTA=$'\033[35m'
fi

is_api_url() {
	local url=${1%%\?*}
	[[ "${url}" == "${SERVER_URL}" || "${url}" == "${SERVER_URL}/"* ]]
}

CURL() {
	local method=$1
	local url=$2
	shift 2

	local -a args=("$@")

	# 가장 최근에 로그인한 사용자의 토큰을 자동 주입한다.
	# 호출자가 이미 Authorization 헤더를 명시했다면 그것을 우선한다.
	# spec은 `login_user`로 `CURRENT_AUTH_TOKEN`을 갈아끼우며 흐름을 표현한다.
	# presigned upload는 별도 인증을 쓰므로 API 주소와 그 하위 경로에만 토큰을 넣는다.
	if [[ -n "${CURRENT_AUTH_TOKEN:-}" ]] && is_api_url "${url}"; then
		local has_auth=0
		local arg
		for arg in "${args[@]}"; do
			if [[ "${arg}" == "Authorization: "* ]]; then
				has_auth=1
				break
			fi
		done
		if [[ "${has_auth}" -eq 0 ]]; then
			args+=(-H "Authorization: Bearer ${CURRENT_AUTH_TOKEN}")
		fi
	fi

	local response curl_exit=0
	response=$(curl -sSX "${method}" -w "%{http_code}" "${url}" "${args[@]}") || curl_exit=$?

	if (( curl_exit != 0 )); then
		printf '%s %s %s (curl 종료 코드 %d)\n' "${BOLD}${RED}[FAIL]${RESET}" \
			"$(format_method "${method}")" "$(format_endpoint "${url}")" "${curl_exit}" >&2
		exit 1
	fi

	STATUS="${response:${#response}-3}"
	BODY="${response:0:${#response}-3}"
}

format_endpoint() {
	local endpoint=${1%%\?*}
	local path=${endpoint}
	local i=0
	local -a segments=()

	if is_api_url "${path}"; then
		path=${path#"${SERVER_URL}"}
	elif [[ "${path}" =~ ^https?:// ]]; then
		printf ':external'
		return
	fi

	IFS='/' read -r -a segments <<<"${path}"

	for ((i = 0; i < ${#segments[@]}; i++)); do
		if [[ "${segments[i]}" =~ ^[[:xdigit:]]+$ ]]; then
			segments[i]=':id'
		fi
	done

	echo "$(
		IFS=/
		echo "${segments[*]}"
	)"
}

format_method() {
	local method=$1
	local method_style="${BOLD}"

	case "${method}" in
	GET) method_style="${BOLD}${CYAN}" ;;
	POST) method_style="${BOLD}${MAGENTA}" ;;
	PATCH | PUT) method_style="${BOLD}${YELLOW}" ;;
	DELETE) method_style="${BOLD}${RED}" ;;
	esac

	printf '%s%-6s%s' "${method_style}" "${method}" "${RESET}"
}

format_response() {
	local status=$1
	local body=${2:-}

	if [[ "${status}" -lt 400 ]]; then
		printf '%s' "${status}"
		return
	fi

	local code=''
	if [[ -n "${body}" ]]; then
		code=$(printf '%s' "${body}" | jq -r '.code // empty' 2>/dev/null || true)
	fi

	if [[ -n "${code}" ]]; then
		printf '%s, %s' "${status}" "${code}"
	else
		printf '%s' "${status}"
	fi
}

TEST() {
	local description=$1
	local expected_status=$2
	local method=$3
	local endpoint=$4
	local result
	shift 4

	CURL "${method}" "${SERVER_URL}${endpoint}" "$@"

	if [[ "${STATUS}" -eq "${expected_status}" ]]; then
		PASSED_TESTS=$((PASSED_TESTS + 1))
		result="${BOLD}${GREEN}[PASS]${RESET}"
	else
		FAILED_TESTS=$((FAILED_TESTS + 1))
		result="${BOLD}${RED}[FAIL]${RESET}"
	fi

	printf '%s %s %s → 기대 %s, 실제 %s  %s\n' "${result}" \
		"$(format_method "${method}")" "$(format_endpoint "${endpoint}")" \
		"${expected_status}" "$(format_response "${STATUS}" "${BODY}")" "${description}"
}

SETUP() {
	local expected_status=$1
	local method=$2
	local endpoint=$3
	shift 3

	CURL "${method}" "${SERVER_URL}${endpoint}" "$@"

	if [[ "${STATUS}" -ne "${expected_status}" ]]; then
		printf '%s SETUP %s %s → 기대 %s, 실제 %s\n' "${BOLD}${RED}[FAIL]${RESET}" \
			"$(format_method "${method}")" "$(format_endpoint "${endpoint}")" \
			"${expected_status}" "$(format_response "${STATUS}" "${BODY}")" >&2
		exit 2
	fi
}

shopt -s globstar nullglob dotglob
specs=(**/*.spec)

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

PASSED_TESTS=0
FAILED_TESTS=0

trap 'exit 130' INT
trap 'exit 143' TERM

for spec in "${specs[@]}"; do
	count_before=$((PASSED_TESTS + FAILED_TESTS))
	printf '\n%s%s%s\n' "${BOLD}" "${spec}" "${RESET}"

	. ./common.fixture
	pushd "$(dirname "${spec}")" >/dev/null
	# shellcheck disable=SC1090 # spec 파일을 목록에서 받아 동적으로 source한다
	. "./$(basename "${spec}")"
	popd >/dev/null
	if (( PASSED_TESTS + FAILED_TESTS == count_before )); then
		echo "검증을 한 건도 실행하지 않은 예제 파일: ${spec}" >&2
		exit 1
	fi
done

printf '\n%s성공 %d건%s, %s실패 %d건%s\n' \
	"${GREEN}" "${PASSED_TESTS}" "${RESET}" "${RED}" "${FAILED_TESTS}" "${RESET}"

if (( FAILED_TESTS > 0 )); then
	exit 3
fi
