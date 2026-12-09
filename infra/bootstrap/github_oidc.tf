# GitHub Actions → AWS por OIDC (sem chaves de acesso guardadas no GitHub).
#
# Dois papéis:
#   katana-gha-plan   — PRs do repositório: só leitura dos recursos do projeto + leitura/lock do estado.
#   katana-gha-deploy — só jobs no environment "prod" do GitHub (aprovação/branch configuradas lá):
#                       cria/altera/apaga os recursos do projeto (prefixo katana-*).
#
# O papel de deploy é AMPLO de propósito: o Terraform do infra/main cria papéis IAM, Lambdas, tabela,
# buckets, parâmetros, user pool, schedules e orçamento, e cada recurso novo dos módulos (Cognito,
# Scheduler...) precisaria de ajuste fino de permissões. Limites aplicados: nomes katana-* sempre que a AWS
# permite filtrar por recurso, iam:PassRole só para Lambda/Scheduler, e o bucket do estado não pode ser
# apagado/reconfigurado. Ainda assim, quem controla o deploy pode criar um papel katana-* com permissões
# largas (escalada via iam:PutRolePolicy) — por isso o trust aceita só o environment prod, que deve exigir
# aprovação e aceitar só a branch master (ver docs/backend-deploy.md). Próximo passo possível: permissions
# boundary obrigatório nos papéis katana-* criados pelo infra/main.

variable "github_repo" {
  description = "Repositório (dono/nome) autorizado a assumir os papéis"
  type        = string
  default     = "bartolek153/katana-editor"
}

variable "deploy_environment" {
  description = "Environment do GitHub que pode assumir o papel de deploy"
  type        = string
  default     = "prod"
}

locals {
  account  = data.aws_caller_identity.me.account_id
  oidc_url = "token.actions.githubusercontent.com"

  # Recursos do projeto (infra/main usa local.name = "katana-<env>").
  arn_functions  = "arn:aws:lambda:*:${local.account}:function:katana-*"
  arn_roles      = "arn:aws:iam::${local.account}:role/katana-*"
  arn_policies   = "arn:aws:iam::${local.account}:policy/katana-*"
  arn_tables     = "arn:aws:dynamodb:*:${local.account}:table/katana-*"
  arn_buckets    = "arn:aws:s3:::katana-*"
  arn_params     = "arn:aws:ssm:*:${local.account}:parameter/katana/*"
  arn_log_groups = "arn:aws:logs:*:${local.account}:log-group:/aws/lambda/katana-*"
  arn_budgets    = "arn:aws:budgets::${local.account}:budget/katana-*"
  arn_sched_grp  = "arn:aws:scheduler:*:${local.account}:schedule-group/katana-*"
  arn_schedules  = "arn:aws:scheduler:*:${local.account}:schedule/katana-*/*"
}

# Desde o provider 5.81 o thumbprint é opcional (a AWS confia na CA do GitHub sozinha).
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.oidc_url}"
  client_id_list = ["sts.amazonaws.com"]
}

# ---------- confiança ----------

data "aws_iam_policy_document" "trust_plan" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }
    # PRs abertos de branches do próprio repo (PRs de forks não recebem token OIDC).
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:sub"
      values   = ["repo:${var.github_repo}:pull_request"]
    }
  }
}

data "aws_iam_policy_document" "trust_deploy" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Job com `environment: prod`: o sub vira "repo:<repo>:environment:prod" (sem a ref). A restrição à
    # master fica na regra de branches do environment no GitHub.
    condition {
      test     = "StringEquals"
      variable = "${local.oidc_url}:sub"
      values   = ["repo:${var.github_repo}:environment:${var.deploy_environment}"]
    }
  }
}

# ---------- estado do Terraform (os dois papéis) ----------

data "aws_iam_policy_document" "state" {
  statement {
    sid       = "EstadoLista"
    actions   = ["s3:ListBucket", "s3:GetBucketVersioning", "s3:GetBucketLocation"]
    resources = [aws_s3_bucket.state.arn]
  }
  statement {
    sid       = "EstadoLe"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.state.arn}/katana/*"]
  }
  # Lock nativo do backend S3 (use_lockfile): cria e apaga <key>.tflock.
  statement {
    sid       = "EstadoLock"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/katana/*.tflock"]
  }
}

# ---------- plan: só leitura ----------

data "aws_iam_policy_document" "plan" {
  source_policy_documents = [data.aws_iam_policy_document.state.json]

  statement {
    sid       = "Lambda"
    actions   = ["lambda:Get*", "lambda:List*"]
    resources = [local.arn_functions]
  }
  statement {
    sid       = "Iam"
    actions   = ["iam:Get*", "iam:List*"]
    resources = [local.arn_roles, local.arn_policies]
  }
  statement {
    sid       = "IamPoliticasAws"
    actions   = ["iam:GetPolicy", "iam:GetPolicyVersion"]
    resources = ["arn:aws:iam::aws:policy/*"]
  }
  statement {
    sid       = "Dynamo"
    actions   = ["dynamodb:Describe*", "dynamodb:ListTagsOfResource", "dynamodb:GetResourcePolicy"]
    resources = [local.arn_tables]
  }
  # Configuração dos buckets (sem s3:GetObject: o conteúdo de mídia não é lido).
  statement {
    sid       = "Buckets"
    actions   = ["s3:GetBucket*", "s3:GetLifecycleConfiguration", "s3:GetEncryptionConfiguration", "s3:GetAccelerateConfiguration", "s3:GetReplicationConfiguration", "s3:GetIntelligentTieringConfiguration", "s3:ListBucket"]
    resources = [local.arn_buckets]
  }
  # Inclui SecureString: o Terraform relê o valor (refresh) dos parâmetros secretos.
  statement {
    sid       = "Parametros"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:ListTagsForResource"]
    resources = [local.arn_params]
  }
  statement {
    sid       = "Logs"
    actions   = ["logs:ListTagsForResource", "logs:ListTagsLogGroup"]
    resources = [local.arn_log_groups, "${local.arn_log_groups}:*"]
  }
  statement {
    sid       = "Orcamento"
    actions   = ["budgets:ViewBudget", "budgets:ListTagsForResource"]
    resources = [local.arn_budgets]
  }
  statement {
    sid       = "Agendador"
    actions   = ["scheduler:Get*", "scheduler:List*"]
    resources = [local.arn_sched_grp, local.arn_schedules]
  }
  # APIs de listagem/descrição que a AWS só aceita com Resource "*" e o Cognito (IDs de pool aleatórios).
  statement {
    sid = "LeituraGlobal"
    actions = [
      "ssm:DescribeParameters",
      "logs:DescribeLogGroups",
      "scheduler:ListScheduleGroups",
      "scheduler:ListSchedules",
      "cognito-idp:Describe*",
      "cognito-idp:GetUserPoolMfaConfig",
      "cognito-idp:GetUICustomization",
      "cognito-idp:GetLogDeliveryConfiguration",
      "cognito-idp:ListUserPoolClients",
      "cognito-idp:ListTagsForResource",
      "cognito-idp:ListUserPools",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role" "gha_plan" {
  name                 = "katana-gha-plan"
  description          = "GitHub Actions (PR): terraform plan só leitura"
  assume_role_policy   = data.aws_iam_policy_document.trust_plan.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "gha_plan" {
  name   = "plan-leitura"
  role   = aws_iam_role.gha_plan.id
  policy = data.aws_iam_policy_document.plan.json
}

# ---------- deploy: gerencia os recursos katana-* ----------

data "aws_iam_policy_document" "deploy" {
  source_policy_documents = [data.aws_iam_policy_document.state.json]

  statement {
    sid       = "Lambda"
    actions   = ["lambda:*"]
    resources = [local.arn_functions]
  }
  statement {
    sid = "IamPapeis"
    actions = [
      "iam:Get*", "iam:List*",
      "iam:CreateRole", "iam:DeleteRole", "iam:UpdateRole", "iam:UpdateRoleDescription", "iam:UpdateAssumeRolePolicy",
      "iam:TagRole", "iam:UntagRole",
      "iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:AttachRolePolicy", "iam:DetachRolePolicy",
    ]
    resources = [local.arn_roles]
  }
  statement {
    sid = "IamPoliticas"
    actions = [
      "iam:Get*", "iam:List*", "iam:CreatePolicy", "iam:DeletePolicy", "iam:CreatePolicyVersion",
      "iam:DeletePolicyVersion", "iam:TagPolicy", "iam:UntagPolicy",
    ]
    resources = [local.arn_policies]
  }
  statement {
    sid       = "IamPoliticasAws"
    actions   = ["iam:GetPolicy", "iam:GetPolicyVersion"]
    resources = ["arn:aws:iam::aws:policy/*"]
  }
  # Os papéis do próprio CI (katana-gha-*) também casam com katana-*: o deploy não pode mexer neles
  # (senão daria a si mesmo mais permissões).
  statement {
    sid       = "ProtegePapeisCI"
    effect    = "Deny"
    actions   = ["iam:Create*", "iam:Delete*", "iam:Update*", "iam:Put*", "iam:Attach*", "iam:Detach*", "iam:Tag*", "iam:Untag*", "iam:PassRole"]
    resources = ["arn:aws:iam::${local.account}:role/katana-gha-*"]
  }
  # Os papéis katana-* só podem ser entregues à Lambda e ao EventBridge Scheduler.
  statement {
    sid       = "PassRole"
    actions   = ["iam:PassRole"]
    resources = [local.arn_roles]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "scheduler.amazonaws.com"]
    }
  }
  statement {
    sid       = "Dynamo"
    actions   = ["dynamodb:*"]
    resources = [local.arn_tables]
  }
  statement {
    sid       = "Buckets"
    actions   = ["s3:*"]
    resources = [local.arn_buckets, "${local.arn_buckets}/*"]
  }
  # O bucket do estado é do bootstrap: o deploy não apaga nem reconfigura.
  statement {
    sid    = "ProtegeEstado"
    effect = "Deny"
    actions = [
      "s3:DeleteBucket", "s3:DeleteBucketPolicy", "s3:PutBucketPolicy", "s3:PutBucketVersioning",
      "s3:PutLifecycleConfiguration", "s3:PutBucketPublicAccessBlock", "s3:PutBucketAcl", "s3:DeleteObjectVersion",
    ]
    resources = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
  }
  statement {
    sid       = "Parametros"
    actions   = ["ssm:*"]
    resources = [local.arn_params]
  }
  statement {
    sid       = "Logs"
    actions   = ["logs:*"]
    resources = [local.arn_log_groups, "${local.arn_log_groups}:*"]
  }
  statement {
    sid       = "Orcamento"
    actions   = ["budgets:ViewBudget", "budgets:ModifyBudget", "budgets:ListTagsForResource", "budgets:TagResource", "budgets:UntagResource"]
    resources = [local.arn_budgets]
  }
  statement {
    sid       = "Agendador"
    actions   = ["scheduler:*"]
    resources = [local.arn_sched_grp, local.arn_schedules]
  }
  # Cognito: o ARN do user pool tem ID aleatório (não dá para filtrar por nome) e CreateUserPool exige "*".
  # Listagens globais idem.
  statement {
    sid = "Global"
    actions = [
      "cognito-idp:*",
      "ssm:DescribeParameters",
      "logs:DescribeLogGroups",
      "scheduler:ListScheduleGroups",
      "scheduler:ListSchedules",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role" "gha_deploy" {
  name                 = "katana-gha-deploy"
  description          = "GitHub Actions (environment prod): terraform apply do infra/main"
  assume_role_policy   = data.aws_iam_policy_document.trust_deploy.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "gha_deploy" {
  name   = "deploy-katana"
  role   = aws_iam_role.gha_deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

output "github_oidc_provider_arn" {
  value = aws_iam_openid_connect_provider.github.arn
}

output "gha_plan_role_arn" {
  description = "Variável do repo AWS_PLAN_ROLE_ARN"
  value       = aws_iam_role.gha_plan.arn
}

output "gha_deploy_role_arn" {
  description = "Variável do repo AWS_DEPLOY_ROLE_ARN"
  value       = aws_iam_role.gha_deploy.arn
}
