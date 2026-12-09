// Package httpapi monta o http.Handler da API: roteador (ServeMux do Go 1.22+), autenticação pelo JWT do Cognito,
// log JSON, limite de corpo, erros no formato {"error":{"code","message"}} e recuperação de pânico.
//
// Cada funcionalidade (presets, takes, posts, reports) é um Module que registra as próprias rotas; cmd/api só
// lista os módulos. Rotas autenticadas usam r.Auth(...), públicas r.Public(...).
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"runtime/debug"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/auth"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// MaxBody é o limite padrão do corpo das requisições (arquivos vão direto ao S3).
const MaxBody = 512 << 10

// TokenVerifier é o que o middleware de autenticação precisa (auth.Verifier implementa).
type TokenVerifier interface {
	Verify(ctx context.Context, token string) (*auth.Claims, error)
}

// Module registra rotas.
type Module interface {
	Routes(r *Router)
}

// Router embrulha o ServeMux com os middlewares.
type Router struct {
	mux      *http.ServeMux
	verifier TokenVerifier
	log      *slog.Logger
}

func NewRouter(v TokenVerifier, log *slog.Logger) *Router {
	if log == nil {
		log = slog.Default()
	}
	return &Router{mux: http.NewServeMux(), verifier: v, log: log}
}

// HandlerFunc devolve erro em vez de escrever a resposta de erro (ver Error/AsHTTP).
type HandlerFunc func(w http.ResponseWriter, r *http.Request) error

// Public registra uma rota sem autenticação. pattern no formato do ServeMux: "GET /v1/health".
func (rt *Router) Public(pattern string, h HandlerFunc) { rt.mux.Handle(pattern, rt.wrap(h, false)) }

// Auth registra uma rota que exige "Authorization: Bearer <access token>".
func (rt *Router) Auth(pattern string, h HandlerFunc) { rt.mux.Handle(pattern, rt.wrap(h, true)) }

// Handler devolve o http.Handler final.
func (rt *Router) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		defer func() {
			if p := recover(); p != nil {
				rt.log.Error("pânico", "panic", fmt.Sprint(p), "stack", string(debug.Stack()))
				WriteError(sw, &Error{Status: 500, Code: "internal", Message: "erro interno"})
			}
			rt.log.Info("req", "method", r.Method, "path", r.URL.Path, "status", sw.status,
				"ms", time.Since(start).Milliseconds())
		}()
		_, pattern := rt.mux.Handler(r)
		if pattern == "" {
			WriteError(sw, &Error{Status: 404, Code: "not_found", Message: "rota não encontrada"})
			return
		}
		rt.mux.ServeHTTP(sw, r)
	})
}

func (rt *Router) wrap(h HandlerFunc, needAuth bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, MaxBody)
		if needAuth {
			tok, err := auth.FromHeader(r.Header.Get("Authorization"))
			if err == nil {
				var c *auth.Claims
				if c, err = rt.verifier.Verify(r.Context(), tok); err == nil {
					r = r.WithContext(auth.WithClaims(r.Context(), c))
				}
			}
			if err != nil {
				code := "unauthorized"
				if errors.Is(err, auth.ErrExpired) {
					code = "token_expired"
				}
				WriteError(w, &Error{Status: 401, Code: code, Message: "não autenticado"})
				return
			}
		}
		if err := h(w, r); err != nil {
			e := AsHTTP(err)
			if e.Status >= 500 {
				rt.log.Error("erro", "path", r.URL.Path, "err", err.Error())
			}
			WriteError(w, e)
		}
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(c int) { s.status = c; s.ResponseWriter.WriteHeader(c) }

// Error é um erro com status HTTP e código estável (o app decide pelo Code).
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	// Current acompanha 409 de versão: o estado atual do recurso, para o cliente resolver o conflito.
	Current any `json:"current,omitempty"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func BadRequest(msg string) *Error { return &Error{Status: 400, Code: "bad_request", Message: msg} }
func NotFound(msg string) *Error   { return &Error{Status: 404, Code: "not_found", Message: msg} }
func Conflict(msg string, current any) *Error {
	return &Error{Status: 409, Code: "conflict", Message: msg, Current: current}
}
func TooMany(msg string) *Error { return &Error{Status: 429, Code: "rate_limited", Message: msg} }

// AsHTTP converte qualquer erro em *Error (store.ErrNotFound → 404, store.ErrConflict → 409, resto → 500).
func AsHTTP(err error) *Error {
	var e *Error
	var mbe *http.MaxBytesError
	switch {
	case errors.As(err, &e):
		return e
	case errors.As(err, &mbe):
		return &Error{Status: 413, Code: "too_large", Message: "corpo grande demais"}
	case errors.Is(err, store.ErrNotFound):
		return NotFound("não encontrado")
	case errors.Is(err, store.ErrConflict):
		return Conflict("conflito", nil)
	}
	return &Error{Status: 500, Code: "internal", Message: "erro interno"}
}

// WriteError escreve {"error": {...}}.
func WriteError(w http.ResponseWriter, e *Error) {
	WriteJSON(w, e.Status, map[string]any{"error": e})
}

// WriteJSON escreve v como JSON com o status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

// ReadJSON lê o corpo em v, recusando campos desconhecidos.
func ReadJSON(r *http.Request, v any) error {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return err
		}
		return BadRequest("JSON inválido: " + err.Error())
	}
	return nil
}
