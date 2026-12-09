package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

type item struct {
	ID        string `json:"id"`
	Version   int64  `json:"version"`
	ExpiresAt int64  `json:"expiresAt,omitempty"`
}

func TestMemory(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	now := time.Unix(1000, 0)
	m.Now = func() time.Time { return now }

	if err := m.Put(ctx, UserPK, "P#1", item{ID: "1", Version: 1}, PutOptions{IfAbsent: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.Put(ctx, UserPK, "P#1", item{ID: "1"}, PutOptions{IfAbsent: true}); !errors.Is(err, ErrConflict) {
		t.Fatalf("IfAbsent: %v", err)
	}
	if err := m.Put(ctx, UserPK, "P#1", item{ID: "1", Version: 2}, PutOptions{IfVersion: Version(5)}); !errors.Is(err, ErrConflict) {
		t.Fatalf("IfVersion errado: %v", err)
	}
	if err := m.Put(ctx, UserPK, "P#1", item{ID: "1", Version: 2}, PutOptions{IfVersion: Version(1)}); err != nil {
		t.Fatal(err)
	}
	_ = m.Put(ctx, UserPK, "P#2", item{ID: "2", ExpiresAt: 1500}, PutOptions{})
	_ = m.Put(ctx, UserPK, "X#1", item{ID: "x"}, PutOptions{})

	var got []string
	q := func() {
		got = nil
		_ = m.Query(ctx, UserPK, "P#", func(dec func(any) error) (bool, error) {
			var it item
			if err := dec(&it); err != nil {
				return false, err
			}
			got = append(got, it.ID)
			return true, nil
		})
	}
	q()
	if len(got) != 2 || got[0] != "1" {
		t.Fatalf("query: %v", got)
	}
	now = time.Unix(2000, 0) // P#2 venceu
	q()
	if len(got) != 1 {
		t.Fatalf("TTL: %v", got)
	}
	var it item
	if err := m.Get(ctx, UserPK, "P#2", &it); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get vencido: %v", err)
	}
}
