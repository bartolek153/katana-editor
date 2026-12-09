package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/githubissues"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/reports"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// Ponta a ponta: CLI → API (módulo reports) → GitHub falso; anexos servidos pelo blob em memória.
func TestReportsCLI(t *testing.T) {
	var issues []map[string]any
	gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var v map[string]any
		_ = json.NewDecoder(r.Body).Decode(&v)
		issues = append(issues, v)
		w.WriteHeader(201)
		_, _ = w.Write([]byte(`{"number":5,"html_url":"https://github.com/dono/repo/issues/5"}`))
	}))
	defer gh.Close()

	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	signer := authtest.NewSigner()
	bl := blob.NewMemory()
	st := store.NewMemory()
	rt := httpapi.NewRouter(signer.Verifier(), quiet)
	m := reports.New(st, bl, config.NewParams(config.MapSource{"github/repo": "dono/repo"}, time.Minute),
		&githubissues.Client{BaseURL: gh.URL, Token: func(context.Context) (string, error) { return "tk", nil }}, nil)
	m.Log = quiet
	m.Routes(rt)
	api := rt.Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if k, ok := strings.CutPrefix(r.URL.EscapedPath(), "/blob/"); ok {
			key, _ := url.PathUnescape(k)
			rc, err := bl.Get(r.Context(), key)
			if err != nil {
				w.WriteHeader(404)
				return
			}
			defer rc.Close()
			info, _ := bl.Head(r.Context(), key)
			w.Header().Set("Content-Type", info.ContentType)
			_, _ = io.Copy(w, rc)
			return
		}
		api.ServeHTTP(w, r)
	}))
	defer srv.Close()
	bl.BaseURL = srv.URL + "/blob"

	dir := t.TempDir()
	t.Setenv("KATANA_CONFIG_DIR", dir)
	if err := saveCredentials(&Credentials{APIURL: srv.URL, AccessToken: signer.Token(nil), ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	logFile := filepath.Join(dir, "app.log")
	if err := os.WriteFile(logFile, []byte("linha privada\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := commands["bug"].run([]string{"Trava ao trocar de canal", "--desc", "passos @alguem", "--log", logFile}); err != nil {
		t.Fatal(err)
	}
	if err := commands["idea"].run([]string{"Uma ideia boa", "--desc=texto"}); err != nil {
		t.Fatal(err)
	}
	if len(issues) != 2 {
		t.Fatalf("issues %d", len(issues))
	}
	body := issues[0]["body"].(string)
	if strings.Contains(body, "linha privada") || !strings.Contains(body, "PC ") || !strings.Contains(body, "log ✓") {
		t.Fatalf("corpo:\n%s", body)
	}
	if err := commands["idea"].run([]string{"x", "--log", "a"}); err == nil {
		t.Fatal("idea aceitou --log")
	}

	// Acha o ID do bug e baixa os anexos.
	var id string
	_ = st.Query(context.Background(), store.UserPK, "REPORT#", func(dec func(any) error) (bool, error) {
		var it struct{ ID, Kind string }
		_ = dec(&it)
		if it.Kind == "bug" {
			id = it.ID
		}
		return true, nil
	})
	// A CLI não manda print; simula um reporte do app que mandou.
	var it map[string]any
	_ = st.Get(context.Background(), store.UserPK, "REPORT#"+id, &it)
	it["screenshotKey"] = "reports/" + id + "/screenshot.jpg"
	_ = st.Put(context.Background(), store.UserPK, "REPORT#"+id, it, store.PutOptions{})
	_ = bl.Put(context.Background(), "reports/"+id+"/screenshot.jpg", "image/jpeg", strings.NewReader("jpg"))
	out := filepath.Join(dir, "anexos")
	if err := commands["reports"].run([]string{"show", id, "--save", out}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(out, "log.txt")); string(b) != "linha privada\n" {
		t.Fatalf("log %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(out, "screenshot.jpg")); string(b) != "jpg" {
		t.Fatalf("print %q", b)
	}
}

func TestReportTail(t *testing.T) {
	s := strings.Repeat("abc\n", 10)
	if got := reportTail(s, 10); got != "abc\nabc\n" {
		t.Fatalf("%q", got)
	}
	if got := reportTail("curto", 10); got != "curto" {
		t.Fatal(got)
	}
}
