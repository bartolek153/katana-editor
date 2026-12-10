# Plano do backend (Go + AWS) — contrato para implementação em paralelo

Decidido em 08/12/2026. Projeto de portfólio + uso pessoal (um usuário). Este arquivo é o **contrato**: cada agente
implementa a sua parte sem mudar o que está aqui; mudança de contrato passa por mim/usuário e atualiza este arquivo.

## Decisões
- **Go** (módulo `github.com/bartolek153/katana-editor/backend`, Go 1.27), Lambda `provided.al2023`, **arm64**, binário `bootstrap`.
- **Região us-east-1**, conta já existente. Meta: ficar no gratuito permanente (Lambda 1M req, DynamoDB 25 GB, CloudWatch 5 GB);
  S3 pago a partir do 13º mês (centavos com M4A/MP4). **Alerta de orçamento** (AWS Budgets, US$ 1), criado à mão.
- **Sem API Gateway**: Lambda **Function URL** (gratuita), `AuthType NONE`; o Go valida o JWT do Cognito.
- **Infraestrutura manual** (decidido 09/12: o Terraform foi removido). Passo a passo e políticas IAM em
  `docs/backend-deploy.md` e `docs/aws/`.
- **Cognito** (gratuito permanente: 10.000 MAU no Lite/Essentials), login **uma vez** por aparelho, sem senha (ver Autenticação).
- **Tudo parametrizável**: variáveis de ambiente da Lambda (nomes de recursos) + **SSM Parameter Store**
  (`/katana/<env>/...`, Standard = grátis; segredos em SecureString com a chave `aws/ssm`, grátis). `internal/config`
  lê env + SSM uma vez por contêiner (cache com TTL de 5 min).
- Ambientes: `dev` e `prod` = os mesmos recursos com sufixo `<env>` (mesmo guia).
- **Repo público** (`bartolek153/katana-editor`): nada de segredo no git; issues públicas → log/print ficam no S3 privado.

## Estrutura
```
backend/
  go.mod
  cmd/api/          Lambda da API (Function URL) — também roda local: `go run ./cmd/api -local :8080`
  cmd/worker/       Lambda assíncrona: publicar no Instagram, renovar token, tarefas agendadas
  cmd/katana-cli/   CLI do PC: login, chamadas autenticadas, presets, posts, bug/ideia
  internal/config/  env + SSM
  internal/auth/    validação do JWT do Cognito (JWKS em cache), cliente de login da CLI (PKCE)
  internal/store/   DynamoDB (tabela única) — interfaces + implementação + fake em memória para testes
  internal/blob/    S3: URLs assinadas, cópia, apagar — interface + fake
  internal/httpapi/ roteador (net/http ServeMux do Go 1.22+), middlewares (auth, log JSON, erros, limite de corpo)
  internal/presets/ internal/takes/ internal/posts/ internal/reports/ internal/instagram/ internal/githubissues/
  api/openapi.yaml  contrato HTTP (fonte da verdade das rotas abaixo)
docs/aws/           políticas IAM e ciclo de vida do S3 em JSON (para criar à mão)
.github/workflows/  backend-ci.yml (PR), backend-deploy.yml (push na master), landing.yml
landing/            já existe — publicada no GitHub Pages
app/src/cloud/      cliente no app (assinatura, sincronização de presets, upload de tomadas, posts, reporte)
```
Lambda adapter: `github.com/aws/aws-lambda-go` + `github.com/awslabs/aws-lambda-go-api-proxy/httpadapter` (payload v2 da
Function URL) → o mesmo `http.Handler` serve local e na Lambda. AWS SDK Go v2.

## Autenticação (Cognito)
- User pool `katana-<env>` (criado à mão), **um usuário** (você), cadastro público desligado (`allow_admin_create_user_only`).
- Login **sem senha com passkey** (decidido 08/12): plano **Essentials** + **login gerenciado** (managed login v2) com
  `USER_AUTH`, fatores `WEB_AUTHN` + `EMAIL_OTP` (`PASSWORD` também fica na política porque o Cognito exige, mas o usuário é criado sem convite/senha). O Cognito só registra uma passkey para quem já entrou: no 1º acesso
  entra com o **código por e-mail** e o login gerenciado oferece criar a passkey; depois é só a digital (no PC: passkey
  sincronizada do Gerenciador de Senhas do Google ou celular via QR). E-mail pelo remetente padrão do Cognito (cota
  baixa, suficiente). **A confirmar no deploy**: passkey com o domínio-prefixo `amazoncognito.com` (senão, domínio próprio).
  Acontece uma vez por aparelho; o **refresh token vale 10 anos** (máximo do Cognito) e fica no `expo-secure-store` (app) ou em
  `~/.config/katana/credentials` (0600, CLI). Access/ID token de 1 h renovado sozinho.
- App client público (sem secret) com **PKCE**; o app abre o login gerenciado do Cognito (`expo-auth-session`, redirect
  `katana://auth`); a CLI abre o navegador com redirect `http://localhost:<porta>/callback` (`katana-cli login`).
- Backend: middleware Go valida o **access token** (JWKS do user pool em cache, `iss`, `client_id`, `token_use=access`,
  expiração). Sem API Gateway. Rotas sem auth: só `GET /v1/health`.
- Revogar um aparelho = `katana-cli logout` (revoga o refresh token em `/oauth2/revoke` e apaga o arquivo). `--global`
  (GlobalSignOut) ficou de fora: exige o escopo `aws.cognito.signin.user.admin` no token, que os clients não pedem.
- Smoke test do deploy: só `GET /v1/health` (o fluxo M2M do Cognito é cobrado; não usar).
- Domínio do login gerenciado: prefixo `katana-<env>-<conta>.auth.us-east-1.amazoncognito.com` (grátis).

## DynamoDB — tabela única `katana-<env>` (on-demand; PK/SK string; TTL em `expiresAt`)
| Item | PK | SK | Observação |
|---|---|---|---|
| Preset | `USER` | `PRESET#<id>` | `name, tag, created, from?, dump, updatedAt, version, deleted` |
| Tomada | `USER` | `TAKE#<id>` | `title, files[], createdAt, status (pending/ready), syncJson` |
| Post | `USER` | `POST#<id>` | `takeId, file, caption, publishAt?, status, igContainerId?, igMediaId?, permalink?, error?` |
| Reporte | `USER` | `REPORT#<id>` | `kind, title, issueNumber?, issueUrl?, attachments[]` |
Um usuário só → `PK=USER` e `Query` por prefixo de SK. Listagens incrementais usam `updatedAt` (filtro).
Status de cada item e expiração: `docs/backend-dados.md`.

## API (`/v1`, JSON, erros `{ "error": { "code", "message" } }`)
**Sem auth**: `GET /v1/health`. **Com JWT do Cognito** (`Authorization: Bearer <access token>`): o resto.
- **Presets** (fonte da verdade na nuvem; o app mantém `presets.json` como cache e fila offline):
  - `GET /v1/presets?since=<ms>` → `{presets: [...], now}` (inclui apagados com `deleted: true` depois de `since`).
  - `PUT /v1/presets/{id}` corpo = preset; header `If-Match: <version>` (ausente = criar). Conflito → 409 com a versão atual.
    Servidor define `version` (+1) e `updatedAt`.
  - `DELETE /v1/presets/{id}` (com `If-Match`) → marca `deleted` (tombstone, apagado de vez após 30 dias via TTL).
- **Tomadas** (só as que o usuário escolher sincronizar):
  - `POST /v1/takes {id, title, syncJson, files: [{name, kind: "mix"|"m4a"|"video"|"dry"|"wav", size, contentType}]}` →
    `{uploads: [{name, url, headers}]}` (PUT assinado, 1 h; limites de tamanho/tipos vindos do SSM `takes/max_bytes`,
    `takes/allowed_kinds`, `takes/max_total_bytes` (soma por tomada, padrão 2 GiB); padrão: m4a + video, sem WAV cru).
    contentType fixo por kind (m4a `audio/mp4`, video `video/mp4`, wav/mix/dry `audio/wav`); `syncJson` ≤ 64 KB.
    Id já pronto → 409; id pendente → recomeça (apaga o que já subiu, URLs novas).
  - `POST /v1/takes/{id}/complete` (confere os objetos com HeadObject, tamanho igual → `ready`; senão 409 dizendo qual).
  - `GET /v1/takes` (mais recentes primeiro, sem `syncJson`), `GET /v1/takes/{id}` (com URLs GET assinadas, só se
    `ready`), `DELETE /v1/takes/{id}` (204 mesmo se não existe).
  - S3: `media-<conta>-<env>/takes/<id>/<name>`; privado, SSE-S3, bloqueio de acesso público, CORS não precisa (app nativo).
    Ciclo de vida: uploads incompletos abortados em 1 dia; `reports/` expira em 180 dias.
- **Posts no Instagram**:
  - `POST /v1/posts {takeId, file: "video", caption?, publishAt?}` → `caption` vazia = renderiza o modelo
    (SSM `instagram/caption_template`, `text/template` com delimitadores `[[ ]]`, porque o SSM recusa `{{`: `[[.Title]] [[.Timbre]] [[.Song]] [[.BPM]] [[.Date]]`
    + `instagram/hashtags`). `GET /v1/posts/preview-caption?takeId=` devolve a legenda renderizada para editar no app.
  - Sem `publishAt` → `queued` e invoca o worker na hora (Invoke assíncrono). Com `publishAt` → `scheduled`.
  - `GET /v1/posts`, `GET /v1/posts/{id}`, `DELETE /v1/posts/{id}` (cancela se `scheduled`).
  - Status: `queued → processing → published | failed` (`scheduled → queued` no horário; `canceled`).
- **Reporte de bugs e ideias de melhoria** (os dois viram issue; ideia = label `enhancement`, sem log/print por padrão):
  - `POST /v1/reports {kind: "bug"|"idea", title, description, app: {version, build}, device: {model, android},
    amp?: {model, firmware}, log?: string (≤ 200 KB), screenshot?: {contentType, size}}` → `{id, screenshotUpload?}`.
  - `POST /v1/reports/{id}/submit` → cria a issue → `{issueNumber, issueUrl}`.
  - Issue pública: título, descrição, versão do app/Android/modelo do celular/amp, labels `bug`|`enhancement` + `via-app`,
    e **só o ID do reporte** para log/print (privados no S3: `reports/<id>/log.txt`, `screenshot.png`).
    `katana-cli reports show <id>` baixa log e print; `katana-cli idea "texto"` / `katana-cli bug "texto"` registram pelo PC. Repositório/labels/modelo do corpo no SSM (`github/repo`,
    `github/labels_bug` / `github/labels_idea`, `github/issue_template`); token em SecureString `github/token` (fine-grained PAT só com Issues: write
    no repo). Limite: 20 reportes/dia (SSM `reports/daily_limit`).
  - **Implementado** (`internal/reports`, `internal/githubissues`, `cmd/katana-cli/cmd_reports.go`):
    - Item `REPORT#<id>` com `status` `draft|submitted`, `version`, `submittingUntil` (trava de 1 min contra dois /submit
      simultâneos → 409) e TTL de 180 dias (igual ao ciclo de vida de `reports/` no S3).
    - Limite diário conta os reportes **criados** no dia em America/Sao_Paulo; `reports/daily_limit` ≤ 0 = sem limite.
    - Bug exige `app.version` e `device.model` (a CLI manda `katana-cli` + `PC <so>/<arq>`); ideia aceita sem.
    - Corpo da issue: descrição + tabela (App, Android, Celular, Amp) + "Anexos privados: log ✓/— / print ✓/— — ID do
      reporte". Menções viram `@`+espaço de largura zero (não notificam); células sem `|`, quebras de linha nem crases,
      ≤ 80 caracteres. Nunca o log nem URL assinada. `github/issue_template` (text/template, campos de `reports.IssueData`:
      `.ID .Kind .Title .Description .App .Android .Device .Amp .HasLog .HasScreenshot`); inválido = usa o padrão.
    - Erro do GitHub → 502 `upstream` (trava solta, dá para repetir: `katana-cli reports submit <id>`); token/repo faltando → 500.
    - CLI: `bug "título" [--desc t] [--log arq]` (últimos 200 KB do log), `idea "título" [--desc t]`,
      `reports show <id> [--save pasta]` (padrão `reporte-<id>/`), `reports submit <id>`.
  - **Configuração manual (uma vez por ambiente; não executado)**:
    1. Token: GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate:
       Resource owner = `bartolek153`, Repository access = **Only select repositories** → `katana-editor`,
       Permissions → Repository → **Issues: Read and write** (o resto "No access"; Metadata: read entra sozinho),
       validade de até 1 ano (anotar para renovar). Gravar no SSM :
       ```
       aws ssm put-parameter --region us-east-1 --name /katana/dev/github/token --type SecureString \
         --value 'github_pat_...' --overwrite
       ```
       (repetir com `/katana/prod/...`; o valor vale em até 5 min, cache do `config.Params`). Evitar o token no
       histórico do shell: `--value "$(cat /caminho/token)"` ou começar a linha com espaço.
    2. Labels no repo (precisam existir antes; não contar com a API criando label que falta):
       ```
       gh label create bug --repo bartolek153/katana-editor --color d73a4a --description "Algo não funciona" --force
       gh label create enhancement --repo bartolek153/katana-editor --color a2eeef --description "Ideia de melhoria" --force
       gh label create via-app --repo bartolek153/katana-editor --color 1F6FEB --description "Enviado pelo app/CLI" --force
       ```

## Worker (Lambda `katana-worker-<env>`, timeout 900 s)
Eventos (JSON): `{type: "publish", postId}`, `{type: "refresh-ig-token"}`, `{type: "run-due"}`.
- **publish**: URL GET assinada do vídeo (2 h) → `POST /{ig-user-id}/media` (`media_type=REELS`, `video_url`, `caption`)
  → consultar `status_code` a cada 10 s até `FINISHED` (máx. 10 min; `ERROR`/`EXPIRED` = failed) → `media_publish` →
  `permalink`. Versão da Graph API, ig-user-id e token no SSM (`instagram/graph_version`, `instagram/user_id`,
  `instagram/token` SecureString). Idempotente: se o post já tem `igMediaId`, não publica de novo.
- **refresh-ig-token**: troca o token de longa duração (60 dias) por um novo e grava no SSM; roda a cada 7 dias.
- Cliente da Graph API atrás de interface + servidor falso (`httptest`) nos testes.

## Agendamento (EventBridge Scheduler)
- Post agendado cria um schedule único `at(yyyy-mm-ddThh:mm:ss)` (fuso `America/Sao_Paulo`, `ActionAfterCompletion=DELETE`)
  que invoca o worker com `{type: "publish", postId}`; cancelar = apagar o schedule. Grupo `katana-<env>`, role própria.
- Token do Instagram renovado por um schedule fixo `rate(7 days)` → `{type: "refresh-ig-token"}`.
- Worker também aceita `{type: "run-due"}` (publica posts `scheduled` atrasados, `queued` parados há 15 min e `processing`
  parados há 20 min) — chamado por um schedule fixo `rate(1 day)` como rede de segurança.
- Implementação (agente do Instagram, 08/12): `internal/instagram` (cliente da Graph API + `igtest`, Graph API falsa),
  `internal/posts` (rotas, legenda, worker; `aws.go` = Lambda Invoke `Event`, Scheduler, SSM PutParameter), `cmd/worker`,
  agendador criado à mão (docs/backend-deploy.md), CLI `katana-cli posts list|get|publish|cancel|caption`.
  - Schedule do post: nome `post-<id>`, `at(...)` na hora de São Paulo, `FlexibleTimeWindow OFF`, `ActionAfterCompletion
    DELETE`, alvo = `KATANA_WORKER_ARN` (variável de ambiente da Lambda), papel `KATANA_SCHEDULER_ROLE_ARN`.
  - `publishAt`: de 1 min a 75 dias à frente (senão 400). Falha ao invocar/agendar → post `failed` e 502 `upstream`.
  - Tomada para postar: `status = ready` e um arquivo `kind = video` (ou o `file` pedido, se for vídeo); senão 400.
  - Legenda: `[[.Title]]` (título da tomada ou `syncJson.title`), `[[.Timbre]]` (`syncJson.timbre.name`), `[[.Song]]`
    (`syncJson.song.title`), `[[.BPM]]` (`syncJson.bpm` ou `syncJson.song.bpm`; o app **não** manda BPM —
    decidido em 09/12 —, fica vazio e o modelo padrão não usa), `[[.Date]]` (dd/mm/aaaa de `syncJson.startedAt`, senão da tomada).
    Campos ausentes = texto vazio (`[[if .Song]]`). Modelo inválido → modelo padrão (log de aviso). Hashtags aceitam
    `a, b #c` → `#a #b #c`. Limite 2200 caracteres.
  - Idempotência do worker: `version` no item (escrita condicional). Já publicado/cancelado/`failed` → nada; `processing`
    recente → outra execução cuida; container de execução anterior é reaproveitado; o `igMediaId` é gravado logo depois do
    `media_publish`. Falha da publicação → `failed` + `error` e o worker devolve sucesso (sem repetição do Lambda).
  - `refresh-ig-token` grava `instagram/token` (SecureString, Overwrite) e `instagram/token_expires_at` (String, RFC 3339).

### Instagram: obter o ig user id e o token (passo a passo para o usuário)
**Confirmado em 10/12 (prod, Reel publicado):** apps da Meta criados em 2026 não têm mais a opção "API setup with
Instagram login" ("não está disponível para apps mais recentes"); só **Unified login**. O caminho que funcionou:
caso de uso do Instagram no app ligado a um portfólio empresarial → **usuário do sistema** com a conta do Instagram
atribuída como ativo → token do usuário do sistema (validade "Nunca"; permissões `instagram_basic`,
`instagram_content_publish`) → `instagram/api_host = graph.facebook.com`, `instagram/token` e `instagram/user_id`.
O id da conta vem de `GET /me/assigned_instagram_accounts?fields=id,username` (com esse token, `/me/accounts` volta
vazio porque não há Página). Sem `app_id`/`app_secret`: o `refresh-ig-token` só registra um aviso. Cuidado no console
do SSM: não colar aspas do terminal no valor (o id saiu como `'1784…'` e a Graph API recusou com erro 100/33); a
Lambda guarda os parâmetros por até 5 min, então uma correção só vale depois disso. As opções A e B abaixo valem para
apps antigos.

Requisito comum: conta do Instagram **profissional** (Criador de conteúdo ou Empresa — Configurações → Tipo de conta).
Um app da Meta em **modo de desenvolvimento** basta para publicar na própria conta (quem tem papel no app não precisa de
revisão do app). Criar em <https://developers.facebook.com/apps> → "Criar app" → caso de uso de Instagram.

**Opção A — Instagram API com Instagram Login** (`instagram/api_host = graph.instagram.com`; mais simples, sem Página):
1. No app: produto "Instagram" → "API setup with Instagram login". Em "Roles → Instagram testers" adicionar a conta e aceitar
   o convite no Instagram (Configurações → Apps e sites → Convites de testador).
2. Em "Generate access tokens", "Add account" com a conta e gerar o token (permissões `instagram_business_basic` e
   `instagram_business_content_publish`). Esse token já é de **longa duração** (60 dias).
3. O **ig user id** aparece ao lado da conta nessa tela; ou: `curl "https://graph.instagram.com/v23.0/me?fields=user_id,username&access_token=TOKEN"`
   (usar `user_id`).
4. Renovação: automática pelo worker (`refresh_access_token`, só precisa do próprio token; o token precisa ter > 24 h).

**Opção B — Instagram API com Facebook Login** (`instagram/api_host = graph.facebook.com`, padrão):
1. A conta do Instagram precisa estar ligada a uma **Página do Facebook** (Central de Contas / configurações da Página).
2. No app: produto "Facebook Login for Business"; no Graph API Explorer escolher o app, "Get User Access Token" com
   `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` (e `business_management` se a
   Página estiver num portfólio empresarial). Esse token é de **curta duração** (1–2 h).
3. Trocar por um de longa duração (60 dias):
   `curl "https://graph.facebook.com/v23.0/oauth/access_token?grant_type=fb_exchange_token&client_id=APP_ID&client_secret=APP_SECRET&fb_exchange_token=TOKEN_CURTO"`.
4. **ig user id**: `curl "https://graph.facebook.com/v23.0/me/accounts?fields=name,instagram_business_account&access_token=TOKEN"` →
   `instagram_business_account.id` da Página.
5. Renovação pelo worker: precisa de `instagram/app_id` (String) e `instagram/app_secret` (SecureString) no SSM. Sem eles o
   worker só registra um aviso (serve para token de **usuário do sistema** do Business Manager, que não expira).

Gravar no SSM (pelo console ou CLI, fora do git; `<env>` = dev ou prod):
```
aws ssm put-parameter --name /katana/<env>/instagram/user_id --type String --value IG_USER_ID
aws ssm put-parameter --name /katana/<env>/instagram/token --type SecureString --value TOKEN --overwrite
# só na opção B, para o worker renovar o token:
aws ssm put-parameter --name /katana/<env>/instagram/app_id --type String --value APP_ID
aws ssm put-parameter --name /katana/<env>/instagram/app_secret --type SecureString --value APP_SECRET
```
`instagram/api_host`, `instagram/graph_version`, `instagram/caption_template` e `instagram/hashtags` são parâmetros do SSM
(tabela em `docs/backend-deploy.md`). Teste: `katana-cli posts caption <takeId>` (só lê), depois `katana-cli posts publish <takeId>`.
Limites da Meta: 50 posts publicados por 24 h via API; vídeo do Reel 3 s–15 min, MP4/MOV H.264 + AAC, a URL do S3 precisa
continuar válida enquanto a Meta baixa o vídeo (2 h).

## CI/CD (GitHub Actions, autenticação na AWS por **OIDC**, sem chaves no repo)
- `backend-ci.yml` — `pull_request` para `master` com mudanças em `backend/**`: `gofmt`/`go vet`/`staticcheck`,
  `go test -race ./...`, build arm64, lint do OpenAPI.
- `backend-deploy.yml` — `push` na `master` (= PR mesclado): build arm64 → zip → `aws lambda update-function-code` nas duas Lambdas de prod (só o código) → smoke test
  (`GET /v1/health`). Proteção do ambiente `prod` no GitHub.
- Papel IAM do OIDC `katana-gha-deploy` (criado à mão; só o environment `prod`, que exige aprovação e aceita só a master; só UpdateFunctionCode nas duas Lambdas). Passo a passo em `docs/backend-deploy.md`.
- `landing.yml` — publica `landing/` no **GitHub Pages** (grátis) ao mudar a pasta.

## App (React Native) — `app/src/cloud/`
- `client.ts` (fetch + `Authorization: Bearer`, renova o token com o refresh token; tipos gerados do `openapi.yaml`).
- Conta: Configurações → Nuvem: "Entrar" (uma vez), estado da conexão, "Sair deste aparelho".
- Presets: sincroniza ao abrir e após mudanças (fila offline; conflito → mantém os dois, renomeando o local).
- Tomadas: "Enviar para a nuvem" na tomada (M4A/vídeo), progresso, marcador ☁ na lista.
- Instagram: na tomada com vídeo → "Publicar no Instagram" (legenda pré-preenchida, agora ou agendar).
- Reportar: Configurações → "Reportar bug / Sugerir ideia" (+ atalho segurando o logo): tipo, título, descrição, anexa versão, aparelho,
  amp, últimas linhas do log (anel em memória `src/cloud/logRing.ts`) e print da tela (`react-native-view-shot`).
- **Implementado (09/12, worktree do agente do app; compila e passa nos testes do PC, nada testado no celular nem contra o
  backend real)**:
  - `types.ts` (tipos escritos à mão do openapi.yaml), `client.ts` (`CloudClient`: Bearer, prazo de 20 s, `CloudError` com o
    `code` do ErrorBody ou `network`/`timeout`/`not_configured`/`not_signed_in`/`bad_response`; 401 `token_expired` →
    renova e repete 1 vez), `auth.ts` (`Auth`: troca do código com PKCE, renovação quando falta < 1 min — uma por vez —,
    refresh recusado = desconecta, `/oauth2/revoke` ao sair, sessão presa ao domínio|client id), `session.ts` (login
    gerenciado com `expo-auth-session` `AuthRequest` code + S256, scopes openid email profile, redirect `katana://auth`;
    tokens no `expo-secure-store` em 2 chaves; e-mail tirado do id token; estado da conta para a tela). Testes:
    `client.test.ts` (fetch falso).
  - Configuração em `prefs.json` (`cloud: {apiUrl, domain, clientId}`, padrão vazio = nuvem desligada), editável em
    Configurações → Nuvem. `app.json`: `scheme: "katana"` + plugins `expo-secure-store` e `expo-web-browser`.
  - Presets: `presetSync.ts` (lógica pura, testada com servidor falso em `presetSync.test.ts`) + `presetSyncService.ts`
    (`presets-sync.json` = `since`, versão conhecida por id e fila `put`/`delete`; rodada ao abrir a aba e 2 s depois de cada
    mudança; sem rede tenta de novo a cada 60 s). Regras: versão maior vence; conflito → ficam os dois (o local vira
    `<nome> (aqui)` com id novo — o nome tem 16 caracteres por causa do amp, por isso não "(este aparelho)"); apagado lá ×
    editado aqui = a edição volta (PUT com a versão do tombstone); apagado aqui × editado lá = a da nuvem volta. Primeira
    rodada sobe toda a biblioteca local.
  - Tomadas: `takeUpload.ts` (plano, `.sync.json` **sem BPM** e cortado para caber em 64 KB — sai o `log` do relógio, depois
    `speeds`, depois o patch do timbre) + `cloudTakes.ts` (exporta o M4A pelo `exportTake` do Studio, junta o `_video.mp4`,
    PUT com `File.createUploadTask` do expo-file-system 58 com progresso, `/complete`; enviadas em `cloud-takes.json`).
    Arquivos na nuvem: `audio.m4a` (kind m4a) e `video.mp4` (kind video); id = nome do WAV sem extensão.
  - Instagram: `posts.ts` (ISO com o fuso do aparelho, limites de 1 min a 75 dias) + janela da tomada (legenda do
    `preview-caption`, agora/agendar). Lista de posts em Configurações → Nuvem.
  - Reporte: `report.ts` (monta o `ReportInput`, log cortado em 200 KB pelo fim), `logRing.ts` (500 linhas, ligado em
    `index.ts` antes de tudo), `screenshot.ts` (print ao abrir as Configurações), `native.ts` (versão do app/Android/modelo;
    módulos nativos novos só carregados se existirem no APK). Atalho = segurar a engrenagem (o app não tem logo na tela).

## Divisão para os agentes (depois do esqueleto)
0. **Esqueleto (eu)**: `go.mod`, `config`, `store`/`blob` (interfaces + fakes), `httpapi`, `auth` (validação de JWT com JWKS falso nos testes), `openapi.yaml`,
   (infra base em Terraform — removida em 09/12). Compila e testa vazio.
1. **Presets + Cognito** (user pool, `katana-cli login`, backend de presets).
2. **Tomadas/S3** (backend + CLI `takes`).
3. **Instagram** (posts, worker, EventBridge Scheduler).
4. **Reportes → issues** (backend + CLI `reports show`).
5. **CI/CD + bootstrap OIDC + landing no Pages**.
6. **App** (`src/cloud/`, telas), depois que 1–4 estabilizarem a API.
Cada agente: worktree próprio, testes com os fakes, sem deploy; eu reviso, junto na master e faço o deploy em `dev`.
