# API의 SoLA 설계

이 API에서 SoLA(Service-oriented Layered Architecture)는 **도메인별로 데이터와 규칙을 묶고, 계층으로 모듈 간 의존 방향을 정하는 방식**이다.

사용자는 사진 없이 가입할 수 있다. 사진을 먼저 올리고 가입을 마치지 않으면 기한이 지난 뒤 사진이 삭제된다. 계정과 사진은 이렇게 생성·삭제 시점이 다르므로 `Users`와 `Assets`가 각자 상태를 관리한다. 가입할 때 두 서비스를 조합하는 일은 `UserRegistration`이 맡는다.

## 어느 계층에 둘까

| 계층과 공개 별칭                   | 맡길 일                                             | 이 API의 예                                            |
| ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------ |
| Gateway (`#gateway`)               | HTTP 요청 검증, 인증 정책, 서비스 호출과 응답 처리  | 인증된 사용자의 ID로 본인 정보를 조회한다.             |
| View (`#view`)                     | 특정 클라이언트나 화면을 위한 조회 결과 조합        | 웹 홈에 사용자 정보와 사진 URL을 함께 반환한다.        |
| Application (`#application`)       | 여러 서비스가 참여하는 업무의 실행 순서와 성공 조건 | 계정 생성과 사진 소유자 등록을 한 트랜잭션으로 묶는다. |
| Core (`#core`)                     | 화면이나 호출 경로가 달라도 지켜야 하는 도메인 규칙 | 사용자를 생성하고 이메일 중복을 막는다.                |
| Infrastructure (`#infrastructure`) | 외부 시스템과 연동하는 기능과 그 상태 관리          | 파일 업로드를 확인하고 소유자와 만료 기한을 관리한다.  |

상위 계층은 중간 계층을 건너뛰고 필요한 하위 서비스를 직접 호출할 수 있다. 예를 들어 [작업 제출](src/services/gateway/job-demo.http-controller.ts)은 Gateway에서 Infrastructure의 `JobDemoService`를 바로 호출한다.

하위 계층에서 상위 계층을 호출하거나 같은 계층의 다른 도메인을 직접 참조하지 않는다. 예를 들어 두 Core 서비스가 필요하다면 조합의 목적에 따라 상위 계층을 고른다. 화면에 보여 줄 값을 합치는 일은 View에, 두 작업이 함께 성공해야 하는 절차는 Application에 둔다.

## 사용자와 사진을 다루는 세 요청

화살표는 각 요청을 처리할 때 서비스를 호출하는 방향이다.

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

### 본인 조회와 웹 홈 조회

[`GET /users/me`](src/services/gateway/users.http-controller.ts)는 `UsersService`의 결과만 필요하다. [웹 홈 조회](src/services/view/web/home/home-view.service.ts)는 같은 서비스를 호출한 뒤 `photoAssetId`가 있을 때만 `AssetsService`에서 다운로드 URL을 받는다. 사진 ID가 없으면 `photoUrl`은 `null`이다.

이렇게 분리하면 본인 정보만 조회할 때 S3 서명 URL을 발급할 필요가 없고, 홈 화면 구성이 바뀌어도 계정 조회의 반환값은 그대로다.

### 사진을 첨부한 회원가입

사진을 첨부한 가입은 계정 생성과 사진 소유자 등록이 모두 성공해야 한다. [`UserRegistrationService`](src/services/application/user-registration/user-registration.service.ts)가 이 조건을 보장한다.

1. 웹은 `POST /users/photo-upload`로 업로드 조건과 자산 ID를 받은 뒤 [사진 프록시](../web/README.md#사진-프록시)를 통해 파일을 S3에 올린다.
2. 웹이 `POST /users`에 자산 ID를 `photoAssetId`로 보내면 `UserRegistrationService`가 `AssetsService`를 통해 업로드 완료를 확인한다. 사진 ID가 없으면 `UsersService`로 계정만 생성하고 가입을 마친다.
3. 업로드가 확인되면 MongoDB 트랜잭션을 시작한다. `UsersService`로 계정을 만든 뒤 `AssetsService`로 해당 계정을 사진 소유자로 등록한다. 두 호출에 같은 `TransactionContext`를 전달한다.

업로드를 확인한 뒤에도 다른 가입 요청이 먼저 소유자를 등록하거나 만료 정리가 시작될 수 있다. [사진 저장소](src/services/infrastructure/assets/assets.repository.ts)는 최초 등록 시 소유자가 없고 등록 기한이 남아 있으며 삭제 요청이 없는 경우에만 한 번의 조건부 갱신으로 소유자를 기록한다. 등록에 실패하면 계정 생성도 롤백된다.

**MongoDB 롤백은 S3 파일을 삭제하지 않는다.** 다른 요청이 사진을 사용 중일 수 있으므로 가입 실패 시 파일을 바로 지우지 않는다. 정기 작업은 등록 기한이 지날 때까지 소유자가 없는 사진을 찾아 정리한다. [트랜잭션 콜백은 다시 실행될 수 있으므로](../../libs/README.md#저장소와-트랜잭션) S3 쓰기와 메시지 발행은 콜백 밖에 둔다.

## 도메인 모듈을 연결하는 방법

한 도메인의 서비스, Repository, 모델, DTO를 한 모듈에 둔다. 각 모듈은 자신의 컬렉션만 직접 읽고 쓴다. 다른 모듈의 데이터가 필요하면 그 모듈의 공개 서비스를 호출한다.

- **데이터 소유권** — 사용자 쿼리, 이메일 고유 인덱스, 중복 키 오류 처리는 Core의 `UsersRepository`가 맡는다. DB를 사용한다는 이유만으로 저장소를 Infrastructure로 옮기면 사용자 규칙과 저장 책임이 갈라진다.
- **외부 연동** — Application은 [가입용 사진 스키마](src/services/application/user-registration/dtos.ts)에서 웹과 공유하는 사진 형식과 크기 제한을 검사한다. Infrastructure의 `AssetsService`는 업로드 조건을 만들고 파일 상태를 관리한다. S3 요청 서명과 SDK 호출은 [`@mannercode/nest-common`](../../libs/README.md)이 맡는다.

### 공개 진입점과 의존성 주입

Application, Core, Infrastructure의 모듈은 `src/services/<계층>/<도메인>`에 둔다. View는 클라이언트별로 나눠 `src/services/view/web/home`처럼 구성한다.

가입 모듈에서 사용자 서비스를 쓰려면 TypeScript와 Nest 양쪽에서 서비스를 공개해야 한다.

1. **TypeScript 공개 진입점** — 사용자 모듈과 Core 계층의 `index.ts`에서 `UsersModule`과 `UsersService`를 내보낸다. 가입 모듈은 `#core`에서 가져온다.
2. **Nest 의존성 주입** — [`UsersModule`](src/services/core/users/users.module.ts)의 `providers`와 `exports`에 `UsersService`를 등록한다. [`UserRegistrationModule`](src/services/application/user-registration/user-registration.module.ts)의 `imports`에 `UsersModule`을 넣는다. `UsersRepository`는 사용자 모듈 내부에 둔다.

모듈 내부에서는 상대 경로를 쓴다. 예를 들어 `UsersService`는 `UserSchema`를 `./dtos/index.js`에서 가져온다. 자기 계층의 `#core`를 거치면 `UsersService`를 다시 내보내는 `index.ts`와 순환 참조가 생긴다.

저장소 루트에서 `pnpm lint:code`로 [계층 간 의존 방향과 공개 진입점 사용 규칙](../../oxlint.config.mts)을 검사할 수 있다.

### 컨트롤러를 어디에 등록할까

Gateway 컨트롤러는 [`AppModule`](src/app.module.ts)에 등록한다. `UsersHttpController`는 사용자 조회와 가입을 모두 처리한다. 이를 `UsersModule`에 등록하면 가입 서비스를 주입하기 위해 `UsersModule → UserRegistrationModule → UsersModule` 순환 의존이 생긴다.
