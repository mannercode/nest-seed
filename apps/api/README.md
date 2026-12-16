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

- **본인 정보 조회**에는 사용자 도메인의 데이터만 필요하므로 Gateway가 Core의 `UsersService`를 호출한다. 이메일 중복 판정도 사용자를 생성하는 도메인에서 맡는다. [사용자 컨트롤러](src/services/gateway/users.http-controller.ts) · [사용자 저장소](src/services/core/users/users.repository.ts)
- **사진 첨부 가입**은 계정과 사진 소유권을 함께 저장해야 하므로 Application에 둔다. 가입 서비스는 업로드 완료를 확인하고 `users.create`와 `assets.finalizeUpload`에 같은 트랜잭션을 전달한다. 사진 소유권 등록이 실패하면 계정 생성도 롤백된다. [가입 서비스](src/services/application/user-registration/user-registration.service.ts) · [동시 가입과 롤백 테스트](src/__tests__/application/user-registration.spec.ts)
- **홈 화면 조회**는 계정 정보와 사진 다운로드 URL을 화면에 맞게 조합하므로 View에 둔다. 업로드 완료 판정과 소유권 부여는 앱의 정책이므로 Infrastructure가 맡고, S3 요청 서명은 여러 앱이 공유하는 common이 맡는다. [홈 화면 조회](src/services/view/web/home/home-view.service.ts) · [자산 서비스](src/services/infrastructure/assets/assets.service.ts)

Gateway 컨트롤러는 `AppModule`에 등록한다. 예를 들어 사용자 컨트롤러를 `UsersModule`에 등록하면 `Users → UserRegistration → Users` 순환 의존이 생긴다. 다른 모듈에서는 공개 진입점(`index.ts`)을 통해 서비스를 가져온다. 루트의 `pnpm lint:code`가 계층 역참조와 비공개 모듈 접근을 검사한다. [앱 모듈 조립](src/app.module.ts) · [의존 방향 검사](../../oxlint.config.mts)

### 데이터와 서비스 계약

각 모듈이 자신의 컬렉션을 읽고 쓴다. 쿼리·인덱스와 고유 키 충돌 처리는 Repository에 두고, 다른 모듈에는 서비스를 공개한다. 저장소의 `find`는 대상이 없으면 `null`, `findMany`는 찾은 대상만 반환한다. `get`과 `getMany`는 요청한 대상 중 하나라도 없으면 `NotFoundException`을 던진다. [사용자 저장소](src/services/core/users/users.repository.ts) · [공유 저장소의 트랜잭션 계약](../../libs/README.md#저장소와-트랜잭션)

[`AssetsService.findOwner()`](src/services/infrastructure/assets/assets.service.ts)는 조회할 자산이 없으면 `undefined`, 자산은 있지만 소유권이 확정되지 않았으면 `null`을 반환한다. 소유권이 확정되면 소유 서비스와 엔티티 ID를 반환한다.

HTTP 입력은 Zod 스키마로 검증하고 DTO 타입은 스키마에서 추론한다. 수정 요청에서 생략한 필드는 보존하고 `null`은 스키마가 허용할 때만 받는다. [사용자 수정 DTO](src/services/core/users/dtos/update-user.dto.ts)

사진 업로드 응답의 `expiresAt`은 S3 업로드 기한과 가입 시 사진 소유권을 확정할 기한 중 이른 시각이다. 두 기한은 발급할 때 정해지며 유효기간 설정을 바꿔도 이미 발급한 사진에는 그대로 적용된다. [사진 업로드 발급](src/services/infrastructure/assets/assets.service.ts)

클라이언트가 구분할 4xx 응답에는 `code`를 포함하고, 5xx의 내부 원인은 서버 로그에 남긴다. [HTTP 오류 응답과 로그](../../libs/common/src/logger/__tests__/exception-logger.filter.spec.ts)

### 이벤트와 비동기 작업

이벤트 발행의 202는 JetStream이 메시지를 접수했다는 뜻이다. 발행한 사용자가 SSE에서 같은 이벤트 ID를 다시 받을 수 있다. 작업 제출의 202는 Restate가 작업을 접수했다는 뜻이며, 제출한 사용자는 `GET /job-demo/jobs/{jobId}`에서 진행 상태와 결과를 조회한다. [이벤트 수신 테스트](src/__tests__/infrastructure/event-demo.spec.ts) · [작업 제출·조회 예제](api-docs/specs/job-demo.spec)

[빌드한 API](src/main.ts)를 실행할 때는 `RESTATE_DEPLOYMENT_URI`에 Restate가 접근할 workflow의 HTTP 또는 HTTPS 주소를 지정해야 한다. 같은 버전의 API 복제본은 주소 하나를 공유한다. 새 버전을 별도 주소에 등록하고 기존 작업이 끝날 때까지 이전 주소에서 이전 코드를 실행해야 진행 중인 작업을 복구할 수 있다. [복제본 설정](tests/replicas/compose.yml) · [재시작 후 복구 검증](infra/tests/restate-journal-recovery.test.js)

## 실행 환경

[API의 Compose 설정](compose.yml)은 [인프라 서비스별 설정](infra/)을 불러와 MongoDB 복제 세트, Redis 클러스터, S3, NATS와 Restate를 API와 같은 프로젝트에서 관리한다. API를 실행할 때마다 초기화가 반복되지 않도록 [`infra:up`](package.json)에서만 인프라를 준비한다. 초기화에 성공하면 초기화용 컨테이너와 그 익명 볼륨만 삭제하므로 중단된 API 컨테이너의 로그를 계속 확인할 수 있다.

`api:up`은 API만 추가하고 상태 확인이 끝날 때까지 기다린다. API는 Dev Container와 같은 네트워크에서 서비스 이름으로 Restate에 등록할 주소를 지정한다.

개발 서버와 Vitest는 [API 초기화](src/bootstrap.ts) 중 workflow 리스너가 열린 뒤 Restate에 주소를 등록한다. 테스트마다 포트가 달라지므로 Docker가 [Dev Container](../../.devcontainer/devcontainer.json)에 부여한 호스트명과 리스너에 실제 배정된 포트로 주소를 만든다. 호스트명이 숫자로만 이루어지면 Restate가 주소를 해석하지 못해 `unknown host name`으로 등록에 실패할 수 있다.

개발 서버와 Docker로 실행한 API는 [개발 인프라](../../README.md#개발-인프라-실행과-종료)의 DB와 버킷을 공유한다. Redis 세션, NATS 이벤트와 Restate 작업이 서로 섞이지 않도록 개발 서버, API 컨테이너, 복제본 그룹에 서로 다른 `PROJECT_ID`를 쓴다.

`pnpm dev`는 [Dev Container가 설정한 환경 변수](../../README.md#환경-설정)로 Nest를 감시 모드로 실행한다. 코드 변경으로 Nest가 다시 시작되거나 종료되어도 인프라는 계속 실행된다. 빌드한 API를 실행하는 `pnpm start`는 환경 변수로 지정한 서비스에 연결한다.

## 테스트

Vitest는 Dev Container에서 테스트마다 Nest 앱을 만든다. Restate 복구 검사는 같은 네트워크에서 임시 workflow를 등록하고 [개발용 Restate를 재시작해 복구를 확인한다](infra/tests/restate-journal-recovery.test.js).

[API 문서 예제](api-docs/run.sh)와 [경합 테스트](tests/replicas/race/run.sh)는 Compose가 [검사 대상 컨테이너](../../README.md#빌드한-앱-실행)의 준비 상태를 확인한 뒤 Dev Container에서 각각 API와 Nginx로 요청한다.

[복제본 검증](tests/replicas/compose.yml)은 API 설정을 재사용하고 Nginx를 통해 여러 복제본에 요청을 보낸다. `race`는 동시 요청과 장애 복구를 확인하고 `benchmark`는 k6로 사용자 API의 처리량과 지연 시간을 측정한다. [실행과 검증](../../README.md#실행과-검증)

API 동작은 `src/__tests__/`의 Vitest 통합 테스트에 작성한다. `#test-helpers`의 `createAppTestContext()`로 실제 Nest 앱과 인프라를 연결하고 `afterEach`에서 `fix.teardown()`으로 닫는다. [테스트 앱](src/__tests__/helpers/create-app-test-context.ts) · [테스트 작성 규칙과 예제](../../AGENTS.md#테스트는-한-행동의-결과를-검증한다)

[Vitest 초기화](vitest.setup.ts)에서 앱 모듈을 불러오기 전에 워커별 DB와 버킷을 지정하고, 각 테스트를 시작할 때 `PROJECT_ID`를 지정한다. [전역 설정](vitest.global.ts)은 개발용 DB·버킷·프로젝트 ID가 [테스트 정리 범위](src/__tests__/helpers/resources.ts)와 겹치면 실행을 중단한다. [Compose](infra/compose.s3.yml)에 워커별 DNS 별칭이 없으므로 Vitest에서는 S3 주소의 경로에 버킷 이름을 넣는다.

가입한 비밀번호로 로그인할 수 있는지는 두 HTTP 요청으로 검증한다. [사용자 통합 테스트](src/__tests__/core/users.spec.ts)

```ts
await fix.httpClient.post('/users').body(createDto).created({ schema: UserSchema })
await fix.httpClient.post('/users/login').body({ email: createDto.email, password }).ok()
```

### 실행 가능한 API 문서

Dev Container의 저장소 루트에서 실행 중인 API에 예제를 보낸다. 개발 서버에는 `bash apps/api/api-docs/run.sh`를, [Docker로 띄운 API](../../README.md#빌드한-앱-실행)에는 `bash apps/api/api-docs/run.sh "http://api:${API_PORT:?}"`를 실행한다. 다른 개발팀에는 [실행 방법과 결과 해석](api-docs/README.md)이 포함된 [api-docs/](api-docs/) 폴더를 그대로 전달한다.

[`pnpm -C apps/api test:api-docs`](package.json)는 [API 컨테이너](compose.yml)를 시작하고 [예제](api-docs/README.md#실패-처리와-종료-코드)가 모두 통과하면 컨테이너를 내린다. 어느 단계에서든 실패하면 해당 단계의 종료 코드를 반환한다.

API 시작이나 예제 실행에 실패하면 로그를 확인할 수 있도록 생성된 컨테이너를 남긴다. 원인을 수정한 뒤 같은 명령을 바로 다시 실행할 수 있다. 검사를 마치고 남은 컨테이너를 정리할 때는 `pnpm -C apps/api api:down`을 실행한다.
