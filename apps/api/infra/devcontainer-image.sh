#!/bin/bash
set -euo pipefail

container_id=$(docker container ls --quiet --no-trunc --filter status=running \
    --filter "label=devcontainer.local_folder=${WORKSPACE_ROOT:?}")
if [[ -z $container_id || $container_id == *$'\n'* ]]; then
    echo "$WORKSPACE_ROOT 경로에서 실행 중인 Dev Container가 하나여야 합니다." >&2
    exit 1
fi

exec docker container inspect --format '{{.Image}}' "$container_id"
