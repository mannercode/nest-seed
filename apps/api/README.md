# API

## SoLA의 모듈 의존 방향

SoLA(Service-oriented Layered Architecture)에서는 도메인마다 Service, Repository, 모델, DTO를 한 모듈에 모은다.

상위 계층은 필요한 하위 계층을 직접 호출할 수 있다. 같은 계층에 있는 두 도메인의 기능이 모두 필요하면 상위 계층에서 두 서비스를 호출한다.

```mermaid
flowchart TB
    Gateway["Gateway<br/>HTTP 진입점·인증·입력 변환"]
    View["View<br/>화면에 필요한 데이터를 모은다"]
    Application["Application<br/>여러 서비스를 호출해 한 작업을 처리한다"]
    Core["Core<br/>도메인별 데이터와 규칙, 저장소를 관리한다"]
    Infrastructure["Infrastructure<br/>앱에서 파일 저장, 메시지 전송, 비동기 작업을<br/>어떻게 처리할지 정한다"]
    Gateway -->|본인 정보 조회| Core
    Gateway -->|사진 첨부 가입| Application
    Gateway -->|홈 화면 조회| View
    Gateway -->|이벤트 발행·작업 제출| Infrastructure
    Application --> Core
    Application --> Infrastructure
    View --> Core
    View --> Infrastructure
```

### 어디에 책임을 둘까

- [본인 정보 조회](src/services/gateway/users.http-controller.ts)는 사용자 데이터만 필요하므로 Gateway에서 Core를 직접 호출한다.
- [사진을 첨부해 가입](src/services/application/user-registration/user-registration.service.ts)할 때 사진 소유자를 등록하지 못하면 [계정도 생성되지 않는다](src/__tests__/application/user-registration.spec.ts). 이를 위해 Application은 계정과 사진 소유자를 한 트랜잭션에 저장한다.
- [홈 화면 조회](src/services/view/web/home/home-view.service.ts)는 계정 정보와 사진 다운로드 URL을 화면에 맞게 조합하므로 View에 둔다.
- Infrastructure는 [업로드가 끝났는지 확인하고 파일 소유자를 등록한다](src/services/infrastructure/assets/assets.service.ts). 여러 앱에서 공통으로 쓰는 S3 요청 서명은 [common](../../libs/README.md)이 맡는다.

Gateway 컨트롤러는 [`AppModule`](src/app.module.ts)에 등록한다. 사용자 컨트롤러를 `UsersModule`에 등록하면 `Users → UserRegistration → Users`처럼 두 모듈이 서로에게 의존한다.

다른 모듈의 서비스는 그 모듈의 `index.ts`에서 가져온다. [Oxlint](../../oxlint.config.mts)는 계층 간 의존 규칙을 어기거나 비공개 모듈을 가져오는 코드를 찾는다.

### 데이터와 서비스 계약

각 모듈은 자신의 컬렉션만 직접 읽고 쓴다. 다른 모듈의 데이터가 필요하면 그 모듈의 서비스를 호출한다.

Repository는 쿼리와 인덱스를 관리하고 [이메일 중복처럼 고유 키가 겹치는 경우](src/services/core/users/users.repository.ts)를 처리한다. [공유 저장소의 조회와 트랜잭션 계약](../../libs/README.md#저장소와-트랜잭션)

[`AssetsService.findOwner()`](src/services/infrastructure/assets/assets.service.ts)의 반환값은 자산과 소유자 등록 여부에 따라 달라진다.

- 자산이 없으면 `undefined`를 반환한다.
- 자산은 있지만 아직 소유자가 없으면 `null`을 반환한다.
- 소유자가 있으면 소유 서비스와 엔티티 ID를 `{ service, entityId }`로 반환한다.

HTTP 요청은 Zod 스키마로 검증한다. DTO 타입도 이 스키마에서 추론한다. [수정 요청](src/services/core/users/dtos/update-user.dto.ts)에서 필드를 생략하면 기존 값이 유지된다. `null`은 해당 필드의 스키마가 허용할 때만 보낼 수 있다.

사진을 S3에 올리는 기한과 가입할 때 사진 소유자를 등록하는 기한은 따로 있다. [사진 업로드 응답](src/services/infrastructure/assets/assets.service.ts)의 `expiresAt`은 둘 중 먼저 끝나는 시각이다. 유효기간 설정을 바꿔도 발급 당시 정한 두 기한은 그대로다.

클라이언트가 오류 종류를 구분해야 할 때는 4xx 응답에 `code`를 넣는다. 5xx 오류의 원인은 서버 로그에 기록한다. [HTTP 오류 응답과 로그](../../libs/common/src/logger/__tests__/exception-logger.filter.spec.ts)

### 이벤트와 비동기 작업

- [이벤트 발행](src/__tests__/infrastructure/event-demo.spec.ts)의 202는 JetStream이 메시지를 접수했다는 뜻이다. 이벤트를 보낸 사용자는 SSE로 같은 ID의 이벤트를 여러 번 받을 수 있다.
- [작업 제출](api-docs/specs/job-demo.spec)의 202는 Restate가 작업을 접수했다는 뜻이다. 제출한 사용자는 `GET /job-demo/jobs/{jobId}`로 진행 상태와 결과를 조회한다.

## 실행 환경

[빌드한 API](src/main.ts)를 실행할 때 `RESTATE_DEPLOYMENT_URI`에 워크플로의 HTTP 또는 HTTPS 주소를 지정한다. Restate에서 접속할 수 있는 주소여야 한다. 같은 버전의 API 복제본은 모두 같은 주소를 쓴다.

새 버전은 다른 주소로 등록한다. [진행 중인 작업을 복구](infra/tests/restate-journal-recovery.test.js)할 수 있도록 기존 작업이 끝날 때까지 이전 버전도 원래 주소에서 계속 실행한다.

개발 서버나 Vitest에서 [Restate 등록](src/bootstrap.ts) 중 `unknown host name` 오류가 나면 Dev Container의 호스트명이 숫자로만 되어 있는지 확인한다.

개발 서버, [API 컨테이너](compose.yml), [여러 API 복제본을 실행하는 테스트 환경](tests/compose.yml)은 같은 개발 DB와 S3 버킷을 쓴다. [작업 결과](src/services/infrastructure/job-demo/job-demo.repository.ts)는 DB에, 사진은 S3에 저장한다.

세 환경은 서로 다른 `PROJECT_ID`를 쓴다. 이 값으로 Redis 세션, NATS 이벤트, [Restate 워크플로 이름](src/services/infrastructure/job-demo/worker.ts)을 구분한다.

## 테스트

[Vitest 통합 테스트](src/__tests__/helpers/create-app-test-context.ts)는 실제 인프라를 사용한다. 워커마다 DB와 S3 버킷을 따로 쓰고 테스트마다 다른 `PROJECT_ID`를 쓴다.

테스트가 끝난 뒤 개발 데이터까지 지워질 수 있으면 Vitest는 [테스트를 시작하지 않는다](vitest.global.ts). 실행 전에 개발용 DB 이름, 버킷 이름, `PROJECT_ID` 중 하나라도 [테스트 데이터 삭제 조건](src/__tests__/helpers/resources.ts)에 해당하는지 확인한다.

[검사 명령과 주의사항](../../README.md#실행과-검증) · [테스트 작성 규칙](../../AGENTS.md#테스트는-한-행동의-결과를-검증한다)

### 실행 가능한 API 문서

먼저 API를 실행한다. Dev Container에서 저장소 루트로 이동한 뒤 아래 명령으로 [예제 요청](api-docs/README.md)을 보낸다.

- 개발 서버 — `bash apps/api/api-docs/run.sh`
- [API 컨테이너](../../README.md#빌드한-앱-실행) — `bash apps/api/api-docs/run.sh "http://api:${API_PORT:?}"`

### 경합 테스트와 벤치마크

Dev Container의 저장소 루트에서 필요한 검사를 따로 실행한다.

- [경합 테스트](tests/race/run.sh) — `pnpm -C apps/api race user-signup-race`를 실행한다. 같은 이메일로 여러 가입 요청을 동시에 보냈을 때 한 건만 성공하는지 확인한다. 시나리오 이름을 생략하면 목록이 표시된다.
- [벤치마크](tests/benchmark/run.sh) — `pnpm -C apps/api benchmark`로 사용자 API의 처리량과 지연 시간을 측정한다.

두 검사 모두 [Compose 네트워크](tests/compose.yml) 안에서 `http://nginx`로 요청하므로 호스트에 포트를 열 필요가 없다. API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [Nginx](tests/nginx.conf)는 본문이 1 MiB를 넘는 요청을 거절한다.
