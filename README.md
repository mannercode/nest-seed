# nest-seed

NestJS API와 Next.js 웹 앱을 위한 템플릿이다. 사진을 첨부하는 회원가입, 사용자별 실시간 이벤트(SSE), 비동기 작업 제출·조회 예제를 제공한다.

## 시작하기

> **[Dev Container](.devcontainer/devcontainer.json)를 시작할 때마다 이 프로젝트의 개발 데이터가 초기화된다.**
>
> 같은 Docker 데몬에서 여러 복사본을 쓸 때는 폴더 이름을 다르게 지정한다. 상위 경로가 달라도 폴더 이름이 같으면 다른 복사본의 데이터까지 초기화될 수 있다.
>
> 컨테이너는 Docker 호스트의 Codex(`~/.codex`)와 GitHub CLI(`~/.config/gh`) 인증 정보에 접근할 수 있다.

VS Code의 Remote SSH로 Linux 호스트에 접속한다. [루트리스 Docker](https://docs.docker.com/engine/security/rootless/)를 설치하고 `docker context use rootless`로 사용자 소켓(`$XDG_RUNTIME_DIR/docker.sock`)을 선택한다. Dev Container의 `root`는 호스트의 로그인 계정에 매핑된다.

저장소를 열고 `Reopen in Container`를 실행한다. 컨테이너가 준비되면 저장소 루트에서 `pnpm dev`로 API와 웹을 시작한다.

- **API** — 다른 터미널에서 `curl -ifsS "http://localhost:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다.
- **웹** — `echo "$WEB_PORT"`로 포트 번호를 확인한다. VS Code 포트 패널에서 해당 포트를 전달한 뒤 브라우저로 연다.

`pnpm dev`는 시작할 때만 공유 패키지를 빌드한다. `libs/`나 `apps/libs/`를 수정했다면 `pnpm dev`를 다시 시작한다.

## 실행과 검증

> Dev Container에서 시작한 개발 인프라와 앱 컨테이너는 다른 명령을 실행하면 언제든지 종료될 수 있다. 같은 인프라를 쓰는 검사는 한 번에 하나씩 실행한다.

Dev Container를 닫아도 개발용 DB와 S3 등은 Docker 호스트에서 계속 실행될 수 있다.

- `pnpm -C apps/api infra:up` — 기존 데이터를 유지하고 인프라를 시작한다.
- `pnpm -C apps/api infra:reset` — 개발 데이터를 삭제하고 인프라를 다시 시작한다.

### 빌드한 앱 실행

`pnpm apps:up`으로 API와 웹을 실행한다. 두 앱이 준비되면 명령이 끝난다. Dev Container에서 `curl -ifsS "http://api:${API_PORT:?}/health"`로 API 상태를 확인한다.

### 검사

Dev Container의 저장소 루트에서 `pnpm lint && pnpm test`로 CI와 같은 검사를 실행한다.

API 요청 예제, 웹 테스트, [경합 테스트와 벤치마크](apps/api/README.md#경합-테스트와-벤치마크)를 실행하면 개발 DB에 계정이, S3에 파일이 남을 수 있다.

| 개별 실행 명령                   | 측정 대상                                          |
| -------------------------------- | -------------------------------------------------- |
| `pnpm -C apps/api test:vitest`   | API Vitest 테스트                                  |
| `pnpm -C libs/utils test`        | 공용 유틸리티                                      |
| `pnpm -C libs/nest/common test`  | NestJS 공통 라이브러리                             |
| `pnpm -C libs/nest/testing test` | NestJS 테스트 도구                                 |
| `pnpm -C apps/web test`          | [브라우저와 웹 서버](apps/web/README.md#웹-테스트) |

API, 웹, `nest-common`, `utils`의 전체 테스트는 구문·분기·함수·줄 커버리지가 모두 100%여야 통과한다. `nest-testing`은 결과만 보고한다.

각 패키지의 `_output/coverage/`에서 `lcov-report/index.html`과 `lcov.info`를 확인할 수 있다.

[API 변이 테스트](apps/api/README.md#변이-테스트)와 [웹 몽키 테스트](apps/web/README.md#몽키-테스트)는 `pnpm test`와 별도로 실행한다.

## 운영 환경

[운영 가이드](ops/README.md)에서 Kubernetes 배포와 롤백, 백업·복구 훈련, 인증서와 비밀값 교체, `pnpm test:ops` 실행 조건을 확인한다. [관측 환경](ops/observability/README.md)은 개발용 Compose에서도 따로 실행할 수 있다.

## 환경 설정

`COMPOSE_PROJECT_NAME`은 Compose 파일의 프로젝트 이름을 덮어쓰므로 설정하지 않는다.

Dev Container는 생성할 때 Testcontainers에 Docker 소켓 경로와 호스트 IPv4 주소를 전달한다. 호스트 IP가 바뀌면 컨테이너를 다시 빌드한다.

Dev Container를 생성할 때 다음 파일을 `--env-file`로 읽는다. Compose는 이 환경에서 각 서비스에 필요한 값만 전달한다. Dev Container 안의 모든 프로세스가 개발용 인증 키를 포함한 환경 변수를 읽을 수 있다.

- [`.env.infra`](apps/api/infra/.env.infra) — 인프라 주소·포트와 이미지 버전, [사진 프록시의 S3 설정](apps/web/README.md#사진-프록시)
- [`.env.api`](apps/api/.env.api) — [웹에서도 쓰는 `API_PORT`](apps/web/.env), 인증과 로그 설정
- [`.env.web`](apps/web/.env.web) — 웹 서버와 웹 테스트가 공유하는 `WEB_PORT`

따옴표나 변수 참조 없이 `KEY=value`로 적는다. 변경 후에는 VS Code에서 `Dev Containers: Rebuild Container`를 실행한다.

## 프로젝트 구조

API와 웹은 `apps/libs/contracts`(`@mannercode/contracts`)에서 응답 타입과 입력 제약을 공유한다. 브라우저에서도 쓰므로 이 패키지는 NestJS나 Node.js에 의존하지 않는다.

`libs/` 패키지는 다른 프로젝트에서도 쓸 수 있도록 `apps/`에 의존하지 않는다.

- [API 모듈 구성과 호출 규칙](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리 사용법과 주의사항](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
