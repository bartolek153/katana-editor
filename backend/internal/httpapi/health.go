package httpapi

import (
	"net/http"
	"time"
)

// Health é o módulo de GET /v1/health (sem auth; usado no smoke test do deploy).
type Health struct {
	Version string // commit do build (-ldflags "-X main.version=...")
	Env     string
}

func (h Health) Routes(r *Router) {
	r.Public("GET /v1/health", func(w http.ResponseWriter, _ *http.Request) error {
		WriteJSON(w, 200, map[string]any{"ok": true, "version": h.Version, "env": h.Env, "time": time.Now().UTC()})
		return nil
	})
	// GET /v1/me: confere o login (app e `katana-cli whoami`).
	r.Auth("GET /v1/me", func(w http.ResponseWriter, req *http.Request) error {
		c := MustClaims(req)
		WriteJSON(w, 200, map[string]any{"sub": c.Sub, "username": c.Username, "clientId": c.ClientID})
		return nil
	})
}
