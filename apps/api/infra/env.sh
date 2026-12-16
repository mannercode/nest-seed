#!/bin/bash
set -euo pipefail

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

: "${1:?command required}"
infra_dir="${WORKSPACE_ROOT:?}/apps/api/infra"
load_env_file "$infra_dir/.env.infra"
load_env_file "$infra_dir/.env.api"
export RESTATE_DEPLOYMENT_URI="http://${COMPOSE_PROJECT_NAME:?}:${RESTATE_SERVICE_PORT:?}"
exec "$@"
