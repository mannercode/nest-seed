# 공유 라이브러리

- `@mannercode/utils`는 브라우저와 서버에서 함께 쓸 수 있는 함수를 제공한다. Node.js나 NestJS에 의존하는 코드는 여기에 두지 않는다.
- `@mannercode/nest-common`이 MongoDB, Redis, NATS, S3, Restate에 연결하고 각 SDK를 호출한다. 앱은 접속 설정을 제공한다. 어떤 쿼리와 인덱스를 쓸지, 이벤트에 무엇을 담을지, 워크플로의 각 단계에서 무엇을 할지도 앱이 정한다.
- `@mannercode/nest-testing`은 Nest 테스트 앱과 HTTP 클라이언트를 제공한다. 앱의 개발 의존성에 둔다.

다른 프로젝트에서 쓸 때는 [nest-common](nest/common/package.json)과 [nest-testing](nest/testing/package.json) 중 사용하는 패키지의 `peerDependencies`를 설치한다. 앱과 테스트에서는 같은 버전의 Nest를 쓴다. Nest core가 두 번 로드되면 같은 클래스도 서로 다른 클래스로 인식해 의존성 주입에 실패할 수 있다.

## 저장소와 트랜잭션

페이지 조회(`findWithPagination`)가 필요하면 `CrudRepository`를, 그 외에는 `MongoDocumentRepository`를 상속한다.

- **조회** — `find`는 대상이 없으면 `null`을 반환하고 `findMany`는 찾은 문서만 반환한다. `get`과 `getMany`는 요청한 문서 중 하나라도 없으면 `NotFoundException`을 던진다.
- **문서 ID** — CRUD 메서드에는 문자열 ID를 넘긴다. 문서 ID로 검색하는 필터를 직접 만들 때는 `this.idFilter(id)`나 `this.idsFilter(ids)`를 쓴다. 집계할 때는 `_id`가 일반 문자열일 수도 있어 문서 ID와 구분해야 한다.
- **CRUD 결과** — 결과에서 `_id`는 `id`로 바뀐다. `projection`으로 `_id`를 빼면 결과에 `id`도 없다. 기본 `projection`을 정했다면 `MongoDocumentRepository<User, typeof userProjection>`처럼 두 번째 타입 인자에 그 타입을 지정한다.
- **집계 결과** — `aggregateDocuments()`는 `_id`를 비롯한 필드 이름을 그대로 둔다. `ObjectId`는 문자열로, BSON 날짜는 `Temporal.Instant`로 바꾼다. 중첩된 값에도 같은 규칙을 적용한다.

트랜잭션 콜백에서 받은 `TransactionContext`를 각 저장소에 전달하고 작업을 하나씩 실행한다. 콜백이 끝나면 이 값은 쓸 수 없다.

드라이버가 콜백을 다시 실행할 수 있다. 파일을 두 번 쓰거나 메시지를 두 번 보내지 않도록 S3 쓰기와 메시지 발행은 콜백 밖에서 한다.

`wtimeout` 오류가 나도 데이터가 이미 저장됐을 수 있다.

## HTTP 인증

아래 정책을 적용하려면 `RequireExplicitAuthGuard`를 `APP_GUARD`로 등록한다. 메서드의 정책이 컨트롤러의 정책을 대체한다. 두 곳 모두 선언이 없으면 403을 반환한다. 같은 위치에 정책을 두 개 선언하면 앱을 시작할 수 없다.

- `@Auth(A, B)` — 등록한 가드 중 하나가 인증에 성공하면 그 결과를 `req.user`에 담는다. 모두 실패하면 401을 반환한다.
- `@OptionalAuth(A, B)` — `Authorization` 헤더가 없으면 `req.user`는 `null`이다. 헤더가 있으면 `@Auth`와 같은 규칙을 적용한다.
- `@Public()` — `Authorization` 헤더가 있어도 검증을 생략한다.

필수·선택 인증에는 `AuthGuard`를 상속한 가드를 하나 이상 지정하고 각각을 싱글턴 프로바이더로 등록한다. 전역 가드는 선언한 순서대로 `authenticate()`를 호출하며 `UnauthorizedException`일 때만 다음 가드를 시도한다. 기존 `@UseGuards`에서 `canActivate()`를 재정의해 추가한 검증은 전환할 때 `authenticate()`로 옮겨야 한다.

## 세션·메시지·캐시

- **세션 갱신** — 앱은 `refreshAuthTokens`에 넘긴 `validateSession`에서 예외를 던져 갱신을 거부할 수 있다. 같은 갱신 토큰은 한 번만 교체할 수 있다.
- **NATS 구독** — `await subscribe()`가 끝나면 바로 메시지를 보낼 수 있다. 서비스를 종료할 때는 실행 중인 핸들러가 끝날 때까지 기다린다.
- **연결 종료** — `app.close()`가 성공해도 Redis나 NATS 연결이 남을 수 있다. 연결을 닫을 때 생긴 오류를 Nest가 내부에서 처리하기 때문이다.
- **분산 락** — 다른 작업이 락을 쓰고 있으면 `withLock`은 기다리지 않고 `{ ran: false }`를 반환한다. `withLockBlocking`은 락을 기다리다가 `waitMs` 안에 얻지 못하면 503 예외를 던진다. 락의 `ttlMs`는 최대 작업 시간보다 길게 설정한다.
- **TTL이 0일 때** — `set`은 만료 없이 저장한다. `incrementWithExpiry`로 새 카운터를 만들면 1을 반환하고 키는 즉시 만료된다. `withLock`은 콜백 실행 전에 예외를 던진다.

## JSON과 DTO 복원

`JsonUtil`은 `Temporal.Instant`를 UTC 시각으로 기록한다. 밀리초는 `2026-01-02T03:04:05.000Z`처럼 세 자리로 쓴다. `Temporal.PlainDate`는 `2026-01-02` 같은 ISO 날짜로 기록한다.

JSON을 읽을 때 날짜나 시각으로 바꿀 필드를 DTO 스키마에 지정한다. 그래야 같은 형식의 일반 문자열과 구분할 수 있다.

Restate 워크플로에서는 입력과 최종 결과에 등록된 스키마를 자동으로 적용한다. `ctx.run`이 반환한 중간 결과도 `Temporal`로 쓰려면 직접 스키마를 적용한다.

## 테스트 도구

Nest 서비스 테스트에는 `createTestContext`를, HTTP 테스트에는 `createHttpTestContext`를 쓴다. 초기화에 성공하면 호출자가 `await close()`로 앱을 닫는다.

`HttpTestClient`는 리디렉션을 따라가지 않고 첫 응답을 사용한다.

- **상태 코드 검증** — `send(status)`는 전역 `expect`로 상태 코드를 검증하므로 [Vitest 설정](../tools/vitest-config.mjs)에서 `test.globals`를 `true`로 지정한다. `send()`는 상태 코드를 검사하지 않고 오류 응답도 그대로 반환한다.
- **응답 비교** — `request.ok({ schema, expected })`는 응답을 DTO로 바꿔 `expected`와 비교한다. `request.ok({ expected })`는 응답 JSON을 그대로 `expected`와 비교한다.
- **SSE** — `request.sse()`의 `readyHandler`가 호출된 뒤 별도 클라이언트로 메시지를 발행한다. `finally`에서 `request.abort()`로 구독을 닫는다.
