#!/bin/bash
set -euo pipefail

source "${WORKSPACE_ROOT:?}/tools/dev-env.sh"
load_web_port
load_env_file "$WORKSPACE_ROOT/apps/api/infra/.env.infra" API_PORT S3_ENDPOINT S3_BUCKET

mode=${1:?}
shift
exec next "$mode" -p "${WEB_PORT:?}" "$@"
