#!/bin/bash
set -euo pipefail

source "${WORKSPACE_ROOT:?}/tools/compose.sh"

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
        start_and_keep_services docker compose run --rm -T infra-setup
        ;;
    *)
        echo "Unknown command: $command" >&2
        exit 2
        ;;
esac
