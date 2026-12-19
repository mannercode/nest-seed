resource "aws_backup_vault" "photos" {
  name = aws_s3_bucket.photos.bucket

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_backup_plan" "photos" {
  name = aws_backup_vault.photos.name
  rule {
    rule_name         = "photos"
    target_vault_name = aws_backup_vault.photos.name
    schedule          = var.backup.schedule
    lifecycle {
      delete_after = var.backup.retention_days
    }
  }
}

resource "aws_backup_selection" "photos" {
  name         = aws_backup_plan.photos.name
  plan_id      = aws_backup_plan.photos.id
  iam_role_arn = var.backup.role_arn
  resources    = [aws_s3_bucket.photos.arn]
  depends_on   = [aws_s3_bucket_versioning.photos]
}

resource "aws_backup_restore_testing_plan" "photos" {
  name                = replace(aws_backup_vault.photos.name, "-", "_")
  schedule_expression = var.backup.restore_schedule
  recovery_point_selection {
    algorithm             = "LATEST_WITHIN_WINDOW"
    include_vaults        = [aws_backup_vault.photos.arn]
    recovery_point_types  = ["SNAPSHOT"]
    selection_window_days = min(var.backup.retention_days, 365)
  }
}

resource "aws_backup_restore_testing_selection" "photos" {
  name                      = aws_backup_restore_testing_plan.photos.name
  restore_testing_plan_name = aws_backup_restore_testing_plan.photos.name
  iam_role_arn              = var.backup.restore_role_arn
  protected_resource_type   = "S3"
  protected_resource_arns   = [aws_s3_bucket.photos.arn]
  restore_metadata_overrides = {
    restoreACLs = "false"
  }
}
