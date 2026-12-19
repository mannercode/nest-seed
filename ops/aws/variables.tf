variable "region" {
  type     = string
  nullable = false
}

variable "bucket_name" {
  type     = string
  nullable = false
  validation {
    # 버킷 이름을 백업 볼트 이름과 가상 호스트 이름으로도 사용한다.
    condition = (
      can(regex("^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$", var.bucket_name)) &&
      !can(regex("^(xn--|sthree-|amzn-s3-demo-|awsbackup-restore-test)|(-s3alias|--ol-s3|--x-s3|--table-s3|-an)$", var.bucket_name))
    )
    error_message = "버킷 이름은 소문자, 숫자, 하이픈으로 구성된 3~50자여야 합니다. S3와 AWS Backup의 예약 접두사·접미사는 쓸 수 없습니다."
  }
}

variable "noncurrent_days" {
  type     = number
  nullable = false
  validation {
    condition     = var.noncurrent_days >= 1 && floor(var.noncurrent_days) == var.noncurrent_days
    error_message = "이전 버전 보관 일수는 양의 정수여야 합니다."
  }
}

variable "eks" {
  type = object({
    oidc_provider_arn = string
    namespace         = string
    service_account   = string
  })
  default = null
  validation {
    condition = var.eks == null ? true : (
      can(regex("^arn:aws:iam::[0-9]{12}:oidc-provider/oidc\\.eks\\.[a-z0-9-]+\\.amazonaws\\.com/id/[a-zA-Z0-9]+$", var.eks.oidc_provider_arn)) &&
      can(regex("^[a-z0-9-]+$", var.eks.namespace)) &&
      can(regex("^[a-z0-9.-]+$", var.eks.service_account))
    )
    error_message = "EKS IAM OIDC 공급자 ARN과 단일 네임스페이스 및 서비스 계정 이름을 지정하세요."
  }
}

variable "backup" {
  type = object({
    role_arn         = string
    schedule         = string
    retention_days   = number
    restore_role_arn = string
    restore_schedule = string
  })
  nullable = false
  validation {
    condition     = var.backup.retention_days >= 1 && floor(var.backup.retention_days) == var.backup.retention_days
    error_message = "백업 보관 일수는 양의 정수여야 합니다."
  }
}

variable "monthly_budget_usd" {
  type     = number
  nullable = false
  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "월 예산은 0보다 커야 합니다."
  }
}

variable "alert_email" {
  type     = string
  nullable = false
}
