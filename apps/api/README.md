# API

## SoLA의 모듈 의존 방향

SoLA(Service-oriented Layered Architecture)에서는 한 도메인의 Service·Repository·모델·DTO를 한 모듈에 둔다. 상위 계층은 필요한 하위 계층을 직접 호출할 수 있다. 같은 계층의 두 도메인이 협력해야 하면 상위 계층에서 조합한다.

```mermaid
flowchart TB
    Gateway["Gateway<br/>HTTP 진입점·인증·입력 변환"]
    View["View<br/>화면 전용 읽기 조합"]
    Application["Application<br/>여러 서비스의 작업 조합"]
    Core["Core<br/>한 도메인의 상태·규칙·저장소"]
    Infrastructure["Infrastructure<br/>파일·메시지·작업 연동의 앱 정책"]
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
- [사진 첨부 가입](src/services/application/user-registration/user-registration.service.ts)은 계정과 사진 소유권을 한 트랜잭션으로 저장해야 하므로 Application에 둔다. 소유권 등록이 실패하면 [계정 생성도 롤백된다](src/__tests__/application/user-registration.spec.ts).
- [홈 화면 조회](src/services/view/web/home/home-view.service.ts)는 계정 정보와 사진 다운로드 URL을 화면에 맞게 조합하므로 View에 둔다.
- [업로드 완료 판정과 소유권 부여](src/services/infrastructure/assets/assets.service.ts)는 앱 정책이므로 Infrastructure가 맡고, S3 요청 서명은 여러 앱이 공유하는 [common](../../libs/README.md)이 맡는다.

Gateway 컨트롤러는 [`AppModule`](src/app.module.ts)에 등록한다. 사용자 컨트롤러를 `UsersModule`에 등록하면 `Users → UserRegistration → Users` 순환 의존이 생긴다. 다른 모듈의 서비스는 공개 진입점(`index.ts`)에서 가져온다. [Oxlint](../../oxlint.config.mts)가 의존 방향과 비공개 모듈 접근을 검사한다.

### 데이터와 서비스 계약

각 모듈이 자신의 컬렉션을 읽고 쓰며 다른 모듈에는 서비스를 공개한다. 쿼리·인덱스와 [이메일 중복 같은 고유 키 충돌 처리](src/services/core/users/users.repository.ts)는 Repository에 둔다. [공유 저장소의 조회와 트랜잭션 계약](../../libs/README.md#저장소와-트랜잭션)

[`AssetsService.findOwner()`](src/services/infrastructure/assets/assets.service.ts)는 조회할 자산이 없으면 `undefined`, 자산은 있지만 소유권이 확정되지 않았으면 `null`을 반환한다. 소유권이 확정되면 소유 서비스와 엔티티 ID를 반환한다.

HTTP 입력은 Zod 스키마로 검증하고 DTO 타입은 스키마에서 추론한다. 수정 요청에서 생략한 필드는 보존하고 `null`은 스키마가 허용할 때만 받는다. [사용자 수정 DTO](src/services/core/users/dtos/update-user.dto.ts)

[사진 업로드 응답](src/services/infrastructure/assets/assets.service.ts)의 `expiresAt`은 S3 업로드 기한과 가입 시 소유권을 확정할 기한 중 이른 시각이다. 유효기간 설정을 바꿔도 발급 시 정한 두 기한은 그대로다.

클라이언트가 구분할 4xx 응답에는 `code`를 포함하고, 5xx의 내부 원인은 서버 로그에 남긴다. [HTTP 오류 응답과 로그](../../libs/common/src/logger/__tests__/exception-logger.filter.spec.ts)

### 이벤트와 비동기 작업

- [이벤트 발행](src/__tests__/infrastructure/event-demo.spec.ts)의 202는 JetStream이 메시지를 접수했다는 뜻이다. 발행한 사용자는 SSE에서 같은 이벤트 ID를 다시 받을 수 있다.
- [작업 제출](api-docs/specs/job-demo.spec)의 202는 Restate가 작업을 접수했다는 뜻이다. 제출한 사용자는 `GET /job-demo/jobs/{jobId}`로 진행 상태와 결과를 조회한다.

## 실행 환경

[빌드한 API](src/main.ts)를 실행하려면 `RESTATE_DEPLOYMENT_URI`에 Restate가 접근할 수 있는 워크플로의 HTTP 또는 HTTPS 주소를 지정한다. 같은 버전의 복제본은 한 주소를 공유한다. [진행 중인 작업을 복구](infra/tests/restate-journal-recovery.test.js)하려면 새 버전을 별도 주소에 등록하고 기존 작업이 끝날 때까지 이전 주소에서 이전 코드를 실행한다.

개발 서버와 Vitest에서는 Dev Container의 호스트명이 숫자로만 이루어지면 [Restate 등록](src/bootstrap.ts)이 `unknown host name` 오류로 실패할 수 있다.

개발 서버, [API 컨테이너](compose.yml), [복제본 그룹](tests/compose.yml)은 서로 다른 `PROJECT_ID`로 Redis 세션, NATS 이벤트와 [Restate 워크플로 이름](src/services/infrastructure/job-demo/worker.ts)을 구분한다. [작업 결과](src/services/infrastructure/job-demo/job-demo.repository.ts)가 저장되는 개발 DB와 사진을 저장하는 S3 버킷은 공유한다.

## 테스트

[Vitest 통합 테스트](src/__tests__/helpers/create-app-test-context.ts)는 실제 인프라에서 워커별로 DB와 S3 버킷을, 테스트별로 `PROJECT_ID`를 분리한다. 개발 DB·버킷·프로젝트 ID가 [테스트 정리 범위](src/__tests__/helpers/resources.ts)와 겹치면 [실행을 중단한다](vitest.global.ts).

[검사 명령과 주의사항](../../README.md#실행과-검증) · [테스트 작성 규칙](../../AGENTS.md#테스트는-한-행동의-결과를-검증한다)

### 실행 가능한 API 문서

Dev Container의 저장소 루트에서 실행 중인 API에 [예제 요청](api-docs/README.md)을 보낸다.

- 개발 서버 — `bash apps/api/api-docs/run.sh`
- [API 컨테이너](../../README.md#빌드한-앱-실행) — `bash apps/api/api-docs/run.sh "http://api:${API_PORT:?}"`

### 경합 테스트와 벤치마크

Dev Container의 저장소 루트에서 필요한 검사를 따로 실행한다.

- [경합 테스트](tests/race/run.sh) — `pnpm -C apps/api race user-signup-race`로 동시 가입을 검증한다. 시나리오 이름을 생략하면 목록이 표시된다.
- [벤치마크](tests/benchmark/run.sh) — `pnpm -C apps/api benchmark`로 사용자 API의 처리량과 지연 시간을 측정한다.

두 검사 모두 호스트 포트를 열지 않고 [Compose 네트워크](tests/compose.yml) 안에서 `http://nginx`로 요청한다. [복제본 앞의 Nginx](tests/nginx.conf)는 API의 `HTTP_REQUEST_PAYLOAD_LIMIT`와 별개로 요청 본문을 1 MiB로 제한한다.
