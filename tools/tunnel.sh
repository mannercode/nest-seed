#!/bin/bash
set -euo pipefail

source "${WORKSPACE_ROOT:?}/tools/dev-env.sh"
load_web_port
exec cloudflared tunnel --url "http://localhost:${WEB_PORT:?}" > >(sed -u 's/^/web: /') 2>&1
