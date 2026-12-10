package config

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

type flaky struct {
	calls int
	fail  bool
	v     map[string]string
}

func (f *flaky) All(context.Context) (map[string]string, error) {
	f.calls++
	if f.fail {
		return nil, errors.New("ssm fora")
	}
	return f.v, nil
}

func TestParamsCacheAndFallback(t *testing.T) {
	ctx := context.Background()
	src := &flaky{v: map[string]string{"a": "1", "lista": "x, y,,z"}}
	p := NewParams(src, time.Minute)
	now := time.Unix(0, 0)
	p.now = func() time.Time { return now }

	if n, _ := p.Int(ctx, "a", 0); n != 1 {
		t.Fatalf("Int = %d", n)
	}
	if l, _ := p.List(ctx, "lista", nil); len(l) != 3 || l[2] != "z" {
		t.Fatalf("List = %v", l)
	}
	if s, _ := p.String(ctx, "nao", "def"); s != "def" {
		t.Fatalf("String def = %q", s)
	}
	if _, err := p.Required(ctx, "nao"); err == nil {
		t.Fatal("Required sem erro")
	}
	if src.calls != 1 {
		t.Fatalf("cache: %d chamadas", src.calls)
	}
	now = now.Add(2 * time.Minute)
	src.fail = true
	if n, err := p.Int(ctx, "a", 0); err != nil || n != 1 {
		t.Fatalf("fallback: %d %v", n, err)
	}
}

func TestLoadEnv(t *testing.T) {
	t.Setenv("KATANA_TABLE", "")
	if _, err := LoadEnv(); err == nil {
		t.Fatal("esperava erro sem tabela")
	}
	t.Setenv("KATANA_TABLE", "t")
	t.Setenv("KATANA_MEDIA_BUCKET", "b")
	t.Setenv("KATANA_ENV", "prod")
	t.Setenv("KATANA_APP_CLIENT_IDS", "a,b")
	e, err := LoadEnv()
	if err != nil || e.ParamPrefix != "/katana/prod/" || len(e.AppClientIDs) != 2 {
		t.Fatalf("%+v %v", e, err)
	}
}

func TestParseTemplateDelims(t *testing.T) {
	for _, tpl := range []string{"[[.A]][[if .B]] [[.B]][[end]]", "{{.A}}{{if .B}} {{.B}}{{end}}"} {
		x, err := ParseTemplate("t", tpl, "zero")
		if err != nil {
			t.Fatal(err)
		}
		var b strings.Builder
		if err := x.Execute(&b, map[string]string{"A": "a", "B": "b"}); err != nil || b.String() != "a b" {
			t.Fatalf("%q → %q %v", tpl, b.String(), err)
		}
	}
}
