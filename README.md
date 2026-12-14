# nest-seed

NestJS 백엔드 프로젝트를 시작하기 위한 템플릿이다. Next.js 웹 앱에서 사진을 첨부해 가입할 수 있고, API에는 사용자별 SSE 이벤트와 비동기 작업 제출·조회 예제가 있다.

## 시작하기

> **개발 데이터 삭제 주의** — Dev Container를 시작할 때마다 `pnpm -C infra run reset`이 실행된다. 이 명령은 현재 Compose 프로젝트의 컨테이너와 볼륨을 삭제한 뒤 빈 개발 인프라를 만든다. 보관할 데이터가 있으면 시작 전에 백업한다. [시작 설정](.devcontainer/devcontainer.json) · [환경 전환 스크립트](infra/compose.sh)

Docker 호스트의 저장소를 VS Code Remote SSH로 열고 `Reopen in Container`를 실행한다. 의존성 설치와 개발 인프라 준비가 끝나면 컨테이너의 저장소 루트에서 터미널 두 개를 열어 각각 실행한다.

| 앱  | 실행                       | 확인                                                                                         |
| --- | -------------------------- | -------------------------------------------------------------------------------------------- |
| API | `pnpm -C apps/api run dev` | `curl -fsS "http://localhost:${API_PORT:?}/health"`가 HTTP 200과 `"status":"ok"`를 반환한다. |
| 웹  | `pnpm -C apps/web run dev` | `echo "$WEB_PORT"`로 확인한 포트를 VS Code 포트 패널에서 전달해 브라우저로 연다.             |

외부 기기에서 사진 업로드를 확인하려면 두 서버를 켠 채 `pnpm exec tunnel`을 실행하고 출력된 HTTPS 주소를 연다.

### 환경 설정

앱이 인프라에 접속할 주소·포트는 `infra/.env.infra`에서, API 인증·로그 설정은 `infra/.env.api`에서 바꾼다. 값은 따옴표나 변수 참조 없이 적고, 수정 후 VS Code에서 `Rebuild Container`를 실행한다. [인프라 환경 변수](infra/.env.infra) · [API 환경 변수](infra/.env.api)

API의 `HTTP_REQUEST_PAYLOAD_LIMIT`를 늘려도 [복제본 앞의 Nginx](infra/nginx.conf)는 요청 본문을 1 MiB로 제한한다. [웹 API 프록시의 제한](apps/web/README.md)도 별도로 적용된다.

## 실행과 검증

Dev Container의 저장소 루트에서 실행한다. **아래 표의 테스트와 `apps:up`, `apps:down`, `race`, `benchmark`도 [시작할 때와 같이](#시작하기) 개발 데이터를 삭제한다.** 한 번에 하나씩 실행한다. 테스트가 끝나면 개발 인프라를 새로 만들며 이전 데이터는 복구되지 않는다. `pnpm run lint`만 실행할 때는 인프라를 유지한다.

| 대상                        | 명령                                           |
| --------------------------- | ---------------------------------------------- |
| 전체 lint와 테스트 (CI)     | `pnpm run lint && pnpm test`                   |
| API 통합 테스트와 문서 예제 | `pnpm run build:libs && pnpm -C apps/api test` |
| API 문서의 전체 curl 예제   | `pnpm -C apps/api run test:api-docs`           |
| 웹 브라우저 E2E             | `pnpm -C apps/web test`                        |

`pnpm -C infra run apps:up`은 API와 웹을 컨테이너로 띄운다. API만 띄우려면 `pnpm -C infra run apps:up api`를, 개발 인프라로 돌아가려면 `pnpm -C infra run apps:down`을 실행한다. [복제본 검증과 벤치마크](infra/package.json)는 Compose 네트워크 안에서 `http://nginx`로 요청하며 호스트 포트를 열지 않는다.

## 프로젝트 구조

- [API의 SoLA 설계와 통합 테스트 작성법](apps/api/README.md)
- [웹의 인증 쿠키와 사진 프록시](apps/web/README.md)
- [공유 라이브러리의 역할과 사용 계약](libs/README.md)
- [저장소 작업 주의사항과 테스트 작성 규칙](AGENTS.md)
