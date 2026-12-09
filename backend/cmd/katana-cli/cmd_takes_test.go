package main

import (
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
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/store"
	"github.com/bartolek153/katana-editor/backend/internal/takes"
)

func TestKindOf(t *testing.T) {
	cases := map[string][2]string{
		"tomada.m4a":               {"m4a", "audio/mp4"},
		"x/TOMADA.M4A":             {"m4a", "audio/mp4"},
		"tomada_video.mp4":         {"video", "video/mp4"},
		"tomada.wav":               {"wav", "audio/wav"},
		"/a/b/tomada_mix.wav":      {"mix", "audio/wav"},
		"tomada_seco.wav":          {"dry", "audio/wav"},
		"tomada_dry.WAV":           {"dry", "audio/wav"},
		"rec_mixagem_final.wav":    {"wav", "audio/wav"},
		"tomada_cam.mp4":           {"video", "video/mp4"},
		"take_20261208_101010.wav": {"wav", "audio/wav"},
	}
	for in, want := range cases {
		k, ct, err := kindOf(in)
		if err != nil || k != want[0] || ct != want[1] {
			t.Errorf("%s: %s %s %v, quero %v", in, k, ct, err, want)
		}
	}
	for _, bad := range []string{"a.mp3", "a.flac", "semextensao", "a.sync.json"} {
		if _, _, err := kindOf(bad); err == nil {
			t.Errorf("%s: deveria dar erro", bad)
		}
	}
}

func TestRemoteName(t *testing.T) {
	if got := remoteName("/x/minha tomada (1).m4a"); got != "minha_tomada__1_.m4a" {
		t.Fatal(got)
	}
	if got := remoteName(strings.Repeat("a", 200) + ".m4a"); len(got) != 128 || !strings.HasSuffix(got, ".m4a") {
		t.Fatal(got)
	}
}

func TestSyncJSONFor(t *testing.T) {
	dir := t.TempDir()
	write := func(n, s string) string {
		p := filepath.Join(dir, n)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	mix := write("take1_mix.wav", "x")
	if got := syncJSONFor([]string{mix}); got != "" {
		t.Fatalf("sem sync.json: %q", got)
	}
	sj := write("take1.sync.json", "{}")
	if got := syncJSONFor([]string{mix}); got != sj {
		t.Fatalf("pelo _mix: %q", got)
	}
	if got := syncJSONFor([]string{filepath.Join(dir, "take1_video.mp4")}); got != sj {
		t.Fatalf("pelo _video: %q", got)
	}
	if got := syncJSONFor([]string{filepath.Join(dir, "outra.m4a")}); got != "" {
		t.Fatalf("outra: %q", got)
	}
}

// TestTakesPontaAPonta roda upload → list → download → rm contra o módulo real com store/blob em memória.
func TestTakesPontaAPonta(t *testing.T) {
	bm := blob.NewMemory()
	signer := authtest.NewSigner()
	rt := httpapi.NewRouter(signer.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	takes.New(store.NewMemory(), bm, config.NewParams(config.MapSource{}, time.Minute), nil).Routes(rt)
	api := rt.Handler()
	mux := http.NewServeMux()
	mux.Handle("/v1/", api)
	mux.HandleFunc("/blob/", func(w http.ResponseWriter, r *http.Request) {
		key, err := url.PathUnescape(strings.TrimPrefix(r.URL.EscapedPath(), "/blob/"))
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		switch r.Method {
		case http.MethodPut:
			if r.Header.Get("Content-Type") == "" {
				http.Error(w, "sem Content-Type", 400)
				return
			}
			if err := bm.Put(r.Context(), key, r.Header.Get("Content-Type"), r.Body); err != nil {
				http.Error(w, err.Error(), 500)
			}
		case http.MethodGet:
			rc, err := bm.Get(r.Context(), key)
			if err != nil {
				http.Error(w, err.Error(), 404)
				return
			}
			defer rc.Close()
			_, _ = io.Copy(w, rc)
		}
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	bm.BaseURL = srv.URL + "/blob"

	t.Setenv("KATANA_CONFIG_DIR", t.TempDir())
	if err := saveCredentials(&Credentials{APIURL: srv.URL, AccessToken: signer.Token(nil), ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}

	src := t.TempDir()
	m4a := filepath.Join(src, "solo.m4a")
	vid := filepath.Join(src, "solo_video.mp4")
	_ = os.WriteFile(m4a, []byte("audio-aac"), 0o644)
	_ = os.WriteFile(vid, []byte("video-h264!"), 0o644)
	_ = os.WriteFile(filepath.Join(src, "solo.sync.json"), []byte(`{"v":2,"song":"x"}`), 0o644)

	if err := runTakes([]string{"upload", "solo", "Solo de teste", m4a, vid}); err != nil {
		t.Fatal(err)
	}
	if len(bm.Keys()) != 2 {
		t.Fatalf("blob %v", bm.Keys())
	}
	if err := runTakes([]string{"list"}); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(t.TempDir(), "baixadas")
	if err := runTakes([]string{"download", "solo", dst}); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"solo.m4a": "audio-aac", "solo_video.mp4": "video-h264!", "solo.sync.json": `{"v":2,"song":"x"}`} {
		b, err := os.ReadFile(filepath.Join(dst, name))
		if err != nil || string(b) != want {
			t.Errorf("%s: %q %v", name, b, err)
		}
	}
	if err := runTakes([]string{"rm", "solo"}); err != nil {
		t.Fatal(err)
	}
	if len(bm.Keys()) != 0 {
		t.Fatalf("sobrou %v", bm.Keys())
	}
	if err := runTakes([]string{"get", "solo"}); err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("get apagada: %v", err)
	}
}
