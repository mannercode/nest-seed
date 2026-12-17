#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

run_benchmark() {
    local SERVER_URL="http://nginx" OUTPUT_DIR HTML_REPORT JSON_SUMMARY
    local dirty commit changes engine containers images k6_image
    local -a k6_arguments
    OUTPUT_DIR="_output/$(date '+%Y%m%d-%H%M%S')"
    HTML_REPORT="${OUTPUT_DIR}/report.html"
    JSON_SUMMARY="${OUTPUT_DIR}/summary.json"

    mkdir -p _output
    mkdir "${OUTPUT_DIR}"

    dirty=false
    commit=$(git rev-parse HEAD)
    changes=$(git status --porcelain)
    if [[ -n "$changes" ]]; then dirty=true; fi
    engine=$(docker info -f '{{.OSType}}/{{.Architecture}} {{.NCPU}} CPUs {{.MemTotal}} bytes, Docker {{.ServerVersion}}')
    containers=$(docker compose ps -q)
    if [[ -z "$containers" ]]; then
        echo 'No running benchmark services' >&2
        exit 1
    fi
    images=$(printf '%s\n' "$containers" |
        xargs docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}} {{.Image}}' | sort)
    k6_image=$(docker compose config --images k6)

    k6_arguments=(
        run
        -e "SERVER_URL=${SERVER_URL}"
        -e "SUMMARY_PATH=${JSON_SUMMARY}"
        -e "BENCHMARK_COMMIT=${commit}"
        -e "BENCHMARK_DIRTY=${dirty}"
        -e "BENCHMARK_ENGINE=${engine}"
        -e "BENCHMARK_IMAGES=${images}"
        -e "BENCHMARK_K6_IMAGE=${k6_image}"
    )
    [[ -n "${DURATION_MS:-}" ]] && k6_arguments+=(-e "DURATION_MS=${DURATION_MS}")
    [[ -n "${WARMUP_MS:-}" ]] && k6_arguments+=(-e "WARMUP_MS=${WARMUP_MS}")
    k6_arguments+=(crud.js)

    docker compose run -w "$PWD" -u "$(id -u):$(id -g)" \
        -e K6_WEB_DASHBOARD=true -e K6_WEB_DASHBOARD_PORT=-1 \
        -e K6_WEB_DASHBOARD_PERIOD=2s -e "K6_WEB_DASHBOARD_EXPORT=${HTML_REPORT}" \
        k6 "${k6_arguments[@]}"

    echo "HTML: ${PWD}/${HTML_REPORT}"
    echo "JSON: ${PWD}/${JSON_SUMMARY}"
}

docker compose up -d --build --wait nginx
run_benchmark
docker compose ps -aq --status exited k6 | xargs -r docker rm
docker compose down -t 0 --rmi local nginx replica-api
