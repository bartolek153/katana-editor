package blob

import (
	"bytes"
	"context"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Memory é um Blob em memória. As URLs assinadas apontam para BaseURL (ex. um httptest.Server que chame Upload).
type Memory struct {
	BaseURL string
	mu      sync.Mutex
	objs    map[string]memObj
}

type memObj struct {
	data []byte
	ct   string
}

func NewMemory() *Memory { return &Memory{BaseURL: "https://blob.test", objs: map[string]memObj{}} }

func (m *Memory) url(key string) string { return m.BaseURL + "/" + url.PathEscape(key) }

func (m *Memory) PresignPut(_ context.Context, key, ct string, size int64, ttl time.Duration) (Presigned, error) {
	return Presigned{URL: m.url(key), Method: "PUT", Headers: map[string]string{"Content-Type": ct}, Expires: time.Now().Add(ttl)}, nil
}

func (m *Memory) PresignGet(_ context.Context, key string, ttl time.Duration) (Presigned, error) {
	return Presigned{URL: m.url(key), Method: "GET", Expires: time.Now().Add(ttl)}, nil
}

func (m *Memory) Head(_ context.Context, key string) (Info, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.objs[key]
	if !ok {
		return Info{}, ErrNotFound
	}
	return Info{Size: int64(len(o.data)), ContentType: o.ct}, nil
}

func (m *Memory) Put(_ context.Context, key, ct string, body io.Reader) error {
	b, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.objs[key] = memObj{data: b, ct: ct}
	return nil
}

func (m *Memory) Get(_ context.Context, key string) (io.ReadCloser, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	o, ok := m.objs[key]
	if !ok {
		return nil, ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(o.data)), nil
}

func (m *Memory) DeletePrefix(_ context.Context, prefix string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k := range m.objs {
		if strings.HasPrefix(k, prefix) {
			delete(m.objs, k)
		}
	}
	return nil
}

// Keys lista as chaves guardadas (testes).
func (m *Memory) Keys() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for k := range m.objs {
		out = append(out, k)
	}
	return out
}
