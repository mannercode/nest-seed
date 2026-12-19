#!/bin/bash
set -euo pipefail
VALUES_PATH=$(realpath -e -- "${VALUES_PATH:?}")
cd -- "$(dirname -- "$0")"
kube=(kubectl --context "${KUBE_CONTEXT:?}" --namespace "${NAMESPACE:?}")
"${kube[@]}" create configmap nest-release-lock --from-literal=action=platform
trap '"${kube[@]}" delete configmap nest-release-lock' EXIT
# 트래픽 전환용 Service는 최초에 한 번만 만든다. Helm으로 인프라를 갱신해도 선택자를 보존한다.
service=$("${kube[@]}" get service nest-web --ignore-not-found -o name)
if [[ -z $service ]]; then
    "${kube[@]}" create -f - <<'YAML'
apiVersion: v1
kind: Service
metadata:
  name: nest-web
spec:
  selector:
    app.kubernetes.io/name: nest-web
    nest-seed.io/release: inactive
  ports: [{name: http, port: 3200, targetPort: http}]
YAML
fi
helm upgrade --install nest-platform ../runtime --kube-context "$KUBE_CONTEXT" --namespace "$NAMESPACE" \
    --values "${VALUES_PATH:?}" --set phase=platform --atomic
