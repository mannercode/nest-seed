# nest-seed

NestJS 백엔드 프로젝트를 시작하기 위한 템플릿이다. Next.js 웹 앱에서 사진을 첨부해 가입할 수 있고, API에는 사용자별 SSE 이벤트와 비동기 작업 제출·조회 예제가 있다.

## 시작하기

> **[Dev Container](.devcontainer/devcontainer.json)를 시작할 때마다 해당 Compose 프로젝트의 개발 데이터가 삭제된다.**

VS Code Remote SSH로 Docker 호스트의 저장소를 열고 `Reopen in Container`를 실행한다. 개발 인프라가 준비되면 저장소 루트에서 API와 웹을 함께 시작한다.

```bash
pnpm dev
```

다른 터미널에서 `curl -ifsS "http://localhost:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다. `echo "$WEB_PORT"`로 확인한 웹 포트를 VS Code 포트 패널에서 전달해 브라우저로 연다.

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

## 실행과 검증

명령 목록은 [루트](package.json), [API](apps/api/package.json), [웹](apps/web/package.json)의 `package.json`을 참고한다.

개발 서버와 컨테이너, 각 검사는 Docker 호스트에서 실행되는 개발 인프라를 공유한다. Dev Container를 닫아도 인프라가 남을 수 있다. 인프라를 내렸다면 먼저 `pnpm -C apps/api infra:up`을 실행한다.

### 빌드한 앱 실행

`pnpm apps:up`은 [API](apps/api/compose.yml)와 [웹](apps/web/compose.yml)이 모두 준비될 때까지 기다린다. 시작에 실패하면 일부 컨테이너가 남을 수 있으므로 `pnpm apps:down`으로 정리한다.

웹 컨테이너는 Docker 네트워크의 API에 연결한다. Dev Container에서 `curl -ifsS "http://api:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다.

### 검사

같은 환경을 쓰는 검사는 한 번에 하나씩 실행한다. 컨테이너 검사와 [빌드한 앱](#빌드한-앱-실행)은 서비스 이름이 겹치므로 앱을 먼저 종료한다.

- API 문서 예제, 웹 E2E, 경합 테스트와 벤치마크가 만든 계정과 파일은 개발 DB와 S3 버킷에 남을 수 있다.
- [Restate 복구 검사](apps/api/infra/tests/restate-journal-recovery.test.js)는 개발용 Restate를 강제 종료하고 재시작하므로 개발 서버의 작업 처리가 일시적으로 중단될 수 있다.

Dev Container의 저장소 루트에서 CI와 같은 검사를 실행한다.

```bash
pnpm lint && pnpm test
```

웹 E2E가 실패하면 로그를 확인할 수 있도록 컨테이너를 남긴다. 통과하면 [테스트 실행기](apps/web/tests/run.sh)가 같은 Compose 프로젝트의 API·웹 서버 컨테이너와 종료된 E2E 컨테이너를 모두 삭제한다.

경합 테스트는 `pnpm -C apps/api race user-signup-race`처럼 실행한다. 시나리오 이름을 생략하면 목록이 표시된다. [복제본 테스트와 벤치마크](apps/api/tests/)는 Compose 네트워크 안에서 `http://nginx`로 요청하며 호스트 포트를 열지 않는다.

## 프로젝트 구조

- [API의 SoLA 설계와 서비스 계약](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리의 역할과 사용 계약](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
