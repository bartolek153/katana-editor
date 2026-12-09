// Comando worker: Lambda assíncrona (publicar no Instagram, renovar token, posts atrasados).
// Evento: {"type": "publish", "postId": "..."} | {"type": "refresh-ig-token"} | {"type": "run-due"}.
// A implementação dos tipos fica em internal/posts e internal/instagram (agente do Instagram).
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"

	"github.com/aws/aws-lambda-go/lambda"
)

// Event é a entrada do worker.
type Event struct {
	Type   string `json:"type"`
	PostID string `json:"postId,omitempty"`
}

var version = "dev"

func handle(ctx context.Context, ev Event) error {
	slog.Info("worker", "type", ev.Type, "postId", ev.PostID, "version", version)
	switch ev.Type {
	case "publish", "refresh-ig-token", "run-due":
		return fmt.Errorf("worker: %q ainda não implementado", ev.Type)
	default:
		return fmt.Errorf("worker: tipo de evento desconhecido %q", ev.Type)
	}
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	lambda.Start(handle)
}
