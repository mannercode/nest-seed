#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")"

docker compose up -d --build --wait nginx

outputDir="_output/$(date '+%Y%m%d-%H%M%S')"
htmlPath="$outputDir/report.html"
summaryPath="$outputDir/summary.json"
mkdir -p _output
mkdir "$outputDir"

commit=$(git rev-parse HEAD)
changes=$(git status --porcelain)
dirty=false
if [[ -n $changes ]]; then dirty=true; fi
engine=$(docker info -f '{{.OSType}}/{{.Architecture}} {{.NCPU}} CPUs {{.MemTotal}} bytes, Docker {{.ServerVersion}}')
images=$({
    docker compose ps -q
    docker compose -p "${DEVCONTAINER_PROJECT_NAME:?}" -f "${WORKSPACE_ROOT:?}/.devcontainer/compose.yml" ps --format json |
        jq -r 'select(.Service != "devcontainer") | .ID'
} |
    xargs docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}} {{.Image}}' | sort)
k6_image=$(docker compose config --images k6)

docker compose run -w "$PWD" -u "$(id -u):$(id -g)" \
    -e K6_WEB_DASHBOARD=true -e K6_WEB_DASHBOARD_PORT=-1 \
    -e K6_WEB_DASHBOARD_PERIOD=2s -e "K6_WEB_DASHBOARD_EXPORT=$htmlPath" \
    -e SERVER_URL=http://nginx -e "SUMMARY_PATH=$summaryPath" \
    -e DURATION_MS -e WARMUP_MS \
    -e "BENCHMARK_COMMIT=$commit" -e "BENCHMARK_DIRTY=$dirty" \
    -e "BENCHMARK_ENGINE=$engine" -e "BENCHMARK_IMAGES=$images" \
    -e "BENCHMARK_K6_IMAGE=$k6_image" \
    k6 run user-profile.js

echo "HTML: $PWD/$htmlPath"
echo "JSON: $PWD/$summaryPath"

docker compose ps -aq --status exited k6 | xargs docker rm
docker compose down -t 0 --rmi local nginx replica-api
