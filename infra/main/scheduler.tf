# EventBridge Scheduler: grupo dos schedules de posts, papel que o Scheduler assume para invocar o worker,
# schedules fixos (renovar o token do Instagram, publicar posts atrasados) e permissão das Lambdas para
# criar/apagar os schedules únicos "post-<id>".
#
# O ARN do worker é montado pelo nome (e não lido de aws_lambda_function.worker) para não criar ciclo:
# env do worker → papel do scheduler → ARN do worker.
locals {
  worker_arn = "arn:aws:lambda:${var.region}:${data.aws_caller_identity.me.account_id}:function:${local.name}-worker"

  scheduler_env = {
    KATANA_SCHEDULER_GROUP    = aws_scheduler_schedule_group.main.name
    KATANA_SCHEDULER_ROLE_ARN = aws_iam_role.scheduler.arn
    KATANA_WORKER_ARN         = local.worker_arn
  }
}

resource "aws_scheduler_schedule_group" "main" {
  name = local.name
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.me.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

resource "aws_iam_role_policy" "scheduler" {
  name = "invoke-worker"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = [local.worker_arn, "${local.worker_arn}:*"]
    }]
  })
}

# Renova o token de longa duração do Instagram (vale 60 dias).
resource "aws_scheduler_schedule" "refresh_ig_token" {
  name                = "refresh-ig-token"
  group_name          = aws_scheduler_schedule_group.main.name
  schedule_expression = "rate(7 days)"
  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 60
  }
  target {
    arn      = aws_lambda_function.worker.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ type = "refresh-ig-token" })
    retry_policy {
      maximum_retry_attempts       = 3
      maximum_event_age_in_seconds = 3600
    }
  }
}

# Rede de segurança: publica posts agendados que passaram do horário e posts presos na fila.
resource "aws_scheduler_schedule" "run_due" {
  name                = "run-due"
  group_name          = aws_scheduler_schedule_group.main.name
  schedule_expression = "rate(1 day)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.worker.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ type = "run-due" })
    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }
  }
}

# As Lambdas (API cria/apaga o schedule do post) precisam gerenciar schedules do grupo e passar o papel.
resource "aws_iam_role_policy" "app_scheduler" {
  name = "scheduler"
  role = aws_iam_role.app.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "Schedules"
        Effect   = "Allow"
        Action   = ["scheduler:CreateSchedule", "scheduler:DeleteSchedule", "scheduler:GetSchedule"]
        Resource = "arn:aws:scheduler:${var.region}:${data.aws_caller_identity.me.account_id}:schedule/${aws_scheduler_schedule_group.main.name}/*"
      },
      {
        Sid       = "PassarPapel"
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = aws_iam_role.scheduler.arn
        Condition = { StringEquals = { "iam:PassedToService" = "scheduler.amazonaws.com" } }
      },
    ]
  })
}
