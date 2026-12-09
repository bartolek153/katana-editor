env = "prod"
params = {
  "takes/max_bytes"     = "524288000"
  "takes/allowed_kinds" = "m4a,video"
  "reports/daily_limit" = "20"
  "github/repo"         = "bartolek153/katana-editor"
  "github/labels_bug"   = "bug,via-app"
  "github/labels_idea"  = "enhancement,via-app"
  # Instagram (Reels). instagram/user_id NÃO fica aqui: o SSM não aceita valor vazio e o id é do usuário;
  # criar à mão (ver PLANO_BACKEND.md, "Instagram: obter o ig user id e o token"):
  #   aws ssm put-parameter --name /katana/<env>/instagram/user_id --type String --value <id>
  # O token (instagram/token) é SecureString em secret_params, preenchido também à mão.
  "instagram/graph_version"    = "v23.0"
  "instagram/api_host"         = "graph.facebook.com" # ou graph.instagram.com (Instagram Login)
  "instagram/caption_template" = "{{.Title}}{{if .Song}} · {{.Song}}{{end}}\n{{- if or .Timbre .BPM}}\n{{if .Timbre}}Timbre: {{.Timbre}}{{end}}{{if and .Timbre .BPM}} · {{end}}{{if .BPM}}{{.BPM}} BPM{{end}}\n{{- end}}\nGravado em {{.Date}} com o BOSS Katana Gen 3 e o Katana Editor."
  "instagram/hashtags"         = "#bosskatana #katanagen3 #guitarra #guitar"
}
