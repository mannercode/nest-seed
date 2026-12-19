# AWS 사진 저장소와 복구 검증

AWS 상용 리전에서 새 사진 버킷을 운영할 때 사용한다. Terraform은 버킷과 백업 볼트를 삭제하는 계획을 거부한다. `noncurrent_days`가 지나면 삭제하거나 교체한 사진의 이전 버전이 만료된다. 백업은 별도 보관 기간을 따른다.

## 준비와 검증

Terraform 1.14에서 검증했다. 다음 명령은 AWS 자원을 변경하지 않는다.

```bash
terraform -chdir=ops/aws init -backend=false -lockfile=readonly
terraform -chdir=ops/aws fmt -check
terraform -chdir=ops/aws validate
terraform -chdir=ops/aws test
```

운영에서는 환경별로 접근을 제한한 원격 상태 저장소를 설정한다. 해당 리전의 AWS Backup에서 S3를 활성화하고 다음 권한을 준비한다.

- `role_arn`에는 원본 버킷의 [S3 백업 권한](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSBackupServiceRolePolicyForS3Backup.html)을 부여한다. `restore_role_arn`에는 [복구 검증](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing.html)에 필요한 [복구 권한](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSBackupServiceRolePolicyForRestores.html)과 [S3 권한](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSBackupServiceRolePolicyForS3Restore.html)을 부여한다. 복구 대상은 AWS Backup이 새로 만드는 `awsbackup-restore-test-*` 버킷이다.
- 두 역할의 신뢰 정책은 `backup.amazonaws.com`을 허용해야 한다. Terraform 실행 주체에는 두 역할을 전달할 `iam:PassRole`이 필요하다. 최초 복구 검증 계획을 만들 때는 `restore-testing.backup.amazonaws.com`의 서비스 연결 역할을 생성할 `iam:CreateServiceLinkedRole`도 필요하다.

`ops/aws/terraform.tfvars`에 다음 예시의 값을 운영 환경에 맞춰 지정한 뒤 `terraform -chdir=ops/aws plan`으로 검토한다. 일정은 UTC 기준이다.

```hcl
region             = "ap-northeast-2"
bucket_name        = "example-private-assets"
noncurrent_days    = 7
monthly_budget_usd = 250
alert_email        = "operator@example.com"
backup = {
  role_arn         = "arn:aws:iam::111122223333:role/backup"
  schedule         = "cron(0 5 * * ? *)"
  retention_days   = 35
  restore_role_arn = "arn:aws:iam::111122223333:role/restore"
  restore_schedule = "cron(0 12 1 * ? *)"
}
eks = {
  oidc_provider_arn = "arn:aws:iam::111122223333:oidc-provider/oidc.eks.ap-northeast-2.amazonaws.com/id/ABC123"
  namespace         = "nest-production"
  service_account   = "nest-api"
}
```

## 앱 연결과 알림

- `terraform -chdir=ops/aws output -json s3_environment`에서 `S3_CREDENTIALS` 값은 [앱 설정](../runtime/example.yaml)의 `api`에, 나머지는 `storage`에 넣는다. 웹에는 `S3_ENDPOINT`와 `S3_BUCKET`이 전달된다.
- EKS에서는 [IAM OIDC 공급자](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)를 등록한다. 앱의 `apiServiceAccountAnnotations`에 `eks.amazonaws.com/role-arn` 값으로 `api_role_arn` 출력을 지정한다. 기존 IAM 역할을 쓴다면 `eks`를 생략하고 `api_policy_arn`의 정책을 그 역할에 연결한다. API에 별도 액세스 키를 전달하지 않는다.
- AWS Budgets는 **계정 전체**의 실제 또는 예상 월 비용이 예산을 초과하면 이메일을 보낸다. 비용 지출은 계속된다.
- SNS 구독 확인 메일에서 구독을 승인하면 백업 만료와 백업·복구 작업 및 개별 객체 실패를 통지한다. 첫 백업 후 AWS Backup에서 복구 지점과 복구 검증 결과를 확인한다.
- [자동 복구 검증](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing.html)은 최신 스냅샷을 별도 버킷에 복구한다. 복구와 임시 저장에 비용이 들며 버킷 삭제에는 며칠이 걸릴 수 있다. MongoDB 복구 시 사진 소유권과 실제 객체의 일치 여부는 별도로 확인한다.
