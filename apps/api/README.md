# API

## 설계 가이드

- [SoLA](SOLA.md) — 계층 선택과 의존 방향, 도메인 간 트랜잭션과 모듈 연결
- [인증과 세션 관리](AUTH.md) — 요청별 권한 검사, 토큰 갱신과 세션 종료
- [실시간 알림과 비동기 작업](ASYNC.md) — SSE와 워크플로의 선택 기준, 중복 전달과 재시도

## HTTP 계약

- **요청과 오류** — HTTP 요청을 검증하는 Zod 스키마에서 DTO 타입을 추론한다. 클라이언트가 구분해야 하는 4xx 응답에는 `code`를 넣고 5xx 원인은 서버 로그에 기록한다.
- **인증** — 컨트롤러와 메서드 모두에 [인증 정책](../../libs/README.md#http-인증)이 없으면 403을 반환한다.
- **가입 사진** — 업로드 응답의 `expiresAt`은 S3 업로드 기한과 사진 소유자 등록 기한 중 이른 시각이다. 설정을 바꿔도 이미 발급한 두 기한은 유지된다.

## 실행 환경

빌드한 API의 `RESTATE_DEPLOYMENT_URI`에는 Restate에서 접속할 수 있는 워크플로의 HTTP 또는 HTTPS 주소를 지정한다. 같은 버전의 복제본은 주소를 공유하고 새 버전은 다른 주소로 등록한다. 진행 중인 작업을 복구할 수 있도록 기존 작업이 끝날 때까지 이전 버전도 원래 주소에서 실행한다.

개발 서버, [API 컨테이너](compose.yml), [여러 API 복제본을 실행하는 테스트 환경](tests/compose.yml)은 개발 DB와 S3 버킷을 공유한다. Redis 세션, NATS 이벤트, Restate 워크플로 이름은 환경별 `PROJECT_ID`로 구분한다.

## 테스트

아래 명령은 [실행 전 주의사항](../../README.md#실행과-검증)을 확인한 뒤 Dev Container의 저장소 루트에서 실행한다.

Vitest 통합 테스트는 워커마다 별도의 DB와 S3 버킷을 쓰고 테스트마다 `PROJECT_ID`를 바꾼다. [테스트 작성 규칙](../../AGENTS.md#테스트는-한-행동의-결과를-검증한다)

### 실행 가능한 API 문서

`pnpm -C apps/api test:api-docs`는 API 컨테이너를 시작해 예제를 실행하고 성공하면 컨테이너를 종료한다. 실패하면 로그를 확인한 뒤 `pnpm -C apps/api app:down`으로 종료한다. 이미 실행 중인 서버를 검사하려면 [예제 스크립트](api-docs/README.md)를 직접 실행한다.

### 경합 테스트와 벤치마크

- 경합 테스트 — `pnpm -C apps/api race user-signup-race`로 같은 이메일의 동시 가입 요청 중 한 건만 성공하는지 확인한다. 시나리오 이름을 생략하면 목록이 표시된다.
- 벤치마크 — `pnpm -C apps/api benchmark`로 사용자 API의 처리량과 지연 시간을 측정한다.

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [Nginx](tests/nginx.conf)는 본문이 1 MiB를 넘는 요청을 거절한다.
