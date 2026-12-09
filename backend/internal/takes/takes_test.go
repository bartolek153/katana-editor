package takes_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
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

type env struct {
	srv   *httptest.Server
	tok   string
	blob  *blob.Memory
	store *store.Memory
	clock time.Time
}

func newEnv(t *testing.T, params map[string]string) *env {
	t.Helper()
	e := &env{blob: blob.NewMemory(), store: store.NewMemory(), clock: time.UnixMilli(1_700_000_000_000)}
	s := authtest.NewSigner()
	rt := httpapi.NewRouter(s.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	takes.New(e.store, e.blob, config.NewParams(config.MapSource(params), time.Minute), func() time.Time {
		e.clock = e.clock.Add(time.Second)
		return e.clock
	}).Routes(rt)
	e.srv = httptest.NewServer(rt.Handler())
	t.Cleanup(e.srv.Close)
	e.tok = s.Token(nil)
	return e
}

func (e *env) do(t *testing.T, method, path, body string) (int, map[string]any) {
	t.Helper()
	return e.doTok(t, e.tok, method, path, body)
}

func (e *env) doTok(t *testing.T, tok, method, path, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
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

func errOf(m map[string]any) (code, msg string) {
	er, _ := m["error"].(map[string]any)
	code, _ = er["code"].(string)
	msg, _ = er["message"].(string)
	return
}

func takeBody(id string, files ...string) string {
	return `{"id":"` + id + `","title":"Solo em Lá","syncJson":{"song":"stairway","nudgeMs":3},"files":[` +
		strings.Join(files, ",") + `]}`
}

const (
	m4aFile   = `{"name":"t1.m4a","kind":"m4a","size":5,"contentType":"audio/mp4"}`
	videoFile = `{"name":"t1_video.mp4","kind":"video","size":3,"contentType":"video/mp4"}`
)

func (e *env) put(t *testing.T, key, data string) {
	t.Helper()
	if err := e.blob.Put(context.Background(), key, "", bytes.NewBufferString(data)); err != nil {
		t.Fatal(err)
	}
}

func TestFluxoCompleto(t *testing.T) {
	e := newEnv(t, nil)

	st, m := e.do(t, "POST", "/v1/takes", takeBody("tomada_1", m4aFile, videoFile))
	if st != 201 {
		t.Fatalf("criar %d %v", st, m)
	}
	take := m["take"].(map[string]any)
	if take["status"] != "pending" || take["syncJson"].(map[string]any)["song"] != "stairway" {
		t.Fatalf("take %v", take)
	}
	ups := m["uploads"].([]any)
	if len(ups) != 2 {
		t.Fatalf("uploads %v", ups)
	}
	u0 := ups[0].(map[string]any)
	if u0["name"] != "t1.m4a" || u0["method"] != "PUT" || !strings.Contains(u0["url"].(string), "takes%2Ftomada_1%2Ft1.m4a") ||
		u0["headers"].(map[string]any)["Content-Type"] != "audio/mp4" || u0["expiresAt"] == nil {
		t.Fatalf("upload %v", u0)
	}

	// Antes de subir: GET sem downloads, complete diz o que falta.
	if st, m := e.do(t, "GET", "/v1/takes/tomada_1", ""); st != 200 || len(m["downloads"].([]any)) != 0 {
		t.Fatalf("get pendente %d %v", st, m)
	}
	st, m = e.do(t, "POST", "/v1/takes/tomada_1/complete", "")
	if code, msg := errOf(m); st != 409 || code != "conflict" || !strings.Contains(msg, "t1.m4a não chegou") ||
		!strings.Contains(msg, "t1_video.mp4 não chegou") {
		t.Fatalf("complete vazio %d %v", st, m)
	}

	// Um com tamanho errado.
	e.put(t, "takes/tomada_1/t1.m4a", "abcde")
	e.put(t, "takes/tomada_1/t1_video.mp4", "ab")
	st, m = e.do(t, "POST", "/v1/takes/tomada_1/complete", "")
	if _, msg := errOf(m); st != 409 || !strings.Contains(msg, "t1_video.mp4 tem 2 bytes, esperado 3") || strings.Contains(msg, "t1.m4a") {
		t.Fatalf("tamanho errado %d %v", st, m)
	}

	e.put(t, "takes/tomada_1/t1_video.mp4", "abc")
	if st, m := e.do(t, "POST", "/v1/takes/tomada_1/complete", ""); st != 200 || m["status"] != "ready" {
		t.Fatalf("complete %d %v", st, m)
	}
	// Repetir o complete é inofensivo.
	if st, m := e.do(t, "POST", "/v1/takes/tomada_1/complete", ""); st != 200 || m["status"] != "ready" {
		t.Fatalf("complete de novo %d %v", st, m)
	}

	st, m = e.do(t, "GET", "/v1/takes/tomada_1", "")
	if st != 200 {
		t.Fatalf("get %d %v", st, m)
	}
	dl := m["downloads"].([]any)
	if len(dl) != 2 || dl[1].(map[string]any)["name"] != "t1_video.mp4" || dl[1].(map[string]any)["method"] != "GET" {
		t.Fatalf("downloads %v", dl)
	}
	if m["take"].(map[string]any)["syncJson"].(map[string]any)["nudgeMs"] != 3.0 {
		t.Fatalf("syncJson %v", m["take"])
	}

	// Recriar uma tomada pronta = 409.
	if st, m := e.do(t, "POST", "/v1/takes", takeBody("tomada_1", m4aFile)); st != 409 {
		t.Fatalf("recriar pronta %d %v", st, m)
	}

	// Lista: mais recente primeiro, sem syncJson.
	if st, m := e.do(t, "POST", "/v1/takes", takeBody("tomada_2", m4aFile)); st != 201 {
		t.Fatalf("criar 2 %d %v", st, m)
	}
	st, m = e.do(t, "GET", "/v1/takes", "")
	list := m["takes"].([]any)
	if st != 200 || len(list) != 2 || list[0].(map[string]any)["id"] != "tomada_2" || list[1].(map[string]any)["status"] != "ready" {
		t.Fatalf("lista %d %v", st, m)
	}
	if _, ok := list[0].(map[string]any)["syncJson"]; ok {
		t.Fatalf("lista com syncJson %v", list[0])
	}

	// Apagar: arquivos e item somem; apagar de novo (ou id inexistente) = 204.
	if st, _ := e.do(t, "DELETE", "/v1/takes/tomada_1", ""); st != 204 {
		t.Fatalf("delete %d", st)
	}
	for _, k := range e.blob.Keys() {
		if strings.HasPrefix(k, "takes/tomada_1/") {
			t.Fatalf("sobrou %s", k)
		}
	}
	if st, _ := e.do(t, "GET", "/v1/takes/tomada_1", ""); st != 404 {
		t.Fatalf("get apagada %d", st)
	}
	if st, _ := e.do(t, "DELETE", "/v1/takes/tomada_1", ""); st != 204 {
		t.Fatalf("delete de novo %d", st)
	}
	if st, _ := e.do(t, "POST", "/v1/takes/nada/complete", ""); st != 404 {
		t.Fatalf("complete inexistente %d", st)
	}
}

func TestRecriarPendente(t *testing.T) {
	e := newEnv(t, nil)
	if st, m := e.do(t, "POST", "/v1/takes", takeBody("t", m4aFile, videoFile)); st != 201 {
		t.Fatalf("criar %d %v", st, m)
	}
	e.put(t, "takes/t/t1_video.mp4", "abc") // envio interrompido
	st, m := e.do(t, "POST", "/v1/takes", takeBody("t", m4aFile))
	if st != 201 || len(m["uploads"].([]any)) != 1 || len(m["take"].(map[string]any)["files"].([]any)) != 1 {
		t.Fatalf("recriar %d %v", st, m)
	}
	if len(e.blob.Keys()) != 0 {
		t.Fatalf("arquivos da tentativa anterior ficaram: %v", e.blob.Keys())
	}
	e.put(t, "takes/t/t1.m4a", "12345")
	if st, m := e.do(t, "POST", "/v1/takes/t/complete", ""); st != 200 || m["status"] != "ready" {
		t.Fatalf("complete %d %v", st, m)
	}
}

func TestValidacao(t *testing.T) {
	e := newEnv(t, map[string]string{"takes/max_bytes": "10", "takes/max_total_bytes": "12"})
	cases := []struct{ nome, body, want string }{
		{"kind proibido", takeBody("a", `{"name":"a.wav","kind":"wav","size":1,"contentType":"audio/wav"}`), "não permitido"},
		{"kind desconhecido", takeBody("a", `{"name":"a.flac","kind":"flac","size":1,"contentType":"audio/flac"}`), "desconhecido"},
		{"contentType errado", takeBody("a", `{"name":"a.m4a","kind":"m4a","size":1,"contentType":"video/mp4"}`), "contentType"},
		{"grande", takeBody("a", `{"name":"a.m4a","kind":"m4a","size":11,"contentType":"audio/mp4"}`), "por arquivo"},
		{"total", takeBody("a", `{"name":"a.m4a","kind":"m4a","size":7,"contentType":"audio/mp4"}`,
			`{"name":"b.mp4","kind":"video","size":6,"contentType":"video/mp4"}`), "limite de 12"},
		{"repetido", takeBody("a", m4aFile, m4aFile), "repetido"},
		{"nome", takeBody("a", `{"name":"../x.m4a","kind":"m4a","size":1,"contentType":"audio/mp4"}`), "nome"},
		{"nome ponto", takeBody("a", `{"name":"..","kind":"m4a","size":1,"contentType":"audio/mp4"}`), "nome"},
		{"id", takeBody("a/b", m4aFile), "id"},
		{"sem arquivos", takeBody("a"), "files"},
		{"tamanho zero", takeBody("a", `{"name":"a.m4a","kind":"m4a","size":0,"contentType":"audio/mp4"}`), "size"},
		{"sem título", `{"id":"a","title":" ","files":[` + m4aFile + `]}`, "title"},
		{"syncJson lista", `{"id":"a","title":"x","syncJson":[1],"files":[` + m4aFile + `]}`, "objeto"},
		{"syncJson grande", `{"id":"a","title":"x","syncJson":{"x":"` + strings.Repeat("a", takes.MaxSyncJSON) + `"},"files":[` + m4aFile + `]}`, "64 KB"},
		{"campo a mais", `{"id":"a","title":"x","files":[` + m4aFile + `],"z":1}`, "JSON"},
	}
	for _, c := range cases {
		st, m := e.do(t, "POST", "/v1/takes", c.body)
		if code, msg := errOf(m); st != 400 || code != "bad_request" || !strings.Contains(msg, c.want) {
			t.Errorf("%s: %d %v", c.nome, st, m)
		}
	}
	// contentType vazio é completado pelo kind.
	st, m := e.do(t, "POST", "/v1/takes", takeBody("ok", `{"name":"a.m4a","kind":"m4a","size":1,"contentType":""}`))
	if st != 201 || m["take"].(map[string]any)["files"].([]any)[0].(map[string]any)["contentType"] != "audio/mp4" {
		t.Fatalf("contentType padrão %d %v", st, m)
	}
	var it takes.Item
	if err := e.store.Get(context.Background(), store.UserPK, takes.SK("ok"), &it); err != nil || it.Status != "pending" {
		t.Fatalf("item %v %+v", err, it)
	}
}

func TestKindsDoSSM(t *testing.T) {
	e := newEnv(t, map[string]string{"takes/allowed_kinds": "m4a, video, mix,dry"})
	st, m := e.do(t, "POST", "/v1/takes", takeBody("w",
		`{"name":"t_mix.wav","kind":"mix","size":1,"contentType":"audio/wav"}`,
		`{"name":"t_seco.wav","kind":"dry","size":1,"contentType":"audio/wav"}`))
	if st != 201 {
		t.Fatalf("mix/dry %d %v", st, m)
	}
	if st, _ := e.do(t, "POST", "/v1/takes", takeBody("w2", `{"name":"t.wav","kind":"wav","size":1,"contentType":"audio/wav"}`)); st != 400 {
		t.Fatalf("wav %d", st)
	}
}

func TestSemToken(t *testing.T) {
	e := newEnv(t, nil)
	for _, r := range [][2]string{{"GET", "/v1/takes"}, {"POST", "/v1/takes"}, {"GET", "/v1/takes/a"},
		{"DELETE", "/v1/takes/a"}, {"POST", "/v1/takes/a/complete"}} {
		if st, m := e.doTok(t, "", r[0], r[1], takeBody("a", m4aFile)); st != 401 {
			t.Errorf("%s %s: %d %v", r[0], r[1], st, m)
		}
		if st, _ := e.doTok(t, "lixo", r[0], r[1], ""); st != 401 {
			t.Errorf("%s %s token ruim: %d", r[0], r[1], st)
		}
	}
	if len(e.blob.Keys()) != 0 {
		t.Fatal("blob mexido sem auth")
	}
}
