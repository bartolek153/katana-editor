package posts

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
)

// Estados de um post (ver openapi.yaml, schema Post).
const (
	StatusScheduled  = "scheduled"
	StatusQueued     = "queued"
	StatusProcessing = "processing"
	StatusPublished  = "published"
	StatusFailed     = "failed"
	StatusCanceled   = "canceled"
)

// Post é o item POST#<id> da tabela (e a resposta da API).
type Post struct {
	ID            string     `json:"id"`
	TakeID        string     `json:"takeId"`
	File          string     `json:"file,omitempty"`
	Caption       string     `json:"caption"`
	PublishAt     *time.Time `json:"publishAt,omitempty"`
	Status        string     `json:"status"`
	IGContainerID string     `json:"igContainerId,omitempty"`
	IGMediaID     string     `json:"igMediaId,omitempty"`
	Permalink     string     `json:"permalink,omitempty"`
	Error         string     `json:"error,omitempty"`
	CreatedAt     int64      `json:"createdAt"`
	UpdatedAt     int64      `json:"updatedAt,omitempty"`
	// Version: controle otimista entre API (cancelar) e worker (publicar).
	Version int64 `json:"version"`
}

func postSK(id string) string { return "POST#" + id }

// take é o mínimo do item TAKE#<id> (pacote takes, de outro módulo) que os posts precisam.
type take struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	SyncJSON  syncDoc    `json:"syncJson"`
	Files     []takeFile `json:"files"`
	Status    string     `json:"status"`
	CreatedAt int64      `json:"createdAt"`
}

type takeFile struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Size        int64  `json:"size"`
	ContentType string `json:"contentType"`
}

func takeSK(id string) string { return "TAKE#" + id }

// videoFile escolhe o arquivo de vídeo: o pedido (se for vídeo) ou o primeiro de kind "video".
func (t *take) videoFile(name string) (takeFile, bool) {
	isVideo := func(f takeFile) bool {
		return f.Kind == "video" || strings.HasPrefix(f.ContentType, "video/")
	}
	for _, f := range t.Files {
		if name != "" && f.Name == name {
			return f, isVideo(f)
		}
		if name == "" && f.Kind == "video" {
			return f, true
		}
	}
	return takeFile{}, false
}

// syncDoc é o .sync.json da tomada como mapa genérico. Aceita objeto JSON, JSON em string e, no DynamoDB,
// mapa (M), string (S) ou binário (B) — o formato exato depende de como o módulo de tomadas grava.
type syncDoc map[string]any

func (s *syncDoc) UnmarshalJSON(b []byte) error {
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	return s.from(v)
}

func (s *syncDoc) from(v any) error {
	switch x := v.(type) {
	case nil:
		*s = nil
	case map[string]any:
		*s = x
	case string:
		if strings.TrimSpace(x) == "" {
			*s = nil
			return nil
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(x), &m); err != nil {
			return fmt.Errorf("syncJson: %w", err)
		}
		*s = m
	case []byte:
		return s.from(string(x))
	default:
		*s = nil // formato inesperado: a legenda só perde os campos da tomada
	}
	return nil
}

func (s *syncDoc) UnmarshalDynamoDBAttributeValue(av types.AttributeValue) error {
	switch x := av.(type) {
	case *types.AttributeValueMemberB:
		return s.from(x.Value)
	case *types.AttributeValueMemberS:
		return s.from(x.Value)
	case *types.AttributeValueMemberM:
		var m map[string]any
		if err := attributevalue.UnmarshalMap(x.Value, &m); err != nil {
			return err
		}
		*s = m
	default:
		*s = nil
	}
	return nil
}

// str/num/obj leem campos opcionais do mapa sem quebrar com tipos inesperados.
func (s syncDoc) obj(k string) syncDoc {
	m, _ := s[k].(map[string]any)
	return m
}

func (s syncDoc) str(k string) string {
	v, _ := s[k].(string)
	return strings.TrimSpace(v)
}

func (s syncDoc) num(k string) (float64, bool) {
	switch v := s[k].(type) {
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case int:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	}
	return 0, false
}

// Event é a entrada do worker.
type Event struct {
	Type   string `json:"type"`
	PostID string `json:"postId,omitempty"`
}

// Tipos de evento do worker.
const (
	EventPublish        = "publish"
	EventRefreshIGToken = "refresh-ig-token"
	EventRunDue         = "run-due"
)
