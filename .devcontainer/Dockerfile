# syntax=docker/dockerfile:1
FROM node:26.15-slim

ENV LANG=C.UTF-8

RUN set -eu; apt-get update; DEBIAN_FRONTEND=noninteractive \
    apt-get install -y --no-install-recommends \
    ca-certificates curl git iproute2 jq openssh-client procps shellcheck shfmt tree unzip; \
    rm -rf /var/lib/apt/lists/*

RUN --mount=type=bind,source=package.json,target=/package.json \
    npm install -g "$(node -p 'require("/package.json").packageManager')"

RUN tee -a /root/.bashrc /home/node/.bashrc >/dev/null <<'BASHRC'
export PATH="$HOME/.local/bin:$PATH"
export GCC_COLORS='error=01;31:warning=01;35:note=01;36:caret=01;32:locus=01:quote=01'
case "$TERM" in
    xterm-color|*-256color) PS1='\[\033[32m\]\w\[\033[00m\] ' ;;
esac
BASHRC
