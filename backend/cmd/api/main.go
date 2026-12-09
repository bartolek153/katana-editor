// Comando api: a Lambda da API (Function URL). Com -local roda um servidor HTTP comum com armazenamento em memória
// e um emissor de tokens de teste (o token aparece no log), para desenvolver sem AWS.
package main

import (
	"context"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-lambda-go/lambda"
	"github.com/awslabs/aws-lambda-go-api-proxy/httpadapter"

	"github.com/bartolek153/katana-editor/backend/internal/app"
	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

var version = "dev" // -ldflags "-X main.version=<commit>"

func main() {
	local := flag.String("local", "", "endereço para rodar localmente (ex. :8080), sem AWS")
	flag.Parse()
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(log)

	if *local != "" {
		runLocal(*local, log)
		return
	}
	ctx := context.Background()
	deps, err := app.FromAWS(ctx, version, log)
	if err != nil {
		log.Error("iniciando", "err", err)
		os.Exit(1)
	}
	lambda.Start(httpadapter.NewV2(app.Handler(deps)).ProxyWithContext)
}

func runLocal(addr string, log *slog.Logger) {
	signer := authtest.NewSigner()
	deps := &app.Deps{
		Version:  version,
		Env:      config.Env{Name: "local", Region: "us-east-1", Table: "memoria", MediaBucket: "memoria", Docs: true},
		Params:   config.NewParams(config.MapSource{}, time.Minute),
		Store:    store.NewMemory(),
		Blob:     blob.NewMemory(),
		Verifier: signer.Verifier(),
		Log:      log,
	}
	log.Info("servidor local", "addr", addr, "swagger", "http://localhost"+addr[strings.LastIndex(addr, ":"):]+"/docs/", "token", signer.Token(func(c map[string]any) {
		c["exp"] = time.Now().Add(24 * time.Hour).Unix()
	}))
	srv := &http.Server{Addr: addr, Handler: app.Handler(deps), ReadHeaderTimeout: 5 * time.Second}
	if err := srv.ListenAndServe(); err != nil {
		log.Error("servidor", "err", err)
	}
}
