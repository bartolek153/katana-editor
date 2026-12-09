package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeCognito imita /oauth2/authorize, /oauth2/token e /oauth2/revoke do login gerenciado.
type fakeCognito struct {
	t         *testing.T
	mu        sync.Mutex
	challenge string // code_challenge recebido no authorize
	redirect  string
	refreshed int
	revoked   string
	denyCode  bool
}

func (f *fakeCognito) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /oauth2/authorize", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("response_type") != "code" || q.Get("client_id") != "cli-id" || q.Get("code_challenge_method") != "S256" ||
			q.Get("scope") != "openid email profile" || q.Get("state") == "" || len(q.Get("code_challenge")) != 43 {
			f.t.Errorf("authorize com parâmetros errados: %v", q)
		}
		f.mu.Lock()
		f.challenge, f.redirect = q.Get("code_challenge"), q.Get("redirect_uri")
		f.mu.Unlock()
		// usuário "entra" e o Cognito redireciona para o callback
		http.Redirect(w, r, q.Get("redirect_uri")+"?code=CODE1&state="+url.QueryEscape(q.Get("state")), http.StatusFound)
	})
	mux.HandleFunc("POST /oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.Form.Get("grant_type") {
		case "authorization_code":
			sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
			ok := r.Form.Get("code") == "CODE1" && !f.denyCode && r.Form.Get("client_id") == "cli-id" &&
				r.Form.Get("redirect_uri") == f.redirect && base64.RawURLEncoding.EncodeToString(sum[:]) == f.challenge
			if !ok {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"AT1","id_token":"ID1","refresh_token":"RT1","expires_in":3600,"token_type":"Bearer"}`))
		case "refresh_token":
			if r.Form.Get("refresh_token") != "RT1" || r.Form.Get("client_id") != "cli-id" {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"invalid_grant","error_description":"Refresh Token has been revoked"}`))
				return
			}
			f.refreshed++
			_, _ = w.Write([]byte(`{"access_token":"AT2","id_token":"ID2","expires_in":3600,"token_type":"Bearer"}`))
		default:
			w.WriteHeader(400)
		}
	})
	mux.HandleFunc("POST /oauth2/revoke", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		f.mu.Lock()
		f.revoked = r.Form.Get("token") + "/" + r.Form.Get("client_id")
		f.mu.Unlock()
	})
	return mux
}

// browser segue o redirect do authorize até o callback local, como o navegador faria.
func browser(t *testing.T) func(string) error {
	return func(u string) error {
		go func() {
			resp, err := http.Get(u)
			if err != nil {
				t.Errorf("navegador: %v", err)
				return
			}
			resp.Body.Close()
		}()
		return nil
	}
}

func listener(t *testing.T) net.Listener {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return ln
}

func TestPKCE(t *testing.T) {
	v, c := pkce()
	sum := sha256.Sum256([]byte(v))
	if len(v) < 43 || c != base64.RawURLEncoding.EncodeToString(sum[:]) {
		t.Fatalf("pkce %q %q", v, c)
	}
	if v2, _ := pkce(); v2 == v {
		t.Fatal("verifier repetido")
	}
	if domainURL("x.auth.us-east-1.amazoncognito.com/") != "https://x.auth.us-east-1.amazoncognito.com" ||
		domainURL("http://127.0.0.1:9") != "http://127.0.0.1:9" {
		t.Fatal("domainURL")
	}
}

func TestLoginFlow(t *testing.T) {
	f := &fakeCognito{t: t}
	cog := httptest.NewServer(f.handler())
	defer cog.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	tok, err := loginFlow(ctx, loginConfig{Domain: cog.URL, ClientID: "cli-id", Listener: listener(t), Open: browser(t)})
	if err != nil {
		t.Fatal(err)
	}
	if tok.AccessToken != "AT1" || tok.RefreshToken != "RT1" || tok.ExpiresIn != 3600 {
		t.Fatalf("tokens %+v", tok)
	}
	if !strings.HasPrefix(f.redirect, "http://localhost:") || !strings.HasSuffix(f.redirect, "/callback") {
		t.Fatalf("redirect %q", f.redirect)
	}

	// code recusado no /oauth2/token → erro
	f.denyCode = true
	if _, err := loginFlow(ctx, loginConfig{Domain: cog.URL, ClientID: "cli-id", Listener: listener(t), Open: browser(t)}); err == nil ||
		!strings.Contains(err.Error(), "invalid_grant") {
		t.Fatalf("esperava invalid_grant, veio %v", err)
	}
}

func TestLoginStateErrado(t *testing.T) {
	ln := listener(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	open := func(u string) error {
		go func() {
			au, _ := url.Parse(u)
			resp, err := http.Get(au.Query().Get("redirect_uri") + "?code=X&state=outro")
			if err == nil {
				resp.Body.Close()
			}
		}()
		return nil
	}
	if _, err := loginFlow(ctx, loginConfig{Domain: "http://127.0.0.1:1", ClientID: "c", Listener: ln, Open: open}); err == nil ||
		!strings.Contains(err.Error(), "state") {
		t.Fatalf("esperava erro de state, veio %v", err)
	}
	// tempo esgotado
	ctx2, cancel2 := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel2()
	if _, err := loginFlow(ctx2, loginConfig{Domain: "http://127.0.0.1:1", ClientID: "c", Listener: listener(t), Open: func(string) error { return nil }}); err == nil {
		t.Fatal("esperava tempo esgotado")
	}
}

func TestRefreshELogout(t *testing.T) {
	f := &fakeCognito{t: t}
	cog := httptest.NewServer(f.handler())
	defer cog.Close()
	// API falsa: confere o token renovado
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer AT2" {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":"unauthorized","message":"não autenticado"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"sub":"usuario-1","username":"u","clientId":"cli-id"}`))
	}))
	defer api.Close()
	t.Setenv("KATANA_CONFIG_DIR", t.TempDir())

	// access token vencido → apiCall renova com o refresh token e grava o arquivo
	c := &Credentials{APIURL: api.URL, Domain: cog.URL, ClientID: "cli-id", AccessToken: "AT1", RefreshToken: "RT1",
		ExpiresAt: time.Now().Add(-time.Minute)}
	if err := saveCredentials(c); err != nil {
		t.Fatal(err)
	}
	var me map[string]any
	if err := apiCall("GET", "/v1/me", nil, &me, nil); err != nil {
		t.Fatal(err)
	}
	if me["sub"] != "usuario-1" || f.refreshed != 1 {
		t.Fatalf("me %v, refresh %d", me, f.refreshed)
	}
	saved, _ := loadCredentials()
	if saved.AccessToken != "AT2" || saved.RefreshToken != "RT1" || time.Until(saved.ExpiresAt) < 50*time.Minute {
		t.Fatalf("credenciais após refresh %+v", saved)
	}
	if st, _ := os.Stat(credentialsPath()); st.Mode().Perm() != 0o600 {
		t.Fatalf("permissão %v", st.Mode().Perm())
	}
	// token ainda válido: não renova de novo
	if err := apiCall("GET", "/v1/me", nil, &me, nil); err != nil || f.refreshed != 1 {
		t.Fatalf("segunda chamada: %v, refresh %d", err, f.refreshed)
	}

	// refresh revogado → erro claro
	bad := *saved
	bad.RefreshToken = "OUTRO"
	if err := refreshWithCognito(&bad); err == nil || !strings.Contains(err.Error(), "login") {
		t.Fatalf("refresh revogado: %v", err)
	}

	// logout revoga e apaga o arquivo
	if err := cmdLogout(nil); err != nil {
		t.Fatal(err)
	}
	if f.revoked != "RT1/cli-id" {
		t.Fatalf("revoke %q", f.revoked)
	}
	if _, err := os.Stat(credentialsPath()); !os.IsNotExist(err) {
		t.Fatal("credentials não foi apagado")
	}
	if err := apiCall("GET", "/v1/me", nil, &me, nil); err == nil || !strings.Contains(err.Error(), "login") {
		t.Fatalf("depois do logout: %v", err)
	}
}

func TestTokenResponseJSON(t *testing.T) {
	var tok tokenResponse
	_ = json.Unmarshal([]byte(`{"error":"invalid_grant","error_description":"x"}`), &tok)
	if tok.Error != "invalid_grant" || tok.ErrorDesc != "x" {
		t.Fatal(tok)
	}
}
