// Package githubissues é um cliente mínimo da REST API do GitHub: só criar issue (POST /repos/{owner}/{repo}/issues).
// O token (fine-grained PAT com Issues: write só no repo do projeto) vem do SSM a cada chamada (Params tem cache),
// então trocar o token no SSM vale sem novo deploy.
package githubissues

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/config"
)

// DefaultBaseURL é a API pública do GitHub.
const DefaultBaseURL = "https://api.github.com"

// ErrConfig indica configuração faltando/errada (token ou repo), não falha do GitHub.
var ErrConfig = errors.New("githubissues: configuração inválida")

// NewIssue é o que se manda ao criar.
type NewIssue struct {
	Title  string   `json:"title"`
	Body   string   `json:"body"`
	Labels []string `json:"labels,omitempty"`
}

// Issue é a parte da resposta que interessa.
type Issue struct {
	Number  int    `json:"number"`
	HTMLURL string `json:"html_url"`
}

// Creator cria issues (interface usada pelo módulo de reportes).
type Creator interface {
	CreateIssue(ctx context.Context, repo string, in NewIssue) (Issue, error)
}

// APIError é uma resposta de erro do GitHub.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return fmt.Sprintf("github: HTTP %d: %s", e.Status, e.Message) }

// Client fala com a API do GitHub.
type Client struct {
	BaseURL string       // vazio = DefaultBaseURL
	HTTP    *http.Client // nil = cliente com prazo de 15 s
	// Token devolve o token a cada chamada.
	Token func(ctx context.Context) (string, error)
	// UserAgent (a API do GitHub exige um); vazio = "katana-editor-backend".
	UserAgent string
}

// FromParams monta o cliente com o token do SSM (`github/token`, SecureString).
func FromParams(p *config.Params) *Client {
	return &Client{Token: func(ctx context.Context) (string, error) { return p.Required(ctx, "github/token") }}
}

var repoRe = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

// CreateIssue cria a issue em repo ("dono/nome").
func (c *Client) CreateIssue(ctx context.Context, repo string, in NewIssue) (Issue, error) {
	if !repoRe.MatchString(repo) || strings.Contains(repo, "..") {
		return Issue{}, fmt.Errorf("%w: repo %q", ErrConfig, repo)
	}
	if c.Token == nil {
		return Issue{}, fmt.Errorf("%w: sem token", ErrConfig)
	}
	tok, err := c.Token(ctx)
	if err == nil && strings.TrimSpace(tok) == "" {
		err = errors.New("vazio")
	}
	if err != nil {
		return Issue{}, fmt.Errorf("%w: token: %v", ErrConfig, err)
	}
	base := c.BaseURL
	if base == "" {
		base = DefaultBaseURL
	}
	body, err := json.Marshal(in)
	if err != nil {
		return Issue{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		strings.TrimRight(base, "/")+"/repos/"+repo+"/issues", bytes.NewReader(body))
	if err != nil {
		return Issue{}, err
	}
	ua := c.UserAgent
	if ua == "" {
		ua = "katana-editor-backend"
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(tok))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", ua)
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return Issue{}, fmt.Errorf("github: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusCreated {
		var e struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Message == "" {
			e.Message = http.StatusText(resp.StatusCode)
		}
		return Issue{}, &APIError{Status: resp.StatusCode, Message: e.Message}
	}
	var out Issue
	if err := json.Unmarshal(raw, &out); err != nil || out.Number == 0 {
		return Issue{}, &APIError{Status: resp.StatusCode, Message: "resposta inesperada"}
	}
	return out, nil
}
