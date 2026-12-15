#!/bin/bash
set -euo pipefail
shopt -s dotglob

specs=(apps/api/api-docs/specs/*.spec)
git ls-files -z -- '*.sh' '.husky/*' | {
    mapfile -d '' -t scripts
    shfmt -d "${scripts[@]}" apps/api/api-docs/common.fixture "${specs[@]}"
    # run.sh에서 불러오는 common.fixture도 함께 검사한다.
    shellcheck --severity=warning -ax "${scripts[@]}"
}
shellcheck --shell=bash --severity=warning "${specs[@]}"
