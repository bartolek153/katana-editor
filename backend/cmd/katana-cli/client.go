package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// Credentials é o arquivo ~/.config/katana/credentials (JSON, permissão 0600), escrito por `katana-cli login`.
type Credentials struct {
	APIURL       string    `json:"apiUrl"`       // Function URL, sem barra no fim
	Domain       string    `json:"domain"`       // domínio do login gerenciado do Cognito
	ClientID     string    `json:"clientId"`     // app client público da CLI
	AccessToken  string    `json:"accessToken"`  // 1 h
	RefreshToken string    `json:"refreshToken"` // 10 anos
	ExpiresAt    time.Time `json:"expiresAt"`
}

// KATANA_CONFIG_DIR troca a pasta (testes).
func configDir() string {
	if d := os.Getenv("KATANA_CONFIG_DIR"); d != "" {
		return d
	}
	d, err := os.UserConfigDir()
	if err != nil {
		d = "."
	}
	return filepath.Join(d, "katana")
}

func credentialsPath() string { return filepath.Join(configDir(), "credentials") }

func loadCredentials() (*Credentials, error) {
	b, err := os.ReadFile(credentialsPath())
	if errors.Is(err, os.ErrNotExist) {
		return nil, errors.New("não logado: rode `katana-cli login`")
	}
	if err != nil {
		return nil, err
	}
	var c Credentials
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("credentials inválido: %w", err)
	}
	return &c, nil
}

func saveCredentials(c *Credentials) error {
	if err := os.MkdirAll(configDir(), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := credentialsPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, credentialsPath())
}

// refreshTokens renova o access token com o refresh token. Implementado em cmd_login.go (agente do Cognito);
// enquanto for nil, token vencido = erro pedindo login.
var refreshTokens func(c *Credentials) error

// APIError é o corpo de erro da API.
type APIError struct {
	Status  int
	Code    string          `json:"code"`
	Message string          `json:"message"`
	Current json.RawMessage `json:"current,omitempty"`
}

func (e *APIError) Error() string { return fmt.Sprintf("%d %s: %s", e.Status, e.Code, e.Message) }

// apiCall faz uma chamada autenticada. body (opcional) vira JSON; out (opcional) recebe a resposta.
// headers extras (ex. If-Match) em hdr.
func apiCall(method, path string, body, out any, hdr map[string]string) error {
	c, err := loadCredentials()
	if err != nil {
		return err
	}
	if time.Until(c.ExpiresAt) < time.Minute {
		if refreshTokens == nil {
			return errors.New("token expirado: rode `katana-cli login`")
		}
		if err := refreshTokens(c); err != nil {
			return fmt.Errorf("renovando token: %w", err)
		}
		if err := saveCredentials(c); err != nil {
			return err
		}
	}
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.APIURL+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.AccessToken)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		var eb struct {
			Error APIError `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&eb)
		eb.Error.Status = resp.StatusCode
		return &eb.Error
	}
	if out != nil && resp.StatusCode != http.StatusNoContent {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

// printJSON mostra v formatado (saída padrão dos comandos).
func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}
