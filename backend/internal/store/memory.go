package store

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"sync"
	"time"
)

// Memory é um Store em memória para testes e execução local (respeita condições e TTL).
type Memory struct {
	mu    sync.Mutex
	items map[string]map[string]json.RawMessage // pk → sk → item
	Now   func() time.Time
}

func NewMemory() *Memory {
	return &Memory{items: map[string]map[string]json.RawMessage{}, Now: time.Now}
}

func (m *Memory) expired(raw json.RawMessage) bool {
	var t struct {
		ExpiresAt int64 `json:"expiresAt"`
	}
	_ = json.Unmarshal(raw, &t)
	return t.ExpiresAt > 0 && m.Now().Unix() >= t.ExpiresAt
}

func (m *Memory) get(pk, sk string) (json.RawMessage, bool) {
	raw, ok := m.items[pk][sk]
	if !ok || m.expired(raw) {
		return nil, false
	}
	return raw, true
}

func (m *Memory) Get(_ context.Context, pk, sk string, out any) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	raw, ok := m.get(pk, sk)
	if !ok {
		return ErrNotFound
	}
	return json.Unmarshal(raw, out)
}

func (m *Memory) Put(_ context.Context, pk, sk string, v any, opt PutOptions) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	cur, exists := m.get(pk, sk)
	if opt.IfAbsent && exists {
		return ErrConflict
	}
	if opt.IfVersion != nil {
		var c struct {
			Version int64 `json:"version"`
		}
		if !exists {
			return ErrConflict
		}
		_ = json.Unmarshal(cur, &c)
		if c.Version != *opt.IfVersion {
			return ErrConflict
		}
	}
	if m.items[pk] == nil {
		m.items[pk] = map[string]json.RawMessage{}
	}
	m.items[pk][sk] = raw
	return nil
}

func (m *Memory) Delete(_ context.Context, pk, sk string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.items[pk], sk)
	return nil
}

func (m *Memory) Query(_ context.Context, pk, prefix string, each func(func(any) error) (bool, error)) error {
	m.mu.Lock()
	var keys []string
	snap := map[string]json.RawMessage{}
	for sk, raw := range m.items[pk] {
		if strings.HasPrefix(sk, prefix) && !m.expired(raw) {
			keys = append(keys, sk)
			snap[sk] = raw
		}
	}
	m.mu.Unlock()
	sort.Strings(keys)
	for _, sk := range keys {
		raw := snap[sk]
		more, err := each(func(out any) error { return json.Unmarshal(raw, out) })
		if err != nil || !more {
			return err
		}
	}
	return nil
}
