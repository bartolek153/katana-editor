package posts

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/instagram/igtest"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// queued cria uma tomada pronta e um post queued pela API; devolve o id.
func (e *env) queued(t *testing.T) string {
	t.Helper()
	e.putTake(t, "t1", "ready", syncExample)
	st, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1","caption":"legenda"}`)
	if st != 202 {
		t.Fatalf("%d %v", st, m)
	}
	return m["id"].(string)
}

func TestPublicarSucesso(t *testing.T) {
	e := newEnv(t, nil)
	e.ig.Set(func(s *igtest.Server) { s.Statuses = []string{"IN_PROGRESS", "IN_PROGRESS", "FINISHED"} })
	id := e.queued(t)
	if err := e.svc.Handle(context.Background(), Event{Type: EventPublish, PostID: id}); err != nil {
		t.Fatal(err)
	}
	p := e.post(t, id)
	if p.Status != StatusPublished || p.IGContainerID != "container-1" || p.IGMediaID != "media-container-1" ||
		!strings.HasPrefix(p.Permalink, "https://www.instagram.com/reel/") || p.Error != "" {
		t.Fatalf("%+v", p)
	}
	e.ig.Set(func(s *igtest.Server) {
		if s.LastVideoURL != "https://blob.test/takes%2Ft1%2Fa_video.mp4" || s.LastCaption != "legenda" {
			t.Errorf("container: %q %q", s.LastVideoURL, s.LastCaption)
		}
	})
	if _, _, calls, _ := e.ig.Counts(); calls != 3 {
		t.Fatalf("consultas de status %d", calls)
	}

	// Idempotente: de novo não cria nem publica.
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if c, pub, _, _ := e.ig.Counts(); c != 1 || pub != 1 {
		t.Fatalf("repetiu: creates %d publishes %d", c, pub)
	}
}

func TestPublicarErroDoContainer(t *testing.T) {
	e := newEnv(t, nil)
	e.ig.Set(func(s *igtest.Server) {
		s.Statuses = []string{"IN_PROGRESS", "ERROR"}
		s.StatusMessage = "2207026 formato de vídeo não suportado"
	})
	id := e.queued(t)
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	p := e.post(t, id)
	if p.Status != StatusFailed || !strings.Contains(p.Error, "formato de vídeo") || p.IGMediaID != "" {
		t.Fatalf("%+v", p)
	}
	if _, pub, _, _ := e.ig.Counts(); pub != 0 {
		t.Fatal("publicou com erro")
	}
	// Falha registrada: repetir não tenta de novo.
	_ = e.svc.Publish(context.Background(), id)
	if c, _, _, _ := e.ig.Counts(); c != 1 {
		t.Fatalf("creates %d", c)
	}
}

func TestPublicarErroDaGraphAPI(t *testing.T) {
	e := newEnv(t, nil)
	e.ig.Set(func(s *igtest.Server) { s.FailCreate = "Invalid parameter" })
	id := e.queued(t)
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if p := e.post(t, id); p.Status != StatusFailed || !strings.Contains(p.Error, "Invalid parameter") || !strings.Contains(p.Error, "100") {
		t.Fatalf("%+v", p)
	}
}

func TestPublicarTimeout(t *testing.T) {
	e := newEnv(t, nil)
	e.ig.Set(func(s *igtest.Server) { s.Statuses = []string{"IN_PROGRESS"} })
	id := e.queued(t)
	start := time.Now()
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatal("não respeitou o prazo")
	}
	p := e.post(t, id)
	if p.Status != StatusFailed || !strings.Contains(p.Error, "não terminou") {
		t.Fatalf("%+v", p)
	}
	if _, _, calls, _ := e.ig.Counts(); calls < 3 {
		t.Fatalf("poucas consultas %d", calls)
	}
}

func TestRetomaContainerDeExecucaoAnterior(t *testing.T) {
	e := newEnv(t, nil)
	id := e.queued(t)
	// Simula worker que morreu depois de criar o container: processing antigo, com container.
	p := e.post(t, id)
	p.Status, p.IGContainerID = StatusProcessing, "container-9"
	p.UpdatedAt = t0.Add(-time.Hour).UnixMilli()
	if err := e.st.Put(context.Background(), store.UserPK, postSK(id), &p, store.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	got := e.post(t, id)
	if got.Status != StatusPublished || got.IGMediaID != "media-container-9" {
		t.Fatalf("%+v", got)
	}
	if c, _, _, _ := e.ig.Counts(); c != 0 {
		t.Fatalf("criou outro container (%d)", c)
	}
}

func TestProcessingRecenteNaoDuplica(t *testing.T) {
	e := newEnv(t, nil)
	id := e.queued(t)
	p := e.post(t, id)
	p.Status = StatusProcessing
	p.UpdatedAt = t0.UnixMilli()
	_ = e.st.Put(context.Background(), store.UserPK, postSK(id), &p, store.PutOptions{})
	if err := e.svc.Publish(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if c, _, _, _ := e.ig.Counts(); c != 0 {
		t.Fatal("publicou em paralelo")
	}
}

func TestRunDue(t *testing.T) {
	e := newEnv(t, nil)
	e.putTake(t, "t1", "ready", nil)
	_, m := e.do(t, "POST", "/v1/posts", `{"takeId":"t1","publishAt":"2026-12-08T13:00:00-03:00"}`) // 16:00Z
	vencido := m["id"].(string)
	_, m = e.do(t, "POST", "/v1/posts", `{"takeId":"t1","publishAt":"2026-12-25T10:00:00-03:00"}`)
	futuro := m["id"].(string)
	_, m = e.do(t, "POST", "/v1/posts", `{"takeId":"t1"}`)
	fila := m["id"].(string)

	e.now = t0.Add(90 * time.Minute) // 16:30Z: o primeiro venceu; o queued está parado há 90 min
	if err := e.svc.Handle(context.Background(), Event{Type: EventRunDue}); err != nil {
		t.Fatal(err)
	}
	if p := e.post(t, vencido); p.Status != StatusPublished {
		t.Fatalf("vencido %+v", p)
	}
	if p := e.post(t, fila); p.Status != StatusPublished {
		t.Fatalf("fila %+v", p)
	}
	if p := e.post(t, futuro); p.Status != StatusScheduled {
		t.Fatalf("futuro %+v", p)
	}
	if _, pub, _, _ := e.ig.Counts(); pub != 2 {
		t.Fatalf("publicações %d", pub)
	}
}

func TestRefreshToken(t *testing.T) {
	e := newEnv(t, config.MapSource{"instagram/token": igtest.Token})
	w := &fakeWriter{}
	e.svc.d.ParamWriter = w
	if err := e.svc.Handle(context.Background(), Event{Type: EventRefreshIGToken}); err != nil {
		t.Fatal(err)
	}
	if w.got["instagram/token"] != "secure:token-novo" || w.got["instagram/token_expires_at"] == "" {
		t.Fatalf("%v", w.got)
	}
	if _, _, _, r := e.ig.Counts(); r != 1 {
		t.Fatalf("renovações %d", r)
	}

	// Sem token no SSM: erro.
	e2 := newEnv(t, nil)
	e2.svc.d.ParamWriter = &fakeWriter{}
	if err := e2.svc.RefreshToken(context.Background()); err == nil {
		t.Fatal("sem token deveria falhar")
	}
}

func TestEventoDesconhecido(t *testing.T) {
	e := newEnv(t, nil)
	if err := e.svc.Handle(context.Background(), Event{Type: "outro"}); err == nil {
		t.Fatal("aceitou evento desconhecido")
	}
	if err := e.svc.Handle(context.Background(), Event{Type: EventPublish}); err == nil {
		t.Fatal("aceitou publish sem postId")
	}
	if err := e.svc.Publish(context.Background(), "nao-existe"); err != nil {
		t.Fatalf("post inexistente deve terminar sem erro: %v", err)
	}
}
