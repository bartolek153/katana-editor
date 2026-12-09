package main

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
	_ "time/tzdata"
)

func init() {
	register("posts", "posts no Instagram: list | get <id> | publish <takeId> [--caption ...] [--at ...] | cancel <id> | caption <takeId>", runPosts)
}

const postsUsage = `uso:
  katana-cli posts list
  katana-cli posts get <id>
  katana-cli posts publish <takeId> [--caption "texto"] [--file nome.mp4] [--at 2026-12-20T19:00]
      --at = hora de São Paulo (ou RFC 3339 com fuso); sem --at publica agora; sem --caption usa o modelo
  katana-cli posts cancel <id>      (só posts agendados)
  katana-cli posts caption <takeId> (legenda que o modelo gera)`

func runPosts(args []string) error {
	if len(args) == 0 {
		return errors.New(postsUsage)
	}
	sub, rest := args[0], args[1:]
	one := func() (string, error) {
		if len(rest) != 1 || strings.HasPrefix(rest[0], "-") {
			return "", errors.New(postsUsage)
		}
		return url.PathEscape(rest[0]), nil
	}
	var out any
	switch sub {
	case "list":
		var r struct {
			Posts []map[string]any `json:"posts"`
		}
		if err := apiCall("GET", "/v1/posts", nil, &r, nil); err != nil {
			return err
		}
		for _, p := range r.Posts {
			when := ""
			if s, _ := p["publishAt"].(string); s != "" {
				if t, err := time.Parse(time.RFC3339, s); err == nil {
					when = t.In(saoPaulo()).Format("02/01 15:04")
				}
			}
			link, _ := p["permalink"].(string)
			if link == "" {
				link, _ = p["error"].(string)
			}
			fmt.Printf("%-16v %-10v %-11v %-11s %s\n", p["id"], p["status"], p["takeId"], when, link)
		}
		return nil
	case "get":
		id, err := one()
		if err != nil {
			return err
		}
		if err := apiCall("GET", "/v1/posts/"+id, nil, &out, nil); err != nil {
			return err
		}
	case "cancel":
		id, err := one()
		if err != nil {
			return err
		}
		if err := apiCall("DELETE", "/v1/posts/"+id, nil, &out, nil); err != nil {
			return err
		}
	case "caption":
		if _, err := one(); err != nil {
			return err
		}
		var r struct {
			Caption string `json:"caption"`
		}
		if err := apiCall("GET", "/v1/posts/preview-caption?takeId="+url.QueryEscape(rest[0]), nil, &r, nil); err != nil {
			return err
		}
		fmt.Println(r.Caption)
		return nil
	case "publish":
		in, err := parsePublish(rest, time.Now())
		if err != nil {
			return err
		}
		if err := apiCall("POST", "/v1/posts", in, &out, nil); err != nil {
			return err
		}
	default:
		return errors.New(postsUsage)
	}
	return printJSON(out)
}

func saoPaulo() *time.Location {
	l, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		return time.FixedZone("BRT", -3*3600)
	}
	return l
}

// parseAt aceita "2026-12-20T19:00", "2026-12-20 19:00", com segundos (hora de São Paulo) ou RFC 3339.
func parseAt(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, nil
	}
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02 15:04", "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.ParseInLocation(layout, s, saoPaulo()); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("--at inválido %q (use 2026-12-20T19:00, hora de São Paulo)", s)
}

type publishInput struct {
	TakeID    string     `json:"takeId"`
	File      string     `json:"file,omitempty"`
	Caption   string     `json:"caption,omitempty"`
	PublishAt *time.Time `json:"publishAt,omitempty"`
}

// parsePublish lê "<takeId> [--caption x] [--file x] [--at x]" (flags antes ou depois do id; --flag=valor também).
func parsePublish(args []string, now time.Time) (publishInput, error) {
	var in publishInput
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") {
			if in.TakeID != "" {
				return in, errors.New(postsUsage)
			}
			in.TakeID = a
			continue
		}
		name, val, hasVal := strings.Cut(strings.TrimLeft(a, "-"), "=")
		if !hasVal {
			if i+1 >= len(args) {
				return in, fmt.Errorf("falta o valor de --%s", name)
			}
			i++
			val = args[i]
		}
		switch name {
		case "caption":
			in.Caption = val
		case "file":
			in.File = val
		case "at":
			t, err := parseAt(val)
			if err != nil {
				return in, err
			}
			if !t.After(now) {
				return in, fmt.Errorf("--at no passado (%s)", t.In(saoPaulo()).Format("02/01/2006 15:04"))
			}
			t = t.UTC()
			in.PublishAt = &t
		default:
			return in, fmt.Errorf("opção desconhecida --%s\n%s", name, postsUsage)
		}
	}
	if in.TakeID == "" {
		return in, errors.New(postsUsage)
	}
	return in, nil
}
