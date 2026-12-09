// Package igtest é uma Graph API falsa (httptest) para testar a publicação sem falar com a Meta.
package igtest

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/bartolek153/katana-editor/backend/internal/instagram"
)

const (
	Version = "v23.0"
	UserID  = "17841400000000000"
	Token   = "token-teste"
)

// Server simula /media, status do container, /media_publish, permalink e renovação do token.
type Server struct {
	*httptest.Server

	mu sync.Mutex
	// Statuses: status_code devolvido a cada consulta, em ordem (o último se repete). Padrão: FINISHED.
	Statuses []string
	// StatusMessage acompanha ERROR/EXPIRED.
	StatusMessage string
	// FailCreate / FailPublish: se não vazio, devolve erro da Graph API com essa mensagem (código 100).
	FailCreate  string
	FailPublish string
	// NewToken é o token devolvido na renovação.
	NewToken string

	Creates, Publishes, StatusCalls, Refreshes int
	LastVideoURL, LastCaption                  string
	LastRefreshForm                            map[string]string
	nextID                                     int
}

// New sobe o servidor (fechado no fim do teste).
func New(t *testing.T) *Server {
	s := &Server{NewToken: "token-novo"}
	s.Server = httptest.NewServer(http.HandlerFunc(s.handle))
	t.Cleanup(s.Close)
	return s
}

// Graph devolve um cliente apontando para o servidor falso.
func (s *Server) Graph(instagramLogin bool) *instagram.Graph {
	return &instagram.Graph{Root: s.URL, Version: Version, InstagramLogin: instagramLogin, UserID: UserID,
		Token: Token, AppID: "app", AppSecret: "segredo", HTTP: s.Client()}
}

func graphErr(w http.ResponseWriter, status, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"message": msg, "type": "OAuthException", "code": code, "fbtrace_id": "trace"}})
}

func ok(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handle(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	s.mu.Lock()
	defer s.mu.Unlock()
	path := r.URL.Path
	if path == "/refresh_access_token" || path == "/"+Version+"/oauth/access_token" {
		s.Refreshes++
		s.LastRefreshForm = map[string]string{}
		for k := range r.Form {
			s.LastRefreshForm[k] = r.Form.Get(k)
		}
		ok(w, map[string]any{"access_token": s.NewToken, "token_type": "bearer", "expires_in": 5184000})
		return
	}
	if r.Form.Get("access_token") != Token {
		graphErr(w, 400, 190, "Invalid OAuth access token")
		return
	}
	rest, found := strings.CutPrefix(path, "/"+Version+"/")
	if !found {
		graphErr(w, 404, 803, "versão errada: "+path)
		return
	}
	switch {
	case r.Method == http.MethodPost && rest == UserID+"/media":
		s.Creates++
		if s.FailCreate != "" {
			graphErr(w, 400, 100, s.FailCreate)
			return
		}
		if r.Form.Get("media_type") != "REELS" {
			graphErr(w, 400, 100, "media_type")
			return
		}
		s.LastVideoURL, s.LastCaption = r.Form.Get("video_url"), r.Form.Get("caption")
		s.nextID++
		ok(w, map[string]string{"id": fmt.Sprintf("container-%d", s.nextID)})
	case r.Method == http.MethodPost && rest == UserID+"/media_publish":
		s.Publishes++
		if s.FailPublish != "" {
			graphErr(w, 400, 9007, s.FailPublish)
			return
		}
		ok(w, map[string]string{"id": "media-" + r.Form.Get("creation_id")})
	case r.Method == http.MethodGet && strings.HasPrefix(rest, "container-"):
		s.StatusCalls++
		st := "FINISHED"
		if len(s.Statuses) > 0 {
			i := min(s.StatusCalls-1, len(s.Statuses)-1)
			st = s.Statuses[i]
		}
		msg := st
		if st == "ERROR" || st == "EXPIRED" {
			msg = "Error: " + s.StatusMessage
		}
		ok(w, map[string]string{"id": rest, "status_code": st, "status": msg})
	case r.Method == http.MethodGet && strings.HasPrefix(rest, "media-"):
		ok(w, map[string]string{"id": rest, "permalink": "https://www.instagram.com/reel/" + rest + "/"})
	default:
		graphErr(w, 400, 100, "rota desconhecida "+r.Method+" "+path)
	}
}

// Counts devolve os contadores (seguro para uso concorrente).
func (s *Server) Counts() (creates, publishes, statusCalls, refreshes int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.Creates, s.Publishes, s.StatusCalls, s.Refreshes
}

// Set altera a configuração sob o lock.
func (s *Server) Set(f func(s *Server)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f(s)
}
