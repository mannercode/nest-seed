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

# Ryuk에 마운트할 소켓 경로는 Docker 호스트 기준이다.
securityOptions=$(docker info --format '{{json .SecurityOptions}}')
{
    echo "WORKSPACE_ROOT=$PWD"
    echo "WORKSPACE_NAME=$workspaceName"
    echo "TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=$socketPath"
    if [[ $securityOptions == *'"name=rootless"'* ]]; then
        # 루트리스 Docker의 공개 포트는 브리지 게이트웨이 대신 호스트 IP로 접속한다.
        # 문서용 주소로 경로만 조회하며 패킷은 보내지 않는다.
        hostIp=$(ip -4 route get 192.0.2.1 | sed -nE 's/.* src ([0-9.]+).*/\1/p')
        echo "TESTCONTAINERS_HOST_OVERRIDE=${hostIp:?}"
    fi
} >.devcontainer/.env
