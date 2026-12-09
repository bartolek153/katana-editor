package instagram_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/config"
	"github.com/bartolek153/katana-editor/backend/internal/instagram"
	"github.com/bartolek153/katana-editor/backend/internal/instagram/igtest"
)

func TestFluxoCompleto(t *testing.T) {
	ctx := context.Background()
	srv := igtest.New(t)
	srv.Set(func(s *igtest.Server) { s.Statuses = []string{"IN_PROGRESS", "FINISHED"} })
	g := srv.Graph(false)

	id, err := g.CreateReelContainer(ctx, "https://s3/video.mp4", "legenda #tag")
	if err != nil || id != "container-1" {
		t.Fatalf("create %q %v", id, err)
	}
	srv.Set(func(s *igtest.Server) {
		if s.LastVideoURL != "https://s3/video.mp4" || s.LastCaption != "legenda #tag" {
			t.Errorf("form: %q %q", s.LastVideoURL, s.LastCaption)
		}
	})
	if st, err := g.ContainerStatus(ctx, id); err != nil || st.Code != instagram.StatusInProgress {
		t.Fatalf("status 1 %+v %v", st, err)
	}
	if st, _ := g.ContainerStatus(ctx, id); st.Code != instagram.StatusFinished {
		t.Fatalf("status 2 %+v", st)
	}
	media, err := g.Publish(ctx, id)
	if err != nil || media != "media-container-1" {
		t.Fatalf("publish %q %v", media, err)
	}
	link, err := g.Permalink(ctx, media)
	if err != nil || !strings.HasPrefix(link, "https://www.instagram.com/reel/") {
		t.Fatalf("permalink %q %v", link, err)
	}
}

func TestErroDaGraphAPI(t *testing.T) {
	srv := igtest.New(t)
	srv.Set(func(s *igtest.Server) { s.FailCreate = "The video file is too short" })
	_, err := srv.Graph(false).CreateReelContainer(context.Background(), "u", "c")
	var ge *instagram.Error
	if !errors.As(err, &ge) || ge.Code != 100 || ge.HTTPStatus != 400 || !strings.Contains(ge.Error(), "too short") {
		t.Fatalf("erro %v", err)
	}

	g := srv.Graph(false)
	g.Token = "errado"
	_, err = g.Permalink(context.Background(), "media-1")
	if !errors.As(err, &ge) || ge.Code != 190 {
		t.Fatalf("token errado %v", err)
	}
	if strings.Contains(err.Error(), "errado") {
		t.Fatalf("erro vazou o token: %v", err)
	}
}

func TestErroDeRedeNaoVazaToken(t *testing.T) {
	g := &instagram.Graph{Root: "http://127.0.0.1:1", Version: "v23.0", UserID: "1", Token: "segredo-123",
		HTTP: &http.Client{Timeout: time.Second}}
	_, err := g.ContainerStatus(context.Background(), "c")
	if err == nil || strings.Contains(err.Error(), "segredo-123") {
		t.Fatalf("erro %v", err)
	}
}

func TestRespostaNaoJSON(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "gateway", http.StatusBadGateway)
	}))
	defer srv.Close()
	g := &instagram.Graph{Root: srv.URL, Version: "v23.0", UserID: "1", Token: "t", HTTP: srv.Client()}
	_, err := g.Publish(context.Background(), "c")
	var ge *instagram.Error
	if !errors.As(err, &ge) || ge.HTTPStatus != 502 {
		t.Fatalf("erro %v", err)
	}
}

func TestRefreshToken(t *testing.T) {
	ctx := context.Background()
	srv := igtest.New(t)

	tok, err := srv.Graph(true).RefreshToken(ctx, "velho")
	if err != nil || tok.AccessToken != "token-novo" || time.Until(tok.ExpiresAt) < 59*24*time.Hour {
		t.Fatalf("instagram login %+v %v", tok, err)
	}
	srv.Set(func(s *igtest.Server) {
		if s.LastRefreshForm["grant_type"] != "ig_refresh_token" || s.LastRefreshForm["access_token"] != "velho" {
			t.Errorf("form %v", s.LastRefreshForm)
		}
	})

	if _, err := srv.Graph(false).RefreshToken(ctx, "velho"); err != nil {
		t.Fatalf("facebook login %v", err)
	}
	srv.Set(func(s *igtest.Server) {
		f := s.LastRefreshForm
		if f["grant_type"] != "fb_exchange_token" || f["fb_exchange_token"] != "velho" || f["client_secret"] != "segredo" {
			t.Errorf("form %v", f)
		}
	})

	g := srv.Graph(false)
	g.AppSecret = ""
	if _, err := g.RefreshToken(ctx, "velho"); !errors.Is(err, instagram.ErrRefreshUnsupported) {
		t.Fatalf("sem segredo %v", err)
	}
}

func TestFromParams(t *testing.T) {
	ctx := context.Background()
	p := config.NewParams(config.MapSource{"instagram/user_id": "42", "instagram/token": "t"}, time.Minute)
	g, err := instagram.FromParams(ctx, p, nil)
	if err != nil || g.Root != "https://graph.facebook.com" || g.Version != "v23.0" || g.InstagramLogin {
		t.Fatalf("padrões %+v %v", g, err)
	}
	p = config.NewParams(config.MapSource{"instagram/user_id": "42", "instagram/token": "t",
		"instagram/api_host": "https://graph.instagram.com/", "instagram/graph_version": "v24.0"}, time.Minute)
	g, err = instagram.FromParams(ctx, p, nil)
	if err != nil || g.Root != "https://graph.instagram.com" || g.Version != "v24.0" || !g.InstagramLogin {
		t.Fatalf("instagram %+v %v", g, err)
	}
	p = config.NewParams(config.MapSource{"instagram/user_id": "42", "instagram/token": "definir"}, time.Minute)
	if _, err := instagram.FromParams(ctx, p, nil); err == nil {
		t.Fatal("token provisório aceito")
	}
}
