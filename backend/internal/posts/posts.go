// Package posts publica o vídeo de uma tomada como Reel no Instagram: rotas /v1/posts (criar agora ou agendado,
// listar, consultar, cancelar, prévia da legenda) e a lógica do worker (publish, refresh-ig-token, run-due).
//
// Fluxo: POST /v1/posts grava POST#<id> como queued (e invoca o worker na hora) ou scheduled (e cria o schedule
// "post-<id>" no EventBridge Scheduler, que invoca o worker no horário). O worker leva o post a processing →
// published | failed. A tomada é lida do item TAKE#<id> do módulo de tomadas (só leitura).
package posts

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/instagram"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// MaxAhead é o máximo que um post pode ser agendado à frente.
const MaxAhead = 75 * 24 * time.Hour

// MinAhead é o mínimo para agendar (o Scheduler precisa de um horário no futuro).
const MinAhead = time.Minute

// Deps são as dependências do serviço. Os campos do worker podem ficar vazios na API.
type Deps struct {
	Store     store.Store
	Blob      blob.Blob
	Params    *config.Params
	Invoker   Invoker   // nil = indisponível (execução local)
	Scheduler Scheduler // nil = indisponível
	Now       func() time.Time
	Log       *slog.Logger

	// Worker:
	Instagram    func(ctx context.Context) (instagram.Client, error)
	ParamWriter  ParamWriter
	PollInterval time.Duration // padrão 10 s
	PollTimeout  time.Duration // padrão 10 min
	VideoURLTTL  time.Duration // padrão 2 h
}

// Service implementa httpapi.Module e os eventos do worker.
type Service struct{ d Deps }

func New(d Deps) *Service {
	if d.Invoker == nil {
		d.Invoker = unavailable{}
	}
	if d.Scheduler == nil {
		d.Scheduler = unavailable{}
	}
	if d.PollInterval == 0 {
		d.PollInterval = 10 * time.Second
	}
	if d.PollTimeout == 0 {
		d.PollTimeout = 10 * time.Minute
	}
	if d.VideoURLTTL == 0 {
		d.VideoURLTTL = 2 * time.Hour
	}
	return &Service{d: d}
}

func (s *Service) now() time.Time {
	if s.d.Now != nil {
		return s.d.Now()
	}
	return time.Now()
}

func (s *Service) log() *slog.Logger {
	if s.d.Log != nil {
		return s.d.Log
	}
	return slog.Default()
}

// ScheduleName é o nome do schedule de um post.
func ScheduleName(postID string) string { return "post-" + postID }

// newID: 6 bytes do tempo (ms) + 4 aleatórios em base32hex minúsculo → ordena pela criação e serve de nome de
// schedule ([0-9a-v]).
func (s *Service) newID() string {
	var b [10]byte
	var ts [8]byte
	binary.BigEndian.PutUint64(ts[:], uint64(s.now().UnixMilli()))
	copy(b[:6], ts[2:])
	_, _ = rand.Read(b[6:])
	return strings.ToLower(base32.HexEncoding.WithPadding(base32.NoPadding).EncodeToString(b[:]))
}

func (s *Service) Routes(r *httpapi.Router) {
	r.Auth("GET /v1/posts", s.list)
	r.Auth("POST /v1/posts", s.create)
	r.Auth("GET /v1/posts/preview-caption", s.previewCaption)
	r.Auth("GET /v1/posts/{id}", s.get)
	r.Auth("DELETE /v1/posts/{id}", s.cancel)
}

func upstream(msg string) *httpapi.Error {
	return &httpapi.Error{Status: 502, Code: "upstream", Message: msg}
}

func (s *Service) loadTake(ctx context.Context, id string) (*take, error) {
	if id == "" {
		return nil, httpapi.BadRequest("takeId obrigatório")
	}
	var t take
	if err := s.d.Store.Get(ctx, store.UserPK, takeSK(id), &t); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, httpapi.NotFound("tomada não encontrada")
		}
		return nil, err
	}
	if t.ID == "" {
		t.ID = id
	}
	return &t, nil
}

func (s *Service) getPost(ctx context.Context, id string) (*Post, error) {
	var p Post
	if err := s.d.Store.Get(ctx, store.UserPK, postSK(id), &p); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, httpapi.NotFound("post não encontrado")
		}
		return nil, err
	}
	return &p, nil
}

// save grava com controle de versão (p.Version é o lido; sobe 1).
func (s *Service) save(ctx context.Context, p *Post) error {
	prev := p.Version
	p.Version++
	p.UpdatedAt = s.now().UnixMilli()
	if err := s.d.Store.Put(ctx, store.UserPK, postSK(p.ID), p, store.PutOptions{IfVersion: store.Version(prev)}); err != nil {
		p.Version = prev
		return err
	}
	return nil
}

type postInput struct {
	TakeID    string     `json:"takeId"`
	File      string     `json:"file"`
	Caption   string     `json:"caption"`
	PublishAt *time.Time `json:"publishAt"`
}

func (s *Service) create(w http.ResponseWriter, r *http.Request) error {
	var in postInput
	if err := httpapi.ReadJSON(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	t, err := s.loadTake(ctx, strings.TrimSpace(in.TakeID))
	if err != nil {
		return err
	}
	if t.Status != "ready" {
		return httpapi.BadRequest("a tomada ainda não terminou de subir (status " + t.Status + ")")
	}
	f, ok := t.videoFile(in.File)
	if !ok {
		if in.File != "" {
			return httpapi.BadRequest("a tomada não tem o vídeo " + in.File)
		}
		return httpapi.BadRequest("a tomada não tem arquivo de vídeo")
	}
	caption := strings.TrimSpace(in.Caption)
	if caption == "" {
		if caption, err = s.renderCaption(ctx, t); err != nil {
			return err
		}
	}
	if captionLen(caption) > MaxCaption {
		return httpapi.BadRequest("legenda com mais de 2200 caracteres")
	}
	now := s.now()
	p := &Post{ID: s.newID(), TakeID: t.ID, File: f.Name, Caption: caption, Status: StatusQueued,
		CreatedAt: now.UnixMilli(), UpdatedAt: now.UnixMilli(), Version: 1}
	if in.PublishAt != nil {
		at := in.PublishAt.UTC().Truncate(time.Second)
		switch {
		case at.Before(now.Add(MinAhead)):
			return httpapi.BadRequest("publishAt precisa estar pelo menos 1 minuto no futuro (omita para publicar agora)")
		case at.After(now.Add(MaxAhead)):
			return httpapi.BadRequest("publishAt no máximo 75 dias à frente")
		}
		p.PublishAt, p.Status = &at, StatusScheduled
	}
	if err := s.d.Store.Put(ctx, store.UserPK, postSK(p.ID), p, store.PutOptions{IfAbsent: true}); err != nil {
		return err
	}
	ev := Event{Type: EventPublish, PostID: p.ID}
	if p.Status == StatusScheduled {
		err = s.d.Scheduler.CreateAt(ctx, ScheduleName(p.ID), *p.PublishAt, ev)
	} else {
		err = s.d.Invoker.Invoke(ctx, ev)
	}
	if err != nil {
		s.log().Error("posts: iniciando publicação", "post", p.ID, "err", err)
		p.Status, p.Error = StatusFailed, "não foi possível agendar/iniciar a publicação: "+err.Error()
		if serr := s.save(ctx, p); serr != nil {
			s.log().Error("posts: gravando falha", "post", p.ID, "err", serr)
		}
		return upstream("não foi possível iniciar a publicação; tente de novo")
	}
	httpapi.WriteJSON(w, http.StatusAccepted, p)
	return nil
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) error {
	posts, err := s.all(r.Context())
	if err != nil {
		return err
	}
	sort.SliceStable(posts, func(i, j int) bool {
		if posts[i].CreatedAt != posts[j].CreatedAt {
			return posts[i].CreatedAt > posts[j].CreatedAt
		}
		return posts[i].ID > posts[j].ID
	})
	httpapi.WriteJSON(w, 200, map[string]any{"posts": posts})
	return nil
}

func (s *Service) all(ctx context.Context) ([]Post, error) {
	posts := []Post{}
	err := s.d.Store.Query(ctx, store.UserPK, "POST#", func(decode func(any) error) (bool, error) {
		var p Post
		if err := decode(&p); err != nil {
			return false, err
		}
		posts = append(posts, p)
		return true, nil
	})
	return posts, err
}

func (s *Service) get(w http.ResponseWriter, r *http.Request) error {
	p, err := s.getPost(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	httpapi.WriteJSON(w, 200, p)
	return nil
}

func (s *Service) cancel(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, err := s.getPost(ctx, r.PathValue("id"))
	if err != nil {
		return err
	}
	if p.Status != StatusScheduled {
		return httpapi.Conflict("só dá para cancelar post agendado (status "+p.Status+")", p)
	}
	if err := s.d.Scheduler.Delete(ctx, ScheduleName(p.ID)); err != nil {
		s.log().Error("posts: apagando schedule", "post", p.ID, "err", err)
		return upstream("não foi possível apagar o agendamento; tente de novo")
	}
	p.Status = StatusCanceled
	if err := s.save(ctx, p); err != nil {
		if errors.Is(err, store.ErrConflict) { // o worker pegou o post nesse meio tempo
			cur, gerr := s.getPost(ctx, p.ID)
			if gerr != nil {
				return gerr
			}
			return httpapi.Conflict("o post mudou de estado (status "+cur.Status+")", cur)
		}
		return err
	}
	httpapi.WriteJSON(w, 200, p)
	return nil
}

func (s *Service) previewCaption(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	t, err := s.loadTake(ctx, strings.TrimSpace(r.URL.Query().Get("takeId")))
	if err != nil {
		return err
	}
	c, err := s.renderCaption(ctx, t)
	if err != nil {
		return err
	}
	httpapi.WriteJSON(w, 200, map[string]string{"caption": c})
	return nil
}
