# nest-seed

NestJS API와 Next.js 웹 앱을 위한 템플릿이다. 사진을 첨부하는 회원가입, 사용자별 실시간 이벤트(SSE), 비동기 작업 제출·조회 예제를 제공한다.

## 시작하기

> 저장소 폴더명은 영문 소문자나 숫자로 시작한다. 두 번째 문자부터는 `-`와 `_`도 쓸 수 있다.
>
> 같은 Docker 데몬에서 여러 복사본을 쓸 때는 [Compose 프로젝트명](#환경-설정)이 겹치지 않도록 한다. 폴더명이 같으면 [Dev Container](.devcontainer/devcontainer.json)와 개발 데이터를 공유한다.
>
> 컨테이너는 Docker 호스트의 Codex(`~/.codex`)와 GitHub CLI(`~/.config/gh`) 인증 정보에 접근할 수 있다.

VS Code의 Remote SSH로 Linux 호스트에 접속한다. [루트리스 Docker](https://docs.docker.com/engine/security/rootless/)를 설치하고 `docker context use rootless`로 사용자 소켓(`$XDG_RUNTIME_DIR/docker.sock`)을 선택한다. Dev Container의 `root`는 호스트의 로그인 계정에 매핑된다.

저장소를 열고 `Reopen in Container`를 실행한다. 컨테이너가 준비되면 저장소 루트에서 `pnpm dev`로 API와 웹을 시작한다.

- **API** — 다른 터미널에서 `curl -ifsS "http://localhost:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다.
- **웹** — `echo "$WEB_PORT"`로 포트 번호를 확인한다. VS Code 포트 패널에서 해당 포트를 전달한 뒤 브라우저로 연다.
- **Grafana** — 같은 패널에서 `grafana:3000`을 전달한다. 초기 사용자 이름과 비밀번호는 모두 `admin`이다. `nest-seed` 대시보드에서 API와 웹 서버의 HTTP 응답 수와 로그를 확인한다.

`libs/`나 각 앱의 `telemetry.mjs`를 수정했다면 `pnpm dev`를 다시 시작한다.

## 실행과 검증

Dev Container를 열면 [개발 인프라](.devcontainer/compose.yml)가 함께 시작된다. VS Code에서 Dev Container를 닫으면 인프라도 정지한다. 같은 컨테이너를 다시 열면 데이터를 유지한다.

> `Dev Containers: Rebuild Container`로 컨테이너를 새로 만들면 개발 인프라의 데이터를 모두 삭제한다. MongoDB, Redis, S3, NATS, Restate와 모니터링 도구가 초기화된다.

앱과 테스트는 별도 Compose 프로젝트에서 개발 인프라의 네트워크를 공유한다. 앱을 종료해도 인프라는 유지된다.

> 같은 인프라를 쓰는 검사는 한 번에 하나씩 실행한다. Restate 복구 검사는 실행 중인 Restate를 강제 종료한 뒤 다시 시작한다.

### 빌드한 앱 실행

`pnpm apps:up`으로 API와 웹을 실행한다. 두 앱이 준비되면 명령이 끝난다. Dev Container에서 `curl -ifsS "http://api:${API_PORT:?}/health"`로 API 상태를 확인한다. 두 앱을 종료하려면 `pnpm apps:down`을 실행한다.

두 이미지 모두 기본 실행 시 OpenTelemetry를 시작하지 않는다. 계측하려면 `OTEL_SERVICE_NAME`과 `OTEL_EXPORTER_OTLP_ENDPOINT`를 지정하고 `NODE_OPTIONS=--import=./telemetry.mjs`로 실행한다.

### 검사

Dev Container의 저장소 루트에서 `pnpm lint && pnpm test`로 CI와 같은 검사를 실행한다.

API 요청 예제, 웹 테스트, [경합 테스트와 벤치마크](apps/api/README.md#경합-테스트와-벤치마크)를 실행하면 개발 DB에 계정이, S3에 파일이 남을 수 있다.

| 개별 실행 명령                   | 측정 대상                                          |
| -------------------------------- | -------------------------------------------------- |
| `pnpm -C apps/api test:vitest`   | API Vitest 테스트                                  |
| `pnpm -C libs/utils test`        | 공용 유틸리티                                      |
| `pnpm -C libs/nest/common test`  | NestJS 공통 라이브러리                             |
| `pnpm -C libs/nest/testing test` | NestJS 테스트 도구                                 |
| `pnpm test:telemetry`            | 웹과 API의 추적 연결, 로그와 메트릭 전송           |
| `pnpm -C apps/web test`          | [브라우저와 웹 서버](apps/web/README.md#웹-테스트) |

API, 웹, `nest-common`, `nest-testing`, `utils`의 전체 테스트는 구문·분기·함수·줄 커버리지가 모두 100%여야 통과한다.

각 패키지의 `_output/coverage/`에서 `lcov-report/index.html`과 `lcov.info`를 확인할 수 있다.

[API 변이 테스트](apps/api/README.md#변이-테스트)와 [웹 몽키 테스트](apps/web/README.md#몽키-테스트)는 `pnpm test`와 별도로 실행한다.

## 환경 설정

Dev Container를 열 때 저장소 경로(`WORKSPACE_ROOT`)와 폴더명(`COMPOSE_PROJECT_NAME`)을 `.devcontainer/.env`에 다시 쓴다.

개발 인프라는 폴더명을 그대로 프로젝트명으로 쓴다. Dev Container는 이 이름을 `WORKSPACE_NAME`으로 받는다. API와 테스트의 프로젝트명에는 `-app`을, 웹의 프로젝트명에는 `-web`을 붙인다.

호스트나 Dev Container의 셸에서 `COMPOSE_PROJECT_NAME`을 따로 설정하지 않는다. 이 값은 `.env`와 Compose 파일의 `name`보다 우선한다.

`nest-common`의 컨테이너 테스트는 Dev Container에 마운트된 Docker 소켓의 호스트 경로를 사용한다. 루트리스 Docker에서는 `--network=host`로 호스트 IP도 조회하므로 [Docker Engine 29.5 이상](https://docs.docker.com/engine/release-notes/29/#2950)이 필요하다.

Compose는 다음 파일을 읽어 Dev Container에 전달한다. Dev Container 안의 모든 프로세스가 개발용 인증 키를 포함한 환경 변수를 읽을 수 있다. 인프라와 앱 컨테이너에는 각 서비스에 필요한 값만 전달한다.

- [`.env.infra`](.devcontainer/infra/.env.infra) — 인프라 주소·포트와 이미지 버전, [사진 프록시의 S3 설정](apps/web/README.md#사진-프록시)
- [`.env.api`](apps/api/.env.api) — [웹에서도 쓰는 `API_PORT`](apps/web/.env), 인증과 로그 설정
- [`.env.web`](apps/web/.env.web) — 웹 서버와 웹 테스트가 공유하는 `WEB_PORT`

따옴표나 변수 참조 없이 `KEY=value`로 적는다. 변경 후에는 VS Code에서 `Dev Containers: Rebuild Container`를 실행한다.

## 프로젝트 구조

웹은 `api/dtos`에서 API의 공개 응답 스키마와 타입, 입력 제약을 가져온다. [공개 DTO](apps/api/SOLA.md#공개-진입점과-의존성-주입)는 브라우저에서도 실행하므로 NestJS와 Node.js에 의존하지 않는다.

`libs/` 패키지는 다른 프로젝트에서도 쓸 수 있도록 `apps/`에 의존하지 않는다.

- [API 모듈 구성과 호출 규칙](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리 사용법과 주의사항](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
