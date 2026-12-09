// Package blob é o acesso ao bucket de mídia (S3 privado): URLs assinadas para o app subir/baixar direto,
// sem passar o arquivo pela Lambda (limite de 6 MB no payload).
package blob

import (
	"context"
	"errors"
	"io"
	"time"
)

var ErrNotFound = errors.New("blob: objeto não encontrado")

// Presigned é uma URL assinada com os headers que o cliente precisa repetir.
type Presigned struct {
	URL     string            `json:"url"`
	Method  string            `json:"method"`
	Headers map[string]string `json:"headers,omitempty"`
	Expires time.Time         `json:"expiresAt"`
}

// Info são os metadados de um objeto.
type Info struct {
	Size        int64
	ContentType string
}

type Blob interface {
	PresignPut(ctx context.Context, key, contentType string, size int64, ttl time.Duration) (Presigned, error)
	PresignGet(ctx context.Context, key string, ttl time.Duration) (Presigned, error)
	Head(ctx context.Context, key string) (Info, error) // ErrNotFound se não existir
	Put(ctx context.Context, key, contentType string, body io.Reader) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
	DeletePrefix(ctx context.Context, prefix string) error
}
