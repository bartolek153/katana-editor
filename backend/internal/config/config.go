// Package config lê a configuração do backend: nomes de recursos vêm de variáveis de ambiente (configuradas
// à mão na Lambda, ver docs/backend-deploy.md) e ajustes/segredos vêm do SSM Parameter Store em /katana/<env>/..., com cache por contêiner.
package config

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Env são os valores fixos de cada implantação (variáveis de ambiente da Lambda).
type Env struct {
	Name         string // KATANA_ENV: dev | prod
	Region       string // AWS_REGION
	Table        string // KATANA_TABLE
	MediaBucket  string // KATANA_MEDIA_BUCKET
	WorkerFunc   string // KATANA_WORKER_FUNCTION (nome da Lambda do worker)
	UserPoolID   string // KATANA_USER_POOL_ID
	AppClientIDs []string
	// SchedulerGroup e SchedulerRoleARN são usados para agendar posts no EventBridge Scheduler.
	SchedulerGroup   string // KATANA_SCHEDULER_GROUP
	SchedulerRoleARN string // KATANA_SCHEDULER_ROLE_ARN
	ParamPrefix      string // KATANA_PARAM_PREFIX, padrão /katana/<env>/
	// Docs liga o Swagger UI em /docs. KATANA_DOCS=on|off; vazio = ligado fora de prod.
	Docs bool
}

// LoadEnv lê o ambiente. Campos obrigatórios faltando viram erro (falhar cedo, no início do contêiner).
func LoadEnv() (Env, error) {
	e := Env{
		Name:             getenv("KATANA_ENV", "dev"),
		Region:           getenv("AWS_REGION", "us-east-1"),
		Table:            os.Getenv("KATANA_TABLE"),
		MediaBucket:      os.Getenv("KATANA_MEDIA_BUCKET"),
		WorkerFunc:       os.Getenv("KATANA_WORKER_FUNCTION"),
		UserPoolID:       os.Getenv("KATANA_USER_POOL_ID"),
		AppClientIDs:     splitList(os.Getenv("KATANA_APP_CLIENT_IDS")),
		SchedulerGroup:   os.Getenv("KATANA_SCHEDULER_GROUP"),
		SchedulerRoleARN: os.Getenv("KATANA_SCHEDULER_ROLE_ARN"),
	}
	e.Docs = DocsEnabled(e.Name, os.Getenv("KATANA_DOCS"))
	e.ParamPrefix = getenv("KATANA_PARAM_PREFIX", "/katana/"+e.Name+"/")
	if !strings.HasSuffix(e.ParamPrefix, "/") {
		e.ParamPrefix += "/"
	}
	var missing []string
	for k, v := range map[string]string{"KATANA_TABLE": e.Table, "KATANA_MEDIA_BUCKET": e.MediaBucket} {
		if v == "" {
			missing = append(missing, k)
		}
	}
	if len(missing) > 0 {
		return e, fmt.Errorf("config: variáveis faltando: %s", strings.Join(missing, ", "))
	}
	return e, nil
}

// DocsEnabled decide se /docs (Swagger UI) fica ligado: v = "on"/"off" força; vazio = só fora de prod.
func DocsEnabled(env, v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "on", "true", "1":
		return true
	case "off", "false", "0":
		return false
	}
	return env != "prod"
}

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// ParamSource busca parâmetros pelo nome relativo ao prefixo (ex. "instagram/caption_template").
// A implementação real usa o SSM (GetParametersByPath com descriptografia); os testes usam MapSource.
type ParamSource interface {
	All(ctx context.Context) (map[string]string, error)
}

// MapSource é uma ParamSource fixa (testes e execução local).
type MapSource map[string]string

func (m MapSource) All(context.Context) (map[string]string, error) { return m, nil }

// Params guarda os parâmetros com cache (TTL). Seguro para uso concorrente.
type Params struct {
	src ParamSource
	ttl time.Duration
	now func() time.Time

	mu      sync.Mutex
	values  map[string]string
	fetched time.Time
}

func NewParams(src ParamSource, ttl time.Duration) *Params {
	return &Params{src: src, ttl: ttl, now: time.Now}
}

func (p *Params) load(ctx context.Context) (map[string]string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.values != nil && p.now().Sub(p.fetched) < p.ttl {
		return p.values, nil
	}
	v, err := p.src.All(ctx)
	if err != nil {
		if p.values != nil { // mantém o último valor bom se o SSM falhar
			return p.values, nil
		}
		return nil, fmt.Errorf("config: lendo parâmetros: %w", err)
	}
	p.values, p.fetched = v, p.now()
	return v, nil
}

// String devolve o parâmetro ou def se não existir.
func (p *Params) String(ctx context.Context, name, def string) (string, error) {
	v, err := p.load(ctx)
	if err != nil {
		return "", err
	}
	if s, ok := v[name]; ok {
		return s, nil
	}
	return def, nil
}

// Required devolve o parâmetro ou erro se não existir.
func (p *Params) Required(ctx context.Context, name string) (string, error) {
	v, err := p.load(ctx)
	if err != nil {
		return "", err
	}
	s, ok := v[name]
	if !ok || s == "" {
		return "", fmt.Errorf("config: parâmetro %q não definido", name)
	}
	return s, nil
}

// Int devolve o parâmetro como inteiro ou def.
func (p *Params) Int(ctx context.Context, name string, def int64) (int64, error) {
	s, err := p.String(ctx, name, "")
	if err != nil || s == "" {
		return def, err
	}
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil {
		return def, fmt.Errorf("config: %q não é inteiro: %w", name, err)
	}
	return n, nil
}

// List devolve o parâmetro separado por vírgulas ou def.
func (p *Params) List(ctx context.Context, name string, def []string) ([]string, error) {
	s, err := p.String(ctx, name, "")
	if err != nil || s == "" {
		return def, err
	}
	return splitList(s), nil
}
