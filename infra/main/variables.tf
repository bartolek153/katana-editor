variable "env" {
  description = "Nome do ambiente (dev | prod)"
  type        = string
  validation {
    condition     = contains(["dev", "prod"], var.env)
    error_message = "env deve ser dev ou prod."
  }
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "api_zip" {
  description = "Zip da Lambda da API (bootstrap arm64), gerado por `make -C backend dist`"
  type        = string
  default     = "../../backend/dist/api.zip"
}

variable "worker_zip" {
  type    = string
  default = "../../backend/dist/worker.zip"
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "budget_usd" {
  description = "Alerta de orçamento mensal (US$)"
  type        = number
  default     = 1
}

variable "alert_email" {
  description = "E-mail do alerta de orçamento (fica só no tfvars local/secret do CI, não no git)"
  type        = string
  default     = ""
}

variable "params" {
  description = "Parâmetros não secretos em /katana/<env>/ (nome relativo → valor). Segredos são criados vazios e preenchidos à mão."
  type        = map(string)
  default     = {}
}

variable "secret_params" {
  description = "Nomes dos parâmetros SecureString (valor preenchido fora do Terraform: aws ssm put-parameter --overwrite)"
  type        = list(string)
  default     = ["github/token", "instagram/token"]
}
