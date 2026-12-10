# Backend do Katana Editor

API em Go (Lambda com Function URL), worker e a CLI `katana-cli`. Contrato: [`api/openapi.yaml`](api/openapi.yaml) e
[`docs/planos/PLANO_BACKEND.md`](../docs/planos/PLANO_BACKEND.md). Infraestrutura criada à mão: [`../docs/backend-deploy.md`](../docs/backend-deploy.md).

## Rodar e testar no PC
```sh
cd backend
make lint          # gofmt + go vet
make test          # go test -race ./...  (store, S3 e Cognito falsos; não precisa de AWS)
make run           # API local em :8080 (go run ./cmd/api -local :8080)
                   # Swagger em http://localhost:8080/docs/ (o token de teste aparece no log: Authorize → colar)
make cli           # bin/katana-cli
make dist          # zips arm64 das Lambdas (dist/api.zip, dist/worker.zip)
```
Os testes usam `store.NewMemory()`, `blob.NewMemory()` e `authtest.NewSigner()` (tokens no formato do Cognito).

## Login (CLI)
Uma vez por PC; o refresh token vale 10 anos e o access token (1 h) é renovado sozinho.
```sh
katana-cli login --api-url <Function URL> --domain <domínio do Cognito> --client-id <client cli>
katana-cli whoami                    # GET /v1/me
katana-cli logout                    # revoga o refresh token e apaga as credenciais
```
O login abre o navegador no login gerenciado do Cognito (código por e-mail ou passkey) e recebe o retorno em
`http://localhost:53682/callback` (OAuth code + PKCE S256). Credenciais em `~/.config/katana/credentials` (0600;
`KATANA_CONFIG_DIR` troca a pasta). Os valores das flags também podem vir de `KATANA_API_URL`,
`KATANA_COGNITO_DOMAIN` e `KATANA_CLI_CLIENT_ID`.

## Presets (CLI)
```sh
katana-cli presets list [--since <ms>] [--json]   # tabela; --since inclui os apagados
katana-cli presets get <id>
katana-cli presets put preset.json                # "version" do arquivo vai no If-Match (sem version = criar)
katana-cli presets rm <id> [--version n]          # sem --version usa a atual
katana-cli presets export <pasta>                 # <id>.json de cada um + presets.json no formato do app
katana-cli presets import presets.json [--overwrite]   # biblioteca do app ({v:1, view, presets})
```
`import` cria os que não existem, pula os que já existem (ou substitui com `--overwrite`) e traz de volta os apagados.
