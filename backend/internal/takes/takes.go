// Package takes sincroniza tomadas (gravações do app) com o S3.
//
// Fluxo: POST /v1/takes registra a tomada (status pending) e devolve URLs PUT assinadas, uma por arquivo, em
// takes/<id>/<nome>; o app sobe direto no S3; POST /v1/takes/{id}/complete confere cada objeto (HeadObject, tamanho
// igual ao declarado) e marca ready. GET devolve URLs GET assinadas (só se ready). DELETE apaga arquivos e item.
//
// Parâmetros (SSM, relativos a /katana/<env>/): takes/max_bytes (por arquivo), takes/allowed_kinds,
// takes/max_total_bytes (soma dos arquivos de uma tomada).
package takes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bartolek153/katana-editor/backend/internal/blob"
	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

const (
	StatusPending = "pending"
	StatusReady   = "ready"

	// Padrões quando o SSM não define.
	DefaultMaxBytes      int64 = 500 << 20 // 524288000, por arquivo
	DefaultMaxTotalBytes int64 = 2 << 30   // 2 GiB por tomada
	DefaultAllowedKinds        = "m4a,video"

	MaxSyncJSON = 64 << 10
	MaxTitle    = 120
	MaxFiles    = 8
	URLTTL      = time.Hour
)

// ContentTypes é o tipo MIME exigido para cada kind.
var ContentTypes = map[string]string{
	"m4a":   "audio/mp4",
	"video": "video/mp4",
	"wav":   "audio/wav",
	"mix":   "audio/wav",
	"dry":   "audio/wav",
}

var (
	idRe   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	nameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
)

// ValidID diz se id segue o padrão do contrato (também impede "/" na chave do S3).
func ValidID(id string) bool { return idRe.MatchString(id) }

// SK é a chave de ordenação do item da tomada.
func SK(id string) string { return "TAKE#" + id }

// Prefix é o prefixo dos arquivos da tomada no bucket.
func Prefix(id string) string { return "takes/" + id + "/" }

// ObjectKey é a chave de um arquivo da tomada no bucket.
func ObjectKey(id, name string) string { return Prefix(id) + name }

// File é um arquivo da tomada.
type File struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Size        int64  `json:"size"`
	ContentType string `json:"contentType"`
}

// Item é o que fica no DynamoDB (PK=USER, SK=TAKE#<id>). SyncJSON fica como texto (legível no console).
type Item struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	SyncJSON  string `json:"syncJson,omitempty"`
	Files     []File `json:"files"`
	Status    string `json:"status"`
	CreatedAt int64  `json:"createdAt"` // ms epoch
	UpdatedAt int64  `json:"updatedAt"` // ms epoch
	Version   int64  `json:"version"`   // controle otimista entre criar de novo / complete
}

// Take é a representação na API.
type Take struct {
	ID        string          `json:"id"`
	Title     string          `json:"title"`
	SyncJSON  json.RawMessage `json:"syncJson,omitempty"`
	Files     []File          `json:"files"`
	Status    string          `json:"status"`
	CreatedAt int64           `json:"createdAt"`
}

func (it *Item) view(withSync bool) Take {
	t := Take{ID: it.ID, Title: it.Title, Files: it.Files, Status: it.Status, CreatedAt: it.CreatedAt}
	if t.Files == nil {
		t.Files = []File{}
	}
	if withSync && it.SyncJSON != "" {
		t.SyncJSON = json.RawMessage(it.SyncJSON)
	}
	return t
}

// Input é o corpo de POST /v1/takes.
type Input struct {
	ID       string          `json:"id"`
	Title    string          `json:"title"`
	SyncJSON json.RawMessage `json:"syncJson,omitempty"`
	Files    []File          `json:"files"`
}

// Signed é uma URL assinada de um arquivo (uploads/downloads).
type Signed struct {
	Name string `json:"name"`
	blob.Presigned
}

// Module implementa httpapi.Module.
type Module struct {
	Store  store.Store
	Blob   blob.Blob
	Params *config.Params // nil = padrões
	Now    func() time.Time
}

func New(s store.Store, b blob.Blob, p *config.Params, now func() time.Time) *Module {
	if now == nil {
		now = time.Now
	}
	return &Module{Store: s, Blob: b, Params: p, Now: now}
}

func (m *Module) Routes(r *httpapi.Router) {
	r.Auth("POST /v1/takes", m.create)
	r.Auth("GET /v1/takes", m.list)
	r.Auth("GET /v1/takes/{id}", m.get)
	r.Auth("DELETE /v1/takes/{id}", m.delete)
	r.Auth("POST /v1/takes/{id}/complete", m.complete)
}

// limits lê os parâmetros do SSM (com padrões).
type limits struct {
	maxBytes, maxTotal int64
	kinds              map[string]bool
}

func (m *Module) limits(ctx context.Context) (limits, error) {
	l := limits{maxBytes: DefaultMaxBytes, maxTotal: DefaultMaxTotalBytes, kinds: map[string]bool{}}
	kinds := strings.Split(DefaultAllowedKinds, ",")
	if m.Params != nil {
		var err error
		if l.maxBytes, err = m.Params.Int(ctx, "takes/max_bytes", DefaultMaxBytes); err != nil {
			return l, err
		}
		if l.maxTotal, err = m.Params.Int(ctx, "takes/max_total_bytes", DefaultMaxTotalBytes); err != nil {
			return l, err
		}
		if kinds, err = m.Params.List(ctx, "takes/allowed_kinds", kinds); err != nil {
			return l, err
		}
	}
	for _, k := range kinds {
		l.kinds[strings.ToLower(strings.TrimSpace(k))] = true
	}
	return l, nil
}

// validate confere o corpo e completa contentType vazio com o do kind.
func validate(in *Input, l limits) error {
	if !ValidID(in.ID) {
		return httpapi.BadRequest("id inválido (use A-Z a-z 0-9 _ -, até 64)")
	}
	if strings.TrimSpace(in.Title) == "" {
		return httpapi.BadRequest("title vazio")
	}
	if utf8.RuneCountInString(in.Title) > MaxTitle {
		return httpapi.BadRequest(fmt.Sprintf("title com mais de %d caracteres", MaxTitle))
	}
	if len(in.SyncJSON) > 0 {
		if len(in.SyncJSON) > MaxSyncJSON {
			return httpapi.BadRequest("syncJson maior que 64 KB")
		}
		s := bytes.TrimSpace(in.SyncJSON)
		if bytes.Equal(s, []byte("null")) {
			in.SyncJSON = nil
		} else if len(s) == 0 || s[0] != '{' {
			return httpapi.BadRequest("syncJson tem que ser um objeto JSON")
		}
	}
	if len(in.Files) == 0 || len(in.Files) > MaxFiles {
		return httpapi.BadRequest(fmt.Sprintf("files: de 1 a %d arquivos", MaxFiles))
	}
	seen := map[string]bool{}
	var total int64
	for i := range in.Files {
		f := &in.Files[i]
		if !nameRe.MatchString(f.Name) || f.Name == "." || f.Name == ".." {
			return httpapi.BadRequest(fmt.Sprintf("nome de arquivo inválido: %q", f.Name))
		}
		if seen[f.Name] {
			return httpapi.BadRequest(fmt.Sprintf("arquivo repetido: %q", f.Name))
		}
		seen[f.Name] = true
		ct, ok := ContentTypes[f.Kind]
		if !ok {
			return httpapi.BadRequest(fmt.Sprintf("%s: kind desconhecido %q", f.Name, f.Kind))
		}
		if !l.kinds[f.Kind] {
			return httpapi.BadRequest(fmt.Sprintf("%s: kind %q não permitido (permitidos: %s)", f.Name, f.Kind, kindList(l.kinds)))
		}
		if f.ContentType == "" {
			f.ContentType = ct
		} else if !strings.EqualFold(f.ContentType, ct) {
			return httpapi.BadRequest(fmt.Sprintf("%s: contentType de %s tem que ser %s", f.Name, f.Kind, ct))
		}
		f.ContentType = ct
		if f.Size < 1 {
			return httpapi.BadRequest(fmt.Sprintf("%s: size inválido", f.Name))
		}
		if f.Size > l.maxBytes {
			return httpapi.BadRequest(fmt.Sprintf("%s: %d bytes passa do limite de %d por arquivo", f.Name, f.Size, l.maxBytes))
		}
		total += f.Size
	}
	if total > l.maxTotal {
		return httpapi.BadRequest(fmt.Sprintf("tomada com %d bytes passa do limite de %d", total, l.maxTotal))
	}
	return nil
}

func kindList(k map[string]bool) string {
	var out []string
	for s := range k {
		out = append(out, s)
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

func (m *Module) create(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var in Input
	if err := httpapi.ReadJSON(r, &in); err != nil {
		return err
	}
	l, err := m.limits(ctx)
	if err != nil {
		return err
	}
	if err := validate(&in, l); err != nil {
		return err
	}
	now := m.Now().UnixMilli()
	it := Item{ID: in.ID, Title: in.Title, SyncJSON: string(in.SyncJSON), Files: in.Files,
		Status: StatusPending, CreatedAt: now, UpdatedAt: now, Version: 1}
	err = m.Store.Put(ctx, store.UserPK, SK(in.ID), &it, store.PutOptions{IfAbsent: true})
	if errors.Is(err, store.ErrConflict) {
		// Já existe: pronta = conflito; pendente (envio interrompido) = recomeça com a lista nova.
		var cur Item
		if err := m.Store.Get(ctx, store.UserPK, SK(in.ID), &cur); err != nil {
			return err
		}
		if cur.Status == StatusReady {
			return httpapi.Conflict("tomada já enviada; apague antes de enviar de novo", cur.view(false))
		}
		// Arquivos de uma tentativa anterior (talvez com outros nomes) saem; o app sobe tudo de novo.
		if err := m.Blob.DeletePrefix(ctx, Prefix(in.ID)); err != nil {
			return err
		}
		it.Version = cur.Version + 1
		err = m.Store.Put(ctx, store.UserPK, SK(in.ID), &it, store.PutOptions{IfVersion: store.Version(cur.Version)})
	}
	if err != nil {
		return err
	}
	uploads := make([]Signed, 0, len(it.Files))
	for _, f := range it.Files {
		p, err := m.Blob.PresignPut(ctx, ObjectKey(it.ID, f.Name), f.ContentType, f.Size, URLTTL)
		if err != nil {
			return err
		}
		uploads = append(uploads, Signed{Name: f.Name, Presigned: p})
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"take": it.view(true), "uploads": uploads})
	return nil
}

func (m *Module) load(ctx context.Context, id string) (*Item, error) {
	if !ValidID(id) {
		return nil, httpapi.NotFound("tomada não encontrada")
	}
	var it Item
	if err := m.Store.Get(ctx, store.UserPK, SK(id), &it); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, httpapi.NotFound("tomada não encontrada")
		}
		return nil, err
	}
	return &it, nil
}

func (m *Module) complete(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	it, err := m.load(ctx, r.PathValue("id"))
	if err != nil {
		return err
	}
	if it.Status == StatusReady {
		httpapi.WriteJSON(w, 200, it.view(true))
		return nil
	}
	var problems []string
	for _, f := range it.Files {
		info, err := m.Blob.Head(ctx, ObjectKey(it.ID, f.Name))
		switch {
		case errors.Is(err, blob.ErrNotFound):
			problems = append(problems, f.Name+" não chegou")
		case err != nil:
			return err
		case info.Size != f.Size:
			problems = append(problems, fmt.Sprintf("%s tem %d bytes, esperado %d", f.Name, info.Size, f.Size))
		}
	}
	if len(problems) > 0 {
		return httpapi.Conflict(strings.Join(problems, "; "), it.view(false))
	}
	prev := it.Version
	it.Status, it.UpdatedAt, it.Version = StatusReady, m.Now().UnixMilli(), prev+1
	if err := m.Store.Put(ctx, store.UserPK, SK(it.ID), it, store.PutOptions{IfVersion: store.Version(prev)}); err != nil {
		if errors.Is(err, store.ErrConflict) {
			return httpapi.Conflict("tomada mudou durante a conferência; tente de novo", nil)
		}
		return err
	}
	httpapi.WriteJSON(w, 200, it.view(true))
	return nil
}

// list devolve as tomadas, mais recentes primeiro, sem syncJson (pode ter até 64 KB cada; ver GET /v1/takes/{id}).
func (m *Module) list(w http.ResponseWriter, r *http.Request) error {
	out := []Take{}
	err := m.Store.Query(r.Context(), store.UserPK, "TAKE#", func(decode func(any) error) (bool, error) {
		var it Item
		if err := decode(&it); err != nil {
			return false, err
		}
		out = append(out, it.view(false))
		return true, nil
	})
	if err != nil {
		return err
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt > out[j].CreatedAt
		}
		return out[i].ID > out[j].ID
	})
	httpapi.WriteJSON(w, 200, map[string]any{"takes": out})
	return nil
}

func (m *Module) get(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	it, err := m.load(ctx, r.PathValue("id"))
	if err != nil {
		return err
	}
	downloads := []Signed{}
	if it.Status == StatusReady {
		for _, f := range it.Files {
			p, err := m.Blob.PresignGet(ctx, ObjectKey(it.ID, f.Name), URLTTL)
			if err != nil {
				return err
			}
			downloads = append(downloads, Signed{Name: f.Name, Presigned: p})
		}
	}
	httpapi.WriteJSON(w, 200, map[string]any{"take": it.view(true), "downloads": downloads})
	return nil
}

func (m *Module) delete(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	if ValidID(id) {
		// Arquivos primeiro: se falhar no meio, o item continua e o DELETE pode ser repetido.
		if err := m.Blob.DeletePrefix(ctx, Prefix(id)); err != nil {
			return err
		}
		if err := m.Store.Delete(ctx, store.UserPK, SK(id)); err != nil {
			return err
		}
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
