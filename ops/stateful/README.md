# NATS와 Restate 고가용성 구성

기존 Kubernetes 클러스터에 NATS와 Restate를 직접 운영할 때 사용한다. [앱](../runtime/example.yaml), NATS, Restate의 네임스페이스를 분리한다. NetworkPolicy를 적용하는 CNI와 서로 다른 노드 세 대 이상, 노드별 영속 볼륨이 필요하다. [예시](example.yaml)는 앱에 `nest-production`, NATS에 `messaging`, Restate에 `restate`를 쓴다.

## 준비

- 먼저 NATS와 Restate 전용 네임스페이스를 만든다. 오퍼레이터는 `restate.clusterName`과 이름이 같은 네임스페이스를 사용한다. 이곳에는 모든 파드에 대한 기본 차단 정책이 적용된다.
- 클러스터의 DNS 도메인이 `cluster.local`과 다르면 NATS의 `nats.config.cluster.routeURLs.k8sClusterDomain`과 오퍼레이터 차트의 `clusterDns`를 실제 값으로 맞춘다. 아래 인증서의 SAN도 바뀐다.
- NATS 네임스페이스에 `nats-auth` Secret을 만든다. `NATS_TOKEN`은 앱의 `nest-api` Secret과 동일하게 지정한다. 토큰을 바꾸면 두 서비스의 프로세스가 새 값을 읽도록 재배포해야 한다.
- `nats-server-tls`에는 API가 접속하는 `NATS_HOST`의 서버 인증서를 넣는다. 사설 CA를 쓴다면 앱의 `privateCa`를 켜고 `nest-ca` ConfigMap의 `ca.crt`에 해당 CA를 넣는다.
- [NATS 노드 간 mTLS](https://docs.nats.io/learn/security/encryption)에 쓸 `nats-route-tls`에는 서버와 클라이언트 용도를 모두 허용한 인증서를 넣는다. DNS SAN은 예시 기준 `*.nats-headless.messaging.svc.cluster.local`이다. 두 TLS Secret은 `tls.crt`와 `tls.key`를 사용한다. 노드 간 전용 CA를 `nats-route-ca` ConfigMap의 `ca.crt`에 넣는다.
- [Restate 스냅샷](https://docs.restate.dev/server/snapshots) 전용 S3 경로에 목록 조회와 객체 읽기·쓰기·삭제 권한을 부여한다. S3 호환 스토리지는 ETag 조건부 쓰기를 지원해야 한다.
- Restate 네임스페이스의 `snapshot-credentials` Secret에 `AWS_ACCESS_KEY_ID`와 `AWS_SECRET_ACCESS_KEY`를 넣는다. EKS에서 IRSA를 쓰면 `credentialsSecret`을 비우고 `serviceAccountAnnotations`에 `eks.amazonaws.com/role-arn`을 지정한다. 신뢰 정책의 주체는 예시 기준 `system:serviceaccount:restate:restate`다.
- 사설 S3 호환 스토리지는 `endpoint`에 HTTPS 주소를 넣는다. S3나 STS가 사설 IP로 연결되면 `restate.snapshots.networkEgressRules`에 해당 목적지와 포트를 허용한다.
- MongoDB는 장애 영역을 나눈 복제 세트와 시점 복구를 제공해야 한다. Redis는 모든 슬롯에 장애 전환할 복제본을 두고 클라이언트가 자동으로 발견하는 노드에도 TLS로 접속할 수 있어야 한다. 세션·락이 만료 전에 사라지지 않도록 메모리 사용량과 키 축출을 감시한다.

## 검증과 설치

저장소 루트에서 실행한다. 새 클러스터를 만들기 전에 [Restate Operator](https://github.com/restatedev/restate-operator/tree/v3.4.2) 3.4.2와 CRD를 설치한다. 이미 운영 중인 클러스터에는 기존 설치와의 호환성을 확인한다.

```bash
helm repo add nats https://nats-io.github.io/k8s/helm/charts/
helm dependency build ops/stateful
helm lint --strict ops/stateful --namespace messaging --kube-version 1.35 -f ops/stateful/example.yaml
helm template stateful ops/stateful --namespace messaging --kube-version 1.35 -f ops/stateful/example.yaml
```

운영 값은 저장소 밖의 파일에 둔다. `STATEFUL_VALUES`에 그 파일의 경로를 지정한다. `PROVISION_TIMEOUT`에는 새 볼륨 할당과 초기 프로비저닝까지 허용할 시간을 지정한다. 아래 명령은 예시의 네임스페이스와 클러스터 이름을 쓴다.

```bash
helm install restate-operator oci://ghcr.io/restatedev/restate-operator-helm \
    --version 3.4.2 --namespace restate-operator --create-namespace --wait
helm upgrade --install stateful ops/stateful --namespace messaging \
    --values "${STATEFUL_VALUES:?}" --wait
kubectl wait --for=condition=Ready restatecluster/restate --timeout="${PROVISION_TIMEOUT:?}"
kubectl -n restate rollout status statefulset/restate
```

## 서비스 연결

- `NATS_HOST=nats.messaging.svc`, `NATS_PORT=4222`, `NATS_TLS=true`, `NATS_STREAM_REPLICAS=3`을 사용한다. 기존 스트림을 이전한다면 서버에서 복제 수를 먼저 맞춘다.
- 앱의 `restateNamespace`를 클러스터 이름과 일치시킨다. API는 `http://restate.restate.svc:8080`으로 호출하고 Restate는 API의 HTTP/2 포트 9080으로 연결한다. 이 통신은 클러스터 내부 평문이므로 전송 암호화가 필요할 때는 CNI 암호화나 서비스 메시를 설정한다. 배포자는 권한이 있는 환경에서만 관리 포트 9070에 접근한다.
- [관측 환경](../observability/README.md)은 앱이 보낸 OTLP를 수집한다. NATS의 8222와 Restate의 5122는 모니터링 네임스페이스에 열리지 않는다.
- Restate의 초기 프로비저닝은 오퍼레이터가 담당한다. 새 클러스터에서 `status.provisioned`가 `true`인지 확인하고 실제 스냅샷 생성과 복구를 검증한다. Restate 1.8.2 기본 설정에서는 파티션별로 한 시간 경과와 10만 레코드 처리를 모두 충족해야 자동 스냅샷이 생성된다. 스냅샷만으로 클러스터의 메타데이터와 전체 저널을 복구할 수는 없다.
- Helm 릴리스를 제거해도 `RestateCluster` 리소스를 유지한다. 클러스터 이름과 스토리지 클래스는 첫 배포 전에 정한다. 변경하려면 먼저 데이터 이전 계획을 세운다.
