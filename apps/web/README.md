# 웹 앱

브라우저는 웹 페이지를 연 서버로 `/api`와 `/storage` 요청을 보낸다. Next.js 서버는 `/api` 요청을 API로, `/storage` 요청을 Docker 네트워크 안의 S3로 전달한다.

요청 본문이 1 MiB를 넘으면 웹 서버의 [`/api` 프록시](src/app/api/%5B...path%5D/route.ts)가 413을 반환한다. API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 이 제한은 그대로다.

## 인증 쿠키와 토큰 갱신

`POST /api/users/login`이 성공하면 웹 서버는 액세스 토큰과 갱신 토큰을 HttpOnly 쿠키에 저장하고 204를 반환한다.

인증이 필요한 요청에 API가 401을 반환하면 웹 서버는 갱신 쿠키가 있는지 확인한다. 쿠키가 있으면 토큰 갱신을 시도한다. 갱신에 성공하면 새 토큰으로 원래 요청을 다시 보낸다.

같은 웹 서버 프로세스에 같은 갱신 쿠키로 [여러 요청이 동시에 들어와도](tests/e2e/user-auth-flow.spec.ts) 토큰은 한 번만 갱신한다. 갱신에 성공하면 새 토큰을 1초간 보관한다. 그동안 이전 쿠키로 도착한 요청도 새 토큰을 쓴다.

| 갱신 결과                    | 브라우저가 받는 응답                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| 갱신 토큰이 무효             | 401과 함께 두 인증 쿠키를 지운다.                                                    |
| 다른 요청이 이미 토큰을 교체 | 409를 반환하고 쿠키를 유지한다. 그래야 뒤늦게 도착한 응답이 새 쿠키를 지우지 않는다. |
| 갱신 서비스 연결 실패        | 502를 반환하고 쿠키를 유지한다.                                                      |

## 사진 프록시

웹 서버와 API에서 `S3_ENDPOINT`와 `S3_BUCKET`을 각각 같은 값으로 설정한다. [`/storage` 프록시](src/app/storage/route.ts)는 설정한 S3 엔드포인트와 버킷을 가리키는 URL로만 요청을 전달한다.

웹 서버는 API가 발급한 URL을 그대로 사용한다. 호스트, 경로, 쿼리를 바꾸면 S3 서명이 맞지 않을 수 있다. URL의 호스트명에 버킷 이름이 들어 있다면 웹 서버에서 그 호스트명으로 접속할 수 있어야 한다.

[S3 설정](../api/infra/compose.s3.yml) · [사진 업로드와 다운로드 테스트](tests/e2e/user-photo.spec.ts)

## 몽키 테스트

[몽키 테스트](tests/monkey/monkey.spec.ts)는 홈에서 시작해 화면을 무작위로 조작한다. 처리되지 않은 자바스크립트 예외나 HTTP 5xx 응답이 발생하면 실패한다.

[웹 테스트 실행 시 주의사항](../../README.md#검사)을 확인하고 Dev Container의 저장소 루트에서 실행한다.

- `pnpm -C apps/web test:monkey` — 새 시드로 시작해 실패하거나 `Ctrl+C`를 누를 때까지 반복한다. 오래 실행하면 메모리 사용량이 늘 수 있다.
- `pnpm -C apps/web test:monkey 319 50` — 시드(0 이상의 정수)와 행동 횟수(양의 정수)를 순서대로 지정한다.

실패하면 최근 행동과 재실행 명령을 출력한다. 터미널에서 실행할 때는 횟수를 지정한 경우에만 `apps/web/tests/_output/test-results/` 아래에 `trace.zip`도 남긴다. 같은 시드라도 응답 시점에 따라 화면 상태가 달라지면 다른 행동을 고를 수 있다.

## Playwright UI

Remote SSH에서는 VS Code의 `Remote: Auto Forward Ports` 설정을 켠다. VS Code 통합 터미널에서 Dev Container의 저장소 루트로 이동해 실행한다.

- [일반 웹 E2E](tests/e2e) — `pnpm -C apps/web test --ui`
- [몽키 테스트](#몽키-테스트) — `pnpm -C apps/web test:monkey --ui`

로컬 브라우저에서 `Listening on`에 표시된 주소를 연다. 타임라인이 보이지 않으면 VS Code의 포트 패널에서 터미널에 표시된 `Trace Viewer` 포트를 같은 번호로 전달하고 새로고침한다.
