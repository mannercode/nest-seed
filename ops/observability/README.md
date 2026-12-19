# 관측 환경

## 개발 환경에서 실행

Dev Container에서 아래 명령을 실행한다. Grafana 관리자 비밀번호는 셸에만 설정한다. 종료할 때도 같은 셸을 사용한다.

```bash
cd "${WORKSPACE_ROOT:?}"
read -rsp 'Grafana 관리자 비밀번호 ' OPS_GRAFANA_PASSWORD
export OPS_GRAFANA_PASSWORD
docker compose -f ops/observability/compose.yml up -d
docker compose -f apps/api/compose.yml -f ops/observability/api.yml up -d --build --wait api
docker compose -f apps/web/compose.yml -f ops/observability/web.yml up -d --build --wait web
curl -fsS "http://web:${WEB_PORT:?}/api/users/viewer"
curl -fsS http://ops-grafana:3000/api/health
```

VS Code 포트 패널에서 `ops-grafana:3000`을 전달한다. `admin`으로 로그인하고 **Dashboards → nest-seed**를 연다. 앱은 10초마다 메트릭을 보내고 Prometheus는 15초마다 수집한다.

- **Explore → Loki**에서 `{service_name=~"web|api"}`로 검색한다. 로그의 `trace_id`로 Tempo에서 같은 요청을 찾는다.
- **Alerting → Alert rules**에서 서비스 응답, 데이터 수집, HTTP 오류, 작업 적체와 저장 공간을 확인한다. 개발 환경에서는 내부 주소를 검사한다. Kubernetes 볼륨의 여유 공간은 kubelet 메트릭을 수집하는 환경에서만 표시된다.
- 알림을 외부로 전송하려면 Grafana 웹훅을 받을 HTTPS 주소를 `OPS_ALERT_WEBHOOK_URL`에 설정하고 `docker compose -f ops/observability/compose.yml -f ops/observability/webhook.yml up -d`를 실행한다. 이후 발생하는 알림과 복구 알림이 해당 주소로 전송된다.

```bash
pnpm apps:down
docker compose -f ops/observability/compose.yml down
unset OPS_GRAFANA_PASSWORD OPS_ALERT_WEBHOOK_URL
```

Grafana 컨테이너를 다시 만들면 화면에서 바꾼 설정이 사라진다. 메트릭과 로그는 7일, 트레이스는 48시간 보관한다. 메트릭은 2 GiB 제한도 적용한다. 보관 중인 데이터까지 지우려면 관측 환경을 종료할 때 `down -v`를 사용한다.

## 경보 확인

- JetStream 용량 예측은 최근 1시간에 표본이 120개 이상 쌓인 인스턴스를 대상으로 한다. 사용량 추세가 이어지면 1시간 안에 한도에 도달할 것으로 5분간 예측될 때 알린다. 보관 기한에 따른 삭제와 트래픽 변화를 고려해 현재 사용률도 함께 확인한다.
- Restate 재실행 경보는 같은 `TextJob` 호출의 `Replaying invocation.` 로그가 5분 동안 세 건 이상 쌓이면 발생한다. API에서 `info` 수준을 수집해야 한다. 정상적인 장애 복구도 집계된다. Loki에서 해당 로그의 `restate.invocationId`로 원인을 찾는다.
- [미완료 작업 수](../../apps/api/ASYNC.md)는 MongoDB에 결과가 없는 건수다. 재실행 로그가 끊긴 장기 미완료 건은 Restate 관리 화면에서 아래 쿼리로 확인한다. Restate에 제출되기 전에 실패한 작업은 조회되지 않는다.

```sql
SELECT id, target_service_name, status, created_at, retry_count
FROM sys_invocation
WHERE target_service_name LIKE 'TextJob-%' AND status != 'completed'
  AND created_at < now() - interval '10 minutes'
ORDER BY created_at LIMIT 50
```

## Kubernetes에서 기존 관측 환경에 연결

운영용 Prometheus, Grafana, Loki와 Tempo가 있는 환경에서 [Collector 설정](collector.yml)을 재사용할 수 있다. 개발용 Compose는 인증 없는 내부 저장소를 포함하므로 인터넷에 공개하지 않는다.

1. NetworkPolicy를 적용하는 클러스터에 `monitoring` 네임스페이스를 준비한다. [수신 정책](collector.k8s.yml)은 `nest-production`의 `nest-api`와 `nest-web`에서 보낸 OTLP만 허용한다. 메트릭은 `monitoring`의 `prometheus`에서 읽는다. 파드는 모두 `app.kubernetes.io/name` 레이블로 구분한다.
2. `LOKI_OTLP_ENDPOINT`에는 Loki의 OTLP 기본 주소(`/otlp` 포함), `TEMPO_OTLP_ENDPOINT`에는 Tempo의 OTLP HTTP 기본 주소를 지정한다. `/v1/logs`와 `/v1/traces`는 Collector가 붙인다. URL에 인증 정보를 넣지 않는다. 인증이 필요한 환경에서는 Secret을 마운트하고 Collector의 인증 설정을 추가한다.
3. 저장소 루트에서 다음 명령으로 설정을 검토하고 설치한다.

```bash
kubectl kustomize ops/observability
kubectl -n monitoring create configmap nest-otel-endpoints \
    --from-literal=LOKI_OTLP_ENDPOINT="${LOKI_OTLP_ENDPOINT:?}" \
    --from-literal=TEMPO_OTLP_ENDPOINT="${TEMPO_OTLP_ENDPOINT:?}"
kubectl apply -k ops/observability
kubectl -n monitoring rollout status deployment/ops-collector
```

4. 앱의 `otlpEndpoint`를 `http://ops-collector.monitoring.svc:4318`로 지정한다. Prometheus의 [수집 설정](prometheus.yml)에서 `collector`와 `pipeline`을 사용한다. 서비스 이름과 인스턴스를 구분하려면 `honor_labels: true`를 유지한다. `probe`는 [Blackbox Exporter](blackbox.yml)와 실제 서비스의 HTTPS 주소를 사용한다.
5. Grafana에서 [데이터 소스](datasources.yml)의 접속 주소를 환경에 맞게 바꾼다. UID를 유지하고 [대시보드](overview.json)와 [알림 규칙](alerts.yml)을 등록한다. 임계값과 알림 수신처를 확인한다. [웹훅 설정](contact.yml)을 그대로 적용하면 해당 조직의 알림 라우팅 정책을 대체한다.

이 예제는 단일 Collector를 사용한다. 교체 중에는 수집이 중단될 수 있다. 고가용성이 필요하면 앱별 누적 메트릭이 여러 수집기로 흩어지지 않도록 라우팅하거나 기존 고가용성 OTLP 엔드포인트를 사용한다.

### 운영 백업 지연 경보

Prometheus가 [kube-state-metrics의 CronJob 성공 시각](https://github.com/kubernetes/kube-state-metrics/blob/main/docs/metrics/workload/cronjob-metrics.md)을 수집하면 [백업 규칙](backup.rules.yml)을 `rule_files`에 추가하고 Alertmanager 수신처를 설정한다. 네임스페이스와 CronJob 이름, 허용 지연을 실제 [백업 일정](../data/README.md#정기-백업)에 맞춘다. 예시는 마지막 성공이 25시간 전이거나 성공 기록을 5분간 확인할 수 없으면 알린다. 첫 백업이 끝나기 전에도 경보가 발생한다.
