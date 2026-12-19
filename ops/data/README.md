# 데이터 변경과 복구

## MongoDB 마이그레이션

`MONGO_URI`와 `MONGO_DATABASE`가 가리키는 DB를 먼저 확인한다. 새 버전의 트래픽을 받기 전에 마이그레이션을 한 번 실행한다. API 이미지에서는 `node scripts/data/migrate.js` 뒤에 같은 명령을 붙인다.

```bash
pnpm -C apps/api db:migrate status
pnpm -C apps/api db:migrate apply
pnpm -C apps/api db:migrate verify
```

첫 버전은 API를 시작하기 전에도 회원 컬렉션을 백업할 수 있도록 이메일 유일 인덱스를 먼저 만든다. 미등록 사진의 만료 시각과 미완료 작업의 생성 시각에 부분 인덱스를 만든다. `verify`는 미적용 버전, 실행 이력과 파일 해시 불일치, 인덱스 변경을 감지하면 실패한다.

중단된 실행이 있으면 `apply`는 멈춘다. `status`에서 `finishedAt`이 없는 기록을 찾는다. 해당 프로세스가 종료됐는지 확인하고 원인을 해소한 뒤 `pnpm -C apps/api db:migrate resume "$RUN_ID"`로 재개한다. 이때 `RUN_ID`는 그 기록의 `runId`다. 실행 중인 프로세스가 남아 있으면 두 작업이 동시에 DB를 변경할 수 있다.

배포한 파일은 그대로 두고 [마이그레이션](../../apps/api/scripts/data/migrations)에 순번이 이어지는 파일을 추가한다. `apply(db)`는 도중에 중단된 뒤 다시 실행해도 같은 결과를 내야 한다. 각 버전의 `verify(db)`는 이후에도 계속 검사할 조건만 확인한다. 이전 앱이 동작하는 동안에는 새 인덱스나 필드를 먼저 추가한다. 앱 롤백으로 DB 변경은 되돌아가지 않는다.

## 정기 백업

이 차트는 **전용 MongoDB 복제 세트 전체**와 **활성 회원이 소유한 사진**을 백업한다. 가입 전 업로드한 파일, Redis 세션, NATS, Restate 저널은 대상에서 제외된다. [mongodump --oplog](https://www.mongodb.com/docs/database-tools/mongodump/)는 덤프 중 발생한 쓰기를 포함한다. 샤딩된 클러스터나 DB별로 분리된 백업에는 사용할 수 없다. 백업 사이의 임의 시점까지 복구하려면 관리형 DB의 연속 백업도 활성화한다.

1. Kubernetes 1.33 이상에 암호화된 외부 저장소의 PVC를 준비한다. UID와 GID 1000으로 쓰기가 가능해야 한다. 보관 기간과 별도 사본 정책은 저장소에 설정한다. 차트는 과거 백업과 실패한 디렉터리를 삭제하지 않는다.
2. [values.yaml](values.yaml)을 저장소 밖에 복사한다. `apiImage`에는 배포한 API 이미지, `mongoImage`에는 운영 MongoDB와 호환되며 Database Tools가 있는 이미지, `backupPvc`에는 PVC 이름을 지정한다. 백업을 검증할 때마다 임시 MongoDB에 전체 데이터를 복원하므로 해당 크기만큼 노드 여유 공간이 필요하다. `deadlineSeconds`에 Job의 최대 실행 시간을 초 단위로 지정한다. 비워 두면 임시 DB가 시작하지 못할 때 Job이 다음 백업까지 막을 수 있다.
3. `nest-api` ConfigMap에 `MONGO_DATABASE`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`을 설정한다. `nest-backup` Secret의 `mongo.yaml`에는 `uri`에 백업 전용 접속 문자열을 넣은 MongoDB 도구 설정 파일을 저장한다. URI의 경로에 DB 이름을 넣지 않는다.
4. `s3Credentials`가 `provider`면 `serviceAccount`에 원본 버킷 읽기 권한이 있는 서비스 계정을 지정한다. `static`이면 `nest-backup`에 읽기 전용 `S3_ACCESS_KEY`와 `S3_SECRET_KEY`도 넣는다.

저장소 루트에서 허용 가능한 데이터 손실 시간을 기준으로 UTC 일정을 지정한다. `DATA_VALUES_PATH`는 준비한 설정 파일 경로다.

```bash
helm upgrade --install nest-backup ops/data -n "${NAMESPACE:?}" -f "${DATA_VALUES_PATH:?}" \
    --set mode=backup --set-string schedule="${BACKUP_SCHEDULE:?}"
```

Job은 덤프를 격리된 임시 MongoDB에 [복원](https://www.mongodb.com/docs/database-tools/mongorestore/)한 다음 사진을 복사한다. 복원한 회원과 사진의 소유권, 크기, MIME 타입, 체크섬이 맞아야 성공한다. 복사 전에 원본이 삭제된 경우도 실패로 처리한다. 마지막 성공 시각과 PVC 사용량을 감시한다. 성공한 Job의 `photos` 로그에서 `backupDir` 마지막 경로인 Pod UID를 기록한다.

## 복구 훈련

백업 당시 이미지와 해당 백업의 Pod UID를 사용한다. 아래 Job은 PVC를 읽기 전용으로 열고 임시 MongoDB에 복원한다. 운영 데이터 접근 권한 없이도 실행할 수 있다. `nest-api`의 `MONGO_DATABASE`만 필요하다.

```bash
helm install "${DRILL_NAME:?}" ops/data -n "${NAMESPACE:?}" -f "${DATA_VALUES_PATH:?}" \
    --set mode=verify --set-string snapshot="${SNAPSHOT:?}" \
    --wait --wait-for-jobs --timeout "${DRILL_TIMEOUT:?}"
kubectl logs -n "$NAMESPACE" "job/$DRILL_NAME" -c photos
```

사진까지 복원하려면 다른 릴리스 이름으로 `mode=restore-photos`를 실행한다. `nest-recovery` Secret에 대상 버킷의 `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`을 설정한다. `static`은 같은 Secret에 대상 키도 넣는다. `provider`는 대상 전용 서비스 계정으로 변경한다. 대상에는 목록 조회와 객체 쓰기·읽기 권한이 필요하다. 원본과 이름이 다른 빈 버킷만 사용한다. 도중에 실패하면 일부 파일이 남을 수 있다. 새 버킷에 다시 복원한다.

영구 복구에는 검증한 디렉터리에서 `mongorestore --config="$TARGET_CONFIG_PATH" --archive=mongo.archive.gz --gzip --oplogReplay --objcheck --stopOnError`를 실행한다. 대상은 별도로 준비한 빈 복제 세트여야 한다. 대상에서 마이그레이션을 검증하고 사진 조회와 세션 재인증을 확인한 뒤 트래픽을 전환한다. 복구에 걸린 시간과 마지막 복구 가능 시점이 목표를 만족하는지 기록한다.
