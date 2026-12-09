package main

// Login no Cognito pelo navegador (login gerenciado, OAuth code + PKCE S256), renovação do token e logout.
//
//	katana-cli login --api-url https://xxx.lambda-url.us-east-1.on.aws --domain katana-dev-123.auth.us-east-1.amazoncognito.com --client-id <cli_client_id>
//	katana-cli whoami
//	katana-cli logout
//
// Os valores saem de `terraform output` (api_url, cognito_domain, cli_client_id). Depois do primeiro login ficam no
// arquivo de credenciais e podem ser omitidos.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

const (
	callbackPort = 53682 // igual ao callback do client "cli" no Terraform (infra/main/auth.tf)
	callbackPath = "/callback"
	loginScopes  = "openid email profile"
	loginTimeout = 5 * time.Minute
)

func init() {
	register("login", "entra pelo navegador (Cognito, uma vez por PC)", cmdLogin)
	register("logout", "revoga o refresh token e apaga as credenciais", cmdLogout)
	register("whoami", "mostra o usuário logado (GET /v1/me)", cmdWhoami)
	refreshTokens = refreshWithCognito
}

// domainURL aceita "katana-dev-1.auth.us-east-1.amazoncognito.com" ou uma URL completa (testes: http://127.0.0.1:x).
func domainURL(d string) string {
	d = strings.TrimRight(strings.TrimSpace(d), "/")
	if !strings.Contains(d, "://") {
		d = "https://" + d
	}
	return d
}

func randomURLSafe(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// pkce devolve (verifier, challenge S256).
func pkce() (string, string) {
	v := randomURLSafe(32) // 43 caracteres
	sum := sha256.Sum256([]byte(v))
	return v, base64.RawURLEncoding.EncodeToString(sum[:])
}

// tokenResponse é a resposta de /oauth2/token.
type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	IDToken      string `json:"id_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int64  `json:"expires_in"`
	TokenType    string `json:"token_type"`
	Error        string `json:"error"`
	ErrorDesc    string `json:"error_description"`
}

var httpClient = &http.Client{Timeout: 30 * time.Second}

// postForm chama um endpoint OAuth do Cognito (form urlencoded) e decodifica JSON em out.
func postForm(endpoint string, form url.Values, out any) error {
	resp, err := httpClient.PostForm(endpoint, form)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 400 {
		var e tokenResponse
		_ = json.Unmarshal(body, &e)
		if e.Error != "" {
			return fmt.Errorf("%s: %s %s", endpoint, e.Error, e.ErrorDesc)
		}
		return fmt.Errorf("%s: HTTP %d", endpoint, resp.StatusCode)
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(body, out)
}

// loginConfig é o que o fluxo de login precisa.
type loginConfig struct {
	Domain   string
	ClientID string
	// Listener do callback; nil = localhost:53682. RedirectURI é montado a partir dele.
	Listener net.Listener
	// Open abre a URL de autorização (navegador); nos testes, um cliente HTTP.
	Open func(authURL string) error
}

// loginFlow faz o fluxo completo: abre o navegador, recebe o code no callback local e troca por tokens.
func loginFlow(ctx context.Context, cfg loginConfig) (*tokenResponse, error) {
	ln := cfg.Listener
	if ln == nil {
		var err error
		ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", callbackPort))
		if err != nil {
			return nil, fmt.Errorf("porta %d ocupada? %w", callbackPort, err)
		}
	}
	port := ln.Addr().(*net.TCPAddr).Port
	redirect := fmt.Sprintf("http://localhost:%d%s", port, callbackPath)
	verifier, challenge := pkce()
	state := randomURLSafe(16)
	base := domainURL(cfg.Domain)

	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {cfg.ClientID},
		"redirect_uri":          {redirect},
		"scope":                 {loginScopes},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
	}
	authURL := base + "/oauth2/authorize?" + q.Encode()

	type result struct {
		code string
		err  error
	}
	done := make(chan result, 1)
	mux := http.NewServeMux()
	mux.HandleFunc(callbackPath, func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query()
		var res result
		switch {
		case p.Get("state") != state:
			res.err = errors.New("state diferente no callback (outra aba de login?)")
		case p.Get("error") != "":
			res.err = fmt.Errorf("login recusado: %s %s", p.Get("error"), p.Get("error_description"))
		case p.Get("code") == "":
			res.err = errors.New("callback sem code")
		default:
			res.code = p.Get("code")
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if res.err != nil {
			w.WriteHeader(400)
			fmt.Fprintf(w, "<h2>Falhou</h2><p>%s</p>", html.EscapeString(res.err.Error()))
		} else {
			fmt.Fprint(w, "<h2>Pronto, pode fechar esta aba.</h2><p>katana-cli logado.</p>")
		}
		select {
		case done <- res:
		default:
		}
	})
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	open := cfg.Open
	if open == nil {
		open = openBrowser
	}
	fmt.Fprintln(os.Stderr, "Abrindo o navegador para entrar. Se não abrir, acesse:\n  "+authURL)
	if err := open(authURL); err != nil {
		fmt.Fprintln(os.Stderr, "(não deu para abrir o navegador:", err, ")")
	}

	var res result
	select {
	case res = <-done:
	case <-ctx.Done():
		return nil, errors.New("tempo esgotado esperando o login no navegador")
	}
	if res.err != nil {
		return nil, res.err
	}

	var tok tokenResponse
	err := postForm(base+"/oauth2/token", url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {cfg.ClientID},
		"code":          {res.code},
		"redirect_uri":  {redirect},
		"code_verifier": {verifier},
	}, &tok)
	if err != nil {
		return nil, err
	}
	if tok.AccessToken == "" || tok.RefreshToken == "" {
		return nil, errors.New("resposta do /oauth2/token sem access_token/refresh_token")
	}
	return &tok, nil
}

func openBrowser(u string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", u)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	default:
		cmd = exec.Command("xdg-open", u)
	}
	return cmd.Start()
}

func expiry(sec int64) time.Time {
	if sec <= 0 {
		sec = 3600
	}
	return time.Now().Add(time.Duration(sec) * time.Second)
}

// refreshWithCognito renova o access token (grant refresh_token). O Cognito só devolve refresh token novo se a
// rotação estiver ligada; senão o atual continua valendo.
func refreshWithCognito(c *Credentials) error {
	if c.RefreshToken == "" || c.Domain == "" || c.ClientID == "" {
		return errors.New("credenciais incompletas: rode `katana-cli login`")
	}
	var tok tokenResponse
	err := postForm(domainURL(c.Domain)+"/oauth2/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {c.ClientID},
		"refresh_token": {c.RefreshToken},
	}, &tok)
	if err != nil {
		return fmt.Errorf("%w (refresh token revogado? rode `katana-cli login`)", err)
	}
	if tok.AccessToken == "" {
		return errors.New("resposta do refresh sem access_token")
	}
	c.AccessToken = tok.AccessToken
	c.ExpiresAt = expiry(tok.ExpiresIn)
	if tok.RefreshToken != "" {
		c.RefreshToken = tok.RefreshToken
	}
	return nil
}

func cmdLogin(args []string) error {
	prev, _ := loadCredentials() // reaproveita api-url/domínio/client do login anterior
	if prev == nil {
		prev = &Credentials{}
	}
	fs := flag.NewFlagSet("login", flag.ContinueOnError)
	apiURL := fs.String("api-url", firstNonEmpty(os.Getenv("KATANA_API_URL"), prev.APIURL), "URL da API (terraform output api_url)")
	domain := fs.String("domain", firstNonEmpty(os.Getenv("KATANA_COGNITO_DOMAIN"), prev.Domain), "domínio do login gerenciado (terraform output cognito_domain)")
	clientID := fs.String("client-id", firstNonEmpty(os.Getenv("KATANA_CLI_CLIENT_ID"), prev.ClientID), "app client da CLI (terraform output cli_client_id)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *apiURL == "" || *domain == "" || *clientID == "" {
		return errors.New("informe --api-url, --domain e --client-id (saídas do terraform)")
	}
	ctx, cancel := context.WithTimeout(context.Background(), loginTimeout)
	defer cancel()
	tok, err := loginFlow(ctx, loginConfig{Domain: *domain, ClientID: *clientID})
	if err != nil {
		return err
	}
	c := &Credentials{
		APIURL:       strings.TrimRight(*apiURL, "/"),
		Domain:       *domain,
		ClientID:     *clientID,
		AccessToken:  tok.AccessToken,
		RefreshToken: tok.RefreshToken,
		ExpiresAt:    expiry(tok.ExpiresIn),
	}
	if err := saveCredentials(c); err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "Logado. Credenciais em", credentialsPath())
	return nil
}

// revoke invalida o refresh token (e os access tokens emitidos com ele).
func revoke(c *Credentials) error {
	return postForm(domainURL(c.Domain)+"/oauth2/revoke", url.Values{
		"token":     {c.RefreshToken},
		"client_id": {c.ClientID},
	}, nil)
}

func cmdLogout(args []string) error {
	fs := flag.NewFlagSet("logout", flag.ContinueOnError)
	if err := fs.Parse(args); err != nil {
		return err
	}
	c, err := loadCredentials()
	if err != nil {
		return err
	}
	if c.RefreshToken != "" && c.Domain != "" {
		if err := revoke(c); err != nil {
			// apaga mesmo assim: o arquivo local não deve ficar com um token que o usuário quis descartar
			fmt.Fprintln(os.Stderr, "aviso: não deu para revogar o token:", err)
		}
	}
	if err := os.Remove(credentialsPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	fmt.Fprintln(os.Stderr, "Saiu deste PC.")
	return nil
}

func cmdWhoami(args []string) error {
	var me map[string]any
	if err := apiCall("GET", "/v1/me", nil, &me, nil); err != nil {
		return err
	}
	return printJSON(me)
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}
