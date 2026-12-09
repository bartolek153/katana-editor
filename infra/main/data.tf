locals {
  name   = "katana-${var.env}"
  prefix = "/katana/${var.env}/"
}

# Tabela única (PK/SK), on-demand, TTL em expiresAt, PITR desligado (fica no gratuito).
resource "aws_dynamodb_table" "main" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "PK"
  range_key    = "SK"

  attribute {
    name = "PK"
    type = "S"
  }
  attribute {
    name = "SK"
    type = "S"
  }
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
  deletion_protection_enabled = var.env == "prod"
}

# Bucket de mídia privado (tomadas, prints e logs dos reportes).
resource "aws_s3_bucket" "media" {
  bucket        = "${local.name}-media-${data.aws_caller_identity.me.account_id}"
  force_destroy = var.env != "prod"
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    id     = "uploads-incompletos"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
  rule {
    id     = "reportes"
    status = "Enabled"
    filter {
      prefix = "reports/"
    }
    expiration {
      days = 180
    }
  }
}

# Parâmetros (SSM Standard = grátis). Não secretos vêm de var.params; segredos são criados com valor
# provisório e só escrita (value_wo): o valor real é posto à mão e não passa pelo estado do Terraform.
resource "aws_ssm_parameter" "plain" {
  for_each = var.params
  name     = "${local.prefix}${each.key}"
  type     = "String"
  value    = each.value
}

resource "aws_ssm_parameter" "secret" {
  for_each = toset(var.secret_params)
  name     = "${local.prefix}${each.key}"
  type     = "SecureString"
  # value_wo (write-only): o valor nunca vai para o estado do Terraform. O valor real é posto à mão
  # (aws ssm put-parameter --overwrite) e não é lido de volta.
  value_wo         = "definir"
  value_wo_version = 1
}
