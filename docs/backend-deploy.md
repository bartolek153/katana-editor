# Passo a passo: criar o backend na AWS (manual) e ligar o GitHub Actions

Sem Terraform, por decisão do usuário (09/12/2026): você cria os recursos à mão, pela **AWS CLI** (comandos abaixo,
para copiar e colar) ou pelo **console** (cada passo diz o que marcar). O GitHub Actions só testa (nos PRs) e
**atualiza o código** das Lambdas que já existem (no merge na master).

Arquivos usados: `docs/aws/*.json` (políticas IAM e ciclo de vida do S3, com `<CONTA>` e `<ENV>` para trocar).
Região: **us-east-1**. Faça primeiro `dev`; `prod` é igual com `ENV=prod`.

```mermaid
flowchart LR
  App[App / katana-cli] -->|JWT do Cognito| URL[Function URL]
  URL --> API[Lambda katana-ENV-api]
  API --> DDB[(DynamoDB katana-ENV)]
  API --> S3[(S3 katana-ENV-media-CONTA)]
  API --> SSM[SSM /katana/ENV/]
  API -->|Invoke assíncrono| W[Lambda katana-ENV-worker]
  API -->|cria schedule do post| SCH[EventBridge Scheduler]
  SCH --> W
  W --> IG[Graph API do Instagram]
  API --> GH[GitHub Issues]
  GHA[GitHub Actions] -->|OIDC, UpdateFunctionCode| API
  GHA --> W
```

---

## Passo 0. Preparar o terminal

Na raiz do projeto, com a AWS CLI logada (`aws sts get-caller-identity` funciona):

```sh
export AWS_REGION=us-east-1
export ENV=dev
export CONTA=$(aws sts get-caller-identity --query Account --output text)
export EMAIL='seu-email@exemplo.com'          # login do Cognito e alerta de orçamento (não vai para o git)
export NOME=katana-$ENV
export BUCKET=$NOME-media-$CONTA

# Cópias dos JSONs de docs/aws com <CONTA> e <ENV> trocados (fora do repo):
mkdir -p /tmp/katana-aws
for f in docs/aws/*.json; do sed "s/<CONTA>/$CONTA/g; s/<ENV>/$ENV/g" "$f" > /tmp/katana-aws/$(basename "$f"); done
```

## Passo 1. Compilar

```sh
make -C backend dist     # backend/dist/api.zip e backend/dist/worker.zip (Linux arm64)
make -C backend cli      # backend/bin/katana-cli
```

## Passo 2. DynamoDB (tabela única)

```sh
aws dynamodb create-table --table-name $NOME \
  --attribute-definitions AttributeName=PK,AttributeType=S AttributeName=SK,AttributeType=S \
  --key-schema AttributeName=PK,KeyType=HASH AttributeName=SK,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST
aws dynamodb wait table-exists --table-name $NOME
aws dynamodb update-time-to-live --table-name $NOME \
  --time-to-live-specification Enabled=true,AttributeName=expiresAt
```
Console: DynamoDB → Criar tabela → chave de partição `PK` (String), de classificação `SK` (String), capacidade
**sob demanda**; depois Configurações adicionais → TTL → atributo `expiresAt`.
Em **prod**, ligue também a proteção contra exclusão:
`aws dynamodb update-table --table-name $NOME --deletion-protection-enabled`.

## Passo 3. S3 (mídia, privado)

```sh
aws s3api create-bucket --bucket $BUCKET
aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket $BUCKET \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-lifecycle-configuration --bucket $BUCKET \
  --lifecycle-configuration file:///tmp/katana-aws/s3-lifecycle.json
```
Criptografia SSE-S3 já é o padrão. Sem CORS (o app é nativo). O ciclo de vida aborta uploads incompletos em 1 dia e
apaga `reports/` (log e print dos reportes) depois de 180 dias.

## Passo 4. Cognito (login sem senha)

Recomendo o **console** para o Cognito (as opções de passkey e login gerenciado são mais claras lá); os comandos
equivalentes vêm em seguida.

**Console:** Cognito → Criar user pool:
1. Aplicativo: "Aplicativo móvel"; nome `katana-dev`. Opções de login: **E-mail**. Cadastro público: **desligado**.
   Plano (pricing tier): **Essentials**.
2. Em Autenticação → Métodos de login → *Choice-based sign-in*: marcar **código de uso único por e-mail (Email OTP)**
   e **Passkey** (se o console exigir senha, deixe marcada também — ninguém recebe senha). Passkey: verificação do
   usuário **obrigatória**; relying party = o domínio do passo 3.
3. Domínio → **domínio do Cognito** com prefixo `katana-dev-<CONTA>` e **login gerenciado** (managed login,
   versão nova). Estilo: padrão.
4. Clientes de aplicativo → criar **dois** clientes **públicos** (sem segredo):
   - `app`: URL de retorno `katana://auth`
   - `cli`: URL de retorno `http://localhost:53682/callback`

   Nos dois: OAuth **código de autorização** (PKCE), escopos `openid`, `email`, `profile`; provedor só Cognito; fluxos
   `ALLOW_USER_AUTH` e `ALLOW_REFRESH_TOKEN_AUTH`; validade: access e id **60 min**, refresh **3650 dias**, sessão de
   autenticação **10 min**; revogação de token **ligada**; evitar erros de usuário inexistente **ligado**.
5. Usuários → Criar usuário: seu e-mail, **marcar e-mail como verificado**, **não enviar convite** e sem senha.

**CLI equivalente:**
```sh
POOL=$(aws cognito-idp create-user-pool --pool-name $NOME --user-pool-tier ESSENTIALS \
  --username-attributes email --auto-verified-attributes email \
  --username-configuration CaseSensitive=false \
  --admin-create-user-config AllowAdminCreateUserOnly=true \
  --policies 'SignInPolicy={AllowedFirstAuthFactors=[PASSWORD,EMAIL_OTP,WEB_AUTHN]}' \
  --account-recovery-setting 'RecoveryMechanisms=[{Name=verified_email,Priority=1}]' \
  --query UserPool.Id --output text); echo $POOL

aws cognito-idp create-user-pool-domain --user-pool-id $POOL --domain $NOME-$CONTA --managed-login-version 2
export DOMINIO=$NOME-$CONTA.auth.$AWS_REGION.amazoncognito.com

aws cognito-idp set-user-pool-mfa-config --user-pool-id $POOL \
  --web-authn-configuration RelyingPartyId=$DOMINIO,UserVerification=required

cliente() {  # $1 = nome, $2 = URL de retorno
  aws cognito-idp create-user-pool-client --user-pool-id $POOL --client-name "$1" --no-generate-secret \
    --allowed-o-auth-flows-user-pool-client --allowed-o-auth-flows code \
    --allowed-o-auth-scopes openid email profile --supported-identity-providers COGNITO \
    --callback-urls "$2" --explicit-auth-flows ALLOW_USER_AUTH ALLOW_REFRESH_TOKEN_AUTH \
    --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 3650 \
    --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
    --auth-session-validity 10 --enable-token-revocation --prevent-user-existence-errors ENABLED \
    --query UserPoolClient.ClientId --output text
}
APP_CLIENT=$(cliente app katana://auth); CLI_CLIENT=$(cliente cli http://localhost:53682/callback)
echo $APP_CLIENT $CLI_CLIENT

for c in $APP_CLIENT $CLI_CLIENT; do
  aws cognito-idp create-managed-login-branding --user-pool-id $POOL --client-id $c --use-cognito-provided-values
done

aws cognito-idp admin-create-user --user-pool-id $POOL --username "$EMAIL" \
  --user-attributes Name=email,Value="$EMAIL" Name=email_verified,Value=true --message-action SUPPRESS
```
Anote `POOL`, `APP_CLIENT`, `CLI_CLIENT` e `DOMINIO` (vão para as Lambdas, o app e a CLI).

**A confirmar no primeiro login** (passo 9): se o Cognito aceita a política sem `PASSWORD` (pode tirar depois), se o
código por e-mail funciona para o usuário criado sem convite e se a passkey funciona no domínio `amazoncognito.com`
(se não funcionar: domínio próprio no Cognito, ou ficar só com o código por e-mail).

## Passo 5. IAM (papéis)

```sh
# Papel das Lambdas (API e worker)
aws iam create-role --role-name $NOME-app --assume-role-policy-document file:///tmp/katana-aws/lambda-trust.json
aws iam put-role-policy --role-name $NOME-app --policy-name app --policy-document file:///tmp/katana-aws/lambda-app-policy.json
aws iam attach-role-policy --role-name $NOME-app \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

# Papel que o EventBridge Scheduler assume para chamar o worker
aws iam create-role --role-name $NOME-scheduler --assume-role-policy-document file:///tmp/katana-aws/scheduler-trust.json
aws iam put-role-policy --role-name $NOME-scheduler --policy-name invoke-worker --policy-document file:///tmp/katana-aws/scheduler-policy.json
```
Console: IAM → Funções → Criar função → "Política de confiança personalizada" (colar o `*-trust.json`) → depois
Adicionar permissões → Criar política em linha (colar o `*-policy.json`).

## Passo 6. SSM Parameter Store (configuração)

```sh
p() { aws ssm put-parameter --overwrite --name "/katana/$ENV/$1" --type "${3:-String}" --value "$2" >/dev/null && echo "ok $1"; }
p takes/max_bytes          524288000
p takes/allowed_kinds      m4a,video
p reports/daily_limit      20
p github/repo              bartolek153/katana-editor
p github/labels_bug        bug,via-app
p github/labels_idea       enhancement,via-app
p instagram/graph_version  v23.0
p instagram/api_host       graph.facebook.com        # ou graph.instagram.com (Login do Instagram)
p instagram/hashtags       '#bosskatana #katanagen3 #guitarra #guitar'
p instagram/caption_template "$(printf '%s\n' '[[.Title]][[if .Song]] · [[.Song]][[end]]' '[[- if .Timbre]]' 'Timbre: [[.Timbre]][[end]]' 'Gravado em [[.Date]] com o BOSS Katana Gen 3 e o Katana Editor.')"
```
Os modelos (`instagram/caption_template`, `github/issue_template`) usam **`[[ ]]`** no lugar de `{{ }}` do Go
(`[[.Title]]`, `[[if .Song]]…[[end]]`): o Parameter Store recusa valores com `{{`. O `caption_template` é opcional;
sem ele vale o modelo padrão do código.

Depois, quando tiver (o backend funciona sem eles; só issues/Instagram ficam desligados):
```sh
p github/token      '<PAT fine-grained: só este repo, Issues: Read and write>' SecureString
p instagram/user_id '<id da conta do Instagram>'
p instagram/token   '<token de longa duração>' SecureString
```
Como obter o PAT e o token do Instagram: `docs/planos/PLANO_BACKEND.md` (seções de reportes e "Instagram: obter o ig user id e o
token"). As labels do repo: `gh label create via-app --color 5319e7` (`bug` e `enhancement` já existem por padrão).
A Lambda relê o SSM a cada ~5 min.

## Passo 7. Lambdas e Function URL

```sh
ROLE_ARN=arn:aws:iam::${CONTA}:role/$NOME-app
VARS="Variables={KATANA_ENV=$ENV,KATANA_TABLE=$NOME,KATANA_MEDIA_BUCKET=$BUCKET,KATANA_PARAM_PREFIX=/katana/$ENV/,\
KATANA_WORKER_FUNCTION=$NOME-worker,KATANA_WORKER_ARN=arn:aws:lambda:$AWS_REGION:${CONTA}:function:$NOME-worker,\
KATANA_USER_POOL_ID=$POOL,KATANA_APP_CLIENT_IDS=$APP_CLIENT\,$CLI_CLIENT,\
KATANA_SCHEDULER_GROUP=$NOME,KATANA_SCHEDULER_ROLE_ARN=arn:aws:iam::${CONTA}:role/$NOME-scheduler}"

for fn in api worker; do
  aws logs create-log-group --log-group-name /aws/lambda/$NOME-$fn
  aws logs put-retention-policy --log-group-name /aws/lambda/$NOME-$fn --retention-in-days 14
done

aws lambda create-function --function-name $NOME-api --runtime provided.al2023 --architectures arm64 \
  --handler bootstrap --role $ROLE_ARN --zip-file fileb://backend/dist/api.zip \
  --memory-size 256 --timeout 15 --environment "$VARS"
aws lambda create-function --function-name $NOME-worker --runtime provided.al2023 --architectures arm64 \
  --handler bootstrap --role $ROLE_ARN --zip-file fileb://backend/dist/worker.zip \
  --memory-size 256 --timeout 900 --environment "$VARS"

# URL pública da API (a autenticação é o JWT do Cognito, validado no Go)
aws lambda create-function-url-config --function-name $NOME-api --auth-type NONE
aws lambda add-permission --function-name $NOME-api --statement-id url-publica \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name $NOME-api --statement-id url-publica-invoke \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url
export API_URL=$(aws lambda get-function-url-config --function-name $NOME-api --query FunctionUrl --output text)
echo $API_URL
```
Notas:
- A vírgula entre os dois client ids vai escapada (`\,`) porque a CLI usa vírgula para separar variáveis.
- Se a sua CLI não tiver `--invoked-via-function-url`, crie a URL pelo console (Lambda → Configuração → URL da
  função → Tipo de autenticação NONE), que já põe as duas permissões.
- Para atualizar só o código depois: `aws lambda update-function-code --function-name $NOME-api --zip-file fileb://backend/dist/api.zip`.

## Passo 8. EventBridge Scheduler

```sh
aws scheduler create-schedule-group --name $NOME
WORKER_ARN=arn:aws:lambda:$AWS_REGION:${CONTA}:function:$NOME-worker
SCHED_ROLE=arn:aws:iam::${CONTA}:role/$NOME-scheduler

aws scheduler create-schedule --group-name $NOME --name refresh-ig-token \
  --schedule-expression 'rate(7 days)' --flexible-time-window Mode=FLEXIBLE,MaximumWindowInMinutes=60 \
  --target "{\"Arn\":\"$WORKER_ARN\",\"RoleArn\":\"$SCHED_ROLE\",\"Input\":\"{\\\"type\\\":\\\"refresh-ig-token\\\"}\",\"RetryPolicy\":{\"MaximumRetryAttempts\":3,\"MaximumEventAgeInSeconds\":3600}}"

aws scheduler create-schedule --group-name $NOME --name run-due \
  --schedule-expression 'rate(1 day)' --flexible-time-window Mode=OFF \
  --target "{\"Arn\":\"$WORKER_ARN\",\"RoleArn\":\"$SCHED_ROLE\",\"Input\":\"{\\\"type\\\":\\\"run-due\\\"}\",\"RetryPolicy\":{\"MaximumRetryAttempts\":2,\"MaximumEventAgeInSeconds\":3600}}"
```
Os posts agendados (`post-<id>`) são criados e apagados pela própria API nesse grupo.

## Passo 9. Testar

```sh
curl "${API_URL%/}/v1/health"                       # {"ok":true,...}
backend/bin/katana-cli login --api-url "$API_URL" --domain "$DOMINIO" --client-id "$CLI_CLIENT"
backend/bin/katana-cli whoami                        # seu usuário
backend/bin/katana-cli presets list                  # [] no começo
backend/bin/katana-cli idea "teste do backend"       # só se github/token estiver no SSM: cria uma issue de verdade
```
Swagger (só em dev): abra `${API_URL%/}/docs/` no navegador. Para usar "Try it out" nas rotas protegidas, clique
em **Authorize** e cole um access token (o `katana-cli` guarda o seu em `~/.config/katana/credentials`, campo `accessToken`, válido por 1 h).
O `login` abre o navegador: no 1º acesso chega um código no e-mail e o Cognito oferece criar a passkey.
No app (depois de recompilar o APK): Configurações → Nuvem → URL da API (`$API_URL`), domínio (`$DOMINIO`), client
(`$APP_CLIENT`) → Entrar. Logs: `aws logs tail /aws/lambda/$NOME-api --follow`.

## Passo 10. Orçamento (alerta de gasto)

Console → Billing → Budgets → Criar orçamento → **Orçamento de custo** mensal de **US$ 1** → alertas por e-mail em
**100 % previsto** e **100 % real**. (2 orçamentos por conta são grátis.)

## Passo 11. GitHub Actions (deploy automático em prod)

Depois que o `prod` existir (passos 2–8 com `ENV=prod`):

```sh
# Provedor OIDC do GitHub (uma vez por conta; pule se já existir)
aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com

# Papel que o workflow assume: só o environment prod deste repo; só atualiza o código das 2 Lambdas de prod
# Prefixo do "sub" do token do GitHub para este repo. Com use_immutable_subject (padrão em repos novos) ele traz
# IDs fixos (repo:dono@id/repo@id); sem isso, é repo:dono/repo. A política precisa bater exatamente.
SUB_PREFIX=$(gh api repos/{owner}/{repo}/actions/oidc/customization/sub -q .sub_claim_prefix)
[ -n "$SUB_PREFIX" ] || SUB_PREFIX="repo:$(gh repo view --json nameWithOwner -q .nameWithOwner)"
echo "$SUB_PREFIX"
sed "s/<CONTA>/${CONTA}/g; s#<SUB_PREFIX>#$SUB_PREFIX#" docs/aws/gha-trust.json > /tmp/katana-aws/gha-trust.json
sed "s/<CONTA>/$CONTA/g" docs/aws/gha-deploy-policy.json > /tmp/katana-aws/gha-deploy-policy.json
aws iam create-role --role-name katana-gha-deploy --assume-role-policy-document file:///tmp/katana-aws/gha-trust.json
aws iam put-role-policy --role-name katana-gha-deploy --policy-name deploy --policy-document file:///tmp/katana-aws/gha-deploy-policy.json

gh variable set AWS_DEPLOY_ROLE_ARN --body arn:aws:iam::${CONTA}:role/katana-gha-deploy
gh variable set API_URL --body "<Function URL de prod>"
```
No GitHub (web):
1. Settings → Environments → **New environment** `prod` → **Required reviewers** (você) e **Deployment branches**:
   só `master`.
2. Settings → Pages → Source: **GitHub Actions** (publica a `landing/` e a documentação da API em `/api/`).

Se o deploy falhar com "Not authorized to perform sts:AssumeRoleWithWebIdentity", o `sub` da política não bate com o
do token: confira o `SUB_PREFIX` acima e o environment (`prod`).

A partir daí, cada PR mesclado na master que mexa em `backend/` roda testes, compila, espera a sua aprovação e
atualiza o código de `katana-prod-api` e `katana-prod-worker`, conferindo `/v1/health`. Configuração, variáveis e
permissões continuam manuais (o papel do GitHub não consegue mudar nada além do código).

## Apagar tudo (dev)

```sh
for s in refresh-ig-token run-due; do aws scheduler delete-schedule --group-name $NOME --name $s; done
aws scheduler delete-schedule-group --name $NOME
aws lambda delete-function --function-name $NOME-api; aws lambda delete-function --function-name $NOME-worker
for fn in api worker; do aws logs delete-log-group --log-group-name /aws/lambda/$NOME-$fn; done
aws s3 rm s3://$BUCKET --recursive && aws s3api delete-bucket --bucket $BUCKET
aws dynamodb delete-table --table-name $NOME
aws ssm delete-parameters --names $(aws ssm get-parameters-by-path --path /katana/$ENV --recursive --query 'Parameters[].Name' --output text)
aws cognito-idp delete-user-pool-domain --user-pool-id $POOL --domain $NOME-$CONTA
aws cognito-idp delete-user-pool --user-pool-id $POOL
aws iam delete-role-policy --role-name $NOME-scheduler --policy-name invoke-worker && aws iam delete-role --role-name $NOME-scheduler
aws iam detach-role-policy --role-name $NOME-app --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam delete-role-policy --role-name $NOME-app --policy-name app && aws iam delete-role --role-name $NOME-app
```

## Referência rápida

**Variáveis de ambiente das Lambdas** (iguais nas duas):

| Variável | Valor |
|---|---|
| `KATANA_ENV` | `dev` / `prod` |
| `KATANA_TABLE` | `katana-<ENV>` |
| `KATANA_MEDIA_BUCKET` | `katana-<ENV>-media-<CONTA>` |
| `KATANA_PARAM_PREFIX` | `/katana/<ENV>/` |
| `KATANA_WORKER_FUNCTION` | `katana-<ENV>-worker` |
| `KATANA_WORKER_ARN` | `arn:aws:lambda:us-east-1:<CONTA>:function:katana-<ENV>-worker` |
| `KATANA_USER_POOL_ID` | id do user pool |
| `KATANA_APP_CLIENT_IDS` | ids dos clients `app` e `cli`, separados por vírgula |
| `KATANA_SCHEDULER_GROUP` | `katana-<ENV>` |
| `KATANA_SCHEDULER_ROLE_ARN` | `arn:aws:iam::<CONTA>:role/katana-<ENV>-scheduler` |
| `KATANA_DOCS` | opcional: Swagger UI em `/docs`. Vazio = ligado em dev, desligado em prod; `on`/`off` força |

**Parâmetros do SSM** (`/katana/<ENV>/…`): `takes/max_bytes`, `takes/allowed_kinds`, `takes/max_total_bytes`
(opcional, padrão 2 GiB), `reports/daily_limit`, `github/repo`, `github/labels_bug`, `github/labels_idea`,
`github/token` (SecureString), `github/issue_template` (opcional), `instagram/graph_version`, `instagram/api_host`,
`instagram/user_id`, `instagram/token` (SecureString), `instagram/caption_template`, `instagram/hashtags`,
`instagram/app_id` + `instagram/app_secret` (só para renovar token no host graph.facebook.com).

**Custos esperados**

| Item | Custo |
|---|---|
| GitHub Actions e Pages (repo público) | grátis |
| OIDC/IAM/STS | grátis |
| Lambda, DynamoDB on-demand, CloudWatch Logs (14 dias), SSM Standard, Cognito (1 usuário), EventBridge Scheduler | dentro do gratuito |
| S3 de mídia | gratuito nos 12 primeiros meses; depois ~US$ 0,023/GB-mês |
| Budgets | 2 orçamentos grátis por conta |
