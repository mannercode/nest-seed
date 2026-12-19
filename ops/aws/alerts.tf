resource "aws_budgets_budget" "monthly" {
  name         = "${aws_s3_bucket.photos.bucket}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = toset(["ACTUAL", "FORECASTED"])
    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = notification.value
      threshold                  = 100
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = [var.alert_email]
    }
  }
}

resource "aws_sns_topic" "backup" {
  name = "${aws_backup_vault.photos.name}-backup-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.backup.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_sns_topic_policy" "backup" {
  arn = aws_sns_topic.backup.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "backup.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.backup.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_backup_vault.photos.arn } }
    }]
  })
}

resource "aws_backup_vault_notifications" "photos" {
  backup_vault_name = aws_backup_vault.photos.name
  sns_topic_arn     = aws_sns_topic_policy.backup.arn
  backup_vault_events = [
    "BACKUP_JOB_FAILED",
    "BACKUP_JOB_EXPIRED",
    "RESTORE_JOB_FAILED",
    "S3_BACKUP_OBJECT_FAILED",
    "S3_RESTORE_OBJECT_FAILED",
  ]
}
