#!/bin/bash
set -euo pipefail

cd "${WORKSPACE_ROOT:?}/.devcontainer"
compose=(docker compose -p "${WORKSPACE_NAME:?}" --profile infra -f compose.yml -f compose.infra.yml)
services=$(
    "${compose[@]}" config --format json |
        jq -er '.services | to_entries[] | select(.value.profiles[]? == "infra") | .key'
)
mapfile -t infra <<<"$services"

case "$1" in
    reset)
        "${compose[@]}" down --volumes "${infra[@]}"
        ;;
    start)
        "${compose[@]}" up -d --no-build --no-recreate
        "${compose[@]}" rm -fv mongo-setup redis-setup s3-setup
        ;;
    stop)
        "${compose[@]}" stop "${infra[@]}"
        ;;
    *) exit 1 ;;
esac
