#!/bin/bash
set -euo pipefail

workspaceName=${PWD##*/}
socketPath="${XDG_RUNTIME_DIR:?}/docker.sock"
dockerHost=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
# Dev Container와 그 안에서 실행한 Compose가 같은 Docker 데몬을 써야 한다.
if [[ $dockerHost != "unix://$socketPath" ]]; then
    echo "Docker 컨텍스트가 $socketPath 소켓을 사용하도록 설정하세요." >&2
    exit 1
fi

mkdir -p "$HOME/.codex/$workspaceName" "$HOME/.codex/skills" "$HOME/.config/gh"

{
    echo "WORKSPACE_ROOT=$PWD"
    echo "WORKSPACE_NAME=$workspaceName"
    # Ryuk에 마운트할 소켓 경로는 Docker 호스트 기준이다.
    echo "TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=$socketPath"
} >.devcontainer/.env
