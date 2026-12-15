#!/bin/bash
set -euo pipefail

source "${WORKSPACE_ROOT:?}/apps/api/infra/compose.sh"

load_apps_env() {
    load_infra_env
    # apps:cleanup을 단독으로 실행해도 개발 프로젝트를 삭제하지 않도록 -p에 쓸 값을 따로 둔다.
    export APPS_PROJECT="${dev_container}-test"
    export COMPOSE_PROJECT_NAME="$APPS_PROJECT"
    COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/api/compose.yml"
    local file
    for file; do
        COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/$file"
    done
}

load_client_env() {
    load_apps_env api/tests/compose.yml
    CLIENT_IMAGE=$(docker inspect --format '{{.Image}}' "$dev_container")
    export CLIENT_IMAGE
}

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi

load_apps_env
command=${1:?}
shift
if [[ $# != 1 || $1 != api ]]; then COMPOSE_FILE+=":$WORKSPACE_ROOT/apps/web/compose.yml"; fi

case "$command" in
    up)
        start_and_keep_services docker compose up -d --build --wait -- "$@"
        ;;
    down)
        if (($#)); then
            echo 'down takes no service arguments' >&2
            exit 2
        fi
        exec docker compose down --volumes --remove-orphans --rmi local
        ;;
    *)
        echo "Unknown command: $command" >&2
        exit 2
        ;;
esac
