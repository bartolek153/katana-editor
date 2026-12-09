// Package authtest emite tokens no formato do Cognito para testes (chave RSA gerada na hora).
package authtest

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth"
)

const (
	Issuer   = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TESTE"
	ClientID = "cliente-teste"
	KID      = "kid-teste"
)

// Issuer de teste: assina tokens e serve a própria chave.
type Signer struct{ key *rsa.PrivateKey }

func NewSigner() *Signer {
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return &Signer{key: k}
}

func (s *Signer) Key(_ context.Context, kid string) (*rsa.PublicKey, error) {
	if kid != KID {
		return nil, fmt.Errorf("kid %q desconhecido", kid)
	}
	return &s.key.PublicKey, nil
}

// Verifier aceita os tokens deste Signer.
func (s *Signer) Verifier() *auth.Verifier {
	return &auth.Verifier{Issuer: Issuer, ClientIDs: []string{ClientID}, Keys: s, Leeway: time.Minute, Now: time.Now}
}

// Token emite um access token válido por 1 h; mutate altera os claims antes de assinar.
func (s *Signer) Token(mutate func(c map[string]any)) string {
	now := time.Now()
	c := map[string]any{
		"sub": "usuario-1", "username": "usuario-1", "client_id": ClientID, "token_use": "access",
		"iss": Issuer, "iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "scope": "openid",
	}
	if mutate != nil {
		mutate(c)
	}
	return s.sign(map[string]any{"alg": "RS256", "kid": KID}, c)
}

func (s *Signer) sign(hdr, claims map[string]any) string {
	h, _ := json.Marshal(hdr)
	c, _ := json.Marshal(claims)
	in := base64.RawURLEncoding.EncodeToString(h) + "." + base64.RawURLEncoding.EncodeToString(c)
	sum := sha256.Sum256([]byte(in))
	sig, err := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, sum[:])
	if err != nil {
		panic(err)
	}
	return in + "." + base64.RawURLEncoding.EncodeToString(sig)
}
