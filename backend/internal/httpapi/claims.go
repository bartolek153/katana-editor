package httpapi

import (
	"net/http"

	"github.com/bartolek153/katana-editor/backend/internal/auth"
)

// MustClaims devolve os claims de uma rota registrada com Auth (pânico se usada numa rota pública).
func MustClaims(r *http.Request) *auth.Claims {
	c, ok := auth.FromContext(r.Context())
	if !ok {
		panic("httpapi: MustClaims numa rota sem autenticação")
	}
	return c
}
