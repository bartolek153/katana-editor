// Package instagram é o cliente da Graph API usado para publicar Reels (container → status → media_publish →
// permalink) e renovar o token de longa duração.
//
// Dois "hosts" possíveis (SSM instagram/api_host):
//   - graph.facebook.com: Instagram API com Facebook Login (conta profissional ligada a uma Página). Token de
//     usuário de longa duração (60 dias), renovado com fb_exchange_token (precisa de instagram/app_id e da
//     SecureString instagram/app_secret) — ou token de usuário do sistema, que não expira (sem renovação).
//   - graph.instagram.com: Instagram API com Instagram Login (sem Página). Token de longa duração (60 dias)
//     renovado com refresh_access_token (só o próprio token).
//
// O token vai como parâmetro access_token (documentado nos dois hosts); os erros nunca incluem a URL, para o
// token não aparecer em log.
package instagram

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/config"
)

// Estados do container (campo status_code).
const (
	StatusFinished   = "FINISHED"
	StatusInProgress = "IN_PROGRESS"
	StatusError      = "ERROR"
	StatusExpired    = "EXPIRED"
	StatusPublished  = "PUBLISHED"
)

// Hosts conhecidos.
const (
	HostFacebook  = "graph.facebook.com"
	HostInstagram = "graph.instagram.com"
)

// DefaultVersion é a versão da Graph API quando o SSM não define instagram/graph_version.
const DefaultVersion = "v23.0"

// ErrRefreshUnsupported: o token não pode ser renovado com a configuração atual (Facebook Login sem app_id /
// app_secret — por exemplo, token de usuário do sistema, que não expira).
var ErrRefreshUnsupported = errors.New("instagram: renovação do token não configurada (instagram/app_id + instagram/app_secret)")

// ContainerStatus é o estado de um container de mídia.
type ContainerStatus struct {
	Code    string // FINISHED | IN_PROGRESS | ERROR | EXPIRED | PUBLISHED
	Message string // campo "status" (detalhe do erro, quando há)
}

// Token é um token de acesso renovado.
type Token struct {
	AccessToken string
	// ExpiresAt é zero quando a API não informa a validade.
	ExpiresAt time.Time
}

// Client é o que o worker precisa da Graph API.
type Client interface {
	CreateReelContainer(ctx context.Context, videoURL, caption string) (string, error)
	ContainerStatus(ctx context.Context, containerID string) (ContainerStatus, error)
	Publish(ctx context.Context, containerID string) (string, error)
	Permalink(ctx context.Context, mediaID string) (string, error)
	RefreshToken(ctx context.Context, token string) (Token, error)
}

// Error é um erro devolvido pela Graph API ({"error": {...}}).
type Error struct {
	HTTPStatus int    `json:"-"`
	Message    string `json:"message"`
	Type       string `json:"type"`
	Code       int    `json:"code"`
	Subcode    int    `json:"error_subcode"`
	UserMsg    string `json:"error_user_msg"`
	TraceID    string `json:"fbtrace_id"`
}

func (e *Error) Error() string {
	s := fmt.Sprintf("instagram: erro %d", e.Code)
	if e.Subcode != 0 {
		s += fmt.Sprintf("/%d", e.Subcode)
	}
	s += " (HTTP " + fmt.Sprint(e.HTTPStatus) + "): " + e.Message
	if e.UserMsg != "" {
		s += " — " + e.UserMsg
	}
	return s
}

// Graph implementa Client por HTTP.
type Graph struct {
	// Root é o endereço do host sem versão, ex. "https://graph.facebook.com" (nos testes, o httptest.Server).
	Root    string
	Version string
	// InstagramLogin: true para graph.instagram.com (muda a renovação do token).
	InstagramLogin bool
	UserID         string
	Token          string
	// AppID e AppSecret: só para renovar token do Facebook Login.
	AppID     string
	AppSecret string
	HTTP      *http.Client
}

// unset: vazio ou o valor provisório que o Terraform põe nos segredos ("definir", ver infra/main/data.tf).
func unset(s string) bool { s = strings.TrimSpace(s); return s == "" || s == "definir" }

// FromParams monta o cliente a partir do SSM: instagram/api_host, instagram/graph_version, instagram/user_id,
// instagram/token (SecureString), e opcionalmente instagram/app_id + instagram/app_secret.
func FromParams(ctx context.Context, p *config.Params, hc *http.Client) (*Graph, error) {
	host, err := p.String(ctx, "instagram/api_host", HostFacebook)
	if err != nil {
		return nil, err
	}
	host = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(host), "https://"), "/")
	if host == "" {
		host = HostFacebook
	}
	ver, err := p.String(ctx, "instagram/graph_version", DefaultVersion)
	if err != nil {
		return nil, err
	}
	if ver = strings.TrimSpace(ver); ver == "" {
		ver = DefaultVersion
	}
	get := func(name string) (string, error) {
		s, err := p.String(ctx, name, "")
		if err != nil {
			return "", err
		}
		if unset(s) {
			return "", nil
		}
		return strings.TrimSpace(s), nil
	}
	g := &Graph{Root: "https://" + host, Version: ver, InstagramLogin: host == HostInstagram, HTTP: hc}
	if g.UserID, err = get("instagram/user_id"); err != nil {
		return nil, err
	}
	if g.Token, err = get("instagram/token"); err != nil {
		return nil, err
	}
	if g.AppID, err = get("instagram/app_id"); err != nil {
		return nil, err
	}
	if g.AppSecret, err = get("instagram/app_secret"); err != nil {
		return nil, err
	}
	if g.UserID == "" {
		return nil, errors.New("instagram: parâmetro instagram/user_id não definido")
	}
	if g.Token == "" {
		return nil, errors.New("instagram: parâmetro instagram/token não definido")
	}
	return g, nil
}

func (g *Graph) client() *http.Client {
	if g.HTTP != nil {
		return g.HTTP
	}
	return &http.Client{Timeout: 30 * time.Second}
}

func (g *Graph) versioned(path string) string {
	return strings.TrimSuffix(g.Root, "/") + "/" + g.Version + "/" + strings.TrimPrefix(path, "/")
}

// call faz a requisição e decodifica o JSON em out. Para GET, form vai na query; para POST, no corpo.
func (g *Graph) call(ctx context.Context, method, endpoint, path string, form url.Values, out any) error {
	var req *http.Request
	var err error
	if method == http.MethodGet {
		req, err = http.NewRequestWithContext(ctx, method, endpoint+"?"+form.Encode(), nil)
	} else {
		req, err = http.NewRequestWithContext(ctx, method, endpoint, strings.NewReader(form.Encode()))
		if req != nil {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
	}
	if err != nil {
		return fmt.Errorf("instagram: %s %s: requisição inválida", method, path)
	}
	resp, err := g.client().Do(req)
	if err != nil {
		// Não devolver o *url.Error: ele traz a URL com o access_token.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("instagram: %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("instagram: %s %s: lendo resposta: %v", method, path, err)
	}
	if resp.StatusCode >= 400 {
		var eb struct {
			Error *Error `json:"error"`
		}
		if json.Unmarshal(body, &eb) == nil && eb.Error != nil {
			eb.Error.HTTPStatus = resp.StatusCode
			return eb.Error
		}
		return &Error{HTTPStatus: resp.StatusCode, Message: strings.TrimSpace(string(body))}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("instagram: %s %s: resposta inválida: %v", method, path, err)
	}
	return nil
}

func (g *Graph) auth(v url.Values) url.Values {
	v.Set("access_token", g.Token)
	return v
}

// CreateReelContainer cria o container do Reel (POST /{ig-user-id}/media, media_type=REELS).
func (g *Graph) CreateReelContainer(ctx context.Context, videoURL, caption string) (string, error) {
	var r struct {
		ID string `json:"id"`
	}
	form := g.auth(url.Values{"media_type": {"REELS"}, "video_url": {videoURL}, "caption": {caption}})
	if err := g.call(ctx, http.MethodPost, g.versioned(g.UserID+"/media"), "/media", form, &r); err != nil {
		return "", err
	}
	if r.ID == "" {
		return "", errors.New("instagram: /media sem id na resposta")
	}
	return r.ID, nil
}

// ContainerStatus consulta status_code do container.
func (g *Graph) ContainerStatus(ctx context.Context, id string) (ContainerStatus, error) {
	var r struct {
		StatusCode string `json:"status_code"`
		Status     string `json:"status"`
	}
	form := g.auth(url.Values{"fields": {"status_code,status"}})
	if err := g.call(ctx, http.MethodGet, g.versioned(url.PathEscape(id)), "/{container}", form, &r); err != nil {
		return ContainerStatus{}, err
	}
	return ContainerStatus{Code: r.StatusCode, Message: r.Status}, nil
}

// Publish publica o container pronto (POST /{ig-user-id}/media_publish) e devolve o id da mídia.
func (g *Graph) Publish(ctx context.Context, containerID string) (string, error) {
	var r struct {
		ID string `json:"id"`
	}
	form := g.auth(url.Values{"creation_id": {containerID}})
	if err := g.call(ctx, http.MethodPost, g.versioned(g.UserID+"/media_publish"), "/media_publish", form, &r); err != nil {
		return "", err
	}
	if r.ID == "" {
		return "", errors.New("instagram: /media_publish sem id na resposta")
	}
	return r.ID, nil
}

// Permalink devolve o link público da mídia.
func (g *Graph) Permalink(ctx context.Context, mediaID string) (string, error) {
	var r struct {
		Permalink string `json:"permalink"`
	}
	form := g.auth(url.Values{"fields": {"permalink"}})
	if err := g.call(ctx, http.MethodGet, g.versioned(url.PathEscape(mediaID)), "/{media}", form, &r); err != nil {
		return "", err
	}
	return r.Permalink, nil
}

// RefreshToken troca o token de longa duração por um novo (validade de 60 dias contada de novo).
func (g *Graph) RefreshToken(ctx context.Context, token string) (Token, error) {
	var r struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if g.InstagramLogin {
		// Não versionado; o token precisa ter pelo menos 24 h.
		form := url.Values{"grant_type": {"ig_refresh_token"}, "access_token": {token}}
		endpoint := strings.TrimSuffix(g.Root, "/") + "/refresh_access_token"
		if err := g.call(ctx, http.MethodGet, endpoint, "/refresh_access_token", form, &r); err != nil {
			return Token{}, err
		}
	} else {
		if g.AppID == "" || g.AppSecret == "" {
			return Token{}, ErrRefreshUnsupported
		}
		form := url.Values{"grant_type": {"fb_exchange_token"}, "client_id": {g.AppID},
			"client_secret": {g.AppSecret}, "fb_exchange_token": {token}}
		if err := g.call(ctx, http.MethodGet, g.versioned("oauth/access_token"), "/oauth/access_token", form, &r); err != nil {
			return Token{}, err
		}
	}
	if r.AccessToken == "" {
		return Token{}, errors.New("instagram: renovação sem access_token na resposta")
	}
	t := Token{AccessToken: r.AccessToken}
	if r.ExpiresIn > 0 {
		t.ExpiresAt = time.Now().Add(time.Duration(r.ExpiresIn) * time.Second)
	}
	return t, nil
}
