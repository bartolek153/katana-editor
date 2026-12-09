# Cognito: user pool Essentials, login sem senha (código por e-mail + passkey) pelo login gerenciado (v2),
# app clients públicos com PKCE (app Android e CLI), refresh token de 10 anos. Um usuário só, criado pelo admin.

locals {
  # Domínio-prefixo do login gerenciado (grátis): katana-<env>-<conta>.auth.<região>.amazoncognito.com
  cognito_prefix = "${local.name}-${data.aws_caller_identity.me.account_id}"
  cognito_domain = "${local.cognito_prefix}.auth.${var.region}.amazoncognito.com"

  cognito_clients = {
    app = { callback = "katana://auth" }                   # expo-auth-session
    cli = { callback = "http://localhost:53682/callback" } # katana-cli login
  }
}

resource "aws_cognito_user_pool" "main" {
  name           = local.name
  user_pool_tier = "ESSENTIALS" # necessário para USER_AUTH (passkey/código por e-mail) e login gerenciado v2

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  username_configuration {
    case_sensitive = false
  }

  admin_create_user_config {
    allow_admin_create_user_only = true # sem cadastro público
  }

  # Login escolhido pelo usuário (USER_AUTH): código por e-mail ou passkey. PASSWORD fica na lista porque o
  # Cognito não aceita a política sem ele; ninguém recebe senha (o usuário é criado sem convite).
  sign_in_policy {
    allowed_first_auth_factors = ["PASSWORD", "EMAIL_OTP", "WEB_AUTHN"]
  }

  # Passkey ligada ao domínio do login gerenciado. A confirmar no deploy se o domínio-prefixo
  # amazoncognito.com funciona como relying party (senão, domínio próprio).
  web_authn_configuration {
    relying_party_id  = local.cognito_domain
    user_verification = "required"
  }

  email_configuration {
    email_sending_account = "COGNITO_DEFAULT" # cota baixa, suficiente para um usuário
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  deletion_protection = var.env == "prod" ? "ACTIVE" : "INACTIVE"
}

resource "aws_cognito_user_pool_domain" "main" {
  domain                = local.cognito_prefix
  user_pool_id          = aws_cognito_user_pool.main.id
  managed_login_version = 2
}

resource "aws_cognito_user_pool_client" "main" {
  for_each     = local.cognito_clients
  name         = each.key
  user_pool_id = aws_cognito_user_pool.main.id

  generate_secret                      = false # cliente público (app/CLI), protegido por PKCE
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = [each.value.callback]
  explicit_auth_flows                  = ["ALLOW_USER_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 3650 # máximo do Cognito: login uma vez por aparelho
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
  auth_session_validity = 10 # minutos para digitar o código do e-mail

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"

  depends_on = [aws_cognito_user_pool_domain.main]
}

# Estilo padrão do login gerenciado v2 (um por client).
resource "aws_cognito_managed_login_branding" "main" {
  for_each                    = aws_cognito_user_pool_client.main
  user_pool_id                = aws_cognito_user_pool.main.id
  client_id                   = each.value.id
  use_cognito_provided_values = true
}

# O usuário (dono). O e-mail não vai para o git: fica no tfvars local / secret do CI (TF_VAR_owner_email).
resource "aws_cognito_user" "owner" {
  count        = nonsensitive(var.owner_email == "") ? 0 : 1 # só o "tem ou não" deixa de ser sensível
  user_pool_id = aws_cognito_user_pool.main.id
  username     = var.owner_email
  attributes = {
    email          = var.owner_email
    email_verified = "true"
  }
  message_action = "SUPPRESS" # sem convite com senha temporária: entra pelo código por e-mail

  lifecycle {
    ignore_changes = [attributes]
  }
}

locals {
  auth_env = {
    KATANA_USER_POOL_ID   = aws_cognito_user_pool.main.id
    KATANA_APP_CLIENT_IDS = join(",", [for k in sort(keys(local.cognito_clients)) : aws_cognito_user_pool_client.main[k].id])
  }
}

# Variável e saídas ficam aqui (e não em variables.tf/outputs.tf) para não colidir com os outros módulos.
variable "owner_email" {
  description = "E-mail do usuário do Cognito (o dono). Vazio = não cria. Só no tfvars local / secret do CI (TF_VAR_owner_email), nunca no git."
  type        = string
  default     = ""
  sensitive   = true
}

output "user_pool_id" {
  value = aws_cognito_user_pool.main.id
}

output "cognito_domain" {
  description = "Domínio do login gerenciado (katana-cli login --domain)"
  value       = local.cognito_domain
}

output "app_client_id" {
  value = aws_cognito_user_pool_client.main["app"].id
}

output "cli_client_id" {
  value = aws_cognito_user_pool_client.main["cli"].id
}
