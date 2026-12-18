#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

options=()
if [[ ${1-} == --monkey ]]; then
    if [[ $# -lt 3 || ! $2 =~ ^[0-9]+$ || ! $3 =~ ^[1-9][0-9]*$ ]]; then
        echo 'Usage: pnpm -C apps/web test:monkey <seed> <steps> [Playwright options]' >&2
        exit 2
    fi
    options=(-e "MONKEY_SEED=$2" -e "MONKEY_STEPS=$3")
    shift 3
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
if printf '%s\n' "$@" | grep -Fxq -- --ui; then
    uiHost=127.0.0.1
    uiPort=$(jq -er '.portsAttributes | to_entries[] | select(.value.label == "Playwright UI").key' \
        "${WORKSPACE_ROOT:?}/.devcontainer/devcontainer.json")
    # Ctrl+C로 UI를 닫을 때도 Compose가 종료한 뒤 컨테이너를 정리한다.
    trap ':' INT
    "${run[@]}" e2e-ui "$@" --ui-host="$uiHost" --ui-port="$uiPort" | print_ui_urls || {
        status=$?
        if [[ $status != 130 ]]; then exit "$status"; fi
    }
else
    "${run[@]}" e2e "$@"
fi

docker compose ps -aq --status exited e2e e2e-ui | xargs -r docker rm
docker compose down --rmi local web api
