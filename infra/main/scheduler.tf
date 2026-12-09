# EventBridge Scheduler: implementado pelo agente do Instagram (grupo de schedules, papel que invoca o worker,
# schedule rate(7 days) de renovação do token, permissão da API para criar/apagar schedules).
locals {
  scheduler_env = {
    KATANA_SCHEDULER_GROUP    = ""
    KATANA_SCHEDULER_ROLE_ARN = ""
  }
}
