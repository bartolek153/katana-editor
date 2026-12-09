// Package store é o acesso à tabela única do DynamoDB (PK/SK string, TTL em "expiresAt").
// Os modelos usam só tags `json` (a implementação DynamoDB marca com a mesma chave), então o fake em memória
// e o real guardam exatamente os mesmos campos.
package store

import (
	"context"
	"errors"
)

var (
	ErrNotFound = errors.New("store: item não encontrado")
	ErrConflict = errors.New("store: condição falhou (item existe ou versão diferente)")
)

// UserPK é a partição de tudo que é do usuário (app de um usuário só).
const UserPK = "USER"

// PutOptions controla escritas condicionais.
type PutOptions struct {
	// IfAbsent: só grava se o item não existir.
	IfAbsent bool
	// IfVersion: só grava se o atributo "version" do item atual for igual (controle otimista).
	IfVersion *int64
}

// Store é a interface usada pelos serviços. v é um ponteiro para struct com tags json.
type Store interface {
	Get(ctx context.Context, pk, sk string, out any) error
	Put(ctx context.Context, pk, sk string, v any, opt PutOptions) error
	Delete(ctx context.Context, pk, sk string) error
	// Query percorre os itens da partição cujo SK começa com prefix, em ordem de SK.
	// decode preenche um valor com o item atual; devolver false para parar.
	Query(ctx context.Context, pk, skPrefix string, each func(decode func(out any) error) (bool, error)) error
}

// Version é um helper para PutOptions.IfVersion.
func Version(v int64) *int64 { return &v }
