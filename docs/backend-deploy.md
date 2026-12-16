# Step by step: creating the backend on AWS (by hand) and wiring up GitHub Actions

No Terraform, by choice: you create the resources by hand, with the **AWS CLI** (commands below, ready to copy and
paste) or in the **console** (each step says what to tick). GitHub Actions only tests (on PRs) and **updates the
code** of Lambdas that already exist (on merge to master).

Files used: `docs/aws/*.json` (IAM policies and S3 lifecycle, with `<ACCOUNT>` and `<ENV>` to replace).
Region: **us-east-1**. There is a single environment, `prod`.

![AWS architecture](../assets/architecture.drawio.png)

```mermaid
flowchart LR
  App[App / katana-cli] -->|Cognito JWT| URL[Function URL]
  URL --> API[Lambda katana-ENV-api]
  API --> DDB[(DynamoDB katana-ENV)]
  API --> S3[(S3 katana-ENV-media-ACCOUNT)]
  API --> SSM[SSM /katana/ENV/]
  API -->|async Invoke| W[Lambda katana-ENV-worker]
  API -->|creates the post schedule| SCH[EventBridge Scheduler]
  SCH --> W
  W --> IG[Instagram Graph API]
  API --> GH[GitHub Issues]
  GHA[GitHub Actions] -->|OIDC, UpdateFunctionCode| API
  GHA --> W
```

---

## Step 0. Prepare the terminal

From the project root, with the AWS CLI signed in (`aws sts get-caller-identity` works):

```sh
export AWS_REGION=us-east-1
export ENV=prod
export ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
export EMAIL='you@example.com'                 # Cognito login and budget alert (does not go into git)
export NAME=katana-$ENV
export BUCKET=$NAME-media-$ACCOUNT

# Copies of the JSONs in docs/aws with <ACCOUNT> and <ENV> replaced (outside the repo):
mkdir -p /tmp/katana-aws
for f in docs/aws/*.json; do sed "s/<ACCOUNT>/$ACCOUNT/g; s/<ENV>/$ENV/g" "$f" > /tmp/katana-aws/$(basename "$f"); done
```

In zsh, write `${ACCOUNT}:` (with braces) before a colon: `$ACCOUNT:r` would be read as a modifier.

## Step 1. Build

```sh
make -C backend dist     # backend/dist/api.zip and backend/dist/worker.zip (Linux arm64)
make -C backend cli      # backend/bin/katana-cli
```

## Step 2. DynamoDB (single table)

```sh
aws dynamodb create-table --table-name $NAME \
  --attribute-definitions AttributeName=PK,AttributeType=S AttributeName=SK,AttributeType=S \
  --key-schema AttributeName=PK,KeyType=HASH AttributeName=SK,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST
aws dynamodb wait table-exists --table-name $NAME
aws dynamodb update-time-to-live --table-name $NAME \
  --time-to-live-specification Enabled=true,AttributeName=expiresAt
aws dynamodb update-table --table-name $NAME --deletion-protection-enabled
```
Console: DynamoDB → Create table → partition key `PK` (String), sort key `SK` (String), **on-demand** capacity; then
Additional settings → TTL → attribute `expiresAt`, and turn on deletion protection.

## Step 3. S3 (media, private)

```sh
aws s3api create-bucket --bucket $BUCKET
aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket $BUCKET \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-lifecycle-configuration --bucket $BUCKET \
  --lifecycle-configuration file:///tmp/katana-aws/s3-lifecycle.json
```
SSE-S3 encryption is already the default. No CORS (the app is native). The lifecycle aborts incomplete uploads after
1 day and deletes `reports/` (report logs and screenshots) after 180 days. If the console gives the bucket a
different name (it may add a suffix), use that name in `BUCKET` and in the IAM policy.

## Step 4. Cognito (passwordless login)

I recommend the **console** for Cognito (the passkey and managed-login options are clearer there); the equivalent
commands follow.

**Console:** Cognito → Create user pool:
1. Application: "Mobile app"; name `katana-prod`. Sign-in options: **Email**. Self-registration: **off**. Pricing
   tier: **Essentials**.
2. In Authentication → Sign-in methods → *Choice-based sign-in*: tick **Email one-time password (Email OTP)** and
   **Passkey** (if the console requires password, leave it ticked too; nobody gets a password). Passkey: user
   verification **required**; relying party = the domain from item 3.
3. Domain → a **custom domain** (e.g. `auth.example.com`, with an ACM certificate in us-east-1 and a CNAME to the
   CloudFront target Cognito shows; at Cloudflare use "DNS only") or a **Cognito domain** with prefix
   `katana-prod-<ACCOUNT>`, and **managed login** (the new version). Style: default.
4. App clients → create **two** **public** clients (no secret):
   - `app`: callback URL `katana://auth`
   - `cli`: callback URL `http://localhost:53682/callback`

   On both: OAuth **authorization code** (PKCE), scopes `openid`, `email`, `profile`; Cognito as the only provider;
   flows `ALLOW_USER_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`; validity: access and id **60 min**, refresh **3650 days**,
   authentication session **10 min**; token revocation **on**; prevent user existence errors **on**.
   Each client needs a **managed login branding** (Branding → create with the defaults), otherwise the login page
   says "Login pages unavailable".
5. Users → Create user: your email, **mark email as verified**, **do not send an invitation**, no password.

**Equivalent CLI:**
```sh
POOL=$(aws cognito-idp create-user-pool --pool-name $NAME --user-pool-tier ESSENTIALS \
  --username-attributes email --auto-verified-attributes email \
  --username-configuration CaseSensitive=false \
  --admin-create-user-config AllowAdminCreateUserOnly=true \
  --policies 'SignInPolicy={AllowedFirstAuthFactors=[PASSWORD,EMAIL_OTP,WEB_AUTHN]}' \
  --account-recovery-setting 'RecoveryMechanisms=[{Name=verified_email,Priority=1}]' \
  --query UserPool.Id --output text); echo $POOL

aws cognito-idp create-user-pool-domain --user-pool-id $POOL --domain $NAME-$ACCOUNT --managed-login-version 2
export DOMAIN=$NAME-$ACCOUNT.auth.$AWS_REGION.amazoncognito.com

aws cognito-idp set-user-pool-mfa-config --user-pool-id $POOL \
  --web-authn-configuration RelyingPartyId=$DOMAIN,UserVerification=required

client() {  # $1 = name, $2 = callback URL
  aws cognito-idp create-user-pool-client --user-pool-id $POOL --client-name "$1" --no-generate-secret \
    --allowed-o-auth-flows-user-pool-client --allowed-o-auth-flows code \
    --allowed-o-auth-scopes openid email profile --supported-identity-providers COGNITO \
    --callback-urls "$2" --explicit-auth-flows ALLOW_USER_AUTH ALLOW_REFRESH_TOKEN_AUTH \
    --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 3650 \
    --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
    --auth-session-validity 10 --enable-token-revocation --prevent-user-existence-errors ENABLED \
    --query UserPoolClient.ClientId --output text
}
APP_CLIENT=$(client app katana://auth); CLI_CLIENT=$(client cli http://localhost:53682/callback)
echo $APP_CLIENT $CLI_CLIENT

for c in $APP_CLIENT $CLI_CLIENT; do
  aws cognito-idp create-managed-login-branding --user-pool-id $POOL --client-id $c --use-cognito-provided-values
done

aws cognito-idp admin-create-user --user-pool-id $POOL --username "$EMAIL" \
  --user-attributes Name=email,Value="$EMAIL" Name=email_verified,Value=true --message-action SUPPRESS
```
Write down `POOL`, `APP_CLIENT`, `CLI_CLIENT` and `DOMAIN` (they go to the Lambdas, the app and the CLI).

Common problems on the first login:
- `invalid_scope`: the client is missing `openid email profile`. When updating a client with
  `update-user-pool-client`, pass **every** setting again (fields left out are reset).
- "Login pages unavailable": the client has no managed login branding (see above).
- The custom domain does not resolve: the CNAME is missing or a resolver cached the earlier failure (try another
  DNS such as 1.1.1.1, or wait).

## Step 5. IAM (roles)

```sh
# Role for the Lambdas (API and worker)
aws iam create-role --role-name $NAME-app --assume-role-policy-document file:///tmp/katana-aws/lambda-trust.json
aws iam put-role-policy --role-name $NAME-app --policy-name app --policy-document file:///tmp/katana-aws/lambda-app-policy.json
aws iam attach-role-policy --role-name $NAME-app \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

# Role that EventBridge Scheduler assumes to call the worker
aws iam create-role --role-name $NAME-scheduler --assume-role-policy-document file:///tmp/katana-aws/scheduler-trust.json
aws iam put-role-policy --role-name $NAME-scheduler --policy-name invoke-worker --policy-document file:///tmp/katana-aws/scheduler-policy.json
```
Console: IAM → Roles → Create role → "Custom trust policy" (paste the `*-trust.json`) → then Add permissions → Create
inline policy (paste the `*-policy.json`).

## Step 6. SSM Parameter Store (configuration)

```sh
p() { aws ssm put-parameter --overwrite --name "/katana/$ENV/$1" --type "${3:-String}" --value "$2" >/dev/null && echo "ok $1"; }
p takes/max_bytes          524288000
p takes/allowed_kinds      m4a,video
p reports/daily_limit      20
p github/repo              bartolek153/katana-editor
p github/labels_bug        bug,via-app
p github/labels_idea       enhancement,via-app
p instagram/graph_version  v23.0
p instagram/api_host       graph.facebook.com        # or graph.instagram.com (Instagram login)
p instagram/hashtags       '#bosskatana #katanagen3 #guitarra #guitar'
p instagram/caption_template "$(printf '%s\n' '[[.Title]][[if .Song]] · [[.Song]][[end]]' '[[- if .Timbre]]' 'Timbre: [[.Timbre]][[end]]' 'Gravado em [[.Date]] com o BOSS Katana Gen 3 e o Katana Editor.')"
```
The templates (`instagram/caption_template`, `github/issue_template`) use **`[[ ]]`** instead of Go's `{{ }}`
(`[[.Title]]`, `[[if .Song]]…[[end]]`): Parameter Store rejects values containing `{{`. `caption_template` is
optional; without it the code's default template is used. Store plain values: quotes typed into a value are kept as
part of it.

Later, when you have them (the backend works without them; only issues/Instagram stay off):
```sh
p github/token      '<fine-grained PAT: this repo only, Issues: Read and write>' SecureString
p instagram/user_id '<Instagram account id>'
p instagram/token   '<long-lived token>' SecureString
```
How to get the PAT and the Instagram token: `docs/plans/BACKEND_PLAN.md` (sections on reports and on the Instagram
token). For new Meta apps (Unified login only), use a **system user** token from Meta Business (it does not expire)
with `api_host = graph.facebook.com`, and take the account id from `/me/assigned_instagram_accounts`. Repo labels:
`gh label create via-app --color 5319e7` (`bug` and `enhancement` exist by default).
The Lambda re-reads SSM every ~5 min, so a changed value can take that long to apply.

## Step 7. Lambdas and Function URL

```sh
ROLE_ARN=arn:aws:iam::${ACCOUNT}:role/$NAME-app
VARS="Variables={KATANA_ENV=$ENV,KATANA_TABLE=$NAME,KATANA_MEDIA_BUCKET=$BUCKET,KATANA_PARAM_PREFIX=/katana/$ENV/,\
KATANA_WORKER_FUNCTION=$NAME-worker,KATANA_WORKER_ARN=arn:aws:lambda:$AWS_REGION:${ACCOUNT}:function:$NAME-worker,\
KATANA_USER_POOL_ID=$POOL,KATANA_APP_CLIENT_IDS=$APP_CLIENT\,$CLI_CLIENT,\
KATANA_SCHEDULER_GROUP=$NAME,KATANA_SCHEDULER_ROLE_ARN=arn:aws:iam::${ACCOUNT}:role/$NAME-scheduler}"

for fn in api worker; do
  aws logs create-log-group --log-group-name /aws/lambda/$NAME-$fn
  aws logs put-retention-policy --log-group-name /aws/lambda/$NAME-$fn --retention-in-days 14
done

aws lambda create-function --function-name $NAME-api --runtime provided.al2023 --architectures arm64 \
  --handler bootstrap --role $ROLE_ARN --zip-file fileb://backend/dist/api.zip \
  --memory-size 256 --timeout 15 --environment "$VARS"
aws lambda create-function --function-name $NAME-worker --runtime provided.al2023 --architectures arm64 \
  --handler bootstrap --role $ROLE_ARN --zip-file fileb://backend/dist/worker.zip \
  --memory-size 256 --timeout 900 --environment "$VARS"

# Public API URL (authentication is the Cognito JWT, validated in Go)
aws lambda create-function-url-config --function-name $NAME-api --auth-type NONE
aws lambda add-permission --function-name $NAME-api --statement-id public-url \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name $NAME-api --statement-id public-url-invoke \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url
export API_URL=$(aws lambda get-function-url-config --function-name $NAME-api --query FunctionUrl --output text)
echo $API_URL
```
Notes:
- The comma between the two client ids is escaped (`\,`) because the CLI uses commas to separate variables.
- If your CLI lacks `--invoked-via-function-url`, create the URL in the console (Lambda → Configuration → Function URL
  → Auth type NONE), which adds both permissions.
- To update only the code later: `aws lambda update-function-code --function-name $NAME-api --zip-file fileb://backend/dist/api.zip`.
- To change one environment variable without losing the others, merge into the current ones:
  `aws lambda get-function-configuration --function-name $NAME-api --query Environment` + `jq` +
  `update-function-configuration --environment file://...`.

## Step 8. EventBridge Scheduler

```sh
aws scheduler create-schedule-group --name $NAME
WORKER_ARN=arn:aws:lambda:$AWS_REGION:${ACCOUNT}:function:$NAME-worker
SCHED_ROLE=arn:aws:iam::${ACCOUNT}:role/$NAME-scheduler

aws scheduler create-schedule --group-name $NAME --name refresh-ig-token \
  --schedule-expression 'rate(7 days)' --flexible-time-window Mode=FLEXIBLE,MaximumWindowInMinutes=60 \
  --target "{\"Arn\":\"$WORKER_ARN\",\"RoleArn\":\"$SCHED_ROLE\",\"Input\":\"{\\\"type\\\":\\\"refresh-ig-token\\\"}\",\"RetryPolicy\":{\"MaximumRetryAttempts\":3,\"MaximumEventAgeInSeconds\":3600}}"

aws scheduler create-schedule --group-name $NAME --name run-due \
  --schedule-expression 'rate(1 day)' --flexible-time-window Mode=OFF \
  --target "{\"Arn\":\"$WORKER_ARN\",\"RoleArn\":\"$SCHED_ROLE\",\"Input\":\"{\\\"type\\\":\\\"run-due\\\"}\",\"RetryPolicy\":{\"MaximumRetryAttempts\":2,\"MaximumEventAgeInSeconds\":3600}}"
```
Scheduled posts (`post-<id>`) are created and deleted by the API itself in this group.

## Step 9. Test

```sh
curl "${API_URL%/}/v1/health"                       # {"ok":true,...}
backend/bin/katana-cli login --api-url "$API_URL" --domain "$DOMAIN" --client-id "$CLI_CLIENT"
backend/bin/katana-cli whoami                        # your user
backend/bin/katana-cli presets list                  # [] at first
backend/bin/katana-cli idea "backend test"           # only if github/token is in SSM: creates a real issue
```
Swagger UI: set `KATANA_DOCS=on` on the API Lambda and open `${API_URL%/}/docs/` in the browser (it is off by default
in prod). To use "Try it out" on protected routes, click **Authorize** and paste an access token (`katana-cli` keeps
yours in `~/.config/katana/credentials`, field `accessToken`, valid for 1 h).
`login` opens the browser: on the first access a code arrives by email and Cognito offers to create a passkey.
In the app: Settings → Cloud → API URL (`$API_URL`), domain (`$DOMAIN`), client (`$APP_CLIENT`) → Sign in.
Logs: `aws logs tail /aws/lambda/$NAME-api --follow`.

## Step 10. Budget (spending alert)

Console → Billing → Budgets → Create budget → monthly **cost budget** of **US$ 1** → email alerts at **100 %
forecasted** and **100 % actual**. (2 budgets per account are free.)

## Step 11. GitHub Actions (automatic deploy to prod)

```sh
# GitHub's OIDC provider (once per account; skip if it already exists)
aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com

# Role the workflow assumes: only this repo's prod environment; it can only update the code of the 2 prod Lambdas.
# Prefix of the "sub" in GitHub's token for this repo. With use_immutable_subject (default on new repos) it carries
# fixed IDs (repo:owner@id/repo@id); otherwise it is repo:owner/repo. The policy must match exactly.
SUB_PREFIX=$(gh api repos/{owner}/{repo}/actions/oidc/customization/sub -q .sub_claim_prefix)
[ -n "$SUB_PREFIX" ] || SUB_PREFIX="repo:$(gh repo view --json nameWithOwner -q .nameWithOwner)"
echo "$SUB_PREFIX"
sed "s/<ACCOUNT>/${ACCOUNT}/g; s#<SUB_PREFIX>#$SUB_PREFIX#" docs/aws/gha-trust.json > /tmp/katana-aws/gha-trust.json
sed "s/<ACCOUNT>/$ACCOUNT/g" docs/aws/gha-deploy-policy.json > /tmp/katana-aws/gha-deploy-policy.json
aws iam create-role --role-name katana-gha-deploy --assume-role-policy-document file:///tmp/katana-aws/gha-trust.json
aws iam put-role-policy --role-name katana-gha-deploy --policy-name deploy --policy-document file:///tmp/katana-aws/gha-deploy-policy.json

gh variable set AWS_DEPLOY_ROLE_ARN --body arn:aws:iam::${ACCOUNT}:role/katana-gha-deploy
gh variable set API_URL --body "<prod Function URL>"
```
On GitHub (web):
1. Settings → Environments → **New environment** `prod` → **Required reviewers** (you) and **Deployment branches**:
   `master` only.
2. Settings → Pages → Source: **GitHub Actions** (publishes `landing/` and the API docs under `/api/`).

If the deploy fails with "Not authorized to perform sts:AssumeRoleWithWebIdentity", the policy's `sub` does not match
the token's: check `SUB_PREFIX` above and the environment (`prod`).

From then on, every PR merged into master that touches `backend/` runs the tests, builds, waits for your approval and
updates the code of `katana-prod-api` and `katana-prod-worker`, checking `/v1/health`. Configuration, variables and
permissions stay manual (GitHub's role cannot change anything but the code).

## Deleting everything

```sh
for s in refresh-ig-token run-due; do aws scheduler delete-schedule --group-name $NAME --name $s; done
aws scheduler delete-schedule-group --name $NAME
aws lambda delete-function --function-name $NAME-api; aws lambda delete-function --function-name $NAME-worker
for fn in api worker; do aws logs delete-log-group --log-group-name /aws/lambda/$NAME-$fn; done
aws s3 rm s3://$BUCKET --recursive && aws s3api delete-bucket --bucket $BUCKET
aws dynamodb update-table --table-name $NAME --no-deletion-protection-enabled
aws dynamodb delete-table --table-name $NAME
aws ssm delete-parameters --names $(aws ssm get-parameters-by-path --path /katana/$ENV --recursive --query 'Parameters[].Name' --output text)
aws cognito-idp delete-user-pool-domain --user-pool-id $POOL --domain $NAME-$ACCOUNT
aws cognito-idp delete-user-pool --user-pool-id $POOL
aws iam delete-role-policy --role-name $NAME-scheduler --policy-name invoke-worker && aws iam delete-role --role-name $NAME-scheduler
aws iam detach-role-policy --role-name $NAME-app --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam delete-role-policy --role-name $NAME-app --policy-name app && aws iam delete-role --role-name $NAME-app
```

## Quick reference

**Lambda environment variables** (the same on both):

| Variable | Value |
|---|---|
| `KATANA_ENV` | `prod` |
| `KATANA_TABLE` | `katana-<ENV>` |
| `KATANA_MEDIA_BUCKET` | `katana-<ENV>-media-<ACCOUNT>` (or the name the console gave) |
| `KATANA_PARAM_PREFIX` | `/katana/<ENV>/` |
| `KATANA_WORKER_FUNCTION` | `katana-<ENV>-worker` |
| `KATANA_WORKER_ARN` | `arn:aws:lambda:us-east-1:<ACCOUNT>:function:katana-<ENV>-worker` |
| `KATANA_USER_POOL_ID` | user pool id |
| `KATANA_APP_CLIENT_IDS` | ids of the `app` and `cli` clients, comma-separated |
| `KATANA_SCHEDULER_GROUP` | `katana-<ENV>` |
| `KATANA_SCHEDULER_ROLE_ARN` | `arn:aws:iam::<ACCOUNT>:role/katana-<ENV>-scheduler` |
| `KATANA_DOCS` | optional: Swagger UI at `/docs`. Empty = off in prod (on in any other env); `on`/`off` forces it |

**SSM parameters** (`/katana/<ENV>/…`): `takes/max_bytes`, `takes/allowed_kinds`, `takes/max_total_bytes` (optional,
default 2 GiB), `reports/daily_limit`, `github/repo`, `github/labels_bug`, `github/labels_idea`, `github/token`
(SecureString), `github/issue_template` (optional), `instagram/graph_version`, `instagram/api_host`,
`instagram/user_id`, `instagram/token` (SecureString), `instagram/caption_template`, `instagram/hashtags`,
`instagram/app_id` + `instagram/app_secret` (only to refresh the token on the graph.facebook.com host).

**Expected costs**

| Item | Cost |
|---|---|
| GitHub Actions and Pages (public repo) | free |
| OIDC/IAM/STS | free |
| Lambda, on-demand DynamoDB, CloudWatch Logs (14 days), SSM Standard, Cognito (1 user), EventBridge Scheduler | within the free tier |
| S3 media | free for the first 12 months; then ~US$ 0.023/GB-month |
| Budgets | 2 free budgets per account |
