// Comando worker: Lambda assíncrona (publicar no Instagram, renovar token, posts atrasados).
// Evento: {"type": "publish", "postId": "..."} | {"type": "refresh-ig-token"} | {"type": "run-due"}.
// A lógica fica em internal/posts (Service.Handle) e o cliente da Graph API em internal/instagram.
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/service/ssm"

	"github.com/bartolek153/katana-editor/backend/internal/app"
	"github.com/bartolek153/katana-editor/backend/internal/instagram"
	"github.com/bartolek153/katana-editor/backend/internal/posts"
)

var version = "dev"

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(log)
	ctx := context.Background()
	deps, err := app.FromAWS(ctx, version, log)
	if err != nil {
		log.Error("iniciando", "err", err)
		os.Exit(1)
	}
	hc := &http.Client{Timeout: 60 * time.Second}
	svc := posts.New(posts.Deps{
		Store: deps.Store, Blob: deps.Blob, Params: deps.Params, Invoker: deps.Invoker, Scheduler: deps.Scheduler,
		Now: time.Now, Log: log,
		Instagram: func(ctx context.Context) (instagram.Client, error) {
			return instagram.FromParams(ctx, deps.Params, hc)
		},
		ParamWriter: posts.SSMParamWriter{Client: ssm.NewFromConfig(deps.AWS), Prefix: deps.Env.ParamPrefix},
	})
	lambda.Start(func(ctx context.Context, ev posts.Event) error {
		log.Info("worker", "type", ev.Type, "postId", ev.PostID, "version", version)
		return svc.Handle(ctx, ev)
	})
}
