package main

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/presets"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// apiDePresets sobe a API de presets de verdade (store em memória) e grava credenciais válidas.
func apiDePresets(t *testing.T) {
	t.Helper()
	s := authtest.NewSigner()
	rt := httpapi.NewRouter(s.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	presets.New(store.NewMemory(), nil).Routes(rt)
	srv := httptest.NewServer(rt.Handler())
	t.Cleanup(srv.Close)
	t.Setenv("KATANA_CONFIG_DIR", t.TempDir())
	if err := saveCredentials(&Credentials{APIURL: srv.URL, AccessToken: s.Token(nil), ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
}

const libApp = `{"v":1,"view":"list","presets":[
 {"id":"mh1abc","name":"Limpo","tag":"Limpo","created":1765000000000,"dump":{"20 00 06 00":[1,2,3]}},
 {"id":"mh2def","name":"Solo","tag":"Lead","created":1765000000001,"from":"A: CH1","dump":{"20 00 00 00":[83,111,108,111]}}
]}`

func TestPresetsImportExport(t *testing.T) {
	apiDePresets(t)
	dir := t.TempDir()
	lib := filepath.Join(dir, "presets.json")
	if err := os.WriteFile(lib, []byte(libApp), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := cmdPresets([]string{"import", lib}); err != nil {
		t.Fatal(err)
	}
	// de novo: pula os dois (sem erro); com --overwrite substitui (versão 2)
	if err := cmdPresets([]string{"import", lib}); err != nil {
		t.Fatal(err)
	}
	if err := cmdPresets([]string{"import", "--overwrite", lib}); err != nil {
		t.Fatal(err)
	}
	p, err := findPreset("mh2def")
	if err != nil || p.Version != 2 || p.From != "A: CH1" || len(p.Dump["20 00 00 00"]) != 4 {
		t.Fatalf("depois do import: %+v %v", p, err)
	}

	// put com a versão do arquivo; versão velha = conflito
	p.Name = "Solo 2"
	file := filepath.Join(dir, "p.json")
	if err := writeJSONFile(file, p); err != nil {
		t.Fatal(err)
	}
	if err := cmdPresets([]string{"put", file}); err != nil {
		t.Fatal(err)
	}
	err = cmdPresets([]string{"put", file})
	if ae, ok := err.(*APIError); !ok || ae.Status != 409 || !strings.Contains(string(ae.Current), `"version":3`) {
		t.Fatalf("esperava 409, veio %v", err)
	}

	// rm sem versão usa a atual; o apagado some do export
	if err := cmdPresets([]string{"rm", "mh1abc"}); err != nil {
		t.Fatal(err)
	}
	if q, _ := findPreset("mh1abc"); q == nil || !q.Deleted {
		t.Fatalf("tombstone: %+v", q)
	}
	out := filepath.Join(dir, "exp")
	if err := cmdPresets([]string{"export", out}); err != nil {
		t.Fatal(err)
	}
	var exp appLibrary
	if err := readJSONFile(filepath.Join(out, "presets.json"), &exp); err != nil {
		t.Fatal(err)
	}
	if exp.V != 1 || len(exp.Presets) != 1 || exp.Presets[0].Name != "Solo 2" || exp.Presets[0].From != "A: CH1" {
		t.Fatalf("export %+v", exp)
	}
	if _, err := os.Stat(filepath.Join(out, "mh2def.json")); err != nil {
		t.Fatal(err)
	}

	// importar de novo ressuscita o apagado (usa a versão do tombstone)
	if err := cmdPresets([]string{"import", lib}); err != nil {
		t.Fatal(err)
	}
	if q, _ := findPreset("mh1abc"); q == nil || q.Deleted {
		t.Fatalf("ressuscitar: %+v", q)
	}
	if err := cmdPresets([]string{"list"}); err != nil {
		t.Fatal(err)
	}
	if err := cmdPresets([]string{"get", "nada"}); err == nil {
		t.Fatal("get inexistente devia falhar")
	}
}
