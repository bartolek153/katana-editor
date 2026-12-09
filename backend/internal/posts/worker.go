package posts

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/bartolek153/katana-editor/backend/internal/instagram"
	"github.com/bartolek153/katana-editor/backend/internal/store"
)

// staleProcessing: um post em processing parado há mais que isso é retomado (worker morreu no meio).
// Maior que o timeout do worker (900 s) para não pegar um que ainda está rodando.
const staleProcessing = 20 * time.Minute

// staleQueued: post queued há mais que isso sem worker = invocação perdida (run-due publica).
const staleQueued = 15 * time.Minute

// Handle trata um evento do worker.
func (s *Service) Handle(ctx context.Context, ev Event) error {
	switch ev.Type {
	case EventPublish:
		if ev.PostID == "" {
			return errors.New("worker: publish sem postId")
		}
		return s.Publish(ctx, ev.PostID)
	case EventRefreshIGToken:
		return s.RefreshToken(ctx)
	case EventRunDue:
		return s.RunDue(ctx)
	default:
		return fmt.Errorf("worker: tipo de evento desconhecido %q", ev.Type)
	}
}

// Publish publica o post. Idempotente: post já publicado (igMediaId), cancelado, com falha registrada ou em
// processamento recente por outra execução termina sem fazer nada. Falha da publicação vira status failed e
// devolve nil (não adianta o Lambda repetir); erro devolvido = falha de infraestrutura (tabela), que vale repetir.
func (s *Service) Publish(ctx context.Context, id string) error {
	log := s.log().With("post", id)
	var p Post
	if err := s.d.Store.Get(ctx, store.UserPK, postSK(id), &p); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			log.Warn("worker: post não existe (cancelado/apagado?)")
			return nil
		}
		return err
	}
	switch {
	case p.IGMediaID != "" || p.Status == StatusPublished:
		log.Info("worker: já publicado", "media", p.IGMediaID)
		return nil
	case p.Status == StatusCanceled || p.Status == StatusFailed:
		log.Info("worker: nada a fazer", "status", p.Status)
		return nil
	case p.Status == StatusProcessing && s.now().Sub(time.UnixMilli(p.UpdatedAt)) < staleProcessing:
		log.Info("worker: outra execução está publicando")
		return nil
	}
	p.Status, p.Error = StatusProcessing, ""
	if err := s.save(ctx, &p); err != nil {
		if errors.Is(err, store.ErrConflict) {
			log.Info("worker: post mudou enquanto começava; outra execução cuida")
			return nil
		}
		return err
	}
	if err := s.publish(ctx, &p); err != nil {
		log.Error("worker: publicação falhou", "err", err)
		p.Status, p.Error = StatusFailed, err.Error()
		return s.save(ctx, &p)
	}
	log.Info("worker: publicado", "media", p.IGMediaID, "permalink", p.Permalink)
	return nil
}

// publish faz as chamadas à Graph API, gravando o progresso (container, mídia) no item a cada passo.
func (s *Service) publish(ctx context.Context, p *Post) error {
	if s.d.Instagram == nil {
		return errors.New("cliente do Instagram não configurado")
	}
	ig, err := s.d.Instagram(ctx)
	if err != nil {
		return err
	}
	// Container de uma execução anterior ainda serve se não expirou nem falhou.
	ready := false
	if p.IGContainerID != "" {
		st, err := ig.ContainerStatus(ctx, p.IGContainerID)
		switch {
		case err == nil && st.Code == instagram.StatusFinished:
			ready = true
		case err == nil && st.Code == instagram.StatusInProgress:
		case err == nil && st.Code == instagram.StatusPublished:
			return errors.New("o container já foi publicado, mas o id da mídia se perdeu; confira o perfil")
		default:
			p.IGContainerID = ""
		}
	}
	if p.IGContainerID == "" {
		var t take
		if err := s.d.Store.Get(ctx, store.UserPK, takeSK(p.TakeID), &t); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return errors.New("a tomada " + p.TakeID + " não existe mais")
			}
			return err
		}
		f, ok := t.videoFile(p.File)
		if !ok {
			return errors.New("a tomada não tem o vídeo " + p.File)
		}
		u, err := s.d.Blob.PresignGet(ctx, "takes/"+t.ID+"/"+f.Name, s.d.VideoURLTTL)
		if err != nil {
			return fmt.Errorf("URL do vídeo: %w", err)
		}
		if p.IGContainerID, err = ig.CreateReelContainer(ctx, u.URL, p.Caption); err != nil {
			return err
		}
		if err := s.save(ctx, p); err != nil {
			return err
		}
	}
	if !ready {
		if err := s.waitFinished(ctx, ig, p.IGContainerID); err != nil {
			return err
		}
	}
	if p.IGMediaID, err = ig.Publish(ctx, p.IGContainerID); err != nil {
		return err
	}
	p.Status = StatusPublished
	if err := s.save(ctx, p); err != nil { // grava logo o id da mídia: nunca publicar duas vezes
		return err
	}
	if link, err := ig.Permalink(ctx, p.IGMediaID); err != nil {
		s.log().Warn("worker: permalink", "post", p.ID, "err", err)
	} else if link != "" {
		p.Permalink = link
		if err := s.save(ctx, p); err != nil {
			s.log().Warn("worker: gravando permalink", "post", p.ID, "err", err)
		}
	}
	return nil
}

// waitFinished consulta o container a cada PollInterval até FINISHED (máx. PollTimeout).
func (s *Service) waitFinished(ctx context.Context, ig instagram.Client, id string) error {
	deadline := time.Now().Add(s.d.PollTimeout)
	var last error
	for {
		st, err := ig.ContainerStatus(ctx, id)
		if err == nil {
			switch st.Code {
			case instagram.StatusFinished:
				return nil
			case instagram.StatusError, instagram.StatusExpired:
				msg := strings.TrimSpace(st.Message)
				if msg == "" {
					msg = st.Code
				}
				return fmt.Errorf("o Instagram recusou o vídeo (%s): %s", st.Code, msg)
			case instagram.StatusPublished:
				return errors.New("o container já foi publicado")
			}
		} else {
			last = err // erro passageiro: tenta de novo até o prazo
			s.log().Warn("worker: status do container", "container", id, "err", err)
		}
		if time.Now().Add(s.d.PollInterval).After(deadline) {
			if last != nil {
				return fmt.Errorf("o Instagram não terminou de processar o vídeo em %s (último erro: %v)", s.d.PollTimeout, last)
			}
			return fmt.Errorf("o Instagram não terminou de processar o vídeo em %s", s.d.PollTimeout)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(s.d.PollInterval):
		}
	}
}

// RefreshToken renova o token de longa duração e grava o novo no SSM (instagram/token, SecureString) e a
// validade em instagram/token_expires_at.
func (s *Service) RefreshToken(ctx context.Context) error {
	if s.d.Instagram == nil || s.d.ParamWriter == nil {
		return errors.New("worker: renovação do token não configurada")
	}
	cur, err := s.d.Params.Required(ctx, "instagram/token")
	if err != nil {
		return err
	}
	ig, err := s.d.Instagram(ctx)
	if err != nil {
		return err
	}
	tok, err := ig.RefreshToken(ctx, cur)
	if errors.Is(err, instagram.ErrRefreshUnsupported) {
		s.log().Warn("worker: token não renovado (sem app_id/app_secret; ok para token que não expira)")
		return nil
	}
	if err != nil {
		return fmt.Errorf("worker: renovando token: %w", err)
	}
	if err := s.d.ParamWriter.Put(ctx, "instagram/token", tok.AccessToken, true); err != nil {
		return fmt.Errorf("worker: gravando token: %w", err)
	}
	if !tok.ExpiresAt.IsZero() {
		if err := s.d.ParamWriter.Put(ctx, "instagram/token_expires_at", tok.ExpiresAt.UTC().Format(time.RFC3339), false); err != nil {
			s.log().Warn("worker: gravando validade do token", "err", err)
		}
	}
	s.log().Info("worker: token do Instagram renovado", "expiresAt", tok.ExpiresAt)
	return nil
}

// RunDue publica o que ficou para trás: agendados com horário vencido, queued sem worker e processing parado.
func (s *Service) RunDue(ctx context.Context) error {
	posts, err := s.all(ctx)
	if err != nil {
		return err
	}
	now := s.now()
	var errs []error
	n := 0
	for _, p := range posts {
		age := now.Sub(time.UnixMilli(p.UpdatedAt))
		due := (p.Status == StatusScheduled && p.PublishAt != nil && !p.PublishAt.After(now)) ||
			(p.Status == StatusQueued && age >= staleQueued) ||
			(p.Status == StatusProcessing && age >= staleProcessing)
		if !due {
			continue
		}
		n++
		if err := s.Publish(ctx, p.ID); err != nil {
			errs = append(errs, fmt.Errorf("post %s: %w", p.ID, err))
		}
	}
	s.log().Info("worker: run-due", "publicados", n)
	return errors.Join(errs...)
}
