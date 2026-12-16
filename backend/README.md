# Katana Editor backend

Go API (Lambda with a Function URL), worker and the `katana-cli` CLI. Contract: [`api/openapi.yaml`](api/openapi.yaml)
and [`docs/plans/BACKEND_PLAN.md`](../docs/plans/BACKEND_PLAN.md). Infrastructure created by hand:
[`../docs/backend-deploy.md`](../docs/backend-deploy.md); data and statuses: [`../docs/backend-data.md`](../docs/backend-data.md).

![AWS architecture](../assets/architecture.drawio.png)

## Run and test on the PC
```sh
cd backend
make lint          # gofmt + go vet
make test          # go test -race ./...  (fake store, S3 and Cognito; no AWS needed)
make run           # local API on :8080 (go run ./cmd/api -local :8080)
                   # Swagger at http://localhost:8080/docs/ (the test token shows up in the log: Authorize → paste)
make cli           # bin/katana-cli
make dist          # arm64 Lambda zips (dist/api.zip, dist/worker.zip)
```
The tests use `store.NewMemory()`, `blob.NewMemory()` and `authtest.NewSigner()` (tokens in Cognito's format).

## Login (CLI)
Once per PC; the refresh token lasts 10 years and the access token (1 h) is renewed automatically.
```sh
katana-cli login --api-url <Function URL> --domain <Cognito domain> --client-id <cli client>
katana-cli whoami                    # GET /v1/me
katana-cli logout                    # revokes the refresh token and deletes the credentials
```
Login opens the browser on Cognito's managed login (email code or passkey) and receives the redirect on
`http://localhost:53682/callback` (OAuth code + PKCE S256). Credentials in `~/.config/katana/credentials` (0600;
`KATANA_CONFIG_DIR` changes the folder). Flag values can also come from `KATANA_API_URL`, `KATANA_COGNITO_DOMAIN` and
`KATANA_CLI_CLIENT_ID`.

## Presets (CLI)
```sh
katana-cli presets list [--since <ms>] [--json]   # table; --since includes deleted ones
katana-cli presets get <id>
katana-cli presets put preset.json                # the file's "version" goes in If-Match (no version = create)
katana-cli presets rm <id> [--version n]          # without --version uses the current one
katana-cli presets export <folder>                # <id>.json for each + presets.json in the app's format
katana-cli presets import presets.json [--overwrite]   # the app's library ({v:1, view, presets})
```
`import` creates the ones that do not exist, skips the ones that already exist (or replaces them with `--overwrite`)
and brings deleted ones back.

Run `katana-cli help` for the other commands (takes, posts, reports).
