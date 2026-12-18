# nest-seed

NestJS로 백엔드 프로젝트를 시작할 때 쓰는 템플릿이다. Next.js 웹 앱에서는 사진을 첨부해 가입할 수 있다. API 예제에서는 사용자별로 실시간 이벤트(SSE)를 보내거나 비동기 작업을 제출하고 결과를 조회할 수 있다.

## 시작하기

> **[Dev Container](.devcontainer/devcontainer.json)를 시작할 때마다 [이 프로젝트](#환경-설정)의 개발 데이터가 모두 초기화된다.**
>
> Docker 호스트와 컨테이너는 인증 정보가 담긴 Codex(`~/.codex`)와 GitHub CLI(`~/.config/gh`) 폴더를 공유한다.

VS Code의 Remote SSH로 Docker 호스트에 접속해 저장소를 연다. `Reopen in Container`를 실행한다.

Dev Container가 준비되면 저장소 루트에서 다음 명령으로 API와 웹을 함께 시작한다.

```bash
pnpm dev
```

다른 터미널에서 실행 상태를 확인한다.

- API — `curl -ifsS "http://localhost:${API_PORT:?}/health"`로 HTTP 200과 `"status":"ok"`를 확인한다.
- 웹 — `echo "$WEB_PORT"`로 웹 포트를 확인한다. VS Code의 포트 패널에서 이 포트를 전달한 뒤 브라우저로 연다.

## 실행과 검증

Dev Container를 닫아도 개발용 DB와 S3 같은 서비스는 Docker 호스트에서 계속 실행될 수 있다. 개발 서버와 앱 컨테이너, 테스트가 이 서비스를 함께 쓴다. 서비스를 중지했다면 `pnpm -C apps/api infra:up`으로 다시 시작한다.

### 빌드한 앱 실행

1. `pnpm apps:up`으로 [API](apps/api/compose.yml)와 [웹](apps/web/compose.yml)을 실행한다. 두 앱이 모두 준비되면 명령이 끝난다.
2. Dev Container에서 `curl -ifsS "http://api:${API_PORT:?}/health"`로 API 상태를 확인한다.
3. 시작에 실패했거나 사용을 마쳤다면 `pnpm apps:down`으로 두 앱을 종료한다.

### 검사

[`pnpm apps:up`으로 앱을 실행했다면](#빌드한-앱-실행) 컨테이너 검사 전에 `pnpm apps:down`으로 종료한다. 앱과 검사가 같은 서비스 이름을 쓰기 때문이다.

같은 개발용 서비스를 쓰는 검사는 한 번에 하나씩 실행한다.

- API 문서 예제, 웹 테스트, [경합 테스트와 벤치마크](apps/api/README.md#경합-테스트와-벤치마크)를 실행한 뒤에도 개발 DB에 계정이, S3 버킷에 파일이 남을 수 있다.
- [Restate 복구 검사](apps/api/infra/tests/restate-journal-recovery.test.js) 중에는 작업 처리가 잠시 멈출 수 있다. 검사 과정에서 개발용 Restate를 강제로 종료했다가 다시 시작한다.
- [웹 테스트](apps/web/tests/run.sh)가 성공하거나 몽키 테스트 또는 [Playwright UI](apps/web/README.md#playwright-ui)를 `Ctrl+C`로 중지하면 이 프로젝트의 API와 웹 컨테이너를 삭제한다. 이미 종료된 테스트 컨테이너도 삭제한다. 실패하면 로그를 확인할 수 있도록 컨테이너를 남겨 둔다.

Dev Container의 저장소 루트에서 CI와 같은 검사를 실행한다.

```bash
pnpm lint && pnpm test
```

[웹 몽키 테스트](apps/web/README.md#몽키-테스트)는 `pnpm test`와 별도로 실행한다.

## 환경 설정

Docker 호스트가 마운트할 폴더를 찾으므로 호스트와 Dev Container에서 저장소의 절대 경로(`WORKSPACE_ROOT`)를 같게 둔다.

Dev Container가 `COMPOSE_PROJ_NAME`을 `<호스트 계정>-<저장소 폴더>`로 설정한다. 아래 두 Compose 프로젝트는 이 이름의 네트워크를 함께 쓴다.

이름이 비슷한 `COMPOSE_PROJECT_NAME`은 설정하지 않는다. 이 변수를 설정하면 아래 프로젝트 이름이 바뀐다.

- `${COMPOSE_PROJ_NAME}` — 개발 인프라, API, 여러 API 서버를 동시에 띄우는 검사, 웹 테스트
- `${COMPOSE_PROJ_NAME}-web` — 웹 서버(`apps:up`, 웹 단독 실행)

Dev Container를 만들 때 다음 파일을 `--env-file`로 읽는다. 컨테이너 안의 모든 프로세스가 개발용 인증 키를 포함한 환경 변수를 읽을 수 있다.

- [`.env.infra`](apps/api/infra/.env.infra) — 인프라 주소·포트와 이미지 버전, [사진 프록시의 S3 설정](apps/web/README.md#사진-프록시)
- [`.env.api`](apps/api/.env.api) — [웹에서도 쓰는 `API_PORT`](apps/web/.env), 인증과 로그 설정
- [`.env.web`](apps/web/.env.web) — 웹 서버와 웹 테스트가 공유하는 `WEB_PORT`

따옴표나 변수 참조 없이 `KEY=value`로 적는다. 변경 후에는 VS Code에서 `Dev Containers: Rebuild Container`를 실행한다.

## 프로젝트 구조

- [API 모듈 구성과 호출 규칙](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리 사용법과 주의사항](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
