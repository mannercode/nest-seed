# 공유 라이브러리

- `@mannercode/utils`는 브라우저와 서버에서 함께 쓴다. Node.js나 NestJS에 의존하는 코드는 여기에 두지 않는다.
- `@mannercode/telemetry`는 Node.js의 HTTP 요청과 프로세스 자원 사용량을 계측한다. 경로 분류, 로그 형식, 추가 계측 대상은 각 앱에서 정한다.
- `@mannercode/nest-common`은 외부 서비스 연결과 SDK 호출을 맡는다. 접속 설정과 쿼리, 이벤트 내용, 워크플로 단계는 앱에서 정한다.
- `@mannercode/nest-testing`은 Nest 테스트 앱과 HTTP 클라이언트를 제공한다. 앱의 개발 의존성에 둔다.

다른 프로젝트에서 [nest-common](nest/common/package.json)이나 [nest-testing](nest/testing/package.json)을 쓰면 해당 패키지의 `peerDependencies`를 설치한다. 앱과 테스트는 같은 버전의 Nest를 쓴다. Nest core가 두 번 로드되면 같은 클래스도 다르게 인식해 의존성 주입에 실패할 수 있다.

## 저장소와 트랜잭션

삭제 방식에 맞춰 문서와 Repository를 선택한다. 공통 CRUD는 `protected`이므로 서비스에서 사용할 메서드만 도메인 Repository에 공개한다.

| 삭제 방식                           | 문서                 | Repository                  |
| ----------------------------------- | -------------------- | --------------------------- |
| 삭제 시각을 기록하고 문서를 남긴다. | `SoftDeleteDocument` | `MongoSoftDeleteRepository` |
| 문서를 영구 삭제한다.               | `BaseDocument`       | `MongoHardDeleteRepository` |

- **조회** — `find`는 대상이 없으면 `null`을 반환하고 `findMany`는 찾은 문서만 반환한다. `get`과 `getMany`는 요청한 문서가 하나라도 없으면 `NotFoundException`을 던진다.
- **삭제 범위** — 소프트 삭제 저장소의 ID 조회, 존재 확인, 페이지 조회는 기본적으로 활성 문서만 대상으로 한다. `scope: 'deleted'`는 삭제한 문서만, `scope: 'all'`은 두 종류를 모두 포함한다. 직접 필터를 지정하는 문서 연산은 삭제 상태도 필터에 명시한다.
- **페이지 조회** — 두 저장소 모두 생성자 옵션에 `defaultSize`와 `maxSize`를 지정하면 페이지를 조회할 수 있다. 둘 다 생략하면 크기가 0이므로 페이지 조회를 거절한다.
- **문서 ID** — CRUD에는 문자열 ID를 넘긴다. 문서 ID 필터는 `this.idFilter(id)`나 `this.idsFilter(ids)`로 만든다. 집계의 `_id`는 일반 문자열일 수도 있다.
- **CRUD 결과** — `_id`는 `id`로 바뀐다. `projection`에서 `_id`를 제외하면 `id`도 없다.
- **집계 결과** — `_id`를 포함한 필드 이름을 유지한다. 중첩된 필드에서도 `ObjectId`는 문자열로, BSON 날짜는 `Temporal.Instant`로 변환한다.

여러 쓰기를 함께 커밋해야 하면 Repository 안에서 `this.withTransaction(async (session) => …)`을 호출한다. 각 연산에 `{ session }`을 넘기고 하나씩 기다린다. 세션을 생략한 연산에는 롤백이 적용되지 않는다.

콜백이 정상적으로 끝나면 드라이버가 커밋하고 예외가 전파되면 롤백한다. Repository가 세션을 열고 닫으므로 콜백 안에서만 사용한다. 드라이버가 콜백을 다시 실행할 수 있으므로 S3 쓰기와 메시지 발행은 콜백 밖에서 처리한다. `wtimeout` 오류가 나도 데이터가 이미 저장됐을 수 있다.

## HTTP 인증

`RequireExplicitAuthGuard`를 `APP_GUARD`로 등록한다. 메서드의 정책이 컨트롤러의 정책을 대체한다. 양쪽에 정책이 없으면 403을 반환하고, 같은 위치에 두 정책을 선언하면 앱이 시작되지 않는다.

- `@Auth(A, B)` — 순서대로 인증을 시도해 첫 성공 결과를 `req.user`에 담는다. `UnauthorizedException`일 때만 다음 가드를 시도한다. 모두 이 예외를 던지면 401을 반환하고, 다른 예외는 즉시 전파한다.
- `@OptionalAuth(A, B)` — `Authorization` 헤더가 없으면 `req.user`는 `null`이다. 헤더가 있으면 `@Auth`와 같은 규칙을 적용한다.
- `@Public()` — `Authorization` 헤더가 있어도 검증을 생략한다.

필수·선택 인증에는 `AuthGuard`를 상속한 가드를 하나 이상 지정하고 각각 싱글턴으로 등록한다.

`@UseGuards`에서 전역 가드 `RequireExplicitAuthGuard`로 전환할 때는 `canActivate()`의 검증 로직을 `authenticate()`로 옮긴다.

## 세션·메시지·캐시

- 같은 갱신 토큰은 한 번만 교체할 수 있다.
- NATS는 `await subscribe()`가 끝나면 바로 메시지를 보낼 수 있다. 서비스 종료 시에는 실행 중인 핸들러가 끝날 때까지 기다린다.
- `app.close()`가 성공해도 Redis나 NATS 연결이 남을 수 있다. Nest가 연결 종료 오류를 내부에서 처리하기 때문이다.
- 락을 얻지 못했을 때 작업을 건너뛰려면 `withLock`을, 기다리려면 `withLockBlocking`을 쓴다.

## JSON과 DTO 복원

일반 문자열과 날짜를 구분할 수 있도록 `Temporal`로 복원할 필드를 DTO 스키마에 지정한다. Restate 워크플로는 입력과 최종 결과에 등록된 스키마를 자동으로 적용한다. `ctx.run`의 중간 결과도 `Temporal`로 쓰려면 스키마를 직접 적용한다.

## 테스트 도구

서비스 테스트에는 `createTestContext`를, HTTP 테스트에는 `createHttpTestContext`를 쓴다. 초기화에 성공하면 호출자가 `await close()`로 앱을 닫는다.

- `HttpTestClient`의 상태 코드 검증에는 전역 `expect`가 필요하다. [Vitest 설정](../tools/vitest-config.mjs)에서 `test.globals`를 `true`로 지정한다.
- SSE 테스트에서는 `request.sse()`가 `readyHandler`를 호출하면 별도 클라이언트로 메시지를 발행한다. `finally`에서 `request.abort()`로 구독을 닫는다.
