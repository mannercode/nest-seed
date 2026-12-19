resource "aws_iam_policy" "photos" {
  name = "${aws_s3_bucket.photos.bucket}-api"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.photos.arn}/*"
      },
      {
        # 사진이 없을 때 HeadObject가 404를 반환해야 업로드 미완료와 권한 오류를 구분할 수 있다.
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.photos.arn
      }
    ]
  })
}

locals {
  oidc_issuer = var.eks == null ? null : split(":oidc-provider/", var.eks.oidc_provider_arn)[1]
}

resource "aws_iam_role" "api" {
  count = var.eks == null ? 0 : 1
  name  = aws_iam_policy.photos.name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = var.eks.oidc_provider_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "${local.oidc_issuer}:aud" = "sts.amazonaws.com"
          "${local.oidc_issuer}:sub" = "system:serviceaccount:${var.eks.namespace}:${var.eks.service_account}"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "api" {
  count      = length(aws_iam_role.api)
  role       = aws_iam_role.api[count.index].name
  policy_arn = aws_iam_policy.photos.arn
}

output "api_policy_arn" {
  value = aws_iam_policy.photos.arn
}

output "api_role_arn" {
  value = one(aws_iam_role.api[*].arn)
}
