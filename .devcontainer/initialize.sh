#!/bin/bash
set -euo pipefail

workspaceFolderName=${PWD##*/}
socketPath="${XDG_RUNTIME_DIR:?}/docker.sock"
dockerHost=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
# Dev Container와 그 안에서 실행한 Compose가 같은 Docker 데몬을 써야 한다.
if [[ $dockerHost != "unix://$socketPath" ]]; then
    echo "Docker 컨텍스트가 $socketPath 소켓을 사용하도록 설정하세요." >&2
    exit 1
fi

mkdir -p "$HOME/.codex/$workspaceFolderName" "$HOME/.codex/skills" "$HOME/.config/gh"

{
    echo "WORKSPACE_ROOT=$PWD"
    echo "WORKSPACE_FOLDER_NAME=$workspaceFolderName"
} >.devcontainer/.env
