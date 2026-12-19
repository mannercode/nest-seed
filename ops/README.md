# 운영 배포

기존 Kubernetes 클러스터에 HTTPS 진입점, 웹과 API를 배포한다. AWS에서는 EKS와 [선택 사항인 S3·IAM·백업·예산 Terraform](aws/README.md)을 조합할 수 있다. 클러스터, 레지스트리, DNS, DB와 관측 저장소는 운영 환경에서 준비한다. 개발용 Compose의 데이터와 키를 사용하지 않는다.

## 배포 전 확인

- Kubernetes 1.33 이상, NetworkPolicy를 적용하는 CNI, 리소스 메트릭 API, 이미지 다운로드 권한과 여러 노드를 준비한다. 운영 네임스페이스에는 배포 주체만 워크로드를 만들 수 있게 한다. 아래 예시는 앱에 `nest-production`을 쓴다.
- [MongoDB 복제 세트, Redis Cluster, NATS JetStream과 Restate](stateful/README.md)를 연결한다. 환경별로 DB, 버킷과 `PROJECT_ID`를 분리한다. [시점 복구와 사진 백업](data/README.md)의 허용 손실 시간과 복구 목표 시간을 정한다.
- [OpenTelemetry Collector와 경보](observability/README.md)를 준비한다. 외부 감시는 공개 주소의 `/api/users/viewer`를 사용한다. API의 [상태 확인 경로](../apps/api/README.md#상태-확인)는 클러스터 내부에서 점검한다.
- [운영 값 예시](runtime/example.yaml)를 저장소 밖에 복사한다. [차트 설정](runtime/values.yaml)의 제한값을 부하에 맞춰 조정한다. `VALUES_PATH`에는 파일의 절대 경로를 지정한다. `host`는 포트 없는 소문자 DNS 이름이다.
- 로드 밸런서는 클라이언트 IP를 보존하고 TCP 443을 그대로 전달해야 한다. 필요하면 `loadBalancerAnnotations`를 지정한다. Nginx가 TLS를 종료하고 전달 헤더를 덮어쓴다. 웹에 직접 접근할 수 있으면 IP 기반 로그인 제한을 신뢰할 수 없다.

저장소 루트에서 Node.js 26, Helm 3, kubectl, kubeconform 0.7, yq 4(mikefarah), Terraform 1.14로 검증한다. `pnpm test:ops`는 차트와 스키마를 내려받고 배포 전환, 매니페스트, AWS 모의 테스트를 실행한다. 클러스터와 AWS 계정에 변경을 적용하지 않는다.

```bash
export WORKSPACE_ROOT="$PWD"
helm repo add nats https://nats-io.github.io/k8s/helm/charts/
pnpm test:ops
```

## 최초 설치와 설정 변경

`KUBE_CONTEXT`와 `NAMESPACE`는 배포할 클러스터와 앱 네임스페이스다. 다른 가이드에서 현재 컨텍스트를 사용하는 명령도 있으므로 실행 전에 대상을 확인한다.

1. [Secret 저장 시 암호화와 접근 권한](https://kubernetes.io/docs/concepts/configuration/secret/)을 설정한다. 인증서 발급기가 `nest-tls` Secret에 도메인의 인증서 체인과 키를 공급하게 한다. 사설 CA를 쓰면 `privateCa: true`로 설정하고 `nest-ca` ConfigMap의 `ca.crt`에 CA 묶음을 넣는다.
2. 비밀 관리 시스템에서 아래 키를 문자열로 담은 JSON 객체를 각각 전달한다. 명령행 인자와 Helm 값에는 비밀값을 넣지 않는다.

| Secret         | 필수 키                                                                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nest-api`     | TLS를 사용하는 `MONGO_URI`, `REDIS_PASSWORD`, `NATS_TOKEN`, 서로 다른 20자 이상의 난수 `AUTH_ACCESS_SECRET`과 `AUTH_REFRESH_SECRET`. Redis ACL을 쓰면 `REDIS_USERNAME`도 전달한다. |
| `nest-migrate` | 인덱스 변경과 이력 기록 권한이 있는 별도 `MONGO_URI`                                                                                                                               |

`api.S3_CREDENTIALS`와 아래 명령의 모드를 일치시킨다. `provider`는 API 서비스 계정에 역할을 부여한다. AWS에서는 [임시 자격 증명이 만료되면 서명 URL도 만료된다](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html). `static`은 `nest-api`에 `S3_ACCESS_KEY`와 `S3_SECRET_KEY`를 추가한다.

```bash
node ops/release/sync-secrets.mjs nest-api "${S3_CREDENTIALS:?}" < "${API_SECRET_PATH:?}"
node ops/release/sync-secrets.mjs nest-migrate < "${MIGRATE_SECRET_PATH:?}"
bash ops/release/platform.sh
kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE" get service nest-edge
```

3. `nest-edge`의 주소로 DNS를 연결한다. 최초 앱 배포 전까지 `nest-web`에는 대상이 없다. 설정 변경 시에도 같은 설치 명령을 사용한다. 기존 트래픽 선택자는 유지된다.
4. 앱에 주입된 환경 변수는 파드 시작 시 읽는다. 키를 교체할 때는 새 키를 발급하고 Secret을 갱신한 뒤 이전 워커까지 새 키로 동작하는지 확인하고 기존 키를 폐기한다. JWT 키를 교체하면 기존 토큰 검증이 실패하므로 재인증을 안내한다. TLS 인증서 교체 후에는 `kubectl --context "$KUBE_CONTEXT" -n "$NAMESPACE" rollout restart deployment/nest-edge`로 다시 읽힌 뒤 외부 인증서 만료일을 확인한다.

## 배포, 롤백과 이전 버전 제거

[Production 워크플로](../.github/workflows/production.yaml)는 `main`에서 수동으로 실행한다. GitHub의 `production` 환경에 승인자와 대상 브랜치를 설정한다. 전용 `nest-production` 러너에는 위 검증 도구와 NATS 차트 저장소, Docker Buildx, jq, 레지스트리·클러스터 접근 권한이 필요하다.

- 환경 변수에 `IMAGE_REPOSITORY`(이미지 이름 앞의 경로), `IMAGE_PLATFORMS`, `KUBE_CONTEXT`, `NAMESPACE`, `VALUES_PATH`, `RESTATE_ADMIN_URL`을 지정한다. [브라우저 오류 수집](../apps/web/README.md#브라우저-오류-수집)을 켜려면 `NEXT_PUBLIC_SENTRY_DSN`을 추가한다.
- 러너의 `RESTATE_ADMIN_URL`은 해당 클러스터의 비공개 관리 주소다. 인증 프록시를 쓰면 `RESTATE_ADMIN_TOKEN`을 GitHub 환경 Secret으로 전달한다. 수동 작업 시에는 별도 터미널에서 `kubectl --context "$KUBE_CONTEXT" -n restate port-forward service/restate 9070:9070`을 실행하고 `http://127.0.0.1:9070`을 쓸 수 있다.

| 작업       | 조건과 결과                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`   | 검사 후 두 이미지를 게시한다. 새 버전으로 마이그레이션하고 준비된 웹에서 API 호출을 확인한다. Restate 워커를 등록하고 웹 트래픽을 전환한다. 외부 HTTPS 응답의 상태, 버전과 비로그인 결과를 확인한다. |
| `rollback` | 보존한 버전을 지정한다. 기존 앱을 검증하고 새 워커 주소를 등록한 뒤 트래픽을 되돌린다. DB 변경은 유지된다.                                                                                           |
| `retire`   | 이전 버전을 지정한다. 현재 트래픽을 받거나 Restate의 최신 배포이거나 진행 중인 작업이 있으면 제거를 중단한다. 제거한 버전은 즉시 롤백할 수 없다.                                                     |

같은 절차를 로컬에서 실행할 때는 다음 명령 중 하나를 사용한다. 최초 배포에는 새 버전 이름과 `저장소@sha256:해시` 형식의 `API_IMAGE`와 `WEB_IMAGE`가 필요하다.

```bash
node ops/release/deploy.mjs deploy "${NEW_REVISION:?}"
node ops/release/deploy.mjs rollback "${PREVIOUS_REVISION:?}"
node ops/release/deploy.mjs retire "${DRAINED_REVISION:?}"
```

- 전환 실패 시 이전 HTTP 경로와 워커 등록을 복구한다. 최초 배포였다면 HTTP를 닫고 이미 등록된 워커는 보존한다. 복귀도 실패하면 `nest-web` 선택자, 외부 응답의 `X-Nest-Release`와 Restate의 최신 배포를 함께 확인한다. 중단된 배포의 `nest-release-lock` ConfigMap은 다른 배포나 설치가 실행 중이지 않은지 확인한 후에만 지운다.
- 운영 중인 버전은 같은 DB, Redis, NATS와 Cron 잠금을 공유한다. 새 버전은 전환 전부터 백그라운드 작업에 참여한다. 이전 버전 제거 전까지 스키마, 메시지와 워크플로 입력의 호환성을 유지한다. 실패한 배포도 자동 삭제하지 않으므로 비용과 롤백 보존 기간을 고려해 정리한다.

## 운영 점검

- Nginx는 복제본별로 IP당 동시 연결 수, 전체 요청과 POST 빈도를 제한한다. 초과하면 429를 반환한다. 일반 요청 본문은 1 MiB, 사진 전송은 폼을 포함해 6 MiB까지 허용한다. SSE는 버퍼링을 끄고 별도의 유휴 제한을 사용한다. 연결 종료 시 재연결과 이벤트 누락 여부를 확인한다.
- API와 웹은 버전별로 각각 2개 이상 실행한다. HPA는 CPU 요청량 대비 사용률에 따라 동작한다. 배포 전에 두 버전의 피크 용량, MongoDB 연결 수, Redis 키 축출, JetStream 디스크, PVC 여유 공간과 로그 보관 비용을 확인한다.
- 배포 후 회원 요청, 사진 업로드·조회, SSE 수신과 작업 완료를 점검한다. 오류율과 응답 시간, 작업 적체, 백업 성공 시각을 관찰하고 복구 훈련에서 실제 손실 범위와 소요 시간을 측정한다.
