#!/bin/bash
set -euo pipefail

infra_dir="${WORKSPACE_ROOT:?}/apps/api/infra"
source "$WORKSPACE_ROOT/tools/dev-env.sh"

export COMPOSE_FILE="$infra_dir/compose.yml"
export COMPOSE_ENV_FILES="$infra_dir/.env.infra,$infra_dir/.env.api"
dev_container=${COMPOSE_PROJECT_NAME:?}
command_pid=

start_services() {
    docker compose up -d --build --wait -- "$@"
}

stack_diagnostics() {
    timeout 10s docker compose ps --all >&2 || :
    timeout 30s docker compose logs --no-color --tail 50 >&2 || :
}

# 종료 신호를 명령과 그 자식에게 함께 보낸 뒤 인프라를 정리한다.
run_command() {
    set -m
    # 백그라운드 프로세스 그룹이 터미널을 읽으면 SIGTTIN으로 중지된다.
    "$@" </dev/null &
    command_pid=$!
    wait "$command_pid"
    command_pid=
}

finish_stack() {
    local status=$1 cleanup=$2
    trap - EXIT
    trap '' HUP INT TERM
    if [[ -n $command_pid ]] && kill -TERM -- "-$command_pid" 2>/dev/null; then
        wait "$command_pid" || :
        pidwait -g "$command_pid" || [[ $? == 1 ]] || status=1
    fi
    if ((status && status < 128)); then stack_diagnostics; fi
    "$cleanup" || status=1
    exit "$status"
}

trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Dev Container를 두 네트워크에 연결하면 mongo1 등 같은 이름이 두 주소로 해석된다.
# API 문서와 복제본 검사는 API 컨테이너와 같은 네트워크에서 실행한다.
run_in_test_network() {
    local image key
    local -a args=()
    image=$(docker inspect --format '{{.Image}}' "$dev_container") || return 1
    for key in "${!RACE_@}" "${!CHAOS_@}" "${!SSE_@}"; do
        args+=(-e "$key")
    done
    if [[ ${TEST_NAME-} == replica-chaos ]]; then
        args+=(--group-add "$(stat -Lc %g /var/run/docker.sock)" -v /var/run/docker.sock:/var/run/docker.sock)
    fi
    docker run --rm --init --name "$COMPOSE_PROJECT_NAME" --network "$COMPOSE_PROJECT_NAME" \
        --user "$(id -u):$(id -g)" --workdir "$PWD" -v "$WORKSPACE_ROOT:$WORKSPACE_ROOT" \
        -e WORKSPACE_ROOT -e COMPOSE_FILE -e COMPOSE_ENV_FILES -e COMPOSE_PROJECT_NAME -e CI \
        -e SERVER_URL -e INNER_ITERATIONS -e HTTP_REQUEST_TIMEOUT_MS -e MESSAGES_PER_INNER \
        "${args[@]}" --entrypoint "$1" "$image" "${@:2}"
}

remove_container_project() {
    docker compose down --volumes --remove-orphans --rmi local "$@"
}

remove_test_stack() {
    local status=0 containers
    containers=$(docker ps -aq --filter "name=^/${COMPOSE_PROJECT_NAME}$" --filter "network=$COMPOSE_PROJECT_NAME") || status=1
    if [[ -n $containers ]]; then docker rm -f "$containers" || status=1; fi
    remove_container_project --timeout 0 || status=1
    return "$status"
}

run_test() {
    local service=$1
    shift
    if [[ $service != -- ]]; then start_services "$service"; fi
    "$@"
}

include_web() {
    load_web_port
    COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/web/compose.yml"
}

use_container_project() {
    export COMPOSE_PROJECT_NAME="${dev_container}-test"
    COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/api/compose.yml"
    docker compose config --quiet
}

with_test_stack() {
    : "${1:?test service or -- required}" "${2:?test command required}"
    use_container_project
    trap 'finish_stack "$?" remove_test_stack' EXIT
    run_command run_test "$@"
    exit 0
}

rollback_start() {
    if [[ $command == up && -z $already_running ]]; then
        remove_container_project
        return
    fi
    local running service
    local -a started=()
    running=$(docker compose ps --services --status running) || return 1
    for service in $running; do
        if ! grep -Fxq "$service" <<<"$already_running"; then started+=("$service"); fi
    done
    if ((${#started[@]})); then docker compose stop "${started[@]}"; fi
}

start_and_keep_services() {
    already_running=$(docker compose ps --services --status running)
    trap 'finish_stack "$?" rollback_start' EXIT
    run_command "$@"
    trap - EXIT
}

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi
command=${1:?expected up or down}
shift
if [[ $command != up && $command != down ]]; then
    echo "Unknown command: $command" >&2
    exit 2
fi

# package.json의 Compose 옵션과 사용자가 지정한 서비스 이름을 --로 구분한다.
options=()
while [[ ${1-} != -- ]]; do
    options+=("${1:?expected -- before service names}")
    shift
done
shift
if [[ $command == down && $# != 0 ]]; then
    echo 'down takes no service arguments' >&2
    exit 2
fi
if [[ $# != 1 || $1 != api ]]; then include_web; fi
use_container_project
if [[ $command == down ]]; then
    exec docker compose down "${options[@]}"
else
    start_and_keep_services docker compose up "${options[@]}" -- "$@"
fi
