package auth_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth"
	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
)

func TestVerify(t *testing.T) {
	s := authtest.NewSigner()
	v := s.Verifier()
	ctx := context.Background()

	c, err := v.Verify(ctx, s.Token(nil))
	if err != nil || c.Sub != "usuario-1" {
		t.Fatalf("token válido: %v %+v", err, c)
	}

	cases := map[string]struct {
		mut  func(map[string]any)
		want error
	}{
		"expirado":      {func(c map[string]any) { c["exp"] = time.Now().Add(-time.Hour).Unix() }, auth.ErrExpired},
		"id token":      {func(c map[string]any) { c["token_use"] = "id" }, auth.ErrInvalidToken},
		"outro cliente": {func(c map[string]any) { c["client_id"] = "x" }, auth.ErrInvalidToken},
		"outro emissor": {func(c map[string]any) { c["iss"] = "https://mal" }, auth.ErrInvalidToken},
		"sem sub":       {func(c map[string]any) { c["sub"] = "" }, auth.ErrInvalidToken},
	}
	for name, tc := range cases {
		if _, err := v.Verify(ctx, s.Token(tc.mut)); !errors.Is(err, tc.want) {
			t.Errorf("%s: err = %v, quer %v", name, err, tc.want)
		}
	}

	// assinatura de outra chave / adulterado
	other := authtest.NewSigner()
	if _, err := v.Verify(ctx, other.Token(nil)); !errors.Is(err, auth.ErrInvalidToken) {
		t.Errorf("outra chave: %v", err)
	}
	tok := s.Token(nil)
	p := strings.Split(tok, ".")
	if _, err := v.Verify(ctx, p[0]+"."+p[1]+"x."+p[2]); !errors.Is(err, auth.ErrInvalidToken) {
		t.Errorf("adulterado: %v", err)
	}
}

func TestFromHeader(t *testing.T) {
	if _, err := auth.FromHeader("Basic x"); !errors.Is(err, auth.ErrNoToken) {
		t.Fatal(err)
	}
	if tok, err := auth.FromHeader("Bearer abc"); err != nil || tok != "abc" {
		t.Fatal(tok, err)
	}
}

func TestParseJWKS(t *testing.T) {
	doc := `{"keys":[{"kid":"a","kty":"RSA","n":"AQAB","e":"AQAB"},{"kid":"b","kty":"EC"}]}`
	k, err := auth.ParseJWKS(strings.NewReader(doc))
	if err != nil || len(k) != 1 || k["a"].E != 65537 {
		t.Fatalf("%v %v", k, err)
	}
}
