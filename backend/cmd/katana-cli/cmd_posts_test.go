package main

import (
	"testing"
	"time"
)

func TestParsePublish(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	in, err := parsePublish([]string{"--at", "2026-12-20T19:00", "tomada1", "--caption=Olá mundo"}, now)
	if err != nil || in.TakeID != "tomada1" || in.Caption != "Olá mundo" {
		t.Fatalf("%+v %v", in, err)
	}
	if want := time.Date(2026, 12, 20, 22, 0, 0, 0, time.UTC); !in.PublishAt.Equal(want) {
		t.Fatalf("hora %v", in.PublishAt)
	}
	if in, err := parsePublish([]string{"t", "--at", "2026-12-20T19:00:00Z"}, now); err != nil || in.PublishAt.Hour() != 19 {
		t.Fatalf("rfc3339 %+v %v", in, err)
	}
	for _, bad := range [][]string{{}, {"a", "b"}, {"t", "--at"}, {"t", "--at", "2026-01-01T10:00"}, {"t", "--x", "1"}, {"t", "--at", "amanhã"}} {
		if _, err := parsePublish(bad, now); err == nil {
			t.Errorf("aceitou %v", bad)
		}
	}
}
