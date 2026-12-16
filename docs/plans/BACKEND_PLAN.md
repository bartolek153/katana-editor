# Backend plan (Go + AWS): contract for parallel implementation

Decided on 08/12/2026. Portfolio project + personal use (one user). This file is the **contract**: each agent
implements its part without changing what is here; a contract change goes through me/the user and updates this file.

## Decisions
- **Go** (module `github.com/bartolek153/katana-editor/backend`, Go 1.27), Lambda `provided.al2023`, **arm64**, `bootstrap` binary.
- **Region us-east-1**, existing account. Goal: stay in the permanent free tier (Lambda 1M req, DynamoDB 25 GB,
  CloudWatch 5 GB); S3 paid from the 13th month (cents with M4A/MP4). **Budget alert** (AWS Budgets, US$ 1), created by hand.
- **No API Gateway**: Lambda **Function URL** (free), `AuthType NONE`; Go validates the Cognito JWT.
- **Manual infrastructure** (decided 09/12: Terraform was removed). Step-by-step guide and IAM policies in
  `docs/backend-deploy.md` and `docs/aws/`.
- **Cognito** (permanently free: 10,000 MAU on Lite/Essentials), login **once** per device, passwordless (see Authentication).
- **Everything configurable**: Lambda environment variables (resource names) + **SSM Parameter Store**
  (`/katana/<env>/...`, Standard = free; secrets as SecureString with the `aws/ssm` key, free). `internal/config` reads
  env + SSM once per container (cache with a 5 min TTL).
- Environments: only `prod` exists (a `dev` would be the same resources with another `<env>` suffix, same guide).
- **Public repo** (`bartolek153/katana-editor`): no secrets in git; issues are public → logs/screenshots stay in private S3.

## Layout
```
backend/
  go.mod
  cmd/api/          API Lambda (Function URL), also runs locally: `go run ./cmd/api -local :8080`
  cmd/worker/       async Lambda: publish to Instagram, refresh the token, scheduled tasks
  cmd/katana-cli/   PC CLI: login, authenticated calls, presets, posts, bug/idea
  internal/config/  env + SSM
  internal/auth/    Cognito JWT validation (cached JWKS), CLI login client (PKCE)
  internal/store/   DynamoDB (single table): interfaces + implementation + in-memory fake for tests
  internal/blob/    S3: signed URLs, copy, delete: interface + fake
  internal/httpapi/ router (Go 1.22+ net/http ServeMux), middlewares (auth, JSON log, errors, body limit)
  internal/presets/ internal/takes/ internal/posts/ internal/reports/ internal/instagram/ internal/githubissues/
  api/openapi.yaml  HTTP contract (source of truth for the routes below)
docs/aws/           IAM policies and S3 lifecycle as JSON (to create by hand)
.github/workflows/  backend-ci.yml (PR), backend-deploy.yml (push to master), landing.yml
landing/            published on GitHub Pages
app/src/cloud/      client in the app (sign-in, preset sync, take upload, posts, reports)
```
Lambda adapter: `github.com/aws/aws-lambda-go` + `github.com/awslabs/aws-lambda-go-api-proxy/httpadapter` (Function URL
payload v2) → the same `http.Handler` serves locally and on Lambda. AWS SDK Go v2.

## Authentication (Cognito)
- User pool `katana-<env>` (created by hand), **one user** (you), self sign-up off (`allow_admin_create_user_only`).
- **Passwordless login with passkey** (decided 08/12): **Essentials** tier + **managed login** (managed login v2) with
  `USER_AUTH`, factors `WEB_AUTHN` + `EMAIL_OTP` (`PASSWORD` also stays in the policy because Cognito requires it, but the
  user is created without an invitation/password). Cognito only registers a passkey for someone who already signed in:
  on the 1st access you sign in with the **email code** and managed login offers to create a passkey; afterwards it is
  just the fingerprint (on the PC: a passkey synced from Google Password Manager, or the phone via QR). Email from
  Cognito's default sender (low quota, enough). Login runs on a custom domain (`auth.<your domain>`, ACM certificate in
  us-east-1, CNAME at Cloudflare in "DNS only").
  It happens once per device; the **refresh token lasts 10 years** (Cognito's maximum) and is kept in
  `expo-secure-store` (app) or in `~/.config/katana/credentials` (0600, CLI). 1 h access/ID tokens renewed automatically.
- Public app client (no secret) with **PKCE**; the app opens Cognito's managed login (`expo-auth-session`, redirect
  `katana://auth`); the CLI opens the browser with redirect `http://localhost:<port>/callback` (`katana-cli login`).
- Backend: a Go middleware validates the **access token** (user pool JWKS cached, `iss`, `client_id`,
  `token_use=access`, expiry). No API Gateway. Routes without auth: only `GET /v1/health`.
- Revoking a device = `katana-cli logout` (revokes the refresh token at `/oauth2/revoke` and deletes the file). `--global`
  (GlobalSignOut) was left out: it needs the `aws.cognito.signin.user.admin` scope in the token, which the clients do not request.
- Deploy smoke test: only `GET /v1/health` (Cognito's M2M flow is billed; do not use it).

## DynamoDB: single table `katana-<env>` (on-demand; string PK/SK; TTL on `expiresAt`)
| Item | PK | SK | Notes |
|---|---|---|---|
| Preset | `USER` | `PRESET#<id>` | `name, tag, created, from?, dump, updatedAt, version, deleted` |
| Take | `USER` | `TAKE#<id>` | `title, files[], createdAt, status (pending/ready), syncJson` |
| Post | `USER` | `POST#<id>` | `takeId, file, caption, publishAt?, status, igContainerId?, igMediaId?, permalink?, error?` |
| Report | `USER` | `REPORT#<id>` | `kind, title, issueNumber?, issueUrl?, attachments[]` |
A single user → `PK=USER` and `Query` by SK prefix. Incremental listings use `updatedAt` (filter).
Status of each item and expiration: `docs/backend-data.md`.

## API (`/v1`, JSON, errors `{ "error": { "code", "message" } }`)
**No auth**: `GET /v1/health`. **With the Cognito JWT** (`Authorization: Bearer <access token>`): everything else.
- **Presets** (the cloud is the source of truth; the app keeps `presets.json` as a cache and offline queue):
  - `GET /v1/presets?since=<ms>` → `{presets: [...], now}` (includes deleted ones with `deleted: true` after `since`).
  - `PUT /v1/presets/{id}` body = preset; header `If-Match: <version>` (absent = create). Conflict → 409 with the current
    version. The server sets `version` (+1) and `updatedAt`.
  - `DELETE /v1/presets/{id}` (with `If-Match`) → marks `deleted` (tombstone, deleted for good after 30 days via TTL).
- **Takes** (only the ones the user chooses to sync):
  - `POST /v1/takes {id, title, syncJson, files: [{name, kind: "mix"|"m4a"|"video"|"dry"|"wav", size, contentType}]}` →
    `{uploads: [{name, url, headers}]}` (signed PUT, 1 h; size/type limits from SSM `takes/max_bytes`,
    `takes/allowed_kinds`, `takes/max_total_bytes` (sum per take, default 2 GiB); default: m4a + video, no raw WAV).
    Fixed contentType per kind (m4a `audio/mp4`, video `video/mp4`, wav/mix/dry `audio/wav`); `syncJson` ≤ 64 KB.
    Id already ready → 409; pending id → starts over (deletes what was uploaded, new URLs).
  - `POST /v1/takes/{id}/complete` (checks the objects with HeadObject, same size → `ready`; otherwise 409 saying which).
  - `GET /v1/takes` (newest first, without `syncJson`), `GET /v1/takes/{id}` (with signed GET URLs, only if `ready`),
    `DELETE /v1/takes/{id}` (204 even if it does not exist).
  - S3: `<bucket>/takes/<id>/<name>`; private, SSE-S3, public access blocked, no CORS needed (native app).
    Lifecycle: incomplete uploads aborted after 1 day; `reports/` expires after 180 days.
- **Instagram posts**:
  - `POST /v1/posts {takeId, file: "video", caption?, publishAt?}` → empty `caption` = render the template (SSM
    `instagram/caption_template`, `text/template` with `[[ ]]` delimiters because SSM rejects `{{`:
    `[[.Title]] [[.Timbre]] [[.Song]] [[.BPM]] [[.Date]]` + `instagram/hashtags`).
    `GET /v1/posts/preview-caption?takeId=` returns the rendered caption to edit in the app.
  - No `publishAt` → `queued` and invokes the worker right away (async Invoke). With `publishAt` → `scheduled`.
  - `GET /v1/posts`, `GET /v1/posts/{id}`, `DELETE /v1/posts/{id}` (cancels if `scheduled`).
  - Status: `queued → processing → published | failed` (`scheduled → processing` at the time; `canceled`).
- **Bug reports and improvement ideas** (both become issues; idea = label `enhancement`, no log/screenshot by default):
  - `POST /v1/reports {kind: "bug"|"idea", title, description, app: {version, build}, device: {model, android},
    amp?: {model, firmware}, log?: string (≤ 200 KB), screenshot?: {contentType, size}}` → `{id, screenshotUpload?}`.
  - `POST /v1/reports/{id}/submit` → creates the issue → `{issueNumber, issueUrl}`.
  - Public issue: title, description, app version/Android/phone model/amp, labels `bug`|`enhancement` + `via-app`, and
    **only the report ID** for the log/screenshot (private in S3: `reports/<id>/log.txt`, `screenshot.png`).
    `katana-cli reports show <id>` downloads log and screenshot; `katana-cli idea "text"` / `katana-cli bug "text"`
    report from the PC. Repository/labels/body template in SSM (`github/repo`, `github/labels_bug` /
    `github/labels_idea`, `github/issue_template`); token as SecureString `github/token` (fine-grained PAT with only
    Issues: write on the repo). Limit: 20 reports/day (SSM `reports/daily_limit`).
  - **Implemented** (`internal/reports`, `internal/githubissues`, `cmd/katana-cli/cmd_reports.go`):
    - Item `REPORT#<id>` with `status` `draft|submitted`, `version`, `submittingUntil` (1 min lock against two
      simultaneous /submit → 409) and a 180-day TTL (same as the `reports/` lifecycle in S3).
    - The daily limit counts reports **created** that day in America/Sao_Paulo; `reports/daily_limit` ≤ 0 = no limit.
    - A bug requires `app.version` and `device.model` (the CLI sends `katana-cli` + `PC <os>/<arch>`); an idea accepts
      neither.
    - Issue body: description + table (App, Android, Phone, Amp) + "Private attachments: log ✓/— / screenshot ✓/— —
      report ID". Mentions become `@` + zero-width space (no notification); cells without `|`, line breaks or
      backticks, ≤ 80 characters. Never the log nor a signed URL. `github/issue_template` (text/template, fields of
      `reports.IssueData`: `.ID .Kind .Title .Description .App .Android .Device .Amp .HasLog .HasScreenshot`); invalid =
      uses the default.
    - GitHub error → 502 `upstream` (lock released, can be retried: `katana-cli reports submit <id>`); missing
      token/repo → 500.
    - CLI: `bug "title" [--desc t] [--log file]` (last 200 KB of the log), `idea "title" [--desc t]`,
      `reports show <id> [--save folder]` (default `reporte-<id>/`), `reports submit <id>`.
  - **Manual setup (once per environment)**:
    1. Token: GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate:
       Resource owner = `bartolek153`, Repository access = **Only select repositories** → `katana-editor`,
       Permissions → Repository → **Issues: Read and write** (everything else "No access"; Metadata: read comes along),
       validity up to 1 year (write it down to renew). Store in SSM:
       ```
       aws ssm put-parameter --region us-east-1 --name /katana/prod/github/token --type SecureString \
         --value 'github_pat_...' --overwrite
       ```
       (the value applies within 5 min, `config.Params` cache). Keep the token out of shell history:
       `--value "$(cat /path/token)"` or start the line with a space.
    2. Labels in the repo (they must exist beforehand; do not count on the API creating a missing label):
       ```
       gh label create bug --repo bartolek153/katana-editor --color d73a4a --description "Something isn't working" --force
       gh label create enhancement --repo bartolek153/katana-editor --color a2eeef --description "Improvement idea" --force
       gh label create via-app --repo bartolek153/katana-editor --color 1F6FEB --description "Sent from the app/CLI" --force
       ```

## Worker (Lambda `katana-<env>-worker`, timeout up to 900 s)
Events (JSON): `{type: "publish", postId}`, `{type: "refresh-ig-token"}`, `{type: "run-due"}`.
- **publish**: signed GET URL of the video (2 h) → `POST /{ig-user-id}/media` (`media_type=REELS`, `video_url`, `caption`)
  → poll `status_code` every 10 s until `FINISHED` (max 10 min; `ERROR`/`EXPIRED` = failed) → `media_publish` →
  `permalink`. Graph API version, ig-user-id and token in SSM (`instagram/graph_version`, `instagram/user_id`,
  `instagram/token` SecureString). Idempotent: if the post already has an `igMediaId`, it does not publish again.
- **refresh-ig-token**: exchanges the long-lived token (60 days) for a new one and stores it in SSM; runs every 7 days.
- Graph API client behind an interface + a fake server (`httptest`) in the tests.

## Scheduling (EventBridge Scheduler)
- A scheduled post creates a one-off schedule `at(yyyy-mm-ddThh:mm:ss)` (time zone `America/Sao_Paulo`,
  `ActionAfterCompletion=DELETE`) that invokes the worker with `{type: "publish", postId}`; canceling = deleting the
  schedule. Group `katana-<env>`, its own role.
- The Instagram token is refreshed by a fixed `rate(7 days)` schedule → `{type: "refresh-ig-token"}`.
- The worker also accepts `{type: "run-due"}` (publishes overdue `scheduled` posts, `queued` stuck for 15 min and
  `processing` stuck for 20 min), called by a fixed `rate(1 day)` schedule as a safety net.
- Implementation (Instagram agent, 08/12): `internal/instagram` (Graph API client + `igtest`, a fake Graph API),
  `internal/posts` (routes, caption, worker; `aws.go` = Lambda Invoke `Event`, Scheduler, SSM PutParameter), `cmd/worker`,
  scheduler created by hand (docs/backend-deploy.md), CLI `katana-cli posts list|get|publish|cancel|caption`.
  - Post schedule: name `post-<id>`, `at(...)` in São Paulo time, `FlexibleTimeWindow OFF`, `ActionAfterCompletion
    DELETE`, target = `KATANA_WORKER_ARN` (Lambda environment variable), role `KATANA_SCHEDULER_ROLE_ARN`.
  - `publishAt`: from 1 min to 75 days ahead (otherwise 400). Failure to invoke/schedule → post `failed` and 502 `upstream`.
  - Take to post: `status = ready` and a file with `kind = video` (or the requested `file`, if it is a video); otherwise 400.
  - Caption: `[[.Title]]` (take title or `syncJson.title`), `[[.Timbre]]` (`syncJson.timbre.name`), `[[.Song]]`
    (`syncJson.song.title`), `[[.BPM]]` (`syncJson.bpm` or `syncJson.song.bpm`; the app does **not** send BPM, decided
    09/12, so it stays empty and the default template does not use it), `[[.Date]]` (dd/mm/yyyy from
    `syncJson.startedAt`, otherwise from the take). Missing fields = empty text (`[[if .Song]]`). Invalid template →
    default template (warning logged). Hashtags accept `a, b #c` → `#a #b #c`. Limit 2200 characters.
  - Worker idempotency: `version` on the item (conditional write). Already published/canceled/`failed` → nothing; recent
    `processing` → another run is handling it; a container from an earlier run is reused; `igMediaId` is stored right
    after `media_publish`. Publish failure → `failed` + `error` and the worker returns success (no Lambda retry).
  - `refresh-ig-token` writes `instagram/token` (SecureString, Overwrite) and `instagram/token_expires_at` (String, RFC 3339).

### Instagram: getting the ig user id and the token (step by step)
**Confirmed on 10/12 (prod, Reel published):** Meta apps created in 2026 no longer have the "API setup with Instagram
login" option ("not available for newer apps"); only **Unified login**. The path that worked: the app's Instagram use
case linked to a business portfolio → a **system user** with the Instagram account assigned as an asset → system user
token (validity "Never"; permissions `instagram_basic`, `instagram_content_publish`) → `instagram/api_host =
graph.facebook.com`, `instagram/token` and `instagram/user_id`. The account id comes from
`GET /me/assigned_instagram_accounts?fields=id,username` (with that token, `/me/accounts` is empty because there is no
Page). No `app_id`/`app_secret`: `refresh-ig-token` only logs a warning. Careful in the SSM console: do not paste quotes
from the terminal into the value (the id came out as `'1784…'` and the Graph API refused it with error 100/33); the
Lambda caches parameters for up to 5 min, so a fix only applies after that. Options A and B below apply to older apps.

Common requirement: a **professional** Instagram account (Creator or Business: Settings → Account type). A Meta app in
**development mode** is enough to publish to your own account (people with a role in the app do not need app review).
Create it at <https://developers.facebook.com/apps> → "Create app" → Instagram use case.

**Option A: Instagram API with Instagram Login** (`instagram/api_host = graph.instagram.com`; simpler, no Page):
1. In the app: "Instagram" product → "API setup with Instagram login". Under "Roles → Instagram testers" add the
   account and accept the invitation on Instagram (Settings → Apps and websites → Tester invites).
2. Under "Generate access tokens", "Add account" with the account and generate the token (permissions
   `instagram_business_basic` and `instagram_business_content_publish`). That token is already **long-lived** (60 days).
3. The **ig user id** shows next to the account on that screen; or:
   `curl "https://graph.instagram.com/v23.0/me?fields=user_id,username&access_token=TOKEN"` (use `user_id`).
4. Refresh: automatic by the worker (`refresh_access_token`, needs only the token itself; the token must be > 24 h old).

**Option B: Instagram API with Facebook Login** (`instagram/api_host = graph.facebook.com`, default):
1. The Instagram account must be linked to a **Facebook Page** (Accounts Center / the Page's settings).
2. In the app: "Facebook Login for Business" product; in the Graph API Explorer pick the app, "Get User Access Token"
   with `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` (and
   `business_management` if the Page is in a business portfolio). That token is **short-lived** (1–2 h).
3. Exchange it for a long-lived one (60 days):
   `curl "https://graph.facebook.com/v23.0/oauth/access_token?grant_type=fb_exchange_token&client_id=APP_ID&client_secret=APP_SECRET&fb_exchange_token=SHORT_TOKEN"`.
4. **ig user id**: `curl "https://graph.facebook.com/v23.0/me/accounts?fields=name,instagram_business_account&access_token=TOKEN"` →
   the Page's `instagram_business_account.id`.
5. Refresh by the worker: needs `instagram/app_id` (String) and `instagram/app_secret` (SecureString) in SSM. Without
   them the worker only logs a warning (fine for a Business Manager **system user** token, which does not expire).

Store in SSM (console or CLI, outside git):
```
aws ssm put-parameter --name /katana/prod/instagram/user_id --type String --value IG_USER_ID
aws ssm put-parameter --name /katana/prod/instagram/token --type SecureString --value TOKEN --overwrite
# option B only, so the worker can refresh the token:
aws ssm put-parameter --name /katana/prod/instagram/app_id --type String --value APP_ID
aws ssm put-parameter --name /katana/prod/instagram/app_secret --type SecureString --value APP_SECRET
```
`instagram/api_host`, `instagram/graph_version`, `instagram/caption_template` and `instagram/hashtags` are SSM
parameters (table in `docs/backend-deploy.md`). Test: `katana-cli posts caption <takeId>` (read-only), then
`katana-cli posts publish <takeId>`. Meta's limits: 50 posts published per 24 h via the API; Reel video 3 s–15 min,
MP4/MOV H.264 + AAC; the S3 URL must stay valid while Meta downloads the video (2 h).

## CI/CD (GitHub Actions, AWS auth via **OIDC**, no keys in the repo)
- `backend-ci.yml`: `pull_request` to `master` with changes in `backend/**`: `gofmt`/`go vet`/`staticcheck`,
  `go test -race ./...`, arm64 build, OpenAPI lint. Not required for merging.
- `backend-deploy.yml`: `push` to `master` (= merged PR): arm64 build → zip → `aws lambda update-function-code` on both
  prod Lambdas (code only) → smoke test (`GET /v1/health`). Protection of the `prod` environment on GitHub.
- OIDC IAM role `katana-gha-deploy` (created by hand; only the `prod` environment, which requires approval and only
  accepts master; only UpdateFunctionCode on the two Lambdas). Step by step in `docs/backend-deploy.md`.
- `landing.yml`: publishes `landing/` on **GitHub Pages** (free) when the folder changes.

## App (React Native): `app/src/cloud/`
- `client.ts` (fetch + `Authorization: Bearer`, renews the token with the refresh token; types from `openapi.yaml`).
- Account: Settings → Cloud: "Sign in" (once), connection state, "Sign out of this device".
- Presets: syncs on open and after changes (offline queue; conflict → keeps both, renaming the local one).
- Takes: "Send to the cloud" on the take (M4A/video), progress, ☁ marker in the list.
- Instagram: on a take with video → "Publish to Instagram" (pre-filled caption, now or scheduled).
- Report: Settings → "Report a bug / Suggest an idea" (+ shortcut by long pressing the gear): type, title,
  description, attaches version, device, amp, last lines of the log (in-memory ring `src/cloud/logRing.ts`) and a
  screenshot (`react-native-view-shot`).
- **Implemented (09/12; builds and passes the PC tests, not yet tested on the phone)**:
  - `types.ts` (types hand-written from openapi.yaml), `client.ts` (`CloudClient`: Bearer, 20 s timeout, `CloudError`
    with the ErrorBody `code` or `network`/`timeout`/`not_configured`/`not_signed_in`/`bad_response`; 401
    `token_expired` → renews and retries once), `auth.ts` (`Auth`: PKCE code exchange, renewal when < 1 min is left, one
    at a time, refused refresh = signed out, `/oauth2/revoke` on sign-out, session tied to domain|client id),
    `session.ts` (managed login with `expo-auth-session` `AuthRequest` code + S256, scopes openid email profile,
    redirect `katana://auth`; tokens in `expo-secure-store` under 2 keys; email taken from the id token; account state
    for the screen). Tests: `client.test.ts` (fake fetch).
  - Configuration in `prefs.json` (`cloud: {apiUrl, domain, clientId}`, empty by default = cloud off), editable in
    Settings → Cloud. `app.json`: `scheme: "katana"` + the `expo-secure-store` and `expo-web-browser` plugins.
  - Presets: `presetSync.ts` (pure logic, tested with a fake server in `presetSync.test.ts`) + `presetSyncService.ts`
    (`presets-sync.json` = `since`, known version per id and a `put`/`delete` queue; runs when the tab opens and 2 s
    after each change; without network retries every 60 s). Rules: the higher version wins; conflict → both are kept
    (the local one becomes `<name> (aqui)` with a new id; names have 16 characters because of the amp); deleted there
    × edited here = the edit comes back (PUT with the tombstone's version); deleted here × edited there = the cloud's
    comes back. The first run uploads the whole local library.
  - Takes: `takeUpload.ts` (plan, `.sync.json` **without BPM** and trimmed to fit 64 KB: first the clock `log` goes,
    then `speeds`, then the tone patch) + `cloudTakes.ts` (exports the M4A through Studio's `exportTake`, adds the
    `_video.mp4`, PUT with expo-file-system 58's `File.createUploadTask` with progress, `/complete`; uploaded ones in
    `cloud-takes.json`). Files in the cloud: `audio.m4a` (kind m4a) and `video.mp4` (kind video); id = the WAV's name
    without extension.
  - Instagram: `posts.ts` (ISO with the device's time zone, limits of 1 min to 75 days) + the take's sheet (caption from
    `preview-caption`, now/schedule). List of posts in Settings → Cloud.
  - Report: `report.ts` (builds the `ReportInput`, log trimmed to 200 KB from the end), `logRing.ts` (500 lines, hooked
    in `index.ts` before anything else), `screenshot.ts` (screenshot when Settings opens), `native.ts` (app/Android
    version, model; new native modules only loaded if present in the APK). Shortcut = long press the gear (the app has
    no logo on screen).

## Split among agents (after the skeleton)
0. **Skeleton (me)**: `go.mod`, `config`, `store`/`blob` (interfaces + fakes), `httpapi`, `auth` (JWT validation with a
   fake JWKS in tests), `openapi.yaml` (base infra in Terraform, removed on 09/12). Builds and tests empty.
1. **Presets + Cognito** (user pool, `katana-cli login`, presets backend).
2. **Takes/S3** (backend + `takes` CLI).
3. **Instagram** (posts, worker, EventBridge Scheduler).
4. **Reports → issues** (backend + `reports show` CLI).
5. **CI/CD + OIDC bootstrap + landing on Pages**.
6. **App** (`src/cloud/`, screens), once 1–4 stabilized the API.
Each agent: its own worktree, tests with the fakes, no deploy; I review, merge into master and deploy.
