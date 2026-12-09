package httpapi_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

func newServer(t *testing.T) (*httptest.Server, *authtest.Signer) {
	t.Helper()
	s := authtest.NewSigner()
	rt := httpapi.NewRouter(s.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	httpapi.Health{Version: "teste", Env: "dev"}.Routes(rt)
	rt.Auth("POST /v1/eco", func(w http.ResponseWriter, r *http.Request) error {
		var v struct {
			A int `json:"a"`
		}
		if err := httpapi.ReadJSON(r, &v); err != nil {
			return err
		}
		if v.A == 404 {
			return store.ErrNotFound
		}
		if v.A == 500 {
			panic("boom")
		}
		httpapi.WriteJSON(w, 200, v)
		return nil
	})
	srv := httptest.NewServer(rt.Handler())
	t.Cleanup(srv.Close)
	return srv, s
}

func do(t *testing.T, srv *httptest.Server, method, path, token, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	return resp.StatusCode, m
}

func errCode(m map[string]any) string {
	e, _ := m["error"].(map[string]any)
	s, _ := e["code"].(string)
	return s
}

func TestRouter(t *testing.T) {
	srv, s := newServer(t)
	tok := s.Token(nil)

	if st, m := do(t, srv, "GET", "/v1/health", "", ""); st != 200 || m["ok"] != true {
		t.Fatalf("health %d %v", st, m)
	}
	if st, m := do(t, srv, "GET", "/v1/me", "", ""); st != 401 || errCode(m) != "unauthorized" {
		t.Fatalf("me sem token %d %v", st, m)
	}
	exp := s.Token(func(c map[string]any) { c["exp"] = time.Now().Add(-time.Hour).Unix() })
	if st, m := do(t, srv, "GET", "/v1/me", exp, ""); st != 401 || errCode(m) != "token_expired" {
		t.Fatalf("me expirado %d %v", st, m)
	}
	if st, m := do(t, srv, "GET", "/v1/me", tok, ""); st != 200 || m["sub"] != "usuario-1" {
		t.Fatalf("me %d %v", st, m)
	}
	if st, m := do(t, srv, "POST", "/v1/eco", tok, `{"a":1}`); st != 200 || m["a"] != 1.0 {
		t.Fatalf("eco %d %v", st, m)
	}
	if st, m := do(t, srv, "POST", "/v1/eco", tok, `{"b":1}`); st != 400 || errCode(m) != "bad_request" {
		t.Fatalf("campo desconhecido %d %v", st, m)
	}
	if st, _ := do(t, srv, "POST", "/v1/eco", tok, `{"a":404}`); st != 404 {
		t.Fatalf("404 %d", st)
	}
	if st, m := do(t, srv, "POST", "/v1/eco", tok, `{"a":500}`); st != 500 || errCode(m) != "internal" {
		t.Fatalf("pânico %d %v", st, m)
	}
	big := `{"a":1,"x":"` + strings.Repeat("x", httpapi.MaxBody) + `"}`
	if st, m := do(t, srv, "POST", "/v1/eco", tok, big); st != 413 {
		t.Fatalf("grande %d %v", st, m)
	}
	if st, m := do(t, srv, "GET", "/v1/nada", tok, ""); st != 404 || errCode(m) != "not_found" {
		t.Fatalf("rota %d %v", st, m)
	}
}
