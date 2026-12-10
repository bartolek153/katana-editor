package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bartolek153/katana-editor/backend/api"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
)

func TestDocs(t *testing.T) {
	rt := httpapi.NewRouter(nil, nil)
	httpapi.Docs{Spec: api.OpenAPI}.Routes(rt)
	srv := httptest.NewServer(rt.Handler())
	defer srv.Close()

	get := func(path string) (int, string, string) {
		t.Helper()
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("Content-Type"), string(b)
	}

	code, ct, body := get("/docs")
	if code != 200 || !strings.HasPrefix(ct, "text/html") || !strings.Contains(body, "SwaggerUIBundle") {
		t.Fatalf("/docs: %d %s", code, ct)
	}
	code, ct, body = get("/docs/openapi.yaml")
	if code != 200 || !strings.Contains(ct, "yaml") {
		t.Fatalf("openapi.yaml: %d %s", code, ct)
	}
	want := "servers:\n  - url: " + srv.URL + "\n"
	if !strings.Contains(body, want) || !strings.Contains(body, "/v1/health") {
		t.Fatalf("spec sem o servidor atual (%q):\n%s", want, body[:300])
	}
}

func TestDocsEnabled(t *testing.T) {
	for _, c := range []struct {
		env, v string
		want   bool
	}{{"dev", "", true}, {"local", "", true}, {"prod", "", false}, {"prod", "on", true}, {"dev", "off", false}} {
		if got := config.DocsEnabled(c.env, c.v); got != c.want {
			t.Errorf("DocsEnabled(%q, %q) = %v", c.env, c.v, got)
		}
	}
}
