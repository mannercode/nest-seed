#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

socketPath="${XDG_RUNTIME_DIR:?}/docker.sock"
dockerHost=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
# Dev Container와 그 안에서 실행한 Compose가 같은 Docker 데몬을 써야 한다.
if [[ $dockerHost != "unix://$socketPath" ]]; then
    echo "Docker 컨텍스트가 $socketPath 소켓을 사용하도록 설정하세요." >&2
    exit 1
fi

workspaceDir=${PWD%/*}
workspaceFolderName=${workspaceDir##*/}
projectName=${workspaceFolderName,,}
projectName=${projectName//[^a-z0-9_-]/}
while [[ $projectName == [-_]* ]]; do
    projectName=${projectName:1}
done
if [[ -z $projectName ]]; then
    echo "폴더명 '$workspaceFolderName'에 영문자나 숫자가 없어 Compose 프로젝트명을 만들 수 없습니다." >&2
    exit 1
fi
if [[ $projectName != "$workspaceFolderName" ]]; then
    echo "[경고] Compose 프로젝트명을 정규화했습니다. '$workspaceFolderName' → '$projectName'" >&2
fi

mkdir -p "$HOME/.codex/$workspaceFolderName" "$HOME/.codex/skills" "$HOME/.config/gh"

# Compose가 경로의 특수문자를 변수나 주석으로 해석하지 않도록 한다.
escapedWorkspaceDir=${workspaceDir//\\/\\\\}
escapedWorkspaceDir=${escapedWorkspaceDir//\"/\\\"}
escapedWorkspaceDir=${escapedWorkspaceDir//\$/\\\$}
{
    printf 'WORKSPACE_ROOT="%s"\n' "$escapedWorkspaceDir"
    echo "COMPOSE_PROJECT_NAME=$projectName"
} >.env
