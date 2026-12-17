# 공유 라이브러리

- [`@mannercode/common`](common/src/index.ts)이 MongoDB, Redis, NATS, S3, Restate에 연결하고 각 SDK를 호출한다. 앱은 [접속 설정](common/src/s3/__tests__/s3-object.service.spec.ts)을 제공한다. 어떤 쿼리와 인덱스를 쓸지, 이벤트에 무엇을 담을지, 워크플로의 각 단계에서 무엇을 할지도 앱이 정한다.
- [`@mannercode/testing`](testing/src/index.ts)은 Nest 테스트 앱과 HTTP 클라이언트를 제공한다. 앱의 개발 의존성에 둔다.

다른 프로젝트에서 쓸 때는 [common](common/package.json)과 [testing](testing/package.json) 중 사용하는 패키지의 `peerDependencies`를 설치한다. 앱과 테스트에서는 같은 버전의 Nest를 쓴다. Nest core가 두 번 로드되면 같은 클래스도 서로 다른 클래스로 인식해 의존성 주입에 실패할 수 있다.

## 저장소와 트랜잭션

페이지 조회(`findWithPagination`)가 필요하면 [`CrudRepository`](common/src/mongodb/__tests__/crud.repository.fixture.ts)를, 그 외에는 [`MongoDocumentRepository`](../apps/api/src/services/infrastructure/job-demo/job-demo.repository.ts)를 상속한다.

- **조회** — `find`는 대상이 없으면 `null`을 반환하고 `findMany`는 찾은 문서만 반환한다. `get`과 `getMany`는 요청한 문서 중 하나라도 없으면 `NotFoundException`을 던진다.
- **문서 ID** — CRUD 메서드에는 문자열 ID를 넘긴다. 문서 ID로 검색하는 필터를 직접 만들 때는 `this.idFilter(id)`나 `this.idsFilter(ids)`를 쓴다. 집계할 때는 `_id`가 일반 문자열일 수도 있어 문서 ID와 구분해야 한다.
- **[CRUD 결과](common/src/mongodb/__tests__/crud.repository.spec.ts)** — 결과에서 `_id`는 `id`로 바뀐다. `projection`으로 `_id`를 빼면 결과에 `id`도 없다. 기본 `projection`을 정했다면 `MongoDocumentRepository<User, typeof userProjection>`처럼 두 번째 타입 인자에 그 타입을 지정한다.
- **[집계 결과](common/src/mongodb/mongo.util.ts)** — `aggregateDocuments()`는 `_id`를 비롯한 필드 이름을 그대로 둔다. `ObjectId`는 문자열로, BSON 날짜는 `Temporal.Instant`로 바꾼다. 중첩된 값에도 같은 규칙을 적용한다.

트랜잭션 콜백에서 받은 `TransactionContext`를 [각 저장소에 전달하고 작업을 하나씩 실행한다](../apps/api/src/services/application/user-registration/user-registration.service.ts). 콜백이 끝나면 이 값은 쓸 수 없다.

드라이버가 콜백을 다시 실행할 수 있다. 파일을 두 번 쓰거나 메시지를 두 번 보내지 않도록 S3 쓰기와 메시지 발행은 콜백 밖에서 한다.

[`wtimeout`](common/src/mongodb/__tests__/connections.spec.ts) 오류가 나도 데이터가 이미 저장됐을 수 있다.

## 인증·메시지·캐시

- **[세션 갱신](../apps/api/src/services/core/users/internal/user-authentication.service.ts)** — `common`이 서명을 확인한다. 앱은 `refreshAuthTokens`에 넘긴 `validateSession`에서 사용자가 탈퇴했거나 비밀번호를 바꿨는지 확인한다. 이 함수가 예외를 던지면 토큰을 교체하지 않는다. 같은 갱신 토큰은 한 번만 교체할 수 있다.
- **[NATS 구독](common/src/nats/__tests__/nats-pubsub.service.spec.ts)** — `await subscribe()`가 끝나면 바로 메시지를 보낼 수 있다. 서비스를 종료할 때는 실행 중인 핸들러가 끝날 때까지 기다린다.
- **[JetStream 구독](common/src/nats/jetstream-channel.ts)** — `JetStreamChannel.consume()`으로 연 구독은 다음 메시지를 읽기 전에도 `close()`로 닫을 수 있다. 구독이 실패했다면 `close()`도 같은 오류를 던진다.
- **연결 종료** — `app.close()`가 성공해도 [Redis](common/src/redis/__tests__/redis.module.spec.ts)나 [NATS](common/src/nats/__tests__/nats.module.spec.ts) 연결이 남을 수 있다. 연결을 닫을 때 생긴 오류를 Nest가 내부에서 처리하기 때문이다.
- **[분산 락](common/src/cache/__tests__/cache.service.spec.ts)** — 다른 작업이 락을 쓰고 있으면 `withLock`은 기다리지 않고 `{ ran: false }`를 반환한다. `withLockBlocking`은 락을 기다리다가 `waitMs` 안에 얻지 못하면 503 예외를 던진다. 락의 `ttlMs`는 최대 작업 시간보다 길게 설정한다.
- **[TTL이 0일 때](common/src/cache/cache.service.ts)** — `set`은 만료 없이 저장한다. `incrementWithExpiry`로 새 카운터를 만들면 1을 반환하고 키는 즉시 만료된다. `withLock`은 콜백 실행 전에 예외를 던진다.

## JSON과 DTO 복원

[`JsonUtil`](common/src/utils/__tests__/json.spec.ts)은 `Temporal.Instant`를 UTC 시각으로 기록한다. 밀리초는 `2026-01-02T03:04:05.000Z`처럼 세 자리로 쓴다. `Temporal.PlainDate`는 `2026-01-02` 같은 ISO 날짜로 기록한다.

JSON을 읽을 때 날짜나 시각으로 바꿀 필드를 DTO 스키마에 지정한다. 그래야 같은 형식의 일반 문자열과 구분할 수 있다.

[Restate 워크플로](common/src/restate/__tests__/temporal-json.serde.spec.ts)에서는 입력과 최종 결과에 등록된 스키마를 자동으로 적용한다. `ctx.run`이 반환한 중간 결과도 `Temporal`로 쓰려면 직접 스키마를 적용한다.

## 테스트 도구

Nest 서비스 테스트에는 `createTestContext`를, HTTP 테스트에는 `createHttpTestContext`를 쓴다. [초기화에 성공하면](testing/src/__tests__/create-test-context-cleanup.spec.ts) 호출자가 `await close()`로 앱을 닫는다.

`HttpTestClient`는 리디렉션을 따라가지 않고 첫 응답을 사용한다.

- **상태 코드를 미리 알 때** — 200은 `ok()`, 429는 `tooManyRequests()`, 503은 `serviceUnavailable()`로 확인한다. `send(status)`로 예상 코드를 직접 지정할 수도 있다. 자동 검증을 쓰려면 [Vitest 설정](../tools/vitest-config.mjs)에서 `test.globals`를 `true`로 지정해 전역 `expect`를 켠다.
- **상태 코드를 직접 확인할 때** — 인자 없이 `send()`를 호출하면 상태 코드를 검사하지 않고 오류 응답도 그대로 반환한다. 전역 `expect`는 필요 없다. 예를 들어 같은 이메일로 가입 요청을 동시에 두 번 보냈다면 두 응답을 모아 하나는 201, 다른 하나는 409인지 확인한다.
- **[응답 비교](testing/src/__tests__/http.test-client.spec.ts)** — `request.ok({ schema, expected })`는 응답을 DTO로 바꿔 `expected`와 비교한다. `request.ok({ expected })`는 응답 JSON을 그대로 `expected`와 비교한다.
- **[SSE](testing/src/__tests__/http.test-client.spec.ts)** — `request.sse()`의 `readyHandler`가 호출된 뒤 별도 클라이언트로 메시지를 발행한다. `finally`에서 `request.abort()`로 구독을 닫는다.
