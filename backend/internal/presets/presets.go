// Package presets é o módulo da API de presets (patch inteiro do amp + nome/estilo), fonte da verdade na nuvem.
//
// Rotas (ver api/openapi.yaml):
//   - GET    /v1/presets?since=<ms>  lista (sem since = só não apagados; com since = alterados depois, inclusive apagados)
//   - PUT    /v1/presets/{id}        cria (sem If-Match, 409 se existe) ou atualiza (If-Match = versão atual)
//   - DELETE /v1/presets/{id}        tombstone (If-Match obrigatório), some de vez em 30 dias pelo TTL
//
// Item: PK=store.UserPK, SK="PRESET#<id>". O servidor define version (+1) e updatedAt (ms).
package presets

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bartolek153/katana-editor/backend/internal/httpapi"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

const (
	skPrefix = "PRESET#"
	// TombstoneTTL é quanto um preset apagado fica visível para a sincronização incremental.
	TombstoneTTL = 30 * 24 * time.Hour
	// SinceMargin é quanto o "now" devolvido pela listagem fica atrás do relógio do servidor.
	SinceMargin = time.Second

	maxName   = 64
	maxTag    = 32
	maxFrom   = 32
	maxBlocks = 256 // o patch tem 86 blocos
	maxBlock  = 256 // o maior bloco tem 128 bytes
)

var (
	idRe   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	addrRe = regexp.MustCompile(`^[0-9A-Fa-f]{2}( [0-9A-Fa-f]{2}){3}$`)
)

// Dump é o patch do amp: endereço do bloco ("20 00 06 00") → bytes 0–127. Usa []int16 e não []byte,
// que viraria base64 no JSON.
type Dump map[string][]int16

// Input é o corpo do PUT (PresetInput no openapi).
type Input struct {
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	Created *int64 `json:"created"`
	From    string `json:"from,omitempty"`
	Dump    Dump   `json:"dump"`
}

// Preset é o item guardado e devolvido pela API.
type Preset struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Tag       string `json:"tag"`
	Created   int64  `json:"created"`
	From      string `json:"from,omitempty"`
	Dump      Dump   `json:"dump"`
	Version   int64  `json:"version"`
	UpdatedAt int64  `json:"updatedAt"`
	Deleted   bool   `json:"deleted"`
	// ExpiresAt (segundos epoch, TTL do DynamoDB) só nos apagados; não sai na API.
	ExpiresAt int64 `json:"expiresAt,omitempty"`
}

// Module implementa httpapi.Module.
type Module struct {
	Store store.Store
	Now   func() time.Time
}

func New(s store.Store, now func() time.Time) *Module {
	if now == nil {
		now = time.Now
	}
	return &Module{Store: s, Now: now}
}

func (m *Module) Routes(r *httpapi.Router) {
	r.Auth("GET /v1/presets", m.list)
	r.Auth("PUT /v1/presets/{id}", m.put)
	r.Auth("DELETE /v1/presets/{id}", m.del)
}

func sk(id string) string { return skPrefix + id }

// public tira os campos internos antes de responder.
func public(p Preset) Preset {
	p.ExpiresAt = 0
	if p.Dump == nil {
		p.Dump = Dump{}
	}
	return p
}

func (m *Module) list(w http.ResponseWriter, r *http.Request) error {
	// now é lido antes da consulta e recuado SinceMargin: o que for gravado durante a leitura (ou por outro
	// contêiner com o relógio um pouco atrás) volta no próximo since. Repetir um preset é inofensivo (o
	// cliente compara a versão); perder um não.
	now := m.Now().Add(-SinceMargin).UnixMilli()
	var since *int64
	if s := r.URL.Query().Get("since"); s != "" {
		v, err := strconv.ParseInt(s, 10, 64)
		if err != nil || v < 0 {
			return httpapi.BadRequest("since inválido (ms epoch)")
		}
		since = &v
	}
	out := []Preset{}
	err := m.Store.Query(r.Context(), store.UserPK, skPrefix, func(decode func(any) error) (bool, error) {
		var p Preset
		if err := decode(&p); err != nil {
			return false, err
		}
		switch {
		case since == nil && p.Deleted:
		case since != nil && p.UpdatedAt <= *since:
		default:
			out = append(out, public(p))
		}
		return true, nil
	})
	if err != nil {
		return err
	}
	httpapi.WriteJSON(w, 200, map[string]any{"presets": out, "now": now})
	return nil
}

// ifMatch lê a versão do If-Match: aceita 3, "3" e W/"3". ok=false se o header não veio.
func ifMatch(r *http.Request) (v int64, ok bool, err error) {
	h := strings.TrimSpace(r.Header.Get("If-Match"))
	if h == "" {
		return 0, false, nil
	}
	h = strings.Trim(strings.TrimPrefix(h, "W/"), `"`)
	v, err = strconv.ParseInt(h, 10, 64)
	if err != nil || v < 0 {
		return 0, true, httpapi.BadRequest("If-Match deve ser a versão (número)")
	}
	return v, true, nil
}

func pathID(r *http.Request) (string, error) {
	id := r.PathValue("id")
	if !idRe.MatchString(id) {
		return "", httpapi.BadRequest("id inválido (A-Z a-z 0-9 _ -, até 64)")
	}
	return id, nil
}

// Validate confere o corpo do PUT.
func (in *Input) Validate() error {
	switch {
	case strings.TrimSpace(in.Name) == "":
		return httpapi.BadRequest("name obrigatório")
	case utf8.RuneCountInString(in.Name) > maxName:
		return httpapi.BadRequest("name com mais de 64 caracteres")
	case utf8.RuneCountInString(in.Tag) > maxTag:
		return httpapi.BadRequest("tag com mais de 32 caracteres")
	case utf8.RuneCountInString(in.From) > maxFrom:
		return httpapi.BadRequest("from com mais de 32 caracteres")
	case in.Created == nil:
		return httpapi.BadRequest("created obrigatório")
	case in.Dump == nil:
		return httpapi.BadRequest("dump obrigatório")
	case len(in.Dump) > maxBlocks:
		return httpapi.BadRequest("dump com blocos demais")
	}
	for addr, data := range in.Dump {
		if !addrRe.MatchString(addr) {
			return httpapi.BadRequest(`endereço inválido no dump: "` + addr + `" (formato "20 00 06 00")`)
		}
		if len(data) == 0 || len(data) > maxBlock {
			return httpapi.BadRequest("bloco " + addr + " com tamanho inválido")
		}
		for _, b := range data {
			if b < 0 || b > 127 {
				return httpapi.BadRequest("bloco " + addr + ": bytes devem ser 0–127")
			}
		}
	}
	return nil
}

// normalize põe os endereços em maiúsculas (como o app grava) para não haver duas chaves do mesmo bloco.
func normalize(d Dump) (Dump, error) {
	out := make(Dump, len(d))
	for k, v := range d {
		k = strings.ToUpper(k)
		if _, dup := out[k]; dup {
			return nil, httpapi.BadRequest("endereço repetido no dump: " + k)
		}
		out[k] = v
	}
	return out, nil
}

func (m *Module) current(ctx context.Context, id string) (*Preset, error) {
	var p Preset
	if err := m.Store.Get(ctx, store.UserPK, sk(id), &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// conflict monta o 409 com o preset atual (sem current se ele não existe mais).
func (m *Module) conflict(ctx context.Context, id, msg string) error {
	cur, err := m.current(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return httpapi.Conflict(msg, nil)
	}
	if err != nil {
		return err
	}
	return httpapi.Conflict(msg, public(*cur))
}

func (m *Module) put(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	ver, hasVer, err := ifMatch(r)
	if err != nil {
		return err
	}
	var in Input
	if err := httpapi.ReadJSON(r, &in); err != nil {
		return err
	}
	if err := in.Validate(); err != nil {
		return err
	}
	dump, err := normalize(in.Dump)
	if err != nil {
		return err
	}
	// Atualizar um apagado (com a versão do tombstone) o traz de volta: Deleted=false e sem expiresAt.
	p := Preset{
		ID: id, Name: in.Name, Tag: in.Tag, Created: *in.Created, From: in.From, Dump: dump,
		Version: ver + 1, UpdatedAt: m.Now().UnixMilli(),
	}
	ctx := r.Context()
	if !hasVer {
		p.Version = 1
		err = m.Store.Put(ctx, store.UserPK, sk(id), p, store.PutOptions{IfAbsent: true})
		if errors.Is(err, store.ErrConflict) {
			// No DynamoDB um item vencido pelo TTL pode continuar na tabela até ser removido; Get não o vê
			// e a criação deve valer.
			if _, gerr := m.current(ctx, id); errors.Is(gerr, store.ErrNotFound) {
				err = m.Store.Put(ctx, store.UserPK, sk(id), p, store.PutOptions{})
			}
		}
	} else {
		err = m.Store.Put(ctx, store.UserPK, sk(id), p, store.PutOptions{IfVersion: store.Version(ver)})
	}
	if errors.Is(err, store.ErrConflict) {
		msg := "versão diferente"
		if !hasVer {
			msg = "preset já existe"
		}
		return m.conflict(ctx, id, msg)
	}
	if err != nil {
		return err
	}
	w.Header().Set("ETag", strconv.Quote(strconv.FormatInt(p.Version, 10)))
	httpapi.WriteJSON(w, 200, public(p))
	return nil
}

func (m *Module) del(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	ver, hasVer, err := ifMatch(r)
	if err != nil {
		return err
	}
	if !hasVer {
		return httpapi.BadRequest("If-Match obrigatório")
	}
	ctx := r.Context()
	cur, err := m.current(ctx, id)
	if err != nil {
		return err // ErrNotFound → 404
	}
	if cur.Version != ver {
		return httpapi.Conflict("versão diferente", public(*cur))
	}
	if cur.Deleted {
		w.WriteHeader(http.StatusNoContent) // já apagado nesta versão: idempotente
		return nil
	}
	now := m.Now()
	t := *cur
	t.Version = ver + 1
	t.UpdatedAt = now.UnixMilli()
	t.Deleted = true
	t.Dump = Dump{} // o tombstone não precisa do patch
	t.ExpiresAt = now.Add(TombstoneTTL).Unix()
	err = m.Store.Put(ctx, store.UserPK, sk(id), t, store.PutOptions{IfVersion: store.Version(ver)})
	if errors.Is(err, store.ErrConflict) {
		return m.conflict(ctx, id, "versão diferente")
	}
	if err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
