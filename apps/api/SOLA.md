# API의 SoLA 설계

이 API는 SoLA(Service-oriented Layered Architecture)를 따른다. 도메인별로 데이터와 규칙을 묶고, 계층에 따라 모듈 간 의존 방향을 정한다.

## 어느 계층에 둘까

| 계층과 공개 별칭                   | 맡길 일                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------- |
| Gateway (`#gateway`)               | HTTP 요청을 검증하고 인증 정책을 적용한다. 서비스를 호출해 응답을 반환한다. |
| View (`#view`)                     | 화면이나 클라이언트에 맞게 조회 결과를 조합한다.                            |
| Application (`#application`)       | 여러 서비스의 실행 순서와 업무의 성공 조건을 정한다.                        |
| Core (`#core`)                     | 화면이나 호출 경로에 관계없이 도메인 규칙을 적용한다.                       |
| Infrastructure (`#infrastructure`) | 외부 시스템과 연동하고 관련 상태를 관리한다.                                |

계층 간 의존은 표의 위에서 아래로만 허용한다. 중간 계층은 건너뛸 수 있다. 같은 계층의 도메인끼리는 직접 참조하지 않고 상위 계층에서 조합한다.

## 요청별 서비스 호출

```mermaid
flowchart LR
    subgraph Gateway
        me["GET /users/me"]
        home["GET /views/web/home"]
        signup["POST /users"]
    end
    me --> users["UsersService (Core)"]
    home --> view["WebHomeViewService (View)"]
    view --> users
    view -->|사진이 있을 때| assets["AssetsService (Infrastructure)"]
    signup --> registration["UserRegistrationService (Application)"]
    registration --> users
    registration -->|사진을 첨부할 때| assets
```

[웹 홈](src/services/view/web/home/home-view.service.ts)에 필요한 사진 URL은 View에서 추가한다. 이렇게 하면 홈 화면이 바뀌어도 `UsersService`의 다른 호출자에게는 영향이 없다.

### 여러 서비스가 하나의 트랜잭션에 참여할 때

여러 모듈의 변경을 한 번에 저장하거나 취소해야 할 때는 Application에서 트랜잭션을 시작한다. 각 서비스에 같은 `TransactionContext`를 전달한다. 서비스는 이 값을 자기 저장소에 넘긴다.

예를 들어 [`UserRegistrationService`](src/services/application/user-registration/user-registration.service.ts)는 계정 생성과 사진 소유자 등록을 묶는다. 소유자 등록에 실패하면 계정 생성도 롤백된다.

S3 쓰기와 메시지 발행은 [트랜잭션 콜백](../../libs/README.md#저장소와-트랜잭션) 밖에서 처리한다. 콜백은 여러 번 실행될 수 있다. MongoDB 트랜잭션을 롤백해도 파일과 메시지는 남으므로 복구 방법을 따로 정한다.

## 도메인 모듈을 연결하는 방법

한 도메인의 서비스, Repository, 모델, DTO를 한 모듈에 둔다. 각 모듈은 자신의 컬렉션만 직접 읽고 쓴다. 다른 모듈의 데이터가 필요하면 그 모듈의 공개 서비스를 호출한다.

- **데이터 소유권** — 저장소는 해당 데이터를 소유한 도메인에 둔다. 예를 들어 Core의 `UsersRepository`는 사용자 쿼리와 이메일 고유 인덱스를 관리하고 중복 키 오류를 처리한다.
- **외부 연동** — Infrastructure가 파일의 소유권과 업로드 상태를 관리하고, [`@mannercode/nest-common`](../../libs/README.md)이 S3 요청 서명과 SDK 호출을 맡는다.

### 공개 진입점과 의존성 주입

Application, Core, Infrastructure의 모듈은 `src/services/<계층>/<도메인>`에 둔다. View는 클라이언트별로 나눠 `src/services/view/web/home`처럼 구성한다.

가입 모듈에서 사용자 서비스를 쓰려면 TypeScript와 Nest 양쪽에서 서비스를 공개해야 한다.

1. **TypeScript 공개 진입점** — 사용자 모듈과 Core 계층의 `index.ts`에서 `UsersModule`과 `UsersService`를 내보낸다. 가입 모듈은 `#core`에서 가져온다.
2. **Nest 의존성 주입** — [`UsersModule`](src/services/core/users/users.module.ts)의 `providers`와 `exports`에 `UsersService`를 등록한다. [`UserRegistrationModule`](src/services/application/user-registration/user-registration.module.ts)의 `imports`에 `UsersModule`을 넣는다. `UsersRepository`는 사용자 모듈 내부에 둔다.

모듈 안에서는 상대 경로를 쓴다. 자기 계층의 공개 별칭을 쓰면 순환 참조가 생길 수 있다.

저장소 루트에서 `pnpm lint:code`로 [계층 간 의존 방향과 공개 진입점 사용 규칙](../../oxlint.config.mts)을 검사할 수 있다.

### 컨트롤러를 어디에 등록할까

Gateway 컨트롤러는 [`AppModule`](src/app.module.ts)에 등록한다. 예를 들어 `UsersHttpController`는 사용자 조회와 가입 서비스를 모두 주입받는다. 이 컨트롤러를 `UsersModule`에 등록하면 `UsersModule → UserRegistrationModule → UsersModule` 순환 의존이 생긴다.
