#!/bin/bash
# 실제 배포 권한 없이 매니페스트와 전환 조건을 검증한다.
set -euo pipefail
cd -- "${WORKSPACE_ROOT:?}"

node --test ops/release/*.test.mjs
version=1.34.0
digest=$(printf 'a%.0s' {1..64})
image="example.invalid/api@sha256:$digest"
for phase in platform migration release; do
    options=(--kube-version "$version" -f ops/runtime/example.yaml --set "phase=$phase,revision=sample,images.api=$image,images.web=example.invalid/web@sha256:$digest")
    helm lint --strict ops/runtime "${options[@]}"
    helm template nest ops/runtime "${options[@]}" | kubeconform -strict -summary -kubernetes-version "$version"
done
for mode in backup verify restore-photos; do
    options=(--kube-version "$version" --set "mode=$mode,apiImage=$image,mongoImage=mongo,backupPvc=backup,s3Credentials=static"
        --set-string 'schedule=0 0 * * *' --set-string snapshot=11111111-2222-3333-4444-555555555555)
    helm lint --strict ops/data "${options[@]}"
    helm template nest-backup ops/data "${options[@]}" | kubeconform -strict -summary -kubernetes-version "$version"
done
kubectl kustomize ops/observability | kubeconform -strict -summary -kubernetes-version "$version"
schemaDir=$(mktemp -d)
trap 'rm -rf -- "$schemaDir"' EXIT
curl -fsSL https://raw.githubusercontent.com/restatedev/restate-operator/v3.4.2/crd/restateclusters.yaml -o "$schemaDir/restateclusters.yaml"
echo "e8b8252a34a7f491de5d9b7b97043c0aafb2ba162e738ffc23678f60b0e5f5f7  $schemaDir/restateclusters.yaml" | sha256sum -c -
yq -o=json '.spec.versions[] | select(.name == "v1") | .schema.openAPIV3Schema' "$schemaDir/restateclusters.yaml" >"$schemaDir/restatecluster.json"
helm dependency build ops/stateful
helm lint --strict ops/stateful --namespace messaging --kube-version "$version" -f ops/stateful/example.yaml
helm template stateful ops/stateful --namespace messaging --kube-version "$version" -f ops/stateful/example.yaml |
    kubeconform -schema-location default -schema-location "$schemaDir/{{.ResourceKind}}.json" -strict -summary -kubernetes-version "$version"

terraform -chdir=ops/aws fmt -check
terraform -chdir=ops/aws init -backend=false -lockfile=readonly
terraform -chdir=ops/aws validate
terraform -chdir=ops/aws test
