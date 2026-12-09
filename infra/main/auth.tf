# Cognito: implementado pelo agente de Presets + Cognito (user pool Essentials, passkey + código por e-mail,
# login gerenciado, app client público com PKCE, refresh token de 10 anos).
# Enquanto não existir, a API recusa toda rota autenticada (pool vazio).
locals {
  auth_env = {
    KATANA_USER_POOL_ID   = ""
    KATANA_APP_CLIENT_IDS = ""
  }
}
