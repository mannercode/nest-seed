# 공유 라이브러리

- [`@mannercode/common`](common/src/index.ts)은 MongoDB·Redis·NATS·S3·Restate 연결과 SDK 호출을 맡는다. [접속 설정](common/src/s3/__tests__/s3-object.service.spec.ts)과 도메인 쿼리·인덱스·이벤트 내용·워크플로 단계는 앱이 정한다.
- [`@mannercode/testing`](testing/src/index.ts)은 Nest 테스트 앱과 HTTP 클라이언트를 제공한다. 앱의 개발 의존성에 둔다.

다른 프로젝트에서는 패키지별로 선언된 peer dependency를 설치하고 앱과 테스트의 Nest 버전을 맞춘다. Nest core를 두 번 로드하면 같은 클래스도 서로 다른 DI 토큰이 될 수 있다. [common 의존성](common/package.json) · [testing 의존성](testing/package.json)

## 저장소와 트랜잭션

페이지 조회(`findWithPagination`)가 필요하면 [`CrudRepository`](common/src/mongodb/__tests__/crud.repository.fixture.ts)를, 그 외에는 [`MongoDocumentRepository`](../apps/api/src/services/infrastructure/job-demo/job-demo.repository.ts)를 상속한다.

- **조회** — `find`는 대상이 없으면 `null`을 반환하고 `findMany`는 찾은 문서만 반환한다. `get`과 `getMany`는 요청한 문서 중 하나라도 없으면 `NotFoundException`을 던진다.
- **문서 ID** — CRUD 메서드에는 문자열 ID를 넘긴다. 집계 그룹의 `_id`에는 일반 문자열도 들어갈 수 있으므로 직접 작성한 필터에서는 `this.idFilter(id)`·`this.idsFilter(ids)`로 문서 ID를 표시한다.
- **[CRUD 결과](common/src/mongodb/__tests__/crud.repository.spec.ts)** — `_id`는 `id`로 반환하며 projection에서 제외하면 생략한다. 기본 projection을 쓰면 `MongoDocumentRepository<User, typeof userProjection>`처럼 타입도 지정한다.
- **[집계 결과](common/src/mongodb/mongo.util.ts)** — `aggregateDocuments()`는 `_id`를 포함한 필드 이름을 보존한다. 중첩된 값까지 `ObjectId`는 문자열로, BSON 날짜는 `Temporal.Instant`로 변환한다.

`TransactionContext`는 트랜잭션 콜백 안에서만 유효하다. [참여하는 저장소](../apps/api/src/services/application/user-registration/user-registration.service.ts)에 같은 컨텍스트를 전달하고 작업을 순서대로 실행한다. 드라이버가 콜백을 다시 실행할 수 있으므로 S3 쓰기와 메시지 발행은 콜백 밖에 둔다. [`wtimeout`](common/src/mongodb/__tests__/connections.spec.ts)이 발생해도 쓰기가 이미 반영됐을 수 있다.

## 인증·메시지·캐시

- **[세션 갱신](../apps/api/src/services/core/users/internal/user-authentication.service.ts)** — common은 서명을 검증하고 같은 갱신 토큰을 한 번만 교체한다. 앱은 `refreshAuthTokens`의 `validateSession` 콜백에서 탈퇴·비밀번호 변경 여부를 검사한다. 콜백이 예외를 던지면 토큰을 교체하지 않는다.
- **[NATS 구독](common/src/nats/__tests__/nats-pubsub.service.spec.ts)** — `await subscribe()` 직후 발행할 수 있다. 종료 시 실행 중인 핸들러가 끝날 때까지 기다린다. [`JetStreamChannel.consume()`](common/src/nats/jetstream-channel.ts) 구독은 다음 메시지를 읽지 않고도 `close()`로 닫을 수 있다. 구독이 실패했다면 `close()`도 같은 오류를 던진다.
- **연결 종료** — Nest가 [Redis](common/src/redis/__tests__/redis.module.spec.ts)와 [NATS](common/src/nats/__tests__/nats.module.spec.ts)의 연결 종료 오류를 처리하므로 `app.close()`가 성공해도 일부 연결이 남을 수 있다.
- **[분산 락](common/src/cache/__tests__/cache.service.spec.ts)** — 경합 시 `withLock`은 `{ ran: false }`를 반환하고, `withLockBlocking`은 `waitMs` 안에 락을 얻지 못하면 503 예외를 던진다. 락의 `ttlMs`는 최대 작업 시간보다 길게 잡는다.
- **[TTL이 0일 때](common/src/cache/cache.service.ts)** — `set`은 만료 없이 저장한다. `incrementWithExpiry`로 새 카운터를 만들면 1을 반환하고 키는 즉시 만료된다. `withLock`은 콜백 실행 전에 예외를 던진다.

## JSON과 DTO 복원

[`JsonUtil`](common/src/utils/__tests__/json.spec.ts)은 `Temporal.Instant`를 밀리초 세 자리의 UTC 문자열로, `Temporal.PlainDate`를 ISO 달력 날짜로 기록한다. 날짜처럼 보이는 문자열과 구분하려면 DTO 스키마에 복원할 필드를 지정한다.

[Restate 워크플로](common/src/restate/__tests__/temporal-json.serde.spec.ts)의 입력과 최종 결과에는 등록된 스키마가 적용된다. 중간 결과에 `Temporal` 같은 타입이 필요하면 `ctx.run`의 반환값을 스키마로 직접 복원한다.

## 테스트 도구

Nest 서비스 테스트에는 `createTestContext`를, HTTP 테스트에는 `createHttpTestContext`를 쓴다. [초기화에 성공하면](testing/src/__tests__/create-test-context-cleanup.spec.ts) 호출자가 `await close()`로 앱을 닫는다.

- **HTTP 상태** — `HttpTestClient`의 `ok()` 등은 전역 `expect`가 필요하다. [Vitest 설정](../tools/vitest-config.mjs)에서 `test.globals`를 `true`로 둔다. `sendRaw()`는 전역 `expect` 없이 쓸 수 있고 호출자가 상태 코드를 직접 검사한다. 두 방식 모두 리디렉션 전의 첫 응답을 사용한다.
- **[응답 비교](testing/src/__tests__/http.test-client.spec.ts)** — `request.ok({ schema, expected })`는 복원한 DTO를, `request.ok({ expected })`는 원래 JSON을 비교한다.
- **[SSE](testing/src/__tests__/http.test-client.spec.ts)** — `request.sse()`의 `readyHandler`가 호출된 뒤 별도 클라이언트로 메시지를 발행한다. `finally`에서 `request.abort()`로 구독을 닫는다.
