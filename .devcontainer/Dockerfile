# syntax=docker/dockerfile:1
FROM node:26.15-slim

ENV LANG=C.UTF-8

RUN set -eu; apt-get update; DEBIAN_FRONTEND=noninteractive \
    apt-get install -y --no-install-recommends \
    ca-certificates curl git iproute2 jq openssh-client procps shellcheck shfmt tree unzip; \
    rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    install -d -m 0755 /usr/share/keyrings; \
    curl -fsSL --retry 3 --retry-all-errors \
    "https://pkg.cloudflare.com/cloudflare-main.gpg" -o /usr/share/keyrings/cloudflare-main.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
    > /etc/apt/sources.list.d/cloudflared.list; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends cloudflared; \
    rm -rf /var/lib/apt/lists/*

RUN --mount=type=bind,source=package.json,target=/package.json \
    npm install -g "$(node -p 'require("/package.json").packageManager')"

RUN cat >> /home/node/.bashrc <<'BASHRC'
export PATH="$HOME/.local/bin:$PATH"
export GCC_COLORS='error=01;31:warning=01;35:note=01;36:caret=01;32:locus=01:quote=01'
case "$TERM" in
    xterm-color|*-256color) PS1='\[\033[32m\]\w\[\033[00m\] ' ;;
esac
BASHRC
