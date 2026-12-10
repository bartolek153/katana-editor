# Backend: dados, status e expiração

Como o backend guarda as coisas (DynamoDB e S3), os status de cada item e quando cada um some.
Contrato da API: `backend/api/openapi.yaml`. Criação dos recursos: [backend-deploy.md](backend-deploy.md).

O app **nunca** fala com o DynamoDB nem tem credencial da AWS: tudo passa pela Lambda da API (JWT do Cognito). A única
coisa que o celular faz direto na AWS é subir/baixar arquivos no S3 por **URLs pré-assinadas** que a API gera (um
arquivo, prazo curto).

## DynamoDB: tabela única `katana-<ENV>`

Sob demanda, chaves `PK`/`SK` (string), TTL no atributo `expiresAt` (segundos). Um usuário só → `PK = USER`;
listagens são `Query` por prefixo de `SK` (sem índices, sem Scan). Escritas condicionais: "só se não existir" e
"só se `version` for igual" (controle otimista).

| Item | SK | Campos principais |
|---|---|---|
| Preset | `PRESET#<id>` | `name, tag, created, from?, dump, updatedAt, version, deleted` |
| Tomada | `TAKE#<id>` | `title, files[], status, syncJson, createdAt, updatedAt, version` |
| Post | `POST#<id>` | `takeId, file, caption, publishAt?, status, igContainerId?, igMediaId?, permalink?, error?, createdAt, updatedAt, version` |
| Reporte | `REPORT#<id>` | `kind (bug/idea), title, status, issueNumber?, issueUrl?, anexos, expiresAt` |

## Status

### Post (Instagram)

| Status | Significado | Entra quando |
|---|---|---|
| `queued` | na fila para publicar agora | `POST /v1/posts` sem `publishAt`: a API grava e chama o worker (Invoke assíncrono) |
| `scheduled` | agendado | `POST /v1/posts` com `publishAt`: a API grava e cria o schedule `post-<id>` no EventBridge Scheduler |
| `processing` | o worker está publicando | o worker pega o post (container → espera o processamento → `media_publish`) |
| `published` | publicado (final) | `media_publish` deu certo: grava `igMediaId` e depois `permalink` |
| `failed` | falhou (final) | ver abaixo; a mensagem fica em `error` |
| `canceled` | cancelado (final) | `DELETE /v1/posts/{id}`, só para `scheduled` (apaga o schedule); outros status → 409 |

```
queued ──────────────┐
                     ├─► processing ─► published
scheduled ──(hora)───┘        └──────► failed
    └──(DELETE)──► canceled
```

**Quando vira `failed`**: só o worker grava `failed`, no fim de uma tentativa de publicar (`internal/posts/worker.go`,
`Publish`), quando:
- o Instagram não está configurado no SSM (`instagram/token`, `instagram/user_id`);
- a tomada ou o vídeo pedido não existem mais;
- a Graph API recusa uma chamada (criar o container, publicar) — token inválido, permissão, vídeo fora das regras;
- o container volta `ERROR` ou `EXPIRED` ao processar o vídeo;
- o Instagram não termina de processar em **10 min** (consulta a cada 10 s).

Erro de infraestrutura (DynamoDB fora, conflito ao gravar) **não** vira `failed`: a execução termina com erro e o Lambda
tenta de novo (o evento assíncrono tem novas tentativas). `failed` é final: nada tenta de novo sozinho; para repetir,
crie outro post da mesma tomada.

**Recuperação (`run-due`, 1×/dia)** — publica o que ficou para trás:
- `scheduled` com `publishAt` já passado (o schedule falhou);
- `queued` há mais de **15 min** (o Invoke se perdeu);
- `processing` há mais de **20 min** (a execução morreu no meio).

O worker reaproveita um container ainda válido e nunca publica duas vezes (`igMediaId` é gravado logo após o
`media_publish`).

### Tomada

| Status | Significado |
|---|---|
| `pending` | criada (`POST /v1/takes`), URLs de upload entregues, arquivos ainda subindo |
| `ready` | `POST /v1/takes/{id}/complete` conferiu cada arquivo no S3 (existe e tem o tamanho declarado) |

Só tomada `ready` com vídeo pode virar post. Criar de novo uma tomada `pending` com o mesmo id recomeça o envio.

### Reporte

| Status | Significado |
|---|---|
| `draft` | criado, anexos (log/print) podendo subir |
| `submitted` | issue criada no GitHub (`issueNumber`, `issueUrl`) |

Limite: `reports/daily_limit` reportes em 24 h (padrão 20).

### Preset

Sem status; `deleted: true` = apagado (lápide, para outros aparelhos saberem pelo `?since=`). Atualizar uma lápide com a
versão dela traz o preset de volta.

## Expiração

| O quê | Onde | Quando some | Como |
|---|---|---|---|
| Preset apagado (lápide) | DynamoDB | 30 dias após apagar | TTL `expiresAt` |
| Reporte | DynamoDB | 180 dias após criar | TTL `expiresAt` |
| Log e print dos reportes (`reports/`) | S3 | 180 dias | ciclo de vida do bucket |
| Upload incompleto (multipart) | S3 | 1 dia | ciclo de vida do bucket |
| Presets ativos, tomadas, posts | DynamoDB/S3 | **nunca** (até apagar) | — |
| URLs de upload/download (tomadas, reportes) | — | 1 h | pré-assinatura |
| URL do vídeo entregue ao Instagram | — | 2 h | pré-assinatura |
| Posts agendados no Scheduler | EventBridge | logo depois de disparar | `ActionAfterCompletion = DELETE` |
| Token do Instagram (login do Instagram) | SSM | 60 dias, renovado toda semana pelo worker | `refresh-ig-token` |
| Token de usuário do sistema (Unified login) | SSM | não expira | — |
| Access/id token do Cognito | celular | 60 min (renovado com o refresh token) | — |
| Refresh token do Cognito | celular | 10 anos (ou ao Sair, que revoga) | — |

O TTL do DynamoDB apaga com atraso (até alguns dias); o código ignora itens vencidos ao ler. Tomadas `pending` que nunca
foram completadas e posts `failed`/`canceled` ficam na tabela até serem apagados (custo desprezível).
