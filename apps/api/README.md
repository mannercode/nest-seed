# API

## 설계 가이드

- [SoLA](SOLA.md) — 계층 선택과 의존 방향, 도메인 간 트랜잭션과 모듈 연결
- [인증과 세션 관리](AUTH.md) — 요청별 권한 검사, 토큰 갱신과 세션 종료
- [실시간 알림과 비동기 작업](ASYNC.md) — SSE와 워크플로의 선택 기준, 중복 전달과 재시도

## HTTP 요청과 오류

요청을 검증하는 Zod 스키마에서 DTO 타입을 추론한다. 클라이언트가 구분해야 하는 4xx 응답에는 `code`를 넣는다. 5xx 오류의 원인은 서버 로그에 기록한다.

## 실행 환경

빌드한 API는 `RESTATE_DEPLOYMENT_URI`에 지정한 워크플로 주소(HTTP 또는 HTTPS)를 시작 시 Restate에 등록한다. [운영 배포](../../ops/README.md)에서 `RESTATE_REGISTRATION=external`을 지정하면 이 주소를 생략하고 배포 도구가 준비된 워커를 등록한다.

같은 버전의 복제본은 주소를 공유한다. 새 버전은 다른 주소로 등록한다. 이전 버전은 맡은 작업이 모두 끝날 때까지 원래 주소에서 실행해야 Restate가 작업을 복구할 수 있다.

개발 서버, [API 컨테이너](compose.yml), [여러 API 복제본을 실행하는 테스트 환경](tests/compose.yml)은 개발 DB와 S3 버킷을 공유한다. Redis 세션, NATS 이벤트, Restate 워크플로 이름은 환경별 `PROJECT_ID`로 구분한다.

### 상태 확인

| 내부 경로           | HTTP 200을 반환하는 조건                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /health/live`  | API가 HTTP 요청을 처리할 수 있다.                                                                         |
| `GET /health/ready` | MongoDB와 Redis가 정상이다.                                                                               |
| `GET /health`       | 준비 조건을 만족하고 NATS 연결, JetStream 소비자와 Restate 인그레스가 정상이다. 의존성별 상태도 반환한다. |

의존성 점검이 실패하면 503을 반환한다. S3는 점검 대상에서 제외한다. 시작 시에는 NATS 연결과 소비자 초기화가 필요하다. 시작 후 이벤트나 워크플로에 장애가 생겨도 회원 요청을 받을 수 있도록 준비 상태와 전체 상태를 구분한다. 종료 시 새 요청을 거부하고 SSE를 종료한 뒤 진행 중인 응답이 끝날 때까지 기다린다.

## 테스트

[실행 전 주의사항](../../README.md#실행과-검증)을 확인한다. 아래 명령은 Dev Container의 저장소 루트에서 실행한다.

Vitest 통합 테스트는 워커마다 별도의 DB와 S3 버킷을 쓰고 테스트마다 `PROJECT_ID`를 바꾼다. [테스트 작성 규칙](../../AGENTS.md#테스트는-한-행동의-결과를-검증한다)

### 변이 테스트

[Test API Mutation](../../.github/workflows/test-api-mutation.yaml)은 GitHub Actions에서 6시간마다 Vitest 통과 후 워커 4개로 API 전체의 변이를 검사한다. 실행 로그에서 진행 상황과 CPU·메모리 사용량을 확인할 수 있다. 검사가 실패해도 `api-mutation` 아티팩트에 그때까지 생성된 로그와 보고서를 업로드한다. 러너가 종료되면 업로드되지 않을 수 있다.

로컬에서는 [별도 실행 요청이 있을 때만](../../AGENTS.md#검증과-커밋) Vitest 통과 후 `pnpm -C apps/api test:mutation`을 실행한다. StrykerJS가 매번 API 전체의 변이를 새로 검사한다. 테스트를 삭제할 때는 삭제 전후의 결과를 비교해 이전에 잡던 변이를 놓치는지 확인한다.

특정 소스 파일만 검사하려면 `--mutate`로 `apps/api` 기준 경로를 지정한다. `--testFiles`로 테스트를 제한하면 모듈을 불러올 때 적용해야 할 변이가 잘못 살아남을 수 있다.

기본 워커 수는 1개다. 병렬로 검사하려면 `pnpm -C apps/api test:mutation --concurrency 2`처럼 워커 수를 지정한다. 워커마다 DB, S3 버킷, `PROJECT_ID` 접두사를 구분해 자기 자원만 정리한다. 실행마다 워커 번호를 다시 쓰므로 같은 인프라에서 검사 명령을 여러 개 동시에 실행하지 않는다.

워커가 강제 종료되거나 변이가 Redis 키나 NATS 스트림 이름을 바꾸면 테스트 자원이 남을 수 있다.

결과는 `apps/api/_output/mutation/`의 `index.html`과 `report.json`에 저장된다. 다시 실행하면 이전 결과를 덮어쓴다.

### API 요청 예제

`pnpm -C apps/api test:api-docs`로 API 컨테이너를 시작하고 예제를 실행한다. 이미 실행 중인 서버를 검사하려면 [예제 스크립트](api-docs/README.md)를 직접 실행한다.

### 경합 테스트와 벤치마크

- `pnpm -C apps/api race user-signup-race` — 같은 이메일로 동시에 가입을 시도하면 한 건만 성공하는지 확인한다. 시나리오 이름을 생략하면 목록이 표시된다.
- `pnpm -C apps/api benchmark` — 사용자 API의 처리량과 지연 시간을 측정한다.

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [Nginx](tests/nginx.conf)는 본문이 1 MiB를 넘는 요청을 거절한다.
