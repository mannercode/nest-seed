mock_provider "aws" {
  override_during = plan
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn = "arn:aws:s3:::example-private-assets"
      id  = "example-private-assets"
    }
  }
}

variables {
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
}

run "reserved_bucket_name" {
  command = plan
  variables {
    bucket_name = "amzn-s3-demo-photos"
  }
  expect_failures = [var.bucket_name]
}

run "existing_identity" {
  command = plan
  assert {
    condition     = length(aws_iam_role.api) == 0 && output.s3_environment.S3_BUCKET == var.bucket_name
    error_message = "기존 역할을 쓰면 API용 IAM 역할은 생성하지 않고 버킷 설정을 출력해야 합니다."
  }
  assert {
    condition = alltrue([
      for grant in jsondecode(aws_iam_policy.photos.policy).Statement :
      contains([aws_s3_bucket.photos.arn, "${aws_s3_bucket.photos.arn}/*"], grant.Resource)
      ]) && toset(flatten([
        for grant in jsondecode(aws_iam_policy.photos.policy).Statement : grant.Action
    ])) == toset(["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"])
    error_message = "API 역할에는 전용 버킷의 현재 사진 관리와 업로드 확인에 필요한 권한만 부여해야 합니다."
  }
  assert {
    condition = (
      aws_backup_selection.photos.resources == toset([aws_s3_bucket.photos.arn]) &&
      aws_backup_restore_testing_selection.photos.protected_resource_arns == aws_backup_selection.photos.resources &&
      aws_backup_selection.photos.iam_role_arn != aws_backup_restore_testing_selection.photos.iam_role_arn
    )
    error_message = "같은 버킷을 대상으로 백업과 복구 검증에 각자 지정한 역할을 써야 합니다."
  }
}

run "eks_service_account" {
  command = plan
  variables {
    eks = {
      oidc_provider_arn = "arn:aws:iam::111122223333:oidc-provider/oidc.eks.ap-northeast-2.amazonaws.com/id/ABC123"
      namespace         = "prod"
      service_account   = "nest-api"
    }
  }
  assert {
    condition = jsondecode(aws_iam_role.api[0].assume_role_policy).Statement[0].Condition.StringEquals == {
      "oidc.eks.ap-northeast-2.amazonaws.com/id/ABC123:sub" = "system:serviceaccount:prod:nest-api"
      "oidc.eks.ap-northeast-2.amazonaws.com/id/ABC123:aud" = "sts.amazonaws.com"
    }
    error_message = "신뢰 정책은 지정한 서비스 계정과 STS 대상 토큰으로 제한해야 합니다."
  }
}
