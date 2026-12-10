package posts

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"github.com/bartolek153/katana-editor/backend/internal/auth/authtest"
	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/instagram"
	"github.com/bartolek153/katana-editor/backend/internal/instagram/igtest"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// ---------- fakes ----------

type fakeInvoker struct {
	mu   sync.Mutex
	evs  []Event
	fail error
}

func (f *fakeInvoker) Invoke(_ context.Context, ev Event) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return f.fail
	}
	f.evs = append(f.evs, ev)
	return nil
}

type fakeScheduler struct {
	mu      sync.Mutex
	created map[string]time.Time
	events  map[string]Event
	deleted []string
	fail    error
}

func (f *fakeScheduler) CreateAt(_ context.Context, name string, at time.Time, ev Event) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return f.fail
	}
	if f.created == nil {
		f.created, f.events = map[string]time.Time{}, map[string]Event{}
	}
	f.created[name], f.events[name] = at, ev
	return nil
}

func (f *fakeScheduler) Delete(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, name)
	delete(f.created, name)
	return nil
}

type fakeWriter struct{ got map[string]string }

func (f *fakeWriter) Put(_ context.Context, name, value string, secure bool) error {
	if f.got == nil {
		f.got = map[string]string{}
	}
	if secure {
		value = "secure:" + value
	}
	f.got[name] = value
	return nil
}

type env struct {
	svc   *Service
	st    *store.Memory
	bl    *blob.Memory
	inv   *fakeInvoker
	sch   *fakeScheduler
	ig    *igtest.Server
	now   time.Time
	srv   *httptest.Server
	token string
}

var t0 = time.Date(2026, 12, 8, 15, 0, 0, 0, time.UTC) // 12:00 em São Paulo

func newEnv(t *testing.T, params config.MapSource) *env {
	t.Helper()
	e := &env{st: store.NewMemory(), bl: blob.NewMemory(), inv: &fakeInvoker{}, sch: &fakeScheduler{}, ig: igtest.New(t), now: t0}
	if params == nil {
		params = config.MapSource{}
	}
	e.svc = New(Deps{
		Store: e.st, Blob: e.bl, Params: config.NewParams(params, time.Minute),
		Invoker: e.inv, Scheduler: e.sch, Now: func() time.Time { return e.now },
		Log:          slog.New(slog.NewTextHandler(io.Discard, nil)),
		Instagram:    func(context.Context) (instagram.Client, error) { return e.ig.Graph(false), nil },
		PollInterval: 2 * time.Millisecond, PollTimeout: 100 * time.Millisecond,
	})
	signer := authtest.NewSigner()
	rt := httpapi.NewRouter(signer.Verifier(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	e.svc.Routes(rt)
	e.srv = httptest.NewServer(rt.Handler())
	t.Cleanup(e.srv.Close)
	e.token = signer.Token(nil)
	return e
}

// putTake grava uma tomada como o módulo de tomadas grava.
func (e *env) putTake(t *testing.T, id, status string, sync any, files ...takeFile) {
	t.Helper()
	if files == nil {
		files = []takeFile{{Name: "a.m4a", Kind: "m4a", Size: 10, ContentType: "audio/mp4"},
			{Name: "a_video.mp4", Kind: "video", Size: 100, ContentType: "video/mp4"}}
	}
	item := map[string]any{"id": id, "title": "Riff em Lá", "syncJson": sync, "files": files, "status": status,
		"createdAt": t0.Add(-time.Hour).UnixMilli()}
	if err := e.st.Put(context.Background(), store.UserPK, takeSK(id), item, store.PutOptions{}); err != nil {
		t.Fatal(err)
	}
}

func (e *env) do(t *testing.T, method, path, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+e.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	return resp.StatusCode, m
}

func (e *env) post(t *testing.T, id string) Post {
	t.Helper()
	var p Post
	if err := e.st.Get(context.Background(), store.UserPK, postSK(id), &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func errCode(m map[string]any) string {
	er, _ := m["error"].(map[string]any)
	s, _ := er["code"].(string)
	return s
}

var syncExample = map[string]any{
	"version": 2, "title": "outro título", "startedAt": t0.Add(-2 * time.Hour).UnixMilli(),
	"timbre": map[string]any{"name": "Crunch do Slash", "dump": map[string]any{}},
	"song":   map[string]any{"id": "s1", "file": "music/x.wav", "title": "Sweet Child", "bpm": 125.4},
}

// ---------- legenda ----------

func TestLegenda(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", syncExample)
	st, m := e.do(t, "GET", "/v1/posts/preview-caption?takeId=t1", "")
	want := "Riff em Lá · Sweet Child\nTimbre: Crunch do Slash · 125 BPM\n" +
		"Gravado em 08/12/2026 com o BOSS Katana Gen 3 e o Katana Editor.\n\n" + DefaultHashtags
	if st != 200 || m["caption"] != want {
		t.Fatalf("%d %q", st, m["caption"])
	}

	// Sem .sync.json, modelo e hashtags do SSM.
	e = newEnv(t, config.MapSource{
		"instagram/caption_template": "[[.Title]][[if .Song]] ([[.Song]])[[end]] [[.Date]]\n\n\n[[.Timbre]]",
		"instagram/hashtags":         "katana, guitarra #boss",
	})
	e.putTake(t, "t2", "ready", nil)
	_, m = e.do(t, "GET", "/v1/posts/preview-caption?takeId=t2", "")
	if m["caption"] != "Riff em Lá 08/12/2026\n\n#katana #guitarra #boss" {
		t.Fatalf("%q", m["caption"])
	}

	// Modelo inválido → padrão.
	e = newEnv(t, config.MapSource{"instagram/caption_template": "[[.Nada", "instagram/hashtags": ""})
	e.putTake(t, "t3", "ready", `{"song":{"title":"Música"}}`) // syncJson como string JSON
	_, m = e.do(t, "GET", "/v1/posts/preview-caption?takeId=t3", "")
	if c, _ := m["caption"].(string); !strings.HasPrefix(c, "Riff em Lá · Música\nGravado em") {
		t.Fatalf("%q", c)
	}

	if st, m := e.do(t, "GET", "/v1/posts/preview-caption?takeId=nada", ""); st != 404 || errCode(m) != "not_found" {
		t.Fatalf("%d %v", st, m)
	}
}

func TestSyncDocDynamo(t *testing.T) {
	m, _ := attributevalue.MarshalMap(map[string]any{"song": map[string]any{"title": "X", "bpm": 90}})
	for name, av := range map[string]types.AttributeValue{
		"M": &types.AttributeValueMemberM{Value: m},
		"S": &types.AttributeValueMemberS{Value: `{"song":{"title":"X","bpm":90}}`},
		"B": &types.AttributeValueMemberB{Value: []byte(`{"song":{"title":"X","bpm":90}}`)},
	} {
		var tk take
		if err := attributevalue.UnmarshalMapWithOptions(map[string]types.AttributeValue{"syncJson": av}, &tk,
			func(o *attributevalue.DecoderOptions) { o.TagKey = "json" }); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		d := captionData(&tk)
		if d.Song != "X" || d.BPM != "90" {
			t.Fatalf("%s: %+v", name, d)
		}
	}
}

// ---------- API ----------

func TestCriarAgora(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", syncExample)
	st, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1","caption":"minha legenda"}`)
	if st != 202 || m["status"] != StatusQueued || m["caption"] != "minha legenda" || m["file"] != "a_video.mp4" {
		t.Fatalf("%d %v", st, m)
	}
	id := m["id"].(string)
	if len(e.inv.evs) != 1 || e.inv.evs[0] != (Event{Type: EventPublish, PostID: id}) {
		t.Fatalf("invocações %v", e.inv.evs)
	}
	if st, m := e.do(t, "GET", "/v1/posts/"+id, ""); st != 200 || m["id"] != id {
		t.Fatalf("get %d %v", st, m)
	}
	// Não agendado → não cancela.
	if st, m := e.do(t, "DELETE", "/v1/posts/"+id, ""); st != 409 || errCode(m) != "conflict" {
		t.Fatalf("cancelar queued %d %v", st, m)
	}
}

func TestCriarValidacoes(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "pend", "pending", nil)
	e.putTake(t, "semvideo", "ready", nil, takeFile{Name: "a.m4a", Kind: "m4a", Size: 1, ContentType: "audio/mp4"})
	e.putTake(t, "ok", "ready", nil)
	for _, c := range []struct {
		body string
		st   int
	}{
		{`{"takeId":"nada"}`, 404},
		{`{"takeId":""}`, 400},
		{`{"takeId":"pend"}`, 400},
		{`{"takeId":"semvideo"}`, 400},
		{`{"takeId":"ok","file":"a.m4a"}`, 400},
		{`{"takeId":"ok","file":"x.mp4"}`, 400},
		{`{"takeId":"ok","extra":1}`, 400},
		{`{"takeId":"ok","caption":"` + strings.Repeat("é", MaxCaption+1) + `"}`, 400},
		{`{"takeId":"ok","publishAt":"2026-12-08T15:00:30Z"}`, 400}, // menos de 1 min
		{`{"takeId":"ok","publishAt":"2027-03-01T00:00:00Z"}`, 400}, // > 75 dias
	} {
		if st, m := e.do(t, "POST", "/v1/posts", c.body); st != c.st {
			t.Errorf("%s → %d %v", c.body[:min(len(c.body), 60)], st, m)
		}
	}
	if len(e.inv.evs) != 0 {
		t.Fatalf("invocou %v", e.inv.evs)
	}
}

func TestAgendarECancelar(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", syncExample)
	st, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1","publishAt":"2026-12-20T19:00:00-03:00"}`)
	if st != 202 || m["status"] != StatusScheduled || m["publishAt"] != "2026-12-20T22:00:00Z" {
		t.Fatalf("%d %v", st, m)
	}
	id := m["id"].(string)
	name := ScheduleName(id)
	at, ok := e.sch.created[name]
	if !ok || AtExpression(at) != "at(2026-12-20T19:00:00)" || e.sch.events[name] != (Event{EventPublish, id}) {
		t.Fatalf("schedule %v %v", e.sch.created, e.sch.events)
	}
	if !strings.Contains(m["caption"].(string), "Sweet Child") {
		t.Fatalf("legenda do modelo %q", m["caption"])
	}
	if len(e.inv.evs) != 0 {
		t.Fatal("agendado não deve invocar na hora")
	}
	st, m = e.do(t, "DELETE", "/v1/posts/"+id, "")
	if st != 200 || m["status"] != StatusCanceled || len(e.sch.deleted) != 1 || e.sch.deleted[0] != name {
		t.Fatalf("cancelar %d %v %v", st, m, e.sch.deleted)
	}
	if st, _ := e.do(t, "DELETE", "/v1/posts/"+id, ""); st != 409 {
		t.Fatalf("cancelar de novo %d", st)
	}
	if st, _ := e.do(t, "DELETE", "/v1/posts/nada", ""); st != 404 {
		t.Fatalf("cancelar inexistente %d", st)
	}
	// Worker chamado depois do cancelamento não publica.
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if c, _, _, _ := e.ig.Counts(); c != 0 {
		t.Fatal("publicou post cancelado")
	}
}

func TestFalhaAoIniciar(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", nil)
	e.inv.fail = errors.New("lambda fora")
	st, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1"}`)
	if st != 502 || errCode(m) != "upstream" {
		t.Fatalf("%d %v", st, m)
	}
	_, m = e.do(t, "GET", "/v1/posts", "")
	ps := m["posts"].([]any)
	if len(ps) != 1 || ps[0].(map[string]any)["status"] != StatusFailed {
		t.Fatalf("%v", ps)
	}
}

func TestListaMaisRecentesPrimeiro(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", nil)
	var ids []string
	for i := range 3 {
		e.now = t0.Add(time.Duration(i) * time.Minute)
		_, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1"}`)
		ids = append(ids, m["id"].(string))
	}
	st, m := e.do(t, "GET", "/v1/posts", "")
	ps := m["posts"].([]any)
	if st != 200 || len(ps) != 3 || ps[0].(map[string]any)["id"] != ids[2] || ps[2].(map[string]any)["id"] != ids[0] {
		t.Fatalf("%d %v %v", st, ids, ps)
	}
	if !(ids[0] < ids[1] && ids[1] < ids[2]) {
		t.Fatalf("ids fora de ordem %v", ids)
	}

	e2 := newEnv(t, nil)
	if _, m := e2.do(t, "GET", "/v1/posts", ""); m["posts"] == nil {
		t.Fatalf("lista vazia deve ser [] %v", m)
	}
}

func TestSemAWSLocal(t *testing.T) {
	st := store.NewMemory()
	s := New(Deps{Store: st, Blob: blob.NewMemory(), Params: config.NewParams(config.MapSource{}, time.Minute),
		Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err := s.d.Invoker.Invoke(context.Background(), Event{}); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
}
