# Lambdas em Go (provided.al2023, arm64). A API é exposta por Function URL (sem API Gateway).

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "app" {
  statement {
    sid       = "Tabela"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.main.arn]
  }
  statement {
    sid       = "Midia"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.media.arn}/*"]
  }
  statement {
    sid       = "MidiaLista"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.media.arn]
  }
  statement {
    sid       = "Parametros"
    actions   = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:PutParameter"]
    resources = ["arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${trimsuffix(local.prefix, "/")}*"]
  }
}

resource "aws_iam_role" "app" {
  name               = "${local.name}-app"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy" "app" {
  name   = "app"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.app.json
}

resource "aws_iam_role_policy_attachment" "logs" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

locals {
  common_env = {
    KATANA_ENV             = var.env
    KATANA_TABLE           = aws_dynamodb_table.main.name
    KATANA_MEDIA_BUCKET    = aws_s3_bucket.media.bucket
    KATANA_PARAM_PREFIX    = local.prefix
    KATANA_WORKER_FUNCTION = "${local.name}-worker"
    # Preenchidos pelos módulos de auth (Cognito) e scheduler:
    # KATANA_USER_POOL_ID, KATANA_APP_CLIENT_IDS, KATANA_SCHEDULER_GROUP, KATANA_SCHEDULER_ROLE_ARN
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.name}-api"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/aws/lambda/${local.name}-worker"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-api"
  role             = aws_iam_role.app.arn
  runtime          = "provided.al2023"
  architectures    = ["arm64"]
  handler          = "bootstrap"
  filename         = var.api_zip
  source_code_hash = filebase64sha256(var.api_zip)
  memory_size      = 256
  timeout          = 15
  environment {
    variables = merge(local.common_env, local.auth_env, local.scheduler_env)
  }
  depends_on = [aws_cloudwatch_log_group.api]
}

resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "NONE" # o Go valida o JWT do Cognito
}

resource "aws_lambda_function" "worker" {
  function_name    = "${local.name}-worker"
  role             = aws_iam_role.app.arn
  runtime          = "provided.al2023"
  architectures    = ["arm64"]
  handler          = "bootstrap"
  filename         = var.worker_zip
  source_code_hash = filebase64sha256(var.worker_zip)
  memory_size      = 256
  timeout          = 900
  environment {
    variables = merge(local.common_env, local.auth_env, local.scheduler_env)
  }
  depends_on = [aws_cloudwatch_log_group.worker]
}

# A API invoca o worker (publicar agora).
resource "aws_iam_role_policy" "invoke_worker" {
  name = "invoke-worker"
  role = aws_iam_role.app.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.worker.arn }]
  })
}
