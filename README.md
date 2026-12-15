# nest-seed

NestJS 백엔드 프로젝트를 시작하기 위한 템플릿이다. Next.js 웹 앱에서 사진을 첨부해 가입할 수 있고, API에는 사용자별 SSE 이벤트와 비동기 작업 제출·조회 예제가 있다.

## 시작하기

Docker 호스트의 저장소를 VS Code Remote SSH로 열고 `Reopen in Container`를 실행한다. [Dev Container](.devcontainer/devcontainer.json)가 의존성을 설치하면 저장소 루트에서 다음 명령으로 API와 웹을 함께 시작한다.

```bash
pnpm dev
```

기본 설정에서는 다른 터미널에서 `curl -fsS http://localhost:3000/health`를 실행해 HTTP 200과 `"status":"ok"`를 확인한다. VS Code 포트 패널에서 웹 포트 `3200`을 전달해 브라우저로 연다. 포트를 변경했다면 [환경 설정](#환경-설정)의 `API_PORT`와 `WEB_PORT`를 사용한다.

따로 실행하려면 터미널 두 개에서 각각 `pnpm -C apps/api dev`와 `pnpm -C apps/web dev`를 실행한다. API 개발 명령이 필요한 인프라를 준비한다. Ctrl+C로 종료하면 이번에 시작한 서비스만 중지하고 개발 데이터는 유지한다. 웹만 종료해도 별도로 실행한 API는 계속 동작한다.

외부 기기에서 사진 업로드를 확인하려면 두 서버를 켠 채 `pnpm exec tunnel`을 실행하고 출력된 HTTPS 주소를 연다.

### 환경 설정

같은 Docker 호스트에서 개발자별로 컨테이너·네트워크·볼륨을 구분하기 위해 [Dev Container](.devcontainer/devcontainer.json)는 Compose 프로젝트 이름을 `<호스트 계정>-<저장소 폴더>`로 지정한다. [API와 웹 테스트](apps/api/infra/compose.sh)는 이 이름에 `-test`를 붙인 프로젝트 하나를 사용한다. 같은 계정으로 여러 복사본을 열 때는 개발용과 테스트용 이름이 서로 겹치지 않게 폴더 이름을 정한다.

[Codex CLI](.devcontainer/devcontainer.json)는 Dev Container를 새로 만들 때 한 번 설치한다. 컨테이너를 다시 만들어도 설정과 인증 정보, 스킬을 유지하도록 Docker 호스트의 `~/.codex`에서 연결한다.

개발·테스트 명령이 시작될 때 필요한 환경 변수를 읽는다. Dev Container의 터미널에는 앱 설정을 미리 주입하지 않는다. 아래 파일에는 따옴표나 변수 참조 없이 `KEY=value`로 적고, 수정 후 해당 명령을 다시 실행한다.

- [API 인프라](apps/api/infra/.env.infra)에서 주소·포트와 이미지 버전을 지정한다. 웹은 `API_PORT`로 [API 접속 주소](apps/web/.env)를 만들고 `S3_ENDPOINT`와 `S3_BUCKET`으로 [사진 프록시](apps/web/README.md#사진-프록시)의 허용 대상을 확인한다.
- [API 설정](apps/api/infra/.env.api)에서 인증과 로그 등을 설정한다.
- [웹 설정](apps/web/.env.web)의 `WEB_PORT`는 웹 서버와 터널, 웹 E2E가 사용한다.

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [복제본 앞의 Nginx](apps/api/tests/replicas/nginx.conf)는 요청 본문을 1 MiB로 제한한다. [웹 API 프록시의 제한](apps/web/README.md)도 별도로 적용된다.

빌드한 앱을 컨테이너에서 실행하려면 개발 서버를 종료한 뒤 `pnpm run apps:up`을 실행한다. API만 띄우려면 `pnpm run apps:up api`를, 중지하려면 `pnpm run apps:down`을 실행한다.

기존 개발 컨테이너와 인프라 설정이 다르면 `dev`와 `apps:up`은 해당 서비스 이름을 출력하고 중단한다. 예를 들어 Redis 포트를 바꾸려면 컨테이너를 다시 만들어야 하고, 이때 기존 세션이 삭제된다. 데이터를 유지하려면 이전 설정으로 복원한다.

> **개발 데이터 삭제 주의** — 새 설정으로 초기화하려면 필요한 데이터를 백업하고 `pnpm -C apps/api run infra:reset`을 실행한다. 이 명령은 현재 개발 프로젝트의 컨테이너와 볼륨을 삭제한 뒤 새 인프라를 초기화하고 중지한다. [API 인프라 실행기](apps/api/infra/compose.sh)

## 실행과 검증

Dev Container의 저장소 루트에서 한 번에 하나씩 실행한다. API와 웹 테스트는 개발 환경과 분리된 프로젝트와 네트워크를 사용한다. 테스트가 끝나면 실행기가 해당 프로젝트의 컨테이너와 볼륨을 삭제한다.

| 대상                                   | 명령                                           |
| -------------------------------------- | ---------------------------------------------- |
| 전체 lint와 테스트 (CI)                | `pnpm run lint && pnpm test`                   |
| API 통합 테스트·문서 예제·Restate 복구 | `pnpm run build:libs && pnpm -C apps/api test` |
| API 문서의 전체 curl 예제              | `pnpm -C apps/api run test:api-docs`           |
| 웹 브라우저 E2E                        | `pnpm -C apps/web test`                        |
| 복제본 동시 가입 검증                  | `pnpm -C apps/api run race user-signup-race`   |
| 사용자 API 벤치마크                    | `pnpm -C apps/api run benchmark`               |

`pnpm -C apps/api run race`로 실행 가능한 시나리오를 확인한다. [복제본 테스트와 벤치마크](apps/api/tests/replicas/)는 Compose 네트워크 안에서 `http://nginx`로 요청하며 호스트 포트를 열지 않는다.

## 프로젝트 구조

- [API의 SoLA 설계와 통합 테스트 작성법](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리의 역할과 사용 계약](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
