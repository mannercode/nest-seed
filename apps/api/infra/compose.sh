#!/bin/bash
set -euo pipefail

infra_dir="${WORKSPACE_ROOT:?}/apps/api/infra"
source "$WORKSPACE_ROOT/tools/dev-env.sh"

export COMPOSE_FILE="$infra_dir/compose.yml"
export COMPOSE_ENV_FILES="$infra_dir/.env.infra,$infra_dir/.env.api"
dev_container=${COMPOSE_PROJECT_NAME:?}
command_pid=

load_api_env() {
    load_env_file "$infra_dir/.env.infra" || return 1
    load_env_file "$infra_dir/.env.api" || return 1
    export RESTATE_DEPLOYMENT_URI="http://${COMPOSE_PROJECT_NAME:?}:${RESTATE_SERVICE_PORT:?}"
}

start_services() {
    if [[ $# == 1 && $1 == infra-setup ]]; then
        docker compose run --rm -T infra-setup
    else
        docker compose up -d --build --wait -- "$@"
    fi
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

# Dev Container를 테스트 네트워크에도 연결하면 mongo1 등 같은 이름이 두 주소로 해석된다.
# 같은 이미지의 임시 컨테이너에서 테스트를 실행하고 Restate도 이쪽으로 연결한다.
run_in_test_network() {
    local image key
    local -a args=()
    load_api_env || return 1
    image=$(docker inspect --format '{{.Image}}' "$dev_container")
    for key in $(sed -n 's/^\([A-Z_][A-Z_0-9]*\)=.*/\1/p' "$infra_dir"/.env.{infra,api}); do
        args+=(-e "$key")
    done
    for key in "${!RACE_@}" "${!CHAOS_@}" "${!SSE_@}" "${!VITEST_@}"; do
        args+=(-e "$key")
    done
    # 복구와 장애 시나리오만 테스트 프로젝트의 컨테이너를 재시작한다.
    if [[ $test_service == restate || ${TEST_NAME-} == replica-chaos ]]; then
        args+=(--group-add "$(stat -Lc %g /var/run/docker.sock)" -v /var/run/docker.sock:/var/run/docker.sock)
    fi
    docker run --rm --init --name "$COMPOSE_PROJECT_NAME" --network "$COMPOSE_PROJECT_NAME" \
        --user "$(id -u):$(id -g)" --workdir "$PWD" -v "$WORKSPACE_ROOT:$WORKSPACE_ROOT" \
        -e WORKSPACE_ROOT -e COMPOSE_FILE -e COMPOSE_PROJECT_NAME -e CI \
        -e RESTATE_DEPLOYMENT_URI \
        -e SERVER_URL -e INNER_ITERATIONS -e HTTP_REQUEST_TIMEOUT_MS -e MESSAGES_PER_INNER \
        "${args[@]}" --entrypoint "$1" "$image" "${@:2}"
}

remove_test_stack() {
    local status=0 containers
    containers=$(docker ps -aq --filter "name=^/${COMPOSE_PROJECT_NAME}$" --filter "network=$COMPOSE_PROJECT_NAME") || status=1
    if [[ -n $containers ]]; then docker rm -f "$containers" || status=1; fi
    docker compose down --volumes --remove-orphans --rmi local --timeout 0 || status=1
    return "$status"
}

run_test() {
    if [[ $test_service != -- ]]; then start_services "$test_service"; fi
    "$@"
}

with_test_stack() {
    test_service=${1:?test service or -- required}
    shift
    : "${1:?test command required}"
    export COMPOSE_PROJECT_NAME="${dev_container}-test"
    COMPOSE_FILE+=":$infra_dir/compose.test.yml"
    docker compose config --quiet
    # 다른 복사본의 폴더명이 -test로 끝나면 그 개발 네트워크와 이름이 겹칠 수 있다.
    local foreign_network
    foreign_network=$(docker network ls --filter "name=^${COMPOSE_PROJECT_NAME}$" \
        --format '{{if ne .Name (.Label "com.docker.compose.project")}}{{.Name}}{{end}}')
    if [[ -n $foreign_network ]]; then
        echo "$foreign_network 네트워크를 다른 환경에서 사용하고 있습니다. 저장소 폴더 이름을 확인하세요." >&2
        return 1
    fi
    trap 'finish_stack "$?" remove_test_stack' EXIT
    run_command run_test "$@"
    exit 0
}

stop_started_services() {
    local running service
    local -a started=()
    running=$(docker compose ps --services --status running) || return 1
    for service in $running; do
        if ! grep -Fxq "$service" <<<"$already_running"; then started+=("$service"); fi
    done
    if ((${#started[@]})); then docker compose stop "${started[@]}"; fi
}

run_dev() {
    start_services infra-setup
    # 함께 시작하는 웹에는 API 설정을 전달하지 않는다.
    unset COMPOSE_FILE COMPOSE_ENV_FILES
    exec "$@"
}

# 데이터가 컨테이너에 남는 Redis 등을 Compose가 설정 변경으로 재생성하기 전에 확인한다.
check_existing_services() {
    local ids existing hashes service hash
    ids=$(docker compose ps -aq)
    if [[ -z $ids ]]; then return; fi
    existing=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.config-hash"}}' \
        ${ids//$'\n'/ })
    hashes=$(docker compose config --hash '*')
    while read -r service hash; do
        case "$service" in
            api|web|*-setup) continue ;;
        esac
        if ! grep -Fxq "$service $hash" <<<"$hashes"; then
            echo "$service 설정이 기존 컨테이너와 다릅니다. 설정을 복원하거나 데이터를 백업하고 pnpm -C apps/api run infra:reset을 실행하세요." >&2
            return 1
        fi
    done <<<"$existing"
}

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi
command=${1:?expected dev, serve, up, stop, reset or test}
shift
if [[ $command == serve ]]; then
    : "${1:?development server required}"
    load_api_env
    exec "$@"
fi
if [[ $command == test ]]; then
    service=${1:?test service required}
    shift
    with_test_stack "$service" run_in_test_network "$@"
fi
if [[ $command == up || $command == stop ]]; then
    load_web_port
    COMPOSE_FILE+=":${WORKSPACE_ROOT}/${1:?app compose file required}"
    shift
fi

# 개발 서버를 두 번 띄우거나 실행 중에 reset해서 다른 명령의 자원을 중단하지 않는다.
exec 9>"/tmp/${COMPOSE_PROJECT_NAME}.api.lock"
flock -n 9 || { echo 'API 개발 환경을 이미 사용 중입니다.' >&2; exit 1; }
docker compose config --quiet
if [[ $command == up || $command == dev ]]; then
    check_existing_services
    already_running=$(docker compose ps --services --status running)
    trap 'finish_stack "$?" stop_started_services' EXIT
fi
case "$command" in
    up)
        run_command start_services "$@"
        trap - EXIT
        ;;
    stop)
        docker compose stop "$@"
        ;;
    dev)
        : "${1:?development command required}"
        run_command run_dev "$@"
        ;;
    reset)
        if (($#)); then echo 'reset takes no arguments' >&2; exit 2; fi
        docker compose down --volumes --remove-orphans
        already_running=
        trap 'finish_stack "$?" stop_started_services' EXIT
        run_command start_services infra-setup
        ;;
    *) echo "Unknown command: $command" >&2; exit 2 ;;
esac
