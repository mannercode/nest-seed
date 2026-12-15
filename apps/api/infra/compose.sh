#!/bin/bash
set -euo pipefail

load_infra_env() {
    infra_dir="${WORKSPACE_ROOT:?}/apps/api/infra"
    dev_container=${COMPOSE_PROJECT_NAME:?}
    export COMPOSE_FILE="$infra_dir/compose.yml"
    export COMPOSE_ENV_FILES="$infra_dir/.env.infra,$infra_dir/.env.api"
}

load_test_env() {
    load_infra_env
    # apps:cleanup을 단독으로 실행해도 개발 프로젝트를 삭제하지 않도록 -p에 쓸 값을 따로 둔다.
    export APPS_PROJECT="${dev_container}-test"
    export COMPOSE_PROJECT_NAME="$APPS_PROJECT"
    COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/api/compose.yml"
}

load_client_env() {
    load_test_env
    COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/api/tests/compose.yml"
    CLIENT_IMAGE=$(docker inspect --format '{{.Image}}' "$dev_container")
    export CLIENT_IMAGE
}

# Compose의 format: raw와 같이 = 뒤의 값을 셸에서 해석하지 않는다.
# 명령에서 지정한 값이 우선하며, 키를 나열하면 해당 값만 가져온다.
load_env_file() {
    local file=$1 line key
    shift
    while IFS= read -r line || [[ -n $line ]]; do
        line=${line%$'\r'}
        if [[ $line =~ ^[[:space:]]*(#|$) ]]; then continue; fi
        if [[ ! $line =~ ^[A-Z_][A-Z_0-9]*= ]]; then
            echo "$file 환경 변수는 KEY=value 형식으로 작성하세요." >&2
            return 1
        fi
        key=${line%%=*}
        if (($#)) && [[ " $* " != *" $key "* ]]; then continue; fi
        if [[ ! -v $key ]]; then export "$key=${line#*=}" || return 1; fi
    done <"$file" || return 1
    for key; do
        if [[ -z ${!key-} ]]; then
            echo "$key 값이 없습니다. $file 파일을 확인하세요." >&2
            return 1
        fi
    done
}

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi

# 기동에 실패하면 기존에 실행 중이던 서비스는 유지한다.
start_infra() {
    local previous running service status
    local -a started=()
    previous=$(docker compose ps --services --status running)
    if docker compose run --rm -T infra-setup; then return 0; else status=$?; fi
    timeout 10s docker compose ps --all >&2 || :
    timeout 30s docker compose logs --no-color --tail 50 >&2 || :
    running=$(docker compose ps --services --status running)
    for service in $running; do
        if ! grep -Fxq "$service" <<<"$previous"; then started+=("$service"); fi
    done
    if ((${#started[@]})); then docker compose stop "${started[@]}"; fi
    return "$status"
}

load_api_env() {
    load_env_file "$infra_dir/.env.infra" || return 1
    load_env_file "$infra_dir/.env.api" || return 1
    export RESTATE_DEPLOYMENT_URI="http://${dev_container}:${RESTATE_SERVICE_PORT:?}"
}

# 데이터가 컨테이너에 남는 Redis 등을 Compose가 설정 변경으로 재생성하기 전에 확인한다.
check_existing_services() {
    local ids existing hashes service hash
    ids=$(docker compose ps -aq --orphans=false)
    if [[ -z $ids ]]; then return; fi
    existing=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.config-hash"}}' \
        ${ids//$'\n'/ })
    hashes=$(docker compose config --hash '*')
    while read -r service hash; do
        if [[ $service == *-setup ]]; then continue; fi
        if ! grep -Fxq "$service $hash" <<<"$hashes"; then
            echo "$service 설정이 기존 컨테이너와 다릅니다. 설정을 복원하거나 데이터를 백업하고 pnpm -C apps/api run infra:reset을 실행하세요." >&2
            return 1
        fi
    done <<<"$existing"
}

load_infra_env
command=${1:?expected setup, reset, dev or exec}
shift

# 개발 서버가 실행 중일 때 공유 인프라를 재설정하지 않는다.
if [[ $command == dev || $command == setup || $command == reset ]]; then
    exec 9>"/tmp/${dev_container}.api.lock"
    flock -n 9 || {
        echo 'API 개발 환경을 이미 사용 중입니다.' >&2
        exit 1
    }
fi

case "$command" in
    dev | exec)
        : "${1:?command required}"
        load_api_env
        exec "$@"
        ;;
    setup | reset)
        if (($#)); then
            echo "$command takes no arguments" >&2
            exit 2
        fi
        docker compose config --quiet
        if [[ $command == reset ]]; then
            docker compose down --volumes --remove-orphans
        else
            check_existing_services
        fi
        start_infra
        ;;
    *)
        echo "Unknown command: $command" >&2
        exit 2
        ;;
esac
