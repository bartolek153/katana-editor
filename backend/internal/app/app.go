// Package app junta as dependências (AWS ou memória) e a lista de módulos da API.
// Para adicionar uma funcionalidade: criar o pacote em internal/<nome> com um tipo que implementa
// httpapi.Module e acrescentar UMA linha em Modules (cada agente mexe só na sua linha).
package app

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/lambda"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/scheduler"
	"github.com/aws/aws-sdk-go-v2/service/ssm"

	"github.com/bartolek153/katana-editor/backend/api"
	"github.com/bartolek153/katana-editor/backend/internal/auth"
	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/githubissues"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/posts"
	"github.com/bartolek153/katana-editor/backend/internal/presets"
	"github.com/bartolek153/katana-editor/backend/internal/reports"
	"github.com/bartolek153/katana-editor/backend/internal/store"
	"github.com/bartolek153/katana-editor/backend/internal/takes"
)

// Deps são as dependências compartilhadas pelos módulos.
type Deps struct {
	Version  string
	Env      config.Env
	Params   *config.Params
	Store    store.Store
	Blob     blob.Blob
	Verifier httpapi.TokenVerifier
	Log      *slog.Logger
	AWS      aws.Config // vazio na execução local
	// Now permite fixar o relógio nos testes.
	Now func() time.Time
	// Worker (Lambda Invoke assíncrono) e EventBridge Scheduler, usados pelos posts; nil = indisponível (local).
	Invoker   posts.Invoker
	Scheduler posts.Scheduler
}

// Modules lista os módulos da API. Cada funcionalidade acrescenta a sua linha aqui.
func Modules(d *Deps) []httpapi.Module {
	mods := []httpapi.Module{
		httpapi.Health{Version: d.Version, Env: d.Env.Name},
		presets.New(d.Store, d.Now),
		takes.New(d.Store, d.Blob, d.Params, d.Now),
		posts.New(posts.Deps{Store: d.Store, Blob: d.Blob, Params: d.Params, Invoker: d.Invoker, Scheduler: d.Scheduler, Now: d.Now, Log: d.Log}),
		reports.New(d.Store, d.Blob, d.Params, githubissues.FromParams(d.Params), d.Now),
	}
	if d.Env.Docs { // Swagger UI em /docs: só dev/local (KATANA_DOCS)
		mods = append(mods, httpapi.Docs{Spec: api.OpenAPI})
	}
	return mods
}

// Handler monta o http.Handler com todos os módulos.
func Handler(d *Deps) http.Handler {
	if d.Now == nil {
		d.Now = time.Now
	}
	rt := httpapi.NewRouter(d.Verifier, d.Log)
	for _, m := range Modules(d) {
		m.Routes(rt)
	}
	return rt.Handler()
}

// FromAWS monta as dependências reais a partir das variáveis de ambiente da Lambda.
func FromAWS(ctx context.Context, version string, log *slog.Logger) (*Deps, error) {
	env, err := config.LoadEnv()
	if err != nil {
		return nil, err
	}
	cfg, err := awsconfig.LoadDefaultConfig(ctx, awsconfig.WithRegion(env.Region))
	if err != nil {
		return nil, err
	}
	return &Deps{
		Version:  version,
		Env:      env,
		Params:   config.NewParams(config.SSMSource{Client: ssm.NewFromConfig(cfg), Prefix: env.ParamPrefix}, 5*time.Minute),
		Store:    &store.Dynamo{Client: dynamodb.NewFromConfig(cfg), Table: env.Table},
		Blob:     blob.NewS3(s3.NewFromConfig(cfg), env.MediaBucket),
		Verifier: auth.NewVerifier(env.Region, env.UserPoolID, env.AppClientIDs),
		Log:      log,
		AWS:      cfg,
		Now:      time.Now,
		Invoker:  posts.LambdaInvoker{Client: lambda.NewFromConfig(cfg), Function: env.WorkerFunc},
		Scheduler: posts.EventBridgeScheduler{Client: scheduler.NewFromConfig(cfg), Group: env.SchedulerGroup,
			RoleARN: env.SchedulerRoleARN, TargetARN: os.Getenv("KATANA_WORKER_ARN")},
	}, nil
}
