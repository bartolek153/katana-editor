package presets_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/presets"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// relógio controlado pelos testes
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

type env struct {
	t     *testing.T
	srv   *httptest.Server
	tok   string
	clk   *clock
	store *store.Memory
}

func setup(t *testing.T) *env {
	t.Helper()
	s := authtest.NewSigner()
	clk := &clock{t: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	mem := store.NewMemory()
	mem.Now = clk.Now
	rt := httpapi.NewRouter(s.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	presets.New(mem, clk.Now).Routes(rt)
	srv := httptest.NewServer(rt.Handler())
	t.Cleanup(srv.Close)
	return &env{t: t, srv: srv, tok: s.Token(nil), clk: clk, store: mem}
}

type resp struct {
	status int
	body   map[string]any
	etag   string
}

func (e *env) do(method, path, ifMatch, body string) resp {
	e.t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+e.tok)
	if ifMatch != "" {
		req.Header.Set("If-Match", ifMatch)
	}
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer r.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(r.Body).Decode(&m)
	return resp{r.StatusCode, m, r.Header.Get("ETag")}
}

func errOf(m map[string]any) map[string]any { e, _ := m["error"].(map[string]any); return e }

const body1 = `{"name":"Lead do solo","tag":"Lead","created":1765000000000,"from":"A: CH1",
	"dump":{"20 00 00 00":[75,65,84,65,78,65,32,32,32,32,32,32,32,32,32,32],"20 00 06 00":[50,50,50,50,50,0,0,4,0,1]}}`

func TestCriarAtualizarConflito(t *testing.T) {
	e := setup(t)
	r := e.do("PUT", "/v1/presets/p1", "", body1)
	if r.status != 200 || r.body["version"] != 1.0 || r.body["deleted"] != false || r.etag != `"1"` {
		t.Fatalf("criar: %d %v %q", r.status, r.body, r.etag)
	}
	if r.body["updatedAt"] != float64(e.clk.Now().UnixMilli()) || r.body["id"] != "p1" || r.body["from"] != "A: CH1" {
		t.Fatalf("campos: %v", r.body)
	}
	if _, ok := r.body["expiresAt"]; ok {
		t.Fatal("expiresAt não deve sair na API")
	}
	dump := r.body["dump"].(map[string]any)
	if b := dump["20 00 06 00"].([]any); len(b) != 10 || b[7] != 4.0 {
		t.Fatalf("dump: %v", dump)
	}

	// criar de novo sem If-Match → 409 com o atual
	r = e.do("PUT", "/v1/presets/p1", "", strings.Replace(body1, "Lead do solo", "Outro", 1))
	if er := errOf(r.body); r.status != 409 || er["code"] != "conflict" || er["current"].(map[string]any)["name"] != "Lead do solo" {
		t.Fatalf("criar repetido: %d %v", r.status, r.body)
	}

	// atualizar com a versão certa (aspas e W/ também valem)
	e.clk.add(time.Second)
	r = e.do("PUT", "/v1/presets/p1", `"1"`, strings.Replace(body1, "Lead do solo", "Lead 2", 1))
	if r.status != 200 || r.body["version"] != 2.0 || r.body["name"] != "Lead 2" {
		t.Fatalf("atualizar: %d %v", r.status, r.body)
	}
	r = e.do("PUT", "/v1/presets/p1", `W/"2"`, body1)
	if r.status != 200 || r.body["version"] != 3.0 {
		t.Fatalf("atualizar W/: %d %v", r.status, r.body)
	}

	// versão velha → 409 com o atual (versão 3)
	r = e.do("PUT", "/v1/presets/p1", "1", body1)
	if er := errOf(r.body); r.status != 409 || er["current"].(map[string]any)["version"] != 3.0 {
		t.Fatalf("versão velha: %d %v", r.status, r.body)
	}
	// atualizar o que não existe → 409 sem current
	r = e.do("PUT", "/v1/presets/nada", "1", body1)
	if er := errOf(r.body); r.status != 409 || er["current"] != nil {
		t.Fatalf("atualizar inexistente: %d %v", r.status, r.body)
	}
}

func TestApagarTombstone(t *testing.T) {
	e := setup(t)
	e.do("PUT", "/v1/presets/p1", "", body1)
	e.do("PUT", "/v1/presets/p2", "", body1)

	if r := e.do("DELETE", "/v1/presets/p1", "", ""); r.status != 400 {
		t.Fatalf("sem If-Match: %d %v", r.status, r.body)
	}
	if r := e.do("DELETE", "/v1/presets/nada", "1", ""); r.status != 404 {
		t.Fatalf("inexistente: %d %v", r.status, r.body)
	}
	if r := e.do("DELETE", "/v1/presets/p1", "7", ""); r.status != 409 || errOf(r.body)["current"] == nil {
		t.Fatalf("versão errada: %d %v", r.status, r.body)
	}
	before := e.clk.Now().UnixMilli()
	e.clk.add(time.Second)
	if r := e.do("DELETE", "/v1/presets/p1", "1", ""); r.status != 204 {
		t.Fatalf("apagar: %d %v", r.status, r.body)
	}
	// repetir com a versão do tombstone = idempotente
	if r := e.do("DELETE", "/v1/presets/p1", "2", ""); r.status != 204 {
		t.Fatalf("apagar de novo: %d %v", r.status, r.body)
	}

	// item guardado: deleted, versão 2, expiresAt = agora + 30 dias, sem dump
	var raw struct {
		Deleted   bool             `json:"deleted"`
		Version   int64            `json:"version"`
		ExpiresAt int64            `json:"expiresAt"`
		Dump      map[string][]int `json:"dump"`
	}
	if err := e.store.Get(t.Context(), store.UserPK, "PRESET#p1", &raw); err != nil {
		t.Fatal(err)
	}
	if !raw.Deleted || raw.Version != 2 || raw.ExpiresAt != e.clk.Now().Add(30*24*time.Hour).Unix() || len(raw.Dump) != 0 {
		t.Fatalf("tombstone: %+v", raw)
	}

	// sem since: só p2
	r := e.do("GET", "/v1/presets", "", "")
	if ps := r.body["presets"].([]any); r.status != 200 || len(ps) != 1 || ps[0].(map[string]any)["id"] != "p2" {
		t.Fatalf("lista: %d %v", r.status, r.body)
	}
	// com since anterior ao apagar: o tombstone aparece
	r = e.do("GET", "/v1/presets?since="+itoa(before), "", "")
	ps := r.body["presets"].([]any)
	if len(ps) != 1 || ps[0].(map[string]any)["id"] != "p1" || ps[0].(map[string]any)["deleted"] != true {
		t.Fatalf("since: %v", r.body)
	}

	// criar por cima do tombstone sem If-Match = 409 (current mostra deleted); com a versão dele = volta
	if r := e.do("PUT", "/v1/presets/p1", "", body1); r.status != 409 || errOf(r.body)["current"].(map[string]any)["deleted"] != true {
		t.Fatalf("criar sobre tombstone: %d %v", r.status, r.body)
	}
	if r := e.do("PUT", "/v1/presets/p1", "2", body1); r.status != 200 || r.body["deleted"] != false || r.body["version"] != 3.0 {
		t.Fatalf("ressuscitar: %d %v", r.status, r.body)
	}

	// depois de 30 dias o tombstone some (TTL) e o id pode ser criado de novo
	e.do("DELETE", "/v1/presets/p2", "1", "")
	e.clk.add(31 * 24 * time.Hour)
	if r := e.do("GET", "/v1/presets?since=0", "", ""); len(r.body["presets"].([]any)) != 1 {
		t.Fatalf("depois do TTL: %v", r.body)
	}
	if r := e.do("PUT", "/v1/presets/p2", "", body1); r.status != 200 || r.body["version"] != 1.0 {
		t.Fatalf("recriar: %d %v", r.status, r.body)
	}
}

func TestSince(t *testing.T) {
	e := setup(t)
	e.do("PUT", "/v1/presets/a", "", body1)
	e.clk.add(5 * time.Second)
	r := e.do("GET", "/v1/presets", "", "")
	now := int64(r.body["now"].(float64))
	if want := e.clk.Now().Add(-presets.SinceMargin).UnixMilli(); now != want {
		t.Fatalf("now %d, esperado %d", now, want)
	}
	if ps := r.body["presets"].([]any); len(ps) != 1 {
		t.Fatalf("lista: %v", r.body)
	}
	e.do("PUT", "/v1/presets/b", "", body1)
	r = e.do("GET", "/v1/presets?since="+itoa(now), "", "")
	ps := r.body["presets"].([]any)
	if len(ps) != 1 || ps[0].(map[string]any)["id"] != "b" {
		t.Fatalf("since: %v", r.body)
	}
	if r := e.do("GET", "/v1/presets?since=abc", "", ""); r.status != 400 {
		t.Fatalf("since inválido: %d", r.status)
	}
	// lista vazia sai como [] e não null
	e2 := setup(t)
	if r := e2.do("GET", "/v1/presets", "", ""); r.body["presets"] == nil {
		t.Fatalf("vazia: %v", r.body)
	}
}

func TestValidacao(t *testing.T) {
	e := setup(t)
	long := strings.Repeat("é", 65)
	casos := map[string]struct{ path, body string }{
		"id inválido":       {"/v1/presets/a.b", body1},
		"id longo":          {"/v1/presets/" + strings.Repeat("a", 65), body1},
		"sem nome":          {"/v1/presets/x", `{"name":" ","tag":"","created":1,"dump":{}}`},
		"nome longo":        {"/v1/presets/x", `{"name":"` + long + `","tag":"","created":1,"dump":{}}`},
		"tag longa":         {"/v1/presets/x", `{"name":"a","tag":"` + strings.Repeat("t", 33) + `","created":1,"dump":{}}`},
		"from longo":        {"/v1/presets/x", `{"name":"a","tag":"","from":"` + strings.Repeat("f", 33) + `","created":1,"dump":{}}`},
		"sem created":       {"/v1/presets/x", `{"name":"a","tag":"","dump":{}}`},
		"sem dump":          {"/v1/presets/x", `{"name":"a","tag":"","created":1}`},
		"endereço":          {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20000600":[1]}}`},
		"endereço 3 bytes":  {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20 00 06":[1]}}`},
		"byte 128":          {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20 00 06 00":[1,128]}}`},
		"byte negativo":     {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20 00 06 00":[-1]}}`},
		"bloco vazio":       {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20 00 06 00":[]}}`},
		"endereço repetido": {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{"20 00 0a 00":[1],"20 00 0A 00":[1]}}`},
		"campo a mais":      {"/v1/presets/x", `{"name":"a","tag":"","created":1,"dump":{},"x":1}`},
		"json quebrado":     {"/v1/presets/x", `{"name":`},
		"If-Match":          {"/v1/presets/x?ifmatch", body1},
	}
	for nome, c := range casos {
		im := ""
		if strings.HasSuffix(c.path, "?ifmatch") {
			im = "abc"
		}
		if r := e.do("PUT", c.path, im, c.body); r.status != 400 || errOf(r.body)["code"] != "bad_request" {
			t.Errorf("%s: %d %v", nome, r.status, r.body)
		}
	}
	// minúsculas no endereço são aceitas e guardadas em maiúsculas; nome com 64 caracteres (não bytes) passa
	r := e.do("PUT", "/v1/presets/ok", "", `{"name":"`+strings.Repeat("é", 64)+`","tag":"","created":0,"dump":{"20 00 0a 00":[0,127]}}`)
	if r.status != 200 || r.body["dump"].(map[string]any)["20 00 0A 00"] == nil {
		t.Fatalf("minúsculas: %d %v", r.status, r.body)
	}
	// corpo grande demais → 413
	big := `{"name":"a","tag":"","created":1,"dump":{"20 00 00 00":[` + strings.Repeat("1,", httpapi.MaxBody/2) + `1]}}`
	if r := e.do("PUT", "/v1/presets/big", "", big); r.status != 413 {
		t.Fatalf("grande: %d %v", r.status, r.body)
	}
}

func TestSemToken(t *testing.T) {
	e := setup(t)
	for _, c := range []struct{ m, p string }{{"GET", "/v1/presets"}, {"PUT", "/v1/presets/a"}, {"DELETE", "/v1/presets/a"}} {
		req, _ := http.NewRequest(c.m, e.srv.URL+c.p, strings.NewReader(body1))
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode != 401 {
			t.Errorf("%s %s sem token: %d", c.m, c.p, r.StatusCode)
		}
	}
	e.tok = "lixo"
	if r := e.do("GET", "/v1/presets", "", ""); r.status != 401 {
		t.Fatalf("token inválido: %d", r.status)
	}
}

func itoa(v int64) string { b, _ := json.Marshal(v); return string(b) }
