package reports_test

import (
	"context"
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
	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/githubissues"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/reports"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// fakeGitHub imita POST /repos/{dono}/{repo}/issues.
type fakeGitHub struct {
	mu     sync.Mutex
	issues []map[string]any
	paths  []string
	fail   int // próximas N chamadas devolvem 500
}

func (f *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer tk-teste" || r.Header.Get("X-GitHub-Api-Version") != "2022-11-28" {
		w.WriteHeader(401)
		_, _ = w.Write([]byte(`{"message":"Bad credentials"}`))
		return
	}
	if f.fail > 0 {
		f.fail--
		w.WriteHeader(500)
		_, _ = w.Write([]byte(`{"message":"fora"}`))
		return
	}
	var v map[string]any
	_ = json.NewDecoder(r.Body).Decode(&v)
	f.issues = append(f.issues, v)
	f.paths = append(f.paths, r.URL.Path)
	n := len(f.issues)
	w.WriteHeader(201)
	_ = json.NewEncoder(w).Encode(map[string]any{"number": 100 + n, "html_url": "https://github.com/dono/repo/issues/" + itoa(100+n)})
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func (f *fakeGitHub) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.issues) }
func (f *fakeGitHub) last() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.issues[len(f.issues)-1]
}

type env struct {
	srv    *httptest.Server
	tok    string
	gh     *fakeGitHub
	blob   *blob.Memory
	store  *store.Memory
	params config.MapSource
	now    time.Time
	mu     sync.Mutex
}

func (e *env) clock() time.Time { e.mu.Lock(); defer e.mu.Unlock(); return e.now }
func (e *env) set(t time.Time)  { e.mu.Lock(); e.now = t; e.mu.Unlock() }

func newEnv(t *testing.T, params config.MapSource) *env {
	t.Helper()
	e := &env{gh: &fakeGitHub{}, blob: blob.NewMemory(), store: store.NewMemory(), params: params,
		now: time.Date(2026, 12, 8, 15, 0, 0, 0, time.UTC)}
	ghSrv := httptest.NewServer(e.gh)
	t.Cleanup(ghSrv.Close)
	gh := &githubissues.Client{BaseURL: ghSrv.URL, Token: func(context.Context) (string, error) { return "tk-teste", nil }}
	s := authtest.NewSigner()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	rt := httpapi.NewRouter(s.Verifier(), quiet)
	m := reports.New(e.store, e.blob, config.NewParams(params, time.Minute), gh, e.clock)
	m.Log = quiet
	m.Routes(rt)
	e.srv = httptest.NewServer(rt.Handler())
	t.Cleanup(e.srv.Close)
	e.tok = s.Token(nil)
	return e
}

func baseParams() config.MapSource {
	return config.MapSource{"github/repo": "dono/repo", "github/labels_bug": "bug,via-app", "reports/daily_limit": "20"}
}

func (e *env) do(t *testing.T, method, path, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+e.tok)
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

func reportOf(m map[string]any) map[string]any {
	r, _ := m["report"].(map[string]any)
	return r
}

const bugBody = `{"kind":"bug","title":"Knob do GAIN trava @octocat","description":"Ao girar rápido trava. cc @bartolek153 e @org/time",
"app":{"version":"0.1.0","build":"34"},"device":{"model":"Moto | G84\nx","android":"14"},
"amp":{"model":"KATANA-50 Gen 3","firmware":"1.07"},
"log":"SEGREDO-DO-LOG linha 1\nlinha 2","screenshot":{"contentType":"image/png","size":1234}}`

func TestBugFlow(t *testing.T) {
	e := newEnv(t, baseParams())
	st, m := e.do(t, "POST", "/v1/reports", bugBody)
	if st != 201 {
		t.Fatalf("criar %d %v", st, m)
	}
	rep := reportOf(m)
	id, _ := rep["id"].(string)
	if id == "" || rep["status"] != "draft" || rep["hasLog"] != true || rep["hasScreenshot"] != false {
		t.Fatalf("report %v", rep)
	}
	up, _ := m["screenshotUpload"].(map[string]any)
	if up["method"] != "PUT" || !strings.Contains(up["url"].(string), "reports%2F"+id+"%2Fscreenshot.png") {
		t.Fatalf("upload %v", up)
	}
	rc, err := e.blob.Get(context.Background(), "reports/"+id+"/log.txt")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(rc)
	if !strings.HasPrefix(string(b), "SEGREDO-DO-LOG") {
		t.Fatalf("log %q", b)
	}

	// Sem o print ainda: GET não dá link de print.
	_, m = e.do(t, "GET", "/v1/reports/"+id, "")
	if m["screenshot"] != nil || m["log"] == nil {
		t.Fatalf("get antes do print %v", m)
	}
	// O app sobe o print.
	if err := e.blob.Put(context.Background(), "reports/"+id+"/screenshot.png", "image/png", strings.NewReader("png")); err != nil {
		t.Fatal(err)
	}

	st, m = e.do(t, "POST", "/v1/reports/"+id+"/submit", "")
	if st != 200 || m["issueNumber"] != 101.0 || m["status"] != "submitted" || m["hasScreenshot"] != true ||
		m["issueUrl"] != "https://github.com/dono/repo/issues/101" {
		t.Fatalf("submit %d %v", st, m)
	}
	is := e.gh.last()
	if e.gh.paths[0] != "/repos/dono/repo/issues" {
		t.Fatalf("path %v", e.gh.paths)
	}
	labels, _ := json.Marshal(is["labels"])
	if string(labels) != `["bug","via-app"]` {
		t.Fatalf("labels %s", labels)
	}
	title, body := is["title"].(string), is["body"].(string)
	for _, want := range []string{
		"Ao girar rápido trava.", "| App | 0.1.0 (build 34) |", "| Android | 14 |", `| Celular | Moto \| G84 x |`,
		"| Amp | KATANA-50 Gen 3 · firmware 1.07 |", "log ✓ / print ✓", "ID do reporte: `" + id + "`",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("corpo sem %q:\n%s", want, body)
		}
	}
	// Nada privado e nenhuma menção ativa.
	for _, bad := range []string{"SEGREDO-DO-LOG", "blob.test", "http://", "@octocat", "@bartolek153", "@org"} {
		if strings.Contains(body, bad) || strings.Contains(title, bad) {
			t.Errorf("issue contém %q:\n%s\n%s", bad, title, body)
		}
	}
	if !strings.Contains(body, "@\u200bbartolek153") || !strings.Contains(title, "@\u200boctocat") {
		t.Errorf("menções não neutralizadas: %q / %q", title, body)
	}

	// Idempotente.
	st, m = e.do(t, "POST", "/v1/reports/"+id+"/submit", "")
	if st != 200 || m["issueNumber"] != 101.0 || e.gh.count() != 1 {
		t.Fatalf("2º submit %d %v (issues %d)", st, m, e.gh.count())
	}

	// GET com os links.
	st, m = e.do(t, "GET", "/v1/reports/"+id, "")
	l, _ := m["log"].(map[string]any)
	s, _ := m["screenshot"].(map[string]any)
	if st != 200 || l["method"] != "GET" || s["method"] != "GET" || reportOf(m)["issueNumber"] != 101.0 {
		t.Fatalf("get %d %v", st, m)
	}
	if st, m := e.do(t, "GET", "/v1/reports/naoexiste", ""); st != 404 || errCode(m) != "not_found" {
		t.Fatalf("get 404 %d %v", st, m)
	}
	if st, _ := e.do(t, "POST", "/v1/reports/x.y/submit", ""); st != 404 {
		t.Fatalf("id inválido %d", st)
	}
}

func TestIdeaWithoutDevice(t *testing.T) {
	p := baseParams()
	p["github/labels_idea"] = "enhancement, via-app"
	e := newEnv(t, p)
	st, m := e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Modo escuro mais escuro"}`)
	if st != 201 || m["screenshotUpload"] != nil {
		t.Fatalf("criar %d %v", st, m)
	}
	id := reportOf(m)["id"].(string)
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 200 || m["hasLog"] != false {
		t.Fatalf("submit %d %v", st, m)
	}
	is := e.gh.last()
	labels, _ := json.Marshal(is["labels"])
	body := is["body"].(string)
	if string(labels) != `["enhancement","via-app"]` || !strings.Contains(body, "_(sem descrição)_") ||
		!strings.Contains(body, "| App | — |") || !strings.Contains(body, "log — / print —") {
		t.Fatalf("issue %s\n%s", labels, body)
	}
}

func TestValidation(t *testing.T) {
	e := newEnv(t, baseParams())
	for _, b := range []string{
		`{"kind":"bug","title":"Sem aparelho"}`,
		`{"kind":"outro","title":"abc"}`,
		`{"kind":"idea","title":"ab"}`,
		`{"kind":"idea","title":"` + strings.Repeat("x", 121) + `"}`,
		`{"kind":"idea","title":"abc","extra":1}`,
		`{"kind":"idea","title":"abc","screenshot":{"contentType":"image/gif","size":10}}`,
		`{"kind":"idea","title":"abc","screenshot":{"contentType":"image/png","size":6000000}}`,
		`{"kind":"idea","title":"abc","description":"` + strings.Repeat("x", 8001) + `"}`,
	} {
		if st, m := e.do(t, "POST", "/v1/reports", b); st != 400 || errCode(m) != "bad_request" {
			t.Errorf("%.60s → %d %v", b, st, m)
		}
	}
	// 120 caracteres com acento ainda passam (conta caracteres, não bytes).
	if st, m := e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"`+strings.Repeat("ã", 120)+`"}`); st != 201 {
		t.Errorf("120 runas %d %v", st, m)
	}
}

func TestDailyLimit(t *testing.T) {
	p := baseParams()
	p["reports/daily_limit"] = "2"
	e := newEnv(t, p)
	idea := `{"kind":"idea","title":"Ideia qualquer"}`
	// 23:30 em São Paulo do dia 07 = 02:30 UTC do dia 08: conta para o dia 07.
	e.set(time.Date(2026, 12, 8, 2, 30, 0, 0, time.UTC))
	if st, _ := e.do(t, "POST", "/v1/reports", idea); st != 201 {
		t.Fatal(st)
	}
	e.set(time.Date(2026, 12, 8, 3, 30, 0, 0, time.UTC)) // 00:30 do dia 08 em SP
	for i := 0; i < 2; i++ {
		if st, m := e.do(t, "POST", "/v1/reports", idea); st != 201 {
			t.Fatalf("%d: %d %v", i, st, m)
		}
	}
	if st, m := e.do(t, "POST", "/v1/reports", idea); st != 429 || errCode(m) != "rate_limited" {
		t.Fatalf("limite %d %v", st, m)
	}
	e.set(time.Date(2026, 12, 9, 3, 1, 0, 0, time.UTC)) // 00:01 do dia 09 em SP
	if st, _ := e.do(t, "POST", "/v1/reports", idea); st != 201 {
		t.Fatalf("dia seguinte %d", st)
	}
}

func TestUpstreamErrorAndRetry(t *testing.T) {
	e := newEnv(t, baseParams())
	_, m := e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Tentar de novo"}`)
	id := reportOf(m)["id"].(string)
	e.gh.fail = 1
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 502 || errCode(m) != "upstream" {
		t.Fatalf("502 %d %v", st, m)
	}
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 200 || m["issueNumber"] != 101.0 {
		t.Fatalf("retentativa %d %v", st, m)
	}
}

func TestSubmitInProgress(t *testing.T) {
	e := newEnv(t, baseParams())
	_, m := e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Concorrente"}`)
	id := reportOf(m)["id"].(string)
	ctx := context.Background()
	var it map[string]any
	if err := e.store.Get(ctx, store.UserPK, "REPORT#"+id, &it); err != nil {
		t.Fatal(err)
	}
	it["submittingUntil"] = e.clock().Add(30 * time.Second).UnixMilli()
	if err := e.store.Put(ctx, store.UserPK, "REPORT#"+id, it, store.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 409 || errCode(m) != "conflict" || e.gh.count() != 0 {
		t.Fatalf("em andamento %d %v", st, m)
	}
	e.set(e.clock().Add(time.Minute)) // trava venceu
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 200 {
		t.Fatalf("depois da trava %d %v", st, m)
	}
}

func TestTemplateAndConfig(t *testing.T) {
	p := baseParams()
	p["github/issue_template"] = "{{.Description}} — {{.Kind}} {{.ID}} {{.Device}}"
	e := newEnv(t, p)
	_, m := e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Modelo","description":"oi @fulano"}`)
	id := reportOf(m)["id"].(string)
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 200 {
		t.Fatalf("%d %v", st, m)
	}
	if b := e.gh.last()["body"]; b != "oi @\u200bfulano — idea "+id+" —" {
		t.Fatalf("modelo %q", b)
	}

	// Modelo inválido = padrão.
	p["github/issue_template"] = "{{.NaoExiste"
	e = newEnv(t, p)
	_, m = e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Modelo ruim"}`)
	id = reportOf(m)["id"].(string)
	if st, _ := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 200 || !strings.Contains(e.gh.last()["body"].(string), "ID do reporte") {
		t.Fatalf("fallback %d", st)
	}

	// Sem repo configurado: erro do servidor, não do GitHub, e o reporte continua como rascunho.
	delete(p, "github/repo")
	e = newEnv(t, p)
	_, m = e.do(t, "POST", "/v1/reports", `{"kind":"idea","title":"Sem repo"}`)
	id = reportOf(m)["id"].(string)
	if st, m := e.do(t, "POST", "/v1/reports/"+id+"/submit", ""); st != 500 || errCode(m) != "internal" {
		t.Fatalf("sem repo %d %v", st, m)
	}
	if _, m := e.do(t, "GET", "/v1/reports/"+id, ""); reportOf(m)["status"] != "draft" {
		t.Fatalf("status %v", m)
	}
}
