# nest-seed

NestJS 백엔드 프로젝트를 시작하기 위한 템플릿이다. Next.js 웹 앱에서 사진을 첨부해 가입할 수 있고, API에는 사용자별 SSE 이벤트와 비동기 작업 제출·조회 예제가 있다.

## 시작하기

Docker 호스트의 저장소를 VS Code Remote SSH로 열고 `Reopen in Container`를 실행한다. [Dev Container](.devcontainer/devcontainer.json)가 시작할 때마다 의존성을 설치하고 [개발 인프라](#개발-인프라-실행과-종료)를 새로 만든다. 이때 기존 개발 데이터는 삭제된다. 준비가 끝나면 저장소 루트에서 다음 명령으로 API와 웹을 함께 시작한다.

```bash
pnpm dev
```

다른 터미널에서 `curl -fsS "http://localhost:${API_PORT:?}/health"`를 실행해 HTTP 200과 `"status":"ok"`를 확인한다. `echo "$WEB_PORT"`로 확인한 웹 포트를 VS Code 포트 패널에서 전달해 브라우저로 연다.

`pnpm dev`로 함께 시작하면 한 서버가 종료될 때 다른 서버도 종료된다. 따로 실행하려면 터미널 두 개에서 각각 `pnpm -C apps/api dev`와 `pnpm -C apps/web dev`를 실행한다. 이때는 웹만 종료해도 API가 계속 동작한다.

### 환경 설정

[Dev Container](.devcontainer/devcontainer.json)는 같은 Docker 호스트에서 개발자별로 자원을 구분하기 위해 `COMPOSE_PROJ_NAME`을 `<호스트 계정>-<저장소 폴더>`로 설정한다. 이 값은 Compose 프로젝트와 네트워크 이름에 쓰며 Dev Container의 `--name`은 따로 지정할 수 있다. Docker의 `COMPOSE_PROJECT_NAME`은 각 Compose 파일의 `name`보다 우선하므로 Dev Container에서 설정하지 않는다. 같은 계정으로 여러 복사본을 열 때는 Compose 프로젝트 이름이 서로 겹치지 않게 폴더 이름을 정한다.

| Compose 프로젝트           | 사용 범위                             | 종료 시 동작                                                                                     |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `${COMPOSE_PROJ_NAME}`     | 개발 인프라, API, 복제본 검사, 웹 E2E | `api:down`과 각 검사는 실행한 서비스만 내린다. `infra:down`은 프로젝트 전체와 데이터를 삭제한다. |
| `${COMPOSE_PROJ_NAME}-web` | `apps:up`의 웹                        | 웹을 내리면 웹 컨테이너만 삭제한다.                                                              |

[Codex CLI](.devcontainer/devcontainer.json)는 Dev Container를 새로 만들 때 한 번 설치한다. 컨테이너를 다시 만들어도 설정과 인증 정보, 스킬을 유지하도록 Docker 호스트의 `~/.codex`에서 연결한다.

[Dev Container](.devcontainer/devcontainer.json)는 생성할 때 아래 파일을 `--env-file`로 읽는다. 개발용 인증 키를 포함한 설정은 웹 서버와 테스트 등 컨테이너 안의 모든 프로세스에 전달된다.

- [API 인프라](apps/api/infra/.env.infra)에서 주소·포트와 이미지 버전을 지정한다. 웹은 `API_PORT`로 [API 접속 주소](apps/web/.env)를 만들고 `S3_ENDPOINT`와 `S3_BUCKET`으로 [사진 프록시](apps/web/README.md#사진-프록시)의 허용 대상을 확인한다.
- [API 설정](apps/api/infra/.env.api)에서 인증과 로그 등을 설정한다.
- [웹 설정](apps/web/.env.web)에서 웹 서버와 웹 E2E가 공유하는 `WEB_PORT`를 지정한다.

`--env-file`로 읽는 파일에는 따옴표나 변수 참조 없이 `KEY=value`로 적는다. **설정 파일이 바뀌면 VS Code에서 `Dev Containers: Rebuild Container`를 실행한다.** 이때 개발 인프라를 다시 만들고 기존 개발 데이터를 삭제한다. 재생성 전에는 Dev Container에 이전 값이 남아 [API 컨테이너](apps/api/compose.yml)가 파일에서 읽은 값과 달라질 수 있다.

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [복제본 앞의 Nginx](apps/api/tests/replicas/nginx.conf)는 요청 본문을 1 MiB로 제한한다. [웹 API 프록시의 제한](apps/web/README.md)도 별도로 적용된다.

### 개발 인프라 실행과 종료

[Dev Container](.devcontainer/devcontainer.json)가 시작할 때 `infra:up`을 실행한다. 이후 개발 서버와 API 컨테이너, 각 검사는 이 인프라를 계속 사용한다. Docker 호스트에서 실행되므로 Dev Container를 닫아도 인프라가 남을 수 있다.

**아래 두 명령은 모두 현재 프로젝트의 API와 인프라 컨테이너, 볼륨을 삭제한다.** Dev Container가 연결된 네트워크는 유지한다.

| 명령                              | 결과                                                              |
| --------------------------------- | ----------------------------------------------------------------- |
| `pnpm -C apps/api run infra:up`   | 새 인프라를 시작하고 초기화와 서비스 준비가 끝날 때까지 기다린다. |
| `pnpm -C apps/api run infra:down` | 개발 인프라를 종료한다. 다시 사용하려면 `infra:up`을 실행한다.    |

`infra:up`은 초기화가 끝나면 MongoDB·Redis·S3 초기화 컨테이너와 그 익명 볼륨을 바로 삭제한다. 초기화나 초기화 컨테이너 정리에 실패하면 개발 인프라를 내리고 종료 코드 1을 반환한다.

### 빌드한 앱 실행

[API](apps/api/compose.yml)와 [웹](apps/web/compose.yml) 컨테이너는 Dev Container의 네트워크와 [개발 인프라](#개발-인프라-실행과-종료)를 공유한다. 인프라를 내렸다면 먼저 `pnpm -C apps/api run infra:up`을 실행한다.

저장소 루트에서 `pnpm run apps:up`을 실행하면 API가 준비된 뒤 웹이 시작된다. Dev Container에서 `curl -fsS "http://api:${API_PORT:?}/health"`로 확인한다. `pnpm run apps:down`은 웹부터 역순으로 종료하며 인프라는 계속 실행된다.

| 대상                      | 실행                          | 종료                            |
| ------------------------- | ----------------------------- | ------------------------------- |
| API                       | `pnpm -C apps/api run api:up` | `pnpm -C apps/api run api:down` |
| 실행 중인 API에 연결할 웹 | `pnpm -C apps/web run up`     | `pnpm -C apps/web run down`     |

> **개발 데이터 공유** — API 문서 예제, 웹 E2E, 경합 테스트와 벤치마크가 만든 계정과 파일은 개발 DB와 S3 버킷에 남을 수 있다. `infra:up`과 `infra:down`은 이 데이터를 개발 데이터와 함께 삭제한다.

`apps:up`과 컨테이너 검사는 같은 서비스 이름을 쓰므로 검사 전에 `pnpm run apps:down`으로 앱을 종료한다. `apps:up`이 실패하거나 검사를 중단한 뒤 API 컨테이너가 남았을 때도 이 명령으로 정리한다. 각 검사 실행기는 준비나 검증에 실패해도 검사에 사용한 컨테이너만 정리하고 인프라는 계속 실행한다. 검사와 정리 중 하나라도 실패하면 명령이 실패한다.

## 실행과 검증

Dev Container의 저장소 루트에서 같은 환경을 쓰는 검사는 한 번에 하나씩 실행한다. API의 `test:restate`는 개발용 Restate를 강제 종료하고 다시 시작하므로 검사 중에는 개발 서버의 작업 처리가 일시적으로 중단될 수 있다.

| 대상                                   | 명령                                           |
| -------------------------------------- | ---------------------------------------------- |
| 전체 lint와 테스트 (CI)                | `pnpm run lint && pnpm test`                   |
| API 통합 테스트·문서 예제·Restate 복구 | `pnpm run build:libs && pnpm -C apps/api test` |
| API 문서의 전체 curl 예제              | `pnpm -C apps/api run test:api-docs`           |
| 웹 브라우저 E2E                        | `pnpm -C apps/web test`                        |
| 복제본 동시 가입 검증                  | `pnpm -C apps/api run race user-signup-race`   |
| 사용자 API 벤치마크                    | `pnpm -C apps/api run benchmark`               |

`pnpm run lint:shell`은 Git이 추적하는 셸 스크립트와 Git 훅을 검사한다. [API의 lint](apps/api/package.json)는 `pnpm -C apps/api run lint:api-docs`로 [요청 예제](apps/api/api-docs/specs/)와 [공통 준비 코드](apps/api/api-docs/common.fixture)도 검사한다. [커밋할 때](.lintstagedrc.cjs)는 변경한 파일의 서식을 `shfmt`로 먼저 맞춘다.

`pnpm -C apps/api run race`로 실행 가능한 시나리오를 확인한다. [복제본 테스트와 벤치마크](apps/api/tests/replicas/)는 Compose 네트워크 안에서 `http://nginx`로 요청하며 호스트 포트를 열지 않는다.

## 프로젝트 구조

- [API의 SoLA 설계와 통합 테스트 작성법](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리의 역할과 사용 계약](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
