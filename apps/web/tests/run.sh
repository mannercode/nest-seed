#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

options=()
if [[ ${1-} == --monkey ]]; then
    shift
    options=(-e MONKEY=1)
    if [[ $# -gt 0 && ($1 != -* || $1 =~ ^-[0-9]) ]]; then
        if [[ ! $1 =~ ^[0-9]+$ || ! ${2-} =~ ^[1-9][0-9]*$ ]]; then
            echo 'Usage: pnpm -C apps/web test:monkey [<seed> <steps>] [Playwright options]' >&2
            exit 2
        fi
        options+=(-e "MONKEY_SEED=$1" -e "MONKEY_STEPS=$2")
        shift 2
    fi
fi

print_ui_urls() {
    local line redirect
    while IFS= read -r line; do
        printf '%s\n' "$line"
        [[ $line =~ ^Listening\ on\ ("http://$uiHost":[0-9]+) ]] || continue
        # Playwright는 실행 화면용 포트를 첫 응답의 리다이렉트 주소에만 넣는다.
        redirect=$(curl -fsS -o /dev/null -w '%{redirect_url}' "${BASH_REMATCH[1]}")
        if [[ $redirect =~ traceViewer=([0-9]+) ]]; then
            echo "Trace Viewer (포트 전달용) http://$uiHost:${BASH_REMATCH[1]}"
        fi
    done
}

PLAYWRIGHT_VERSION=$(pnpm playwright:version)
export PLAYWRIGHT_VERSION

run=(docker compose run --build -u "$(id -u):$(id -g)" "${options[@]}")
# Ctrl+C로 몽키 테스트나 UI를 닫을 때도 Compose가 종료한 뒤 컨테이너를 정리한다.
trap ':' INT
status=0
unset WEB_COVERAGE_DIR WEB_SERVER_COVERAGE_PATH
if printf '%s\n' "$@" | grep -Fxq -- --ui; then
    uiHost=127.0.0.1
    uiPort=$(jq -er '.portsAttributes | to_entries[] | select(.value.label == "Playwright UI").key' \
        "${WORKSPACE_ROOT:?}/.devcontainer/devcontainer.json")
    "${run[@]}" e2e-ui "$@" --ui-host="$uiHost" --ui-port="$uiPort" | print_ui_urls || status=$?
else
    if [[ ${#options[@]} == 0 ]] && ! printf '%s\n' "$@" | grep -Exq -- '--list|--help|-h'; then
        mkdir -p _output
        WEB_COVERAGE_DIR=$(mktemp -d _output/coverage-XXXXXXXX)
        # 실패한 실행에서 남은 서버의 카운터가 다음 실행에 섞이지 않게 한다.
        WEB_SERVER_COVERAGE_PATH="/tmp/${WEB_COVERAGE_DIR##*/}.json"
        export WEB_COVERAGE_DIR WEB_SERVER_COVERAGE_PATH
    fi
    "${run[@]}" e2e "$@" || status=$?
    if [[ -n ${WEB_COVERAGE_DIR-} ]]; then
        if ! docker compose cp "web:$WEB_SERVER_COVERAGE_PATH" "$WEB_COVERAGE_DIR/server.json" ||
            ! node instrumentation/report.cjs "$@"; then
            if [[ $status == 0 ]]; then status=1; fi
        fi
        rm -r "$WEB_COVERAGE_DIR"
    fi
fi
if [[ $status == 130 && (-n ${uiPort-} || ${#options[@]} -gt 0) ]]; then
    docker compose ps -aq --status running e2e e2e-ui | xargs -r docker wait >/dev/null
elif [[ $status != 0 ]]; then
    exit "$status"
fi

docker compose ps -aq --status exited e2e e2e-ui | xargs -r docker rm
docker compose down --rmi local web web-no-sentry api
