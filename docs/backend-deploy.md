# Deploy do backend (AWS) e da landing (GitHub Pages)

Passo a passo para pôr o CI/CD no ar. Nada disto é feito automaticamente: cada comando abaixo é para você
rodar quando quiser. Contrato e decisões em [`PLANO_BACKEND.md`](../PLANO_BACKEND.md).

## Visão geral

| Workflow | Quando | O que faz |
|---|---|---|
| `.github/workflows/backend-ci.yml` | PR para `master` mexendo em `backend/**`, `infra/**` ou nos workflows do backend | `gofmt`/`go vet`, `go test -race`, `staticcheck`, build arm64 (zips como artefato), lint do `openapi.yaml` (Redocly), `terraform fmt -check` + `validate` (main e bootstrap) e, se `AWS_PLAN_ROLE_ARN` existir, `terraform plan` de prod com resumo comentado no PR |
| `.github/workflows/backend-deploy.yml` | push na `master` (= PR mesclado) com os mesmos caminhos, ou manual | testes → build com `VERSION=<sha>` → `terraform apply` em prod → smoke test `GET /v1/health` conferindo `version == sha`. Pulado enquanto `AWS_DEPLOY_ROLE_ARN` não existir |
| `.github/workflows/landing.yml` | push na `master` mexendo em `landing/**` ou no `openapi.yaml`, ou manual | publica `landing/` (sem `landing/shots/`) no GitHub Pages e a documentação da API (Redoc) em `/api/` |

Autenticação na AWS por **OIDC**: o GitHub emite um token por job e a AWS troca por credenciais temporárias de um
papel. Nenhuma chave de acesso fica no GitHub.

- `katana-gha-plan` — assumível por jobs de `pull_request` do repositório (`repo:bartolek153/katana-editor:pull_request`).
  Só leitura dos recursos `katana-*` + leitura do estado e o lock (`*.tflock`) no bucket do estado. PRs de forks não
  recebem token OIDC nem secrets; o job de plan é pulado neles.
- `katana-gha-deploy` — assumível **só** por jobs com `environment: prod`
  (`repo:bartolek153/katana-editor:environment:prod`). Gerencia Lambda, IAM (papéis `katana-*`), DynamoDB, S3, SSM
  (`/katana/*`), Cognito, EventBridge Scheduler, CloudWatch Logs e Budgets.

> **O papel de deploy é amplo de propósito.** Ele precisa criar papéis IAM e entregá-los à Lambda/Scheduler, e os
> módulos (Cognito, Scheduler...) ainda vão crescer; uma política mínima quebraria a cada recurso novo. Limites: tudo
> filtrado por nome `katana-*` quando a AWS permite (Cognito não permite: IDs aleatórios), `iam:PassRole` só para
> `lambda.amazonaws.com`/`scheduler.amazonaws.com`, os papéis do próprio CI (`katana-gha-*`) não podem ser alterados, e o
> bucket do estado não pode ser apagado/reconfigurado. Mesmo assim, quem roda um job em `prod` poderia criar um papel
> `katana-*` com permissões largas — por isso o environment `prod` **tem** de exigir aprovação e aceitar só a `master`
> (passo 3). Melhoria futura: *permissions boundary* obrigatório nos papéis criados pelo `infra/main`.

## 1. Pré-requisitos (no PC)

- AWS CLI autenticado na conta (perfil com permissão de administrador, só para o bootstrap): `aws sts get-caller-identity`.
- Terraform ≥ 1.10 (o CI usa 1.15.9), Go (versão do `backend/go.mod`), `gh` autenticado no repo.

## 2. Bootstrap (uma vez, estado local)

Cria o bucket do estado (`katana-tfstate-<conta>`), o provedor OIDC do GitHub e os dois papéis.

```sh
terraform -chdir=infra/bootstrap init
terraform -chdir=infra/bootstrap apply
terraform -chdir=infra/bootstrap output
```

Guarde os outputs `state_bucket`, `gha_plan_role_arn` e `gha_deploy_role_arn`. O estado do bootstrap fica em
`infra/bootstrap/terraform.tfstate` (ignorado pelo git): faça uma cópia num lugar seguro. Se a conta já tiver um
provedor OIDC `token.actions.githubusercontent.com` (de outro projeto), o apply falha com "already exists"; nesse caso
importe-o: `terraform -chdir=infra/bootstrap import aws_iam_openid_connect_provider.github arn:aws:iam::<conta>:oidc-provider/token.actions.githubusercontent.com`.

## 3. Configurar o GitHub

Environment `prod` (Settings → Environments → New environment → `prod`):
- **Required reviewers**: você (o deploy espera a aprovação).
- **Deployment branches and tags**: *Selected branches* → `master`.

Variáveis e secrets do repositório (não do environment: o `if:` dos jobs só enxerga variáveis do repo):

```sh
gh variable set TF_STATE_BUCKET    --body "katana-tfstate-<conta>"
gh variable set AWS_PLAN_ROLE_ARN  --body "arn:aws:iam::<conta>:role/katana-gha-plan"
gh variable set AWS_DEPLOY_ROLE_ARN --body "arn:aws:iam::<conta>:role/katana-gha-deploy"
gh secret set ALERT_EMAIL   # e-mail do alerta de orçamento (TF_VAR_alert_email)
gh secret set OWNER_EMAIL   # e-mail do usuário do Cognito (TF_VAR_owner_email, quando o módulo existir)
```

Sem `AWS_PLAN_ROLE_ARN` o CI roda tudo menos o plan; sem `AWS_DEPLOY_ROLE_ARN` o deploy é pulado (sem falhar).
Para desligar o deploy depois: `gh variable delete AWS_DEPLOY_ROLE_ARN`.

GitHub Pages: Settings → Pages → *Build and deployment* → Source: **GitHub Actions**. Depois rode
`gh workflow run landing.yml` (ou mude algo em `landing/`). Endereço: `https://bartolek153.github.io/katana-editor/`
(API em `/api/`).

## 4. Primeiro deploy

Recomendado: primeiro aplicar à mão de uma vez, para ver o plano completo com calma.

```sh
make -C backend dist
terraform -chdir=infra/main init -backend-config=../envs/prod.backend.hcl -backend-config="bucket=katana-tfstate-<conta>"
TF_VAR_alert_email=voce@exemplo.com terraform -chdir=infra/main plan -var-file=../envs/prod.tfvars
TF_VAR_alert_email=voce@exemplo.com terraform -chdir=infra/main apply -var-file=../envs/prod.tfvars
curl "$(terraform -chdir=infra/main output -raw api_url)v1/health"
```

Depois disso, cada PR mesclado que mexa em `backend/` ou `infra/` dispara o deploy (aprovar em Actions → o run →
*Review deployments*). Também dá para disparar à mão: `gh workflow run backend-deploy.yml`. Os deploys entram em fila
(nunca dois `apply` ao mesmo tempo).

## 5. Parâmetros secretos (SSM)

O Terraform cria os SecureString com o valor provisório `definir` e ignora mudanças do valor; o valor real é posto
à mão (não passa pelo git nem pelo CI):

```sh
aws ssm put-parameter --overwrite --type SecureString --name /katana/prod/github/token    --value '<PAT fine-grained: Issues write no repo>'
aws ssm put-parameter --overwrite --type SecureString --name /katana/prod/instagram/token --value '<token de longa duração>'
```

A Lambda relê o SSM a cada ~5 min (cache por contêiner). Atenção: o Terraform relê esses parâmetros no `plan`/`apply`
e o valor real vai para o **estado** (bucket privado e criptografado). Se isso incomodar, trocar `value` por
`value_wo` (write-only, Terraform ≥ 1.11) no `infra/main/data.tf`.

## 6. Custos esperados

| Item | Custo |
|---|---|
| GitHub Actions e Pages (repo público) | grátis |
| OIDC/IAM/STS | grátis |
| Bucket do estado (KBs, versões antigas expiram em 90 dias) | centavos por ano |
| Lambda, DynamoDB on-demand, CloudWatch Logs (14 dias), SSM Standard, Cognito (1 usuário) | dentro do gratuito permanente |
| S3 de mídia | gratuito nos 12 primeiros meses; depois ~US$ 0,023/GB-mês |
| Budgets | 2 orçamentos grátis por conta; o alerta avisa ao passar de US$ 1 (previsto ou real) |

Cada deploy faz alguns milhares de chamadas de leitura de API (grátis) e um upload de ~6 MB de zips para a Lambda.
