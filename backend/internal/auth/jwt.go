// Package auth valida o access token (JWT RS256) emitido pelo Cognito, sem dependências externas:
// chaves públicas do JWKS do user pool em cache, conferência de iss, client_id, token_use e expiração.
package auth

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

var (
	ErrNoToken      = errors.New("auth: sem token")
	ErrInvalidToken = errors.New("auth: token inválido")
	ErrExpired      = errors.New("auth: token expirado")
)

// Claims são os campos usados do access token do Cognito.
type Claims struct {
	Sub      string `json:"sub"`
	Username string `json:"username"`
	ClientID string `json:"client_id"`
	TokenUse string `json:"token_use"`
	Issuer   string `json:"iss"`
	Exp      int64  `json:"exp"`
	Iat      int64  `json:"iat"`
	Scope    string `json:"scope"`
}

// KeySource dá a chave pública de um kid (o JWKS real ou uma fixa nos testes).
type KeySource interface {
	Key(ctx context.Context, kid string) (*rsa.PublicKey, error)
}

// Verifier confere tokens de um user pool.
type Verifier struct {
	Issuer    string   // https://cognito-idp.<região>.amazonaws.com/<pool id>
	ClientIDs []string // app clients aceitos
	Keys      KeySource
	Leeway    time.Duration
	Now       func() time.Time
}

// IssuerFor monta o iss do Cognito.
func IssuerFor(region, poolID string) string {
	return fmt.Sprintf("https://cognito-idp.%s.amazonaws.com/%s", region, poolID)
}

// NewVerifier cria um verificador que busca o JWKS em <iss>/.well-known/jwks.json.
func NewVerifier(region, poolID string, clientIDs []string) *Verifier {
	iss := IssuerFor(region, poolID)
	return &Verifier{
		Issuer:    iss,
		ClientIDs: clientIDs,
		Keys:      &JWKS{URL: iss + "/.well-known/jwks.json", Client: &http.Client{Timeout: 5 * time.Second}},
		Leeway:    60 * time.Second,
		Now:       time.Now,
	}
}

// FromHeader extrai o token de "Authorization: Bearer <token>".
func FromHeader(h string) (string, error) {
	t, ok := strings.CutPrefix(h, "Bearer ")
	if !ok || strings.TrimSpace(t) == "" {
		return "", ErrNoToken
	}
	return strings.TrimSpace(t), nil
}

// Verify confere assinatura e campos e devolve os claims.
func (v *Verifier) Verify(ctx context.Context, token string) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrInvalidToken
	}
	var hdr struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := decodeSegment(parts[0], &hdr); err != nil || hdr.Alg != "RS256" || hdr.Kid == "" {
		return nil, ErrInvalidToken
	}
	key, err := v.Keys.Key(ctx, hdr.Kid)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidToken, err)
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return nil, ErrInvalidToken
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, sum[:], sig) != nil {
		return nil, ErrInvalidToken
	}
	var c Claims
	if err := decodeSegment(parts[1], &c); err != nil {
		return nil, ErrInvalidToken
	}
	now := time.Now
	if v.Now != nil {
		now = v.Now
	}
	switch {
	case c.Issuer != v.Issuer, c.TokenUse != "access", !slices.Contains(v.ClientIDs, c.ClientID), c.Sub == "":
		return nil, ErrInvalidToken
	case now().After(time.Unix(c.Exp, 0).Add(v.Leeway)):
		return nil, ErrExpired
	}
	return &c, nil
}

func decodeSegment(seg string, dst any) error {
	b, err := base64.RawURLEncoding.DecodeString(seg)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

// JWKS busca e guarda as chaves públicas; kid desconhecido força nova busca (no máximo 1 por minuto).
type JWKS struct {
	URL    string
	Client *http.Client

	mu      sync.Mutex
	keys    map[string]*rsa.PublicKey
	fetched time.Time
}

func (j *JWKS) Key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if k, ok := j.keys[kid]; ok {
		return k, nil
	}
	if time.Since(j.fetched) < time.Minute && j.keys != nil {
		return nil, fmt.Errorf("kid %q desconhecido", kid)
	}
	keys, err := fetchJWKS(ctx, j.Client, j.URL)
	if err != nil {
		return nil, err
	}
	j.keys, j.fetched = keys, time.Now()
	if k, ok := keys[kid]; ok {
		return k, nil
	}
	return nil, fmt.Errorf("kid %q desconhecido", kid)
}

func fetchJWKS(ctx context.Context, c *http.Client, url string) (map[string]*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("jwks: status %d", resp.StatusCode)
	}
	return ParseJWKS(resp.Body)
}

// ParseJWKS lê um documento JWKS (só chaves RSA).
func ParseJWKS(r interface{ Read([]byte) (int, error) }) (map[string]*rsa.PublicKey, error) {
	var doc struct {
		Keys []struct {
			Kid string `json:"kid"`
			Kty string `json:"kty"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(r).Decode(&doc); err != nil {
		return nil, fmt.Errorf("jwks: %w", err)
	}
	out := map[string]*rsa.PublicKey{}
	for _, k := range doc.Keys {
		if k.Kty != "RSA" {
			continue
		}
		n, err1 := base64.RawURLEncoding.DecodeString(k.N)
		e, err2 := base64.RawURLEncoding.DecodeString(k.E)
		if err1 != nil || err2 != nil || len(e) == 0 || len(e) > 4 {
			continue
		}
		out[k.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
	}
	return out, nil
}

type ctxKey struct{}

// WithClaims guarda os claims no contexto da requisição.
func WithClaims(ctx context.Context, c *Claims) context.Context {
	return context.WithValue(ctx, ctxKey{}, c)
}

// FromContext devolve os claims da requisição autenticada.
func FromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(ctxKey{}).(*Claims)
	return c, ok
}
