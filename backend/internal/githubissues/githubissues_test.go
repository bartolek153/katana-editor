package githubissues

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCreateIssue(t *testing.T) {
	var got NewIssue
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/repos/dono/repo/issues" {
			t.Errorf("rota %s %s", r.Method, r.URL.Path)
		}
		for k, v := range map[string]string{
			"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Authorization": "Bearer tk",
		} {
			if r.Header.Get(k) != v {
				t.Errorf("header %s = %q", k, r.Header.Get(k))
			}
		}
		if r.Header.Get("User-Agent") == "" {
			t.Error("sem User-Agent")
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		if got.Title == "falha" {
			w.WriteHeader(422)
			_, _ = w.Write([]byte(`{"message":"Validation Failed"}`))
			return
		}
		w.WriteHeader(201)
		_, _ = w.Write([]byte(`{"number":7,"html_url":"https://github.com/dono/repo/issues/7"}`))
	}))
	defer srv.Close()
	c := &Client{BaseURL: srv.URL, Token: func(context.Context) (string, error) { return "tk", nil }}
	ctx := context.Background()

	is, err := c.CreateIssue(ctx, "dono/repo", NewIssue{Title: "t", Body: "b", Labels: []string{"bug"}})
	if err != nil || is.Number != 7 || is.HTMLURL == "" {
		t.Fatalf("%v %+v", err, is)
	}
	if got.Body != "b" || len(got.Labels) != 1 || got.Labels[0] != "bug" {
		t.Fatalf("corpo %+v", got)
	}
	_, err = c.CreateIssue(ctx, "dono/repo", NewIssue{Title: "falha"})
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 422 || ae.Message != "Validation Failed" {
		t.Fatalf("erro %v", err)
	}
	if _, err := c.CreateIssue(ctx, "../x", NewIssue{}); !errors.Is(err, ErrConfig) {
		t.Fatalf("repo inválido %v", err)
	}
	c.Token = func(context.Context) (string, error) { return "", errors.New("faltando") }
	if _, err := c.CreateIssue(ctx, "dono/repo", NewIssue{}); !errors.Is(err, ErrConfig) {
		t.Fatalf("sem token %v", err)
	}
	// GitHub fora do ar.
	srv.Close()
	c.Token = func(context.Context) (string, error) { return "tk", nil }
	if _, err := c.CreateIssue(ctx, "dono/repo", NewIssue{}); err == nil || errors.Is(err, ErrConfig) {
		t.Fatalf("fora do ar %v", err)
	}
}
