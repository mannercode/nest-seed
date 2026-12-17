# nest-seed

NestJS 백엔드 프로젝트를 시작하기 위한 템플릿이다. Next.js 웹 앱에서 사진을 첨부해 가입할 수 있고, API에는 사용자별 SSE 이벤트와 비동기 작업 제출·조회 예제가 있다.

## 시작하기

> **[Dev Container](.devcontainer/devcontainer.json)를 시작할 때마다 해당 Compose 프로젝트의 개발 데이터가 삭제된다.** 같은 Docker 호스트에서 같은 계정으로 여러 복사본을 쓰려면 [프로젝트 이름](#환경-설정)이 겹치지 않게 폴더 이름을 다르게 정한다.

VS Code Remote SSH로 Docker 호스트의 저장소를 열고 `Reopen in Container`를 실행한다. 개발 인프라가 준비되면 저장소 루트에서 API와 웹을 함께 시작한다.

```bash
pnpm dev
```

다른 터미널에서 `curl -ifsS "http://localhost:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다. `echo "$WEB_PORT"`로 확인한 웹 포트를 VS Code 포트 패널에서 전달해 브라우저로 연다.

API와 웹을 따로 실행하려면 터미널 두 개에서 각각 `pnpm -C apps/api dev`와 `pnpm -C apps/web dev`를 실행한다.

### 환경 설정

`COMPOSE_PROJ_NAME`은 `<호스트 계정>-<저장소 폴더>`이며 두 Compose 프로젝트가 공유하는 네트워크 이름이다. Docker의 `COMPOSE_PROJECT_NAME`은 각 프로젝트 이름을 덮어쓰므로 설정하지 않는다.

| Compose 프로젝트           | 사용 범위                             |
| -------------------------- | ------------------------------------- |
| `${COMPOSE_PROJ_NAME}`     | 개발 인프라, API, 복제본 검사, 웹 E2E |
| `${COMPOSE_PROJ_NAME}-web` | 웹 서버 (`apps:up`, 웹 단독 실행)     |

Dev Container는 Docker 호스트의 Codex 설정·인증 정보·스킬(`~/.codex`)을 공유한다.

Dev Container를 생성할 때 다음 파일을 `--env-file`로 읽는다. 개발용 인증 키를 포함한 설정이 웹 서버와 테스트 등 컨테이너 안의 모든 프로세스에 전달된다.

- [`.env.infra`](apps/api/infra/.env.infra) — 인프라 주소·포트와 이미지 버전, [사진 프록시의 S3 설정](apps/web/README.md#사진-프록시)
- [`.env.api`](apps/api/.env.api) — [웹에서도 쓰는 `API_PORT`](apps/web/.env), 인증과 로그 설정
- [`.env.web`](apps/web/.env.web) — 웹 서버와 E2E가 공유하는 `WEB_PORT`

따옴표나 변수 참조 없이 `KEY=value`로 적는다. 변경 후에는 VS Code에서 `Dev Containers: Rebuild Container`를 실행한다. 재생성 전에는 Dev Container와 [API 컨테이너](apps/api/compose.yml)의 설정이 다를 수 있다.

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [복제본 앞의 Nginx](apps/api/tests/nginx.conf)는 요청 본문을 1 MiB로 제한한다. [웹 API 프록시의 제한](apps/web/README.md)도 별도로 적용된다.

### 빌드한 앱 실행

개발 서버와 컨테이너, 각 검사는 Docker 호스트에서 실행되는 개발 인프라를 공유한다. Dev Container를 닫아도 인프라가 남을 수 있다. 인프라를 내렸다면 먼저 `pnpm -C apps/api infra:up`을 실행한다.

저장소 루트에서 `pnpm apps:up`을 실행하면 API와 웹이 모두 준비될 때까지 기다린다. 시작에 실패하면 일부 컨테이너가 남을 수 있으므로 `pnpm apps:down`으로 정리한다.

API를 실행한 뒤 `curl -ifsS "http://api:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다.

| 대상                                              | 실행                      | 종료                        |
| ------------------------------------------------- | ------------------------- | --------------------------- |
| API와 웹                                          | `pnpm apps:up`            | `pnpm apps:down`            |
| [API](apps/api/compose.yml)                       | `pnpm -C apps/api app:up` | `pnpm -C apps/api app:down` |
| 실행 중인 API에 연결할 [웹](apps/web/compose.yml) | `pnpm -C apps/web app:up` | `pnpm -C apps/web app:down` |

## 실행과 검증

Dev Container의 저장소 루트에서 같은 환경을 쓰는 검사는 한 번에 하나씩 실행한다. [빌드한 앱](#빌드한-앱-실행)은 컨테이너 검사와 서비스 이름이 겹치므로 먼저 `pnpm apps:down`으로 종료한다.

- API 문서 예제, 웹 E2E, 경합 테스트와 벤치마크가 만든 계정과 파일은 개발 DB와 S3 버킷에 남을 수 있다.
- [Restate 복구 검사](apps/api/infra/tests/restate-journal-recovery.test.js)는 개발용 Restate를 강제 종료하고 재시작하므로 개발 서버의 작업 처리가 일시적으로 중단될 수 있다.

[API](apps/api/package.json)에서 `dev`, `build`, `lint`, `test`를 실행하면 필요한 라이브러리를 자동으로 빌드한다. 빌드 결과가 최신이면 그대로 사용한다.

| 대상                                   | 명령                                     |
| -------------------------------------- | ---------------------------------------- |
| 전체 lint와 테스트 (CI)                | `pnpm lint && pnpm test`                 |
| 셸 스크립트와 Git 훅 검사              | `pnpm lint:shell`                        |
| API 요청 예제와 공통 준비 코드 검사    | `pnpm -C apps/api lint:api-docs`         |
| API 통합 테스트·문서 예제·Restate 복구 | `pnpm -C apps/api test`                  |
| API 문서의 전체 curl 예제              | `pnpm -C apps/api test:api-docs`         |
| 웹 브라우저 E2E                        | `pnpm -C apps/web test`                  |
| 복제본 동시 가입 검증                  | `pnpm -C apps/api race user-signup-race` |
| 사용자 API 처리량과 지연 시간 측정     | `pnpm -C apps/api benchmark`             |

웹 E2E가 실패하면 로그를 확인할 수 있도록 컨테이너를 남긴다. 통과하면 [테스트 실행기](apps/web/tests/run.sh)가 같은 Compose 프로젝트의 API·웹 서버 컨테이너와 종료된 E2E 컨테이너를 모두 삭제한다.

`pnpm -C apps/api race`로 동시 요청과 장애 복구 시나리오를 확인한다. [복제본 테스트와 벤치마크](apps/api/tests/)는 Compose 네트워크 안에서 `http://nginx`로 요청하며 호스트 포트를 열지 않는다.

## 프로젝트 구조

- [API의 SoLA 설계와 서비스 계약](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리의 역할과 사용 계약](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
